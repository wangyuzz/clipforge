import { authorize } from "@/lib/randian-session";
import { appendScriptVariants } from "@/lib/script-variants";
import { NextRequest, NextResponse } from "next/server";
import { getDataDir } from "@/lib/paths";
import { readFile } from "fs/promises";
import { join } from "path";
import { generateScript, analyzeProduct } from "@/lib/script-engine/generator";
import { styleNameMap, type ScriptStyleType } from "@/lib/script-engine/prompts";
import { hookPatternName, HOOK_PATTERNS } from "@/lib/script-engine/hook-patterns";
import type { ProductCategory } from "@/lib/script-engine/templates";
import { getDb } from "@/lib/db";
import { projects, publishMetrics } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { apiError, errText } from "@/lib/api-error";
import { llmErrorPair } from "@/lib/llm-error";
import { searchRandianWeb } from "@/lib/web-search";
import { topConvertingStyle, topConvertingHook, buildPerformanceHint, type MetricInput } from "@/lib/performance-insights";

/** Allowed enum values for the styleType column in the scripts table */
const VALID_SCRIPT_STYLE = new Set([
  "pain_point", "scene", "comparison", "story",
  "drama", "reversal", "interview", "unboxing", "product_pov", "talking_head",
  "custom",
]);

/** Convert a local image path to a base64 data URI for use with LLM vision models */
async function imagePathToBase64(imagePath: string): Promise<string> {
  // Already a full URL or base64 data URI, return as-is
  if (imagePath.startsWith("http") || imagePath.startsWith("data:")) {
    return imagePath;
  }

  // Local API path e.g. /api/files/projectId/filename.png
  // Extract the actual file path: data/uploads/projectId/filename.png
  const match = imagePath.match(/\/api\/files\/(.+)/);
  if (!match) return imagePath;

  const relativePath = match[1];
  const filePath = join(getDataDir(), "uploads", relativePath);

  try {
    const buffer = await readFile(filePath);
    const base64 = buffer.toString("base64");
    // Infer MIME type from file extension
    const ext = filePath.split(".").pop()?.toLowerCase() || "png";
    const mimeMap: Record<string, string> = {
      jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
      webp: "image/webp", gif: "image/gif", svg: "image/svg+xml",
    };
    const mime = mimeMap[ext] || "image/png";
    return `data:${mime};base64,${base64}`;
  } catch {
    console.warn(`无法读取图片文件: ${filePath}`);
    return imagePath;
  }
}

/** Normalize a frontend category value to a ProductCategory supported by the engine */
function normalizeCategory(raw: unknown): ProductCategory {
  const map: Record<string, ProductCategory> = {
    beauty: "beauty",
    food: "food",
    home: "home",
    fashion: "fashion",
    tech: "tech",
    digital: "tech", // frontend uses "digital" for the "Electronics/3C" category
    "3c": "tech",
    other: "beauty", // fallback for uncategorized items
  };
  return map[String(raw ?? "").toLowerCase()] ?? "beauty";
}

/** Normalize a frontend script style value to a ScriptStyleType supported by the engine */
function normalizeStyle(raw: unknown): ScriptStyleType {
  const map: Record<string, ScriptStyleType> = {
    pain_point: "pain_point",
    "pain-point": "pain_point",
    scene: "scene",
    scenario: "scene", // frontend uses "scenario" for the "scene recommendation" style
    comparison: "comparison",
    story: "story",
    // The four commerce-video forms (剧情形/物品形/口播形 additions)
    drama: "drama", // dialogue-driven mini-drama (multi-character conflict)
    reversal: "reversal", // expectation-subverting skit
    interview: "interview", // street-interview (host + interviewee)
    unboxing: "unboxing", // first-person immersive unboxing review
    product_pov: "product_pov", // personified product speaking first-person
    talking_head: "talking_head", // persona-driven direct-to-camera pitch
    custom: "custom",
    auto: "pain_point", // smart-recommend mode defaults to pain-point style
  };
  return map[String(raw ?? "").toLowerCase()] ?? "pain_point";
}

/**
 * Data-flywheel read side: turn the creator's real published-video metrics into a generation hint.
 * Prefers same-category conversion signal, falls back to the global aggregate when a category lacks
 * enough samples, and degrades to an empty hint on cold start or any DB error (never blocks generation).
 * Returns the hint text plus the top-converting style key (used to bias "auto"/smart-recommend mode).
 */
