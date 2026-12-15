// 2D captain / crew portraits (X4): a small cameo drawn from a packed Appearance + the owner's outfit palette.
// Pure SVG markup → data-URL <img>, so ids inside the SVG (gradients, clip) never collide between copies and a
// portrait inside a hidden panel still renders. Rendered markup is cached per look + owner + size.
import {
  ACCENT_COLORS, HAIR_COLORS, SKIN_TONES, decodeAppearance, outfitPalette,
  type Appearance, type FactionId,
} from '@ahoy/shared';

export type PortraitOwner = FactionId | 'npc' | 'merchant';

const INK = '#2b1d0e';
const SHIRT = '#ece3cf';
const FELT = '#2b2320';

// ───────── colour helpers ─────────
function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function hex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}
/** amt < 0 darkens towards black, amt > 0 lightens towards white. */
function shade(h: string, amt: number): string {
  const [r, g, b] = rgb(h);
  if (amt < 0) return hex(r * (1 + amt), g * (1 + amt), b * (1 + amt));
  return hex(r + (255 - r) * amt, g + (255 - g) * amt, b + (255 - b) * amt);
}
function luma(h: string): number {
  const [r, g, b] = rgb(h);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

const f = (n: number) => Math.round(n * 10) / 10;

interface BuildShape { rx: number; ry: number; jaw: number; neck: number; sw: number }
const BUILD_SHAPES: BuildShape[] = [
  { rx: 14.2, ry: 18.2, jaw: 5.5, neck: 6, sw: 30 },   // lean: narrow, long face
  { rx: 16.4, ry: 17.4, jaw: 8, neck: 7.4, sw: 35 },   // average
  { rx: 18.8, ry: 16.6, jaw: 12, neck: 9.6, sw: 41 },  // broad: wide, square jaw
];

/**
 * SVG markup for one portrait. `detail` 'small' drops fine lines and thickens outlines for 24–40 px use.
 * `look === null` draws a neutral silhouette (unknown look). `hero`: the player's own captain, always the Axe Captain.
 */
export function portraitSvg(look: number | null, owner: PortraitOwner, detail: 'small' | 'large' = 'large', hero = false): string {
  const pal = outfitPalette(owner) ?? outfitPalette('npc');
  const small = detail === 'small';
  const sw = small ? 2.2 : 1.4; // outline width (before the 1.13 zoom)
  const o = `stroke="${INK}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"`;
  const parts: string[] = [];
  const ring = luma(pal.primary) > 0.8 ? shade(pal.primary, -0.12) : pal.primary;

  parts.push(
    `<defs>`,
    `<radialGradient id="bg" cx="50%" cy="34%" r="70%"><stop offset="0" stop-color="#d7e6df"/><stop offset="0.5" stop-color="#9dbdbd"/><stop offset="1" stop-color="#4c7684"/></radialGradient>`,
    `<clipPath id="c"><circle cx="50" cy="50" r="46"/></clipPath>`,
    `</defs>`,
    `<circle cx="50" cy="50" r="46" fill="url(#bg)"/>`,
    `<g clip-path="url(#c)">`,
  );

  if (look === null && !hero) {
    const sil = shade(pal.primary, -0.35);
    parts.push(
      `<path d="M14 104 C14 82 30 73 50 73 C70 73 86 82 86 104 Z" fill="${sil}" ${o}/>`,
      `<ellipse cx="50" cy="46" rx="16" ry="18" fill="${shade(sil, 0.25)}" ${o}/>`,
      `<text x="50" y="54" text-anchor="middle" font-family="Georgia,serif" font-weight="700" font-size="22" fill="#f6e1b0">?</text>`,
      `</g>`,
    );
  } else {
    // Figure is drawn in a 100-unit space and zoomed in so the face fills the medallion.
    parts.push(`<g transform="translate(50 44) scale(1.13) translate(-50 -50)">`);
    if (hero) drawAxeCaptain(parts, o, small); else drawFigure(parts, decodeAppearance(look!), pal, o, small);
    parts.push(`</g></g>`);
  }

  // Medallion ring in the owner's colour, with a dark rim so it reads on parchment and navy alike.
  parts.push(
    `<circle cx="50" cy="50" r="46" fill="none" stroke="${ring}" stroke-width="${small ? 6 : 4.5}"/>`,
    `<circle cx="50" cy="50" r="${small ? 49 : 48.4}" fill="none" stroke="${INK}" stroke-width="${small ? 2 : 1.4}"/>`,
    `<circle cx="50" cy="50" r="${small ? 43 : 43.6}" fill="none" stroke="${INK}" stroke-opacity="0.45" stroke-width="1"/>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">${parts.join('')}</svg>`;
}

/** The Axe Captain's bust: a broad, scarred brute with a heavy moustache and a gold hoop, his battle axe over the shoulder. */
function drawAxeCaptain(p: string[], o: string, small: boolean): void {
  const skin = '#a8774f', skinDk = shade(skin, -0.22), hair = '#22181a';
  p.push(
    // the axe: handle behind him, head over the right shoulder
    `<path d="M80 104 L66 52" stroke="#4a2d1b" stroke-width="4" stroke-linecap="round" ${o}/>`,
    `<path d="M60 46 C69 36 80 38 83 47 C80 57 69 60 63 56 C66 52 65 49 60 46 Z" fill="#8f98a3" ${o}/>`,
    `<path d="M62 46 C70 40 77 41 80 46" fill="none" stroke="#d6dde4" stroke-width="1.4" stroke-linecap="round"/>`,
    // shoulders, a dark leather harness
    `<path d="M10 106 C10 86 30 76 50 76 C70 76 90 86 90 106 Z" fill="#3a2f2c" ${o}/>`,
    `<path d="M34 78 L46 106 M66 78 L54 106" stroke="#6b4a30" stroke-width="3.2" stroke-linecap="round"/>`,
    // neck and head
    `<path d="M41 66 L41 78 Q50 84 59 78 L59 66 Z" fill="${skinDk}" ${o}/>`,
    `<ellipse cx="50" cy="48" rx="17" ry="19.5" fill="${skin}" ${o}/>`,
    `<path d="M33.5 44 C33 28 43 24 50 24 C58 24 67 28 66.5 44 C63 36 57 33 50 33 C43 33 37 36 33.5 44 Z" fill="${hair}"/>`,
    // brow, eyes, scar
    `<path d="M38 43.5 L46 45 M62 43.5 L54 45" stroke="${hair}" stroke-width="2.4" stroke-linecap="round"/>`,
    `<circle cx="42.4" cy="48.2" r="1.6" fill="#1a1412"/><circle cx="57.6" cy="48.2" r="1.6" fill="#1a1412"/>`,
    `<path d="M55 38 L60 55" stroke="#7d4a3a" stroke-width="1.3" stroke-linecap="round"/>`,
    // heavy moustache and gold hoop earring
    `<path d="M39 58 C43 54.4 47.5 56 50 58 C52.5 56 57 54.4 61 58 C58 62.4 53 61 50 59.8 C47 61 42 62.4 39 58 Z" fill="${hair}"/>`,
    `<circle cx="32.6" cy="53" r="2.6" fill="none" stroke="#d4a72c" stroke-width="1.2"/>`,
  );
  void small;
}

function drawFigure(p: string[], a: Appearance, pal: { primary: string; secondary: string; trim: string }, o: string, small: boolean): void {
  const b = BUILD_SHAPES[a.build] ?? BUILD_SHAPES[1];
  const skin = SKIN_TONES[a.skin] ?? SKIN_TONES[0];
  const skinDk = shade(skin, -0.2);
  const hair = HAIR_COLORS[a.hair] ?? HAIR_COLORS[0];
  const hairDk = shade(hair, -0.3);
  const accent = ACCENT_COLORS[a.accent] ?? ACCENT_COLORS[0];
  const cx = 50, cy = 48.5;
  const { rx, ry, jaw, neck } = b;
  const top = cy - ry, chin = cy + ry;
  const eyeY = cy + 1.5;
  const eyeDx = rx * 0.42;
  const mouthY = cy + ry * 0.56;
  const hat = a.hat; // 0 tricorn, 1 bicorne, 2 bandana, 3 cap, 4 none
  const brimY = cy - ry * 0.46;

  // ── body & garments
  const s = b.sw;
  const body = `M${cx - s} 106 C${cx - s} 86 ${cx - s * 0.62} 75 ${cx} 74 C${cx + s * 0.62} 75 ${cx + s} 86 ${cx + s} 106 Z`;
  const coatCol = pal.primary;
  const coatShade = `<path d="M${cx + s * 0.25} 76 C${cx + s * 0.75} 78 ${cx + s} 88 ${cx + s} 106 L${cx + s * 0.35} 106 Z" fill="#000" fill-opacity="0.16"/>`;

  // neck (behind the collar)
  p.push(`<path d="M${cx - neck} ${chin - 6} L${cx - neck} 78 L${cx + neck} 78 L${cx + neck} ${chin - 6} Z" fill="${skinDk}" ${o}/>`);

  if (a.coat === 0) {
    // Longcoat: high turned-up collar, accent lapel facings with braid piping, cravat, two rows of buttons.
    const collar = shade(coatCol, -0.22);
    p.push(`<path d="M${cx - neck - 7} 80 L${cx - neck - 4} ${chin - 4} L${cx - neck + 1} 75 Z M${cx + neck + 7} 80 L${cx + neck + 4} ${chin - 4} L${cx + neck - 1} 75 Z" fill="${collar}" ${o}/>`);
    p.push(`<path d="${body}" fill="${coatCol}" ${o}/>`, coatShade);
    p.push(`<path d="M${cx - 9} 75 L${cx} 92 L${cx + 9} 75 Z" fill="${SHIRT}" ${o}/>`);
    p.push(`<path d="M${cx - 4.5} 75 L${cx + 4.5} 75 L${cx + 3} 84 L${cx} 87 L${cx - 3} 84 Z" fill="#fbf7ec" ${o}/>`);
    const lap = (sgn: number) => `M${cx + sgn * 9} 75 L${cx + sgn * 2} 100 L${cx + sgn * 13} 106 L${cx + sgn * 17} 82 Z`;
    p.push(`<path d="${lap(-1)}" fill="${accent}" ${o}/>`, `<path d="${lap(1)}" fill="${accent}" ${o}/>`);
    p.push(`<path d="M${cx - 9} 75 L${cx - 2} 100 M${cx + 9} 75 L${cx + 2} 100" stroke="${pal.trim}" stroke-width="${small ? 2.4 : 1.6}" fill="none"/>`);
    if (!small) {
      for (const y of [86, 94]) for (const sgn of [-1, 1]) p.push(`<circle cx="${cx + sgn * 19}" cy="${y}" r="1.7" fill="${pal.trim}" stroke="${INK}" stroke-width="0.8"/>`);
    }
  } else if (a.coat === 1) {
    // Vest over a cream shirt: primary panels with accent edge trim.
    p.push(`<path d="${body}" fill="${SHIRT}" ${o}/>`);
    if (!small) p.push(`<path d="M${cx - s * 0.78} 86 Q${cx - s * 0.7} 96 ${cx - s * 0.8} 106 M${cx + s * 0.78} 86 Q${cx + s * 0.7} 96 ${cx + s * 0.8} 106" stroke="${INK}" stroke-opacity="0.35" stroke-width="1" fill="none"/>`);
    p.push(`<path d="M${cx - 7} 74 L${cx} 84 L${cx + 7} 74 Z" fill="${skin}" ${o}/>`);
    const panel = (sgn: number) => `M${cx + sgn * 7.5} 75 C${cx + sgn * s * 0.45} 76 ${cx + sgn * s * 0.62} 80 ${cx + sgn * s * 0.66} 86 L${cx + sgn * s * 0.6} 106 L${cx + sgn * 2.5} 106 L${cx + sgn * 2.5} 90 Z`;
    for (const sgn of [-1, 1]) {
      p.push(`<path d="${panel(sgn)}" fill="${coatCol}" ${o}/>`);
      p.push(`<path d="M${cx + sgn * 7.5} 75 L${cx + sgn * 2.5} 90 L${cx + sgn * 2.5} 106" stroke="${accent}" stroke-width="${small ? 2.6 : 2}" fill="none"/>`);
    }
    if (!small) for (const y of [94, 100]) p.push(`<circle cx="${cx - 5}" cy="${y}" r="1.5" fill="${pal.trim}" stroke="${INK}" stroke-width="0.8"/>`);
  } else {
    // Loose shirt in the owner's colour, open laced neck, accent neckerchief.
    p.push(`<path d="${body}" fill="${coatCol}" ${o}/>`, coatShade);
    p.push(`<path d="M${cx - 8} 74 L${cx} 90 L${cx + 8} 74 Z" fill="${skin}" ${o}/>`);
    if (!small) p.push(`<path d="M${cx - 4} 80 L${cx + 3} 83 M${cx + 4} 80 L${cx - 3} 83 M${cx - 2.4} 85 L${cx + 2} 87 M${cx + 2.4} 85 L${cx - 2} 87" stroke="${pal.secondary}" stroke-width="1" fill="none"/>`);
    p.push(`<path d="M${cx - 8} 74 L${cx - 15} 82 L${cx - 4} 82 Z M${cx + 8} 74 L${cx + 15} 82 L${cx + 4} 82 Z" fill="${shade(coatCol, 0.18)}" ${o}/>`);
    p.push(`<path d="M${cx - 9} 72.5 Q${cx} 77 ${cx + 9} 72.5 L${cx + 8} 76 Q${cx} 80 ${cx - 8} 76 Z" fill="${accent}" ${o}/>`);
    p.push(`<path d="M${cx + 3} 77 L${cx + 9} 86 L${cx + 4.5} 86.5 Z" fill="${accent}" ${o}/>`);
  }

  // ── back hair (behind the head)
  const backHair = hat === 2
    ? `M${cx - rx - 1.5} ${cy + 4} C${cx - rx - 3} ${top} ${cx + rx + 3} ${top} ${cx + rx + 1.5} ${cy + 4} L${cx + rx + 3} ${cy + 11} L${cx + rx - 2} ${cy + 6} Z`
    : `M${cx - rx - 1.5} ${cy + 3} C${cx - rx - 3} ${top} ${cx + rx + 3} ${top} ${cx + rx + 1.5} ${cy + 3} Z`;
  p.push(`<path d="${backHair}" fill="${hair}" ${o}/>`);

  // ── ears & face
  p.push(`<ellipse cx="${cx - rx + 0.5}" cy="${cy + 2}" rx="3.4" ry="4.6" fill="${skinDk}" ${o}/>`);
  p.push(`<ellipse cx="${cx + rx - 0.5}" cy="${cy + 2}" rx="3.4" ry="4.6" fill="${skinDk}" ${o}/>`);
  const face = `M${cx - rx} ${cy - 1} C${cx - rx} ${top - 5} ${cx + rx} ${top - 5} ${cx + rx} ${cy - 1} `
    + `C${cx + rx} ${cy + ry * 0.55} ${cx + jaw + 3} ${chin} ${cx} ${chin} `
    + `C${cx - jaw - 3} ${chin} ${cx - rx} ${cy + ry * 0.55} ${cx - rx} ${cy - 1} Z`;
  p.push(`<path d="${face}" fill="${skin}" ${o}/>`);
  p.push(`<path d="M${cx + rx * 0.55} ${cy - ry * 0.6} C${cx + rx * 1.05} ${cy} ${cx + rx * 0.7} ${cy + ry * 0.8} ${cx + jaw * 0.6} ${chin - 1} C${cx + rx * 0.75} ${cy + ry * 0.4} ${cx + rx * 0.85} ${cy} ${cx + rx * 0.55} ${cy - ry * 0.6} Z" fill="#000" fill-opacity="0.08"/>`);

  // ── front hair (only bare-headed: fringe swept to one side)
  if (hat === 4) {
    // Full head of hair with some volume above the skull and a fringe swept to the figure's right.
    p.push(`<path d="M${cx - rx - 1.6} ${cy + 2} C${cx - rx - 3.5} ${top - 10} ${cx + rx + 3.5} ${top - 10} ${cx + rx + 1.6} ${cy + 2} `
      + `C${cx + rx - 0.5} ${cy - ry * 0.3} ${cx + rx * 0.6} ${top + 7.5} ${cx + rx * 0.15} ${top + 8} `
      + `C${cx - rx * 0.3} ${top + 10.5} ${cx - rx * 0.75} ${top + 9.5} ${cx - rx + 1.2} ${cy - ry * 0.15} `
      + `C${cx - rx + 0.4} ${cy - 1} ${cx - rx - 0.6} ${cy} ${cx - rx - 1.6} ${cy + 2} Z" fill="${hair}" ${o}/>`);
    if (!small) p.push(`<path d="M${cx - rx * 0.35} ${top - 2.5} C${cx + rx * 0.2} ${top - 1} ${cx + rx * 0.65} ${top + 2.5} ${cx + rx * 0.8} ${cy - ry * 0.45}" stroke="${shade(hair, 0.28)}" stroke-width="1.3" fill="none" stroke-linecap="round"/>`);
  } else {
    // sideburns peeking under the hat
    p.push(`<path d="M${cx - rx} ${brimY + 1} L${cx - rx + 4} ${brimY + 1} L${cx - rx + 3.4} ${cy + 3} L${cx - rx + 0.4} ${cy + 1} Z" fill="${hair}"/>`);
    p.push(`<path d="M${cx + rx} ${brimY + 1} L${cx + rx - 4} ${brimY + 1} L${cx + rx - 3.4} ${cy + 3} L${cx + rx - 0.4} ${cy + 1} Z" fill="${hair}"/>`);
  }

  // ── beard
  const beardCol = hair;
  if (a.beard === 1) {
    p.push(`<path d="M${cx - rx + 0.5} ${cy + 2} C${cx - rx + 1} ${cy + ry * 0.75} ${cx - jaw - 2} ${chin - 0.5} ${cx} ${chin - 0.5} C${cx + jaw + 2} ${chin - 0.5} ${cx + rx - 1} ${cy + ry * 0.75} ${cx + rx - 0.5} ${cy + 2} `
      + `C${cx + rx - 3} ${cy + ry * 0.45} ${cx + 6} ${mouthY - 4} ${cx} ${mouthY - 3.5} C${cx - 6} ${mouthY - 4} ${cx - rx + 3} ${cy + ry * 0.45} ${cx - rx + 0.5} ${cy + 2} Z" fill="${beardCol}" fill-opacity="0.38"/>`);
  } else if (a.beard === 2) {
    p.push(`<path d="M${cx - rx - 0.5} ${cy} C${cx - rx - 1} ${cy + ry * 0.9} ${cx - jaw - 4} ${chin + 7} ${cx} ${chin + 8} C${cx + jaw + 4} ${chin + 7} ${cx + rx + 1} ${cy + ry * 0.9} ${cx + rx + 0.5} ${cy} `
      + `C${cx + rx - 2} ${cy + ry * 0.35} ${cx + 7} ${mouthY - 5} ${cx} ${mouthY - 3.6} C${cx - 7} ${mouthY - 5} ${cx - rx + 2} ${cy + ry * 0.35} ${cx - rx - 0.5} ${cy} Z" fill="${beardCol}" ${o}/>`);
    if (!small) p.push(`<path d="M${cx - 5} ${chin + 1} Q${cx - 3} ${chin + 5} ${cx - 1} ${chin + 6} M${cx + 5} ${chin + 1} Q${cx + 3} ${chin + 5} ${cx + 1} ${chin + 6}" stroke="${hairDk}" stroke-width="1" fill="none"/>`);
  } else if (a.beard === 3) {
    // goatee into a long braid with accent ties
    p.push(`<path d="M${cx - 7} ${mouthY + 1} C${cx - 8} ${chin + 1} ${cx - 4} ${chin + 4} ${cx} ${chin + 4} C${cx + 4} ${chin + 4} ${cx + 8} ${chin + 1} ${cx + 7} ${mouthY + 1} C${cx + 4} ${mouthY + 3} ${cx - 4} ${mouthY + 3} ${cx - 7} ${mouthY + 1} Z" fill="${beardCol}" ${o}/>`);
    const by0 = chin + 3;
    for (let i = 0; i < 3; i++) {
      const y = by0 + i * 5.2;
      p.push(`<ellipse cx="${cx + (i % 2 ? 0.8 : -0.8)}" cy="${f(y + 2.6)}" rx="${3.4 - i * 0.35}" ry="3" fill="${beardCol}" ${o}/>`);
    }
    p.push(`<rect x="${cx - 3}" y="${f(by0 + 4.2)}" width="6" height="2.4" rx="1" fill="${accent}" stroke="${INK}" stroke-width="${small ? 1.4 : 0.9}"/>`);
    p.push(`<rect x="${cx - 2.6}" y="${f(by0 + 14.6)}" width="5.2" height="2.4" rx="1" fill="${accent}" stroke="${INK}" stroke-width="${small ? 1.4 : 0.9}"/>`);
  }

  // ── eyes, brows, nose, mouth
  const eyeR = small ? 2.7 : 2.2;
  const patch = a.eyepatch === 1;
  for (const sgn of [-1, 1]) {
    const ex = cx + sgn * eyeDx;
    if (patch && sgn === 1) continue;
    p.push(`<ellipse cx="${f(ex)}" cy="${eyeY}" rx="${eyeR}" ry="${f(eyeR * 1.15)}" fill="${INK}"/>`);
    if (!small) p.push(`<circle cx="${f(ex + 0.7)}" cy="${eyeY - 0.9}" r="0.7" fill="#fff"/>`);
  }
  const browY = eyeY - (small ? 5.6 : 5.2);
  const browW = small ? 2.6 : 2.2;
  for (const sgn of [-1, 1]) {
    if (patch && sgn === 1) continue;
    const ex = cx + sgn * eyeDx;
    p.push(`<path d="M${f(ex - sgn * 3.6)} ${f(browY - 0.4)} L${f(ex + sgn * 3.4)} ${f(browY + 1)}" stroke="${hairDk}" stroke-width="${browW}" stroke-linecap="round"/>`);
  }
  if (!small) {
    p.push(`<path d="M${cx + 0.5} ${eyeY + 1.5} Q${cx + 3.4} ${eyeY + 7.5} ${cx - 0.5} ${eyeY + 8.4}" stroke="${shade(skin, -0.35)}" stroke-width="1.4" fill="none" stroke-linecap="round"/>`);
    if (a.beard !== 2) p.push(`<circle cx="${f(cx - eyeDx - 1.5)}" cy="${f(eyeY + 6)}" r="2.6" fill="#d9574a" fill-opacity="0.18"/><circle cx="${f(cx + eyeDx + 1.5)}" cy="${f(eyeY + 6)}" r="2.6" fill="#d9574a" fill-opacity="0.18"/>`);
  } else {
    p.push(`<path d="M${cx + 0.5} ${eyeY + 2.5} L${cx + 2.2} ${eyeY + 7} L${cx - 0.5} ${eyeY + 7.6}" stroke="${shade(skin, -0.38)}" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  if (a.beard === 2 || a.beard === 3) {
    // moustache
    const m = (sgn: number) => `M${cx} ${mouthY - 2.6} C${cx + sgn * 4} ${mouthY - 5} ${cx + sgn * 8} ${mouthY - 3} ${cx + sgn * 10} ${mouthY + 0.5} C${cx + sgn * 6.5} ${mouthY - 0.6} ${cx + sgn * 3} ${mouthY - 0.6} ${cx} ${mouthY - 0.8} Z`;
    p.push(`<path d="${m(-1)}" fill="${beardCol}" ${o}/>`, `<path d="${m(1)}" fill="${beardCol}" ${o}/>`);
    p.push(`<path d="M${cx - 3} ${mouthY + 0.9} Q${cx} ${mouthY + 2.2} ${cx + 3} ${mouthY + 0.9}" stroke="#5a2018" stroke-width="${small ? 2 : 1.5}" fill="none" stroke-linecap="round"/>`);
  } else {
    p.push(`<path d="M${cx - 4} ${mouthY} Q${cx + 0.5} ${mouthY + 2.8} ${cx + 4.5} ${mouthY - 0.6}" stroke="#6b2a20" stroke-width="${small ? 2.1 : 1.6}" fill="none" stroke-linecap="round"/>`);
  }

  // ── eyepatch (over the figure's left eye) with a strap across the brow
  if (patch) {
    const px = cx + eyeDx;
    p.push(`<path d="M${f(cx - rx + 1)} ${f(cy - ry * 0.5)} L${f(px)} ${f(eyeY - 1)} L${f(cx + rx)} ${f(cy + 2.5)}" stroke="${INK}" stroke-width="${small ? 2 : 1.4}" fill="none"/>`);
    p.push(`<path d="M${f(px - 4.4)} ${f(eyeY - 3.2)} L${f(px + 4.4)} ${f(eyeY - 3.6)} C${f(px + 4.8)} ${f(eyeY + 2)} ${f(px + 2)} ${f(eyeY + 4.2)} ${f(px)} ${f(eyeY + 4.2)} C${f(px - 2.2)} ${f(eyeY + 4.2)} ${f(px - 4.8)} ${f(eyeY + 2)} ${f(px - 4.4)} ${f(eyeY - 3.2)} Z" fill="#1a1411" stroke="${INK}" stroke-width="${small ? 1.4 : 1}"/>`);
  }

  // ── hats
  if (hat === 0) {
    // Tricorn: front point dips over the brow, corners sweep up, braid along the brim.
    const W = rx + 11, by = brimY;
    const tri = `M${cx - W} ${by - 7} Q${cx - W * 0.45} ${by + 1} ${cx} ${by + 6} Q${cx + W * 0.45} ${by + 1} ${cx + W} ${by - 7} `
      + `Q${cx + W * 0.62} ${by - 17} ${cx + W * 0.3} ${by - 18} Q${cx} ${by - 14} ${cx - W * 0.3} ${by - 18} Q${cx - W * 0.62} ${by - 17} ${cx - W} ${by - 7} Z`;
    p.push(`<path d="M${cx - rx * 0.8} ${by - 6} C${cx - rx * 0.8} ${top - 9} ${cx + rx * 0.8} ${top - 9} ${cx + rx * 0.8} ${by - 6} Z" fill="${shade(FELT, 0.12)}" ${o}/>`);
    p.push(`<path d="${tri}" fill="${FELT}" ${o}/>`);
    p.push(`<path d="M${cx - W + 2} ${by - 6} Q${cx - W * 0.45} ${by + 0.5} ${cx} ${by + 4.6} Q${cx + W * 0.45} ${by + 0.5} ${cx + W - 2} ${by - 6}" stroke="${pal.trim}" stroke-width="${small ? 2.6 : 1.9}" fill="none"/>`);
  } else if (hat === 1) {
    // Bicorne: tall crescent worn athwart, braid on the crest, accent cockade.
    const W = rx + 13, by = brimY + 1;
    p.push(`<path d="M${cx - W} ${by - 1} Q${cx} ${by + 6} ${cx + W} ${by - 1} Q${cx + W * 0.55} ${by - 24} ${cx} ${by - 24} Q${cx - W * 0.55} ${by - 24} ${cx - W} ${by - 1} Z" fill="${FELT}" ${o}/>`);
    p.push(`<path d="M${cx - W + 3} ${by - 3} Q${cx - W * 0.5} ${by - 21} ${cx} ${by - 21} Q${cx + W * 0.5} ${by - 21} ${cx + W - 3} ${by - 3}" stroke="${pal.trim}" stroke-width="${small ? 2.6 : 1.8}" fill="none"/>`);
    p.push(`<circle cx="${cx + 4}" cy="${by - 9}" r="${small ? 4.4 : 4}" fill="${accent}" stroke="${INK}" stroke-width="${small ? 1.6 : 1.1}"/>`);
    if (!small) p.push(`<circle cx="${cx + 4}" cy="${by - 9}" r="1.5" fill="${pal.trim}"/>`);
  } else if (hat === 2) {
    // Bandana in the accent colour, knotted on the side with two tails.
    const by = brimY + 2;
    p.push(`<path d="M${cx + rx - 1} ${by - 1} L${cx + rx + 9} ${by + 9} L${cx + rx + 4} ${by + 11} Z M${cx + rx - 1} ${by} L${cx + rx + 4} ${by + 14} L${cx + rx} ${by + 14} Z" fill="${shade(accent, -0.12)}" ${o}/>`);
    p.push(`<path d="M${cx - rx - 1.5} ${by + 2} C${cx - rx - 2} ${top - 8} ${cx + rx + 2} ${top - 8} ${cx + rx + 1.5} ${by + 2} Q${cx} ${by - 3} ${cx - rx - 1.5} ${by + 2} Z" fill="${accent}" ${o}/>`);
    p.push(`<ellipse cx="${cx + rx}" cy="${by}" rx="3.4" ry="3" fill="${shade(accent, -0.08)}" ${o}/>`);
    if (!small) {
      const dot = luma(accent) > 0.7 ? '#8e2b2b' : '#fff';
      for (const [dx, dy] of [[-8, -6], [0, -10], [8, -6], [-3, -3], [5, -2], [-11, 0]] as const) {
        p.push(`<circle cx="${cx + dx}" cy="${by + dy}" r="1.2" fill="${dot}" fill-opacity="0.55"/>`);
      }
    }
  } else if (hat === 3) {
    // Knit watch cap with a rolled cuff.
    const by = brimY + 1;
    const cap = shade(pal.primary, luma(pal.primary) > 0.7 ? -0.35 : -0.25);
    p.push(`<path d="M${cx - rx - 1} ${by} C${cx - rx - 1} ${top - 11} ${cx + rx + 1} ${top - 11} ${cx + rx + 1} ${by} Z" fill="${cap}" ${o}/>`);
    p.push(`<path d="M${cx - rx - 2} ${by - 5} Q${cx} ${by - 8} ${cx + rx + 2} ${by - 5} L${cx + rx + 2} ${by + 1.5} Q${cx} ${by - 1.5} ${cx - rx - 2} ${by + 1.5} Z" fill="${shade(cap, 0.18)}" ${o}/>`);
    if (!small) {
      for (let i = -3; i <= 3; i++) p.push(`<path d="M${cx + i * rx * 0.28} ${by - 6.4} L${cx + i * rx * 0.28} ${by - 0.4}" stroke="${INK}" stroke-opacity="0.3" stroke-width="0.9"/>`);
    }
  }
}

// ───────── cache & DOM ─────────
const cache = new Map<string, string>();
const CACHE_MAX = 800;

/** Data URL for a portrait; cached by look + owner + size. */
export function portraitUrl(look: number | null, owner: PortraitOwner, size: number, hero = false): string {
  const key = `${hero ? 'h' : ''}${look ?? 'x'}|${owner}|${size}`;
  let url = cache.get(key);
  if (url === undefined) {
    url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(portraitSvg(look, owner, size <= 44 ? 'small' : 'large', hero))}`;
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(key, url);
  }
  return url;
}

/** A portrait <img>. Use setPortrait() to change it later (only touches `src` when the key changed). */
export function portrait(look: number | null, owner: PortraitOwner, size: number, cls = '', hero = false): HTMLImageElement {
  const img = document.createElement('img');
  img.className = `portrait ${cls}`.trim();
  img.alt = '';
  img.draggable = false;
  img.decoding = 'async';
  img.width = size;
  img.height = size;
  setPortrait(img, look, owner, size, hero);
  return img;
}

export function setPortrait(img: HTMLImageElement, look: number | null, owner: PortraitOwner, size: number, hero = false): void {
  const key = `${hero ? 'h' : ''}${look ?? 'x'}|${owner}|${size}`;
  if (img.dataset.pk === key) return;
  img.dataset.pk = key;
  img.src = portraitUrl(look, owner, size, hero);
}
