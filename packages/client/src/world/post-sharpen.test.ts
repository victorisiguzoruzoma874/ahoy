import { describe, expect, it } from 'vitest';
import { sharpenAmount } from './post';

describe('sharpening strength', () => {
  it('is a light touch at native resolution and stronger the further the render ratio is below the screen\'s', () => {
    expect(sharpenAmount(2, 2)).toBeCloseTo(0.25);
    expect(sharpenAmount(1, 1)).toBeCloseTo(0.25);
    expect(sharpenAmount(1.5, 2)).toBeGreaterThan(sharpenAmount(2, 2));
    expect(sharpenAmount(1.5, 2)).toBeCloseTo(0.475);                       // the default ceiling on a 2x laptop
    expect(sharpenAmount(1.125, 2)).toBeGreaterThan(sharpenAmount(1.5, 2));  // the adaptive scale trimmed it further
  });
  it('never exceeds 0.7 and never goes negative, whatever the ratios', () => {
    for (const [r, d] of [[0.5, 3], [1, 3], [3, 1], [2.5, 2], [1, 1]] as const) {
      const a = sharpenAmount(r, d); expect(a).toBeGreaterThanOrEqual(0.25); expect(a).toBeLessThanOrEqual(0.7);
    }
  });
});
