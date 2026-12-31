import { describe, it, expect } from "vitest";
import {
  buildStandaloneShotKeyframePrompt,
  buildStoryboardGridPrompt,
  computeGridCells,
  GRID_MAX_SHOTS,
  isMultiSceneStoryboard,
} from "@/lib/storyboard-grid";
import type { Shot, ScriptCharacter } from "@/lib/db/schema";

const shot = (shotId: number, type: string, description: string) =>
  ({ shotId, type, duration: 3, description, voiceover: "词", visualSource: "ai_generate", transition: "cut" }) as unknown as Shot;

describe("buildStoryboardGridPrompt", () => {
  const shots = [shot(1, "hook", "女生对镜头惊讶"), shot(2, "demo", "上手使用产品"), shot(3, "cta", "举起产品推荐")];
  const cast: ScriptCharacter[] = [
    { id: "char_a", name: "小美", gender: "female", persona: "活泼", appearance: "22 岁高马尾白 T 恤" } as ScriptCharacter,
  ];

  it("全局一致性块 + 人物设定 + 逐格行 + 真实感规则 + 无文字硬约束", () => {
    const p = buildStoryboardGridPrompt(shots, cast);
    expect(p).toContain("同一人物、同一发型与同一身衣服、同一房间");
    expect(p).toContain("小美：22 岁高马尾白 T 恤");
    expect(p).toContain("第 1 格（钩子镜）：女生对镜头惊讶");
    expect(p).toContain("第 3 格（转化镜）：举起产品推荐");
    expect(p).toContain("不是精修网红脸"); // REAL_FACE 仍然生效
    expect(p).toContain("光要写满四要素"); // UGC 首帧规则搭车
    expect(p).toContain("不出现任何文字"); // 裁切后当关键帧，文字会毒化画面
  });

  it("超过 9 镜截断到 9 格；无角色时不输出人物设定行", () => {
    const many = Array.from({ length: 12 }, (_, i) => shot(i + 1, "demo", `镜头${i + 1}`));
    const p = buildStoryboardGridPrompt(many);
    expect(p).toContain(`第 ${GRID_MAX_SHOTS} 格`);
    expect(p).not.toContain("第 10 格");
    expect(p).not.toContain("人物设定");
  });

  it("参考图约定：定妆照+商品图按序编号；只有商品图时商品是第 1 张", () => {
    const both = buildStoryboardGridPrompt(shots, cast, { characterSheet: true, productImage: true });
    expect(both).toContain("第 1 张参考图是出镜人物的四视图定妆照");
    expect(both).toContain("第 2 张参考图是商品实拍图");
    const productOnly = buildStoryboardGridPrompt(shots, cast, { productImage: true });
    expect(productOnly).toContain("第 1 张参考图是商品实拍图");
    expect(productOnly).not.toContain("定妆照");
    const none = buildStoryboardGridPrompt(shots, cast);
    expect(none).not.toContain("参考图");
  });

  it("多场景科幻/反差插播脚本解除单房间死锁，同时锁定人物服装并启用电影级摄影质感", () => {
    const multiSceneShots: Shot[] = [
      { ...shot(1, "hook", "外星人在冷蓝光飞船扫描樱桃"), sceneId: "s1_ship", sceneRole: "main", continuity: "hard_cut" },
      { ...shot(2, "pain_point", "暖光水果店顾客挑到大果却发软"), sceneId: "s2_shop", sceneRole: "cutaway", continuity: "hard_cut" },
      { ...shot(3, "demo", "深色背景樱桃果皮微距全息光束"), sceneId: "s3_macro", sceneRole: "visualization", continuity: "hard_cut" },
    ];
    const p = buildStoryboardGridPrompt(multiSceneShots, cast, { productImage: true });
    expect(p).toContain("分层一致性");
    expect(p).toContain("多场景大胆切换");
    expect(p).toContain("场景:s2_shop / 案例插播/切换新场景");
    expect(p).toContain("电影级摄影质感");
    expect(p).not.toContain("同一房间、同一光线方向与色调");
  });

  it("isMultiSceneStoryboard 与独立高清关键帧 prompt：多场景/反差插播自动物理隔离旧房间背景", () => {
    expect(isMultiSceneStoryboard(shots)).toBe(false);
    const multiSceneShots: Shot[] = [
      { ...shot(1, "hook", "外星人在冷蓝光书房扫描樱桃"), sceneId: "s1_main", sceneRole: "main", continuity: "hard_cut" },
      { ...shot(2, "pain_point", "暖光水果店顾客挑到大果却捏瘪"), sceneId: "s2_shop", sceneRole: "cutaway", continuity: "hard_cut" },
      { ...shot(3, "demo", "深色微距光下的樱桃爆汁横截面"), sceneId: "s3_macro", sceneRole: "visualization", continuity: "hard_cut" },
    ];
    expect(isMultiSceneStoryboard(multiSceneShots)).toBe(true);

    const cutawayPrompt = buildStandaloneShotKeyframePrompt(multiSceneShots[1], 1, 3, cast, {
      characterAnchor: false,
      productImage: false,
      isCinematic: true,
    });
    expect(cutawayPrompt).toContain("跨场景反差插播硬要求");
    expect(cutawayPrompt).toContain("绝不要出现其他镜头的书桌或旧房间");
    expect(cutawayPrompt).toContain("绝不画多格拼图");
    expect(cutawayPrompt).not.toContain("小美"); // cutaway doesn't force protagonist into pain-point shop B-roll

    const newRoomHeroPrompt = buildStandaloneShotKeyframePrompt(multiSceneShots[0], 0, 3, cast, {
      characterAnchor: true,
      productImage: true,
      sameSpaceAsAnchor: false,
      isCinematic: true,
    });
    expect(newRoomHeroPrompt).toContain("严禁把参考图的旧房间背景、窗帘或桌子带入本画面");
    expect(newRoomHeroPrompt).toContain("1:1 严格还原");
  });
});

describe("computeGridCells", () => {
  it("9 格行主序等分 + inset 内缩几何正确", () => {
    const cells = computeGridCells(900, 1600, { insetRatio: 0 });
    expect(cells.length).toBe(9);
    expect(cells[0]).toEqual({ x: 0, y: 0, w: 300, h: 533 });
    expect(cells[1].x).toBe(300); // 行主序：第二格在右侧
    expect(cells[3].y).toBe(533); // 第四格进入第二行
    expect(cells[8]).toEqual({ x: 600, y: 1067, w: 300, h: 533 });
  });

  it("整图 9:16 时每格也是 9:16（竖屏关键帧免二次裁）", () => {
    const [cell] = computeGridCells(1080, 1920, { insetRatio: 0 });
    expect(cell.w / cell.h).toBeCloseTo(9 / 16, 2);
  });

  it("默认 2% 内缩裁掉格间缝残留", () => {
    const cells = computeGridCells(900, 1600);
    expect(cells[0].x).toBeGreaterThan(0);
    expect(cells[0].w).toBeLessThan(300);
    // 内缩对称：格宽 = 原格宽 - 2*内缩
    expect(cells[0].w).toBe(300 - 2 * Math.round(300 * 0.02));
  });
});
