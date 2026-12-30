// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/randian/route";
import { POST as discover } from "@/app/api/ai/models/route";
import { authorize, COOKIE } from "@/lib/randian-session";
import {
  BASE,
  ORIGIN,
  catalogFor,
  extractVideoSpecs,
  formatDurationSummary,
  formatQuotaYuan,
  getVideoModelSpec,
  pickSupportedDuration,
  pickSupportedResolution,
} from "@/lib/randian";
import { RandianProvider } from "@/lib/providers/randian";

const origin = "http://localhost:3419";
function request(body: object, cookie = "") {
  return new NextRequest(origin + "/api/randian", {
    method: "POST",
    headers: {
      host: "localhost:3419",
      origin,
      cookie,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}
let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "clipforge-login-test-"));
  vi.stubEnv("APP_DATA_DIR", dataDir);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const file of readdirSync(dataDir)) unlinkSync(join(dataDir, file));
  rmdirSync(dataDir);
});
it("keeps keys on the server, selects usable general tokens first and invalidates logout", async () => {
  const token = {
    status: 1,
    expired_time: -1,
    remain_quota: 10,
    name: "test",
    group: "auto",
  };
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    expect(url.startsWith(ORIGIN + "/")).toBe(true);
    const ok = (data: unknown) => Response.json({ success: true, data });
    if (url.endsWith("/login"))
      return ok({ access_token: "access-secret", user: { username: "test", quota: 11_255_000 } });
    if (url.includes("/token/?"))
      return ok({
        items: [
          { ...token, id: 1, group: "single", unlimited_quota: true },
          { ...token, id: 2 },
          { ...token, id: 3, status: 2 },
          { ...token, id: 4, expired_time: 1 },
          { ...token, id: 5, remain_quota: 0 },
        ],
      });
    if (url.endsWith("/key")) return ok({ key: "private-key" });
    if (url === BASE + "/models") {
      expect(new Headers(init.headers).get("authorization")).toBe(
        "Bearer sk-private-key",
      );
      return Response.json({
        data: [
          "gpt-6",
          "doubao-seedream-5-5",
          "doubao-seedance-2-5",
          "seed-tts-2.0",
        ].map((id) => ({ id })),
      });
    }
    return ok({});
  });
  vi.stubGlobal("fetch", mock);
  const res = await POST(
    request({ action: "login", username: "test", password: "mock" }),
  );
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  expect(cookie.startsWith(COOKIE + "=")).toBe(true);
  expect(res.headers.get("set-cookie")).toContain("HttpOnly");
  const output = await res.text();
  expect(output).not.toMatch(/private-key|access-secret/);
  const { account } = JSON.parse(output);
  expect(account.selected).toBe(2);
  expect(formatQuotaYuan(account.quota)).toBe("¥22.51");
  expect(formatQuotaYuan(undefined)).toBeUndefined();
  expect(account.tokens).toHaveLength(2);
  expect(account.catalog.audio).toEqual(["seed-tts-2.0"]);
  const req = request({}, cookie);
  const result = await (await discover(req)).json();
  expect(result.models.map((m: { provider: string }) => m.provider)).toEqual([
    "randian",
    "randian",
  ]);
  const config = { model: "gpt-6", baseUrl: BASE, apiKey: "session-2" };
  expect(
    authorize(
      req,
      { llmConfig: { ...config, baseUrl: "https://example.com" } },
      "text",
    )?.status,
  ).toBe(400);
  expect(
    authorize(req, { llmConfig: { ...config, apiKey: "foreign" } }, "text")
      ?.status,
  ).toBe(400);
  expect(
    authorize(req, { provider: "randian", model: "unknown" }, "image")?.status,
  ).toBe(400);
  expect(authorize(req, { llmConfig: config }, "text")).toBeUndefined();
  expect(config.apiKey).toBe("sk-private-key");
  expect(
    (await (await POST(request({ action: "select", id: 1 }, cookie))).json())
      .account.selected,
  ).toBe(1);
  await POST(request({ action: "logout" }, cookie));
  expect((await (await GET(req)).json()).account).toBeNull();
  expect(authorize(req, {}, "video")?.status).toBe(401);
});

