import * as THREE from 'three';
import {
  createAshTextures,
  createBoneTextures,
  createCharredWoodTextures,
  createGravelAshTextures,
  createStoneTextures,
} from './textures';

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

interface MergeItem {
  geo: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  color?: THREE.Color;
  heatFn?: (localPos: THREE.Vector3) => number;
}

function mergeBufferGeometries(items: MergeItem[], includeHeat = false, includeColor = false): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const heats: number[] = [];
  const indices: number[] = [];

  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();
  let offset = 0;

  for (const item of items) {
    const g = item.geo;
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const norm = g.getAttribute('normal') as THREE.BufferAttribute;
    const uv = g.getAttribute('uv') as THREE.BufferAttribute | undefined;
    const colAttr = g.getAttribute('color') as THREE.BufferAttribute | undefined;
    const idx = g.getIndex();

    normalMat.getNormalMatrix(item.matrix);

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const localCopy = v.clone();
      v.applyMatrix4(item.matrix);
      positions.push(v.x, v.y, v.z);

      n.fromBufferAttribute(norm, i).applyMatrix3(normalMat).normalize();
      normals.push(n.x, n.y, n.z);

      if (uv) uvs.push(uv.getX(i), uv.getY(i));
      else uvs.push(0, 0);

      if (includeColor) {
        if (colAttr) {
          colors.push(colAttr.getX(i), colAttr.getY(i), colAttr.getZ(i));
        } else {
          const c = item.color ?? new THREE.Color(1, 1, 1);
          colors.push(c.r, c.g, c.b);
        }
      }
      if (includeHeat) {
        heats.push(item.heatFn ? item.heatFn(localCopy) : 0);
      }
    }

    if (idx) {
      for (let i = 0; i < idx.count; i++) indices.push(offset + idx.getX(i));
    } else {
      for (let i = 0; i < pos.count; i++) indices.push(offset + i);
    }

    offset += pos.count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  if (includeColor) out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  if (includeHeat) out.setAttribute('aCharHeat', new THREE.Float32BufferAttribute(heats, 1));
  out.setIndex(indices);
  return out;
}

function getMoundHeightAt(x: number, z: number): number {
  const maxR = 1.44;
  const r = Math.hypot(x, z);
  const f = Math.min(r / maxR, 1.0);
  const a = Math.atan2(z, x);
  const dome = Math.pow(Math.max(0, 1 - f * f), 1.5) * 0.34;
  const crater = Math.exp(-f * f * 15.0) * 0.05;
  const lump =
    (Math.sin(a * 3.0 + f * 5.0) * 0.028 +
      Math.cos(a * 5.0 - f * 7.0) * 0.018 +
      Math.sin(x * 7.2 + z * 6.0) * 0.013) *
    (1 - Math.pow(f, 2.1));
  return Math.max(-0.015, dome - crater + lump);
}

function createAshMoundGeometry(): THREE.BufferGeometry {
  const radSegs = 40;
  const ringSegs = 20;
  const maxR = 1.44;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let ir = 0; ir <= ringSegs; ir++) {
    const f = ir / ringSegs;
    const r = f * maxR;
    for (let ia = 0; ia <= radSegs; ia++) {
      const a = (ia / radSegs) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const y = getMoundHeightAt(x, z);
      positions.push(x, y, z);
      uvs.push(0.5 + x / (maxR * 2), 0.5 + z / (maxR * 2));
    }
  }

  const row = radSegs + 1;
  for (let ir = 0; ir < ringSegs; ir++) {
    for (let ia = 0; ia < radSegs; ia++) {
      const a = ir * row + ia;
      const b = a + 1;
      const c = (ir + 1) * row + ia;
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

function createDeformedLogGeometry(length: number, radius: number, rng: () => number): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(radius * 0.72, radius, length, 9, 8);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    const y = pos.getY(i);
    let z = pos.getZ(i);
    const t = y / (length * 0.5);
    const jag = 1.0 + Math.sin(y * 14 + x * 18) * 0.14 + (rng() - 0.5) * 0.12;
    const endPinch = Math.abs(t) > 0.7 ? 1.0 - (Math.abs(t) - 0.7) * 0.55 : 1.0;
    x *= jag * endPinch;
    z *= jag * endPinch * 0.88;
    x += Math.sin(t * Math.PI * 0.5) * 0.025;
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

function applyBoneVertexColors(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const cols = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const shade = THREE.MathUtils.clamp(0.76 + y * 1.4, 0.55, 1.0);
    cols[i * 3] = shade * 1.0;
    cols[i * 3 + 1] = shade * 0.97;
    cols[i * 3 + 2] = shade * 0.92;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
}

function createFemurGeometry(length: number, radius: number): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(radius, radius * 0.92, length, 8, 10);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    const y = pos.getY(i);
    let z = pos.getZ(i);
    const t = y / (length * 0.5);
    const knob = 1.0 + Math.pow(Math.abs(t), 3.0) * 1.2;
    const split = Math.abs(t) > 0.72 ? 1.0 + Math.sin(Math.atan2(z, x) * 2) * 0.34 : 1.0;
    x *= knob * split;
    z *= knob * 0.82;
    // Slight organic shaft curve
    z += Math.sin(t * Math.PI * 0.5) * 0.012;
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  applyBoneVertexColors(geo);
  return geo;
}

function createRibGeometry(radius: number, arcAngle: number, thickness: number): THREE.BufferGeometry {
  const curve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(-radius, 0, 0),
    new THREE.Vector3(0, radius * Math.sin(arcAngle) * 0.72, radius * 0.38),
    new THREE.Vector3(radius * 0.85, -radius * 0.16, radius * 0.12)
  );
  const geo = new THREE.TubeGeometry(curve, 12, thickness, 6, false);
  geo.scale(1.0, 0.75, 1.0);
  geo.computeVertexNormals();
  applyBoneVertexColors(geo);
  return geo;
}

