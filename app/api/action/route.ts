import { randomBytes } from "crypto";
import { getEngine } from "@/lib/game/engine";
import {
  MAX_SEATS_PER_CLIENT,
  allowClientAction,
  allowNewSession,
  appendCookies,
  createSession,
  ensureClient,
  playerForSession,
  readSessionToken,
  requestIsSecure,
  seatsForClient,
  sessionCookie,
} from "@/lib/game/session";

export const dynamic = "force-dynamic";

function jsonWithCookies(body: unknown, status: number, cookies: Array<string | null>) {
  return appendCookies(Response.json(body, { status }), cookies);
}

export async function POST(request: Request) {
  const engine = getEngine();
  const client = ensureClient(request);
  try {
    const body = (await request.json()) as {
      type?: string;
      handle?: string;
      amount?: number;
      mode?: "demo" | "wallet";
    };

    engine.pruneStale();

    if (!allowClientAction(client.clientId)) {
      return jsonWithCookies({ error: "Too many actions from this browser" }, 429, [client.setCookie]);
    }

    if (body.type === "join") {
      const sessionToken = readSessionToken(request);
      const existingId = playerForSession(sessionToken);
      if (existingId && engine.hasPlayer(existingId)) {
        const wallet = engine.ensurePlayer(
          existingId,
          String(body.handle || "anon").slice(0, 18),
          body.mode === "wallet" ? "wallet" : "demo",
        );
        return jsonWithCookies(
          { ok: true, wallet, snapshot: engine.snapshot() },
          200,
          [client.setCookie],
        );
      }

      const owned = seatsForClient(client.clientId).filter((id) => engine.hasPlayer(id));
      if (owned.length >= MAX_SEATS_PER_CLIENT) {
        const resumeId = owned[0];
        const wallet = engine.ensurePlayer(
          resumeId,
          String(body.handle || "anon").slice(0, 18),
          body.mode === "wallet" ? "wallet" : "demo",
        );
        const token = createSession(resumeId, client.clientId);
        return jsonWithCookies(
          { ok: true, wallet, snapshot: engine.snapshot() },
          200,
          [client.setCookie, sessionCookie(token, requestIsSecure(request))],
        );
      }

      if (!allowNewSession(client.clientId)) {
        return jsonWithCookies({ error: "Too many new lobby sessions" }, 429, [client.setCookie]);
      }

      const playerId = `p_${randomBytes(12).toString("hex")}`;
      const wallet = engine.ensurePlayer(
        playerId,
        String(body.handle || "anon").slice(0, 18),
        body.mode === "wallet" ? "wallet" : "demo",
      );
      const token = createSession(playerId, client.clientId);
      return jsonWithCookies(
        { ok: true, wallet, snapshot: engine.snapshot() },
        200,
        [client.setCookie, sessionCookie(token, requestIsSecure(request))],
      );
    }

    const playerId = playerForSession(readSessionToken(request));
    if (!playerId || !engine.hasPlayer(playerId)) {
      if (body.type === "wallet") {
        return jsonWithCookies(
          { ok: true, wallet: null, snapshot: engine.snapshot() },
          200,
          [client.setCookie],
        );
      }
      return jsonWithCookies({ error: "Join the lobby first" }, 401, [client.setCookie]);
    }
    engine.touch(playerId);

    if (body.type === "bet") {
      const wallet = engine.placeBet(playerId, Number(body.amount));
      return jsonWithCookies(
        { ok: true, wallet, snapshot: engine.snapshot() },
        200,
        [client.setCookie],
      );
    }

    if (body.type === "boost") {
      const result = engine.toggleBoost(playerId);
      return jsonWithCookies(
        {
          ok: true,
          ...result,
          wallet: engine.wallet(playerId),
          snapshot: engine.snapshot(),
        },
        200,
        [client.setCookie],
      );
    }

    if (body.type === "cashout") {
      const wallet = engine.cashOut(playerId);
      return jsonWithCookies(
        { ok: true, wallet, snapshot: engine.snapshot() },
        200,
        [client.setCookie],
      );
    }

    if (body.type === "wallet") {
      return jsonWithCookies(
        { ok: true, wallet: engine.wallet(playerId), snapshot: engine.snapshot() },
        200,
        [client.setCookie],
      );
    }

    return jsonWithCookies({ error: "Unknown action" }, 400, [client.setCookie]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Action failed";
    const status = message === "Lobby is full" ? 429 : 400;
    return jsonWithCookies({ error: message }, status, [client.setCookie]);
  }
}
