import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readRenderDraft, saveRenderDraft, type ComposeConfig } from "@/lib/render-draft";

const settings: ComposeConfig = {
  ttsEnabled: true, bgm: "none", subtitlePosition: "center", resolution: "720p",
  aspectRatio: "16:9", renderPreset: "hd", ctaEnabled: false, ctaText: "",
  captionPreset: "bold", bgmDuck: false, bgmVolume: 0.17, voiceGround: true, productCard: false,
};
let data: string | null;
beforeEach(() => {
  data = null;
  vi.stubGlobal("window", { clipforgeStorage: {
    getItem: () => data,
    setItem: (_key: string, value: string) => { data = value; },
  } });
});
afterEach(() => { vi.unstubAllGlobals(); });

it("按脚本保存合成决定，单次配音授权不写入草稿", () => {
  const music = { path: "/api/files/one/bgm.mp3", name: "demo.mp3" };
  saveRenderDraft("v1", settings, { 2: "ffmpeg_fade" }, music);
  saveRenderDraft("v2", { ...settings, subtitlePosition: "top" }, {}, null);
  expect(data).not.toContain("ttsEnabled");
  expect(readRenderDraft("one", "v1")).toMatchObject({
    music, transitions: { 2: "ffmpeg_fade" },
    settings: { resolution: "720p", renderPreset: "hd", bgmDuck: false, subtitlePosition: "center" },
  });
  expect(readRenderDraft("one", "v2")?.settings.subtitlePosition).toBe("top");
  expect(readRenderDraft("two", "v1")?.music).toBeNull();
  expect(readRenderDraft("one", "missing")).toBeNull();
});

it("忽略无效配置和未知转场", () => {
  data = JSON.stringify([{ scriptId: "v1", settings: { ttsEnabled: true, bgmVolume: 5, subtitlePosition: "left" },
    transitions: { 2: "fake" } }]);
  expect(readRenderDraft("one", "v1")).toEqual({
    scriptId: "v1", settings: { bgmVolume: 0.4 }, transitions: {}, music: null,
  });
});
