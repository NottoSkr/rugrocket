"use client";

import { useEffect, useRef } from "react";
import { chartMultiplier, personalMultiplier } from "@/lib/game/crash";
import type { GameTheme } from "@/lib/game/themes";
import type { GameSnapshot, LobbyPlayer } from "@/lib/game/types";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  size: number;
  color: string;
  kind: "ambient" | "thrust" | "spark" | "confetti";
}

interface Chute {
  id: string;
  handle: string;
  label: string;
  hue: number;
  x: number;
  y: number;
  vx: number;
  born: number;
  rugged: boolean;
  slot: number;
}

interface Point {
  x: number;
  y: number;
}

export function GameCanvas({
  snapshot,
  selfId,
  theme,
}: {
  snapshot: GameSnapshot | null;
  selfId: string | null;
  theme: GameTheme;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const snapRef = useRef(snapshot);
  const selfRef = useRef(selfId);
  const themeRef = useRef(theme);
  snapRef.current = snapshot;
  selfRef.current = selfId;
  themeRef.current = theme;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let particles: Particle[] = [];
    let chutes: Chute[] = [];
    const seen = new Set<string>();
    let lastRound = -1;
    let lastTheme = "";
    let exploded = false;
    let flash = 0;
    let shock = 0;
    let ambientSeed = 1;

    const resize = () => {
      const parent = canvas.parentElement;
      const w = parent?.clientWidth ?? 800;
      const h = parent?.clientHeight ?? 420;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const loop = (t: number) => {
      const snap = snapRef.current;
      const active = themeRef.current;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      drawFrame(ctx, w, h, t, snap, selfRef.current, active, {
        particles,
        chutes,
        seen,
        lastRound,
        lastTheme,
        exploded,
        flash,
        shock,
        ambientSeed,
        setLastRound: (n) => {
          lastRound = n;
        },
        setLastTheme: (id) => {
          lastTheme = id;
        },
        setExploded: (v) => {
          exploded = v;
        },
        setFlash: (v) => {
          flash = v;
        },
        setShock: (v) => {
          shock = v;
        },
        setAmbientSeed: (v) => {
          ambientSeed = v;
        },
        setParticles: (p) => {
          particles = p;
        },
        setChutes: (c) => {
          chutes = c;
        },
      });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className="block h-full w-full" />;
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  snap: GameSnapshot | null,
  selfId: string | null,
  theme: GameTheme,
  fx: {
    particles: Particle[];
    chutes: Chute[];
    seen: Set<string>;
    lastRound: number;
    lastTheme: string;
    exploded: boolean;
    flash: number;
    shock: number;
    ambientSeed: number;
    setLastRound: (n: number) => void;
    setLastTheme: (id: string) => void;
    setExploded: (v: boolean) => void;
    setFlash: (v: number) => void;
    setShock: (v: number) => void;
    setAmbientSeed: (v: number) => void;
    setParticles: (p: Particle[]) => void;
    setChutes: (c: Chute[]) => void;
  },
) {
  const self = snap?.players.find((player) => player.id === selfId);
  const boosted = Boolean(self?.boost && self.status === "riding" && snap?.phase === "flying");
  const heat = boosted ? Math.min(1, ((self ? personalFromSnap(snap!, selfId) : 1) - 1) / 4) : 0;

  ctx.save();
  if (boosted) {
    const shake = 1.2 + heat * 3.4;
    ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
  }

  drawSky(ctx, w, h, theme, t);
  drawAtmosphere(ctx, w, h, theme, t, fx);

  if (!snap) {
    ctx.restore();
    return;
  }

  if (theme.id !== fx.lastTheme) {
    fx.setLastTheme(theme.id);
    fx.setParticles([]);
  }

  if (snap.roundId !== fx.lastRound) {
    fx.setLastRound(snap.roundId);
    fx.setExploded(false);
    fx.setFlash(0);
    fx.setShock(0);
    fx.seen.clear();
    fx.setChutes([]);
    fx.setParticles(fx.particles.filter((particle) => particle.kind === "ambient"));
  }

  const elapsed =
    snap.phase === "flying" && snap.flightStartedAt
      ? Date.now() - snap.flightStartedAt
      : snap.phase === "crashed" && snap.flightStartedAt
        ? Math.max(0, (snap.serverTime || Date.now()) - snap.flightStartedAt)
        : 0;
  const liveMult =
    snap.phase === "betting"
      ? 1
      : snap.phase === "crashed"
        ? (snap.crashPoint ?? snap.multiplier)
        : chartMultiplier(elapsed);

  const pointAt = (ms: number) => flightPoint(w, h, ms, snap.phase === "betting" ? 1 : chartMultiplier(ms));
  const here = snap.phase === "betting" ? flightPoint(w, h, 0, 1) : pointAt(elapsed);
  const prev = snap.phase === "betting" ? { x: here.x - 24, y: here.y + 4 } : pointAt(Math.max(0, elapsed - 48));
  const angle = Math.atan2(here.y - prev.y, here.x - prev.x);

  if (theme.atmosphere === "stadium") drawYardLines(ctx, w, h);

  if (snap.phase === "betting" && fx.chutes.length > 0) fx.setChutes([]);

  if (snap.phase !== "betting") {
    drawTrail(ctx, w, h, elapsed, liveMult, theme, boosted);
  }

  for (const player of snap.players) {
    if (!player.ejectAt) continue;
    const key = `${snap.roundId}:${player.id}:${player.status}`;
    if (fx.seen.has(key)) continue;
    if (player.status === "cashed" || player.status === "rugged" || player.status === "blown") {
      fx.seen.add(key);
      const slot = fx.chutes.length;
      fx.chutes.push({
        id: player.id,
        handle: player.handle,
        label: `${(player.cashoutAt ?? liveMult).toFixed(2)}x`,
        hue: player.hue,
        x: here.x - 18 - (slot % 4) * 28,
        y: here.y + 10 + Math.floor(slot / 4) * 16,
        vx: 0.28 + (slot % 5) * 0.16,
        born: t,
        rugged: player.status !== "cashed",
        slot,
      });
      if (player.status === "cashed" && theme.atmosphere === "stadium") {
        for (let i = 0; i < 10; i++) {
          fx.particles.push({
            x: here.x,
            y: here.y,
            vx: (Math.random() - 0.5) * 3.2,
            vy: -1 - Math.random() * 2,
            life: 1,
            size: 2 + Math.random() * 2,
            color: i % 2 ? theme.accent : theme.accentAlt,
            kind: "confetti",
          });
        }
      }
    }
  }

  if (snap.phase === "flying") {
    const count = boosted ? 5 : 2;
    for (let i = 0; i < count; i++) {
      fx.particles.push({
        x: here.x - Math.cos(angle) * 22,
        y: here.y - Math.sin(angle) * 22,
        vx: -Math.cos(angle) * (1.6 + Math.random() * 2.2) + (Math.random() - 0.5),
        vy: -Math.sin(angle) * (1.6 + Math.random() * 2.2) + (Math.random() - 0.5),
        life: 1,
        size: boosted ? 3.2 : 2.2,
        color: boosted ? (i % 2 ? "#ff4fd8" : "#ffd166") : theme.trail,
        kind: "thrust",
      });
    }
    if (boosted) drawSpeedLines(ctx, w, h, angle, t);
  }

  if (snap.phase === "crashed" && !fx.exploded) {
    fx.setExploded(true);
    fx.setFlash(1);
    fx.setShock(0.05);
    for (let i = 0; i < 64; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.4 + Math.random() * 5.2;
      fx.particles.push({
        x: here.x,
        y: here.y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 1,
        size: 1.6 + Math.random() * 2.8,
        color: i % 3 === 0 ? theme.accentAlt : i % 2 ? theme.accent : "#ff3b5c",
        kind: "spark",
      });
    }
  }

  const nextParticles: Particle[] = [];
  for (const particle of fx.particles) {
    particle.x += particle.vx;
    particle.y += particle.vy;
    if (particle.kind === "ambient") {
      particle.life = 1;
      if (particle.y > h + 8) particle.y = -8;
      if (particle.x > w + 8) particle.x = -8;
      if (particle.x < -8) particle.x = w + 8;
    } else {
      particle.life -= particle.kind === "confetti" ? 0.018 : 0.024;
      if (particle.kind === "confetti") particle.vy += 0.04;
    }
    if (particle.life <= 0) continue;
    ctx.globalAlpha = particle.kind === "ambient" ? 0.7 : Math.max(0, particle.life);
    ctx.fillStyle = particle.color;
    ctx.beginPath();
    ctx.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    nextParticles.push(particle);
  }
  fx.setParticles(nextParticles.slice(-260));

  if (fx.shock > 0) {
    fx.setShock(fx.shock + 0.035);
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 3;
    ctx.globalAlpha = Math.max(0, 1 - fx.shock);
    ctx.beginPath();
    ctx.arc(here.x, here.y, 18 + fx.shock * Math.max(w, h) * 0.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (fx.shock > 1) fx.setShock(0);
  }

  if (snap.phase !== "crashed") {
    drawVehicle(ctx, here.x, here.y, angle, snap.phase === "flying", boosted, t, theme, heat, w);
  }

  const nextChutes: Chute[] = [];
  for (const chute of fx.chutes) {
    const age = (t - chute.born) / 1000;
    chute.x += chute.vx;
    chute.y += chute.rugged ? 1.35 : 0.72;
    if (age > 5.2 || chute.y > h + 28) continue;
    drawChute(ctx, chute, theme, w, false);
    nextChutes.push(chute);
  }
  fx.setChutes(nextChutes);
  drawEjectTags(ctx, w, nextChutes, selfId, theme);

  drawHudMultiplier(ctx, w, h, snap, liveMult, theme);

  if (fx.flash > 0) {
    ctx.fillStyle = `rgba(255,255,255,${fx.flash * 0.45})`;
    ctx.fillRect(0, 0, w, h);
    fx.setFlash(Math.max(0, fx.flash - 0.06));
  }

  ctx.restore();
}

function flightPoint(w: number, h: number, elapsedMs: number, mult: number): Point {
  const travel = Math.min(1, elapsedMs / 16000);
  const climb = Math.min(1, Math.log(Math.max(1, mult)) / Math.log(14));
  const x = w * (0.16 + travel * 0.68);
  const y = h * (0.74 - climb * 0.5 - Math.sin(travel * Math.PI) * 0.04);
  return { x, y };
}

function drawSky(ctx: CanvasRenderingContext2D, w: number, h: number, theme: GameTheme, t: number) {
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, theme.skyTop);
  sky.addColorStop(1, theme.skyBottom);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  const glow = ctx.createRadialGradient(w * 0.72, h * 0.18, 10, w * 0.72, h * 0.18, w * 0.45);
  glow.addColorStop(0, `${theme.accent}33`);
  glow.addColorStop(1, "transparent");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  if (theme.atmosphere === "stadium") {
    for (const x of [w * 0.18, w * 0.5, w * 0.82]) {
      const beam = ctx.createLinearGradient(x, 0, x, h);
      beam.addColorStop(0, "rgba(255,255,255,0.16)");
      beam.addColorStop(1, "transparent");
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(x - 18, 0);
      ctx.lineTo(x + 18, 0);
      ctx.lineTo(x + 70, h);
      ctx.lineTo(x - 70, h);
      ctx.closePath();
      ctx.fill();
    }
  }

  if (theme.atmosphere === "grid") {
    ctx.strokeStyle = "rgba(153, 69, 255, 0.16)";
    ctx.lineWidth = 1;
    const drift = (t / 40) % 36;
    for (let x = -36; x < w + 36; x += 36) {
      ctx.beginPath();
      ctx.moveTo(x + drift, h * 0.42);
      ctx.lineTo(x + drift - 40, h);
      ctx.stroke();
    }
    for (let y = h * 0.46; y < h; y += 22) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
  }

  if (theme.atmosphere === "fireworks" && Math.floor(t / 900) % 2 === 0) {
    const burstX = w * (0.2 + ((Math.floor(t / 900) * 37) % 60) / 100);
    const burstY = h * 0.18;
    ctx.strokeStyle = "rgba(245, 196, 81, 0.35)";
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(burstX, burstY);
      ctx.lineTo(burstX + Math.cos(ang) * 16, burstY + Math.sin(ang) * 16);
      ctx.stroke();
    }
  }
}

function drawAtmosphere(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: GameTheme,
  t: number,
  fx: {
    particles: Particle[];
    ambientSeed: number;
    setAmbientSeed: (v: number) => void;
  },
) {
  const ambient = fx.particles.filter((particle) => particle.kind === "ambient");
  if (ambient.length < 48) {
    for (let i = ambient.length; i < 48; i++) {
      const seed = fx.ambientSeed + i * 17;
      fx.particles.push({
        x: (seed * 47) % Math.max(1, w),
        y: (seed * 91) % Math.max(1, h),
        vx: theme.atmosphere === "snow" ? 0.15 : theme.atmosphere === "grid" ? 0.35 : 0.05,
        vy: theme.atmosphere === "snow" ? 0.45 + (seed % 5) * 0.08 : theme.atmosphere === "stadium" ? 0.08 : -0.04,
        life: 1,
        size: theme.atmosphere === "snow" ? 1.4 : 1.1,
        color:
          theme.atmosphere === "snow"
            ? "rgba(220, 240, 255, 0.9)"
            : theme.atmosphere === "fireworks"
              ? "rgba(245, 196, 81, 0.7)"
              : "rgba(180, 220, 255, 0.55)",
        kind: "ambient",
      });
    }
    fx.setAmbientSeed(fx.ambientSeed + 1);
  }
  void ctx;
  void t;
}

function drawYardLines(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const marks = [
    { label: "10 YD / 2x", y: h * 0.62 },
    { label: "50 YD / 5x", y: h * 0.42 },
    { label: "TD / 10x", y: h * 0.24 },
  ];
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  for (const mark of marks) {
    ctx.strokeStyle = "rgba(62, 224, 255, 0.22)";
    ctx.beginPath();
    ctx.moveTo(16, mark.y);
    ctx.lineTo(w - 16, mark.y);
    ctx.stroke();
    ctx.fillStyle = "rgba(255, 246, 216, 0.7)";
    ctx.fillText(mark.label, 18, mark.y - 4);
  }
}

function drawTrail(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  elapsed: number,
  liveMult: number,
  theme: GameTheme,
  boosted: boolean,
) {
  const steps = Math.max(10, Math.floor(elapsed / 36));
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const ms = (elapsed * i) / steps;
    const point = flightPoint(w, h, ms, Math.min(chartMultiplier(ms), liveMult));
    if (i === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  }
  ctx.strokeStyle = boosted ? "#ff4fd8" : theme.trail;
  ctx.lineWidth = 8;
  ctx.shadowColor = boosted ? "#ffd166" : theme.trail;
  ctx.shadowBlur = 18;
  ctx.stroke();
  ctx.strokeStyle = theme.trailCore;
  ctx.lineWidth = 2.2;
  ctx.shadowBlur = 8;
  ctx.stroke();
  ctx.shadowBlur = 0;
}

function drawSpeedLines(ctx: CanvasRenderingContext2D, w: number, h: number, angle: number, t: number) {
  ctx.strokeStyle = "rgba(255, 209, 102, 0.28)";
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 10; i++) {
    const y = ((t / 8 + i * 47) % h);
    const x = (t / 3 + i * 80) % w;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - Math.cos(angle) * 28, y - Math.sin(angle) * 10);
    ctx.stroke();
  }
}

