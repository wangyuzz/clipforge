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
 * Detect whether a script spans multiple visual spaces (distinct sceneIds, explicit
 * cutaway/visualization B-roll shots, hard cuts, or >9 shots). Multi-scene scripts
 * should generate isolated full-resolution 9:16 keyframes per shot instead of squeezing
 * different locations into one 3x3 grid (where neighboring cells bleed the same room/curtain).
 */
export function isMultiSceneStoryboard(shots: Shot[]): boolean {
  if (shots.length > GRID_MAX_SHOTS) return true;
  const distinctSceneIds = new Set(
    shots.map((s) => (s.sceneId ?? "").trim()).filter(Boolean),
  );
  if (distinctSceneIds.size > 1) return true;
  return shots.some(
    (s) => s.sceneRole === "cutaway" || s.sceneRole === "visualization",
  );
}

/** Detect whether a script calls for cinematic commercial lighting rather than raw phone texture. */
export function isCinematicStoryboard(
  shots: Shot[],
  characters?: ScriptCharacter[] | null,
): boolean {
  const combinedText = [
    ...shots.map((s) => `${s.description ?? ""} ${s.prompt ?? ""}`),
    ...(characters ?? []).map((c) => `${c.name ?? ""} ${c.appearance ?? ""}`),
  ].join(" ");
  if (CINEMATIC_CUES_RE.test(combinedText)) return true;
  return shots.some((s) => s.sceneRole === "visualization" || s.sceneRole === "cutaway");
}

/**
 * Build an isolated full-resolution 9:16 keyframe prompt for a single shot inside a
 * multi-scene storyboard. Keeps protagonist likeness & product appearance strictly locked
 * while allowing cutaway / visualization / new-scene shots to break completely free from
 * the main room's backdrop and lighting.
 */
export function buildStandaloneShotKeyframePrompt(
  shot: Shot,
  index: number,
  total: number,
  characters?: ScriptCharacter[] | null,
  refs?: {
    characterAnchor?: boolean;
    productImage?: boolean;
    sameSpaceAsAnchor?: boolean;
    isCinematic?: boolean;
  },
): string {
  const label = SHOT_TYPE_LABELS[String(shot.type)] ?? "分镜";
  const roleLabel = shot.sceneRole ? (SCENE_ROLE_LABELS[shot.sceneRole] ?? shot.sceneRole) : "";
  const isCutaway = shot.sceneRole === "cutaway";
  const isVisual = shot.sceneRole === "visualization";
  const isProductMacro = shot.sceneRole === "product";
  const isCinematic = refs?.isCinematic ?? isCinematicStoryboard([shot], characters);

  const visibleIds = shot.visibleCharacterIds?.length
    ? new Set(shot.visibleCharacterIds)
    : shot.characterId && !isCutaway && !isVisual
      ? new Set([shot.characterId])
      : null;
  const relevantCast = (characters ?? []).filter((c) => {
    if (!c.name) return false;
    if (visibleIds) return visibleIds.has(c.id);
    if (isCutaway || isVisual) return false;
    return true;
  });
  const castText = relevantCast
    .map((c) => `${c.name}（${c.appearance ?? ""}）`)
    .filter(Boolean)
    .join("；");

  const refLines: string[] = [];
  let refIdx = 0;
  if (refs?.characterAnchor) {
    refIdx += 1;
    refLines.push(
      refs.sameSpaceAsAnchor
        ? `第 ${refIdx} 张参考图是本片主角与主场景参考——请严格锁定同一人物脸型、发型、服装以及该主场景的空间布置与光影基调，但按本镜景别与机位重新构图（绝不要把参考图的灰底、分格或静态摆拍直接照搬）。`
        : `第 ${refIdx} 张参考图仅作主角身份参考——请严格锁定同一人物脸型、发型与服装，但必须彻底更换为本镜描述的新场景空间与新光线氛围，严禁把参考图的旧房间背景、窗帘或桌子带入本画面！`,
    );
  }
  if (refs?.productImage) {
    refIdx += 1;
    refLines.push(
      `第 ${refIdx} 张参考图是核心商品实拍原图——画面中出现的商品必须 1:1 严格还原其外观、配色、包装与原有品牌印字；彻底去除原图中可能存在的电商促销贴纸、价格文字或边框，让商品自然融入本镜的真实场景与光线。`,
    );
  }

  const sceneIsolationRule = isCutaway
    ? `跨场景反差插播硬要求：这是一张独立现实场景的反差案例/B-roll 画面，必须呈现全新的地点、人物/环境与强烈电影感氛围，绝不要出现其他镜头的书桌或旧房间！`
    : isVisual
      ? `视觉冲击/特效隐喻硬要求：大胆运用电影级戏剧光影、微距景深、动态粒子/全息或对比构图制造第一眼冲击力，不要平淡无奇的固定桌拍！`
      : isProductMacro
        ? `商品实证特写硬要求：以高清晰度微距/近景展现商品真实质感、纹理、水珠/光泽与可信细节，采用中性准确商品主光确保颜色完全真实不偏色。`
        : "";

  const qualityLine = isCinematic
    ? `电影级商业广告摄影质感：清晰通透的电影调色与冷暖光影对比，轮廓光与浅景深层次分明，暗部有细节高光自然过渡，绝不发灰发雾或显廉价感。`
    : relevantCast.length > 0
      ? `${REAL_FACE_CONSTRAINT.zh}。${UGC_FIRST_FRAME_RULES}`
      : `真实商业实拍质感：光线立体通透、材质纹理与阴影物理准确，绝无抠图悬浮感。`;

  return [
    `竖屏 9:16 电影级高清单帧分镜关键帧（第 ${index + 1}/${total} 镜 · ${label}${roleLabel ? ` · ${roleLabel}` : ""}${shot.sceneId ? ` · 场景:${shot.sceneId}` : ""}），画面为动作即将展开前一瞬充满张力的定格。`,
    ...refLines,
    sceneIsolationRule,
    castText ? `本镜出镜人物：${castText}。` : "",
    `中文画面内容：${shot.description ?? ""}`,
    shot.camera ? `机位与景别：${shot.camera}` : "",
    shot.prompt ? `英文构图与细节参考：${shot.prompt}` : "",
    qualityLine,
    `硬性要求：单幅完整 9:16 竖屏画面（绝不画多格拼图）；画面纯净，绝不出现任何字幕、文字、价格标签、箭头、水印或边框。`,
  ]
    .filter(Boolean)
    .join("\n");
}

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
