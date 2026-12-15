// Post-processing + camera feel (game-aa). Installed from world/index.ts by ONE hook call; everything else lives here
// and in camerafx.ts. The hook wraps renderer.render: when the world renders its main scene to the screen, this
// module decides how that frame is produced.
//
// Per quality (store.settings.quality, live, including the adaptive auto-drop in quality.ts):
//   low     direct render, exactly today's path and cost (Neutral tone mapping in each material).
//   medium  still a direct render with no extra passes (the Intel UHD 630 baseline leaves no room for any): the warm/teal
//           grade is folded into the per-material tone-mapping step (renderer.toneMapping = CustomToneMapping →
//           Neutral + grade), so tone mapping still happens exactly once and the context MSAA still works. No vignette:
//           a CSS overlay measured ~0.7 ms/frame of compositor blending on a UHD 630, against ~0.1 ms for the grade.
//   high    HDR composer: scene → HalfFloat target with a depth texture (no MSAA; SMAA at the end)
//           → GTAO at half resolution, using the scene depth so no extra scene render is needed
//           → dual-filter bloom (5 mips from half resolution, soft threshold, Karis-weighted prefilter)
//           → one combined output pass: AO, bloom, Neutral tone mapping, the same grade, sRGB, vignette, film grain and a
//             slight chromatic fringe at the edges; in the lobby it also applies depth of field focused on the captain
//           → SMAA, then a contrast-adaptive sharpening pass to the screen (strength follows how far the render ratio is below the screen's).
//           Tone mapping and sRGB conversion happen only in the output pass. Scene materials render linear HDR into the
//           target because three.js skips tone mapping and colour-space output for render targets.
//
// Debug / harness: `window.__ahoyPostOff = true` renders like 'low' (same quality otherwise) for A/B timing.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import type { Quality, Store } from '../state/store';
import { CameraFx } from './camerafx';

// ───────── Colour grade (shared by medium's in-material tone mapping and high's output pass) ─────────

/** Display-referred grade, applied after Neutral tone mapping (input/output linear 0..1). Kept gentle on purpose. */
const GRADE_GLSL = /* glsl */`
vec3 ahoyGrade( vec3 c ) {
	float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	float ws = 1.0 - smoothstep( 0.0, 0.28, l );
	float wh = smoothstep( 0.30, 0.92, l );
	c *= mix( vec3( 1.0 ), vec3( 0.94, 1.0, 1.07 ), ws );   // teal-leaning shadows
	c *= mix( vec3( 1.0 ), vec3( 1.045, 1.0, 0.94 ), wh );  // warm highlights
	// Gentle S-curve on a perceptual (≈ gamma 2) scale: a little more depth without crushing shadows.
	vec3 p = sqrt( max( c, 0.0 ) );
	p = mix( p, p * p * ( 3.0 - 2.0 * p ), 0.14 );
	c = p * p;
	float mx = max( c.r, max( c.g, c.b ) );
	float mn = min( c.r, min( c.g, c.b ) );
	float sat = ( mx - mn ) / max( mx, 1e-4 );
	l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	c = mix( vec3( l ), c, 1.0 + 0.16 * ( 1.0 - sat ) );   // vibrance: lift muted colours, spare saturated ones
	return max( c, 0.0 );
}
`;


/** The cutscene "shard" look, shared by the high output pass and the low/medium ShardLite pass so every quality level
 *  gets the identical picture. Needs `resolution` / `time` style inputs passed as arguments (no uniforms of its own). */
