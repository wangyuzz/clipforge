import type { RenderPreset } from "./compose-presets";
import { parseStylePack, STYLE_PACK_FORMAT } from "./style-packs";

export interface ComposeConfig {
  ttsEnabled?: boolean;
  bgm: string;
  subtitlePosition: "none" | "bottom" | "center" | "top";
  aspectRatio: "9:16" | "16:9" | "1:1";
  resolution: "720p" | "1080p";
  /** 渲染质量预设：快速/标准/高清 */
  renderPreset: RenderPreset;
  /** 带货：片尾购买 CTA 贴片 */
  ctaEnabled: boolean;
  ctaText: string;
  /** 带货：左下角商品卡贴片（支持最多 3 张商品图） */
  productCard: boolean;
  /** 商品卡自定义图片列表（最多 3 张本地 /api/files/... 或 /examples/... 路径） */
  productCardImages?: string[];
  /** caption style preset: standard boxed / bold punch / minimal / word-by-word karaoke */
  captionPreset: "standard" | "bold" | "minimal" | "karaoke";
  /** 旁白闪避：旁白一响自动压低 BGM、停顿回升，旁白更清晰 */
  bgmDuck: boolean;
  /** 配乐强度（归一化 0..1，后端会再次做安全限制） */
  bgmVolume: number;
  /** voice grounding: TTS de-broadcast chain + room-tone bed (default on; off = clean studio read) */
  voiceGround: boolean;
}

export type Cut = "auto" | "direct_concat" | "ffmpeg_fade";
type Draft = {
  version?: number;
  scriptId: string;
  settings: Partial<Omit<ComposeConfig, "ttsEnabled">>;
  transitions: Record<number, Exclude<Cut, "auto">>;
  music: { path: string; name: string } | null;
};

const DRAFT_VERSION = 2;
const KEY = "daihuo-jianshou-render-drafts";
function drafts(): Draft[] {
  const value = JSON.parse((window.clipforgeStorage ?? window.localStorage).getItem(KEY) ?? "[]");
  return Array.isArray(value) ? value.filter(row => typeof row?.scriptId === "string") : [];
}

// Only store explicit user edit decisions. Paid narration is a per-render choice.
export function saveRenderDraft(scriptId: string, config: ComposeConfig, transitions: Draft["transitions"], music: Draft["music"]) {
  const settings = { ...config };
  delete settings.ttsEnabled;
  const rows = drafts().filter(row => row.scriptId !== scriptId);
  (window.clipforgeStorage ?? window.localStorage).setItem(KEY,
    JSON.stringify([{ version: DRAFT_VERSION, scriptId, settings, transitions, music }, ...rows.slice(0, 99)]));
}

export function readRenderDraft(projectId: string, scriptId: string): Draft | null {
  const draft = drafts().find(row => row.scriptId === scriptId);
  if (!draft?.settings) return null;
  const c = draft.settings;
  const pack = parseStylePack(JSON.stringify({ format: STYLE_PACK_FORMAT, name: "Draft", compose: { ...c, quality: c.renderPreset } }));
  const { quality, ...style } = pack?.compose ?? {};
  const settings: Draft["settings"] = { ...style };
  if (quality) settings.renderPreset = quality;
  if (c.resolution === "720p" || c.resolution === "1080p") settings.resolution = c.resolution;
  if (c.subtitlePosition === "none" || c.subtitlePosition === "top" || c.subtitlePosition === "center" || c.subtitlePosition === "bottom") settings.subtitlePosition = c.subtitlePosition;
  if (typeof c.voiceGround === "boolean") settings.voiceGround = c.voiceGround;
  if (typeof c.ctaEnabled === "boolean") settings.ctaEnabled = c.ctaEnabled;
  if (Array.isArray(c.productCardImages)) {
    const valid = c.productCardImages
      .filter((item): item is string => typeof item === "string" && (item.startsWith("/api/files/") || item.startsWith("/examples/")))
      .slice(0, 3);
    settings.productCardImages = valid;
  }
  const music = draft.music;
  const transitions: Draft["transitions"] = {};
  const isV2 = draft.version === DRAFT_VERSION;
  for (const [id, mode] of Object.entries(draft.transitions ?? {})) {
    // Legacy v1 drafts auto-persisted "direct_concat" for every untouched shot; drop legacy
    // default hard-cuts so continuity-aware auto transitions can work unless explicitly faded.
    if (mode === "ffmpeg_fade" || (isV2 && mode === "direct_concat")) {
      transitions[Number(id)] = mode;
    }
  }
  return { scriptId, settings, transitions, music: typeof music?.path === "string" && typeof music.name === "string"
    && music.path.startsWith("/api/files/" + projectId + "/bgm.") && /^bgm\.(?:[a-f0-9-]+\.)?(mp3|wav|aac|m4a)$/.test(music.path.split("/").at(-1) ?? "") && music.path.split("/").length === 5 ? music : null };
}
