import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BASE, type Account } from "@/lib/randian";
import { COOKIE, authorize, remember } from "@/lib/randian-session";
import {
  BUILTIN_INSPIRATION_TEMPLATES,
  compileTemplatePrompt,
  isR2VCapableModel,
} from "@/lib/inspiration-templates";
import { useSettingsStore } from "@/lib/stores/settings-store";

function makeAccount(selected: 1 | 2): Account {
  return {
    name: "测试账号",
    quota: 5_000_000,
    selected,
    fallback: false,
    tokens: [
      { id: 1, name: "日常" },
      { id: 2, name: "视频" },
    ],
    catalog:
      selected === 1
        ? { text: ["glm-5.3"], image: [], video: [], audio: [] }
        : {
            text: ["deepseek-v4-flash", "glm-5.3"],
            image: ["qwen-image-3.0"],
            video: ["doubao-seedance-2-5", "kling-4.0", "magi-2"],
            audio: ["seed-tts-2.0"],
          },
  };
}

function requestWithSession(cookieId: string) {
  return new NextRequest("http://127.0.0.1:3000/api/ai/video", {
    method: "POST",
    headers: {
      cookie: `${COOKIE}=${cookieId}`,
      origin: "http://127.0.0.1:3000",
      host: "127.0.0.1:3000",
    },
  });
}

describe("Randian token & model selection contract", () => {
  const memoryStorage = new Map<string, string>();
  const originalWindowStorage =
    typeof window !== "undefined" ? (window as Window & { clipforgeStorage?: unknown }).clipforgeStorage : undefined;

  beforeEach(() => {
    memoryStorage.clear();
    if (typeof window !== "undefined") {
      (window as Window & { clipforgeStorage?: unknown }).clipforgeStorage = {
        getItem: (key: string) => memoryStorage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          memoryStorage.set(key, value);
        },
        removeItem: (key: string) => {
          memoryStorage.delete(key);
        },
      };
    }
  });

  afterEach(() => {
    if (typeof window !== "undefined") {
      (window as Window & { clipforgeStorage?: unknown }).clipforgeStorage = originalWindowStorage;
    }
  });

  it("updates available models per token and preserves user-chosen video model IDs", () => {
    const store = useSettingsStore.getState();

    // Token #1: text-only token has no image/video/audio models
    store.setAccount(makeAccount(1));
    let state = useSettingsStore.getState();
    expect(state.providers.randian).toEqual({
      enabled: true,
      apiKey: "session-1",
      baseUrl: BASE,
    });
    expect(state.llm.model).toBe("glm-5.3");
    expect(state.defaultImageModel).toBe("");
    expect(state.defaultVideoModel).toBe("");
    expect(state.tts.model).toBe("");

    // Switch to Token #2: keeps glm-5.3, populates media models, filters R2V video models
    store.setAccount(makeAccount(2));
    state = useSettingsStore.getState();
    expect(state.providers.randian.apiKey).toBe("session-2");
    expect(state.llm.model).toBe("glm-5.3");
    expect(state.defaultImageModel).toBe("qwen-image-3.0");
    expect(state.tts.model).toBe("seed-tts-2.0");

    const r2vOptions = state.account!.catalog.video.filter(isR2VCapableModel);
    expect(r2vOptions).toEqual(["doubao-seedance-2-5", "kling-4.0"]);

    // Selecting kling-4.0 explicitly must remain selected after an account refresh
    state.setDefaultVideoModel("kling-4.0");
    useSettingsStore.getState().setAccount(makeAccount(2));
    expect(useSettingsStore.getState().defaultVideoModel).toBe("kling-4.0");

    // Clean up store state
    useSettingsStore.getState().setAccount(null);
  });

  it("authorizes exact user-selected video model and rejects stale token or unlisted model", () => {
    const cookieId = remember({
      account: makeAccount(2),
      access: "access-token",
      refresh: "",
      sid: "sid-1",
      key: "sk-live-secret-token-2",
      expires: Date.now() + 60_000,
      tokenExpires: Infinity,
    });

    const validPayload: Record<string, unknown> = {
      provider: "randian",
      model: "kling-4.0",
      apiKey: "session-2",
      baseUrl: BASE,
      options: { width: 480, height: 853, duration: 15 },
    };
    const denied = authorize(requestWithSession(cookieId), validPayload, "video");
    expect(denied).toBeUndefined();
    expect(validPayload.model).toBe("kling-4.0");
    expect(validPayload.apiKey).toBe("sk-live-secret-token-2");
    expect(validPayload.baseUrl).toBe(BASE);

    const staleTokenPayload: Record<string, unknown> = {
      provider: "randian",
      model: "kling-4.0",
      apiKey: "session-1",
      baseUrl: BASE,
    };
    expect(authorize(requestWithSession(cookieId), staleTokenPayload, "video")?.status).toBe(400);

    const unlistedModelPayload: Record<string, unknown> = {
      provider: "randian",
      model: "doubao-seedance-2-6",
      apiKey: "session-2",
      baseUrl: BASE,
    };
    expect(authorize(requestWithSession(cookieId), unlistedModelPayload, "video")?.status).toBe(400);

    const spoofedOptionPayload: Record<string, unknown> = {
      provider: "randian",
      model: "kling-4.0",
      apiKey: "session-2",
      baseUrl: BASE,
      options: { modelId: "doubao-seedance-2-6" },
    };
    expect(authorize(requestWithSession(cookieId), spoofedOptionPayload, "video")?.status).toBe(400);
  });

  it("omits referenceVideoUrls for non-Seedance models even when a remote video URL exists", () => {
    const tpl = BUILTIN_INSPIRATION_TEMPLATES.find((t) => t.id === "remix-super-absorbent")!;
    const activeModel = "kling-4.0";
    const remoteRefVideo = "https://cdn.example.com/sample.mp4";
    const canAttachRefVideo = /^doubao-seedance/i.test(activeModel) && /^https?:\/\//i.test(remoteRefVideo);

    const compiled = compileTemplatePrompt(
      tpl,
      { product: "/api/files/p1/pad.png" },
      { referenceVideoUrl: remoteRefVideo, includeReferenceVideo: canAttachRefVideo },
    );

    expect(canAttachRefVideo).toBe(false);
    expect(compiled.referenceVideoUrls).toEqual([]);
    expect(compiled.referenceImageUrls).toEqual(["/api/files/p1/pad.png"]);
  });
});
