import { getEngine } from "@/lib/game/engine";
import { appendCookies, ensureClient } from "@/lib/game/session";

export const dynamic = "force-dynamic";

const MAX_STREAMS = 256;
const MAX_STREAMS_PER_CLIENT = 4;

const globalKey = "__rugRocketStreams__";

function streams(): Map<string, string> {
  const g = globalThis as typeof globalThis & { [globalKey]?: Map<string, string> | Set<string> };
  if (!(g[globalKey] instanceof Map)) g[globalKey] = new Map();
  return g[globalKey];
}

function streamsFor(clientId: string) {
  let count = 0;
  for (const owner of streams().values()) {
    if (owner === clientId) count += 1;
  }
  return count;
}

export async function GET(request: Request) {
  const client = ensureClient(request);
  if (streamsFor(client.clientId) >= MAX_STREAMS_PER_CLIENT) {
    return appendCookies(
      Response.json({ error: "Live feed is at capacity for this browser" }, { status: 429 }),
      [client.setCookie],
    );
  }
  if (streams().size >= MAX_STREAMS) {
    return appendCookies(
      Response.json({ error: "Live feed is at capacity" }, { status: 429 }),
      [client.setCookie],
    );
  }

  const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  streams().set(id, client.clientId);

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
