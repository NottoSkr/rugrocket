import { createHash, randomBytes } from "crypto";
import {
  blowoutThresholdAbove,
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
import { MAX_PRIVATE_ROOMS, PUBLIC_ROOM, ROOM_IDLE_MS, normalizeRoomId } from "./rooms";
import { scheduleShakeouts } from "./shakeout";
import { dropOrphanSessions, dropSessionsForPlayers } from "./session";
import type {
  GameSnapshot,
  HistoryItem,
  LobbyPlayer,
  Phase,
  PlayerWallet,
  VrfProof,
  WhaleDump,
  WhaleSeat,
} from "./types";

const BETTING_MS = 6_000;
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
  blowoutAt: number | null;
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
  readonly roomId: string;
  private players = new Map<string, InternalPlayer>();
  private history: HistoryItem[] = [];
  private proof: VrfProof | null = null;
  private botsEnabled = true;
  private carryoverJackpot = 0;
  private round: RoundState;
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<(snap: GameSnapshot) => void>();
  private lastPruneAt = 0;
  private lastHumanAt = Date.now();
  private shakeouts: Array<{ start: number; end: number }> = [];
  private whaleDump: WhaleDump | null = null;

  constructor(roomId = PUBLIC_ROOM) {
    this.roomId = roomId;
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

  humanCount() {
    let count = 0;
    for (const player of this.players.values()) {
      if (!player.bot) count += 1;
    }
    return count;
  }

  isFull() {
    return this.players.size >= MAX_PLAYERS;
  }

  idleSince() {
    return this.lastHumanAt;
  }

  touch(id: string) {
    const player = this.players.get(id);
    if (player && !player.bot) {
      player.lastSeen = Date.now();
      this.lastHumanAt = player.lastSeen;
    }
  }

  playerBusy(id: string) {
    const player = this.players.get(id);
    return Boolean(player && (player.status === "betting" || player.status === "riding"));
  }

  takePlayer(id: string): InternalPlayer | null {
    const player = this.players.get(id);
    if (!player || player.bot) return null;
    this.players.delete(id);
    this.emit();
    return player;
  }

  admitPlayer(player: InternalPlayer) {
    if (this.players.size >= MAX_PLAYERS) throw new Error("Lobby is full");
    player.lastSeen = Date.now();
    this.lastHumanAt = player.lastSeen;
    this.players.set(player.id, player);
    this.emit();
    return this.walletOf(player);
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
    dropOrphanSessions((id) => playerIsLive(id));
    return removed;
  }

  ensurePlayer(id: string, handle: string, mode: "demo" | "wallet"): PlayerWallet {
    this.pruneStale();
    let player = this.players.get(id);
    if (!player) {
      if (this.players.size >= MAX_PLAYERS) throw new Error("Lobby is full");
      if (totalHumanSeats() >= GLOBAL_SEAT_CAP) throw new Error("Server is full");
      player = this.makePlayer(id, handle, false, mode);
      this.players.set(id, player);
    } else {
      player.handle = handle.slice(0, 18) || player.handle;
      player.mode = mode;
    }
    player.lastSeen = Date.now();
    this.lastHumanAt = player.lastSeen;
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
    if (player.boost) this.armBlowout(player);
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
    if (chart >= this.round.crashPoint) {
      this.rug(player, "rugged");
      throw new Error("Too late — DEV DUMPED");
    }
    if (player.boost && player.blowoutAt != null && personal >= player.blowoutAt) {
      this.rug(player, "blown");
      throw new Error("OVERHEATED!");
    }
    this.lockCashout(player, personal);
    this.noteWhaleDump(player, personal);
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
      roomId: this.roomId,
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
      shakeout: this.shakeoutLive(now),
      topWhale: this.topWhale(),
      whaleDump: this.whaleDump && now - this.whaleDump.at < 2400 ? this.whaleDump : null,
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
      player.blowoutAt = null;
      player.status = "idle";
    }
    this.proof = null;
    this.shakeouts = [];
    this.whaleDump = null;
    this.scheduleBots();
  }

  private tick() {
    const now = Date.now();
    if (this.round.phase === "betting") {
      this.runBots(now);
      if (now >= this.round.phaseEndsAt) this.launch(now);
    } else if (this.round.phase === "flying") {
      this.runBots(now);
      this.panicBotsOnShakeout(now);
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
    this.shakeouts = scheduleShakeouts(now);
    this.whaleDump = null;
  }

  private crash(now: number) {
    const chart = this.round.crashPoint;
    for (const player of this.players.values()) {
      if (player.status === "riding") {
        const personal = personalMultiplier(chart, player.boost);
        const blown =
          player.boost && player.blowoutAt != null && personal >= player.blowoutAt;
        this.rug(player, blown ? "blown" : "rugged");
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
      this.armBlowout(player);
      const personal = personalMultiplier(chart, true);
      if (player.blowoutAt != null && personal >= player.blowoutAt) this.rug(player, "blown");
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
          this.armBlowout(player);
        }
        const chart = this.currentChart();
        const personal = personalMultiplier(chart, player.boost);
        const blown = player.boost && player.blowoutAt != null && personal >= player.blowoutAt;
        if (player.cashTarget && personal >= player.cashTarget && chart < this.round.crashPoint && !blown) {
          this.lockCashout(player, personal);
          this.noteWhaleDump(player, personal);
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

  private shakeoutLive(now: number) {
    return this.round.phase === "flying" && this.shakeouts.some((shake) => now >= shake.start && now < shake.end);
  }

  private panicBotsOnShakeout(now: number) {
    if (!this.botsEnabled || !this.shakeoutLive(now)) return;
    for (const player of this.players.values()) {
      if (!player.bot || player.status !== "riding" || player.cashTarget == null) continue;
      if (player.ejectAt === -1) continue;
      if (Math.random() > 0.012) continue;
      const chart = this.currentChart();
      const personal = personalMultiplier(chart, player.boost);
      if (chart >= this.round.crashPoint) continue;
      if (player.boost && player.blowoutAt != null && personal >= player.blowoutAt) continue;
      player.ejectAt = -1;
      this.lockCashout(player, personal);
      this.noteWhaleDump(player, personal);
    }
  }

  private topWhales(): InternalPlayer[] {
    return [...this.players.values()]
      .filter((player) => player.bet > 0 && (player.status === "betting" || player.status === "riding"))
      .sort((a, b) => b.bet - a.bet || a.id.localeCompare(b.id))
      .slice(0, 3);
  }

  private topWhale(): WhaleSeat | null {
    const whale = this.topWhales()[0];
    if (!whale) return null;
    return { handle: whale.handle, bet: whale.bet, riding: whale.status === "riding" };
  }

  private noteWhaleDump(player: InternalPlayer, multiplier: number) {
    const ranked = [...this.players.values()]
      .filter((entry) => entry.bet > 0 && (entry.status === "betting" || entry.status === "riding" || entry.id === player.id))
      .sort((a, b) => b.bet - a.bet || a.id.localeCompare(b.id))
      .slice(0, 3);
    if (!ranked.some((entry) => entry.id === player.id)) return;
    this.whaleDump = { handle: player.handle, multiplier, at: Date.now() };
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
    player.label = status === "blown" ? "OVERHEATED!" : "RUGGED";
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
      blowoutAt: null,
      lastSeen: Date.now(),
    };
  }

  private publicPlayer(player: InternalPlayer): LobbyPlayer {
    const hideRoundResult =
      this.round.phase === "flying" &&
      player.lastResult?.roundId === this.round.roundId &&
      player.status !== "blown";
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
      lastResult: hideRoundResult ? null : player.lastResult,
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

  private armBlowout(player: InternalPlayer) {
    const personal = personalMultiplier(this.currentChart(), true);
    if (player.blowoutAt != null && player.blowoutAt > personal) return;
    // Independent CSPRNG draw, kept strictly above the multiplier at the moment boost turns on.
    player.blowoutAt = blowoutThresholdAbove(personal, randomBytes(32));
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

interface RoomRecord {
  engine: GameEngine;
  createdAt: number;
  peerKey: string | null;
  clientKey: string | null;
}

interface RoomOwner {
  peerKey: string | null;
  clientKey: string | null;
}

const ROOM_CREATE_WINDOW_MS = 10 * 60_000;
const MAX_ROOM_CREATES_PER_OWNER = 3;
const GLOBAL_ROOM_CREATE_WINDOW_MS = 60_000;
const MAX_GLOBAL_ROOM_CREATES = 10;
const MAX_ROOM_CREATE_KEYS = 2_000;
const ROOM_CREATE_SWEEP_MS = 60_000;
const GLOBAL_SEAT_CAP = 400;
const roomCreateKey = "__rugRocketRoomCreates__";
const globalRoomCreateKey = "__rugRocketGlobalRoomCreates__";
const roomCreateSweepKey = "__rugRocketRoomCreateSweepAt__";

const roomsKey = "__rugRocketRooms__";
const versionKey = "__rugRocketEngineVersion__";
const ENGINE_VERSION = 10;

function roomMap(): Map<string, RoomRecord> {
  const g = globalThis as typeof globalThis & {
    [roomsKey]?: Map<string, RoomRecord>;
    [versionKey]?: number;
  };
  if (!g[roomsKey] || g[versionKey] !== ENGINE_VERSION) {
    if (g[roomsKey]) {
      for (const room of g[roomsKey].values()) room.engine.stop();
    }
    g[roomsKey] = new Map();
    g[versionKey] = ENGINE_VERSION;
  }
  if (!g[roomsKey].has(PUBLIC_ROOM)) {
    g[roomsKey].set(PUBLIC_ROOM, {
      engine: new GameEngine(PUBLIC_ROOM),
      createdAt: Date.now(),
      peerKey: null,
      clientKey: null,
    });
  }
  return g[roomsKey];
}

function totalHumanSeats() {
  let count = 0;
  for (const room of roomMap().values()) count += room.engine.humanCount();
  return count;
}

export function evictIdleRooms(now = Date.now()) {
  pruneRoomCreateHistory(now);
  const rooms = roomMap();
  for (const [roomId, room] of rooms) {
    if (roomId === PUBLIC_ROOM) continue;
    room.engine.pruneStale();
    if (room.engine.humanCount() === 0 && now - Math.max(room.createdAt, room.engine.idleSince()) >= ROOM_IDLE_MS) {
      room.engine.stop();
      rooms.delete(roomId);
    }
  }
}

export function getEngine(roomId = PUBLIC_ROOM): GameEngine {
  const normalized = normalizeRoomId(roomId);
  if (!normalized) throw new Error("Invalid room");
  evictIdleRooms();
  const rooms = roomMap();
  const existing = rooms.get(normalized);
  if (!existing) throw new Error("Room not found");
  return existing.engine;
}

function roomCreateStamps(): Map<string, number[]> {
  const g = globalThis as typeof globalThis & { [roomCreateKey]?: Map<string, number[]> };
  if (!(g[roomCreateKey] instanceof Map)) g[roomCreateKey] = new Map();
  return g[roomCreateKey];
}

function pruneRoomCreateHistory(now: number, force = false) {
  const g = globalThis as typeof globalThis & { [roomCreateSweepKey]?: number };
  const stamps = roomCreateStamps();
  const sweepDue = force || now - (g[roomCreateSweepKey] ?? 0) >= ROOM_CREATE_SWEEP_MS || stamps.size > MAX_ROOM_CREATE_KEYS;
  if (sweepDue) {
    for (const [key, times] of stamps) {
      const recent = times.filter((at) => now - at < ROOM_CREATE_WINDOW_MS);
      if (recent.length === 0) stamps.delete(key);
      else stamps.set(key, recent);
    }
    g[roomCreateSweepKey] = now;
  }
  if (stamps.size > MAX_ROOM_CREATE_KEYS) {
    const oldest = [...stamps.entries()].sort((a, b) => Math.max(...a[1], 0) - Math.max(...b[1], 0));
    for (const [key] of oldest) {
      if (stamps.size <= MAX_ROOM_CREATE_KEYS) break;
      stamps.delete(key);
    }
  }
  const globalStamps = globalRoomCreateStamps().filter((at) => now - at < GLOBAL_ROOM_CREATE_WINDOW_MS);
  globalRoomCreateStamps().length = 0;
  globalRoomCreateStamps().push(...globalStamps);
}

function globalRoomCreateStamps(): number[] {
  const g = globalThis as typeof globalThis & { [globalRoomCreateKey]?: number[] };
  if (!g[globalRoomCreateKey]) g[globalRoomCreateKey] = [];
  return g[globalRoomCreateKey];
}

function allowGlobalRoomCreate(now: number) {
  pruneRoomCreateHistory(now, true);
  return globalRoomCreateStamps().length < MAX_GLOBAL_ROOM_CREATES;
}

function allowRoomCreate(ownerKey: string, now: number) {
  pruneRoomCreateHistory(now, true);
  const stamps = roomCreateStamps();
  const recent = (stamps.get(ownerKey) ?? []).filter((at) => now - at < ROOM_CREATE_WINDOW_MS);
  if (recent.length === 0) stamps.delete(ownerKey);
  if (recent.length >= MAX_ROOM_CREATES_PER_OWNER) {
    stamps.set(ownerKey, recent);
    return false;
  }
  if (!stamps.has(ownerKey) && stamps.size >= MAX_ROOM_CREATE_KEYS) return false;
  recent.push(now);
  stamps.set(ownerKey, recent);
  return true;
}

function ownsRoom(room: RoomRecord, owner: RoomOwner) {
  if (room.peerKey && room.peerKey === owner.peerKey) return true;
  return Boolean(owner.clientKey && room.clientKey && room.clientKey === owner.clientKey);
}

export function createPrivateRoom(owner: RoomOwner): string {
  evictIdleRooms();
  const now = Date.now();
  if (!allowGlobalRoomCreate(now)) throw new Error("Too many squad rooms");
  if (owner.peerKey && !allowRoomCreate(owner.peerKey, now)) throw new Error("Too many squad rooms");
  if (owner.clientKey && !allowRoomCreate(owner.clientKey, now)) {
    throw new Error("Too many squad rooms");
  }
  const rooms = roomMap();
  for (const [roomId, room] of rooms) {
    if (roomId === PUBLIC_ROOM || !ownsRoom(room, owner)) continue;
    room.engine.pruneStale();
    if (room.engine.humanCount() > 0) throw new Error("You already have an active squad room");
    room.engine.stop();
    rooms.delete(roomId);
  }
  let privateCount = 0;
  for (const roomId of rooms.keys()) {
    if (roomId !== PUBLIC_ROOM) privateCount += 1;
  }
  if (privateCount >= MAX_PRIVATE_ROOMS) throw new Error("Private rooms are full");
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = randomBytes(9).toString("base64url");
    if (!normalizeRoomId(code) || rooms.has(code)) continue;
    rooms.set(code, {
      engine: new GameEngine(code),
      createdAt: now,
      peerKey: owner.peerKey,
      clientKey: owner.clientKey,
    });
    globalRoomCreateStamps().push(now);
    return code;
  }
  throw new Error("Could not create room");
}

export function findPlayerRoom(playerId: string): GameEngine | null {
  for (const room of roomMap().values()) {
    if (room.engine.hasPlayer(playerId)) return room.engine;
  }
  return null;
}

export function playerIsLive(playerId: string) {
  return findPlayerRoom(playerId) != null;
}

export function movePlayerToRoom(playerId: string, roomId: string) {
  const target = getEngine(roomId);
  const current = findPlayerRoom(playerId);
  if (!current) return null;
  if (current.roomId === target.roomId) {
    current.touch(playerId);
    return target;
  }
  if (current.playerBusy(playerId)) throw new Error("Finish this round before switching rooms");
  if (target.isFull()) throw new Error("Lobby is full");
  const player = current.takePlayer(playerId);
  if (!player) return null;
  target.admitPlayer(player);
  return target;
}
