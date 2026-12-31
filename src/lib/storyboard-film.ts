/**
 * Storyboard film — "grid to full film" (九宫格→一键整片).
 *
 * Field-proven flow (2026-08 real-product test): feed the storyboard grid's
 * cropped cells as reference images into Seedance 2.5 reference-to-video with a
 * timecoded multi-shot prompt (@ImageN cites shot N's keyframe, dialogue is
 * assigned per segment) — the model cuts natively between shots, keeps the
 * person/product consistent across cuts, and speaks the lines verbatim with
 * continuous audio. One generation replaces N i2v calls + concat, and the
 * soundtrack never has splice seams.
 *
 * Pure functions only (prompt building + duration math); the route does the I/O.
 */
import type { Shot, ScriptCharacter } from "@/lib/db/schema";
import { stripPauseMarks } from "@/lib/voice-markup";
import { getVideoParamSpec } from "@/lib/providers/atlas-video-params";
import { getVideoModelCapabilities } from "@/lib/model-capabilities";
import { getVideoModelSpec, pickSupportedDuration, type VideoModelSpec } from "@/lib/randian";

const RANDIAN_VIDEO_MODEL_RE =
  /^(?:doubao-seedance|kling-|minimax-h\d|wan\d|happywan|happyhorse|magi-|pixverse-|kimi-k3-video)/i;

/** Seedance 2.5 single-call duration bounds (schema: integer 4-30 seconds) */
export const FILM_MIN_SECONDS = 4;
export const FILM_MAX_SECONDS = 30;
/** Target ceiling exposed in creation UI (Plan A: up to 90s deep commerce / mini-drama) */
export const FILM_TARGET_MAX_SECONDS = 90;
/** Multi-segment drama-grade film ceiling (90s target + 5s tolerance for LLM rounding) */
export const FILM_SEGMENTED_MAX_SECONDS = 95;
/** Max shots accepted by multi-segment film mode (beyond 9-cell grid, per-shot keyframes still work) */
export const FILM_MAX_SHOTS = 12;

const CINEMATIC_STYLE_RE =
  /(外星|科幻|全息|飞船|光束|反转|电影|霓虹|悬疑|轮廓光|冷暖对比|金色|粒子|实验室|短剧|大片|alien|sci-fi|hologram|cinematic|neon|dramatic)/i;

/**
 * Decide whether the transition from `previousShot` into `currentShot` should carry over
 * the previous segment's physical tail frame (`previousTail`).
 *
 * - Legacy scripts without `sceneId` / `continuity` keep tail-frame chaining for backwards compatibility.
 * - Director-mode scripts with explicit `hard_cut` / `cutaway` / `visualization` or a sceneId switch
 *   intentionally jump to a fresh visual space instead of dragging the old room/table across cuts.
 */
export function shouldUsePreviousTail(
  previousShot: Pick<Shot, "sceneId" | "sceneRole" | "continuity"> | undefined,
  currentShot: Pick<Shot, "sceneId" | "sceneRole" | "continuity"> | undefined,
): boolean {
  if (!previousShot || !currentShot) return false;
  if (currentShot.continuity === "hard_cut" || currentShot.continuity === "match_cut") return false;
  if (currentShot.sceneRole === "cutaway" || currentShot.sceneRole === "visualization") return false;
  if (currentShot.continuity === "return") return false;
  const prevScene = (previousShot.sceneId ?? "").trim();
  const currScene = (currentShot.sceneId ?? "").trim();
  if (prevScene && currScene && prevScene !== currScene) return false;
  return true;
}

/**
 * Infer whether a script should use cinematic lighting/color grading (sci-fi, mini-drama,
 * visual metaphors, luxury macro) instead of raw ungraded phone-footage texture.
 */
export function detectFilmVisualStyle(
  shots: Shot[],
  characters?: ScriptCharacter[] | null,
): "cinematic" | "ugc" {
  const sample = [
    ...shots.map((s) => `${s.description ?? ""} ${s.prompt ?? ""} ${s.sceneRole ?? ""}`),
    ...(characters ?? []).map((c) => `${c.name ?? ""} ${c.appearance ?? ""} ${c.persona ?? ""}`),
  ].join(" ");
  if (CINEMATIC_STYLE_RE.test(sample)) return "cinematic";
  if (shots.some((s) => s.sceneRole === "visualization" || s.sceneRole === "cutaway")) return "cinematic";
  return "ugc";
}

/** Shot-type labels for segment lines, zh/en */
const SHOT_TYPE_LABELS: Record<string, { zh: string; en: string }> = {
  hook: { zh: "钩子镜", en: "hook shot" },
  pain_point: { zh: "痛点镜", en: "pain-point shot" },
  product_reveal: { zh: "商品镜", en: "product shot" },
  demo: { zh: "演示镜", en: "demo shot" },
  social_proof: { zh: "背书镜", en: "social-proof shot" },
  cta: { zh: "转化镜", en: "CTA shot" },
};

const CJK_RE = /[一-鿿]/;

/** Raw total of the script's shot durations in seconds (not clamped) */
export function filmTotalSeconds(shots: Shot[]): number {
  return shots.reduce((sum, s) => sum + (Number.isFinite(s.duration) ? s.duration : 0), 0);
}

/** Fallback model for the one-call film pass, used when the configured model can't take references. */
export const FILM_FALLBACK_MODEL = "bytedance/seedance-2.5/reference-to-video";

export interface FilmModelChoice {
  /** The model that will actually be billed */
  model: string;
  /** The configured model this replaced, when the pipeline had to switch away from it */
  swappedFrom?: string;
  /** True when a custom/relay model alias was kept verbatim via opt-in passthrough (issue #59) */
  customPassthrough?: boolean;
}

