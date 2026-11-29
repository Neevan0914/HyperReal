import * as THREE from 'three';
import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, smoothstep } from '../core/noise.js';

function rockGeometry(seed) {
  const ico = new THREE.IcosahedronGeometry(1, 3);
  ico.deleteAttribute('normal');
  ico.deleteAttribute('uv');
  const g = mergeVertices(ico);
  const pn = new ImprovedNoise();
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  const o = seed * 17.3;
  const sx = 1.0 + (seed % 3) * 0.25, sy = 0.65 + (seed % 2) * 0.15, sz = 0.9 + (seed % 4) * 0.1;
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    let d = 0, amp = 0.38, f = 1.2;
    for (let k = 0; k < 5; k++) {
      d += pn.noise(v.x * f + o, v.y * f + o * 0.5, v.z * f - o) * amp;
      amp *= 0.5; f *= 2.1;
    }
    // faceted, angular look
    const fac = Math.abs(pn.noise(v.x * 2.2 + o, v.y * 2.2, v.z * 2.2)) * 0.25;
    v.multiplyScalar(1 + d - fac);
    v.set(v.x * sx, v.y * sy, v.z * sz);
    if (v.y < -0.25) v.y = -0.25 + (v.y + 0.25) * 0.3;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

function rockMaterial(tex, canopyTex) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.85 });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.tRockA = { value: tex.rock.albedo };
    shader.uniforms.tRockN = { value: tex.rock.normal };
    shader.uniforms.tLitA = { value: tex.litter.albedo };
    shader.uniforms.tCanopy = canopyTex;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRW; varying vec3 vRN;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        {
          vec4 rp = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            rp = instanceMatrix * rp;
            vRN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
          #else
            vRN = normalize(mat3(modelMatrix) * objectNormal);
          #endif
          vRW = (modelMatrix * rp).xyz;
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D tRockA, tRockN, tLitA, tCanopy; varying vec3 vRW; varying vec3 vRN;`)
      .replace('#include <map_fragment>', `
        vec3 gN = normalize(vRN);
        vec3 bw = pow(abs(gN), vec3(4.0)); bw /= (bw.x + bw.y + bw.z);
        vec2 rX = vRW.zy / 2.6, rY = vRW.xz / 2.6, rZ = vRW.xy / 2.6;
        vec4 aR = texture2D(tRockA, rX) * bw.x + texture2D(tRockA, rY) * bw.y + texture2D(tRockA, rZ) * bw.z;
        vec3 tX = texture2D(tRockN, rX).xyz * 2.0 - 1.0;
        vec3 tY = texture2D(tRockN, rY).xyz * 2.0 - 1.0;
        vec3 tZ = texture2D(tRockN, rZ).xyz * 2.0 - 1.0;
        tX = vec3(tX.xy + gN.zy, abs(tX.z) * gN.x);
        tY = vec3(tY.xy + gN.xz, abs(tY.z) * gN.y);
        tZ = vec3(tZ.xy + gN.xy, abs(tZ.z) * gN.z);
        vec3 rockN = normalize(tX.zyx * bw.x + tY.xzy * bw.y + tZ.xyz * bw.z);
        float canopy = texture2D(tCanopy, (vRW.xz + 320.0) / 640.0).r;
        float moss = smoothstep(0.35, 0.8, rockN.y + (aR.a - 0.5) * 0.6) * clamp(0.25 + canopy * 1.3, 0.0, 1.0);
        moss *= smoothstep(1.2, 2.5, vRW.y);
        vec3 alb = mix(aR.rgb, vec3(0.07, 0.13, 0.03) + aR.rgb * 0.25, moss);
        // wet line near the sea
        alb *= mix(0.55, 1.0, smoothstep(-0.2, 1.4, vRW.y));
        diffuseColor.rgb *= alb;
        float rockRough = mix(mix(0.88, 0.35, 1.0 - smoothstep(-0.2, 1.2, vRW.y)), 0.95, moss);
      `)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rockRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(rockN, 0.0)).xyz);');
  };
  m.customProgramCacheKey = () => 'rock-v1';
  return m;
}

export class Rocks {
  constructor(world, veg, scene, tex) {
    this.colliders = [];
    const rnd = mulberry32(555);
    const geos = [rockGeometry(1), rockGeometry(2), rockGeometry(3), rockGeometry(4)];
    const mat = rockMaterial(tex, { get value() { return veg.canopyTexture; } });
    const items = geos.map(() => []);
    const add = (x, z, size, sink = 0.3, yOverride = null) => {
      const h = yOverride ?? world.heightAt(x, z);
      const k = Math.floor(rnd() * geos.length);
      items[k].push({ x, y: h - size * sink, z, s: size, r: rnd() * Math.PI * 2, t: (rnd() - 0.5) * 0.4 });
      if (size > 0.7) this.colliders.push({ x, z, r: size * 0.85 });
    };
    const R = world.river;
    // river banks and pools
    for (let i = 0; i <= R.end; i += 2) {
      if (rnd() < 0.45) {
        const side = rnd() < 0.5 ? -1 : 1;
        const d = R.W[i] * (0.85 + rnd() * 0.5);
        const x = R.x[i] - R.tz[i] * d * side, z = R.z[i] + R.tx[i] * d * side;
        add(x, z, 0.4 + rnd() * (R.kind[i] === 1 ? 2.2 : 1.2), 0.35);
      }
      // midstream stones in the rapids
      if (R.kind[i] === 2 && R.speed[i] > 1.4 && rnd() < 0.35) {
        const off = (rnd() - 0.5) * R.W[i];
        add(R.x[i] - R.tz[i] * off, R.z[i] + R.tx[i] * off, 0.35 + rnd() * 0.6, 0.4);
      }
    }
    // around each waterfall: lip boulders and plunge-pool rocks
    for (const f of world.falls) {
      const lx = -f.tz, lz = f.tx;
      for (let k = 0; k < 7; k++) {
        const side = k % 2 ? 1 : -1;
        const off = side * (f.width * 0.55 + rnd() * 4);
        const along = 2 + rnd() * 9;
        add(f.lipX + lx * off + f.tx * along, f.lipZ + lz * off + f.tz * along, 1.0 + rnd() * 2.0, 0.35);
      }
      for (let k = 0; k < 2; k++) {
        const side = k ? 1 : -1;
        add(f.lipX + lx * side * f.width * 0.5, f.lipZ + lz * side * f.width * 0.5, 1.2 + rnd() * 1.2, 0.4, f.top - 0.2);
      }
    }
    // beach and headland rocks, sea stacks
    for (let k = 0; k < 260; k++) {
      const x = (rnd() - 0.5) * 600;
      const zc = world.coastZ(x);
      const z = zc + (rnd() - 0.7) * 60;
      const head = smoothstep(120, 230, Math.abs(x));
      if (rnd() > 0.15 + head * 0.85) continue;
      const h = world.heightAt(x, z);
      if (h < -6 || h > 12) continue;
      add(x, z, (0.6 + rnd() * 2.5) * (1 + head * 1.4), 0.35);
    }
    for (let k = 0; k < 9; k++) {
      const side = k % 2 ? 1 : -1;
      const x = side * (200 + rnd() * 70);
      const z = world.coastZ(x) + 40 + rnd() * 90;
      const h = world.heightAt(x, z);
      if (h > -0.5) continue;
      add(x, z, 5 + rnd() * 6, 0.25, Math.min(h + 2, -1));
    }
    // mossy forest boulders
    for (let k = 0; k < 520; k++) {
      const x = (rnd() - 0.5) * 600, z = -280 + rnd() * 350;
      const h = world.heightAt(x, z);
      if (h < 3 || h > 90) continue;
      const r = world.riverInfo(x, z);
      if (r && r.d < r.W + 1) continue;
      add(x, z, 0.5 + rnd() * 1.8, 0.45);
    }

    const dummy = new THREE.Object3D();
    this.meshes = [];
    items.forEach((list, k) => {
      if (!list.length) return;
      const m = new THREE.InstancedMesh(geos[k], mat, list.length);
      list.forEach((it, i) => {
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(it.t, it.r, it.t * 0.5);
        dummy.scale.setScalar(it.s);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);
      });
      m.castShadow = true;
      m.receiveShadow = true;
      m.computeBoundingSphere();
      scene.add(m);
      this.meshes.push(m);
    });
  }

  collide(pos, radius) {
    for (const c of this.colliders) {
      const dx = pos.x - c.x, dz = pos.z - c.z;
      const min = c.r + radius;
      if (Math.abs(dx) > min || Math.abs(dz) > min) continue;
      const d = Math.hypot(dx, dz);
      if (d < min && d > 1e-4) { pos.x = c.x + (dx / d) * min; pos.z = c.z + (dz / d) * min; }
    }
  }
}
