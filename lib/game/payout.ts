export const PROTOCOL_FEE_BPS = 200;
export const LOBBY_CAPACITY = 100;

export function toCents(sol: number): bigint {
  if (!Number.isFinite(sol) || sol <= 0) return 0n;
  return BigInt(Math.round(sol * 100));
}

export function fromCents(cents: bigint): number {
  return Number(cents) / 100;
}

export function survivorWeight(betCents: bigint, multiplier: number): bigint {
  if (betCents <= 0n || !Number.isFinite(multiplier) || multiplier <= 0) return 0n;
  const bps = BigInt(Math.max(0, Math.round(multiplier * 100)));
  return betCents * bps;
}

export interface RoundSettlement {
  feeCents: bigint;
  distributableCents: bigint;
  payouts: bigint[];
  rolloverCents: bigint;
}

export function settleRoundPot(potCents: bigint, weights: bigint[]): RoundSettlement {
  const safePot = potCents > 0n ? potCents : 0n;
  const live = weights.map((weight) => (weight > 0n ? weight : 0n));
  const totalWeight = live.reduce((sum, weight) => sum + weight, 0n);
  if (live.length === 0 || totalWeight === 0n) {
    return {
      feeCents: 0n,
      distributableCents: 0n,
      payouts: live.map(() => 0n),
      rolloverCents: safePot,
    };
  }

  const feeCents = (safePot * BigInt(PROTOCOL_FEE_BPS)) / 10_000n;
  const distributableCents = safePot - feeCents;
  const payouts = live.map((weight) => (distributableCents * weight) / totalWeight);
  const paid = payouts.reduce((sum, payout) => sum + payout, 0n);
  if (paid > distributableCents) {
    throw new Error("Survivor payouts exceeded the distributable pot");
  }
  return { feeCents, distributableCents, payouts, rolloverCents: 0n };
}

export function sharePercent(payoutCents: bigint, distributableCents: bigint): number {
  if (distributableCents <= 0n || payoutCents <= 0n) return 0;
  return Number((payoutCents * 10_000n) / distributableCents) / 100;
}
