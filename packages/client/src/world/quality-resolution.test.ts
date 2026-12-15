import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MAX_PIXEL_RATIO, QualityManager, boostCeiling, pixelRatioFor } from './quality';

describe('pixel ratio', () => {
  it('caps a 2x screen at the ceiling, leaves 1x screens alone and keeps the High preset at 2', () => {
    expect(pixelRatioFor(2, 2, 1)).toBe(DEFAULT_MAX_PIXEL_RATIO);
    expect(pixelRatioFor(2, 3, 1)).toBe(DEFAULT_MAX_PIXEL_RATIO);
    expect(pixelRatioFor(2, 1, 1)).toBe(1);
    expect(pixelRatioFor(2, 2, 1, 2)).toBe(2);              // `?pr=2` restores the full ratio
    expect(new QualityManager().preset.pixelRatio).toBe(2);   // the High preset itself is untouched
  });
  it('lets the adaptive scale trim every screen (it used to do nothing below a 2x ratio)', () => {
    expect(pixelRatioFor(2, 1, 0.75)).toBeCloseTo(0.75);
    expect(pixelRatioFor(2, 1.25, 0.75)).toBeCloseTo(0.9375);
    expect(pixelRatioFor(2, 2, 0.75)).toBeCloseTo(1.125);
  });
});

describe('adaptive quality', () => {
  afterEach(() => vi.unstubAllGlobals());
  const feed = (q: QualityManager, fps: number, secs: number) => { for (let i = 0; i < fps * secs; i++) q.sample(1 / fps); };
  it('trims resolution first, then the shadow map, and restores in the reverse order', () => {
    vi.stubGlobal('document', { hidden: false });
    const q = new QualityManager(); const tiers: number[] = []; q.onShadowTier(t => tiers.push(t));
    feed(q, 20, 6);   // warm-up
    for (let i = 0; i < 12 && q.resolutionScale > 0.75; i++) feed(q, 20, 8);
    expect(q.resolutionScale).toBe(0.75); expect(q.shadowTier).toBe(0);
    feed(q, 20, 8);
    expect(q.shadowTier).toBe(1); expect(tiers).toEqual([1]);
    feed(q, 60, 8); feed(q, 60, 8);
    expect(q.shadowTier).toBe(0); expect(tiers).toEqual([1, 0]);
    for (let i = 0; i < 12; i++) feed(q, 60, 8);
    expect(q.resolutionScale).toBe(1);
  });
});

describe('headroom boost', () => {
  afterEach(() => vi.unstubAllGlobals());
  const feed = (q: QualityManager, fps: number, secs: number) => { for (let i = 0; i < fps * secs; i++) q.sample(1 / fps); };
  const calm = (q: QualityManager, windows: number) => { for (let i = 0; i < windows; i++) feed(q, 60, 8); };
  const screen = (dpr: number, extra: object = {}) => { vi.stubGlobal('document', { hidden: false }); vi.stubGlobal('window', { devicePixelRatio: dpr, ...extra }); };

  it('the ratio may rise to the preset’s and the screen’s own ratio, never past either', () => {
    expect(pixelRatioFor(2, 2, 4 / 3)).toBeCloseTo(2);
    expect(pixelRatioFor(2, 2, 2)).toBe(2);              // clamped
    expect(pixelRatioFor(2, 3, 2)).toBe(2);              // the preset's ratio is the top, not the screen's
    expect(pixelRatioFor(2, 1, 1.3)).toBe(1);            // a 1x screen has nothing to gain
    expect(boostCeiling(2, 2)).toBeCloseTo(4 / 3); expect(boostCeiling(2, 1)).toBe(1); expect(boostCeiling(1.5, 3)).toBe(1);
    expect(boostCeiling(2, 2, 2)).toBe(1);               // an explicit `?pr=2` is already at the top
  });
  it('climbs one small step at a time while frames hold at the display rate, and settles at the High ratio', () => {
    screen(2); const q = new QualityManager(); const seen: number[] = []; q.onResolutionChange(() => seen.push(q.resolutionScale));
    feed(q, 60, 4); calm(q, 30);
    expect(q.resolutionScale).toBeCloseTo(4 / 3, 2); expect(q.pixelRatio(2)).toBeCloseTo(2, 1);
    expect(seen.every((v, i) => i === 0 || Math.abs(v - seen[i - 1]!) <= 0.05 + 1e-9)).toBe(true);   // small steps only
    const n = seen.length; calm(q, 10); expect(seen.length).toBe(n);                                  // settled: no more resizes
  });
  it('does nothing on a 1x screen, with `?boost=0`, with an explicit ratio or on a slow machine', () => {
    screen(1); let q = new QualityManager(); feed(q, 60, 4); calm(q, 20); expect(q.resolutionScale).toBe(1);
    screen(2, { __ahoyNoBoost: true }); q = new QualityManager(); feed(q, 60, 4); calm(q, 20); expect(q.resolutionScale).toBe(1);
    screen(2); q = new QualityManager(); feed(q, 45, 4); for (let i = 0; i < 20; i++) feed(q, 45, 8); expect(q.resolutionScale).toBe(1);   // 45 fps is not headroom
  });
  /** Feeds `fps` frames until the render scale changes (a measurement window can mix frame rates otherwise), then lets the warm-up that follows pass at 60. */
  const until = (q: QualityManager, fps: number, then = true) => {
    const s0 = q.resolutionScale; for (let i = 0; i < fps * 30 && q.resolutionScale === s0; i++) q.sample(1 / fps);
    if (then) feed(q, 60, 3.2);
  };
  it('a boost step that costs frames is undone and the boost waits, longer each time', () => {
    screen(2); const q = new QualityManager(); feed(q, 60, 4);
    for (let g = 0; q.resolutionScale < 1.33 && g < 14; g++) until(q, 60, false);
    const top = q.resolutionScale; expect(top).toBeCloseTo(4 / 3, 2); feed(q, 60, 3.2);
    until(q, 40);                                          // the last step was too costly
    expect(q.resolutionScale).toBeCloseTo(top - 0.05, 2);  // that step is undone, not the whole boost
    const held = q.resolutionScale;
    calm(q, 3); expect(q.resolutionScale).toBe(held);      // waiting: 24 s of calm is not enough (60 s)
    for (let g = 0; g < 12 && q.resolutionScale <= held; g++) calm(q, 1);
    expect(q.resolutionScale).toBeGreaterThan(held);       // tried again after the wait
    const again = q.resolutionScale; feed(q, 60, 3.2);
    until(q, 40); expect(q.resolutionScale).toBeLessThan(again);
    const held2 = q.resolutionScale;
    calm(q, 12); expect(q.resolutionScale).toBe(held2);    // the second wait is longer (120 s): 96 s of calm is not enough
  });
});
