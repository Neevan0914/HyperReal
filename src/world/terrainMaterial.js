import * as THREE from 'three';
import { U } from '../core/shared.js';
import { WORLD } from './terrain.js';

export function createTerrainMaterial(tex, canopyTex, noiseTex) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      tGrassA: { value: tex.grass.albedo }, tGrassN: { value: tex.grass.normal },
      tLitterA: { value: tex.litter.albedo }, tLitterN: { value: tex.litter.normal },
      tRockA: { value: tex.rock.albedo }, tRockN: { value: tex.rock.normal },
      tSandA: { value: tex.sand.albedo }, tSandN: { value: tex.sand.normal },
      tCanopy: canopyTex, tNoise: { value: noiseTex },
      uHalf: { value: WORLD.half },
      uTime: U.uTime,
    });
    shader.defines = shader.defines || {};
    shader.defines.CUSTOM_FAR_SHADOW = '';

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aWet;
        varying vec3 vWPos; varying vec3 vWNrm; varying float vWet;`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vWNrm = normal; vWet = aWet;`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */`#include <common>
        uniform sampler2D tGrassA, tGrassN, tLitterA, tLitterN, tRockA, tRockN, tSandA, tSandN, tCanopy, tNoise;
        uniform float uHalf; uniform float uTime;
        varying vec3 vWPos; varying vec3 vWNrm; varying float vWet;
        float hblend(float w, float hBase, float hTop) {
          float t = (w + (hTop - hBase) * 0.6 * (1.0 - abs(2.0 * w - 1.0)) - 0.5) * 3.0 + 0.5;
          return smoothstep(0.0, 1.0, t);
        }
        vec3 planarN(sampler2D t, vec2 uv, vec3 gN, float k) {
          vec3 n = texture2D(t, uv).xyz * 2.0 - 1.0;
          return normalize(gN + vec3(n.x, 0.0, n.y) * k);
        }
        vec4 antiTile(sampler2D t, vec2 uv) {
          return mix(texture2D(t, uv), texture2D(t, uv * 0.231 + 0.37), 0.35);
        }`)
      .replace('#include <map_fragment>', /* glsl */`
        vec3 wp = vWPos;
        vec3 gN = normalize(vWNrm);
        vec2 cuv = (wp.xz + uHalf) / (2.0 * uHalf);
        float canopy = texture2D(tCanopy, cuv).r;
        vec4 nz = texture2D(tNoise, wp.xz * 0.0045);
        float macro = nz.r;
        float slope = 1.0 - gN.y;

        vec2 uvG = wp.xz / 3.1, uvL = wp.xz / 2.4, uvS = wp.xz / 3.6;
        vec4 aG = antiTile(tGrassA, uvG);
        vec4 aL = antiTile(tLitterA, uvL);
        vec4 aS = antiTile(tSandA, uvS);
        // triplanar rock
        vec3 bw = pow(abs(gN), vec3(4.0)); bw /= (bw.x + bw.y + bw.z);
        vec2 rX = wp.zy / 7.0, rY = wp.xz / 7.0, rZ = wp.xy / 7.0;
        vec4 aR = texture2D(tRockA, rX) * bw.x + texture2D(tRockA, rY) * bw.y + texture2D(tRockA, rZ) * bw.z;
        vec3 tX = texture2D(tRockN, rX).xyz * 2.0 - 1.0;
        vec3 tY = texture2D(tRockN, rY).xyz * 2.0 - 1.0;
        vec3 tZ = texture2D(tRockN, rZ).xyz * 2.0 - 1.0;
        tX = vec3(tX.xy + gN.zy, abs(tX.z) * gN.x);
        tY = vec3(tY.xy + gN.xz, abs(tY.z) * gN.y);
        tZ = vec3(tZ.xy + gN.xy, abs(tZ.z) * gN.z);
        vec3 nR = normalize(tX.zyx * bw.x + tY.xzy * bw.y + tZ.xyz * bw.z);

        vec3 nG = planarN(tGrassN, uvG, gN, 0.8);
        vec3 nL = planarN(tLitterN, uvL, gN, 0.9);
        vec3 nS = planarN(tSandN, uvS, gN, 0.6);

        // layer weights
        float wLit = smoothstep(0.22, 0.62, canopy + (macro - 0.5) * 0.35);
        float wSand = (1.0 - smoothstep(1.4, 3.0, wp.y + (macro - 0.5) * 1.8)) * (1.0 - smoothstep(0.3, 0.5, slope));
        float wRock = smoothstep(0.34, 0.55, slope + (nz.g - 0.5) * 0.25);
        wRock = max(wRock, vWet * smoothstep(0.15, 0.35, slope) );
        float wMud = vWet * (1.0 - wRock);

        vec3 alb = aG.rgb; float hgt = aG.a; vec3 nrm = nG; float rough = 0.92;
        // subtle macro hue variation on grass
        alb *= mix(vec3(1.08, 1.0, 0.85), vec3(0.85, 1.02, 0.95), macro);
        float t = hblend(wLit, hgt, aL.a);
        alb = mix(alb, aL.rgb, t); nrm = normalize(mix(nrm, nL, t)); hgt = mix(hgt, aL.a, t); rough = mix(rough, 0.9, t);
        t = hblend(wSand, hgt, aS.a);
        alb = mix(alb, aS.rgb, t); nrm = normalize(mix(nrm, nS, t)); hgt = mix(hgt, aS.a, t); rough = mix(rough, 0.95, t);
        // mossy rock tops in the forest / near falls
        float moss = smoothstep(0.55, 0.85, nR.y) * clamp(canopy * 1.4 + vWet * 0.8, 0.0, 1.0);
        vec3 rockAlb = mix(aR.rgb, aR.rgb * vec3(0.55, 0.85, 0.35) + vec3(0.0, 0.025, 0.0), moss);
        t = hblend(wRock, hgt, aR.a);
        alb = mix(alb, rockAlb, t); nrm = normalize(mix(nrm, nR, t)); hgt = mix(hgt, aR.a, t);
        rough = mix(rough, mix(texture2D(tRockN, rY).a, 0.95, moss), t);

        // wet banks and spray-soaked rock: darker, glossier
        alb = mix(alb, alb * vec3(0.55, 0.52, 0.48), max(wMud * 0.8, vWet * t * 0.7));
        rough = mix(rough, 0.45, vWet * 0.7);

        // beach swash synced with the dominant swell (period ~4.9 s)
        float swash = 0.08 + 0.32 * (0.5 + 0.5 * sin(uTime * 1.27 - wp.z * 0.165 + macro * 2.0));
        float wetSand = (1.0 - smoothstep(swash, swash + 0.9, wp.y)) * wSand;
        float sheet = smoothstep(swash - 0.45, swash - 0.15, wp.y) * (1.0 - smoothstep(swash - 0.05, swash + 0.05, wp.y)) * wSand;
        float submerged = 1.0 - smoothstep(-0.6, -0.1, wp.y);
        alb = mix(alb, alb * vec3(0.5, 0.48, 0.45), wetSand);
        rough = mix(rough, 0.25, wetSand);
        rough = mix(rough, 0.05, sheet);
        rough = mix(rough, 0.7, submerged * wSand);
        nrm = normalize(mix(nrm, gN, sheet));

        // underwater darkening
        alb *= mix(1.0, 0.7, smoothstep(0.0, -2.0, wp.y));

        diffuseColor.rgb *= alb;
        float terrainRough = rough;
        vec3 terrainN = nrm;
        float farShadowTerm = 1.0 - canopy * 0.8;
      `)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = terrainRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(terrainN, 0.0)).xyz);')
      .replace('#include <aomap_fragment>', /* glsl */`
        float aoT = mix(1.0, 0.38, smoothstep(0.1, 0.9, canopy)) * (1.0 - 0.25 * vWet);
        reflectedLight.indirectDiffuse *= aoT;
        reflectedLight.indirectSpecular *= aoT * aoT;
      `);
  };
  mat.customProgramCacheKey = () => 'terrain-v1';
  return mat;
}
