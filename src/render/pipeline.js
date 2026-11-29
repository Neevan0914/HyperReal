// Render pipeline:
//  1. opaque scene (layer 0) → MSAA HDR target with depth (+ shadow map)
//  2. copy colour + linear depth → refraction texture
//  3. water / waterfalls / particles (layer 1) into the same target
//  4. half-res volumetric pass: shadow-map ray-march (god rays) + waterfall mist volumes
//  5. blur + screen-space radial sun shafts
//  6. composite: height fog with sun in-scattering, colour grade → bloom → ACES tone map
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { U, GLSL_NOISE } from '../core/shared.js';

const FS_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const DEPTH_FN = /* glsl */`
uniform float uNear; uniform float uFar;
float linearDepth(float d) {
  float z = d * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}`;

function fsQuad(material) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  m.frustumCulled = false;
  const s = new THREE.Scene();
  s.add(m);
  return s;
}

export class Pipeline {
  constructor(renderer, camera, sky, falls) {
    this.renderer = renderer;
    this.camera = camera;
    this.sky = sky;
    this.orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.frame = 0;

    // MSAA buffers must survive between the opaque and water passes
    const gl = renderer.getContext();
    if (gl.invalidateFramebuffer) gl.invalidateFramebuffer = () => {};

    this.rtMain = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, samples: 4,
      depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    });
    this.rtMain.depthTexture.minFilter = THREE.NearestFilter;
    this.rtMain.depthTexture.magFilter = THREE.NearestFilter;
    this.rtRefract = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.rtVol = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.rtVol2 = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    // eye adaptation
    const lumOpts = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
    this.rtLum = new THREE.WebGLRenderTarget(64, 64, lumOpts);
    this.rtAdapt = [new THREE.WebGLRenderTarget(1, 1, lumOpts), new THREE.WebGLRenderTarget(1, 1, lumOpts)];
    this.adaptIdx = 0;
    U.uRefract.value = this.rtRefract.texture;

    const nearFar = { uNear: { value: camera.near }, uFar: { value: camera.far } };

    // --- copy
    this.copyMat = new THREE.ShaderMaterial({
      uniforms: { tColor: { value: null }, tDepth: { value: null }, ...nearFar },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tColor; uniform sampler2D tDepth; varying vec2 vUv;
        ${DEPTH_FN}
        void main() {
          float d = texture2D(tDepth, vUv).r;
          float lz = d >= 1.0 ? 60000.0 : linearDepth(d);
          gl_FragColor = vec4(texture2D(tColor, vUv).rgb, lz);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.copyScene = fsQuad(this.copyMat);

    const fallsU = falls.map((f) => new THREE.Vector4(f.impact.x, f.impact.y + f.height * 0.2, f.impact.z, Math.max(3.5, f.height * 0.45)));
    while (fallsU.length < 6) fallsU.push(new THREE.Vector4(0, -999, 0, 1));

    // --- luminance (64x64 log-luminance, centre weighted)
    this.lumMat = new THREE.ShaderMaterial({
      uniforms: { tScene: { value: null } },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tScene; varying vec2 vUv;
        void main() {
          vec3 c = texture2D(tScene, vUv).rgb;
          float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
          vec2 d = vUv - 0.5;
          float w = 1.0 - dot(d, d) * 1.6;
          gl_FragColor = vec4(log(max(l, 1e-4)), w, min(l, 30.0), 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.lumScene = fsQuad(this.lumMat);
    this.adaptMat = new THREE.ShaderMaterial({
      uniforms: { tLum: { value: null }, tPrev: { value: null }, uDt: { value: 0.016 }, uReset: { value: 1 } },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tLum; uniform sampler2D tPrev; uniform float uDt; uniform float uReset;
        void main() {
          float s = 0.0, ws = 0.0, lin = 0.0;
          for (int y = 0; y < 16; y++) for (int x = 0; x < 16; x++) {
            vec3 l = texture2D(tLum, (vec2(float(x), float(y)) * 4.0 + 2.0) / 64.0).rgb;
            s += l.x * l.y; ws += l.y; lin += l.z * l.y;
          }
          // geometric mean, pulled towards the arithmetic mean so highlights matter
          float avg = mix(exp(s / ws), lin / ws, 0.3);
          float prev = texture2D(tPrev, vec2(0.5)).r;
          float rate = avg > prev ? 1.6 : 0.9;
          float a = uReset > 0.5 ? 1.0 : 1.0 - exp(-uDt * rate);
          gl_FragColor = vec4(mix(prev, avg, a), 0.0, 0.0, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.adaptScene = fsQuad(this.adaptMat);

    // --- volumetric ray-march (half res)
    this.volMat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: null }, ...nearFar,
        uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() },
        uShadowMap: U.uShadowMap, uShadowMatrix: U.uShadowMatrix, uShadowOn: U.uShadowOn,
        uSunDir: U.uSunDir, uSunScreen: { value: new THREE.Vector3() }, uAspect: { value: 1 },
        uFalls: { value: fallsU }, uTime: U.uTime, uFrame: { value: 0 }, tCanopy: { value: null },
      },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tDepth; uniform mat4 uInvProj; uniform mat4 uCamWorld; uniform vec3 uCamPos;
        uniform sampler2DShadow uShadowMap; uniform mat4 uShadowMatrix; uniform float uShadowOn;
        uniform vec3 uSunDir; uniform vec3 uSunScreen; uniform float uAspect; uniform vec4 uFalls[6]; uniform float uTime;
        uniform sampler2D tCanopy;
        varying vec2 vUv;
        ${DEPTH_FN}
        ${GLSL_NOISE}
        float shadowAt(vec3 p) {
          vec4 sc = uShadowMatrix * vec4(p, 1.0);
          vec2 e = abs(sc.xy - 0.5);
          if (max(e.x, e.y) > 0.49 || sc.z > 1.0) return 1.0;
          return texture(uShadowMap, vec3(sc.xy, sc.z - 0.001));
        }
        void main() {
          float d = texture2D(tDepth, vUv).r;
          vec4 ndc = vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
          vec4 vp = uInvProj * ndc; vp /= vp.w;
          vec3 wp = (uCamWorld * vp).xyz;
          vec3 ro = uCamPos;
          vec3 rd = wp - ro; float dist = length(rd); rd /= dist;
          if (d >= 1.0) dist = 1e4;
          float maxD = min(dist, 130.0);
          const int STEPS = 36;
          float stepL = maxD / float(STEPS);
          float j = ign(gl_FragCoord.xy);
          float lit = 0.0, tot = 0.0, mist = 0.0, amb = 0.0;
          for (int i = 0; i < STEPS; i++) {
            float t = (float(i) + j) * stepL;
            vec3 p = ro + rd * t;
            float dens = exp(-max(p.y, 0.0) * 0.03);
            float s = uShadowOn > 0.5 ? shadowAt(p) : 1.0;
            lit += dens * s; tot += dens;
            float cano = texture2D(tCanopy, (p.xz + 320.0) / 640.0).r;
            amb += dens * (1.0 - 0.8 * cano * (1.0 - smoothstep(18.0, 40.0, p.y - ro.y + 10.0)));
            float m = 0.0;
            for (int f = 0; f < 6; f++) {
              vec3 q = p - uFalls[f].xyz;
              q.y *= 0.8;
              m += exp(-dot(q, q) / (uFalls[f].w * uFalls[f].w));
            }
            m *= 0.6 + 0.4 * vnoise(p.xz * 0.4 + vec2(0.0, uTime * 0.6) + p.y * 0.3);
            mist += m * stepL;
          }
          // sky mask around the sun for screen-space shafts
          float sky = d >= 1.0 ? 1.0 : 0.0;
          vec2 dv = (vUv - uSunScreen.xy) * vec2(uAspect, 1.0);
          float glow = sky * exp(-dot(dv, dv) * 9.0) * step(0.0, uSunScreen.z);
          float litF = tot > 0.0 ? lit / tot : 1.0;
          gl_FragColor = vec4(litF, tot > 0.0 ? amb / tot : 1.0, mist * 0.006, glow);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.volScene = fsQuad(this.volMat);

    // --- blur + radial shafts (half res)
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: { tVol: { value: null }, tDepth: { value: null }, uTexel: { value: new THREE.Vector2() }, uSunScreen: { value: new THREE.Vector3() }, ...nearFar },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tVol; uniform sampler2D tDepth; uniform vec2 uTexel; uniform vec3 uSunScreen; varying vec2 vUv;
        ${DEPTH_FN}
        ${GLSL_NOISE}
        void main() {
          float zc = linearDepth(texture2D(tDepth, vUv).r);
          vec3 sum = vec3(0.0); float wsum = 0.0;
          for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
            vec2 o = vec2(float(x), float(y)) * uTexel * 1.5;
            float z = linearDepth(texture2D(tDepth, vUv + o).r);
            float w = exp(-float(x * x + y * y) * 0.25) * exp(-abs(z - zc) / max(zc * 0.08, 0.3));
            sum += texture2D(tVol, vUv + o).rgb * w; wsum += w;
          }
          vec3 v = sum / max(wsum, 1e-4);
          // radial blur of the sky glow towards the sun
          float rays = 0.0;
          if (uSunScreen.z > 0.0) {
            vec2 delta = (vUv - uSunScreen.xy) / 56.0;
            vec2 uv = vUv - delta * ign(gl_FragCoord.xy);
            float decay = 1.0;
            for (int i = 0; i < 56; i++) {
              uv -= delta;
              rays += texture2D(tVol, uv).a * decay;
              decay *= 0.965;
            }
            rays /= 20.0;
          }
          gl_FragColor = vec4(v, rays);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.blurScene = fsQuad(this.blurMat);

    // --- composite (full res, HDR in → HDR out)
    this.compositeMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: null }, tDepth: { value: null }, tVol: { value: null }, ...nearFar,
        uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() },
        uSunDir: U.uSunDir, uSunColor: U.uSunColor, uSkyCube: U.uSkyCube,
        uFogDensity: { value: 0.0018 }, uFogFalloff: { value: 0.035 }, uTime: U.uTime, uNight: U.uNight, uDebug: { value: 0 },
        tAdapt: { value: null }, uExposureBias: { value: 1 }, uFade: { value: 1 },
        uSunScreen: { value: new THREE.Vector3() },
      },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tScene; uniform sampler2D tDepth; uniform sampler2D tVol; uniform sampler2D tAdapt;
        uniform float uExposureBias; uniform float uFade;
        uniform mat4 uInvProj; uniform mat4 uCamWorld; uniform vec3 uCamPos;
        uniform vec3 uSunDir; uniform vec3 uSunColor; uniform samplerCube uSkyCube;
        uniform float uFogDensity; uniform float uFogFalloff; uniform float uTime; uniform float uNight; uniform vec3 uSunScreen; uniform float uDebug;
        varying vec2 vUv;
        ${DEPTH_FN}
        ${GLSL_NOISE}
        float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / (4.0 * 3.14159 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
        void main() {
          vec3 col = texture2D(tScene, vUv).rgb;
          col = any(isnan(col)) ? vec3(0.0) : min(col, vec3(64.0));
          float d = texture2D(tDepth, vUv).r;
          vec4 ndc = vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
          vec4 vp = uInvProj * ndc; vp /= vp.w;
          vec3 wp = (uCamWorld * vp).xyz;
          vec3 ro = uCamPos;
          vec3 rd = wp - ro; float dist = length(rd); rd /= dist;
          bool isSky = d >= 1.0;
          if (isSky) dist = 2500.0;

          // analytic exponential height fog
          float b = uFogFalloff;
          float a = uFogDensity * exp(-b * max(ro.y, 0.0));
          float k = b * rd.y * dist;
          float od = abs(k) > 1e-4 ? a * dist * (1.0 - exp(-k)) / k : a * dist;
          if (isSky) od *= 0.25;
          float T = exp(-od);

          vec4 vol = texture2D(tVol, vUv);
          if (uDebug > 0.5 && uDebug < 1.5) { gl_FragColor = vec4(vol.r, vol.g, vol.b * 5.0, 1.0); return; }
          if (uDebug > 1.5 && uDebug < 2.5) { gl_FragColor = vec4(col, 1.0); return; }
          if (uDebug > 2.5) { gl_FragColor = vec4(vec3(vol.a), 1.0); return; }
          float marched = min(dist, 130.0);
          float litFrac = (vol.r * marched + max(dist - 130.0, 0.0)) / dist;
          float cosT = dot(rd, normalize(uSunDir));
          vec3 hazeCol = textureLod(uSkyCube, normalize(vec3(rd.x, max(rd.y, 0.05), rd.z)), 5.0).rgb;
          vec3 sunScatter = uSunColor * (hg(cosT, 0.6) * 0.9 + 0.06) * litFrac;
          float ambVis = (vol.g * marched + max(dist - 130.0, 0.0)) / dist;
          col = col * T + (hazeCol * 0.75 * ambVis + sunScatter * 0.4) * (1.0 - T);

          // waterfall mist volumes
          float mistT = exp(-vol.b * 1.6);
          vec3 amb = textureLod(uSkyCube, vec3(0.0, 1.0, 0.0), 6.0).rgb;
          col = col * mistT + (amb * vol.b + uSunColor * (hg(cosT, 0.65) * 0.5 + 0.04) * vol.b * vol.r) * (0.5 + 0.5 * mistT);

          // crepuscular rays from the sun through gaps
          col += uSunColor * vol.a * 0.22 * smoothstep(-0.02, 0.1, uSunDir.y);

          // eye adaptation
          float adapted = texture2D(tAdapt, vec2(0.5)).r;
          col *= uExposureBias * uFade * 0.17 / clamp(adapted, mix(0.085, 0.004, uNight), 4.0);

          // grading: gentle filmic contrast, warmth in highlights, cool shadows
          col *= vec3(1.07, 1.0, 0.88); // white balance: warmer daylight
          float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = mix(vec3(lum), col, 1.06);
          col *= mix(vec3(0.96, 1.0, 1.06), vec3(1.04, 1.0, 0.95), smoothstep(0.05, 0.8, lum));
          // vignette + film grain (dither)
          vec2 c = vUv - 0.5;
          col *= 1.0 - dot(c, c) * 0.55;
          col += (hash12(gl_FragCoord.xy + fract(uTime) * 100.0) - 0.5) * 0.004 * (0.3 + lum);
          gl_FragColor = vec4(max(col, 0.0), 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });

    this.composer = new EffectComposer(renderer);
    this.compositePass = new ShaderPass(this.compositeMat);
    this.composer.addPass(this.compositePass);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.25, 0.3, 6.0);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  setSize(w, h, pr) {
    const W = Math.floor(w * pr), H = Math.floor(h * pr);
    this.rtMain.setSize(W, H);
    this.rtRefract.setSize(W, H);
    this.rtVol.setSize(Math.ceil(W / 2), Math.ceil(H / 2));
    this.rtVol2.setSize(Math.ceil(W / 2), Math.ceil(H / 2));
    this.blurMat.uniforms.uTexel.value.set(1 / Math.ceil(W / 2), 1 / Math.ceil(H / 2));
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    U.uResolution.value.set(W, H);
  }

  render(scene, dt = 1 / 60) {
    const r = this.renderer, cam = this.camera;
    const sun = this.sky.sun;

    // 1. opaque + shadows
    r.shadowMap.needsUpdate = true;
    cam.layers.set(0);
    r.setRenderTarget(this.rtMain);
    r.autoClear = true;
    r.render(scene, cam);
    if (sun.shadow.map) {
      U.uShadowMap.value = sun.shadow.map.depthTexture;
      U.uShadowMatrix.value.copy(sun.shadow.matrix);
      U.uShadowOn.value = 1;
    }

    // 2. refraction copy
    this.copyMat.uniforms.tColor.value = this.rtMain.texture;
    this.copyMat.uniforms.tDepth.value = this.rtMain.depthTexture;
    r.setRenderTarget(this.rtRefract);
    r.render(this.copyScene, this.orthoCam);

    // 3. water & transparent effects
    cam.layers.set(1);
    r.autoClear = false;
    r.setRenderTarget(this.rtMain);
    r.render(scene, cam);
    r.autoClear = true;
    cam.layers.set(0);

    // sun position on screen
    const sp = cam.position.clone().addScaledVector(this.sky.sunDir, 1000).project(cam);
    const camDir = new THREE.Vector3();
    cam.getWorldDirection(camDir);
    const facing = camDir.dot(this.sky.sunDir);
    const sunScreen = new THREE.Vector3(sp.x * 0.5 + 0.5, sp.y * 0.5 + 0.5, facing > 0.05 && this.sky.sunDir.y > -0.02 ? facing : -1);

    // eye adaptation
    this.lumMat.uniforms.tScene.value = this.rtMain.texture;
    r.setRenderTarget(this.rtLum);
    r.render(this.lumScene, this.orthoCam);
    const prev = this.rtAdapt[this.adaptIdx], next = this.rtAdapt[1 - this.adaptIdx];
    this.adaptMat.uniforms.tLum.value = this.rtLum.texture;
    this.adaptMat.uniforms.tPrev.value = prev.texture;
    this.adaptMat.uniforms.uDt.value = dt;
    this.adaptMat.uniforms.uReset.value = this.frame < 2 ? 1 : 0;
    r.setRenderTarget(next);
    r.render(this.adaptScene, this.orthoCam);
    this.adaptIdx = 1 - this.adaptIdx;

    // 4. volumetrics
    const vu = this.volMat.uniforms;
    vu.tDepth.value = this.rtMain.depthTexture;
    vu.tCanopy.value = this.canopyTexture;
    vu.uInvProj.value.copy(cam.projectionMatrixInverse);
    vu.uCamWorld.value.copy(cam.matrixWorld);
    vu.uCamPos.value.copy(cam.position);
    vu.uSunScreen.value.copy(sunScreen);
    vu.uAspect.value = cam.aspect;
    r.setRenderTarget(this.rtVol);
    r.render(this.volScene, this.orthoCam);

    const bu = this.blurMat.uniforms;
    bu.tVol.value = this.rtVol.texture;
    bu.tDepth.value = this.rtMain.depthTexture;
    bu.uSunScreen.value.copy(sunScreen);
    r.setRenderTarget(this.rtVol2);
    r.render(this.blurScene, this.orthoCam);

    // 5. composite + bloom + tone map
    const cu = this.compositeMat.uniforms;
    cu.tScene.value = this.rtMain.texture;
    cu.tDepth.value = this.rtMain.depthTexture;
    cu.tVol.value = this.rtVol2.texture;
    cu.uInvProj.value.copy(cam.projectionMatrixInverse);
    cu.uCamWorld.value.copy(cam.matrixWorld);
    cu.uCamPos.value.copy(cam.position);
    cu.uSunScreen.value.copy(sunScreen);
    const golden = 1 - THREE.MathUtils.smoothstep(this.sky.sunDir.y, 0.02, 0.45);
    cu.uFogDensity.value = 0.0008 + 0.0014 * golden;
    cu.tAdapt.value = next.texture;
    cu.uExposureBias.value = this.sky.exposureBias;
    cu.uFade.value = this.fade ?? 1;
    r.toneMappingExposure = 1;
    this.composer.render();
    this.frame++;
  }
}
