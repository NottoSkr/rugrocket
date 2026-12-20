export const dynamic = "force-dynamic";

const ER = "https://devnet.magicblock.app";
const ROUTER = "https://devnet-router.magicblock.app";

async function ping(url: string) {
  const started = Date.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
    cache: "no-store",
  });
  const ms = Date.now() - started;
  const json = (await res.json().catch(() => null)) as { result?: string } | null;
  return { ok: res.ok, ms, result: json?.result ?? null };
}

export async function GET() {
  try {
    const [er, router] = await Promise.all([ping(ER), ping(ROUTER)]);
    return Response.json({
      erEndpoint: ER,
      routerEndpoint: ROUTER,
      er,
      router,
      zeroFee: true,
      targetMs: 50,
    });
  } catch (error) {
    return Response.json(
      {
        erEndpoint: ER,
        routerEndpoint: ROUTER,
        error: error instanceof Error ? error.message : "ER unreachable",
        zeroFee: true,
        targetMs: 50,
      },
      { status: 200 },
    );
  }
}