it("refreshes live account quota on GET and creates+binds a new key via create_token", async () => {
  let quota = 9_525_000;
  const tokens = [
    {
      id: 324,
      name: "燃点TV",
      group: "",
      status: 1,
      expired_time: -1,
      remain_quota: 0,
      unlimited_quota: true,
      created_time: 100,
    },
  ];
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    const ok = (data: unknown) => Response.json({ success: true, data });
    if (url.endsWith("/login")) {
      return ok({
        access_token: "access-1",
        user: { username: "gdfgdfgdf", quota },
      });
    }
    if (url.endsWith("/user/self")) {
      return ok({ username: "gdfgdfgdf", quota });
    }
    if (url.includes("/token/?")) {
      return ok({ items: tokens });
    }
    if (url.endsWith("/token/") && init?.method === "POST") {
      const body = JSON.parse(String(init.body || "{}"));
      tokens.push({
        id: 501,
        name: body.name || "片小二",
        group: "",
        status: 1,
        expired_time: -1,
        remain_quota: 0,
        unlimited_quota: true,
        created_time: 200,
      });
      return ok({ id: 501 });
    }
    if (url.endsWith("/key")) {
      return ok({ key: "new-secret-key" });
    }
    if (url === BASE + "/models") {
      return Response.json({
        data: [
          {
            id: "happyhorse-1.1-r2v",
            model_type: "video",
            video_capabilities: {
              resolutions: ["720p"],
              defaultResolution: "720p",
              duration: { selection: "enum", values: [5, 10], default: 5 },
            },
          },
          {
            id: "MiniMax-H3",
            model_type: "video",
            video_pricing: { rates: { "768p": { output: 0.5 }, "2k": { output: 1.2 } } },
          },
        ],
      });
    }
    return ok({});
  });
  vi.stubGlobal("fetch", mock);

  const loginRes = await POST(
    request({ action: "login", username: "gdfgdfgdf", password: "mock" }),
  );
  const cookie = loginRes.headers.get("set-cookie")!.split(";")[0];
  const loginBody = await loginRes.json();
  expect(loginBody.account.quota).toBe(9_525_000);
  expect(loginBody.account.videoSpecs["happyhorse-1.1-r2v"]).toMatchObject({
    resolutions: ["720p"],
    defaultResolution: "720p",
    durations: [5, 10],
  });
  expect(loginBody.account.videoSpecs["MiniMax-H3"].resolutions).toEqual([
    "768p",
    "2k",
  ]);

  // Simulate balance change on airandian.com -> GET /api/randian fetches live quota
  quota = 6_000_000;
  const getRes = await GET(request({}, cookie));
  const getBody = await getRes.json();
  expect(getBody.account.quota).toBe(6_000_000);

  // Create a new key in-app -> immediately selected and bound
  const createRes = await POST(
    request({ action: "create_token", name: "片小二" }, cookie),
  );
  expect(createRes.status).toBe(200);
  const createBody = await createRes.json();
  expect(createBody.account.selected).toBe(501);
  expect(createBody.account.tokens.map((t: { id: number }) => t.id)).toContain(501);
});

it("resolves per-model supported resolutions and durations from live specs and fallbacks", () => {
  const specs = extractVideoSpecs([
    {
      id: "happyhorse-1.1-r2v",
      video_capabilities: {
        resolutions: ["480p", "720p"],
        defaultResolution: "720p",
        duration: { selection: "enum", values: [5, 8], default: 5 },
      },
    },
    {
      id: "custom-range-video",
      video_capabilities: {
        resolutions: ["480p", "720p"],
        defaultResolution: "720p",
        duration: { selection: "range", min: 4, max: 10, step: 1, default: 5 },
      },
    },
  ]);
  const live = getVideoModelSpec("happyhorse-1.1-r2v", specs);
  expect(live.resolutions).toEqual(["480p", "720p"]);
  expect(pickSupportedResolution("1080p", live)).toBe("720p");
  expect(pickSupportedDuration(15, live)).toBe(8);
  expect(formatDurationSummary(live.durations)).toBe("5s / 8s");

  const rangeSpec = getVideoModelSpec("custom-range-video", specs);
  expect(rangeSpec.durations).toEqual([4, 5, 6, 7, 8, 9, 10]);
  expect(formatDurationSummary(rangeSpec.durations)).toBe("4–10s");

  const mini = getVideoModelSpec("doubao-seedance-2-0-mini");
  expect(mini.resolutions).toEqual(["480p", "720p"]);
  expect(mini.durations).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  expect(pickSupportedResolution("1080p", mini)).toBe("720p");
  expect(pickSupportedDuration(7, mini)).toBe(7);

  const sd25 = getVideoModelSpec("doubao-seedance-2-5");
  expect(sd25.resolutions).toEqual(["480p", "720p", "1080p", "4k"]);
  expect(sd25.durations[0]).toBe(4);
  expect(sd25.durations[sd25.durations.length - 1]).toBe(30);
  expect(sd25.durations).toHaveLength(27);

  const sd25Flash = getVideoModelSpec("doubao-seedance-2-5-flash-s");
  expect(sd25Flash.resolutions).toEqual(["480p", "720p"]);
  expect(sd25Flash.durations).toHaveLength(27);

  const kling = getVideoModelSpec("kling-4.0");
  expect(kling.resolutions).toEqual(["720p", "1080p"]);
  expect(kling.durations).toEqual([5, 6, 7, 8, 9, 10]);

  const h3 = getVideoModelSpec("MiniMax-H3");
  expect(h3.resolutions).toEqual(["768p", "2k"]);
  expect(h3.durations).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  expect(pickSupportedResolution("480p", h3)).toBe("768p");
});
it("supports two-factor challenges without issuing a session", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      success: true,
      data: { require_2fa: true, flow_token: "challenge" },
    }),
  );
  const res = await POST(
    request({ action: "login", username: "test", password: "mock" }),
  );
  expect(res.headers.has("set-cookie")).toBe(false);
  expect(await res.json()).toEqual({ flow: "challenge" });
});

