import { getEngine } from "@/lib/game/engine";
import { PUBLIC_ROOM, normalizeRoomId } from "@/lib/game/rooms";
import {
  MAX_COOKIELESS_STREAMS,
  appendCookies,
  ensureClient,
  requestClientKey,
  requestPeerKey,
} from "@/lib/game/session";
import { withViewer } from "@/lib/game/view";

export const dynamic = "force-dynamic";

const MAX_STREAMS = 250;
const MAX_STREAMS_PER_CLIENT = 4;
const MAX_STREAMS_PER_PEER = 4;

const globalKey = "__rugRocketStreams__";

interface StreamOwner {
  clientKey: string | null;
  peerKey: string | null;
}

function streams(): Map<string, StreamOwner> {
  const g = globalThis as typeof globalThis & { [globalKey]?: Map<string, StreamOwner> };
  if (!(g[globalKey] instanceof Map)) g[globalKey] = new Map();
  return g[globalKey] as Map<string, StreamOwner>;
}

function streamsFor(match: (owner: StreamOwner) => boolean) {
  let count = 0;
  for (const owner of streams().values()) {
    if (owner && typeof owner === "object" && match(owner)) count += 1;
  }
  return count;
}

export async function GET(request: Request) {
  const client = ensureClient(request);
  const clientKey = requestClientKey(request);
  const peerKey = requestPeerKey(request);
  if (clientKey && streamsFor((owner) => owner.clientKey === clientKey) >= MAX_STREAMS_PER_CLIENT) {
    return appendCookies(
      Response.json({ error: "Live feed is at capacity for this browser" }, { status: 429 }),
      [client.setCookie],
    );
  }
  if (peerKey && streamsFor((owner) => owner.peerKey === peerKey) >= MAX_STREAMS_PER_PEER) {
    return appendCookies(
      Response.json({ error: "Live feed is at capacity for this connection" }, { status: 429 }),
      [client.setCookie],
    );
  }
  if (!clientKey && !peerKey && streamsFor((owner) => !owner.clientKey && !owner.peerKey) >= MAX_COOKIELESS_STREAMS) {
    return appendCookies(
      Response.json({ error: "Live feed is at capacity for this connection" }, { status: 429 }),
      [client.setCookie],
    );
  }
  if (streams().size >= MAX_STREAMS) {
    return appendCookies(
      Response.json({ error: "Live feed is at capacity" }, { status: 503 }),
      [client.setCookie],
    );
  }

  const requested = new URL(request.url).searchParams.get("room");
  const roomId = requested ? normalizeRoomId(requested) : PUBLIC_ROOM;
  if (!roomId) {
    return appendCookies(Response.json({ error: "Invalid room" }, { status: 400 }), [client.setCookie]);
  }
  let engine;
  try {
    engine = getEngine(roomId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Room not found";
    return appendCookies(Response.json({ error: message }, { status: 404 }), [client.setCookie]);
  }

  const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  streams().set(id, { clientKey, peerKey });
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    unsubscribe?.();
    if (heartbeat) clearInterval(heartbeat);
    streams().delete(id);
  };

  const stream = new ReadableStream({
    start(controller) {
      const send = (payload: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };
      unsubscribe = engine.subscribe((snap) => {
        try {
          send(withViewer(snap, request));
        } catch {
          cleanup();
        }
      });
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          cleanup();
        }
      }, 10_000);
      request.signal.addEventListener("abort", cleanup);
    },
    cancel() {
      cleanup();
    },
  });

  return appendCookies(
    new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    }),
    [client.setCookie],
  );
}
