import GUI from 'lil-gui';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { BonfireAudio } from './audio';
import { MUSIC_TRACKS } from './config';
import { BonfireEmbers } from './embers';
import { BonfireEnvironment } from './environment';
import { BonfireFlames } from './fire';
import { BonfireMessages, type UIRect } from './messages';
import { PostProcessing } from './postprocessing';
import { CoiledSword } from './sword';
import { ShrineMusicPlayer } from './youtube';

const params = new URLSearchParams(window.location.search);
const startLit = params.get('lit') === '1';
const startLowQuality = params.get('lowQuality') === '1';
const isDebug = params.has('debug') && params.get('debug') !== '0' && params.get('debug') !== 'false';
const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const prefersReducedMotion = (): boolean => reducedMotionQuery.matches;

const HUMANITY_STORAGE_KEY = 'bonfire-humanity';
const HUMANITY_GAIN_MS = 60_000;
const MESSAGE_REVEAL_MS = 60_000;
const BASE_FLAME_HEIGHT = 1.0;
const BASE_LIGHT_RADIUS = 18.0;
const BASE_EMBER_COUNT = 260;

interface HumanityData {
  held: number;
  offered: number;
}

interface CameraPose {
  azRad: number;
  elRad: number;
  dist: number;
  targetY: number;
}

function loadHumanity(): HumanityData {
  try {
    const raw = window.localStorage.getItem(HUMANITY_STORAGE_KEY);
    if (!raw) return { held: 0, offered: 0 };
    const parsed = JSON.parse(raw) as Partial<HumanityData>;
    const held =
      typeof parsed.held === 'number' && Number.isFinite(parsed.held) && parsed.held > 0
        ? Math.floor(parsed.held)
        : 0;
    const offered =
      typeof parsed.offered === 'number' && Number.isFinite(parsed.offered) && parsed.offered > 0
        ? Math.floor(parsed.offered)
        : 0;
    return { held, offered };
  } catch {
    return { held: 0, offered: 0 };
  }
}

