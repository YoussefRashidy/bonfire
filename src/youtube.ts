/// <reference types="vite/client" />

import { DEFAULT_TRACK_ID, type MusicTrack } from './config';

const MUSIC_STORAGE_KEY = 'bonfire-music-settings';
const DEFAULT_MUSIC_VOLUME = 0.35;
const API_LOAD_TIMEOUT_MS = 12_000;
const FADE_DURATION_MS = 800;
const FADE_STEP_MS = 80;
const YOUTUBE_IFRAME_API_URL = 'https://www.youtube.com/iframe_api';

const CROSSFADE_SECONDS = 2.0;
const LOOKAHEAD_SECONDS = 3.0;
const SCHEDULE_INTERVAL_MS = 500;
const SILENCE_THRESHOLD = 0.0008;
const MIN_TRIMMED_DURATION_SECONDS = 5.0;
const CURVE_SAMPLES = 256;

const YT_STATE_ENDED = 0;
const YT_STATE_PLAYING = 1;
const YT_STATE_BUFFERING = 3;

interface MusicSettings {
  volume: number;
  silenced: boolean;
  trackKey: string;
}

interface DecodedTrackData {
  buffer: AudioBuffer;
  trimStart: number;
  trimEnd: number;
}

interface ActiveVoice {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

interface YTStateChangeEvent {
  data: number;
}

interface YTErrorEvent {
  data: number;
}

interface YTPlayerEvents {
  onReady?: () => void;
  onStateChange?: (event: YTStateChangeEvent) => void;
  onError?: (event: YTErrorEvent) => void;
}

interface YTPlayerOptions {
  width: string | number;
  height: string | number;
  videoId: string;
  playerVars?: Record<string, string | number>;
  events?: YTPlayerEvents;
}

interface YTPlayer {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  destroy: () => void;
}

interface YTNamespace {
  Player: new (elementId: string, options: YTPlayerOptions) => YTPlayer;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export interface ShrineMusicOptions {
  tracks: MusicTrack[];
  ytWrapEl: HTMLElement;
  artEl: HTMLElement;
  titleEl: HTMLElement;
  artistEl: HTMLElement;
  prevBtnEl: HTMLButtonElement;
  nextBtnEl: HTMLButtonElement;
  cardEl: HTMLElement;
  recallBtnEl: HTMLElement;
  onStatusChange?: () => void;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function buildAssetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const normalizedPath = relativePath.replace(/^\/+/, '');
  return `${normalizedBase}${normalizedPath}`;
}

function getTrackKey(track: MusicTrack): string {
  if (track.id && track.id.trim()) return track.id.trim();
  return track.source === 'youtube' ? `yt:${track.videoId}` : `audio:${track.audioPath}`;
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

function extractYouTubeVideoId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    let candidate = '';
    if (host === 'youtu.be') {
      candidate = parsed.pathname.slice(1).split('/')[0] ?? '';
    } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      if (parsed.pathname === '/watch') {
        candidate = parsed.searchParams.get('v') ?? '';
      } else if (parsed.pathname.startsWith('/embed/')) {
        candidate = parsed.pathname.slice('/embed/'.length).split('/')[0] ?? '';
      } else if (parsed.pathname.startsWith('/shorts/')) {
        candidate = parsed.pathname.slice('/shorts/'.length).split('/')[0] ?? '';
      }
    }
    return /^[a-zA-Z0-9_-]{11}$/.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

let apiLoadPromise: Promise<YTNamespace | null> | null = null;

function loadYouTubeIframeApi(): Promise<YTNamespace | null> {
  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT);
  }
  if (apiLoadPromise) {
    return apiLoadPromise;
  }

  apiLoadPromise = new Promise<YTNamespace | null>((resolve) => {
    let settled = false;
    const finish = (yt: YTNamespace | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      resolve(yt);
    };

    const timeoutId = window.setTimeout(() => {
      finish(window.YT && typeof window.YT.Player === 'function' ? window.YT : null);
    }, API_LOAD_TIMEOUT_MS);

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prevReady === 'function') {
        try {
          prevReady();
        } catch {
          // Ignore errors from any prior handler.
        }
      }
      finish(window.YT && typeof window.YT.Player === 'function' ? window.YT : null);
    };

    const script = document.createElement('script');
    script.src = YOUTUBE_IFRAME_API_URL;
    script.async = true;
    script.onerror = () => finish(null);
    document.head.appendChild(script);
  });

  return apiLoadPromise;
}

