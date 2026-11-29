// Procedural spatial soundscape (no audio files): everything is synthesised
// from noise buffers and oscillators and spatialised with HRTF panners.
import * as THREE from 'three';
import { swellPhase } from './world/ocean.js';
import { mulberry32, clamp, smoothstep } from './core/noise.js';

function noiseBuffer(ctx, type, seconds, seed) {
  const rnd = mulberry32(seed);
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
  for (let i = 0; i < len; i++) {
    const w = rnd() * 2 - 1;
    if (type === 'white') d[i] = w * 0.5;
    else if (type === 'pink') {
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    } else {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    }
  }
  // crossfade the loop seam
  const fade = Math.floor(ctx.sampleRate * 0.05);
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    d[len - fade + i] = d[len - fade + i] * (1 - t) + d[i] * t;
  }
  return buf;
}

export class Soundscape {
  constructor(camera, scene, world, veg) {
    this.camera = camera;
    this.scene = scene;
    this.world = world;
    this.veg = veg;
    this.listener = new THREE.AudioListener();
    camera.add(this.listener);
    this.started = false;
    this.rnd = mulberry32(31337);
    this.birdTimer = 3;
    this.t = 0;
  }

  start() {
    if (this.started) { this.listener.context.resume(); return; }
    this.started = true;
    const ctx = this.ctx = this.listener.context;
    ctx.resume();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.3;
    this.listener.setFilter(comp);
    this.listener.setMasterVolume(0);
    this.listener.gain.gain.setTargetAtTime(0.9, ctx.currentTime + 0.2, 1.5);

    this.buf = {
      white: noiseBuffer(ctx, 'white', 4, 1), pink: noiseBuffer(ctx, 'pink', 6, 2),
      brown: noiseBuffer(ctx, 'brown', 7, 3), pink2: noiseBuffer(ctx, 'pink', 5.3, 4),
      white2: noiseBuffer(ctx, 'white', 3.7, 5), brown2: noiseBuffer(ctx, 'brown', 5.9, 6),
    };
    this.buildSurf();
    this.buildFalls();
    this.buildRiver();
    this.buildLeaves();
    this.buildWind();
    this.birdPool = [];
    for (let i = 0; i < 3; i++) {
      const p = this.positional(2, 1.2, 'HRTF');
      const g = ctx.createGain(); g.gain.value = 1;
      p.setNodeSource(g);
      this.birdPool.push({ p, input: g, busyUntil: 0 });
    }
  }