function drawVehicle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  flying: boolean,
  boosted: boolean,
  t: number,
  theme: GameTheme,
  heat: number,
  w: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const scale = w < 520 ? 1.55 : 1.9;
  ctx.scale(scale, scale);
  if (boosted) {
    ctx.shadowColor = heat > 0.6 ? "#ff4fd8" : "#ffd166";
    ctx.shadowBlur = 18 + heat * 16;
  }
  if (theme.vehicle === "sleigh") drawSleigh(ctx, flying, boosted, t);
  else if (theme.vehicle === "football") drawFootball(ctx, flying, boosted, t);
  else if (theme.vehicle === "gold-rocket") drawGoldRocket(ctx, flying, boosted, t);
  else drawCyberRocket(ctx, flying, boosted, t);
  ctx.restore();
}

function flame(ctx: CanvasRenderingContext2D, boosted: boolean, t: number, color: string) {
  const len = (boosted ? 26 : 16) + Math.sin(t / 40) * 4;
  const grad = ctx.createLinearGradient(-16, 0, -16 - len, 0);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.35, boosted ? "#ff4fd8" : color);
  grad.addColorStop(1, "transparent");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(-14, -5);
  ctx.lineTo(-14 - len, 0);
  ctx.lineTo(-14, 5);
  ctx.closePath();
  ctx.fill();
}

