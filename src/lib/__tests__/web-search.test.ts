// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatWebSearchContext, searchRandianWeb } from "@/lib/web-search";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("searchRandianWeb", () => {
  it("calls POST {baseUrl}/tools/search with bearer key and formats Chinese grounding context", async () => {
    const mock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://airandian.com/v1/tools/search");
      expect(init?.method).toBe("POST");
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer sk-test-key");
      expect(JSON.parse(String(init?.body))).toEqual({
        query: "iPhone 18 Pro Max",
        count: 5,
        need_content: false,
      });
      return Response.json({
        results: [
          {
            title: "iPhone 18 Pro Max 首发评测",
            url: "https://example.com/iphone18",
            snippet: "搭载 A20 Pro 芯片，可变光圈主摄，续航实测大幅提升。",
          },
          {
            title: "iPhone 18 Pro Max 国行售价公布",
            url: "https://example.com/price",
            summary: "256GB 起售价 9999 元。",
          },
        ],
      });
    });
    vi.stubGlobal("fetch", mock);

    const res = await searchRandianWeb("iPhone 18 Pro Max", {
      baseUrl: "https://airandian.com/v1",
      apiKey: "sk-test-key",
    });
    expect(res).not.toBeNull();
    expect(res!.items).toHaveLength(2);
    expect(res!.contextText).toContain("实时联网搜索资料");
    expect(res!.contextText).toContain("iPhone 18 Pro Max 首发评测");
    expect(res!.contextText).toContain("A20 Pro");
  });

  it("returns null gracefully when upstream search endpoint fails or is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    const res = await searchRandianWeb("iPhone 18 Pro Max", {
      baseUrl: "https://airandian.com/v1",
      apiKey: "sk-test-key",
    });
    expect(res).toBeNull();
    expect(formatWebSearchContext("empty", [])).toBe("");
  });
});
