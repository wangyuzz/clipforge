import { NextRequest, NextResponse } from "next/server";
import { eq, desc } from "drizzle-orm";
import { join } from "path";
import { getDb } from "@/lib/db";
import { getDataDir, fileNameOf } from "@/lib/paths";
import { projects, scripts as scriptsTable, type Shot } from "@/lib/db/schema";
import { generateCarousel } from "@/lib/video-composer/carousel";
import { buildPublishPack } from "@/lib/publish-pack";
import { apiError, errText } from "@/lib/api-error";

const SAFE_ID = /^[a-zA-Z0-9\-]+$/;

function buildFallbackCardShots(project: {
  name?: string | null;
  productName?: string | null;
  productCategory?: string | null;
  productDescription?: string | null;
}): { title: string; shots: Array<{ voiceover: string }> } {
  const title = (project.productName || project.name || "好物推荐").trim();
  const desc = (project.productDescription || "").trim();
  const lines: string[] = [];

  if (desc) {
    const sentences = desc
      .split(/[。！？!?\n；;]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4);
    if (sentences.length >= 2) {
      lines.push(...sentences.slice(0, 5));
    } else {
      const clauses = desc
        .split(/[，,、]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 3);
      if (clauses.length >= 2) {
        lines.push(...clauses.slice(0, 5));
      } else if (desc.length >= 3) {
        lines.push(desc);
      }
    }
  }

  const pack = buildPublishPack({
    productName: title,
    category: project.productCategory ?? undefined,
    sellingPoints: desc || undefined,
    platform: "xiaohongshu",
    locale: "zh",
  });

  if (lines.length < 3) {
    for (const candidate of [...pack.titles, pack.caption]) {
      const text = candidate.trim();
      if (!text || lines.includes(text)) continue;
      lines.push(text);
      if (lines.length >= 4) break;
    }
  }

  if (pack.hashtags.length > 0 && lines.length < 6) {
    lines.push(pack.hashtags.slice(0, 5).join(" "));
  }

  return {
    title,
    shots: lines.slice(0, 6).map((voiceover) => ({ voiceover })),
  };
}

/**
 * POST /api/project/[id]/carousel — render an image-card carousel from the selected script
 * (or project metadata / selling points for direct template-remix projects without a script)
 * for image-first platforms like Xiaohongshu.
 * body: { width?: number, height?: number, theme?: string } (defaults to 1080×1440, 3:4)
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!id || !SAFE_ID.test(id)) return apiError(req, "无效的项目ID", "Invalid project ID");

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    /* allow empty body; defaults applied below */
  }
  const width = Number(body.width) > 0 ? Math.min(1920, Math.round(Number(body.width))) : 1080;
  const height = Number(body.height) > 0 ? Math.min(1920, Math.round(Number(body.height))) : 1440;

  const db = getDb();
  const [project] = await db.select().from(projects).where(eq(projects.id, id)).limit(1);
  if (!project) return apiError(req, "项目不存在", "Project not found", 404);

  const rows = await db.select().from(scriptsTable).where(eq(scriptsTable.projectId, id)).orderBy(desc(scriptsTable.version));
  const script = rows.find((r) => r.selected) ?? rows[0];
  const scriptShots = ((script?.shots ?? []) as Shot[]).filter((s) => (s?.voiceover ?? "").trim());

  let title: string;
  let cardShots: Array<{ voiceover?: string }>;
  if (script && scriptShots.length > 0) {
    title = script.title || project.productName || project.name || "图文";
    cardShots = scriptShots;
  } else {
    const fallback = buildFallbackCardShots(project);
    title = fallback.title;
    cardShots = fallback.shots;
  }

  if (cardShots.length === 0) {
    return apiError(req, "缺少可生成卡片的文案内容", "No copy available to generate cards from", 422);
  }

  const prefix = `card-${Date.now()}`;
  const outDir = join(getDataDir(), "uploads", id, "carousel");
  try {
    const files = await generateCarousel({
      title,
      shots: cardShots,
      outDir,
      prefix,
      width,
      height,
      theme: typeof body.theme === "string" ? body.theme : undefined,
    });
    // separator-agnostic: join() produces backslash paths on Windows (issue #15)
    const cards = files.map((f) => `/api/files/${id}/carousel/${fileNameOf(f)}`);
    return NextResponse.json({ count: cards.length, cards });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : errText(req, "卡片生成失败", "Card generation failed") }, { status: 500 });
  }
}
