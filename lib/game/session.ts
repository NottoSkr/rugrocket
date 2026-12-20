import { randomBytes } from "crypto";

export const SESSION_COOKIE = "rug_rocket_session";

interface SessionRecord {
  playerId: string;
  createdAt: number;
}

const globalKey = "__rugRocketSessions__";

function sessions(): Map<string, SessionRecord> {
  const g = globalThis as typeof globalThis & { [globalKey]?: Map<string, SessionRecord> };
  if (!g[globalKey]) g[globalKey] = new Map();
  return g[globalKey];
}

export function readSessionToken(request: Request): string | null {
  const cookie = request.headers.get("cookie") || "";
  const parts = cookie.split(";");
  for (const part of parts) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) {
      const value = rest.join("=").trim();
      return value ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

export function playerForSession(token: string | null): string | null {
  if (!token) return null;
  return sessions().get(token)?.playerId ?? null;
}

export function createSession(playerId: string): string {
  const token = randomBytes(32).toString("hex");
  sessions().set(token, { playerId, createdAt: Date.now() });
  return token;
}

export function dropSessionsForPlayers(playerIds: string[]) {
  if (playerIds.length === 0) return;
  const drop = new Set(playerIds);
  for (const [token, session] of sessions()) {
    if (drop.has(session.playerId)) sessions().delete(token);
  }
}

export function sessionCookie(token: string, secure: boolean): string {
  const secureFlag = secure ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secureFlag}`;
}

const seatKey = "__rugRocketIpSeats__";
const rateKey = "__rugRocketSessionRates__";
const SESSION_WINDOW_MS = 10 * 60_000;
const MAX_NEW_SESSIONS_PER_IP = 6;

function ipSeats(): Map<string, string> {
  const g = globalThis as typeof globalThis & { [seatKey]?: Map<string, string> };
  if (!g[seatKey]) g[seatKey] = new Map();
  return g[seatKey];
}

function sessionRates(): Map<string, number[]> {
  const g = globalThis as typeof globalThis & { [rateKey]?: Map<string, number[]> };
  if (!g[rateKey]) g[rateKey] = new Map();
  return g[rateKey];
}

export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 64);
  return "local";
}

export function seatForIp(ip: string): string | null {
  return ipSeats().get(ip) ?? null;
}

export function bindSeat(ip: string, playerId: string) {
  ipSeats().set(ip, playerId);
}

export function releaseSeatsForPlayers(playerIds: string[]) {
  if (playerIds.length === 0) return;
  const drop = new Set(playerIds);
  for (const [ip, playerId] of ipSeats()) {
    if (drop.has(playerId)) ipSeats().delete(ip);
  }
}

export function allowNewSession(ip: string): boolean {
  const now = Date.now();
  const recent = (sessionRates().get(ip) ?? []).filter((at) => now - at < SESSION_WINDOW_MS);
  if (recent.length >= MAX_NEW_SESSIONS_PER_IP) {
    sessionRates().set(ip, recent);
    return false;
  }
  recent.push(now);
  sessionRates().set(ip, recent);
  return true;
}

export function requestIsSecure(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-proto");
  if (forwarded) return forwarded.split(",")[0]?.trim() === "https";
  return new URL(request.url).protocol === "https:";
}
