import * as THREE from 'three';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let n = x * 374761393 + y * 668265263 + seed * 1442695041;
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function tileNoise2(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const a = hash2(ix, iy, period, seed);
  const b = hash2(ix + 1, iy, period, seed);
  const c = hash2(ix, iy + 1, period, seed);
  const d = hash2(ix + 1, iy + 1, period, seed);

  return a + (b - a) * sx + (c + (d - c) * sx - (a + (b - a) * sx)) * sy;
}

function fbm2Tile(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let norm = 0;
  let amp = 0.5;
  let period = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += amp * tileNoise2(u, v, period, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

function voronoiEdge(u: number, v: number, cells: number, seed: number): number {
  const x = u * cells;
  const y = v * cells;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;

  let d1 = 99;
  let d2 = 99;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const px = ox + hash2(ix + ox, iy + oy, cells, seed) * 0.8 + 0.1;
      const py = oy + hash2(ix + ox, iy + oy, cells, seed + 77) * 0.8 + 0.1;
      const dx = px - fx;
      const dy = py - fy;
      const d = Math.hypot(dx, dy);
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return d2 - d1;
}

function makeCanvasTexture(
  size: number,
  draw: (data: Uint8ClampedArray, size: number) => void,
  srgb: boolean,
  repeat = true
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  draw(img.data, size);
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function heightDataToNormalTexture(
  heights: Float32Array,
  size: number,
  strength: number,
  repeat = true
): THREE.CanvasTexture {
  const sample = (x: number, y: number): number => {
    const sx = repeat ? (x + size) % size : Math.max(0, Math.min(size - 1, x));
    const sy = repeat ? (y + size) % size : Math.max(0, Math.min(size - 1, y));
    return heights[sy * size + sx];
  };

  return makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
          const tl = sample(x - 1, y - 1);
          const t = sample(x, y - 1);
          const tr = sample(x + 1, y - 1);
          const l = sample(x - 1, y);
          const r = sample(x + 1, y);
          const bl = sample(x - 1, y + 1);
          const b = sample(x, y + 1);
          const br = sample(x + 1, y + 1);

          const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
          const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
          const dz = 1.0;
          const inv = 1.0 / Math.hypot(dx, dy, dz);

          const idx = (y * s + x) * 4;
          data[idx] = clampByte((-dx * inv * 0.5 + 0.5) * 255);
          data[idx + 1] = clampByte((dy * inv * 0.5 + 0.5) * 255);
          data[idx + 2] = clampByte((dz * inv * 0.5 + 0.5) * 255);
          data[idx + 3] = 255;
        }
      }
    },
    false,
    repeat
  );
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export interface AshTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  crackMap: THREE.CanvasTexture;
}

