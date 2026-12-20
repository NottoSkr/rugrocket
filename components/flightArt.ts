import type { GameTheme } from "@/lib/game/themes";

export interface Pose {
  x: number;
  y: number;
  angle: number;
}

const TRAIL_MS = 2400;

/** Smooth, never-flat climb: rises fast early, keeps easing upward at high multipliers. */
function climbFor(mult: number) {
  const lift = Math.log(Math.max(1, mult)) / Math.log(4);
  return 1 - 1 / (1 + lift);
}

function headX(w: number, elapsedMs: number) {
  const launchX = w * 0.18;
  const cruiseX = w * 0.5;
  const easeT = Math.min(1, Math.max(0, elapsedMs) / 1600);
  const ease = 1 - (1 - easeT) ** 3;
  return launchX + (cruiseX - launchX) * ease;
}

/**
 * One point on the flight line, `ageMs` behind the craft. The craft always rides
 * the head of this same line, so the curve and the vehicle can never drift apart.
 */
export function flightPoint(
  w: number,
  h: number,
  elapsedMs: number,
  ageMs: number,
  chart: (ms: number) => number,
) {
  const hx = headX(w, elapsedMs);
  const tailX = w * 0.04;
  const x = hx - (ageMs / TRAIL_MS) * (hx - tailX);
  const sample = Math.max(0, elapsedMs - ageMs);
  const y = h * 0.74 - climbFor(chart(sample)) * h * 0.46;
  return { x, y };
}

export const FLIGHT_TRAIL_MS = TRAIL_MS;

export function flightPose(
  w: number,
  h: number,
  elapsedMs: number,
  phase: string,
  t: number,
  heat: number,
  chart: (ms: number) => number,
): Pose {
  const launchX = w * 0.18;
  const launchY = h * 0.74;
  void heat;
  if (phase === "betting" || elapsedMs <= 0) {
    return { x: launchX, y: launchY + Math.sin(t / 640) * 0.6, angle: -0.38 };
  }
  const head = flightPoint(w, h, elapsedMs, 0, chart);
  const back = flightPoint(w, h, elapsedMs, 160, chart);
  const slope = Math.atan2(head.y - back.y, Math.max(1, head.x - back.x));
  const angle = Math.max(-1.05, Math.min(-0.18, slope));
  const bob = phase === "flying" ? Math.sin(t / 280) * 0.6 : 0;
  return { x: head.x, y: head.y + bob, angle };
}

export function worldScroll(elapsedMs: number, mult: number, phase: string, t: number): number {
  if (phase === "betting") return (t / 50) % 80;
  return elapsedMs * 0.05 + Math.log(Math.max(1, mult)) * 120;
}

export function drawWorld(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: GameTheme,
  t: number,
  scroll: number,
) {
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, theme.skyTop);
  sky.addColorStop(1, theme.skyBottom);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  if (theme.atmosphere === "snow") drawChristmasWorld(ctx, w, h, t, scroll);
  else if (theme.atmosphere === "stadium") drawStadiumWorld(ctx, w, h, t, scroll);
  else if (theme.atmosphere === "fireworks") drawNewYearWorld(ctx, w, h, t, scroll);
  else drawTrenchWorld(ctx, w, h, t, scroll);
}

function wrap(value: number, span: number) {
  return ((value % span) + span) % span;
}

