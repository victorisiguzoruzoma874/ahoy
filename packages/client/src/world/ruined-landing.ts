// The ruined landing of Whisper Steps: the merchant's storehouse half fallen in, a pier with missing boards and rotten posts,
// and the castaway's low campfire. Pure Mesher recipes in building-local coordinates (+X across the front, +Z toward the
// door, +Y up), deterministic from the building id; settlements.ts calls them for the haunted island only.
import type { Building } from '@ahoy/shared';
import { hashStr, type Mesher } from './mesher';
import type { BuildOut, Detail } from './settlements';

export const HAUNTED_ISLAND = 'rumour_rock';

const GREY = ['#6f685d', '#5f594f', '#7a7366', '#524c43'];
const DARK = '#2e2a24', ASH = '#4b4a47', STONE = '#6e6a62', STONE_DARK = '#4e4a44';
const pick = <T,>(arr: readonly T[], h: number): T => arr[Math.min(arr.length - 1, Math.floor(h * arr.length))];

/** A box whose top is sheared by (lx, lz): a plank leaning, a post canted over. */
function leanBox(m: Mesher, x: number, y: number, z: number, w: number, h: number, d: number, lx: number, lz: number, color: string, top = color): void {
  const x0 = x - w / 2, x1 = x + w / 2, z0 = z - d / 2, z1 = z + d / 2, y0 = y, y1 = y + h;
  m.quad([x0 + lx, y1, z1 + lz], [x1 + lx, y1, z1 + lz], [x1 + lx, y1, z0 + lz], [x0 + lx, y1, z0 + lz], top);
  m.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], color);
  m.quad([x1, y0, z1], [x1 + lx, y1, z1 + lz], [x0 + lx, y1, z1 + lz], [x0, y0, z1], color);
  m.quad([x0, y0, z0], [x0 + lx, y1, z0 + lz], [x1 + lx, y1, z0 + lz], [x1, y0, z0], color);
  m.quad([x1, y0, z0], [x1 + lx, y1, z0 + lz], [x1 + lx, y1, z1 + lz], [x1, y0, z1], color);
  m.quad([x0, y0, z1], [x0 + lx, y1, z1 + lz], [x0 + lx, y1, z0 + lz], [x0, y0, z0], color);
}

/** A roof strip visible from above and below (the inside shows through the holes). */
function slab(m: Mesher, a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number], top: string, under: string): void {
  m.quad(a, b, c, d, top);
  m.quad(d, c, b, a, under);
}

/** A row of vertical planks along a wall from (x0, z0) to (x1, z1): ragged heights, gaps, the whole wall leaning by `lean` m at the top. */
function plankWall(m: Mesher, id: string, salt: number, x0: number, z0: number, x1: number, z1: number, height: number, lean: [number, number], gapChance: number, d: Detail): void {
  const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(2, Math.round(len / 0.34));
  const dx = (x1 - x0) / len, dz = (z1 - z0) / len;
  for (let i = 0; i < n; i++) {
    const h = hashStr(`${id}.w${salt}.${i}`);
    if (h < gapChance) continue;
    const t = (i + 0.5) / n, cx = x0 + (x1 - x0) * t, cz = z0 + (z1 - z0) * t;
    const hh = height * (0.3 + 0.7 * hashStr(`${id}.w${salt}.${i}`, 3));
    const sway = (hashStr(`${id}.w${salt}.${i}`, 5) - 0.5) * 0.35;
    const col = pick(GREY, hashStr(`${id}.w${salt}.${i}`, 6));
    // Tall planks lean with the wall; short ones are stumps.
    const k = hh / height;
    const w = len / n * 0.88;
    leanBox(m, cx, 0.35, cz, Math.abs(dz) > Math.abs(dx) ? 0.1 : w, hh, Math.abs(dz) > Math.abs(dx) ? w : 0.1, lean[0] * k + sway * 0.4, lean[1] * k + sway * 0.4, col);
    void d;
  }
}

