import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import {
  BASE,
  ORIGIN,
  getVideoModelSpec,
  pickSupportedDuration,
  pickSupportedResolution,
} from "../randian";
import { OpenAIProvider } from "./openai";
import { downloadProviderVideo } from "./video-download";
import type {
  ImageOptions,
  ProviderConfig,
  VideoOptions,
  TaskStatus,
} from "./types";

interface Job {
  id?: string;
  task_id?: string;
  status?: string;
  progress?: number | string;
  data?: Job;
  content?: Job;
  metadata?: { url?: string };
  video_url?: string;
  url?: string;
  result_url?: string;
  error?: { message?: string } | string;
}

interface UploadMediaResponse {
  success?: boolean;
  url?: string;
  data?: { url?: string };
  error?: { message?: string } | string;
}

function isPublicHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function mimeForExt(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".m4a":
      return "audio/mp4";
    default:
      return "application/octet-stream";
  }
}

export class RandianProvider extends OpenAIProvider {
  readonly name = "randian";
  readonly displayName = "燃点 AI";
  constructor(config: ProviderConfig) {
    super({ name: "randian", apiKey: config.apiKey, baseUrl: BASE });
  }
  generateImage(options: ImageOptions) {
    return super.generateImage({ ...options, extra: undefined });
  }