function drawSleigh(ctx: CanvasRenderingContext2D, flying: boolean, boosted: boolean, t: number) {
  if (flying) flame(ctx, boosted, t, "#7df9ff");
  ctx.fillStyle = "#9be7ff";
  ctx.beginPath();
  ctx.ellipse(34, -2, 8, 4, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(28, -1, 8, 2);
  ctx.strokeStyle = "#f6d37a";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-16, 8);
  ctx.quadraticCurveTo(0, 14, 18, 8);
  ctx.stroke();
  ctx.fillStyle = "#ff3b5c";
  ctx.beginPath();
  ctx.moveTo(-16, 4);
  ctx.quadraticCurveTo(-8, -12, 10, -8);
  ctx.lineTo(18, 2);
  ctx.quadraticCurveTo(4, 8, -16, 4);
  ctx.fill();
  ctx.fillStyle = "#f6d37a";
  ctx.fillRect(-4, -10, 8, 4);
  ctx.fillStyle = "#fff4d2";
  ctx.beginPath();
  ctx.arc(2, -12, 3, 0, Math.PI * 2);
  ctx.fill();
}

function drawFootball(ctx: CanvasRenderingContext2D, flying: boolean, boosted: boolean, t: number) {
  if (flying) flame(ctx, boosted, t, "#ffb020");
  ctx.rotate(Math.sin(t / 180) * 0.25);
  ctx.fillStyle = "#c47a3a";
  ctx.beginPath();
  ctx.ellipse(0, 0, 20, 11, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#3ee0ff";
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.strokeStyle = "#fff6d8";
  ctx.beginPath();
  ctx.moveTo(-8, 0);
  ctx.lineTo(8, 0);
  ctx.stroke();
  for (const x of [-4, 0, 4]) {
    ctx.beginPath();
    ctx.moveTo(x, -3);
    ctx.lineTo(x, 3);
    ctx.stroke();
  }
}

function drawGoldRocket(ctx: CanvasRenderingContext2D, flying: boolean, boosted: boolean, t: number) {
  if (flying) flame(ctx, boosted, t, "#f5c451");
  ctx.fillStyle = "#f5c451";
  ctx.beginPath();
  ctx.moveTo(22, 0);
  ctx.lineTo(-8, -8);
  ctx.lineTo(-14, 0);
  ctx.lineTo(-8, 8);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#fff4cc";
  ctx.fillRect(-6, -3, 12, 6);
  ctx.fillStyle = "#ffefb0";
  ctx.beginPath();
  ctx.moveTo(-8, -8);
  ctx.lineTo(-16, -14);
  ctx.lineTo(-4, -6);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-8, 8);
  ctx.lineTo(-16, 14);
  ctx.lineTo(-4, 6);
  ctx.fill();
}

