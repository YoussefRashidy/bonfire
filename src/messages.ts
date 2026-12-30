/// <reference types="vite/client" />

import * as THREE from 'three';

const DECK_STORAGE_KEY = 'bonfire-message-deck';
const INITIAL_RUNE_COUNT = 3;
const MAX_ACTIVE_RUNES = 6;
const RUNE_WIDTH = 0.62;
const RUNE_DEPTH = 0.26;
const RUNE_SEG_X = 10;
const RUNE_SEG_Z = 5;
const RUNE_REVEAL_SECONDS = 1.4;
const FLOOR_MESH_NAMES = new Set(['BrokenStoneFloor', 'AshMound', 'GapGravelBed']);

const PAD_RINGS: Array<{ radius: number; count: number; offsetDeg: number }> = [
  { radius: 1.56, count: 14, offsetDeg: 0 },
  { radius: 1.82, count: 16, offsetDeg: 11.25 },
  { radius: 2.10, count: 16, offsetDeg: 5.6 },
  { radius: 2.38, count: 18, offsetDeg: 15 },
];

export interface UIRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface MessagesPlacementContext {
  camera: THREE.PerspectiveCamera;
  getUIRects: () => UIRect[];
}

export interface RuneHit {
  id: number;
  message: string;
  distance: number;
}

interface SavedDeckState {
  order: string[];
  position: number;
  lastShown: string | null;
}

interface FloorPad {
  padIndex: number;
  angleRad: number;
  radius: number;
  cx: number;
  cz: number;
  yaw: number;
  centerY: number;
  heights: Float32Array;
}

interface ActiveRune {
  id: number;
  padIndex: number;
  message: string;
  mesh: THREE.Mesh;
  hitbox: THREE.Mesh;
  material: THREE.ShaderMaterial;
  texture: THREE.CanvasTexture;
  read: boolean;
  readSeq: number;
  dimValue: number;
  revealValue: number;
  revealStartTime: number;
  instantReveal: boolean;
  hoverValue: number;
}

function buildAssetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const normalizedPath = relativePath.replace(/^\/+/, '');
  return `${normalizedBase}${normalizedPath}`;
}

