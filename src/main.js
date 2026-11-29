import * as THREE from 'three';
import { U, patchShaderChunks } from './core/shared.js';
import { Simplex2 } from './core/noise.js';
import { groundTextures, fxNoiseTexture, waterNormalTexture, softSpriteTexture } from './core/textures.js';
import { World } from './world/terrain.js';
import { createTerrainMaterial } from './world/terrainMaterial.js';
import { Vegetation } from './world/vegetation.js';
import { Rocks } from './world/rocks.js';
import { SkySystem } from './world/sky.js';
import { Ocean } from './world/ocean.js';
import { RiverSystem } from './world/river.js';
import { Pipeline } from './render/pipeline.js';
import { Player } from './player.js';
import { Soundscape } from './audio.js';

const params = new URLSearchParams(location.search);
const quality = params.get('q') || 'medium';
const PR = quality === 'high' ? Math.min(devicePixelRatio, 2) : quality === 'low' ? 0.7 : Math.min(devicePixelRatio, 1.25);

patchShaderChunks();

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(PR);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);
renderer.domElement.tabIndex = 0;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.25, 6000);
camera.rotation.order = 'YXZ';
scene.add(camera);

// ------------------------------------------------------------------ world
const world = new World(1337);
const groundTex = groundTextures(512);
const noiseTex = fxNoiseTexture(256);
const waterN = waterNormalTexture(512);
const sprite = softSpriteTexture(128);

const veg = new Vegetation(world, scene, renderer);
const canopyU = { value: veg.canopyTexture };
const terrain = world.createChunks(createTerrainMaterial(groundTex, canopyU, noiseTex));
scene.add(terrain);
const rocks = new Rocks(world, veg, scene, groundTex);

const sky = new SkySystem(renderer, scene);
if (params.has('t')) sky.dayPhase = parseFloat(params.get('t'));
const ocean = new Ocean(world.createHeightTexture(), waterN, noiseTex);
scene.add(ocean.mesh);
const river = new RiverSystem(world, waterN, noiseTex, sprite);
scene.add(river.group);

const player = new Player(camera, renderer.domElement, world, veg, rocks);
// start on the riverbank below the cascade, looking upstream at the tiers
{
  const R = world.river;
  const lip = R.lips[R.lips.length - 1];
  const i = Math.min(R.end, lip.i + 26);
  let best = null;
  for (let j = i - 6; j <= i + 6; j += 2) {
    for (const side of [-1, 1]) {
      for (let d = R.W[j] + 2.5; d < R.W[j] + 10; d += 0.5) {
        const x = R.x[j] - R.tz[j] * d * side, z = R.z[j] + R.tx[j] * d * side;
        const h = world.heightAt(x, z);
        if (world.waterLevelAt(x, z) > h - 0.1) continue;
        let clear = 99;
        for (const t of veg.trunks) clear = Math.min(clear, Math.hypot(t.x - x, t.z - z) - t.scale * 2.5);
        const score = Math.abs(h - R.L[j] - 1.0) * 0.5 + d * 0.08 + veg.canopyAt(x, z) * 2 + Math.max(0, 4 - clear) * 2;
        if (!best || score < best.score) best = { x, z, score };
      }
    }
  }
  const t = Math.max(0, lip.i - 40);
  player.spawn(best.x, best.z, R.x[t], R.L[t] + 6, R.z[t]);
}

const audio = new Soundscape(camera, scene, world, veg);
player.onStep = (surface, intensity) => audio.step(surface, intensity);
const startAudio = () => audio.start();
renderer.domElement.addEventListener('click', startAudio);
window.addEventListener('keydown', startAudio);

const pipeline = new Pipeline(renderer, camera, sky, world.falls);
pipeline.canopyTexture = veg.canopyTexture;
pipeline.setSize(innerWidth, innerHeight, PR);
sky.update(0, camera, false);
sky.updateEnvironment();
veg.update(camera);

let resScale = 1;
function applySize() {
  const pr = PR * resScale;
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(pr);
  renderer.setSize(innerWidth, innerHeight);
  pipeline.setSize(innerWidth, innerHeight, pr);
}
addEventListener('resize', applySize);

// dynamic resolution: trade pixels for frame rate on slower GPUs
let perfT = 0, perfN = 0, perfWarm = 3;
function adaptResolution(dt) {
  perfT += dt; perfN++;
  if (perfT < 1.5) return;
  const avg = perfT / perfN;
  perfT = 0; perfN = 0;
  if (perfWarm > 0) { perfWarm--; return; }
  let next = resScale;
  if (avg > 1 / 40 && resScale > 0.5) next = Math.max(0.5, resScale * 0.86);
  else if (avg < 1 / 56 && resScale < 1) next = Math.min(1, resScale * 1.07);
  if (Math.abs(next - resScale) > 0.01) { resScale = next; applySize(); }
}

// ------------------------------------------------------------------ loop
const gustNoise = new Simplex2(4);
let time = 0;
let fade = params.has("manual") ? 1 : 0;
let lastNow = performance.now();

const manual = params.has('manual');
function frame(fixedDt) {
  const now = performance.now();
  const rawDt = (now - lastNow) / 1000;
  lastNow = now;
  const dt = typeof fixedDt === 'number' && manual ? fixedDt : Math.min(rawDt, 0.05);
  if (!manual) adaptResolution(rawDt);
  time += dt;
  U.uTime.value = time;
  const gust = THREE.MathUtils.clamp(0.5 + 0.55 * gustNoise.fbm(time * 0.05, 0.3, 3), 0, 1);
  U.uGust.value = gust;
  U.uWindStrength.value = 0.55 + 0.9 * gust;

  player.update(dt);
  sky.update(dt, camera, player.keys.has('KeyT'));
  ocean.update(camera);
  veg.update(camera);
  world.updateChunks(camera);
  const mu = river.particles.material.uniforms.uMotes;
  mu.value += (0.1 + 0.9 * veg.canopyAt(camera.position.x, camera.position.z) - mu.value) * Math.min(1, dt * 0.5);

  fade = Math.min(1, fade + dt * 0.35);
  pipeline.fade = fade * fade;
  pipeline.render(scene, dt);

  audio.update(dt, time, gust, sky.sunDir.y);
  if (!manual) requestAnimationFrame(frame);
}
if (!manual) requestAnimationFrame(frame);

// handle for automated captures / debugging
window.__hyper = { audio, step(n = 1, dt = 1 / 30) { for (let i = 0; i < n; i++) frame(dt); }, THREE, renderer, scene, camera, world, veg, sky, player, pipeline, U, get time() { return time; } };
