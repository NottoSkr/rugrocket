import { randomBytes } from "crypto";
import {
  createPrivateRoom,
  findPlayerRoom,
  getEngine,
  movePlayerToRoom,
  playerIsLive,
} from "@/lib/game/engine";
import { PUBLIC_ROOM, normalizeRoomId } from "@/lib/game/rooms";
import { withPlayer, withViewer } from "@/lib/game/view";
import {
  MAX_COOKIELESS_SEATS,
  MAX_SEATS_PER_CLIENT,
  allowCashOut,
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

const MAX_BODY_BYTES = 4096;

function jsonWithCookies(body: unknown, status: number, cookies: Array<string | null>) {
  return appendCookies(Response.json(body, { status }), cookies);
}

async function readBodyLimited(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function roomFromBody(raw: unknown) {
  if (raw == null || raw === "") return PUBLIC_ROOM;
  const roomId = normalizeRoomId(raw);
  if (!roomId) throw new Error("Invalid room");
  return roomId;
}

function arcadeCallsign(playerId: string) {
  const tail = playerId.replace(/[^a-z0-9]/gi, "").slice(-4).toUpperCase() || "ACE";
  return `Pilot ${tail}`;
}

function identifyingHandle(handle: string) {
  if (handle.includes("…") || handle.includes("...")) return true;
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(handle);
}

function publicHandle(mode: "demo" | "wallet", raw: unknown, playerId: string) {
  if (mode === "wallet") return arcadeCallsign(playerId);
  const handle = String(raw || "anon").slice(0, 18);
  if (!handle || identifyingHandle(handle)) return arcadeCallsign(playerId);
  return handle;
}

export async function POST(request: Request) {
  const client = ensureClient(request);
  const clientKey = requestClientKey(request);
  const peerKey = requestPeerKey(request);
  const cookieless = requestIsCookieless(request);
  try {
    // Hard cap on request bodies: game actions are tiny JSON objects.
    // Count bytes while reading so a missing or false Content-Length cannot
    // skip the limit, including chunked transfers.
    const declaredHeader = request.headers.get("content-length");
    if (declaredHeader != null && declaredHeader !== "") {
      const declared = Number(declaredHeader);
      if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) {
        return jsonWithCookies({ error: "Request too large" }, 413, [client.setCookie]);
      }
    }
    const raw = await readBodyLimited(request, MAX_BODY_BYTES);
    if (raw == null) {
      return jsonWithCookies({ error: "Request too large" }, 413, [client.setCookie]);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return jsonWithCookies({ error: "Invalid request" }, 400, [client.setCookie]);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonWithCookies({ error: "Invalid request" }, 400, [client.setCookie]);
    }
    const body = parsed as {
      type?: string;
      handle?: string;
      amount?: number;
      mode?: "demo" | "wallet";
      room?: string;
    };

    // Cash out has its own burst budget so a boost tap cannot spend the eject
    // slot, while scripted cash-out floods still hit a hard ceiling.
    if (body.type === "cashout") {
      if (!allowCashOut(clientKey, peerKey, cookieless)) {
        return jsonWithCookies({ error: "Too many cash-outs from this browser" }, 429, [client.setCookie]);
      }
    } else if (!allowClientAction(clientKey, peerKey, cookieless)) {
      return jsonWithCookies({ error: "Too many actions from this browser" }, 429, [client.setCookie]);
    }

    if (body.type === "createRoom") {
      if (body.room != null && body.room !== "" && !normalizeRoomId(body.room)) {
        return jsonWithCookies({ error: "Invalid room" }, 400, [client.setCookie]);
      }
      if (!allowNewSession(clientKey, peerKey, cookieless)) {
        return jsonWithCookies({ error: "Too many new lobby sessions" }, 429, [client.setCookie]);
      }
      const created = createPrivateRoom({ peerKey, clientKey });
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
        const mode = body.mode === "wallet" ? "wallet" : "demo";
        const wallet = moved.ensurePlayer(existingId, publicHandle(mode, body.handle, existingId), mode);
        const snapshot = withPlayer(moved.snapshot(), existingId);
        return jsonWithCookies(
          { ok: true, wallet, snapshot, you: snapshot.you },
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
          const mode = body.mode === "wallet" ? "wallet" : "demo";
          const wallet = moved.ensurePlayer(resumeId, publicHandle(mode, body.handle, resumeId), mode);
          const token = createSession(resumeId, seatKey);
          if (peerKey) bindClientSeat(peerKey, resumeId);
          const snapshot = withPlayer(moved.snapshot(), resumeId);
          return jsonWithCookies(
            { ok: true, wallet, snapshot, you: snapshot.you },
            200,
            [client.setCookie, sessionCookie(token, requestIsSecure(request))],
          );
        }
      }

      const peerSeats = peerKey ? seatsForClient(peerKey).filter((id) => playerIsLive(id)) : [];
      if (
        (peerKey != null && peerSeats.length >= MAX_SEATS_PER_CLIENT) ||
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
      const mode = body.mode === "wallet" ? "wallet" : "demo";
      const wallet = engine.ensurePlayer(playerId, publicHandle(mode, body.handle, playerId), mode);
      const token = createSession(playerId, seatKey);
      if (peerKey) bindClientSeat(peerKey, playerId);
      const snapshot = withPlayer(engine.snapshot(), playerId);
      return jsonWithCookies(
        { ok: true, wallet, snapshot, you: snapshot.you },
        200,
        [client.setCookie, sessionCookie(token, requestIsSecure(request))],
      );
    }

    const playerId = playerForSession(readSessionToken(request));
    const seated = playerId ? findPlayerRoom(playerId) : null;
    if (!playerId || !seated || seated.roomId !== engine.roomId) {
      if (body.type === "wallet") {
        return jsonWithCookies(
          { ok: true, wallet: null, snapshot: withViewer(engine.snapshot(), request), you: null },
          200,
          [client.setCookie],
        );
      }
      return jsonWithCookies({ error: "Join the lobby first" }, 401, [client.setCookie]);
    }
    seated.touch(playerId);

    if (body.type === "bet") {
      try {
        const wallet = seated.placeBet(playerId, Number(body.amount));
        const snapshot = withViewer(seated.snapshot(), request);
        return jsonWithCookies(
          { ok: true, wallet, snapshot, you: snapshot.you },
          200,
          [client.setCookie],
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "Action failed";
        if (message === "Already in this round") {
          const snapshot = withViewer(seated.snapshot(), request);
          return jsonWithCookies(
            {
              error: message,
              wallet: seated.wallet(playerId),
              snapshot,
              you: snapshot.you,
            },
            409,
            [client.setCookie],
          );
        }
        throw error;
      }
    }

    if (body.type === "boost") {
      const result = seated.toggleBoost(playerId);
      const snapshot = withViewer(seated.snapshot(), request);
      return jsonWithCookies(
        {
          ok: true,
          ...result,
          wallet: seated.wallet(playerId),
          snapshot,
          you: snapshot.you,
        },
        200,
        [client.setCookie],
      );
    }

    if (body.type === "cashout") {
      const wallet = seated.cashOut(playerId);
      const snapshot = withViewer(seated.snapshot(), request);
      return jsonWithCookies(
        { ok: true, wallet, snapshot, you: snapshot.you },
        200,
        [client.setCookie],
      );
    }

    if (body.type === "wallet") {
      const snapshot = withViewer(seated.snapshot(), request);
      return jsonWithCookies(
        { ok: true, wallet: seated.wallet(playerId), snapshot, you: snapshot.you },
        200,
        [client.setCookie],
      );
    }

    return jsonWithCookies({ error: "Unknown action" }, 400, [client.setCookie]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Action failed";
    const status =
      message === "Lobby is full" ||
      message === "Private rooms are full" ||
      message === "Too many squad rooms" ||
      message === "You already have an active squad room"
        ? 429
        : message === "Server is full"
          ? 503
          : message === "Room not found"
            ? 404
            : 400;
    return jsonWithCookies({ error: message }, status, [client.setCookie]);
  }
}
