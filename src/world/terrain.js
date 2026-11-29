// Procedural coastal valley: heightfield, coastline, stepped river with a
// multi-tier waterfall carved into a terraced escarpment.
import * as THREE from 'three';
import { Simplex2, smoothstep, lerp, clamp } from '../core/noise.js';

export const WORLD = {
  half: 320,
  seg: 640,
  get size() { return this.half * 2; },
  get cell() { return this.size / this.seg; },
  sea: 0,
};

const TERRACE = 11.0;          // escarpment step height (m) → waterfall tiers
const FALLS_CENTER = new THREE.Vector2(-22, -128);

export class World {
  constructor(seed = 1337) {
    this.n = new Simplex2(seed);
    this.n2 = new Simplex2(seed + 101);
    this.N = WORLD.seg + 1;
    this.buildRiverPath();
    this.buildHeights();
  }

  coastZ(x) {
    return 100 + 20 * Math.sin(x * 0.011 + 0.6) + 9 * this.n2.fbm(x * 0.005, 3.7, 3);
  }

  // Undisturbed landscape (no river carving)
  baseHeight(x, z) {
    const n = this.n;
    const t = z - this.coastZ(x);
    let inland = 7 + 6 * n.fbm(x * 0.0065, z * 0.0065, 4) + 2.0 * n.fbm(x * 0.03 + 5, z * 0.03, 3);
    let sea = t > 40 ? -3 - (t - 40) * 0.2 : -t * 0.075;
    sea = Math.max(sea, -38);
    const w = smoothstep(-75, -26, t);
    let h = lerp(inland, sea, w);

    // mountains: northern escarpment + side ridges that run out to sea as headlands
    const nz = smoothstep(-40, -255, z);
    const ax = Math.abs(x);
    const xc = lerp(300, 238, smoothstep(40, 130, z));
    let side = smoothstep(xc - 150, xc, ax);
    if (ax > xc) side = 1 - smoothstep(xc, xc + 70, ax) * smoothstep(40, 120, z);
    const headFade = 1 - smoothstep(150, 268, z);
    const sideH = (x < 0 ? 105 : 82) * side * headFade;
    const northH = 98 * nz;
    const mtn = Math.max(sideH, northH) + 0.5 * Math.min(sideH, northH);
    const rid = n.ridged(x * 0.006 + 3.3, z * 0.006 - 1.7, 5);
    let m = mtn * (0.62 + 0.55 * rid);

    // terraced escarpment around the falls (rock ledges)
    const dx = x - FALLS_CENTER.x, dz = z - FALLS_CENTER.y;
    const fm = 1 - smoothstep(55, 130, Math.sqrt(dx * dx * 0.6 + dz * dz));
    if (fm > 0) {
      const q = m / TERRACE;
      const fl = Math.floor(q);
      const tr = (fl + smoothstep(0.62, 1.0, q - fl)) * TERRACE;
      m = lerp(m, tr, 0.85 * fm * smoothstep(TERRACE * 0.6, TERRACE * 1.1, m));
    }
    h += m;
    h += 0.5 * n.fbm(x * 0.09, z * 0.09, 3);
    return h;
  }