function drawCyberRocket(ctx: CanvasRenderingContext2D, flying: boolean, boosted: boolean, t: number) {
  if (flying) flame(ctx, boosted, t, "#14f195");
  ctx.fillStyle = "#d7fff1";
  ctx.beginPath();
  ctx.moveTo(22, 0);
  ctx.lineTo(-6, -9);
  ctx.lineTo(-12, -3);
  ctx.lineTo(-12, 3);
  ctx.lineTo(-6, 9);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#14f195";
  ctx.fillRect(-8, -3, 10, 6);
  ctx.fillStyle = "#9945ff";
  ctx.beginPath();
  ctx.moveTo(-4, -8);
  ctx.lineTo(-16, -15);
  ctx.lineTo(-8, -4);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-4, 8);
  ctx.lineTo(-16, 15);
  ctx.lineTo(-8, 4);
  ctx.fill();
  ctx.fillStyle = `rgba(20, 241, 149, ${0.55 + Math.sin(t / 120) * 0.35})`;
  ctx.beginPath();
  ctx.arc(4, 0, 3, 0, Math.PI * 2);
  ctx.fill();
}

function drawChute(
  ctx: CanvasRenderingContext2D,
  chute: Chute,
  theme: GameTheme,
  width: number,
  showLabel: boolean,
) {
  ctx.save();
  ctx.translate(chute.x, chute.y);
  const color = chute.rugged ? "#ff6b81" : theme.accent;
  if (theme.chute === "gift") {
    ctx.fillStyle = chute.rugged ? "#7a1f2b" : "#ff4d6d";
    ctx.fillRect(-8, 8, 16, 12);
    ctx.fillStyle = "#f6d37a";
    ctx.fillRect(-1.5, 8, 3, 12);
    ctx.fillRect(-8, 12, 16, 3);
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(-10, 0);
    ctx.quadraticCurveTo(0, -12, 10, 0);
    ctx.stroke();
  } else if (theme.chute === "football") {
    ctx.fillStyle = "#c47a3a";
    ctx.beginPath();
    ctx.ellipse(0, 12, 8, 5, 0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, 10, Math.PI, 0);
    ctx.stroke();
  } else if (theme.chute === "champagne") {
    ctx.fillStyle = "#f5c451";
    ctx.fillRect(-3, 8, 6, 12);
    ctx.fillStyle = "#fff4cc";
    ctx.fillRect(-4, 6, 8, 3);
    ctx.strokeStyle = color;
    for (let i = 0; i < 5; i++) {
      const ang = -Math.PI + (i / 4) * Math.PI;
      ctx.beginPath();
      ctx.moveTo(0, 4);
      ctx.lineTo(Math.cos(ang) * 12, 4 + Math.sin(ang) * 10);
      ctx.stroke();
    }
  } else {
    ctx.fillStyle = chute.rugged ? "rgba(255,59,92,0.9)" : "rgba(20,241,149,0.9)";
    ctx.beginPath();
    ctx.arc(0, 0, 11, Math.PI, 0);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(-11, 0);
    ctx.lineTo(0, 16);
    ctx.lineTo(11, 0);
    ctx.stroke();
  }
  if (showLabel) {
    const tag = `${chute.handle} ${chute.label}`;
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    const tagW = Math.min(width - 16, ctx.measureText(tag).width + 10);
    const tagX = Math.max(-chute.x + 8, Math.min(14, width - chute.x - tagW - 8));
    const tagY = -18;
    ctx.fillStyle = "rgba(5, 8, 16, 0.78)";
    ctx.fillRect(tagX, tagY - 10, tagW, 14);
    ctx.fillStyle = chute.rugged ? "#ffb3bf" : "#f4fff9";
    ctx.fillText(tag, tagX + 5, tagY);
  }
  ctx.restore();
}

