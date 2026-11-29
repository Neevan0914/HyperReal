// Procedural texture synthesis: PBR ground sets, bark, foliage cards, water detail.
// Everything is generated at load time – no external image assets.
import * as THREE from 'three';
import { TileNoise, mulberry32, smoothstep, clamp, lerp } from './noise.js';

const tn = new TileNoise(4242);

function makeDataTexture(data, w, h, { srgb = false, repeat = true, aniso = 8 } = {}) {
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = aniso;
  tex.needsUpdate = true;
  return tex;
}

// Normal map from a tileable height field (Float32Array, w*h). Roughness packed in alpha.
function normalsFromHeight(height, w, h, strength, rough) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const xl = (x - 1 + w) % w, xr = (x + 1) % w, yu = (y - 1 + h) % h, yd = (y + 1) % h;
      const dx = (height[y * w + xr] - height[y * w + xl]) * strength;
      const dy = (height[yd * w + x] - height[yu * w + x]) * strength;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * w + x) * 4;
      out[i] = ((-dx / l) * 0.5 + 0.5) * 255;
      out[i + 1] = ((-dy / l) * 0.5 + 0.5) * 255;
      out[i + 2] = ((1 / l) * 0.5 + 0.5) * 255;
      out[i + 3] = clamp(rough ? rough[y * w + x] : 0.8, 0, 1) * 255;
    }
  }
  return out;
}

const toByte = (v) => clamp(Math.round(Math.pow(clamp(v, 0, 1), 1 / 2.2) * 255), 0, 255);

function buildSet(size, fn, strength) {
  const alb = new Uint8Array(size * size * 4);
  const hgt = new Float32Array(size * size);
  const rgh = new Float32Array(size * size);
  const c = [0, 0, 0];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const r = fn(u, v, c);
      const i = y * size + x;
      alb[i * 4] = toByte(c[0]); alb[i * 4 + 1] = toByte(c[1]); alb[i * 4 + 2] = toByte(c[2]);
      alb[i * 4 + 3] = clamp(r.h, 0, 1) * 255;
      hgt[i] = r.h; rgh[i] = r.r;
    }
  }
  return {
    albedo: makeDataTexture(alb, size, size, { srgb: true }),
    normal: makeDataTexture(normalsFromHeight(hgt, size, size, strength, rgh), size, size),
  };
}

