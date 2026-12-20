export function scheduleShakeouts(flightStartedAt: number, crashAt: number) {
  const flightMs = crashAt - flightStartedAt;
  if (flightMs < 3200) return [];
  const count = flightMs >= 7000 && Math.random() > 0.4 ? 2 : 1;
  const shakes: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < count; i++) {
    const duration = 500 + Math.floor(Math.random() * 201);
    const earliest = flightStartedAt + 900 + i * 1600;
    const latestEnd = crashAt - 1500;
    const latestStart = latestEnd - duration;
    if (latestStart <= earliest) continue;
    const start = earliest + Math.floor(Math.random() * (latestStart - earliest));
    if (shakes.some((shake) => start < shake.end + 700 && start + duration > shake.start - 700)) continue;
    shakes.push({ start, end: start + duration });
  }
  return shakes;
}