  // ---------------------------------------------------------------------------
  buildRiverPath() {
    const ctrl = [
      [-44, -300], [-40, -250], [-34, -205], [-28, -172], [-24, -150], [-21, -130],
      [-19, -112], [-14, -94], [-4, -72], [8, -46], [12, -16], [1, 14], [-11, 44],
      [-5, 74], [8, 100], [14, 128], [16, 175],
    ].map(([x, z]) => new THREE.Vector3(x, 0, z));
    const curve = new THREE.CatmullRomCurve3(ctrl, false, 'centripetal');
    const len = curve.getLength();
    const count = Math.floor(len);
    const pts = curve.getSpacedPoints(count);

    const R = {
      count: pts.length,
      x: new Float32Array(pts.length), z: new Float32Array(pts.length),
      tx: new Float32Array(pts.length), tz: new Float32Array(pts.length),
      s: new Float32Array(pts.length),
      L: new Float32Array(pts.length), W: new Float32Array(pts.length),
      depth: new Float32Array(pts.length), wall: new Float32Array(pts.length),
      kind: new Uint8Array(pts.length), // 0 stream, 1 pool, 2 river
      speed: new Float32Array(pts.length),
      lips: [],
      end: pts.length - 1,
    };
    for (let i = 0; i < pts.length; i++) {
      R.x[i] = pts[i].x; R.z[i] = pts[i].z; R.s[i] = i * (len / count);
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b.x - a.x, dz = b.z - a.z, dl = Math.hypot(dx, dz) || 1;
      R.tx[i] = dx / dl; R.tz[i] = dz / dl;
    }

    // base height along the path, made monotonic downstream
    const b = new Float32Array(R.count);
    let run = Infinity;
    for (let i = 0; i < R.count; i++) {
      // sample a small lateral neighbourhood so the channel sits in the valley floor
      let m = Infinity;
      for (let k = -2; k <= 2; k++) {
        const ox = -R.tz[i] * k * 3, oz = R.tx[i] * k * 3;
        m = Math.min(m, this.baseHeight(R.x[i] + ox, R.z[i] + oz));
      }
      run = Math.min(run, m);
      b[i] = run;
    }

    // detect escarpment risers in the falls zone → lips
    const lips = [];
    let lastLip = -999;
    for (let i = 1; i < R.count; i++) {
      const z = R.z[i];
      if (z < -178 || z > -82) continue;
      if (Math.floor(b[i] / TERRACE) < Math.floor(b[i - 1] / TERRACE) && i - lastLip > 15) {
        lips.push(i);
        lastLip = i;
      }
    }
    // guarantee at least 4 tiers even if the noise flattened a step
    if (lips.length < 4) {
      lips.length = 0;
      const zs = [-160, -138, -117, -97];
      for (const zt of zs) {
        let best = 0, bd = 1e9;
        for (let i = 0; i < R.count; i++) { const d = Math.abs(R.z[i] - zt); if (d < bd) { bd = d; best = i; } }
        lips.push(best);
      }
    }
    const firstLip = lips[0];

    // stream above the falls
    let L = b[0] - 1.4;
    for (let i = 0; i <= firstLip; i++) {
      L = Math.min(L - 0.01, b[i] - 1.4);
      R.L[i] = L; R.kind[i] = 0; R.W[i] = 2.6 + 0.6 * this.n2.noise(i * 0.05, 1);
      R.depth[i] = 0.6; R.wall[i] = 1.25; R.speed[i] = 1.6;
    }
    // pools between lips; extra small tiers are appended while a steep drop remains
    const nDetected = lips.length;
    let prev = R.L[firstLip];
    let lastPoolEnd = firstLip;
    for (let k = 0; k < lips.length; k++) {
      const extra = k >= nDetected;
      const a = lips[k] + 1;
      const e = k + 1 < lips.length ? lips[k + 1] : Math.min(R.count - 1, a + (extra ? 18 : 26));
      let m = Infinity;
      for (let i = a; i <= e; i++) m = Math.min(m, b[i]);
      let level = Math.min(m - 1.2, prev - (extra ? 2.5 : 7.0));
      const poolW = extra ? 8.5 : k === nDetected - 1 ? 15 : 12.5 - k * 0.5;
      for (let i = a; i <= e; i++) {
        const u = (i - a) / Math.max(1, e - a);
        R.L[i] = level; R.kind[i] = 1;
        R.W[i] = poolW * (0.45 + 0.55 * Math.sin(Math.PI * u));
        R.depth[i] = 0.6 + 2.6 * Math.sin(Math.PI * Math.min(1, u * 1.4));
        R.wall[i] = 2.2; R.speed[i] = 0.25;
      }
      R.lips.push({ i: lips[k], top: prev, bottom: level });
      prev = level;
      lastPoolEnd = e;
      if (k === lips.length - 1 && lips.length < 6 && e + 30 < R.count) {
        const ahead = b[Math.min(R.count - 1, e + 20)] - 1.25;
        if (prev - ahead > 3.0) lips.push(e);
      }
    }
    // river down to the sea
    const poolEnd = lastPoolEnd;
    if (lips.length) R.lips[lips.length - 1].poolEnd = poolEnd;
    L = prev;
    let endI = R.count - 1;
    for (let i = poolEnd + 1; i < R.count; i++) {
      const target = Math.max(0.0, b[i] - 1.25);
      L = Math.min(L - 0.004, target);
      L = Math.max(L, 0.0);
      R.L[i] = L; R.kind[i] = 2;
      const toMouth = smoothstep(0, 60, i - poolEnd);
      R.W[i] = lerp(5.0, 6.5, toMouth) * (1 + 0.15 * this.n2.noise(i * 0.04, 7)) + smoothstep(2.5, 0, b[i]) * 6;
      R.depth[i] = 1.3;
      R.wall[i] = lerp(1.2, 0.45, smoothstep(0, 40, i - poolEnd));
      if (b[i] < -0.6 && endI === R.count - 1) endI = i;
    }
    R.end = endI;
    // smooth the river level (keep monotonic) → rapids instead of steps
    for (let pass = 0; pass < 6; pass++) {
      for (let i = poolEnd + 2; i < R.count - 1; i++) {
        R.L[i] = Math.min(R.L[i - 1], (R.L[i - 1] + R.L[i] + R.L[i + 1]) / 3);
      }
    }
    for (let i = poolEnd + 1; i < R.count; i++) {
      const slope = Math.max(0, R.L[i - 1] - R.L[Math.min(R.count - 1, i + 1)]) * 0.5;
      R.speed[i] = 0.7 + slope * 30;
    }
    // shallow brink just above each lip
    for (const lip of R.lips) {
      for (let k = 0; k < 4; k++) {
        const i = lip.i - k;
        if (i >= 0) R.depth[i] = Math.min(R.depth[i], 0.25 + k * 0.12);
        if (i >= 0) R.speed[i] = 2.2;
      }
    }
    this.river = R;
  }