function fisherYatesShuffle<T>(items: readonly T[]): T[] {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function createReshuffledOrder(all: readonly string[], avoidFirst: string | null): string[] {
  const next = fisherYatesShuffle(all);
  if (next.length > 1 && avoidFirst !== null && next[0] === avoidFirst) {
    const swapIdx = 1 + Math.floor(Math.random() * (next.length - 1));
    const tmp = next[0];
    next[0] = next[swapIdx];
    next[swapIdx] = tmp;
  }
  return next;
}

function isSameMultiset(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const counts = new Map<string, number>();
  for (const s of a) counts.set(s, (counts.get(s) ?? 0) + 1);
  for (const s of b) {
    const c = counts.get(s);
    if (!c) return false;
    if (c === 1) counts.delete(s);
    else counts.set(s, c - 1);
  }
  return counts.size === 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawRuneGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  h: number,
  rng: () => number
): void {
  const w = h * (0.42 + rng() * 0.24);
  const top = cy - h * 0.5;
  const bot = cy + h * 0.5;
  const mid = cy + (rng() - 0.5) * h * 0.14;
  const left = cx - w * 0.5;
  const right = cx + w * 0.5;
  const kind = Math.floor(rng() * 7);

  ctx.beginPath();
  if (kind === 0) {
    ctx.moveTo(cx, top);
    ctx.lineTo(cx, bot);
    ctx.moveTo(cx, top + h * 0.2);
    ctx.lineTo(right, top + h * 0.04);
    ctx.moveTo(cx, mid);
    ctx.lineTo(left, mid - h * 0.22);
    if (rng() > 0.4) {
      ctx.moveTo(cx, mid + h * 0.12);
      ctx.lineTo(right, bot - h * 0.12);
    }
  } else if (kind === 1) {
    ctx.moveTo(left, bot);
    ctx.lineTo(cx, top);
    ctx.lineTo(right, bot);
    if (rng() > 0.35) {
      ctx.moveTo(left + w * 0.2, mid + h * 0.1);
      ctx.lineTo(right - w * 0.2, mid + h * 0.1);
    }
  } else if (kind === 2) {
    ctx.moveTo(cx, top + h * 0.06);
    ctx.lineTo(right, cy);
    ctx.lineTo(cx, bot - h * 0.06);
    ctx.lineTo(left, cy);
    ctx.closePath();
    if (rng() > 0.45) {
      ctx.moveTo(cx, top);
      ctx.lineTo(cx, bot);
    }
  } else if (kind === 3) {
    ctx.moveTo(cx, mid);
    ctx.lineTo(cx, bot);
    ctx.moveTo(left, top + h * 0.1);
    ctx.lineTo(cx, mid);
    ctx.lineTo(right, top + h * 0.1);
    if (rng() > 0.5) {
      ctx.moveTo(cx, top);
      ctx.lineTo(cx, mid);
    }
  } else if (kind === 4) {
    ctx.moveTo(left, top + h * 0.08);
    ctx.lineTo(right, bot - h * 0.08);
    ctx.moveTo(right, top + h * 0.08);
    ctx.lineTo(left, bot - h * 0.08);
    if (rng() > 0.5) {
      ctx.moveTo(cx, top);
      ctx.lineTo(cx, top + h * 0.22);
    }
  } else if (kind === 5) {
    ctx.moveTo(left + w * 0.12, top);
    ctx.lineTo(left + w * 0.12, bot);
    ctx.moveTo(right - w * 0.12, top + h * 0.08);
    ctx.lineTo(right - w * 0.12, bot);
    ctx.moveTo(left + w * 0.12, mid - h * 0.12);
    ctx.lineTo(right - w * 0.12, mid + h * 0.12);
  } else {
    ctx.moveTo(cx - w * 0.1, top);
    ctx.lineTo(cx - w * 0.1, bot);
    ctx.moveTo(cx - w * 0.1, top + h * 0.15);
    ctx.quadraticCurveTo(right + w * 0.16, cy, cx - w * 0.1, bot - h * 0.15);
  }
  ctx.stroke();

  if (rng() > 0.72) {
    ctx.beginPath();
    ctx.arc(cx + (rng() - 0.5) * w * 0.3, top - 6, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function createRuneTexture(seedIndex: number): THREE.CanvasTexture {
  const width = 512;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const rng = mulberry32(seedIndex * 7919 + 137);

  const coreCanvas = document.createElement('canvas');
  coreCanvas.width = width;
  coreCanvas.height = height;
  const coreCtx = coreCanvas.getContext('2d')!;

  const drawInscription = (target: CanvasRenderingContext2D, lineWidth: number, blur: number) => {
    const r = mulberry32(seedIndex * 7919 + 137);
    target.clearRect(0, 0, width, height);
    target.strokeStyle = '#ffffff';
    target.fillStyle = '#ffffff';
    target.lineCap = 'round';
    target.lineJoin = 'round';
    target.lineWidth = lineWidth;
    target.shadowColor = '#ffffff';
    target.shadowBlur = blur;

    target.beginPath();
    target.moveTo(46, 128);
    target.lineTo(84, 128);
    target.moveTo(width - 84, 128);
    target.lineTo(width - 46, 128);
    target.moveTo(118, 52);
    target.lineTo(width - 118, 52);
    target.moveTo(126, 204);
    target.lineTo(width - 126, 204);
    target.stroke();

    const rows = [
      { y: 94, h: 42 },
      { y: 164, h: 40 },
    ];
    for (const row of rows) {
      let x = 94 + r() * 14;
      const xMax = 418;
      const count = 11 + Math.floor(r() * 5);
      for (let i = 0; i < count && x < xMax; i++) {
        drawRuneGlyph(target, x, row.y + (r() - 0.5) * 4, row.h * (0.9 + r() * 0.16), r);
        const isWordGap = r() > 0.78;
        x += (isWordGap ? 36 : 24) + r() * 8;
      }
    }
  };

  drawInscription(coreCtx, 4.2 + rng() * 1.1, 2.5);
  drawInscription(ctx, 8.0, 14.0);

  const coreData = coreCtx.getImageData(0, 0, width, height).data;
  const haloImg = ctx.getImageData(0, 0, width, height);
  const haloData = haloImg.data;
  const grainRng = mulberry32(seedIndex * 3571 + 29);

  for (let i = 0; i < haloData.length; i += 4) {
    const coreA = coreData[i + 3] / 255;
    const haloA = haloData[i + 3] / 255;
    const grain = 0.84 + 0.16 * grainRng();
    const rVal = Math.min(255, Math.round(coreA * grain * 255));
    const gVal = Math.min(255, Math.round(haloA * grain * 255));
    haloData[i] = rVal;
    haloData[i + 1] = gVal;
    haloData[i + 2] = 0;
    haloData[i + 3] = Math.max(rVal, gVal);
  }
  ctx.putImageData(haloImg, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function createRuneMaterial(texture: THREE.CanvasTexture, phase: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    uniforms: {
      uMap: { value: texture },
      uTime: { value: 0 },
      uReveal: { value: 0 },
      uHover: { value: 0 },
      uDim: { value: 0 },
      uPhase: { value: phase },
      uReducedMotion: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uTime;
      uniform float uReveal;
      uniform float uHover;
      uniform float uDim;
      uniform float uPhase;
      uniform float uReducedMotion;

      varying vec2 vUv;

      void main() {
        vec2 tex = texture2D(uMap, vUv).rg;
        float stroke = tex.r;
        float halo = tex.g;
        if (stroke < 0.01 && halo < 0.01) discard;

        vec2 p = (vUv - 0.5) * vec2(2.0, 2.0);
        float ellipDist = length(p * vec2(0.95, 1.08));
        float edgeFade = 1.0 - smoothstep(0.68, 1.04, ellipDist);
        if (edgeFade < 0.01) discard;

        float radial = length(p * vec2(0.82, 1.0));
        float revealMask = smoothstep(radial - 0.24, radial + 0.04, uReveal * 1.48);
        if (revealMask < 0.01) discard;

        float dimFactor = mix(1.0, 0.30, uDim);
        float animScale = (1.0 - uReducedMotion) * mix(1.0, 0.35, uDim);
        float breath = 0.84 + 0.16 * sin(uTime * 1.9 + uPhase) * animScale;
        float shimmer = 0.88 + 0.12 * sin(vUv.x * 16.0 - uTime * 2.4 + uPhase * 2.1) * animScale;
        float hoverBoost = 1.0 + 0.34 * uHover;

        float energy = breath * shimmer * hoverBoost * dimFactor * edgeFade * revealMask;

        vec3 auraCol = vec3(1.15, 0.24, 0.02) * halo * 0.72;
        vec3 coreTint = mix(vec3(2.55, 0.98, 0.16), vec3(1.55, 0.54, 0.10), uDim);
        vec3 coreCol = coreTint * stroke * 0.98;
        vec3 col = (auraCol + coreCol) * energy;

        float alpha = clamp((halo * 0.62 + stroke * 0.95) * energy, 0.0, 1.0);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function collectFloorMeshes(environmentGroup: THREE.Group): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  environmentGroup.traverse((obj) => {
    if (obj instanceof THREE.Mesh && FLOOR_MESH_NAMES.has(obj.name)) {
      meshes.push(obj);
    }
  });
  return meshes;
}

function sampleFloorY(
  raycaster: THREE.Raycaster,
  origin: THREE.Vector3,
  down: THREE.Vector3,
  targets: THREE.Mesh[],
  x: number,
  z: number
): number {
  if (targets.length === 0) return 0.015;
  origin.set(x, 1.2, z);
  raycaster.set(origin, down);
  const hits = raycaster.intersectObjects(targets, false);
  if (hits.length === 0) return 0.015;
  let maxY = hits[0].point.y;
  for (let i = 1; i < hits.length; i++) {
    if (hits[i].point.y > maxY) maxY = hits[i].point.y;
  }
  return maxY;
}

function buildFloorPads(floorMeshes: THREE.Mesh[]): FloorPad[] {
  const baseGeo = new THREE.PlaneGeometry(RUNE_WIDTH, RUNE_DEPTH, RUNE_SEG_X, RUNE_SEG_Z);
  baseGeo.rotateX(-Math.PI / 2);
  const basePos = baseGeo.getAttribute('position') as THREE.BufferAttribute;
  const vertexCount = basePos.count;

  const raycaster = new THREE.Raycaster();
  const origin = new THREE.Vector3();
  const down = new THREE.Vector3(0, -1, 0);
  const pads: FloorPad[] = [];

  for (const ring of PAD_RINGS) {
    for (let i = 0; i < ring.count; i++) {
      const angleDeg = (i / ring.count) * 360 + ring.offsetDeg;
      const angleRad = THREE.MathUtils.degToRad(angleDeg);
      const cx = Math.sin(angleRad) * ring.radius;
      const cz = Math.cos(angleRad) * ring.radius;
      const yaw = angleRad + Math.PI * 0.5;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      const heights = new Float32Array(vertexCount);
      for (let v = 0; v < vertexCount; v++) {
        const lx = basePos.getX(v);
        const lz = basePos.getZ(v);
        const wx = cx + lx * cosY + lz * sinY;
        const wz = cz - lx * sinY + lz * cosY;
        heights[v] = sampleFloorY(raycaster, origin, down, floorMeshes, wx, wz) + 0.011;
      }

      const centerY = sampleFloorY(raycaster, origin, down, floorMeshes, cx, cz);
      pads.push({
        padIndex: pads.length,
        angleRad,
        radius: ring.radius,
        cx,
        cz,
        yaw,
        centerY,
        heights,
      });
    }
  }

  baseGeo.dispose();
  return pads;
}

function rectsOverlap(a: UIRect, b: UIRect, pad: number): boolean {
  return (
    a.left < b.right + pad &&
    a.right > b.left - pad &&
    a.top < b.bottom + pad &&
    a.bottom > b.top - pad
  );
}

function createRuneGeometryFromPad(pad: FloorPad): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(RUNE_WIDTH, RUNE_DEPTH, RUNE_SEG_X, RUNE_SEG_Z);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, pad.heights[i]);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function applyPadToGeometry(geometry: THREE.BufferGeometry, pad: FloorPad): void {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, pad.heights[i]);
  }
  pos.needsUpdate = true;
  geometry.computeVertexNormals();
}

export class BonfireMessages {
  public readonly group = new THREE.Group();

  private readonly camera: THREE.PerspectiveCamera;
  private readonly getUIRects: () => UIRect[];
  private readonly pads: FloorPad[];
  private readonly hitMat = new THREE.MeshBasicMaterial({ visible: false });
  private readonly activeRunes: ActiveRune[] = [];

  private allMessages: string[] = [];
  private order: string[] = [];
  private position = 0;
  private lastShown: string | null = null;
  private loaded = false;
  private disposed = false;

  private runeIdCounter = 0;
  private seedCounter = 0;
  private readCounter = 0;
  private hoveredId = -1;
  private activeId = -1;

  private layoutDirty = true;
  private lastCamSig = '';
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpFlameLeft = new THREE.Vector3();
  private readonly tmpFlameRight = new THREE.Vector3();
  private readonly tmpCamRight = new THREE.Vector3();

  constructor(environmentGroup: THREE.Group, placement: MessagesPlacementContext) {
    this.group.name = 'BonfireMessages';
    this.camera = placement.camera;
    this.getUIRects = placement.getUIRects;

    environmentGroup.updateMatrixWorld(true);
    const floorMeshes = collectFloorMeshes(environmentGroup);
    this.pads = buildFloorPads(floorMeshes);

    const url = buildAssetUrl('messages.json');
    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
        return res.json();
      })
      .then((data: unknown) => {
        if (this.disposed) return;
        const rawList = Array.isArray(data)
          ? data
          : data && typeof data === 'object' && Array.isArray((data as { messages?: unknown }).messages)
            ? (data as { messages: unknown[] }).messages
            : [];
        const messages = rawList
          .filter((item): item is string => typeof item === 'string')
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        this.allMessages = messages;
        this.initDeck();
        this.loaded = true;

        this.camera.updateMatrixWorld(true);
        const initialCount = Math.min(INITIAL_RUNE_COUNT, this.allMessages.length);
        for (let i = 0; i < initialCount; i++) {
          this.spawnRune(0, true);
        }
        this.layoutDirty = false;
      })
      .catch(() => {
        this.loaded = true;
      });
  }

  private initDeck(): void {
    if (this.allMessages.length === 0) {
      this.order = [];
      this.position = 0;
      this.lastShown = null;
      return;
    }

    try {
      const raw = window.localStorage.getItem(DECK_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SavedDeckState>;
        if (
          Array.isArray(parsed.order) &&
          parsed.order.every((item): item is string => typeof item === 'string') &&
          isSameMultiset(parsed.order, this.allMessages) &&
          typeof parsed.position === 'number' &&
          Number.isInteger(parsed.position) &&
          parsed.position >= 0 &&
          parsed.position < parsed.order.length
        ) {
          this.order = parsed.order.slice();
          this.position = parsed.position;
          this.lastShown =
            typeof parsed.lastShown === 'string' && this.allMessages.includes(parsed.lastShown)
              ? parsed.lastShown
              : null;
          return;
        }
      }
    } catch {
      // Fall through to fresh shuffle.
    }

    this.order = fisherYatesShuffle(this.allMessages);
    this.position = 0;
    this.lastShown = null;
    this.saveDeck();
  }

  private saveDeck(): void {
    try {
      const payload: SavedDeckState = {
        order: this.order,
        position: this.position,
        lastShown: this.lastShown,
      };
      window.localStorage.setItem(DECK_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  }

  private drawNextMessage(): string {
    if (this.allMessages.length === 0) return '';
    if (this.position >= this.order.length) {
      this.order = createReshuffledOrder(this.allMessages, this.lastShown);
      this.position = 0;
    }
    const msg = this.order[this.position];
    this.position += 1;
    this.lastShown = msg;
    if (this.position >= this.order.length) {
      this.order = createReshuffledOrder(this.allMessages, this.lastShown);
      this.position = 0;
    }
    this.saveDeck();
    return msg;
  }

  private computePadScreenBox(pad: FloorPad, vw: number, vh: number): UIRect | null {
    const hw = RUNE_WIDTH * 0.54;
    const hd = RUNE_DEPTH * 0.56;
    const cosY = Math.cos(pad.yaw);
    const sinY = Math.sin(pad.yaw);
    const y = pad.centerY + 0.015;

    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;

    const corners: Array<[number, number]> = [
      [-hw, -hd],
      [hw, -hd],
      [hw, hd],
      [-hw, hd],
    ];

    for (const [lx, lz] of corners) {
      const wx = pad.cx + lx * cosY + lz * sinY;
      const wz = pad.cz - lx * sinY + lz * cosY;
      this.tmpVec.set(wx, y, wz).project(this.camera);
      if (this.tmpVec.z <= -1 || this.tmpVec.z >= 1) {
        return null;
      }
      const sx = (this.tmpVec.x * 0.5 + 0.5) * vw;
      const sy = (-this.tmpVec.y * 0.5 + 0.5) * vh;
      if (sx < left) left = sx;
      if (sx > right) right = sx;
      if (sy < top) top = sy;
      if (sy > bottom) bottom = sy;
    }

    return { left, top, right, bottom };
  }

  private isBehindFlameColumn(pad: FloorPad, vw: number, vh: number): boolean {
    const camPos = this.camera.position;
    const camDistToOrigin = Math.hypot(camPos.x, camPos.z);
    const padDistToCam = Math.hypot(pad.cx - camPos.x, pad.cz - camPos.z);
    if (padDistToCam <= camDistToOrigin + 0.35) return false;

    this.tmpCamRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion).setY(0).normalize();
    this.tmpFlameLeft.copy(this.tmpCamRight).multiplyScalar(-0.34).setY(0.08).project(this.camera);
    this.tmpFlameRight.copy(this.tmpCamRight).multiplyScalar(0.34).setY(0.08).project(this.camera);

    const flameMinX = (Math.min(this.tmpFlameLeft.x, this.tmpFlameRight.x) * 0.5 + 0.5) * vw;
    const flameMaxX = (Math.max(this.tmpFlameLeft.x, this.tmpFlameRight.x) * 0.5 + 0.5) * vw;
    this.tmpVec.set(0, 1.1, 0).project(this.camera);
    const flameTopY = (-this.tmpVec.y * 0.5 + 0.5) * vh;
    this.tmpVec.set(0, 0.08, 0).project(this.camera);
    const flameBotY = (-this.tmpVec.y * 0.5 + 0.5) * vh;

    this.tmpVec.set(pad.cx, pad.centerY + 0.015, pad.cz).project(this.camera);
    const px = (this.tmpVec.x * 0.5 + 0.5) * vw;
    const py = (-this.tmpVec.y * 0.5 + 0.5) * vh;

    return px >= flameMinX && px <= flameMaxX && py >= flameTopY && py <= flameBotY;
  }

  private evaluatePad(
    pad: FloorPad,
    uiRects: readonly UIRect[],
    vw: number,
    vh: number
  ): UIRect | null {
    const box = this.computePadScreenBox(pad, vw, vh);
    if (!box) return null;

    const vpMargin = 10;
    if (box.left < vpMargin || box.right > vw - vpMargin || box.top < vpMargin || box.bottom > vh - vpMargin) {
      return null;
    }

    for (const ui of uiRects) {
      if (rectsOverlap(box, ui, 8)) return null;
    }

    if (this.isBehindFlameColumn(pad, vw, vh)) return null;
    return box;
  }

  private pickBestPad(excludeRuneId?: number): FloorPad {
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const uiRects = this.getUIRects();

    const otherPads: Array<{ pad: FloorPad; box: UIRect | null }> = [];
    for (const r of this.activeRunes) {
      if (excludeRuneId !== undefined && r.id === excludeRuneId) continue;
      const pad = this.pads[r.padIndex];
      if (!pad) continue;
      otherPads.push({ pad, box: this.computePadScreenBox(pad, vw, vh) });
    }

    const search = (minWorldDist: number, screenPad: number): FloorPad | null => {
      let bestPad: FloorPad | null = null;
      let bestScore = -Infinity;

      for (const pad of this.pads) {
        const box = this.evaluatePad(pad, uiRects, vw, vh);
        if (!box) continue;

        let blocked = false;
        let minAngDiff = Math.PI;
        let closestWorld = Infinity;

        for (const other of otherPads) {
          const d = Math.hypot(pad.cx - other.pad.cx, pad.cz - other.pad.cz);
          if (d < minWorldDist) {
            blocked = true;
            break;
          }
          if (other.box && rectsOverlap(box, other.box, screenPad)) {
            blocked = true;
            break;
          }
          const angDiff = Math.abs(
            Math.atan2(Math.sin(pad.angleRad - other.pad.angleRad), Math.cos(pad.angleRad - other.pad.angleRad))
          );
          if (angDiff < minAngDiff) minAngDiff = angDiff;
          if (d < closestWorld) closestWorld = d;
        }
        if (blocked) continue;

        const score =
          otherPads.length === 0
            ? -0.2 * pad.radius + Math.cos(pad.angleRad) * 0.05
            : minAngDiff * 1.8 + closestWorld * 0.45 - pad.radius * 0.12;

        if (score > bestScore) {
          bestScore = score;
          bestPad = pad;
        }
      }
      return bestPad;
    };

    const strict = search(0.92, 8);
    if (strict) return strict;

    const relaxed = search(0.66, 2);
    if (relaxed) return relaxed;

    // Fallback: pick farthest pad from existing runes even if viewport is extremely cramped
    let fallbackPad = this.pads[0];
    let bestFallbackScore = -Infinity;
    for (const pad of this.pads) {
      let minDist = Infinity;
      for (const other of otherPads) {
        const d = Math.hypot(pad.cx - other.pad.cx, pad.cz - other.pad.cz);
        if (d < minDist) minDist = d;
      }
      const score = otherPads.length === 0 ? -pad.radius : minDist - pad.radius * 0.15;
      if (score > bestFallbackScore) {
        bestFallbackScore = score;
        fallbackPad = pad;
      }
    }
    return fallbackPad;
  }

  private moveRuneToPad(rune: ActiveRune, pad: FloorPad): void {
    rune.padIndex = pad.padIndex;
    applyPadToGeometry(rune.mesh.geometry, pad);
    rune.mesh.position.set(pad.cx, 0, pad.cz);
    rune.mesh.rotation.y = pad.yaw;
    rune.hitbox.position.set(pad.cx, pad.centerY + 0.05, pad.cz);
    rune.hitbox.rotation.y = pad.yaw;
  }

  private spawnRune(simTime: number, instant: boolean): void {
    if (this.pads.length === 0 || this.allMessages.length === 0) return;

    const id = ++this.runeIdCounter;
    const message = this.drawNextMessage();
    const pad = this.pickBestPad();

    const geometry = createRuneGeometryFromPad(pad);
    const texture = createRuneTexture(++this.seedCounter);
    const material = createRuneMaterial(texture, id * 1.37);

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `FloorRune_${id}`;
    mesh.position.set(pad.cx, 0, pad.cz);
    mesh.rotation.y = pad.yaw;
    mesh.renderOrder = 9;
    this.group.add(mesh);

    const hitbox = new THREE.Mesh(
      new THREE.BoxGeometry(RUNE_WIDTH + 0.1, 0.14, RUNE_DEPTH + 0.1),
      this.hitMat
    );
    hitbox.name = `FloorRuneHitbox_${id}`;
    hitbox.position.set(pad.cx, pad.centerY + 0.05, pad.cz);
    hitbox.rotation.y = pad.yaw;
    hitbox.userData.runeId = id;
    this.group.add(hitbox);

    const revealValue = instant ? 1.0 : 0.0;
    material.uniforms.uReveal.value = revealValue;

    this.activeRunes.push({
      id,
      padIndex: pad.padIndex,
      message,
      mesh,
      hitbox,
      material,
      texture,
      read: false,
      readSeq: 0,
      dimValue: 0,
      revealValue,
      revealStartTime: simTime,
      instantReveal: instant,
      hoverValue: 0,
    });
  }

  private ensureLayoutClear(): void {
    if (this.activeRunes.length === 0 || this.pads.length === 0) return;

    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const uiRects = this.getUIRects();
    const cp = this.camera.position;
    const cq = this.camera.quaternion;
    const uiSig = uiRects
      .map((r) => `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}`)
      .join('|');
    const sig = `${vw}x${vh}|${cp.x.toFixed(2)},${cp.y.toFixed(2)},${cp.z.toFixed(2)}|${cq.x.toFixed(2)},${cq.y.toFixed(2)},${cq.z.toFixed(2)}|${uiSig}`;

    if (!this.layoutDirty && sig === this.lastCamSig) {
      return;
    }
    this.lastCamSig = sig;
    this.layoutDirty = false;

    for (let i = 0; i < this.activeRunes.length; i++) {
      const rune = this.activeRunes[i];
      const pad = this.pads[rune.padIndex];
      const box = pad ? this.evaluatePad(pad, uiRects, vw, vh) : null;
      let needsMove = box === null;

      if (!needsMove && box) {
        for (let j = 0; j < this.activeRunes.length; j++) {
          if (i === j) continue;
          const otherPad = this.pads[this.activeRunes[j].padIndex];
          const otherBox = otherPad ? this.computePadScreenBox(otherPad, vw, vh) : null;
          if (otherBox && rectsOverlap(box, otherBox, 2)) {
            needsMove = true;
            break;
          }
        }
      }

      if (needsMove) {
        const nextPad = this.pickBestPad(rune.id);
        this.moveRuneToPad(rune, nextPad);
      }
    }
  }

  public refreshLayout(): void {
    this.layoutDirty = true;
  }

  public canAdvance(): boolean {
    if (!this.loaded || this.allMessages.length === 0) return false;
    if (this.activeRunes.length < MAX_ACTIVE_RUNES) return true;
    return this.activeRunes.some((r) => r.read);
  }

  public advanceRune(simTime: number): number | null {
    if (this.disposed || !this.canAdvance()) return null;

    this.camera.updateMatrixWorld(true);
    if (this.activeRunes.length < MAX_ACTIVE_RUNES) {
      this.spawnRune(simTime, false);
      return null;
    }

    let oldestRead: ActiveRune | null = null;
    for (const r of this.activeRunes) {
      if (!r.read) continue;
      if (!oldestRead || r.readSeq < oldestRead.readSeq) {
        oldestRead = r;
      }
    }
    if (!oldestRead) return null;

    const replacedId = oldestRead.id;
    const newId = ++this.runeIdCounter;
    const newTexture = createRuneTexture(++this.seedCounter);
    oldestRead.texture.dispose();

    oldestRead.id = newId;
    oldestRead.message = this.drawNextMessage();
    oldestRead.texture = newTexture;
    oldestRead.material.uniforms.uMap.value = newTexture;
    oldestRead.material.uniforms.uPhase.value = newId * 1.37;
    oldestRead.read = false;
    oldestRead.readSeq = 0;
    oldestRead.dimValue = 0;
    oldestRead.revealValue = 0;
    oldestRead.revealStartTime = simTime;
    oldestRead.instantReveal = false;
    oldestRead.hoverValue = 0;
    oldestRead.mesh.name = `FloorRune_${newId}`;
    oldestRead.hitbox.name = `FloorRuneHitbox_${newId}`;
    oldestRead.hitbox.userData.runeId = newId;

    const nextPad = this.pickBestPad(newId);
    this.moveRuneToPad(oldestRead, nextPad);
    return replacedId;
  }

  public markRead(id: number): void {
    const rune = this.activeRunes.find((r) => r.id === id);
    if (!rune || rune.read) return;
    rune.read = true;
    rune.readSeq = ++this.readCounter;
  }

  public getRevealedCount(): number {
    return this.activeRunes.length;
  }

  public raycast(raycaster: THREE.Raycaster): RuneHit | null {
    if (this.activeRunes.length === 0) return null;
    const targets = this.activeRunes.map((r) => r.hitbox);
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;

    const hit = hits[0];
    const id = hit.object.userData.runeId as number;
    const rune = this.activeRunes.find((r) => r.id === id);
    if (!rune) return null;
    return {
      id: rune.id,
      message: rune.message,
      distance: hit.distance,
    };
  }

  public setHoveredId(id: number): void {
    this.hoveredId = id;
  }

  public setActiveId(id: number): void {
    this.activeId = id;
  }

  public update(elapsedTime: number, reducedMotion: boolean): void {
    this.ensureLayoutClear();

    const rm = reducedMotion ? 1.0 : 0.0;
    for (const rune of this.activeRunes) {
      rune.material.uniforms.uTime.value = elapsedTime;
      rune.material.uniforms.uReducedMotion.value = rm;

      if (rune.instantReveal || reducedMotion) {
        rune.revealValue = 1.0;
      } else if (rune.revealValue < 1.0) {
        const u = THREE.MathUtils.clamp(
          (elapsedTime - rune.revealStartTime) / RUNE_REVEAL_SECONDS,
          0,
          1
        );
        rune.revealValue = 1.0 - Math.pow(1.0 - u, 2.2);
      }
      rune.material.uniforms.uReveal.value = rune.revealValue;

      const targetDim = rune.read ? 1.0 : 0.0;
      if (reducedMotion) {
        rune.dimValue = targetDim;
      } else {
        rune.dimValue += (targetDim - rune.dimValue) * 0.1;
      }
      rune.material.uniforms.uDim.value = rune.dimValue;

      const targetHover = rune.id === this.hoveredId || rune.id === this.activeId ? 1.0 : 0.0;
      if (reducedMotion) {
        rune.hoverValue = targetHover;
      } else {
        rune.hoverValue += (targetHover - rune.hoverValue) * 0.14;
      }
      rune.material.uniforms.uHover.value = rune.hoverValue;
    }
  }

  public dispose(): void {
    this.disposed = true;
    for (const rune of this.activeRunes) {
      rune.mesh.geometry.dispose();
      rune.hitbox.geometry.dispose();
      rune.material.dispose();
      rune.texture.dispose();
    }
    this.hitMat.dispose();
    this.activeRunes.length = 0;
  }
}