  src(name) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.buf[name];
    s.loop = true;
    s.start(0, this.rnd() * s.buffer.duration);
    return s;
  }

  positional(ref, rolloff, model = 'HRTF') {
    const p = new THREE.PositionalAudio(this.listener);
    p.setRefDistance(ref);
    p.setRolloffFactor(rolloff);
    p.setDistanceModel('inverse');
    p.setMaxDistance(2000);
    p.panner.panningModel = model;
    this.scene.add(p);
    return p;
  }

  lfoInto(param, rate, depth) {
    const o = this.ctx.createOscillator();
    o.frequency.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = depth;
    o.connect(g); g.connect(param);
    o.start();
  }

  buildSurf() {
    const ctx = this.ctx;
    this.surf = [];
    for (let i = 0; i < 8; i++) {
      const x = -230 + i * 66 + (this.rnd() - 0.5) * 20;
      const z = this.world.coastZ(x) + 4;
      const p = this.positional(16, 1.0);
      p.position.set(x, 0.8, z);
      const mix = ctx.createGain();
      // body of the breaking wave
      const rumble = this.src(i % 2 ? 'brown' : 'brown2');
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 500; lp.Q.value = 0.5;
      const rg = ctx.createGain(); rg.gain.value = 0.2;
      rumble.connect(lp); lp.connect(rg); rg.connect(mix);
      // foam wash / hiss
      const hiss = this.src(i % 2 ? 'pink' : 'pink2');
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2200; bp.Q.value = 0.4;
      const hg = ctx.createGain(); hg.gain.value = 0.05;
      hiss.connect(bp); bp.connect(hg); hg.connect(mix);
      mix.gain.value = 1.4;
      p.setNodeSource(mix);
      this.surf.push({ x, z, p, rg, hg, lp, bp, lastCrest: -10, prevS: 0, jitter: this.rnd() * 0.6 });
    }
    // open-ocean bed far out
    const far = this.positional(90, 1.0);
    far.position.set(0, 2, 230);
    const s = this.src('brown');
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 280;
    const g = ctx.createGain(); g.gain.value = 0.8;
    s.connect(lp); lp.connect(g);
    this.lfoInto(g.gain, 0.07, 0.25);
    far.setNodeSource(g);
  }

  buildFalls() {
    const ctx = this.ctx;
    for (const f of this.world.falls) {
      const p = this.positional(5 + f.height * 0.55, 1.1);
      p.position.set(f.lipX + f.tx * f.throwD * 0.5, (f.top + f.bottom) * 0.5, f.lipZ + f.tz * f.throwD * 0.5);
      const a = this.src('pink');
      const b = this.src('white2');
      const shelf = ctx.createBiquadFilter(); shelf.type = 'lowshelf'; shelf.frequency.value = 220; shelf.gain.value = 7;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5200;
      const bw = ctx.createGain(); bw.gain.value = 0.25;
      const g = ctx.createGain(); g.gain.value = 0.55 * Math.min(1.6, f.height / 9);
      a.connect(shelf); b.connect(bw); bw.connect(shelf); shelf.connect(lp); lp.connect(g);
      this.lfoInto(g.gain, 0.21 + this.rnd() * 0.2, 0.06);
      p.setNodeSource(g);
      // splash / plunge rumble at the pool
      const p2 = this.positional(4 + f.height * 0.3, 1.2);
      p2.position.copy(f.impact);
      const c = this.src('brown2');
      const lp2 = ctx.createBiquadFilter(); lp2.type = 'lowpass'; lp2.frequency.value = 700;
      const g2 = ctx.createGain(); g2.gain.value = 0.7 * Math.min(1.5, f.height / 9);
      c.connect(lp2); lp2.connect(g2);
      p2.setNodeSource(g2);
    }
  }

  buildRiver() {
    const ctx = this.ctx;
    const R = this.world.river;
    let last = -100;
    for (let i = 0; i <= R.end; i++) {
      if (R.kind[i] !== 2 || i - last < 34) continue;
      if (R.L[i] < 0.3) break;
      last = i;
      const p = this.positional(3.5, 1.3);
      p.position.set(R.x[i], R.L[i] + 0.3, R.z[i]);
      const s = this.src(i % 2 ? 'white' : 'white2');
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900 + this.rnd() * 900; bp.Q.value = 0.7;
      const g = ctx.createGain();
      g.gain.value = clamp(0.12 + (R.speed[i] - 0.7) * 0.25, 0.08, 0.5);
      s.connect(bp); bp.connect(g);
      // babbling: several detuned LFOs on the gain and filter
      this.lfoInto(g.gain, 3.1 + this.rnd() * 2, g.gain.value * 0.35);
      this.lfoInto(g.gain, 7.3 + this.rnd() * 3, g.gain.value * 0.2);
      this.lfoInto(bp.frequency, 1.7 + this.rnd(), 300);
      p.setNodeSource(g);
    }
  }

  buildLeaves() {
    const ctx = this.ctx;
    this.leaves = [];
    for (let i = 0; i < 6; i++) {
      const p = this.positional(4, 1.0, 'equalpower');
      const s = this.src(i % 2 ? 'white' : 'white2');
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1600;
      const bp = ctx.createBiquadFilter(); bp.type = 'peaking'; bp.frequency.value = 5200; bp.gain.value = 6; bp.Q.value = 0.8;
      const am = ctx.createGain(); am.gain.value = 0.5;
      // flutter: brown noise modulating the amplitude
      const mod = this.src('brown');
      const mlp = ctx.createBiquadFilter(); mlp.type = 'lowpass'; mlp.frequency.value = 14;
      const md = ctx.createGain(); md.gain.value = 0.9;
      mod.connect(mlp); mlp.connect(md); md.connect(am.gain);
      const g = ctx.createGain(); g.gain.value = 0;
      s.connect(hp); hp.connect(bp); bp.connect(am); am.connect(g);
      p.setNodeSource(g);
      this.leaves.push({ p, g, a: (i / 6) * Math.PI * 2 });
    }
  }

  buildWind() {
    const ctx = this.ctx;
    const s = this.src('brown2');
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 380;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 600; bp.Q.value = 2.5;
    const g = ctx.createGain(); g.gain.value = 0;
    s.connect(lp); lp.connect(g);
    const s2 = this.src('pink2'); const g2 = ctx.createGain(); g2.gain.value = 0.02;
    s2.connect(bp); bp.connect(g2); g2.connect(g);
    g.connect(this.listener.getInput());
    this.wind = { g, bp };
  }

  // -------------------------------------------------------------- one-shots
  chirp(day, nearCoast) {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const slot = this.birdPool.find((b) => b.busyUntil < now);
    if (!slot) return;
    const cam = this.camera.position;
    const a = this.rnd() * Math.PI * 2, r = 12 + this.rnd() * 28;
    slot.p.position.set(cam.x + Math.cos(a) * r, cam.y + 6 + this.rnd() * 10, cam.z + Math.sin(a) * r);
    const out = slot.input;
    const kind = !day ? 'cricket' : nearCoast && this.rnd() < 0.45 ? 'gull' : this.rnd() < 0.5 ? 'warbler' : 'thrush';
    let t = now + 0.05;
    const note = (f0, f1, dur, vol, type = 'sine', harm = 0) => {
      const o = ctx.createOscillator(); o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f1, t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t + Math.min(0.015, dur * 0.3));
      g.gain.setTargetAtTime(0, t + dur * 0.6, dur * 0.2);
      o.connect(g);
      if (type !== 'sine') {
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = (f0 + f1) * 0.6; bp.Q.value = 3;
        g.connect(bp); bp.connect(out);
      } else g.connect(out);
      o.start(t); o.stop(t + dur + 0.3);
      if (harm) {
        const o2 = ctx.createOscillator(); o2.frequency.setValueAtTime(f0 * 2, t); o2.frequency.exponentialRampToValueAtTime(f1 * 2, t + dur);
        const g2 = ctx.createGain(); g2.gain.value = 0;
        g2.gain.setValueAtTime(0, t); g2.gain.linearRampToValueAtTime(vol * harm, t + 0.02); g2.gain.setTargetAtTime(0, t + dur * 0.6, dur * 0.2);
        o2.connect(g2); g2.connect(out); o2.start(t); o2.stop(t + dur + 0.3);
      }
    };
    const R = () => this.rnd();
    if (kind === 'warbler') {
      const base = 3200 + R() * 1800;
      const n = 6 + Math.floor(R() * 8);
      for (let i = 0; i < n; i++) { note(base * (1 + R() * 0.3), base * (0.7 + R() * 0.6), 0.05 + R() * 0.03, 0.05); t += 0.07 + R() * 0.03; }
    } else if (kind === 'thrush') {
      const n = 3 + Math.floor(R() * 4);
      for (let i = 0; i < n; i++) { const f = 1700 + R() * 1600; note(f, f * (0.9 + R() * 0.25), 0.16 + R() * 0.2, 0.05, 'sine', 0.25); t += 0.22 + R() * 0.18; }
    } else if (kind === 'gull') {
      const n = 2 + Math.floor(R() * 3);
      for (let i = 0; i < n; i++) { note(1500 + R() * 200, 900, 0.32 + R() * 0.1, 0.035, 'sawtooth'); t += 0.42 + R() * 0.1; }
      slot.p.position.y += 15;
    } else {
      const f = 4300 + R() * 600;
      for (let k = 0; k < 3; k++) { for (let i = 0; i < 4; i++) { note(f, f, 0.018, 0.02); t += 0.03; } t += 0.25; }
    }
    slot.busyUntil = t + 0.5;
  }

  step(surface, intensity) {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = this.buf.white;
    const f = ctx.createBiquadFilter();
    const g = ctx.createGain();
    let dur = 0.12, vol = 0.12, freq = 2000, q = 0.8, type = 'bandpass';
    switch (surface.type) {
      case 'grass': freq = 2600; dur = 0.13; vol = 0.08; break;
      case 'litter': freq = 1700; dur = 0.16; vol = 0.11; q = 1.2; break;
      case 'sand': type = 'lowpass'; freq = 1300; dur = 0.2; vol = 0.12; break;
      case 'rock': freq = 900; dur = 0.06; vol = 0.14; q = 1.6; break;
      case 'water': freq = 1500; dur = 0.32; vol = 0.16; q = 0.9; break;
    }
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    if (surface.type === 'water') f.frequency.setTargetAtTime(600, t, 0.1);
    vol *= intensity;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.008);
    g.gain.setTargetAtTime(0, t + 0.01, dur / 3);
    s.connect(f); f.connect(g); g.connect(this.listener.getInput());
    s.start(t, this.rnd() * 3, dur * 2);
    if (surface.type === 'litter' || surface.type === 'grass') {
      // twig crackle
      for (let i = 0; i < 3; i++) {
        const c = ctx.createBufferSource(); c.buffer = this.buf.white2;
        const cf = ctx.createBiquadFilter(); cf.type = 'highpass'; cf.frequency.value = 3000;
        const cg = ctx.createGain();
        const tt = t + 0.02 + this.rnd() * 0.1;
        cg.gain.setValueAtTime(0, tt); cg.gain.linearRampToValueAtTime(vol * 0.5 * this.rnd(), tt + 0.002); cg.gain.setTargetAtTime(0, tt + 0.003, 0.006);
        c.connect(cf); cf.connect(cg); cg.connect(this.listener.getInput());
        c.start(tt, this.rnd() * 3, 0.05);
      }
    }
  }

  // -------------------------------------------------------------- per frame
  update(dt, time, gust, sunElev) {
    if (!this.started) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    this.t += dt;
    // surf synced to the visible swell
    for (const s of this.surf) {
      const ph = swellPhase(s.x, s.z, time) + s.jitter;
      const sv = Math.sin(ph + 0.6);
      if (sv > 0.92 && s.prevS <= 0.92) s.lastCrest = time;
      s.prevS = sv;
      const crash = Math.pow(Math.max(0, sv), 6);
      const wash = Math.exp(-(time - s.lastCrest) / 1.8) * smoothstep(0, 0.4, time - s.lastCrest);
      s.rg.gain.setTargetAtTime(0.18 + crash * 0.9, now, 0.12);
      s.lp.frequency.setTargetAtTime(380 + crash * 1300, now, 0.12);
      s.hg.gain.setTargetAtTime(0.04 + wash * 0.4 + crash * 0.15, now, 0.2);
      s.bp.frequency.setTargetAtTime(1800 + wash * 2400, now, 0.3);
    }
    // leaves: emitters ring around the listener, loudness follows canopy and gusts
    const cam = this.camera.position;
    for (const l of this.leaves) {
      const a = l.a + this.t * 0.02;
      const x = cam.x + Math.cos(a) * 10, z = cam.z + Math.sin(a) * 10;
      l.p.position.set(x, cam.y + 7, z);
      const c = this.veg.canopyAt(x, z);
      l.g.gain.setTargetAtTime(c * (0.05 + gust * 0.16), now, 0.4);
    }
    const open = 1 - this.veg.canopyAt(cam.x, cam.z);
    const alt = smoothstep(5, 60, cam.y);
    this.wind.g.gain.setTargetAtTime((0.04 + 0.14 * gust) * (0.35 + 0.65 * open) * (1 + alt), now, 0.5);
    this.wind.bp.frequency.setTargetAtTime(400 + gust * 500, now, 0.6);

    // birds by day, crickets at dusk/night
    this.birdTimer -= dt;
    if (this.birdTimer <= 0) {
      const day = sunElev > 0.02;
      const nearCoast = cam.z > this.world.coastZ(cam.x) - 70;
      this.chirp(day, nearCoast);
      this.birdTimer = day ? 1.5 + this.rnd() * 6 : 0.8 + this.rnd() * 2;
    }
  }
}
