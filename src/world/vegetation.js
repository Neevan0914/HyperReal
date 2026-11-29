// Vegetation: procedural Sitka spruce, broadleaf alder/maple and windswept shore
// pine, plus ferns, shrubs and grass. Trees are instanced per world tile with two
// LODs; undergrowth is streamed in chunks around the player.
import * as THREE from 'three';
import { mulberry32, Simplex2, smoothstep, lerp, clamp } from '../core/noise.js';
import { U, GLSL_WIND_PARS } from '../core/shared.js';
import * as T from '../core/textures.js';
import { WORLD } from './terrain.js';

// ------------------------------------------------------------------ geometry
class GeoBuilder {
  constructor() { this.p = []; this.n = []; this.uv = []; this.w = []; this.ao = []; this.idx = []; }
  vert(p, n, u, v, w0, w1, ao) {
    this.p.push(p.x, p.y, p.z); this.n.push(n.x, n.y, n.z); this.uv.push(u, v);
    this.w.push(w0, w1); this.ao.push(ao);
    return this.p.length / 3 - 1;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  quad(a, b, c, d) { this.idx.push(a, b, c, a, c, d); }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aWind', new THREE.Float32BufferAttribute(this.w, 2));
    g.setAttribute('aAO', new THREE.Float32BufferAttribute(this.ao, 1));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }

  // tube along points with radii; windFn(point, t) → [w0, w1]; aoFn(point,t) → ao
  tube(pts, radii, segs, vScale, windFn, aoFn, uRepeat = 1) {
    const rings = [];
    let normal = new THREE.Vector3(1, 0, 0);
    let len = 0;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(pts.length - 1, i + 1)];
      const t = next.clone().sub(prev).normalize();
      if (i === 0) {
        normal = Math.abs(t.y) < 0.9 ? new THREE.Vector3(0, 1, 0).cross(t).normalize() : new THREE.Vector3(1, 0, 0);
      } else {
        len += pts[i].distanceTo(pts[i - 1]);
        normal.sub(t.clone().multiplyScalar(normal.dot(t))).normalize();
      }
      const bin = t.clone().cross(normal).normalize();
      const ring = [];
      const tt = i / (pts.length - 1);
      const [w0, w1] = windFn(pts[i], tt);
      const ao = aoFn(pts[i], tt);
      for (let s = 0; s <= segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        const dir = normal.clone().multiplyScalar(Math.cos(a)).addScaledVector(bin, Math.sin(a));
        const p = pts[i].clone().addScaledVector(dir, radii[i]);
        ring.push(this.vert(p, dir, (s / segs) * uRepeat, len * vScale, w0, w1, ao));
      }
      rings.push(ring);
    }
    for (let i = 0; i < rings.length - 1; i++) {
      for (let s = 0; s < segs; s++) {
        this.quad(rings[i][s], rings[i + 1][s], rings[i + 1][s + 1], rings[i][s + 1]);
      }
    }
  }

  // bent card: origin, along (unit), across (unit), length, width, droop;
  // nrmFn(p, t) gives lighting normal; windFn/aoFn as tube
  card(o, along, across, L, Wd, droop, nrmFn, windFn, aoFn, rows = 3, uOff = 0, uScale = 1) {
    const ids = [];
    const down = new THREE.Vector3(0, -1, 0);
    for (let r = 0; r < rows; r++) {
      const t = r / (rows - 1);
      const c = o.clone().addScaledVector(along, L * t).addScaledVector(down, droop * t * t);
      const n = nrmFn(c, t);
      const [w0, w1] = windFn(c, t);
      const ao = aoFn(c, t);
      for (let s = 0; s < 2; s++) {
        const p = c.clone().addScaledVector(across, (s - 0.5) * Wd);
        ids.push(this.vert(p, n, uOff + s * uScale, t, w0, w1, ao));
      }
    }
    for (let r = 0; r < rows - 1; r++) {
      const a = ids[r * 2], b = ids[r * 2 + 1], c = ids[r * 2 + 3], d = ids[r * 2 + 2];
      this.quad(a, b, c, d);
    }
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const v3 = (x, y, z) => new THREE.Vector3(x, y, z);

export function buildSpruce(seed, lod) {
  const rnd = mulberry32(seed);
  const Ht = 27;
  const bark = new GeoBuilder(), leaf = new GeoBuilder();
  // trunk
  const pts = [], radii = [];
  const steps = lod ? 7 : 14;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, y = -0.6 + t * (Ht + 0.6);
    pts.push(v3(Math.sin(t * 5 + seed) * 0.12 * t, y, Math.cos(t * 4 + seed) * 0.12 * t));
    radii.push((0.46 * Math.pow(1 - t, 1.1) + 0.03) * (1 + 0.7 * Math.exp(-Math.max(0, y) * 2.2)));
  }
  bark.tube(pts, radii, lod ? 5 : 9, 0.5, (p) => [Math.pow(Math.max(0, p.y) / Ht, 2), 0], (p) => (p.y < Ht * 0.12 ? 0.7 : lerp(0.22, 0.4, p.y / Ht)), 2);

  const yStart = Ht * 0.14;
  const spacing = lod ? 1.2 : 0.72;
  const cardScale = lod ? 1.25 : 1;
  for (let y = yStart; y < Ht - 0.6; y += spacing * (0.85 + rnd() * 0.3)) {
    const rel = (y - yStart) / (Ht - yStart);
    const R = 4.4 * Math.pow(1 - rel, 0.85) + 0.45;
    const nb = lod ? 5 : 5 + Math.floor(rnd() * 3);
    const a0 = rnd() * Math.PI * 2;
    const trunkC = v3(Math.sin((y / Ht) * 5 + seed) * 0.12 * (y / Ht), y, Math.cos((y / Ht) * 4 + seed) * 0.12 * (y / Ht));
    for (let b = 0; b < nb; b++) {
      const a = a0 + (b / nb) * Math.PI * 2 + (rnd() - 0.5) * 0.5;
      const L = R * (0.8 + rnd() * 0.35) * cardScale;
      const pitch = -0.32 - rnd() * 0.22 + rel * 0.45;
      const dir = v3(Math.cos(a) * Math.cos(pitch), Math.sin(pitch), Math.sin(a) * Math.cos(pitch)).normalize();
      const across0 = dir.clone().cross(UP).normalize();
      const roll = (rnd() - 0.5) * 0.7;
      const across = across0.clone().applyAxisAngle(dir, roll);
      const radial = v3(Math.cos(a), 0, Math.sin(a));
      const nrmFn = (p, t) => radial.clone().multiplyScalar(0.55 + 0.3 * t).add(v3(0, 0.75, 0)).normalize();
      const windFn = (p, t) => [Math.pow(y / Ht, 1.6) + t * 0.25 * (L / 4), t];
      const aoFn = (p, t) => lerp(0.32, 1.0, Math.pow(t, 0.7)) * lerp(0.5, 1.0, Math.sqrt(rel));
      const o = trunkC.clone().addScaledVector(dir, 0.1);
      leaf.card(o, dir, across, L, L * 0.62 * cardScale, L * 0.16, nrmFn, windFn, aoFn, 3);
      if (b % 2 === 0) {
        const across2 = dir.clone().cross(across).normalize();
        leaf.card(o, dir, across2, L * 0.92, L * 0.38, L * 0.16, nrmFn, windFn, aoFn, 3);
      }
    }
  }
  // leader tuft
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI;
    const across = v3(Math.cos(a), 0, Math.sin(a));
    leaf.card(v3(0, Ht - 2.2, 0), UP, across, 3.0, 1.4, 0, () => v3(0, 1, 0), (p, t) => [1.0 + t * 0.2, t], () => 1.0, 3);
  }
  return { bark: bark.build(), leaf: leaf.build(), height: Ht, crown: 4.4, trunkR: 0.46 };
}

