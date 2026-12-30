import * as THREE from 'three';

const MAX_EMBERS = 600;
const BURST_COUNT = 180;

export class BonfireEmbers {
  public readonly group = new THREE.Group();

  private readonly ambientMesh: THREE.InstancedMesh;
  private readonly burstMesh: THREE.InstancedMesh;
  private readonly ambientMat: THREE.ShaderMaterial;
  private readonly burstMat: THREE.ShaderMaterial;

  private targetCount = 260;
  private lowQuality = false;

  constructor() {
    this.group.name = 'BonfireEmbers';

    // 1. Continuous velocity-stretched swirling embers (InstancedMesh, 1 draw call)
    const baseQuad = new THREE.PlaneGeometry(1, 1);
    const origins = new Float32Array(MAX_EMBERS * 3);
    const seeds = new Float32Array(MAX_EMBERS * 4);
    const extras = new Float32Array(MAX_EMBERS * 3);

    for (let i = 0; i < MAX_EMBERS; i++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = 0.06 + Math.pow(Math.random(), 0.78) * 0.46;
      origins[i * 3] = Math.cos(ang) * rad;
      origins[i * 3 + 1] = 0.12 + Math.random() * 0.22;
      origins[i * 3 + 2] = Math.sin(ang) * rad;

      seeds[i * 4] = Math.random(); // phase
      seeds[i * 4 + 1] = 0.10 + Math.random() * 0.48; // swirl expansion
      seeds[i * 4 + 2] = (Math.random() > 0.5 ? 1 : -1) * (1.2 + Math.random() * 2.4); // swirl speed
      seeds[i * 4 + 3] = 1.2 + Math.random() * 3.8; // varied lifetime (1.2..5.0s)

      // Power-law size variation: mostly fine crisp sparks with occasional larger glowing streaks
      const baseSize = 0.011 + Math.pow(Math.random(), 2.0) * 0.020;
      // Keep embers swirling low around the fire & lower blade, never floating above the sword
      const maxHeight = 0.42 + Math.pow(Math.random(), 2.2) * 0.96;
      const isAmbient = i % 5 === 0 ? 1.0 : 0.0;

      extras[i * 3] = baseSize;
      extras[i * 3 + 1] = maxHeight;
      extras[i * 3 + 2] = isAmbient;
    }

    baseQuad.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origins, 3));
    baseQuad.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    baseQuad.setAttribute('aExtra', new THREE.InstancedBufferAttribute(extras, 3));

    this.ambientMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uIgnition: { value: 0 },
        uWind: { value: new THREE.Vector2(0.2, 0.15) },
        uPixelRatio: { value: 1 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aOrigin;
        attribute vec4 aSeed;
        attribute vec3 aExtra;

        uniform float uTime;
        uniform float uIgnition;
        uniform vec2 uWind;

        varying vec2 vUv;
        varying float vLife;
        varying float vIntensity;

        vec3 evalEmberPos(float life, float t, vec3 origin, vec4 seed, float maxH, vec2 wind, float ign) {
          float phase = seed.x;
          float swirlExpand = seed.y;
          float swirlSpeed = seed.z;

          float hLimit = mix(0.68, maxH, ign);
          float rise = pow(life, 0.85) * hLimit;

          float theta = phase * 6.283185 + t * swirlSpeed * 0.85 + life * 5.4;
          float rad = length(origin.xz) + swirlExpand * pow(life, 0.88) * mix(0.45, 1.15, ign);
          float wobbleX = sin(t * 2.8 + phase * 19.0 + life * 6.5) * 0.10 * life;
          float wobbleZ = cos(t * 2.4 + phase * 23.0 + life * 5.8) * 0.10 * life;

          return vec3(
            cos(theta) * rad + wobbleX + wind.x * pow(life, 1.35) * mix(0.32, 1.75, ign),
            origin.y + rise,
            sin(theta) * rad + wobbleZ + wind.y * pow(life, 1.35) * mix(0.32, 1.75, ign)
          );
        }

        void main() {
          vUv = uv;
          float phase = aSeed.x;
          float lifetime = aSeed.w;
          float baseSize = aExtra.x;
          float maxH = aExtra.y;
          float isAmbient = aExtra.z;

          float emberActive = mix(isAmbient * 0.72, 1.0, smoothstep(0.0, 0.75, uIgnition));
          if (emberActive < 0.02) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vIntensity = 0.0;
            return;
          }

          float life = fract(uTime / lifetime + phase);
          vLife = life;

          float dt = 0.032;
          vec3 pNow = evalEmberPos(life, uTime, aOrigin, aSeed, maxH, uWind, uIgnition);
          float heightCutoff = 1.0 - smoothstep(1.32, 1.68, pNow.y);
          float fadeIn = smoothstep(0.0, 0.07, life);
          float fadeOut = 1.0 - smoothstep(0.46, 0.86, life);
          float flicker = 0.70 + 0.30 * sin(uTime * 13.0 + phase * 43.0);
          vIntensity = fadeIn * fadeOut * flicker * emberActive * heightCutoff * mix(0.52, 1.12, uIgnition);
          if (vIntensity < 0.008) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }

          vec3 pNext = evalEmberPos(min(life + dt / lifetime, 1.0), uTime + dt, aOrigin, aSeed, maxH, uWind, uIgnition);

          vec4 vNow = modelViewMatrix * vec4(pNow, 1.0);
          vec4 vNext = modelViewMatrix * vec4(pNext, 1.0);

          vec2 vel2d = (vNext.xy - vNow.xy) / dt;
          float speed = length(vel2d);
          vec2 dir = speed > 0.001 ? vel2d / speed : vec2(0.0, 1.0);
          // Positive-Z CCW winding: cross(side, dir) = (dir.x^2 + dir.y^2) = +1
          vec2 side = vec2(dir.y, -dir.x);

          float size = baseSize * mix(0.75, 1.0, uIgnition) * mix(1.05, 0.44, life);
          float streakLen = size * (1.45 + clamp(speed * 1.05, 0.0, 2.8));
          float streakWid = size * 0.76;

          vNow.xy += dir * (position.y * streakLen) + side * (position.x * streakWid);

          gl_Position = projectionMatrix * vNow;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vLife;
        varying float vIntensity;

        void main() {
          vec2 q = (vUv - 0.5) * 2.0;
          float r2 = q.x * q.x * 1.35 + q.y * q.y * 0.9;
          if (r2 > 1.0) discard;

          float f = max(0.0, 1.0 - r2);
          float glow = f * f * (1.25 - 0.25 * r2);

          // Fade out warm yellow -> orange -> warm ember-orange without lingering thin dark-red lines
          vec3 paleYellow = vec3(1.85, 1.58, 0.68);
          vec3 orange     = vec3(1.45, 0.48, 0.04);
          vec3 emberFade  = vec3(0.68, 0.12, 0.01);

          vec3 col = mix(paleYellow, orange, smoothstep(0.06, 0.42, vLife));
          col = mix(col, emberFade, smoothstep(0.40, 0.86, vLife));

          float alpha = glow * vIntensity;
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    });

    this.ambientMesh = new THREE.InstancedMesh(baseQuad, this.ambientMat, MAX_EMBERS);
    this.ambientMesh.name = 'SwirlingEmbers';
    this.ambientMesh.count = this.targetCount;
    this.ambientMesh.renderOrder = 14;
    this.ambientMesh.frustumCulled = false;
    this.group.add(this.ambientMesh);

    // 2. Velocity-stretched ignition burst wave (InstancedMesh, 1 draw call)
    const burstQuad = new THREE.PlaneGeometry(1, 1);
    const bOrigins = new Float32Array(BURST_COUNT * 3);
    const bVels = new Float32Array(BURST_COUNT * 3);
    const bSeeds = new Float32Array(BURST_COUNT * 2);

    for (let i = 0; i < BURST_COUNT; i++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = 0.04 + Math.random() * 0.28;
      bOrigins[i * 3] = Math.cos(ang) * rad;
      bOrigins[i * 3 + 1] = 0.14 + Math.random() * 0.32;
      bOrigins[i * 3 + 2] = Math.sin(ang) * rad;

      const outSpeed = 0.7 + Math.pow(Math.random(), 0.7) * 1.95;
      bVels[i * 3] = Math.cos(ang) * outSpeed;
      bVels[i * 3 + 1] = 1.65 + Math.random() * 2.65;
      bVels[i * 3 + 2] = Math.sin(ang) * outSpeed;

      bSeeds[i * 2] = 1.3 + Math.random() * 1.7; // lifetime
      bSeeds[i * 2 + 1] = 0.014 + Math.pow(Math.random(), 1.8) * 0.026; // size
    }

    burstQuad.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(bOrigins, 3));
    burstQuad.setAttribute('aVel', new THREE.InstancedBufferAttribute(bVels, 3));
    burstQuad.setAttribute('aSeed', new THREE.InstancedBufferAttribute(bSeeds, 2));

    this.burstMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uBurstStart: { value: -999 },
        uWind: { value: new THREE.Vector2(0.2, 0.15) },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aOrigin;
        attribute vec3 aVel;
        attribute vec2 aSeed;

        uniform float uTime;
        uniform float uBurstStart;
        uniform vec2 uWind;

        varying vec2 vUv;
        varying float vLife;
        varying float vAlpha;

        vec3 evalBurst(float age, vec3 origin, vec3 vel, vec2 wind) {
          float drag = (1.0 - exp(-age * 2.2)) / 2.2;
          float swirlAng = age * (vel.x > 0.0 ? 1.8 : -1.8);
          float cs = cos(swirlAng);
          float sn = sin(swirlAng);

          vec3 offset = vec3(vel.x * drag, vel.y * drag + age * 0.42 - age * age * 0.28, vel.z * drag);
          offset.xz = vec2(offset.x * cs - offset.z * sn, offset.x * sn + offset.z * cs);
          offset.xz += wind * age * age * 0.35;
          return origin + offset;
        }

        void main() {
          vUv = uv;
          float age = uTime - uBurstStart;
          float lifetime = aSeed.x;
          if (age < 0.0 || age > lifetime) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            return;
          }

          float life = age / lifetime;
          vLife = life;

          float dt = 0.025;
          vec3 pNow = evalBurst(age, aOrigin, aVel, uWind);
          vec3 pNext = evalBurst(age + dt, aOrigin, aVel, uWind);

          vec4 vNow = modelViewMatrix * vec4(pNow, 1.0);
          vec4 vNext = modelViewMatrix * vec4(pNext, 1.0);

          vec2 vel2d = (vNext.xy - vNow.xy) / dt;
          float speed = length(vel2d);
          vec2 dir = speed > 0.001 ? vel2d / speed : vec2(0.0, 1.0);
          vec2 side = vec2(dir.y, -dir.x);

          float size = aSeed.y * mix(1.2, 0.40, life);
          float streakLen = size * (1.7 + clamp(speed * 1.0, 0.0, 3.6));
          float streakWid = size * 0.68;

          vNow.xy += dir * (position.y * streakLen) + side * (position.x * streakWid);
          float burstCutoff = 1.0 - smoothstep(1.60, 2.05, pNow.y);
          vAlpha = (1.0 - smoothstep(0.42, 1.0, life)) * (0.85 + 0.15 * sin(uTime * 19.0 + aSeed.y * 220.0)) * burstCutoff;

          gl_Position = projectionMatrix * vNow;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vLife;
        varying float vAlpha;

        void main() {
          vec2 q = (vUv - 0.5) * 2.0;
          float r2 = q.x * q.x * 1.35 + q.y * q.y * 0.9;
          if (r2 > 1.0) discard;

          float f = max(0.0, 1.0 - r2);
          float glow = f * f * (1.25 - 0.25 * r2);
          vec3 paleYellow = vec3(2.15, 1.85, 0.85);
          vec3 orange     = vec3(1.65, 0.52, 0.05);
          vec3 darkRed    = vec3(0.42, 0.025, 0.002);

          vec3 col = mix(paleYellow, orange, smoothstep(0.06, 0.40, vLife));
          col = mix(col, darkRed, smoothstep(0.40, 0.94, vLife));

          float alpha = glow * vAlpha;
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    });

    this.burstMesh = new THREE.InstancedMesh(burstQuad, this.burstMat, BURST_COUNT);
    this.burstMesh.name = 'IgnitionBurstEmbers';
    this.burstMesh.renderOrder = 15;
    this.burstMesh.frustumCulled = false;
    this.burstMesh.visible = false;
    this.group.add(this.burstMesh);
  }

  public setCount(count: number): void {
    this.targetCount = THREE.MathUtils.clamp(Math.round(count), 40, MAX_EMBERS);
    this.applyCount();
  }

  public setLowQuality(low: boolean): void {
    this.lowQuality = low;
    this.applyCount();
  }

  private applyCount(): void {
    this.ambientMesh.count = this.lowQuality
      ? Math.max(40, Math.floor(this.targetCount * 0.5))
      : this.targetCount;
  }

  public triggerBurst(elapsedTime: number): void {
    this.burstMat.uniforms.uBurstStart.value = elapsedTime;
    this.burstMesh.visible = true;
  }

  public update(elapsedTime: number, ignition: number, wind: THREE.Vector2, pixelRatio: number): void {
    this.ambientMat.uniforms.uTime.value = elapsedTime;
    this.ambientMat.uniforms.uIgnition.value = ignition;
    this.ambientMat.uniforms.uWind.value.copy(wind);
    this.ambientMat.uniforms.uPixelRatio.value = pixelRatio;

    const burstAge = elapsedTime - (this.burstMat.uniforms.uBurstStart.value as number);
    const burstActive = burstAge >= 0 && burstAge <= 3.2;
    this.burstMesh.visible = burstActive;
    if (burstActive) {
      this.burstMat.uniforms.uTime.value = elapsedTime;
      this.burstMat.uniforms.uWind.value.copy(wind);
    }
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