function saveHumanity(data: HumanityData): void {
  try {
    window.localStorage.setItem(HUMANITY_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function computeHumanityG(offered: number): number {
  const n = Math.max(0, offered);
  return 1.0 - Math.exp(-n / 4);
}

function lerpAngleRad(a: number, b: number, t: number): number {
  const diff = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + diff * t;
}

const humanity: HumanityData = loadHumanity();
let displayG = computeHumanityG(humanity.offered);
let gEase: { from: number; to: number; startSim: number } | null = null;
const G_EASE_SECONDS = 2.5;

const state = {
  flameHeight: BASE_FLAME_HEIGHT,
  windStrength: 0.28,
  windAngleDeg: 35,
  emberCount: BASE_EMBER_COUNT,
  lightIntensity: 6.4,
  lightRadius: BASE_LIGHT_RADIUS,
  heatDistortion: 1.0,
  lowQuality: startLowQuality,
  lit: startLit,
};

const container = document.getElementById('app')!;
const flameMessage = document.getElementById('flame-message')!;
const igniteHint = document.getElementById('ignite-hint')!;
const restBtn = document.getElementById('rest-btn') as HTMLButtonElement;
const restHud = document.getElementById('rest-hud')!;
const humanityCounter = document.getElementById('humanity-counter')!;
const humanityCountEl = document.getElementById('humanity-count')!;
const offerHumanityBtn = document.getElementById('offer-humanity-btn') as HTMLButtonElement;
const grantHumanityBtn = document.getElementById('grant-humanity-btn') as HTMLButtonElement;
const standUpBtn = document.getElementById('stand-up-btn') as HTMLButtonElement;
const runeModal = document.getElementById('rune-modal')!;
const runeMessageText = document.getElementById('rune-message-text')!;
const runeCloseBtn = document.getElementById('rune-close-btn') as HTMLButtonElement;
const shrinePlayerCard = document.getElementById('shrine-player-card')!;
const youtubePlayerWrap = document.getElementById('youtube-player-wrap')!;
const localTrackArt = document.getElementById('local-track-art')!;
const trackTitleEl = document.getElementById('track-title')!;
const trackArtistEl = document.getElementById('track-artist')!;
const prevTrackBtn = document.getElementById('prev-track-btn') as HTMLButtonElement;
const nextTrackBtn = document.getElementById('next-track-btn') as HTMLButtonElement;
const musicVolumeSlider = document.getElementById('music-volume-slider') as HTMLInputElement;
const cardFireSlider = document.getElementById('card-fire-slider') as HTMLInputElement;
const silenceSongBtn = document.getElementById('silence-song-btn') as HTMLButtonElement;
const recallSongBtn = document.getElementById('recall-song-btn') as HTMLButtonElement;
const audioControls = document.getElementById('audio-controls')!;
const volumeSlider = document.getElementById('volume-slider') as HTMLInputElement;
const muteBtn = document.getElementById('mute-btn')!;
const muteIconOn = document.getElementById('mute-icon-on')!;
const muteIconOff = document.getElementById('mute-icon-off')!;

const renderer = new THREE.WebGLRenderer({
  antialias: false,
  powerPreference: 'high-performance',
});
let currentPixelRatio = Math.min(window.devicePixelRatio || 1, state.lowQuality ? 1.0 : 1.5);
renderer.setPixelRatio(currentPixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
// Keep NoToneMapping here: ACES Filmic runs once in the final composite shader pass.
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x060912);
scene.fog = new THREE.FogExp2(0x060912, 0.068);

const BASE_FOV_DEG = 42;
const SWORD_TOP_Y = 2.34;
const SWORD_TOP_R = 0.29;
const FIRE_BOTTOM_Y = -0.06;
const FIRE_BOTTOM_R = 0.56;
const SCENE_HORIZ_R = 0.78;
const REST_TARGET_Y = 0.99;
const REST_EL_RAD = THREE.MathUtils.degToRad(-7.0);
const STANDING_MAX_POLAR = Math.PI * 0.485;

const camera = new THREE.PerspectiveCamera(BASE_FOV_DEG, window.innerWidth / window.innerHeight, 0.1, 60);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.05;
controls.enablePan = false;
controls.minDistance = 1.75;
controls.maxDistance = 8.0;
controls.minPolarAngle = 0.22;
controls.maxPolarAngle = STANDING_MAX_POLAR;
controls.autoRotate = !prefersReducedMotion();
controls.autoRotateSpeed = 0.35;
controls.target.set(0, 1.04, 0);

reducedMotionQuery.addEventListener('change', () => {
  if (prefersReducedMotion()) {
    controls.autoRotate = false;
  }
});

function updateCameraProjection(): void {
  const w = Math.max(1, window.innerWidth);
  const h = Math.max(1, window.innerHeight);
  const aspect = w / h;
  if (aspect >= 1.0) {
    camera.fov = BASE_FOV_DEG;
  } else {
    const baseHalfTan = Math.tan(THREE.MathUtils.degToRad(BASE_FOV_DEG * 0.5));
    const adaptedRad = 2 * Math.atan(baseHalfTan / Math.pow(aspect, 0.45));
    camera.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(adaptedRad), BASE_FOV_DEG, 58);
  }
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
}

function computeMinFramingDistance(elRad: number, targetY: number): number {
  const w = Math.max(320, window.innerWidth);
  const h = Math.max(260, window.innerHeight);
  const topMarginPx = w < 540 ? 74 : 34;
  const bottomMarginPx = 78;

  const maxNdcY = THREE.MathUtils.clamp(1 - (2 * topMarginPx) / h, 0.45, 0.88);
  const absMinNdcY = THREE.MathUtils.clamp(1 - (2 * bottomMarginPx) / h, 0.42, 0.84);
  const maxNdcX = 0.86;

  const tanHalfV = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
  const tanHalfH = Math.max(0.05, tanHalfV * camera.aspect);
  const cosEl = Math.cos(elRad);
  const sinEl = Math.sin(elRad);
  const absSinEl = Math.abs(sinEl);

  const dyTop = SWORD_TOP_Y - targetY;
  const ycTop = Math.max(0.05, dyTop * cosEl + SWORD_TOP_R * absSinEl);
  const dTop = ycTop / (maxNdcY * tanHalfV) + dyTop * sinEl + SWORD_TOP_R * cosEl;

  const dyBot = FIRE_BOTTOM_Y - targetY;
  const ycBot = Math.max(0.05, -dyBot * cosEl + FIRE_BOTTOM_R * absSinEl);
  const dBot = ycBot / (absMinNdcY * tanHalfV) + dyBot * sinEl + FIRE_BOTTOM_R * cosEl;

  const maxHorizDy = Math.max(Math.abs(1.68 - targetY), Math.abs(0.25 - targetY));
  const dHoriz = SCENE_HORIZ_R / (maxNdcX * tanHalfH) + maxHorizDy * absSinEl + SCENE_HORIZ_R * cosEl;

  return Math.max(2.4, dTop, dBot, dHoriz);
}

function applyRestControlLimits(targetY: number, minDist: number): void {
  controls.minDistance = minDist;
  controls.maxDistance = Math.max(minDist + 2.0, 6.8);
  const minCosPhi = THREE.MathUtils.clamp((0.32 - targetY) / Math.max(1.5, minDist), -0.32, -0.02);
  controls.maxPolarAngle = Math.max(STANDING_MAX_POLAR, Math.acos(minCosPhi));
}

function applyStandingControlLimits(): void {
  controls.minDistance = 1.75;
  controls.maxDistance = 8.0;
  controls.maxPolarAngle = STANDING_MAX_POLAR;
}

function applyCameraPoseRad(azRad: number, elRad: number, dist: number, targetY: number): void {
  controls.target.set(0, targetY, 0);
  const horiz = Math.cos(elRad) * dist;
  camera.position.set(
    Math.sin(azRad) * horiz,
    targetY + Math.sin(elRad) * dist,
    Math.cos(azRad) * horiz
  );
  controls.update();
}

function getCurrentCameraPose(): CameraPose {
  const dx = camera.position.x - controls.target.x;
  const dy = camera.position.y - controls.target.y;
  const dz = camera.position.z - controls.target.z;
  const dist = Math.max(0.1, Math.hypot(dx, dy, dz));
  const azRad = Math.atan2(dx, dz);
  const elRad = Math.asin(THREE.MathUtils.clamp(dy / dist, -1, 1));
  return { azRad, elRad, dist, targetY: controls.target.y };
}

function setCameraSpherical(azDeg: number, elDeg: number, dist: number, targetY = 1.04): void {
  applyCameraPoseRad(
    THREE.MathUtils.degToRad(azDeg),
    THREE.MathUtils.degToRad(elDeg),
    dist,
    targetY
  );
}

updateCameraProjection();
const initAzDeg = Number(params.get('az') ?? 16);
const initElDeg = Number(params.get('el') ?? 11);
const initTargetY = Number(params.get('targetY') ?? 1.04);
const initMinDist = computeMinFramingDistance(THREE.MathUtils.degToRad(initElDeg), initTargetY);
const initDist = params.has('dist') ? Number(params.get('dist')) : Math.max(3.55, initMinDist);
setCameraSpherical(initAzDeg, initElDeg, initDist, initTargetY);

// Scene modules
const environment = new BonfireEnvironment();
scene.add(environment.group);

let guiRootEl: HTMLElement | null = null;
function pushElementRect(out: UIRect[], el: HTMLElement | null): void {
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.width > 0 && r.height > 0) {
    out.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  }
}

function getUIRects(): UIRect[] {
  const rects: UIRect[] = [];
  // Keep bottom-center stand-up / rest buttons clear both standing and resting
  pushElementRect(rects, standUpBtn);
  pushElementRect(rects, restBtn);
  // Keep rest HUD clear during rest (and pre-reserve top-left when lit so runes don't spawn under it)
  if (resting || state.lit) {
    pushElementRect(rects, restHud);
  }
  // Keep music card / recall button clear whenever available
  if (!shrinePlayerCard.classList.contains('is-unavailable')) {
    pushElementRect(rects, shrinePlayerCard);
  }
  if (recallSongBtn.classList.contains('is-available')) {
    pushElementRect(rects, recallSongBtn);
  }
  // Keep bottom-right fire audio pill clear when visible
  if (!resting || document.body.classList.contains('is-song-inactive')) {
    pushElementRect(rects, audioControls);
  }
  if (isDebug && !resting) {
    pushElementRect(rects, guiRootEl);
  }
  return rects;
}

const messages = new BonfireMessages(environment.group, {
  camera,
  getUIRects,
});
scene.add(messages.group);

const sword = new CoiledSword();
scene.add(sword.group);

const fire = new BonfireFlames();
scene.add(fire.group);

const embers = new BonfireEmbers();
scene.add(embers.group);

const audio = new BonfireAudio();
const shrineMusic = new ShrineMusicPlayer({
  tracks: MUSIC_TRACKS,
  ytWrapEl: youtubePlayerWrap,
  artEl: localTrackArt,
  titleEl: trackTitleEl,
  artistEl: trackArtistEl,
  prevBtnEl: prevTrackBtn,
  nextBtnEl: nextTrackBtn,
  cardEl: shrinePlayerCard,
  recallBtnEl: recallSongBtn,
});
musicVolumeSlider.value = String(shrineMusic.getVolume());

for (const el of [shrinePlayerCard, recallSongBtn]) {
  for (const evName of ['pointerdown', 'pointerup', 'click'] as const) {
    el.addEventListener(evName, (e) => e.stopPropagation());
  }
}
prevTrackBtn.addEventListener('click', () => {
  shrineMusic.prevTrack();
});
nextTrackBtn.addEventListener('click', () => {
  shrineMusic.nextTrack();
});
musicVolumeSlider.addEventListener('input', () => {
  shrineMusic.setVolume(Number(musicVolumeSlider.value));
});
silenceSongBtn.addEventListener('click', () => {
  shrineMusic.silence();
  messages.refreshLayout();
});
recallSongBtn.addEventListener('click', () => {
  shrineMusic.restore();
  messages.refreshLayout();
});

const post = new PostProcessing(renderer, scene, camera, window.innerWidth, window.innerHeight);

// Ignition & rest timeline state
let ignition = state.lit ? 1.0 : 0.0;
let ignitingFrom: number | null = null;
let ignitionStartTime = 0;
let extinguishing = false;
let resting = false;
let restSettleTimer: number | null = null;
let restAccumMs = 0;
let messageRevealAccumMs = 0;
let openRuneId = -1;
let lastRestTickMs = performance.now();
let gainPulseTimer: number | null = null;
let messageTimer: number | null = null;
let lastInteractionTime = -999;

let standingPose: Omit<CameraPose, 'azRad'> = {
  elRad: THREE.MathUtils.degToRad(initElDeg),
  dist: initDist,
  targetY: initTargetY,
};
let cameraTransition: {
  from: CameraPose;
  to: CameraPose;
  startSimTime: number;
  duration: number;
  startSlack: number;
} | null = null;

let flameHeightCtrl: { updateDisplay: () => void } | null = null;
let emberCountCtrl: { updateDisplay: () => void } | null = null;

const clock = new THREE.Clock();
let simTime = 0;
let frameIndex = 0;

function applyQuality(): void {
  currentPixelRatio = Math.min(window.devicePixelRatio || 1, state.lowQuality ? 1.0 : 1.5);
  renderer.setPixelRatio(currentPixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.setSize(window.innerWidth, window.innerHeight, currentPixelRatio);
  post.setLowQuality(state.lowQuality);
  embers.setLowQuality(state.lowQuality);
  fire.setParams({
    flameHeight: state.flameHeight,
    windStrength: state.windStrength,
    windAngleDeg: state.windAngleDeg,
    lightIntensity: state.lightIntensity * (1.0 + 0.6 * displayG),
    lightRadius: state.lightRadius,
    lowQuality: state.lowQuality,
  });
}

function applyHumanityScaling(): void {
  const g = displayG;
  state.flameHeight = Number((BASE_FLAME_HEIGHT * (1.0 + 0.8 * g)).toFixed(4));
  state.lightRadius = Number((BASE_LIGHT_RADIUS * (1.0 + 0.6 * g)).toFixed(3));
  state.emberCount = Math.round(BASE_EMBER_COUNT * (1.0 + 0.8 * g));

  fire.setParams({
    flameHeight: state.flameHeight,
    lightRadius: state.lightRadius,
    lightIntensity: state.lightIntensity * (1.0 + 0.6 * g),
  });
  fire.setFlameWidth(1.0 + 0.3 * g);
  embers.setCount(state.emberCount);
  flameHeightCtrl?.updateDisplay();
  emberCountCtrl?.updateDisplay();
}

function syncHumanityUI(): void {
  humanityCountEl.textContent = String(humanity.held);
  offerHumanityBtn.disabled = humanity.held < 1;
  restBtn.classList.toggle('visible', state.lit && !resting);
  document.body.classList.toggle('is-resting', resting);
}

function grantHumanity(amount: number): void {
  if (amount <= 0) return;
  humanity.held += amount;
  saveHumanity(humanity);
  syncHumanityUI();

  if (!prefersReducedMotion()) {
    humanityCounter.classList.remove('gained');
    void humanityCounter.offsetWidth;
    humanityCounter.classList.add('gained');
    if (gainPulseTimer !== null) window.clearTimeout(gainPulseTimer);
    gainPulseTimer = window.setTimeout(() => {
      humanityCounter.classList.remove('gained');
      gainPulseTimer = null;
    }, 700);
  }
}

function offerHumanity(): void {
  if (!resting || !state.lit || humanity.held < 1) return;
  humanity.held -= 1;
  humanity.offered += 1;
  saveHumanity(humanity);
  gEase = { from: displayG, to: computeHumanityG(humanity.offered), startSim: simTime };
  syncHumanityUI();

  fire.triggerFlare(simTime, prefersReducedMotion() ? 0.45 : 1.0);
  embers.triggerBurst(simTime);
  audio.playOfferingWhoosh();
}

function enterRest(): void {
  if (!state.lit || resting) return;
  audio.unlock();

  const cur = getCurrentCameraPose();
  standingPose = {
    elRad: THREE.MathUtils.clamp(cur.elRad, THREE.MathUtils.degToRad(6), THREE.MathUtils.degToRad(68)),
    dist: THREE.MathUtils.clamp(cur.dist, 2.5, 8.0),
    targetY: cur.targetY,
  };

  resting = true;
  lastRestTickMs = performance.now();
  if (restSettleTimer !== null) {
    window.clearTimeout(restSettleTimer);
    restSettleTimer = null;
  }
  document.body.classList.remove('is-rest-settled');

  const restDist = computeMinFramingDistance(REST_EL_RAD, REST_TARGET_Y);
  controls.minDistance = 1.75;
  controls.maxDistance = Math.max(8.0, restDist + 2.0);
  controls.maxPolarAngle = Math.PI * 0.58;
  controls.autoRotateSpeed = 0.16;

  const target: CameraPose = {
    azRad: cur.azRad + THREE.MathUtils.degToRad(6),
    elRad: REST_EL_RAD,
    dist: restDist,
    targetY: REST_TARGET_Y,
  };

  if (prefersReducedMotion()) {
    cameraTransition = null;
    controls.enabled = true;
    controls.autoRotate = false;
    applyCameraPoseRad(target.azRad, target.elRad, target.dist, target.targetY);
    applyRestControlLimits(REST_TARGET_Y, restDist);
    document.body.classList.add('is-rest-settled');
    shrineMusic.setResting(true, { delayFadeMs: 0 });
    shrineMusic.setCardVisible(true);
    messages.refreshLayout();
  } else {
    const startSlack = Math.max(0, computeMinFramingDistance(cur.elRad, cur.targetY) - cur.dist);
    controls.enabled = false;
    controls.autoRotate = false;
    cameraTransition = {
      from: cur,
      to: target,
      startSimTime: simTime,
      duration: 1.85,
      startSlack,
    };
    shrineMusic.setResting(true, { delayFadeMs: 1450 });
    restSettleTimer = window.setTimeout(() => {
      restSettleTimer = null;
      if (resting) {
        document.body.classList.add('is-rest-settled');
        shrineMusic.setCardVisible(true);
        messages.refreshLayout();
      }
    }, 1850);
  }
  syncHumanityUI();
}

function exitRest(): void {
  if (!resting) return;
  resting = false;
  if (restSettleTimer !== null) {
    window.clearTimeout(restSettleTimer);
    restSettleTimer = null;
  }
  document.body.classList.remove('is-rest-settled');
  shrineMusic.setCardVisible(false);
  shrineMusic.setResting(false);
  messages.refreshLayout();

  const cur = getCurrentCameraPose();
  const standMinDist = computeMinFramingDistance(standingPose.elRad, standingPose.targetY);
  const targetDist = Math.max(standingPose.dist, standMinDist);

  controls.minDistance = 1.75;
  controls.maxDistance = Math.max(8.0, targetDist + 1.5);
  controls.maxPolarAngle = Math.PI * 0.58;
  controls.autoRotateSpeed = 0.35;

  const target: CameraPose = {
    azRad: cur.azRad,
    elRad: standingPose.elRad,
    dist: targetDist,
    targetY: standingPose.targetY,
  };

  if (prefersReducedMotion()) {
    cameraTransition = null;
    controls.enabled = true;
    applyCameraPoseRad(target.azRad, target.elRad, target.dist, target.targetY);
    applyStandingControlLimits();
  } else {
    const startSlack = Math.max(0, computeMinFramingDistance(cur.elRad, cur.targetY) - cur.dist);
    controls.enabled = false;
    controls.autoRotate = false;
    cameraTransition = {
      from: cur,
      to: target,
      startSimTime: simTime,
      duration: 1.45,
      startSlack,
    };
  }
  syncHumanityUI();
}

function showFlameMessage(): void {
  if (messageTimer !== null) window.clearTimeout(messageTimer);
  flameMessage.classList.add('visible');
  messageTimer = window.setTimeout(() => {
    flameMessage.classList.remove('visible');
    messageTimer = null;
  }, 4800);
}

function updateHintVisibility(): void {
  if (state.lit || ignitingFrom !== null) {
    igniteHint.classList.add('hidden');
  } else {
    igniteHint.classList.remove('hidden');
  }
}

function igniteBonfire(): void {
  if (state.lit && ignitingFrom === null) return;
  state.lit = true;
  extinguishing = false;
  ignitingFrom = ignition;
  ignitionStartTime = simTime;
  embers.triggerBurst(simTime);
  audio.ignite();
  updateHintVisibility();
  syncHumanityUI();
  showFlameMessage();
}

function extinguishBonfire(): void {
  if (resting) {
    exitRest();
  }
  state.lit = false;
  ignitingFrom = null;
  extinguishing = true;
  audio.extinguish();
  flameMessage.classList.remove('visible');
  if (messageTimer !== null) {
    window.clearTimeout(messageTimer);
    messageTimer = null;
  }
  updateHintVisibility();
  syncHumanityUI();
}

// Initial state sync
fire.setIgnition(ignition);
applyHumanityScaling();
post.setHeatDistortionMultiplier(state.heatDistortion);
applyQuality();
updateHintVisibility();
syncHumanityUI();
if (state.lit) {
  audio.ignite();
}

function openRuneMessage(id: number, text: string): void {
  openRuneId = id;
  messages.markRead(id);
  messages.setActiveId(id);
  runeMessageText.textContent = text;
  runeModal.classList.add('visible');
}

function closeRuneMessage(): void {
  if (openRuneId === -1 && !runeModal.classList.contains('visible')) return;
  openRuneId = -1;
  messages.setActiveId(-1);
  runeModal.classList.remove('visible');
}

// Rest & humanity HUD wiring
for (const el of [restBtn, restHud, standUpBtn, runeModal]) {
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  el.addEventListener('pointerup', (e) => e.stopPropagation());
  el.addEventListener('click', (e) => e.stopPropagation());
}

restBtn.addEventListener('click', () => enterRest());
standUpBtn.addEventListener('click', () => exitRest());
offerHumanityBtn.addEventListener('click', () => offerHumanity());
runeCloseBtn.addEventListener('click', () => closeRuneMessage());

if (isDebug) {
  grantHumanityBtn.hidden = false;
  grantHumanityBtn.addEventListener('click', () => grantHumanity(10));
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (runeModal.classList.contains('visible')) {
      e.preventDefault();
      closeRuneMessage();
    } else if (resting) {
      e.preventDefault();
      exitRest();
    }
  }
});