export function buildBroadleaf(seed, lod) {
  const rnd = mulberry32(seed);
  const bark = new GeoBuilder(), leaf = new GeoBuilder();
  const Ht = 17;
  const clusters = [];
  const segs = lod ? 4 : 8;
  const grow = (start, dir, length, radius, depth) => {
    const n = lod ? 3 : 5;
    const pts = [start.clone()], radii = [radius];
    let p = start.clone(), d = dir.clone();
    for (let i = 1; i <= n; i++) {
      // gentle phototropism for limbs, slight droop for twigs
      d.add(v3((rnd() - 0.5) * 0.3, depth < 2 ? 0.07 : -0.03, (rnd() - 0.5) * 0.3)).normalize();
      p = p.clone().addScaledVector(d, length / n);
      pts.push(p);
      radii.push(radius * (1 - (i / n) * 0.45));
    }
    if (depth < 2 || (!lod && depth === 2)) {
      bark.tube(pts, radii, Math.max(3, segs - 2 * depth), 0.55,
        (q) => [Math.pow(Math.max(0, q.y) / Ht, 1.5) * (1 + depth * 0.3), 0],
        (q) => lerp(0.45, 1, Math.min(1, q.y / Ht + 0.15)), depth === 0 ? 2 : 1);
    }
    if (depth < 3) {
      const kids = depth === 0 ? 4 : depth === 1 ? 3 : 2 + (rnd() < 0.5 ? 1 : 0);
      for (let k = 0; k < kids; k++) {
        const t = depth === 0 ? 0.75 + 0.25 * (k / kids) : 0.45 + rnd() * 0.55;
        const idx = Math.min(pts.length - 1, Math.round(t * (pts.length - 1)));
        const a = (k / kids) * Math.PI * 2 + rnd() * 0.9;
        const spread = depth === 0 ? 0.62 : 0.55;
        const nd = d.clone().multiplyScalar(1 - spread).add(v3(Math.cos(a) * spread, 0.25, Math.sin(a) * spread)).normalize();
        grow(pts[idx], nd, length * (0.6 + rnd() * 0.12), radii[idx] * 0.68, depth + 1);
      }
    }
    if (depth >= 2) {
      // leaf clusters along the outer half of twigs
      const cnt = depth === 3 ? 4 : 1;
      for (let c = 0; c < cnt; c++) {
        const q = pts[Math.min(pts.length - 1, Math.floor(pts.length * (0.4 + 0.6 * rnd())))];
        clusters.push(q.clone().add(v3((rnd() - 0.5) * 1.4, (rnd() - 0.2) * 1.0, (rnd() - 0.5) * 1.4)));
      }
    }
  };
  grow(v3(0, -0.6, 0), v3(0.04, 1, 0.02).normalize(), Ht * 0.42, 0.36, 0);
  const center = clusters.reduce((a, c) => a.add(c), v3(0, 0, 0)).multiplyScalar(1 / clusters.length);
  let crownR = 0;
  for (const c of clusters) crownR = Math.max(crownR, Math.hypot(c.x - center.x, c.z - center.z));
  const size = lod ? 4.2 : 3.0;
  clusters.forEach((c, i) => {
    if (lod && i % 2) return;
    const out = c.clone().sub(center);
    const dist = out.length();
    const nrm = out.clone().normalize().multiplyScalar(0.8).add(v3(0, 0.5, 0)).normalize();
    const ao = lerp(0.3, 1.0, clamp(dist / (crownR * 0.85), 0, 1)) * lerp(0.65, 1, clamp((c.y - center.y) / 5 + 0.5, 0, 1));
    const quads = 2;
    for (let q = 0; q < quads; q++) {
      const a = rnd() * Math.PI * 2;
      const along = v3(Math.cos(a) * 0.5, 0.85 - rnd() * 0.5, Math.sin(a) * 0.5).normalize();
      const across = along.clone().cross(v3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize()).normalize();
      const sz = size * (0.8 + rnd() * 0.4);
      const o = c.clone().addScaledVector(along, -sz * 0.5);
      leaf.card(o, along, across, sz, sz, 0, () => nrm,
        (p, t) => [Math.pow(Math.max(0, p.y) / Ht, 1.5) * 1.2, 1], () => ao, 2);
    }
  });
  return { bark: bark.build(), leaf: leaf.build(), height: Ht, crown: crownR + 1.5, trunkR: 0.36 };
}

