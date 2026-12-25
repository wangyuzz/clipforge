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
export type Account = {
  quota?: number;
  name: string;
  tokens: { id: number; name: string }[];
  selected: number;
  catalog: Catalog;
  fallback: boolean;
};
interface RemoteModel {
  id: string;
  model_type?: string;
  modelType?: string;
  supported_endpoint_types?: string[];
  supportedEndpointTypes?: string[];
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
