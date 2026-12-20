import { randomBytes } from "crypto";
import {
  createPrivateRoom,
  findPlayerRoom,
  getEngine,
  movePlayerToRoom,
  playerIsLive,
} from "@/lib/game/engine";
import { PUBLIC_ROOM, normalizeRoomId } from "@/lib/game/rooms";
import {
  MAX_COOKIELESS_SEATS,
  MAX_SEATS_PER_CLIENT,
  allowClientAction,
  allowNewSession,
  appendCookies,
  bindClientSeat,
  clientSeatKey,
  cookielessSeatCount,
  createSession,
  ensureClient,
  playerForSession,
  readSessionToken,
  requestClientKey,
  requestIsCookieless,
  requestIsSecure,
  requestPeerKey,
  seatsForClient,
  sessionCookie,
} from "@/lib/game/session";

export const dynamic = "force-dynamic";

function jsonWithCookies(body: unknown, status: number, cookies: Array<string | null>) {
  return appendCookies(Response.json(body, { status }), cookies);
}

function roomFromBody(raw: unknown) {
  if (raw == null || raw === "") return PUBLIC_ROOM;
  const roomId = normalizeRoomId(raw);
  if (!roomId) throw new Error("Invalid room");
  return roomId;
}

export async function POST(request: Request) {
  const client = ensureClient(request);
  const clientKey = requestClientKey(request);
  const peerKey = requestPeerKey(request);
  const cookieless = requestIsCookieless(request);
  try {
    const body = (await request.json()) as {
      type?: string;
      handle?: string;
      amount?: number;
      mode?: "demo" | "wallet";
      room?: string;
    };

    if (!allowClientAction(clientKey, peerKey, cookieless)) {
      return jsonWithCookies({ error: "Too many actions from this browser" }, 429, [client.setCookie]);
    }

    if (body.type === "createRoom") {
      if (body.room != null && body.room !== "" && !normalizeRoomId(body.room)) {
        return jsonWithCookies({ error: "Invalid room" }, 400, [client.setCookie]);
      }
      if (!allowNewSession(clientKey, peerKey, cookieless)) {
        return jsonWithCookies({ error: "Too many new lobby sessions" }, 429, [client.setCookie]);
      }
      const created = createPrivateRoom();
      return jsonWithCookies({ ok: true, roomId: created }, 200, [client.setCookie]);
    }

    const roomId = roomFromBody(body.room);
    const engine = getEngine(roomId);
    engine.pruneStale();

    if (body.type === "join") {
      const sessionToken = readSessionToken(request);
      const existingId = playerForSession(sessionToken);
      if (existingId && playerIsLive(existingId)) {
        const moved = movePlayerToRoom(existingId, roomId) ?? engine;
        const wallet = moved.ensurePlayer(
          existingId,
          String(body.handle || "anon").slice(0, 18),
          body.mode === "wallet" ? "wallet" : "demo",
        );
        return jsonWithCookies(
          { ok: true, wallet, snapshot: moved.snapshot() },
          200,
          [client.setCookie],
        );
      }

      const seatKey = clientSeatKey(client.clientId);
      if (!cookieless) {
        const owned = seatsForClient(seatKey).filter((id) => playerIsLive(id));
        if (owned.length >= MAX_SEATS_PER_CLIENT) {
          const resumeId = owned[0];
          const moved = movePlayerToRoom(resumeId, roomId) ?? engine;
          const wallet = moved.ensurePlayer(
            resumeId,
            String(body.handle || "anon").slice(0, 18),
            body.mode === "wallet" ? "wallet" : "demo",
          );
          const token = createSession(resumeId, seatKey);
          bindClientSeat(peerKey, resumeId);
          return jsonWithCookies(
            { ok: true, wallet, snapshot: moved.snapshot() },
            200,
            [client.setCookie, sessionCookie(token, requestIsSecure(request))],
          );
        }
      }

      const peerSeats = seatsForClient(peerKey).filter((id) => playerIsLive(id));
      if (
        peerSeats.length >= MAX_SEATS_PER_CLIENT ||
        (cookieless && cookielessSeatCount() >= MAX_COOKIELESS_SEATS)
      ) {
        return jsonWithCookies({ error: "Too many seats from this connection" }, 429, [
          client.setCookie,
        ]);
      }

      if (!allowNewSession(clientKey, peerKey, cookieless)) {
        return jsonWithCookies({ error: "Too many new lobby sessions" }, 429, [client.setCookie]);
      }

      const playerId = `p_${randomBytes(12).toString("hex")}`;
      const wallet = engine.ensurePlayer(
        playerId,
        String(body.handle || "anon").slice(0, 18),
        body.mode === "wallet" ? "wallet" : "demo",
      );
      const token = createSession(playerId, seatKey);
      bindClientSeat(peerKey, playerId);
      return jsonWithCookies(
        { ok: true, wallet, snapshot: engine.snapshot() },
        200,
        [client.setCookie, sessionCookie(token, requestIsSecure(request))],
      );
    }

    const playerId = playerForSession(readSessionToken(request));
    const seated = playerId ? findPlayerRoom(playerId) : null;
    if (!playerId || !seated || seated.roomId !== engine.roomId) {
      if (body.type === "wallet") {
        return jsonWithCookies(
          { ok: true, wallet: null, snapshot: engine.snapshot() },
          200,
          [client.setCookie],
        );
      }
      return jsonWithCookies({ error: "Join the lobby first" }, 401, [client.setCookie]);
    }
    seated.touch(playerId);

    if (body.type === "bet") {
      const wallet = seated.placeBet(playerId, Number(body.amount));
      return jsonWithCookies(
        { ok: true, wallet, snapshot: engine.snapshot() },
        200,
        [client.setCookie],
      );
    }

    if (body.type === "boost") {
      const result = seated.toggleBoost(playerId);
      return jsonWithCookies(
        {
          ok: true,
          ...result,
          wallet: seated.wallet(playerId),
          snapshot: seated.snapshot(),
        },
        200,
        [client.setCookie],
      );
    }

    if (body.type === "cashout") {
      const wallet = seated.cashOut(playerId);
      return jsonWithCookies(
        { ok: true, wallet, snapshot: engine.snapshot() },
        200,
        [client.setCookie],
      );
    }

    if (body.type === "wallet") {
      return jsonWithCookies(
        { ok: true, wallet: seated.wallet(playerId), snapshot: seated.snapshot() },
        200,
        [client.setCookie],
      );
    }

    return jsonWithCookies({ error: "Unknown action" }, 400, [client.setCookie]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Action failed";
    const status = message === "Lobby is full" ? 429 : message === "Room not found" ? 404 : 400;
    return jsonWithCookies({ error: message }, status, [client.setCookie]);
  }
}