function buildShorePine(seed, lod) {
  const rnd = mulberry32(seed);
  const bark = new GeoBuilder(), leaf = new GeoBuilder();
  const Ht = 11;
  const trunkAt = (t) => v3(Math.pow(t, 1.6) * 3.2 + Math.sin(t * 6) * 0.2, -0.5 + t * (Ht + 0.5), Math.sin(t * 4 + seed) * 0.25);
  const pts = [], radii = [];
  const steps = lod ? 6 : 12;
  for (let i = 0; i <= steps; i++) { const t = i / steps; pts.push(trunkAt(t)); radii.push(0.3 * (1 - t * 0.8) * (1 + 0.5 * Math.exp(-t * 18))); }
  bark.tube(pts, radii, lod ? 5 : 8, 0.5, (p) => [Math.pow(Math.max(0, p.y) / Ht, 1.7) * 0.8, 0], () => 0.85, 2);
  const tufts = [];
  const nb = lod ? 8 : 13;
  for (let b = 0; b < nb; b++) {
    const t = 0.42 + (b / nb) * 0.55;
    const base = trunkAt(t);
    const a = rnd() * Math.PI * 2;
    const L = (1 - t) * 6 + 1.5;
    const dir = v3(Math.cos(a), 0.15 + rnd() * 0.35, Math.sin(a)).normalize();
    dir.x += 0.35; dir.normalize();          // crown streams leeward
    const bp = [base.clone()], br = [0.12 * (1 - t) + 0.03];
    let p = base.clone();
    for (let i = 1; i <= 3; i++) { p = p.clone().addScaledVector(dir, L / 3); p.y += 0.12 * i; bp.push(p); br.push(br[0] * (1 - i / 3.5)); }
    if (!lod) bark.tube(bp, br, 4, 0.8, (q) => [Math.pow(q.y / Ht, 1.6), 0], () => 0.8);
    for (let k = 0; k < 3; k++) tufts.push(bp[1 + k].clone().add(v3((rnd() - 0.5) * 0.6, 0.3 + rnd() * 0.3, (rnd() - 0.5) * 0.6)));
  }
  const c = tufts.reduce((a, q) => a.add(q), v3(0, 0, 0)).multiplyScalar(1 / tufts.length);
  tufts.forEach((tp, i) => {
    if (lod && i % 2) return;
    const s = (lod ? 2.6 : 1.9) * (0.8 + rnd() * 0.4);
    const nrm = tp.clone().sub(c).normalize().multiplyScalar(0.6).add(v3(0, 0.8, 0)).normalize();
    const ao = lerp(0.5, 1.0, clamp(tp.distanceTo(c) / 3, 0, 1));
    const a = rnd() * Math.PI;
    // horizontal + vertical card per tuft
    const ax = v3(Math.cos(a), 0, Math.sin(a));
    const az = v3(-Math.sin(a), 0, Math.cos(a));
    leaf.card(tp.clone().addScaledVector(az, -s * 0.5), az, ax, s, s, 0, () => nrm, (p, t) => [Math.pow(p.y / Ht, 1.5), 1], () => ao, 2);
    leaf.card(tp.clone().add(v3(0, -s * 0.45, 0)), UP, ax, s * 0.9, s, 0, () => nrm, (p, t) => [Math.pow(p.y / Ht, 1.5), 1], () => ao * 0.9, 2);
  });
  return { bark: bark.build(), leaf: leaf.build(), height: Ht, crown: 4.5, trunkR: 0.3 };
}