it("blocks concurrent retries for the same account and restores access after the window", async () => {
  const start = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  const mock = vi.fn(async () =>
    Response.json({ success: false, message: "密码错误" }, { status: 401 }),
  );
  vi.stubGlobal("fetch", mock);
  const attempts = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      POST(
        request(
          {
            action: "login",
            username: index % 2 ? "TEST" : "test",
            password: "mock",
          },
          "separate-session=" + index,
        ),
      ),
    ),
  );
  expect(mock).toHaveBeenCalledTimes(5);
  const limited = attempts.filter((response) => response.status === 429);
  expect(limited).toHaveLength(3);
  expect(limited[0].headers.get("Retry-After")).toBe("600");
  expect(await limited[0].json()).toMatchObject({ retryAfter: 600 });
  expect(
    attempts.every((response) => !response.headers.has("set-cookie")),
  ).toBe(true);
  now.mockReturnValue(start + 600_000);
  const retried = await POST(
    request({ action: "login", username: "test", password: "mock" }),
  );
  expect(retried.status).toBe(400);
  expect(mock).toHaveBeenCalledTimes(6);
});

it("honors Randian's 429 and locally enforces the SMS resend cooldown", async () => {
  const mock = vi.fn(
    async () =>
      new Response(null, { status: 429, headers: { "Retry-After": "90" } }),
  );
  vi.stubGlobal("fetch", mock);
  const verification = {
    action: "2fa",
    flow_token: "challenge",
    code: "123456",
  };
  expect((await POST(request(verification))).headers.get("Retry-After")).toBe(
    "90",
  );
  expect((await POST(request(verification))).status).toBe(429);
  expect(mock).toHaveBeenCalledTimes(1);

  mock
    .mockReset()
    .mockImplementation(async () => Response.json({ success: true, data: {} }));
  const send = {
    action: "send",
    phone: "13800000000",
    captcha_token: "captcha",
    captcha_code: "abcd",
  };
  expect((await POST(request(send))).status).toBe(200);
  const blocked = await POST(request({ ...send, phone: "+86 13800000000" }));
  expect(blocked.status).toBe(429);
  expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(mock).toHaveBeenCalledTimes(1);
});
it("pins media to Randian, uploads local references to OSS, and submits JSON video tasks", async () => {
  let uploadCount = 0;
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    if (url === BASE + "/media/upload" && init.method === "POST") {
      uploadCount++;
      return Response.json({
        success: true,
        url: `https://oss.example.org/ref-${uploadCount}.png`,
      });
    }
    if (init.method === "POST") {
      return Response.json({ id: "123" });
    }
    return Response.json({
      status: "succeeded",
      progress: "100%",
      metadata: { url: "https://example.org/result.mp4" },
    });
  });
  vi.stubGlobal("fetch", mock);
  const provider = new RandianProvider({
    name: "randian",
    baseUrl: "https://example.org",
    apiKey: "test",
  });
  for (const modelId of [
    "doubao-seedance-2-5",
    "doubao-seedance-2-5-flash-s",
    "happywan",
  ]) {
    const { taskId } = await provider.submitVideoTask({
      modelId,
      prompt: "test",
      mode: "text-to-video",
    });
    expect(taskId).toBe("gen:123");
    expect(mock.mock.lastCall?.[0]).toBe(BASE + "/video/generations");
    expect((await provider.getTaskStatus(taskId)).status).toBe("completed");
    expect(mock.mock.lastCall?.[0]).toBe(BASE + "/video/generations/123");
  }

  // Legacy ark: and video: task IDs stay resumable on their original endpoints.
  expect((await provider.getTaskStatus("ark:999")).status).toBe("completed");
  expect(mock.mock.lastCall?.[0]).toBe(ORIGIN + "/api/v3/contents/generations/tasks/999");
  expect((await provider.getTaskStatus("video:888")).status).toBe("completed");
  expect(mock.mock.lastCall?.[0]).toBe(BASE + "/videos/888");

  // Local base64 data URI reference images must be uploaded to /v1/media/upload first
  // and sent as public OSS URLs inside JSON POST /v1/video/generations `images[]`
  // (never dropped via multipart input_reference[]).
  const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=";
  const localRefTask = await provider.submitVideoTask({
    modelId: "doubao-seedance-2-0-mini",
    prompt: "test local ref",
    mode: "image-to-video",
    width: 480,
    height: 853,
    duration: 15,
    referenceImageUrls: [tinyPng, tinyPng],
  });
  expect(localRefTask.taskId).toBe("gen:123");
  expect(mock.mock.lastCall?.[0]).toBe(BASE + "/video/generations");
  const sentBody = JSON.parse(String(mock.mock.lastCall?.[1]?.body || "{}"));
  expect(sentBody.model).toBe("doubao-seedance-2-0-mini");
  expect(sentBody.size).toBe("480x854");
  expect(sentBody.ratio).toBe("9:16");
  expect(sentBody.aspect_ratio).toBe("9:16");
  expect(sentBody.resolution).toBe("480p");
  expect(sentBody.duration).toBe(15);
  expect(sentBody.images).toEqual([
    "https://oss.example.org/ref-1.png",
    "https://oss.example.org/ref-2.png",
  ]);

  // Single-frame i2v must use explicit start_frame (never role-less images[0]) so Doubao/AIMX/Wan lock frame 0.
  await provider.submitVideoTask({
    modelId: "doubao-seedance-2-0-mini",
    prompt: "single first frame",
    mode: "image-to-video",
    width: 720,
    height: 960,
    duration: 5,
    firstFrameUrl: tinyPng,
  });
  const singleFrameBody = JSON.parse(String(mock.mock.lastCall?.[1]?.body || "{}"));
  expect(singleFrameBody.start_frame).toEqual(["https://oss.example.org/ref-3.png"]);
  expect(singleFrameBody.end_frame).toBeUndefined();
  expect(singleFrameBody.images).toBeUndefined();
  expect(singleFrameBody.ratio).toBe("3:4");

  // First+last frame chaining keeps start_frame + end_frame clean without mixing reference videos/images.
  await provider.submitVideoTask({
    modelId: "doubao-seedance-2-5",
    prompt: "chained seam",
    mode: "image-to-video",
    width: 720,
    height: 1280,
    duration: 5,
    firstFrameUrl: tinyPng,
    lastFrameUrl: tinyPng,
    referenceImageUrls: [tinyPng],
    referenceVideoUrls: ["https://example.org/ref.mp4"],
  });
  const chainedBody = JSON.parse(String(mock.mock.lastCall?.[1]?.body || "{}"));
  expect(chainedBody.start_frame).toEqual(["https://oss.example.org/ref-4.png"]);
  expect(chainedBody.end_frame).toEqual(["https://oss.example.org/ref-5.png"]);
  expect(chainedBody.images).toBeUndefined();
  expect(chainedBody.reference_videos).toBeUndefined();

  // Reject end frame without first frame instead of silently dropping end_frame.
  await expect(
    provider.submitVideoTask({
      modelId: "doubao-seedance-2-5",
      prompt: "invalid end only",
      mode: "image-to-video",
      lastFrameUrl: tinyPng,
    }),
  ).rejects.toThrow("首帧");
});

it("prefers Randian model capabilities over name guesses", () => {
  expect(
    catalogFor([
      { id: "custom", model_type: "image" },
      { id: "movie", supported_endpoint_types: ["openai-videos"] },
      { id: "custom" },
      { id: "embed", supported_endpoint_types: ["embeddings"] },
    ]),
  ).toEqual({ image: ["custom"], video: ["movie"], audio: [], text: [] });
});
