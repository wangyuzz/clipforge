import type { NextRequest } from "next/server";
import { active, unauthorized } from "@/lib/randian-session";

export async function POST(req: NextRequest) {
  const s = active(req);
  if (!s) return unauthorized();
  const { mediaType } = await req.json();
  const types = (["image", "video"] as const).filter(
    (t) => !mediaType || t === mediaType,
  );
  const { catalog, fallback } = s.account;
  const provider = "randian";
  const models = types.flatMap((type) =>
    catalog[type].map((id) => ({
      id,
      name: id,
      provider,
      mediaType: type,
      modes:
        type === "image"
          ? ["text-to-image", "image-to-image"]
          : ["text-to-video", "image-to-video"],
      supportsAudio: /seedance|happywan/i.test(id),
    })),
  );
  const providers = types.map((type) => ({
    provider,
    mediaType: type,
    status: fallback ? "fallback" : catalog[type].length ? "ready" : "empty",
    checkedAt: new Date().toISOString(),
    durationMs: 0,
    count: catalog[type].length,
  }));
  return Response.json(
    { models, providers },
    { headers: { "Cache-Control": "no-store" } },
  );
}