export function createAshTextures(): AshTextureSet {
  const size = 256;
  const rng = mulberry32(101);
  const grain = new Float32Array(size * size);
  const heights = new Float32Array(size * size);
  for (let i = 0; i < grain.length; i++) grain[i] = rng();

  const map = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const n = fbm2Tile(u, v, 6, 4, 17);
          const n2 = fbm2Tile(u, v, 14, 2, 53);
          const edge = voronoiEdge(u, v, 7, 29);
          const crackDip = 1.0 - THREE.MathUtils.smoothstep(edge, 0.0, 0.085);
          heights[y * s + x] = n * 0.78 + grain[y * s + x] * 0.22 - crackDip * 0.6;

          const dist = Math.hypot(u - 0.5, v - 0.5);
          const soot = THREE.MathUtils.smoothstep(dist, 0.06, 0.38);
          const edgeWarp = dist + (n - 0.5) * 0.09;
          const rimFade = 1.0 - THREE.MathUtils.smoothstep(edgeWarp, 0.34, 0.49);
          const speckle = (grain[y * s + x] - 0.5) * 14;
          // Smooth powdery cool-grey volcanic ash fading organically into dark gravel rim
          const ashLum = THREE.MathUtils.lerp(28, 108 + n * 30 + n2 * 12, soot) + speckle;
          const baseLum = THREE.MathUtils.lerp(22, ashLum, rimFade);
          data[idx] = clampByte(baseLum * 0.99);
          data[idx + 1] = clampByte(baseLum * 1.0);
          data[idx + 2] = clampByte(baseLum * 1.05);
          data[idx + 3] = 255;
        }
      }
    },
    true,
    false
  );

  const normalMap = heightDataToNormalTexture(heights, size, 2.2, false);

  const roughnessMap = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const n = fbm2Tile(u, v, 6, 3, 91);
          const r = clampByte(222 + n * 28);
          data[idx] = data[idx + 1] = data[idx + 2] = r;
          data[idx + 3] = 255;
        }
      }
    },
    false,
    false
  );

  const crackMap = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const warpX = (fbm2Tile(u, v, 5, 2, 13) - 0.5) * 0.08;
          const warpY = (fbm2Tile(u, v, 5, 2, 41) - 0.5) * 0.08;
          const e1 = voronoiEdge(u + warpX, v + warpY, 6, 29);
          const e2 = voronoiEdge(u - warpY * 0.7, v + warpX * 0.7, 12, 83);
          const crack1 = 1.0 - THREE.MathUtils.smoothstep(e1, 0.0, 0.068);
          const crack2 = (1.0 - THREE.MathUtils.smoothstep(e2, 0.0, 0.048)) * 0.65;
          const pocket = THREE.MathUtils.smoothstep(fbm2Tile(u, v, 9, 2, 131), 0.68, 0.90) * 0.52;
          const dist = Math.hypot(u - 0.5, v - 0.5);
          const centerMask = 1.0 - THREE.MathUtils.smoothstep(dist, 0.09, 0.39);
          const val = clampByte(Math.min(1.0, Math.max(crack1, crack2) + pocket * 0.45) * centerMask * 255);
          data[idx] = data[idx + 1] = data[idx + 2] = val;
          data[idx + 3] = 255;
        }
      }
    },
    false,
    false
  );

  return { map, normalMap, roughnessMap, crackMap };
}

export interface CharredWoodTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

export function createCharredWoodTextures(): CharredWoodTextureSet {
  const size = 256;
  const heights = new Float32Array(size * size);

  const map = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const bark = fbm2Tile(u, v * 0.5, 8, 4, 211);
          const fissures = voronoiEdge(u, v * 2.2, 8, 223);
          const crack = 1.0 - THREE.MathUtils.smoothstep(fissures, 0.0, 0.14);
          heights[y * s + x] = bark * 0.85 - crack * 0.65;

          const check = Math.pow(Math.abs(Math.sin((v * 22 + bark * 1.8) * Math.PI)), 8);
          const c = 16 + bark * 24 - check * 8;
          data[idx] = clampByte(c * 1.15);
          data[idx + 1] = clampByte(c * 0.92);
          data[idx + 2] = clampByte(c * 0.85);
          data[idx + 3] = 255;
        }
      }
    },
    true
  );

  const normalMap = heightDataToNormalTexture(heights, size, 2.4);

  const emissiveMap = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const fissures = voronoiEdge(u, v * 2.2, 8, 223);
          const glow = 1.0 - THREE.MathUtils.smoothstep(fissures, 0.0, 0.13);
          const n = fbm2Tile(u, v, 7, 2, 239);
          const val = clampByte(glow * (0.4 + 0.6 * n) * 255);
          data[idx] = data[idx + 1] = data[idx + 2] = val;
          data[idx + 3] = 255;
        }
      }
    },
    false
  );

  return { map, normalMap, emissiveMap };
}

export interface StoneTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export function createStoneTextures(): StoneTextureSet {
  const size = 256;
  const rng = mulberry32(307);
  const grain = new Float32Array(size * size);
  const heights = new Float32Array(size * size);
  for (let i = 0; i < grain.length; i++) grain[i] = rng();

  const map = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const n = fbm2Tile(u, v, 5, 4, 311);
          const pit = fbm2Tile(u, v, 12, 2, 331);
          const edge = voronoiEdge(u, v, 4, 353);
          const crack = 1.0 - THREE.MathUtils.smoothstep(edge, 0.0, 0.065);
          heights[y * s + x] = n * 0.8 + grain[y * s + x] * 0.12 - crack * 0.72;