// ---------------------------------------------------------------- ground sets
export function groundTextures(size = 512) {
  const grass = buildSet(size, (u, v, c) => {
    const low = tn.fbm(u, v, 4, 4);
    const mid = tn.fbm(u, v, 16, 3);
    const hi = tn.fbm(u, v, 64, 2);
    const blades = tn.noise(u * 128, v * 128, 128) * 0.5 + tn.noise(u * 256, v * 64, 256) * 0.5;
    const dry = smoothstep(0.15, 0.55, low + mid * 0.3);
    let r = lerp(0.07, 0.2, dry), g = lerp(0.12, 0.18, dry), b = lerp(0.025, 0.04, dry);
    const k = 0.75 + 0.35 * blades + 0.15 * hi;
    const soil = smoothstep(0.35, 0.6, -mid + hi * 0.4);
    c[0] = lerp(r * k, 0.12, soil); c[1] = lerp(g * k, 0.085, soil); c[2] = lerp(b * k, 0.05, soil);
    return { h: 0.5 + 0.35 * blades + 0.15 * hi - soil * 0.3, r: 0.9 };
  }, 2.2);

  const litter = buildSet(size, (u, v, c) => {
    const [f1, f2] = tn.cells(u, v, 22, 3);
    const [g1, g2] = tn.cells(u + 0.31, v + 0.17, 37, 9);
    const n = tn.fbm(u, v, 8, 4);
    const fine = tn.fbm(u, v, 96, 2);
    const leaf = smoothstep(0.08, 0.0, f2 - f1 - 0.05) ;
    const hue = tn.noise(Math.floor(u * 22) + 0.5, Math.floor(v * 22) + 0.5, 22);
    let r = 0.075 + 0.03 * n, g = 0.06 + 0.025 * n, b = 0.035;
    const lr = lerp(0.16, 0.24, hue * 0.5 + 0.5), lg = lerp(0.11, 0.15, hue), lb = 0.05;
    const cell2 = 1 - smoothstep(0.0, 0.35, g1);
    const needles = Math.pow(Math.abs(tn.noise(u * 140 + n * 3, v * 22, 140)), 0.4);
    const moss = smoothstep(0.25, 0.55, tn.fbm(u + 0.5, v, 6, 3));
    r = lerp(r, lr, (1 - leaf) * cell2 * 0.8); g = lerp(g, lg, (1 - leaf) * cell2 * 0.8); b = lerp(b, lb, cell2 * 0.5);
    r *= 0.75 + 0.35 * needles; g *= 0.75 + 0.35 * needles;
    r = lerp(r, 0.05, moss * 0.75); g = lerp(g, 0.1, moss * 0.75); b = lerp(b, 0.025, moss * 0.75);
    c[0] = r * (0.85 + fine * 0.3); c[1] = g * (0.85 + fine * 0.3); c[2] = b;
    return { h: 0.45 + cell2 * 0.25 + 0.2 * needles + fine * 0.1, r: 0.88 };
  }, 3.0);

  const rock = buildSet(size, (u, v, c) => {
    const n = tn.fbm(u, v, 4, 5);
    const n2 = tn.fbm(u + 0.37, v + 0.11, 12, 4);
    const [f1, f2] = tn.cells(u + n * 0.09 + n2 * 0.04, v + n * 0.11, 7, 21);
    const crack = smoothstep(0.045, 0.0, f2 - f1) * smoothstep(-0.3, 0.3, n2 + 0.15);
    const [h1, h2] = tn.cells(u, v, 19, 5);
    const crack2 = smoothstep(0.03, 0.0, h2 - h1) * 0.45 * smoothstep(0.0, 0.4, n);
    const strata = 0.5 + 0.5 * Math.sin((v + n * 0.08) * Math.PI * 2 * 9);
    let base = 0.06 + 0.04 * n + 0.02 * n2 + 0.015 * strata;
    let r = base * 1.12, g = base * 1.02, b = base * 0.84;
    const lichen = smoothstep(0.3, 0.5, tn.fbm(u + 0.9, v + 0.2, 10, 3));
    const lich2 = smoothstep(0.42, 0.6, tn.fbm(u + 0.1, v + 0.7, 24, 3));
    r = lerp(r, 0.14, lichen * 0.4); g = lerp(g, 0.15, lichen * 0.4); b = lerp(b, 0.09, lichen * 0.4);
    r = lerp(r, 0.18, lich2 * 0.35); g = lerp(g, 0.17, lich2 * 0.35); b = lerp(b, 0.11, lich2 * 0.35);
    const dark = 1 - 0.75 * Math.max(crack, crack2);
    c[0] = r * dark; c[1] = g * dark; c[2] = b * dark;
    const hh = 0.55 + 0.25 * n + 0.15 * n2 - 0.45 * crack - 0.2 * crack2 + 0.04 * strata;
    return { h: hh, r: 0.62 + 0.25 * (1 - lichen) * n2 + 0.15 * lichen };
  }, 4.0);

  const sand = buildSet(size, (u, v, c) => {
    const n = tn.fbm(u, v, 4, 4);
    const grain = tn.noise(u * 256, v * 256, 256);
    const grain2 = tn.noise(u * 128 + 0.5, v * 128, 128);
    const rip = Math.sin((v + 0.05 * n + 0.012 * tn.noise(u * 16, v * 16, 16)) * Math.PI * 2 * 18);
    const ripple = rip * 0.5 + 0.5;
    const shell = smoothstep(0.7, 0.85, tn.fbm(u + 0.4, v, 32, 2) + grain * 0.2);
    let k = 0.9 + 0.1 * grain + 0.06 * grain2 + 0.05 * n - 0.06 * (1 - ripple);
    c[0] = lerp(0.44 * k, 0.6, shell * 0.5); c[1] = lerp(0.37 * k, 0.55, shell * 0.5); c[2] = lerp(0.26 * k, 0.46, shell * 0.5);
    return { h: 0.5 + 0.25 * ripple + 0.1 * grain + 0.1 * n, r: 0.95 };
  }, 1.6);

  return { grass, litter, rock, sand };
}

