import { describe, it, expect } from "vitest";
import {
  buildStoryboardFilmPrompt,
  buildSegmentedAudioFilter,
  dialogueDensityWarnings,
  filmTotalSeconds,
  filmRequestSeconds,
  filmDurationFit,
  planFilmSegments,
  resolveFilmModel,
  modelMaxSeconds,
  FILM_MAX_SECONDS,
  FILM_TARGET_MAX_SECONDS,
  FILM_SEGMENTED_MAX_SECONDS,
  FILM_FALLBACK_MODEL,
  shouldUsePreviousTail,
  detectFilmVisualStyle,
  estimateFilmSpend,
  parseUnitUsd,
} from "@/lib/storyboard-film";
import type { Shot, ScriptCharacter } from "@/lib/db/schema";

/**
 * Grid-to-film prompt contract (v0.8.84). The exact shape was field-proven on a
 * real product (2026-08): timecoded segments + @ImageN citations + per-segment
 * dialogue produced native 4-shot cutting with verbatim speech on Seedance 2.5
 * reference-to-video. These tests pin that shape.
 */

function mkShot(partial: Partial<Shot> & { shotId: number }): Shot {
  return {
    type: "hook",
    duration: 3,
    description: "画面",
    camera: "固定",
    visualSource: "ai_generate",
    transition: "direct_concat",
    voiceover: "",
    ...partial,
  } as Shot;
}

const zhShots: Shot[] = [
  mkShot({ shotId: 1, type: "hook", duration: 3, description: "厨房口播", voiceover: "就这玩意儿救了我的钱包" }),
  mkShot({ shotId: 2, type: "demo", duration: 5, description: "挤咖啡液入冰水", voiceover: "" }),
  mkShot({ shotId: 3, type: "cta", duration: 4, description: "举盒收尾", voiceover: "链接挂这了" }),
];

describe("时长计算", () => {
  it("filmTotalSeconds 求和；filmRequestSeconds 取整并夹在 4-30", () => {
    expect(filmTotalSeconds(zhShots)).toBe(12);
    expect(filmRequestSeconds(zhShots)).toBe(12);
    expect(filmRequestSeconds([mkShot({ shotId: 1, duration: 2 })])).toBe(4);
    expect(
      filmRequestSeconds([mkShot({ shotId: 1, duration: 45 })])
    ).toBe(FILM_MAX_SECONDS);
  });
});

describe("中文整片 prompt", () => {
  const prompt = buildStoryboardFilmPrompt(zhShots);

  it("逐镜 @图片N 引用 + 类型标签 + 时间段按脚本时长铺满全片", () => {
    expect(prompt).toContain("[0-3秒] 镜头1（钩子镜，画面以 @图片1 为基准）");
    expect(prompt).toContain("[3-8秒] 镜头2（演示镜，画面以 @图片2 为基准）");
    expect(prompt).toContain("[8-12秒] 镜头3（转化镜，画面以 @图片3 为基准）");
    expect(prompt).toContain("总时长约 12 秒，共 3 个镜头");
  });

  it("台词走官方 {} 括号语法进段落；无台词镜头明确只留环境音", () => {
    expect(prompt).toContain("{就这玩意儿救了我的钱包}");
    expect(prompt).toContain("{链接挂这了}");
    expect(prompt).toContain("（无台词，只保留环境音与动作声）");
  });

  it("全局块：一致性 + 口语说话方式 + 无字幕水印 + 官方音频负控", () => {
    expect(prompt).toContain("同一人物");
    expect(prompt).toContain("逐字说出");
    expect(prompt).toContain("不出现任何字幕");
    // 官方负向通道只覆盖字幕与音频：bgm 交给合成器权威层
    expect(prompt).toContain("无bgm");
  });

  it("素材绑定段：无 sheet 时 @图片1..N 顺序声明为关键帧", () => {
    expect(prompt).toContain("素材对应：@图片1 至 @图片3 依次为镜头1至镜头3的关键帧");
  });

  it("质感行默认带真实手机直出（全正向措辞）；realism:false 时不出现", () => {
    expect(prompt).toContain("真实手机直出质感");
    expect(prompt).toContain("保留毛孔细节");
    const styled = buildStoryboardFilmPrompt(zhShots, undefined, undefined, { realism: false });
    expect(styled).not.toContain("真实手机直出质感");
  });

  it("唯一具名角色时台词归属到角色名", () => {
    const withCast = buildStoryboardFilmPrompt(zhShots, [{ name: "小夏", appearance: "邻家" } as never]);
    expect(withCast).toContain("小夏对着镜头自然说话");
  });

  it("脚本里的运镜逐段带进整片（有才带，空 camera 不出现残段）", () => {
    const withCam = buildStoryboardFilmPrompt([
      mkShot({ shotId: 1, camera: "缓慢推近", voiceover: "开场" }),
      mkShot({ shotId: 2, camera: "", voiceover: "" }),
    ]);
    expect(withCam).toContain("运镜：缓慢推近。");
    // 第二镜没有运镜 → 不该出现空的「运镜：」残段
    expect(withCam.match(/运镜：/g)?.length).toBe(1);
  });
});

