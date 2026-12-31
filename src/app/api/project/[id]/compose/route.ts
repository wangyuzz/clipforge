import { errText } from "@/lib/api-error";
import { NextRequest, NextResponse } from "next/server";
import { getDataDir, fileNameOf } from "@/lib/paths";
import { ffprobeBin, ffmpegBin } from "@/lib/ffmpeg-path";
import { join } from "path";
import { existsSync } from "fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, rm, writeFile } from "fs/promises";
import type { TTSConfig } from "@/lib/tts";
import { stripPauseMarks } from "@/lib/voice-markup";
import { resolveUploadFilePath } from "@/lib/remote-image";
import { LOCAL_SHOWCASE_IDS, SAAS_TEMPLATE_ID, PODCAST_TEMPLATE_ID } from "@/lib/examples";
import type { TTSWord } from "@/lib/edge-tts";
import { resolveRenderProfile } from "@/lib/compose-presets";
import { isCaptionPreset, captionPresetOverrides, CAPTION_PRESETS } from "@/lib/caption-presets";
import { getDb } from "@/lib/db";
import { scripts as scriptsTable, assets as assetsTable, projects, compositions } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { composeVideo, resolveChineseFontFamily, type ClipInput, type ComposeConfig } from "@/lib/video-composer/composer";
import {
  normalizeEcommerceOverlayRequests,
  renderEcommerceOverlaysToFiles,
} from "@/lib/video-composer/ecommerce-overlay-render";
import { extractFirstFrame, LAST_FRAME_SUFFIX } from "@/lib/video-composer/frame-extract";
import { buildSubtitleTimeline, padDurationsForFade, segmentBoundaries, type TimelineSegment } from "@/lib/video-composer/timeline";
import { buildKaraokeAss } from "@/lib/video-composer/karaoke";
import { buildFallbackAss, hasLibassSubtitles, needsAssFallback } from "@/lib/video-composer/ass-fallback";
import { expectedDimensions } from "@/lib/video-composer/qc";
import { CAPTION_SAFE_BOTTOM_RATIO, CAPTION_SAFE_BOTTOM_RATIO_NOCARD } from "@/lib/video-composer/safe-zone";
import { buildFilmViralAss, buildSyncedFilmSubtitleCuesForWindow, type FilmSubtitleCue } from "@/lib/storyboard-film-subtitles";
import { detectSpeechIntervals, type SpeechInterval } from "@/lib/film-subtitle-sync";
import { isAudibleFromVolumedetect } from "@/lib/video-composer/audio-probe";
import { buildComplianceOverlays } from "@/lib/compliance-overlays";
import { fetchFreeBgm, moodQueryForCategory, moodQueryForMood } from "@/lib/free-bgm";
import { resolveBgmMix } from "@/lib/audio-mix";
import { renderAudioStems } from "@/lib/audio-stems";
import type { Shot } from "@/lib/db/schema";
import { desc, and } from "drizzle-orm";

type ComposeRequestBody = {
  /** Optional existing continuous drama film composition ID — packages BGM/CTA/product-card onto that MP4 instead of re-stitching per-shot assets. */
  sourceCompositionId?: string;
  exportAudioStems?: boolean;
  voiceoverOverrides?: Array<{ shotId: number; voiceover: string }>;
  ttsConfig?: TTSConfig;
  freeTts?: { enabled?: boolean; voice?: string; rate?: string };
  renderPreset?: unknown;
  captionPreset?: unknown;
  subtitlePosition?: unknown;
  transitions?: unknown;
  resolution?: "720p" | "1080p" | string;
  aspectRatio?: "9:16" | "16:9" | "1:1" | string;
  aigcBadge?: boolean;
  label?: string;
  ctaText?: string;
  aigcBadgeText?: string;
  bgmPath?: string;
  freeBgm?: boolean;
  bgmMood?: string;
  bgmVolume?: number;
  bgmDuck?: boolean;
  voiceGround?: boolean;
  karaoke?: boolean;
  productCard?: boolean;
  productCardImages?: string[];
  overlayPreset?: string;
  ecommerceOverlay?: unknown;
  ecommerceOverlays?: unknown;
  platform?: string;
  [key: string]: unknown;
};

// 获取该项目最新一条合成记录（导出页读取真实成片）
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const db = getDb();
    // 可选 ?compositionId：精确取某一次合成（A/B 多变体顺序重渲时按 id 轮询，避免 GET 返回 latest 的竞态串号）
    const compositionId = req.nextUrl.searchParams.get("compositionId");
    const scriptId = req.nextUrl.searchParams.get("scriptId");
    const rows = compositionId
      ? await db
          .select()
          .from(compositions)
          .where(and(eq(compositions.projectId, id), eq(compositions.id, compositionId)))
          .limit(1)
      : await db
          .select()
          .from(compositions)
          .where(and(eq(compositions.projectId, id), scriptId ? eq(compositions.scriptId, scriptId) : undefined))
          .orderBy(desc(compositions.createdAt))
          .limit(1);
    if (rows.length === 0) {
      return NextResponse.json({ composition: null });
    }
    const c = rows[0];
    // separator-agnostic: Windows rows store backslash absolute paths (issue #15)
    const fileName = fileNameOf(c.outputPath);
    const timelineUrl = fileName ? `/api/output/${id}/${encodeURIComponent(`${fileName}.timeline.json`)}` : null;
    return NextResponse.json({
      composition: {
        ...c,
        fileName,
        url: fileName ? `/api/output/${id}/${fileName}` : null,
        timelineUrl,
      },
    });
  } catch (error) {
    console.error("获取合成记录失败:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "获取合成记录失败" },
      { status: 500 }
    );
  }
}

