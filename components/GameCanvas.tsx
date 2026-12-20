"use client";

import { useEffect, useRef } from "react";
import { chartMultiplier, personalMultiplier } from "@/lib/game/crash";
import type { GameTheme } from "@/lib/game/themes";
import type { GameSnapshot, LobbyPlayer } from "@/lib/game/types";
import { FLIGHT_TRAIL_MS, drawCraft, drawExhaust, drawWorld, flightPoint, flightPose, worldScroll } from "./flightArt";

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
    let clockOffset = 0;
    let clockReady = false;
    let lastServerTime = 0;
    let steadyRound = -1;
    let steadyElapsed = 0;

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
      // Sample the server clock only when a NEW snapshot arrives. Re-sampling the
      // same stale snapshot every frame dragged the clock backwards between
      // updates and then snapped it forward, which made the craft stutter.
      if (snap?.serverTime && snap.serverTime !== lastServerTime) {
        lastServerTime = snap.serverTime;
        const sample = snap.serverTime - Date.now();
        clockOffset = clockReady ? clockOffset * 0.85 + sample * 0.15 : sample;
        clockReady = true;
      }
      // Flight time never runs backwards inside a round.
      let steady: number | null = null;
      if (snap?.phase === "flying" && snap.flightStartedAt) {
        const raw = Date.now() + clockOffset - snap.flightStartedAt;
        if (snap.roundId !== steadyRound) {
          steadyRound = snap.roundId;
          steadyElapsed = raw;
        } else {
          steadyElapsed = Math.max(steadyElapsed, raw);
        }
        steady = steadyElapsed;
      }
      drawFrame(ctx, w, h, t, snap, selfRef.current, active, clockOffset, steady, {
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
  clockOffset: number,
  steadyElapsed: number | null,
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
  const now = Date.now() + clockOffset;

  const previewElapsed =
    snap?.phase === "flying" && snap.flightStartedAt
      ? (steadyElapsed ?? now - snap.flightStartedAt)
      : snap?.phase === "crashed" && snap.flightStartedAt
        ? Math.max(0, (snap.serverTime || now) - snap.flightStartedAt)
        : 0;
  const previewMult =
    !snap || snap.phase === "betting" ? 1 : snap.phase === "crashed" ? (snap.crashPoint ?? snap.multiplier) : chartMultiplier(previewElapsed);
  drawWorld(ctx, w, h, theme, t, worldScroll(previewElapsed, previewMult, snap?.phase ?? "betting", t));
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
      ? (steadyElapsed ?? now - snap.flightStartedAt)
      : snap.phase === "crashed" && snap.flightStartedAt
        ? Math.max(0, (snap.serverTime || now) - snap.flightStartedAt)
        : 0;
  const liveMult =
    snap.phase === "betting"
      ? 1
      : snap.phase === "crashed"
        ? (snap.crashPoint ?? snap.multiplier)
        : chartMultiplier(elapsed);

  const pose = flightPose(w, h, elapsed, snap.phase, t, heat, chartMultiplier);
  const shaking = Boolean(snap.shakeout && snap.phase === "flying");
  drawFlightCurve(ctx, w, h, elapsed, snap.phase, t, theme, shaking);
  const here = { x: pose.x, y: pose.y };
  const angle = pose.angle;

  if (snap.phase === "betting") {
    if (fx.chutes.length > 0) fx.setChutes([]);
    fx.chutes = [];
  }

  if (snap.phase !== "betting") {
    drawExhaust(ctx, pose, theme, boosted, t);
  }

  for (const player of snap.players) {
    if (snap.phase === "betting" || !player.ejectAt) continue;
    const key = `${snap.roundId}:${player.id}:${player.status}`;
    if (fx.seen.has(key)) continue;
    if (player.status === "cashed" || player.status === "rugged" || player.status === "blown") {
      fx.seen.add(key);
      const slot = fx.chutes.length;
      if (fx.chutes.length >= 12 && player.id !== selfId) continue;
      fx.chutes.push({
        id: player.id,
        handle: player.handle,
        label: player.status === "blown" ? "OVERHEATED!" : `${(player.cashoutAt ?? liveMult).toFixed(2)}x`,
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
    if (boosted) drawSpeedLines(ctx, w, h, angle, t, worldScroll(elapsed, liveMult, snap.phase, t));
    if (shaking) {
      const vignette = ctx.createRadialGradient(w / 2, h / 2, h * 0.2, w / 2, h / 2, h * 0.72);
      vignette.addColorStop(0, "rgba(255, 40, 70, 0)");
      vignette.addColorStop(1, "rgba(180, 12, 36, 0.42)");
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "rgba(255, 59, 92, 0.08)";
      ctx.fillRect(0, 0, w, h);
    }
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
    drawCraft(ctx, pose, theme, snap.phase === "flying", boosted, t, heat, w);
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

function drawSpeedLines(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  angle: number,
  t: number,
  scroll: number,
) {
  ctx.strokeStyle = "rgba(255, 209, 102, 0.32)";
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 12; i++) {
    const y = (t / 6 + i * 47 + scroll) % h;
    const x = (t / 2 + i * 80 + scroll * 0.4) % w;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - Math.cos(angle) * 34, y - Math.sin(angle) * 16);
    ctx.stroke();
  }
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
    ctx.font = "600 10px Inter, sans-serif";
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
  ctx.font = "600 10px Inter, sans-serif";
  tags.forEach((chute, index) => {
    const tag = `${chute.handle} ${chute.label}`;
    const tagW = Math.min(w - 24, ctx.measureText(tag).width + 12);
    const x = Math.max(10, w - tagW - 14);
    const y = 42 + index * 16;
    ctx.fillStyle = "rgba(5, 8, 16, 0.72)";
    ctx.fillRect(x, y - 11, tagW, 14);
    ctx.fillStyle = chute.rugged ? "#ffb3bf" : theme.accent;
    ctx.fillText(tag, x + 6, y);
  });
}

function drawFlightCurve(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  elapsed: number,
  phase: string,
  t: number,
  theme: GameTheme,
  shaking: boolean,
) {
  if (phase !== "flying" && phase !== "crashed") return;
  void t;
  const steps = 40;
  ctx.beginPath();
  for (let i = steps; i >= 0; i--) {
    const age = (FLIGHT_TRAIL_MS * i) / steps;
    const point = flightPoint(w, h, elapsed, age, chartMultiplier);
    const dip = shaking && i < 4 ? (4 - i) * 0.6 : 0;
    if (i === steps) ctx.moveTo(point.x, point.y + dip);
    else ctx.lineTo(point.x, point.y + dip);
  }
  ctx.strokeStyle = shaking ? "rgba(255, 90, 110, 0.98)" : "rgba(255, 255, 255, 0.88)";
  ctx.globalAlpha = 1;
  ctx.lineWidth = shaking ? 4.5 : 3;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.shadowColor = shaking ? "#ff3b5c" : theme.accent;
  ctx.shadowBlur = shaking ? 18 : 12;
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;
  if (shaking) {
    // Red fake-out wick hanging off the head of the line.
    const head = flightPoint(w, h, elapsed, 0, chartMultiplier);
    ctx.strokeStyle = "#ff3b5c";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(head.x, head.y - 10);
    ctx.lineTo(head.x, head.y + 28);
    ctx.stroke();
    ctx.fillStyle = "rgba(255, 59, 92, 0.9)";
    ctx.fillRect(head.x - 4, head.y + 6, 8, 18);
  }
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
  const size = Math.max(32, Math.min(72, h * 0.16));
  ctx.textAlign = "center";
  ctx.font = `700 ${size}px "Space Grotesk", Inter, sans-serif`;
  ctx.fillStyle = crashed ? "#ff5d78" : theme.accent;
  ctx.shadowColor = ctx.fillStyle;
  ctx.shadowBlur = 24;
  ctx.fillText(label, w / 2, h * 0.3);
  ctx.shadowBlur = 0;
  if (crashed) {
    ctx.font = `700 ${Math.max(16, size * 0.34)}px "Space Grotesk", Inter, sans-serif`;
    ctx.fillStyle = theme.accentAlt;
    ctx.fillText(theme.crashHeadline, w / 2, Math.min(h - 36, h * 0.3 + size * 0.62));
    ctx.font = "600 11px Inter, sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.72)";
    ctx.fillText(theme.crashSubhead, w / 2, Math.min(h - 18, h * 0.3 + size * 0.62 + 16));
  } else if (snap.phase === "betting") {
    ctx.font = "600 12px Inter, sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.72)";
    ctx.fillText("Armed", w / 2, h * 0.3 + 22);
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