function buildFern(seed) {
  const rnd = mulberry32(seed);
  const g = new GeoBuilder();
  const fronds = 13;
  for (let f = 0; f < fronds; f++) {
    const a = (f / fronds) * Math.PI * 2 + rnd() * 0.4;
    const len = 0.85 + rnd() * 0.55;
    const elev = 0.95 + rnd() * 0.35;
    const out = v3(Math.cos(a), 0, Math.sin(a));
    const across = v3(-Math.sin(a), 0, Math.cos(a));
    const rows = 4;
    let p = v3(0, 0.02, 0);
    const ids = [];
    for (let r = 0; r < rows; r++) {
      const t = r / (rows - 1);
      const ang = elev - t * 1.5;
      const dir = out.clone().multiplyScalar(Math.cos(ang)).add(v3(0, Math.sin(ang), 0));
      if (r > 0) p = p.clone().addScaledVector(dir, len / (rows - 1));
      const nrm = out.clone().multiplyScalar(0.35).add(v3(0, 1, 0)).normalize();
      const w = 0.34;
      for (let s = 0; s < 2; s++) {
        ids.push(g.vert(p.clone().addScaledVector(across, (s - 0.5) * w), nrm, s, t, t * 0.6, t, lerp(0.55, 1, t)));
      }
    }
    for (let r = 0; r < rows - 1; r++) g.quad(ids[r * 2], ids[r * 2 + 1], ids[r * 2 + 3], ids[r * 2 + 2]);
  }
  return g.build();
}

function buildBush(seed) {
  const rnd = mulberry32(seed);
  const g = new GeoBuilder();
  for (let k = 0; k < 16; k++) {
    const dir = v3(rnd() - 0.5, rnd() * 0.8 + 0.1, rnd() - 0.5).normalize();
    const c = dir.clone().multiplyScalar(0.55).add(v3(0, 0.35, 0));
    const along = v3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
    const across = along.clone().cross(dir).normalize();
    const s = 1.0 + rnd() * 0.4;
    const nrm = dir.clone().add(v3(0, 0.4, 0)).normalize();
    g.card(c.clone().addScaledVector(along, -s / 2), along, across, s, s, 0, () => nrm, (p, t) => [p.y * 0.5, 1], () => lerp(0.55, 1.0, dir.y), 2);
  }
  return g.build();
}

function buildGrassClump(seed) {
  const rnd = mulberry32(seed);
  const g = new GeoBuilder();
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI + rnd() * 0.3;
    const across = v3(Math.cos(a), 0, Math.sin(a));
    const lean = v3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar((rnd() - 0.5) * 0.25);
    const ids = [];
    for (let r = 0; r < 3; r++) {
      const t = r / 2;
      const c = v3(0, t * 0.62, 0).addScaledVector(lean, t * t);
      for (let s = 0; s < 2; s++) ids.push(g.vert(c.clone().addScaledVector(across, (s - 0.5) * 0.55), UP, s, t, t * t, t, lerp(0.6, 1, t)));
    }
    for (let r = 0; r < 2; r++) g.quad(ids[r * 2], ids[r * 2 + 1], ids[r * 2 + 3], ids[r * 2 + 2]);
  }
  return g.build();
}