/**
 * Resolve the model the film pass will actually bill.
 *
 * The one-call film pass needs a reference-to-video model, so anything else gets replaced by
 * the flagship fallback. That swap used to happen silently in the page handlers, which billed
 * people on a pricier model than the one sitting in their settings (issue #28). It stays a
 * swap — the pass genuinely cannot run without references — but `swappedFrom` makes it
 * reportable, so callers can show it and take consent before any money moves.
 *
 * When `opts?.allowCustomPassthrough` is enabled (issue #59, e.g. third-party video relays that
 * expose non-canonical aliases without `/reference-to-video`), a non-empty configured alias is
 * preserved verbatim and marked with `customPassthrough: true`.
 */
export function resolveFilmModel(
  configured?: string | null,
  opts?: { allowCustomPassthrough?: boolean }
): FilmModelChoice {
  const model = configured?.trim();
  if (model && model.includes("/reference-to-video")) return { model };
  if (opts?.allowCustomPassthrough && model) {
    return { model, customPassthrough: true };
  }
  return { model: FILM_FALLBACK_MODEL, ...(model ? { swappedFrom: model } : {}) };
}

/** The model's own longest single generation, when its schema or Randian spec declares a duration range. */
export function modelMaxSeconds(
  modelId?: string | null,
  videoSpecs?: Record<string, VideoModelSpec>,
): number | undefined {
  const id = modelId?.trim();
  if (!id) return undefined;
  const durations = getVideoParamSpec(id)?.durationEnum;
  if (durations?.length) return Math.max(...durations);
  if (videoSpecs?.[id]?.durations?.length || RANDIAN_VIDEO_MODEL_RE.test(id)) {
    const spec = getVideoModelSpec(id, videoSpecs);
    if (spec.durations.length) return Math.max(...spec.durations);
  }
  return undefined;
}

export interface FilmDurationFit {
  /** Seconds actually submitted */
  seconds: number;
  /** Rounded raw script total */
  scriptSeconds: number;
  /** Upper bound applied: the lower of the film cap and the model's own ceiling */
  cap: number;
  /** The script is longer than this model can render in one call — the tail would be cut */
  overflow: boolean;
}

/**
 * Duration the film pass will request, against a specific model's ceiling.
 *
 * Models differ: Seedance 2.5 renders up to 30s, MiniMax H3 stops at 15s. Clamping only to the
 * generic 30s cap meant a 30s script on a 15s model was snapped down provider-side and came back
 * as a silently truncated film. `overflow` lets callers refuse the spend instead.
 */
export function filmDurationFit(
  shots: Shot[],
  modelId?: string | null,
  videoSpecs?: Record<string, VideoModelSpec>,
): FilmDurationFit {
  const scriptSeconds = Math.round(filmTotalSeconds(shots));
  const cap = Math.min(FILM_MAX_SECONDS, modelMaxSeconds(modelId, videoSpecs) ?? FILM_MAX_SECONDS);
  return {
    seconds: Math.min(cap, Math.max(FILM_MIN_SECONDS, scriptSeconds)),
    scriptSeconds,
    cap,
    overflow: scriptSeconds > cap,
  };
}

export interface FilmSegmentPlan {
  shots: Shot[];
  /** Zero-based indices into the original shots array (used to slice keyframes) */
  shotIndices: number[];
  rawSeconds: number;
  /** Valid integer duration submitted for this segment (<= maxSeconds) */
  duration: number;
}

/**
 * Split a multi-shot script into consecutive segments that each fit within a model's
 * single-call duration ceiling (e.g. 15s for Seedance / Kling / Wan / MiniMax).
 * Single-call scripts return a 1-element array unchanged; longer scripts split on shot
 * boundaries and rebalance the tail so no trailing segment ends up under 4 seconds.
 */
export function planFilmSegments(
  shots: Shot[],
  maxSeconds: number,
  supportedDurations?: number[],
): FilmSegmentPlan[] {
  const cap = Math.max(FILM_MIN_SECONDS, Math.round(maxSeconds));
  const snap = (raw: number) => {
    const clamped = Math.min(cap, Math.max(FILM_MIN_SECONDS, Math.round(raw)));
    if (!supportedDurations?.length) return clamped;
    const allowed = supportedDurations.filter((d) => d <= cap);
    if (!allowed.length) return clamped;
    return pickSupportedDuration(clamped, { resolutions: [], durations: allowed });
  };
  const shotDur = (s: Shot) => (Number.isFinite(s.duration) && s.duration > 0 ? s.duration : 4);
  const totalRaw = shots.reduce((sum, s) => sum + shotDur(s), 0);

  if (shots.length === 0) return [];
  if (Math.round(totalRaw) <= cap) {
    return [{
      shots,
      shotIndices: shots.map((_, i) => i),
      rawSeconds: totalRaw,
      duration: snap(totalRaw),
    }];
  }

  const buckets: { shots: Shot[]; shotIndices: number[]; rawSeconds: number }[] = [];
  for (let i = 0; i < shots.length; i++) {
    const dur = shotDur(shots[i]);
    const current = buckets[buckets.length - 1];
    const prevShot = i > 0 ? shots[i - 1] : undefined;
    // When the current bucket already holds a substantial scene (>= 9s) and the next shot is an
    // explicit hard-cut / scene switch, prefer starting a fresh segment on that natural cut boundary
    // so the cut aligns cleanly with a segment boundary instead of splitting mid-scene.
    const naturalCutBoundary =
      Boolean(current) &&
      current.rawSeconds >= Math.max(8, Math.round(cap * 0.6)) &&
      !shouldUsePreviousTail(prevShot, shots[i]);
    if (current && !naturalCutBoundary && current.rawSeconds + dur <= cap) {
      current.shots.push(shots[i]);
      current.shotIndices.push(i);
      current.rawSeconds += dur;
    } else {
      buckets.push({ shots: [shots[i]], shotIndices: [i], rawSeconds: dur });
    }
  }

  // Rebalance if the final segment is shorter than FILM_MIN_SECONDS and borrowing one shot from
  // the previous segment keeps both within [FILM_MIN_SECONDS, cap].
  if (buckets.length >= 2) {
    const last = buckets[buckets.length - 1];
    const prev = buckets[buckets.length - 2];
    if (last.rawSeconds < FILM_MIN_SECONDS && prev.shots.length >= 2) {
      const movedShot = prev.shots[prev.shots.length - 1];
      const movedIdx = prev.shotIndices[prev.shotIndices.length - 1];
      const movedDur = shotDur(movedShot);
      if (last.rawSeconds + movedDur <= cap && prev.rawSeconds - movedDur >= FILM_MIN_SECONDS) {
        prev.shots.pop();
        prev.shotIndices.pop();
        prev.rawSeconds -= movedDur;
        last.shots.unshift(movedShot);
        last.shotIndices.unshift(movedIdx);
        last.rawSeconds += movedDur;
      }
    }
  }

  return buckets.map((b) => ({
    ...b,
    duration: snap(b.rawSeconds),
  }));
}