  // ---------------------------------------------------------------------------
  buildHeights() {
    const N = this.N, half = WORLD.half, cell = WORLD.cell;
    const H = new Float32Array(N * N);
    const base = new Float32Array(N * N);
    for (let j = 0; j < N; j++) {
      const z = -half + j * cell;
      for (let i = 0; i < N; i++) {
        base[j * N + i] = this.baseHeight(-half + i * cell, z);
      }
    }

    // nearest river sample per vertex (stamped)
    const R = this.river;
    const nearD = new Float32Array(N * N).fill(1e9);
    const nearI = new Int32Array(N * N).fill(-1);
    const RAD = 60;
    for (let k = 0; k <= R.end; k++) {
      const ci = Math.round((R.x[k] + half) / cell), cj = Math.round((R.z[k] + half) / cell);
      const r = Math.ceil(RAD / cell);
      for (let j = Math.max(0, cj - r); j <= Math.min(N - 1, cj + r); j++) {
        const z = -half + j * cell;
        for (let i = Math.max(0, ci - r); i <= Math.min(N - 1, ci + r); i++) {
          const x = -half + i * cell;
          const dx = x - R.x[k], dz = z - R.z[k];
          const d2 = dx * dx + dz * dz;
          const idx = j * N + i;
          if (d2 < nearD[idx]) { nearD[idx] = d2; nearI[idx] = k; }
        }
      }
    }

    const wet = new Float32Array(N * N);
    for (let idx = 0; idx < N * N; idx++) {
      let h = base[idx];
      const k = nearI[idx];
      if (k >= 0) {
        const d = Math.sqrt(nearD[idx]);
        const i = idx % N, j = (idx / N) | 0;
        const jitter = 1 + 0.18 * this.n2.noise((-half + i * cell) * 0.08, (-half + j * cell) * 0.08);
        const W = R.W[k] * jitter;
        let prof;
        if (d < W) {
          const q = d / W;
          prof = R.L[k] - R.depth[k] * (1 - q * q);
        } else {
          prof = R.L[k] + (d - W) * R.wall[k] + 0.25 * this.n2.noise(i * 0.3, j * 0.3) * (d - W) * 0.2;
        }
        // waterfall lips never get filled; only carve
        h = Math.min(h, prof);
        wet[idx] = 1 - smoothstep(W, W + 3.5, d);
      }
      H[idx] = h;
    }

    // spray wetness around each fall
    this.falls = R.lips.map((lip) => {
      const i = lip.i;
      const tx = R.tx[i], tz = R.tz[i];
      const height = lip.top - lip.bottom;
      const v0 = 2.2;
      const T = Math.sqrt((2 * height) / 9.81);
      const throwD = v0 * T * 0.9 + 0.6;
      return {
        lipX: R.x[i], lipZ: R.z[i], top: lip.top, bottom: lip.bottom, height,
        tx, tz, width: R.W[i] * 1.6, throwD,
        impact: new THREE.Vector3(R.x[i] + tx * throwD, lip.bottom, R.z[i] + tz * throwD),
        index: i,
      };
    });

    this.H = H;
    this.wet = wet;
    this.nearI = nearI;
    this.nearD = nearD;
  }