document.addEventListener('visibilitychange', () => {
  lastRestTickMs = performance.now();
});

// Unlock Web Audio on first user gesture (also starts ?lit=1 sessions)
function handleFirstGesture(): void {
  audio.unlock();
  if (audio.isUnlocked()) {
    window.removeEventListener('pointerdown', handleFirstGesture);
    window.removeEventListener('keydown', handleFirstGesture);
  }
}
window.addEventListener('pointerdown', handleFirstGesture, { passive: true });
window.addEventListener('keydown', handleFirstGesture, { passive: true });

// Volume slider & mute button
function syncAudioUI(): void {
  const muted = audio.isMuted() || audio.getVolume() === 0;
  muteIconOn.style.display = muted ? 'none' : 'block';
  muteIconOff.style.display = muted ? 'block' : 'none';
  muteBtn.setAttribute('aria-pressed', String(muted));
  audioControls.classList.toggle('is-muted', muted);
  volumeSlider.value = String(audio.getVolume());
  cardFireSlider.value = String(audio.isMuted() ? 0 : audio.getVolume());
}
syncAudioUI();

audioControls.addEventListener('pointerdown', (e) => e.stopPropagation());
audioControls.addEventListener('pointerup', (e) => e.stopPropagation());
audioControls.addEventListener('click', (e) => e.stopPropagation());