// ---------------------------------------------------------------- bark
export function barkTexture({ seed = 1, base = [0.24, 0.17, 0.13], fissure = 6, plates = false, w = 256, h = 512, lichen = 0.3 }) {
  const n0 = new TileNoise(seed);
  const alb = new Uint8Array(w * h * 4);
  const hgt = new Float32Array(w * h);
  const rgh = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w, v = y / h;
      const warp = n0.fbm(u, v, 4, 3) * 0.12;
      const f = n0.noise((u + warp) * fissure, v * 2, fissure);
      let ridges = 1 - Math.pow(Math.abs(f), 0.6);
      let hh = ridges * 0.6 + 0.4 * n0.fbm(u, v * 2, 8, 4);
      if (plates) {
        const [a, b2] = n0.cells(u, v * 0.5, 6, seed);
        hh = hh * 0.5 + smoothstep(0.0, 0.12, b2 - a) * 0.5;
      }
      const fine = n0.fbm(u, v, 32, 2);
      const li = smoothstep(0.35, 0.6, n0.fbm(u + 0.3, v + 0.6, 6, 3)) * lichen;
      let k = 0.45 + 0.75 * hh + 0.15 * fine;
      let r = base[0] * k, g = base[1] * k, b = base[2] * k;
      r = lerp(r, 0.2, li); g = lerp(g, 0.22, li); b = lerp(b, 0.16, li);
      const i = y * w + x;
      alb[i * 4] = toByte(r); alb[i * 4 + 1] = toByte(g); alb[i * 4 + 2] = toByte(b); alb[i * 4 + 3] = 255;
      hgt[i] = hh + fine * 0.1;
      rgh[i] = 0.85 + 0.1 * (1 - hh);
    }
  }
  return {
    albedo: makeDataTexture(alb, w, h, { srgb: true }),
    normal: makeDataTexture(normalsFromHeight(hgt, w, h, 5.0, rgh), w, h),
  };
}

// ---------------------------------------------------------------- foliage cards
function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// Convert a canvas with alpha into a DataTexture whose transparent texels carry
// the average foliage colour (prevents dark fringes in mips).
function foliageFromCanvas(cv) {
  const ctx = cv.getContext('2d');
  const img = ctx.getImageData(0, 0, cv.width, cv.height);
  const d = img.data;
  let sr = 0, sg = 0, sb = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 200) { sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; n++; }
  }
  sr /= n || 1; sg /= n || 1; sb /= n || 1;
  const out = new Uint8Array(d.length);
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    out[i] = lerp(sr, d[i], a); out[i + 1] = lerp(sg, d[i + 1], a); out[i + 2] = lerp(sb, d[i + 2], a);
    out[i + 3] = d[i + 3];
  }
  // flip Y so canvas top = uv.y 1
  const w = cv.width, h = cv.height, flipped = new Uint8Array(out.length);
  for (let y = 0; y < h; y++) flipped.set(out.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
  const tex = makeDataTexture(flipped, w, h, { srgb: true, repeat: false, aniso: 4 });
  return tex;
}

const hsl = (h, s, l, a = 1) => `hsla(${h},${s}%,${l}%,${a})`;

export function needleBranchTexture(seed = 3) {
  const rnd = mulberry32(seed);
  const W = 256, H = 512;
  const cv = canvas(W, H), ctx = cv.getContext('2d');
  ctx.lineCap = 'round';
  // main twig from bottom (base, near trunk) to top (tip)
  const twig = (x0, y0, x1, y1, width, depth) => {
    ctx.strokeStyle = hsl(25, 30, 18);
    ctx.lineWidth = width;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    const len = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.floor(len / 2.2);
    const ang = Math.atan2(y1 - y0, x1 - x0);
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const px = lerp(x0, x1, t), py = lerp(y0, y1, t);
      const taper = Math.sin(Math.PI * Math.min(1, t * 1.1 + 0.05));
      const nl = (9 + rnd() * 6) * (0.45 + 0.55 * taper) * (depth ? 0.75 : 1);
      for (const side of [-1, 1]) {
        const a = ang + side * (0.9 + rnd() * 0.5) + (rnd() - 0.5) * 0.3;
        const tip = t > 0.8 ? 12 : 0;
        ctx.strokeStyle = hsl(98 + rnd() * 26 - tip, 28 + rnd() * 18, 13 + rnd() * 13 + tip * 1.2 + t * 6);
        ctx.lineWidth = 1.3 + rnd() * 0.8;
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + Math.cos(a) * nl, py + Math.sin(a) * nl); ctx.stroke();
      }
    }
  };
  twig(W / 2, H - 4, W / 2 + (rnd() - 0.5) * 10, 10, 4, 0);
  const subs = 9;
  for (let k = 0; k < subs; k++) {
    const t = 0.12 + (k / subs) * 0.78;
    const y = lerp(H - 4, 10, t);
    const side = k % 2 ? 1 : -1;
    const len = (W * 0.45) * (1 - t * 0.6) * (0.75 + rnd() * 0.3);
    twig(W / 2, y, W / 2 + side * len, y - len * (0.45 + rnd() * 0.3), 2, 1);
  }
  return foliageFromCanvas(cv);
}

