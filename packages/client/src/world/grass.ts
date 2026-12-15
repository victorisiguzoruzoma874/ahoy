// Island grass (Development Update 04): short natural grass in dense, irregular clusters with gaps, thin and dry patches,
// bare soil and occasional tall tufts, following the drawn terrain. Visual only (no collision, no gameplay effect).
//
// How it is built:
//  * One CLUMP geometry (a handful of tapered, curved blades) instanced thousands of times: every clump has its own
//    position, yaw, height, spread and colour, so no two read as copies.
//  * WHERE it grows comes from the terrain's own cover masks (islands.ts terrainColor → TerrainGrid.cover): no grass on
//    sand, stone, gravel or mud, thin over bare soil, none on steep faces, paths, floors of buildings or the cores of
//    sites; cluster noise at two scales makes the clumps and the gaps, a slow 'meadow' noise makes thick and thin areas.
//  * It is laid out in CELLS (GRASS_CELL m squares) around the camera, built a few per frame and dropped when far. Each
//    cell's clumps are sorted by a random rank: the CPU draws only the share its distance needs (InstancedMesh.count),
//    and the vertex shader shrinks clumps smoothly as their rank crosses the share at their own distance, widening the
//    survivors, so density thins with distance without popping. Beyond the far radius the terrain colour carries on.
//  * The blades sway with the island's wind (the same uniforms as the trees) and part around the player.
import * as THREE from 'three';
import { hash, islandLayout, noise2, type IslandDef } from '@ahoy/shared';
import type { Quality } from '../state/store';
import type { WindUniforms } from './islandweather';
import { GROUND_CHANNELS, gridHeight, gridSample, type TerrainGrid } from './islands';
import { ANISOTROPY } from './quality';

/** Cell size (m). */
export const GRASS_CELL = 32;

export interface GrassQuality {
  /** Blade cards per clump. */
  blades: number;
  /** Jittered-grid spacing of clump candidates (m). */
  spacing: number;
  /** Full density out to `near` m, thinning to nothing at `far` m (camera distance). */
  near: number; far: number;
  /** Share of clumps still drawn just inside `far` (the survivors are widened). */
  farShare: number;
  /** Cells built per frame at most. */
  buildPerFrame: number;
}

export const GRASS_QUALITY: Record<Quality, GrassQuality> = {
  low: { blades: 2, spacing: 0.5, near: 8, far: 30, farShare: 0.22, buildPerFrame: 1 },
  medium: { blades: 3, spacing: 0.42, near: 13, far: 50, farShare: 0.16, buildPerFrame: 2 },
  high: { blades: 3, spacing: 0.36, near: 18, far: 72, farShare: 0.13, buildPerFrame: 2 },
};

const sm = (a: number, b: number, v: number): number => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Share of a cell's clumps wanted at camera distance `d` (matches the shader's curve). */
export function grassShare(q: GrassQuality, d: number): number {
  if (d >= q.far) return 0;
  const t = sm(q.near, q.far, d);
  return 1 - t * (1 - q.farShare);
}

// ───────── Geometry ─────────

/**
 * One clump: `cards` vertical cards crossed around the centre (each 2 segments tall so the wind can bend it), textured
 * with many blades (grassTexture) and cut out by alpha. Unit height (the instance scales it), ~0.55 m wide at scale 1.
 * Attributes: position, uv, normal (pointing at the sky: lawn-like shading from both sides), color (dark root → light
 * tip) and aTip (0 root .. 1 tip) for the wind. 4 triangles per card.
 */