/**
 * Procedural skull facing +Z with sculpted brow, cheekbones, protruding maxilla,
 * deeply recessed dark eye orbits, and triangular nasal aperture.
 */
function createSkullGeometry(scale = 1.0): THREE.BufferGeometry {
  // Pole-free geodesic icosahedron eliminates sphere pole pinch creases completely
  const geo = new THREE.IcosahedronGeometry(0.115, 3);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const cols = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const nx = x / 0.115;
    const ny = y / 0.115;
    const nz = z / 0.115;

    x *= 0.88;
    y *= 1.04;
    z *= 1.12;

    if (nz < 0) {
      z += nz * 0.012;
      y -= Math.max(0, -ny) * 0.012;
    }

    const cheek = Math.exp(-Math.pow((ny + 0.14) / 0.24, 2) - Math.pow((nz - 0.52) / 0.34, 2));
    x *= 1.0 + cheek * 0.24;

    const brow = Math.exp(-Math.pow((ny - 0.24) / 0.16, 2) - Math.pow((nz - 0.82) / 0.28, 2));
    z += brow * 0.022;

    const jawMask = Math.max(0, 1.0 - Math.abs(nx) / 0.62) * THREE.MathUtils.smoothstep(nz, 0.22, 0.78) * THREE.MathUtils.smoothstep(ny, -0.22, -0.82);
    y -= jawMask * 0.046;
    z += jawMask * 0.036 + jawMask * Math.sin(nx * 18.0) * 0.005;

    // Deeply sculpted unmistakable eye orbits
    const leftEyeD = Math.hypot((nx - 0.34) / 0.26, (ny - 0.03) / 0.24);
    const rightEyeD = Math.hypot((nx + 0.34) / 0.26, (ny - 0.03) / 0.24);
    const eyeD = Math.min(leftEyeD, rightEyeD);
    let socketDark = 0;
    if (nz > 0.32 && eyeD < 1.08) {
      const recess = (1.0 - THREE.MathUtils.smoothstep(eyeD, 0.18, 1.02)) * THREE.MathUtils.smoothstep(nz, 0.32, 0.72);
      z -= recess * 0.056;
      socketDark = Math.max(socketDark, recess);
    }

    const noseW = THREE.MathUtils.lerp(0.18, 0.06, THREE.MathUtils.clamp((ny + 0.34) / 0.32, 0, 1));
    const noseD = Math.hypot(nx / noseW, (ny + 0.24) / 0.18);
    if (nz > 0.45 && noseD < 1.08) {
      const nRecess = (1.0 - THREE.MathUtils.smoothstep(noseD, 0.1, 1.0)) * THREE.MathUtils.smoothstep(nz, 0.45, 0.82);
      z -= nRecess * 0.038;
      socketDark = Math.max(socketDark, nRecess * 0.92);
    }

    const hollow = Math.exp(-Math.pow((ny + 0.42) / 0.22, 2)) * THREE.MathUtils.smoothstep(Math.abs(nx), 0.38, 0.78) * THREE.MathUtils.smoothstep(nz, 0.1, 0.65);
    x *= 1.0 - hollow * 0.2;

    pos.setXYZ(i, x * scale, y * scale, z * scale);

    const baseShade = THREE.MathUtils.clamp(0.72 + ny * 0.32, 0.56, 1.0);
    cols[i * 3] = THREE.MathUtils.lerp(baseShade * 1.0, 0.04, socketDark);
    cols[i * 3 + 1] = THREE.MathUtils.lerp(baseShade * 0.97, 0.03, socketDark);
    cols[i * 3 + 2] = THREE.MathUtils.lerp(baseShade * 0.90, 0.025, socketDark);
  }

  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  geo.computeVertexNormals();
  return geo;
}

