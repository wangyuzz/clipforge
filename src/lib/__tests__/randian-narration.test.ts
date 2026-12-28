// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { describe, it, expect, vi } from "vitest";
import { POST } from "@/app/api/tts/route";
import { POST as compose } from "@/app/api/project/[id]/compose/route";
import { getDb, closeDbForTests } from "@/lib/db";
import { projects, scripts, compositions } from "@/lib/db/schema";
import { BASE, type Account } from "@/lib/randian";
import { COOKIE, remember } from "@/lib/randian-session";
import { narrationIssue, narrationRequest } from "@/lib/randian-narration";
import { generateSpeech } from "@/lib/tts";
import { ffmpegBin } from "@/lib/ffmpeg-path";
import { probeMedia } from "@/lib/media-probe";

vi.mock("@/lib/tts", async (original) => ({
  ...await original<typeof import("@/lib/tts")>(), generateSpeech: vi.fn(),
}));

const tts = {
  enabled: false, apiKey: "session-1", baseUrl: BASE, model: "seed-tts-2.0",
  voice: " zh_female_vv_uranus_bigtts ", speed: 1.2,
};
const account: Account = {
  name: "测试", selected: 1, tokens: [{ id: 1, name: "测试" }], fallback: false,
  catalog: { text: [], video: [], image: [], audio: [tts.model] },
};

function voiceRequest(path: string, body: Record<string, unknown>) {
  const session = remember({
    account, access: "test", refresh: "", sid: "test", key: "test-key",
    expires: Date.now() + 60000, tokenExpires: Infinity,
  });
  return new NextRequest("http://127.0.0.1:3000" + path, {
    method: "POST",
    headers: { cookie: COOKIE + "=" + session, origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000" },
    body: JSON.stringify({ ...body, ttsConfig: narrationRequest(tts) }),
  });
}

describe("燃点配音", () => {
  it("关闭默认配音后仍能单次使用，且不改变默认值", () => {
    expect(narrationIssue(account, tts)).toBeNull();
    expect(narrationRequest(tts)).toEqual({
      apiKey: "session-1", model: tts.model, voice: tts.voice.trim(), speed: 1.2,
    });
    expect(tts.enabled).toBe(false);
  });
  it("分别提示账号、模型和音色问题", () => {
    expect(narrationIssue(null, tts)).toBe("account");
    expect(narrationIssue(account, { ...tts, apiKey: "session-2" })).toBe("account");
    expect(narrationIssue(account, { ...tts, model: "unknown" })).toBe("model");
    expect(narrationIssue(account, { ...tts, voice: " " })).toBe("voice");
  });
  it("试听通过当前令牌鉴权，服务端补全供应商信息", async () => {
    vi.mocked(generateSpeech).mockResolvedValueOnce(Buffer.from("audio"));
    const res = await POST(voiceRequest("/api/tts", { text: "试听" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(await res.text()).toBe("audio");
    expect(generateSpeech).toHaveBeenCalledWith("试听", {
      ...narrationRequest(tts), apiKey: "test-key", baseUrl: BASE, provider: "openai",
    });
  });
  it.each([
    { failure: true, label: "失败时记录镜号并停止合成" },
    { failure: false, label: "成功时写入可听音轨" },
  ])("本次配音$label", async ({ failure }) => {
    const dir = mkdtempSync(join(tmpdir(), "clipforge-narration-"));
    vi.stubEnv("APP_DATA_DIR", dir);
    try {
      mkdirSync(join(dir, "uploads", "p"), { recursive: true });
      const frame = join(dir, "uploads", "p", "frame.jpg");
      if (failure) {
        writeFileSync(frame, "unused");
        vi.mocked(generateSpeech).mockRejectedValueOnce(new Error("test outage"));
      } else {
        execFileSync(ffmpegBin(), ["-v", "error", "-f", "lavfi", "-i", "color=red:s=360x640", "-frames:v", "1", frame]);
        const tone = execFileSync(ffmpegBin(), ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=510:duration=1", "-f", "mp3", "pipe:1"]);
        vi.mocked(generateSpeech).mockResolvedValueOnce(tone);
      }
      const db = getDb();
      db.insert(projects).values({ id: "p", name: "测试", productImages: ["/api/files/p/frame.jpg"] }).run();
      db.insert(scripts).values({ projectId: "p", selected: true, styleType: "custom", shots: [{
        shotId: 3, duration: 3, type: "demo", camera: "static", transition: "direct_concat",
        visualSource: "product_image", description: "图片", voiceover: "测试配音",
      }] }).run();
      const res = await compose(voiceRequest("/api/project/p/compose", { resolution: "720p", renderPreset: "hd" }),
        { params: Promise.resolve({ id: "p" }) });
      expect(res.status).toBe(202);
      const row = () => db.select().from(compositions).get()!;
      await vi.waitFor(() => expect(row().status).not.toBe("composing"), { timeout: 45_000, interval: 200 });
      expect(row().resolution).toBe("720p");
      if (failure) {
        expect(row()).toMatchObject({
          status: "failed", failureReason: expect.stringContaining("第 3 镜配音失败"), outputPath: null,
        });
      } else {
        expect(row().status).toBe("done");
        const output = row().outputPath!;
        expect(await probeMedia(output)).toMatchObject({ width: 720, height: 1280, hasAudio: true });
        const pcm = execFileSync(ffmpegBin(), ["-v", "error", "-i", output, "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"]);
        expect(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2).some(sample => Math.abs(sample) > 500)).toBe(true);
      }
    } finally {
      closeDbForTests();
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