export class ShrineMusicPlayer {
  private readonly tracks: MusicTrack[];
  private readonly ytWrapEl: HTMLElement;
  private readonly artEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly artistEl: HTMLElement;
  private readonly prevBtnEl: HTMLButtonElement;
  private readonly nextBtnEl: HTMLButtonElement;
  private readonly cardEl: HTMLElement;
  private readonly recallBtnEl: HTMLElement;
  private readonly onStatusChange?: () => void;

  private readonly failedIndices = new Set<number>();
  private currentIndex = 0;
  private allFailed = false;
  private silenced: boolean;
  private resting = false;
  private cardVisible = false;
  private disposed = false;
  private volume: number;
  private fadeGainFactor = 1;
  private fadeTimer: number | null = null;
  private playbackGeneration = 0;

  // YouTube backend state
  private ytPlayer: YTPlayer | null = null;
  private ytReady = false;

  // Local Web Audio crossfade backend state
  private audioCtx: AudioContext | null = null;
  private localFadeGain: GainNode | null = null;
  private localMasterGain: GainNode | null = null;
  private readonly rawAudioCache = new Map<string, Promise<ArrayBuffer | null>>();
  private readonly decodedAudioCache = new Map<string, DecodedTrackData>();
  private readonly fadeInCurve = createEqualPowerCurve('in');
  private readonly fadeOutCurve = createEqualPowerCurve('out');
  private readonly localVoices = new Set<ActiveVoice>();
  private localScheduleTimer: number | null = null;
  private isLocalLoopRunning = false;
  private nextLocalStartTime = 0;

  constructor(options: ShrineMusicOptions) {
    this.tracks = options.tracks;
    this.ytWrapEl = options.ytWrapEl;
    this.artEl = options.artEl;
    this.titleEl = options.titleEl;
    this.artistEl = options.artistEl;
    this.prevBtnEl = options.prevBtnEl;
    this.nextBtnEl = options.nextBtnEl;
    this.cardEl = options.cardEl;
    this.recallBtnEl = options.recallBtnEl;
    this.onStatusChange = options.onStatusChange;

    const saved = this.loadSettings();
    this.volume = saved.volume;
    this.silenced = saved.silenced;

    if (this.tracks.length === 0) {
      this.allFailed = true;
      this.syncDOMState();
      return;
    }

    const savedIndex = saved.trackKey
      ? this.tracks.findIndex((track) => getTrackKey(track) === saved.trackKey)
      : -1;
    const defaultIndex = this.tracks.findIndex((track) => getTrackKey(track) === DEFAULT_TRACK_ID);
    this.currentIndex = savedIndex >= 0 ? savedIndex : defaultIndex >= 0 ? defaultIndex : 0;

    if (!saved.trackKey) {
      this.saveSettings();
    }

    this.ytWrapEl.innerHTML = '';
    this.syncTrackUI();
    this.syncDOMState();

    if (!this.silenced) {
      this.prepareCurrentTrack();
    }
  }

  private loadSettings(): MusicSettings {
    try {
      const raw = window.localStorage.getItem(MUSIC_STORAGE_KEY);
      if (!raw) return { volume: DEFAULT_MUSIC_VOLUME, silenced: false, trackKey: '' };
      const parsed = JSON.parse(raw) as Partial<MusicSettings>;
      const volume =
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? clamp01(parsed.volume)
          : DEFAULT_MUSIC_VOLUME;
      const silenced = typeof parsed.silenced === 'boolean' ? parsed.silenced : false;
      const trackKey = typeof parsed.trackKey === 'string' ? parsed.trackKey : '';
      return { volume, silenced, trackKey };
    } catch {
      return { volume: DEFAULT_MUSIC_VOLUME, silenced: false, trackKey: '' };
    }
  }

