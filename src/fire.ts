import * as THREE from 'three';

export interface FireParams {
  flameHeight: number;
  windStrength: number;
  windAngleDeg: number;
  lightIntensity: number;
  lightRadius: number;
  lowQuality: boolean;
}

const NOISE_GLSL = /* glsl */ `
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);

  float n000 = hash13(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));

  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);

  float nxy0 = mix(nx00, nx10, u.y);
  float nxy1 = mix(nx01, nx11, u.y);

  return mix(nxy0, nxy1, u.z);
}

float fbm2(vec3 p) {
  float value = 0.66 * noise3(p);
  value += 0.34 * noise3(p * 2.08 + vec3(17.1, 31.7, 11.3));
  return value;
}

// Fast 5-call ragged turbulence: 2 warp octaves + 2-octave FBM + 1 high-frequency jagged detail
float raggedFlameNoise(vec3 p, float t, float speed, float quality, float warpAmount) {
  vec3 flow = p + vec3(0.0, -t * speed, 0.0);
  float w1 = noise3(flow * 0.95 + vec3(0.0, -t * speed * 0.4, 0.0));
  float w2 = noise3(flow * 0.95 + vec3(5.2, 1.3 - t * speed * 0.4, 2.8));
  vec3 warp = vec3(w1 - 0.5, (w2 - 0.5) * 0.72, (w2 - w1) * 0.92) * warpAmount;
  float base = fbm2(flow + warp);
  if (quality > 0.5) {
    float hiFreq = noise3((flow + warp * 1.35) * 2.75 + vec3(3.1, -t * speed * 0.95, 7.4));
    return base * 0.64 + hiFreq * 0.36;
  }
  return base;
}

// Carefully capped HDR values so core stays luminous pale yellow rather than flat clipped white
vec3 flameColorRamp(float heat) {
  vec3 darkRed     = vec3(0.24, 0.008, 0.001);
  vec3 crimson     = vec3(0.62, 0.045, 0.004);
  vec3 deepOrange  = vec3(1.02, 0.20,  0.012);
  vec3 brightAmber = vec3(1.32, 0.56,  0.055);
  vec3 paleYellow  = vec3(1.58, 1.34,  0.62);

  vec3 c = mix(darkRed, crimson, smoothstep(0.0, 0.26, heat));
  c = mix(c, deepOrange, smoothstep(0.24, 0.54, heat));
  c = mix(c, brightAmber, smoothstep(0.52, 0.80, heat));
  c = mix(c, paleYellow, smoothstep(0.80, 0.99, heat));
  return c;
}
`;