describe("英文整片 prompt（台词无中文时整体切英文）", () => {
  const enShots: Shot[] = [
    mkShot({ shotId: 1, type: "hook", duration: 6, description: "kitchen talking head", voiceover: "This thing saved my wallet" }),
    mkShot({ shotId: 2, type: "demo", duration: 6, description: "pouring coffee", voiceover: "" }),
  ];
  const prompt = buildStoryboardFilmPrompt(enShots);

  it("@ImageN 引用 + 逐字口播说明 + 时间段 + 台词语言声明", () => {
    expect(prompt).toContain("[0-6s] Shot 1 (hook shot, framing follows @Image1)");
    expect(prompt).toContain("Dialogue (spoken verbatim): {This thing saved my wallet}");
    expect(prompt).toContain("(no dialogue — ambient and action sounds only)");
    // 官方要求非中文台词显式声明语言
    expect(prompt).toContain("Dialogue language: English.");
    expect(prompt).toContain("Reference mapping: @Image1 through @Image2");
    expect(prompt).not.toContain("镜头");
  });

  it("英文段落同样带运镜", () => {
    const withCam = buildStoryboardFilmPrompt([
      mkShot({ shotId: 1, description: "kitchen", camera: "slow push-in", voiceover: "Hi" }),
    ]);
    expect(withCam).toContain("Camera: slow push-in. ");
  });
});

describe("定妆参考位（characterSheet 序号偏移）", () => {
  it("sheet 领跑参考数组：@图片1=定妆照声明，分镜引用整体 +1，绑定段同步偏移", () => {
    const prompt = buildStoryboardFilmPrompt(zhShots, undefined, { characterSheet: true });
    expect(prompt).toContain("@图片1 是出镜人物的四视图定妆照");
    expect(prompt).toContain("镜头1（钩子镜，画面以 @图片2 为基准）");
    expect(prompt).toContain("镜头3（转化镜，画面以 @图片4 为基准）");
    expect(prompt).not.toContain("画面以 @图片1 为基准");
    expect(prompt).toContain("素材对应：@图片1 是出镜人物定妆照（仅作身份参考）；@图片2 至 @图片4");
  });

  it("无 sheet 时不出现定妆声明，分镜仍从 @图片1 起", () => {
    const prompt = buildStoryboardFilmPrompt(zhShots);
    expect(prompt).not.toContain("定妆照");
    expect(prompt).toContain("画面以 @图片1 为基准");
  });
});

describe("台词密度检查（官方口型漂移预防，只拦极端超载）", () => {
  it("中文按 5 字/秒上限：正常台词不报警，塞爆的报警并给出计数", () => {
    // 3 秒 × 5 = 15 字上限；「就这玩意儿救了我的钱包」11 个可读字符 → 不报警
    expect(dialogueDensityWarnings(zhShots)).toEqual([]);
    const stuffed = [
      mkShot({ shotId: 1, duration: 2, voiceover: "这一句话实在是太长了根本不可能在两秒钟之内自然说完它" }),
    ];
    const warns = dialogueDensityWarnings(stuffed);
    expect(warns).toHaveLength(1);
    expect(warns[0].index).toBe(0);
    expect(warns[0].limit).toBe(10);
    expect(warns[0].count).toBeGreaterThan(10);
  });

  it("英文按 2.6 词/秒上限；无台词与零时长镜头跳过", () => {
    const en = [
      mkShot({ shotId: 1, duration: 2, description: "kitchen", voiceover: "this is way way too many words to say naturally in two short seconds honestly" }),
      mkShot({ shotId: 2, duration: 0, description: "kitchen", voiceover: "ignored" }),
      mkShot({ shotId: 3, duration: 3, description: "kitchen", voiceover: "" }),
    ];
    const warns = dialogueDensityWarnings(en);
    expect(warns).toHaveLength(1);
    expect(warns[0].limit).toBe(6);
  });
});

