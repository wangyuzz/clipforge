import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  BUILTIN_INSPIRATION_TEMPLATES,
  INSPIRATION_CATEGORIES,
  compileTemplatePrompt,
  estimateTemplateCost,
  isR2VCapableModel,
  normalizeCustomTemplate,
  resolutionDimensions,
  scoreR2VModel,
} from "@/lib/inspiration-templates";

describe("BUILTIN_INSPIRATION_TEMPLATES catalog integrity", () => {
  it("populates every category with unique IDs and bundled local visual assets", () => {
    const publicDir = join(process.cwd(), "public");
    const ids = new Set<string>();
    for (const tpl of BUILTIN_INSPIRATION_TEMPLATES) {
      expect(ids.has(tpl.id)).toBe(false);
      ids.add(tpl.id);
      expect(tpl.slots.length).toBeGreaterThan(0);
      expect(tpl.promptTemplate.trim().length).toBeGreaterThan(20);
      expect(tpl.durationSec).toBeGreaterThanOrEqual(4);
      expect(tpl.durationSec).toBeLessThanOrEqual(30);

      // Every built-in template must bundle a real cover image on disk
      expect(tpl.coverUrl, `missing coverUrl for ${tpl.id}`).toBeTruthy();
      expect(
        existsSync(join(publicDir, tpl.coverUrl!.replace(/^\//, ""))),
        `cover file not found on disk: ${tpl.coverUrl}`,
      ).toBe(true);

      // Every bundled preview video must exist on disk
      if (tpl.previewVideoUrl?.startsWith("/")) {
        expect(
          existsSync(join(publicDir, tpl.previewVideoUrl.replace(/^\//, ""))),
          `video file not found on disk: ${tpl.previewVideoUrl}`,
        ).toBe(true);
      }

      // Every slot default image must exist on disk
      for (const slot of tpl.slots) {
        expect(slot.defaultImageUrl, `missing defaultImageUrl for ${tpl.id}.${slot.key}`).toBeTruthy();
        expect(
          existsSync(join(publicDir, slot.defaultImageUrl!.replace(/^\//, ""))),
          `slot image not found on disk: ${slot.defaultImageUrl}`,
        ).toBe(true);
      }
    }
    for (const cat of INSPIRATION_CATEGORIES) {
      const count = BUILTIN_INSPIRATION_TEMPLATES.filter((t) => t.category === cat.id).length;
      expect(count).toBeGreaterThanOrEqual(4);
    }
  });
});

describe("compileTemplatePrompt", () => {
  const superAbsorbent = BUILTIN_INSPIRATION_TEMPLATES.find(
    (t) => t.id === "remix-super-absorbent",
  )!;

  it("binds ordinal image references (图1/图2/图3) and enforces product fidelity", () => {
    const res = compileTemplatePrompt(
      superAbsorbent,
      {
        male_lead: "/api/files/p1/male.jpg",
        female_lead: "/api/files/p1/female.jpg",
        product: "/api/files/p1/pad.png",
      },
      {
        productName: "超薄瞬吸卫生巾",
        sellingPoints: "0.1cm 瞬吸不反渗",
        referenceVideoUrl: "https://cdn.example.com/super-absorbent.mp4",
      },
    );

    expect(res.referenceImageUrls).toEqual([
      "/api/files/p1/male.jpg",
      "/api/files/p1/female.jpg",
      "/api/files/p1/pad.png",
    ]);
    expect(res.referenceVideoUrls).toEqual(["https://cdn.example.com/super-absorbent.mp4"]);
    expect(res.prompt).toContain("参考 视频1");
    expect(res.prompt).toContain("图1（男主）");
    expect(res.prompt).toContain("图2（女主）");
    expect(res.prompt).toContain("图3（卫生巾/吸水产品（小件））");
    expect(res.prompt).toContain("「超薄瞬吸卫生巾」的外观");
    expect(res.prompt).toContain("图3");
    expect(res.prompt).toContain("0.1cm 瞬吸不反渗");
  });

  it("skips empty optional slots and re-indexes bound images from 图1", () => {
    const res = compileTemplatePrompt(
      superAbsorbent,
      { product: "/api/files/p1/pad.png" },
      { includeReferenceVideo: false },
    );

    expect(res.referenceImageUrls).toEqual(["/api/files/p1/pad.png"]);
    expect(res.referenceVideoUrls).toEqual([]);
    expect(res.prompt).not.toContain("视频1");
    expect(res.prompt).toContain("图1（卫生巾/吸水产品（小件））");
    expect(res.prompt).not.toContain("{{male_lead}}");
  });
});

describe("estimateTemplateCost & resolutionDimensions", () => {
  it("calculates deterministic credits and CNY cost (480p 15s = 75 credits)", () => {
    expect(estimateTemplateCost(15, "480p")).toEqual({
      cny: 6.75,
      credits: 75,
      durationSec: 15,
    });
    expect(estimateTemplateCost(10, "720p").credits).toBe(100);
    expect(estimateTemplateCost(10, "1080p").credits).toBe(180);
  });

  it("maps resolution tiers to accurate vertical/horizontal dimensions", () => {
    expect(resolutionDimensions("480p", "9:16")).toEqual({ width: 480, height: 853 });
    expect(resolutionDimensions("720p", "9:16")).toEqual({ width: 720, height: 1280 });
    expect(resolutionDimensions("1080p", "16:9")).toEqual({ width: 1920, height: 1080 });
    expect(resolutionDimensions("720p", "1:1")).toEqual({ width: 720, height: 720 });
  });
});

describe("R2V model detection & scoring", () => {
  it("recognizes Randian Ark Seedance and Atlas R2V models", () => {
    expect(isR2VCapableModel("doubao-seedance-2-5")).toBe(true);
    expect(isR2VCapableModel("doubao-seedance-2-0")).toBe(true);
    expect(isR2VCapableModel("bytedance/seedance-2.5/reference-to-video")).toBe(true);
    expect(isR2VCapableModel("wan3.0-video")).toBe(true);
    expect(isR2VCapableModel("MiniMax-H3")).toBe(true);
    expect(isR2VCapableModel("kling-4.0")).toBe(true);
    expect(isR2VCapableModel("unknown-t2v-only")).toBe(false);
    expect(scoreR2VModel("doubao-seedance-2-5")).toBeGreaterThan(scoreR2VModel("kling-4.0"));
  });
});

describe("normalizeCustomTemplate", () => {
  it("sanitizes valid custom templates and strips unsafe media URLs", () => {
    const tpl = normalizeCustomTemplate({
      title: "防晒海边实测",
      category: "beauty",
      durationSec: 99,
      previewVideoUrl: "javascript:alert(1)",
      coverUrl: "/api/files/templates/cover.png",
      promptTemplate: "海边阳光下展示 {{product}}",
      slots: [{ key: "product", label: "防晒霜", role: "product_hero", required: true }],
    });

    expect(tpl).not.toBeNull();
    expect(tpl!.durationSec).toBe(30);
    expect(tpl!.previewVideoUrl).toBeUndefined();
    expect(tpl!.coverUrl).toBe("/api/files/templates/cover.png");
    expect(tpl!.slots[0].label).toBe("防晒霜");
  });

  it("rejects templates missing title or promptTemplate", () => {
    expect(normalizeCustomTemplate({ title: "只有标题" })).toBeNull();
    expect(normalizeCustomTemplate({ promptTemplate: "只有提示词" })).toBeNull();
    expect(normalizeCustomTemplate(null)).toBeNull();
  });
});
