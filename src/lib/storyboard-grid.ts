/**
 * 3x3 storyboard grid — single-image consistency anchoring for multi-shot videos.
 *
 * Why: chained keyframes and text appearance anchors fight identity drift shot by
 * shot; a storyboard GRID kills it at the source — one generation renders all
 * shots in one image, so the person, outfit, room and light are physically the
 * same pixels-era subject in every cell. Each cell is then cropped out and saved
 * as that shot's keyframe, and the existing i2v pass animates them.
 *
 * Geometry trick: a 3x3 grid at 9:16 overall yields cells that are each exactly
 * 9:16 — the cropped cells drop straight into our vertical pipeline.
 *
 * Pure functions (prompt building + crop geometry); the route does the I/O.
 */
import type { Shot, ScriptCharacter } from "@/lib/db/schema";
import { REAL_FACE_CONSTRAINT, UGC_FIRST_FRAME_RULES } from "@/lib/presenters";

export const GRID_ROWS = 3;
export const GRID_COLS = 3;
export const GRID_MAX_SHOTS = GRID_ROWS * GRID_COLS;

/** Shot-type label used in per-cell prompt lines (bilingual not needed: grid prompt is zh-first). */
const SHOT_TYPE_LABELS: Record<string, string> = {
  hook: "钩子镜",
  pain_point: "痛点镜",
  product_reveal: "商品镜",
  demo: "演示镜",
  social_proof: "背书镜",
  cta: "转化镜",
};

const SCENE_ROLE_LABELS: Record<string, string> = {
  main: "主场景",
  cutaway: "案例插播/切换新场景",
  product: "商品实证特写",
  visualization: "视觉冲击/特效隐喻",
  reaction: "情绪特写",
};

const CINEMATIC_CUES_RE =
  /(外星|科幻|全息|飞船|光束|反转|电影|霓虹|悬疑|微距光|轮廓光|冷暖对比|金色|粒子|实验室|alien|sci-fi|hologram|cinematic|neon|dramatic lighting)/i;

/**
 * Build the one-shot 3x3 storyboard-grid image prompt: identity/product lock +
 * per-cell scene-aware directives (supports multi-scene jump cuts & B-roll cutaways
 * when the script uses distinct sceneIds/sceneRoles, while keeping legacy single-room
 * continuity when shots share one scene).
 */
