// River + plunge pools (flow-mapped refractive water), tiered waterfall sheets,
// and GPU-animated mist / spray / sunlit dust motes.
import * as THREE from 'three';
import { U, GLSL_SHADOW, GLSL_NOISE } from '../core/shared.js';
import { mulberry32 } from '../core/noise.js';

const MAX_FALLS = 6;

export class RiverSystem {
  constructor(world, normalTex, noiseTex, spriteTex) {
    this.world = world;
    this.group = new THREE.Group();
    const falls = world.falls;
    this.impacts = falls.map((f) => new THREE.Vector4(f.impact.x, f.impact.y, f.impact.z, f.width));
    while (this.impacts.length < MAX_FALLS) this.impacts.push(new THREE.Vector4(0, -999, 0, 0));

    this.buildWater(normalTex, noiseTex);
    this.buildFalls(noiseTex);
    this.buildParticles(spriteTex);
    this.group.traverse((o) => o.layers.set(1));
  }

  // ------------------------------------------------------------ water surface
  buildWater(normalTex, noiseTex) {
    const R = this.world.river;
    const lips = R.lips.map((l) => l.i);
    const ranges = [];
    let start = 0;
    for (const li of lips) { ranges.push([start, li]); start = li + 1; }
    ranges.push([start, R.end]);

    const pos = [], uv = [], flow = [], tan = [], foam = [], idx = [];
    const COLS = 10;
    for (const [a, b] of ranges) {
      const base = pos.length / 3;
      for (let i = a; i <= b; i++) {
        const W = R.W[i] * 1.35 + 0.8;
        const nx = -R.tz[i], nz = R.tx[i];
        let f = R.kind[i] === 2 ? Math.min(1, Math.max(0, (R.speed[i] - 1.1) * 0.6)) : 0;
        // brink foam right before a lip, churn after the plunge
        for (const lip of R.lips) {
          const d = i - lip.i;
          if (d <= 0 && d > -3) f = Math.max(f, 0.35 + (d + 3) * 0.12);
        }
        for (let c = 0; c <= COLS; c++) {
          const u = (c / COLS) * 2 - 1;
          pos.push(R.x[i] + nx * u * W, R.L[i], R.z[i] + nz * u * W);
          uv.push(u * W, R.s[i]);
          flow.push(R.speed[i]);
          tan.push(R.tx[i], R.tz[i]);
          foam.push(f * (1 - Math.abs(u) * 0.4));
        }
      }
      const rows = b - a + 1;
      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < COLS; c++) {
          const p0 = base + r * (COLS + 1) + c;
          const p1 = p0 + 1, p2 = p0 + COLS + 1, p3 = p2 + 1;
          idx.push(p0, p2, p1, p1, p2, p3);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 1));
    g.setAttribute('aTan', new THREE.Float32BufferAttribute(tan, 2));
    g.setAttribute('aFoam', new THREE.Float32BufferAttribute(foam, 1));
    g.setIndex(idx);
    g.computeBoundingSphere();

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: U.uTime, uSunDir: U.uSunDir, uSunColor: U.uSunColor, uSkyCube: U.uSkyCube,
        uRefract: U.uRefract, uResolution: U.uResolution,
        uShadowMap: U.uShadowMap, uShadowMatrix: U.uShadowMatrix, uShadowOn: U.uShadowOn,
        tNormal: { value: normalTex }, tNoise: { value: noiseTex },
        uImpacts: { value: this.impacts },
      },
      vertexShader: /* glsl */`
        attribute float aFlow; attribute vec2 aTan; attribute float aFoam;
        varying vec2 vUv; varying float vFlow; varying vec2 vTan; varying float vFoam; varying vec3 vWorld; varying float vViewZ;
        void main() {
          vUv = uv; vFlow = aFlow; vTan = aTan; vFoam = aFoam;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          vec4 mv = viewMatrix * wp;
          vViewZ = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform float uTime; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform samplerCube uSkyCube;
        uniform sampler2D uRefract; uniform vec2 uResolution; uniform sampler2D tNormal; uniform sampler2D tNoise;
        uniform vec4 uImpacts[${MAX_FALLS}];
        varying vec2 vUv; varying float vFlow; varying vec2 vTan; varying float vFoam; varying vec3 vWorld; varying float vViewZ;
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
          // two-phase flow mapping along the channel
          float cyc = 3.0;
          float ph0 = fract(uTime / cyc), ph1 = fract(uTime / cyc + 0.5);
          float wA = 1.0 - abs(1.0 - 2.0 * ph0);
          vec2 base = vUv / vec2(2.6, 2.6);
          vec2 uvA = base - vec2(0.0, ph0 * cyc * vFlow / 2.6);
          vec2 uvB = base - vec2(0.0, ph1 * cyc * vFlow / 2.6) + vec2(0.37, 0.21);
          vec3 nA = texture2D(tNormal, uvA).xyz * 2.0 - 1.0;
          vec3 nB = texture2D(tNormal, uvB).xyz * 2.0 - 1.0;
          vec3 nA2 = texture2D(tNormal, uvA * 2.7 + 0.5).xyz * 2.0 - 1.0;
          vec3 nB2 = texture2D(tNormal, uvB * 2.7 + 0.1).xyz * 2.0 - 1.0;
          vec2 dn = mix(nB.xy + nB2.xy * 0.5, nA.xy + nA2.xy * 0.5, wA);
          float rough = clamp(0.25 + vFlow * 0.22, 0.25, 1.2);
          // channel space → world: x across, y along flow
          vec2 across = vec2(-vTan.y, vTan.x);
          vec2 dw = across * dn.x + vTan * dn.y;
          vec3 N = normalize(vec3(dw.x * rough * 0.45, 1.0, dw.y * rough * 0.45));

          // ripples & churn from plunging water
          float churn = 0.0;
          for (int i = 0; i < ${MAX_FALLS}; i++) {
            vec4 im = uImpacts[i];
            if (abs(vWorld.y - im.y) > 0.6) continue;
            vec2 d = vWorld.xz - im.xz;
            float r = length(d);
            float ring = sin(r * 3.2 - uTime * 7.0) * exp(-r * 0.16) * 0.35;
            N = normalize(N + vec3(d.x / (r + 0.01), 0.0, d.y / (r + 0.01)) * ring);
            churn = max(churn, exp(-r / max(im.w * 0.45, 1.0)));
          }

          vec3 V = normalize(cameraPosition - vWorld);
          vec3 L = normalize(uSunDir);
          float NoV = max(dot(N, V), 0.001);
          float fres = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);
          vec3 R = reflect(-V, N); R.y = abs(R.y);
          vec3 sky = textureLod(uSkyCube, R, 1.0).rgb;
          vec3 skyAmb = textureLod(uSkyCube, vec3(0.0, 1.0, 0.0), 6.0).rgb;
          // banks and canopy fill most of the reflection near the horizon
          vec3 forest = vec3(0.012, 0.018, 0.01) * (1.0 + skyAmb * 8.0);
          vec3 refl = mix(forest, sky, smoothstep(0.08, 0.55, R.y));
          float shadow = sunShadow(vWorld);

          vec2 suv = gl_FragCoord.xy / uResolution;
          vec4 s0 = texture2D(uRefract, suv);
          float th0 = max(0.0, s0.a - vViewZ);
          vec2 off = dw * 0.03 * clamp(th0, 0.0, 1.0) / max(1.0, vViewZ * 0.08);
          vec4 sc = texture2D(uRefract, suv + off);
          if (sc.a < vViewZ) sc = s0;
          float thick = max(0.0, sc.a - vViewZ) * (1.0 + (1.0 - NoV));
          vec3 Tr = exp(-vec3(0.4, 0.11, 0.1) * thick);
          vec3 sunIrr = uSunColor * max(L.y, 0.0) * shadow;
          vec3 scatter = vec3(0.006, 0.02, 0.016) * (sunIrr / PI + skyAmb);
          vec3 body = sc.rgb * Tr + scatter * (1.0 - Tr);

          vec3 H = normalize(L + V);
          float aR = 0.07 + rough * 0.05;
          float NoLr = max(dot(N, L), 0.0);
          float spec = min(D_GGX(max(dot(N, H), 0.0), aR) * V_Smith(NoV, NoLr, aR) * NoLr, 40.0);
          vec3 col = mix(body, refl, fres) + uSunColor * spec * shadow * (0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0));

          // white water
          vec2 fuvA = uvA * 0.8, fuvB = uvB * 0.8;
          float fn = mix(texture2D(tNoise, fuvB).g, texture2D(tNoise, fuvA).g, wA);
          float fc = mix(texture2D(tNoise, fuvB * 2.3).b, texture2D(tNoise, fuvA * 2.3).b, wA);
          float foamAmt = clamp(vFoam + churn * 1.1, 0.0, 1.2);
          float foam = smoothstep(1.0 - foamAmt, 1.25 - foamAmt, fn * 0.7 + fc * 0.5);
          foam = max(foam, (1.0 - smoothstep(0.0, 0.25, thick)) * 0.5);
          vec3 foamCol = vec3(0.9) * (sunIrr * 0.6 / PI + skyAmb);
          col = mix(col, foamCol, foam * 0.9);
          col = mix(sc.rgb, col, smoothstep(0.0, 0.06, thick));
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.water = new THREE.Mesh(g, mat);
    this.group.add(this.water);
  }

  // ------------------------------------------------------------ waterfall sheets
  buildFalls(noiseTex) {
    const rnd = mulberry32(77);
    this.sheets = [];
    const g = 9.81;
    for (const f of this.world.falls) {
      const NC = 22, NR = 44;
      const T = Math.sqrt((2 * f.height) / g);
      const lx = -f.tz, lz = f.tx;
      for (let layer = 0; layer < 2; layer++) {
        const pos = [], uv = [], tau = [], idx = [];
        const v0 = layer ? 1.6 : 2.4;
        const back = layer ? -0.35 : 0;
        const colJit = [];
        for (let c = 0; c <= NC; c++) colJit.push((rnd() - 0.5) * 0.25);
        for (let r = 0; r < NR; r++) {
          const q = r / (NR - 1);
          const tt = q * T;
          const fwd = -0.5 + back + v0 * tt;
          const y = f.top + 0.03 - 0.5 * g * tt * tt;
          const spread = 1 + 0.18 * q;
          for (let c = 0; c <= NC; c++) {
            const u = c / NC;
            const lat = (u - 0.5 + colJit[c] / NC) * f.width * spread * (layer ? 0.9 : 1);
            const wob = Math.sin(c * 1.7 + r * 0.31) * 0.06 * q;
            pos.push(f.lipX + f.tx * (fwd + wob) + lx * lat, Math.max(y, f.bottom - 0.3), f.lipZ + f.tz * (fwd + wob) + lz * lat);
            uv.push(u, q);
            tau.push(tt);
          }
        }
        for (let r = 0; r < NR - 1; r++) {
          for (let c = 0; c < NC; c++) {
            const p0 = r * (NC + 1) + c, p1 = p0 + 1, p2 = p0 + NC + 1, p3 = p2 + 1;
            idx.push(p0, p2, p1, p1, p2, p3);
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        geo.setAttribute('aTau', new THREE.Float32BufferAttribute(tau, 1));
        geo.setIndex(idx);
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        const mat = new THREE.ShaderMaterial({
          transparent: true, depthWrite: false, side: THREE.DoubleSide,
          uniforms: {
            uTime: U.uTime, uSunDir: U.uSunDir, uSunColor: U.uSunColor, uSkyCube: U.uSkyCube,
            uShadowMap: U.uShadowMap, uShadowMatrix: U.uShadowMatrix, uShadowOn: U.uShadowOn,
            tNoise: { value: noiseTex }, uWidth: { value: f.width }, uSeed: { value: rnd() * 10 },
            uLayer: { value: layer },
          },
          vertexShader: /* glsl */`
            attribute float aTau;
            varying vec2 vUv; varying float vTau; varying vec3 vWorld; varying vec3 vNrm;
            void main() {
              vUv = uv; vTau = aTau;
              vec4 wp = modelMatrix * vec4(position, 1.0);
              vWorld = wp.xyz; vNrm = normalize(mat3(modelMatrix) * normal);
              gl_Position = projectionMatrix * viewMatrix * wp;
            }`,
          fragmentShader: /* glsl */`
            uniform float uTime; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform samplerCube uSkyCube;
            uniform sampler2D tNoise; uniform float uWidth; uniform float uSeed; uniform float uLayer;
            varying vec2 vUv; varying float vTau; varying vec3 vWorld; varying vec3 vNrm;
            ${GLSL_SHADOW}
            void main() {
              float c = vTau - uTime * (uLayer > 0.5 ? 0.8 : 1.0);
              float xm = vUv.x * uWidth;
              float n1 = texture2D(tNoise, vec2(xm * 0.22 + uSeed, c * 0.55)).g;
              float n2 = texture2D(tNoise, vec2(xm * 0.75 + uSeed * 1.3, c * 1.4)).a;
              float n3 = texture2D(tNoise, vec2(xm * 0.08 + uSeed * 0.7, c * 0.2)).r;
              float dens = 0.55 + (n1 - 0.5) * 1.3 + (n2 - 0.5) * 0.7 + (n3 - 0.5) * 0.9;
              float edge = smoothstep(0.0, 0.12 + n3 * 0.1, vUv.x) * smoothstep(1.0, 0.88 - n3 * 0.1, vUv.x);
              float a = smoothstep(0.3, 0.75, dens) * edge;
              a = mix(a, max(a, 0.85 * edge), smoothstep(0.12, 0.0, vUv.y)); // glassy tongue at the lip
              a *= 1.0 - smoothstep(0.86, 1.0, vUv.y) * 0.7;
              a *= uLayer > 0.5 ? 0.6 : 0.88;
              vec3 V = normalize(cameraPosition - vWorld);
              vec3 L = normalize(uSunDir);
              vec3 N = normalize(vNrm); if (dot(N, V) < 0.0) N = -N;
              float shadow = sunShadow(vWorld);
              vec3 skyAmb = textureLod(uSkyCube, N, 5.0).rgb;
              float wrap = 0.5 + 0.5 * dot(N, L);
              float fwd = pow(clamp(dot(-V, L), 0.0, 1.0), 6.0);
              vec3 aerated = vec3(0.86, 0.9, 0.92);
              vec3 glassy = vec3(0.16, 0.25, 0.22);
              vec3 alb = mix(glassy, aerated, smoothstep(0.02, 0.2, vUv.y) * (0.6 + 0.4 * dens));
              vec3 col = alb * (uSunColor * wrap * shadow / PI + skyAmb * 1.1) + uSunColor * fwd * shadow * 0.08;
              // specular glints on the falling sheet
              vec3 H = normalize(L + V);
              col += uSunColor * pow(max(dot(N, H), 0.0), 60.0) * shadow * 0.15 * n2;
              gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
            }`,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.renderOrder = 2 + layer;
        this.group.add(mesh);
        this.sheets.push(mesh);
      }
    }
  }

  // ------------------------------------------------------------ particles
  buildParticles(spriteTex) {
    const rnd = mulberry32(99);
    const seeds = [], origin = [], dir = [], params = [];
    const push = (o, d, p) => {
      seeds.push(rnd(), rnd(), rnd(), rnd());
      origin.push(o.x, o.y, o.z);
      dir.push(d[0], d[1], d[2], d[3]);
      params.push(p[0], p[1], p[2], p[3]);
    };
    for (const f of this.world.falls) {
      const big = Math.min(1.6, f.height / 10);
      const nMist = Math.round(260 * big);
      for (let k = 0; k < nMist; k++) push(f.impact, [f.tx, f.tz, f.width, f.height], [0, 4 + rnd() * 3.5, big, 0]);
      for (let k = 0; k < 240; k++) push(f.impact, [f.tx, f.tz, f.width, f.height], [1, 0.9 + rnd() * 0.8, big, 0]);
      // fine spray sheeting off the lip
      for (let k = 0; k < 60; k++) push(new THREE.Vector3(f.lipX, f.top, f.lipZ), [f.tx, f.tz, f.width, f.height], [3, 1.5 + rnd(), big, 0]);
    }
    // sunlit motes near the camera
    for (let k = 0; k < 900; k++) push(new THREE.Vector3(), [0, 0, 0, 0], [2, 0, 0, 0]);
    const count = seeds.length / 4;

    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(new Float32Array(seeds), 4));
    geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(new Float32Array(origin), 3));
    geo.setAttribute('aDir', new THREE.InstancedBufferAttribute(new Float32Array(dir), 4));
    geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(new Float32Array(params), 4));
    geo.instanceCount = count;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: {
        uTime: U.uTime, uSunDir: U.uSunDir, uSunColor: U.uSunColor, uSkyCube: U.uSkyCube,
        uShadowMap: U.uShadowMap, uShadowMatrix: U.uShadowMatrix, uShadowOn: U.uShadowOn,
        uRefract: U.uRefract, uResolution: U.uResolution, uWindDir: U.uWindDir,
        tSprite: { value: spriteTex }, uMotes: { value: 1 },
      },
      vertexShader: /* glsl */`
        attribute vec4 aSeed; attribute vec3 aOrigin; attribute vec4 aDir; attribute vec4 aParams;
        uniform float uTime; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform samplerCube uSkyCube; uniform vec2 uWindDir; uniform float uMotes;
        varying vec2 vUv; varying float vAlpha; varying vec3 vCol; varying float vViewZ; varying float vSoft;
        ${GLSL_SHADOW}
        void main() {
          float type = aParams.x;
          vec2 fwd = aDir.xy; vec2 lat = vec2(-fwd.y, fwd.x);
          vec3 p; float size; float alpha; float g = 0.0;
          if (type < 0.5) {               // mist
            float life = aParams.y;
            float t = fract((uTime + aSeed.x * life) / life);
            float age = t * life;
            float big = aParams.z;
            p = aOrigin + vec3(lat.x, 0.0, lat.y) * (aSeed.y - 0.5) * aDir.z * 1.3
                        + vec3(fwd.x, 0.0, fwd.y) * (aSeed.z * 5.0 * big + age * 0.8)
                        + vec3(uWindDir.x, 0.0, uWindDir.y) * age * 0.2;
            p.y += 0.2 + age * (0.25 + aSeed.w * 0.35) * big + (1.0 - exp(-age * 1.5)) * 0.8 * big;
            size = mix(0.8, 3.2, t) * (0.6 + aSeed.w * 0.8) * big;
            alpha = smoothstep(0.0, 0.12, t) * (1.0 - smoothstep(0.4, 1.0, t)) * 0.085;
            g = 0.6;
          } else if (type < 1.5) {        // spray droplets
            float life = aParams.y;
            float t = fract((uTime + aSeed.x * life * 3.0) / life);
            float age = t * life;
            float a = aSeed.y * 6.2831;
            vec3 v0 = vec3(cos(a), 0.0, sin(a)) * (1.5 + aSeed.z * 3.5) * aParams.z + vec3(0.0, 3.0 + aSeed.w * 4.5, 0.0) * aParams.z;
            v0.xz += fwd * 1.5;
            p = aOrigin + vec3(lat.x, 0.0, lat.y) * (aSeed.z - 0.5) * aDir.z * 0.8 + v0 * age + vec3(0.0, -4.9 * age * age, 0.0);
            size = 0.05 + aSeed.w * 0.12;
            alpha = (1.0 - t) * 0.55 * step(aOrigin.y - 0.2, p.y);
            g = 0.3;
          } else if (type < 2.5) {        // dust motes floating around the viewer
            vec3 box = vec3(26.0, 10.0, 26.0);
            vec3 drift = vec3(uWindDir.x, 0.05, uWindDir.y) * uTime * 0.25 + vec3(sin(uTime * 0.3 + aSeed.x * 20.0), sin(uTime * 0.23 + aSeed.y * 17.0), cos(uTime * 0.27 + aSeed.z * 13.0)) * 0.5;
            vec3 lp = aSeed.xyz * box + drift - cameraPosition;
            lp = mod(lp, box) - box * 0.5;
            p = cameraPosition + lp;
            size = 0.006 + aSeed.w * 0.01;
            float d = length(lp);
            alpha = (1.0 - smoothstep(5.0, 11.0, d)) * smoothstep(1.6, 3.2, d) * uMotes;
            g = 0.85;
          } else {                        // spray flicking off the brink
            float life = aParams.y;
            float t = fract((uTime + aSeed.x * life) / life);
            float age = t * life;
            p = aOrigin + vec3(lat.x, 0.0, lat.y) * (aSeed.y - 0.5) * aDir.z + vec3(fwd.x, 0.0, fwd.y) * (2.6 * age + aSeed.z * 0.4);
            p.y += -4.9 * age * age + aSeed.w * 0.3;
            size = 0.25 + t * 1.2;
            alpha = (1.0 - t) * 0.12;
            g = 0.5;
          }
          vec3 L = normalize(uSunDir);
          vec3 V = normalize(cameraPosition - p);
          float cosT = dot(-V, L);
          float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cosT, 1.5) / (4.0 * PI);
          float sh = sunShadow(p);
          vec3 amb = textureLod(uSkyCube, vec3(0.0, 1.0, 0.0), 6.0).rgb;
          vCol = uSunColor * sh * hg * (type > 1.5 && type < 2.5 ? 2.0 : 2.2) + amb * (type > 1.5 && type < 2.5 ? 0.15 : 0.55);
          if (type > 1.5 && type < 2.5) alpha *= sh * clamp(0.15 + 1.2 * hg, 0.0, 0.6);
          vCol = min(vCol, vec3(1.2));
          vAlpha = alpha;
          vUv = position.xy * 0.5 + 0.5;
          vec4 mv = viewMatrix * vec4(p, 1.0);
          mv.xy += position.xy * size;
          vViewZ = -mv.z;
          vSoft = size;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D tSprite; uniform sampler2D uRefract; uniform vec2 uResolution;
        varying vec2 vUv; varying float vAlpha; varying vec3 vCol; varying float vViewZ; varying float vSoft;
        void main() {
          float s = texture2D(tSprite, vUv).r;
          float sceneZ = texture2D(uRefract, gl_FragCoord.xy / uResolution).a;
          float soft = clamp((sceneZ - vViewZ) / max(vSoft * 0.6, 0.05), 0.0, 1.0);
          float a = s * vAlpha * soft;
          if (a < 0.002) discard;
          gl_FragColor = vec4(vCol, a);
        }`,
    });
    this.particles = new THREE.Mesh(geo, mat);
    this.particles.frustumCulled = false;
    this.particles.renderOrder = 5;
    this.group.add(this.particles);
  }
}