volumeSlider.addEventListener('input', () => {
  audio.unlock();
  audio.setVolume(Number(volumeSlider.value));
  syncAudioUI();
});
cardFireSlider.addEventListener('input', () => {
  const v = Number(cardFireSlider.value);
  audio.unlock();
  if (v === 0 && audio.isMuted()) {
    audio.setMuted(false);
  }
  audio.setVolume(v);
  syncAudioUI();
});
muteBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  audio.toggleMute();
  syncAudioUI();
});

// Idle auto-rotate pause/resume
let autoRotateLockedOff = false;
controls.addEventListener('start', () => {
  controls.autoRotate = false;
  lastInteractionTime = simTime;
});
controls.addEventListener('end', () => {
  lastInteractionTime = simTime;
});

// Raycasting for clicking / tapping / hovering the coiled sword
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
const activePointers = new Set<number>();
let multiTouchGesture = false;
let pointerDownPos = { x: 0, y: 0 };

function updatePointerNDC(clientX: number, clientY: number): void {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  activePointers.add(e.pointerId);
  if (activePointers.size > 1) {
    multiTouchGesture = true;
  }
  pointerDownPos = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  updatePointerNDC(e.clientX, e.clientY);
  raycaster.setFromCamera(pointerNDC, camera);
  const runeHit = messages.raycast(raycaster);
  const swordHits = !resting ? raycaster.intersectObject(sword.hitbox, false) : [];
  if (runeHit && (swordHits.length === 0 || runeHit.distance <= swordHits[0].distance)) {
    messages.setHoveredId(runeHit.id);
    renderer.domElement.style.cursor = 'pointer';
  } else if (swordHits.length > 0) {
    messages.setHoveredId(-1);
    renderer.domElement.style.cursor = 'pointer';
  } else {
    messages.setHoveredId(-1);
    renderer.domElement.style.cursor = 'grab';
  }
});

