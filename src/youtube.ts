const MUSIC_STORAGE_KEY = 'bonfire-music-settings';
const DEFAULT_MUSIC_VOLUME = 0.35;
const API_LOAD_TIMEOUT_MS = 12_000;
const FADE_DURATION_MS = 800;
const FADE_STEP_MS = 80;
const YOUTUBE_IFRAME_API_URL = 'https://www.youtube.com/iframe_api';

const YT_STATE_ENDED = 0;
const YT_STATE_PLAYING = 1;
const YT_STATE_BUFFERING = 3;

interface MusicSettings {
  volume: number;
  silenced: boolean;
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
  videoId: string;
  wrapEl: HTMLElement;
  cardEl: HTMLElement;
  recallBtnEl: HTMLElement;
  onStatusChange?: () => void;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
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
  private readonly videoId: string | null;
  private readonly wrapEl: HTMLElement;
  private readonly cardEl: HTMLElement;
  private readonly recallBtnEl: HTMLElement;
  private readonly onStatusChange?: () => void;

  private player: YTPlayer | null = null;
  private ready = false;
  private failed = false;
  private silenced: boolean;
  private resting = false;
  private disposed = false;
  private volume: number;
  private fadeGainFactor = 1;
  private fadeTimer: number | null = null;
  private initGeneration = 0;

  constructor(options: ShrineMusicOptions) {
    this.wrapEl = options.wrapEl;
    this.cardEl = options.cardEl;
    this.recallBtnEl = options.recallBtnEl;
    this.onStatusChange = options.onStatusChange;

    const saved = this.loadSettings();
    this.volume = saved.volume;
    this.silenced = saved.silenced;
    this.videoId = extractYouTubeVideoId(options.videoId);

    if (!this.videoId) {
      this.failed = true;
      this.syncDOMState();
      return;
    }

    this.syncDOMState();
    if (!this.silenced) {
      void this.initPlayer(this.videoId);
    }
  }

  private loadSettings(): MusicSettings {
    try {
      const raw = window.localStorage.getItem(MUSIC_STORAGE_KEY);
      if (!raw) return { volume: DEFAULT_MUSIC_VOLUME, silenced: false };
      const parsed = JSON.parse(raw) as Partial<MusicSettings>;
      const volume =
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? clamp01(parsed.volume)
          : DEFAULT_MUSIC_VOLUME;
      const silenced = typeof parsed.silenced === 'boolean' ? parsed.silenced : false;
      return { volume, silenced };
    } catch {
      return { volume: DEFAULT_MUSIC_VOLUME, silenced: false };
    }
  }