function drawChristmasWorld(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, scroll: number) {
  const moonX = w * 0.82;
  const moonY = h * 0.16;
  const halo = ctx.createRadialGradient(moonX, moonY, 4, moonX, moonY, 46);
  halo.addColorStop(0, "rgba(255, 244, 210, 0.55)");
  halo.addColorStop(1, "transparent");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(moonX, moonY, 46, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#f4e7c5";
  ctx.beginPath();
  ctx.arc(moonX, moonY, 14, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = themeCut(ctx, moonX + 6, moonY - 2);
  ctx.beginPath();
  ctx.arc(moonX + 6, moonY - 2, 12, 0, Math.PI * 2);
  ctx.fill();

  for (let band = 0; band < 3; band++) {
    ctx.beginPath();
    const yBase = h * (0.18 + band * 0.05);
    for (let x = 0; x <= w; x += 8) {
      const y = yBase + Math.sin(x / 46 + t / 700 + band) * 10;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = band === 1 ? "rgba(125, 249, 255, 0.28)" : "rgba(255, 77, 109, 0.22)";
    ctx.lineWidth = 8 - band;
    ctx.stroke();
  }

  const villageShift = Math.min(h * 0.55, scroll * 0.35);
  ctx.save();
  ctx.translate(-scroll * 0.12, villageShift);
  drawVillage(ctx, w, h);
  ctx.restore();

  for (let layer = 0; layer < 3; layer++) {
    const speed = 0.25 + layer * 0.28;
    const count = 18 + layer * 8;
    for (let i = 0; i < count; i++) {
      const x = wrap(i * 73 + scroll * speed * 0.4, w + 20) - 10;
      const y = wrap(i * 47 + scroll * speed, h + 20) - 10;
      ctx.fillStyle = `rgba(226, 242, 255, ${0.28 + layer * 0.18})`;
      ctx.beginPath();
      ctx.arc(x, y, 0.8 + layer * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (let i = 0; i < 7; i++) {
    const x = wrap(i * 140 - scroll * 0.2, w + 40);
    const y = 36 + (i % 3) * 28;
    drawOrnament(ctx, x, y, i % 2 ? "#ff4d6d" : "#f6d37a");
  }
}

function themeCut(ctx: CanvasRenderingContext2D, x: number, y: number) {
  void ctx;
  void x;
  void y;
  return "#07101f";
}

function drawVillage(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const base = h * 0.92;
  ctx.fillStyle = "#0a1424";
  ctx.fillRect(-40, base - 18, w + 80, 80);
  for (let i = 0; i < 9; i++) {
    const x = i * (w / 8) - 10;
    const height = 28 + (i % 3) * 16;
    ctx.fillStyle = i % 2 ? "#122033" : "#0e1a2c";
    ctx.fillRect(x, base - height, 34, height);
    ctx.fillStyle = "#f6d37a";
    ctx.fillRect(x + 8, base - height + 10, 5, 6);
    ctx.fillRect(x + 20, base - height + 10, 5, 6);
    ctx.fillStyle = "#d7ecff";
    ctx.beginPath();
    ctx.moveTo(x - 4, base - height);
    ctx.lineTo(x + 17, base - height - 16);
    ctx.lineTo(x + 38, base - height);
    ctx.fill();
  }
  for (let i = 0; i < 6; i++) {
    const x = 24 + i * (w / 5.5);
    drawPine(ctx, x, base - 8, 34 + (i % 3) * 8);
  }
}

function drawPine(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  ctx.fillStyle = "#163024";
  ctx.beginPath();
  ctx.moveTo(x, y - size);
  ctx.lineTo(x - size * 0.38, y);
  ctx.lineTo(x + size * 0.38, y);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#e8f6ff";
  ctx.beginPath();
  ctx.moveTo(x, y - size);
  ctx.lineTo(x - size * 0.16, y - size * 0.62);
  ctx.lineTo(x + size * 0.16, y - size * 0.62);
  ctx.fill();
}

function drawOrnament(ctx: CanvasRenderingContext2D, x: number, y: number, color: string) {
  ctx.strokeStyle = "rgba(246, 211, 122, 0.55)";
  ctx.beginPath();
  ctx.moveTo(x, y - 10);
  ctx.lineTo(x, y - 4);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.beginPath();
  ctx.arc(x - 1.4, y - 1.4, 1.3, 0, Math.PI * 2);
  ctx.fill();
}

function drawStadiumWorld(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, scroll: number) {
  ctx.fillStyle = "#081018";
  ctx.beginPath();
  ctx.moveTo(0, h * 0.34);
  ctx.quadraticCurveTo(w * 0.5, h * 0.18, w, h * 0.34);
  ctx.lineTo(w, h * 0.48);
  ctx.quadraticCurveTo(w * 0.5, h * 0.34, 0, h * 0.48);
  ctx.fill();

  for (const x of [w * 0.16, w * 0.5, w * 0.84]) {
    const beam = ctx.createLinearGradient(x, 0, x, h);
    beam.addColorStop(0, "rgba(255,255,255,0.2)");
    beam.addColorStop(1, "transparent");
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(x - 10, 0);
    ctx.lineTo(x + 10, 0);
    ctx.lineTo(x + 78, h);
    ctx.lineTo(x - 78, h);
    ctx.fill();
  }

  for (let i = 0; i < 40; i++) {
    const x = wrap(i * 53 - scroll * 0.15, w);
    const y = h * 0.3 + (i % 5) * 7;
    ctx.fillStyle = i % 3 ? "rgba(255, 214, 140, 0.35)" : "rgba(120, 220, 255, 0.28)";
    ctx.beginPath();
    ctx.arc(x, y, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }

  const turfTop = h * 0.58 + Math.min(h * 0.2, scroll * 0.08);
  ctx.fillStyle = "#0b241c";
  ctx.fillRect(0, turfTop, w, h - turfTop);
  const marks = [
    { label: "10 YD · 2x", at: 0.22 },
    { label: "50 YD · 5x", at: 0.5 },
    { label: "TD · 10x", at: 0.78 },
  ];
  ctx.font = "600 11px Inter, sans-serif";
  for (const mark of marks) {
    const y = turfTop + (h - turfTop) * mark.at;
    if (y < turfTop + 12 || y > h - 8) continue;
    ctx.strokeStyle = "rgba(62, 224, 255, 0.35)";
    ctx.beginPath();
    ctx.moveTo(12, y);
    ctx.lineTo(w - 12, y);
    ctx.stroke();
    ctx.fillStyle = "rgba(255, 246, 216, 0.88)";
    ctx.textAlign = "right";
    ctx.fillText(mark.label, w - 16, y - 6);
    ctx.textAlign = "left";
  }

  const postX = w * 0.78 - scroll * 0.05;
  ctx.strokeStyle = "#f6d37a";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(postX, turfTop + 8);
  ctx.lineTo(postX, turfTop - 36);
  ctx.moveTo(postX - 16, turfTop - 28);
  ctx.lineTo(postX + 16, turfTop - 28);
  ctx.stroke();

  for (let i = 0; i < 16; i++) {
    const x = wrap(i * 61 + t / 18, w);
    const y = wrap(i * 37 + scroll * 0.5, h);
    ctx.fillStyle = i % 2 ? "rgba(62,224,255,0.7)" : "rgba(255,176,32,0.7)";
    ctx.fillRect(x, y, 3, 5);
  }
}

function drawNewYearWorld(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, scroll: number) {
  const shift = Math.min(h * 0.42, scroll * 0.28);
  ctx.save();
  ctx.translate(0, shift);
  ctx.fillStyle = "#0c0a08";
  for (let i = 0; i < 12; i++) {
    const bw = 28 + (i % 4) * 10;
    const bh = 50 + (i % 5) * 22;
    const x = i * (w / 11) - 8;
    ctx.fillRect(x, h * 0.78 - bh, bw, bh + 40);
    ctx.fillStyle = "rgba(245, 196, 81, 0.55)";
    for (let wy = 0; wy < 4; wy++) {
      ctx.fillRect(x + 6, h * 0.78 - bh + 8 + wy * 12, 4, 5);
      ctx.fillRect(x + 16, h * 0.78 - bh + 8 + wy * 12, 4, 5);
    }
    ctx.fillStyle = "#0c0a08";
  }
  const clockX = w * 0.7;
  const clockY = h * 0.42;
  ctx.fillStyle = "#1a140c";
  ctx.fillRect(clockX - 10, clockY, 20, h * 0.4);
  ctx.fillStyle = "#f5c451";
  ctx.beginPath();
  ctx.arc(clockX, clockY, 16, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#1a140c";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(clockX, clockY);
  ctx.lineTo(clockX + 7, clockY - 4);
  ctx.stroke();
  ctx.restore();

  const burst = Math.floor(t / 700);
  for (let b = 0; b < 3; b++) {
    const cx = w * (0.18 + ((burst + b * 3) % 7) * 0.1);
    const cy = h * (0.14 + ((burst + b) % 3) * 0.06);
    const radius = 10 + ((t / 30 + b * 12) % 28);
    ctx.strokeStyle = b === 1 ? "rgba(196, 132, 255, 0.55)" : "rgba(245, 196, 81, 0.6)";
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2 + t / 800;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang) * radius, cy + Math.sin(ang) * radius);
      ctx.stroke();
    }
  }

  for (let i = 0; i < 22; i++) {
    const x = wrap(i * 67 - scroll * 0.2, w);
    const y = wrap(h - (i * 31 + scroll * 0.55), h + 20);
    ctx.fillStyle = "rgba(255, 214, 120, 0.7)";
    ctx.beginPath();
    ctx.ellipse(x, y, 2.2, 3.4, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawTrenchWorld(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, scroll: number) {
  const nebula = ctx.createRadialGradient(w * 0.7, h * 0.22, 10, w * 0.7, h * 0.22, w * 0.4);
  nebula.addColorStop(0, "rgba(153, 69, 255, 0.28)");
  nebula.addColorStop(1, "transparent");
  ctx.fillStyle = nebula;
  ctx.fillRect(0, 0, w, h);

  const planetX = w * 0.78;
  const planetY = h * 0.2;
  ctx.fillStyle = "#1a1030";
  ctx.beginPath();
  ctx.arc(planetX, planetY, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(20, 241, 149, 0.55)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(planetX, planetY, 34, 8, -0.4, 0, Math.PI * 2);
  ctx.stroke();

  const horizon = h * 0.62 + Math.min(h * 0.18, scroll * 0.06);
  ctx.fillStyle = "#070b12";
  for (let i = 0; i < 14; i++) {
    const bh = 24 + (i % 4) * 18;
    const x = i * (w / 13);
    ctx.fillRect(x, horizon - bh, 22, bh + 30);
    ctx.fillStyle = i % 2 ? "rgba(20,241,149,0.45)" : "rgba(153,69,255,0.45)";
    ctx.fillRect(x + 6, horizon - bh + 8, 4, 4);
    ctx.fillStyle = "#070b12";
  }

  ctx.strokeStyle = "rgba(153, 69, 255, 0.28)";
  ctx.lineWidth = 1;
  const drift = wrap(scroll * 0.6, 36);
  for (let x = -40; x < w + 40; x += 36) {
    ctx.beginPath();
    ctx.moveTo(x + drift, horizon);
    ctx.lineTo(x + drift - 50, h);
    ctx.stroke();
  }
  for (let y = horizon; y < h; y += 18) {
    ctx.beginPath();
    ctx.moveTo(0, y + wrap(scroll * 0.3, 18));
    ctx.lineTo(w, y + wrap(scroll * 0.3, 18));
    ctx.stroke();
  }

  for (let i = 0; i < 8; i++) {
    const x = 30 + i * (w / 8) - wrap(scroll * 0.25, w / 8);
    const up = i % 2 === 0;
    const top = horizon - 70 - (i % 3) * 12;
    ctx.strokeStyle = up ? "#14f195" : "#ff3b5c";
    ctx.fillStyle = up ? "rgba(20,241,149,0.75)" : "rgba(255,59,92,0.75)";
    ctx.beginPath();
    ctx.moveTo(x, top - 10);
    ctx.lineTo(x, top + 28);
    ctx.stroke();
    ctx.fillRect(x - 4, top, 8, 16);
  }
  void t;
}

export function drawExhaust(
  ctx: CanvasRenderingContext2D,
  pose: Pose,
  theme: GameTheme,
  boosted: boolean,
  t: number,
) {
  ctx.save();
  ctx.translate(pose.x, pose.y);
  ctx.rotate(pose.angle);
  const len = (boosted ? 54 : 36) + Math.sin(t / 36) * 5;
  const plume = ctx.createLinearGradient(-8, 0, -8 - len, 0);
  plume.addColorStop(0, "rgba(255,255,255,0.95)");
  plume.addColorStop(0.28, boosted ? "rgba(255, 79, 216, 0.9)" : theme.trail);
  plume.addColorStop(1, "transparent");
  ctx.fillStyle = plume;
  ctx.beginPath();
  ctx.moveTo(-10, -7);
  ctx.quadraticCurveTo(-10 - len * 0.55, -3, -10 - len, 0);
  ctx.quadraticCurveTo(-10 - len * 0.55, 3, -10, 7);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function drawCraft(
  ctx: CanvasRenderingContext2D,
  pose: Pose,
  theme: GameTheme,
  flying: boolean,
  boosted: boolean,
  t: number,
  heat: number,
  w: number,
) {
  ctx.save();
  ctx.translate(pose.x, pose.y);
  ctx.rotate(pose.angle);
  const scale = w < 520 ? 2.35 : 2.7;
  ctx.scale(scale, scale);
  if (boosted) {
    ctx.shadowColor = heat > 0.55 ? "#ff4fd8" : "#ffd166";
    ctx.shadowBlur = 16 + heat * 14;
  }
  if (theme.vehicle === "sleigh") drawSleigh(ctx, flying, boosted, t);
  else if (theme.vehicle === "football") drawFootball(ctx, flying, boosted, t);
  else if (theme.vehicle === "gold-rocket") drawGoldRocket(ctx, flying, boosted, t);
  else drawCyberRocket(ctx, flying, boosted, t);
  ctx.restore();
}

function metal(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, a: string, b: string) {
  const grad = ctx.createLinearGradient(x0, y0, x1, y1);
  grad.addColorStop(0, a);
  grad.addColorStop(0.45, b);
  grad.addColorStop(1, a);
  return grad;
}

function drawReindeer(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = "#e7f7ff";
  ctx.beginPath();
  ctx.ellipse(0, 0, 8.5, 3.6, -0.12, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(8.2, -1.4, 3.2, 2.4, -0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#f4fbff";
  ctx.beginPath();
  ctx.moveTo(10.4, -2.2);
  ctx.lineTo(13.6, -1.2);
  ctx.lineTo(10.2, 0.2);
  ctx.fill();
  ctx.strokeStyle = "#c9ecff";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(7.2, -3.4);
  ctx.lineTo(5.4, -9.2);
  ctx.lineTo(8.4, -5.2);
  ctx.moveTo(9.2, -3.6);
  ctx.lineTo(10.6, -9.6);
  ctx.lineTo(11.2, -4.6);
  ctx.stroke();
  ctx.fillStyle = "#9ad8ff";
  ctx.fillRect(-3.2, 2.4, 1.5, 4.2);
  ctx.fillRect(2.4, 2.2, 1.5, 4.4);
  ctx.fillStyle = "#16324a";
  ctx.beginPath();
  ctx.arc(9.1, -1.8, 0.7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ff5d78";
  ctx.beginPath();
  ctx.arc(12.6, -1.1, 0.9, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawSleigh(ctx: CanvasRenderingContext2D, flying: boolean, boosted: boolean, t: number) {
  if (flying) drawPlume(ctx, boosted, t, "#7df9ff", "#f6d37a");

  ctx.strokeStyle = "rgba(246, 211, 122, 0.9)";
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(16, -3);
  ctx.quadraticCurveTo(30, -10, 42, -6);
  ctx.moveTo(16, 1);
  ctx.quadraticCurveTo(30, 5, 44, -1);
  ctx.stroke();

  drawReindeer(ctx, 50, -5, 0.92);
  drawReindeer(ctx, 58, 2, 0.78);

  ctx.fillStyle = metal(ctx, -20, -14, 20, 10, "#ff6b84", "#5c0e20");
  ctx.beginPath();
  ctx.moveTo(-20, 2);
  ctx.quadraticCurveTo(-18, -12, -4, -13);
  ctx.lineTo(12, -9);
  ctx.quadraticCurveTo(20, -3, 16, 4);
  ctx.quadraticCurveTo(-2, 10, -20, 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 220, 180, 0.6)";
  ctx.lineWidth = 0.8;
  ctx.stroke();

  ctx.fillStyle = "#f6d37a";
  ctx.fillRect(-18, -2, 32, 1.4);
  ctx.fillStyle = "rgba(255,255,255,0.28)";
  ctx.beginPath();
  ctx.ellipse(-2, -8, 9, 2.1, -0.18, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#2a1018";
  ctx.beginPath();
  ctx.ellipse(-4, -8, 4.2, 4.6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffd7c2";
  ctx.beginPath();
  ctx.arc(-3.2, -8.4, 2.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff4f0";
  ctx.beginPath();
  ctx.arc(-3.2, -6.2, 2.4, 0.2, Math.PI - 0.2);
  ctx.fill();
  ctx.fillStyle = "#ff4d6d";
  ctx.beginPath();
  ctx.moveTo(-6.2, -10.4);
  ctx.lineTo(-1.2, -11.2);
  ctx.lineTo(-2.4, -8.2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(-0.6, -11.4, 1.1, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#ff4d6d";
  ctx.fillRect(4, -12, 7, 6);
  ctx.fillStyle = "#f6d37a";
  ctx.fillRect(7, -12, 1.3, 6);
  ctx.fillRect(4, -9.6, 7, 1.2);

  ctx.strokeStyle = "#f6d37a";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(-18, 8);
  ctx.quadraticCurveTo(0, 15, 18, 7);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.lineWidth = 0.6;
  ctx.stroke();
  ctx.fillStyle = "#f6d37a";
  ctx.fillRect(-19, 6, 2.2, 4);
  ctx.fillRect(16, 5, 2.2, 4);
}

function drawFootball(ctx: CanvasRenderingContext2D, flying: boolean, boosted: boolean, t: number) {
  if (flying) drawPlume(ctx, boosted, t, "#3ee0ff", "#ffb020");
  ctx.rotate(Math.sin(t / 220) * 0.16);
  const cone = ctx.createRadialGradient(18, 0, 2, 20, 0, 18);
  cone.addColorStop(0, "rgba(62, 224, 255, 0.4)");
  cone.addColorStop(1, "transparent");
  ctx.fillStyle = cone;
  ctx.beginPath();
  ctx.ellipse(20, 0, 16, 9, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = metal(ctx, -20, -12, 20, 12, "#f0b56a", "#5a2a10");
  ctx.beginPath();
  ctx.ellipse(0, 0, 24, 13, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#3ee0ff";
  ctx.lineWidth = 1.3;
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.16)";
  ctx.beginPath();
  ctx.ellipse(-3, -4, 12, 3.4, -0.25, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#fff6d8";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(-10, 0);
  ctx.lineTo(10, 0);
  ctx.stroke();
  for (const x of [-6, -2, 2, 6]) {
    ctx.beginPath();
    ctx.moveTo(x, -3.6);
    ctx.lineTo(x, 3.6);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(255, 246, 216, 0.7)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.ellipse(0, 0, 18, 8.5, 0, 0.7, 2.4);
  ctx.stroke();
}

function drawGoldRocket(ctx: CanvasRenderingContext2D, flying: boolean, boosted: boolean, t: number) {
  if (flying) drawPlume(ctx, boosted, t, "#fff4cc", "#f5c451");
  ctx.fillStyle = metal(ctx, -16, -9, 26, 9, "#ffe7a3", "#7a4e10");
  ctx.beginPath();
  ctx.moveTo(26, 0);
  ctx.quadraticCurveTo(12, -10, -8, -8);
  ctx.lineTo(-17, -3.4);
  ctx.lineTo(-17, 3.4);
  ctx.lineTo(-8, 8);
  ctx.quadraticCurveTo(12, 10, 26, 0);
  ctx.fill();
  ctx.fillStyle = "#3a2a12";
  ctx.fillRect(-8, -7, 2, 14);
  ctx.fillRect(6, -8, 1.6, 16);
  ctx.fillStyle = "#1c160c";
  ctx.beginPath();
  ctx.arc(5, 0, 3.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff4cc";
  ctx.beginPath();
  ctx.arc(5.7, -0.7, 1.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#f5c451";
  ctx.beginPath();
  ctx.moveTo(-6, -7);
  ctx.lineTo(-20, -16);
  ctx.lineTo(-11, -4);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-6, 7);
  ctx.lineTo(-20, 16);
  ctx.lineTo(-11, 4);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.38)";
  ctx.fillRect(-4, -2.2, 12, 1.5);
}

function drawCyberRocket(ctx: CanvasRenderingContext2D, flying: boolean, boosted: boolean, t: number) {
  if (flying) drawPlume(ctx, boosted, t, "#14f195", "#9945ff");
  ctx.fillStyle = metal(ctx, -16, -10, 26, 10, "#e7fff6", "#1b2738");
  ctx.beginPath();
  ctx.moveTo(26, 0);
  ctx.lineTo(10, -9);
  ctx.lineTo(-10, -8);
  ctx.lineTo(-16, -2.4);
  ctx.lineTo(-16, 2.4);
  ctx.lineTo(-10, 8);
  ctx.lineTo(10, 9);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#0d1824";
  ctx.fillRect(-2, -7.2, 1.4, 14.4);
  ctx.fillStyle = "#14f195";
  ctx.fillRect(-7, -2.6, 14, 5.2);
  ctx.fillStyle = `rgba(20, 241, 149, ${0.55 + Math.sin(t / 120) * 0.3})`;
  ctx.beginPath();
  ctx.arc(8, 0, 2.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#9945ff";
  ctx.beginPath();
  ctx.moveTo(-2, -8);
  ctx.lineTo(-18, -17);
  ctx.lineTo(-9, -3);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-2, 8);
  ctx.lineTo(-18, 17);
  ctx.lineTo(-9, 3);
  ctx.fill();
  ctx.fillStyle = "#14f195";
  ctx.fillRect(-13, -5.4, 3.2, 2.2);
  ctx.fillRect(-13, 3.2, 3.2, 2.2);
  ctx.fillStyle = "rgba(255,255,255,0.28)";
  ctx.fillRect(-6, -6.4, 12, 1.2);
}

function drawPlume(
  ctx: CanvasRenderingContext2D,
  boosted: boolean,
  t: number,
  inner: string,
  outer: string,
) {
  const len = (boosted ? 28 : 18) + Math.sin(t / 34) * 3;
  const grad = ctx.createLinearGradient(-12, 0, -12 - len, 0);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.35, inner);
  grad.addColorStop(0.75, outer);
  grad.addColorStop(1, "transparent");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(-12, -4.5);
  ctx.quadraticCurveTo(-12 - len * 0.6, -1.5, -12 - len, 0);
  ctx.quadraticCurveTo(-12 - len * 0.6, 1.5, -12, 4.5);
  ctx.closePath();
  ctx.fill();
}