describe("超长脚本的时间轴缩放", () => {
  it("原始 40 秒按比例压进 30 秒，最后一段结尾恰好等于总时长", () => {
    const long: Shot[] = [
      mkShot({ shotId: 1, duration: 20, voiceover: "上半场" }),
      mkShot({ shotId: 2, duration: 20, voiceover: "下半场" }),
    ];
    const prompt = buildStoryboardFilmPrompt(long);
    expect(prompt).toContain("[0-15秒] 镜头1");
    expect(prompt).toContain("[15-30秒] 镜头2");
  });
});

describe("多角色说话人归属与参考绑定纪律", () => {
  const twoCast: ScriptCharacter[] = [
    { id: "char_a", name: "小美", gender: "female", persona: "毒舌闺蜜", appearance: "32岁低马尾，日常淡妆，浅色居家服" },
    { id: "char_b", name: "大壮", gender: "male", persona: "嘴硬心软", appearance: "30岁短发，格子衬衫" },
  ];
  const shots = [
    mkShot({ shotId: 1, type: "hook", voiceover: "你这纸巾一擦就破？", characterId: "char_a" }),
    mkShot({ shotId: 2, type: "demo", voiceover: "那你试试这个。", characterId: "char_b" }),
    mkShot({ shotId: 3, type: "cta", voiceover: "链接放这了。" }),
  ] as Shot[];

  it("双角色：人物设定块列全员外观 + 方向词约定 + 台词行按角色归属（带一句短锚）", () => {
    const p = buildStoryboardFilmPrompt(shots, twoCast);
    expect(p).toContain("人物设定（下文提到角色一律用角色名指代");
    expect(p).toContain("左/右一律指画面方向");
    expect(p).toContain("小美（32岁低马尾，日常淡妆，浅色居家服）");
    expect(p).toContain("由小美（32岁低马尾）说出）：{你这纸巾一擦就破？}");
    expect(p).toContain("由大壮（30岁短发）说出）：{那你试试这个。}");
    // 旁白镜（无 characterId）不归属到任何角色
    expect(p).toContain("台词（逐字说出）：{链接放这了。}");
    // 多角色时全局说话行改为「按标注角色说出」
    expect(p).toContain("由该镜标注的角色自然说出台词");
  });

  it("双角色 + 定妆照：声明后跟背景剥离句（不得带入影棚灰底/分格）", () => {
    const p = buildStoryboardFilmPrompt(shots, twoCast, { characterSheet: true });
    expect(p).toContain("不得把定妆照的浅灰影棚背景、四格分格或边框带进任何镜头画面");
  });

  it("单角色不回归：仍走 soloName 说话行，台词行不加归属短锚", () => {
    const solo: ScriptCharacter[] = [{ id: "char_a", name: "小美", gender: "female", persona: "", appearance: "32岁低马尾" }];
    const p = buildStoryboardFilmPrompt(shots.slice(0, 1), solo);
    expect(p).toContain("小美对着镜头自然说话");
    expect(p).toContain("台词（逐字说出）：{你这纸巾一擦就破？}");
    expect(p).not.toContain("由小美");
    // 单角色也有人物设定块（外观锚仍有跨镜价值）
    expect(p).toContain("人物设定（下文提到角色一律用角色名指代");
  });

  it("单角色 + 定妆照：声明句点名该角色", () => {
    const solo: ScriptCharacter[] = [{ id: "char_a", name: "小美", gender: "female", persona: "", appearance: "32岁低马尾" }];
    const p = buildStoryboardFilmPrompt(shots.slice(0, 1), solo, { characterSheet: true });
    expect(p).toContain("@图片1 是小美的四视图定妆照");
  });

  it("英文脚本：cast 块与逐行归属走英文", () => {
    const enShots = [
      mkShot({ shotId: 1, description: "girl reacts", camera: "push in", voiceover: "This tissue tears instantly?", characterId: "char_a" }),
      mkShot({ shotId: 2, description: "guy demos", camera: "follow", voiceover: "Try this one.", characterId: "char_b" }),
    ] as Shot[];
    const enCast: ScriptCharacter[] = [
      { id: "char_a", name: "Mia", gender: "female", persona: "", appearance: "early 30s, low ponytail, light makeup" },
      { id: "char_b", name: "Ben", gender: "male", persona: "", appearance: "30s, short hair, plaid shirt" },
    ];
    const p = buildStoryboardFilmPrompt(enShots, enCast);
    expect(p).toContain("Cast (refer to characters strictly by these names");
    expect(p).toContain("spoken verbatim by Mia (early 30s");
    expect(p).toContain("the character named on that shot speaks the line verbatim");
  });
});

