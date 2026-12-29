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
  error?: { message?: string };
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
  async submitVideoTask(o: VideoOptions) {
    const isSeedance = /^doubao-seedance/i.test(o.modelId);
    // Ark v3 JSON rejects data: base64 URIs ("base64-encoded media is not supported").
    // Route local base64 reference images through multipart POST /v1/videos instead.
    const hasDataUriMedia = [
      o.firstFrameUrl,
      o.lastFrameUrl,
      ...(o.referenceImageUrls || []),
    ].some((u) => typeof u === "string" && /^data:/i.test(u));
    // Reference-video replication (Seedance) is only supported on Ark v3 JSON;
    // route through Ark whenever referenceVideoUrls are present, or when no data: URI media exists.
    const ark = isSeedance && (Boolean(o.referenceVideoUrls?.length) || !hasDataUriMedia);
    const spec = getVideoModelSpec(o.modelId);
    const rawDuration = Math.round(o.duration || spec.defaultDuration || 6);
    const minSpecDur = spec.durations.length ? Math.min(...spec.durations) : 4;
    const maxSpecDur = spec.durations.length ? Math.max(...spec.durations) : 15;
    // Seedance accepts any integer in [min, max] (e.g. 4..15s); other models require discrete enum values.
    const duration = isSeedance
      ? Math.min(maxSpecDur, Math.max(minSpecDur, rawDuration))
      : pickSupportedDuration(rawDuration, spec);
    let width = Math.max(2, Math.round((o.width || 720) / 2) * 2);
    let height = Math.max(2, Math.round((o.height || 1280) / 2) * 2);
    const ratio = width === height ? "1:1" : width > height ? "16:9" : "9:16";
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
    let response: Job;
    if (ark) {
      const content: object[] = [{ type: "text", text: o.prompt }];
      const add = (type: string, url: string, role: string) =>
        content.push({ type, [type]: { url }, role });
      if (o.firstFrameUrl) add("image_url", o.firstFrameUrl, "first_frame");
      if (o.lastFrameUrl) add("image_url", o.lastFrameUrl, "last_frame");
      for (const url of o.referenceImageUrls || [])
        add("image_url", url, "reference_image");
      for (const url of o.referenceVideoUrls || [])
        add("video_url", url, "reference_video");
      for (const url of o.referenceAudioUrls || [])
        add("audio_url", url, "reference_audio");
      response = await this.request<Job>(
        `${ORIGIN}/api/v3/contents/generations/tasks`,
        {
          method: "POST",
          body: {
            model: o.modelId,
            content,
            duration,
            ratio,
            resolution,
            ...(typeof o.audioEnabled === "boolean" && { generate_audio: o.audioEnabled }),
          },
          timeout: 120000,
        },
      );
    } else {
      if (
        (!isSeedance && o.lastFrameUrl) ||
        o.referenceAudioUrls?.length ||
        o.referenceVideoUrls?.length
      )
        throw new Error("当前燃点模型不支持尾帧、音频或视频参考");
      const form = new FormData();
      for (const [key, value] of Object.entries({
        model: o.modelId,
        prompt: o.prompt,
        seconds: String(duration),
        size: width + "x" + height,
        ratio,
        aspect_ratio: ratio,
        resolution,
        resolution_name: resolution,
        preset: "normal",
        ...(typeof o.audioEnabled === "boolean" && { generate_audio: String(o.audioEnabled) }),
      }))
        form.set(key, value);
      for (const ref of [o.firstFrameUrl, ...(o.referenceImageUrls || [])]) {
        if (!ref) continue;
        const { blob, filename } = await this.fetchReferenceImage(ref);
        form.append("input_reference[]", blob, filename);
      }
      response = await this.postMultipart<Job>("/videos", form);
    }
    const job = response.data || response;
    const id = job.id || job.task_id;
    if (!id) throw new Error("燃点未返回任务 ID，请核对平台记录后再试");
    return { taskId: (ark ? "ark:" : "video:") + id, modelId: o.modelId };
  }
  async getTaskStatus(taskId: string): Promise<TaskStatus> {
    const ark = taskId.startsWith("ark:");
    const id = taskId.replace(/^(ark|video):/, "");
    if (!id || id === "." || id === "..") throw new Error("无效任务 ID");
    const path =
      (ark ? `${ORIGIN}/api/v3/contents/generations/tasks/` : "/videos/") +
      encodeURIComponent(id);
    const response = await this.request<Job>(path);
    const job = response.data || response;
    const state = job.status?.toLowerCase();
    if (
      ["failed", "expired", "cancelled", "canceled", "failure"].includes(
        state || "",
      )
    )
      return {
        taskId,
        status: "failed",
        error: job.error?.message || "燃点视频生成失败",
      };
    if (["succeeded", "completed", "success", "done"].includes(state || "")) {
      const url =
        job.content?.video_url ||
        job.video_url ||
        job.url ||
        job.result_url ||
        job.metadata?.url ||
        (!ark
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
