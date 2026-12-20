import { createHmac, randomBytes, timingSafeEqual } from "crypto";

export const SESSION_COOKIE = "rug_rocket_session";
export const CLIENT_COOKIE = "rug_rocket_client";

interface SessionRecord {
  playerId: string;
  clientId: string;
  createdAt: number;
}

const globalKey = "__rugRocketSessions__";
const secretKey = "__rugRocketSessionSecret__";
const rateKey = "__rugRocketClientRates__";
const actionKey = "__rugRocketClientActions__";
const cashoutKey = "__rugRocketClientCashouts__";
const seatKey = "__rugRocketClientSeats__";
const SESSION_WINDOW_MS = 60_000;
const ACTION_WINDOW_MS = 10_000;
const MAX_NEW_SESSIONS_PER_CLIENT = 6;
const MAX_ACTIONS_PER_CLIENT = 180;
const MAX_ACTIONS_PER_PEER = 2_400;
const MAX_CASHOUTS_PER_CLIENT = 10;
const MAX_CASHOUTS_PER_PEER = 40;
const MAX_COOKIELESS_NEW_SESSIONS = 12;
const MAX_COOKIELESS_ACTIONS = 240;
const MAX_COOKIELESS_CASHOUTS = 30;
export const MAX_SEATS_PER_CLIENT = 1;
export const MAX_COOKIELESS_STREAMS = 16;
export const MAX_COOKIELESS_SEATS = 8;

export function clientSeatKey(clientId: string): string {
  return `client:${clientId}`;
}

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

