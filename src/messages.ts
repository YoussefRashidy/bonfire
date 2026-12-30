/// <reference types="vite/client" />

import * as THREE from 'three';

const RUNE_WIDTH = 0.74;
const RUNE_DEPTH = 0.32;
const RUNE_REVEAL_SECONDS = 1.6;
const FLOOR_MESH_NAMES = new Set(['BrokenStoneFloor', 'AshMound', 'GapGravelBed']);

interface RuneSlot {
  angleDeg: number;
  radius: number;
  yawOffset: number;
}

const RUNE_SLOTS: RuneSlot[] = [
  { angleDeg: 52, radius: 1.78, yawOffset: 0.12 },   // Front-right foreground (initial revealed rune)
  { angleDeg: -34, radius: 1.84, yawOffset: -0.14 }, // Front-left foreground
  { angleDeg: 108, radius: 1.92, yawOffset: 0.08 },  // Mid-right flagstones
  { angleDeg: -96, radius: 1.88, yawOffset: -0.10 }, // Mid-left flagstones
  { angleDeg: 166, radius: 2.04, yawOffset: 0.15 },  // Back-right flagstones
  { angleDeg: -152, radius: 1.98, yawOffset: -0.09 }, // Back-left flagstones
];

interface RuneEntry {
  index: number;
  message: string;
  mesh: THREE.Mesh;
  hitbox: THREE.Mesh;
  material: THREE.ShaderMaterial;
  texture: THREE.CanvasTexture;
  revealed: boolean;
  revealValue: number;
  revealStartTime: number;
  instantReveal: boolean;
  hoverValue: number;
}

export interface RuneHit {
  index: number;
  message: string;
  distance: number;
}

function buildAssetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const normalizedPath = relativePath.replace(/^\/+/, '');
  return `${normalizedBase}${normalizedPath}`;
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
    // Stave with angled branches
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
    // Angular chevron / spear
    ctx.moveTo(left, bot);
    ctx.lineTo(cx, top);
    ctx.lineTo(right, bot);
    if (rng() > 0.35) {
      ctx.moveTo(left + w * 0.2, mid + h * 0.1);
      ctx.lineTo(right - w * 0.2, mid + h * 0.1);
    }
  } else if (kind === 2) {
    // Diamond sigil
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
    // Forked trident stave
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
    // Crossed angular hook
    ctx.moveTo(left, top + h * 0.08);
    ctx.lineTo(right, bot - h * 0.08);
    ctx.moveTo(right, top + h * 0.08);
    ctx.lineTo(left, bot - h * 0.08);
    if (rng() > 0.5) {
      ctx.moveTo(cx, top);
      ctx.lineTo(cx, top + h * 0.22);
    }
  } else if (kind === 5) {
    // Steep twin-stave rune
    ctx.moveTo(left + w * 0.12, top);
    ctx.lineTo(left + w * 0.12, bot);
    ctx.moveTo(right - w * 0.12, top + h * 0.08);
    ctx.lineTo(right - w * 0.12, bot);
    ctx.moveTo(left + w * 0.12, mid - h * 0.12);
    ctx.lineTo(right - w * 0.12, mid + h * 0.12);
  } else {
    // Crescent arc with stave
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

  // Use separate halo canvas (green channel) and crisp core stroke canvas (red channel)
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

    // Subtle flanking horizontal soapstone inscription lines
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

function getSlot(index: number): RuneSlot {
  if (index < RUNE_SLOTS.length) {
    return RUNE_SLOTS[index];
  }
  return {
    angleDeg: index * 137.5,
    radius: 2.12 + (index - RUNE_SLOTS.length) * 0.16,
    yawOffset: 0,
  };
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

        // Center-outward ember ignition mask driven by uReveal
        float radial = length(p * vec2(0.82, 1.0));
        float revealMask = smoothstep(radial - 0.24, radial + 0.04, uReveal * 1.48);
        if (revealMask < 0.01) discard;

        float animActive = 1.0 - uReducedMotion;
        float breath = 0.84 + 0.16 * sin(uTime * 1.9 + uPhase) * animActive;
        float shimmer = 0.88 + 0.12 * sin(vUv.x * 16.0 - uTime * 2.4 + uPhase * 2.1) * animActive;
        float hoverBoost = 1.0 + 0.34 * uHover;

        float energy = breath * shimmer * hoverBoost * edgeFade * revealMask;

        vec3 auraCol = vec3(1.15, 0.24, 0.02) * halo * 0.72;
        vec3 coreCol = vec3(2.55, 0.98, 0.16) * stroke * 0.98;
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

function createConformedRuneGeometry(
  floorMeshes: THREE.Mesh[],
  raycaster: THREE.Raycaster,
  cx: number,
  cz: number,
  yaw: number
): { geometry: THREE.BufferGeometry; centerY: number } {
  const geo = new THREE.PlaneGeometry(RUNE_WIDTH, RUNE_DEPTH, 10, 5);
  geo.rotateX(-Math.PI / 2);

  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const origin = new THREE.Vector3();
  const down = new THREE.Vector3(0, -1, 0);

  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i);
    const lz = pos.getZ(i);
    const wx = cx + lx * cosY + lz * sinY;
    const wz = cz - lx * sinY + lz * cosY;
    const hitY = sampleFloorY(raycaster, origin, down, floorMeshes, wx, wz);
    pos.setY(i, hitY + 0.011);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();

  const centerY = sampleFloorY(raycaster, origin, down, floorMeshes, cx, cz);
  return { geometry: geo, centerY };
}

export class BonfireMessages {
  public readonly group = new THREE.Group();

  private readonly floorMeshes: THREE.Mesh[];
  private readonly hitMat = new THREE.MeshBasicMaterial({ visible: false });
  private readonly entries: RuneEntry[] = [];
  private loaded = false;
  private targetRevealedCount = 1;
  private revealedCount = 0;
  private hoveredIndex = -1;
  private activeIndex = -1;
  private disposed = false;

  constructor(environmentGroup: THREE.Group) {
    this.group.name = 'BonfireMessages';
    environmentGroup.updateMatrixWorld(true);
    this.floorMeshes = collectFloorMeshes(environmentGroup);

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
        this.buildRunes(messages);
        this.loaded = true;
        this.syncReveals(0, true);
      })
      .catch(() => {
        this.loaded = true;
      });
  }

  private buildRunes(messages: string[]): void {
    const raycaster = new THREE.Raycaster();
    for (let i = 0; i < messages.length; i++) {
      const slot = getSlot(i);
      const ang = THREE.MathUtils.degToRad(slot.angleDeg);
      const cx = Math.sin(ang) * slot.radius;
      const cz = Math.cos(ang) * slot.radius;
      const yaw = ang + Math.PI * 0.5 + slot.yawOffset;

      const { geometry, centerY } = createConformedRuneGeometry(
        this.floorMeshes,
        raycaster,
        cx,
        cz,
        yaw
      );
      const texture = createRuneTexture(i);
      const material = createRuneMaterial(texture, i * 1.37);

      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `FloorRune_${i}`;
      mesh.position.set(cx, 0, cz);
      mesh.rotation.y = yaw;
      mesh.renderOrder = 9;
      mesh.visible = false;
      this.group.add(mesh);

      const hitbox = new THREE.Mesh(
        new THREE.BoxGeometry(RUNE_WIDTH + 0.1, 0.14, RUNE_DEPTH + 0.1),
        this.hitMat
      );
      hitbox.name = `FloorRuneHitbox_${i}`;
      hitbox.position.set(cx, centerY + 0.05, cz);
      hitbox.rotation.y = yaw;
      hitbox.userData.runeIndex = i;
      hitbox.visible = false;
      this.group.add(hitbox);

      this.entries.push({
        index: i,
        message: messages[i],
        mesh,
        hitbox,
        material,
        texture,
        revealed: false,
        revealValue: 0,
        revealStartTime: 0,
        instantReveal: false,
        hoverValue: 0,
      });
    }
  }

  private syncReveals(simTime: number, instant: boolean): void {
    const desired = Math.min(this.targetRevealedCount, this.entries.length);
    while (this.revealedCount < desired) {
      const entry = this.entries[this.revealedCount];
      entry.revealed = true;
      entry.revealStartTime = simTime;
      entry.instantReveal = instant;
      entry.revealValue = instant ? 1 : 0;
      entry.material.uniforms.uReveal.value = entry.revealValue;
      entry.mesh.visible = true;
      entry.hitbox.visible = true;
      this.revealedCount++;
    }
  }

  public revealNext(simTime: number): string | null {
    if (this.disposed) return null;
    if (this.loaded && this.revealedCount >= this.entries.length) {
      return null;
    }
    this.targetRevealedCount++;
    if (!this.loaded) return null;

    const prevCount = this.revealedCount;
    this.syncReveals(simTime, false);
    if (this.revealedCount > prevCount) {
      return this.entries[prevCount].message;
    }
    return null;
  }

  public allRevealed(): boolean {
    return this.loaded && this.revealedCount >= this.entries.length;
  }

  public getRevealedCount(): number {
    return this.revealedCount;
  }

  public getTotalCount(): number {
    return this.entries.length;
  }

  public raycast(raycaster: THREE.Raycaster): RuneHit | null {
    const targets: THREE.Object3D[] = [];
    for (let i = 0; i < this.revealedCount; i++) {
      targets.push(this.entries[i].hitbox);
    }
    if (targets.length === 0) return null;
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;
    const hit = hits[0];
    const index = hit.object.userData.runeIndex as number;
    const entry = this.entries[index];
    if (!entry || !entry.revealed) return null;
    return {
      index,
      message: entry.message,
      distance: hit.distance,
    };
  }

  public setHoveredIndex(index: number): void {
    this.hoveredIndex = index;
  }

  public setActiveIndex(index: number): void {
    this.activeIndex = index;
  }

  public update(elapsedTime: number, reducedMotion: boolean): void {
    const rm = reducedMotion ? 1.0 : 0.0;
    for (let i = 0; i < this.revealedCount; i++) {
      const entry = this.entries[i];
      entry.material.uniforms.uTime.value = elapsedTime;
      entry.material.uniforms.uReducedMotion.value = rm;

      if (entry.instantReveal || reducedMotion) {
        entry.revealValue = 1.0;
      } else if (entry.revealValue < 1.0) {
        const u = THREE.MathUtils.clamp(
          (elapsedTime - entry.revealStartTime) / RUNE_REVEAL_SECONDS,
          0,
          1
        );
        entry.revealValue = 1.0 - Math.pow(1.0 - u, 2.2);
      }
      entry.material.uniforms.uReveal.value = entry.revealValue;

      const targetHover = i === this.hoveredIndex || i === this.activeIndex ? 1.0 : 0.0;
      if (reducedMotion) {
        entry.hoverValue = targetHover;
      } else {
        entry.hoverValue += (targetHover - entry.hoverValue) * 0.14;
      }
      entry.material.uniforms.uHover.value = entry.hoverValue;
    }
  }

  public dispose(): void {
    this.disposed = true;
    for (const entry of this.entries) {
      entry.mesh.geometry.dispose();
      entry.hitbox.geometry.dispose();
      entry.material.dispose();
      entry.texture.dispose();
    }
    this.hitMat.dispose();
    this.entries.length = 0;
  }
}