  private saveSettings(): void {
    try {
      const payload: MusicSettings = { volume: this.volume, silenced: this.silenced };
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

  private ensureMountTarget(): string {
    this.wrapEl.innerHTML = '<div id="youtube-player"></div>';
    return 'youtube-player';
  }

  private destroyPlayerInstance(): void {
    this.initGeneration++;
    this.clearFadeTimer();
    if (this.player) {
      try {
        this.player.destroy();
      } catch {
        // Ignore teardown errors.
      }
      this.player = null;
    }
    this.ready = false;
    this.wrapEl.innerHTML = '';
  }

  private syncDOMState(): void {
    const inactive = this.failed || this.silenced;
    this.cardEl.classList.toggle('is-unavailable', inactive);
    this.recallBtnEl.classList.toggle('is-available', !this.failed && this.silenced);
    document.body.classList.toggle('is-song-inactive', inactive);
    this.onStatusChange?.();
  }

  private async initPlayer(videoId: string): Promise<void> {
    const gen = ++this.initGeneration;
    const YT = await loadYouTubeIframeApi();
    if (this.disposed || this.failed || this.silenced || gen !== this.initGeneration) return;
    if (!YT) {
      this.handleFailure();
      return;
    }

    const mountId = this.ensureMountTarget();
    const playerVars: Record<string, string | number> = {
      autoplay: 0,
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
      this.player = new YT.Player(mountId, {
        width: '200',
        height: '200',
        videoId,
        playerVars,
        events: {
          onReady: () => {
            if (this.disposed || this.failed || this.silenced || gen !== this.initGeneration) return;
            this.ready = true;
            this.applyPlayerVolume();
            if (this.resting) {
              this.safePlay();
            } else {
              this.safePause();
            }
          },
          onStateChange: (event) => {
            if (this.disposed || this.failed || this.silenced || gen !== this.initGeneration) return;
            if (event.data === YT_STATE_ENDED && this.resting) {
              this.safeSeekAndPlay();
            } else if ((event.data === YT_STATE_PLAYING || event.data === YT_STATE_BUFFERING) && !this.resting) {
              this.safePause();
            }
          },
          onError: () => {
            if (this.disposed || gen !== this.initGeneration) return;
            this.handleFailure();
          },
        },
      });
    } catch {
      if (gen === this.initGeneration) {
        this.handleFailure();
      }
    }
  }

  private handleFailure(): void {
    this.failed = true;
    this.destroyPlayerInstance();
    this.syncDOMState();
  }

  private safePlay(): void {
    if (!this.player || !this.ready || this.failed || this.silenced) return;
    try {
      this.player.playVideo();
    } catch {
      this.handleFailure();
    }
  }

  private safePause(): void {
    if (!this.player || !this.ready) return;
    try {
      this.player.pauseVideo();
    } catch {
      // Ignore transient player state errors on pause.
    }
  }

  private safeSeekAndPlay(): void {
    if (!this.player || !this.ready || this.failed || this.silenced) return;
    try {
      this.player.seekTo(0, true);
      this.player.playVideo();
    } catch {
      this.handleFailure();
    }
  }

  private applyPlayerVolume(): void {
    if (!this.player || !this.ready || this.failed || this.silenced) return;
    try {
      const pct = Math.round(this.volume * this.fadeGainFactor * 100);
      if (this.volume <= 0) {
        this.player.setVolume(0);
        this.player.mute();
      } else {
        if (pct > 0 && this.player.isMuted()) {
          this.player.unMute();
        }
        this.player.setVolume(pct);
      }
    } catch {
      // Ignore transient player errors while adjusting volume.
    }
  }

  private startDelayedVolumeFade(delayMs: number): void {
    this.clearFadeTimer();
    const startMs = performance.now();
    this.fadeTimer = window.setInterval(() => {
      if (this.disposed || !this.resting || this.failed || this.silenced) {
        this.clearFadeTimer();
        return;
      }
      const elapsed = performance.now() - startMs;
      if (elapsed < delayMs) {
        return;
      }
      const u = clamp01((elapsed - delayMs) / FADE_DURATION_MS);
      this.fadeGainFactor = u;
      this.applyPlayerVolume();
      if (u >= 1) {
        this.clearFadeTimer();
      }
    }, FADE_STEP_MS);
  }

  public setResting(isResting: boolean, opts?: { delayFadeMs?: number }): void {
    this.resting = isResting;
    this.clearFadeTimer();

    if (!isResting) {
      this.fadeGainFactor = 0;
      this.safePause();
      return;
    }

    if (this.failed || this.silenced || !this.videoId) return;

    if (!this.player && !this.ready) {
      void this.initPlayer(this.videoId);
    }

    const delayMs = opts?.delayFadeMs ?? 0;
    if (delayMs > 0) {
      this.fadeGainFactor = 0;
      this.applyPlayerVolume();
      this.safePlay();
      this.startDelayedVolumeFade(delayMs);
    } else {
      this.fadeGainFactor = 1;
      this.applyPlayerVolume();
      this.safePlay();
    }
  }

  public silence(): void {
    if (this.failed || this.silenced) return;
    this.silenced = true;
    this.saveSettings();
    this.destroyPlayerInstance();
    this.syncDOMState();
  }

  public restore(): void {
    if (this.failed || !this.videoId || !this.silenced) return;
    this.silenced = false;
    this.fadeGainFactor = 1;
    this.saveSettings();
    this.syncDOMState();
    void this.initPlayer(this.videoId);
  }

  public isCardActive(): boolean {
    return !this.failed && !this.silenced;
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(value: number): void {
    const clamped = clamp01(Number.isFinite(value) ? value : this.volume);
    this.volume = clamped;
    this.saveSettings();
    this.applyPlayerVolume();
  }

  public isAvailable(): boolean {
    return !this.failed;
  }

  public dispose(): void {
    this.disposed = true;
    this.resting = false;
    this.destroyPlayerInstance();
  }
}