function readCookie(request: Request, name: string): string | null {
  const cookie = request.headers.get("cookie") || "";
  const parts = cookie.split(";");
  for (const part of parts) {
    const [cookieName, ...rest] = part.trim().split("=");
    if (cookieName === name) {
      const value = rest.join("=").trim();
      return value ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

function readSignedId(cookieValue: string | null): string | null {
  if (!cookieValue) return null;
  const dot = cookieValue.lastIndexOf(".");
  if (dot <= 0) return null;
  const token = cookieValue.slice(0, dot);
  const signature = cookieValue.slice(dot + 1);
  if (!/^[0-9a-f]+$/.test(token) || !/^[0-9a-f]+$/.test(signature)) return null;
  if (!signaturesMatch(token, signature)) return null;
  return token;
}

const cookielessSessionKey = "__rugRocketCookielessSessions__";
const cookielessActionKey = "__rugRocketCookielessActions__";
const cookielessCashoutKey = "__rugRocketCookielessCashouts__";

function rateMaps(): {
  sessions: Map<string, number[]>;
  actions: Map<string, number[]>;
  cashouts: Map<string, number[]>;
} {
  const g = globalThis as typeof globalThis & {
    [rateKey]?: Map<string, number[]>;
    [actionKey]?: Map<string, number[]>;
    [cashoutKey]?: Map<string, number[]>;
  };
  if (!g[rateKey]) g[rateKey] = new Map();
  if (!g[actionKey]) g[actionKey] = new Map();
  if (!g[cashoutKey]) g[cashoutKey] = new Map();
  return { sessions: g[rateKey], actions: g[actionKey], cashouts: g[cashoutKey] };
}

function cookielessStamps(key: string): number[] {
  const g = globalThis as typeof globalThis & { [key: string]: number[] | undefined };
  if (!g[key]) g[key] = [];
  return g[key];
}

function allowStampList(stamps: number[], windowMs: number, max: number): boolean {
  const now = Date.now();
  const recent = stamps.filter((at) => now - at < windowMs);
  stamps.length = 0;
  stamps.push(...recent);
  if (recent.length >= max) return false;
  stamps.push(now);
  return true;
}

function isIp(value: string): boolean {
  return value.length > 0 && value.length <= 64 && /^[0-9a-fA-F:.]+$/.test(value);
}

function ipv4Octets(value: string): number[] | null {
  const mapped = value.toLowerCase().startsWith("::ffff:") ? value.slice(7) : value;
  const parts = mapped.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => Number(part));
  if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return octets;
}

function isSharedHop(value: string): boolean {
  const octets = ipv4Octets(value);
  if (octets) {
    const [a, b] = octets;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const lower = value.toLowerCase();
  return lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:");
}

/**
 * Trusted client address for rate limits only. X-Real-IP and the leftmost
 * forwarded hop are ignored because a caller can set them. Trailing private
 * proxy hops are skipped so visitors are not collapsed onto the proxy address.
 * A missing address returns null instead of one shared fallback key.
 */
export function connectionAddress(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for");
  if (!forwarded) return null;
  const hops = forwarded
    .split(",")
    .map((part) => part.trim())
    .filter((part) => isIp(part));
  while (hops.length > 0 && isSharedHop(hops[hops.length - 1] ?? "")) hops.pop();
  const nearest = hops[hops.length - 1] ?? "";
  return nearest || null;
}

export function requestPeerKey(request: Request): string | null {
  const address = connectionAddress(request);
  return address ? `peer:${address}` : null;
}

export function requestClientKey(request: Request): string | null {
  const clientId = readClientId(request);
  return clientId ? clientSeatKey(clientId) : null;
}

export function requestIsCookieless(request: Request): boolean {
  return readClientId(request) == null;
}

function clientSeats(): Map<string, Set<string>> {
  const g = globalThis as typeof globalThis & { [seatKey]?: Map<string, Set<string>> };
  if (!g[seatKey]) g[seatKey] = new Map();
  return g[seatKey];
}

function allowKeyed(
  buckets: Map<string, number[]>,
  clientId: string,
  windowMs: number,
  max: number,
): boolean {
  if (!clientId) return false;
  const now = Date.now();
  const recent = (buckets.get(clientId) ?? []).filter((at) => now - at < windowMs);
  if (recent.length >= max) {
    buckets.set(clientId, recent);
    return false;
  }
  recent.push(now);
  buckets.set(clientId, recent);
  if (buckets.size > 2_000) {
    for (const [key, stamps] of buckets) {
      const live = stamps.filter((at) => now - at < windowMs);
      if (live.length === 0) buckets.delete(key);
      else buckets.set(key, live);
    }
  }
  return true;
}

export function readSessionToken(request: Request): string | null {
  return readCookie(request, SESSION_COOKIE);
}

export function readClientId(request: Request): string | null {
  return readSignedId(readCookie(request, CLIENT_COOKIE));
}

export function createClientId(): string {
  const token = randomBytes(16).toString("hex");
  return `${token}.${sign(token)}`;
}

export function playerForSession(cookieValue: string | null): string | null {
  const token = readSignedId(cookieValue);
  if (!token) return null;
  return sessions().get(token)?.playerId ?? null;
}

export function sessionClientId(cookieValue: string | null): string | null {
  const token = readSignedId(cookieValue);
  if (!token) return null;
  return sessions().get(token)?.clientId ?? null;
}

export function createSession(playerId: string, clientId: string): string {
  const token = randomBytes(32).toString("hex");
  sessions().set(token, { playerId, clientId, createdAt: Date.now() });
  bindClientSeat(clientId, playerId);
  return `${token}.${sign(token)}`;
}

export function bindClientSeat(clientId: string, playerId: string) {
  const seats = clientSeats();
  const owned = seats.get(clientId) ?? new Set<string>();
  owned.add(playerId);
  seats.set(clientId, owned);
}

export function seatsForClient(clientId: string): string[] {
  return [...(clientSeats().get(clientId) ?? [])];
}

export function cookielessSeatCount(): number {
  let count = 0;
  for (const [key, seats] of clientSeats()) {
    if (key.startsWith("peer:")) count += seats.size;
  }
  return count;
}

export function dropSessionsForPlayers(playerIds: string[]) {
  if (playerIds.length === 0) return;
  const drop = new Set(playerIds);
  for (const [token, session] of sessions()) {
    if (drop.has(session.playerId)) sessions().delete(token);
  }
  releaseClientSeats(playerIds);
}

export function releaseClientSeats(playerIds: string[]) {
  if (playerIds.length === 0) return;
  const drop = new Set(playerIds);
  for (const [clientId, seats] of clientSeats()) {
    for (const playerId of drop) seats.delete(playerId);
    if (seats.size === 0) clientSeats().delete(clientId);
  }
}

export function dropOrphanSessions(hasPlayer: (playerId: string) => boolean) {
  const orphans: string[] = [];
  for (const session of sessions().values()) {
    if (!hasPlayer(session.playerId)) orphans.push(session.playerId);
  }
  for (const seats of clientSeats().values()) {
    for (const playerId of seats) {
      if (!hasPlayer(playerId)) orphans.push(playerId);
    }
  }
  dropSessionsForPlayers(orphans);
}

function allowPeerAndClient(
  buckets: Map<string, number[]>,
  clientKey: string | null,
  peerKey: string | null,
  windowMs: number,
  clientMax: number,
  peerMax: number,
): boolean {
  if (clientKey && !allowKeyed(buckets, clientKey, windowMs, clientMax)) return false;
  if (peerKey && !allowKeyed(buckets, peerKey, windowMs, peerMax)) return false;
  return true;
}

export function allowNewSession(clientKey: string | null, peerKey: string | null, cookieless = false): boolean {
  if (
    !allowPeerAndClient(
      rateMaps().sessions,
      clientKey,
      peerKey,
      SESSION_WINDOW_MS,
      MAX_NEW_SESSIONS_PER_CLIENT,
      MAX_NEW_SESSIONS_PER_CLIENT,
    )
  ) {
    return false;
  }
  if (!cookieless) return true;
  return allowStampList(
    cookielessStamps(cookielessSessionKey),
    SESSION_WINDOW_MS,
    MAX_COOKIELESS_NEW_SESSIONS,
  );
}

export function allowClientAction(clientKey: string | null, peerKey: string | null, cookieless = false): boolean {
  if (
    !allowPeerAndClient(
      rateMaps().actions,
      clientKey,
      peerKey,
      ACTION_WINDOW_MS,
      MAX_ACTIONS_PER_CLIENT,
      MAX_ACTIONS_PER_PEER,
    )
  ) {
    return false;
  }
  if (!cookieless) return true;
  return allowStampList(
    cookielessStamps(cookielessActionKey),
    ACTION_WINDOW_MS,
    MAX_COOKIELESS_ACTIONS,
  );
}

export function allowCashOut(clientKey: string | null, peerKey: string | null, cookieless = false): boolean {
  if (
    !allowPeerAndClient(
      rateMaps().cashouts,
      clientKey,
      peerKey,
      ACTION_WINDOW_MS,
      MAX_CASHOUTS_PER_CLIENT,
      MAX_CASHOUTS_PER_PEER,
    )
  ) {
    return false;
  }
  if (!cookieless) return true;
  return allowStampList(
    cookielessStamps(cookielessCashoutKey),
    ACTION_WINDOW_MS,
    MAX_COOKIELESS_CASHOUTS,
  );
}

const erStatusKey = "__rugRocketErStatusRates__";
const ER_STATUS_WINDOW_MS = 20_000;
const MAX_ER_STATUS_PER_PEER = 12;

export function allowErStatus(peerKey: string | null): boolean {
  const g = globalThis as typeof globalThis & { [erStatusKey]?: Map<string, number[]> };
  if (!g[erStatusKey]) g[erStatusKey] = new Map();
  return allowKeyed(g[erStatusKey], peerKey ?? "fallback:er-status", ER_STATUS_WINDOW_MS, MAX_ER_STATUS_PER_PEER);
}

export function sessionCookie(token: string, secure: boolean): string {
  const secureFlag = secure ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secureFlag}`;
}

export function clientCookie(token: string, secure: boolean): string {
  const secureFlag = secure ? "; Secure" : "";
  return `${CLIENT_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secureFlag}`;
}

export function requestIsSecure(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}

export function ensureClient(request: Request): { clientId: string; setCookie: string | null } {
  const existing = readClientId(request);
  if (existing) return { clientId: existing, setCookie: null };
  const token = createClientId();
  const clientId = readSignedId(token);
  if (!clientId) throw new Error("Client session failed");
  return { clientId, setCookie: clientCookie(token, requestIsSecure(request)) };
}

export function appendCookies(response: Response, cookies: Array<string | null | undefined>): Response {
  for (const cookie of cookies) {
    if (cookie) response.headers.append("Set-Cookie", cookie);
  }
  return response;
}
