import { getEngine } from "@/lib/game/engine";
import { clientIp } from "@/lib/game/session";

export const dynamic = "force-dynamic";

const MAX_STREAMS = 48;
const MAX_STREAMS_PER_IP = 2;

interface StreamSlot {
  ip: string;
}

const globalKey = "__rugRocketStreams__";

function streams(): Map<string, StreamSlot> {
  const g = globalThis as typeof globalThis & { [globalKey]?: Map<string, StreamSlot> };
  if (!g[globalKey]) g[globalKey] = new Map();
  return g[globalKey];
}

function streamsForIp(ip: string) {
  let count = 0;
  for (const slot of streams().values()) {
    if (slot.ip === ip) count += 1;
  }
  return count;
}

export async function GET(request: Request) {
  const ip = clientIp(request);
  if (streams().size >= MAX_STREAMS || streamsForIp(ip) >= MAX_STREAMS_PER_IP) {
    return Response.json({ error: "Live feed is at capacity" }, { status: 429 });
  }

  const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  streams().set(id, { ip });

  const engine = getEngine();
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
          send(snap);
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

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