describe("referenceQuotaCheck（付费前参考图配额闸）", () => {
  it("Seedance r2v 上限 9：9 张过、10 张拦（9 关键帧 + 1 定妆照的经典溢出）", async () => {
    const { referenceQuotaCheck } = await import("@/lib/storyboard-film");
    expect(referenceQuotaCheck(9, "bytedance/seedance-2.5/reference-to-video")).toEqual({ ok: true, count: 9, limit: 9 });
    expect(referenceQuotaCheck(10, "bytedance/seedance-2.5/reference-to-video")).toEqual({ ok: false, count: 10, limit: 9 });
    expect(referenceQuotaCheck(10, "bytedance/seedance-2.0-mini/reference-to-video").ok).toBe(false);
  });
  it("无已知上限的模型不拦（拿不准就放行）", async () => {
    const { referenceQuotaCheck } = await import("@/lib/storyboard-film");
    expect(referenceQuotaCheck(99, "some/unknown-model")).toEqual({ ok: true, count: 99 });
    expect(referenceQuotaCheck(99, "minimax/h3/reference-to-video").ok).toBe(true);
  });
});

/**
 * Model resolution + duration fit (issue #28). The film pass silently swapped the configured
 * model for the flagship fallback and clamped only to the generic 30s cap, so users were billed
 * on a model they never chose, and short-ceiling models returned quietly truncated films.
 */