const SHARD_GLSL = /* glsl */`
vec2 shardRipple( vec2 uv, float ripple, vec2 res ) {
	if ( ripple < 0.0 ) return uv;
	// Shard transition: a ring spreads from the centre and bends the picture as it passes.
	vec2 d = ( uv - 0.5 ) * vec2( res.x / res.y, 1.0 );
	float r = length( d );
	float front = ripple * 1.1;
	float band = exp( - pow( ( r - front ) * 9.0, 2.0 ) ) * sin( ( r - front ) * 70.0 ) * ( 1.0 - ripple );
	return uv + normalize( d + 1e-5 ) * band * 0.035 / vec2( res.x / res.y, 1.0 );
}
vec3 shardDuotone( vec3 col, float shard, float time ) {
	if ( shard <= 0.0 ) return col;
	// The key's memory: drain the colour to a teal-shadow / gold-highlight duotone, lift the blacks, add a flicker.
	float sl = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
	float sp = pow( clamp( sl, 0.0, 1.0 ), 0.8 );
	vec3 duo = mix( vec3( 0.05, 0.16, 0.19 ), vec3( 0.96, 0.78, 0.42 ), smoothstep( 0.04, 0.85, sp ) );
	duo += vec3( 0.02, 0.035, 0.035 );
	float flick = 0.96 + 0.04 * sin( floor( time * 12.0 ) * 12.9898 );
	return mix( col, duo * flick, shard * 0.92 );
}
float shardVignette( float base, float shard, float edge ) {
	return 1.0 - ( base + shard * 0.34 ) * smoothstep( 0.30 + 0.12 * ( 1.0 - shard ), 1.05, edge );
}
float shardGrainTime( float shard, float time ) { return shard > 0.0 ? floor( time * 12.0 ) / 12.0 : time; }
`;

const CUSTOM_STUB = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
/** Patch three's CustomToneMapping hook (used only when renderer.toneMapping === CustomToneMapping, i.e. by us). */
function installGradeChunk(): void {
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  if (chunk.includes('ahoyGrade')) return;
  if (!chunk.includes(CUSTOM_STUB)) { console.warn('post: tone-mapping chunk changed; medium grade disabled'); return; }
  THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(CUSTOM_STUB,
    `${GRADE_GLSL}\nvec3 CustomToneMapping( vec3 color ) { return ahoyGrade( NeutralToneMapping( color ) ); }`);
}
installGradeChunk();
const GRADE_AVAILABLE = THREE.ShaderChunk.tonemapping_pars_fragment.includes('ahoyGrade');

// ───────── Shaders ─────────

const QUAD_VS = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`;

const BLOOM_PRE_FS = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 srcTexel;
uniform float threshold;
uniform float knee;
varying vec2 vUv;
vec3 tap( vec2 o, inout float wsum ) {
	vec3 c = min( texture2D( tSrc, vUv + o * srcTexel ).rgb, vec3( 40.0 ) );
	float w = 1.0 / ( 1.0 + max( c.r, max( c.g, c.b ) ) ); // Karis average: no flickering fireflies from glints
	wsum += w;
	return c * w;
}
void main() {
	float wsum = 0.0;
	vec3 c = tap( vec2( -1.0, -1.0 ), wsum ) + tap( vec2( 1.0, -1.0 ), wsum ) + tap( vec2( -1.0, 1.0 ), wsum ) + tap( vec2( 1.0, 1.0 ), wsum );
	c /= wsum;
	float br = max( c.r, max( c.g, c.b ) );
	float soft = clamp( br - threshold + knee, 0.0, 2.0 * knee );
	soft = soft * soft / ( 4.0 * knee + 1e-4 );
	c *= max( soft, br - threshold ) / max( br, 1e-4 );
	gl_FragColor = vec4( c, 1.0 );
}`;

const BLOOM_DOWN_FS = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 srcTexel;
varying vec2 vUv;
void main() {
	vec2 h = srcTexel;
	vec3 s = texture2D( tSrc, vUv ).rgb * 4.0;
	s += texture2D( tSrc, vUv - h ).rgb;
	s += texture2D( tSrc, vUv + h ).rgb;
	s += texture2D( tSrc, vUv + vec2( h.x, -h.y ) ).rgb;
	s += texture2D( tSrc, vUv - vec2( h.x, -h.y ) ).rgb;
	gl_FragColor = vec4( s / 8.0, 1.0 );
}`;

const BLOOM_UP_FS = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 srcTexel;
uniform float weight;
varying vec2 vUv;
void main() {
	vec2 h = srcTexel;
	vec3 s = texture2D( tSrc, vUv + vec2( -2.0 * h.x, 0.0 ) ).rgb;
	s += texture2D( tSrc, vUv + vec2( -h.x, h.y ) ).rgb * 2.0;
	s += texture2D( tSrc, vUv + vec2( 0.0, 2.0 * h.y ) ).rgb;
	s += texture2D( tSrc, vUv + vec2( h.x, h.y ) ).rgb * 2.0;
	s += texture2D( tSrc, vUv + vec2( 2.0 * h.x, 0.0 ) ).rgb;
	s += texture2D( tSrc, vUv + vec2( h.x, -h.y ) ).rgb * 2.0;
	s += texture2D( tSrc, vUv + vec2( 0.0, -2.0 * h.y ) ).rgb;
	s += texture2D( tSrc, vUv + vec2( -h.x, -h.y ) ).rgb * 2.0;
	gl_FragColor = vec4( s / 12.0 * weight, 1.0 );
}`;

