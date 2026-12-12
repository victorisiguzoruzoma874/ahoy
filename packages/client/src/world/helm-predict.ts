// Local steering prediction for your own ship at the helm (DOM-free; unit-tested in helm-predict.test.ts).
//
// Why: the server owns the ship (server/world/ship.ts stepMotion). A rudder press used to show only after it reached
// the server, came back in a snapshot and the interpolation caught up (≈ RTT + render delay, 250–400 ms): the ship
// felt like it ignored the wheel, then kept turning after you let go.
//
// Now the own hull is drawn at   interpolated heading + U,   where U = ∫ ω(steer sent at t) dt over the last L seconds
// and L = the time a sent steer takes to show in the interpolated stream (RTT + render delay + half a server tick).
// That window is exactly the turning the server has been told about but the interpolation does not show yet, so the
// hull starts turning the frame you press and stops the frame you release. U only covers that window, so it never
// drifts: when you stop steering it is zero again within L. Only the heading is predicted; position, cannon balls and
// collisions stay on the server's timeline.
//
// The turn rate is the class/faction/sail model the server uses, times a learned scale (helm skill, sabotage — things
// the client can't see), fitted from the server's observed turn rate during steady turns.
import { factionMods, headingRate, SHIP_CLASSES, SPEED5_SAIL_LEVEL, SPEED5_TURN_FACTOR, wrapAngle, type FactionId, type ShipClassId } from '@ahoy/shared';

export const HELM_PREDICT = {
  /** Server tick wait before a received steer is applied (s): half of 1/TICK_RATE. */
  tickWaitSec: 0.025,
  /** Lead window clamp (s). */
  minLeadSec: 0.05, maxLeadSec: 0.8,
  /** Learned scale bounds and learning rate (1/s). */
  minScale: 0.4, maxScale: 2, learnRate: 1.5,
  /** Steer must have been steady this long before the visible window for its turn rate to teach the scale (s). */
  steadySec: 0.3,
  /** Steer history kept (s). */
  keepSec: 2,
} as const;

/** The server's turn rate (rad/s at full steer) for a ship, before helm skill and sabotage. */
export function modelTurnRate(shipClass: ShipClassId, faction: FactionId | 'npc', sail: number): number {
  const cls = SHIP_CLASSES[shipClass];
  if (!cls) return 0;
  const sailF = sail >= SPEED5_SAIL_LEVEL ? SPEED5_TURN_FACTOR : sail === SPEED5_SAIL_LEVEL - 1 ? 0.9 : 1;
  return cls.turnRate * factionMods(faction).turn * sailF;
}

export class HelmPredictor {
  /** Learned multiplier on the model turn rate. */
  scale = 1;
  /** Current heading lead (rad) to add to the interpolated heading. */
  lead = 0;
  /** Rate of change of `lead` this frame (rad/s), so heel/roll can follow the visible turn. */
  leadRate = 0;
  /** Steer changes (time s, steer −1..1), oldest first; each holds until the next. */
  private hist: { t: number; steer: number }[] = [];

  reset(): void { this.hist.length = 0; this.lead = 0; this.leadRate = 0; }

  /** Steer in effect at time t (0 before the first sample). */
  private steerAt(t: number): number {
    let s = 0;
    for (const h of this.hist) { if (h.t > t) break; s = h.steer; }
    return s;
  }

  /** ∫ steer dt over [a, b] (steer-seconds). */
  private steerIntegral(a: number, b: number): number {
    if (b <= a) return 0;
    let sum = 0, cur = this.steerAt(a), t = a;
    for (const h of this.hist) {
      if (h.t <= a) continue;
      if (h.t >= b) break;
      sum += cur * (h.t - t); cur = h.steer; t = h.t;
    }
    return sum + cur * (b - t);
  }

  /**
   * One frame.
   * @param now        local time (s)
   * @param steer      the steer the server has been sent (−1..1), 0 when not at the helm / docked / sinking
   * @param rate       model turn rate (rad/s at full steer), see modelTurnRate
   * @param latencySec RTT + render delay (s)
   * @param observed   the server's turn rate at the render time (rad/s), or null if unknown
   */
  step(now: number, steer: number, rate: number, latencySec: number, observed: number | null, dt: number): number {
    const last = this.hist[this.hist.length - 1];
    if (!last || last.steer !== steer) this.hist.push({ t: now, steer });
    while (this.hist.length > 1 && this.hist[1].t < now - HELM_PREDICT.keepSec) this.hist.shift();
    const L = Math.max(HELM_PREDICT.minLeadSec, Math.min(HELM_PREDICT.maxLeadSec, latencySec + HELM_PREDICT.tickWaitSec));

    // Learn the scale from steady turns now visible in the interpolated stream.
    const visSteer = this.steerAt(now - L);
    if (observed !== null && Math.abs(visSteer) > 0.3 && rate > 1e-4 && dt > 0
      && this.steerAt(now - L - HELM_PREDICT.steadySec) === visSteer && !this.changedBetween(now - L - HELM_PREDICT.steadySec, now - L)) {
      const expected = headingRate(visSteer, rate);
      const ratio = observed / expected;
      if (Number.isFinite(ratio) && ratio > 0) {
        const target = Math.max(HELM_PREDICT.minScale, Math.min(HELM_PREDICT.maxScale, ratio));
        this.scale += (target - this.scale) * (1 - Math.exp(-dt * HELM_PREDICT.learnRate));
      }
    }

    // headingRate(steer, k) = −steer·k, so U = −k·scale·∫steer.
    const next = -rate * this.scale * this.steerIntegral(now - L, now);
    this.leadRate = dt > 0 ? wrapAngle(next - this.lead) / dt : 0;
    this.lead = next;
    return this.lead;
  }

  private changedBetween(a: number, b: number): boolean {
    for (const h of this.hist) if (h.t > a && h.t <= b) return true;
    return false;
  }
}