/** The merchant's storehouse, fallen on hard times: walls leaning and gapped, the roof mostly gone, boards on the ground. */
export function ruinedStorehouse(b: Building, o: BuildOut, d: Detail): void {
  const m = o.solid, id = b.id, w = b.w, dd = b.d, h = b.h;
  const rnd = (k: string, s = 0) => hashStr(`${id}.${k}`, s);
  m.box(0, 0, 0, w + 0.12, 0.35, dd + 0.12, STONE_DARK);           // plinth (cracked: a gap near the back)
  // Walls: the back stands (gappy), the left leans out, the right has fallen mostly, the front keeps a door frame.
  plankWall(m, id, 1, -w / 2, -dd / 2, w / 2, -dd / 2, h, [0, -0.12], 0.08, d);
  plankWall(m, id, 2, -w / 2, -dd / 2, -w / 2, dd / 2, h, [-0.55, 0], 0.12, d);
  plankWall(m, id, 3, w / 2, -dd / 2, w / 2, dd / 2, h * 0.5, [0.35, 0], 0.4, d);
  plankWall(m, id, 4, -w / 2, dd / 2, -w * 0.12, dd / 2, h * 0.9, [0, 0.1], 0.1, d);
  plankWall(m, id, 5, w * 0.2, dd / 2, w / 2, dd / 2, h * 0.7, [0, 0.2], 0.35, d);
  // The doorway: a frame, and the door itself hanging off one hinge, fallen outward.
  m.box(-w * 0.12, 0.35, dd / 2, 0.14, h * 0.95, 0.14, DARK); m.box(w * 0.2, 0.35, dd / 2, 0.14, h * 0.8, 0.14, DARK);
  leanBox(m, w * 0.04, 0.0, dd / 2 + 1.1, 1.0, 0.1, 1.9, 0, 0.35, '#3f362c');
  // Roof: the front-left slope survives in a few sagging strips; the rest is bare rafters. The ridge beam dropped at one end.
  const rise = Math.max(1.2, w * 0.3), ov = 0.35, strips = 7;
  for (let i = 0; i < strips; i++) {
    const zf = dd / 2 + ov - (i / strips) * (dd + 2 * ov), zb = dd / 2 + ov - ((i + 1) / strips) * (dd + 2 * ov);
    const sag = 0.25 + 0.9 * (i / strips) * rnd('sag');
    for (const side of [-1, 1]) {
      const keep = side < 0 ? 0.62 : 0.2;
      if (rnd(`roof${side}.${i}`) > keep) {
        // Bare rafter instead.
        const zm = (zf + zb) / 2;
        leanBox(m, side * (w / 4 + ov / 2), h + rise * 0.45 - sag * 0.4, zm, 0.12, 0.14, 0.1, 0, 0, DARK);
        continue;
      }
      const xr = side * (w / 2 + ov);
      const col = pick(GREY, rnd(`rc${side}.${i}`, 2));
      slab(m, [xr, h - sag, zf], [xr, h - sag, zb], [0, h + rise - sag * 0.6, zb], [0, h + rise - sag * 0.6, zf], col, '#2a2620');
    }
  }
  // Ridge beam, snapped: one half still up, the other lying on the floor.
  leanBox(m, 0, h + rise - 0.2, -dd * 0.25, 0.2, 0.2, dd * 0.55, 0, 0, DARK);
  leanBox(m, 0.5, 0.35, dd * 0.18, 0.2, 0.2, dd * 0.5, 0, 0, DARK);
  if (d > 0) {
    // Debris: fallen planks, a smashed crate, a barrel on its side, a rag of sailcloth.
    for (let i = 0; i < 9; i++) {
      const px = (rnd('dx', i) - 0.5) * (w + 3), pz = (rnd('dz', i) - 0.5) * (dd + 3);
      if (Math.abs(px) < w / 2 - 0.3 && Math.abs(pz) < dd / 2 - 0.3 && i % 2) continue;
      leanBox(m, px, 0.28, pz, 0.12 + rnd('dw', i) * 0.1, 0.07, 0.8 + rnd('dl', i) * 1.2, (rnd('da', i) - 0.5) * 0.7, (rnd('db', i) - 0.5) * 0.3, pick(GREY, rnd('dc', i)));
    }
    m.box(-w / 2 + 1.0, 0.35, dd / 2 + 0.9, 0.9, 0.35, 0.9, '#5a4630', '#6a5438');
    leanBox(m, -w / 2 + 2.1, 0.0, dd / 2 + 0.6, 0.7, 0.5, 0.7, 0.3, 0.1, '#4a3a28');
    m.cyl(w / 2 + 0.6, 0.0, dd / 2 + 1.1, 0.4, 0.4, 0.5, 7, '#5a4026', true);
    slab(m, [-w / 2 - 1.8, 0.31, -1.0], [-w / 2 - 1.8, 0.31, 0.6], [-w / 2 - 0.6, 0.4, 0.6], [-w / 2 - 0.6, 0.35, -1.0], '#8a8576', '#3a372f');
  }
}

