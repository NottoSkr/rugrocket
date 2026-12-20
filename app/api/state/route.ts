import { getEngine } from "@/lib/game/engine";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(getEngine().snapshot());
}
