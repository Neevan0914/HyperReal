// First-person controller: pointer-lock mouse look with smoothing, WASD with
// inertia, terrain following, slope / water / trunk / boulder collisions,
// jumping, head-bob and footstep events.
import * as THREE from 'three';
import { clamp } from './core/noise.js';

export class Player {
  constructor(camera, dom, world, veg, rocks) {
    this.camera = camera;
    this.dom = dom;
    this.world = world;
    this.veg = veg;
    this.rocks = rocks;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0;
    this.tYaw = 0; this.tPitch = 0;
    this.keys = new Set();
    this.onGround = true;
    this.eye = 1.7;
    this.bobPhase = 0;
    this.bobAmp = 0;
    this.lastStepSign = 1;
    this.onStep = null;
    this.locked = false;
    this.lookKick = 0;

    // pointer lock when available; drag-to-look fallback (e.g. sandboxed iframes)
    this.dragging = false;
    dom.addEventListener('click', () => {
      if (this.locked) return;
      try {
        const p = dom.requestPointerLock?.();
        if (p && p.catch) p.catch(() => {});
      } catch (e) { /* pointer lock unavailable */ }
    });
    dom.addEventListener('mousedown', () => { this.dragging = true; });
    window.addEventListener('mouseup', () => { this.dragging = false; });
    document.addEventListener('pointerlockchange', () => { this.locked = document.pointerLockElement === dom; });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked && !this.dragging) return;
      const s = 0.0021;
      this.tYaw -= e.movementX * s;
      this.tPitch = clamp(this.tPitch - e.movementY * s, -1.45, 1.45);
    });
    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (e.code === 'Space') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  spawn(x, z, lookX, lookY, lookZ) {
    this.pos.set(x, this.world.heightAt(x, z), z);
    const dx = lookX - x, dz = lookZ - z;
    this.yaw = this.tYaw = Math.atan2(-dx, -dz);
    const horiz = Math.hypot(dx, dz);
    this.pitch = this.tPitch = Math.atan2(lookY - (this.pos.y + this.eye), horiz);
    this.applyCamera();
  }

  surfaceAt(x, z) {
    const w = this.world;
    const g = w.heightAt(x, z);
    const lvl = w.waterLevelAt(x, z);
    if (lvl - g > 0.05) return { type: 'water', depth: lvl - g };
    const n = w.normalAt(x, z);
    if (1 - n.y > 0.33) return { type: 'rock' };
    if (g < 2.6) return { type: 'sand' };
    if (this.veg.canopyAt(x, z) > 0.35) return { type: 'litter' };
    return { type: 'grass' };
  }

  canStand(x, z, fromGround) {
    if (Math.abs(x) > 292 || z < -292 || z > 175) return false;
    const w = this.world;
    const g = w.heightAt(x, z);
    const lvl = w.waterLevelAt(x, z);
    if (lvl - g > 1.0) return false;             // too deep to wade
    return true;
  }

  update(dt) {
    const k = this.keys;
    const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const s = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const sprint = k.has('ShiftLeft') || k.has('ShiftRight');
    const crouch = k.has('KeyC') || k.has('ControlLeft');

    // smoothed look
    const ls = 1 - Math.exp(-dt * 28);
    this.yaw += (this.tYaw - this.yaw) * ls;
    this.pitch += (this.tPitch - this.pitch) * ls;

    const ground0 = this.world.heightAt(this.pos.x, this.pos.z);
    const surf = this.surfaceAt(this.pos.x, this.pos.z);
    const wading = surf.type === 'water' ? clamp(surf.depth, 0, 1) : 0;
    let speed = sprint ? 6.2 : 3.1;
    if (crouch) speed = 1.6;
    speed *= 1 - wading * 0.55;

    const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const wish = fwd.multiplyScalar(f).addScaledVector(right, s);
    if (wish.lengthSq() > 0) wish.normalize().multiplyScalar(speed);
    const acc = this.onGround ? 9 : 1.5;
    const a = 1 - Math.exp(-dt * acc);
    this.vel.x += (wish.x - this.vel.x) * a;
    this.vel.z += (wish.z - this.vel.z) * a;

    // horizontal move with slope limits (try full, then per axis)
    const tryMove = (dx, dz) => {
      const nx = this.pos.x + dx, nz = this.pos.z + dz;
      const g1 = this.world.heightAt(nx, nz);
      const horiz = Math.hypot(dx, dz) + 1e-5;
      const rise = g1 - Math.max(ground0, this.pos.y - 0.05);
      if (this.onGround && rise > 0 && rise / horiz > 1.05) return false;
      if (!this.canStand(nx, nz)) return false;
      this.pos.x = nx; this.pos.z = nz;
      return true;
    };
    const dx = this.vel.x * dt, dz = this.vel.z * dt;
    if (!tryMove(dx, dz)) {
      const okX = tryMove(dx, 0);
      const okZ = tryMove(0, dz);
      if (!okX) this.vel.x *= 0.2;
      if (!okZ) this.vel.z *= 0.2;
    }
    this.veg.collide(this.pos, 0.35);
    this.rocks.collide(this.pos, 0.35);

    // vertical
    const ground = this.world.heightAt(this.pos.x, this.pos.z);
    if (this.onGround && k.has('Space') && wading < 0.6) {
      this.vel.y = 4.6;
      this.onGround = false;
    }
    if (!this.onGround) {
      this.vel.y -= 9.81 * dt;
      this.pos.y += this.vel.y * dt;
      if (this.pos.y <= ground) {
        this.pos.y = ground;
        this.onGround = true;
        if (this.vel.y < -3 && this.onStep) this.onStep(this.surfaceAt(this.pos.x, this.pos.z), 1.4);
        this.vel.y = 0;
      }
    } else {
      // follow terrain; step down smoothly, fall off ledges
      if (ground < this.pos.y - 0.6) { this.onGround = false; this.vel.y = 0; }
      else this.pos.y += (ground - this.pos.y) * (1 - Math.exp(-dt * 18));
    }

    // head bob & footsteps
    const hs = Math.hypot(this.vel.x, this.vel.z);
    const moving = this.onGround && hs > 0.4;
    this.bobAmp += ((moving ? Math.min(1, hs / 3.1) : 0) - this.bobAmp) * (1 - Math.exp(-dt * 6));
    if (moving) this.bobPhase += hs * dt * 1.95;
    const stepWave = Math.sin(this.bobPhase * 2);
    const sign = stepWave >= 0 ? 1 : -1;
    if (moving && sign < 0 && this.lastStepSign > 0 && this.onStep) {
      this.onStep(this.surfaceAt(this.pos.x, this.pos.z), Math.min(1.2, hs / 3.1));
    }
    this.lastStepSign = sign;

    const targetEye = crouch ? 1.05 : 1.7;
    this.eye += (targetEye - this.eye) * (1 - Math.exp(-dt * 8));
    this.speed = hs;
    this.applyCamera();
  }

  applyCamera() {
    const bobY = -Math.abs(Math.sin(this.bobPhase)) * 0.045 * this.bobAmp + 0.02 * this.bobAmp;
    const bobX = Math.sin(this.bobPhase) * 0.025 * this.bobAmp;
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.camera.position.set(this.pos.x, this.pos.y + this.eye + bobY, this.pos.z).addScaledVector(right, bobX);
    this.camera.rotation.set(this.pitch, this.yaw, Math.sin(this.bobPhase) * 0.004 * this.bobAmp, 'YXZ');
    this.camera.updateMatrixWorld();
  }
}