  // bilinear terrain height
  heightAt(x, z) {
    const N = this.N, half = WORLD.half, cell = WORLD.cell;
    const fx = clamp((x + half) / cell, 0, N - 1.001);
    const fz = clamp((z + half) / cell, 0, N - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz);
    const u = fx - i, v = fz - j;
    const H = this.H;
    const a = H[j * N + i], b = H[j * N + i + 1], c = H[(j + 1) * N + i], d = H[(j + 1) * N + i + 1];
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  }

  normalAt(x, z, out = new THREE.Vector3()) {
    const e = 0.75;
    const hx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const hz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    return out.set(-hx, 2 * e, -hz).normalize();
  }

  riverInfo(x, z) {
    const N = this.N, half = WORLD.half, cell = WORLD.cell;
    const i = clamp(Math.round((x + half) / cell), 0, N - 1);
    const j = clamp(Math.round((z + half) / cell), 0, N - 1);
    const idx = j * N + i;
    const k = this.nearI[idx];
    if (k < 0) return null;
    return { k, d: Math.sqrt(this.nearD[idx]), W: this.river.W[k], L: this.river.L[k], kind: this.river.kind[k] };
  }

  // water surface height at a point (river/pool or sea), or -Infinity if dry
  waterLevelAt(x, z) {
    const r = this.riverInfo(x, z);
    let lvl = -Infinity;
    if (r && r.d < r.W * 1.25 + 1.0 && r.k <= this.river.end) lvl = r.L;
    if (this.heightAt(x, z) < WORLD.sea + 0.05) lvl = Math.max(lvl, WORLD.sea);
    return lvl;
  }

  wetAt(x, z) {
    const N = this.N, half = WORLD.half, cell = WORLD.cell;
    const i = clamp(Math.round((x + half) / cell), 0, N - 1);
    const j = clamp(Math.round((z + half) / cell), 0, N - 1);
    return this.wet[j * N + i];
  }

