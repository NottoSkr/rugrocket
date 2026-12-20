import { createHash, randomBytes } from "crypto";
import {
  chartMultiplier,
  crashPointFromRandomness,
  exitLabel,
  personalMultiplier,
  timeToCrashMs,
} from "./crash";
import {
  LOBBY_CAPACITY,
  fromCents,
  settleRoundPot,
  sharePercent,
  survivorWeight,
  toCents,
} from "./payout";
import { dropOrphanSessions, dropSessionsForPlayers } from "./session";
import type {
  GameSnapshot,
  HistoryItem,
  LobbyPlayer,
  Phase,
  PlayerWallet,
  VrfProof,
} from "./types";

const BETTING_MS = 10_000;
const CRASH_HOLD_MS = 5_000;
const STARTING_BALANCE = 10;
const MAX_PLAYERS = LOBBY_CAPACITY;
const STALE_PLAYER_MS = 90_000;
const BOT_HANDLES = [
  "trenchfox",
  "solbunny",
  "devwatch",
  "candlekid",
  "rugradar",
  "pumpghost",
  "jeetcaster",
  "based ape",
];

interface InternalPlayer extends LobbyPlayer {
  balance: number;
  mode: "demo" | "wallet";
  cashTarget: number | null;
  boostAt: number | null;
  lastSeen: number;
}

interface RoundState {
  roundId: number;
  phase: Phase;
  phaseEndsAt: number;
  flightStartedAt: number | null;
  crashPoint: number;
  randomness: Uint8Array;
  callerSeed: Uint8Array;
  hash: string;
  crashAt: number | null;
  carryover: number;
}

class GameEngine {
  private players = new Map<string, InternalPlayer>();
  private history: HistoryItem[] = [];
  private proof: VrfProof | null = null;
  private botsEnabled = true;
  private carryoverJackpot = 0;
  private round: RoundState;
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<(snap: GameSnapshot) => void>();
  private lastPruneAt = 0;