          const speck = (grain[y * s + x] - 0.5) * 14;
          const lum = 72 + n * 48 + pit * 18 - crack * 36 + speck;
          data[idx] = clampByte(lum * 0.96);
          data[idx + 1] = clampByte(lum * 1.0);
          data[idx + 2] = clampByte(lum * 1.1);
          data[idx + 3] = 255;
        }
      }
    },
    true
  );

  const normalMap = heightDataToNormalTexture(heights, size, 2.3);

  const roughnessMap = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const n = fbm2Tile(u, v, 6, 3, 379);
          const r = clampByte(192 + n * 52);
          data[idx] = data[idx + 1] = data[idx + 2] = r;
          data[idx + 3] = 255;
        }
      }
    },
    false
  );

  return { map, normalMap, roughnessMap };
}

export interface BoneTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
}

export function createBoneTextures(): BoneTextureSet {
  const size = 128;
  const heights = new Float32Array(size * size);

  const map = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const striae = fbm2Tile(u * 4, v * 0.5, 4, 3, 401);
          const stain = fbm2Tile(u, v, 5, 3, 419);
          heights[y * s + x] = striae * 0.85;
          // Pale weathered ivory bone so bones & skulls read clearly against dark ash
          const r = 186 + striae * 40 - stain * 24;
          const g = 176 + striae * 38 - stain * 24;
          const b = 156 + striae * 34 - stain * 22;
          data[idx] = clampByte(r);
          data[idx + 1] = clampByte(g);
          data[idx + 2] = clampByte(b);
          data[idx + 3] = 255;
        }
      }
    },
    true
  );

  const normalMap = heightDataToNormalTexture(heights, size, 1.5);
  return { map, normalMap };
}

export interface RustIronTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export function createRustIronTextures(): RustIronTextureSet {
  const size = 256;
  const heights = new Float32Array(size * size);

  const map = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const n = fbm2Tile(u, v, 6, 4, 503);
          const pit = fbm2Tile(u, v, 14, 2, 541);
          heights[y * s + x] = n * 0.72 + pit * 0.28;

          const rustMask = THREE.MathUtils.smoothstep(fbm2Tile(u, v, 5, 3, 521), 0.44, 0.72);
          const ironR = 54 + n * 32;
          const ironG = 54 + n * 28;
          const ironB = 62 + n * 32;
          const rustR = 112 + n * 38;
          const rustG = 52 + n * 20;
          const rustB = 28 + n * 12;
          data[idx] = clampByte(THREE.MathUtils.lerp(ironR, rustR, rustMask));
          data[idx + 1] = clampByte(THREE.MathUtils.lerp(ironG, rustG, rustMask));
          data[idx + 2] = clampByte(THREE.MathUtils.lerp(ironB, rustB, rustMask));
          data[idx + 3] = 255;
        }
      }
    },
    true
  );

  const normalMap = heightDataToNormalTexture(heights, size, 1.8);

  const roughnessMap = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const rustMask = THREE.MathUtils.smoothstep(fbm2Tile(u, v, 5, 3, 521), 0.44, 0.72);
          const r = clampByte(THREE.MathUtils.lerp(122, 224, rustMask));
          data[idx] = data[idx + 1] = data[idx + 2] = r;
          data[idx + 3] = 255;
        }
      }
    },
    false
  );

  return { map, normalMap, roughnessMap };
}

export interface GravelAshTextureSet {
  map: THREE.CanvasTexture;
}

export function createGravelAshTextures(): GravelAshTextureSet {
  const size = 256;
  const rng = mulberry32(709);

  const map = makeCanvasTexture(
    size,
    (data, s) => {
      for (let y = 0; y < s; y++) {
        const v = y / s;
        for (let x = 0; x < s; x++) {
          const u = x / s;
          const idx = (y * s + x) * 4;
          const ashDrift = fbm2Tile(u, v, 5, 3, 719);
          const grit = fbm2Tile(u, v, 18, 2, 733);
          const pebble = (rng() - 0.5) * 26;
          const base = THREE.MathUtils.lerp(50, 96, ashDrift) + grit * 22 + pebble;
          data[idx] = clampByte(base * 0.98);
          data[idx + 1] = clampByte(base * 0.99);
          data[idx + 2] = clampByte(base * 1.05);
          data[idx + 3] = 255;
        }
      }
    },
    true
  );
  map.repeat.set(4, 4);

  return { map };
}
