import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

const CompositeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uAspect: { value: 1.77 },
    uExposure: { value: 0.96 },
    uHeatCenter: { value: new THREE.Vector2(0.5, 0.62) },
    uHeatRadius: { value: new THREE.Vector2(0.11, 0.16) },
    uHeatStrength: { value: 0.0 },
    uVignetteStrength: { value: 0.55 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uAspect;
    uniform float uExposure;
    uniform vec2 uHeatCenter;
    uniform vec2 uHeatRadius;
    uniform float uHeatStrength;
    uniform float uVignetteStrength;

    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    float vnoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(hash12(i + vec2(0.0, 0.0)), hash12(i + vec2(1.0, 0.0)), u.x),
        mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
        u.y
      );
    }

    vec3 acesFilm(vec3 x) {
      const float a = 2.51;
      const float b = 0.03;
      const float c = 2.43;
      const float d = 0.59;
      const float e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }

    void main() {
      vec2 uv = vUv;

      // Localized rising heat distortion above the flames
      if (uHeatStrength > 0.0001) {
        vec2 rel = (uv - uHeatCenter) / max(uHeatRadius, vec2(0.01));
        float dist = length(rel);
        float mask = 1.0 - smoothstep(0.15, 1.0, dist);
        // Stronger vertically above the center of the plume
        mask *= smoothstep(-0.85, 0.25, rel.y);

        if (mask > 0.001) {
          vec2 nUv = vec2(rel.x * 3.8, rel.y * 5.2 - uTime * 3.4);
          float n1 = vnoise(nUv) - 0.5;
          float n2 = vnoise(nUv * 2.1 + vec2(4.2, -uTime * 1.9)) - 0.5;
          vec2 offset = vec2(n1 * 0.75 + n2 * 0.45, n2 * 0.35);
          uv = clamp(uv + offset * mask * uHeatStrength * 0.0055, 0.001, 0.999);
        }
      }

      vec3 hdr = texture2D(tDiffuse, uv).rgb * uExposure;

      // ACES Filmic tone mapping (performed once, after HDR Bloom)
      vec3 mapped = acesFilm(hdr);

      // Subtle cool-shadow vignette framing the warm bonfire refuge
      vec2 vc = (vUv - 0.5) * vec2(mix(1.0, uAspect * 0.72, 0.35), 1.0);
      float vig = smoothstep(0.32, 0.95, length(vc));
      mapped = mix(mapped, mapped * vec3(0.18, 0.20, 0.26), vig * uVignetteStrength);

      // Linear -> sRGB
      vec3 srgb = pow(max(mapped, 0.0), vec3(1.0 / 2.2));

      // Subtle IGN dithering prevents banding in dark fog
      float dither = (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
      srgb = clamp(srgb + dither, 0.0, 1.0);

      gl_FragColor = vec4(srgb, 1.0);
    }
  `,
};

export class PostProcessing {
  public readonly composer: EffectComposer;
  public readonly bloomPass: UnrealBloomPass;
  public readonly compositePass: ShaderPass;

  private readonly projected = new THREE.Vector3();
  private heatMultiplier = 1.0;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number
  ) {
    // HalfFloatType preserves HDR flame core values > 1.0 for UnrealBloomPass
    const rt = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      samples: 0,
    });

    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.floor(width * 0.25), Math.floor(height * 0.25)),
      0.24,
      0.34,
      1.04
    );
    this.composer.addPass(this.bloomPass);

    this.compositePass = new ShaderPass(CompositeShader);
    this.compositePass.uniforms.uAspect.value = width / Math.max(height, 1);
    this.composer.addPass(this.compositePass);
  }

  public setHeatDistortionMultiplier(mult: number): void {
    this.heatMultiplier = mult;
  }

  public setLowQuality(low: boolean): void {
    this.bloomPass.enabled = true;
    this.bloomPass.strength = low ? 0.16 : 0.24;
    this.bloomPass.radius = low ? 0.26 : 0.34;
    this.bloomPass.threshold = low ? 1.15 : 1.04;
  }

  public setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
    this.bloomPass.resolution.set(
      Math.floor(width * pixelRatio * 0.25),
      Math.floor(height * pixelRatio * 0.25)
    );
    this.compositePass.uniforms.uAspect.value = width / Math.max(height, 1);
  }

  public update(
    elapsedTime: number,
    camera: THREE.PerspectiveCamera,
    heatWorldPos: THREE.Vector3,
    ignition: number
  ): void {
    this.compositePass.uniforms.uTime.value = elapsedTime;

    this.projected.copy(heatWorldPos).project(camera);
    const inFront = this.projected.z > -1 && this.projected.z < 1;

    if (inFront && ignition > 0.02) {
      const uvX = this.projected.x * 0.5 + 0.5;
      const uvY = this.projected.y * 0.5 + 0.5;
      const dist = Math.max(1.2, camera.position.distanceTo(heatWorldPos));
      const scale = THREE.MathUtils.clamp(3.2 / dist, 0.35, 1.85);

      this.compositePass.uniforms.uHeatCenter.value.set(uvX, uvY);
      this.compositePass.uniforms.uHeatRadius.value.set(0.085 * scale, 0.145 * scale);
      this.compositePass.uniforms.uHeatStrength.value = ignition * this.heatMultiplier;
    } else {
      this.compositePass.uniforms.uHeatStrength.value = 0.0;
    }
  }

  public render(): void {
    this.composer.render();
  }

  public dispose(): void {
    this.composer.dispose();
  }
}
