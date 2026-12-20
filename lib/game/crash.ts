export const GROWTH = 0.12;
export const HOUSE_EDGE_PERCENT = 1;
export const INSTANT_RUG_MODULUS = 33;
export const MAX_CRASH = 10_000;
export const MAX_PERSONAL = 1 + (MAX_CRASH - 1) * 2;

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
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 1;
  const raw = Math.exp(GROWTH * (elapsedMs / 1000));
  if (!Number.isFinite(raw)) return MAX_CRASH;
  return Math.min(MAX_CRASH, Math.max(1, raw));
}

export function blowoutThresholdAbove(floor: number, bytes: Uint8Array | number[]): number {
  const safeFloor = Number.isFinite(floor) ? Math.max(1, floor) : 1;
  const drawn = crashPointFromRandomness(bytes);
  if (drawn > safeFloor) return Math.min(MAX_PERSONAL, drawn);
  const spare = Array.from(bytes).slice(8, 10);
  const unit = ((spare[0] ?? 0) + (spare[1] ?? 0) * 256) / 65535;
  const bumped = safeFloor + 0.2 + unit * 2.4;
  return Math.min(MAX_PERSONAL, Math.max(safeFloor + 0.01, bumped));
}

export function personalMultiplier(chart: number, boosted: boolean): number {
  const safeChart = Number.isFinite(chart) ? Math.min(MAX_CRASH, Math.max(1, chart)) : 1;
  if (!boosted) return safeChart;
  const personal = 1 + (safeChart - 1) * 2;
  if (!Number.isFinite(personal)) return MAX_PERSONAL;
  return Math.min(MAX_PERSONAL, Math.max(1, personal));
}

export function timeToCrashMs(crashPoint: number): number {
  const capped = Number.isFinite(crashPoint) ? Math.min(MAX_CRASH, Math.max(1, crashPoint)) : 1;
  if (capped <= 1) return 400;
  return (Math.log(capped) / GROWTH) * 1000;
}

export function formatMult(value: number): string {
  const safe = Number.isFinite(value) ? value : 1;
  return `${safe.toFixed(2)}x`;
}

export function exitLabel(mult: number): string {
  if (mult < 2) return "PAPER HANDS";
  if (mult < 5) return "ESCAPED";
  return "DIAMOND HANDS";
}

export function heatPercent(personal: number, boosted: boolean): number {
  const climb = Math.max(0, (Number.isFinite(personal) ? personal : 1) - 1);
  const raw = boosted ? climb * 22 : climb * 10;
  return Math.max(0, Math.min(100, raw));
}