function drawEjectTags(
  ctx: CanvasRenderingContext2D,
  w: number,
  chutes: Chute[],
  selfId: string | null,
  theme: GameTheme,
) {
  const self = chutes.find((chute) => chute.id === selfId);
  const others = chutes.filter((chute) => chute.id !== selfId).slice(-2);
  const tags = [...(self ? [self] : []), ...others];
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  tags.forEach((chute, index) => {
    const tag = `${chute.handle} ${chute.label}`;
    const tagW = Math.min(w - 24, ctx.measureText(tag).width + 12);
    const x = w - tagW - 10;
    const y = 18 + index * 16;
    ctx.fillStyle = "rgba(5, 8, 16, 0.72)";
    ctx.fillRect(x, y - 11, tagW, 14);
    ctx.fillStyle = chute.rugged ? "#ffb3bf" : theme.accent;
    ctx.fillText(tag, x + 6, y);
  });
}

function drawHudMultiplier(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  snap: GameSnapshot,
  liveMult: number,
  theme: GameTheme,
) {
  const crashed = snap.phase === "crashed";
  const label = snap.phase === "betting" ? "1.00x" : `${liveMult.toFixed(2)}x`;
  const size = Math.max(28, Math.min(64, h * 0.16));
  ctx.textAlign = "center";
  ctx.font = `700 ${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = crashed ? "#ff5d78" : theme.accent;
  ctx.shadowColor = ctx.fillStyle;
  ctx.shadowBlur = 22;
  ctx.fillText(label, w / 2, h * 0.28);
  ctx.shadowBlur = 0;
  if (crashed) {
    ctx.font = `700 ${Math.max(16, size * 0.38)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillStyle = theme.accentAlt;
    ctx.fillText(theme.crashHeadline, w / 2, Math.min(h - 28, h * 0.28 + size * 0.72));
    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.fillText(theme.crashSubhead, w / 2, Math.min(h - 12, h * 0.28 + size * 0.72 + 16));
  } else if (snap.phase === "betting") {
    ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.fillText("ARMED", w / 2, h * 0.28 + 22);
  }
  ctx.textAlign = "left";
}

function personalFromSnap(snap: GameSnapshot, selfId: string | null) {
  return livePersonal(snap, selfId);
}

export function livePersonal(snapshot: GameSnapshot, selfId: string | null) {
  if (!snapshot || !selfId) return snapshot?.multiplier ?? 1;
  const me = snapshot.players.find((player) => player.id === selfId);
  const chart =
    snapshot.phase === "flying" && snapshot.flightStartedAt
      ? chartMultiplier(Date.now() - snapshot.flightStartedAt)
      : snapshot.multiplier;
  return personalMultiplier(chart, Boolean(me?.boost && me.status === "riding"));
}

export type { LobbyPlayer };
