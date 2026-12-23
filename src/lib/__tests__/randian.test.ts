// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/randian/route";
import { POST as discover } from "@/app/api/ai/models/route";
import { authorize, COOKIE } from "@/lib/randian-session";
import { BASE, ORIGIN, catalogFor } from "@/lib/randian";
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
afterEach(() => vi.unstubAllGlobals());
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
      return ok({ access_token: "access-secret", user: { username: "test" } });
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
  expect((await GET(req).json()).account).toBeNull();
  expect(authorize(req, {}, "video")?.status).toBe(401);
});
it("supports two-factor challenges without issuing a session", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      success: true,
      data: { require_2fa: true, flow_token: "challenge" },
    }),
  );
  const res = await POST(request({ action: "login" }));
  expect(res.headers.has("set-cookie")).toBe(false);
  expect(await res.json()).toEqual({ flow: "challenge" });
});
it("pins media to Randian and resumes each video protocol on its own path", async () => {
  const mock = vi.fn(async (_url: string, init: RequestInit) =>
    Response.json(
      init.method === "POST"
        ? { id: "123" }
        : {
            status: "succeeded",
            content: { video_url: "https://example.org/result.mp4" },
          },
    ),
  );
  vi.stubGlobal("fetch", mock);
  const provider = new RandianProvider({
    name: "randian",
    baseUrl: "https://example.org",
    apiKey: "test",
  });
  for (const [modelId, path] of [
    ["doubao-seedance-2-5", "/contents/generations/tasks"],
    ["happywan", "/videos"],
  ]) {
    const { taskId } = await provider.submitVideoTask({
      modelId,
      prompt: "test",
      mode: "text-to-video",
    });
    expect(mock.mock.lastCall?.[0]).toBe(BASE + path);
    expect((await provider.getTaskStatus(taskId)).status).toBe("completed");
    expect(mock.mock.lastCall?.[0]).toBe(BASE + path + "/123");
  }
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
