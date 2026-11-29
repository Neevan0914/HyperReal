import * as THREE from 'three';
import { U, GLSL_SHADOW, GLSL_NOISE } from '../core/shared.js';
import { WORLD } from './terrain.js';

const G = 9.81;
// wavelength (m), amplitude (m), heading (deg, 0 = travelling towards land / -z), fade distance
const WAVE_DEFS = [
  [46, 0.42, 6, 4000], [31, 0.3, -12, 3000], [19, 0.2, 24, 2000], [13, 0.12, -31, 1200],
  [8.5, 0.07, 48, 600], [5.6, 0.045, -62, 380], [3.7, 0.028, 78, 220], [2.4, 0.018, -16, 140],
];
const CHOP = 0.85;

export const WAVES = WAVE_DEFS.map(([L, A, deg, fade], i) => {
  const a = THREE.MathUtils.degToRad(deg);
  const d = new THREE.Vector2(Math.sin(a), -Math.cos(a));
  const k = (2 * Math.PI) / L;
  const w = Math.sqrt(G * k);
  const Q = CHOP / (k * A * WAVE_DEFS.length);
  return { d, k, w, A, Q: Math.min(Q, 1.2), phase: i * 1.7, fade };
});

// phase of the dominant swell at a point (used to sync surf sounds)
export function swellPhase(x, z, t) {
  const wv = WAVES[0];
  return wv.k * (wv.d.x * x + wv.d.y * z) - wv.w * t + wv.phase;
}

function polarGrid() {
  const NR = 230, NT = 320;
  const pos = [];
  const radius = (i) => 0.3 + 0.5 * i * (1 + Math.pow(i / 62, 2.6));
  for (let i = 0; i < NR; i++) {
    const r = radius(i);
    for (let j = 0; j < NT; j++) {
      const a = (j / NT) * Math.PI * 2;
      pos.push(Math.cos(a) * r, 0, Math.sin(a) * r);
    }
  }
  const idx = [];
  for (let i = 0; i < NR - 1; i++) {
    for (let j = 0; j < NT; j++) {
      const a = i * NT + j, b = i * NT + ((j + 1) % NT), c = (i + 1) * NT + j, d = (i + 1) * NT + ((j + 1) % NT);
      idx.push(a, b, c, b, d, c);
    }
  }
  // centre cap
  const ci = pos.length / 3;
  pos.push(0, 0, 0);
  for (let j = 0; j < NT; j++) idx.push(ci, (j + 1) % NT, j);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  return g;
}