export function buildStoryboardGridPrompt(
  shots: Shot[],
  characters?: ScriptCharacter[] | null,
  refs?: { characterSheet?: boolean; productImage?: boolean }
): string {
  const cells = shots.slice(0, GRID_MAX_SHOTS);
  const cast = (characters ?? [])
    .map((c) => `${c.name}：${c.appearance}`)
    .filter(Boolean)
    .join("；");

  const distinctSceneIds = new Set(
    cells.map((s) => (s.sceneId ?? "").trim()).filter(Boolean),
  );
  const hasMultiScene =
    distinctSceneIds.size > 1 ||
    cells.some((s) => s.sceneRole === "cutaway" || s.sceneRole === "visualization" || s.continuity === "hard_cut");

  const combinedText = [
    ...cells.map((s) => `${s.description ?? ""} ${s.prompt ?? ""}`),
    ...(characters ?? []).map((c) => `${c.name ?? ""} ${c.appearance ?? ""}`),
  ].join(" ");
  const isCinematic = CINEMATIC_CUES_RE.test(combinedText);

  const cellLines = cells.map((s, i) => {
    const label = SHOT_TYPE_LABELS[String(s.type)] ?? "分镜";
    const sceneTags = [
      s.sceneId ? `场景:${s.sceneId}` : "",
      s.sceneRole ? (SCENE_ROLE_LABELS[s.sceneRole] ?? s.sceneRole) : "",
    ].filter(Boolean);
    const tagText = sceneTags.length > 0 ? ` [${sceneTags.join(" / ")}]` : "";
    return `第 ${i + 1} 格（${label}）${tagText}：${s.description}`;
  });

  // reference-image contract: the images array order is [character sheet?, product photo?],
  // so the prompt cites them by position (field-proven with gpt-image-2/edit)
  const refLines: string[] = [];
  if (refs?.characterSheet || refs?.productImage) {
    let n = 0;
    if (refs.characterSheet) {
      n += 1;
      refLines.push(
        `第 ${n} 张参考图是出镜人物的四视图定妆照——凡出现主角的格子中，人物脸型、发型、体型与服装必须与其完全一致（定妆照只作人物参考，不作为分镜画面）。人物需自然融入各格自身的场景与光线，不得把定妆照的浅灰影棚背景、四格分格或边框带进任何一格。`
      );
    }
    if (refs.productImage) {
      n += 1;
      refLines.push(
        `第 ${n} 张参考图是商品实拍图——凡出现商品的格子中，商品本体外观、配色、包装与原有品牌印字必须与其完全一致；仅提取商品本体，彻底去除参考图中可能存在的电商促销文字、价格标签、边框、店铺名称或水印，让商品自然融入各格自身的真实场景与光影。`
      );
    }
  }

  const hasPeople = Boolean(
    refs?.characterSheet ||
      (characters && characters.length > 0) ||
      cells.some((s) => Boolean(s.characterId))
  );

  const consistencyLine = hasPeople
    ? hasMultiScene
      ? `分层一致性（最重要）：① 人物与商品强锁定——凡主角出镜的格子保持同一人物、同一发型与同一身衣服，商品外观全程严格一致；② 多场景大胆切换——相同场景编号的格子复用同一房间与布光，标注为不同场景编号或「案例插播/视觉冲击/商品特写」的格子必须彻底切换独立场地、机位景别与冷暖光影氛围，绝不把九格都画成同一个房间同一张桌子！`
      : `全局一致性（最重要）：九格是同一支视频的分镜——同一人物、同一发型与同一身衣服、同一房间、同一光线方向与色调，道具与商品在各格间保持完全一致，但相邻格必须变换景别（中景/近景/微距特写）与机位角度，避免画面单调重复。`
    : hasMultiScene
      ? `分层一致性（最重要）：九格是同一支视频的分镜——商品本体外观与包装全程严格一致，但不同场景编号与插播/特写格必须切换独立场景空间、景别尺度与光影层次，展现丰富的画面跳动感。`
      : `全局一致性（最重要）：九格是同一支纯商品/场景视频的分镜——同一商品本体、同一包装外观与配色、统一真实光影色调，全程不强行插入无关人脸，但每格切换不同景别、机位角度与展示细节。`;

  const qualityLines = isCinematic
    ? [
        `电影级摄影质感：克制高级的电影调色与清晰冷暖光影对比（主体轮廓光清晰、浅景深层次分明、暗部有细节高光自然过渡），画面锐利通透，绝不发灰发雾或显廉价手机糊感；商品特写使用中性准确主光保证真实色泽与材质纹理。`,
      ]
    : hasPeople
      ? [REAL_FACE_CONSTRAINT.zh + "。", UGC_FIRST_FRAME_RULES]
      : [
          `商品与静物实拍真实感：真实自然光或柔和商业棚拍光，材质纹理、水珠、反光与阴影物理准确；不生成廉价电商贴纸背景或悬浮抠图感。`,
        ];

  return [
    `一张 ${GRID_ROWS}x${GRID_COLS} 等分九宫格分镜图，整图 9:16 竖版，格与格之间只留极细的白色分隔缝。`,
    consistencyLine,
    ...refLines,
    cast ? `人物设定（仅在明确需要主角出镜的格子出现，案例插播/纯商品微距格无需强塞主角）：${cast}。` : "",
    `各格内容（每格是一个独立镜头的画面，构图按竖屏 9:16 设计；每格都是该镜动作即将开始前一瞬的定格，姿态里留着正要发生的势能）：`,
    ...cellLines,
    ...qualityLines,
    `硬性要求：严格等分九宫格；画面里不出现任何文字、字幕、价格标签、箭头动效、编号、水印或边框装饰；每格都是完整可独立使用的镜头画面。`,
  ]
    .filter(Boolean)
    .join("\n");
}

export interface GridCell {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Crop rectangles for the grid cells, inset by `insetRatio` of the cell size on
 * every edge — generated grids never have pixel-perfect gutters, so a small
 * inset (default 2%) trims the seam residue instead of keeping it as a border.
 * Row-major order (left→right, top→bottom) matching the prompt's cell numbering.
 */
export function computeGridCells(
  width: number,
  height: number,
  opts: { rows?: number; cols?: number; insetRatio?: number } = {}
): GridCell[] {
  const rows = opts.rows ?? GRID_ROWS;
  const cols = opts.cols ?? GRID_COLS;
  const inset = opts.insetRatio ?? 0.02;
  const cellW = width / cols;
  const cellH = height / rows;
  const dx = cellW * inset;
  const dy = cellH * inset;
  const cells: GridCell[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cells.push({
        x: Math.round(c * cellW + dx),
        y: Math.round(r * cellH + dy),
        w: Math.round(cellW - 2 * dx),
        h: Math.round(cellH - 2 * dy),
      });
    }
  }
  return cells;
}
