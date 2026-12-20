import { allowErStatus, requestPeerKey } from "@/lib/game/session";

export const dynamic = "force-dynamic";

const ER = "https://devnet.magicblock.app";
const ROUTER = "https://devnet-router.magicblock.app";
const CACHE_TTL_MS = 20_000;

interface PingResult {
  ok: boolean;
  ms: number;
  result: string | null;
}

interface ErStatus {
  erEndpoint: string;
  routerEndpoint: string;
  er?: PingResult;
  router?: PingResult;
  error?: string;
  zeroFee: true;
  targetMs: 50;
}

const cacheKey = "__rugRocketErStatusCache__";
const flightKey = "__rugRocketErStatusFlight__";

function cacheSlot(): { value: { at: number; body: ErStatus } | null } {
  const g = globalThis as typeof globalThis & {
    [cacheKey]?: { value: { at: number; body: ErStatus } | null };
  };
  if (!g[cacheKey]) g[cacheKey] = { value: null };
  return g[cacheKey];
}

function flightSlot(): { current: Promise<ErStatus> | null } {
  const g = globalThis as typeof globalThis & {
    [flightKey]?: { current: Promise<ErStatus> | null };
  };
  if (!g[flightKey]) g[flightKey] = { current: null };
  return g[flightKey];
}

async function ping(url: string): Promise<PingResult> {
  const started = Date.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
    cache: "no-store",
    signal: AbortSignal.timeout(3000),
  });
  const ms = Date.now() - started;
  const json = (await res.json().catch(() => null)) as { result?: string } | null;
  return { ok: res.ok, ms, result: json?.result ?? null };
}

async function refreshStatus(): Promise<ErStatus> {
  try {
    const [er, router] = await Promise.all([ping(ER), ping(ROUTER)]);
    return {
      erEndpoint: ER,
      routerEndpoint: ROUTER,
      er,
      router,
      zeroFee: true,
      targetMs: 50,
    };
  } catch (error) {
    return {
      erEndpoint: ER,
      routerEndpoint: ROUTER,
      error: error instanceof Error ? error.message : "ER unreachable",
      zeroFee: true,
      targetMs: 50,
    };
  }
}

async function cachedStatus(): Promise<ErStatus> {
  const cache = cacheSlot();
  const now = Date.now();
  if (cache.value && now - cache.value.at < CACHE_TTL_MS) return cache.value.body;

  const flight = flightSlot();
  if (!flight.current) {
    flight.current = refreshStatus()
      .then((body) => {
        cache.value = { at: Date.now(), body };
        return body;
      })
      .finally(() => {
        flight.current = null;
      });
  }
  return flight.current;
}

export async function GET(request: Request) {
  if (!allowErStatus(requestPeerKey(request))) {
    return Response.json({ error: "Too many status checks from this connection" }, { status: 429 });
  }
  return Response.json(await cachedStatus());
}
