import { getEngine } from "@/lib/game/engine";
import { appendCookies, ensureClient } from "@/lib/game/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const engine = getEngine();
  engine.pruneStale();
  const client = ensureClient(request);
  return appendCookies(Response.json(engine.snapshot()), [client.setCookie]);
}
