// Shared uniforms, GLSL snippets and global shader-chunk patches.
import * as THREE from 'three';

export const U = {
  uTime: { value: 0 },
  uWindDir: { value: new THREE.Vector2(0.25, -1).normalize() }, // onshore breeze (sea → land)
  uWindStrength: { value: 1.0 },
  uGust: { value: 0.5 },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Color(1, 1, 1) },   // sun radiance (intensity baked in)
  uSkyCube: { value: null },                        // sky-only cubemap (mipmapped)
  uShadowMap: { value: null },
  uShadowMatrix: { value: new THREE.Matrix4() },
  uShadowOn: { value: 0 },
  uRefract: { value: null },                        // opaque-pass colour + linear depth (a)
  uResolution: { value: new THREE.Vector2(1, 1) },
  uCamNear: { value: 0.1 },
  uCamFar: { value: 5000 },
  uNight: { value: 0 },
};

// sun shadow lookup usable from any custom ShaderMaterial
export const GLSL_SHADOW = /* glsl */`
#ifndef PI
#define PI 3.141592653589793
#endif
uniform sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
uniform float uShadowOn;
float sunShadow(vec3 wp) {
  if (uShadowOn < 0.5) return 1.0;
  vec4 sc = uShadowMatrix * vec4(wp, 1.0);
  sc.xyz /= sc.w;
  vec2 e = abs(sc.xy - 0.5);
  if (max(e.x, e.y) > 0.5 || sc.z > 1.0) return 1.0;
  float s = texture(uShadowMap, vec3(sc.xy, sc.z - 0.0008));
  return mix(s, 1.0, smoothstep(0.42, 0.5, max(e.x, e.y)));
}
`;

export const GLSL_NOISE = /* glsl */`
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

let patched = false;
export function patchShaderChunks() {
  if (patched) return;
  patched = true;
  const C = THREE.ShaderChunk;
  const target = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';
  if (!C.lights_fragment_begin.includes(target)) {
    console.warn('lights_fragment_begin patch target not found');
    return;
  }
  // Smooth 3x3 hardware PCF instead of the IGN-rotated Vogel taps (those need TAA)
  const pcf = /float phi = interleavedGradientNoise\( gl_FragCoord\.xy \) \* PI2;[\s\S]*?\) \* 0\.2;/;
  if (pcf.test(C.shadowmap_pars_fragment)) {
    C.shadowmap_pars_fragment = C.shadowmap_pars_fragment.replace(pcf, /* glsl */`
				float rr = max( shadowRadius, 1.0 ) * 0.8;
				shadow = 0.0;
				for ( int sx = -1; sx <= 1; sx ++ ) {
					for ( int sy = -1; sy <= 1; sy ++ ) {
						shadow += texture( shadowMap, vec3( shadowCoord.xy + vec2( float( sx ), float( sy ) ) * texelSize * rr, shadowCoord.z ) );
					}
				}
				shadow /= 9.0;`);
  } else {
    console.warn('PCF patch target not found');
  }
  // Guard against specular fireflies / NaNs (a single extreme pixel turns into a huge bloom halo)
  C.opaque_fragment = C.opaque_fragment.replace(
    'gl_FragColor = vec4( outgoingLight, diffuseColor.a );',
    'outgoingLight = any( isnan( outgoingLight ) ) ? vec3( 0.0 ) : min( outgoingLight, vec3( 48.0 ) );\n\tgl_FragColor = vec4( outgoingLight, diffuseColor.a );');
  C.lights_fragment_begin = C.lights_fragment_begin
    .replace('IncidentLight directLight;', 'IncidentLight directLight;\nfloat gSunVis = 1.0;')
    .replace(target, /* glsl */`
		{
			float shRaw = ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
			vec4 scF = vDirectionalShadowCoord[ i ];
			vec2 eF = abs( scF.xy / scF.w - 0.5 );
			float fadeF = smoothstep( 0.36, 0.48, max( eF.x, eF.y ) );
			#ifdef CUSTOM_FAR_SHADOW
			float shF = mix( shRaw, farShadowTerm, fadeF );
			#else
			float shF = mix( shRaw, 1.0, fadeF );
			#endif
			directLight.color *= shF;
			gSunVis = shF;
		}`);
}

// Wind displacement GLSL used by every vegetation material (and its depth material).
// aWind.x = bend weight (0 at base), aWind.y = flutter weight. Height normalised by uTreeH.
export const GLSL_WIND_PARS = /* glsl */`
uniform float uTime;
uniform vec2 uWindDir;
uniform float uWindStrength;
uniform float uGust;
attribute vec2 aWind;
vec3 windOffset(vec3 pos, vec3 instPos, mat3 instRot, float stiffness) {
  float phase = dot(instPos.xz, vec2(0.071, 0.053));
  // travelling gust front
  float front = sin(dot(instPos.xz, uWindDir) * 0.045 - uTime * 0.9) * 0.5 + 0.5;
  float gust = mix(0.35, 1.0, front * uGust + (1.0 - uGust) * 0.4);
  float sway = (sin(uTime * 0.83 + phase) * 0.6 + sin(uTime * 1.71 + phase * 1.9) * 0.3 + 0.55) * gust * uWindStrength;
  vec3 wdir = vec3(uWindDir.x, 0.0, uWindDir.y);
  vec3 wObj = normalize(transpose(instRot) * wdir);
  float bend = aWind.x * stiffness;
  vec3 off = wObj * sway * bend;
  off.y -= bend * sway * sway * 0.15 * stiffness;
  // leaf / needle flutter
  float fl = sin(uTime * 7.3 + dot(pos, vec3(3.1, 2.3, 2.7)) + phase * 5.0) * 0.6 + sin(uTime * 11.1 + pos.y * 4.0) * 0.4;
  off += vec3(fl * 0.6, fl, -fl * 0.5) * aWind.y * 0.045 * (0.4 + gust) * uWindStrength;
  return off;
}
`;