  private saveSettings(): void {
    try {
      const track = this.tracks[this.currentIndex];
      const payload: MusicSettings = {
        volume: this.volume,
        silenced: this.silenced,
        trackKey: track ? getTrackKey(track) : '',
      };
      window.localStorage.setItem(MUSIC_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  }

  private clearFadeTimer(): void {
    if (this.fadeTimer !== null) {
      window.clearInterval(this.fadeTimer);
      this.fadeTimer = null;
    }
  }

  private ensureYouTubeMount(): string {
    this.ytWrapEl.innerHTML = '<div id="youtube-player"></div>';
    return 'youtube-player';
  }

  private destroyYouTubePlayer(): void {
    if (this.ytPlayer) {
      try {
        this.ytPlayer.destroy();
      } catch {
        // Ignore teardown errors.
      }
      this.ytPlayer = null;
    }
    this.ytReady = false;
    this.ytWrapEl.innerHTML = '';
  }

  private stopLocalLoop(): void {
    if (this.localScheduleTimer !== null) {
      window.clearInterval(this.localScheduleTimer);
      this.localScheduleTimer = null;
    }
    this.isLocalLoopRunning = false;

    for (const voice of this.localVoices) {
      voice.source.onended = null;
      try {
        voice.source.stop();
      } catch {
        // Voice may already have stopped.
      }
      voice.source.disconnect();
      voice.gain.disconnect();
    }
    this.localVoices.clear();

    if (this.audioCtx && this.localFadeGain) {
      const now = this.audioCtx.currentTime;
      this.localFadeGain.gain.cancelScheduledValues(now);
      this.localFadeGain.gain.setValueAtTime(0, now);
    }
  }

  private stopAllBackends(removeYouTubeDom: boolean): void {
    this.playbackGeneration++;
    this.clearFadeTimer();
    this.stopLocalLoop();
    if (removeYouTubeDom) {
      this.destroyYouTubePlayer();
    } else {
      this.safePauseYouTube();
    }
  }

  private syncTrackUI(): void {
    const track = this.tracks[this.currentIndex];
    if (!track) return;

    this.titleEl.textContent = track.title;
    this.artistEl.textContent = track.artist;
    this.cardEl.setAttribute('aria-label', `${track.title} — ${track.artist}`);

    if (track.source === 'youtube') {
      this.ytWrapEl.hidden = false;
      this.artEl.hidden = true;
    } else {
      this.ytWrapEl.hidden = true;
      this.artEl.hidden = false;
    }

    const navDisabled = this.tracks.length <= 1;
    this.prevBtnEl.disabled = navDisabled;
    this.nextBtnEl.disabled = navDisabled;
  }

  private syncDOMState(): void {
    const inactive = this.allFailed || this.silenced;
    this.cardEl.classList.toggle('is-unavailable', inactive);
    this.recallBtnEl.classList.toggle('is-available', !this.allFailed && this.silenced);
    document.body.classList.toggle('is-song-inactive', inactive);
    this.onStatusChange?.();
  }

  private prefetchLocalAudio(audioPath: string): Promise<ArrayBuffer | null> {
    const cached = this.rawAudioCache.get(audioPath);
    if (cached) return cached;

    const url = buildAssetUrl(audioPath);
    const promise = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
        return res.arrayBuffer();
      })
      .catch(() => null);
    this.rawAudioCache.set(audioPath, promise);
    return promise;
  }

