import { authorize } from "@/lib/randian-session";
import { NextRequest, NextResponse } from "next/server";
import { collectStreamCompletion, extractJSON, reasoningParams } from "@/lib/script-engine/generator";
import { buildPublishPrompt, buildCommentKit, type CommentKit } from "@/lib/publish-pack";
import { apiError, errText } from "@/lib/api-error";
import { createLLMClient, llmErrorPair, withLLMErrors } from "@/lib/llm-error";

/**
 * Generate publish copy: 3 titles, #hashtags, a one-line promotional caption, plus the
 * comment-section ops kit (pinned self-Q&A + objection reply templates).
 * Used for copy-pasting when publishing commerce videos to Douyin/Kuaishou/Xiaohongshu.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const denied = authorize(req, body, "text");
    if (denied) return denied;
    const { productName, productDescription, category, platform, llmConfig, locale, stream: wantStream } = body;

    if (!productName) {
      return apiError(req, "缺少商品名称", "Missing product name");
    }
    if (!llmConfig?.baseUrl || !llmConfig?.apiKey || !llmConfig?.model) {
      return apiError(req, "请先配置 LLM", "Please configure the LLM first");
    }

    const client = createLLMClient(llmConfig);
    const en = locale === "en";
    const prompt = buildPublishPrompt({ productName, category, productDescription, platform }, en ? "en" : "zh");

    const reqParams = {
      model: llmConfig.model,
      messages: [
        { role: "system" as const, content: en ? "You only output JSON, no explanation." : "你只输出 JSON，不输出任何解释。" },
        { role: "user" as const, content: prompt },
      ],
      temperature: 0.9,
      max_tokens: 4000,
      ...reasoningParams(llmConfig.baseUrl),
    };

    const parsePayload = (content: string) => {
      if (!content) throw new Error("LLM 未返回内容");
      const parsed = JSON.parse(extractJSON(content)) as {
        titles?: string[];
        hashtags?: string[];
        caption?: string;
        commentKit?: { pinned?: string; objections?: { q?: string; a?: string }[] };
      };
      const fallback = buildCommentKit({ productName, category, sellingPoints: productDescription, locale: en ? "en" : "zh" });
      const rawKit = parsed.commentKit;
      const objections = Array.isArray(rawKit?.objections)
        ? rawKit.objections
            .filter((o): o is { q: string; a: string } => typeof o?.q === "string" && !!o.q.trim() && typeof o?.a === "string" && !!o.a.trim())
            .slice(0, 3)
        : [];
      const commentKit: CommentKit = {
        pinned: typeof rawKit?.pinned === "string" && rawKit.pinned.trim() ? rawKit.pinned.trim() : fallback.pinned,
        objections: objections.length > 0 ? objections : fallback.objections,
        notice: fallback.notice,
      };
      return {
        titles: Array.isArray(parsed.titles) ? parsed.titles.slice(0, 3) : [],
        hashtags: Array.isArray(parsed.hashtags) ? parsed.hashtags : [],
        caption: parsed.caption ?? "",
        commentKit,
      };
    };

    if (wantStream === true) {
      const encoder = new TextEncoder();
      const sse = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (payload: Record<string, unknown>) => {
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            } catch {
              /* client disconnected */
            }
          };
          try {
            send({ type: "status", stage: "thinking" });
            let chars = 0;
            let lastSentChars = 0;
            let seenWriting = false;
            const content = await collectStreamCompletion(client, reqParams, llmConfig, {
              onReasoning: (delta) => send({ type: "reasoning", delta }),
              onContent: (delta) => {
                chars += delta.length;
                if (!seenWriting) {
                  seenWriting = true;
                  send({ type: "status", stage: "writing" });
                }
                if (chars - lastSentChars >= 60) {
                  lastSentChars = chars;
                  send({ type: "progress", chars });
                }
              },
            });
            const result = parsePayload(content);
            send({ type: "done", ...result });
          } catch (error) {
            console.error("流式生成发布文案失败:", error);
            const { zh, en: enMsg } = llmErrorPair(error);
            send({ type: "error", error: errText(req, zh || "生成失败", enMsg || "Generation failed") });
          } finally {
            try {
              controller.close();
            } catch {
              /* ignore */
            }
          }
        },
      });
      return new Response(sse, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    }

    const resp = await withLLMErrors(() => client.chat.completions.create(reqParams), llmConfig);
    return NextResponse.json(parsePayload(resp.choices[0]?.message?.content || ""));
  } catch (error) {
    console.error("生成发布文案失败:", error);
    const { zh, en } = llmErrorPair(error);
    return NextResponse.json(
      { error: errText(req, zh || "生成失败", en || "Generation failed") },
      { status: 500 }
    );
  }
}