export interface FilmSpendEstimate {
  /** USD per second of output, as published by the platform (its cheapest tier) */
  unitUsd: number;
  seconds: number;
  /** unitUsd x seconds — the floor, only reached at the base resolution tier */
  minUsd: number;
  /** what the run bills at the requested tier, using measured tier multipliers */
  maxUsd: number;
  /** 1 at the base tier; >1 where the tier was measured to cost more */
  tierMultiplier: number;
}

export interface FilmPreview {
  previewKey: string;
  prompt: string;
  model: string;
  swappedFrom?: string;
  customPassthrough?: boolean;
  platform: string;
  width: number;
  height: number;
  seconds: number;
  shotCount: number;
  scriptSeconds: number;
  modelMaxSeconds: number;
  durationOverflow: boolean;
  /** Number of auto-stitched segments when the script exceeds one model call (1 or omitted = single call) */
  segmentCount?: number;
  segmentDurations?: number[];
  referenceImages: number;
  referenceQuota: ReferenceQuotaCheck;
  dialogueWarnings: DialogueDensityWarning[];
  estimate?: FilmSpendEstimate;
}

/**
 * Cost multiplier over the published base rate, by resolution tier.
 *
 * Providers price resolution tiers as separate products, but the catalog publishes ONE
 * base_price per model — the cheapest tier. Measured on Atlas (2026-09, 5s reference-to-video,
 * 9:16 vertical, actual invoiced cost):
 *
 *   Seedance 2.5 @1080p  $2.98 / 5s = $0.596/s  vs  $0.134 base  ->  4.45x
 *   Wan 3.0      @1080p  $0.80 / 5s = $0.160/s  vs  $0.040 base  ->  4.00x
 *   Wan 3.0      @720p   $0.40 / 5s = $0.080/s  vs  $0.040 base  ->  2.00x
 *
 * The published base rate therefore tracks the lowest tier (480p), not 720p, and the steps
 * follow pixel count (each tier is ~2.25x the pixels of the one below). Rounded UP on purpose:
 * a quoted price that reads low is exactly what let a 30s run bill several times its advertised
 * rate without anyone noticing (issue #28), so the spend cap compares against the high end.
 *
 * Sanity check against that report: $0.134 x 30s x 4.5 = $18.1, against an actual bill of ~$22
 * on the pricier 1080p-sr upscale tier.
 */
export const RESOLUTION_COST_MULTIPLIER: { minHeight: number; multiplier: number }[] = [
  { minHeight: 1080, multiplier: 4.5 },
  { minHeight: 720, multiplier: 2 },
];

/**
 * Multiplier for a requested output size; 1 (the base tier) when nothing larger matches.
 *
 * Keyed on the SHORT side, matching how the provider names its tiers and how pickResolution
 * chooses one: a 9:16 "720p" frame is 720x1280, so keying on height alone would misread every
 * portrait video as a tier higher than it is.
 */
export function tierMultiplierFor(width: number | undefined, height: number | undefined): number {
  const sides = [width, height].filter((n): n is number => Number.isFinite(n));
  if (sides.length === 0) return 1;
  const shortSide = Math.min(...sides);
  const hit = RESOLUTION_COST_MULTIPLIER.filter((r) => shortSide >= r.minHeight).sort(
    (a, b) => b.minHeight - a.minHeight
  )[0];
  return hit?.multiplier ?? 1;
}

/**
 * Estimated cost range for one film generation.
 *
 * Atlas publishes video pricing per second of output (`price.actual.base_price`, already
 * discounted; models that declare a `unit` all say "second", and every rate spot-checked
 * against the model docs matched exactly). Callers should render the arithmetic, not just the
 * total — showing "$0.134/s x 30s" keeps the per-second assumption visible instead of burying
 * it in a single number that nobody can sanity-check.
 *
 * Returns undefined when the platform publishes no price: an unknown cost must read as
 * unknown, never as zero (issue #28).
 */