/** Contrast-adaptive sharpening (after AMD FidelityFX CAS): sharpens only where there is local contrast to spare, so flat areas stay clean and
 *  strong edges do not ring. Runs on the finished (sRGB, anti-aliased) picture, after SMAA. */
const SHARPEN_FS = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 srcTexel;
uniform float amount;
varying vec2 vUv;
void main() {
	vec3 e = texture2D( tSrc, vUv ).rgb;
	vec3 b = texture2D( tSrc, vUv + vec2( 0.0, -srcTexel.y ) ).rgb;
	vec3 d = texture2D( tSrc, vUv + vec2( -srcTexel.x, 0.0 ) ).rgb;
	vec3 f = texture2D( tSrc, vUv + vec2( srcTexel.x, 0.0 ) ).rgb;
	vec3 h = texture2D( tSrc, vUv + vec2( 0.0, srcTexel.y ) ).rgb;
	vec3 mn = min( min( min( d, e ), min( f, b ) ), h );
	vec3 mx = max( max( max( d, e ), max( f, b ) ), h );
	vec3 amp = sqrt( clamp( min( mn, 1.0 - mx ) / max( mx, vec3( 1e-4 ) ), 0.0, 1.0 ) );
	vec3 w = amp * ( -1.0 / mix( 8.0, 5.0, amount ) );
	vec3 col = ( ( b + d + f + h ) * w + e ) / ( 1.0 + 4.0 * w );
	gl_FragColor = vec4( clamp( col, 0.0, 1.0 ), 1.0 );
}`;

/**
 * Sharpening strength in 0..0.7: a light touch at the screen's own resolution, more when the render ratio is below the screen's (the browser then
 * scales the canvas up, which softens it: the 1.5 ceiling on a 2x screen, or the adaptive scale trimming it).
 */
export function sharpenAmount(renderRatio: number, deviceRatio: number): number {
  const soft = Math.max(0, Math.min(0.5, 1 - renderRatio / Math.max(1, deviceRatio)));
  return Math.min(0.7, 0.25 + 0.9 * soft);
}
/** `?sharpen=0` (or `window.__ahoySharpenOff`) leaves out the sharpening pass: SMAA goes straight to the screen. */
function sharpenEnabled(): boolean {
  try {
    if ((window as unknown as { __ahoySharpenOff?: boolean }).__ahoySharpenOff) return false;
    return new URLSearchParams(location.search).get('sharpen') !== '0';
  } catch { return true; }
}

/** Combined output pass (RawShaderMaterial, like three's OutputPass, so the tone-mapping / colour-space chunks are
 *  included exactly once and never injected a second time by the renderer). */
const OUTPUT_VS = /* glsl */`
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
attribute vec3 position;
attribute vec2 uv;
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`;

const OUTPUT_FS = /* glsl */`
precision highp float;
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform sampler2D tBloom;
uniform sampler2D tAO;
uniform vec2 resolution;
uniform float cameraNear;
uniform float cameraFar;
uniform float time;
uniform float bloomStrength;
uniform float aoStrength;
uniform float vignette;
uniform float grain;
uniform float chroma;
uniform float dofOn;
uniform float dofFocus;
uniform float dofMaxPx;
uniform float shard;
uniform float ripple;
varying vec2 vUv;

#include <tonemapping_pars_fragment>
#include <colorspace_pars_fragment>
${SHARD_GLSL}

float viewDist( vec2 uv ) {
	// = -perspectiveDepthToViewZ (the packing chunk needs GLSL 3; this raw shader stays GLSL 1 like OutputShader).
	float d = texture2D( tDepth, uv ).x;
	return ( cameraNear * cameraFar ) / ( cameraFar - d * ( cameraFar - cameraNear ) );
}
float cocPx( float dist ) {
	// Thin-lens style |1 - focus/dist|; the foreground side is halved so the near deck/hull stays readable.
	float f = dist < dofFocus ? ( dofFocus / max( dist, 1e-3 ) - 1.0 ) * 0.5 : 1.0 - dofFocus / dist;
	return dofMaxPx * smoothstep( 0.3, 0.95, f );
}
float hash( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}

