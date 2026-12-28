import { NextRequest, NextResponse } from "next/server";
import { writeFile, mkdir } from "fs/promises";
import { join } from "path";
import { getDataDir } from "@/lib/paths";
import { probeMedia } from "@/lib/media-probe";
import { detectSceneTimes } from "@/lib/video-composer/contact-sheet";
import { sourceCutPlan, shotPlanFromCuts, replicateReferenceStructure, REPLICATE_MAX_REF_SEC } from "@/lib/replicate-plan";
import { assertSafeAssetUrl } from "@/lib/asset-persistence";
import { safeFetch } from "@/lib/ssrf-guard";
import { apiError, errText } from "@/lib/api-error";

/** Single-file limit (matches the materials route; the model tier's own cap is 50MB/15s, reported per-mode) */
const MAX_FILE_SIZE = 80 * 1024 * 1024;
const ALLOWED_MIME = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const EXT_BY_MIME: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" };

function inferVideoExt(contentType: string, rawUrl: string): string | null {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() || "";
  if (EXT_BY_MIME[mime]) return EXT_BY_MIME[mime];
  if (mime.startsWith("text/") || mime.includes("html") || mime.includes("json")) return null;
  try {
    const pathname = new URL(rawUrl).pathname.toLowerCase();
    if (pathname.endsWith(".mp4") || pathname.endsWith(".m4v")) return "mp4";
    if (pathname.endsWith(".webm")) return "webm";
    if (pathname.endsWith(".mov")) return "mov";
  } catch {
    /* ignore */
  }
  if (mime === "application/octet-stream") return "mp4";
  return null;
}

/**
 * POST /api/replicate/analyze — REAL reference-video analysis for the viral-replication flow.
 * Accepts either:
 *  - multipart/form-data: file=<video>
 *  - application/json: { url: "https://.../video.mp4" } (direct public video URL only)
 */
export async function POST(req: NextRequest) {
  const contentType = req.headers.get("content-type") || "";
  let videoBuffer: Buffer;
  let ext: string;

  if (contentType.includes("application/json")) {
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return apiError(req, "无效的请求参数", "Invalid JSON body", 400);
    }
    const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
    if (!/^https?:\/\/.+/i.test(rawUrl)) {
      return apiError(req, "请填写合法的公网视频 URL（http/https）", "Please provide a valid public video URL (http/https)", 400);
    }
    try {
      await assertSafeAssetUrl(rawUrl);
    } catch (err) {
      return apiError(
        req,
        err instanceof Error ? err.message : "不允许访问该视频地址",
        err instanceof Error ? err.message : "Video URL rejected",
        400,
      );
    }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 45_000);
      const res = await safeFetch(rawUrl, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
      if (!res.ok) {
        return apiError(req, `公网视频下载失败：HTTP ${res.status}`, `Failed to download video URL: HTTP ${res.status}`, 502);
      }
      const resCt = res.headers.get("content-type") || "";
      const inferred = inferVideoExt(resCt, rawUrl);
      if (!inferred) {
        return apiError(
          req,
          "该链接返回的不是视频文件（仅支持公网直链 mp4/webm/mov，不支持抖音/快手/小红书分享页链接）",
          "This URL did not return a direct video file (only public mp4/webm/mov URLs are supported)",
          422,
        );
      }
      const declared = Number(res.headers.get("content-length") || 0);
      if (declared && declared > MAX_FILE_SIZE) {
        return apiError(req, "参考视频超过 80MB 大小限制", "Reference video exceeds the 80MB size limit", 413);
      }
      if (res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_FILE_SIZE) {
              return apiError(req, "参考视频超过 80MB 大小限制", "Reference video exceeds the 80MB size limit", 413);
            }
            chunks.push(value);
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
        videoBuffer = Buffer.concat(chunks);
      } else {
        videoBuffer = Buffer.from(await res.arrayBuffer());
      }
      ext = inferred;
    } catch (err) {
      const msg = err instanceof Error && err.name === "AbortError"
        ? errText(req, "公网视频下载超时", "Video URL download timed out")
        : err instanceof Error ? err.message : String(err);
      return apiError(req, `公网视频下载失败：${msg}`, `Video URL download failed: ${msg}`, 502);
    }
  } else {
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return apiError(req, "无效的表单数据", "Invalid form data", 400);
    }
    const file = formData.get("file") as File | null;
    if (!file) return apiError(req, "请上传参考视频文件", "Please upload a reference video file", 400);
    if (file.size > MAX_FILE_SIZE) {
      return apiError(req, "参考视频超过 80MB 大小限制", "Reference video exceeds the 80MB size limit", 400);
    }
    if (!ALLOWED_MIME.has(file.type)) {
      return apiError(req, "仅支持 mp4/webm/mov 视频", "Only mp4/webm/mov videos are supported", 400);
    }
    videoBuffer = Buffer.from(await file.arrayBuffer());
    ext = EXT_BY_MIME[file.type] ?? "mp4";
  }

  try {
    const dir = join(getDataDir(), "uploads", "replicate");
    await mkdir(dir, { recursive: true });
    // renamed on save (original filename never reused — same policy as the materials route)
    const name = `ref-${crypto.randomUUID()}.${ext}`;
    const filePath = join(dir, name);
    await writeFile(filePath, videoBuffer);

    const probe = await probeMedia(filePath);
    if (!probe.duration) {
      return apiError(req, "无法读取视频时长，文件可能损坏", "Could not read the video duration — the file may be corrupt", 400);
    }
    const cuts = await detectSceneTimes(filePath, undefined, true);
    const sourceShots = sourceCutPlan(cuts, probe.duration);
    const shots = sourceShots.length <= 12 ? sourceShots : shotPlanFromCuts(cuts, probe.duration, { minShotSec: 0 });
    await writeFile(filePath + ".cuts.json", JSON.stringify(sourceShots));

    return NextResponse.json({
      path: `/api/files/replicate/${name}`,
      duration: probe.duration,
      width: probe.width,
      height: probe.height,
      shots: sourceShots,
      generationBeats: shots,
      referenceStructure: replicateReferenceStructure(shots, probe.duration),
      // model-tier eligibility (Seedance reference_videos: ≤15s) decided server-side once
      modelTierEligible: probe.duration <= REPLICATE_MAX_REF_SEC,
      maxRefSec: REPLICATE_MAX_REF_SEC,
    });
  } catch (error) {
    console.error("Reference video analysis failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : errText(req, "参考视频分析失败", "Reference video analysis failed") },
      { status: 500 }
    );
  }
}