class ReferenceExportError extends Error {}
class NarrationError extends Error {}

/** 把 /api/files/{pid}/{file} 形式的访问路径还原为本地磁盘绝对路径 */
function toLocalPath(fileRef: string | undefined): string | undefined {
  if (!fileRef) return undefined;
  const p = resolveUploadFilePath(fileRef);
  return p && existsSync(p) ? p : undefined;
}

/** 按镜头类型给商品原图分镜分配一个默认运镜 */
function defaultMotion(shot: Shot): string {
  if (shot.motion) return shot.motion;
  switch (shot.type) {
    case "hook":
      return "zoom_in_slow";
    case "product_reveal":
      return "ken_burns";
    case "demo":
      return "pan_right";
    case "cta":
      return "static";
    default:
      return "ken_burns";
  }
}

// 合成视频：读取已选脚本分镜 + 已生成素材，用 FFmpeg 合成带运镜与中文字幕的成片
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const parsedBody = await req.json().catch(() => null);
    const body: ComposeRequestBody = parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)
      ? parsedBody as ComposeRequestBody
      : {};
    const exportAudioStems = body.exportAudioStems === true;
    const db = getDb();

    // 读取项目（拿商品图兜底）与已选脚本
    const projRows = await db.select().from(projects).where(eq(projects.id, id));
    if (projRows.length === 0) {
      return NextResponse.json({ error: "项目不存在" }, { status: 404 });
    }
    const project = projRows[0];
    const productImages = (project.productImages ?? []) as string[];

    const scriptRows = await db.select().from(scriptsTable).where(eq(scriptsTable.projectId, id));
    const selected = body.scriptId ? scriptRows.find(row => row.id === body.scriptId) : scriptRows.find((s) => s.selected) ?? scriptRows[0];
    if (!selected || !Array.isArray(selected.shots) || selected.shots.length === 0) {
      return NextResponse.json({ error: "尚未生成脚本，无法合成" }, { status: 400 });
    }
    let shots = selected.shots as Shot[];
    // Track which shots had explicit transition overrides sent from the compose UI
    const explicitTransitionShots = new Set<number>();
    const transitions = body.transitions;
    if (transitions && typeof transitions === "object" && !Array.isArray(transitions)) {
      shots = shots.map((shot, index) => {
        const mode = (transitions as Record<string, unknown>)[shot.shotId];
        if (!index || shot.referenceCut || (mode !== "direct_concat" && mode !== "ffmpeg_fade")) return shot;
        explicitTransitionShots.add(shot.shotId);
        return { ...shot, transition: mode };
      });
    }
    const subtitleDisabled = body.subtitlePosition === "none";
    const subtitlePosition = body.subtitlePosition === "center" || body.subtitlePosition === "top" ? body.subtitlePosition : "bottom";
    // Variant-matrix voiceover overrides for hook A/B: applied in memory
    // for this render only — the stored script stays untouched, so each variant compose can
    // carry a different hook copy without mutating the project.
    const voiceoverOverrides = body.voiceoverOverrides as Array<{ shotId: number; voiceover: string }> | undefined;
    if (Array.isArray(voiceoverOverrides) && voiceoverOverrides.length > 0) {
      const overrideByShot = new Map<number, string>();
      for (const o of voiceoverOverrides) {
        if (o && typeof o.shotId === "number" && typeof o.voiceover === "string") {
          overrideByShot.set(o.shotId, o.voiceover.trim().slice(0, 500));
        }
      }
      shots = shots.map((s) => {
        const v = overrideByShot.get(s.shotId);
        return v ? { ...s, voiceover: v } : s;
      });
    }
    // 已生成的素材（assets 表，按 shotId 索引）
    const assetRows = await db.select().from(assetsTable).where(and(eq(assetsTable.projectId, id), eq(assetsTable.scriptId, selected.id), eq(assetsTable.selected, true)));
    const assetByShot = new Map<number, string>();
    const assetRowByShot = new Map<number, (typeof assetRows)[number]>();
    for (const a of assetRows) {
      if (a.filePath) {
        assetByShot.set(a.shotId, a.filePath);
        assetRowByShot.set(a.shotId, a);
      }
    }

    // TTS voiceover is permanently retired — ignore legacy ttsConfig/freeTts payloads so old drafts
    // or scripts can never accidentally trigger paid speech synthesis. Native video audio + BGM remain active.
    const ttsConfig: TTSConfig | undefined = undefined;

    const probeFile = promisify(execFile);
    /** 视频有原声时保留原声，静音轨仍允许配音。 */
    async function videoHasAudio(filePath: string): Promise<boolean> {
      try {
        // 1) 先看有没有音频流
        const { stdout } = await probeFile(ffprobeBin(), ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0", filePath]);
        if (stdout.trim().length === 0) return false;
        // 2) 有流再用 volumedetect 看是否真有声音（静音轨按无音频处理，避免吞掉 TTS 旁白）
        const { stderr } = await probeFile(ffmpegBin(), ["-i", filePath, "-af", "volumedetect", "-f", "null", "-"]);
        return isAudibleFromVolumedetect(stderr);
      } catch {
        return false;
      }
    }

    /** 探测媒体时长（秒），失败返回 0 */
    async function probeDuration(filePath: string): Promise<number> {
      try {
        const { stdout } = await probeFile(ffprobeBin(), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filePath]);
        return parseFloat(stdout.trim()) || 0;
      } catch {
        return 0;
      }
    }

    // Structured degradation log for this render (in-memory for now; persisted into the
    // .timeline.json sidecar so tooling can surface which shots degraded and why)
    const composeWarnings: { code: "ecommerce_overlay_raster_unavailable"; shotId: number }[] = [];

    async function buildVoiceover(): Promise<{ file: string; words?: TTSWord[] } | undefined> {
      return undefined;
    }

    // Optional whole-film post-production mode: apply BGM / product card / CTA directly onto an
    // existing continuous drama film MP4 without re-stitching static per-shot images.
    let sourceFilmPath: string | undefined;
    let sourceFilmLabel: string | undefined;
    if (typeof body.sourceCompositionId === "string" && /^[a-zA-Z0-9-]+$/.test(body.sourceCompositionId.trim())) {
      const [requestedComp] = await db
        .select()
        .from(compositions)
        .where(and(eq(compositions.projectId, id), eq(compositions.id, body.sourceCompositionId.trim()), eq(compositions.status, "done")))
        .limit(1);
      let srcComp = requestedComp;
      // Server-side guard against double-packaging: if the caller pointed at an already-packaged
      // output ("· 后期包装"), automatically resolve the original un-packaged continuous film instead.
      if (srcComp && typeof srcComp.label === "string" && /·\s*后期包装$/.test(srcComp.label)) {
        const candidates = await db
          .select()
          .from(compositions)
          .where(and(eq(compositions.projectId, id), eq(compositions.scriptId, selected.id), eq(compositions.status, "done")))
          .orderBy(desc(compositions.createdAt));
        const originalRaw = candidates.find(
          (row) =>
            typeof row.label === "string" &&
            /^(?:九宫格整片|短剧整片)/.test(row.label) &&
            !/·\s*后期包装$/.test(row.label) &&
            Boolean(row.outputPath && existsSync(row.outputPath)),
        );
        if (originalRaw) {
          srcComp = originalRaw;
        } else {
          return NextResponse.json(
            { error: errText(req, "未找到原始连贯整片，不能对已包装成片重复叠加配乐和贴片", "Original unpackaged continuous film not found; refusing to double-package.") },
            { status: 409 },
          );
        }
      }
      if (!srcComp?.outputPath || !existsSync(srcComp.outputPath)) {
        return NextResponse.json(
          { error: errText(req, "未找到源连贯整片文件，请先重新生成整片", "Source continuous film file not found") },
          { status: 404 },
        );
      }
      sourceFilmPath = srcComp.outputPath;
      sourceFilmLabel = srcComp.label ?? undefined;
    }

    // 廉价预检：至少一个分镜有可用素材（避免返回 202 后才发现没素材）
    const hasAnyAsset = Boolean(sourceFilmPath) || shots.some((s) => toLocalPath(assetByShot.get(s.shotId) ?? s.referenceCut?.productImage ?? productImages[0]));
    if (!hasAnyAsset) {
      return NextResponse.json(
        { error: "没有可用素材，请先在素材步骤生成素材或上传商品图" },
        { status: 400 }
      );
    }

    // caption style preset (standard/bold/minimal/karaoke); invalid values fall back to the default look
    const captionPresetRaw: unknown = body.captionPreset;
    const captionPreset = isCaptionPreset(captionPresetRaw) ? captionPresetRaw : undefined;
    const profile = resolveRenderProfile(body.renderPreset, body.resolution);
    const outputCfg = {
      resolution: profile.resolution,
      aspectRatio: (typeof body.aspectRatio === "string" && ["9:16", "16:9", "1:1"].includes(body.aspectRatio) ? body.aspectRatio : "9:16") as "9:16" | "16:9" | "1:1",
      videoPreset: profile.videoPreset,
      crf: profile.crf,
    };

    // AIGC explicit badge: disabled by default; callers can still opt in explicitly with body.aigcBadge=true.
    const aigcBadge = body.aigcBadge === true;

    // Variant label (variant-matrix batch renders): surfaces on the export page's output list
    const label =
      typeof body.label === "string" && body.label.trim()
        ? body.label.trim().slice(0, 60)
        : sourceFilmPath
          ? `${(sourceFilmLabel || "短剧整片").replace(/\s*·\s*后期包装$/, "")} · 后期包装`.slice(0, 60)
          : undefined;

    // 立即建合成记录(composing)并返回；重活(TTS+FFmpeg)后台异步跑，前端轮询 GET 获取结果
    const [comp] = await db
      .insert(compositions)
      .values({ projectId: id, scriptId: selected.id, ttsEnabled: Boolean(ttsConfig), resolution: outputCfg.resolution, aspectRatio: outputCfg.aspectRatio, aigcBadge, ...(label && { label }), status: "composing" })
      .returning();
    await db.update(projects).set({ status: "composing", updatedAt: new Date() }).where(eq(projects.id, id));

    // 后台异步合成（不阻塞请求，避免长视频超时）
    void (async () => {
     try {
    // 构建渲染分镜：整片后期包装模式直接以源连贯整片作为单条视频轨；否则逐镜读取素材
    const rendered: { shot: Shot; clip: ClipInput; duration: number; voiceSec?: number; words?: TTSWord[] }[] = [];
    const missing: number[] = [];
    if (sourceFilmPath) {
      const filmDur = Math.max(1, (await probeDuration(sourceFilmPath)) || shots.reduce((sum, s) => sum + (s.duration || 4), 0));
      const hasAudio = await videoHasAudio(sourceFilmPath);
      rendered.push({
        shot: {
          ...shots[0],
          duration: filmDur,
          // Continuous film already carries synced voice/subtitles; keep packaging subtitles clean unless requested
          voiceover: "",
          textOverlay: undefined,
        },
        clip: {
          type: "video",
          filePath: sourceFilmPath,
          duration: filmDur,
          transition: "direct_concat",
          hasAudio,
          sourceDuration: filmDur,
        },
        duration: filmDur,
      });
    } else {
    for (const shot of shots) {
      // 素材优先级：该分镜已生成素材 → 商品原图兜底
      const ref = assetByShot.get(shot.shotId) ?? shot.referenceCut?.productImage ?? productImages[0];
      let local = toLocalPath(ref);
      if (!local) {
        missing.push(shot.shotId);
        continue;
      }
      // 视频素材 vs 静态图：视频自带音轨时用模型原生语音，不再叠 TTS（避免双重声音）
      // 注意：免费素材库（Wikimedia）也会返回 .ogv 等容器，必须纳入视频判定，否则被当静态图 → 冻结帧 + 丢音轨
      let isVideo = /\.(mp4|webm|mov|m4v|ogv|ogg|mkv|avi)$/i.test(local);
      // Broken-input gate: a video that ffprobe cannot time (truncated download, error page saved
      // as .mp4) would fail the whole single-pass filter_complex with an inscrutable error — swap
      // it for the product image instead of feeding it to ffmpeg, and log which shot degraded.
      if (isVideo && (await probeDuration(local)) <= 0) {
        if (shot.referenceCut) throw new ReferenceExportError(errText(req, `第 ${shot.shotId} 镜的视频无法解码，请替换该素材`, `Cannot decode the video in reference shot ${shot.shotId}. Replace this take.`));
        const fallback = toLocalPath(productImages[0]);
        console.warn(`[compose] 分镜 ${shot.shotId} 的视频素材无法解码（${local}），已降级为商品图兜底`);
        if (fallback && fallback !== local) {
          local = fallback;
          isVideo = /\.(mp4|webm|mov|m4v|ogv|ogg|mkv|avi)$/i.test(fallback);
        } else {
          missing.push(shot.shotId);
          continue;
        }
      }
      const nativeAudio = isVideo ? await videoHasAudio(local) : false;
      void buildVoiceover;

      // Effective duration:
      // 1) video with native voice → play out the full probed media length (up to 180s) so 30s/45s
      //    native-audio clips are never truncated mid-sentence;
      // 2) otherwise → script duration (silent video clips also pass sourceDuration for speed-fitting).
      let duration = shot.duration || 3;
      const voiceSec: number | undefined = undefined;
      let sourceDuration: number | undefined;
      if (nativeAudio) {
        const mediaDur = await probeDuration(local);
        if (mediaDur > 0) {
          duration = Math.min(Math.max(mediaDur, 1.5), 180);
          sourceDuration = mediaDur;
        }
      } else if (isVideo) {
        const mediaDur = await probeDuration(local);
        if (mediaDur > 0) sourceDuration = mediaDur;
      }

      if (shot.referenceCut) {
        // Round absolute cut positions on the output's 30 fps clock, so rounding errors never accumulate.
        duration = (Math.round(shot.referenceCut.end * 30) - Math.round(shot.referenceCut.start * 30)) / 30;
        if (duration <= 0) throw new ReferenceExportError(errText(req, `第 ${shot.shotId} 镜不足一帧（输出为 30 fps）`, `Reference shot ${shot.shotId} is shorter than a frame at 30 fps`));
        if (voiceSec && voiceSec > duration + 1 / 30) {
          throw new ReferenceExportError(errText(req, `第 ${shot.shotId} 镜的旁白超过参考镜头时长，请缩短旁白再合成`, `Shorten the narration for reference shot ${shot.shotId} to fit its edit interval`));
        }
      }
      const segment = shot.referenceCut?.segment;
      const sourceStart = segment && segment.path === ref ? segment.offset : undefined;
      let effectiveTransition = shot.referenceCut ? "direct_concat" : shot.transition || "ai_start_end";
      // Continuity-aware fallback: when a shot has no explicit user override from the compose UI
      // and uses the default `ai_start_end` (or `direct_concat` from legacy scripts) without a
      // verified AI seam, soften the splice with a smooth cross-fade instead of a jarring hard cut.
      if (
        rendered.length > 0 &&
        !shot.referenceCut &&
        !explicitTransitionShots.has(shot.shotId) &&
        effectiveTransition === "ai_start_end"
      ) {
        const prevRendered = rendered[rendered.length - 1];
        const prevRow = assetRowByShot.get(prevRendered.shot.shotId);
        const curRow = assetRowByShot.get(shot.shotId);
        const prevPlan =
          prevRow?.generationPlan && "referenceRoles" in prevRow.generationPlan
            ? prevRow.generationPlan
            : undefined;
        const curPlan =
          curRow?.generationPlan && "referenceRoles" in curRow.generationPlan
            ? curRow.generationPlan
            : undefined;
        const curOpeningKeyframe = curRow?.thumbnailPath || curRow?.filePath;
        const prevPinnedNext =
          prevRendered.clip.type === "video" &&
          (prevPlan?.seamMode === "pin-next"
            ? prevPlan.targetShotId === shot.shotId &&
              (!prevPlan.targetKeyframeUrl || prevPlan.targetKeyframeUrl === curOpeningKeyframe)
            : prevPlan?.seamMode === undefined &&
              prevPlan?.strategy === "keyframe" &&
              Boolean(prevPlan.referenceRoles.includes("end-frame")));
        const curTailContinued =
          isVideo &&
          prevRendered.clip.type === "video" &&
          Boolean(
            prevRow?.filePath &&
              curRow?.thumbnailPath &&
              curRow.thumbnailPath === `${prevRow.filePath}${LAST_FRAME_SUFFIX}` &&
              (!curPlan?.seamMode ||
                (curPlan.seamMode === "tail-prev" &&
                  (curPlan.sourceTailOfShotId === undefined ||
                    curPlan.sourceTailOfShotId === prevRendered.shot.shotId))),
          );
        if (!prevPinnedNext && !curTailContinued && prevRendered.duration >= 1.2 && duration >= 1.2) {
          effectiveTransition = "ffmpeg_fade";
        }
      }
      const clip: ClipInput = {
        ...(sourceStart !== undefined && { sourceStart }),
        type: isVideo ? "video" : "image",
        filePath: local,
        duration,
        transition: effectiveTransition,
        ...(isVideo ? { hasAudio: nativeAudio } : { motion: defaultMotion(shot) }),
        ...(!shot.referenceCut && sourceDuration && { sourceDuration }),
      };
      rendered.push({ shot, clip, duration, voiceSec });
    }
    }

    if (missing.length && shots.some((shot) => shot.referenceCut)) throw new ReferenceExportError(errText(req,
      `参考时间线缺少镜头素材：${missing.join(", ")}`, `Missing media for reference shots: ${missing.join(", ")}`));
    if (rendered.length === 0) throw new Error("没有可用素材");

    // acrossfade for ffmpeg_fade transitions consumes the previous clip's last FADE_DURATION:
    // pad voiced clips followed by a fade so the cross-fade only ever eats tail silence,
    // never the last words of narration (nor lets the next voice ride over them)
    const paddedDurations = padDurationsForFade(
      rendered.map((r) => ({
        duration: r.duration,
        transition: r.clip.transition,
        hasVoice: Boolean(r.clip.audioPath || r.clip.hasAudio),
      }))
    );
    rendered.forEach((r, i) => {
      r.duration = paddedDurations[i];
      r.clip.duration = paddedDurations[i];
    });

    const clips = rendered.map((r) => r.clip);

    // Subtitle + overlay timeline (pure functions in timeline.ts): accumulates the rendered
    // segments' effective durations in lockstep with the composer's xfade timeline; caption
    // cards follow the actual speech window (not the padded tail) and cards spilling across
    // fade transitions are clamped so two captions never over-print
    const timeline = buildSubtitleTimeline(
      rendered.map((r): TimelineSegment => {
        const ov = r.shot.textOverlay;
        return {
          duration: r.duration,
          transition: r.clip.transition,
          // captions must never show the [pause] breath marker
          voiceover: r.shot.voiceover ? stripPauseMarks(r.shot.voiceover) : undefined,
          voiceSec: r.voiceSec,
          // real word timestamps (free Edge TTS) → exact karaoke sync + word-snapped caption cards
          ...(r.words ? { words: r.words } : {}),
          overlay:
            ov && ov.style !== "subtitle" && ov.text
              ? { text: ov.text, style: ov.style as "title" | "highlight" | "price" }
              : undefined,
        };
      })
    );
    // Hold each silent example's complete sentence, including the price and
    // currency unit, for its full slot. Narrated clips keep their word timing.
    const silentExample = LOCAL_SHOWCASE_IDS.includes(project.templateId ?? "") && !ttsConfig &&
      rendered.every((r) => !r.clip.hasAudio);
    const subtitleTexts = subtitleDisabled ? [] : silentExample ? timeline.karaokeLines : timeline.cues;
    const karaokeLines = subtitleDisabled ? [] : timeline.karaokeLines;
    const overlays: { text: string; style: "title" | "highlight" | "price" | "badge"; startTime: number; endTime: number }[] = [
      ...timeline.overlays,
    ];

    // 可选叠加：片头 AIGC 合规角标（默认开）+ 片尾购买 CTA（带货转化），按 body 开关
    overlays.push(
      ...buildComplianceOverlays(
        {
          ctaText: typeof body.ctaText === "string" ? body.ctaText : undefined,
          aigcBadge,
          aigcBadgeText: typeof body.aigcBadgeText === "string" ? body.aigcBadgeText : undefined,
        },
        timeline.total
      )
    );

    // 背景音乐（可选）：① 用户上传的 bgmPath；② freeBgm=true 时自动取一条免费 CC 音乐。合成时混入并自动压低。
    let bgmLocal = body.bgmPath ? toLocalPath(body.bgmPath) : undefined;
    if (!bgmLocal && body.freeBgm === true) {
      // 配乐情绪：① 用户在视频页显式选的 bgmMood 优先；② 否则按商品品类自动挑（美妆→upbeat / 美食→warm…）
      const moodQuery =
        typeof body.bgmMood === "string" && body.bgmMood
          ? moodQueryForMood(body.bgmMood)
          : moodQueryForCategory(project.productCategory);
      const free = await fetchFreeBgm(id, moodQuery);
      if (free) {
        bgmLocal = free.localPath;
        // CC 音乐多需署名：记录来源，便于导出 credits / 用户在成片署名（CC BY 等）
        console.info(`[bgm] 免费配乐: ${free.author} · ${free.license} · ${free.sourceUrl}`);
      }
    }

    const hasVoiceTrack = rendered.some((item) => Boolean(item.clip.audioPath || item.clip.hasAudio));
    const bgmMix = resolveBgmMix({ volume: body.bgmVolume, duck: body.bgmDuck, hasVoice: hasVoiceTrack });
    const config: ComposeConfig = {
      projectId: id,
      clips,
      output: {
        ...outputCfg,
        ...(bgmLocal && { bgmPath: bgmLocal, bgmVolume: bgmMix.volume, bgmDuck: bgmMix.duck }),
        // voice grounding (TTS de-broadcast + room-tone bed) defaults ON in the composer when a
        // TTS track exists; body.voiceGround === false is the explicit opt-out for a clean read
        ...(body.voiceGround === false && { voiceGround: false }),
      },
      subtitle:
        subtitleTexts.length > 0
          ? {
              texts: subtitleTexts,
              position: subtitlePosition,
              ...captionPresetOverrides(captionPreset),
              ...(project.templateId === SAAS_TEMPLATE_ID && { bottomInset: 0.09, fontSizeRatio: 0.033 }),
              ...(project.templateId === PODCAST_TEMPLATE_ID && { bottomInset: 0.1, fontSizeRatio: 0.055 }),
            }
          : undefined,
      overlays: overlays.length > 0 ? overlays : undefined,
    };

    // 商品卡贴片（opt-in）：先写入 config.productCard，确保下方 ASS/字幕安全区计算能感知商品卡高度避免重叠
    if (body.productCard === true) {
      const rawCardSources = Array.isArray(body.productCardImages)
        ? body.productCardImages.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 3)
        : productImages.slice(0, 3);
      const cardImgs = rawCardSources
        .map((src) => toLocalPath(src))
        .filter((p): p is string => Boolean(p));
      if (cardImgs.length > 0) {
        config.productCard = {
          imagePath: cardImgs[0],
          imagePaths: cardImgs,
          name: (project.productName as string) || project.name || undefined,
          price: (project.productPrice as string) || undefined,
        };
      }
    }

    // karaoke per-character subtitles (opt-in via the karaoke flag or captionPreset=karaoke):
    // whole-sentence ASS \k burn-in via libass, replacing the rapid short caption cards
    const wantKaraoke = body.karaoke === true || (captionPreset && CAPTION_PRESETS[captionPreset].karaoke === true);
    const useAss = (subtitleTexts.length > 0 || overlays.length > 0) && (await needsAssFallback());
    const wantViralAss =
      !useAss &&
      !wantKaraoke &&
      !silentExample &&
      subtitleTexts.length > 0 &&
      captionPreset === "bold" &&
      (await hasLibassSubtitles());
    if (useAss || (wantKaraoke && karaokeLines.length > 0)) {
      const ass = useAss
        ? buildFallbackAss(config, wantKaraoke ? karaokeLines : undefined)
        : buildKaraokeAss(karaokeLines, { fontName: resolveChineseFontFamily(), position: subtitlePosition });
      const assDir = join(getDataDir(), "output", id);
      await mkdir(assDir, { recursive: true });
      const assPath = join(assDir, `karaoke_${comp.id}.ass`);
      await writeFile(assPath, ass, "utf8");
      config.subtitle = { texts: [], karaokeAssPath: assPath };
      if (useAss) config.overlays = undefined; // The fallback already contains these, including the badge.
    } else if (wantViralAss) {
      // Align per-shot native-audio clips to real speech intervals via FFmpeg VAD and burn
      // boxless outlined pop-in ASS typography matching the continuous drama film pipeline.
      const cutBounds = segmentBoundaries(rendered.map((r) => ({ duration: r.duration, transition: r.clip.transition })));
      const segStarts = [0, ...cutBounds];
      const viralCues: FilmSubtitleCue[] = [];
      for (let i = 0; i < rendered.length; i++) {
        const item = rendered[i];
        const segStart = segStarts[i] ?? 0;
        const segEnd = i < cutBounds.length ? cutBounds[i] : timeline.total;
        const segDur = Math.max(0.2, segEnd - segStart);
        const rawText = stripPauseMarks(item.shot.voiceover || "");
        if (!rawText) continue;
        const shotForSync: Shot = { ...item.shot, voiceover: rawText, duration: segDur };
        let speechIntervals: SpeechInterval[] | undefined;
        if (item.clip.type === "video" && item.clip.hasAudio) {
          try {
            const detected = await detectSpeechIntervals(item.clip.filePath, segDur);
            if (detected.length > 0) speechIntervals = detected;
          } catch {
            /* fall back to proportional chunking */
          }
        }
        const clipCues = buildSyncedFilmSubtitleCuesForWindow([shotForSync], segStart, segDur, speechIntervals);
        for (const c of clipCues) {
          const s = Number(Math.max(segStart, c.startTime).toFixed(3));
          const e = Number(Math.min(segEnd - 0.02, c.endTime).toFixed(3));
          if (e > s + 0.05) {
            viralCues.push({ text: c.text, startTime: s, endTime: e });
          }
        }
      }
      if (viralCues.length > 0) {
        const dims = expectedDimensions(outputCfg.resolution, outputCfg.aspectRatio) ?? { width: 720, height: 1280 };
        const hasCard = Boolean(config.productCard?.imagePaths?.some(Boolean) || config.productCard?.imagePath);
        const ass = buildFilmViralAss(viralCues, dims.width, dims.height, {
          position: subtitlePosition,
          bottomRatio: hasCard ? CAPTION_SAFE_BOTTOM_RATIO : CAPTION_SAFE_BOTTOM_RATIO_NOCARD,
        });
        const assDir = join(getDataDir(), "output", id);
        await mkdir(assDir, { recursive: true });
        const assPath = join(assDir, `viral_${comp.id}.ass`);
        await writeFile(assPath, ass, "utf8");
        config.subtitle = { texts: [], karaokeAssPath: assPath };
      }
    }

    // Code-rendered e-commerce overlay cards (opt-in via overlayPreset / ecommerceOverlay / ecommerceOverlays)
    let overlayTempDir: string | undefined;
    const requestedEcomOverlays = normalizeEcommerceOverlayRequests(
      {
        overlayPreset: body.overlayPreset,
        ecommerceOverlay: body.ecommerceOverlay,
        ecommerceOverlays: body.ecommerceOverlays,
      },
      {
        productName: (project.productName as string) || project.name || undefined,
        productPrice: (project.productPrice as string) || undefined,
        ctaText: typeof body.ctaText === "string" ? body.ctaText : undefined,
        bullets: shots
          .map((s) => s.textOverlay?.text || s.description)
          .filter((v): v is string => Boolean(v && v.trim()))
          .slice(0, 3),
        platform: typeof body.platform === "string" ? body.platform : undefined,
        totalDuration: timeline.total,
      }
    );
    if (requestedEcomOverlays.length > 0) {
      overlayTempDir = join(getDataDir(), "output", id, `overlays_${comp.id}`);
      const renderedOverlays = await renderEcommerceOverlaysToFiles(requestedEcomOverlays, overlayTempDir);
      if (renderedOverlays.overlays.length > 0) {
        config.ecommerceOverlays = renderedOverlays.overlays;
        if (typeof body.platform === "string" && body.platform.trim()) {
          config.platform = body.platform.trim();
        }
      } else if (renderedOverlays.warning) {
        composeWarnings.push({ code: "ecommerce_overlay_raster_unavailable", shotId: 0 });
      }
    }

        // 执行合成（FFmpeg）
        let outputPath: string;
        try {
          outputPath = await composeVideo(config);
        } finally {
          if (overlayTempDir) {
            await rm(overlayTempDir, { recursive: true, force: true }).catch(() => {});
          }
        }
        // Splice-point sidecar (same pattern as the BGM credit sidecar): the composer's actual
        // fade-aware segment boundaries. The smart contact sheet reads this as the authoritative
        // cut list — per-frame scene detection cannot see gradual cross-fades. Best-effort only.
        const boundaries = segmentBoundaries(rendered.map((r) => ({ duration: r.duration, transition: r.clip.transition })));
        const starts = [0, ...boundaries];
        const stemDirName = `stems_${comp.id}`;
        let renderedStems: { voicePath?: string; bgmPath?: string } = {};
        if (exportAudioStems) {
          try {
            renderedStems = await renderAudioStems({
              clips: rendered.map((r) => ({ duration: r.duration, transition: r.clip.transition, audioPath: r.clip.audioPath })),
              bgmPath: bgmLocal,
              bgmVolume: bgmMix.volume,
              totalDuration: timeline.total,
              outputDir: join(getDataDir(), "output", id, stemDirName),
            });
          } catch (error) {
            console.warn("音轨 stem 导出失败（不阻断成片）:", error);
          }
        }
        const dialogueClips = rendered.flatMap((r, index) => r.clip.audioPath ? [{
          source: fileNameOf(r.clip.audioPath),
          start: Number((starts[index] ?? 0).toFixed(3)),
          end: Number(((starts[index] ?? 0) + r.duration).toFixed(3)),
        }] : []);
        const nativeClips = rendered.flatMap((r, index) => r.clip.hasAudio && r.clip.type === "video" ? [{
          source: fileNameOf(r.clip.filePath),
          start: Number((starts[index] ?? 0).toFixed(3)),
          end: Number(((starts[index] ?? 0) + r.duration).toFixed(3)),
        }] : []);
        const audioTracks = [
          ...(dialogueClips.length ? [{ id: "A1", role: "dialogue", clips: dialogueClips }] : []),
          ...(nativeClips.length ? [{ id: "A2", role: "native", clips: nativeClips }] : []),
          ...(bgmLocal ? [{ id: "A3", role: "bgm", source: fileNameOf(bgmLocal), start: 0, end: Number(timeline.total.toFixed(3)), volume: bgmMix.volume, duck: bgmMix.duck }] : []),
        ];
        await writeFile(
          `${outputPath}.timeline.json`,
          JSON.stringify({
            version: 1,
            boundaries,
            shotIds: rendered.map(({ shot }) => shot.shotId),
            // Keep the original copy and take for later caption-only exports,
            // including A/B overrides. No absolute source paths in the sidecar.
            captionSources: rendered.map(({ shot, clip }) => ({
              shotId: shot.shotId,
              text: stripPauseMarks(shot.voiceover || ""),
              scriptText: stripPauseMarks(selected.shots?.find((s) => s.shotId === shot.shotId)?.voiceover || ""),
              price: shot.textOverlay?.style === "price" ? shot.textOverlay.text : "",
              assetId: assetRows.find((a) => a.shotId === shot.shotId && toLocalPath(a.filePath ?? undefined) === clip.filePath)?.id,
              sourceStart: clip.sourceStart ?? 0,
            })),
            total: timeline.total,
            audioTracks,
            ...(exportAudioStems ? {
              audioStems: {
                voiceUrl: renderedStems.voicePath ? `/api/output/${id}/${stemDirName}/voice.wav` : null,
                bgmUrl: renderedStems.bgmPath ? `/api/output/${id}/${stemDirName}/bgm.wav` : null,
              },
            } : {}),
            // structured degradation log (TTS fallbacks / failed shots) — surfaced by tooling later
            ...(composeWarnings.length > 0 ? { warnings: composeWarnings } : {}),
          }),
          "utf8"
        ).catch(() => {});
        // 封面缩略图：抽首帧存成片旁（本地抽取永不过期），作品流/项目卡靠它凭画面找片；失败不阻断
        const thumbnailPath = await extractFirstFrame(outputPath);
        // 完成：更新合成记录与项目状态
        // Persist bgmPath as well: credits and the release gate both read compositions.bgmPath to
        // locate the BGM's .credit.json provenance sidecar, but nothing ever wrote the column, so
        // BGM licensing (free CC attribution included) never reached the manifest.
        await db
          .update(compositions)
          .set({ outputPath, status: "done", ...(thumbnailPath && { thumbnailPath }), ...(bgmLocal && { bgmPath: bgmLocal }) })
          .where(eq(compositions.id, comp.id));
        await db.update(projects).set({ status: "done", updatedAt: new Date() }).where(eq(projects.id, id));
      } catch (e) {
        console.error("后台合成失败:", e);
        await db.update(compositions).set({ status: "failed", failureReason: e instanceof ReferenceExportError || e instanceof NarrationError ? e.message : null }).where(eq(compositions.id, comp.id)).catch(() => {});
        await db.update(projects).set({ status: "video", updatedAt: new Date() }).where(eq(projects.id, id)).catch(() => {});
      }
    })();

    // 立即返回，前端轮询 GET /api/project/[id]/compose 直到 status=done/failed
    return NextResponse.json({ compositionId: comp.id, status: "composing" }, { status: 202 });
  } catch (error) {
    console.error("视频合成失败:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "视频合成失败" },
      { status: 500 }
    );
  }
}
