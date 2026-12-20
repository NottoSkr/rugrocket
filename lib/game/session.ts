import { createHmac, randomBytes, timingSafeEqual } from "crypto";

export const SESSION_COOKIE = "rug_rocket_session";

interface SessionRecord {
  playerId: string;
  createdAt: number;
}

const globalKey = "__rugRocketSessions__";
const secretKey = "__rugRocketSessionSecret__";
const rateKey = "__rugRocketSessionRates__";
const SESSION_WINDOW_MS = 60_000;
const MAX_NEW_SESSIONS_PER_WINDOW = 40;

function sessions(): Map<string, SessionRecord> {
  const g = globalThis as typeof globalThis & { [globalKey]?: Map<string, SessionRecord> };
  if (!g[globalKey]) g[globalKey] = new Map();
  return g[globalKey];
}

function sessionSecret(): string {
  const g = globalThis as typeof globalThis & { [secretKey]?: string };
  if (!g[secretKey]) {
    g[secretKey] = process.env.RUG_ROCKET_SESSION_SECRET || randomBytes(32).toString("hex");
  }
  return g[secretKey];
}

function sign(token: string): string {
  return createHmac("sha256", sessionSecret()).update(token).digest("hex");
}

function signaturesMatch(token: string, signature: string): boolean {
  const expected = Buffer.from(sign(token), "hex");
  const actual = Buffer.from(signature, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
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

export function playerForSession(cookieValue: string | null): string | null {
  if (!cookieValue) return null;
  const dot = cookieValue.lastIndexOf(".");
  if (dot <= 0) return null;
  const token = cookieValue.slice(0, dot);
  const signature = cookieValue.slice(dot + 1);
  if (!/^[0-9a-f]+$/.test(token) || !/^[0-9a-f]+$/.test(signature)) return null;
  if (!signaturesMatch(token, signature)) return null;
  return sessions().get(token)?.playerId ?? null;
}

export function createSession(playerId: string): string {
  const token = randomBytes(32).toString("hex");
  sessions().set(token, { playerId, createdAt: Date.now() });
  return `${token}.${sign(token)}`;
}

export function dropSessionsForPlayers(playerIds: string[]) {
  if (playerIds.length === 0) return;
  const drop = new Set(playerIds);
  for (const [token, session] of sessions()) {
    if (drop.has(session.playerId)) sessions().delete(token);
  }
}

export function allowNewSession(): boolean {
  const g = globalThis as typeof globalThis & { [rateKey]?: number[] };
  const now = Date.now();
  const recent = (g[rateKey] ?? []).filter((at) => now - at < SESSION_WINDOW_MS);
  if (recent.length >= MAX_NEW_SESSIONS_PER_WINDOW) {
    g[rateKey] = recent;
    return false;
  }
  recent.push(now);
  g[rateKey] = recent;
  return true;
}

export function sessionCookie(token: string, secure: boolean): string {
  const secureFlag = secure ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secureFlag}`;
}

export function requestIsSecure(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}
