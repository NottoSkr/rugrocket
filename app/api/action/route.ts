import { randomBytes } from "crypto";
import { getEngine } from "@/lib/game/engine";
import {
  createSession,
  dropSessionsForPlayers,
  playerForSession,
  readSessionToken,
  requestIsSecure,
  sessionCookie,
} from "@/lib/game/session";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const engine = getEngine();
  try {
    const body = (await request.json()) as {
      type?: string;
      handle?: string;
      amount?: number;
      mode?: "demo" | "wallet";
      bots?: boolean;
    };

    const removed = engine.pruneStale();
    dropSessionsForPlayers(removed);

    if (body.type === "bots") {
      engine.setBots(Boolean(body.bots));
      return Response.json({ ok: true, snapshot: engine.snapshot() });
    }

    if (body.type === "join") {
      const existingId = playerForSession(readSessionToken(request));
      if (existingId && engine.hasPlayer(existingId)) {
        const wallet = engine.ensurePlayer(
          existingId,
          String(body.handle || "anon").slice(0, 18),
          body.mode === "wallet" ? "wallet" : "demo",
        );
        return Response.json({ ok: true, wallet, snapshot: engine.snapshot() });
      }

      const playerId = `p_${randomBytes(12).toString("hex")}`;
      const wallet = engine.ensurePlayer(
        playerId,
        String(body.handle || "anon").slice(0, 18),
        body.mode === "wallet" ? "wallet" : "demo",
      );
      const token = createSession(playerId);
      return Response.json(
        { ok: true, wallet, snapshot: engine.snapshot() },
        { headers: { "Set-Cookie": sessionCookie(token, requestIsSecure(request)) } },
      );
    }

    const playerId = playerForSession(readSessionToken(request));
    if (!playerId || !engine.hasPlayer(playerId)) {
      if (body.type === "wallet") {
        return Response.json({ ok: true, wallet: null, snapshot: engine.snapshot() });
      }
      return Response.json({ error: "Join the lobby first" }, { status: 401 });
    }
    engine.touch(playerId);

    if (body.type === "bet") {
      const wallet = engine.placeBet(playerId, Number(body.amount));
      return Response.json({ ok: true, wallet, snapshot: engine.snapshot() });
    }

    if (body.type === "boost") {
      const result = engine.toggleBoost(playerId);
      return Response.json({
        ok: true,
        ...result,
        wallet: engine.wallet(playerId),
        snapshot: engine.snapshot(),
      });
    }

    if (body.type === "cashout") {
      const wallet = engine.cashOut(playerId);
      return Response.json({ ok: true, wallet, snapshot: engine.snapshot() });
    }

    if (body.type === "wallet") {
      return Response.json({ ok: true, wallet: engine.wallet(playerId), snapshot: engine.snapshot() });
    }

    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Action failed";
    const status = message === "Lobby is full" ? 429 : 400;
    return Response.json({ error: message }, { status });
  }
}