renderer.domElement.addEventListener('pointercancel', (e) => {
  activePointers.delete(e.pointerId);
  if (activePointers.size === 0) {
    multiTouchGesture = false;
  }
});

renderer.domElement.addEventListener('pointerup', (e) => {
  const wasMultiTouch = multiTouchGesture;
  activePointers.delete(e.pointerId);
  if (activePointers.size === 0) {
    multiTouchGesture = false;
  }
  if (wasMultiTouch) return;

  const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  const maxTapMove = e.pointerType === 'touch' ? 16 : 6;
  if (moved > maxTapMove) return;

  updatePointerNDC(e.clientX, e.clientY);
  raycaster.setFromCamera(pointerNDC, camera);
  const runeHit = messages.raycast(raycaster);
  const swordHits = !resting ? raycaster.intersectObject(sword.hitbox, false) : [];
  if (runeHit && (swordHits.length === 0 || runeHit.distance <= swordHits[0].distance)) {
    if (openRuneId === runeHit.id && runeModal.classList.contains('visible')) {
      closeRuneMessage();
    } else {
      openRuneMessage(runeHit.id, runeHit.message);
    }
  } else if (swordHits.length > 0) {
    if (!state.lit) {
      igniteBonfire();
    } else if (!resting) {
      enterRest();
    }
  } else if (runeModal.classList.contains('visible')) {
    closeRuneMessage();
  }
});