function createIrregularStoneGeometry(
  width: number,
  depth: number,
  thickness: number,
  rng: () => number,
  archetype: number
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const basePts: THREE.Vector2[] = [];

  if (archetype === 0) {
    // Broad fractured rectangular / trapezoidal flagstone with chipped corners & fracture kink
    const hw = width * 0.5;
    const hd = depth * 0.5;
    const taper = 0.78 + rng() * 0.36;
    const corners: Array<[number, number]> = [
      [-hw * (0.9 + rng() * 0.16), -hd * (0.88 + rng() * 0.16)],
      [hw * (0.88 + rng() * 0.18), -hd * (0.85 + rng() * 0.18)],
      [hw * taper * (0.9 + rng() * 0.16), hd * (0.86 + rng() * 0.18)],
      [-hw * taper * (0.88 + rng() * 0.18), hd * (0.88 + rng() * 0.16)],
    ];
    for (let i = 0; i < 4; i++) {
      const [x0, y0] = corners[i];
      const [x1, y1] = corners[(i + 1) % 4];
      basePts.push(new THREE.Vector2(x0, y0));
      if (rng() < 0.65) {
        const t = 0.35 + rng() * 0.3;
        const kink = (rng() - 0.5) * Math.min(width, depth) * 0.14;
        const ex = x1 - x0;
        const ey = y1 - y0;
        const len = Math.hypot(ex, ey) || 1;
        basePts.push(new THREE.Vector2(x0 + ex * t - (ey / len) * kink, y0 + ey * t + (ex / len) * kink));
      }
    }
  } else if (archetype === 1) {
    // Angular asymmetric 5-or-6-sided broken masonry slab (straight chiseled edges)
    const sides = 5 + Math.floor(rng() * 2);
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2 + (rng() - 0.5) * 0.42;
      const radScale = 0.58 + rng() * 0.60;
      basePts.push(new THREE.Vector2(Math.cos(a) * width * 0.5 * radScale, Math.sin(a) * depth * 0.5 * radScale));
    }
  } else if (archetype === 2) {
    // Snapped triangular / 4-sided wedge shard
    const sides = rng() < 0.58 ? 3 : 4;
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2 + (rng() - 0.5) * 0.46;
      const radScale = 0.72 + rng() * 0.44;
      basePts.push(new THREE.Vector2(Math.cos(a) * width * 0.54 * radScale, Math.sin(a) * depth * 0.52 * radScale));
    }
  } else {
    // Thick sunken broken cobble / block fragment
    const hw = width * 0.5;
    const hd = depth * 0.5;
    const cut = 0.62 + rng() * 0.34;
    basePts.push(
      new THREE.Vector2(-hw, -hd * cut),
      new THREE.Vector2(-hw * cut, -hd),
      new THREE.Vector2(hw * 0.92, -hd * 0.88),
      new THREE.Vector2(hw, hd * 0.64),
      new THREE.Vector2(hw * 0.58, hd),
      new THREE.Vector2(-hw * 0.92, hd * 0.86)
    );
  }

  shape.moveTo(basePts[0].x, basePts[0].y);
  for (let i = 1; i < basePts.length; i++) shape.lineTo(basePts[i].x, basePts[i].y);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.013,
    bevelSegments: 1,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI / 2);

  const uvOffX = rng() * 4.0;
  const uvOffZ = rng() * 4.0;
  const uvScale = 0.65 + rng() * 0.48;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = pos.getX(i) * uvScale + uvOffX;
    uv[i * 2 + 1] = pos.getZ(i) * uvScale + uvOffZ;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

export class BonfireEnvironment {
  public readonly group = new THREE.Group();

  private readonly uniforms = {
    uIgnition: { value: 0 },
    uTime: { value: 0 },
  };
  private readonly disposables: Array<{ dispose: () => void }> = [];