  // -------------------------------------------------------------------------
  // Chunked terrain with 3 index LODs per chunk (shared vertex data) + skirts.
  createChunks(material, chunkCells = 64) {
    const N = this.N, half = WORLD.half, cell = WORLD.cell, H = this.H;
    // global normals
    const nor = new Float32Array(N * N * 3);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const idx = j * N + i;
        const hl = H[j * N + Math.max(0, i - 1)], hr = H[j * N + Math.min(N - 1, i + 1)];
        const hd = H[Math.max(0, j - 1) * N + i], hu = H[Math.min(N - 1, j + 1) * N + i];
        const nx = hl - hr, ny = 2 * cell, nz = hd - hu;
        const l = Math.hypot(nx, ny, nz);
        nor[idx * 3] = nx / l; nor[idx * 3 + 1] = ny / l; nor[idx * 3 + 2] = nz / l;
      }
    }
    const C = chunkCells;
    const group = new THREE.Group();
    this.chunks = [];
    for (let cj = 0; cj < WORLD.seg; cj += C) {
      for (let ci = 0; ci < WORLD.seg; ci += C) {
        const V = C + 1;
        const nGrid = V * V;
        const perim = [];
        for (let i = 0; i < C; i++) perim.push([i, 0]);
        for (let j = 0; j < C; j++) perim.push([C, j]);
        for (let i = C; i > 0; i--) perim.push([i, C]);
        for (let j = C; j > 0; j--) perim.push([0, j]);
        const total = nGrid + perim.length;
        const pos = new Float32Array(total * 3), nrm = new Float32Array(total * 3), wet = new Float32Array(total);
        const put = (k, gi, gj, drop) => {
          const g = (cj + gj) * N + (ci + gi);
          pos[k * 3] = -half + (ci + gi) * cell;
          pos[k * 3 + 1] = H[g] - drop;
          pos[k * 3 + 2] = -half + (cj + gj) * cell;
          nrm[k * 3] = nor[g * 3]; nrm[k * 3 + 1] = nor[g * 3 + 1]; nrm[k * 3 + 2] = nor[g * 3 + 2];
          wet[k] = this.wet[g];
        };
        for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) put(j * V + i, i, j, 0);
        perim.forEach(([i, j], k) => put(nGrid + k, i, j, 4));
        const aPos = new THREE.BufferAttribute(pos, 3), aNrm = new THREE.BufferAttribute(nrm, 3), aWet = new THREE.BufferAttribute(wet, 1);
        const lods = [];
        for (const step of [1, 2, 4]) {
          const idx = [];
          const gh = (i, j) => H[(cj + j) * N + (ci + i)];
          for (let j = 0; j < C; j += step) {
            for (let i = 0; i < C; i += step) {
              const a = j * V + i, b = a + step, c = a + step * V, d = c + step;
              if (Math.abs(gh(i, j) - gh(i + step, j + step)) < Math.abs(gh(i + step, j) - gh(i, j + step))) {
                idx.push(a, c, d, a, d, b);
              } else {
                idx.push(a, c, b, b, c, d);
              }
            }
          }
          // skirts along the perimeter
          const P = perim.length;
          for (let k = 0; k < P; k += step) {
            const k2 = (k + step) % P;
            const [i0, j0] = perim[k], [i1, j1] = perim[k2];
            const t0 = j0 * V + i0, t1 = j1 * V + i1, s0 = nGrid + k, s1 = nGrid + k2;
            idx.push(t0, s0, t1, t1, s0, s1, t0, t1, s0, t1, s1, s0);
          }
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', aPos);
          g.setAttribute('normal', aNrm);
          g.setAttribute('aWet', aWet);
          g.setIndex(idx);
          g.computeBoundingBox();
          g.computeBoundingSphere();
          const m = new THREE.Mesh(g, material);
          m.receiveShadow = true;
          m.castShadow = true;
          m.visible = step === 1;
          group.add(m);
          lods.push(m);
        }
        const bb = lods[0].geometry.boundingBox;
        this.chunks.push({ lods, minX: bb.min.x, maxX: bb.max.x, minZ: bb.min.z, maxZ: bb.max.z, cur: 0 });
      }
    }
    return group;
  }

  updateChunks(camera) {
    const cx = camera.position.x, cz = camera.position.z;
    for (const c of this.chunks) {
      const dx = Math.max(c.minX - cx, 0, cx - c.maxX);
      const dz = Math.max(c.minZ - cz, 0, cz - c.maxZ);
      const d = Math.hypot(dx, dz);
      const l = d < 110 ? 0 : d < 260 ? 1 : 2;
      if (l !== c.cur) {
        c.lods[c.cur].visible = false;
        c.lods[l].visible = true;
        c.cur = l;
      }
    }
  }

  // Half-float heightmap texture covering the terrain square (for water shaders)
  createHeightTexture() {
    const N = this.N;
    const data = new Uint16Array(N * N);
    for (let i = 0; i < N * N; i++) data[i] = THREE.DataUtils.toHalfFloat(this.H[i]);
    const tex = new THREE.DataTexture(data, N, N, THREE.RedFormat, THREE.HalfFloatType);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  }
}
