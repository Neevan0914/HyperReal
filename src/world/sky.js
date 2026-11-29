// Dynamic sun / sky system: Preetham sky with clouds + stars, day cycle,
// directional sun with camera-following soft shadows, and dynamic image-based
// lighting (sky + sun-bounce ground) recaptured as the sun moves.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { U } from '../core/shared.js';
import { smoothstep, lerp, clamp } from '../core/noise.js';

const DAY_SECONDS = 30 * 60;   // real seconds for sunrise → sunset
const NIGHT_SECONDS = 90;      // short blue-hour night
const MAX_ELEV = THREE.MathUtils.degToRad(58);

export class SkySystem {
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.scene = scene;

    this.sky = new Sky();
    this.sky.scale.setScalar(4000);
    this.sky.frustumCulled = false;
    const su = this.sky.material.uniforms;
    su.turbidity.value = 2.6;
    su.rayleigh.value = 1.6;
    su.mieCoefficient.value = 0.003;
    su.mieDirectionalG.value = 0.82;
    su.cloudCoverage.value = 0.38;
    su.cloudDensity.value = 0.5;
    su.cloudElevation.value = 0.55;
    su.cloudScale.value = 0.00022;
    su.cloudSpeed.value = 0.00003;
    this.patchSkyShader(this.sky.material);
    scene.add(this.sky);