describe("一键整片：模型解析与时长适配", () => {
  it("resolveFilmModel：reference-to-video 模型原样保留，其余回退并记录被替换的模型", () => {
    expect(resolveFilmModel("alibaba/wan-3.0/reference-to-video")).toEqual({
      model: "alibaba/wan-3.0/reference-to-video",
    });
    expect(resolveFilmModel("bytedance/seedance-2.0/text-to-video")).toEqual({
      model: FILM_FALLBACK_MODEL,
      swappedFrom: "bytedance/seedance-2.0/text-to-video",
    });
    // nothing configured: fallback with no swap to report
    expect(resolveFilmModel(undefined)).toEqual({ model: FILM_FALLBACK_MODEL });
    expect(resolveFilmModel("   ")).toEqual({ model: FILM_FALLBACK_MODEL });
  });

  it("resolveFilmModel（issue #59）：开启 allowCustomPassthrough 时原样保留自定义中转别名，关闭或空值仍回退", () => {
    expect(resolveFilmModel("seedance-2.5-r2v", { allowCustomPassthrough: true })).toEqual({
      model: "seedance-2.5-r2v",
      customPassthrough: true,
    });
    expect(resolveFilmModel("  wan3.0-video-prime  ", { allowCustomPassthrough: true })).toEqual({
      model: "wan3.0-video-prime",
      customPassthrough: true,
    });
    // Canonical reference-to-video models stay canonical (no passthrough flag needed)
    expect(resolveFilmModel("alibaba/wan-3.0/reference-to-video", { allowCustomPassthrough: true })).toEqual({
      model: "alibaba/wan-3.0/reference-to-video",
    });
    // Blank/missing still falls back to FILM_FALLBACK_MODEL
    expect(resolveFilmModel("   ", { allowCustomPassthrough: true })).toEqual({
      model: FILM_FALLBACK_MODEL,
    });
    expect(resolveFilmModel(null, { allowCustomPassthrough: true })).toEqual({
      model: FILM_FALLBACK_MODEL,
    });
    // Explicit false matches default behavior
    expect(resolveFilmModel("seedance-2.5-r2v", { allowCustomPassthrough: false })).toEqual({
      model: FILM_FALLBACK_MODEL,
      swappedFrom: "seedance-2.5-r2v",
    });
  });

  it("modelMaxSeconds：读模型自己的时长上限，未知模型返回 undefined", () => {
    expect(modelMaxSeconds("bytedance/seedance-2.5/reference-to-video")).toBe(30);
    expect(modelMaxSeconds("minimax/h3/reference-to-video")).toBe(15);
    expect(modelMaxSeconds("who/knows")).toBeUndefined();
  });

  it("filmDurationFit：按所选模型的上限夹取，超出时标记 overflow", () => {
    const long = [mkShot({ shotId: 1, duration: 30 })];
    // Seedance 2.5 renders the full 30s
    expect(filmDurationFit(long, "bytedance/seedance-2.5/reference-to-video")).toEqual({
      seconds: 30,
      scriptSeconds: 30,
      cap: 30,
      overflow: false,
    });
    // H3 stops at 15s: the tail would be cut, so the caller must be told before spending
    expect(filmDurationFit(long, "minimax/h3/reference-to-video")).toEqual({
      seconds: 15,
      scriptSeconds: 30,
      cap: 15,
      overflow: true,
    });
  });

  it("filmRequestSeconds：不传模型时沿用通用 4-30 夹取（向后兼容）", () => {
    expect(filmRequestSeconds([mkShot({ shotId: 1, duration: 45 })])).toBe(FILM_MAX_SECONDS);
    expect(filmRequestSeconds([mkShot({ shotId: 1, duration: 20 })], "minimax/h3/reference-to-video")).toBe(15);
  });

  it("Randian 模型上限：doubao-seedance-2-0-mini 15s、happyhorse-1.1-r2v 10s，25s 脚本自动分两段且每段 ≤15s", () => {
    expect(modelMaxSeconds("doubao-seedance-2-0-mini")).toBe(15);
    expect(modelMaxSeconds("happyhorse-1.1-r2v")).toBe(10);
    const sixShots25s = [3, 4, 4, 5, 5, 4].map((duration, i) => mkShot({ shotId: i + 1, duration }));
    expect(filmDurationFit(sixShots25s, "doubao-seedance-2-0-mini")).toEqual({
      seconds: 15,
      scriptSeconds: 25,
      cap: 15,
      overflow: true,
    });
    const segments = planFilmSegments(sixShots25s, 15);
    expect(segments).toHaveLength(2);
    expect(segments[0].shotIndices).toEqual([0, 1, 2]);
    expect(segments[0].duration).toBe(11);
    expect(segments[1].shotIndices).toEqual([3, 4, 5]);
    expect(segments[1].duration).toBe(14);
    expect(segments.every((s) => s.duration >= 4 && s.duration <= 15)).toBe(true);

    // Discrete-duration model (Kling 5/10/15s) snaps each segment onto supported durations
    const klingSegments = planFilmSegments(sixShots25s, 15, [5, 10, 15]);
    expect(klingSegments.map((s) => s.duration)).toEqual([10, 15]);
  });

  it("planFilmSegments：尾部段不足 4s 时自动从上一段借一镜避免生成超短残段", () => {
    const shots = [5, 5, 5, 2].map((duration, i) => mkShot({ shotId: i + 1, duration }));
    const segs = planFilmSegments(shots, 15);
    expect(segs).toHaveLength(2);
    expect(segs[0].duration).toBe(10);
    expect(segs[1].duration).toBe(7);
  });
});