export function leafClusterTexture(seed = 5, { hue = 95, sat = 45, light = 26, count = 90, size = 1 } = {}) {
  const rnd = mulberry32(seed);
  const S = 512;
  const cv = canvas(S, S), ctx = cv.getContext('2d');
  // twigs
  ctx.strokeStyle = hsl(25, 25, 20); ctx.lineCap = 'round';
  for (let k = 0; k < 7; k++) {
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(S / 2, S - 10);
    const a = -Math.PI / 2 + (rnd() - 0.5) * 2.2;
    ctx.quadraticCurveTo(S / 2 + Math.cos(a) * 90, S - 10 + Math.sin(a) * 120, S / 2 + Math.cos(a) * 200, S / 2 + Math.sin(a) * 200 + 40);
    ctx.stroke();
  }
  const leaves = [];
  for (let k = 0; k < count; k++) {
    const r = Math.sqrt(rnd()) * S * 0.4;
    const a = rnd() * Math.PI * 2;
    leaves.push({ x: S / 2 + Math.cos(a) * r, y: S / 2 + Math.sin(a) * r * 0.9 - 10, r, a: rnd() * Math.PI * 2, s: (26 + rnd() * 22) * size });
  }
  leaves.sort((p, q) => q.r - p.r); // inner leaves on top
  for (const L of leaves) {
    ctx.save();
    ctx.translate(L.x, L.y); ctx.rotate(L.a);
    const len = L.s, wid = L.s * (0.42 + rnd() * 0.12);
    const shade = 1 - L.r / (S * 0.5) * 0.35;
    const lt = (light + rnd() * 14) * shade;
    const grad = ctx.createLinearGradient(-wid, 0, wid, 0);
    const hh = hue + (rnd() - 0.5) * 22;
    grad.addColorStop(0, hsl(hh, sat, lt * 0.8));
    grad.addColorStop(0.5, hsl(hh, sat + 5, lt * 1.15));
    grad.addColorStop(1, hsl(hh, sat, lt * 0.75));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, -len);
    ctx.bezierCurveTo(wid, -len * 0.55, wid * 0.9, len * 0.5, 0, len * 0.55);
    ctx.bezierCurveTo(-wid * 0.9, len * 0.5, -wid, -len * 0.55, 0, -len);
    ctx.fill();
    ctx.strokeStyle = hsl(hh, sat - 10, lt * 0.6, 0.7); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(0, -len * 0.9); ctx.lineTo(0, len * 0.75); ctx.stroke();
    ctx.restore();
  }
  return foliageFromCanvas(cv);
}

export function pineTuftTexture(seed = 9) {
  const rnd = mulberry32(seed);
  const S = 256;
  const cv = canvas(S, S), ctx = cv.getContext('2d');
  ctx.lineCap = 'round';
  for (let c = 0; c < 9; c++) {
    const cx = S / 2 + (rnd() - 0.5) * S * 0.45, cy = S / 2 + (rnd() - 0.5) * S * 0.45;
    for (let k = 0; k < 70; k++) {
      const a = rnd() * Math.PI * 2;
      const l = 25 + rnd() * 40;
      ctx.strokeStyle = hsl(100 + rnd() * 25, 35, 16 + rnd() * 16);
      ctx.lineWidth = 1.2 + rnd();
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * l, cy + Math.sin(a) * l * 0.8); ctx.stroke();
    }
  }
  return foliageFromCanvas(cv);
}

