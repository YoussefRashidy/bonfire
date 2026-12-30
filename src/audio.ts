/// <reference types="vite/client" />

const STORAGE_KEY = 'bonfire-audio-settings';
const DEFAULT_VOLUME = 0.25;
const DEFAULT_MUTED = false;
const CROSSFADE_SECONDS = 2.0;
const SILENCE_THRESHOLD = 0.0008;
const CURVE_SAMPLES = 256;
const LOOKAHEAD_SECONDS = 3.0;
const SCHEDULE_INTERVAL_MS = 500;
const FADE_IN_SECONDS = 1.8;
const FADE_OUT_SECONDS = 1.2;
const LOWPASS_FREQUENCY_HZ = 3200;
const LOWPASS_Q = 0.707;
const MIN_TRIMMED_DURATION_SECONDS = 5.0;

interface AudioSettings {
  volume: number;
  muted: boolean;
}

interface ActiveVoice {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

interface GainRampState {
  startVal: number;
  endVal: number;
  startTime: number;
  endTime: number;
}

function buildAssetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const normalizedPath = relativePath.replace(/^\/+/, '');
  return `${normalizedBase}${normalizedPath}`;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function createEqualPowerCurve(direction: 'in' | 'out', length = CURVE_SAMPLES): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(length * Float32Array.BYTES_PER_ELEMENT));
  const denom = Math.max(1, length - 1);
  for (let i = 0; i < length; i++) {
    const phase = (i / denom) * Math.PI * 0.5;
    curve[i] = direction === 'in' ? Math.sin(phase) : Math.cos(phase);
  }
  return curve;
}

function findActiveBounds(buffer: AudioBuffer): { trimStart: number; trimEnd: number } {
  const { numberOfChannels, length, sampleRate, duration } = buffer;
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numberOfChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  let startSample = 0;
  let foundStart = false;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numberOfChannels; ch++) {
      if (Math.abs(channels[ch][i]) > SILENCE_THRESHOLD) {
        startSample = i;
        foundStart = true;
        break;
      }
    }
    if (foundStart) break;
  }

  let endSample = length - 1;
  let foundEnd = false;
  for (let i = length - 1; i >= startSample; i--) {
    for (let ch = 0; ch < numberOfChannels; ch++) {
      if (Math.abs(channels[ch][i]) > SILENCE_THRESHOLD) {
        endSample = i;
        foundEnd = true;
        break;
      }
    }
    if (foundEnd) break;
  }

  const trimStart = foundStart ? startSample / sampleRate : 0;
  const trimEnd = foundEnd ? Math.min(duration, (endSample + 1) / sampleRate) : duration;

  if (trimEnd - trimStart < MIN_TRIMMED_DURATION_SECONDS) {
    return { trimStart: 0, trimEnd: duration };
  }
  return { trimStart, trimEnd };
}

export class BonfireAudio {
  private ctx: AudioContext | null = null;
  private lowpassFilter: BiquadFilterNode | null = null;
  private ignitionGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private whooshBuffer: AudioBuffer | null = null;

  private readonly rawDataPromise: Promise<ArrayBuffer | null>;
  private decodeStarted = false;
  private decodedBuffer: AudioBuffer | null = null;
  private trimStart = 0;
  private trimEnd = 0;

  private readonly fadeInCurve = createEqualPowerCurve('in');
  private readonly fadeOutCurve = createEqualPowerCurve('out');
  private readonly activeVoices = new Set<ActiveVoice>();
  private scheduleTimer: number | null = null;
  private stopAfterFadeTimer: number | null = null;
  private isLoopRunning = false;
  private nextStartTime = 0;

  private ignitionRamp: GainRampState = {
    startVal: 0,
    endVal: 0,
    startTime: 0,
    endTime: 0,
  };

  private volume: number;
  private lastNonZeroVolume: number;
  private muted: boolean;
  private lit = false;
  private disposed = false;