  constructor() {
    this.round = this.freshRound(1, Date.now());
    this.spawnBots();
    this.start();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 50);
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    this.listeners.clear();
  }

  subscribe(fn: (snap: GameSnapshot) => void) {
    this.listeners.add(fn);
    fn(this.snapshot());
    return () => this.listeners.delete(fn);
  }

  setBots(enabled: boolean) {
    this.botsEnabled = enabled;
    for (const player of this.players.values()) {
      if (!player.bot) continue;
      if (!enabled) {
        player.status = "idle";
        player.bet = 0;
        player.boost = false;
      }
    }
    this.emit();
  }

  hasPlayer(id: string) {
    return this.players.has(id);
  }

  touch(id: string) {
    const player = this.players.get(id);
    if (player && !player.bot) player.lastSeen = Date.now();
  }

  pruneStale(): string[] {
    const now = Date.now();
    const removed: string[] = [];
    for (const player of this.players.values()) {
      if (player.bot) continue;
      const inRound = player.status === "betting" || player.status === "riding";
      if (!inRound && now - player.lastSeen > STALE_PLAYER_MS) {
        this.players.delete(player.id);
        removed.push(player.id);
      }
    }
    if (removed.length > 0) {
      dropSessionsForPlayers(removed);
      this.emit();
    }
    dropOrphanSessions((id) => this.players.has(id));
    return removed;
  }

  ensurePlayer(id: string, handle: string, mode: "demo" | "wallet"): PlayerWallet {
    this.pruneStale();
    let player = this.players.get(id);
    if (!player) {
      if (this.players.size >= MAX_PLAYERS) throw new Error("Lobby is full");
      player = this.makePlayer(id, handle, false, mode);
      this.players.set(id, player);
    } else {
      player.handle = handle.slice(0, 18) || player.handle;
      player.mode = mode;
    }
    player.lastSeen = Date.now();
    this.emit();
    return this.walletOf(player);
  }

  placeBet(id: string, amount: number) {
    const player = this.require(id);
    if (this.round.phase !== "betting") throw new Error("Betting is closed");
    if (player.status === "betting") throw new Error("Already in this round");
    const bet = Math.round(amount * 100) / 100;
    if (!(bet >= 0.05) || bet > player.balance) throw new Error("Invalid bet");
    player.balance = round2(player.balance - bet);
    player.bet = bet;
    player.status = "betting";
    player.boost = false;
    player.cashoutAt = null;
    player.payout = 0;
    player.label = null;
    player.ejectAt = null;
    this.emit();
    return this.walletOf(player);
  }

  toggleBoost(id: string) {
    const player = this.require(id);
    if (this.round.phase !== "flying" || player.status !== "riding") {
      throw new Error("Boost is only live mid-flight");
    }
    player.boost = !player.boost;
    this.emit();
    return { boost: player.boost };
  }

  cashOut(id: string) {
    const player = this.require(id);
    if (this.round.phase !== "flying" || player.status !== "riding") {
      throw new Error("Nothing to cash out");
    }
    const chart = this.currentChart();
    const personal = personalMultiplier(chart, player.boost);
    if (personal >= this.round.crashPoint) {
      this.rug(player, personal >= this.round.crashPoint && player.boost ? "blown" : "rugged");
      throw new Error("Too late — DEV DUMPED");
    }
    this.lockCashout(player, personal);
    this.emit();
    return this.walletOf(player);
  }

  wallet(id: string): PlayerWallet | null {
    const player = this.players.get(id);
    return player ? this.walletOf(player) : null;
  }

  snapshot(): GameSnapshot {
    const now = Date.now();
    const crashed = this.round.phase === "crashed";
    const multiplier =
      this.round.phase === "flying"
        ? this.currentChart()
        : crashed
          ? this.round.crashPoint
          : 1;
    // Betting countdown is public. The flight deadline is the crash time, so it
    // stays server-side until the crash event fires.
    const bettingCountdown =
      this.round.phase === "betting" ? Math.max(0, this.round.phaseEndsAt - now) : 0;
    return {
      serverTime: now,
      roundId: this.round.roundId,
      phase: this.round.phase,
      phaseEndsAt: this.round.phase === "flying" ? null : this.round.phaseEndsAt,
      flightStartedAt: this.round.flightStartedAt,
      multiplier,
      crashPoint: crashed ? this.round.crashPoint : null,
      countdownMs: crashed ? Math.max(0, this.round.phaseEndsAt - now) : bettingCountdown,
      players: [...this.players.values()].map((p) => this.publicPlayer(p)),
      history: this.history.slice(0, 16),
      proof: crashed ? this.proof : null,
      botsEnabled: this.botsEnabled,
      pot: this.roundPot(),
      carryoverJackpot: this.round.carryover,
      survivorCount: [...this.players.values()].filter((player) => player.status === "cashed").length,
      riderCount: [...this.players.values()].filter((player) => player.bet > 0).length,
      lobbyCapacity: LOBBY_CAPACITY,
    };
  }

  private startRoundClock() {
    const now = Date.now();
    this.round = this.freshRound(this.round.roundId + 1, now);
    this.carryoverJackpot = 0;
    for (const player of this.players.values()) {
      player.bet = 0;
      player.boost = false;
      player.cashoutAt = null;
      player.payout = 0;
      player.label = null;
      player.ejectAt = null;
      player.cashTarget = null;
      player.boostAt = null;
      player.status = "idle";
    }
    this.proof = null;
    this.scheduleBots();
  }

  private tick() {
    const now = Date.now();
    if (this.round.phase === "betting") {
      this.runBots(now);
      if (now >= this.round.phaseEndsAt) this.launch(now);
    } else if (this.round.phase === "flying") {
      this.runBots(now);
      this.checkBlowouts();
      if (this.round.crashAt && now >= this.round.crashAt) this.crash(now);
    } else if (this.round.phase === "crashed" && now >= this.round.phaseEndsAt) {
      this.startRoundClock();
    }
    if (now - this.lastPruneAt >= 1000) {
      this.lastPruneAt = now;
      this.pruneStale();
    }
    this.emit();
  }

  private launch(now: number) {
    for (const player of this.players.values()) {
      if (player.status === "betting") player.status = "riding";
    }
    this.round.phase = "flying";
    this.round.flightStartedAt = now;
    this.round.crashAt = now + timeToCrashMs(this.round.crashPoint);
    this.round.phaseEndsAt = this.round.crashAt;
  }

  private crash(now: number) {
    const chart = this.round.crashPoint;
    for (const player of this.players.values()) {
      if (player.status === "riding") {
        const personal = personalMultiplier(chart, player.boost);
        this.rug(player, player.boost && personal >= chart ? "blown" : "rugged");
      }
    }
    this.round.phase = "crashed";
    this.round.phaseEndsAt = now + CRASH_HOLD_MS;
    this.settleRound();
    this.proof = {
      roundId: this.round.roundId,
      callerSeed: hex(this.round.callerSeed),
      randomness: hex(this.round.randomness),
      hash: this.round.hash,
      crashPoint: this.round.crashPoint,
      derivation: `Demo VRF — Instant Play · ${derivationText(this.round.randomness, this.round.crashPoint)}`,
      source: "demo-vrf",
      queue: "Demo VRF — Instant Play · off-chain draw, not a MagicBlock VRF callback",
    };
    this.history.unshift({
      roundId: this.round.roundId,
      crashPoint: this.round.crashPoint,
      hash: this.round.hash,
    });
    this.history = this.history.slice(0, 24);
  }

  private checkBlowouts() {
    const chart = this.currentChart();
    for (const player of this.players.values()) {
      if (player.status !== "riding" || !player.boost) continue;
      const personal = personalMultiplier(chart, true);
      if (personal >= this.round.crashPoint) this.rug(player, "blown");
    }
  }

  private runBots(now: number) {
    if (!this.botsEnabled) return;
    for (const player of this.players.values()) {
      if (!player.bot) continue;
      if (this.round.phase === "betting" && player.status === "idle" && player.cashTarget) {
        if (now >= (player.ejectAt ?? 0)) {
          const amount = Math.min(player.balance, player.cashTarget > 4 ? 0.4 : 0.2);
          if (amount >= 0.05 && player.balance >= amount) {
            player.balance = round2(player.balance - amount);
            player.bet = amount;
            player.status = "betting";
            player.ejectAt = null;
          }
        }
      }
      if (this.round.phase === "flying" && player.status === "riding") {
        if (player.boostAt && !player.boost && now >= player.boostAt) {
          player.boost = true;
        }
        const chart = this.currentChart();
        const personal = personalMultiplier(chart, player.boost);
        if (player.cashTarget && personal >= player.cashTarget && personal < this.round.crashPoint) {
          this.lockCashout(player, personal);
        }
      }
    }
    if (this.round.phase === "flying") this.refreshEstimates();
  }

  private scheduleBots() {
    if (!this.botsEnabled) return;
    const now = Date.now();
    for (const player of this.players.values()) {
      if (!player.bot) continue;
      if (player.balance < 0.2) player.balance = STARTING_BALANCE;
      const joins = Math.random() > 0.18;
      player.cashTarget = joins ? 1.15 + Math.random() * 4.8 : null;
      player.ejectAt = joins ? now + 400 + Math.random() * 4_200 : null;
      player.boostAt =
        joins && Math.random() > 0.55
          ? now + BETTING_MS + 700 + Math.random() * 2_400
          : null;
    }
  }

  private spawnBots() {
    BOT_HANDLES.forEach((handle, i) => {
      const id = `bot-${i}`;
      this.players.set(id, this.makePlayer(id, handle, true, "demo"));
    });
    this.scheduleBots();
  }

  private freshRound(roundId: number, now: number): RoundState {
    const callerSeed = randomBytes(32);
    const randomness = randomBytes(32);
    const hash = createHash("sha256").update(randomness).digest("hex");
    const crashPoint = crashPointFromRandomness(randomness);
    return {
      roundId,
      phase: "betting",
      phaseEndsAt: now + BETTING_MS,
      flightStartedAt: null,
      crashPoint,
      randomness,
      callerSeed,
      hash,
      crashAt: null,
      carryover: this.carryoverJackpot,
    };
  }

  private roundPot() {
    const bets = [...this.players.values()].reduce((sum, player) => sum + (player.bet || 0), 0);
    return fromCents(toCents(bets) + toCents(this.round.carryover));
  }

  private refreshEstimates() {
    const survivors = [...this.players.values()].filter(
      (player) => player.status === "cashed" && player.cashoutAt,
    );
    const weights = survivors.map((player) =>
      survivorWeight(toCents(player.bet), player.cashoutAt ?? 0),
    );
    const settled = settleRoundPot(toCents(this.roundPot()), weights);
    survivors.forEach((player, index) => {
      player.payout = fromCents(settled.payouts[index] ?? 0n);
    });
  }

  private settleRound() {
    const survivors = [...this.players.values()].filter(
      (player) => player.status === "cashed" && player.cashoutAt && player.bet > 0,
    );
    const weights = survivors.map((player) =>
      survivorWeight(toCents(player.bet), player.cashoutAt ?? 0),
    );
    const potCents = toCents(this.roundPot());
    const settled = settleRoundPot(potCents, weights);
    if (survivors.length === 0) {
      this.carryoverJackpot = fromCents(settled.rolloverCents);
    } else {
      this.carryoverJackpot = 0;
      survivors.forEach((player, index) => {
        const payout = fromCents(settled.payouts[index] ?? 0n);
        player.payout = payout;
        player.balance = round2(player.balance + payout);
        player.lastResult = {
          roundId: this.round.roundId,
          outcome: "cashed",
          multiplier: player.cashoutAt ?? 1,
          bet: player.bet,
          payout,
          net: round2(payout - player.bet),
          sharePct: sharePercent(settled.payouts[index] ?? 0n, settled.distributableCents),
        };
      });
    }
    for (const player of this.players.values()) {
      if (player.bet <= 0 || player.lastResult?.roundId === this.round.roundId) continue;
      player.lastResult = {
        roundId: this.round.roundId,
        outcome: player.status === "blown" ? "blown" : "rugged",
        multiplier: player.status === "blown" ? personalMultiplier(this.round.crashPoint, true) : this.round.crashPoint,
        bet: player.bet,
        payout: 0,
        net: round2(-player.bet),
        sharePct: 0,
      };
    }
  }

  private currentChart() {
    if (!this.round.flightStartedAt) return 1;
    const elapsed = Date.now() - this.round.flightStartedAt;
    return chartMultiplier(Number.isFinite(elapsed) ? elapsed : 0);
  }

  private lockCashout(player: InternalPlayer, personal: number) {
    player.status = "cashed";
    player.cashoutAt = personal;
    player.payout = 0;
    player.label = exitLabel(personal);
    player.ejectAt = Date.now();
    player.lastResult = null;
    this.refreshEstimates();
  }

  private rug(player: InternalPlayer, status: "rugged" | "blown") {
    const multiplier =
      status === "blown"
        ? personalMultiplier(this.currentChart(), true)
        : this.round.crashPoint;
    player.status = status;
    player.cashoutAt = null;
    player.payout = 0;
    player.label = status === "blown" ? "BOOST BLOWN" : "RUGGED";
    player.ejectAt = Date.now();
    player.lastResult = {
      roundId: this.round.roundId,
      outcome: status,
      multiplier,
      bet: player.bet,
      payout: 0,
      net: round2(-player.bet),
      sharePct: 0,
    };
  }

  private makePlayer(
    id: string,
    handle: string,
    bot: boolean,
    mode: "demo" | "wallet",
  ): InternalPlayer {
    return {
      id,
      handle,
      hue: hashHue(id),
      bot,
      bet: 0,
      status: "idle",
      boost: false,
      cashoutAt: null,
      payout: 0,
      label: null,
      ejectAt: null,
      lastResult: null,
      balance: STARTING_BALANCE,
      mode,
      cashTarget: null,
      boostAt: null,
      lastSeen: Date.now(),
    };
  }

  private publicPlayer(player: InternalPlayer): LobbyPlayer {
    return {
      id: player.id,
      handle: player.handle,
      hue: player.hue,
      bot: player.bot,
      bet: player.bet,
      status: player.status,
      boost: player.boost,
      cashoutAt: player.cashoutAt,
      payout: player.payout,
      label: player.label,
      ejectAt: player.ejectAt,
      lastResult: player.lastResult,
    };
  }

  private walletOf(player: InternalPlayer): PlayerWallet {
    return {
      id: player.id,
      handle: player.handle,
      balance: player.balance,
      mode: player.mode,
    };
  }

  private require(id: string) {
    const player = this.players.get(id);
    if (!player) throw new Error("Join the lobby first");
    return player;
  }

  private emit() {
    const snap = this.snapshot();
    for (const listener of this.listeners) listener(snap);
  }
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function hex(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("hex");
}

function hashHue(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 360;
}

function derivationText(randomness: Uint8Array, crashPoint: number) {
  const head = Buffer.from(randomness.slice(0, 8)).toString("hex");
  return `crash = f(vrf[0..8]=${head}) → ${crashPoint.toFixed(2)}x · 1% house edge · insta-rug when sample % 33 == 0`;
}

const globalKey = "__rugRocketEngine__";
const versionKey = "__rugRocketEngineVersion__";
const ENGINE_VERSION = 4;

export function getEngine(): GameEngine {
  const g = globalThis as typeof globalThis & {
    [globalKey]?: GameEngine;
    [versionKey]?: number;
  };
  if (!g[globalKey] || g[versionKey] !== ENGINE_VERSION) {
    g[globalKey]?.stop();
    g[globalKey] = new GameEngine();
    g[versionKey] = ENGINE_VERSION;
  }
  return g[globalKey];
}
