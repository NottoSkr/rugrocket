export type Phase = "betting" | "flying" | "crashed";

export type PlayerStatus = "idle" | "betting" | "riding" | "cashed" | "rugged" | "blown";

export interface RoundResult {
  roundId: number;
  outcome: "cashed" | "rugged" | "blown";
  multiplier: number;
  bet: number;
  payout: number;
  net: number;
  sharePct: number;
}

export interface LobbyPlayer {
  id: string;
  handle: string;
  hue: number;
  bot: boolean;
  bet: number;
  status: PlayerStatus;
  boost: boolean;
  cashoutAt: number | null;
  payout: number;
  label: string | null;
  ejectAt: number | null;
  lastResult: RoundResult | null;
}

export interface HistoryItem {
  roundId: number;
  crashPoint: number;
  hash: string;
}

export interface VrfProof {
  roundId: number;
  callerSeed: string;
  randomness: string;
  hash: string;
  crashPoint: number;
  derivation: string;
  source: "demo-vrf" | "magicblock-vrf";
  queue: string;
}

export interface WhaleSeat {
  handle: string;
  bet: number;
  riding: boolean;
}

export interface WhaleDump {
  handle: string;
  multiplier: number;
  at: number;
}

export interface GameSnapshot {
  serverTime: number;
  roomId: string;
  roundId: number;
  phase: Phase;
  phaseEndsAt: number | null;
  flightStartedAt: number | null;
  multiplier: number;
  crashPoint: number | null;
  countdownMs: number;
  players: LobbyPlayer[];
  history: HistoryItem[];
  proof: VrfProof | null;
  botsEnabled: boolean;
  pot: number;
  carryoverJackpot: number;
  survivorCount: number;
  riderCount: number;
  lobbyCapacity: number;
  shakeout: boolean;
  topWhale: WhaleSeat | null;
  whaleDump: WhaleDump | null;
  you?: LobbyPlayer | null;
}

export interface PlayerWallet {
  id: string;
  handle: string;
  balance: number;
  mode: "demo" | "wallet";
}