  constructor() {
    const saved = this.loadSettings();
    this.volume = saved.volume;
    this.muted = saved.muted;
    this.lastNonZeroVolume = this.volume > 0 ? this.volume : DEFAULT_VOLUME;

    const audioUrl = buildAssetUrl('audio/fire.mp3');
    this.rawDataPromise = fetch(audioUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to fetch ${audioUrl}: ${res.status}`);
        return res.arrayBuffer();
      })
      .catch(() => null);
  }

  private loadSettings(): AudioSettings {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return { volume: DEFAULT_VOLUME, muted: DEFAULT_MUTED };
      const parsed = JSON.parse(raw) as Partial<AudioSettings>;
      const volume =
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? clamp01(parsed.volume)
          : DEFAULT_VOLUME;
      const muted = typeof parsed.muted === 'boolean' ? parsed.muted : DEFAULT_MUTED;
      return { volume, muted };
    } catch {
      return { volume: DEFAULT_VOLUME, muted: DEFAULT_MUTED };
    }
  }

  private saveSettings(): void {
    try {
      const payload: AudioSettings = { volume: this.volume, muted: this.muted };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  }

  public unlock(): void {
    if (this.disposed) return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.setupGraph(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this.ensureDecoded(this.ctx);
  }

  public isUnlocked(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  private setupGraph(ctx: AudioContext): void {
    this.lowpassFilter = ctx.createBiquadFilter();
    this.lowpassFilter.type = 'lowpass';
    this.lowpassFilter.frequency.value = LOWPASS_FREQUENCY_HZ;
    this.lowpassFilter.Q.value = LOWPASS_Q;

    this.ignitionGain = ctx.createGain();
    this.ignitionGain.gain.value = 0;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.volume;

    this.lowpassFilter.connect(this.ignitionGain);
    this.ignitionGain.connect(this.masterGain);
    this.masterGain.connect(ctx.destination);
  }

  private ensureDecoded(ctx: AudioContext): void {
    if (this.decodeStarted || this.decodedBuffer || this.disposed) return;
    this.decodeStarted = true;

    this.rawDataPromise
      .then((rawBuffer) => {
        if (!rawBuffer || this.disposed || this.ctx !== ctx) return null;
        return ctx.decodeAudioData(rawBuffer.slice(0));
      })
      .then((decoded) => {
        if (!decoded || this.disposed || this.ctx !== ctx) return;
        const bounds = findActiveBounds(decoded);
        this.trimStart = bounds.trimStart;
        this.trimEnd = bounds.trimEnd;
        this.decodedBuffer = decoded;

        if (this.lit) {
          this.startLoopIfNeeded();
          this.rampIgnitionGain(1);
        }
      })
      .catch(() => {
        this.decodeStarted = false;
      });
  }

  private getCurrentIgnitionGain(now: number): number {
    const { startVal, endVal, startTime, endTime } = this.ignitionRamp;
    if (now >= endTime || endTime <= startTime) return endVal;
    if (now <= startTime) return startVal;
    const t = (now - startTime) / (endTime - startTime);
    return startVal + (endVal - startVal) * t;
  }

  private rampIgnitionGain(target: 0 | 1): number {
    if (!this.ctx || !this.ignitionGain) return 0;
    const now = this.ctx.currentTime;
    const current = this.getCurrentIgnitionGain(now);
    const fullDur = target === 1 ? FADE_IN_SECONDS : FADE_OUT_SECONDS;
    const dur = Math.max(0.02, fullDur * Math.abs(target - current));

    const param = this.ignitionGain.gain;
    param.cancelScheduledValues(now);
    param.setValueAtTime(current, now);
    param.linearRampToValueAtTime(target, now + dur);

    this.ignitionRamp = {
      startVal: current,
      endVal: target,
      startTime: now,
      endTime: now + dur,
    };
    return dur;
  }

  private scheduleVoice(startTime: number, isFirst: boolean): void {
    if (!this.ctx || !this.decodedBuffer || !this.lowpassFilter) return;

    const playDuration = this.trimEnd - this.trimStart;
    if (playDuration <= 0.1) return;
    const xfade = Math.min(CROSSFADE_SECONDS, playDuration * 0.45);
    const fadeOutStart = startTime + playDuration - xfade;

    const source = this.ctx.createBufferSource();
    source.buffer = this.decodedBuffer;

    const voiceGain = this.ctx.createGain();
    if (isFirst) {
      voiceGain.gain.value = 1;
      voiceGain.gain.setValueAtTime(1, startTime);
    } else {
      voiceGain.gain.value = 0;
      voiceGain.gain.setValueCurveAtTime(this.fadeInCurve, startTime, xfade);
    }
    voiceGain.gain.setValueCurveAtTime(this.fadeOutCurve, fadeOutStart, xfade);

    source.connect(voiceGain);
    voiceGain.connect(this.lowpassFilter);

    const voice: ActiveVoice = { source, gain: voiceGain };
    this.activeVoices.add(voice);

    source.onended = () => {
      source.disconnect();
      voiceGain.disconnect();
      this.activeVoices.delete(voice);
    };

    source.start(startTime, this.trimStart, playDuration);
  }

  private startLoopIfNeeded(): void {
    if (this.disposed || this.isLoopRunning || !this.ctx || !this.decodedBuffer) return;

    const playDuration = this.trimEnd - this.trimStart;
    if (playDuration <= 0.1) return;
    const xfade = Math.min(CROSSFADE_SECONDS, playDuration * 0.45);
    const step = playDuration - xfade;

    this.isLoopRunning = true;
    const firstStart = this.ctx.currentTime + 0.01;
    this.scheduleVoice(firstStart, true);
    this.nextStartTime = firstStart + step;

    this.scheduleTimer = window.setInterval(() => {
      if (!this.isLoopRunning || this.disposed || !this.ctx || !this.decodedBuffer) return;
      const horizon = this.ctx.currentTime + LOOKAHEAD_SECONDS;
      while (this.isLoopRunning && this.nextStartTime <= horizon) {
        if (this.nextStartTime < this.ctx.currentTime + 0.02) {
          this.nextStartTime = this.ctx.currentTime + 0.02;
          this.scheduleVoice(this.nextStartTime, this.activeVoices.size === 0);
        } else {
          this.scheduleVoice(this.nextStartTime, false);
        }
        this.nextStartTime += step;
      }
    }, SCHEDULE_INTERVAL_MS);
  }

  private stopLoop(): void {
    if (this.scheduleTimer !== null) {
      window.clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    this.isLoopRunning = false;

    for (const voice of this.activeVoices) {
      voice.source.onended = null;
      try {
        voice.source.stop();
      } catch {
        // Voice may already have stopped.
      }
      voice.source.disconnect();
      voice.gain.disconnect();
    }
    this.activeVoices.clear();

    if (this.ctx && this.ignitionGain) {
      const now = this.ctx.currentTime;
      this.ignitionGain.gain.cancelScheduledValues(now);
      this.ignitionGain.gain.setValueAtTime(0, now);
      this.ignitionRamp = { startVal: 0, endVal: 0, startTime: now, endTime: now };
    }
  }

  public ignite(): void {
    if (this.disposed) return;
    this.lit = true;
    if (this.stopAfterFadeTimer !== null) {
      window.clearTimeout(this.stopAfterFadeTimer);
      this.stopAfterFadeTimer = null;
    }
    this.unlock();
    if (this.ctx && this.decodedBuffer) {
      this.startLoopIfNeeded();
      this.rampIgnitionGain(1);
    }
  }

  public extinguish(): void {
    if (this.disposed) return;
    this.lit = false;
    if (this.stopAfterFadeTimer !== null) {
      window.clearTimeout(this.stopAfterFadeTimer);
      this.stopAfterFadeTimer = null;
    }
    if (this.ctx && this.ignitionGain && this.isLoopRunning) {
      const dur = this.rampIgnitionGain(0);
      this.stopAfterFadeTimer = window.setTimeout(() => {
        this.stopAfterFadeTimer = null;
        if (!this.lit && !this.disposed) {
          this.stopLoop();
        }
      }, Math.ceil(dur * 1000) + 80);
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(value: number): void {
    const clamped = clamp01(Number.isFinite(value) ? value : this.volume);
    this.volume = clamped;
    if (clamped > 0) {
      this.lastNonZeroVolume = clamped;
      this.muted = false;
    }
    this.applyMasterGain();
    this.saveSettings();
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMasterGain();
    this.saveSettings();
  }

  public toggleMute(): boolean {
    this.unlock();
    if (this.muted || this.volume === 0) {
      if (this.volume === 0) {
        this.volume = this.lastNonZeroVolume > 0 ? this.lastNonZeroVolume : DEFAULT_VOLUME;
      }
      this.muted = false;
    } else {
      this.muted = true;
    }
    this.applyMasterGain();
    this.saveSettings();
    return this.isMuted();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private applyMasterGain(): void {
    if (this.ctx && this.masterGain) {
      const target = this.muted ? 0 : this.volume;
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.04);
    }
  }

  private getWhooshBuffer(ctx: AudioContext): AudioBuffer {
    if (this.whooshBuffer && this.whooshBuffer.sampleRate === ctx.sampleRate) {
      return this.whooshBuffer;
    }
    const length = Math.floor(ctx.sampleRate * 1.5);
    const buf = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let last = 0;
      for (let i = 0; i < length; i++) {
        const w = Math.random() * 2 - 1;
        last = (last + 0.025 * w) / 1.025;
        data[i] = last * 3.0;
      }
    }
    this.whooshBuffer = buf;
    return buf;
  }

  public playOfferingWhoosh(): void {
    if (this.disposed) return;
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted || this.volume === 0) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Layer A: Low filtered flame-air rush (1.35s)
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = this.getWhooshBuffer(ctx);

    const bandpass = ctx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.Q.value = 0.95;
    bandpass.frequency.setValueAtTime(85, now);
    bandpass.frequency.exponentialRampToValueAtTime(265, now + 0.18);
    bandpass.frequency.exponentialRampToValueAtTime(72, now + 1.32);

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 460;

    const whooshGain = ctx.createGain();
    whooshGain.gain.setValueAtTime(0.0001, now);
    whooshGain.gain.linearRampToValueAtTime(0.85, now + 0.15);
    whooshGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.35);

    noiseSrc.connect(bandpass);
    bandpass.connect(lowpass);
    lowpass.connect(whooshGain);
    whooshGain.connect(this.masterGain);
    noiseSrc.onended = () => {
      noiseSrc.disconnect();
      bandpass.disconnect();
      lowpass.disconnect();
      whooshGain.disconnect();
    };
    noiseSrc.start(now, 0, 1.38);

    // Layer B: Deep sub-bass fire swell (1.15s)
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(66, now);
    subOsc.frequency.exponentialRampToValueAtTime(36, now + 1.1);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.32, now + 0.1);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.15);

    subOsc.connect(subGain);
    subGain.connect(this.masterGain);
    subOsc.onended = () => {
      subOsc.disconnect();
      subGain.disconnect();
    };
    subOsc.start(now);
    subOsc.stop(now + 1.18);
  }

  public dispose(): void {
    this.disposed = true;
    this.lit = false;
    if (this.stopAfterFadeTimer !== null) {
      window.clearTimeout(this.stopAfterFadeTimer);
      this.stopAfterFadeTimer = null;
    }
    this.stopLoop();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.lowpassFilter = null;
    this.ignitionGain = null;
    this.masterGain = null;
    this.whooshBuffer = null;
  }
}