  constructor() {
    this.group.name = 'BonfireEnvironment';
    const rng = mulberry32(4242);

    // 1. Wide matte dark earth ground fading into cold fog
    const earthGeo = new THREE.CircleGeometry(28, 48);
    earthGeo.rotateX(-Math.PI / 2);
    const earthMat = new THREE.MeshLambertMaterial({ color: 0x10131a });
    const earth = new THREE.Mesh(earthGeo, earthMat);
    earth.name = 'OuterEarth';
    earth.position.y = -0.02;
    earth.receiveShadow = true;
    this.group.add(earth);

    // 2. Powdery grey ash mound with pulsing glowing ember cracks (Lambert for 60 FPS diffuse ash)
    const ashTex = createAshTextures();
    this.disposables.push(ashTex.map, ashTex.normalMap, ashTex.roughnessMap, ashTex.crackMap);

    const ashMat = new THREE.MeshLambertMaterial({
      map: ashTex.map,
    });
    ashMat.customProgramCacheKey = () => 'bonfire-ash-mound-v3';
    ashMat.onBeforeCompile = (shader) => {
      shader.uniforms.uCrackMap = { value: ashTex.crackMap };
      shader.uniforms.uIgnition = this.uniforms.uIgnition;
      shader.uniforms.uTime = this.uniforms.uTime;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying vec2 vAshUv;
          `
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          vAshUv = uv;
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform sampler2D uCrackMap;
          uniform float uIgnition;
          uniform float uTime;
          varying vec2 vAshUv;
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          float crack = texture2D(uCrackMap, vAshUv).r;
          float wave1 = sin(uTime * 2.1 + vAshUv.x * 14.0 - vAshUv.y * 10.0) * 0.5 + 0.5;
          float wave2 = sin(uTime * 3.7 + length(vAshUv - 0.5) * 22.0) * 0.5 + 0.5;
          float pulse = 0.64 + 0.36 * (wave1 * 0.65 + wave2 * 0.35);
          float power = mix(0.28, 0.92, uIgnition) * pulse;
          vec3 emberCol = mix(vec3(0.95, 0.11, 0.008), vec3(1.85, 0.52, 0.04), smoothstep(0.18, 0.92, crack * mix(0.25, 0.92, uIgnition)));
          totalEmissiveRadiance += emberCol * crack * power;
          `
        );
    };

    const mound = new THREE.Mesh(createAshMoundGeometry(), ashMat);
    mound.name = 'AshMound';
    mound.receiveShadow = true;
    mound.castShadow = false;
    this.group.add(mound);

    // 3. Half-buried charred wood logs (merged into 1 draw call)
    const woodTex = createCharredWoodTextures();
    this.disposables.push(woodTex.map, woodTex.normalMap, woodTex.emissiveMap);