    // env scene: same sky material + a sun-lit ground plane for bounce light
    this.envScene = new THREE.Scene();
    this.envSky = new THREE.Mesh(this.sky.geometry, this.sky.material);
    this.envSky.scale.setScalar(4000);
    this.envScene.add(this.envSky);
    this.groundMat = new THREE.MeshBasicMaterial({ color: 0x1a2412, side: THREE.DoubleSide });
    const ground = new THREE.Mesh(new THREE.CircleGeometry(3000, 32), this.groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -12;
    this.envScene.add(ground);

    this.cubeRT = new THREE.WebGLCubeRenderTarget(128, {
      type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.cubeCam = new THREE.CubeCamera(1, 8000, this.cubeRT);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envRT = null;
    U.uSkyCube.value = this.cubeRT.texture;

    // sun light
    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    const sc = this.sun.shadow.camera;
    this.shadowExtent = 85;
    sc.left = -this.shadowExtent; sc.right = this.shadowExtent;
    sc.top = this.shadowExtent; sc.bottom = -this.shadowExtent;
    sc.near = 1; sc.far = 600;
    this.sun.shadow.bias = -0.00025;
    this.sun.shadow.normalBias = 0.04;
    this.sun.shadow.radius = 2.5;
    scene.add(this.sun);
    scene.add(this.sun.target);

    // time of day: 0..1 across daylight, starts late afternoon
    this.dayPhase = 0.76;
    this.night = false;
    this.nightT = 0;
    this.timeScale = 1;
    this.sunDir = new THREE.Vector3();
    this.lastEnvDir = new THREE.Vector3(0, -1, 0);
    this.envTimer = 0;
    this.exposureBias = 1;
    this.computeSun();
  }

  patchSkyShader(mat) {
    mat.fragmentShader = mat.fragmentShader.replace(
      'gl_FragColor = vec4( texColor, 1.0 );',
      /* glsl */`
      {
        float nightF = 1.0 - smoothstep( -0.14, 0.04, vSunDirection.y );
        if ( nightF > 0.0 && direction.y > 0.0 ) {
          vec3 dd = direction * 260.0;
          vec3 cell = floor( dd );
          vec3 ff = fract( dd ) - 0.5;
          float hs = fract( sin( dot( cell, vec3( 12.9898, 78.233, 45.164 ) ) ) * 43758.5453 );
          float star = step( 0.9972, hs ) * smoothstep( 0.22, 0.0, length( ff ) );
          float tw = 0.7 + 0.3 * sin( time * 3.0 + hs * 400.0 );
          texColor += vec3( 0.9, 0.95, 1.0 ) * star * tw * nightF * 0.08 * smoothstep( 0.0, 0.15, direction.y );
          texColor += vec3( 0.0025, 0.0045, 0.01 ) * nightF * ( 1.0 - direction.y * 0.5 );
        }
      }
      gl_FragColor = vec4( texColor * 0.6, 1.0 );`
    );
  }

  computeSun() {
    let elev, az;
    if (!this.night) {
      const p = this.dayPhase;
      elev = MAX_ELEV * Math.sin(Math.PI * p) + THREE.MathUtils.degToRad(-1.5) * (1 - Math.sin(Math.PI * p));
      az = Math.PI * p; // east (+x) → south (+z, over the sea) → west (-x)
    } else {
      const q = this.nightT;
      elev = THREE.MathUtils.degToRad(-1.5) - THREE.MathUtils.degToRad(9) * Math.sin(Math.PI * q);
      az = Math.PI + Math.PI * q;
    }
    const ce = Math.cos(elev);
    this.sunDir.set(Math.cos(az) * ce, Math.sin(elev), Math.sin(az) * ce).normalize();
    this.elevation = elev;
  }

  update(dt, camera, fastForward) {
    const speed = fastForward ? 90 : 1;
    if (!this.night) {
      this.dayPhase += (dt * speed) / DAY_SECONDS;
      if (this.dayPhase >= 1) { this.night = true; this.nightT = 0; this.dayPhase = 1; }
    } else {
      this.nightT += (dt * speed) / NIGHT_SECONDS;
      if (this.nightT >= 1) { this.night = false; this.dayPhase = 0; }
    }
    this.computeSun();

    const su = this.sky.material.uniforms;
    su.sunPosition.value.copy(this.sunDir);
    su.time.value += dt * speed;

    const sinE = this.sunDir.y;
    const day = smoothstep(-0.05, 0.08, sinE);
    const golden = 1 - smoothstep(0.02, 0.45, sinE);
    // atmospheric extinction tint
    const sunCol = new THREE.Color().setRGB(
      1.0,
      lerp(0.97, 0.52, golden),
      lerp(0.92, 0.26, golden),
    );
    const moon = 1 - day;
    let intensity = 9.0 * day * lerp(1.0, 0.7, golden);
    // at night the "sun" light becomes a dim, cold moon opposite the sun
    if (moon > 0.5) {
      this.lightDir = new THREE.Vector3(-this.sunDir.x, 0.55, -this.sunDir.z).normalize();
      sunCol.setRGB(0.55, 0.65, 1.0);
      intensity = 0.55 * moon;
    } else {
      this.lightDir = this.sunDir.clone();
    }
    if (this.lightDir.y < 0.035) this.lightDir.y = 0.035;
    this.lightDir.normalize();
    this.sun.color.copy(sunCol);
    this.sun.intensity = intensity;
    U.uSunDir.value.copy(this.lightDir);
    U.uSunColor.value.copy(sunCol).multiplyScalar(intensity);
    U.uNight.value = moon;

    // shadow frustum follows the camera, snapped to texels to avoid shimmering
    const center = camera.position.clone();
    const lightRot = new THREE.Matrix4().lookAt(new THREE.Vector3(), this.lightDir.clone().negate(), new THREE.Vector3(0, 1, 0));
    const inv = lightRot.clone().invert();
    const ls = center.clone().applyMatrix4(inv);
    const texel = (this.shadowExtent * 2) / this.sun.shadow.mapSize.x;
    ls.x = Math.round(ls.x / texel) * texel;
    ls.y = Math.round(ls.y / texel) * texel;
    center.copy(ls.applyMatrix4(lightRot));
    this.sun.target.position.copy(center);
    this.sun.position.copy(center).addScaledVector(this.lightDir, 300);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();

    // bounce: ground colour lit by the sun
    const bounce = 0.05 + 0.06 * Math.max(0, sinE) * day;
    this.groundMat.color.setRGB(0.32 * bounce, 0.38 * bounce, 0.2 * bounce).multiply(new THREE.Color(1, 1, 1).lerp(sunCol, 0.5));

    // exposure bias on top of GPU eye adaptation: keep dusk moody and night dark
    this.exposureBias = lerp(0.3, lerp(1.0, 0.9, golden), smoothstep(-0.12, 0.05, sinE));

    // recapture env when the sun has moved or periodically (cloud drift)
    this.envTimer -= dt;
    if (this.envTimer <= 0 || this.lastEnvDir.angleTo(this.sunDir) > 0.004) {
      this.updateEnvironment();
    }
  }

  updateEnvironment() {
    this.envTimer = 2.5;
    this.lastEnvDir.copy(this.sunDir);
    const su = this.sky.material.uniforms;
    const disc = su.showSunDisc.value;
    su.showSunDisc.value = 0;
    const r = this.renderer;
    const prevAuto = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;
    this.cubeCam.update(r, this.envScene);
    this.envRT = this.pmrem.fromCubemap(this.cubeRT.texture, this.envRT);
    r.shadowMap.autoUpdate = prevAuto;
    su.showSunDisc.value = disc;
    this.scene.environment = this.envRT.texture;
  }
}