describe("一键整片：花费预估", () => {
  it("estimateFilmSpend：基准档(480p)下 min=max=单价 x 秒数", () => {
    expect(estimateFilmSpend(0.134, 30, { width: 480, height: 854 })).toEqual({
      unitUsd: 0.134, seconds: 30, minUsd: 4.02, maxUsd: 4.02, tierMultiplier: 1,
    });
  });

  it("estimateFilmSpend：档位按短边判定——竖屏 720p 是 720x1280，不能当成 1080 档", () => {
    // measured 2026-09: Wan 3.0 billed $0.40 for 5s @720p — 2x its $0.04 base rate
    const p720 = estimateFilmSpend(0.04, 5, { width: 720, height: 1280 })!;
    expect(p720.tierMultiplier).toBe(2);
    expect(p720.maxUsd).toBe(0.4);
  });

  it("estimateFilmSpend：高分辨率档按实测倍率放大上限（低报才是危险方向）", () => {
    // measured 2026-09: Seedance 2.5 billed $2.98 for 5s @1080p — 4.45x its $0.134 base rate
    expect(estimateFilmSpend(0.134, 30, { width: 1080, height: 1920 })).toEqual({
      unitUsd: 0.134, seconds: 30, minUsd: 4.02, maxUsd: 18.09, tierMultiplier: 4.5,
    });
    expect(estimateFilmSpend(0.04, 30, { width: 1080, height: 1920 })!.maxUsd).toBe(5.4);
  });

  it("estimateFilmSpend：单价未知时返回 undefined —— 不能把未知当成 0 元", () => {
    expect(estimateFilmSpend(undefined, 30)).toBeUndefined();
    expect(estimateFilmSpend(Number.NaN, 30)).toBeUndefined();
    expect(estimateFilmSpend(-1, 30)).toBeUndefined();
    expect(estimateFilmSpend(0.134, 0)).toBeUndefined();
  });

  it("parseUnitUsd：容忍字符串价与脏值", () => {
    expect(parseUnitUsd("0.134")).toBe(0.134);
    expect(parseUnitUsd(0)).toBe(0);
    expect(parseUnitUsd(undefined)).toBeUndefined();
    expect(parseUnitUsd("")).toBeUndefined();
    expect(parseUnitUsd("免费")).toBeUndefined();
  });
});

