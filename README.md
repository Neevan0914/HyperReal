# HyperReal — Coastal Forest

A first-person, HUD-free real-time 3D environment built with Three.js. A temperate
coastal valley: dense spruce / alder / shore-pine forest, a six-tier waterfall
cascading down a terraced escarpment, a river running to a sandy cove, and an
open ocean with breaking surf. Everything (terrain, textures, trees, sound) is
generated procedurally at load time; no external assets are downloaded.

## Run

```bash
npm install
```

```bash
npm run dev
```

Open the printed URL, then **click** the view to capture the mouse and start audio
(browsers only allow audio after a user gesture). Where pointer lock is unavailable,
click-and-drag to look.

Production build (static files in `dist/`, served from any path):

```bash
npm run build
```

### Controls

| Input | Action |
| --- | --- |
| Mouse | Look (pointer lock, or click-drag) |
| W A S D / arrows | Move |
| Shift | Sprint |
| C / Ctrl | Crouch |
| Space | Jump |
| Hold T | Fast-forward time of day |
| Esc | Release the mouse |

URL options: `?q=low` (0.7× resolution), `?q=high` (native DPR up to 2×),
`?t=0.5` (start at a time of day, 0 = sunrise, 0.5 = noon, 1 = sunset).

## What's in it

**Rendering pipeline** (`src/render/pipeline.js`)
- HDR (half-float) 4× MSAA scene target with alpha-to-coverage foliage.
- Two-pass frame: opaque scene → refraction copy (colour + linear depth) → water,
  waterfall sheets and particles rendered into the same MSAA buffer.
- Volumetric lighting: a half-resolution ray-march through the sun's shadow map
  produces true light shafts through the canopy, plus ray-marched waterfall mist
  volumes; depth-aware blur and screen-space radial crepuscular rays.
- Analytic exponential height fog with Henyey–Greenstein sun in-scattering whose
  colour is taken from the live sky (aerial perspective matches the horizon).
- GPU eye adaptation (log-average luminance, asymmetric adaptation speeds),
  bloom, ACES filmic tone mapping, subtle grading, vignette and dithering.
- Dynamic resolution: render scale drops automatically if the frame time
  exceeds ~25 ms and recovers when there is headroom.
- Global shader guard against specular fireflies/NaNs, and a smooth 3×3
  hardware PCF kernel in place of three's noise-rotated taps (which need TAA).

**Lighting**
- Dynamic sun on a full day cycle (sunrise over the east headland, sunset over
  the sea, a short blue-hour night with stars and moonlight).
- 4096² PCF soft shadows that follow the player with texel snapping; beyond the
  shadow range a canopy-density term fades in so distant forest stays shaded.
- Global illumination approximation: the sky (with a sun-lit ground bounce
  hemisphere) is re-captured into a cube map and pre-filtered (PMREM) as the sun
  and clouds move, giving dynamic image-based diffuse + specular lighting. Baked
  canopy occlusion and per-vertex crown AO darken indirect light under trees.
- Leaf translucency (back-lit foliage glows when looking toward the sun).

**World**
- 640 m × 640 m heightfield: coastline, dunes, headlands, mountain ridges and a
  terraced escarpment. The river path is carved in with a monotonic water level;
  escarpment risers are detected automatically and become waterfall lips.
- Terrain is split into 64 m chunks with three index LODs and skirts.
- Terrain material: height-blended grass / forest litter / sand / triplanar rock,
  moss on rock tops, wet banks, a swash line on the beach synced to the swell.
- PBR textures (albedo + height, normal + roughness) synthesised from tileable
  noise; foliage alpha cards drawn procedurally.
- ~4 000 instanced trees across 3 species, tiled per 80 m; full geometry up
  close and baked impostors (each species rendered with its crown AO into a
  texture at load, drawn as crossed billboards) in the distance. Grass, ferns
  and shrubs stream in around the player. All vegetation sways in a shared
  wind field with travelling gusts and leaf flutter (shadows animate too).

**Water**
- Ocean: 8-wave Gerstner sum on a camera-following polar grid, shoaling in
  shallow water (from a terrain height texture), breaking surf bands, crest foam
  from the surface Jacobian, shoreline foam from refraction thickness, depth-based
  absorption, sky reflections with Fresnel, GGX sun glitter, sub-surface glow.
- River and plunge pools: flow-mapped normals along the channel, rapids and
  brink foam, impact ripples and churn, refraction with absorption.
- Waterfalls: two layered sheets per tier following a ballistic trajectory, with
  streaks advected by time-of-flight so they accelerate as they fall; GPU mist,
  spray droplets and brink spray, plus sunlit dust motes around the viewer.

**Audio** (`src/audio.js`, Web Audio, HRTF spatialised, fully synthesised)
- Surf emitters along the coast whose crash/wash envelopes follow the actual
  phase of the dominant swell; distant ocean bed.
- Waterfall roar and plunge rumble per tier; babbling river emitters.
- Leaf rustle emitters around the listener scaled by canopy density and gusts;
  wind that grows in open and high places.
- Procedural birdsong (warbler, thrush, gulls near the shore), crickets at night,
  and footsteps that change with the surface (grass, litter, sand, rock, water).

## Code map

```
src/main.js                 bootstrap + frame loop
src/player.js               first-person controller
src/audio.js                procedural spatial soundscape
src/core/noise.js           seeded simplex / tileable noise
src/core/textures.js        procedural PBR + foliage textures
src/core/shared.js          shared uniforms, GLSL helpers, shader-chunk patches
src/world/terrain.js        heightfield, coastline, river + waterfall generation
src/world/terrainMaterial.js
src/world/vegetation.js     trees, undergrowth, wind materials, canopy map
src/world/rocks.js
src/world/sky.js            sun cycle, sky, shadows, dynamic environment light
src/world/ocean.js
src/world/river.js          river water, waterfall sheets, particles
src/render/pipeline.js      multi-pass HDR pipeline + post-processing
```

Performance target is a desktop-class GPU; use `?q=low` on laptops.