export function fernTexture(seed = 11) {
  const rnd = mulberry32(seed);
  const W = 128, H = 512;
  const cv = canvas(W, H), ctx = cv.getContext('2d');
  ctx.lineCap = 'round';
  ctx.strokeStyle = hsl(85, 40, 22); ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(W / 2, H); ctx.lineTo(W / 2, 4); ctx.stroke();
  const pinnae = 30;
  for (let k = 0; k < pinnae; k++) {
    const t = 0.06 + (k / pinnae) * 0.92;
    const y = lerp(H - 10, 6, t);
    const len = (W * 0.48) * Math.sin(Math.PI * Math.min(1, 0.2 + t * 0.95)) * (0.9 + rnd() * 0.15);
    for (const side of [-1, 1]) {
      const lobes = Math.max(3, Math.floor(len / 5));
      for (let l = 0; l < lobes; l++) {
        const q = l / lobes;
        const px = W / 2 + side * len * q, py = y - len * 0.35 * q;
        const r = 4.2 * (1 - q * 0.6);
        ctx.fillStyle = hsl(88 + rnd() * 18, 45 + rnd() * 10, 20 + rnd() * 10 + t * 6);
        ctx.beginPath(); ctx.ellipse(px, py, r * 1.1, r * 0.8, side * 0.5, 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = hsl(85, 40, 20); ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(W / 2, y); ctx.lineTo(W / 2 + side * len, y - len * 0.35); ctx.stroke();
    }
  }
  return foliageFromCanvas(cv);
}

export function grassClumpTexture(seed = 13) {
  const rnd = mulberry32(seed);
  const S = 256;
  const cv = canvas(S, S), ctx = cv.getContext('2d');
  for (let k = 0; k < 90; k++) {
    const x0 = S * (0.08 + rnd() * 0.84);
    const h = S * (0.45 + rnd() * 0.53);
    const lean = (rnd() - 0.5) * S * 0.35;
    const w = 1.6 + rnd() * 2.4;
    const dry = rnd() < 0.18;
    ctx.fillStyle = dry ? hsl(48 + rnd() * 10, 30, 34 + rnd() * 10) : hsl(72 + rnd() * 26, 30 + rnd() * 14, 22 + rnd() * 16);
    ctx.beginPath();
    ctx.moveTo(x0 - w, S);
    ctx.quadraticCurveTo(x0 - w * 0.5 + lean * 0.3, S - h * 0.5, x0 + lean, S - h);
    ctx.quadraticCurveTo(x0 + w * 0.5 + lean * 0.3, S - h * 0.5, x0 + w, S);
    ctx.fill();
  }
  return foliageFromCanvas(cv);
}

// ---------------------------------------------------------------- water / fx
export function waterNormalTexture(size = 512) {
  const n = new TileNoise(777);
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      let s = 0;
      s += 0.5 * Math.sin((u * 3 + v * 2 + n.fbm(u, v, 2, 3) * 0.6) * Math.PI * 2);
      s += 0.6 * n.fbm(u, v, 8, 4);
      s += 0.25 * n.fbm(u + 0.5, v, 24, 3);
      s = 1 - Math.abs(s) * 0.7; // slightly peaked crests
      h[y * size + x] = s;
    }
  }
  return makeDataTexture(normalsFromHeight(h, size, size, 6.0), size, size, { aniso: 8 });
}

// R: low fbm, G: high fbm, B: cellular, A: fine noise — all tileable
export function fxNoiseTexture(size = 256) {
  const n = new TileNoise(99);
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const i = (y * size + x) * 4;
      d[i] = clamp(n.fbm(u, v, 4, 5) * 0.5 + 0.5, 0, 1) * 255;
      d[i + 1] = clamp(n.fbm(u, v, 16, 4) * 0.5 + 0.5, 0, 1) * 255;
      const [f1, f2] = n.cells(u, v, 12, 4);
      d[i + 2] = clamp(f1 * 1.2, 0, 1) * 255;
      d[i + 3] = clamp(n.fbm(u, v, 64, 2) * 0.5 + 0.5, 0, 1) * 255;
    }
  }
  return makeDataTexture(d, size, size, { aniso: 4 });
}

// soft round sprite for particles (R = density)
export function softSpriteTexture(size = 128) {
  const n = new TileNoise(5);
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const dx = u - 0.5, dy = v - 0.5;
      const r = Math.sqrt(dx * dx + dy * dy) * 2;
      const fall = Math.pow(clamp(1 - r, 0, 1), 1.6);
      const puff = 0.65 + 0.35 * (n.fbm(u, v, 4, 4) * 0.5 + 0.5);
      const i = (y * size + x) * 4;
      const val = clamp(fall * puff, 0, 1) * 255;
      d[i] = d[i + 1] = d[i + 2] = d[i + 3] = val;
    }
  }
  return makeDataTexture(d, size, size, { repeat: false, aniso: 1 });
}
