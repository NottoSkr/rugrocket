import { getEngine } from "@/lib/game/engine";
import { PUBLIC_ROOM, normalizeRoomId } from "@/lib/game/rooms";
import { appendCookies, ensureClient } from "@/lib/game/session";
import { withViewer } from "@/lib/game/view";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const client = ensureClient(request);
  const requested = new URL(request.url).searchParams.get("room");
  const roomId = requested ? normalizeRoomId(requested) : PUBLIC_ROOM;
  if (!roomId) {
    return appendCookies(Response.json({ error: "Invalid room" }, { status: 400 }), [client.setCookie]);
  }
  try {
    const engine = getEngine(roomId);
    engine.pruneStale();
    return appendCookies(Response.json(withViewer(engine.snapshot(), request)), [client.setCookie]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Room not found";
    return appendCookies(Response.json({ error: message }, { status: 404 }), [client.setCookie]);
  }
}
