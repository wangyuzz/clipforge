import { createPersistentStorage } from "./persistent-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { DEFAULT_TTS_PROVIDER, type TTSProvider } from "@/lib/tts-presets";
import {
  DEFAULT_IMAGE_PARAMS,
  DEFAULT_VIDEO_PARAMS,
  type CustomModel,
  type ImageGenParams,
  type VideoGenParams,
} from "@/lib/gen-params";
import { ATLAS_LLM_BASE_URL } from "@/lib/atlas-onekey";
import { BASE, type Account } from "@/lib/randian";
import type { MotionIntensity, MotionRealismTier } from "@/lib/motion-prompt";
import {
  isProductionProfileId,
  productionProfilePatch,
  type ProductionProfileId,
} from "@/lib/production-profiles";

// AI Provider 配置
export interface ProviderSetting {
  enabled: boolean;
  apiKey: string;
  baseUrl?: string;
}

/**
 * Check whether a configured AI provider has the minimum credentials needed to run.
 * Local zero-API-cost providers (`local-video`) require an explicit `baseUrl` instead of an API key.
 */
export function isProviderReady(
  name: string,
  setting?: { enabled?: boolean; apiKey?: string; baseUrl?: string },
): boolean {
  if (!setting?.enabled) return false;
  if (name === "local-video") return Boolean(setting.baseUrl?.trim());
  return Boolean(setting.apiKey?.trim());
}

// LLM 配置
export interface LLMSetting {
  provider: string; // 自定义名称
  baseUrl: string;
  apiKey: string;
  model: string;
  visionModel?: string; // 视觉分析模型
}

// TTS 配音配置（多平台：OpenAI 兼容 / Atlas / MiniMax / fal.ai）
export interface TTSSetting {
  enabled: boolean;
  /** 平台，缺省 "openai"（旧配置无此字段时按 openai 处理） */
  provider?: TTSProvider;
  baseUrl: string;
  apiKey: string;
  model: string;
  voice: string;
  speed?: number;
  /** MiniMax 国内端点的 GroupId（可选） */
  groupId?: string;
  /** Restore the previous endpoint when returning from local narration. Credentials stay in their original fields. */
  beforeKitten?: Pick<TTSSetting, "provider" | "baseUrl" | "model" | "voice">;
}

export interface SettingsState {
  // AI 平台配置
  providers: Record<string, ProviderSetting>;
  // LLM 配置
  llm: LLMSetting;
  // TTS 配音配置
  tts: TTSSetting;
  // 默认生图模型
  defaultImageModel: string;
  // 默认生视频模型
  defaultVideoModel: string;
  // 默认分辨率
  defaultResolution: "720p" | "1080p";
  /** Refuse a single paid generation whose estimate exceeds this many yuan (0 = no cap) */
  spendCapCny: number;
  // 默认画面比例
  defaultAspectRatio: "9:16" | "16:9" | "1:1";
  // 用户自定义模型（挂在已有平台上的任意 model id）
  customModels: CustomModel[];
  // 图片生成全局默认参数
  imageParams: ImageGenParams;
  // 视频生成全局默认参数
  videoParams: VideoGenParams;
  // i2v 运镜强度档位（轻/中/强，作用于 motion prompt 的运镜幅度措辞）
  motionIntensity: MotionIntensity;
  // i2v 物理真实感层档位（auto=全层默认 / constraints=仅品类约束 / off=关闭）
  motionRealism: MotionRealismTier;
  // i2v 接缝模式（pin=下一镜关键帧钉尾帧[默认] / tail=用上一镜真实尾帧当首帧续拍 / off=不链）
  chainMode: "pin" | "tail" | "off";
  // 全局画面风格 Look（look-presets.ts 预设 id，"none"=不加；同时注入生图 prompt 与 i2v 光线锚点）
  visualLook: string;
  // UI complexity mode: "simple" keeps only the happy path (beginner default),
  // "pro" reveals the director panel, per-shot camera tools, template workshop etc.
  theme: "dark" | "light";
  uiMode: "simple" | "pro";
  // 面向创作目标的当前生产方案（原子更新下方 provider-agnostic 参数）
  activeProductionProfile: ProductionProfileId;
  // 界面语言（首次按系统语言自动判定，可手动切换）
  locale: Locale;
  // 语言来源：auto=跟随系统语言自动判定，user=用户手动选过（不再自动覆盖）
  localeSource: "auto" | "user";

