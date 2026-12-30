export const ORIGIN = "https://airandian.com";
export const BASE = ORIGIN + "/v1";
// RandianTV preset snapshot for accounts without model discovery.
export const models = {
  text: [
    "deepseek-v4.1-flash-1214",
    "deepseek-v4.1-flash-1017",
    "deepseek-v4.1-flash",
    "deepseek-v4-pro",
    "deepseek-v4-flash",
    "gpt-6.3-astra",
    "gpt-6.2-astra",
    "gpt-6.2-sol",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-astra",
    "gpt-6-sol",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-opus-5",
    "claude-sonnet-5",
    "claude-fable-5-1",
    "claude-fable-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
    "claude-opus-4-6",
    "claude-sonnet-4-6",
    "claude-haiku-4-5",
    "kimi-k3.1-pro",
    "kimi-k3.1-pro-highspeed",
    "kimi-k3",
    "glm-5.4",
    "glm-5.3",
    "glm-5.3-flash",
    "glm-5.3-flashx",
    "glm-5.2",
    "qwen4-max",
    "qwen3.8-max",
    "qwen3.8-flash",
    "MiniMax-M4",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "deepseek-v4-pro-0813",
    "deepseek-v4-flash-0731",
    "qwen3.8-max-0902",
    "claude-haiku-4-5-20251001",
  ],
  image: [
    "doubao-seedream-5-5",
    "doubao-seedream-5-0-pro",
    "doubao-seedream-5-0-flash",
    "qwen-image-3.0-pro",
    "qwen-image-3.0",
    "qwen-image-2.0-pro",
    "qwen-image-2.0",
    "MiniMax-H3-Image",
    "MiniMax-H3-Image-Highspeed",
    "gpt-image-2.6-sunburst-t",
    "gpt-image-2.6-flare-t",
  ],
  video: [
    "doubao-seedance-2-5",
    "doubao-seedance-2-5-s",
    "doubao-seedance-2-5-flash",
    "doubao-seedance-2-5-flash-s",
    "doubao-seedance-2-6",
    "doubao-seedance-2-6-s",
    "doubao-seedance-2-6-flash",
    "doubao-seedance-2-0",
    "doubao-seedance-2-0-s",
    "doubao-seedance-2-0-fast",
    "doubao-seedance-2-0-mini",
    "MiniMax-H3",
    "MiniMax-H3-Highspeed",
    "happywan",
    "happywan-prime",
    "wan3.0-video",
    "wan3.0-video-prime",
    "happyhorse-1.1-r2v",
    "kling-4.5-preview",
    "kling-4.0",
    "kling-4.0-flash",
    "magi-2",
    "pixverse-video-v7-y",
    "kimi-k3-video",
  ],
  audio: ["seed-tts-2.0"],
};

export type Catalog = typeof models;

export interface VideoModelSpec {
  resolutions: string[];
  defaultResolution?: string;
  durations: number[];
  defaultDuration?: number;
}

export interface AccountTokenSummary {
  id: number;
  name: string;
  group?: string;
  unlimited_quota?: boolean;
  remain_quota?: number;
}

export type Account = {
  quota?: number;
  name: string;
  tokens: AccountTokenSummary[];
  selected: number;
  catalog: Catalog;
  videoSpecs?: Record<string, VideoModelSpec>;
  fallback: boolean;
};

interface RemoteModelOption {
  value?: string | number;
  label?: string;
}

interface RemoteModel {
  id: string;
  model_type?: string;
  modelType?: string;
  supported_endpoint_types?: string[];
  supportedEndpointTypes?: string[];
  video_capabilities?: {
    resolutions?: unknown[];
    defaultResolution?: unknown;
    default_resolution?: unknown;
    duration?: {
      selection?: unknown;
      values?: unknown[];
      min?: unknown;
      max?: unknown;
      step?: unknown;
      default?: unknown;
    };
  };
  options?: {
    resolution?: Array<string | RemoteModelOption>;
    duration_seconds?: Array<string | number | RemoteModelOption>;
  };
  default_parameters?: {
    resolution?: unknown;
    duration_seconds?: unknown;
  };
  video_pricing?: {
    rates?: Record<string, unknown>;
  };
}