/** The pier: boards missing (more toward the sea end, whose last stretch is only stringers), rotten posts, one canted over. */
export function ruinedDock(b: Building, o: BuildOut, d: Detail): void {
  const m = o.solid, id = b.id, y = b.y;
  const rows = Math.floor(b.d / 0.62);
  // Two long stringers; the seaward third of one has dropped into the water.
  for (const sx of [-1, 1]) {
    const L = sx < 0 ? b.d * 0.68 : b.d * 0.92;
    leanBox(m, sx * b.w * 0.36, y - 0.38, -b.d / 2 + L / 2 + 0.05, 0.22, 0.2, L, 0, 0, '#3a342b');
  }
  for (let i = 0; i < rows; i++) {
    const t = i / rows;             // 0 = landward end (local -Z), 1 = seaward end (+Z)
    const z = -b.d / 2 + 0.35 + i * 0.62;
    const hv = hashStr(`${id}.p${i}`);
    if (t > 0.78) continue;          // the seaward end is gone
    if (i > 1 && hv < 0.1 + 0.4 * t) continue; // missing board
    const col = pick(GREY, hashStr(`${id}.p${i}`, 4));
    const tilt = (hashStr(`${id}.p${i}`, 7) - 0.5) * 0.12;
    leanBox(m, (hashStr(`${id}.p${i}`, 9) - 0.5) * 0.12, y - 0.17 - (hv > 0.85 ? 0.05 : 0), z, b.w * (0.92 + 0.08 * hv), 0.06 + (i % 3) * 0.01, 0.5, 0, tilt, col, '#7a7468');
  }
  // Posts: dark with rot; a few snapped short, one leaning.
  const posts = Math.max(3, Math.floor(b.d / 3));
  for (let i = 0; i <= posts; i++) {
    const z = -b.d / 2 + (i / posts) * b.d;
    for (const sx of [-1, 1]) {
      const hv = hashStr(`${id}.post${i}.${sx}`);
      const full = 3.6 + y, ph = hv < 0.25 ? full * (0.55 + 0.2 * hv) : full;
      const lean = hv > 0.82 ? 0.45 * sx : (hv - 0.5) * 0.12;
      leanBox(m, sx * (b.w / 2 + 0.05), -2.6, z, 0.28, ph, 0.28, lean, 0, '#352f27', hv < 0.25 ? '#6a6050' : '#352f27');
    }
  }
  // A rowboat half sunk beside the pier, stove in; a coil of rope.
  leanBox(m, b.w / 2 + 1.4, -0.45, b.d * 0.18, 1.3, 0.5, 3.4, 0, 0.5, '#3a2f24', '#2a231b');
  if (d > 0) m.cyl(-b.w * 0.25, y - 0.1, -b.d / 2 + 0.9, 0.3, 0.3, 0.12, 7, '#6a5a3e');
}

/** Old Hesper's fire: a ring of blackened stones, ash and a couple of charred logs. (The flame itself is drawn by the settlement view.) */
export function ruinedCampfire(b: Building, o: BuildOut, d: Detail): void {
  const m = o.solid, n = d > 0 ? 7 : 5;
  m.cyl(0, 0.02, 0, 0.75, 0.75, 0.04, 9, ASH);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + hashStr(b.id, i) * 0.4;
    m.box(Math.cos(a) * 0.72, 0, Math.sin(a) * 0.72, 0.28, 0.2, 0.26, STONE_DARK, STONE);
  }
  leanBox(m, 0, 0.05, 0, 0.9, 0.12, 0.13, 0, 0.1, '#1d1a17');
  leanBox(m, 0.05, 0.05, 0, 0.13, 0.12, 0.8, 0.1, 0, '#1d1a17');
  const p = m.to(0, 0.28, 0);
  o.fires.push({ x: p[0], y: p[1], z: p[2] });   // no smoke: the fire burns too low to make any
}

/** True (and drawn) for the landing's own building kinds; any other kind falls through to the normal recipes. */
export function ruinedBuilding(b: Building, d: Detail, o: BuildOut): boolean {
  switch (b.kind) {
    case 'storehouse': ruinedStorehouse(b, o, d); return true;
    case 'dock': ruinedDock(b, o, d); return true;
    case 'campfire': ruinedCampfire(b, o, d); return true;
    default: return false;
  }
}