export function clumpGeometry(cards: number, seed = 7): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], nor: number[] = [], col: number[] = [], tip: number[] = [], idx: number[] = [];
  const SEG = 2;
  for (let c = 0; c < cards; c++) {
    const r = (k: number) => hash(c, k, seed);
    const yaw = (c / cards) * Math.PI + (r(1) - 0.5) * 0.5;
    const half = 0.24 + r(2) * 0.08, h = 0.9 + r(3) * 0.2;
    const ox = (r(4) - 0.5) * 0.08, oz = (r(5) - 0.5) * 0.08;
    const ax = Math.cos(yaw), az = Math.sin(yaw);
    // Each card samples its own horizontal slice of the texture so the crossed cards do not repeat each other.
    const u0 = r(6) * 0.5, u1 = u0 + 0.5;
    const lean = (r(7) - 0.5) * 0.12;
    const base = pos.length / 3;
    for (let sgm = 0; sgm <= SEG; sgm++) {
      const t = sgm / SEG;
      for (const side of [-1, 1]) {
        const lx = ox + ax * half * side + -az * lean * t * t, lz = oz + az * half * side + ax * lean * t * t;
        pos.push(lx, h * t, lz);
        uv.push(side < 0 ? u0 : u1, t);
        nor.push(0, 1, 0);
        const shade = 0.62 + 0.5 * t;
        col.push(shade, shade, shade * (0.94 - t * 0.06));
        tip.push(t);
      }
    }
    for (let sgm = 0; sgm < SEG; sgm++) {
      const i = base + sgm * 2;
      idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aTip', new THREE.Float32BufferAttribute(tip, 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

let bladeTex: THREE.Texture | null = null;
/**
 * The blade texture (drawn once at start-up, no asset): ~26 tapered, gently curving blades of different heights and
 * shades on a transparent background, densest and tallest in the middle so the card edges never read as a rectangle.
 * Grey-green (the instance colour tints it). Alpha-tested in the material.
 */
export function grassTexture(): THREE.Texture {
  if (bladeTex) return bladeTex;
  const W = 256, H = 128;
  const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  if (!canvas) { bladeTex = new THREE.Texture(); return bladeTex; }
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  for (let i = 0; i < 26; i++) {
    const r = (k: number) => hash(i, k, 77);
    const x = 10 + r(1) * (W - 20);
    const centre = 1 - Math.abs(x / W - 0.5) * 1.5;
    const h = H * (0.35 + 0.62 * r(2) * (0.45 + 0.55 * centre));
    const w = 3.2 + r(3) * 3.4;
    const lean = (r(4) - 0.5) * 26;
    const g = 150 + Math.floor(r(5) * 80);
    ctx.fillStyle = `rgb(${Math.floor(g * 0.86)},${g},${Math.floor(g * 0.62)})`;
    ctx.beginPath();
    ctx.moveTo(x - w / 2, H);
    ctx.quadraticCurveTo(x - w / 2 + lean * 0.3, H - h * 0.55, x + lean, H - h);
    ctx.quadraticCurveTo(x + w / 2 + lean * 0.3, H - h * 0.55, x + w / 2, H);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = ANISOTROPY;
  bladeTex = tex;
  return tex;
}

// ───────── Material ─────────

export interface GrassUniforms {
  /** (near, far, farShare, widen) of the distance fade. */
  uLod: { value: THREE.Vector4 };
  /** Player position (xyz) and push strength (w) for blades parting around the walker. */
  uPush: { value: THREE.Vector4 };
}

const GRASS_PROJECT = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  vec4 gBase = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float gDist = distance(cameraPosition.xz, gBase.xz);
  float gT = smoothstep(uLod.x, uLod.y, gDist);
  float gShare = (1.0 - gT * (1.0 - uLod.z)) * step(gDist, uLod.y);
  // Clumps whose rank is above the share at their own distance shrink away (no popping); survivors widen to keep cover.
  float gKeep = smoothstep(aRank, aRank + 0.06, gShare);
  vec3 gP = transformed;
  gP.xz *= 1.0 + gT * uLod.w;
  gP *= gKeep;
  vec4 gW = modelMatrix * instanceMatrix * vec4(gP, 1.0);
  float gH = max(0.0, gW.y - gBase.y);
  // Wind: slow gusts rolling across the island, a quicker shiver, bending more toward the tip.
  float gPh = gBase.x * 0.21 + gBase.z * 0.17;
  float gGust = sin(uWindTime * 1.6 + gPh - dot(gBase.xz, uWind.xy) * 0.08) * 0.55 + sin(uWindTime * 3.3 + gPh * 1.9) * 0.25 + 0.55;
  float gBend = aTip * aTip * gH * (0.18 + uWind.z * 2.2) * gGust;
  gW.xz += uWind.xy * gBend;
  gW.x += sin(uWindTime * 7.0 + gPh * 3.0 + aTip * 2.0) * 0.012 * aTip;
  // Part around the walker.
  vec2 gD = gW.xz - uPush.xz;
  float gL = length(gD);
  float gPush = (1.0 - smoothstep(0.25, 1.2, gL)) * aTip * uPush.w * step(abs(gW.y - uPush.y), 2.0);
  gW.xz += (gD / max(gL, 0.001)) * gPush * 0.32;
  gW.y -= gPush * gH * 0.35;
  gW.y -= abs(gBend) * 0.12;
  mvPosition = viewMatrix * gW;
#else
  mvPosition = modelViewMatrix * mvPosition;
#endif
gl_Position = projectionMatrix * mvPosition;
`;

/** Grass material: lit (shadows, sun colour, night), vertex + instance colours, wind and distance fade in the vertex shader. */
export function grassMaterial(wind: WindUniforms, u: GrassUniforms): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, side: THREE.DoubleSide, map: grassTexture(), alphaTest: 0.42 });
  m.customProgramCacheKey = () => 'ahoy-grass';
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = wind.uTime;
    shader.uniforms.uWind = wind.uWind;
    shader.uniforms.uLod = u.uLod;
    shader.uniforms.uPush = u.uPush;
    shader.vertexShader = `uniform float uWindTime;\nuniform vec3 uWind;\nuniform vec4 uLod;\nuniform vec4 uPush;\nattribute float aTip;\nattribute float aRank;\n${shader.vertexShader
      .replace('#include <project_vertex>', GRASS_PROJECT)}`;
    // Both faces of a card are lit like the sky-facing ground (no back-face flip to a dark underside).
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n  normal = normalize( vNormal );');
  };
  return m;
}

// ───────── Placement ─────────

export interface GrassClump { x: number; y: number; z: number; yaw: number; size: number; h: number; r: number; g: number; b: number; rank: number }

/** What grass must keep off, near one cell: paths (segments), building and site footprints (circles), plazas. */
interface Keepouts {
  segs: { ax: number; az: number; bx: number; bz: number; hw: number }[];
  circles: { x: number; z: number; r: number }[];
  plazas: { x: number; z: number; r: number }[];
}

const FRESH = new THREE.Color('#79a846'), DARK = new THREE.Color('#3f6b2c'), YELLOW = new THREE.Color('#a3a650'),
  DRY = new THREE.Color('#b4a565'), BROWNISH = new THREE.Color('#8e7f4e');
const _c = new THREE.Color(), _t = new THREE.Color();

function segDist(px: number, pz: number, s: Keepouts['segs'][number]): number {
  const vx = s.bx - s.ax, vz = s.bz - s.az, l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - s.ax) * vx + (pz - s.az) * vz) / l2)) : 0;
  return Math.hypot(px - (s.ax + vx * t), pz - (s.az + vz * t));
}

/**
 * The clumps of one cell (world square [x0, x0 + GRASS_CELL) × [z0, z0 + GRASS_CELL)), deterministic, sorted by rank.
 * Pure apart from reading the grid, so it can be unit-tested.
 */
export function grassClumps(def: IslandDef, grid: TerrainGrid, x0: number, z0: number, q: GrassQuality, keep: Keepouts): GrassClump[] {
  const out: GrassClump[] = [];
  grassClumpRows(def, grid, x0, z0, q, keep, 0, Math.floor(GRASS_CELL / q.spacing), out);
  out.sort((a, b) => a.rank - b.rank);
  return out;
}

/** Rows [i0, i1) of a cell's candidate grid appended to `out` (unsorted): the same clumps `grassClumps` yields, so a cell can be generated a few rows per frame. */
export function grassClumpRows(def: IslandDef, grid: TerrainGrid, x0: number, z0: number, q: GrassQuality, keep: Keepouts, i0: number, i1: number, out: GrassClump[]): void {
  const s = def.seed, sp = q.spacing, n = Math.floor(GRASS_CELL / sp);
  const ci = Math.round(x0 / GRASS_CELL), cj = Math.round(z0 / GRASS_CELL);
  const ch = (k: number, x: number, z: number) => gridSample(grid, grid.cover, GROUND_CHANNELS, k, x, z);
  for (let i = i0; i < Math.min(n, i1); i++) for (let j = 0; j < n; j++) {
    const hk = (k: number) => hash(ci * 4096 + i, cj * 4096 + j, s * 31 + k);
    const x = x0 + (i + 0.15 + 0.7 * hk(1)) * sp, z = z0 + (j + 0.15 + 0.7 * hk(2)) * sp;
    const y = gridHeight(grid, x, z);
    if (!(y > 0.6)) continue;
    const sand = ch(0, x, z), rocky = ch(5, x, z), gravel = ch(6, x, z);
    if (sand > 0.85 || rocky > 0.8 || gravel > 0.8) continue;
    const slope = gridSample(grid, grid.slopes, 1, 0, x, z);
    const dry = ch(1, x, z), lush = ch(2, x, z), soil = ch(3, x, z), mud = ch(4, x, z);
    let cover = (1 - sand) * (1 - sand) * (1 - Math.min(1, rocky * 1.25)) * (1 - gravel) * (1 - mud * 0.92) * (1 - soil * 0.82) * (1 - sm(0.42, 0.62, slope));
    if (cover <= 0.02) continue;
    // Clusters and gaps (two scales), and thick/thin stretches (slow 'meadow' noise; lush ground is thicker).
    const cl = sm(0.3, 0.62, noise2(x / 3.6, z / 3.6, s + 301)) * 0.72 + sm(0.32, 0.72, noise2(x / 1.5, z / 1.5, s + 302)) * 0.38;
    const meadow = 0.45 + 0.75 * noise2(x / 27, z / 27, s + 303) + lush * 0.25 - dry * 0.15;
    cover *= cl * meadow;
    // Keep-outs: paths (worn, with a sparse verge), building and site footprints, trampled plazas.
    for (const g of keep.segs) { const d = segDist(x, z, g); if (d < g.hw + 1.1) cover *= sm(g.hw - 0.1, g.hw + 1.1, d); }
    for (const c of keep.circles) if (Math.abs(x - c.x) < c.r && Math.abs(z - c.z) < c.r && Math.hypot(x - c.x, z - c.z) < c.r) { cover = 0; break; }
    for (const p of keep.plazas) { const d = Math.hypot(x - p.x, z - p.z); if (d < p.r) cover *= 0.2 + 0.8 * sm(p.r * 0.4, p.r, d); }
    if (hk(3) >= cover) continue;
    // Mostly short grass; occasional taller tufts where the meadow noise is high (and in drier, unmown ground).
    const tallZone = sm(0.62, 0.8, noise2(x / 8, z / 8, s + 305) + dry * 0.12);
    const tall = hk(4) < tallZone * 0.45;
    const h = tall ? 0.5 + 0.45 * hk(5) : (0.12 + 0.24 * Math.pow(hk(5), 1.7)) * (0.8 + 0.45 * lush) * (1 - soil * 0.35);
    // Colour: fresh / dark / yellow-green / dry, by the ground's own patches and a per-clump wobble; blended toward the
    // terrain colour beneath so grass and ground read as one surface.
    const tone = noise2(x / 6, z / 6, s + 306);
    _c.copy(FRESH).lerp(DARK, sm(0.35, 0.8, tone) * 0.7 + lush * 0.25);
    _c.lerp(YELLOW, sm(0.55, 0.85, noise2(x / 11, z / 11, s + 307)) * 0.55 + (tall ? 0.25 : 0));
    _c.lerp(DRY, dry * 0.75);
    if (soil > 0.3 || mud > 0.3) _c.lerp(BROWNISH, Math.max(soil, mud) * 0.45);
    const gi = Math.floor((x - grid.ox) / grid.size), gj = Math.floor((z - grid.oz) / grid.size), vi = (gj * (grid.n + 1) + gi) * 3;
    _t.setRGB(grid.colors[vi], grid.colors[vi + 1], grid.colors[vi + 2]);
    _c.lerp(_t, 0.3).multiplyScalar(0.92 + hk(6) * 0.18);
    out.push({ x, y: y - 0.02, z, yaw: hk(7) * Math.PI * 2, size: 0.75 + 0.6 * hk(8), h, r: _c.r, g: _c.g, b: _c.b, rank: hk(9) });
  }
}

/** Keep-outs of one island near a square (the layout's paths, buildings, sites and plazas within `pad` m). */
function keepoutsNear(def: IslandDef, x0: number, z0: number, x1: number, z1: number, pad = 4): Keepouts {
  const lay = islandLayout(def);
  const inBox = (x: number, z: number, r: number) => x + r > x0 - pad && x - r < x1 + pad && z + r > z0 - pad && z - r < z1 + pad;
  const k: Keepouts = { segs: [], circles: [], plazas: [] };
  for (const p of lay.paths) for (let i = 1; i < p.points.length; i++) {
    const a = p.points[i - 1], b = p.points[i];
    if (Math.max(a.x, b.x) + p.width < x0 - pad || Math.min(a.x, b.x) - p.width > x1 + pad || Math.max(a.z, b.z) + p.width < z0 - pad || Math.min(a.z, b.z) - p.width > z1 + pad) continue;
    k.segs.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z, hw: p.width / 2 });
  }
  for (const s of lay.settlements) {
    if (inBox(s.x, s.z, s.radius)) k.plazas.push({ x: s.x, z: s.z, r: s.radius * (s.kind === 'village' ? 0.55 : 0.45) });
    for (const b of s.buildings) { const r = Math.max(b.w, b.d) * 0.62 + 0.3; if (inBox(b.x, b.z, r)) k.circles.push({ x: b.x, z: b.z, r }); }
  }
  for (const p of lay.pois) {
    for (const so of p.solids) if (inBox(so.x, so.z, so.r + 0.4)) k.circles.push({ x: so.x, z: so.z, r: so.r + 0.4 });
    if (p.kind === 'cave' && inBox(p.x, p.z, p.radius)) k.circles.push({ x: p.x, z: p.z, r: p.radius * 0.7 });
  }
  return k;
}

// ───────── Field (one island) ─────────

interface Cell { key: string; x0: number; z0: number; mesh: THREE.InstancedMesh | null; total: number; lastUsed: number }
/** A cell being generated a few rows per frame (nothing is drawn for it until it is complete). */
interface Job { key: string; x0: number; z0: number; row: number; out: GrassClump[]; keep: Keepouts; d: number }
/** Generation work per frame (ms of the main thread) and rows per slice: the nearest missing cell is served first. */
export const GRASS_BUDGET_MS = 2.5;
const ROWS_PER_SLICE = 6;
/** Finished cells kept after they leave range (their clumps, not their meshes) so walking back costs no generation. */
const CLUMP_CACHE = 36;

/**
 * The grass of one island: cells around the camera built on demand (a few per frame), their draw count set by distance
 * each frame, far ones disposed. Add `group` under the island's group (it is placed in world coordinates and undoes
 * the island offset).
 */
export class GrassField {
  readonly group = new THREE.Group();
  private cells = new Map<string, Cell>();
  private q: GrassQuality;
  private geo: THREE.BufferGeometry;
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms: GrassUniforms;
  private frame = 0;
  private jobs = new Map<string, Job>();
  private clumpCache = new Map<string, GrassClump[]>();
  private want: { key: string; x0: number; z0: number; d: number }[] = [];
  private wantAt = { x: Infinity, z: Infinity };
  /** Generation statistics for the perf harness. */
  readonly stats = { cellsBuilt: 0, cacheHits: 0, genMs: 0, slices: 0 };
  private m4 = new THREE.Matrix4(); private qn = new THREE.Quaternion(); private v3 = new THREE.Vector3(); private s3 = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0); private col = new THREE.Color();

  constructor(private def: IslandDef, private grid: TerrainGrid, quality: Quality, wind: WindUniforms) {
    this.q = GRASS_QUALITY[quality];
    this.geo = clumpGeometry(this.q.blades, def.seed);
    this.uniforms = { uLod: { value: new THREE.Vector4(this.q.near, this.q.far, this.q.farShare, 1.1) }, uPush: { value: new THREE.Vector4(0, -999, 0, 0) } };
    this.material = grassMaterial(wind, this.uniforms);
    this.group.name = `grass:${def.id}`;
    this.group.position.set(-def.x, 0, -def.z); // the island group sits at (def.x, 0, def.z); cells are in world coordinates
  }

  /** Clumps drawn this frame (all cells). */
  get drawn(): number { let n = 0; for (const c of this.cells.values()) if (c.mesh?.visible) n += c.mesh.count; return n; }

  /** Per frame: `cam` = camera position, `walker` = the player's position on foot (or null). */
  update(cam: THREE.Vector3, walker: THREE.Vector3 | null): void {
    this.frame++;
    const q = this.q, def = this.def;
    this.uniforms.uPush.value.set(walker?.x ?? 0, walker?.y ?? -999, walker?.z ?? 0, walker ? 1 : 0);
    const far = q.far;
    // Nothing to do while the camera is well away from this island's land.
    const reach = def.radius * 1.3 + far;
    if (Math.hypot(cam.x - def.x, cam.z - def.z) > reach) { this.dropAll(); this.group.visible = false; return; }
    this.group.visible = true;
    // The wanted cells (sorted nearest first) only change when the camera has moved a little: not recomputed every frame.
    if (Math.hypot(cam.x - this.wantAt.x, cam.z - this.wantAt.z) > 0.75) { this.wantAt.x = cam.x; this.wantAt.z = cam.z; this.refreshWant(cam, far); }
    const t0 = performance.now();
    let spent = 0, started = 0;
    for (const w of this.want) {
      let c = this.cells.get(w.key);
      if (!c) {
        // Not built yet: serve from the clump cache, else generate a few rows this frame (nearest first, within the time budget).
        const cached = this.clumpCache.get(w.key);
        if (cached) { this.clumpCache.delete(w.key); this.clumpCache.set(w.key, cached); this.stats.cacheHits++; c = this.finish(w.key, w.x0, w.z0, cached); }
        else if (spent < GRASS_BUDGET_MS && (started < q.buildPerFrame + 1)) {
          let job = this.jobs.get(w.key);
          if (!job) {
            if (this.rejects(w.x0, w.z0)) { c = this.finish(w.key, w.x0, w.z0, []); }
            else { job = { key: w.key, x0: w.x0, z0: w.z0, row: 0, out: [], keep: keepoutsNear(this.def, w.x0, w.z0, w.x0 + GRASS_CELL, w.z0 + GRASS_CELL), d: w.d }; this.jobs.set(w.key, job); }
          }
          if (job) {
            const n = Math.floor(GRASS_CELL / q.spacing);
            while (job.row < n && spent < GRASS_BUDGET_MS) {
              const s0 = performance.now();
              grassClumpRows(this.def, this.grid, job.x0, job.z0, q, job.keep, job.row, job.row + ROWS_PER_SLICE, job.out);
              job.row += ROWS_PER_SLICE; this.stats.slices++;
              spent += performance.now() - s0;
            }
            started++;
            if (job.row >= n) { job.out.sort((a, b) => a.rank - b.rank); this.jobs.delete(job.key); c = this.finish(job.key, job.x0, job.z0, job.out); }
          }
        }
        if (!c) continue;
      }
      c.lastUsed = this.frame;
      if (c.mesh) {
        const share = grassShare(q, w.d);
        c.mesh.count = Math.min(c.total, Math.ceil(c.total * Math.min(1, share + 0.07)));
        c.mesh.visible = c.mesh.count > 0;
      }
    }
    this.stats.genMs += performance.now() - t0;
    // Jobs for cells that left the wanted ring are abandoned.
    if (this.jobs.size) { const keep = new Set(this.want.map(w => w.key)); for (const k of this.jobs.keys()) if (!keep.has(k)) this.jobs.delete(k); }
    // Drop cells that have been out of range for a while (a little hysteresis so turning around does not rebuild).
    for (const [k, c] of this.cells) if (this.frame - c.lastUsed > 90) this.dispose(k, c);
  }

  private refreshWant(cam: THREE.Vector3, far: number): void {
    const cx0 = Math.floor((cam.x - far) / GRASS_CELL), cx1 = Math.floor((cam.x + far) / GRASS_CELL);
    const cz0 = Math.floor((cam.z - far) / GRASS_CELL), cz1 = Math.floor((cam.z + far) / GRASS_CELL);
    const want: { key: string; x0: number; z0: number; d: number }[] = [];
    for (let i = cx0; i <= cx1; i++) for (let j = cz0; j <= cz1; j++) {
      const x0 = i * GRASS_CELL, z0 = j * GRASS_CELL;
      const nx = Math.max(x0, Math.min(cam.x, x0 + GRASS_CELL)), nz = Math.max(z0, Math.min(cam.z, z0 + GRASS_CELL));
      const d = Math.hypot(cam.x - nx, cam.z - nz);
      if (d >= far) continue;
      want.push({ key: `${i},${j}`, x0, z0, d });
    }
    want.sort((a, b) => a.d - b.d);
    this.want = want;
  }

  /** A cell with no dry land at its corners and centre (and far from the island) has no grass. */
  private rejects(x0: number, z0: number): boolean {
    const def = this.def;
    const probe = [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]].some(([a, b]) => gridHeight(this.grid, x0 + a * GRASS_CELL, z0 + b * GRASS_CELL) > 0.4);
    return !probe && Math.hypot(x0 + GRASS_CELL / 2 - def.x, z0 + GRASS_CELL / 2 - def.z) > def.radius * 1.25;
  }

  /** The cell from its sorted clumps: one InstancedMesh (matrices, colours and the per-clump rank), bounds for culling. */
  private finish(key: string, x0: number, z0: number, clumps: GrassClump[]): Cell {
    const cell = this.build(key, x0, z0, clumps);
    this.stats.cellsBuilt++;
    if (clumps.length) { this.clumpCache.delete(key); this.clumpCache.set(key, clumps); while (this.clumpCache.size > CLUMP_CACHE) this.clumpCache.delete(this.clumpCache.keys().next().value as string); }
    return cell;
  }

  private build(key: string, x0: number, z0: number, clumps: GrassClump[]): Cell {
    const cell: Cell = { key, x0, z0, mesh: null, total: 0, lastUsed: this.frame };
    this.cells.set(key, cell);
    if (!clumps.length) return cell;
    const im = new THREE.InstancedMesh(this.geo, this.material, clumps.length);
    const rank = new Float32Array(clumps.length);
    clumps.forEach((c, i) => {
      this.qn.setFromAxisAngle(this.up, c.yaw);
      this.m4.compose(this.v3.set(c.x, c.y, c.z), this.qn, this.s3.set(c.size, c.h, c.size));
      im.setMatrixAt(i, this.m4);
      im.setColorAt(i, this.col.setRGB(c.r, c.g, c.b));
      rank[i] = c.rank;
    });
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    // Per-instance rank as an instanced attribute on a light geometry wrapper (the clump geometry itself is shared).
    const g = new THREE.BufferGeometry();
    g.index = this.geo.index;
    for (const name of ['position', 'uv', 'normal', 'color', 'aTip'] as const) g.setAttribute(name, this.geo.getAttribute(name));
    g.setAttribute('aRank', new THREE.InstancedBufferAttribute(rank, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(x0 + GRASS_CELL / 2, clumps[0].y, z0 + GRASS_CELL / 2), GRASS_CELL * 0.75 + 20);
    im.geometry = g;
    // The cell's bounds for frustum culling (instances are in world coordinates; the group undoes the island offset).
    im.frustumCulled = true;
    im.boundingSphere = g.boundingSphere.clone();
    im.receiveShadow = true;
    im.castShadow = false;
    im.userData.skipAutoShadow = true;
    im.matrixAutoUpdate = false;
    im.updateMatrix();
    this.group.add(im);
    cell.mesh = im; cell.total = clumps.length;
    return cell;
  }

  private dispose(key: string, c: Cell): void {
    if (c.mesh) {
      c.mesh.removeFromParent();
      // Frees this cell's rank buffer (the shared clump attributes are re-uploaded on next use: a few hundred bytes).
      c.mesh.geometry.dispose();
      c.mesh.dispose();
    }
    this.cells.delete(key);
  }

  private dropAll(): void { for (const [k, c] of this.cells) this.dispose(k, c); this.jobs.clear(); this.wantAt.x = Infinity; }

  destroy(): void {
    this.dropAll();
    this.geo.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }
}
