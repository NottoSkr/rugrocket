export const GROWTH = 0.12;
export const HOUSE_EDGE_PERCENT = 1;
export const INSTANT_RUG_MODULUS = 33;
export const MAX_CRASH = 10_000;

export function bytesToHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function crashPointFromRandomness(bytes: Uint8Array | number[]): number {
  const head = Array.from(bytes).slice(0, 8);
  // Reconstruct the little-endian u64 with two u32 halves so the formula matches
  // the on-chain program without depending on BigInt literal support.
  const lo =
    (head[0] ?? 0) +
    (head[1] ?? 0) * 0x100 +
    (head[2] ?? 0) * 0x10000 +
    (head[3] ?? 0) * 0x1000000;
  const hi =
    (head[4] ?? 0) +
    (head[5] ?? 0) * 0x100 +
    (head[6] ?? 0) * 0x10000 +
    (head[7] ?? 0) * 0x1000000;
  const sampleMod = (hi * (0x100000000 % INSTANT_RUG_MODULUS) + lo) % INSTANT_RUG_MODULUS;
  if (sampleMod === 0) return 1;
  const r = hi >>> 0;
  const rawBps = Math.floor((2 ** 32 * (100 - HOUSE_EDGE_PERCENT)) / (r + 1));
  const capped = Math.max(100, Math.min(1_000_000, rawBps));
  return capped / 100;
}

export function chartMultiplier(elapsedMs: number): number {
  const t = Math.max(0, elapsedMs) / 1000;
  return Math.max(1, Math.exp(GROWTH * t));
}

export function personalMultiplier(chart: number, boosted: boolean): number {
  if (!boosted) return chart;
  return 1 + (chart - 1) * 2;
}

export function timeToCrashMs(crashPoint: number): number {
  if (crashPoint <= 1) return 400;
  return (Math.log(crashPoint) / GROWTH) * 1000;
}

export function formatMult(value: number): string {
  return `${value.toFixed(2)}x`;
}

export function exitLabel(mult: number): string {
  if (mult < 2) return "PAPER HANDS";
  if (mult < 5) return "ESCAPED";
  return "DIAMOND HANDS";
}

export function heatPercent(personal: number, boosted: boolean): number {
  const climb = Math.max(0, personal - 1);
  const raw = boosted ? climb * 22 : climb * 10;
  return Math.max(0, Math.min(100, raw));
}