async function loadInsights(category: string): Promise<{ hint: string; topStyle: string | null }> {
  try {
    const db = getDb();
    const rows = await db.select().from(publishMetrics);
    if (rows.length === 0) return { hint: "", topStyle: null };
    const toRec = (r: (typeof rows)[number]): MetricInput => ({
      style: r.style,
      hookId: r.hookId ?? undefined,
      views: r.views,
      likes: r.likes,
      comments: r.comments,
      shares: r.shares,
      orders: r.orders,
    });
    const scoped = rows.filter((r) => r.category === category).map(toRec);
    const all = rows.map(toRec);
    // same-category signal first (topConvertingStyle/Hook require >=2 samples and return null otherwise),
    // then global fallback so a creator with cross-category history still gets a useful prior
    const topStyle = topConvertingStyle(scoped) ?? topConvertingStyle(all);
    const topHook = topConvertingHook(scoped) ?? topConvertingHook(all);
    const hint = buildPerformanceHint(topStyle, topHook, {
      styleLabel: (s) => styleNameMap[s as ScriptStyleType] ?? s,
      hookLabel: hookPatternName,
    });
    return { hint, topStyle: topStyle?.style ?? null };
  } catch (e) {
    // Feedback is best-effort — never let a metrics read failure break script generation
    console.warn("读取历史转化数据失败（已跳过反馈）:", e);
    return { hint: "", topStyle: null };
  }
}