// ------------------------------------------------------------------ materials
function injectWind(shader, stiff) {
  Object.assign(shader.uniforms, { uTime: U.uTime, uWindDir: U.uWindDir, uWindStrength: U.uWindStrength, uGust: U.uGust });
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\n' + GLSL_WIND_PARS)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vec3 wInstPos = vec3(instanceMatrix[3]);
        mat3 wInstRot = mat3(instanceMatrix);
      #else
        vec3 wInstPos = vec3(0.0); mat3 wInstRot = mat3(1.0);
      #endif
      transformed += windOffset(transformed, wInstPos, wInstRot, ${stiff.toFixed(3)});`);
}

function vegetationMaterial({ map, normalMap = null, stiff, foliage, rough = 0.8, translucency = 0.7, aoStrength = 1.0, fadeGrass = false, mipAlpha = 0.2, specScale = foliage ? 0.4 : 1.0 }) {
  const m = new THREE.MeshStandardMaterial({
    map, normalMap, roughness: rough, metalness: 0,
    side: foliage ? THREE.DoubleSide : THREE.FrontSide,
    alphaTest: foliage ? 0.42 : 0,
    alphaToCoverage: !!foliage,
  });
  if (normalMap) m.normalScale.set(1.3, 1.3);
  if (foliage) m.shadowSide = THREE.DoubleSide;
  const key = `veg-${stiff}-${foliage}-${translucency}-${aoStrength}-${fadeGrass}-${mipAlpha}-${specScale}`;
  m.onBeforeCompile = (shader) => {
    injectWind(shader, stiff);
    shader.defines = shader.defines || {};
    shader.defines.CUSTOM_FAR_SHADOW = '';
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aAO; varying float vAO; varying float vFade;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vAO = aAO; vFade = 1.0;
        ${fadeGrass ? `{
          vec3 ip = vec3(instanceMatrix[3]);
          float dCam = distance(ip.xz, cameraPosition.xz);
          vFade = 1.0 - smoothstep(48.0, 64.0, dCam);
          transformed *= max(vFade, 0.001);
        }` : ''}`);
    let frag = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vAO; varying float vFade;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        #ifdef USE_MAP
        {
          vec2 tsz = vec2(textureSize(map, 0));
          vec2 dx = dFdx(vMapUv * tsz), dy = dFdy(vMapUv * tsz);
          float lod = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
          diffuseColor.a *= 1.0 + lod * ${mipAlpha.toFixed(3)};
        }
        #endif
        float farShadowTerm = mix(0.3, 1.0, vAO);`)
      .replace('#include <aomap_fragment>', `
        {
          float aoV = mix(1.0, vAO, ${aoStrength.toFixed(2)});
          reflectedLight.indirectDiffuse *= aoV;
          // card / billboard normals are fake: keep their grazing-angle sheen in check
          reflectedLight.indirectSpecular *= aoV * aoV * ${specScale.toFixed(2)};
          reflectedLight.directSpecular *= ${specScale.toFixed(2)};
          ${foliage ? `
          #if NUM_DIR_LIGHTS > 0
            vec3 Ls = directionalLights[0].direction;
            float back = pow(clamp(dot(-geometryViewDir, Ls), 0.0, 1.0), 3.0);
            float thru = clamp(-dot(geometryNormal, Ls), 0.0, 1.0);
            reflectedLight.directDiffuse += (0.55 * back + 0.35 * thru + 0.1) * gSunVis * directionalLights[0].color
              * diffuseColor.rgb * vec3(0.9, 1.05, 0.55) * ${translucency.toFixed(2)} * vAO;
          #endif` : ''}
        }`);
    if (foliage) {
      frag = frag.replace('#include <normal_fragment_begin>',
        THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
    }
    shader.fragmentShader = frag;
  };
  m.customProgramCacheKey = () => key;

  const depth = new THREE.MeshDepthMaterial({ map: foliage ? map : null, alphaTest: foliage ? 0.42 : 0, side: foliage ? THREE.DoubleSide : THREE.FrontSide });
  depth.onBeforeCompile = (shader) => injectWind(shader, stiff);
  depth.customProgramCacheKey = () => 'depth-' + key;
  return { material: m, depth };
}

// ------------------------------------------------------------------ system
export class Vegetation {
  constructor(world, scene, renderer) {
    this.world = world;
    this.scene = scene;
    this.renderer = renderer;
    this.noise = new Simplex2(911);
    this.trunks = [];
    this.tiles = [];
    this.makeAssets();
    this.placeTrees();
    this.buildCanopy();
    this.chunks = new Map();
    this.chunkSize = 24;
    this.chunkRadius = 70;
    this.pending = [];
  }

  makeAssets() {
    const barkSpruce = T.barkTexture({ seed: 2, base: [0.27, 0.17, 0.12], fissure: 5, plates: true, lichen: 0.25 });
    const barkAlder = T.barkTexture({ seed: 4, base: [0.2, 0.185, 0.16], fissure: 3, lichen: 0.55 });
    const barkPine = T.barkTexture({ seed: 6, base: [0.33, 0.2, 0.13], fissure: 7, plates: true, lichen: 0.15 });
    const needle = T.needleBranchTexture(3);
    const leafTex = T.leafClusterTexture(5, { hue: 78, sat: 36, light: 21, count: 230, size: 0.6 });
    const bushTex = T.leafClusterTexture(8, { hue: 90, sat: 32, light: 17, count: 160, size: 0.8 });
    const pineTex = T.pineTuftTexture(9);
    const fernTex = T.fernTexture(11);
    const grassTex = T.grassClumpTexture(13);

    const mk = (o) => vegetationMaterial(o);
    this.mats = {
      spruceBark: mk({ map: barkSpruce.albedo, normalMap: barkSpruce.normal, stiff: 0.3, foliage: false, rough: 0.92 }),
      spruceLeaf: mk({ map: needle, stiff: 0.3, foliage: true, rough: 0.7, translucency: 0.45, mipAlpha: 0.32 }),
      alderBark: mk({ map: barkAlder.albedo, normalMap: barkAlder.normal, stiff: 0.4, foliage: false, rough: 0.85 }),
      alderLeaf: mk({ map: leafTex, stiff: 0.4, foliage: true, rough: 0.6, translucency: 0.9 }),
      pineBark: mk({ map: barkPine.albedo, normalMap: barkPine.normal, stiff: 0.25, foliage: false, rough: 0.9 }),
      pineLeaf: mk({ map: pineTex, stiff: 0.25, foliage: true, rough: 0.7, translucency: 0.5 }),
      fern: mk({ map: fernTex, stiff: 0.22, foliage: true, rough: 0.65, translucency: 0.9, aoStrength: 0.8 }),
      bush: mk({ map: bushTex, stiff: 0.15, foliage: true, rough: 0.55, translucency: 0.8 }),
      grass: mk({ map: grassTex, stiff: 0.22, foliage: true, rough: 0.85, translucency: 0.35, aoStrength: 0.9, fadeGrass: true, mipAlpha: 0.12 }),
    };

    const sp = (name, geo, bark, leaf, barkMap, leafMap, stiff) => ({ name, lods: [geo], bark, leaf, barkMap, leafMap, stiff });
    this.species = [
      sp('spruce', buildSpruce(21, 0), this.mats.spruceBark, this.mats.spruceLeaf, barkSpruce.albedo, needle, 0.3),
      sp('alder', buildBroadleaf(33, 0), this.mats.alderBark, this.mats.alderLeaf, barkAlder.albedo, leafTex, 0.4),
      sp('pine', buildShorePine(45, 0), this.mats.pineBark, this.mats.pineLeaf, barkPine.albedo, pineTex, 0.25),
      sp('spruce2', buildSpruce(57, 0), this.mats.spruceBark, this.mats.spruceLeaf, barkSpruce.albedo, needle, 0.3),
      sp('alder2', buildBroadleaf(71, 0), this.mats.alderBark, this.mats.alderLeaf, barkAlder.albedo, leafTex, 0.4),
    ];
    for (const spec of this.species) spec.impostor = this.bakeImpostor(spec);
    this.fernGeo = buildFern(81);
    this.bushGeo = buildBush(83);
    this.grassGeo = buildGrassClump(85);
  }

  // Render the full-detail tree (with its crown AO) into a texture and build a
  // three-way crossed billboard that replaces it in the distance.
  bakeImpostor(spec) {
    const r = this.renderer;
    const g0 = spec.lods[0];
    const box = new THREE.Box3().setFromBufferAttribute(g0.leaf.attributes.position);
    box.union(new THREE.Box3().setFromBufferAttribute(g0.bark.attributes.position));
    const half = Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z) * 1.02;
    const y0 = Math.max(box.min.y, -0.6), y1 = box.max.y * 1.01;
    const rt = new THREE.WebGLRenderTarget(256, 512, {
      type: THREE.UnsignedByteType, generateMipmaps: true, colorSpace: THREE.SRGBColorSpace,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true,
    });
    const bakeMat = (map, alphaTest) => new THREE.ShaderMaterial({
      uniforms: { map: { value: map } },
      side: THREE.DoubleSide,
      vertexShader: `attribute float aAO; varying vec2 vUv; varying float vAO;
        void main() { vUv = uv; vAO = aAO; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying float vAO;
        void main() { vec4 c = texture2D(map, vUv); if (c.a < ${alphaTest.toFixed(2)}) discard;
          gl_FragColor = vec4(c.rgb * mix(0.35, 1.0, vAO), 1.0); }`,
    });
    const bakeScene = new THREE.Scene();
    bakeScene.add(new THREE.Mesh(g0.bark, bakeMat(spec.barkMap, -1)));
    bakeScene.add(new THREE.Mesh(g0.leaf, bakeMat(spec.leafMap, 0.45)));
    const cam = new THREE.OrthographicCamera(-half, half, y1, y0, 0.1, 400);
    cam.position.set(0, 0, 200);
    cam.lookAt(0, 0, 0);
    const prevRT = r.getRenderTarget();
    const prevClear = r.getClearColor(new THREE.Color());
    const prevAlpha = r.getClearAlpha();
    r.setRenderTarget(rt);
    r.setClearColor(new THREE.Color(0.03, 0.045, 0.02), 0);
    r.clear();
    r.render(bakeScene, cam);
    r.setRenderTarget(prevRT);
    r.setClearColor(prevClear, prevAlpha);
    bakeScene.traverse((o) => o.material && o.material.dispose());

    const gb = new GeoBuilder();
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI;
      const dir = v3(Math.cos(a), 0, Math.sin(a));
      const nL = dir.clone().multiplyScalar(-0.75).add(v3(0, 0.55, 0)).normalize();
      const nR = dir.clone().multiplyScalar(0.75).add(v3(0, 0.55, 0)).normalize();
      const ids = [];
      for (const [t, yy] of [[0, y0], [1, y1]]) {
        const w0 = Math.pow(t, 1.5);
        ids.push(gb.vert(dir.clone().multiplyScalar(-half).setY(yy), nL, 0, t, w0, 0.3, lerp(0.5, 1, t)));
        ids.push(gb.vert(dir.clone().multiplyScalar(half).setY(yy), nR, 1, t, w0, 0.3, lerp(0.5, 1, t)));
      }
      gb.quad(ids[0], ids[1], ids[3], ids[2]);
    }
    const mat = vegetationMaterial({ map: rt.texture, stiff: spec.stiff * 0.6, foliage: true, rough: 1.0, translucency: 0.35, mipAlpha: 0.4, specScale: 0.06 });
    return { geo: gb.build(), mat, rt };
  }

  suitability(x, z) {
    const w = this.world;
    const h = w.heightAt(x, z);
    if (h < 1.0 || h > 125) return null;
    const n = w.normalAt(x, z);
    const slope = 1 - n.y;
    const r = w.riverInfo(x, z);
    const coastT = z - w.coastZ(x);
    return { h, slope, r, coastT };
  }

  placeTrees() {
    const w = this.world;
    const rnd = mulberry32(2024);
    const cell = 4.4;
    const placed = this.species.map(() => []);
    const half = WORLD.half - 6;
    for (let gz = -half; gz < half; gz += cell) {
      for (let gx = -half; gx < half; gx += cell) {
        const x = gx + rnd() * cell, z = gz + rnd() * cell;
        const s = this.suitability(x, z);
        if (!s) continue;
        const { h, slope, r, coastT } = s;
        if (slope > 0.45) continue;
        if (r && r.d < r.W + (r.kind === 1 ? 5 : 2.5)) continue;
        // near spawn: leave a sight-line towards the falls
        if (Math.hypot(x - 22, z + 30) < 9) continue;
        const forest = this.noise.fbm(x * 0.011, z * 0.011, 3);
        const meadow = this.noise.fbm(x * 0.006 + 40, z * 0.006, 2);
        let density = 0.3 + 0.65 * smoothstep(-0.25, 0.35, forest);
        density *= 1 - 0.85 * smoothstep(-0.15, -0.4, meadow);
        let sp;
        if (coastT > -58) {
          if (h < 1.8) continue;
          density = 0.33 * smoothstep(-15, -40, coastT) + 0.06;
          sp = 2;
        } else if (r && r.d < r.W + 22) {
          sp = rnd() < 0.7 ? (rnd() < 0.5 ? 1 : 4) : (rnd() < 0.5 ? 0 : 3);
          density = Math.max(density, 0.7);
        } else {
          const pSpruce = 0.5 + 0.45 * smoothstep(5, 40, h);
          sp = rnd() < pSpruce ? (rnd() < 0.5 ? 0 : 3) : (rnd() < 0.5 ? 1 : 4);
        }
        if (h > 70) density *= 1 - smoothstep(70, 120, h);
        if (slope > 0.3) density *= 0.5;
        if (rnd() > density) continue;
        let scale = sp === 2 ? 0.7 + rnd() * 0.5 : 0.72 + rnd() * 0.55;
        if (h > 60) scale *= 0.8;
        const rot = sp === 2 ? -Math.PI / 2 + (rnd() - 0.5) * 0.9 : rnd() * Math.PI * 2;
        placed[sp].push({ x, y: h - 0.15, z, scale, rot, tint: rnd() });
        this.trunks.push({ x, z, r: this.species[sp].lods[0].trunkR * scale + 0.25, sp, scale });
      }
    }
    this.placed = placed;

    // group into tiles
    const tileSize = 80;
    const tileMap = new Map();
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    placed.forEach((list, sp) => {
      for (const t of list) {
        const key = `${Math.floor((t.x + 320) / tileSize)},${Math.floor((t.z + 320) / tileSize)}`;
        if (!tileMap.has(key)) tileMap.set(key, { items: this.species.map(() => []), cx: 0, cz: 0 });
        tileMap.get(key).items[sp].push(t);
      }
    });
    for (const [key, tile] of tileMap) {
      const [ti, tj] = key.split(',').map(Number);
      const obj = { cx: -320 + (ti + 0.5) * tileSize, cz: -320 + (tj + 0.5) * tileSize, lod: [[], []], current: -1 };
      tile.items.forEach((list, sp) => {
        if (!list.length) return;
        const spec = this.species[sp];
        for (let l = 0; l < 2; l++) {
          const meshes = l === 0
            ? [new THREE.InstancedMesh(spec.lods[0].bark, spec.bark.material, list.length), new THREE.InstancedMesh(spec.lods[0].leaf, spec.leaf.material, list.length)]
            : [new THREE.InstancedMesh(spec.impostor.geo, spec.impostor.mat.material, list.length)];
          if (l === 0) { meshes[0].customDepthMaterial = spec.bark.depth; meshes[1].customDepthMaterial = spec.leaf.depth; }
          list.forEach((t, i) => {
            dummy.position.set(t.x, t.y, t.z);
            dummy.rotation.set(0, t.rot, 0);
            dummy.scale.set(t.scale * (0.9 + t.tint * 0.2), t.scale, t.scale * (1.1 - t.tint * 0.2));
            dummy.updateMatrix();
            color.setRGB(0.85 + t.tint * 0.3, 0.9 + t.tint * 0.15, 0.8 + (1 - t.tint) * 0.25);
            for (const m of meshes) m.setMatrixAt(i, dummy.matrix);
            meshes[meshes.length - 1].setColorAt(i, color);
          });
          for (const m of meshes) {
            m.castShadow = l === 0;
            m.receiveShadow = true;
            m.instanceMatrix.needsUpdate = true;
            m.computeBoundingSphere();
            m.visible = false;
            this.scene.add(m);
            obj.lod[l].push(m);
          }
        }
      });
      this.tiles.push(obj);
    }
  }

  buildCanopy() {
    const S = 256;
    const data = new Float32Array(S * S);
    const scale = S / (WORLD.half * 2);
    for (const t of this.trunks) {
      const spec = this.species[t.sp].lods[0];
      const rad = spec.crown * t.scale * 1.1 * scale;
      const cx = (t.x + WORLD.half) * scale, cz = (t.z + WORLD.half) * scale;
      const r = Math.ceil(rad);
      for (let j = Math.floor(cz - r); j <= Math.ceil(cz + r); j++) {
        for (let i = Math.floor(cx - r); i <= Math.ceil(cx + r); i++) {
          if (i < 0 || j < 0 || i >= S || j >= S) continue;
          const d2 = ((i - cx) ** 2 + (j - cz) ** 2) / (rad * rad);
          if (d2 < 1) data[j * S + i] += 0.55 * (1 - d2);
        }
      }
    }
    // blur
    const out = new Uint8Array(S * S);
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        let s = 0, n = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const ii = clamp(i + di, 0, S - 1), jj = clamp(j + dj, 0, S - 1);
          s += data[jj * S + ii]; n++;
        }
        out[j * S + i] = clamp(s / n, 0, 1) * 255;
      }
    }
    this.canopyData = out;
    this.canopySize = S;
    const tex = new THREE.DataTexture(out, S, S, THREE.RedFormat, THREE.UnsignedByteType);
    tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    this.canopyTexture = tex;
  }

  canopyAt(x, z) {
    const S = this.canopySize;
    const i = clamp(Math.floor(((x + WORLD.half) / (WORLD.half * 2)) * S), 0, S - 1);
    const j = clamp(Math.floor(((z + WORLD.half) / (WORLD.half * 2)) * S), 0, S - 1);
    return this.canopyData[j * S + i] / 255;
  }

  // ----------------------------------------------------------- undergrowth
  buildChunk(ci, cj) {
    const w = this.world;
    const rnd = mulberry32((ci * 73856093) ^ (cj * 19349663) ^ 0x5bd1e995);
    const cs = this.chunkSize;
    const x0 = ci * cs, z0 = cj * cs;
    const grass = [], ferns = [], bushes = [];
    const tries = 2800;
    for (let k = 0; k < tries; k++) {
      const x = x0 + rnd() * cs, z = z0 + rnd() * cs;
      if (Math.abs(x) > WORLD.half - 2 || Math.abs(z) > WORLD.half - 2) continue;
      const h = w.heightAt(x, z);
      if (h < 1.6) continue;
      const n = w.normalAt(x, z);
      const slope = 1 - n.y;
      if (slope > 0.42) continue;
      const r = w.riverInfo(x, z);
      if (r && r.d < r.W + 0.6) continue;
      const wet = w.wetAt(x, z);
      const canopy = this.canopyAt(x, z);
      const sandy = 1 - smoothstep(1.8, 3.2, h);
      const roll = rnd();
      if (k < 2400) {
        const pG = (1 - canopy * 0.85) * (1 - sandy * 0.75) * (1 - slope * 1.5) * 0.85;
        if (roll < pG) grass.push([x, h, z, 0.7 + rnd() * 0.7, rnd() * 6.28, sandy]);
      } else if (k < 2680) {
        const pF = clamp(canopy * 0.75 + wet * 0.9 + 0.08, 0, 1) * (1 - sandy) * 0.7;
        if (roll < pF) ferns.push([x, h - 0.05, z, 0.7 + rnd() * 0.7, rnd() * 6.28, 0]);
      } else {
        const pB = clamp(canopy * 0.5 + 0.06, 0, 1) * (1 - sandy) * 0.55;
        if (roll < pB) bushes.push([x, h - 0.1, z, 0.6 + rnd() * 0.8, rnd() * 6.28, 0]);
      }
    }
    const group = [];
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const make = (list, geo, mat, shadow, tintFn) => {
      if (!list.length) return;
      const m = new THREE.InstancedMesh(geo, mat.material, list.length);
      m.customDepthMaterial = mat.depth;
      list.forEach((it, i) => {
        dummy.position.set(it[0], it[1], it[2]);
        dummy.rotation.set(0, it[4], 0);
        dummy.scale.setScalar(it[3]);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);
        tintFn(color, it, rnd());
        m.setColorAt(i, color);
      });
      m.castShadow = shadow;
      m.receiveShadow = true;
      m.computeBoundingSphere();
      this.scene.add(m);
      group.push(m);
    };
    make(grass, this.grassGeo, this.mats.grass, false, (c, it, r) => c.setRGB(lerp(0.75, 1.0, r) + it[5] * 0.3, lerp(0.85, 1.05, r) + it[5] * 0.15, 0.75 + it[5] * 0.1));
    make(ferns, this.fernGeo, this.mats.fern, false, (c, it, r) => c.setRGB(0.85 + r * 0.3, 0.95 + r * 0.15, 0.8));
    make(bushes, this.bushGeo, this.mats.bush, true, (c, it, r) => c.setRGB(0.8 + r * 0.3, 0.9 + r * 0.2, 0.8));
    return group;
  }

  update(camera) {
    // tree LOD per tile
    const cx = camera.position.x, cz = camera.position.z;
    for (const t of this.tiles) {
      const d = Math.hypot(t.cx - cx, t.cz - cz) - 40;
      const lod = d < 60 ? 0 : 1;
      if (lod !== t.current) {
        for (const m of t.lod[0]) m.visible = lod === 0;
        for (const m of t.lod[1]) m.visible = lod === 1;
        t.current = lod;
      }
    }
    // undergrowth streaming
    const cs = this.chunkSize;
    const ci0 = Math.floor(cx / cs), cj0 = Math.floor(cz / cs);
    const rr = Math.ceil(this.chunkRadius / cs);
    const want = new Set();
    for (let j = cj0 - rr; j <= cj0 + rr; j++) {
      for (let i = ci0 - rr; i <= ci0 + rr; i++) {
        const mx = (i + 0.5) * cs, mz = (j + 0.5) * cs;
        if (Math.hypot(mx - cx, mz - cz) > this.chunkRadius + cs * 0.7) continue;
        const key = i + ',' + j;
        want.add(key);
        if (!this.chunks.has(key) && !this.pending.includes(key)) this.pending.push(key);
      }
    }
    for (const [key, group] of this.chunks) {
      if (!want.has(key)) {
        for (const m of group) { this.scene.remove(m); m.dispose(); }
        this.chunks.delete(key);
      }
    }
    this.pending = this.pending.filter((k) => want.has(k));
    this.pending.sort((a, b) => {
      const [ai, aj] = a.split(',').map(Number), [bi, bj] = b.split(',').map(Number);
      return Math.hypot(ai - ci0, aj - cj0) - Math.hypot(bi - ci0, bj - cj0);
    });
    let budget = this.initialised ? 2 : 999;
    while (budget-- > 0 && this.pending.length) {
      const key = this.pending.shift();
      const [i, j] = key.split(',').map(Number);
      this.chunks.set(key, this.buildChunk(i, j));
    }
    this.initialised = true;
  }

  // simple trunk collision: push a 2D point out of nearby trunks
  collide(pos, radius) {
    for (const t of this.trunks) {
      const dx = pos.x - t.x, dz = pos.z - t.z;
      if (Math.abs(dx) > 3 || Math.abs(dz) > 3) continue;
      const d = Math.hypot(dx, dz), min = t.r + radius;
      if (d < min && d > 1e-4) {
        pos.x = t.x + (dx / d) * min;
        pos.z = t.z + (dz / d) * min;
      }
    }
  }
}