// Debug panel (lil-gui) — only visible with ?debug in URL
const gui = new GUI({ title: 'Bonfire Controls', width: 250 });
guiRootEl = gui.domElement;
flameHeightCtrl = gui.add(state, 'flameHeight', 0.4, 2.0, 0.05).name('Flame Height').onChange(() => {
  fire.setParams({ flameHeight: state.flameHeight });
});
gui.add(state, 'windStrength', 0.0, 1.5, 0.02).name('Wind Strength').onChange(() => {
  fire.setParams({ windStrength: state.windStrength });
});
gui.add(state, 'windAngleDeg', 0, 360, 1).name('Wind Direction').onChange(() => {
  fire.setParams({ windAngleDeg: state.windAngleDeg });
});
emberCountCtrl = gui.add(state, 'emberCount', 40, 600, 10).name('Ember Count').onChange(() => {
  embers.setCount(state.emberCount);
});
gui.add(state, 'lightIntensity', 0.0, 12.0, 0.1).name('Light Intensity').onChange(() => {
  fire.setParams({ lightIntensity: state.lightIntensity * (1.0 + 0.6 * displayG) });
});
gui.add(state, 'heatDistortion', 0.0, 2.0, 0.05).name('Heat Distortion').onChange(() => {
  post.setHeatDistortionMultiplier(state.heatDistortion);
});
const lowQualityCtrl = gui.add(state, 'lowQuality').name('Low Quality').onChange(() => {
  applyQuality();
});
const actions = {
  toggleFire: () => {
    if (state.lit) extinguishBonfire();
    else igniteBonfire();
  },
  grantHumanity: () => grantHumanity(10),
  revealRune: () => {
    const replacedId = messages.advanceRune(simTime);
    if (replacedId !== null && replacedId === openRuneId) {
      closeRuneMessage();
    }
  },
};
gui.add(actions, 'toggleFire').name('Ignite / Extinguish');
gui.add(actions, 'grantHumanity').name('Grant +10 Humanity');
gui.add(actions, 'revealRune').name('Reveal Next Rune');
if (!isDebug) {
  gui.hide();
}