const CANONICAL_RESOLUTION_ORDER = ["480p", "720p", "768p", "1080p", "1440p", "2k", "4k"];

export function normalizeResolutionKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === "2160p" || s === "4k") return "4k";
  if (s === "2k") return "2k";
  if (s === "1440p") return "1440p";
  if (s === "1080p" || s === "1080") return "1080p";
  if (s === "768p" || s === "768") return "768p";
  if (s === "720p" || s === "720") return "720p";
  if (s === "480p" || s === "480") return "480p";
  return null;
}

export function formatResolutionLabel(res: string): string {
  return String(res || "720p").trim().toUpperCase();
}

function sortResolutions(list: string[]): string[] {
  const unique = Array.from(new Set(list));
  return unique.sort((a, b) => {
    const ia = CANONICAL_RESOLUTION_ORDER.indexOf(a);
    const ib = CANONICAL_RESOLUTION_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
}

function expandDurationRange(min: number, max: number, step = 1): number[] {
  const lo = Math.max(1, Math.round(min));
  const hi = Math.min(60, Math.round(max));
  const inc = Number.isFinite(step) && step >= 1 ? Math.round(step) : 1;
  const out: number[] = [];
  for (let s = lo; s <= hi; s += inc) {
    out.push(s);
  }
  if (out.length === 0 && lo <= 60) out.push(lo);
  return out;
}

export function formatDurationSummary(durations: number[]): string {
  if (!durations.length) return "5s";
  const sorted = Array.from(new Set(durations)).sort((a, b) => a - b);
  if (sorted.length === 1) return `${sorted[0]}s`;
  let contiguous = true;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - sorted[i - 1] !== 1) {
      contiguous = false;
      break;
    }
  }
  if (contiguous && sorted.length >= 3) {
    return `${sorted[0]}–${sorted[sorted.length - 1]}s`;
  }
  return sorted.map((d) => `${d}s`).join(" / ");
}

function parseDurationsFromCapability(
  dur?: NonNullable<RemoteModel["video_capabilities"]>["duration"],
  optList?: Array<string | number | RemoteModelOption>,
): { durations: number[]; defaultDuration?: number } {
  const picked: number[] = [];
  if (Array.isArray(dur?.values)) {
    for (const v of dur.values) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 1 && n <= 60) picked.push(Math.round(n));
    }
  }
  if (picked.length === 0 && Array.isArray(optList)) {
    for (const item of optList) {
      const val = typeof item === "object" && item ? item.value : item;
      const n = Number(String(val ?? "").replace(/s$/i, ""));
      if (Number.isFinite(n) && n >= 1 && n <= 60) picked.push(Math.round(n));
    }
  }
  const min = Number(dur?.min);
  const max = Number(dur?.max);
  const step = Number(dur?.step);
  if (picked.length === 0 && Number.isFinite(min) && Number.isFinite(max) && max >= min && max > 0) {
    picked.push(...expandDurationRange(min, max, Number.isFinite(step) && step >= 1 ? step : 1));
  }
  const def = Number(dur?.default);
  return {
    durations: Array.from(new Set(picked)).sort((a, b) => a - b),
    ...(Number.isFinite(def) && def >= 1 && def <= 60 ? { defaultDuration: Math.round(def) } : {}),
  };
}

