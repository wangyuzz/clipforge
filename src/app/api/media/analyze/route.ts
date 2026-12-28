import { authorize } from "@/lib/randian-session";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { extname, join } from "path";
import { NextRequest, NextResponse } from "next/server";
import { apiError, errText, pickLocale } from "@/lib/api-error";
import { llmErrorPair } from "@/lib/llm-error";
import { analyzeVisualMedia } from "@/lib/media-analysis";
import { probeMedia } from "@/lib/media-probe";
import type { LLMConfig } from "@/lib/script-engine/generator";
import { generateContactSheet } from "@/lib/video-composer/contact-sheet";

export const runtime = "nodejs";

const IMAGE_MAX = 15 * 1024 * 1024;
const VIDEO_MAX = 80 * 1024 * 1024;
const MAX_VIDEO_SECONDS = 180;
const IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const VIDEO_MIME = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const EXTENSIONS: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
};
const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
};

function resolveMime(file: File): string {
  const raw = (file.type || "").split(";")[0].trim().toLowerCase();
  if (IMAGE_MIME.has(raw) || VIDEO_MIME.has(raw)) return raw;
  return MIME_BY_EXT[extname(file.name).toLowerCase()] || raw;
}

function parseConfig(value: FormDataEntryValue | null): LLMConfig | null {
  if (typeof value !== "string") return null;
  try {
    const config = JSON.parse(value) as LLMConfig;
    return config?.baseUrl && config?.apiKey && config?.model ? config : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return apiError(req, "无效的上传数据", "Invalid upload data", 400);
  }
  const file = form.get("file");
  const config = parseConfig(form.get("llmConfig"));
  const denied = authorize(req, {llmConfig:config}, "text");
  if (denied) return denied;
  if (!(file instanceof File)) return apiError(req, "请选择图片或视频", "Choose an image or video", 400);
  if (!config) return apiError(req, "请先配置可看图的视觉模型", "Configure a vision-capable model first", 400);

  const resolvedMime = resolveMime(file);
  const mediaType = IMAGE_MIME.has(resolvedMime) ? "image" : VIDEO_MIME.has(resolvedMime) ? "video" : null;
  if (!mediaType) return apiError(req, "仅支持 JPG、PNG、WebP、MP4、WebM、MOV", "Only JPG, PNG, WebP, MP4, WebM, and MOV are supported", 400);
  const limit = mediaType === "image" ? IMAGE_MAX : VIDEO_MAX;
  if (file.size > limit) {
    return apiError(req, mediaType === "image" ? "图片不能超过 15MB" : "视频不能超过 80MB", mediaType === "image" ? "Images must be 15MB or smaller" : "Videos must be 80MB or smaller", 400);
  }

  const wantStream = form.get("stream") === "1" || form.get("stream") === "true";
  const fileBuffer = Buffer.from(await file.arrayBuffer());
  const extension = EXTENSIONS[resolvedMime] || extname(file.name) || ".bin";

  const runAnalysis = async (
    emit?: (evt: Record<string, unknown>) => void,
  ) => {
    const workingDir = await mkdtemp(join(tmpdir(), "clipforge-media-"));
    try {
      emit?.({ type: "status", stage: "sample" });
      const mediaPath = join(workingDir, `source${extension}`);
      await writeFile(mediaPath, fileBuffer);
      const metadata = await probeMedia(mediaPath);
      let visualPath = mediaPath;
      let frameTimes: number[] = [];
      let cuts: number[] = [];

      if (mediaType === "video") {
        if (!(metadata.duration > 0)) {
          throw Object.assign(new Error(errText(req, "无法读取视频，文件可能损坏", "Could not read the video; the file may be damaged")), { statusCode: 400 });
        }
        if (metadata.duration > MAX_VIDEO_SECONDS) {
          throw Object.assign(new Error(errText(req, "视频最长支持 3 分钟", "Videos can be up to 3 minutes long")), { statusCode: 400 });
        }
        visualPath = join(workingDir, "contact-sheet.png");
        const sheet = await generateContactSheet({ videoPath: mediaPath, outPath: visualPath, frames: 8, thumbWidth: 200, waveHeight: 100 });
        frameTimes = sheet.frameTimes;
        cuts = sheet.cuts;
      }

      const bytes = await readFile(visualPath);
      const mime = mediaType === "video" ? "image/png" : resolvedMime;
      const imageDataUrl = `data:${mime};base64,${bytes.toString("base64")}`;

      if (mediaType === "video") {
        emit?.({
          type: "contact_sheet",
          dataUrl: imageDataUrl,
          shotCount: cuts.length + 1,
          frameTimes,
          width: metadata.width,
          height: metadata.height,
          duration: metadata.duration,
        });
      }

      emit?.({ type: "status", stage: "vision" });
      const sampleContext = mediaType === "video"
        ? `duration ${metadata.duration.toFixed(1)}s; ${cuts.length + 1} detected shots; representative frames at ${frameTimes.map((time) => `${time}s`).join(", ") || "even intervals"}`
        : undefined;

      let chars = 0;
      let lastSentChars = 0;
      let seenWriting = false;

      const analysis = await analyzeVisualMedia({
        imageDataUrl,
        mediaType,
        locale: pickLocale(req),
        config,
        sampleContext,
        dimensions: { width: metadata.width, height: metadata.height },
        ...(emit && {
          progress: {
            onReasoning: (delta) => {
              emit({ type: "reasoning", delta });
            },
            onContent: (delta) => {
              chars += delta.length;
              if (!seenWriting) {
                seenWriting = true;
                emit({ type: "status", stage: "prompt" });
              }
              if (chars - lastSentChars >= 60) {
                lastSentChars = chars;
                emit({ type: "progress", chars });
              }
            },
          },
        }),
      });

      return {
        ...analysis,
        metadata: {
          width: metadata.width,
          height: metadata.height,
          size: file.size,
          ...(mediaType === "video" && {
            duration: metadata.duration,
            hasAudio: metadata.hasAudio,
            shotCount: cuts.length + 1,
            frameTimes,
            contactSheetUrl: imageDataUrl,
          }),
        },
      };
    } finally {
      await rm(workingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  if (wantStream) {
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
          const result = await runAnalysis(send);
          send({ type: "done", result });
        } catch (error) {
          console.error("Media analysis stream failed:", error);
          const pair = llmErrorPair(error);
          const msg =
            error && typeof error === "object" && "statusCode" in error && error instanceof Error
              ? error.message
              : errText(req, `媒体解构失败：${pair.zh}`, `Media analysis failed: ${pair.en}`);
          send({ type: "error", error: msg });
        } finally {
          try {
            controller.close();
          } catch {
            /* ignore */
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
    const result = await runAnalysis();
    return NextResponse.json(result);
  } catch (error) {
    if (error && typeof error === "object" && "statusCode" in error && error instanceof Error) {
      return NextResponse.json({ error: error.message }, { status: Number((error as { statusCode?: number }).statusCode) || 400 });
    }
    console.error("Media analysis failed:", error);
    const pair = llmErrorPair(error);
    return NextResponse.json({ error: errText(req, `媒体解构失败：${pair.zh}`, `Media analysis failed: ${pair.en}`) }, { status: 500 });
  }
}