export class Ocean {
  constructor(heightTex, normalTex, noiseTex) {
    const n = WAVES.length;
    const uniforms = {
      uTime: U.uTime,
      uSunDir: U.uSunDir, uSunColor: U.uSunColor, uSkyCube: U.uSkyCube,
      uRefract: U.uRefract, uResolution: U.uResolution,
      uShadowMap: U.uShadowMap, uShadowMatrix: U.uShadowMatrix, uShadowOn: U.uShadowOn,
      uCenter: { value: new THREE.Vector2() },
      uWaveA: { value: WAVES.map((w) => new THREE.Vector4(w.d.x, w.d.y, w.k, w.w)) },
      uWaveB: { value: WAVES.map((w) => new THREE.Vector4(w.A, w.Q, w.phase, w.fade)) },
      tHeight: { value: heightTex },
      tNormal: { value: normalTex },
      tNoise: { value: noiseTex },
      uHalf: { value: WORLD.half },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms,
      defines: { NWAVES: n },
      vertexShader: /* glsl */`
        uniform float uTime; uniform vec2 uCenter; uniform float uHalf;
        uniform vec4 uWaveA[NWAVES]; uniform vec4 uWaveB[NWAVES];
        uniform sampler2D tHeight;
        varying vec3 vWorld; varying vec3 vN; varying float vJ; varying float vDepth;
        varying float vSurf; varying float vViewZ; varying float vHeight; varying float vDist;
        void main() {
          vec2 xz = position.xz + uCenter;
          float dist = length(position.xz);
          vec2 huv = (xz + uHalf) / (2.0 * uHalf);
          float th = -40.0;
          if (all(greaterThan(huv, vec2(0.0))) && all(lessThan(huv, vec2(1.0)))) th = texture(tHeight, huv).r;
          float depth = max(0.0, -th);
          float breakZone0 = smoothstep(5.0, 1.2, depth) * smoothstep(0.0, 0.4, depth);
          float shoal = mix(0.45, 1.0, smoothstep(0.3, 7.0, depth)) * (1.0 + 0.6 * breakZone0);
          vec3 disp = vec3(0.0);
          vec3 nrm = vec3(0.0, 1.0, 0.0);
          float jxx = 1.0, jzz = 1.0, jxz = 0.0;
          for (int i = 0; i < NWAVES; i++) {
            vec2 d = uWaveA[i].xy; float k = uWaveA[i].z; float w = uWaveA[i].w;
            float A = uWaveB[i].x * shoal * (1.0 - smoothstep(uWaveB[i].w * 0.4, uWaveB[i].w, dist));
            float Q = uWaveB[i].y;
            float ph = k * dot(d, xz) - w * uTime + uWaveB[i].z;
            float c = cos(ph), s = sin(ph);
            disp.x += Q * A * d.x * c; disp.z += Q * A * d.y * c; disp.y += A * s;
            float WA = k * A;
            nrm.x -= d.x * WA * c; nrm.z -= d.y * WA * c; nrm.y -= Q * WA * s;
            jxx -= Q * WA * d.x * d.x * s; jzz -= Q * WA * d.y * d.y * s; jxz -= Q * WA * d.x * d.y * s;
          }
          // surf: the dominant swell steepens and breaks over the shallows
          float ph0 = uWaveA[0].z * dot(uWaveA[0].xy, xz) - uWaveA[0].w * uTime + uWaveB[0].z;
          float breakZone = smoothstep(4.5, 1.5, depth) * smoothstep(0.05, 0.5, depth);
          vSurf = breakZone * smoothstep(0.55, 1.0, sin(ph0 + 0.6));
          disp.y += breakZone * 0.32 * pow(max(0.0, sin(ph0 + 0.3)), 4.0);
          // crest pitches forward (towards land) as it breaks
          disp.xz += uWaveA[0].xy * breakZone * 0.35 * pow(max(0.0, sin(ph0 + 0.9)), 3.0);
          vec3 wp = vec3(xz.x + disp.x, disp.y, xz.y + disp.z);
          vWorld = wp; vN = normalize(nrm); vJ = jxx * jzz - jxz * jxz; vDepth = depth; vHeight = disp.y; vDist = dist;
          vec4 mv = viewMatrix * vec4(wp, 1.0);
          vViewZ = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform float uTime; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform samplerCube uSkyCube;
        uniform sampler2D uRefract; uniform vec2 uResolution; uniform sampler2D tNormal; uniform sampler2D tNoise;
        uniform vec4 uWaveA[NWAVES]; uniform vec4 uWaveB[NWAVES];
        varying vec3 vWorld; varying vec3 vN; varying float vJ; varying float vDepth;
        varying float vSurf; varying float vViewZ; varying float vHeight; varying float vDist;
        ${GLSL_SHADOW}
        ${GLSL_NOISE}
        float D_GGX(float NoH, float a) { float a2 = a * a; float d = NoH * NoH * (a2 - 1.0) + 1.0; return a2 / (PI * d * d); }
        float V_Smith(float NoV, float NoL, float a) {
          float a2 = a * a;
          float gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
          float gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
          return 0.5 / max(gv + gl, 1e-4);
        }
        void main() {
          vec3 V = normalize(cameraPosition - vWorld);
          float dist = vDist;
          float detailK = mix(0.9, 0.12, smoothstep(10.0, 450.0, dist));
          vec2 t = vec2(uTime);
          vec3 n1 = texture2D(tNormal, vWorld.xz / 13.0 + t * vec2(0.013, -0.031)).xyz * 2.0 - 1.0;
          vec3 n2 = texture2D(tNormal, vWorld.xz / 37.0 + t * vec2(-0.009, -0.017)).xyz * 2.0 - 1.0;
          vec3 n3 = texture2D(tNormal, vWorld.xz / 4.3 + t * vec2(0.04, -0.05)).xyz * 2.0 - 1.0;
          vec2 dn = (n1.xy + n2.xy * 0.8 + n3.xy * 0.5 * (1.0 - smoothstep(5.0, 60.0, dist)));
          vec3 N = normalize(vN + vec3(dn.x, 0.0, dn.y) * detailK * 0.32);
          vec3 L = normalize(uSunDir);
          float NoV = max(dot(N, V), 0.001);
          float fres = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);
          vec3 R = reflect(-V, N);
          R.y = abs(R.y);
          vec3 refl = textureLod(uSkyCube, R, 0.0).rgb;
          vec3 skyAmb = textureLod(uSkyCube, vec3(0.0, 1.0, 0.0), 6.0).rgb;
          float shadow = sunShadow(vWorld);

          // refraction through the water body
          vec2 suv = gl_FragCoord.xy / uResolution;
          vec4 scene0 = texture2D(uRefract, suv);
          float thick0 = max(0.0, scene0.a - vViewZ);
          vec2 off = N.xz * 0.045 * clamp(thick0 * 0.6, 0.0, 1.0) / max(1.0, vViewZ * 0.05);
          vec4 sceneS = texture2D(uRefract, suv + off);
          if (sceneS.a < vViewZ) sceneS = scene0;
          float thick = max(0.0, sceneS.a - vViewZ);
          float path = thick * (1.0 + 1.5 * (1.0 - NoV));
          vec3 absorb = vec3(0.38, 0.065, 0.048);
          vec3 Tr = exp(-absorb * path);
          vec3 sunIrr = uSunColor * max(L.y, 0.0) * shadow;
          vec3 scatter = vec3(0.004, 0.032, 0.048) * (sunIrr / PI + skyAmb * 1.2);
          vec3 body = sceneS.rgb * Tr + scatter * (1.0 - Tr);
          // light leaking through thin wave crests
          float sss = pow(clamp(dot(V, -L), 0.0, 1.0), 3.0) * clamp(vHeight * 1.5 + 0.3, 0.0, 1.0);
          body += vec3(0.01, 0.09, 0.075) * sss * uSunColor * 0.12 * shadow;

          // sun glitter (GGX), rougher with distance to keep the path stable
          vec3 H = normalize(L + V);
          float rough = mix(0.045, 0.16, smoothstep(0.0, 900.0, dist));
          float NoL = max(dot(N, L), 0.0);
          float spec = D_GGX(max(dot(N, H), 0.0), rough) * V_Smith(NoV, NoL, rough) * NoL;
          float fH = 0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
          vec3 specular = min(uSunColor * spec * fH * shadow, vec3(80.0));

          vec3 col = mix(body, refl, fres) + specular;

          // foam: thin swash edge, breaking-crest surf that decays behind each crest, wind-driven crest caps
          float wdepth = max(vDepth + vHeight, 0.0);
          float swash = 1.0 - smoothstep(0.02, 0.3, min(wdepth, thick));
          float ph0 = uWaveA[0].z * dot(uWaveA[0].xy, vWorld.xz) - uWaveA[0].w * uTime + uWaveB[0].z + 0.6;
          float cyc = fract(ph0 / 6.2831853 - 0.25 + 0.02);           // 0 right at the crest
          float breakZone = smoothstep(4.0, 1.4, vDepth) * smoothstep(0.1, 0.6, vDepth);
          float surf = breakZone * smoothstep(0.0, 0.03, cyc) * (1.0 - smoothstep(0.04, 0.5, cyc)) * (1.0 - smoothstep(150.0, 350.0, dist));
          float crest = smoothstep(0.78, 0.4, vJ) * (1.0 - smoothstep(120.0, 400.0, dist));
          vec2 fuv = vWorld.xz / 6.0 + vec2(uTime * 0.015, -uTime * 0.03);
          vec4 nz = texture2D(tNoise, fuv);
          vec4 nz2 = texture2D(tNoise, vWorld.xz / 1.7 - vec2(0.0, uTime * 0.04));
          float lace = nz.g * 0.45 + nz2.a * 0.25 + (1.0 - nz2.b) * 0.45;
          float foamAmt = clamp(max(max(crest * 0.55, swash * 0.95), surf), 0.0, 1.0);
          float foam = smoothstep(1.05 - foamAmt, 1.25 - foamAmt, lace) * foamAmt;
          vec3 foamCol = vec3(0.85, 0.87, 0.86) * (sunIrr * max(dot(vN, L), 0.25) / PI + skyAmb * 0.8);
          col = mix(col, foamCol, clamp(foam, 0.0, 0.95));

          // soften the waterline where the sea meets sand
          float edge = smoothstep(0.0, 0.12, thick);
          col = mix(sceneS.rgb, col, edge);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(polarGrid(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(1);
  }

  update(camera) {
    this.material.uniforms.uCenter.value.set(camera.position.x, camera.position.z);
  }
}
