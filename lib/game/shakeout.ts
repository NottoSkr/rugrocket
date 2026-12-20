export function scheduleShakeouts(flightStartedAt: number) {
  // Shakeout times are drawn from the flight clock alone. They do not use the
  // hidden crash time, so a wick can land immediately before a real crash.
  const horizonMs = 16_000;
  const count = Math.random() > 0.38 ? 2 : 1;
  const shakes: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < count; i++) {
    const duration = 500 + Math.floor(Math.random() * 201);
    const earliest = flightStartedAt + 700 + i * 1500;
    const latestStart = flightStartedAt + horizonMs - duration;
    if (latestStart <= earliest) continue;
    const start = earliest + Math.floor(Math.random() * (latestStart - earliest));
    if (shakes.some((shake) => start < shake.end + 700 && start + duration > shake.start - 700)) continue;
    shakes.push({ start, end: start + duration });
  }
  return shakes;
}
