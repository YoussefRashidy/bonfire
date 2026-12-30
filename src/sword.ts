import * as THREE from 'three';
import { createRustIronTextures } from './textures';

function createCoiledBladeGeometry(): THREE.BufferGeometry {
  const heightSegs = 72;
  // 12-point solid diamond cross-section:
  // Neighboring inset points ([0.93, 0.07] .. [0.07, 0.93]) lie on the exact |x| + |z| = 1
  // diamond planes so all 4 broad diamond bevel faces get flat, un-smeared planar normals,
  // while the 4 ridge/edge vertices ([±1, 0], [0, ±1]) catch crisp metallic highlight lines.
  const profile: Array<[number, number]> = [
    [1.0, 0.0],
    [0.93, 0.07],
    [0.07, 0.93],
    [0.0, 1.0],
    [-0.07, 0.93],
    [-0.93, 0.07],
    [-1.0, 0.0],
    [-0.93, -0.07],
    [-0.07, -0.93],
    [0.0, -1.0],
    [0.07, -0.93],
    [0.93, -0.07],
  ];
  const ringCount = profile.length;

  const positions: number[] = [];
  const uvs: number[] = [];
  const bladeHeights: number[] = [];
  const indices: number[] = [];

  const yStart = -0.08;
  const yEnd = 1.64;
  const twistStart = -Math.PI * 0.35;
  const twistEnd = Math.PI * 1.0; // ~243° total twist, ending aligned with crossguard along X

  for (let iy = 0; iy <= heightSegs; iy++) {
    const v = iy / heightSegs;
    const y = THREE.MathUtils.lerp(yStart, yEnd, v);

    // Substantial forged width and ~50% diamond spine thickness so edge-on views never pinch
    const halfWidth = THREE.MathUtils.lerp(0.054, 0.136, Math.pow(v, 0.52));
    const halfThick = halfWidth * THREE.MathUtils.lerp(0.58, 0.47, v);

    // Gentle helical wave returning smoothly to (0, 0) at base and crossguard
    const centerAngle = v * Math.PI * 1.45;
    const bendAmp = 0.034 * Math.sin(v * Math.PI) * (0.35 + 0.65 * v);
    const cx = Math.cos(centerAngle) * bendAmp;
    const cz = Math.sin(centerAngle) * bendAmp;

    // Subtle forged surface undulation without creating narrow waists
    const hammer = 1.0 + 0.018 * Math.sin(v * 23.0) + 0.012 * Math.cos(v * 15.0);

    // Smooth twist progression easing gently into the crossguard shoulder at v = 1
    const twistEase = v - 0.06 * Math.sin(v * Math.PI * 2.0);
    const twist = THREE.MathUtils.lerp(twistStart, twistEnd, twistEase);
    const ct = Math.cos(twist);
    const st = Math.sin(twist);

    for (let ip = 0; ip <= ringCount; ip++) {
      const idx = ip % ringCount;
      const px = profile[idx][0] * halfWidth * hammer;
      const pz = profile[idx][1] * halfThick * hammer;

      const x = cx + px * ct - pz * st;
      const z = cz + px * st + pz * ct;

      positions.push(x, y, z);
      uvs.push(ip / ringCount, v * 3.4);
      bladeHeights.push(v);
    }
  }

  const row = ringCount + 1;
  for (let iy = 0; iy < heightSegs; iy++) {
    for (let ip = 0; ip < ringCount; ip++) {
      const a = iy * row + ip;
      const b = a + 1;
      const c = (iy + 1) * row + ip;
      const d = c + 1;
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aBladeHeight', new THREE.Float32BufferAttribute(bladeHeights, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createCrossguardGeometry(): THREE.BufferGeometry {
  const segs = 28;
  const ring = 8;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const t = u * 2.0 - 1.0; // -1..1
    const absT = Math.abs(t);

    // Bold 0.68m forged crossguard curving gracefully downward with flared hammered quillon tips
    const x = t * 0.34;
    const y = -Math.pow(absT, 1.75) * 0.068 + Math.sin(absT * Math.PI) * 0.022;
    const z = Math.sin(t * 2.1) * 0.014;

    const flare = 1.0 + Math.pow(absT, 3.6) * 0.45;
    const rY = THREE.MathUtils.lerp(0.068, 0.036, Math.pow(absT, 0.65)) * flare;
    const rZ = THREE.MathUtils.lerp(0.078, 0.038, absT) * flare;

    for (let j = 0; j <= ring; j++) {
      const ang = (j / ring) * Math.PI * 2;
      const py = y + Math.sin(ang) * rY;
      const pz = z + Math.cos(ang) * rZ;
      positions.push(x, py, pz);
      uvs.push(u * 2.0, j / ring);
    }
  }

  const row = ring + 1;
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < ring; j++) {
      const a = i * row + j;
      const b = a + 1;
      const c = (i + 1) * row + j;
      const d = c + 1;
      indices.push(a, c, d);
      indices.push(a, d, b);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createGripGeometry(): THREE.BufferGeometry {
  const segs = 24;
  const ring = 12;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const v = i / segs;
    const y = 1.67 + v * 0.41;
    const baseR = THREE.MathUtils.lerp(0.048, 0.040, Math.sin(v * Math.PI) * 0.25);
    for (let j = 0; j <= ring; j++) {
      const u = j / ring;
      const ang = u * Math.PI * 2;
      // Distinct spiral leather/cord wrap ridges
      const wrap = 1.0 + 0.16 * Math.sin(v * Math.PI * 16.0 + ang);
      const r = baseR * wrap;
      positions.push(Math.cos(ang) * r, y, Math.sin(ang) * r);
      uvs.push(u, v * 2.4);
    }
  }

  const row = ring + 1;
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < ring; j++) {
      const a = i * row + j;
      const b = a + 1;
      const c = (i + 1) * row + j;
      const d = c + 1;
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export class CoiledSword {
  public readonly group = new THREE.Group();
  public readonly hitbox: THREE.Mesh;

  private readonly uniforms = {
    uIgnition: { value: 0 },
    uTime: { value: 0 },
  };
  private readonly textures = createRustIronTextures();
  private readonly anchorLocal = new THREE.Vector3(0, 1.20, 0);

  constructor() {
    this.group.name = 'CoiledSword';
    // Planted point-down at center, melancholic tilt
    this.group.position.set(0, 0.04, 0);
    this.group.rotation.set(0.05, 0.34, -0.115);

    // 1. Spiral-twisted blade with molten base glow + cool/warm rim light
    const bladeGeo = createCoiledBladeGeometry();
    const bladeMat = new THREE.MeshStandardMaterial({
      map: this.textures.map,
      normalMap: this.textures.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: this.textures.roughnessMap,
      roughness: 0.52,
      metalness: 0.56,
    });
    bladeMat.customProgramCacheKey = () => 'coiled-sword-blade-v3';
    bladeMat.onBeforeCompile = (shader) => {
      shader.uniforms.uIgnition = this.uniforms.uIgnition;
      shader.uniforms.uTime = this.uniforms.uTime;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute float aBladeHeight;
          varying float vBladeHeight;
          varying vec3 vSwordLocal;
          `
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          vBladeHeight = aBladeHeight;
          vSwordLocal = position;
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uIgnition;
          uniform float uTime;
          varying float vBladeHeight;
          varying vec3 vSwordLocal;
          float swNoise(vec3 p) {
            return sin(p.x * 22.0 + sin(p.y * 14.0)) * 0.5 + 0.5;
          }
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          // Molten orange gradient near base fading smoothly into cold oxidized iron
          float baseGlow = smoothstep(0.60, 0.03, vBladeHeight);
          float vein = swNoise(vSwordLocal * 1.6 + vec3(0.0, -uTime * 0.42, 0.0));
          float pulse = 0.88 + 0.12 * sin(uTime * 3.0 + vBladeHeight * 6.5);
          float heatFactor = baseGlow * (0.62 + 0.38 * vein) * mix(0.28, 1.0, uIgnition) * pulse;
          vec3 molten = mix(vec3(1.15, 0.16, 0.01), vec3(2.15, 0.62, 0.06), smoothstep(0.18, 0.90, heatFactor));
          totalEmissiveRadiance += molten * heatFactor * 0.9;

          // Delicate crisp rim light so twisted blade edges read vividly without looking painted
          float rim = pow(1.0 - clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0), 2.9);
          vec3 coolRim = vec3(0.30, 0.42, 0.64) * rim * 0.56;
          vec3 warmRim = vec3(0.95, 0.34, 0.06) * rim * mix(0.18, 0.78, uIgnition) * smoothstep(1.0, 0.08, vBladeHeight);
          totalEmissiveRadiance += coolRim + warmRim;

          // Subtle analytical metallic reflection so diamond facets separate cleanly from every angle
          vec3 nView = normalize(vNormal);
          vec3 vDir = normalize(vViewPosition);
          vec3 reflView = reflect(-vDir, nView);
          float skySheen = smoothstep(-0.25, 0.85, reflView.y);
          float fireBounce = smoothstep(0.25, -0.85, reflView.y) * smoothstep(1.0, 0.05, vBladeHeight);
          float specFresnel = 0.35 + 0.65 * pow(1.0 - clamp(abs(dot(nView, vDir)), 0.0, 1.0), 2.0);
          vec3 coolFacet = vec3(0.14, 0.20, 0.32) * skySheen * specFresnel;
          vec3 warmFacet = vec3(0.52, 0.20, 0.04) * fireBounce * mix(0.15, 0.85, uIgnition) * specFresnel;
          totalEmissiveRadiance += coolFacet + warmFacet;
          `
        );
    };

    const blade = new THREE.Mesh(bladeGeo, bladeMat);
    blade.name = 'CoiledBlade';
    blade.castShadow = true;
    blade.receiveShadow = true;
    this.group.add(blade);

    // 2. Sculpted rusted iron hilt material with cool moonlit rim + upward warm fire glow
    const hiltMat = new THREE.MeshStandardMaterial({
      map: this.textures.map,
      normalMap: this.textures.normalMap,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughnessMap: this.textures.roughnessMap,
      roughness: 0.66,
      metalness: 0.72,
      color: 0xb0a9a4,
    });
    hiltMat.customProgramCacheKey = () => 'coiled-sword-hilt-v2';
    hiltMat.onBeforeCompile = (shader) => {
      shader.uniforms.uIgnition = this.uniforms.uIgnition;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying float vHiltWorldNormalY;
          `
        )
        .replace(
          '#include <beginnormal_vertex>',
          /* glsl */ `
          #include <beginnormal_vertex>
          vHiltWorldNormalY = normalize(mat3(modelMatrix) * objectNormal).y;
          `
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uIgnition;
          varying float vHiltWorldNormalY;
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          float rim = pow(1.0 - clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0), 2.7);
          vec3 coolRim = vec3(0.34, 0.46, 0.68) * rim * 0.62;
          float underFace = smoothstep(0.25, -0.85, vHiltWorldNormalY);
          vec3 warmUnder = vec3(1.12, 0.36, 0.05) * underFace * mix(0.12, 0.58, uIgnition);
          totalEmissiveRadiance += coolRim + warmUnder;
          `
        );
    };

    const crossguard = new THREE.Mesh(createCrossguardGeometry(), hiltMat);
    crossguard.name = 'Crossguard';
    crossguard.position.y = 1.64;
    crossguard.castShadow = true;
    crossguard.receiveShadow = true;
    this.group.add(crossguard);

    // Prominent forged hexagonal central boss / rain-guard seated flush against crossguard
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.082, 0.11, 6), hiltMat);
    collar.name = 'CrossguardBoss';
    collar.position.y = 1.62;
    collar.rotation.y = Math.PI / 6;
    collar.castShadow = true;
    collar.receiveShadow = true;
    this.group.add(collar);

    // Iron ring ferrules framing the wrapped grip
    const lowerFerrule = new THREE.Mesh(new THREE.TorusGeometry(0.052, 0.015, 7, 14), hiltMat);
    lowerFerrule.rotation.x = Math.PI / 2;
    lowerFerrule.position.y = 1.69;
    this.group.add(lowerFerrule);

    const upperFerrule = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.014, 7, 14), hiltMat);
    upperFerrule.rotation.x = Math.PI / 2;
    upperFerrule.position.y = 2.07;
    this.group.add(upperFerrule);

    // Thick spiral-wrapped grip with subtle cool edge rim
    const gripMat = new THREE.MeshStandardMaterial({
      map: this.textures.map,
      normalMap: this.textures.normalMap,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughness: 0.9,
      metalness: 0.22,
      color: 0x5c514a,
    });
    gripMat.customProgramCacheKey = () => 'coiled-sword-grip-v2';
    gripMat.onBeforeCompile = (shader) => {
      shader.uniforms.uIgnition = this.uniforms.uIgnition;
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uIgnition;
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          float rim = pow(1.0 - clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0), 2.4);
          totalEmissiveRadiance += vec3(0.24, 0.30, 0.44) * rim * 0.72 + vec3(0.32, 0.12, 0.03) * rim * uIgnition * 0.4;
          `
        );
    };
    const grip = new THREE.Mesh(createGripGeometry(), gripMat);
    grip.name = 'Grip';
    grip.castShadow = true;
    grip.receiveShadow = true;
    this.group.add(grip);

    // Heavy sculpted octagonal pommel + small top finial
    const pommel = new THREE.Mesh(new THREE.OctahedronGeometry(0.080, 1), hiltMat);
    pommel.name = 'Pommel';
    pommel.scale.set(1.0, 1.28, 0.92);
    pommel.position.y = 2.16;
    pommel.castShadow = true;
    pommel.receiveShadow = true;
    this.group.add(pommel);

    const finial = new THREE.Mesh(new THREE.OctahedronGeometry(0.026, 0), hiltMat);
    finial.name = 'PommelFinial';
    finial.scale.set(1.0, 1.35, 1.0);
    finial.position.y = 2.26;
    this.group.add(finial);

    // 3. Generous invisible hitbox for easy raycast clicking
    const hitGeo = new THREE.CylinderGeometry(0.34, 0.34, 2.42, 10);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    this.hitbox = new THREE.Mesh(hitGeo, hitMat);
    this.hitbox.name = 'SwordHitbox';
    this.hitbox.position.y = 1.15;
    this.group.add(this.hitbox);
  }

  public getScreenAnchorWorldPos(target: THREE.Vector3): THREE.Vector3 {
    return target.copy(this.anchorLocal).applyMatrix4(this.group.matrixWorld);
  }

  public update(elapsedTime: number, ignition: number): void {
    this.uniforms.uTime.value = elapsedTime;
    this.uniforms.uIgnition.value = ignition;
  }

  public dispose(): void {
    this.textures.map.dispose();
    this.textures.normalMap.dispose();
    this.textures.roughnessMap.dispose();
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}