void main() {
	vec2 suv = shardRipple( vUv, ripple, resolution );
	vec2 centered = suv - 0.5;
	float aspect = resolution.x / resolution.y;
	float edge = length( centered * vec2( aspect, 1.0 ) ) / length( vec2( aspect, 1.0 ) * 0.5 ); // 0 centre .. 1 corner
	vec3 col;
	if ( dofOn > 0.5 ) {
		// Gather depth of field. A tap counts only if its own blur radius reaches this pixel, so the sharp captain
		// does not bleed a halo into the blurred background.
		float c0 = cocPx( viewDist( suv ) );
		col = texture2D( tScene, suv ).rgb;
		if ( c0 > 0.6 ) {
			float wsum = 1.0;
			for ( int i = 0; i < 20; i ++ ) {
				float fi = float( i ) + 0.5;
				float r = sqrt( fi / 20.0 ) * c0;
				float a = fi * 2.39996;
				vec2 uv = suv + vec2( cos( a ), sin( a ) ) * r / resolution;
				float w = smoothstep( r - 1.0, r + 0.5, cocPx( viewDist( uv ) ) );
				col += texture2D( tScene, uv ).rgb * w;
				wsum += w;
			}
			col /= wsum;
		}
	} else if ( chroma > 0.0 ) {
		vec2 o = centered * edge * edge * chroma;
		col = vec3( texture2D( tScene, suv + o ).r, texture2D( tScene, suv ).g, texture2D( tScene, suv - o ).b );
	} else {
		col = texture2D( tScene, suv ).rgb;
	}
	if ( aoStrength > 0.0 ) {
		float fade = 1.0 - smoothstep( 50.0, 130.0, viewDist( suv ) );
		col *= mix( 1.0, texture2D( tAO, suv ).r, aoStrength * fade );
	}
	col += texture2D( tBloom, suv ).rgb * bloomStrength;
	col = ahoyGrade( NeutralToneMapping( col ) );
	col = shardDuotone( col, shard, time );
	vec4 o = sRGBTransferOETF( vec4( col, 1.0 ) );
	o.rgb *= shardVignette( vignette, shard, edge );
	float l = dot( o.rgb, vec3( 0.299, 0.587, 0.114 ) );
	float gt = shardGrainTime( shard, time ); // grain held at 12 fps in a shard: a film-stock feel
	o.rgb += ( hash( gl_FragCoord.xy + fract( gt * 7.31 ) * 917.0 ) - 0.5 ) * ( grain + shard * 0.05 ) * ( 0.35 + 2.6 * l * ( 1.0 - l ) );
	gl_FragColor = vec4( o.rgb, 1.0 );
}`;

// ───────── Bloom ─────────

class Bloom {
  private mips: THREE.WebGLRenderTarget[] = [];
  private quad = new FullScreenQuad();
  private pre: THREE.ShaderMaterial;
  private down: THREE.ShaderMaterial;
  private up: THREE.ShaderMaterial;
  threshold = 1.2;
  knee = 0.6;

  constructor(private levels: number) {
    const mk = (fs: string, extra: Record<string, THREE.IUniform> = {}) => new THREE.ShaderMaterial({
      vertexShader: QUAD_VS, fragmentShader: fs, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { tSrc: { value: null }, srcTexel: { value: new THREE.Vector2() }, ...extra },
    });
    this.pre = mk(BLOOM_PRE_FS, { threshold: { value: 1 }, knee: { value: 0.5 } });
    this.down = mk(BLOOM_DOWN_FS);
    this.up = mk(BLOOM_UP_FS, { weight: { value: 1 } });
    this.up.blending = THREE.CustomBlending;
    this.up.blendSrc = THREE.OneFactor;
    this.up.blendDst = THREE.OneFactor;
    for (let i = 0; i < levels; i++) {
      this.mips.push(new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter }));
    }
  }

  get texture(): THREE.Texture { return this.mips[0].texture; }

  setSize(w: number, h: number): void {
    let mw = Math.max(1, Math.floor(w / 2)), mh = Math.max(1, Math.floor(h / 2));
    for (const m of this.mips) { m.setSize(mw, mh); mw = Math.max(1, mw >> 1); mh = Math.max(1, mh >> 1); }
  }

  render(renderer: THREE.WebGLRenderer, src: THREE.Texture, srcW: number, srcH: number): void {
    const m = this.mips;
    this.pre.uniforms.tSrc.value = src;
    this.pre.uniforms.srcTexel.value.set(1 / srcW, 1 / srcH);
    this.pre.uniforms.threshold.value = this.threshold;
    this.pre.uniforms.knee.value = this.knee;
    this.pass(renderer, this.pre, m[0]);
    for (let i = 1; i < m.length; i++) {
      this.down.uniforms.tSrc.value = m[i - 1].texture;
      this.down.uniforms.srcTexel.value.set(1 / m[i - 1].width, 1 / m[i - 1].height);
      this.pass(renderer, this.down, m[i]);
    }
    // Upsample and add each coarser level onto the next finer one: m[0] ends up holding the sum of all levels.
    for (let i = m.length - 1; i > 0; i--) {
      this.up.uniforms.tSrc.value = m[i].texture;
      this.up.uniforms.srcTexel.value.set(1 / m[i].width, 1 / m[i].height);
      this.up.uniforms.weight.value = 1;
      this.pass(renderer, this.up, m[i - 1]);
    }
  }

  private pass(renderer: THREE.WebGLRenderer, mat: THREE.Material, target: THREE.WebGLRenderTarget): void {
    this.quad.material = mat;
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
  }

  dispose(): void {
    for (const m of this.mips) m.dispose();
    this.pre.dispose(); this.down.dispose(); this.up.dispose();
    this.quad.dispose();
  }
}

// ───────── High-quality stack ─────────

export interface PostFrame {
  lobby: boolean;
  /** World point the camera is framing (lobby: the captain) — the depth-of-field focus. */
  focus: THREE.Vector3;
  time: number;
  /** Cutscene look: 0..1 shard strength and the ripple transition progress (-1 = off). */
  shard: number;
  ripple: number;
}

class HighStack {
  private sceneRT: THREE.WebGLRenderTarget;
  private ldrRT: THREE.WebGLRenderTarget;
  private bloom = new Bloom(5);
  private gtao: GTAOPass;
  private smaa = new SMAAPass();
  private smaaRT: THREE.WebGLRenderTarget;
  private sharpen: THREE.ShaderMaterial;
  private sharpenQuad: FullScreenQuad;
  private output: THREE.RawShaderMaterial;
  private quad: FullScreenQuad;
  private w = 0;
  private h = 0;
  private dof = 0;

  /** MSAA sample count of the HDR scene target (fixed per instance; PostFx rebuilds the stack when it should change). */
  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, readonly samples: number) {
    const depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
    this.sceneRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthTexture, depthBuffer: true, samples });
    this.sceneRT.texture.name = 'post.scene';
    this.ldrRT = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
    this.ldrRT.texture.name = 'post.ldr';
    this.gtao = new GTAOPass(scene, camera, 1, 1, { depthTexture });
    this.gtao.output = GTAOPass.OUTPUT.Off;
    this.gtao.updateGtaoMaterial({ radius: 1.4, distanceExponent: 1.6, thickness: 1.2, scale: 1.0, samples: 8, distanceFallOff: 1, screenSpaceRadius: false });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 6 });
    this.smaa.renderToScreen = true;
    this.smaaRT = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
    this.smaaRT.texture.name = 'post.smaa';
    this.sharpen = new THREE.ShaderMaterial({
      vertexShader: QUAD_VS, fragmentShader: SHARPEN_FS, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { tSrc: { value: this.smaaRT.texture }, srcTexel: { value: new THREE.Vector2(1, 1) }, amount: { value: 0.3 } },
    });
    this.sharpenQuad = new FullScreenQuad(this.sharpen);
    this.output = new THREE.RawShaderMaterial({
      name: 'AhoyOutput', vertexShader: OUTPUT_VS, fragmentShader: OUTPUT_FS, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: {
        tScene: { value: this.sceneRT.texture }, tDepth: { value: depthTexture }, tBloom: { value: this.bloom.texture },
        tAO: { value: this.gtao.pdRenderTarget.texture }, resolution: { value: new THREE.Vector2(1, 1) },
        cameraNear: { value: 0.5 }, cameraFar: { value: 6000 }, time: { value: 0 }, toneMappingExposure: { value: 1 },
        bloomStrength: { value: 0.1 }, aoStrength: { value: 0.75 }, vignette: { value: 0.24 }, grain: { value: 0.022 },
        chroma: { value: 0.0035 }, dofOn: { value: 0 }, dofFocus: { value: 10 }, dofMaxPx: { value: 0 },
        shard: { value: 0 }, ripple: { value: -1 },
      },
    });
    this.quad = new FullScreenQuad(this.output);
  }

  private setSize(w: number, h: number): void {
    this.w = w; this.h = h;
    this.sceneRT.setSize(w, h);
    this.ldrRT.setSize(w, h);
    this.bloom.setSize(w, h);
    this.gtao.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
    this.smaa.setSize(w, h);
    this.smaaRT.setSize(w, h);
    (this.sharpen.uniforms.srcTexel.value as THREE.Vector2).set(1 / w, 1 / h);
    (this.output.uniforms.resolution.value as THREE.Vector2).set(w, h);
  }

  render(renderer: THREE.WebGLRenderer, renderScene: () => void, camera: THREE.PerspectiveCamera, frame: PostFrame, size: THREE.Vector2): void {
    if (size.x !== this.w || size.y !== this.h) this.setSize(size.x, size.y);
    const u = this.output.uniforms;
    const autoClear = renderer.autoClear;
    renderer.setRenderTarget(this.sceneRT);
    renderScene();
    renderer.autoClear = false;
    try {
      this.gtao.camera = camera;
      this.gtao.render(renderer, null as unknown as THREE.WebGLRenderTarget, this.sceneRT, 0, false);
      this.bloom.render(renderer, this.sceneRT.texture, this.w, this.h);
      // Depth of field eases in/out with the lobby so the mode switch is not a hard cut.
      this.dof += ((frame.lobby ? 1 : 0) - this.dof) * 0.08;
      if (this.dof < 0.01) this.dof = 0;
      u.cameraNear.value = camera.near;
      u.cameraFar.value = camera.far;
      u.time.value = frame.time;
      u.shard.value = frame.shard;
      u.ripple.value = frame.ripple;
      u.toneMappingExposure.value = renderer.toneMappingExposure;
      u.dofOn.value = this.dof > 0 ? 1 : 0;
      u.dofFocus.value = Math.max(1, camera.position.distanceTo(frame.focus));
      u.dofMaxPx.value = this.dof * 3.6 * (this.h / 800);
      renderer.setRenderTarget(this.ldrRT);
      this.quad.render(renderer);
      // SMAA into its own target, then the sharpening pass to the screen (or SMAA straight to the screen when sharpening is off).
      const sharp = sharpenEnabled();
      this.smaa.renderToScreen = !sharp;
      this.smaa.render(renderer, this.smaaRT, this.ldrRT, 0, false);
      if (sharp) {
        let dpr = 1; try { dpr = window.devicePixelRatio || 1; } catch { /* no window */ }
        this.sharpen.uniforms.amount.value = sharpenAmount(renderer.getPixelRatio(), dpr);
        renderer.setRenderTarget(null);
        this.sharpenQuad.render(renderer);
      }
    } finally {
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(null);
    }
  }

  dispose(): void {
    this.sceneRT.depthTexture?.dispose();
    this.sceneRT.dispose();
    this.ldrRT.dispose();
    this.bloom.dispose();
    this.gtao.dispose();
    this.smaa.dispose();
    this.smaaRT.dispose();
    this.sharpen.dispose();
    this.sharpenQuad.dispose();
    this.output.dispose();
    this.quad.dispose();
  }
}

// ───────── Shard look for low / medium ─────────

const LITE_FS = /* glsl */`
precision highp float;
uniform sampler2D tScene;
uniform vec2 resolution;
uniform float time;
uniform float shard;
uniform float ripple;
uniform float graded;
varying vec2 vUv;

