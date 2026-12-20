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

export function requestIsSecure(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-proto");
  if (forwarded) return forwarded.split(",")[0]?.trim() === "https";
  return new URL(request.url).protocol === "https:";
}