  // Actions
  setLocale: (locale: Locale) => void;
  // 自动判定结果应用（仅在 localeSource==="auto" 时由初始化器调用，不改变 source）
  applyAutoLocale: (locale: Locale) => void;
  setLLM: (llm: LLMSetting) => void;
  setTTS: (tts: TTSSetting) => void;
  setDefaultImageModel: (model: string) => void;
  setDefaultVideoModel: (model: string) => void;
  setDefaultResolution: (resolution: "720p" | "1080p") => void;
  setSpendCapCny: (yuan: number) => void;
  setDefaultAspectRatio: (ratio: "9:16" | "16:9" | "1:1") => void;
  setImageParams: (params: ImageGenParams) => void;
  setVideoParams: (params: VideoGenParams) => void;
  setMotionIntensity: (intensity: MotionIntensity) => void;
  setMotionRealism: (tier: MotionRealismTier) => void;
  setChainMode: (mode: "pin" | "tail" | "off") => void;
  setVisualLook: (look: string) => void;
  setTheme: (theme: "dark" | "light") => void;
  setUiMode: (mode: "simple" | "pro") => void;
  applyProductionProfile: (profile: ProductionProfileId) => void;
  account: Account | null;
  setAccount: (account: Account | null) => void;
}

/** Pollinations 的新端点（旧的 text.pollinations.ai 免 Key 接口已停用） */
const POLLINATIONS_BASE_URL = "https://gen.pollinations.ai/v1";

/**
 * 持久化设置的版本迁移（纯函数，可单测）。
 *
 * v1：清洗历史版本预设写入的失效模型名（旧预设填过不存在的模型 ID，"测试连接"只验 Key
 * 不验模型名所以一直显示正常，直到生成脚本才报 Model Not Exist——issue #12 用户即此场景）。
 * 只在 baseUrl 匹配对应官方端点时改写，避免误伤自建代理上的同名自定义模型。
 *
 * v2：Pollinations 免 Key 免费文本接口（text.pollinations.ai/openai）已停用，实测只返回
 * 402/502（issue #19：用户装完选 Pollinations，一生成就报 402 Payment Required，Mac/Win 都一样）。
 * 把地址迁到官方新端点 gen.pollinations.ai/v1，并清掉老预设写入的占位 Key "pollinations"——
 * 新端点必须用注册领取的真 Key，留着占位值只会把 401 伪装成"已配置"。清空后设置页会明确提示填 Key。
 *
 * v3：Ollama 预设的 localhost 改成 127.0.0.1。Windows 上 localhost 会先解析到 ::1，而 Ollama 默认
 * 只监听 127.0.0.1，用户会看到一个无从排查的"连不上"（issue #19 追问）。同端口同机，改写无副作用。
 */
