import { getEngine } from "@/lib/game/engine";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const engine = getEngine();
  try {
    const body = (await request.json()) as {
      type?: string;
      playerId?: string;
      handle?: string;
      amount?: number;
      mode?: "demo" | "wallet";
      bots?: boolean;
    };

    if (body.type === "bots") {
      engine.setBots(Boolean(body.bots));
      return Response.json({ ok: true, snapshot: engine.snapshot() });
    }

    const playerId = String(body.playerId || "").slice(0, 64);
    if (!playerId) {
      return Response.json({ error: "Missing player" }, { status: 400 });
    }

    if (body.type === "join") {
      const wallet = engine.ensurePlayer(
        playerId,
        String(body.handle || "anon").slice(0, 18),
        body.mode === "wallet" ? "wallet" : "demo",
      );
      return Response.json({ ok: true, wallet, snapshot: engine.snapshot() });
    }

    if (body.type === "bet") {
      const wallet = engine.placeBet(playerId, Number(body.amount));
      return Response.json({ ok: true, wallet, snapshot: engine.snapshot() });
    }

    if (body.type === "boost") {
      const result = engine.toggleBoost(playerId);
      return Response.json({ ok: true, ...result, wallet: engine.wallet(playerId), snapshot: engine.snapshot() });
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
    return Response.json({ error: message }, { status: 400 });
  }
}