#include <tonemapping_pars_fragment>
#include <colorspace_pars_fragment>
${SHARD_GLSL}

float hash( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}

void main() {
	vec2 suv = shardRipple( vUv, ripple, resolution );
	vec3 col = NeutralToneMapping( texture2D( tScene, suv ).rgb );
	if ( graded > 0.5 ) col = ahoyGrade( col );
	col = shardDuotone( col, shard, time );
	float aspect = resolution.x / resolution.y;
	float edge = length( ( suv - 0.5 ) * vec2( aspect, 1.0 ) ) / length( vec2( aspect, 1.0 ) * 0.5 );
	vec4 o = sRGBTransferOETF( vec4( col, 1.0 ) );
	o.rgb *= shardVignette( 0.0, shard, edge );
	float l = dot( o.rgb, vec3( 0.299, 0.587, 0.114 ) );
	float gt = shardGrainTime( shard, time );
	o.rgb += ( hash( gl_FragCoord.xy + fract( gt * 7.31 ) * 917.0 ) - 0.5 ) * ( shard * 0.05 ) * ( 0.35 + 2.6 * l * ( 1.0 - l ) );
	gl_FragColor = vec4( o.rgb, 1.0 );
}`;

/**
 * Low and medium have no output pass, so the cutscene shard look and ripple transition used to be high-only (with a
 * rough CSS filter standing in below it). While a cutscene asks for either, this draws the scene into one target and
 * runs the same shard functions as the high output pass over it. It costs one extra full-screen pass only during a
 * cutscene; the rest of the time low and medium render exactly as before.
 */
class ShardLite {
  private rt: THREE.WebGLRenderTarget;
  private mat: THREE.RawShaderMaterial;
  private quad: FullScreenQuad;
  private w = 0;
  private h = 0;

  constructor(hdr: boolean) {
    // Scene materials skip tone mapping when rendering to a target, so keep linear HDR where float targets exist.
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: true, samples: 4 });
    this.rt.texture.name = 'post.shardlite';
    this.mat = new THREE.RawShaderMaterial({
      name: 'AhoyShardLite', vertexShader: OUTPUT_VS, fragmentShader: LITE_FS, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: {
        tScene: { value: this.rt.texture }, resolution: { value: new THREE.Vector2(1, 1) }, time: { value: 0 },
        toneMappingExposure: { value: 1 }, shard: { value: 0 }, ripple: { value: -1 }, graded: { value: 0 },
      },
    });
    this.quad = new FullScreenQuad(this.mat);
  }

  render(renderer: THREE.WebGLRenderer, renderScene: () => void, frame: PostFrame, size: THREE.Vector2, graded: boolean): void {
    if (size.x !== this.w || size.y !== this.h) {
      this.w = size.x; this.h = size.y;
      this.rt.setSize(size.x, size.y);
      (this.mat.uniforms.resolution.value as THREE.Vector2).set(size.x, size.y);
    }
    const u = this.mat.uniforms;
    u.time.value = frame.time;
    u.shard.value = frame.shard;
    u.ripple.value = frame.ripple;
    u.graded.value = graded ? 1 : 0;
    u.toneMappingExposure.value = renderer.toneMappingExposure;
    renderer.setRenderTarget(this.rt);
    try {
      renderScene();
    } finally {
      renderer.setRenderTarget(null);
    }
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    try { this.quad.render(renderer); } finally { renderer.autoClear = autoClear; }
  }

  dispose(): void { this.rt.dispose(); this.mat.dispose(); this.quad.dispose(); }
}

// ───────── Controller ─────────

type Mode = 'direct' | 'graded' | 'stack';

export class PostFx {
  private stack: HighStack | null = null;
  private lite: ShardLite | null = null;
  private quality: Quality = 'low';
  private mode: Mode = 'direct';
  private size = new THREE.Vector2();
  private readonly hdrOk: boolean;

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera) {
    const ext = renderer.extensions;
    this.hdrOk = ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float');
  }

  setQuality(q: Quality): void { this.quality = q; }

  private desired(): Mode {
    if ((window as unknown as { __ahoyPostOff?: boolean }).__ahoyPostOff) return 'direct';
    if (this.quality === 'high' && this.hdrOk) return 'stack';
    if (this.quality === 'high' || this.quality === 'medium') return GRADE_AVAILABLE ? 'graded' : 'direct';
    return 'direct';
  }

  private setMode(m: Mode): void {
    if (m === this.mode) return;
    this.mode = m;
    if (m !== 'stack' && this.stack) { this.stack.dispose(); this.stack = null; }
    // Changing toneMapping recompiles the affected programs once (part of the quality-switch hitch).
    this.renderer.toneMapping = m === 'graded' ? THREE.CustomToneMapping : THREE.NeutralToneMapping;
  }

  /** Produce the frame. `renderScene` draws the main scene with the original renderer.render into the current target. */
  render(renderScene: () => void, camera: THREE.PerspectiveCamera, frame: PostFrame): void {
    this.setMode(this.desired());
    if (this.mode !== 'stack') {
      // Low / medium: a plain render, except while a cutscene wants the shard look or the ripple transition.
      if (frame.shard > 0.001 || frame.ripple >= 0) {
        if (!this.lite) this.lite = new ShardLite(this.hdrOk);
        this.renderer.getDrawingBufferSize(this.size);
        this.lite.render(this.renderer, renderScene, frame, this.size, this.mode === 'graded');
      } else {
        if (this.lite) { this.lite.dispose(); this.lite = null; }
        renderScene();
      }
      return;
    }
    if (this.lite) { this.lite.dispose(); this.lite = null; }
    // Anti-aliasing is SMAA only: MSAA ×4 on the HDR target measured ~4 ms (lobby) to ~20 ms (busy sea) extra on an
    // Intel UHD 630 at 1280×800 for little visible gain over SMAA. `window.__ahoyPostSamples = 4` re-enables it to compare.
    const forced = (window as unknown as { __ahoyPostSamples?: number }).__ahoyPostSamples;
    const samples = typeof forced === 'number' ? forced : 0;
    if (this.stack && this.stack.samples !== samples) { this.stack.dispose(); this.stack = null; }
    if (!this.stack) this.stack = new HighStack(this.scene, this.camera, samples);
    this.renderer.getDrawingBufferSize(this.size);
    this.stack.render(this.renderer, renderScene, camera, frame, this.size);
  }
}

// ───────── Hook ─────────

export interface PostFxDeps {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  store: Store;
  quality: { onChange(fn: (preset: unknown, q: Quality) => void): void };
  /** Camera rig focus point (your ship at sea, the captain in the lobby). */
  focus: () => THREE.Vector3;
  /** Runs right before the scene is drawn (inside the post pipeline, with the draw's own render target set): used by the shader warm-up. */
  beforeScene?: () => void;
  /** Effect delay (ms) so camera jolts land with the visible muzzle flash / hit. */
  delayMs: () => number;
  /** Cutscene look for this frame, and whether combat camera shake should be suspended while one plays. */
  cutscene?: () => { shard: number; ripple: number; active: boolean };
}

/**
 * Install post-processing and camera feel. Wraps renderer.render: a call that draws `scene` to the screen becomes
 * [camera fx offset] → post pipeline → [restore camera]. All other renders (passes, PMREM, previews) pass through.
 */
export function installPostFx(d: PostFxDeps): PostFx {
  const { renderer, scene, store } = d;
  const post = new PostFx(renderer, scene, d.camera);
  const camFx = new CameraFx();
  d.quality.onChange((_p, q) => post.setQuality(q));
  store.onEvent((e) => {
    if (store.mode !== 'sea') return;
    const f = d.focus();
    camFx.push(e, { ownShipId: store.snapshot?.you?.shipId ?? null, playerId: store.playerId, focus: { x: f.x, z: f.z } }, performance.now(), d.delayMs());
  });

  const original = renderer.render.bind(renderer);
  const start = performance.now();
  let last = start;
  let inside = false;
  let lastMode = store.mode;
  renderer.render = (s: THREE.Object3D, c: THREE.Camera) => {
    if (inside || s !== scene || !(c instanceof THREE.PerspectiveCamera) || renderer.getRenderTarget() !== null) { original(s, c); return; }
    inside = true;
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    if (store.mode !== lastMode) { lastMode = store.mode; camFx.clear(); }
    const focus = d.focus();
    const cut = d.cutscene?.() ?? { shard: 0, ripple: -1, active: false };
    camFx.update(now, dt);
    if (!cut.active) camFx.apply(c, focus);
    try {
      post.render(() => { d.beforeScene?.(); original(s, c); }, c, { lobby: store.mode === 'lobby', focus, time: (now - start) / 1000, shard: cut.shard, ripple: cut.ripple });
    } finally {
      camFx.restore(c);
      inside = false;
    }
  };
  return post;
}
