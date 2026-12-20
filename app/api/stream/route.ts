import { getEngine } from "@/lib/game/engine";

export const dynamic = "force-dynamic";

const MAX_STREAMS = 48;

const globalKey = "__rugRocketStreams__";

function streams(): Set<string> {
  const g = globalThis as typeof globalThis & { [globalKey]?: Set<string> };
  if (!g[globalKey]) g[globalKey] = new Set();
  return g[globalKey];
}

export async function GET(request: Request) {
  if (streams().size >= MAX_STREAMS) {
    return Response.json({ error: "Live feed is at capacity" }, { status: 429 });
  }

  const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  streams().add(id);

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