// Generate commerce script
export async function POST(req: NextRequest) {
  const body = await req.json();
  const denied = authorize(req, body, "text");
  if (denied) return denied;
  const {
    productImages,
    productName,
    productDescription,
    llmConfig,
  } = body;

  // Support both frontend field naming conventions: category/productCategory, targetDuration/duration
  const category = normalizeCategory(body.category ?? body.productCategory);
  // detect smart-recommend ("auto"/unset) BEFORE normalizing, so the flywheel can pick a data-driven
  // default instead of the hardcoded pain_point fallback; an explicit style is always respected
  const rawStyle = String(body.styleType ?? "").toLowerCase();
  const isAutoStyle = rawStyle === "" || rawStyle === "auto";
  let styleType = normalizeStyle(body.styleType);
  const duration = body.targetDuration ?? body.duration ?? 30;
  // data flywheel: performance feedback is on by default; pass insightMode:false to opt out
  const useInsights = body.insightMode !== false;

  if (!productName) {
    return apiError(req, "请填写商品名称", "Please enter the product name");
  }

  if (!llmConfig?.baseUrl || !llmConfig?.apiKey || !llmConfig?.model) {
    return apiError(req, "请配置 LLM 参数（baseUrl、apiKey、model）", "Please configure the LLM parameters (baseUrl, apiKey, model)");
  }

  const projectId = body.projectId;
  if (projectId) {
    const db = getDb();
    const proj = await db
      .select({ contentType: projects.contentType })
      .from(projects)
      .where(eq(projects.id, projectId));
    if (proj.length > 0 && proj[0].contentType === "topic") {
      return NextResponse.json(
        { error: errText(req, "该项目是一句话主题项目，请勿用带货脚本覆盖", "This project is a one-sentence topic project — do not overwrite it with a commerce script"), projectId },
        { status: 409 },
      );
    }
  }

  const runCore = async (
    emit?: (event: Record<string, unknown>) => void,
  ): Promise<{ scripts: Awaited<ReturnType<typeof generateScript>>; analysis: unknown }> => {
    // Product image analysis: convert local paths to base64 before passing to the vision model
    let analysis = body.productAnalysis;
    if (!analysis && productImages?.length > 0 && llmConfig) {
      emit?.({ type: "status", stage: "analyzing" });
      try {
        const imageUrls = await Promise.all(
          (productImages as string[]).map(imagePathToBase64),
        );
        analysis = await analyzeProduct(imageUrls, llmConfig);
      } catch (e) {
        console.warn("商品图片分析失败（已跳过）:", e);
      }
    }

    const insights = useInsights ? await loadInsights(category) : { hint: "", topStyle: null };
    if (useInsights && isAutoStyle && insights.topStyle) {
      styleType = normalizeStyle(insights.topStyle);
    }

    let webContext: string | undefined;
    if (body.webSearch !== false) {
      emit?.({ type: "status", stage: "searching" });
      const searchQuery = [String(productName || "").trim(), String(productDescription || "").trim().slice(0, 40)]
        .filter(Boolean)
        .join(" ");
      const searchRes = await searchRandianWeb(searchQuery, llmConfig);
      if (searchRes) {
        webContext = searchRes.contextText;
        emit?.({
          type: "search_done",
          count: searchRes.items.length,
          titles: searchRes.items.slice(0, 3).map((item) => item.title).filter(Boolean),
        });
      }
    }

    emit?.({ type: "status", stage: "thinking" });
    let chars = 0;
    let lastSentChars = 0;
    let shots = 0;
    let seenWriting = false;
    let contentBuf = "";

    const count =
      typeof body.count === "number" && body.count >= 1 && body.count <= 5 ? Math.round(body.count) : 1;
    const scripts = await generateScript(
      {
        productName,
        category,
        productDescription,
        productAnalysis: analysis,
        styleType,
        targetDuration: duration,
        videoMode: body.videoMode,
        priceRange: body.priceRange,
        platforms: body.platforms,
        usageAdvantage: body.usageAdvantage,
        targetAudience: body.targetAudience,
        referenceStructure: body.referenceStructure,
        customRequirements: typeof body.customRequirements === "string" ? body.customRequirements.slice(0, 2000) : undefined,
        performanceHint: insights.hint,
        preferredHookId:
          typeof body.preferredHookId === "string" && HOOK_PATTERNS.some((p) => p.id === body.preferredHookId)
            ? body.preferredHookId
            : undefined,
        webContext,
        count,
        llmConfig,
      },
      emit
        ? {
            onReasoning: (delta) => emit({ type: "reasoning", delta }),
            onContent: (delta) => {
              if (!seenWriting) {
                seenWriting = true;
                emit({ type: "status", stage: "writing" });
              }
              chars += delta.length;
              contentBuf += delta;
              const matched = contentBuf.match(/"shotId"\s*:/g)?.length ?? 0;
              if (matched > shots || chars - lastSentChars >= 80) {
                shots = Math.max(shots, matched);
                lastSentChars = chars;
                emit({ type: "progress", chars, shots });
              }
            },
            onRetry: () => {
              chars = 0;
              lastSentChars = 0;
              shots = 0;
              contentBuf = "";
              seenWriting = false;
              emit({ type: "status", stage: "retrying" });
            },
          }
        : undefined,
    );

    let savedScripts = scripts;
    if (projectId) {
      emit?.({ type: "status", stage: "saving" });
      const db = getDb();
      const rows = appendScriptVariants(
        projectId,
        scripts.map((s) => ({
          styleType: (VALID_SCRIPT_STYLE.has(s.styleType) ? s.styleType : "custom") as
            | "pain_point" | "scene" | "comparison" | "story"
            | "drama" | "reversal" | "interview" | "unboxing" | "product_pov" | "talking_head"
            | "custom",
          title: s.title,
          totalDuration: s.totalDuration,
          shots: s.shots,
          ...(s.characters?.length && { characters: s.characters }),
        })),
      );
      savedScripts = rows.map((r) => ({
        id: r.id,
        title: r.title ?? "",
        styleType: r.styleType,
        totalDuration: r.totalDuration ?? 0,
        shots: r.shots ?? [],
        selected: r.selected ?? false,
      })) as typeof scripts;
      await db
        .update(projects)
        .set({ status: "scripting", ...(analysis && { productAnalysis: analysis }), updatedAt: new Date() })
        .where(eq(projects.id, projectId));
    }

    return { scripts: savedScripts, analysis };
  };

  if (body.stream === true) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (payload: Record<string, unknown>) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          } catch {
            /* client disconnected */
          }
        };
        try {
          const result = await runCore(send);
          send({ type: "done", ...result, ...(projectId ? { projectId } : {}) });
        } catch (error) {
          console.error("脚本生成失败:", error);
          const { zh, en } = llmErrorPair(error);
          send({
            type: "error",
            error: errText(req, `脚本生成失败: ${zh}`, `Script generation failed: ${en}`),
            ...(projectId ? { projectId } : {}),
          });
        } finally {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  }

  try {
    const result = await runCore();
    return NextResponse.json(result);
  } catch (error) {
    console.error("脚本生成失败:", error);
    const { zh, en } = llmErrorPair(error);
    return apiError(
      req,
      `脚本生成失败: ${zh}`,
      `Script generation failed: ${en}`,
      500,
    );
  }
}