export function extractVideoSpecs(items: RemoteModel[]): Record<string, VideoModelSpec> {
  const specs: Record<string, VideoModelSpec> = {};
  if (!Array.isArray(items)) return specs;
  for (const item of items) {
    const id = item?.id?.trim();
    if (!id) continue;
    const rawRes: string[] = [];
    if (Array.isArray(item.video_capabilities?.resolutions)) {
      for (const r of item.video_capabilities.resolutions) {
        const k = normalizeResolutionKey(r);
        if (k) rawRes.push(k);
      }
    }
    if (rawRes.length === 0 && Array.isArray(item.options?.resolution)) {
      for (const r of item.options.resolution) {
        const val = typeof r === "object" && r ? r.value : r;
        const k = normalizeResolutionKey(val);
        if (k) rawRes.push(k);
      }
    }
    if (rawRes.length === 0 && item.video_pricing?.rates && typeof item.video_pricing.rates === "object") {
      for (const key of Object.keys(item.video_pricing.rates)) {
        const k = normalizeResolutionKey(key);
        if (k) rawRes.push(k);
      }
    }
    const { durations, defaultDuration } = parseDurationsFromCapability(
      item.video_capabilities?.duration,
      item.options?.duration_seconds,
    );
    if (rawRes.length === 0 && durations.length === 0) continue;
    const resolutions = sortResolutions(rawRes);
    const fallback = inferFallbackVideoSpec(id);
    const resolvedRes = resolutions.length > 0 ? resolutions : fallback.resolutions;
    const rawDefRes =
      normalizeResolutionKey(item.video_capabilities?.defaultResolution) ??
      normalizeResolutionKey(item.video_capabilities?.default_resolution) ??
      normalizeResolutionKey(item.default_parameters?.resolution);
    const defaultResolution =
      rawDefRes && resolvedRes.includes(rawDefRes)
        ? rawDefRes
        : resolvedRes.includes("720p")
          ? "720p"
          : resolvedRes[0];
    specs[id] = {
      resolutions: resolvedRes,
      defaultResolution,
      durations: durations.length > 0 ? durations : fallback.durations,
      defaultDuration: defaultDuration ?? fallback.defaultDuration,
    };
  }
  return specs;
}

export function inferFallbackVideoSpec(modelId: string): VideoModelSpec {
  const id = modelId.trim().toLowerCase();
  if (/seedance-2[.-]0-(?:mini|fast)(?:-|$|\/)/.test(id)) {
    return {
      resolutions: ["480p", "720p"],
      defaultResolution: "720p",
      durations: expandDurationRange(4, 15),
      defaultDuration: 5,
    };
  }
  if (/seedance-2[.-]0(?:-|$|\/)/.test(id)) {
    return {
      resolutions: ["480p", "720p", "1080p", "4k"],
      defaultResolution: "720p",
      durations: expandDurationRange(4, 15),
      defaultDuration: 5,
    };
  }
  if (/seedance-2[.-][56].*-flash(?:-|$|\/)/.test(id)) {
    return {
      resolutions: ["480p", "720p"],
      defaultResolution: "720p",
      durations: expandDurationRange(4, 30),
      defaultDuration: 5,
    };
  }
  if (/seedance-2[.-][56]/.test(id) || /seedance/.test(id)) {
    return {
      resolutions: ["480p", "720p", "1080p", "4k"],
      defaultResolution: "720p",
      durations: expandDurationRange(4, 30),
      defaultDuration: 5,
    };
  }
  if (/minimax-h\d+/.test(id) && !/image/.test(id)) {
    if (/turbo|fast|highspeed/.test(id)) {
      return {
        resolutions: ["480p", "768p"],
        defaultResolution: "768p",
        durations: expandDurationRange(4, 15),
        defaultDuration: 6,
      };
    }
    return {
      resolutions: ["768p", "2k"],
      defaultResolution: "768p",
      durations: expandDurationRange(4, 15),
      defaultDuration: 6,
    };
  }
  if (/happywan/.test(id)) {
    return {
      resolutions: ["480p", "720p", "1080p"],
      defaultResolution: "720p",
      durations: expandDurationRange(2, 45),
      defaultDuration: 5,
    };
  }
  if (/wan\d/.test(id)) {
    return {
      resolutions: ["480p", "720p", "1080p"],
      defaultResolution: "720p",
      durations: expandDurationRange(5, 15),
      defaultDuration: 5,
    };
  }
  if (/magi-/.test(id)) {
    return {
      resolutions: ["1080p"],
      defaultResolution: "1080p",
      durations: expandDurationRange(4, 30),
      defaultDuration: 5,
    };
  }
  if (/^kling-4\.0-flash(?:[-_]|$)/.test(id)) {
    return {
      resolutions: ["720p"],
      defaultResolution: "720p",
      durations: expandDurationRange(5, 10),
      defaultDuration: 5,
    };
  }
  if (/^kling-4\.5-preview(?:[-_]|$)/.test(id)) {
    return {
      resolutions: ["480p", "1080p"],
      defaultResolution: "1080p",
      durations: expandDurationRange(5, 10),
      defaultDuration: 5,
    };
  }
  if (/kling|happyhorse|pixverse|kimi-.*video/.test(id)) {
    return {
      resolutions: ["720p", "1080p"],
      defaultResolution: "720p",
      durations: expandDurationRange(5, 10),
      defaultDuration: 5,
    };
  }
  return {
    resolutions: ["480p", "720p", "1080p"],
    defaultResolution: "720p",
    durations: expandDurationRange(5, 15),
    defaultDuration: 5,
  };
}