describe("多场次连贯拼接音频响度拉平与写实声音引导", () => {
  it("buildSegmentedAudioFilter：正常有声段在 aresample=48000 之前做 -14 LUFS 响度均衡", () => {
    const f = buildSegmentedAudioFilter(1, 12.5, true);
    expect(f).toContain("loudnorm=I=-14:TP=-1.5:LRA=9");
    expect(f.indexOf("loudnorm=I=-14:TP=-1.5:LRA=9")).toBeLessThan(f.indexOf("aresample=48000"));
    expect(f).toContain("aformat=channel_layouts=stereo");
    expect(f).toContain("afade=t=in:st=0:d=0.02");
    expect(f).toContain("afade=t=out:st=12.480:d=0.02");
    expect(f.endsWith("[a1]")).toBe(true);
  });

  it("buildSegmentedAudioFilter：无声段补 48k 立体声静音轨，极短段(<0.5s)跳过 loudnorm", () => {
    expect(buildSegmentedAudioFilter(0, 5, false)).toBe(
      "anullsrc=r=48000:cl=stereo,atrim=duration=5.000,asetpts=PTS-STARTPTS[a0]",
    );
    const short = buildSegmentedAudioFilter(2, 0.3, true);
    expect(short).not.toContain("loudnorm");
    expect(short).toContain("aresample=48000");
  });

  it("buildStoryboardFilmPrompt：包含物理接触声引导与前中后景写实层次", () => {
    const p = buildStoryboardFilmPrompt(zhShots, undefined, { productImage: true });
    expect(p).toContain("物理动作同步带有自然克制的真实接触声");
    expect(p).toContain("前中后景层次分明");
    expect(p).toContain("1:1 严格还原");
  });

  it("45-60s 多场次连贯接拍：第 3/4 场同时锁定开篇锚点 + 上场尾帧 + 跨场声线与衔接词", () => {
    const shots60 = Array.from({ length: 9 }, (_, i) =>
      mkShot({ shotId: i + 1, duration: i < 6 ? 7 : 6, description: `第${i + 1}镜画面`, voiceover: `第${i + 1}句台词` }),
    );
    const segs = planFilmSegments(shots60, 15);
    expect(segs.length).toBeGreaterThanOrEqual(4);
    expect(segs.every((s) => s.duration >= 4 && s.duration <= 15)).toBe(true);

    const p = buildStoryboardFilmPrompt(
      segs[2].shots,
      undefined,
      { productImage: true, openingAnchor: true, previousTail: true },
      {
        targetSeconds: segs[2].duration,
        sceneContext: {
          sceneIndex: 3,
          sceneCount: segs.length,
          previousShotSummary: "主角刚拆开包装递向镜头",
          previousLastLine: "你看看这个分量实不实在",
          nextSceneHint: "结尾笑着指左下角小黄车",
        },
      },
    );
    expect(p).toContain("@图片1 是核心商品实拍原图");
    expect(p).toContain("@图片2 是第1场真实成片视觉锚点");
    expect(p).toContain("@图片3 是上一场成片的真实尾帧");
    expect(p).toContain("跨场连贯接拍（第 3/");
    expect(p).toContain("严禁改变说话人声线与语速");
    expect(p).toContain("你看看这个分量实不实在");
    expect(p).toContain("场尾衔接要求");
    expect(p).toContain("结尾笑着指左下角小黄车");
    expect(p).toContain("画面以 @图片4 为基准");
  });

  it("方案 A 90s 上限（容错 95s）：12 镜 90s 脚本分段在每场 4-15s 内，且在硬切/场景切换边界智能不传旧尾帧", () => {
    expect(FILM_TARGET_MAX_SECONDS).toBe(90);
    expect(FILM_SEGMENTED_MAX_SECONDS).toBe(95);

    const shots90: Shot[] = [
      mkShot({ shotId: 1, duration: 7, sceneId: "s1_room", sceneRole: "main", continuity: "hard_cut", description: "外星人冷蓝光开场" }),
      mkShot({ shotId: 2, duration: 8, sceneId: "s1_room", sceneRole: "main", continuity: "continue", description: "同房间继续对话" }),
      mkShot({ shotId: 3, duration: 7, sceneId: "s2_shop", sceneRole: "cutaway", continuity: "hard_cut", description: "硬切水果店反差案例" }),
      mkShot({ shotId: 4, duration: 8, sceneId: "s2_shop", sceneRole: "cutaway", continuity: "continue", description: "水果店老板摊手" }),
      mkShot({ shotId: 5, duration: 8, sceneId: "s3_macro", sceneRole: "visualization", continuity: "hard_cut", description: "樱桃果皮微距全息扫描" }),
      mkShot({ shotId: 6, duration: 7, sceneId: "s1_room", sceneRole: "main", continuity: "return", description: "切回主场景对话" }),
      mkShot({ shotId: 7, duration: 8, sceneId: "s1_room", sceneRole: "product", continuity: "continue", description: "手掰果肉爆汁" }),
      mkShot({ shotId: 8, duration: 7, sceneId: "s4_warehouse", sceneRole: "cutaway", continuity: "hard_cut", description: "源头冷链仓库直发" }),
      mkShot({ shotId: 9, duration: 8, sceneId: "s1_room", sceneRole: "reaction", continuity: "return", description: "真香表情特写" }),
      mkShot({ shotId: 10, duration: 7, sceneId: "s1_room", sceneRole: "product", continuity: "continue", description: "满碗展示" }),
      mkShot({ shotId: 11, duration: 8, sceneId: "s1_room", sceneRole: "main", continuity: "continue", description: "双人互动" }),
      mkShot({ shotId: 12, duration: 7, sceneId: "s1_room", sceneRole: "main", continuity: "continue", description: "结尾促单" }),
    ];

    expect(filmTotalSeconds(shots90)).toBe(90);
    expect(shouldUsePreviousTail(shots90[0], shots90[1])).toBe(true); // same scene continue
    expect(shouldUsePreviousTail(shots90[1], shots90[2])).toBe(false); // hard_cut to cutaway
    expect(shouldUsePreviousTail(shots90[4], shots90[5])).toBe(false); // return from visualization
    expect(detectFilmVisualStyle(shots90)).toBe("cinematic");

    const segs = planFilmSegments(shots90, 15);
    expect(segs.length).toBeGreaterThanOrEqual(6);
    expect(segs.every((s) => s.duration >= 4 && s.duration <= 15)).toBe(true);

    const cutPrompt = buildStoryboardFilmPrompt(
      [shots90[2], shots90[3]],
      undefined,
      { productImage: true, previousTail: false },
      {
        targetSeconds: 15,
        sceneContext: {
          sceneIndex: 2,
          sceneCount: segs.length,
          isSceneCut: true,
          previousLastLine: "我先带你看看别人怎么挑",
        },
      },
    );
    expect(cutPrompt).toContain("跨场跳切叙事");
    expect(cutPrompt).toContain("严禁把上一场旧房间强行拖进新画面");
    expect(cutPrompt).toContain("电影级商业广告摄影质感");
  });
});