export function migrateSettings(state: SettingsState): SettingsState {
  const llm = state?.llm;
  if (llm?.baseUrl) {
    const fixes: Array<{ hostRe: RegExp; from: string; to: string }> = [
      {
        hostRe: /api\.deepseek\.com/i,
        from: "deepseek-v3.2",
        to: "deepseek-v4-flash",
      },
      {
        hostRe: /volces\.com/i,
        from: "doubao-seed-2.0-pro",
        to: "doubao-seed-2-0-pro-260215",
      },
      // Atlas one-key's old default: v3.2's thinking mode leaks reasoning text into JSON output
      // and breaks script generation (2026-08 field test) — move to the clean-JSON V4 flagship.
      // Only the exact old default is migrated; a model the user picked themselves stays put.
      {
        hostRe: /api\.atlascloud\.ai/i,
        from: "deepseek-ai/deepseek-v3.2",
        to: "deepseek-ai/deepseek-v4-pro",
      },
    ];
    for (const f of fixes) {
      if (!f.hostRe.test(llm.baseUrl)) continue;
      if (llm.model === f.from) llm.model = f.to;
      if (llm.visionModel === f.from) llm.visionModel = f.to;
    }

    // Atlas one-key used to write the media base into the LLM slot, so every script generation
    // 404'd on a model that does exist (issue #24). Move those installs onto the chat gateway.
    if (/^https?:\/\/api\.atlascloud\.ai\/api\/v1\/?$/i.test(llm.baseUrl)) {
      llm.baseUrl = ATLAS_LLM_BASE_URL;
    }

    if (/text\.pollinations\.ai/i.test(llm.baseUrl)) {
      llm.baseUrl = POLLINATIONS_BASE_URL;
      if (llm.apiKey === "pollinations") llm.apiKey = "";
    }

    llm.baseUrl = llm.baseUrl.replace(
      /^(https?:\/\/)localhost(:11434\b)/i,
      "$1127.0.0.1$2",
    );
  }
  if (!isProductionProfileId(state?.activeProductionProfile)) {
    state.activeProductionProfile = "balanced";
  }
  if (state?.providers && !state.providers["local-video"]) {
    state.providers["local-video"] = {
      enabled: false,
      apiKey: "",
      baseUrl: "",
    };
  }
  return state;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      // Compatibility marker for legacy readiness checks. The API key stays on the server.
      account: null,
      setAccount: (account) =>
        set((state) => {
          const apiKey = account?.selected ? "session-" + account.selected : "";
          const catalog = account?.selected ? account.catalog : null;
          const pick = (list: string[] = [], value = "") =>
            list.includes(value) ? value : list[0] || "";
          return {
            account,
            providers: {
              randian: { enabled: Boolean(apiKey), apiKey, baseUrl: BASE },
            },
            llm: {
              provider: "燃点 AI",
              baseUrl: BASE,
              apiKey,
              model: pick(catalog?.text, state.llm.model),
              visionModel: pick(
                catalog?.text,
                state.llm.visionModel ||
                  catalog?.text.find((id) =>
                    /gpt|claude|vision|glm-.*v/i.test(id),
                  ),
              ),
            },
            tts: {
              ...state.tts,
              provider: "openai",
              apiKey,
              baseUrl: BASE,
              model: pick(catalog?.audio, state.tts.model),
              voice: state.tts.voice || "zh_female_vv_uranus_bigtts",
            },
            defaultImageModel: pick(catalog?.image, state.defaultImageModel),
            defaultVideoModel: pick(catalog?.video, state.defaultVideoModel),
            customModels: [],
          };
        }),
      providers: {},
      llm: {
        provider: "",
        baseUrl: "",
        apiKey: "",
        model: "",
        visionModel: "",
      },
      tts: {
        enabled: false,
        provider: DEFAULT_TTS_PROVIDER,
        baseUrl: "",
        apiKey: "",
        model: "",
        voice: "",
        speed: 1,
      },
      defaultImageModel: "",
      defaultVideoModel: "",
      defaultResolution: "720p",
      // Single-run spend cap (0 = disabled by default so Randian users are not blocked by unknown local yuan pricing)
      spendCapCny: 0,
      defaultAspectRatio: "9:16",
      customModels: [],
      imageParams: DEFAULT_IMAGE_PARAMS,
      videoParams: DEFAULT_VIDEO_PARAMS,
      motionIntensity: "normal",
      motionRealism: "auto",
      chainMode: "pin",
      visualLook: "none",
      theme: "light",
      uiMode: "simple",
      activeProductionProfile: "balanced",
      locale: DEFAULT_LOCALE,
      localeSource: "auto",

      // 用户手动切换：记为 user，之后不再被自动判定覆盖
      setLocale: (locale) => set({ locale, localeSource: "user" }),
      // 自动判定应用：保持 source=auto，跟随系统语言
      applyAutoLocale: (locale) => set({ locale }),
      setLLM: (llm) => set({ llm }),
      setTTS: (tts) => set({ tts }),
      setDefaultImageModel: (model) => set({ defaultImageModel: model }),
      setDefaultVideoModel: (model) => set({ defaultVideoModel: model }),
      setDefaultResolution: (resolution) =>
        set({ defaultResolution: resolution }),
      setSpendCapCny: (yuan) =>
        set({ spendCapCny: Number.isFinite(yuan) && yuan >= 0 ? Math.round(yuan * 100) / 100 : 0 }),
      setDefaultAspectRatio: (ratio) => set({ defaultAspectRatio: ratio }),
      setImageParams: (params) => set({ imageParams: params }),
      setVideoParams: (params) => set({ videoParams: params }),
      setMotionIntensity: (intensity) => set({ motionIntensity: intensity }),
      setMotionRealism: (tier) => set({ motionRealism: tier }),
      setChainMode: (mode) => set({ chainMode: mode }),
      setVisualLook: (look) => set({ visualLook: look }),
      setTheme: (theme) => set({ theme }),
      setUiMode: (mode) => set({ uiMode: mode }),
      applyProductionProfile: (profile) =>
        set((state) => productionProfilePatch(profile, state)),
    }),
    {
      storage: createPersistentStorage<SettingsState>(),
      name: "daihuo-jianshou-settings",
      // v1：清洗历史版本预设写入的失效模型名（旧预设填过不存在的模型 ID，"测试连接"只验 Key
      // 不验模型名所以一直显示正常，直到生成脚本才报 Model Not Exist——issue #12 用户即此场景）。
      // 只在 baseUrl 匹配对应官方端点时改写，避免误伤自建代理上的同名自定义模型。
      // v2：把已停用的 Pollinations 免 Key 地址迁到新端点（见 migrateSettings 注释）。
      // v3：Ollama 的 localhost:11434 改写成 127.0.0.1:11434（Windows 上 ::1 连不通）。
      // v4：补充面向创作目标的生产方案；旧设置迁移到兼顾质量与成本的 balanced。
      // v5：Atlas 一键接入曾把「素材网关」/api/v1 写进 LLM 地址，导致写脚本必 404（issue #24），
      // 迁到 OpenAI 兼容的聊天网关 /v1。
      version: 9,
      merge: (saved, current) => {
        const state = { ...current, ...(saved as Partial<SettingsState>) };
        const trusted = state.llm?.baseUrl === BASE;
        return {
          ...state,
          account: null,
          providers: {},
          customModels: [],
          llm: {
            ...current.llm,
            baseUrl: BASE,
            model: trusted ? state.llm.model : "",
            visionModel: trusted ? state.llm.visionModel : "",
          },
          tts:
            state.tts?.baseUrl === BASE
              ? {
                  ...current.tts,
                  enabled: state.tts.enabled,
                  voice: state.tts.voice,
                  model: state.tts.model,
                  speed: state.tts.speed,
                  baseUrl: BASE,
                }
              : current.tts,
          defaultImageModel: trusted ? state.defaultImageModel : "",
          defaultVideoModel: trusted ? state.defaultVideoModel : "",
        };
      },
      partialize: (state) => ({
        ...state,
        account: null,
        providers: {},
        llm: { ...state.llm, apiKey: "" },
        tts: { ...state.tts, apiKey: "" },
      }),
      migrate: (persisted, version) => {
        const prev = persisted as SettingsState & { spendCapUsd?: number };
        // v8 defaulted spendCapCny to 5, which blocked every Randian film run without a local price table.
        if (version === 8) {
          return { ...prev, spendCapCny: prev.spendCapCny === 5 ? 0 : prev.spendCapCny };
        }
        // v7 saved dark even when the user never picked a theme. Switch once.
        if (version === 7) {
          return { ...prev, theme: "light" as const, spendCapCny: prev.spendCapCny === 5 ? 0 : prev.spendCapCny };
        }
        const previous = migrateSettings(persisted as SettingsState) as SettingsState & { spendCapUsd?: number };
        previous.spendCapCny = 0;
        previous.theme = "light";
        delete previous.spendCapUsd;
        return previous;
      },
    },
  ),
);

/** Explicit opt-in only. Never fall back to third-party speech services. */
export function narrationSettings() {
  const { tts } = useSettingsStore.getState();
  return tts.enabled && tts.apiKey && tts.model && tts.voice
    ? { ttsConfig: tts }
    : {};
}