  private ensureAudioContext(): AudioContext | null {
    if (this.disposed) return null;
    if (!this.audioCtx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.audioCtx = new AudioCtx();
      this.localFadeGain = this.audioCtx.createGain();
      this.localFadeGain.gain.value = 0;
      this.localMasterGain = this.audioCtx.createGain();
      this.localMasterGain.gain.value = this.volume;
      this.localFadeGain.connect(this.localMasterGain);
      this.localMasterGain.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  private async getDecodedLocalTrack(audioPath: string, ctx: AudioContext): Promise<DecodedTrackData | null> {
    const cached = this.decodedAudioCache.get(audioPath);
    if (cached) return cached;

    const raw = await this.prefetchLocalAudio(audioPath);
    if (!raw || this.disposed) return null;

    try {
      const buffer = await ctx.decodeAudioData(raw.slice(0));
      const { trimStart, trimEnd } = findActiveBounds(buffer);
      const data: DecodedTrackData = { buffer, trimStart, trimEnd };
      this.decodedAudioCache.set(audioPath, data);
      return data;
    } catch {
      return null;
    }
  }

  private scheduleLocalVoice(
    ctx: AudioContext,
    trackData: DecodedTrackData,
    startTime: number,
    isFirst: boolean
  ): void {
    if (!this.localFadeGain) return;
    const playDuration = trackData.trimEnd - trackData.trimStart;
    if (playDuration <= 0.1) return;

    const xfade = Math.min(CROSSFADE_SECONDS, playDuration * 0.45);
    const fadeOutStart = startTime + playDuration - xfade;

    const source = ctx.createBufferSource();
    source.buffer = trackData.buffer;

    const voiceGain = ctx.createGain();
    if (isFirst) {
      voiceGain.gain.value = 1;
      voiceGain.gain.setValueAtTime(1, startTime);
    } else {
      voiceGain.gain.value = 0;
      voiceGain.gain.setValueCurveAtTime(this.fadeInCurve, startTime, xfade);
    }
    voiceGain.gain.setValueCurveAtTime(this.fadeOutCurve, fadeOutStart, xfade);

    source.connect(voiceGain);
    voiceGain.connect(this.localFadeGain);

    const voice: ActiveVoice = { source, gain: voiceGain };
    this.localVoices.add(voice);

    source.onended = () => {
      source.disconnect();
      voiceGain.disconnect();
      this.localVoices.delete(voice);
    };

    source.start(startTime, trackData.trimStart, playDuration);
  }

  private async startLocalTrack(
    audioPath: string,
    trackIndex: number,
    gen: number,
    delayFadeMs: number
  ): Promise<void> {
    const ctx = this.ensureAudioContext();
    if (!ctx || !this.localFadeGain || !this.localMasterGain) {
      this.handleTrackFailure(trackIndex);
      return;
    }

    const trackData = await this.getDecodedLocalTrack(audioPath, ctx);
    if (
      this.disposed ||
      this.allFailed ||
      this.silenced ||
      !this.resting ||
      gen !== this.playbackGeneration
    ) {
      return;
    }
    if (!trackData) {
      this.handleTrackFailure(trackIndex);
      return;
    }

    const playDuration = trackData.trimEnd - trackData.trimStart;
    if (playDuration <= 0.1) {
      this.handleTrackFailure(trackIndex);
      return;
    }

    const xfade = Math.min(CROSSFADE_SECONDS, playDuration * 0.45);
    const step = playDuration - xfade;

    this.localMasterGain.gain.setTargetAtTime(this.volume, ctx.currentTime, 0.03);
    this.isLocalLoopRunning = true;
    const firstStart = ctx.currentTime + 0.01;
    this.scheduleLocalVoice(ctx, trackData, firstStart, true);
    this.nextLocalStartTime = firstStart + step;

    this.localScheduleTimer = window.setInterval(() => {
      if (
        !this.isLocalLoopRunning ||
        this.disposed ||
        this.silenced ||
        !this.resting ||
        gen !== this.playbackGeneration
      ) {
        return;
      }
      const horizon = ctx.currentTime + LOOKAHEAD_SECONDS;
      while (this.isLocalLoopRunning && this.nextLocalStartTime <= horizon) {
        if (this.nextLocalStartTime < ctx.currentTime + 0.02) {
          this.nextLocalStartTime = ctx.currentTime + 0.02;
          this.scheduleLocalVoice(
            ctx,
            trackData,
            this.nextLocalStartTime,
            this.localVoices.size === 0
          );
        } else {
          this.scheduleLocalVoice(ctx, trackData, this.nextLocalStartTime, false);
        }
        this.nextLocalStartTime += step;
      }
    }, SCHEDULE_INTERVAL_MS);

    if (delayFadeMs > 0) {
      this.fadeGainFactor = 0;
      this.applyActiveVolume();
      this.startDelayedVolumeFade(delayFadeMs, gen);
    } else {
      this.fadeGainFactor = 1;
      this.applyActiveVolume();
    }
  }

  private async initYouTubeTrack(
    rawVideoId: string,
    trackIndex: number,
    gen: number,
    delayFadeMs: number
  ): Promise<void> {
    const videoId = extractYouTubeVideoId(rawVideoId);
    if (!videoId) {
      this.handleTrackFailure(trackIndex);
      return;
    }

    const YT = await loadYouTubeIframeApi();
    if (this.disposed || this.allFailed || this.silenced || gen !== this.playbackGeneration) return;
    if (!YT) {
      this.handleTrackFailure(trackIndex);
      return;
    }

    const mountId = this.ensureYouTubeMount();
    const playerVars: Record<string, string | number> = {
      autoplay: this.resting ? 1 : 0,
      controls: 0,
      disablekb: 1,
      fs: 0,
      iv_load_policy: 3,
      loop: 1,
      modestbranding: 1,
      playsinline: 1,
      rel: 0,
      playlist: videoId,
    };
    if (window.location.origin && window.location.origin !== 'null') {
      playerVars.origin = window.location.origin;
    }

    try {
      this.ytPlayer = new YT.Player(mountId, {
        width: '200',
        height: '200',
        videoId,
        playerVars,
        events: {
          onReady: () => {
            if (this.disposed || this.allFailed || this.silenced || gen !== this.playbackGeneration) return;
            this.ytReady = true;
            if (this.resting) {
              if (delayFadeMs > 0) {
                this.fadeGainFactor = 0;
                this.applyActiveVolume();
                this.safePlayYouTube();
                this.startDelayedVolumeFade(delayFadeMs, gen);
              } else {
                this.fadeGainFactor = 1;
                this.applyActiveVolume();
                this.safePlayYouTube();
              }
            } else {
              this.applyActiveVolume();
              this.safePauseYouTube();
            }
          },
          onStateChange: (event) => {
            if (this.disposed || this.allFailed || this.silenced || gen !== this.playbackGeneration) return;
            if (event.data === YT_STATE_ENDED && this.resting) {
              this.safeSeekAndPlayYouTube();
            } else if (
              (event.data === YT_STATE_PLAYING || event.data === YT_STATE_BUFFERING) &&
              !this.resting
            ) {
              this.safePauseYouTube();
            }
          },
          onError: () => {
            if (this.disposed || gen !== this.playbackGeneration) return;
            this.handleTrackFailure(trackIndex);
          },
        },
      });
    } catch {
      if (gen === this.playbackGeneration) {
        this.handleTrackFailure(trackIndex);
      }
    }
  }

  private prepareCurrentTrack(): void {
    const track = this.tracks[this.currentIndex];
    if (!track || this.allFailed || this.silenced) return;

    this.stopAllBackends(true);
    if (track.source === 'audio') {
      void this.prefetchLocalAudio(track.audioPath);
    }
  }

  private activateTrack(opts?: { delayFadeMs?: number }): void {
    this.syncTrackUI();
    this.syncDOMState();

    const track = this.tracks[this.currentIndex];
    if (!track || this.allFailed || this.silenced) {
      this.stopAllBackends(true);
      return;
    }

    const delayFadeMs = opts?.delayFadeMs ?? 0;

    if (track.source === 'youtube') {
      if (!this.resting || !this.cardVisible) {
        this.stopAllBackends(true);
        return;
      }
      if (this.ytPlayer && this.ytReady) {
        this.clearFadeTimer();
        this.stopLocalLoop();
        const gen = this.playbackGeneration;
        if (delayFadeMs > 0) {
          this.fadeGainFactor = 0;
          this.applyActiveVolume();
          this.safePlayYouTube();
          this.startDelayedVolumeFade(delayFadeMs, gen);
        } else {
          this.fadeGainFactor = 1;
          this.applyActiveVolume();
          this.safePlayYouTube();
        }
      } else {
        this.stopAllBackends(true);
        const gen = this.playbackGeneration;
        void this.initYouTubeTrack(track.videoId, this.currentIndex, gen, delayFadeMs);
      }
    } else {
      // Switching to a local track always removes the YouTube player from the DOM
      this.stopAllBackends(true);
      const gen = this.playbackGeneration;
      if (this.resting) {
        void this.startLocalTrack(track.audioPath, this.currentIndex, gen, delayFadeMs);
      } else {
        void this.prefetchLocalAudio(track.audioPath);
      }
    }
  }

  private handleTrackFailure(failedIndex: number): void {
    this.failedIndices.add(failedIndex);
    if (this.failedIndices.size >= this.tracks.length) {
      this.allFailed = true;
      this.stopAllBackends(true);
      this.syncDOMState();
      return;
    }

    if (failedIndex === this.currentIndex) {
      this.stepTrack(1);
    }
  }

  private stepTrack(direction: -1 | 1): void {
    if (this.tracks.length <= 1 || this.allFailed) return;

    const len = this.tracks.length;
    let next = this.currentIndex;
    for (let i = 0; i < len; i++) {
      next = (next + direction + len) % len;
      if (!this.failedIndices.has(next)) {
        break;
      }
    }
    if (next === this.currentIndex && this.tracks.length > 1 && this.failedIndices.has(next)) {
      this.allFailed = true;
      this.stopAllBackends(true);
      this.syncDOMState();
      return;
    }

    this.currentIndex = next;
    this.saveSettings();
    this.stopAllBackends(true);
    this.activateTrack({ delayFadeMs: 0 });
  }

  private safePlayYouTube(): void {
    if (!this.ytPlayer || !this.ytReady || this.allFailed || this.silenced) return;
    try {
      this.ytPlayer.playVideo();
    } catch {
      this.handleTrackFailure(this.currentIndex);
    }
  }

  private safePauseYouTube(): void {
    if (!this.ytPlayer || !this.ytReady) return;
    try {
      this.ytPlayer.pauseVideo();
    } catch {
      // Ignore transient player errors on pause.
    }
  }

  private safeSeekAndPlayYouTube(): void {
    if (!this.ytPlayer || !this.ytReady || this.allFailed || this.silenced) return;
    try {
      this.ytPlayer.seekTo(0, true);
      this.ytPlayer.playVideo();
    } catch {
      this.handleTrackFailure(this.currentIndex);
    }
  }

  private applyActiveVolume(): void {
    const track = this.tracks[this.currentIndex];
    if (!track || this.allFailed || this.silenced) return;

    if (track.source === 'youtube') {
      if (!this.ytPlayer || !this.ytReady) return;
      try {
        const pct = Math.round(this.volume * this.fadeGainFactor * 100);
        if (this.volume <= 0) {
          this.ytPlayer.setVolume(0);
          this.ytPlayer.mute();
        } else {
          if (pct > 0 && this.ytPlayer.isMuted()) {
            this.ytPlayer.unMute();
          }
          this.ytPlayer.setVolume(pct);
        }
      } catch {
        // Ignore transient YouTube volume errors.
      }
    } else if (this.audioCtx && this.localFadeGain && this.localMasterGain) {
      const now = this.audioCtx.currentTime;
      this.localMasterGain.gain.setTargetAtTime(this.volume, now, 0.04);
      this.localFadeGain.gain.setTargetAtTime(this.fadeGainFactor, now, 0.04);
    }
  }

  private startDelayedVolumeFade(delayMs: number, gen: number): void {
    this.clearFadeTimer();
    const startMs = performance.now();
    this.fadeTimer = window.setInterval(() => {
      if (
        this.disposed ||
        !this.resting ||
        this.allFailed ||
        this.silenced ||
        gen !== this.playbackGeneration
      ) {
        this.clearFadeTimer();
        return;
      }
      const elapsed = performance.now() - startMs;
      if (elapsed < delayMs) return;

      const u = clamp01((elapsed - delayMs) / FADE_DURATION_MS);
      this.fadeGainFactor = u;
      this.applyActiveVolume();
      if (u >= 1) {
        this.clearFadeTimer();
      }
    }, FADE_STEP_MS);
  }

  public setCardVisible(visible: boolean): void {
    this.cardVisible = visible;
    if (!visible) {
      if (this.ytPlayer) {
        this.destroyYouTubePlayer();
      }
      return;
    }

    if (!this.resting || this.silenced || this.allFailed) return;
    const track = this.tracks[this.currentIndex];
    if (track && track.source === 'youtube' && !this.ytPlayer) {
      this.stopAllBackends(true);
      const gen = this.playbackGeneration;
      void this.initYouTubeTrack(track.videoId, this.currentIndex, gen, 0);
    }
  }

  public setResting(isResting: boolean, opts?: { delayFadeMs?: number }): void {
    this.resting = isResting;
    this.clearFadeTimer();

    if (!isResting) {
      this.cardVisible = false;
      this.fadeGainFactor = 0;
      this.stopAllBackends(true);
      return;
    }

    if (this.allFailed || this.silenced) return;
    this.activateTrack({ delayFadeMs: opts?.delayFadeMs ?? 0 });
  }

  public prevTrack(): void {
    this.stepTrack(-1);
  }

  public nextTrack(): void {
    this.stepTrack(1);
  }

  public silence(): void {
    if (this.allFailed || this.silenced) return;
    this.silenced = true;
    this.saveSettings();
    this.stopAllBackends(true);
    this.syncDOMState();
  }

  public restore(): void {
    if (this.allFailed || !this.silenced) return;
    this.silenced = false;
    this.fadeGainFactor = 1;
    this.saveSettings();
    this.syncDOMState();
    this.activateTrack({ delayFadeMs: 0 });
  }

  public isCardActive(): boolean {
    return !this.allFailed && !this.silenced;
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(value: number): void {
    const clamped = clamp01(Number.isFinite(value) ? value : this.volume);
    this.volume = clamped;
    this.saveSettings();
    this.applyActiveVolume();
  }

  public isAvailable(): boolean {
    return !this.allFailed;
  }

  public dispose(): void {
    this.disposed = true;
    this.resting = false;
    this.stopAllBackends(true);
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.localFadeGain = null;
    this.localMasterGain = null;
  }
}