// Resize handling
window.addEventListener('resize', () => {
  updateCameraProjection();
  applyQuality();

  if (cameraTransition !== null) {
    const toMin = computeMinFramingDistance(cameraTransition.to.elRad, cameraTransition.to.targetY);
    cameraTransition.to.dist = resting
      ? toMin
      : Math.max(standingPose.dist, toMin);
  } else if (resting) {
    const cur = getCurrentCameraPose();
    const reqDist = computeMinFramingDistance(cur.elRad, cur.targetY);
    applyRestControlLimits(cur.targetY, reqDist);
    if (cur.dist < reqDist) {
      applyCameraPoseRad(cur.azRad, cur.elRad, reqDist, cur.targetY);
    }
  }
  messages.refreshLayout();
});

// Debug helpers for verification scripts
declare global {
  interface Window {
    __bonfireDebug?: {
      setCamera: (azDeg: number, elDeg: number, dist: number, targetY?: number) => void;
      ignite: () => void;
      extinguish: () => void;
      setLowQuality: (low: boolean) => void;
      getSwordScreenPos: () => { x: number; y: number };
      getState: () => {
        lit: boolean;
        ignition: number;
        resting: boolean;
        heldHumanity: number;
        offeredHumanity: number;
        revealedMessages: number;
        lowQuality: boolean;
        messageVisible: boolean;
      };
      getRendererInfo: () => string;
      measureFPS: (durationMs?: number) => Promise<{ fps: number; frames: number; durationMs: number }>;
    };
  }
}

const heatPos = new THREE.Vector3();
const swordScreenVec = new THREE.Vector3();

window.__bonfireDebug = {
  setCamera: (azDeg, elDeg, dist, targetY = 0.72) => {
    cameraTransition = null;
    controls.enabled = true;
    applyStandingControlLimits();
    autoRotateLockedOff = true;
    controls.autoRotate = false;
    setCameraSpherical(azDeg, elDeg, dist, targetY);
  },
  ignite: () => igniteBonfire(),
  extinguish: () => extinguishBonfire(),
  setLowQuality: (low: boolean) => {
    state.lowQuality = low;
    lowQualityCtrl.updateDisplay();
    applyQuality();
  },
  getSwordScreenPos: () => {
    sword.group.updateMatrixWorld(true);
    sword.getScreenAnchorWorldPos(swordScreenVec).project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + (swordScreenVec.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-swordScreenVec.y * 0.5 + 0.5) * rect.height,
    };
  },
  getState: () => ({
    lit: state.lit,
    ignition: Number(ignition.toFixed(3)),
    resting,
    heldHumanity: humanity.held,
    offeredHumanity: humanity.offered,
    revealedMessages: messages.getRevealedCount(),
    lowQuality: state.lowQuality,
    messageVisible: flameMessage.classList.contains('visible'),
  }),
  getRendererInfo: () => {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      return `${gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)} | ${gl.getParameter(gl.VERSION)}`;
    }
    return String(gl.getParameter(gl.RENDERER));
  },
  measureFPS: (durationMs = 3500) =>
    new Promise((resolve) => {
      let frames = 0;
      const start = performance.now();
      const tick = () => {
        frames++;
        const elapsed = performance.now() - start;
        if (elapsed >= durationMs) {
          resolve({
            fps: Number(((frames * 1000) / elapsed).toFixed(1)),
            frames,
            durationMs: Math.round(elapsed),
          });
        } else {
          requestAnimationFrame(tick);
        }
      };
      requestAnimationFrame(tick);
    }),
};