export function getVideoModelSpec(
  modelId: string,
  specs?: Record<string, VideoModelSpec>,
): VideoModelSpec {
  const id = modelId.trim();
  if (id && specs?.[id]?.resolutions?.length) {
    const live = specs[id];
    const fallback = inferFallbackVideoSpec(id);
    return {
      resolutions: live.resolutions,
      defaultResolution: live.defaultResolution ?? live.resolutions[0],
      durations: live.durations?.length ? live.durations : fallback.durations,
      defaultDuration: live.defaultDuration ?? fallback.defaultDuration,
    };
  }
  return inferFallbackVideoSpec(id);
}

export function pickSupportedResolution(current: string, spec: VideoModelSpec): string {
  const norm = normalizeResolutionKey(current) ?? current.toLowerCase();
  if (spec.resolutions.includes(norm)) return norm;
  if (spec.defaultResolution && spec.resolutions.includes(spec.defaultResolution)) {
    return spec.defaultResolution;
  }
  return spec.resolutions[0] ?? "720p";
}

export function pickSupportedDuration(current: number, spec: VideoModelSpec): number {
  const list = spec.durations;
  if (!list.length) return current;
  if (list.includes(current)) return current;
  let best = list[0];
  let bestDist = Math.abs(best - current);
  for (const d of list) {
    const dist = Math.abs(d - current);
    if (dist < bestDist) {
      best = d;
      bestDist = dist;
    }
  }
  return best;
}

export function catalogFor(items: RemoteModel[]): Catalog {
  const catalog: Catalog = { text: [], video: [], image: [], audio: [] };
  const seen = new Set<string>();
  for (const item of items) {
    const id = item.id?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const type = (item.model_type || item.modelType || "").toLowerCase();
    const endpoints = (
      item.supported_endpoint_types ??
      item.supportedEndpointTypes ??
      []
    ).map((s) => s.toLowerCase());
    const kinds = Object.keys(models) as (keyof Catalog)[];
    const known =
      kinds.find((k) => models[k].includes(id)) ??
      kinds.find((k) => k === type);
    if (known) {
      catalog[known].push(id);
      continue;
    }
    if (
      endpoints.length &&
      endpoints.every((ep) =>
        /embedding|rerank|transcription|moderation/.test(ep),
      )
    )
      continue;
    if (!id || /embedding|moderation|rerank|whisper|transcri/i.test(id))
      continue;
    const kind = endpoints.some((ep) => /^audio[.-]speech$/.test(ep))
      ? "audio"
      : endpoints.some((ep) => /^(openai-)?videos?$/.test(ep))
        ? "video"
        : endpoints.some((ep) =>
              /^(image-generation|images|images.generations)$/.test(ep),
            )
          ? "image"
          : /tts|speech/i.test(id)
            ? "audio"
            : /image|seedream|flux|dall-e|banana|imagen/i.test(id)
              ? "image"
              : /seedance|video|happywan|happyhorse|kling|magi-|pixverse|MiniMax-H\d|sora|veo|^wan\d/i.test(
                    id,
                  )
                ? "video"
                : "text";
    catalog[kind].push(id);
  }
  return catalog;
}

/** RandianTV and airandian use 500,000 quota units per yuan. */
export function formatQuotaYuan(quota?: number) {
  return typeof quota === "number" && Number.isFinite(quota)
    ? "¥" + (quota / 500_000).toFixed(2)
    : undefined;
}