export function estimateFilmSpend(
  unitUsd: number | undefined,
  seconds: number,
  output?: { width?: number; height?: number }
): FilmSpendEstimate | undefined {
  if (unitUsd === undefined || !Number.isFinite(unitUsd) || unitUsd < 0) return undefined;
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const round = (n: number) => Math.round(n * 10000) / 10000;
  const minUsd = round(unitUsd * seconds);
  const tierMultiplier = tierMultiplierFor(output?.width, output?.height);
  // 按美分向上显示上限，使确认卡上的费用与单次上限校验使用同一数值。
  const maxTenThousandths = Math.round(unitUsd * seconds * tierMultiplier * 10000);
  const maxUsd = Math.ceil(maxTenThousandths / 100) / 100;
  return { unitUsd, seconds, minUsd, maxUsd, tierMultiplier };
}

/** Parse the platform's published price string into a number, tolerating absent/dirty values. */
export function parseUnitUsd(raw: string | number | undefined | null): number | undefined {
  if (raw == null) return undefined;
  // Number("") is 0, which would turn an absent price into "free" — the one reading we must never produce
  if (typeof raw === "string" && raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** The integer duration actually submitted to the model: rounded sum clamped to 4..30 */
export function filmRequestSeconds(shots: Shot[], modelId?: string | null): number {
  return filmDurationFit(shots, modelId).seconds;
}

/** Trim trailing zeros: 3 -> "3", 7.5 -> "7.5" */
function fmtSec(x: number): string {
  return String(Number(x.toFixed(1)));
}

/**
 * Dialogue-density check for native-voice generation (Seedance official guidance: overstuffed
 * lines break lip sync toward the end of a segment — the community guide cites ~12 words / 10s
 * for English). Our field E2E showed the model tolerates denser lines, so the thresholds below
 * only flag egregious overflow rather than enforcing the guide's strict budget: the script
 * engine already targets ~3 zh chars/sec, so 5 chars/sec (zh) and 2.6 words/sec (en) mean the
 * line physically cannot be spoken naturally inside its shot.
 */
export const DIALOGUE_MAX_ZH_CHARS_PER_SEC = 5;
export const DIALOGUE_MAX_EN_WORDS_PER_SEC = 2.6;

export interface DialogueDensityWarning {
  /** zero-based shot index */
  index: number;
  seconds: number;
  /** zh: CJK+word chars counted; en: whitespace-separated words */
  count: number;
  limit: number;
}

/** Flags shots whose voiceover is too dense to lip-sync inside its duration. Pure function. */
export function dialogueDensityWarnings(shots: Shot[]): DialogueDensityWarning[] {
  const out: DialogueDensityWarning[] = [];
  shots.forEach((s, index) => {
    // density counts speakable characters only — the [pause] marker takes no speaking time
    const line = stripPauseMarks((s.voiceover ?? "").trim());
    const seconds = Number.isFinite(s.duration) && s.duration > 0 ? s.duration : 0;
    if (!line || seconds <= 0) return;
    if (CJK_RE.test(line)) {
      // count letter/digit/CJK chars only — punctuation takes no speaking time
      const count = Array.from(line).filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
      const limit = Math.ceil(seconds * DIALOGUE_MAX_ZH_CHARS_PER_SEC);
      if (count > limit) out.push({ index, seconds, count, limit });
    } else {
      const count = line.split(/\s+/).filter(Boolean).length;
      const limit = Math.ceil(seconds * DIALOGUE_MAX_EN_WORDS_PER_SEC);
      if (count > limit) out.push({ index, seconds, count, limit });
    }
  });
  return out;
}

export interface ReferenceQuotaCheck {
  ok: boolean;
  count: number;
  /** The model's schema limit, when known */
  limit?: number;
}

/**
 * Pre-spend reference-image quota gate: a submission whose reference count exceeds the
 * model's published schema limit is a GUARANTEED upstream rejection — catching it before
 * the (billed) submit is free money. Models without a known limit pass unchecked
 * (never block on a guess); the classic overflow is 9 grid keyframes + 1 presenter
 * sheet = 10 refs against Seedance's 9-image cap.
 */
export function referenceQuotaCheck(
  referenceImageCount: number,
  modelId: string,
  provider?: string,
): ReferenceQuotaCheck {
  const limit =
    getVideoParamSpec(modelId)?.maxReferenceImages ??
    getVideoModelCapabilities(modelId, undefined, provider).maxReferenceImages;
  if (limit === undefined) return { ok: true, count: referenceImageCount };
  return { ok: referenceImageCount <= limit, count: referenceImageCount, limit };
}

/**
 * Build the single-call multi-shot film prompt. Language follows the script:
 * any CJK in descriptions/voiceovers → Chinese, otherwise English (the model
 * speaks the dialogue verbatim, so the prompt must match the dialogue language).
 *
 * With refs.characterSheet the reference_images array leads with the presenter's
 * multi-view sheet, so @Image1 becomes the identity anchor and the shot keyframes
 * shift to @Image2..N+1 — the prompt's citations follow the same offset.
 */
export function buildStoryboardFilmPrompt(
  shots: Shot[],
  characters?: ScriptCharacter[] | null,
  refs?: { characterSheet?: boolean; productImage?: boolean; openingAnchor?: boolean; previousTail?: boolean },
  opts?: {
    /**
     * Raw phone-shot texture block (default on — the film chain is UGC by design).
     * Pass false when a styled global look drives the visuals instead, so the
     * "ungraded phone footage" wording doesn't fight the styled look.
     */
    realism?: boolean;
    /** Override total seconds stated in the prompt (used for auto-segmented generation) */
    targetSeconds?: number;
    /** Override visual aesthetic: "cinematic" (high-contrast film lighting), "ugc" (raw phone), or "auto" (infer from script) */
    visualStyle?: "auto" | "cinematic" | "ugc";
    /** Cross-scene continuity metadata for multi-segment (45–90s) continuous films */
    sceneContext?: {
      sceneIndex: number;
      sceneCount: number;
      /** True when this segment opens on a deliberate scene switch / cutaway B-roll instead of continuing the previous room */
      isSceneCut?: boolean;
      previousShotSummary?: string;
      previousLastLine?: string;
      nextSceneHint?: string;
    };
  }
): string {
  const zh = shots.some((s) => CJK_RE.test(`${s.description ?? ""}${s.voiceover ?? ""}`));
  const total =
    typeof opts?.targetSeconds === "number" && Number.isFinite(opts.targetSeconds) && opts.targetSeconds > 0
      ? Math.round(opts.targetSeconds)
      : filmRequestSeconds(shots);
  const cast = (characters ?? []).filter((c) => (c.name ?? "").trim());
  const hasVisiblePresenter =
    cast.length > 0 ||
    Boolean(refs?.characterSheet) ||
    shots.some((s) => Boolean(s.characterId) || /(人物|女孩|男生|博主|主播|老板|女生|女人|男人|妈妈|爸爸|阿姨|微笑|对着镜头|开口|露脸|presenter|woman|man|face|talking)/i.test(`${s.description ?? ""} ${s.prompt ?? ""}`));
  // single named character → attribute dialogue to them; product-only scripts use natural off-camera voiceover
  const soloName = cast.length === 1 ? (cast[0].name ?? "").trim() : "";
  const speaker = soloName || (zh ? "出镜人物" : "the on-camera creator");
  const multiCast = cast.length > 1;
  // per-line speaker attribution (multi-character dialogue MUST name its speaker, or the
  // model hands lines to whoever is centered); the anchor stays ONE short clause — full
  // appearance repeated per line dilutes attention (identity lives in the cast block)
  const charById = new Map(cast.map((c) => [c.id, c]));
  const shortAnchor = (c: ScriptCharacter): string =>
    (c.appearance ?? "").split(/[，、；,;]/)[0].trim().slice(0, 14);
  // shot keyframes start after optional [characterSheet?, productImage?, openingAnchor?, previousTail?]
  let cursorIdx = 0;
  const sheetIdx = refs?.characterSheet ? ++cursorIdx : 0;
  const productIdx = refs?.productImage ? ++cursorIdx : 0;
  const anchorIdx = refs?.openingAnchor ? ++cursorIdx : 0;
  const tailIdx = refs?.previousTail ? ++cursorIdx : 0;
  const offset = cursorIdx;

  // timecode boundaries follow the script's own durations, proportionally scaled
  // onto the requested total so segments always tile the full film exactly
  const rawTotal = filmTotalSeconds(shots) || shots.length;
  const scale = total / rawTotal;
  let cursor = 0;
  const segments = shots.map((s, i) => {
    const start = cursor;
    const rawLen = Number.isFinite(s.duration) && s.duration > 0 ? s.duration : rawTotal / shots.length;
    cursor = i === shots.length - 1 ? total : Math.min(total, cursor + rawLen * scale);
    const label = SHOT_TYPE_LABELS[String(s.type)]?.[zh ? "zh" : "en"] ?? (zh ? "分镜" : "shot");
    // the model speaks lines verbatim — the [pause] breath marker must never reach it
    const line = stripPauseMarks((s.voiceover ?? "").trim());
    const imgN = i + 1 + offset;
    // camera moves come from the script (LLM writes them with the e-commerce preset vocabulary,
    // or the user picks a preset per shot) — dropping them here would flatten every shot to a
    // static frame, so the film pass carries them through
    const cam = (s.camera ?? "").trim();
    // dialogue rides Seedance 2.5's official sound-bracket syntax: `{}` marks "lines to be
    // spoken aloud", separating them from scene description at the token level (the official
    // guide reserves () for music, <> for sound effects, {} for dialogue, 【】 for captions)
    // multi-character: name the speaker on every line (one short appearance clause as a
    // disambiguating anchor); solo/no-cast keeps the legacy unattributed wording
    const speakerOfLine = multiCast && s.characterId ? charById.get(s.characterId) : undefined;
    const whoZh = speakerOfLine
      ? `，由${speakerOfLine.name}${shortAnchor(speakerOfLine) ? `（${shortAnchor(speakerOfLine)}）` : ""}说出`
      : "";
    const whoEn = speakerOfLine
      ? ` by ${speakerOfLine.name}${shortAnchor(speakerOfLine) ? ` (${shortAnchor(speakerOfLine)})` : ""}`
      : "";
    const continuationPrefixZh =
      i === 0 && tailIdx
        ? `从 @图片${tailIdx} 的尾帧状态顺滑接续开场，自然运镜推进到 @图片${imgN} 展开画面：`
        : i > 0 && (s.continuity === "hard_cut" || s.sceneRole === "cutaway" || s.sceneRole === "visualization")
          ? `干脆硬切入新场景/视觉切镜，以 @图片${imgN} 为基准展开画面：`
          : "";
    const continuationPrefixEn =
      i === 0 && tailIdx
        ? `Open seamlessly from @Image${tailIdx}'s ending state and flow smoothly into @Image${imgN}: `
        : i > 0 && (s.continuity === "hard_cut" || s.sceneRole === "cutaway" || s.sceneRole === "visualization")
          ? `Crisp hard cut to a fresh visual scene anchored by @Image${imgN}: `
          : "";
    if (zh) {
      const dialogue = line ? `台词（逐字说出${whoZh}）：{${line}}` : "（无台词，只保留环境音与动作声）";
      const camPart = cam ? `运镜：${cam}。` : "";
      return `[${fmtSec(start)}-${fmtSec(cursor)}秒] 镜头${i + 1}（${label}，画面以 @图片${imgN} 为基准）：${continuationPrefixZh}${s.description ?? ""}。${camPart}${dialogue}`;
    }
    const dialogue = line ? `Dialogue (spoken verbatim${whoEn}): {${line}}` : "(no dialogue — ambient and action sounds only)";
    const camPart = cam ? `Camera: ${cam}. ` : "";
    return `[${fmtSec(start)}-${fmtSec(cursor)}s] Shot ${i + 1} (${label}, framing follows @Image${imgN}): ${continuationPrefixEn}${s.description ?? ""}. ${camPart}${dialogue}`;
  });

  // material-binding statement (official rule: state the upload-order → role mapping up front —
  // it is the #1 stability factor once the reference count grows past a handful) doubling as the
  // official keyframe-order declaration for strict shot alignment
  const firstShotImg = 1 + offset;
  const lastImg = shots.length + offset;
  const prefixBindingsZh = [
    sheetIdx ? `@图片${sheetIdx} 是出镜人物定妆照（仅作身份参考）` : "",
    productIdx ? `@图片${productIdx} 是核心商品实拍原图（所有出现商品的镜头必须严格锁定其外观、配色、包装与原有印字）` : "",
    anchorIdx ? `@图片${anchorIdx} 是第1场真实成片视觉锚点（用于锁定长视频全程同一人物外貌、服装、场景布置与色温光影，防止多场接力漂移）` : "",
    tailIdx ? `@图片${tailIdx} 是上一场成片的真实尾帧（本场 0 秒开场必须直接延续其光影、色调、人物姿态与空间环境）` : "",
  ].filter(Boolean);
  const prefixBindingsEn = [
    sheetIdx ? `@Image${sheetIdx} is the presenter's reference sheet (identity only)` : "",
    productIdx ? `@Image${productIdx} is the hero product reference photo (keep its exact shape, color, packaging and print across every shot)` : "",
    anchorIdx ? `@Image${anchorIdx} is Scene 1's real visual anchor frame (lock the exact same person, outfit, room and lighting across the full 45-60s film to prevent multi-scene drift)` : "",
    tailIdx ? `@Image${tailIdx} is the previous scene's final frame (open frame 0 seamlessly continuing its lighting, tone, posture and space)` : "",
  ].filter(Boolean);
  const bindingZh = `素材对应：${prefixBindingsZh.length ? `${prefixBindingsZh.join("；")}；` : ""}@图片${firstShotImg} 至 @图片${lastImg} 依次为镜头1至镜头${shots.length}的关键帧，以此顺序作为各镜头的画面基准。`;
  const bindingEn = `Reference mapping: ${prefixBindingsEn.length ? `${prefixBindingsEn.join("; ")}; ` : ""}@Image${firstShotImg} through @Image${lastImg} are the keyframes for shots 1-${shots.length} in order — use them as each shot's framing anchor in that order.`;

  // raw phone-shot texture block, all positive wording (the official guide: Seedance's negative
  // channel only covers captions/audio — visual negatives are placebos, so "ungraded" is stated
  // as what the image IS, not what to avoid). Skin stays at "natural, pores kept" — no flaw
  // stacking (the two-round A/B lesson: listed blemishes produce off-putting faces).
  const realism = opts?.realism !== false;
  const resolvedStyle =
    opts?.visualStyle && opts.visualStyle !== "auto"
      ? opts.visualStyle
      : detectFilmVisualStyle(shots, characters);
  const realismZh =
    resolvedStyle === "cinematic"
      ? `画质与光影：电影级商业广告摄影质感，克制高级的电影调色，冷暖光影对比鲜明、主体轮廓光锐利、大光圈浅景深层次分明、暗部有细节高光通透不发灰；人物表情与手部动作连贯自然不僵硬；商品镜头采用中性准确主光，确保真实材质与色泽不偏色。`
      : `画质与质感：真实手机直出质感，画面通透清晰不发雾；前中后景层次分明，背景元素保持自然生活微动；人物肤质自然真实、保留毛孔细节不磨皮，表情与手部动作呈现自然起承过程而非僵硬定格；构图带轻微手持感。`;
  const realismEn =
    resolvedStyle === "cinematic"
      ? `Cinematography: commercial film-grade lighting and restrained cinematic color grading with crisp warm-cool contrast, defined rim light, rich foreground/midground/background depth, clean shadows and natural highlight rolloff; expressive natural acting and progressive hand motion; neutral accurate key light on product shots so true colors and textures hold.`
      : `Texture: clean natural-light live footage with crisp clarity; clear foreground/midground/background depth with subtle natural background life; natural realistic skin with visible pores, no beauty smoothing, facial expressions and hand gestures unfold progressively rather than snapping to poses; slight handheld feel.`;

  // cast identity block: every character's name + appearance as the cross-shot anchor;
  // the direction convention kills the #1 two-hander confusion ("left" = whose left?)
  const castZh = cast.length
    ? `人物设定（下文提到角色一律用角色名指代，外观以此为准；台词与画面中的左/右一律指画面方向）：${cast.map((c) => `${c.name}（${c.appearance ?? ""}）`).join("；")}。`
    : "";
  const castEn = cast.length
    ? `Cast (refer to characters strictly by these names, appearance as written; "left/right" always means screen direction): ${cast.map((c) => `${c.name} (${c.appearance ?? ""})`).join("; ")}.`
    : "";
  // studio-backdrop strip: reference sheets are shot on a plain gray 2x2 board — without this
  // line the model happily drags the gray backdrop or the grid split into real scenes
  const sheetStripZh = `人物需自然融入各分镜自身的场景与光线，不得把定妆照的浅灰影棚背景、四格分格或边框带进任何镜头画面。`;
  const sheetStripEn = `Blend the person naturally into each shot's own scene and lighting — never carry the sheet's plain gray studio backdrop, its 2x2 split or borders into any shot.`;

  const sc = opts?.sceneContext;
  const multiScene = Boolean(sc && sc.sceneCount > 1);
  const isSceneCut = Boolean(sc?.isSceneCut);
  const hasInternalSceneCuts =
    new Set(shots.map((s) => (s.sceneId ?? "").trim()).filter(Boolean)).size > 1 ||
    shots.some((s) => s.continuity === "hard_cut" || s.sceneRole === "cutaway" || s.sceneRole === "visualization");
  const sceneHandoffZh = multiScene && sc
    ? [
        sc.sceneIndex > 1
          ? isSceneCut
            ? `跨场跳切叙事（第 ${sc.sceneIndex}/${sc.sceneCount} 场）：本场以干脆电影感硬切进入新场景/案例插播/视觉冲击画面，大胆展现新环境与新光影层次，严禁把上一场旧房间强行拖进新画面！同时严格锁定同一主角外貌与服装（若主角入画）、同一商品外观，并保持与上一句台词${sc.previousLastLine ? `「${stripPauseMarks(sc.previousLastLine).slice(0, 36)}」` : ""}一致的人声声线与连贯语气。`
            : `跨场连贯接拍（第 ${sc.sceneIndex}/${sc.sceneCount} 场）：本场紧接上一场末尾无缝继续，严禁重启场景、严禁换脸换装、严禁改变说话人声线与语速！${sc.previousShotSummary ? `严格承接上一场末尾状态（${sc.previousShotSummary.slice(0, 60)}）` : ""}${sc.previousLastLine ? `，语气与人声自然接续上一句台词「${stripPauseMarks(sc.previousLastLine).slice(0, 36)}」` : ""}，保持同一空间布置、光线色温与同一人声质感。`
          : "",
        sc.sceneIndex < sc.sceneCount
          ? `场尾衔接要求（第 ${sc.sceneIndex}/${sc.sceneCount} 场）：本场结尾保持动作自然连贯与稳定画面，顺势引向下一场${sc.nextSceneHint ? `（${sc.nextSceneHint.slice(0, 50)}）` : ""}，不要黑屏、不要突然定格或提前结束感。`
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  const sceneHandoffEn = multiScene && sc
    ? [
        sc.sceneIndex > 1
          ? isSceneCut
            ? `Multi-scene jump cut (Scene ${sc.sceneIndex}/${sc.sceneCount}): open with a crisp cinematic hard cut into the new location/cutaway/visual centerpiece without dragging the old backdrop in, while locking the exact same protagonist likeness/outfit (when visible), exact hero product, and same speaker voice timbre continuing smoothly after ${sc.previousLastLine ? `"${stripPauseMarks(sc.previousLastLine).slice(0, 45)}"` : "the previous line"}.`
            : `Multi-scene continuity (Scene ${sc.sceneIndex}/${sc.sceneCount}): continue seamlessly from the previous scene with zero scene reset, face/outfit change, or voice timbre shift.${sc.previousShotSummary ? ` Match the previous ending state (${sc.previousShotSummary.slice(0, 70)})` : ""}${sc.previousLastLine ? ` and keep the same speaker voice continuing naturally after "${stripPauseMarks(sc.previousLastLine).slice(0, 45)}".` : "."}`
          : "",
        sc.sceneIndex < sc.sceneCount
          ? `Scene ending handoff (Scene ${sc.sceneIndex}/${sc.sceneCount}): end on smooth, stable motion leading naturally into the next scene${sc.nextSceneHint ? ` (${sc.nextSceneHint.slice(0, 60)})` : ""} — no fade to black, no sudden freeze or premature finale.`
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  if (zh) {
    return [
      hasInternalSceneCuts || isSceneCut
        ? `竖屏 9:16 电影级高节奏短剧/带货短视频，总时长约 ${total} 秒，共 ${shots.length} 个镜头；按下面时间段在主场景、反差案例插播与商品视觉冲击特写之间干脆跳切推进，景别与光影富有变化，一次生成完整成片。`
        : `竖屏 9:16 电影级短剧感连续实拍短视频，总时长约 ${total} 秒，共 ${shots.length} 个镜头；在同一时空与统一光影下通过自然运镜、动作承接与流畅切镜按下面时间段推进，一次生成完整连贯成片。`,
      bindingZh,
      castZh,
      sceneHandoffZh,
      hasInternalSceneCuts || isSceneCut
        ? `全局一致性：全片主角外貌/发型/服装与核心商品外观保持完全一致、说话人声线连贯；同时按各镜头参考图干脆切换不同场景空间、景别尺度与电影感冷暖光影，保持每 2–3 秒都有鲜活的画面动态与视角变化。`
        : `全局一致性：所有镜头是同一支连贯短片——同一人物、同一发型与同一身衣服、同一主场景与光线方向、一致的色温色调；商品外观在所有镜头中保持完全一致，镜头间动作与视线顺滑承接，绝不突然跳换画风或无关场景。`,
      refs?.characterSheet
        ? `@图片${sheetIdx} 是${soloName || "出镜人物"}的四视图定妆照——全片人物的脸型、发型、体型与服装必须与其完全一致（定妆照只作人物参考，不作为任何分镜画面）。${sheetStripZh}`
        : "",
      productIdx
        ? `@图片${productIdx} 是商品实拍图——仅提取商品本体并 1:1 严格还原其外观、配色、比例、包装与原有印字（无穿模变形、无偏色），去除参考图里可能存在的促销字条或水印，自然融入真实场景光影；商品拆封、拿取与演示严格符合物理逻辑，人物手持商品时双手真实承重且不遮挡脸部眼嘴。`
        : "",
      multiCast
        ? `有台词的镜头：由该镜标注的角色自然说出台词，原声逐字说出，口型与语速对齐，语气像日常聊天而不是播音腔；无台词的镜头不要出现说话声。`
        : hasVisiblePresenter
          ? `有台词的镜头：${speaker}对着镜头自然说话，原声逐字说出该镜台词，口型与语速对齐，语气像日常聊天而不是播音腔；无台词的镜头不要出现说话声。`
          : `有台词的镜头：保持纯商品/手部演示实拍画面（不要凭空生出无关人脸），由自然亲切的画外旁白逐字说出该镜台词，语气像真实博主分享而不是播音腔；无台词的镜头不要出现说话声。`,
      realism ? realismZh : "",
      // caption ban (positive frame line) + the official negative channel, which covers exactly
      // captions and audio: on-screen text is AI video's #1 tell, and bgm belongs to the
      // composer's own mixing stage, not the generation
      `画面中不出现任何字幕、文字、编号或水印。不要字幕。`,
      `无bgm，只生成台词人声、环境音与动作音；所有拿取、拆封、倾倒、触碰等物理动作同步带有自然克制的真实接触声，开口说话时环境音自然退让、停顿处由现场微弱环境声衔接不断档。`,
      `分镜（@图片N 是对应镜头的画面基准，人物、场景与构图以其为准）：`,
      ...segments,
    ]
      .filter(Boolean)
      .join("\n");
  }
  return [
    `Vertical 9:16 continuous drama-style short video, about ${total} seconds total, ${shots.length} shots flowing smoothly across the timecodes below with natural camera transitions and matched action, generated as one cohesive continuous film.`,
    bindingEn,
    castEn,
    sceneHandoffEn,
    `Global consistency: every shot belongs to the same continuous film — same person, same hair and outfit, same primary location, light direction and color grading; the product looks identical in every shot with seamless visual continuity.`,
    refs?.characterSheet
      ? `@Image${sheetIdx} is the four-view reference sheet of ${soloName || "the presenter"} — the person's face, hair, build and outfit must match it exactly throughout (identity reference only, never a shot frame). ${sheetStripEn}`
      : "",
    productIdx
      ? `@Image${productIdx} is the hero product photo — preserve its exact 1:1 shape, colors, proportions, packaging and printed text with zero morphing or color drift, naturally integrated into the real scene lighting without any promo stickers or watermarks, with physically coherent weight-bearing grip that never blocks the presenter's eyes or mouth.`
      : "",
    // non-Chinese dialogue needs an explicit language declaration (official 2.5 guidance)
    shots.some((s) => (s.voiceover ?? "").trim()) ? `Dialogue language: English.` : "",
    multiCast
      ? `Shots with dialogue: the character named on that shot speaks the line verbatim with matching lip sync, casual everyday tone rather than announcer voice; shots without dialogue must contain no speech.`
      : `Shots with dialogue: ${speaker} talks to the camera naturally and speaks the lines verbatim with matching lip sync, casual everyday tone rather than announcer voice; shots without dialogue must contain no speech.`,
    realism ? realismEn : "",
    `No captions, on-screen text, numbers or watermarks anywhere in the frame. No subtitles.`,
    `No bgm — only the spoken dialogue, ambient and action sounds; sync subtle natural physical contact sounds to hand/product interactions, letting room tone duck under speech and bridge natural pauses.`,
    `Shot list (@ImageN anchors the corresponding shot's framing — person, scene and composition follow it):`,
    ...segments,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Build the per-segment FFmpeg audio filter graph for multi-scene continuous film stitching.
 *
 * Each scene is generated independently by the video model and often comes back with noticeably
 * different speech volume (e.g. Scene 1 at -12 LUFS, Scene 2 at -20 LUFS). Applying per-segment
 * EBU R128 loudness normalization (`loudnorm=I=-14:TP=-1.5:LRA=9`, standard short-video target)
 * BEFORE `aresample=48000` (since single-pass loudnorm upsamples internally to 192 kHz) levels all
 * scenes cleanly while preserving seamless 20 ms boundary fades to prevent splice clicks.
 */
export function buildSegmentedAudioFilter(
  index: number,
  durationSec: number,
  hasAudio: boolean,
): string {
  const dur = Math.max(0.1, Number.isFinite(durationSec) ? durationSec : 5);
  if (!hasAudio) {
    return `anullsrc=r=48000:cl=stereo,atrim=duration=${dur.toFixed(3)},asetpts=PTS-STARTPTS[a${index}]`;
  }
  const loudnorm = dur >= 0.5 ? ",loudnorm=I=-14:TP=-1.5:LRA=9" : "";
  const fadeOut = dur > 0.1 ? `,afade=t=out:st=${Math.max(0, dur - 0.02).toFixed(3)}:d=0.02` : "";
  return `[${index}:a]atrim=duration=${dur.toFixed(3)},asetpts=PTS-STARTPTS${loudnorm},aresample=48000,aformat=channel_layouts=stereo,afade=t=in:st=0:d=0.02${fadeOut}[a${index}]`;
}
