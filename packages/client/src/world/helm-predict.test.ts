import { describe, expect, it } from 'vitest';
import { headingRate } from '@ahoy/shared';
import { HELM_PREDICT, HelmPredictor, modelTurnRate } from './helm-predict';

/**
 * Simulate: the client sends steer at local time; the server (true rate = rate·trueScale) applies it `latency` later;
 * the interpolated stream shows the server heading at that delay. Returns per-frame drawn and "ideal" headings, where
 * ideal = the heading the ship would have if the server answered instantly.
 */
function simulate(steerAt: (t: number) => number, rate: number, trueScale: number, latency: number, seconds: number) {
  const p = new HelmPredictor();
  const dt = 1 / 60;
  let ideal = 0;
  const shown: { t: number; drawn: number; ideal: number }[] = [];
  let server = 0;
  for (let i = 0; i < seconds / dt; i++) {
    const t = i * dt;
    const delayedSteer = steerAt(t - latency);
    const prevServer = server;
    server += headingRate(delayedSteer, rate * trueScale) * dt;
    ideal += headingRate(steerAt(t), rate * trueScale) * dt;
    const observed = (server - prevServer) / dt;
    const lead = p.step(t, steerAt(t), rate, latency - HELM_PREDICT.tickWaitSec, observed, dt);
    shown.push({ t, drawn: server + lead, ideal });
  }
  return { shown, p };
}

describe('HelmPredictor', () => {
  it('turns the hull the frame the wheel is pressed and stops when released', () => {
    const steer = (t: number) => (t >= 1 && t < 3 ? 1 : 0);
    const { shown } = simulate(steer, 0.8, 1, 0.3, 5);
    for (const f of shown) expect(Math.abs(f.drawn - f.ideal)).toBeLessThan(0.02);
    // After release (and the window) no lead remains: drawn = server.
    const end = shown[shown.length - 1];
    expect(Math.abs(end.drawn - end.ideal)).toBeLessThan(1e-6);
  });

  it('learns an unseen turn-rate multiplier (helm skill / sabotage) during a steady turn', () => {
    const steer = (t: number) => (t >= 0.5 ? -1 : 0);
    const { shown, p } = simulate(steer, 0.6, 1.3, 0.25, 6);
    expect(p.scale).toBeGreaterThan(1.25);
    expect(p.scale).toBeLessThan(1.35);
    const late = shown.filter(f => f.t > 4);
    for (const f of late) expect(Math.abs(f.drawn - f.ideal)).toBeLessThan(0.03);
  });

  it('never accumulates: zero lead whenever the wheel has been centred for the latency window', () => {
    const steer = (t: number) => Math.sin(t * 3) > 0.2 ? 1 : Math.sin(t * 3) < -0.2 ? -1 : 0;
    const p = new HelmPredictor();
    for (let i = 0; i < 600; i++) p.step(i / 60, steer(i / 60), 0.7, 0.3, null, 1 / 60);
    for (let i = 600; i < 660; i++) p.step(i / 60, 0, 0.7, 0.3, null, 1 / 60);
    expect(Math.abs(p.lead)).toBe(0);
  });

  it('model turn rate follows the sail-5 turn penalty', () => {
    const base = modelTurnRate('light_skiff', 'npc', 2);
    expect(base).toBeGreaterThan(0);
    expect(modelTurnRate('light_skiff', 'npc', 5)).toBeLessThan(base);
  });
});
