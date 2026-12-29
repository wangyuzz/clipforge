import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/randian-session";
import { analyzeProductStructured } from "@/lib/script-engine/generator";
import { toRemoteUsableImage } from "@/lib/remote-image";
import { apiError, errText } from "@/lib/api-error";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const denied = authorize(req, body, "text");
    if (denied) return denied;

    const { imageUrls, llmConfig } = body as {
      imageUrls?: unknown;
      llmConfig?: { baseUrl?: string; apiKey?: string; model?: string; visionModel?: string };
    };

    if (!llmConfig?.apiKey || !llmConfig?.baseUrl || !(llmConfig?.visionModel || llmConfig?.model)) {
      return apiError(
        req,
        "请先登录燃点账号或在设置中配置大模型",
        "Please sign in or configure an LLM in settings first",
        400,
      );
    }

    const rawImages = Array.isArray(imageUrls)
      ? imageUrls.filter((u): u is string => typeof u === "string" && u.trim().length > 0).slice(0, 3)
      : [];
    if (rawImages.length === 0) {
      return apiError(req, "请先上传至少一张商品图片", "Please upload at least one product image", 400);
    }

    const usable = (
      await Promise.all(
        rawImages.map((u) => (u.startsWith("data:") ? Promise.resolve(u) : toRemoteUsableImage(u))),
      )
    ).filter((u): u is string => Boolean(u));

    if (usable.length === 0) {
      return apiError(req, "商品图片读取失败，请重新上传", "Failed to read product image", 400);
    }

    const result = await analyzeProductStructured(usable, {
      baseUrl: llmConfig.baseUrl,
      apiKey: llmConfig.apiKey,
      model: llmConfig.model || llmConfig.visionModel || "",
      ...(llmConfig.visionModel ? { visionModel: llmConfig.visionModel } : {}),
    });

    return NextResponse.json({ analysis: result });
  } catch (error) {
    console.error("商品识图失败:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : errText(req, "商品识图失败，请稍后重试", "Product image analysis failed"),
      },
      { status: 500 },
    );
  }
}
