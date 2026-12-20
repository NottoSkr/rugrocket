"use client";

import { useEffect, useRef } from "react";
import { chartMultiplier, personalMultiplier } from "@/lib/game/crash";
import type { GameSnapshot, LobbyPlayer } from "@/lib/game/types";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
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
}

export function GameCanvas({
  snapshot,
  selfId,
}: {
  snapshot: GameSnapshot | null;
  selfId: string | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const snapRef = useRef(snapshot);
  const selfRef = useRef(selfId);
  snapRef.current = snapshot;
  selfRef.current = selfId;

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
    let exploded = false;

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
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      drawFrame(ctx, w, h, t, snap, selfRef.current, {
        particles,
        chutes,
        seen,
        lastRound,
        exploded,
        setLastRound: (n) => {
          lastRound = n;
        },
        setExploded: (v) => {
          exploded = v;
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
  fx: {
    particles: Particle[];
    chutes: Chute[];
    seen: Set<string>;
    lastRound: number;
    exploded: boolean;
    setLastRound: (n: number) => void;
    setExploded: (v: boolean) => void;
    setParticles: (p: Particle[]) => void;
    setChutes: (c: Chute[]) => void;
  },
) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#090B10";
  ctx.fillRect(0, 0, w, h);

  // terminal grid
  ctx.strokeStyle = "rgba(20, 241, 149, 0.06)";
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 28) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += 28) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  if (!snap) return;

  if (snap.roundId !== fx.lastRound) {
    fx.setLastRound(snap.roundId);
    fx.setExploded(false);
    fx.seen.clear();
    fx.setChutes([]);
    fx.setParticles([]);
  }

  const padL = 48;
  const padR = 28;
  const padT = 36;
  const padB = 42;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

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
        ? snap.crashPoint ?? snap.multiplier
        : chartMultiplier(elapsed);

  const maxMult = Math.max(2.2, liveMult * 1.18, snap.crashPoint ?? 0);
  const maxT = Math.max(4000, elapsed + 800);

  const xOf = (ms: number) => padL + (ms / maxT) * plotW;
  const yOf = (mult: number) => padT + plotH - ((mult - 1) / (maxMult - 1)) * plotH;

  // axes
  ctx.fillStyle = "rgba(180, 196, 214, 0.55)";
  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText("1.00x", 8, padT + plotH);
  ctx.fillText(`${maxMult.toFixed(1)}x`, 8, padT + 10);

  // green pump candle body
  if (snap.phase !== "betting") {
    const steps = Math.max(8, Math.floor(elapsed / 40));
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const ms = (elapsed * i) / steps;
      const m = chartMultiplier(ms);
      const x = xOf(ms);
      const y = yOf(Math.min(m, liveMult));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = snap.phase === "crashed" ? "#FF3B5C" : "#14F195";
    ctx.lineWidth = 3;
    ctx.shadowColor = snap.phase === "crashed" ? "#FF3B5C" : "#14F195";
    ctx.shadowBlur = 16;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // candle wick fill
    ctx.lineTo(xOf(elapsed), yOf(1));
    ctx.lineTo(xOf(0), yOf(1));
    ctx.closePath();
    ctx.fillStyle =
      snap.phase === "crashed" ? "rgba(255, 59, 92, 0.12)" : "rgba(20, 241, 149, 0.12)";
    ctx.fill();
  }

  const rocketX = snap.phase === "betting" ? padL + 18 : xOf(elapsed);
  const rocketY = snap.phase === "betting" ? yOf(1) : yOf(liveMult);

  // spawn parachutes for newly resolved players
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
        label: `${(player.cashoutAt ?? liveMult).toFixed(2)}x — ${player.label ?? "RUGGED"}`,
        hue: player.hue,
        x: rocketX - 28 - (slot % 3) * 36,
        y: rocketY + 8 + Math.floor(slot / 3) * 22,
        vx: 0.35 + (slot % 4) * 0.28,
        born: t,
        rugged: player.status !== "cashed",
      });
    }
  }

  // thrust particles
  if (snap.phase === "flying") {
    const self = snap.players.find((p) => p.id === selfId);
    const boosted = Boolean(self?.boost && self.status === "riding");
    for (let i = 0; i < (boosted ? 4 : 2); i++) {
      fx.particles.push({
        x: rocketX - 10,
        y: rocketY + 8,
        vx: -1.4 - Math.random() * 1.8,
        vy: 0.6 + Math.random() * 1.2,
        life: 1,
        color: boosted ? "#FFB020" : "#14F195",
      });
    }
  }

  if (snap.phase === "crashed" && !fx.exploded) {
    fx.setExploded(true);
    for (let i = 0; i < 46; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.5 + Math.random() * 4.5;
      fx.particles.push({
        x: rocketX,
        y: rocketY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 1,
        color: i % 2 ? "#FF3B5C" : "#FFB020",
      });
    }
  }

  const nextParticles: Particle[] = [];
  for (const p of fx.particles) {
    p.x += p.vx;
    p.y += p.vy;
    p.life -= 0.025;
    if (p.life <= 0) continue;
    ctx.globalAlpha = Math.max(0, p.life);
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x, p.y, 2.4, 2.4);
    ctx.globalAlpha = 1;
    nextParticles.push(p);
  }
  fx.setParticles(nextParticles.slice(-220));

  // rocket
  if (snap.phase !== "crashed") {
    drawRocket(ctx, rocketX, rocketY, snap.phase === "flying", t);
  } else {
    drawGodCandle(ctx, rocketX, rocketY, padT, padT + plotH);
  }

  // parachutes
  const nextChutes: Chute[] = [];
  for (const chute of fx.chutes) {
    const age = (t - chute.born) / 1000;
    chute.x += chute.vx;
    chute.y += chute.rugged ? 1.6 : 0.85;
    if (age > 4.5 || chute.y > h + 20) continue;
    drawChute(ctx, chute);
    nextChutes.push(chute);
  }
  fx.setChutes(nextChutes);

  // riding avatars stacked on the rocket
  const riders = snap.players.filter((p) => p.status === "riding" || p.status === "betting");
  riders.slice(0, 8).forEach((player, i) => {
    drawRider(ctx, rocketX - 18 - (i % 4) * 14, rocketY + 16 + Math.floor(i / 4) * 14, player);
  });

  // multiplier readout
  ctx.fillStyle = snap.phase === "crashed" ? "#FF3B5C" : "#14F195";
  ctx.font = "700 42px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.shadowColor = ctx.fillStyle;
  ctx.shadowBlur = 18;
  const label =
    snap.phase === "betting"
      ? "ARMED"
      : snap.phase === "crashed"
        ? `${(snap.crashPoint ?? 1).toFixed(2)}x`
        : `${liveMult.toFixed(2)}x`;
  ctx.fillText(label, padL, 32);
  ctx.shadowBlur = 0;

  if (snap.phase === "crashed") {
    ctx.fillStyle = "#FF3B5C";
    ctx.font = "700 18px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText("DEV DUMPED!", padL + 150, 30);
  }
}