    const logItems: MergeItem[] = [];
    const logCount = 9;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < logCount; i++) {
      const ang = (i / logCount) * Math.PI * 2 + (rng() - 0.5) * 0.4;
      const len = 0.48 + rng() * 0.42;
      const rad = 0.048 + rng() * 0.036;
      const geo = createDeformedLogGeometry(len, rad, rng);

      const dist = 0.34 + rng() * 0.24;
      const moundY = getMoundHeightAt(Math.cos(ang) * dist, Math.sin(ang) * dist);
      // Nestle logs halfway down into the powdery ash mound
      dummy.position.set(Math.cos(ang) * dist, moundY - 0.02 + rng() * 0.04, Math.sin(ang) * dist);
      dummy.rotation.set(0, -ang + Math.PI * 0.5, 0);
      dummy.rotateZ(Math.PI * 0.5 - (0.24 + rng() * 0.26));
      dummy.rotateX((rng() - 0.5) * 0.35);
      dummy.updateMatrix();

      const invMat = dummy.matrix.clone();
      logItems.push({
        geo,
        matrix: invMat,
        heatFn: (lp) => {
          const wp = lp.clone().applyMatrix4(invMat);
          const d = Math.hypot(wp.x, wp.z);
          return THREE.MathUtils.clamp(1.0 - THREE.MathUtils.smoothstep(d, 0.14, 0.48), 0, 1);
        },
      });
    }

    const logsGeo = mergeBufferGeometries(logItems, true, false);
    const logsMat = new THREE.MeshStandardMaterial({
      map: woodTex.map,
      normalMap: woodTex.normalMap,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughness: 0.94,
      metalness: 0.04,
    });
    logsMat.customProgramCacheKey = () => 'bonfire-charred-logs-v2';
    logsMat.onBeforeCompile = (shader) => {
      shader.uniforms.uCharMap = { value: woodTex.emissiveMap };
      shader.uniforms.uIgnition = this.uniforms.uIgnition;
      shader.uniforms.uTime = this.uniforms.uTime;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute float aCharHeat;
          varying float vCharHeat;
          varying vec2 vLogUv;
          `
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          vCharHeat = aCharHeat;
          vLogUv = uv;
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform sampler2D uCharMap;
          uniform float uIgnition;
          uniform float uTime;
          varying float vCharHeat;
          varying vec2 vLogUv;
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          float vein = texture2D(uCharMap, vLogUv).r;
          float flicker = 0.78 + 0.22 * sin(uTime * 3.2 + vLogUv.x * 18.0);
          float h = vCharHeat * vein * mix(0.30, 1.35, uIgnition) * flicker;
          totalEmissiveRadiance += mix(vec3(1.1, 0.14, 0.01), vec3(2.15, 0.58, 0.05), h) * h;
          `
        );
    };

    const logs = new THREE.Mesh(logsGeo, logsMat);
    logs.name = 'CharredWood';
    logs.castShadow = true;
    logs.receiveShadow = true;
    this.group.add(logs);

    // 4. Chunky glowing coal nuggets half-buried in the ash mound (1 draw call, no shadow cast)
    const coalItems: MergeItem[] = [];
    for (let i = 0; i < 22; i++) {
      const ang = rng() * Math.PI * 2;
      const dist = 0.20 + Math.pow(rng(), 0.72) * 0.58;
      const cx = Math.cos(ang) * dist;
      const cz = Math.sin(ang) * dist;
      const cy = getMoundHeightAt(cx, cz);
      const geo = new THREE.DodecahedronGeometry(0.036 + rng() * 0.042, 0);
      geo.scale(1.15 + rng() * 0.4, 0.58 + rng() * 0.25, 0.9 + rng() * 0.4);
      geo.computeVertexNormals();
      dummy.position.set(cx, cy - 0.008 + rng() * 0.012, cz);
      dummy.rotation.set(rng() * 0.9, rng() * Math.PI * 2, rng() * 0.9);
      dummy.updateMatrix();
      const heat = THREE.MathUtils.clamp(1.0 - THREE.MathUtils.smoothstep(dist, 0.18, 0.76), 0.15, 1.0);
      coalItems.push({ geo, matrix: dummy.matrix.clone(), heatFn: () => heat });
    }
    const coalGeo = mergeBufferGeometries(coalItems, true, false);
    const coalMesh = new THREE.Mesh(coalGeo, logsMat);
    coalMesh.name = 'CoalBed';
    coalMesh.castShadow = false;
    coalMesh.receiveShadow = true;
    this.group.add(coalMesh);

    // 5. Pale varied bones + 2 half-buried procedural skulls (1 merged draw call with vertex colors)
    const boneTex = createBoneTextures();
    this.disposables.push(boneTex.map, boneTex.normalMap);

    const boneItems: MergeItem[] = [];

    // Skull #1: front-left facing diagonally toward camera so dark orbits & cheekbones read crisply
    {
      const sx = -0.58;
      const sz = 0.56;
      const sy = getMoundHeightAt(sx, sz);
      const geo = createSkullGeometry(1.18);
      dummy.position.set(sx, sy + 0.045, sz);
      dummy.rotation.set(-0.10, 0.42, 0.12);
      dummy.updateMatrix();
      boneItems.push({ geo, matrix: dummy.matrix.clone() });
    }

    // Skull #2: front-right facing slightly toward camera with warm raking cheek highlight
    {
      const sx = 0.66;
      const sz = 0.40;
      const sy = getMoundHeightAt(sx, sz);
      const geo = createSkullGeometry(1.08);
      dummy.position.set(sx, sy + 0.04, sz);
      dummy.rotation.set(-0.08, -0.58, -0.15);
      dummy.updateMatrix();
      boneItems.push({ geo, matrix: dummy.matrix.clone() });
    }

    // 4 distinct femurs/humeri half-buried diagonally
    for (let i = 0; i < 4; i++) {
      const ang = i * 1.56 + 1.05 + (rng() - 0.5) * 0.25;
      const dist = 0.62 + rng() * 0.42;
      const bx = Math.cos(ang) * dist;
      const bz = Math.sin(ang) * dist;
      const by = getMoundHeightAt(bx, bz);
      const geo = createFemurGeometry(0.32 + rng() * 0.16, 0.024 + rng() * 0.008);
      dummy.position.set(bx, by - 0.005, bz);
      dummy.rotation.set(Math.PI * 0.46 + (rng() - 0.5) * 0.26, rng() * Math.PI * 2, (rng() - 0.5) * 0.25);
      dummy.updateMatrix();
      boneItems.push({ geo, matrix: dummy.matrix.clone() });
    }

    // 6 curved ribs grouped in 2 loose half-buried ribcage arcs
    for (let cluster = 0; cluster < 2; cluster++) {
      const baseAng = cluster === 0 ? 1.72 : -1.45;
      const baseDist = cluster === 0 ? 0.68 : 0.78;
      for (let k = 0; k < 3; k++) {
        const ang = baseAng + (k - 1) * 0.19;
        const dist = baseDist + (k % 2) * 0.08;
        const bx = Math.cos(ang) * dist;
        const bz = Math.sin(ang) * dist;
        const by = getMoundHeightAt(bx, bz);
        const geo = createRibGeometry(0.15 + rng() * 0.04, 1.2, 0.015 + rng() * 0.004);
        dummy.position.set(bx, by - 0.01, bz);
        dummy.rotation.set(-0.28 + k * 0.12, ang + 0.35, 0.2 + rng() * 0.28);
        dummy.updateMatrix();
        boneItems.push({ geo, matrix: dummy.matrix.clone() });
      }
    }

    // 3 weathered bone shards / vertebra chunks half-submerged
    for (let i = 0; i < 3; i++) {
      const ang = i * 2.15 + 0.15;
      const dist = 0.74 + rng() * 0.45;
      const bx = Math.cos(ang) * dist;
      const bz = Math.sin(ang) * dist;
      const by = getMoundHeightAt(bx, bz);
      const geo = new THREE.CylinderGeometry(0.032, 0.044, 0.085, 7);
      geo.scale(1.2, 0.85, 0.85);
      geo.computeVertexNormals();
      applyBoneVertexColors(geo);
      dummy.position.set(bx, by - 0.004, bz);
      dummy.rotation.set(0.6 + rng() * 0.5, rng() * Math.PI * 2, 0.3 + rng() * 0.5);
      dummy.updateMatrix();
      boneItems.push({ geo, matrix: dummy.matrix.clone() });
    }

    const bonesGeo = mergeBufferGeometries(boneItems, false, true);
    const bonesMat = new THREE.MeshStandardMaterial({
      map: boneTex.map,
      normalMap: boneTex.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.84,
      metalness: 0.02,
      vertexColors: true,
    });
    const bones = new THREE.Mesh(bonesGeo, bonesMat);
    bones.name = 'BoneFragments';
    bones.castShadow = true;
    bones.receiveShadow = true;
    this.group.add(bones);

    // 6. Gritty gravel & drifted grey ash bed filling gaps beneath flagstones
    const gravelTex = createGravelAshTextures();
    this.disposables.push(gravelTex.map);
    const gapGeo = new THREE.CircleGeometry(6.2, 40);
    gapGeo.rotateX(-Math.PI / 2);
    const gapMat = new THREE.MeshLambertMaterial({ map: gravelTex.map, color: 0x9aa0aa });
    const gapBed = new THREE.Mesh(gapGeo, gapMat);
    gapBed.name = 'GapGravelBed';
    gapBed.position.y = -0.01;
    gapBed.receiveShadow = true;
    this.group.add(gapBed);

    // 7. Irregular cracked flagstones with varied size, height, rotation + gravel chunks in gaps
    const stoneTex = createStoneTextures();
    this.disposables.push(stoneTex.map, stoneTex.normalMap, stoneTex.roughnessMap);

    const stoneItems: MergeItem[] = [];
    const bands = [
      { count: 18, rMin: 1.44, rMax: 2.15, skipProb: 0.06 },
      { count: 26, rMin: 2.28, rMax: 3.45, skipProb: 0.16 },
      { count: 28, rMin: 3.62, rMax: 5.50, skipProb: 0.32 },
    ];
    for (const band of bands) {
      for (let i = 0; i < band.count; i++) {
        if (rng() < band.skipProb) continue;
        const a = (i / band.count) * Math.PI * 2 + (rng() - 0.5) * 0.24;
        const r = THREE.MathUtils.lerp(band.rMin, band.rMax, rng());

        const archRoll = rng();
        const archetype = archRoll < 0.38 ? 0 : archRoll < 0.68 ? 1 : archRoll < 0.86 ? 2 : 3;

        let w: number;
        let d: number;
        let h: number;
        if (archetype === 0) {
          // Large fractured rectangular/trapezoidal slab
          w = THREE.MathUtils.lerp(0.75, 1.32, rng());
          d = w * (0.48 + rng() * 0.36);
          h = 0.055 + rng() * 0.038;
        } else if (archetype === 1) {
          // Medium asymmetric broken masonry slab
          w = THREE.MathUtils.lerp(0.48, 0.78, rng());
          d = w * (0.64 + rng() * 0.44);
          h = 0.05 + rng() * 0.042;
        } else if (archetype === 2) {
          // Small snapped wedge shard
          w = THREE.MathUtils.lerp(0.28, 0.46, rng());
          d = w * (0.58 + rng() * 0.52);
          h = 0.042 + rng() * 0.032;
        } else {
          // Chunky sunken cobble block
          w = THREE.MathUtils.lerp(0.32, 0.54, rng());
          d = w * (0.72 + rng() * 0.34);
          h = 0.068 + rng() * 0.046;
        }
        const geo = createIrregularStoneGeometry(w, d, h, rng, archetype);

        dummy.position.set(
          Math.cos(a) * r,
          -0.028 + rng() * 0.080 - 0.015,
          Math.sin(a) * r
        );
        dummy.rotation.set(
          (rng() - 0.5) * 0.16,
          rng() * Math.PI * 2,
          (rng() - 0.5) * 0.16
        );
        dummy.updateMatrix();

        // Varied mineral tones: pale ash-dusted slate, mid slate, dark damp basalt
        const toneRoll = rng();
        let shade: number;
        let tintR = 1.0;
        let tintG = 1.01;
        let tintB = 1.06;
        if (toneRoll < 0.32) {
          shade = 0.85 + rng() * 0.31;
          tintR = 1.02;
          tintG = 1.01;
          tintB = 1.03;
        } else if (toneRoll < 0.72) {
          shade = 0.66 + rng() * 0.20;
        } else {
          shade = 0.48 + rng() * 0.16;
          tintR = 0.94;
          tintG = 0.98;
          tintB = 1.08;
        }
        stoneItems.push({
          geo,
          matrix: dummy.matrix.clone(),
          color: new THREE.Color(shade * tintR, shade * tintG, shade * tintB),
        });
      }
    }

    // 90 small gravel chunks & broken stone pebbles nestled in gaps between flagstones
    for (let i = 0; i < 90; i++) {
      const ang = rng() * Math.PI * 2;
      const dist = 1.28 + Math.pow(rng(), 0.78) * 3.8;
      const geo = new THREE.DodecahedronGeometry(0.026 + rng() * 0.055, 0);
      geo.scale(1.25 + rng() * 0.65, 0.4 + rng() * 0.32, 0.85 + rng() * 0.45);
      geo.computeVertexNormals();
      dummy.position.set(Math.cos(ang) * dist, 0.002 + rng() * 0.018, Math.sin(ang) * dist);
      dummy.rotation.set(rng() * 0.6, rng() * Math.PI * 2, rng() * 0.6);
      dummy.updateMatrix();
      const shade = 0.52 + rng() * 0.34;
      stoneItems.push({ geo, matrix: dummy.matrix.clone(), color: new THREE.Color(shade, shade * 1.01, shade * 1.05) });
    }

    const stonesGeo = mergeBufferGeometries(stoneItems, false, true);
    const stonesMat = new THREE.MeshLambertMaterial({
      map: stoneTex.map,
      vertexColors: true,
    });
    const stones = new THREE.Mesh(stonesGeo, stonesMat);
    stones.name = 'BrokenStoneFloor';
    stones.receiveShadow = true;
    stones.castShadow = false;
    this.group.add(stones);

    // 8. Single undulating low ground fog ring (half the fill rate, richer 3D drift)
    const fogGeo = new THREE.RingGeometry(1.70, 11.5, 36, 3);
    fogGeo.rotateX(-Math.PI / 2);
    const fogMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uTime: this.uniforms.uTime,
        uIgnition: this.uniforms.uIgnition,
        uMaxAlpha: { value: 0.25 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          wp.y += sin(wp.x * 0.7 + uTime * 0.35) * 0.08 + cos(wp.z * 0.6 - uTime * 0.25) * 0.05;
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uIgnition;
        uniform float uMaxAlpha;
        varying vec3 vWorldPos;

        float h2(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float n2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(h2(i), h2(i + vec2(1.0, 0.0)), u.x),
            mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        void main() {
          float r = length(vWorldPos.xz);
          float innerFade = smoothstep(1.74, 3.45, r);
          float outerFade = 1.0 - smoothstep(6.2, 11.2, r);

          vec3 V = normalize(cameraPosition - vWorldPos);
          float graze = smoothstep(0.04, 0.34, abs(V.y));

          vec2 uv = vWorldPos.xz * 0.28 + vec2(uTime * 0.045, uTime * 0.025);
          float mist = n2(uv) * 0.65 + n2(uv * 2.15 - vec2(uTime * 0.03, 0.0)) * 0.35;
          mist = smoothstep(0.28, 0.82, mist);

          float alpha = innerFade * outerFade * graze * mist * uMaxAlpha;
          if (alpha < 0.004) discard;

          float warmZone = (1.0 - smoothstep(1.8, 4.9, r)) * uIgnition;
          vec3 coldMist = vec3(0.10, 0.14, 0.23);
          vec3 warmMist = vec3(0.38, 0.17, 0.06);
          vec3 col = mix(coldMist, warmMist, warmZone * 0.78);

          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const fogRing = new THREE.Mesh(fogGeo, fogMat);
    fogRing.name = 'LowGroundFog';
    fogRing.position.y = 0.14;
    fogRing.renderOrder = 5;
    this.group.add(fogRing);

    // 9. Faint silhouettes of ancient ruined stone pillars framing the distant horizon (1 draw call)
    const moonDir = new THREE.Vector3(-6, 9, -7).normalize();
    const tmpNorm = new THREE.Vector3();
    const tmpWorld = new THREE.Vector3();
    const tmpNormMat = new THREE.Matrix3();
    const paintPillarVertexColors = (geo: THREE.BufferGeometry, mat: THREE.Matrix4, maxH: number) => {
      const p = geo.getAttribute('position') as THREE.BufferAttribute;
      const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
      const cols = new Float32Array(p.count * 3);
      tmpNormMat.getNormalMatrix(mat);
      for (let vi = 0; vi < p.count; vi++) {
        tmpWorld.fromBufferAttribute(p, vi).applyMatrix4(mat);
        tmpNorm.fromBufferAttribute(nrm, vi).applyMatrix3(tmpNormMat).normalize();
        const hFrac = THREE.MathUtils.clamp(tmpWorld.y / maxH, 0, 1);
        const moonFace = Math.max(0, tmpNorm.dot(moonDir));
        const shade = THREE.MathUtils.lerp(0.55, 1.02, hFrac) + moonFace * 0.16;
        cols[vi * 3] = shade * 0.96;
        cols[vi * 3 + 1] = shade * 1.0;
        cols[vi * 3 + 2] = shade * 1.08;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    };

    const pillarItems: MergeItem[] = [];
    const pillarSpecs = [
      { ang: -2.65, r: 6.7, h: 4.8, rad: 0.42, tilt: 0.04, lintel: 1.55 },
      { ang: -2.18, r: 7.7, h: 3.4, rad: 0.38, tilt: -0.06, lintel: 0 },
      { ang: -1.42, r: 7.0, h: 5.5, rad: 0.46, tilt: 0.02, lintel: 1.4 },
      { ang: -0.68, r: 8.5, h: 4.1, rad: 0.44, tilt: 0.09, lintel: 0 },
      { ang: 0.25,  r: 7.9, h: 3.9, rad: 0.40, tilt: -0.03, lintel: 0 },
      { ang: 1.15,  r: 7.1, h: 5.2, rad: 0.48, tilt: 0.03, lintel: 0 },
      { ang: 2.02,  r: 8.1, h: 4.4, rad: 0.42, tilt: -0.07, lintel: 0 },
      { ang: 2.75,  r: 7.4, h: 3.2, rad: 0.38, tilt: 0.05, lintel: 0 },
    ];
    for (const ps of pillarSpecs) {
      const px = Math.cos(ps.ang) * ps.r;
      const pz = Math.sin(ps.ang) * ps.r;

      // Cracked plinth base
      const plinth = new THREE.BoxGeometry(ps.rad * 2.55, 0.55, ps.rad * 2.55);
      dummy.position.set(px, 0.22, pz);
      dummy.rotation.set(0, -ps.ang, 0);
      dummy.updateMatrix();
      paintPillarVertexColors(plinth, dummy.matrix, ps.h);
      pillarItems.push({ geo: plinth, matrix: dummy.matrix.clone() });

      // Octagonal fluted weathered shaft with slightly tapered broken top
      const shaft = new THREE.CylinderGeometry(ps.rad * 0.86, ps.rad, ps.h, 8, 3);
      const sPos = shaft.getAttribute('position') as THREE.BufferAttribute;
      for (let vi = 0; vi < sPos.count; vi++) {
        const sy = sPos.getY(vi);
        if (sy > ps.h * 0.4) {
          const sx = sPos.getX(vi);
          const sz = sPos.getZ(vi);
          sPos.setY(vi, sy + Math.sin(sx * 5.0 + ps.ang) * 0.22 + Math.cos(sz * 4.2) * 0.14);
        }
      }
      shaft.computeVertexNormals();
      dummy.position.set(px, ps.h * 0.5 + 0.3, pz);
      dummy.rotation.set(ps.tilt, -ps.ang, ps.tilt * 0.6);
      dummy.updateMatrix();
      paintPillarVertexColors(shaft, dummy.matrix, ps.h);
      pillarItems.push({ geo: shaft, matrix: dummy.matrix.clone() });

      // Optional broken arch lintel stub extending toward neighboring pillar
      if (ps.lintel > 0) {
        const beam = new THREE.BoxGeometry(ps.lintel, 0.42, ps.rad * 1.45);
        dummy.position.set(px + Math.sin(-ps.ang) * (ps.lintel * 0.32), ps.h + 0.18, pz + Math.cos(-ps.ang) * (ps.lintel * 0.32));
        dummy.rotation.set(0, -ps.ang + Math.PI * 0.5, ps.tilt * 0.5);
        dummy.updateMatrix();
        paintPillarVertexColors(beam, dummy.matrix, ps.h);
        pillarItems.push({ geo: beam, matrix: dummy.matrix.clone() });
      }
    }
    const pillarsGeo = mergeBufferGeometries(pillarItems, false, true);
    const pillarsMat = new THREE.MeshLambertMaterial({
      color: 0x2c3b57,
      emissive: 0x131d30,
      vertexColors: true,
      fog: true,
    });
    const pillars = new THREE.Mesh(pillarsGeo, pillarsMat);
    pillars.name = 'RuinedPillars';
    pillars.castShadow = false;
    pillars.receiveShadow = false;
    this.group.add(pillars);

    // 10. Cold desaturated moonlit atmosphere contrasting the warm refuge
    const moon = new THREE.DirectionalLight(0x5a74a8, 0.52);
    moon.position.set(-6, 9, -7);
    this.group.add(moon);

    const hemi = new THREE.HemisphereLight(0x32476b, 0x09080c, 0.36);
    this.group.add(hemi);
  }

  public update(elapsedTime: number, ignition: number): void {
    this.uniforms.uTime.value = elapsedTime;
    this.uniforms.uIgnition.value = ignition;
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}