  /** Upload a local file on disk to Randian OSS (/v1/media/upload) and return a public HTTPS URL. */
  async uploadLocalMedia(localPath: string): Promise<string> {
    const bytes = await readFile(localPath);
    const filename = basename(localPath) || "media.bin";
    const mime = mimeForExt(localPath);
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: mime }), filename);
    const res = await this.postMultipart<UploadMediaResponse>("/media/upload", form);
    const url = res?.url || res?.data?.url;
    if (!url || !isPublicHttpUrl(url)) {
      throw new Error("燃点素材上传未返回可用地址，请重试");
    }
    return url;
  }

  /** Ensure a reference image/media value is a public HTTPS URL via Randian's /v1/media/upload. */
  private async ensurePublicMediaUrl(ref: string): Promise<string> {
    const trimmed = ref.trim();
    if (!trimmed) return "";
    if (isPublicHttpUrl(trimmed)) return trimmed;
    const { blob, filename } = await this.fetchReferenceImage(trimmed);
    const form = new FormData();
    form.append("file", blob, filename);
    try {
      const res = await this.postMultipart<UploadMediaResponse>("/media/upload", form);
      const url = res?.url || res?.data?.url;
      if (url && isPublicHttpUrl(url)) return url;
    } catch (err) {
      // If a data: URI image cannot be pre-uploaded to /v1/media/upload (e.g. OSS not configured
      // on a custom mirror), fall back to passing the data: URI in JSON so server-side rewriters
      // can still handle it — never silently drop the reference image.
      if (/^data:image\//i.test(trimmed)) {
        return trimmed;
      }
      throw err;
    }
    if (/^data:image\//i.test(trimmed)) {
      return trimmed;
    }
    throw new Error("参考素材上传失败，未获得公网访问地址");
  }

  async submitVideoTask(o: VideoOptions) {
    const spec = o.videoSpec
      ? {
          resolutions: o.videoSpec.resolutions,
          durations: o.videoSpec.durations,
          defaultDuration: o.videoSpec.defaultDuration ?? o.videoSpec.durations[0] ?? 5,
        }
      : getVideoModelSpec(o.modelId);
    const rawDuration = Math.round(o.duration || spec.defaultDuration || 5);
    const duration = pickSupportedDuration(rawDuration, spec);
    let width = Math.max(2, Math.round((o.width || 720) / 2) * 2);
    let height = Math.max(2, Math.round((o.height || 1280) / 2) * 2);
    const aspect = height > 0 ? width / height : 9 / 16;
    const ratio =
      Math.abs(aspect - 1) < 0.04
        ? "1:1"
        : Math.abs(aspect - 0.75) < 0.05
          ? "3:4"
          : Math.abs(aspect - 4 / 3) < 0.05
            ? "4:3"
            : width > height
              ? "16:9"
              : "9:16";
    const shortSide = Math.min(width, height);
    const requestedResolution =
      (typeof o.resolution === "string" && o.resolution.trim().toLowerCase()) ||
      (shortSide >= 2160
        ? "4k"
        : shortSide >= 1440
          ? "2k"
          : shortSide >= 1080
            ? "1080p"
            : shortSide === 768
              ? "768p"
              : shortSide <= 480
                ? "480p"
                : "720p");
    const resolution = pickSupportedResolution(requestedResolution, spec);
    const targetShortSide: Record<string, number> = {
      "480p": 480,
      "720p": 720,
      "768p": 768,
      "1080p": 1080,
      "1440p": 1440,
      "2k": 1440,
      "4k": 2160,
    };
    const desiredShort = targetShortSide[resolution];
    if (desiredShort && shortSide > 0 && resolution !== requestedResolution) {
      const scale = desiredShort / shortSide;
      width = Math.max(2, Math.round((width * scale) / 2) * 2);
      height = Math.max(2, Math.round((height * scale) / 2) * 2);
    }

    // Upload any local/data-URI reference images to Randian OSS (/v1/media/upload) first so
    // every channel (Seedance/Doubao, BingHuo/Mega/Eva, Wan, MiniMax, Kling, HappyHorse)
    // receives real public HTTPS reference URLs via unified JSON POST /v1/video/generations.
    // (Multipart POST /v1/videos drops form.File parts in new-api's parseMultipartFormData.)
    const firstFrameUrl = o.firstFrameUrl
      ? await this.ensurePublicMediaUrl(o.firstFrameUrl)
      : undefined;
    const lastFrameUrl = o.lastFrameUrl
      ? await this.ensurePublicMediaUrl(o.lastFrameUrl)
      : undefined;
    const referenceImageUrls: string[] = [];
    for (const ref of o.referenceImageUrls || []) {
      if (!ref) continue;
      const uploaded = await this.ensurePublicMediaUrl(ref);
      if (uploaded) referenceImageUrls.push(uploaded);
    }
    const referenceVideoUrls: string[] = [];
    for (const ref of o.referenceVideoUrls || []) {
      if (!ref) continue;
      const uploaded = await this.ensurePublicMediaUrl(ref);
      if (uploaded) referenceVideoUrls.push(uploaded);
    }
    const referenceAudioUrls: string[] = [];
    for (const ref of o.referenceAudioUrls || []) {
      if (!ref) continue;
      const uploaded = await this.ensurePublicMediaUrl(ref);
      if (uploaded) referenceAudioUrls.push(uploaded);
    }

    if (lastFrameUrl && !firstFrameUrl) {
      throw new Error("指定尾帧时必须同时提供首帧图片");
    }

    const body: Record<string, unknown> = {
      model: o.modelId,
      prompt: o.prompt,
      duration,
      seconds: String(duration),
      ratio,
      aspect_ratio: ratio,
      resolution,
      size: `${width}x${height}`,
      ...(typeof o.audioEnabled === "boolean" && { generate_audio: o.audioEnabled }),
    };

    if (firstFrameUrl && lastFrameUrl) {
      // Dedicated first+last frame interpolation mode: keep start_frame + end_frame strictly clean
      // without mixing reference images/videos/audios (Doubao/TongyiWan/WanOverseas reject mixed mode).
      body.start_frame = [firstFrameUrl];
      body.end_frame = [lastFrameUrl];
    } else if (
      firstFrameUrl &&
      referenceImageUrls.length === 0 &&
      referenceVideoUrls.length === 0 &&
      referenceAudioUrls.length === 0
    ) {
      // Dedicated single-frame i2v: send explicit `start_frame` so Doubao/AIMX/TongyiWan lock
      // frame 0 as `first_frame` instead of treating a role-less `images[0]` as a loose reference.
      body.start_frame = [firstFrameUrl];
    } else {
      if (firstFrameUrl && referenceImageUrls.length > 0) {
        body.images = [firstFrameUrl, ...referenceImageUrls.filter((u) => u !== firstFrameUrl)];
      } else if (firstFrameUrl) {
        body.start_frame = [firstFrameUrl];
      } else if (referenceImageUrls.length > 0) {
        body.images = referenceImageUrls;
      }
      if (referenceVideoUrls.length > 0) body.reference_videos = referenceVideoUrls;
      if (referenceAudioUrls.length > 0) body.reference_audios = referenceAudioUrls;
    }

    const response = await this.request<Job>("/video/generations", {
      method: "POST",
      body,
      timeout: 120000,
    });

    const job = response.data || response;
    const id = job.id || job.task_id;
    if (!id) throw new Error("燃点未返回任务 ID，请核对平台记录后再试");
    return { taskId: "gen:" + id, modelId: o.modelId };
  }

  async getTaskStatus(taskId: string): Promise<TaskStatus> {
    const isArk = taskId.startsWith("ark:");
    const isGen = taskId.startsWith("gen:");
    const id = taskId.replace(/^(gen|ark|video):/, "");
    if (!id || id === "." || id === "..") throw new Error("无效任务 ID");
    const path =
      (isArk
        ? `${ORIGIN}/api/v3/contents/generations/tasks/`
        : isGen
          ? "/video/generations/"
          : "/videos/") + encodeURIComponent(id);
    const response = await this.request<Job>(path);
    const job = response.data || response;
    const state = job.status?.toLowerCase();
    const errorMsg =
      typeof job.error === "string"
        ? job.error
        : job.error?.message;
    if (
      ["failed", "expired", "cancelled", "canceled", "failure"].includes(
        state || "",
      )
    )
      return {
        taskId,
        status: "failed",
        error: errorMsg || "燃点视频生成失败",
      };
    if (["succeeded", "completed", "success", "done"].includes(state || "")) {
      const url =
        job.content?.video_url ||
        job.video_url ||
        job.url ||
        job.result_url ||
        job.metadata?.url ||
        (!isArk
          ? await downloadProviderVideo(
              `${this.config.baseUrl}/videos/${encodeURIComponent(id)}/content`,
              this.getAuthHeaders(),
            )
          : undefined);
      if (!url) throw new Error("燃点任务已完成，但未返回视频地址");
      return {
        taskId,
        status: "completed",
        result: { taskId, modelId: "", videoUrls: [url] },
      };
    }
    const rawProgress = job.progress;
    const parsedProgress =
      typeof rawProgress === "number" && Number.isFinite(rawProgress)
        ? Math.min(99, Math.max(0, Math.round(rawProgress)))
        : typeof rawProgress === "string" && rawProgress.trim()
          ? (() => {
              const n = Number.parseFloat(rawProgress.replace(/%/g, "").trim());
              return Number.isFinite(n) ? Math.min(99, Math.max(0, Math.round(n))) : undefined;
            })()
          : undefined;
    return {
      taskId,
      status: state === "queued" ? "pending" : "processing",
      progress: parsedProgress,
    };
  }
}