function animate(): void {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  simTime += dt;

  // Smooth ~2.0s ignition curve with subtle initial flare
  if (ignitingFrom !== null) {
    const elapsed = simTime - ignitionStartTime;
    const u = THREE.MathUtils.clamp(elapsed / 2.0, 0, 1);
    const eased = 1.0 - Math.pow(1.0 - u, 2.8);
    const flare = Math.sin(u * Math.PI) * 0.14 * (1 - u * 0.5);
    ignition = THREE.MathUtils.clamp(THREE.MathUtils.lerp(ignitingFrom, 1.0, eased) + flare * 0.45, 0, 1);
    if (u >= 1.0) {
      ignition = 1.0;
      ignitingFrom = null;
    }
  } else if (extinguishing) {
    ignition = Math.max(0, ignition - dt * 1.15);
    if (ignition <= 0.001) {
      ignition = 0;
      extinguishing = false;
    }
  }

  // Gain 1 humanity every 60s and add/replace 1 rune every 60s while resting with tab visible
  const nowMs = performance.now();
  const stepMs = Math.min(Math.max(0, nowMs - lastRestTickMs), 1000);
  lastRestTickMs = nowMs;
  if (resting && state.lit && document.visibilityState === 'visible') {
    restAccumMs += stepMs;
    while (restAccumMs >= HUMANITY_GAIN_MS) {
      restAccumMs -= HUMANITY_GAIN_MS;
      grantHumanity(1);
    }
    if (messages.canAdvance()) {
      messageRevealAccumMs += stepMs;
      while (messageRevealAccumMs >= MESSAGE_REVEAL_MS && messages.canAdvance()) {
        messageRevealAccumMs -= MESSAGE_REVEAL_MS;
        const replacedId = messages.advanceRune(simTime);
        if (replacedId !== null && replacedId === openRuneId) {
          closeRuneMessage();
        }
      }
    } else {
      messageRevealAccumMs = 0;
    }
  }

  // Smooth camera settle / stand-up transition
  if (cameraTransition !== null) {
    const u = THREE.MathUtils.clamp(
      (simTime - cameraTransition.startSimTime) / cameraTransition.duration,
      0,
      1
    );
    const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    const az = lerpAngleRad(cameraTransition.from.azRad, cameraTransition.to.azRad, e);
    const el = THREE.MathUtils.lerp(cameraTransition.from.elRad, cameraTransition.to.elRad, e);
    const targetY = THREE.MathUtils.lerp(cameraTransition.from.targetY, cameraTransition.to.targetY, e);
    const lerpedDist = THREE.MathUtils.lerp(cameraTransition.from.dist, cameraTransition.to.dist, e);
    const minAllowedDist = computeMinFramingDistance(el, targetY) - (1 - e) * cameraTransition.startSlack;
    const dist = Math.max(lerpedDist, minAllowedDist);

    controls.maxDistance = Math.max(8.0, dist + 2.0);
    applyCameraPoseRad(az, el, dist, targetY);

    if (u >= 1) {
      cameraTransition = null;
      controls.enabled = true;
      lastInteractionTime = simTime;
      if (resting) {
        const minRestDist = computeMinFramingDistance(el, targetY);
        applyRestControlLimits(targetY, minRestDist);
        if (restSettleTimer !== null) {
          window.clearTimeout(restSettleTimer);
          restSettleTimer = null;
        }
        document.body.classList.add('is-rest-settled');
        shrineMusic.setCardVisible(true);
        messages.refreshLayout();
      } else {
        applyStandingControlLimits();
      }
    }
  } else {
    if (resting) {
      const cur = getCurrentCameraPose();
      applyRestControlLimits(cur.targetY, computeMinFramingDistance(cur.elRad, cur.targetY));
    }
    // Resume slow idle auto-rotate after 4s of inactivity
    if (
      !prefersReducedMotion() &&
      !autoRotateLockedOff &&
      !controls.autoRotate &&
      simTime - lastInteractionTime > 4.0
    ) {
      controls.autoRotate = true;
    }
    controls.update();
  }

  if (gEase !== null) {
    const u = THREE.MathUtils.clamp((simTime - gEase.startSim) / G_EASE_SECONDS, 0, 1);
    const eased = 1.0 - Math.pow(1.0 - u, 3);
    displayG = THREE.MathUtils.lerp(gEase.from, gEase.to, eased);
    applyHumanityScaling();
    if (u >= 1) gEase = null;
  }

  fire.setIgnition(ignition);
  fire.update(simTime);
  embers.update(simTime, ignition, fire.getWindVector(), currentPixelRatio);
  sword.update(simTime, ignition);
  environment.update(simTime, ignition);
  messages.update(simTime, prefersReducedMotion());

  fire.getHeatPlumeWorldPosition(heatPos);
  post.update(simTime, camera, heatPos, ignition);
  if (frameIndex++ % (state.lowQuality ? 3 : 2) === 0) {
    renderer.shadowMap.needsUpdate = true;
  }
  post.render();
}

animate();