function drawRocket(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  flying: boolean,
  t: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.7);
  ctx.fillStyle = "#E8EEF7";
  ctx.beginPath();
  ctx.moveTo(16, 0);
  ctx.lineTo(-10, -7);
  ctx.lineTo(-6, 0);
  ctx.lineTo(-10, 7);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#14F195";
  ctx.fillRect(-8, -3, 8, 6);
  if (flying) {
    const flame = 8 + Math.sin(t / 40) * 3;
    ctx.fillStyle = "#FFB020";
    ctx.beginPath();
    ctx.moveTo(-10, -4);
    ctx.lineTo(-10 - flame, 0);
    ctx.lineTo(-10, 4);
    ctx.fill();
  }
  ctx.restore();
}

function drawGodCandle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  top: number,
  bottom: number,
) {
  ctx.fillStyle = "#FF3B5C";
  ctx.shadowColor = "#FF3B5C";
  ctx.shadowBlur = 22;
  ctx.fillRect(x - 7, y, 14, Math.max(24, bottom - y));
  ctx.fillRect(x - 1.5, top, 3, Math.max(8, y - top));
  ctx.shadowBlur = 0;
}

function drawChute(ctx: CanvasRenderingContext2D, chute: Chute) {
  ctx.save();
  ctx.translate(chute.x, chute.y);
  ctx.strokeStyle = chute.rugged ? "#FF3B5C" : "#14F195";
  ctx.fillStyle = chute.rugged ? "rgba(255,59,92,0.85)" : `hsl(${chute.hue} 80% 60%)`;
  ctx.beginPath();
  ctx.arc(0, 0, 11, Math.PI, 0);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-11, 0);
  ctx.lineTo(0, 16);
  ctx.lineTo(11, 0);
  ctx.stroke();
  ctx.fillStyle = "#E8EEF7";
  ctx.beginPath();
  ctx.arc(0, 18, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = chute.rugged ? "#FF8A9A" : "#D7FFE9";
  ctx.fillText(`${chute.handle}  ${chute.label}`, 14, chute.rugged ? -6 : 4);
  ctx.restore();
}

function drawRider(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  player: LobbyPlayer,
) {
  ctx.fillStyle = `hsl(${player.hue} 75% 58%)`;
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fill();
  if (player.boost) {
    ctx.strokeStyle = "#FFB020";
    ctx.stroke();
  }
}

export function livePersonal(snapshot: GameSnapshot, selfId: string | null) {
  if (!snapshot || !selfId) return snapshot?.multiplier ?? 1;
  const me = snapshot.players.find((p) => p.id === selfId);
  const chart =
    snapshot.phase === "flying" && snapshot.flightStartedAt
      ? chartMultiplier(Date.now() - snapshot.flightStartedAt)
      : snapshot.multiplier;
  return personalMultiplier(chart, Boolean(me?.boost && me.status === "riding"));
}