function createFlameShellGeometry(
  radialSegments: number,
  heightSegments: number,
  baseRadius: number,
  height: number,
  lobeStrength: number,
  lobeSeed: number,
  profilePower: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const heights: number[] = [];
  const angles: number[] = [];
  const phases: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= heightSegments; iy++) {
    const v = iy / heightSegments;
    const y = v * height;

    const baseExpand = Math.pow(Math.sin(Math.min(v * 1.12, 1.0) * Math.PI), profilePower);
    const crownTaper = 1.0 - Math.pow(v, 1.75);
    const rProfile = baseRadius * (0.42 * (1.0 - v) + 0.86 * baseExpand) * (0.14 + 0.86 * crownTaper);
    const twist = v * 0.72;

    for (let ix = 0; ix <= radialSegments; ix++) {
      const u = ix / radialSegments;
      const theta = u * Math.PI * 2.0;

      const lobe =
        1.0 +
        lobeStrength *
          (0.55 * Math.sin(theta * 3.0 + lobeSeed + v * 3.4) +
            0.35 * Math.cos(theta * 2.0 - lobeSeed * 1.7 + v * 2.1) +
            0.2 * Math.sin(theta * 5.0 + v * 4.5));

      const r = Math.max(0.008, rProfile * lobe);
      const a = theta + twist;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;

      positions.push(x, y, z);

      const ny = 0.2 + v * 0.55;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      normals.push(nx * invLen, ny * invLen, nz * invLen);

      heights.push(v);
      angles.push(theta);
      phases.push(lobeSeed + Math.sin(theta * 2.0) * 0.5);
    }
  }

  const row = radialSegments + 1;
  for (let iy = 0; iy < heightSegments; iy++) {
    for (let ix = 0; ix < radialSegments; ix++) {
      const a = iy * row + ix;
      const b = a + 1;
      const c = (iy + 1) * row + ix;
      const d = c + 1;
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aHeight', new THREE.Float32BufferAttribute(heights, 1));
  geo.setAttribute('aAngle', new THREE.Float32BufferAttribute(angles, 1));
  geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
  geo.setIndex(indices);
  return geo;
}

interface TongueSpec {
  r0: number;
  r1: number;
  w: number;
  h: number;
  ang: number;
  twist: number;
  seed: number;
  speed: number;
  baseY: number;
}

function createMergedTonguesGeometry(specs: TongueSpec[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const heights: number[] = [];
  const seeds: number[] = [];
  const speeds: number[] = [];
  const indices: number[] = [];

  const widthSegments = 6;
  const heightSegments = 16;
  let vertexOffset = 0;

  for (const spec of specs) {
    for (let iy = 0; iy <= heightSegments; iy++) {
      const v = iy / heightSegments;
      const y = spec.baseY + v * spec.h;

      const rCenter =
        THREE.MathUtils.lerp(spec.r0, spec.r1, Math.pow(v, 0.82)) +
        Math.sin(v * Math.PI) * 0.055;
      const theta = spec.ang + spec.twist * Math.pow(v, 1.05);

      const cx = Math.cos(theta) * rCenter;
      const cz = Math.sin(theta) * rCenter;
      const tx = -Math.sin(theta);
      const tz = Math.cos(theta);
      const rx = Math.cos(theta);
      const rz = Math.sin(theta);

      const wProfile =
        spec.w * Math.sin(Math.pow(v, 0.54) * Math.PI * 0.92 + 0.14) * (1.0 - v * 0.48);

      for (let ix = 0; ix <= widthSegments; ix++) {
        const u = ix / widthSegments;
        const side = (u - 0.5) * 2.0;

        const cup = -side * side * wProfile * 0.34;
        const x = cx + tx * side * wProfile + rx * cup;
        const z = cz + tz * side * wProfile + rz * cup;

        positions.push(x, y, z);

        const nx = rx - tx * side * 0.42;
        const nz = rz - tz * side * 0.42;
        const ny = 0.22 + v * 0.3;
        const invLen = 1.0 / Math.hypot(nx, ny, nz);
        normals.push(nx * invLen, ny * invLen, nz * invLen);

        uvs.push(u, v);
        heights.push(v);
        seeds.push(spec.seed);
        speeds.push(spec.speed);
      }
    }

    const row = widthSegments + 1;
    for (let iy = 0; iy < heightSegments; iy++) {
      for (let ix = 0; ix < widthSegments; ix++) {
        const a = vertexOffset + iy * row + ix;
        const b = a + 1;
        const c = vertexOffset + (iy + 1) * row + ix;
        const d = c + 1;
        indices.push(a, b, d);
        indices.push(a, d, c);
      }
    }
    vertexOffset += (heightSegments + 1) * row;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aHeight', new THREE.Float32BufferAttribute(heights, 1));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geo.setAttribute('aSpeed', new THREE.Float32BufferAttribute(speeds, 1));
  geo.setIndex(indices);
  return geo;
}

function createSmokePlumeGeometry(
  radialSegments: number,
  heightSegments: number,
  bottomRadius: number,
  topRadius: number,
  startY: number,
  height: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const heights: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= heightSegments; iy++) {
    const v = iy / heightSegments;
    const y = startY + v * height;
    const r = THREE.MathUtils.lerp(bottomRadius, topRadius, Math.pow(v, 0.8));

    for (let ix = 0; ix <= radialSegments; ix++) {
      const u = ix / radialSegments;
      const theta = u * Math.PI * 2.0 + v * 0.7;
      positions.push(Math.cos(theta) * r, y, Math.sin(theta) * r);
      normals.push(Math.cos(theta), 0.12, Math.sin(theta));
      heights.push(v);
    }
  }

  const row = radialSegments + 1;
  for (let iy = 0; iy < heightSegments; iy++) {
    for (let ix = 0; ix < radialSegments; ix++) {
      const a = iy * row + ix;
      const b = a + 1;
      const c = (iy + 1) * row + ix;
      const d = c + 1;
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aHeight', new THREE.Float32BufferAttribute(heights, 1));
  geo.setIndex(indices);
  return geo;
}

export class BonfireFlames {
  public readonly group = new THREE.Group();
  public readonly light: THREE.PointLight;

  private readonly sharedUniforms: {
    uTime: { value: number };
    uIgnition: { value: number };
    uFlameHeight: { value: number };
    uFlameWidth: { value: number };
    uWind: { value: THREE.Vector2 };
    uQuality: { value: number };
  };

  private params: FireParams = {
    flameHeight: 1.0,
    windStrength: 0.28,
    windAngleDeg: 35,
    lightIntensity: 6.4,
    lightRadius: 18.0,
    lowQuality: false,
  };

  private ignition = 0.0;
  private flareStart = -999;
  private flareStrength = 1.0;
  private readonly heatWorldPos = new THREE.Vector3();

  constructor() {
    this.group.name = 'BonfireFlames';

    this.sharedUniforms = {
      uTime: { value: 0 },
      uIgnition: { value: 0 },
      uFlameHeight: { value: this.params.flameHeight },
      uFlameWidth: { value: 1.0 },
      uWind: { value: new THREE.Vector2(0.22, 0.16) },
      uQuality: { value: 1.0 },
    };

    // Layer 1: Compact low pale-yellow core (low additive opacity avoids clipped flat white)
    this.addShellLayer({
      name: 'FlameInnerCore',
      geometry: createFlameShellGeometry(18, 14, 0.21, 0.44, 0.18, 4.9, 0.78),
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      renderOrder: 11,
      config: {
        noiseScale: new THREE.Vector3(3.8, 1.8, 3.8),
        speed: 3.1,
        warp: 1.05,
        opacity: 0.26,
        fresnelPower: 2.1,
        swayAmp: 0.06,
        seed: 7.3,
        isCore: 1.0,
      },
    });

    // Layer 2: Compact low-slung turbulent flame body leaving coiled blade uncrowded
    this.addShellLayer({
      name: 'FlameMainBody',
      geometry: createFlameShellGeometry(26, 22, 0.36, 0.80, 0.26, 0.6, 0.68),
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      renderOrder: 10,
      config: {
        noiseScale: new THREE.Vector3(4.1, 1.65, 4.1),
        speed: 2.85,
        warp: 1.38,
        opacity: 0.92,
        fresnelPower: 1.45,
        swayAmp: 0.10,
        seed: 3.1,
        isCore: 0.0,
      },
    });

    // Layer 3: 15 merged ragged tongues (scaled down so flameHeight=1.0 doesn't crowd the blade)
    const tongueSpecs: TongueSpec[] = [
      // 9 main ragged wrapping tongues (0.60 .. 0.95m)
      { r0: 0.21, r1: 0.07, w: 0.21, h: 0.84, ang: 0.0,  twist: 1.20,  seed: 1.1,  speed: 2.65, baseY: 0.02 },
      { r0: 0.17, r1: 0.05, w: 0.18, h: 0.95, ang: 0.70, twist: -1.08, seed: 3.7,  speed: 3.0,  baseY: 0.02 },
      { r0: 0.27, r1: 0.11, w: 0.24, h: 0.68, ang: 1.40, twist: 1.26,  seed: 6.2,  speed: 2.45, baseY: 0.0 },
      { r0: 0.15, r1: 0.06, w: 0.18, h: 0.88, ang: 2.10, twist: 1.02,  seed: 8.9,  speed: 2.85, baseY: 0.02 },
      { r0: 0.25, r1: 0.10, w: 0.22, h: 0.74, ang: 2.80, twist: -1.24, seed: 12.4, speed: 2.62, baseY: 0.01 },
      { r0: 0.19, r1: 0.07, w: 0.19, h: 0.92, ang: 3.50, twist: 1.14,  seed: 15.8, speed: 2.95, baseY: 0.02 },
      { r0: 0.29, r1: 0.12, w: 0.24, h: 0.60, ang: 4.20, twist: -0.95, seed: 18.3, speed: 2.4,  baseY: 0.0 },
      { r0: 0.22, r1: 0.08, w: 0.20, h: 0.79, ang: 4.90, twist: 1.30,  seed: 21.6, speed: 2.75, baseY: 0.02 },
      { r0: 0.16, r1: 0.05, w: 0.17, h: 0.94, ang: 5.58, twist: -1.04, seed: 24.3, speed: 3.05, baseY: 0.02 },
      // 6 low perimeter coal-lick tongues keeping bulk of fire grounded
      { r0: 0.36, r1: 0.19, w: 0.21, h: 0.34, ang: 0.25, twist: 0.50,  seed: 27.1, speed: 2.25, baseY: -0.02 },
      { r0: 0.31, r1: 0.16, w: 0.20, h: 0.44, ang: 1.30, twist: -0.56, seed: 30.4, speed: 2.4,  baseY: -0.01 },
      { r0: 0.40, r1: 0.22, w: 0.23, h: 0.28, ang: 2.35, twist: 0.44,  seed: 33.7, speed: 2.15, baseY: -0.02 },
      { r0: 0.33, r1: 0.17, w: 0.20, h: 0.42, ang: 3.40, twist: -0.52, seed: 36.2, speed: 2.35, baseY: -0.01 },
      { r0: 0.38, r1: 0.20, w: 0.22, h: 0.32, ang: 4.45, twist: 0.48,  seed: 39.9, speed: 2.2,  baseY: -0.02 },
      { r0: 0.30, r1: 0.15, w: 0.19, h: 0.46, ang: 5.45, twist: -0.58, seed: 42.5, speed: 2.42, baseY: -0.01 },
    ];
    this.addMergedTonguesLayer(tongueSpecs);

    // Layer 4: Subtle wispy rising smoke plume
    this.addSmokeLayer(
      'SmokePlume',
      createSmokePlumeGeometry(18, 12, 0.22, 0.88, 0.60, 2.2),
      0.055,
      0.88,
      2.1
    );

    // Single shadow-casting warm point light
    this.light = new THREE.PointLight(0xff842a, 0, 18, 1.75);
    this.light.position.set(0.06, 0.86, 0.05);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(512, 512);
    this.light.shadow.bias = -0.0015;
    this.light.shadow.normalBias = 0.045;
    this.light.shadow.camera.near = 0.22;
    this.light.shadow.camera.far = 22;
    this.group.add(this.light);

    this.applyWindVector();
  }

  private addShellLayer(opts: {
    name: string;
    geometry: THREE.BufferGeometry;
    blending: THREE.Blending;
    side: THREE.Side;
    renderOrder: number;
    config: {
      noiseScale: THREE.Vector3;
      speed: number;
      warp: number;
      opacity: number;
      fresnelPower: number;
      swayAmp: number;
      seed: number;
      isCore: number;
    };
  }): void {
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: opts.blending,
      side: opts.side,
      uniforms: {
        ...this.sharedUniforms,
        uNoiseScale: { value: opts.config.noiseScale },
        uSpeed: { value: opts.config.speed },
        uWarp: { value: opts.config.warp },
        uOpacity: { value: opts.config.opacity },
        uFresnelPower: { value: opts.config.fresnelPower },
        uSwayAmp: { value: opts.config.swayAmp },
        uSeed: { value: opts.config.seed },
        uIsCore: { value: opts.config.isCore },
      },
      vertexShader: /* glsl */ `
        attribute float aHeight;
        attribute float aAngle;
        attribute float aPhase;

        uniform float uTime;
        uniform float uIgnition;
        uniform float uFlameHeight;
        uniform float uFlameWidth;
        uniform vec2 uWind;
        uniform float uSwayAmp;
        uniform float uSeed;

        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vHeight;
        varying float vAngle;
        varying float vSeed;

        void main() {
          vHeight = aHeight;
          vAngle = aAngle;
          vSeed = aPhase + uSeed;

          float ignScale = mix(0.08, 1.0, smoothstep(0.0, 1.0, uIgnition));
          float hScale = ignScale * uFlameHeight;

          vec3 pos = position;
          float widthScale = mix(0.45, 1.0, smoothstep(0.0, 0.72, uIgnition));
          pos.xz *= widthScale * uFlameWidth;
          pos.y *= hScale;
          // Soft-compress the tallest flame tips so they never swallow the sword hilt
          pos.y = pos.y < 1.3 ? pos.y : 1.3 + (pos.y - 1.3) * 0.35;

          float hPow = pow(aHeight, 1.35);
          float swirl = uTime * 1.2 + aHeight * 2.9 + uSeed;
          float sx = sin(swirl * 1.3 + aAngle) * 0.055 * hPow;
          float sz = cos(swirl * 1.1 - aAngle) * 0.055 * hPow;

          float waveX = sin(uTime * 4.2 - aHeight * 5.6 + uSeed) * uSwayAmp * hPow;
          float waveZ = cos(uTime * 3.5 - aHeight * 4.9 + uSeed * 1.3) * uSwayAmp * hPow * 0.85;

          float windFactor = pow(aHeight, 1.6) * ignScale;
          pos.x += (waveX + sx) * ignScale + uWind.x * windFactor * 0.62;
          pos.z += (waveZ + sz) * ignScale + uWind.y * windFactor * 0.62;

          float breath = 1.0 + 0.07 * sin(uTime * 4.6 + aHeight * 6.5 + aAngle * 2.0 + uSeed);
          pos.xz *= breath;

          vLocalPos = vec3(position.x, aHeight * 1.5, position.z);
          vec4 worldPos = modelMatrix * vec4(pos, 1.0);
          vWorldPos = worldPos.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);

          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uIgnition;
        uniform float uQuality;
        uniform vec3 uNoiseScale;
        uniform float uSpeed;
        uniform float uWarp;
        uniform float uOpacity;
        uniform float uFresnelPower;
        uniform float uIsCore;

        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vHeight;
        varying float vAngle;
        varying float vSeed;

        ${NOISE_GLSL}

        void main() {
          if (uIgnition < 0.005) discard;

          vec3 N = normalize(vWorldNormal);
          if (!gl_FrontFacing) N = -N;
          vec3 V = normalize(cameraPosition - vWorldPos);
          float ndv = clamp(abs(dot(N, V)), 0.0, 1.0);

          float fresnel = pow(ndv, uFresnelPower);
          if (fresnel < 0.01) discard;

          vec3 samplePos = vec3(
            vLocalPos.x * uNoiseScale.x,
            vHeight * uNoiseScale.y * 2.1,
            vLocalPos.z * uNoiseScale.z
          ) + vec3(vSeed * 1.37, 0.0, vSeed * 0.91);

          float turb = raggedFlameNoise(samplePos, uTime, uSpeed, uQuality, uWarp);

          float hMod = clamp(
            vHeight + 0.16 * sin(vAngle * 3.0 + uTime * 2.2) + 0.12 * cos(vAngle * 2.0 - uTime * 1.7),
            0.0,
            1.0
          );

          float baseFade = smoothstep(0.0, 0.12, vHeight);
          float topFade = 1.0 - smoothstep(0.70, 1.0, vHeight);
          float ignReveal = smoothstep(0.0, 0.25, uIgnition - vHeight * 0.52 + 0.44);

          if (uIsCore > 0.5) {
            float coreThresh = mix(0.24, 0.72, pow(vHeight, 0.92));
            float coreDensity = smoothstep(coreThresh - 0.08, coreThresh + 0.14, turb);
            float alpha = coreDensity * fresnel * baseFade * topFade * ignReveal * uOpacity;
            if (alpha < 0.008) discard;

            float heat = clamp((1.0 - vHeight * 0.9) * 0.46 + (turb - coreThresh) * 0.85 + fresnel * 0.14, 0.0, 1.0);
            vec3 col = mix(vec3(0.95, 0.28, 0.02), vec3(1.48, 1.24, 0.56), smoothstep(0.32, 0.92, heat)) * alpha;
            gl_FragColor = vec4(col, alpha);
            return;
          }

          // Upward-advected breakup field carves detached floating flame pockets above mid-height
          float detachMask = noise3(vec3(samplePos.x * 1.45, vHeight * 4.4 - uTime * uSpeed * 1.45, samplePos.z * 1.45));
          float gap = smoothstep(0.30, 0.58, detachMask);
          float detachZone = smoothstep(0.36, 0.78, vHeight);
          turb *= mix(1.0, 0.36 + 0.96 * gap, detachZone);

          float thresh = mix(0.24, 0.74, pow(hMod, 0.88));
          // Crisp ragged flame edge instead of soft blurred transition
          float density = smoothstep(thresh - 0.06, thresh + 0.11, turb);
          float alpha = density * fresnel * baseFade * topFade * ignReveal * uOpacity;
          if (alpha < 0.01) discard;

          float heat = clamp((1.0 - hMod * 1.1) * 0.46 + (turb - thresh) * 0.92 + fresnel * 0.14, 0.0, 1.0);
          vec3 col = flameColorRamp(heat);
          float faceDim = gl_FrontFacing ? 1.0 : 0.78;
          gl_FragColor = vec4(col * faceDim, alpha);
        }
      `,
    });

    const mesh = new THREE.Mesh(opts.geometry, mat);
    mesh.name = opts.name;
    mesh.renderOrder = opts.renderOrder;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private addMergedTonguesLayer(specs: TongueSpec[]): void {
    const geo = createMergedTonguesGeometry(specs);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      uniforms: {
        ...this.sharedUniforms,
      },
      vertexShader: /* glsl */ `
        attribute float aHeight;
        attribute float aSeed;
        attribute float aSpeed;

        uniform float uTime;
        uniform float uIgnition;
        uniform float uFlameHeight;
        uniform float uFlameWidth;
        uniform vec2 uWind;

        varying vec2 vUv;
        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vHeight;
        varying float vSeed;
        varying float vSpeed;

        void main() {
          vUv = uv;
          vHeight = aHeight;
          vSeed = aSeed;
          vSpeed = aSpeed;

          float ignScale = mix(0.06, 1.0, smoothstep(0.0, 1.0, uIgnition));
          float hScale = ignScale * uFlameHeight;
          float widthScale = mix(0.42, 1.0, smoothstep(0.0, 0.76, uIgnition));

          vec3 pos = position;
          pos.xz *= widthScale * uFlameWidth;
          pos.y *= hScale;
          // Soft-compress the tallest flame tips so they never swallow the sword hilt
          pos.y = pos.y < 1.3 ? pos.y : 1.3 + (pos.y - 1.3) * 0.35;

          float hPow = pow(aHeight, 1.38);
          float wave = sin(uTime * 4.8 - aHeight * 6.4 + aSeed * 1.9) * 0.13 * hPow * ignScale;
          float crossWave = cos(uTime * 3.9 - aHeight * 4.8 + aSeed * 1.3) * 0.09 * hPow * ignScale;

          float rot = sin(uTime * 2.1 + aSeed) * 0.18 * aHeight * ignScale;
          float cr = cos(rot);
          float sr = sin(rot);
          pos.xz = vec2(pos.x * cr - pos.z * sr, pos.x * sr + pos.z * cr);

          float windFactor = pow(aHeight, 1.6) * ignScale;
          pos.x += wave + uWind.x * windFactor * 0.70;
          pos.z += crossWave + uWind.y * windFactor * 0.70;

          vLocalPos = vec3(position.x, aHeight * 1.7, position.z);
          vec4 worldPos = modelMatrix * vec4(pos, 1.0);
          vWorldPos = worldPos.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);

          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uIgnition;
        uniform float uQuality;

        varying vec2 vUv;
        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vHeight;
        varying float vSeed;
        varying float vSpeed;

        ${NOISE_GLSL}

        void main() {
          if (uIgnition < 0.015) discard;

          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          float viewFade = smoothstep(0.14, 0.56, abs(dot(N, V)));
          if (viewFade < 0.01) discard;

          float edgeMask = smoothstep(0.10, 0.80, 1.0 - abs(vUv.x - 0.5) * 2.0);
          if (edgeMask < 0.01) discard;

          vec3 p = vec3(vUv.x * 3.8 + vSeed * 1.7, vHeight * 2.5, vSeed * 2.3 + vLocalPos.z * 1.8);
          float n = raggedFlameNoise(p, uTime, vSpeed, uQuality, 1.32);

          // Break up smooth ribbons into ragged detaching tongues that fade as they rise
          float detachMask = noise3(vec3(p.x * 1.55, vHeight * 4.8 - uTime * vSpeed * 1.5, p.z * 1.55));
          float gap = smoothstep(0.32, 0.60, detachMask);
          float detachZone = smoothstep(0.34, 0.78, vHeight);
          n *= mix(1.0, 0.34 + 0.98 * gap, detachZone);

          float thresh = mix(0.22, 0.70, pow(vHeight, 0.9));
          float density = smoothstep(thresh - 0.06, thresh + 0.11, n * (0.46 + 0.72 * edgeMask));

          float baseFade = smoothstep(0.0, 0.15, vHeight);
          float topFade = 1.0 - smoothstep(0.58, 0.94, vHeight);
          float ignMask = smoothstep(0.0, 0.28, uIgnition - vHeight * 0.45 + 0.30);

          float alpha = density * edgeMask * baseFade * (0.24 + 0.76 * topFade) * viewFade * ignMask * 0.88;
          if (alpha < 0.012) discard;

          float heat = clamp((1.0 - vHeight * 1.12) * 0.42 + (n - thresh) * 0.90 + edgeMask * 0.14, 0.0, 1.0);
          vec3 col = flameColorRamp(heat);

          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'FlameTongues';
    mesh.renderOrder = 12;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private addSmokeLayer(
    name: string,
    geometry: THREE.BufferGeometry,
    maxAlpha: number,
    speed: number,
    seed: number
  ): void {
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      uniforms: {
        ...this.sharedUniforms,
        uMaxAlpha: { value: maxAlpha },
        uSpeed: { value: speed },
        uSeed: { value: seed },
      },
      vertexShader: /* glsl */ `
        attribute float aHeight;

        uniform float uTime;
        uniform float uFlameHeight;
        uniform float uFlameWidth;
        uniform vec2 uWind;
        uniform float uSeed;

        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vHeight;

        void main() {
          vHeight = aHeight;
          vec3 pos = position;
          pos.y = mix(0.65 * uFlameHeight, pos.y + 0.2 * (uFlameHeight - 1.0), aHeight);

          float windLift = pow(aHeight, 1.25);
          pos.x += uWind.x * windLift * 1.8 + sin(uTime * 0.7 + aHeight * 3.0 + uSeed) * 0.12 * aHeight;
          pos.z += uWind.y * windLift * 1.8 + cos(uTime * 0.6 + aHeight * 2.5 + uSeed) * 0.12 * aHeight;

          vLocalPos = position;
          vec4 wp = modelMatrix * vec4(pos, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uIgnition;
        uniform float uQuality;
        uniform float uMaxAlpha;
        uniform float uSpeed;
        uniform float uSeed;

        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vHeight;

        ${NOISE_GLSL}

        void main() {
          float smokeActive = mix(0.18, 1.0, smoothstep(0.0, 0.85, uIgnition));
          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          float fresnel = pow(clamp(abs(dot(N, V)), 0.0, 1.0), 2.35);
          if (fresnel < 0.02) discard;

          vec3 p = vLocalPos * vec3(1.5, 0.9, 1.5) + vec3(uSeed, 0.0, uSeed * 0.6);
          float n = raggedFlameNoise(p, uTime, uSpeed * 0.5, uQuality, 0.72);
          float wisp = smoothstep(0.46, 0.86, n);

          float fadeIn = smoothstep(0.0, 0.36, vHeight);
          float fadeOut = 1.0 - smoothstep(0.45, 1.0, vHeight);
          float alpha = wisp * fadeIn * fadeOut * fresnel * uMaxAlpha * smokeActive;
          if (alpha < 0.004) discard;

          vec3 coldSmoke = vec3(0.09, 0.10, 0.13);
          vec3 warmTint = vec3(0.28, 0.11, 0.035) * uIgnition;
          vec3 col = mix(warmTint, coldSmoke, smoothstep(0.0, 0.44, vHeight));

          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = name;
    mesh.renderOrder = 8;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private applyWindVector(): void {
    const rad = THREE.MathUtils.degToRad(this.params.windAngleDeg);
    this.sharedUniforms.uWind.value.set(
      Math.cos(rad) * this.params.windStrength,
      Math.sin(rad) * this.params.windStrength
    );
  }

  public getIgnition(): number {
    return this.ignition;
  }

  public getWindVector(): THREE.Vector2 {
    return this.sharedUniforms.uWind.value;
  }

  public setIgnition(value: number): void {
    this.ignition = THREE.MathUtils.clamp(value, 0, 1);
    this.sharedUniforms.uIgnition.value = this.ignition;
  }

  public setParams(next: Partial<FireParams>): void {
    Object.assign(this.params, next);
    this.sharedUniforms.uFlameHeight.value = this.params.flameHeight;
    this.sharedUniforms.uQuality.value = this.params.lowQuality ? 0.0 : 1.0;
    this.applyWindVector();

    const targetMapSize = this.params.lowQuality ? 256 : 512;
    if (this.light.shadow.mapSize.x !== targetMapSize) {
      this.light.shadow.mapSize.set(targetMapSize, targetMapSize);
      this.light.shadow.map?.dispose();
      this.light.shadow.map = null;
    }
  }

  public getHeatPlumeWorldPosition(target: THREE.Vector3): THREE.Vector3 {
    const h = 1.02 * this.params.flameHeight * THREE.MathUtils.lerp(0.25, 1.0, this.ignition);
    const wind = this.sharedUniforms.uWind.value;
    this.heatWorldPos.set(wind.x * 0.45 * this.ignition, h, wind.y * 0.45 * this.ignition);
    return target.copy(this.heatWorldPos).applyMatrix4(this.group.matrixWorld);
  }

  public setFlameWidth(scale: number): void {
    this.sharedUniforms.uFlameWidth.value = scale;
  }

  public triggerFlare(elapsedTime: number, strength = 1.0): void {
    this.flareStart = elapsedTime;
    this.flareStrength = strength;
  }

  public update(elapsedTime: number): void {
    this.sharedUniforms.uTime.value = elapsedTime;

    const flareAge = elapsedTime - this.flareStart;
    const flareEnv =
      flareAge >= 0 && flareAge < 1.8
        ? (1.0 - Math.exp(-flareAge * 20.0)) * Math.exp(-flareAge * 2.45) * 1.38 * this.flareStrength
        : 0.0;

    this.sharedUniforms.uFlameHeight.value = this.params.flameHeight * (1.0 + flareEnv * 0.38);

    const f1 = Math.sin(elapsedTime * 2.3 + 0.7) * 0.5 + 0.5;
    const f2 = Math.sin(elapsedTime * 5.7 + Math.sin(elapsedTime * 1.3) * 1.4) * 0.5 + 0.5;
    const f3 = Math.sin(elapsedTime * 11.3 + 2.1) * 0.5 + 0.5;
    const flicker = f1 * 0.45 + f2 * 0.35 + f3 * 0.2 - 0.5;

    const emberFloor = 0.09;
    const activeFactor = THREE.MathUtils.lerp(emberFloor, 1.0, this.ignition);
    const intensityMod = 0.86 + flicker * 0.28;
    const radiusScale = Math.max(1.0, this.params.lightRadius / 18.0);
    this.light.distance = this.params.lightRadius * (1.0 + flareEnv * 0.25);
    this.light.decay = 1.75 / Math.pow(radiusScale, 0.55);
    this.light.intensity = this.params.lightIntensity * activeFactor * intensityMod * (1.0 + flareEnv * 0.95);

    const jitterScale = this.ignition;
    const effectiveHeight = this.params.flameHeight * (1.0 + flareEnv * 0.25);
    const orbitAngle = elapsedTime * 0.65;
    const orbitR = 0.08 * jitterScale;
    this.light.position.set(
      Math.cos(orbitAngle) * orbitR + (Math.sin(elapsedTime * 4.1) * 0.03 + Math.cos(elapsedTime * 7.3) * 0.02) * jitterScale,
      0.82 * Math.max(0.55, effectiveHeight) + flicker * 0.07 * jitterScale,
      Math.sin(orbitAngle) * orbitR + (Math.cos(elapsedTime * 3.7) * 0.03 + Math.sin(elapsedTime * 6.9) * 0.02) * jitterScale
    );
  }

  public dispose(): void {
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}
