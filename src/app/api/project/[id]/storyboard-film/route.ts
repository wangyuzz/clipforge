import { authorize, session } from "@/lib/randian-session";
import { NextRequest, NextResponse } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile, readFile, mkdir, rm, copyFile } from "fs/promises";
import { existsSync } from "node:fs";
import { join } from "path";
import { getDataDir } from "@/lib/paths";
import { getDb } from "@/lib/db";
import { scripts, assets, compositions, settings, projects, aiTasks } from "@/lib/db/schema";
import { and, desc, eq } from "drizzle-orm";
import { createProvider } from "@/lib/providers";
import { ProviderError } from "@/lib/providers/base";
import { GRID_MAX_SHOTS } from "@/lib/storyboard-grid";
import {
  buildStoryboardFilmPrompt,
  buildSegmentedAudioFilter,
  dialogueDensityWarnings,
  filmTotalSeconds,
  filmDurationFit,
  planFilmSegments,
  referenceQuotaCheck,
  resolveFilmModel,
  shouldUsePreviousTail,
  FILM_MAX_SECONDS,
  FILM_SEGMENTED_MAX_SECONDS,
  FILM_MAX_SHOTS,
} from "@/lib/storyboard-film";
import {
  cleanupFilmJobSegments,
  filmJobDir,
  isFilmJobActive,
  readFilmJob,
  requestCancelFilmRunner,
  toPublicFilmJob,
  tryRegisterFilmRunner,
  unregisterFilmRunner,
  writeFilmJob,
  type ActiveFilmRunner,
  type FilmJobResult,
  type FilmJobState,
} from "@/lib/storyboard-film-job";
import { getVideoModelCapabilities } from "@/lib/model-capabilities";
import {
  getVideoModelSpec,
  pickSupportedResolution,
} from "@/lib/randian";
import {
  buildHeroShotPlan,
  getHeroPreset,
  listHeroPresets,
  type HeroBeat,
  type HeroReferenceInput,
  type HeroShotPlanInput,
} from "@/lib/omnimodal-hero";
import { ATLAS_BASE_URL } from "@/lib/atlas-onekey";
import { resolveLocalMediaPath, resolveUploadFilePath, toRemoteUsableImage } from "@/lib/remote-image";
import { ffmpegBin, filterScriptFlag } from "@/lib/ffmpeg-path";
import { probeMedia } from "@/lib/media-probe";
import { extractLastFrame } from "@/lib/video-composer/frame-extract";
import {
  buildFilmDrawtextChain,
  buildFilmSubtitleFilterStage,
  buildSegmentedFilmSubtitleCues,
  buildSyncedFilmSubtitleCuesForWindow,
} from "@/lib/storyboard-film-subtitles";
import { detectSpeechIntervals } from "@/lib/film-subtitle-sync";
import type { ScriptCharacter, Shot } from "@/lib/db/schema";
import { recordAiTask, updateAiTask } from "@/lib/ai-tasks";
import { apiError, errText } from "@/lib/api-error";

const execFileAsync = promisify(execFile);

const RESOLUTION_SHORT_SIDE: Record<string, number> = {
  "480p": 480,
  "720p": 720,
  "768p": 768,
  "1080p": 1080,
  "1440p": 1440,
  "2k": 1440,
  "4k": 2160,
};

function fitRandianSize(
  width: number,
  height: number,
  modelId: string,
  videoSpecs?: ReturnType<typeof session> extends infer S
    ? S extends { account: { videoSpecs?: infer V } }
      ? V
      : never
    : never,
): { width: number; height: number; resolution: string } {
  const shortSide = Math.min(width, height);
  const requested =
    shortSide >= 2160
      ? "4k"
      : shortSide >= 1440
        ? "2k"
        : shortSide >= 1080
          ? "1080p"
          : shortSide === 768
            ? "768p"
            : shortSide <= 480
              ? "480p"
              : "720p";
  const spec = getVideoModelSpec(modelId, videoSpecs);
  const resolution = pickSupportedResolution(requested, spec);
  const desiredShort = RESOLUTION_SHORT_SIDE[resolution];
  if (desiredShort && shortSide > 0 && resolution !== requested) {
    const scale = desiredShort / shortSide;
    return {
      width: Math.max(2, Math.round((width * scale) / 2) * 2),
      height: Math.max(2, Math.round((height * scale) / 2) * 2),
      resolution,
    };
  }
  return { width, height, resolution };
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp|gif)$/i;

/** Resolve whether custom relay model passthrough is enabled (request body > env > DB setting). */
async function resolveRelayPassthrough(
  db: ReturnType<typeof getDb>,
  bodyFlag: boolean | undefined
): Promise<boolean> {
  if (typeof bodyFlag === "boolean") return bodyFlag;
  const envVal = (process.env.CLIPFORGE_RELAY_PASSTHROUGH ?? "").trim().toLowerCase();
  if (envVal === "1" || envVal === "true") return true;
  try {
    const rows = await db
      .select()
      .from(settings)
      .where(eq(settings.key, "video_relay_passthrough"));
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row || typeof row !== "object" || !("value" in row)) return false;
    const v = (row as { value?: unknown }).value;
    if (typeof v === "boolean") return v;
    if (typeof v === "number") return v === 1;
    if (typeof v === "string") {
      const s = v.trim().toLowerCase();
      return s === "1" || s === "true";
    }
    return false;
  } catch {
    return false;
  }
}

/** A shot's usable keyframe IMAGE: an image asset's filePath, or a video asset's preserved keyframe */
function shotKeyframe(asset: { filePath?: string | null; thumbnailPath?: string | null } | undefined): string | undefined {
  if (!asset) return undefined;
  if (asset.filePath && IMAGE_EXT_RE.test(asset.filePath)) return asset.filePath;
  if (asset.thumbnailPath && IMAGE_EXT_RE.test(asset.thumbnailPath)) return asset.thumbnailPath;
  return undefined;
}

/**
 * GET /api/project/[id]/storyboard-film?scriptId=... — read live or persisted film job progress
 * so leaving the page or restarting the desktop app reconnects cleanly without losing progress.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-zA-Z0-9-]+$/.test(id)) {
    return apiError(req, "无效的项目ID", "Invalid project id", 400);
  }
  const db = getDb();
  let scriptId = req.nextUrl.searchParams.get("scriptId")?.trim() || "";
  if (!scriptId) {
    const [active] = await db
      .select({ id: scripts.id })
      .from(scripts)
      .where(eq(scripts.projectId, id))
      .orderBy(desc(scripts.selected), desc(scripts.version))
      .limit(1);
    scriptId = active?.id ?? "";
  }
  if (!scriptId) {
    return NextResponse.json({ job: null });
  }
  const job = await readFilmJob(id, scriptId);
  return NextResponse.json({ job: job ? toPublicFilmJob(job) : null });
}

/**
 * DELETE /api/project/[id]/storyboard-film?scriptId=... — immediately stop an active background
 * film job (keeping any already-paid cloud taskId in the checkpoint so zero quota is wasted),
 * or permanently dismiss a cancelled/interrupted/failed checkpoint banner with `?dismiss=1`.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-zA-Z0-9-]+$/.test(id)) {
    return apiError(req, "无效的项目ID", "Invalid project id", 400);
  }
  const scriptId = req.nextUrl.searchParams.get("scriptId")?.trim() || "";
  if (!scriptId) {
    return apiError(req, "缺少 scriptId", "Missing scriptId", 400);
  }
  const dismiss = req.nextUrl.searchParams.get("dismiss") === "1";
  const cancelledRunning = requestCancelFilmRunner(id, scriptId);
  const existing = await readFilmJob(id, scriptId);
  if (existing && existing.status !== "done") {
    existing.status = "cancelled";
    existing.stage = "cancelled";
    existing.cancelRequested = true;
    if (dismiss) existing.dismissed = true;
    else existing.dismissed = false;
    existing.error = undefined;
    await writeFilmJob(existing);
  }
  return NextResponse.json({
    ok: true,
    cancelledRunning,
    job: existing ? toPublicFilmJob(existing) : null,
  });
}

class FilmJobCancelledError extends Error {
  constructor() {
    super("已停止连贯整片生成");
    this.name = "FilmJobCancelledError";
  }
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Shared reference-slot planner used by both dryRun preview and background segment submission
 * so preview counts, prompt `@ImageN` indices, and submitted images stay 100% identical.
 */
function planSegmentRefsForModel(params: {
  shotCount: number;
  hasCharacterSheet: boolean;
  hasProductImage: boolean;
  hasTailSlot: boolean;
  hasOpeningAnchorSlot: boolean;
  model: string;
  provider?: string;
}) {
  let used = (params.hasCharacterSheet ? 1 : 0) + params.shotCount;
  const includeTail =
    params.hasTailSlot && referenceQuotaCheck(used + 1, params.model, params.provider).ok;
  if (includeTail) used += 1;
  const includeProduct =
    params.hasProductImage && referenceQuotaCheck(used + 1, params.model, params.provider).ok;
  if (includeProduct) used += 1;
  const includeAnchor =
    params.hasOpeningAnchorSlot && referenceQuotaCheck(used + 1, params.model, params.provider).ok;
  if (includeAnchor) used += 1;
  return { includeTail, includeProduct, includeAnchor, totalRefs: used };
}

/** Decide whether a segment should reuse Scene 1's visual anchor (returning/staying in main scene, not cutaway B-roll). */
function shouldAttachOpeningAnchor(segIdx: number, segFirstShot: Shot | undefined, openingSceneId: string | undefined): boolean {
  if (segIdx < 2 || !segFirstShot) return false;
  if (segFirstShot.sceneRole === "cutaway" || segFirstShot.sceneRole === "visualization") return false;
  if (segFirstShot.continuity === "return") return true;
  const currScene = (segFirstShot.sceneId ?? "").trim();
  if (openingSceneId && currScene && currScene !== openingSceneId) return false;
  return true;
}

/**
 * Execute a persisted continuous film job in a detached background worker.
 * - Never aborts on HTTP client disconnect (page switches keep running!).
 * - Persists every segment's cloud `taskId` BEFORE polling and caches downloaded MP4s + tail frames on disk.
 * - Resuming after an app restart reuses finished segments and polls any in-flight `taskId` with zero duplicate billing.
 */
function launchPersistedFilmJob(
  job: FilmJobState,
  apiKey: string,
  shots: Shot[],
  characters: ScriptCharacter[] | null | undefined,
  preAcquiredRunner?: ActiveFilmRunner,
  liveVideoSpec?: { resolutions: string[]; durations: number[]; defaultDuration?: number },
): Promise<FilmJobResult> {
  let runner: ActiveFilmRunner;
  if (preAcquiredRunner) {
    runner = preAcquiredRunner;
  } else {
    const claim = tryRegisterFilmRunner(job.projectId, job.scriptId);
    if (!claim.acquired) {
      return Promise.reject(new Error("已有连贯整片任务正在后台运行中"));
    }
    runner = claim.runner;
  }
  const provider = createProvider({ name: job.provider, apiKey, baseUrl: job.baseUrl });
  const jobDir = filmJobDir(job.projectId, job.scriptId);

  const checkCancelled = () => {
    if (runner.cancelRequested || runner.abortController.signal.aborted) {
      throw new FilmJobCancelledError();
    }
  };

  const writeIfActive = async () => {
    checkCancelled();
    await writeFilmJob(job);
  };

  const planSegmentRefs = (shotCount: number, hasTailSlot: boolean, hasOpeningAnchorSlot: boolean) =>
    planSegmentRefsForModel({
      shotCount,
      hasCharacterSheet: Boolean(job.characterSheetUrl),
      hasProductImage: Boolean(job.productImageUrl),
      hasTailSlot,
      hasOpeningAnchorSlot,
      model: job.model,
      provider: job.provider,
    });

  const pollCloudTask = async (taskId: string, rowId: string | null): Promise<string> => {
    const deadline = Date.now() + 14 * 60 * 1000;
    let consecutiveErrors = 0;
    job.stage = "generating";
    await writeIfActive();
    while (Date.now() < deadline) {
      checkCancelled();
      await sleepAbortable(3000, runner.abortController.signal);
      checkCancelled();
      try {
        const state = await provider.getTaskStatus(taskId);
        checkCancelled();
        consecutiveErrors = 0;
        if (state.status === "failed" || state.status === "cancelled") {
          throw new ProviderError(state.error || "整片视频生成失败", "TASK_FAILED", job.provider);
        }
        if (typeof state.progress === "number" && Number.isFinite(state.progress)) {
          const pct = Math.min(99, Math.max(0, Math.round(state.progress)));
          if (job.progress !== pct) {
            job.progress = pct;
            await writeIfActive();
          }
        }
        if (state.status === "completed") {
          const videoUrl = state.result && "videoUrls" in state.result ? state.result.videoUrls?.[0] : undefined;
          if (!videoUrl) {
            await updateAiTask(rowId, { status: "unknown", error: "任务完成但未返回视频地址" });
            throw new Error("任务完成但未返回视频地址");
          }
          await updateAiTask(rowId, { status: "completed", resultUrls: [videoUrl], error: null });
          return videoUrl;
        }
      } catch (err) {
        if (err instanceof FilmJobCancelledError) throw err;
        if (err instanceof ProviderError && err.code === "TASK_FAILED") throw err;
        consecutiveErrors += 1;
        if (consecutiveErrors >= 10) throw err;
      }
    }
    throw new Error("整片生成等待超时，云端任务仍在运行，稍后可自动恢复取回");
  };

  const work = (async (): Promise<FilmJobResult> => {
    try {
      await mkdir(jobDir, { recursive: true });
      job.status = "running";
      job.cancelRequested = false;
      job.dismissed = false;
      job.error = undefined;
      await writeIfActive();

      const sheetRemote = job.characterSheetUrl ? await toRemoteUsableImage(job.characterSheetUrl) : undefined;
      const productRemote = job.productImageUrl ? await toRemoteUsableImage(job.productImageUrl) : undefined;
      const keyframeRemotes = await Promise.all(job.keyframes.map(toRemoteUsableImage));

      const segmentBuffers: Buffer[] = [];
      const taskIds: string[] = [];
      let lastModelId = job.model;
      let openingAnchorDataUri: string | undefined;
      let previousTailDataUri: string | undefined;

      for (let segIdx = 0; segIdx < job.segments.length; segIdx++) {
        const seg = job.segments[segIdx];
        const segShots = seg.shotIndices.map((idx) => shots[idx]).filter((s): s is Shot => Boolean(s));
        const prevSegShots =
          segIdx > 0
            ? job.segments[segIdx - 1].shotIndices.map((idx) => shots[idx]).filter((s): s is Shot => Boolean(s))
            : [];
        const nextSegShots =
          segIdx + 1 < job.segments.length
            ? job.segments[segIdx + 1].shotIndices.map((idx) => shots[idx]).filter((s): s is Shot => Boolean(s))
            : [];
        const prevLastShot = prevSegShots[prevSegShots.length - 1];
        const nextFirstShot = nextSegShots[0];
        job.segmentIndex = segIdx + 1;
        job.segmentDuration = seg.duration;

        // 1. Reuse already-downloaded segment file on resume (zero extra cost).
        const cachedSegPath = seg.fileName ? join(jobDir, seg.fileName) : "";
        if (cachedSegPath && existsSync(cachedSegPath)) {
          const segBuf = await readFile(cachedSegPath);
          segmentBuffers.push(segBuf);
          if (seg.taskId) taskIds.push(seg.taskId);
          if (seg.modelId) lastModelId = seg.modelId;
          previousTailDataUri = undefined;
          if (segIdx + 1 < job.segments.length) {
            const cachedTailPath = seg.tailFileName ? join(jobDir, seg.tailFileName) : "";
            if (cachedTailPath && existsSync(cachedTailPath)) {
              const tailBytes = await readFile(cachedTailPath);
              previousTailDataUri = `data:image/jpeg;base64,${tailBytes.toString("base64")}`;
            } else {
              try {
                const extracted = await extractLastFrame(cachedSegPath);
                if (extracted) {
                  const tailFile = `tail_${segIdx}.jpg`;
                  await copyFile(extracted, join(jobDir, tailFile));
                  await rm(extracted, { force: true }).catch(() => {});
                  seg.tailFileName = tailFile;
                  await writeFilmJob(job);
                  const tailBytes = await readFile(join(jobDir, tailFile));
                  previousTailDataUri = `data:image/jpeg;base64,${tailBytes.toString("base64")}`;
                }
              } catch {
                // best-effort continuity anchor
              }
            }
            if (segIdx === 0 && previousTailDataUri) {
              openingAnchorDataUri = previousTailDataUri;
            }
          }
          continue;
        }

        // 2. Check explicit user cancellation before polling or submitting.
        checkCancelled();

        let segBuf: Buffer;
        if (seg.taskId) {
          // Already paid & submitted before an app restart — NEVER resubmit; poll existing taskId.
          taskIds.push(seg.taskId);
          if (seg.modelId) lastModelId = seg.modelId;
          try {
            const videoUrl = await pollCloudTask(seg.taskId, seg.aiTaskRowId ?? null);
            checkCancelled();
            segBuf = await loadVideoBuffer(videoUrl, runner.abortController.signal);
            checkCancelled();
          } catch (error) {
            if (error instanceof FilmJobCancelledError) throw error;
            const failed = error instanceof ProviderError && error.code === "TASK_FAILED";
            const message = error instanceof Error ? error.message : String(error);
            await updateAiTask(seg.aiTaskRowId ?? null, { status: failed ? "failed" : "unknown", error: message });
            if (failed) {
              // Cloud definitively rejected this taskId; clear it so a later manual retry can submit fresh.
              seg.taskId = undefined;
              seg.aiTaskRowId = null;
            }
            throw error;
          }
        } else {
          job.stage = "submitting";
          job.progress = 0;
          await writeIfActive();
          const segShotRefs = seg.shotIndices
            .map((idx) => keyframeRemotes[idx])
            .filter((u): u is string => Boolean(u));
          const openingSceneId = (shots[0]?.sceneId ?? "").trim() || undefined;
          const currFirstShot = segShots[0];
          const wantsTail = segIdx > 0 && shouldUsePreviousTail(prevLastShot, currFirstShot);
          const isSceneCut = segIdx > 0 && !wantsTail;
          const hasAnchor =
            shouldAttachOpeningAnchor(segIdx, currFirstShot, openingSceneId) &&
            Boolean(openingAnchorDataUri);
          const refPlan = planSegmentRefs(
            segShotRefs.length,
            wantsTail && Boolean(previousTailDataUri),
            hasAnchor,
          );
          const canAttachTail = refPlan.includeTail && wantsTail && Boolean(previousTailDataUri);
          const canAttachProduct = refPlan.includeProduct && Boolean(productRemote);
          const canAttachAnchor = refPlan.includeAnchor && hasAnchor;
          const segPrompt = buildStoryboardFilmPrompt(
            segShots,
            characters,
            {
              characterSheet: !!sheetRemote,
              productImage: canAttachProduct,
              openingAnchor: canAttachAnchor,
              previousTail: canAttachTail,
            },
            {
              targetSeconds: seg.duration,
              ...(job.segments.length > 1 && {
                sceneContext: {
                  sceneIndex: segIdx + 1,
                  sceneCount: job.segments.length,
                  isSceneCut,
                  previousShotSummary: prevLastShot?.description,
                  previousLastLine: prevLastShot?.voiceover,
                  nextSceneHint: nextFirstShot?.description,
                },
              }),
            },
          );
          const segRefs = [
            ...(sheetRemote ? [sheetRemote] : []),
            ...(canAttachProduct && productRemote ? [productRemote] : []),
            ...(canAttachAnchor && openingAnchorDataUri ? [openingAnchorDataUri] : []),
            ...(canAttachTail && previousTailDataUri ? [previousTailDataUri] : []),
            ...segShotRefs,
          ];
          const segOptions = {
            ...(job.options ?? {}),
            ...(liveVideoSpec ? { videoSpec: liveVideoSpec } : {}),
            modelId: job.model,
            mode: "video-to-video" as const,
            prompt: segPrompt,
            referenceImageUrls: segRefs,
            duration: seg.duration,
            width: job.width,
            height: job.height,
            ...(job.resolution ? { resolution: job.resolution } : {}),
            audioEnabled: true,
            ...(job.allowCustomPassthrough && { allowCustomPassthrough: true }),
          };
          if (!provider.submitVideoTask || !provider.waitForTask) {
            const result = await provider.generateVideo(segOptions);
            checkCancelled();
            segBuf = await loadVideoBuffer(result.videoUrls?.[0], runner.abortController.signal);
            checkCancelled();
            if (result.taskId) {
              seg.taskId = result.taskId;
              taskIds.push(result.taskId);
            }
            lastModelId = result.modelId || lastModelId;
            seg.modelId = lastModelId;
          } else {
            const { taskId, modelId } = await provider.submitVideoTask(segOptions);
            const rowId = await recordAiTask({
              projectId: job.projectId,
              scriptId: job.scriptId,
              provider: job.provider,
              model: modelId,
              mediaType: "video",
              mode: "video-to-video",
              prompt: segPrompt,
              taskId,
            });
            // Persist paid taskId to disk IMMEDIATELY before polling (even if cancel raced with submit!).
            seg.taskId = taskId;
            seg.modelId = modelId;
            seg.aiTaskRowId = rowId;
            taskIds.push(taskId);
            lastModelId = modelId;
            if (runner.cancelRequested || runner.abortController.signal.aborted) {
              job.status = "cancelled";
              job.stage = "cancelled";
              job.cancelRequested = true;
              job.error = undefined;
              await writeFilmJob(job);
              throw new FilmJobCancelledError();
            }
            await writeFilmJob(job);
            try {
              const videoUrl = await pollCloudTask(taskId, rowId);
              checkCancelled();
              segBuf = await loadVideoBuffer(videoUrl, runner.abortController.signal);
              checkCancelled();
            } catch (error) {
              if (error instanceof FilmJobCancelledError) throw error;
              const failed = error instanceof ProviderError && error.code === "TASK_FAILED";
              const message = error instanceof Error ? error.message : String(error);
              await updateAiTask(rowId, { status: failed ? "failed" : "unknown", error: message });
              if (failed) {
                seg.taskId = undefined;
                seg.aiTaskRowId = null;
              }
              throw error;
            }
          }
        }

        // Persist downloaded segment MP4 so future restarts never re-generate it.
        const segFileName = `seg_${segIdx}.mp4`;
        const segDiskPath = join(jobDir, segFileName);
        await writeFile(segDiskPath, segBuf);
        seg.fileName = segFileName;
        segmentBuffers.push(segBuf);

        previousTailDataUri = undefined;
        if (segIdx + 1 < job.segments.length) {
          checkCancelled();
          job.stage = "extracting_tail";
          await writeIfActive();
          try {
            const extracted = await extractLastFrame(segDiskPath);
            if (extracted) {
              const tailFile = `tail_${segIdx}.jpg`;
              await copyFile(extracted, join(jobDir, tailFile));
              await rm(extracted, { force: true }).catch(() => {});
              seg.tailFileName = tailFile;
              const tailBytes = await readFile(join(jobDir, tailFile));
              previousTailDataUri = `data:image/jpeg;base64,${tailBytes.toString("base64")}`;
              if (segIdx === 0) {
                openingAnchorDataUri = previousTailDataUri;
              }
            }
          } catch {
            // best-effort continuity anchor
          }
        }
        await writeIfActive();
      }

      // 3. Finalize: stitch (if multi-scene) + burn crisp subtitles + persist composition.
      checkCancelled();
      job.stage = "stitching";
      job.progress = 96;
      await writeIfActive();

      const size = { width: job.width, height: job.height };
      const saved =
        job.segments.length === 1
          ? await persistFilmFromBuffer(job.projectId, job.scriptId, segmentBuffers[0], lastModelId, size, {
              burnSubtitles: job.burnSubtitles,
              shots,
            })
          : await persistSegmentedFilm(job.projectId, job.scriptId, segmentBuffers, lastModelId, size, {
              burnSubtitles: job.burnSubtitles,
              segmentShots: job.segments.map((s) => s.shotIndices.map((idx) => shots[idx]).filter((x): x is Shot => Boolean(x))),
              segmentPlannedDurations: job.segments.map((s) => s.duration),
            });

      const finalResult: FilmJobResult = {
        ...saved,
        taskId: taskIds.join(","),
        modelId: lastModelId,
        seconds: job.totalSeconds,
        segmentCount: job.segments.length,
      };
      // Re-check cancellation right before transitioning to done so a late cancel during FFmpeg never gets overwritten.
      checkCancelled();
      job.status = "done";
      job.stage = "done";
      job.progress = 100;
      job.result = finalResult;
      job.error = undefined;
      await writeFilmJob(job);
      await cleanupFilmJobSegments(job.projectId, job.scriptId, job);
      return finalResult;
    } catch (error) {
      if (error instanceof FilmJobCancelledError || runner.cancelRequested) {
        const disk = await readFilmJob(job.projectId, job.scriptId).catch(() => null);
        job.status = "cancelled";
        job.stage = "cancelled";
        job.cancelRequested = true;
        job.dismissed = Boolean(disk?.dismissed);
        job.error = undefined;
        await writeFilmJob(job).catch(() => {});
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      job.status = "failed";
      job.stage = "failed";
      job.error = msg;
      await writeFilmJob(job).catch(() => {});
      throw error;
    } finally {
      unregisterFilmRunner(job.projectId, job.scriptId, runner);
    }
  })();

  runner.promise = work.then(() => undefined, () => undefined);
  return work;
}

/**
 * POST /api/project/[id]/storyboard-film — grid to full film (九宫格→一键整片).
 *
 * Feeds every shot's keyframe (typically the storyboard grid's cropped cells) as
 * reference images into a single reference-to-video generation with a timecoded
 * multi-shot prompt: native cuts between shots, person/product locked across
 * cuts, dialogue spoken verbatim with continuous audio. The result lands in the
 * compositions table, so the export page picks it up like any composed video.
 *
 * body: { scriptId, provider, apiKey, model?, baseUrl?, options? }
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!/^[a-zA-Z0-9-]+$/.test(id)) {
      return apiError(req, "无效的项目ID", "Invalid project id", 400);
    }
    const body = await req.json();
    const {
      scriptId,
      provider: providerName,
      model,
      apiKey,
      baseUrl,
      options,
      characterSheetUrl,
      productImageUrl,
      useProductReference,
      burnSubtitles,
      background,
      resume,
      forceReplace,
      recoverTask,
      stream: wantStream,
      dryRun,
      spendCapCny,
      acknowledgeOverCap,
      confirmedPreviewKey,
      allowCustomModel,
      heroShotMode,
      heroPresetId,
      omnimodalHero,
    } = body as {
      scriptId?: string;
      provider?: string;
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      options?: Record<string, unknown>;
      /** Presenter's multi-view sheet — leads reference_images as the identity anchor (@Image1) */
      characterSheetUrl?: string;
      /** Hero product photo — locks product appearance across all scenes when within quota */
      productImageUrl?: string;
      /** Explicit toggle from UI; when false, never fall back to project.productImages[0] */
      useProductReference?: boolean;
      /** Burn script voiceover subtitles into the final film via FFmpeg (default true) */
      burnSubtitles?: boolean;
      /** Run detached in the background and return immediately so leaving the page never interrupts generation */
      background?: boolean;
      /** Resume an interrupted/partial film job from its saved checkpoint without re-submitting paid tasks */
      resume?: boolean;
      /** Explicit user confirmation to replace an existing resumable checkpoint with a brand-new job */
      forceReplace?: boolean;
      /** Recover an orphaned cloud video task (shotId == null) directly into compositions */
      recoverTask?: { taskId: string; provider: string; model?: string; aiTaskRowId?: string; burnSubtitles?: boolean };
      /** Stream real-time SSE progress updates per scene/segment */
      stream?: boolean;
      /** Preview only: return the full film prompt + counts + warnings, submit nothing, spend nothing */
      dryRun?: boolean;
      /** Refuse to submit when the estimate exceeds this many yuan (0/omitted = no cap) */
      spendCapCny?: number;
      /** Explicit go-ahead for a generation the cap would otherwise block */
      acknowledgeOverCap?: boolean;
      confirmedPreviewKey?: string;
      /** Keep a non-canonical custom/relay model alias verbatim instead of swapping to the fallback (issue #59) */
      allowCustomModel?: boolean;
      /** Opt-in 15-30s omnimodal single-pass Hero Shot mode (routes through buildHeroShotPlan) */
      heroShotMode?: boolean;
      /** Optional Hero Shot preset ID or model ID when heroShotMode is true */
      heroPresetId?: string;
      /** Explicit omnimodal Hero Shot configuration payload */
      omnimodalHero?: Partial<HeroShotPlanInput>;
    };

    const useHeroShot = heroShotMode === true || (Boolean(omnimodalHero) && typeof omnimodalHero === "object");
    if (useHeroShot) {
      const deniedHero = authorize(req, body, "video");
      if (deniedHero) return deniedHero;
      return handleHeroShotFilm(req, {
        projectId: id,
        scriptId,
        providerName,
        model,
        apiKey,
        baseUrl,
        options,
        characterSheetUrl,
        dryRun,
        spendCapCny,
        acknowledgeOverCap,
        confirmedPreviewKey,
        heroPresetId,
        omnimodalHero,
      });
    }

    if (!scriptId) {
      return apiError(req, "缺少 scriptId", "Missing scriptId", 400);
    }

    const db = getDb();

    // Flow A: Recover a legacy/orphaned cloud film task (shotId == null) directly into compositions.
    // Authorized using the task's own provider/model (polling already-paid tasks never bills again).
    if (recoverTask?.taskId && recoverTask?.provider) {
      const authBody = {
        ...body,
        provider: recoverTask.provider,
        model: recoverTask.model || model || "",
      };
      const deniedRecover = authorize(req, authBody, "video");
      if (deniedRecover) return deniedRecover;
      const effectiveApiKey = typeof authBody.apiKey === "string" && authBody.apiKey.trim() ? authBody.apiKey.trim() : apiKey;
      const effectiveBaseUrl = typeof authBody.baseUrl === "string" && authBody.baseUrl.trim() ? authBody.baseUrl.trim() : (baseUrl?.trim() || "");
      if (!effectiveApiKey) {
        return apiError(req, "缺少 API Key，请先登录燃点账号或配置平台", "Missing API key", 400);
      }
      const [recScript] = await db
        .select()
        .from(scripts)
        .where(and(eq(scripts.id, scriptId), eq(scripts.projectId, id)));
      const recProvider = createProvider({
        name: recoverTask.provider,
        apiKey: effectiveApiKey,
        baseUrl: effectiveBaseUrl,
      });
      const state = await recProvider.getTaskStatus(recoverTask.taskId);
      if (state.status === "failed" || state.status === "cancelled") {
        if (recoverTask.aiTaskRowId) {
          await updateAiTask(recoverTask.aiTaskRowId, { status: "failed", error: state.error || "云端生成失败" });
        }
        return NextResponse.json({ status: "failed", error: state.error || "云端视频任务已失败" });
      }
      if (state.status !== "completed") {
        if (recoverTask.aiTaskRowId) {
          await updateAiTask(recoverTask.aiTaskRowId, { status: "processing", error: null });
        }
        return NextResponse.json({
          status: state.status,
          progress: typeof state.progress === "number" ? state.progress : undefined,
        });
      }
      const videoUrl = state.result && "videoUrls" in state.result ? state.result.videoUrls?.[0] : undefined;
      if (!videoUrl) {
        return apiError(req, "云端任务已完成但未返回视频地址", "Task completed without video URL", 502);
      }
      const buf = await loadVideoBuffer(videoUrl);
      const saved = await persistFilmFromBuffer(
        id,
        scriptId,
        buf,
        recoverTask.model || model || "video",
        undefined,
        {
          burnSubtitles: recoverTask.burnSubtitles === true,
          shots: Array.isArray(recScript?.shots) ? recScript.shots : undefined,
        },
      );
      if (recoverTask.aiTaskRowId) {
        await db
          .update(aiTasks)
          .set({
            status: "completed",
            resultUrls: [videoUrl],
            compositionId: saved.compositionId,
            error: null,
            updatedAt: new Date(),
          })
          .where(eq(aiTasks.id, recoverTask.aiTaskRowId));
      }
      return NextResponse.json({ status: "completed", ...saved });
    }

    // Flow B: Resume an interrupted or partially completed background film job from disk checkpoint
    // without re-submitting any already-billed cloud taskId.
    if (resume === true) {
      const existing = await readFilmJob(id, scriptId);
      if (!existing) {
        return apiError(req, "未找到可恢复的连贯整片任务", "No resumable film job found", 404);
      }
      if (isFilmJobActive(id, scriptId)) {
        return NextResponse.json({ started: false, alreadyRunning: true, job: toPublicFilmJob(existing) });
      }
      if (existing.status === "done" && existing.result) {
        return NextResponse.json({ started: false, job: toPublicFilmJob(existing), ...existing.result });
      }
      // Authorize against the checkpoint's original provider/model (auto-resume omits top-level model/provider).
      const resumeAuthBody = {
        ...body,
        provider: existing.provider,
        model: existing.model,
      };
      const deniedResume = authorize(req, resumeAuthBody, "video");
      if (deniedResume) return deniedResume;
      const resumeApiKey =
        typeof resumeAuthBody.apiKey === "string" && resumeAuthBody.apiKey.trim()
          ? resumeAuthBody.apiKey.trim()
          : apiKey;
      if (!resumeApiKey) {
        return apiError(req, "缺少 API Key，请先登录燃点账号再恢复任务", "Missing API key to resume film job", 400);
      }
      const [resumeScript] = await db
        .select()
        .from(scripts)
        .where(and(eq(scripts.id, scriptId), eq(scripts.projectId, id)));
      if (!resumeScript && !existing.snapshotShots?.length) {
        return apiError(req, "脚本不存在", "Script not found", 404);
      }
      // Synchronously claim the runner slot before any disk write to eliminate concurrent resume races.
      const claim = tryRegisterFilmRunner(id, scriptId);
      if (!claim.acquired) {
        if (claim.cancelling) {
          return apiError(
            req,
            "上一个任务正在安全停止并保存云端记录，请稍等 2 秒后再恢复",
            "Previous job is finalizing cancellation and saving its checkpoint; please retry in 2 seconds.",
            409,
          );
        }
        return NextResponse.json({ started: false, alreadyRunning: true, job: toPublicFilmJob(existing) });
      }
      const resumeShots =
        Array.isArray(existing.snapshotShots) && existing.snapshotShots.length > 0
          ? existing.snapshotShots
          : Array.isArray(resumeScript?.shots)
            ? resumeScript.shots
            : [];
      const resumeChars =
        existing.snapshotCharacters !== undefined ? existing.snapshotCharacters : resumeScript?.characters;
      existing.status = "running";
      existing.cancelRequested = false;
      existing.dismissed = false;
      existing.error = undefined;
      if (typeof burnSubtitles === "boolean") existing.burnSubtitles = burnSubtitles;
      try {
        await writeFilmJob(existing);
      } catch (err) {
        unregisterFilmRunner(id, scriptId, claim.runner);
        throw err;
      }
      const liveResumeSpec =
        existing.provider === "randian" ? session(req)?.account.videoSpecs?.[existing.model] : undefined;
      void launchPersistedFilmJob(existing, resumeApiKey, resumeShots, resumeChars, claim.runner, liveResumeSpec).catch((err) => {
        if (!(err instanceof FilmJobCancelledError)) {
          console.error("[storyboard-film] background resume failed:", err);
        }
      });
      return NextResponse.json({ started: true, resumed: true, job: toPublicFilmJob(existing) }, { status: 202 });
    }

    // Standard new generation / dryRun authorization
    const denied = authorize(req, body, "video");
    if (denied) return denied;
    const effectiveApiKey = typeof body.apiKey === "string" && body.apiKey.trim() ? body.apiKey.trim() : apiKey;
    const effectiveBaseUrl = typeof body.baseUrl === "string" && body.baseUrl.trim() ? body.baseUrl.trim() : baseUrl;

    const [projectRow] = await db
      .select({ productImages: projects.productImages })
      .from(projects)
      .where(eq(projects.id, id));
    const candidateProductUrl =
      useProductReference === false
        ? undefined
        : typeof productImageUrl === "string" && productImageUrl.trim()
          ? productImageUrl.trim()
          : Array.isArray(projectRow?.productImages) && typeof projectRow.productImages[0] === "string"
            ? projectRow.productImages[0].trim()
            : undefined;
    // Validate optional product reference readability up front so a missing file never aborts a paid run.
    const resolvedProductImageUrl =
      candidateProductUrl &&
      (/^(?:https?:\/\/|data:)/i.test(candidateProductUrl) || Boolean(resolveLocalMediaPath(candidateProductUrl)))
        ? candidateProductUrl
        : undefined;
    const [script] = await db
      .select()
      .from(scripts)
      .where(and(eq(scripts.id, scriptId), eq(scripts.projectId, id)));
    if (!script) return apiError(req, "脚本不存在", "Script not found", 404);
    const shots = Array.isArray(script.shots) ? script.shots : [];
    const supportsSegmented = providerName === "randian";
    const maxShots = supportsSegmented ? FILM_MAX_SHOTS : GRID_MAX_SHOTS;
    const maxTotalSeconds = supportsSegmented ? FILM_SEGMENTED_MAX_SECONDS : FILM_MAX_SECONDS;
    if (shots.length < 2) {
      return apiError(req, "分镜太少，一键整片至少需要 2 个分镜", "Too few shots — the film pass needs at least 2", 400);
    }
    if (shots.length > maxShots) {
      return apiError(
        req,
        `一键整片最多 ${maxShots} 个分镜（当前 ${shots.length} 个）——长脚本请用逐镜生成+成片合成`,
        `The film pass holds at most ${maxShots} shots (this script has ${shots.length}) — use per-shot generation + compose for longer scripts`,
        400
      );
    }
    const totalSec = filmTotalSeconds(shots);
    if (totalSec > maxTotalSeconds) {
      return apiError(
        req,
        `脚本总时长 ${Math.round(totalSec)} 秒超过整片生成上限 ${maxTotalSeconds} 秒——请缩短脚本，或用逐镜生成+成片合成`,
        `Total script duration ${Math.round(totalSec)}s exceeds the ${maxTotalSeconds}s film cap — shorten the script or use per-shot generation + compose`,
        400
      );
    }

    // the model that will actually be billed — resolved identically on both branches, so the
    // preview names the same model the paid submit uses (issue #28, #59)
    const allowCustomPassthrough = providerName === "randian" || await resolveRelayPassthrough(db, allowCustomModel);
    const choice = resolveFilmModel(model, { allowCustomPassthrough });
    if (choice.model !== model) return apiError(req, "请选择支持分镜的燃点视频模型", "Unsupported Randian video model", 400);
    const filmModelCaps = getVideoModelCapabilities(choice.model, undefined, providerName);
    if (filmModelCaps.referenceImages === false) {
      return apiError(
        req,
        `模型 ${choice.model} 不支持多图参考整片生成，请切换为 Seedance 2.0/2.5、Wan 3.0 或 MiniMax-H3 等多图视频模型`,
        `Model ${choice.model} does not support multi-image film generation; switch to Seedance 2.0/2.5, Wan 3.0, or MiniMax-H3.`,
        400,
      );
    }
    const liveSpecs = session(req)?.account.videoSpecs;
    const fit = filmDurationFit(shots, choice.model, liveSpecs);
    const randianSpec = providerName === "randian" ? getVideoModelSpec(choice.model, liveSpecs) : undefined;
    const isSeedanceModel = /^doubao-seedance/i.test(choice.model);
    const segments =
      providerName === "randian"
        ? planFilmSegments(shots, fit.cap, isSeedanceModel ? undefined : randianSpec?.durations)
        : [];
    const autoSegmented = providerName === "randian" && segments.length > 1;
    const plannedTotalSeconds = autoSegmented
      ? segments.reduce((sum, seg) => sum + seg.duration, 0)
      : segments.length === 1
        ? segments[0].duration
        : fit.seconds;
    const effectiveOverflow = autoSegmented ? false : fit.overflow;

    if (providerName === "openai") {
      return apiError(req, "当前 OpenAI 兼容视频接口只支持单图输入。请在素材页逐镜生成，再合成成片。",
        "This OpenAI-compatible video adapter accepts a single input image. Generate individual shots on the Assets page and compose them there.", 400);
    }
    const platform = providerName || "atlas-cloud";
    const configuredEndpoint = effectiveBaseUrl?.trim() || (platform === "atlas-cloud" ? ATLAS_BASE_URL : "");
    const url = URL.canParse(configuredEndpoint) ? new URL(configuredEndpoint) : undefined;
    if (url) url.pathname = url.pathname.replace(/\/+$/, "");
    const endpoint = url?.href || configuredEndpoint;
    const opts = (options ?? {}) as { width?: number; height?: number };
    const rawSize = { width: opts.width ?? 720, height: opts.height ?? 1280 };
    const fittedSize =
      providerName === "randian"
        ? fitRandianSize(rawSize.width, rawSize.height, choice.model, liveSpecs)
        : { ...rawSize, resolution: undefined };
    const size = { width: fittedSize.width, height: fittedSize.height };
    // Unified reference-slot planner shared by dryRun preview, quota checks, prompt compilation,
    // and actual submission. Continuity (previous scene tail) is attached only when adjacent segments
    // actually continue the same scene rather than hard-cutting into a new location/cutaway.
    const planSegmentRefs = (shotCount: number, hasTailSlot: boolean, hasOpeningAnchorSlot: boolean) =>
      planSegmentRefsForModel({
        shotCount,
        hasCharacterSheet: Boolean(characterSheetUrl),
        hasProductImage: Boolean(resolvedProductImageUrl),
        hasTailSlot,
        hasOpeningAnchorSlot,
        model: choice.model,
        provider: providerName,
      });
    const openingSceneId = (shots[0]?.sceneId ?? "").trim() || undefined;
    const singlePlan = !autoSegmented ? planSegmentRefs(shots.length, false, false) : null;
    const segmentRefPlans = autoSegmented
      ? segments.map((seg, idx) => {
          const prevShots = idx > 0 ? segments[idx - 1].shots : [];
          const prevLast = prevShots[prevShots.length - 1];
          const currFirst = seg.shots[0];
          const wantsTail = idx > 0 && shouldUsePreviousTail(prevLast, currFirst);
          const wantsAnchor = shouldAttachOpeningAnchor(idx, currFirst, openingSceneId);
          return {
            ...planSegmentRefs(seg.shots.length, wantsTail, wantsAnchor),
            isSceneCut: idx > 0 && !wantsTail,
          };
        })
      : [];
    const prompt = autoSegmented
      ? segments
          .map((seg, idx) => {
            const refPlan = segmentRefPlans[idx];
            const prevShots = idx > 0 ? segments[idx - 1].shots : [];
            const nextShots = idx + 1 < segments.length ? segments[idx + 1].shots : [];
            const prevLast = prevShots[prevShots.length - 1];
            const nextFirst = nextShots[0];
            return (
              `=== 第 ${idx + 1}/${segments.length} 场（${seg.duration} 秒）===\n` +
              buildStoryboardFilmPrompt(
                seg.shots,
                script.characters,
                {
                  characterSheet: !!characterSheetUrl,
                  productImage: refPlan.includeProduct,
                  openingAnchor: refPlan.includeAnchor,
                  previousTail: refPlan.includeTail,
                },
                {
                  targetSeconds: seg.duration,
                  sceneContext: {
                    sceneIndex: idx + 1,
                    sceneCount: segments.length,
                    isSceneCut: refPlan.isSceneCut,
                    previousShotSummary: prevLast?.description,
                    previousLastLine: prevLast?.voiceover,
                    nextSceneHint: nextFirst?.description,
                  },
                },
              )
            );
          })
          .join("\n\n")
      : buildStoryboardFilmPrompt(
          shots,
          script.characters,
          { characterSheet: !!characterSheetUrl, productImage: Boolean(singlePlan?.includeProduct) },
          { targetSeconds: plannedTotalSeconds },
        );
    const dialogueWarnings = dialogueDensityWarnings(shots);
    const shouldBurnSubtitles = burnSubtitles !== false;
    const rawCap = Number(spendCapCny);
    const cap = Number.isFinite(rawCap) && rawCap > 0 ? rawCap : 0;
    const checkCap = cap > 0 && acknowledgeOverCap !== true;
    if (dryRun || confirmedPreviewKey !== undefined || checkCap) {
      // Randian model discovery provides no verified yuan rate. Require explicit confirmation.
      const plannedRefs = autoSegmented
        ? Math.max(...segmentRefPlans.map((p) => p.totalRefs))
        : (singlePlan?.totalRefs ?? shots.length + (characterSheetUrl ? 1 : 0));
      const preview = {
        dryRun: true,
        prompt,
        shotCount: shots.length,
        seconds: plannedTotalSeconds,
        model: choice.model,
        ...(choice.swappedFrom && { swappedFrom: choice.swappedFrom }),
        customPassthrough: Boolean(choice.customPassthrough),
        scriptSeconds: fit.scriptSeconds,
        modelMaxSeconds: fit.cap,
        durationOverflow: effectiveOverflow,
        ...(autoSegmented && {
          segmentCount: segments.length,
          segmentDurations: segments.map((s) => s.duration),
        }),
        referenceImages: plannedRefs,
        referenceQuota: referenceQuotaCheck(plannedRefs, choice.model, providerName),
        dialogueWarnings,
        ...size,
        platform: url?.host || platform,
      };
      // 只返回摘要。换平台、接入点、模型、分辨率、脚本或报价后，需要重新确认。
      const confirmation = [
        id, scriptId, platform, endpoint, cap, preview, shouldBurnSubtitles,
        options?.fps, options?.seed, options?.motionStrength, options?.negativePrompt,
      ];
      const previewKey = createHash("sha256").update(JSON.stringify(confirmation)).digest("hex");
      const reviewed = { ...preview, previewKey };
      if (dryRun) return NextResponse.json(reviewed);
      if (confirmedPreviewKey !== undefined && confirmedPreviewKey !== previewKey) {
        return NextResponse.json({
          code: "FILM_PREVIEW_CHANGED",
          preview: reviewed,
          error: errText(req, "生成设置或报价已变化，请核对新预览后再生成。", "The setup or estimate changed. Review the updated preview before generating."),
        }, { status: 409 });
      }
      if (checkCap) {
        return apiError(req, `无法核实这条线路是否低于单次上限 ¥${cap}。请核对燃点计费后再确认。`,
          `The rate for this endpoint is unknown. Check your provider's price and confirm the ¥${cap} spending limit override.`, 400);
      }
    }

    // pre-spend duration gate: a script longer than the chosen model can render comes back
    // silently truncated (the provider snaps the request down to its own ceiling), so refuse
    // rather than bill for a film that loses its tail
    if (effectiveOverflow) {
      return apiError(
        req,
        `脚本总时长 ${fit.scriptSeconds} 秒超过 ${choice.model} 的单次上限 ${fit.cap} 秒——继续会把后半段截掉。请缩短脚本，或换一个支持更长时长的模型`,
        `The ${fit.scriptSeconds}s script exceeds ${choice.model}'s ${fit.cap}s single-generation ceiling — generating would silently cut the tail. Shorten the script or pick a longer-form model`,
        400
      );
    }

    // past the dryRun branch money moves — provider and key become mandatory
    // (dryRun spends nothing, so it needs neither)
    if (!providerName) {
      return apiError(req, "缺少 provider", "Missing provider", 400);
    }
    if (!effectiveApiKey) {
      return apiError(req, "缺少 API Key，请先在设置中配置视频平台", "Missing API key — configure a video provider in settings first", 400);
    }

    // every shot needs a keyframe IMAGE (grid cells or per-shot stills) to cite as @ImageN
    const assetRows = await db.select().from(assets).where(and(eq(assets.projectId, id), eq(assets.scriptId, scriptId), eq(assets.selected, true)));
    const byShot = new Map(assetRows.map((a) => [a.shotId, a]));
    const keyframes: string[] = [];
    const missing: number[] = [];
    for (const shot of shots) {
      const kf = shotKeyframe(byShot.get(shot.shotId));
      if (kf) keyframes.push(kf);
      else missing.push(shot.shotId);
    }
    if (missing.length > 0) {
      return apiError(
        req,
        `分镜 ${missing.join("、")} 还没有关键帧图——先跑「九宫格分镜」或逐镜生图`,
        `Shots ${missing.join(", ")} have no keyframe image yet — run the storyboard grid or per-shot generation first`,
        400
      );
    }
    // remote providers can't reach localhost: local /api/files keyframes travel as Base64.
    // Order: [characterSheet?, productImage?, ...keyframes] matching buildStoryboardFilmPrompt.
    const refInputs = [
      ...(characterSheetUrl ? [characterSheetUrl] : []),
      ...(singlePlan?.includeProduct && resolvedProductImageUrl ? [resolvedProductImageUrl] : []),
      ...keyframes,
    ];
    // pre-spend quota gate: validate every segment (when auto-segmented) or the whole film
    // against the model's real reference-image limit BEFORE any paid submit runs
    const maxRefsNeeded = autoSegmented
      ? Math.max(...segmentRefPlans.map((p) => p.totalRefs))
      : refInputs.length;
    const quota = referenceQuotaCheck(maxRefsNeeded, choice.model, providerName);
    if (!quota.ok) {
      return apiError(
        req,
        `参考图 ${quota.count} 张超过该模型上限 ${quota.limit} 张——减少分镜数${characterSheetUrl ? "，或去掉定妆照（少一张参考位）" : ""}后再试`,
        `${quota.count} reference images exceed this model's limit of ${quota.limit} — reduce the shot count${characterSheetUrl ? " or drop the presenter sheet (frees one slot)" : ""} and retry`,
        400
      );
    }
    // Protect any existing un-dismissed resumable checkpoint (which holds already-paid cloud taskIds)
    // from accidental overwrite unless the caller explicitly passed `forceReplace: true`.
    const previousJob = await readFilmJob(id, scriptId);
    if (previousJob && !isFilmJobActive(id, scriptId) && toPublicFilmJob(previousJob).resumable && forceReplace !== true) {
      return NextResponse.json(
        {
          code: "FILM_CHECKPOINT_EXISTS",
          job: toPublicFilmJob(previousJob),
          error: errText(
            req,
            "检测到未完成的断点任务（包含已提交云端的场次），建议优先从断点继续取回；如需放弃断点重新生成，请先点击「忽略」或确认覆盖。",
            "An unfinished checkpoint with already-submitted cloud scenes exists. Resume it to avoid double-billing, or dismiss it first.",
          ),
        },
        { status: 409 },
      );
    }

    // Synchronously claim the in-process runner slot BEFORE any disk write so concurrent double-clicks
    // can never start two parallel paid video runs for the same script.
    const claim = tryRegisterFilmRunner(id, scriptId);
    if (!claim.acquired) {
      if (claim.cancelling) {
        return apiError(
          req,
          "上一个任务正在安全停止并保存已提交记录，请稍等 2 秒后再试",
          "Previous job is finalizing cancellation; please wait 2 seconds and retry.",
          409,
        );
      }
      const running = await readFilmJob(id, scriptId);
      if (background === true && running) {
        return NextResponse.json({ started: false, alreadyRunning: true, job: toPublicFilmJob(running) });
      }
      return apiError(
        req,
        "当前脚本已有一条连贯整片正在生成中，请等待完成，切勿重复提交扣费",
        "A continuous film run is already in progress for this script — please wait for it to finish.",
        409,
      );
    }

    const jobSegments = autoSegmented
      ? segments.map((seg) => ({ shotIndices: seg.shotIndices, duration: seg.duration }))
      : [{ shotIndices: shots.map((_, idx) => idx), duration: plannedTotalSeconds }];

    const job: FilmJobState = {
      jobId: randomUUID(),
      projectId: id,
      scriptId,
      status: "running",
      stage: "preparing",
      segmentIndex: 1,
      segmentCount: jobSegments.length,
      segmentDuration: jobSegments[0]?.duration ?? plannedTotalSeconds,
      totalSeconds: plannedTotalSeconds,
      progress: 0,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      provider: providerName,
      model: choice.model,
      baseUrl: configuredEndpoint,
      width: size.width,
      height: size.height,
      ...(fittedSize.resolution ? { resolution: fittedSize.resolution } : {}),
      burnSubtitles: shouldBurnSubtitles,
      ...(characterSheetUrl ? { characterSheetUrl } : {}),
      ...(resolvedProductImageUrl ? { productImageUrl: resolvedProductImageUrl } : {}),
      useProductReference,
      allowCustomPassthrough: Boolean(choice.customPassthrough),
      options,
      keyframes,
      segments: jobSegments,
      snapshotShots: shots,
      snapshotCharacters: script.characters ?? null,
    };
    try {
      await writeFilmJob(job);
    } catch (err) {
      unregisterFilmRunner(id, scriptId, claim.runner);
      throw err;
    }

    const liveModelSpec = providerName === "randian" ? liveSpecs?.[choice.model] : undefined;
    const jobPromise = launchPersistedFilmJob(job, effectiveApiKey, shots, script.characters, claim.runner, liveModelSpec);

    // Preferred mode for UI: return immediately while the detached worker runs all scenes + subtitle burn-in
    // safely in the background (page switches never abort or lose progress).
    if (background === true) {
      void jobPromise.catch((err) => {
        if (!(err instanceof FilmJobCancelledError)) {
          console.error("[storyboard-film] background job failed:", err);
        }
      });
      return NextResponse.json({ started: true, job: toPublicFilmJob(job) }, { status: 202 });
    }

    // Legacy SSE stream mode: observe the detached background job without aborting it on client disconnect.
    if (wantStream === true) {
      const encoder = new TextEncoder();
      let disconnected = req.signal.aborted;
      const onAbort = () => {
        disconnected = true;
      };
      req.signal.addEventListener("abort", onAbort, { once: true });
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (payload: Record<string, unknown>) => {
            if (disconnected) return;
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            } catch {
              disconnected = true;
            }
          };
          const poller = setInterval(async () => {
            if (disconnected) return;
            const cur = await readFilmJob(id, scriptId);
            if (!cur || cur.status !== "running") return;
            send({
              type: "progress",
              stage: cur.stage,
              segmentIndex: cur.segmentIndex,
              segmentCount: cur.segmentCount,
              segmentDuration: cur.segmentDuration,
              ...(typeof cur.progress === "number" ? { progress: cur.progress } : {}),
            });
          }, 2000);
          const heartbeat = setInterval(() => {
            if (disconnected) return;
            try {
              controller.enqueue(encoder.encode(": ping\n\n"));
            } catch {
              disconnected = true;
            }
          }, 15_000);
          try {
            const payload = await jobPromise;
            send({ type: "done", ...payload, dialogueWarnings });
          } catch (error) {
            send({
              type: "error",
              error: error instanceof Error ? error.message : errText(req, "一键整片生成失败", "Storyboard film failed"),
            });
          } finally {
            clearInterval(poller);
            clearInterval(heartbeat);
            req.signal.removeEventListener("abort", onAbort);
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          }
        },
        cancel() {
          disconnected = true;
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
          Connection: "keep-alive",
        },
      });
    }

    try {
      const payload = await jobPromise;
      return NextResponse.json({ ...payload, dialogueWarnings });
    } catch (error) {
      const errObj = error as { httpStatus?: number; taskId?: string; modelId?: string; recoverable?: boolean };
      return NextResponse.json(
        {
          error: error instanceof Error ? error.message : errText(req, "一键整片生成失败", "Storyboard film failed"),
          ...(errObj.taskId && { taskId: errObj.taskId }),
          ...(errObj.modelId && { modelId: errObj.modelId }),
          ...(typeof errObj.recoverable === "boolean" && { recoverable: errObj.recoverable }),
        },
        { status: errObj.httpStatus ?? 500 },
      );
    }
  } catch (error) {
    console.error("一键整片生成失败:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : errText(req, "一键整片生成失败", "Storyboard film failed") },
      { status: 500 }
    );
  }
}

/** Load a generated video from either a local /api/files/... path or a remote http(s) URL. */
async function loadVideoBuffer(videoUrl: string | undefined, signal?: AbortSignal): Promise<Buffer> {
  if (!videoUrl) throw new Error("生成完成但未返回视频地址");
  const localPath = resolveUploadFilePath(videoUrl);
  if (localPath) {
    return readFile(localPath);
  }
  const resp = await fetch(videoUrl, signal ? { signal } : undefined);
  if (!resp.ok) throw new Error(`下载成片失败: ${resp.status}`);
  return Buffer.from(await resp.arrayBuffer());
}

/** Download the generated film into the project's output dir, optionally burn subtitles, and register it as a composition. */
async function persistFilm(
  projectId: string,
  scriptId: string,
  videoUrl: string | undefined,
  model: string,
  size?: { width: number; height: number },
  subtitleOpts?: { burnSubtitles?: boolean; shots?: Shot[] },
) {
  const buf = await loadVideoBuffer(videoUrl);
  return persistFilmFromBuffer(projectId, scriptId, buf, model, size, subtitleOpts);
}

/** Save a raw film buffer into output dir, optionally burn subtitles, and register it as a composition. */
async function persistFilmFromBuffer(
  projectId: string,
  scriptId: string,
  buf: Buffer,
  model: string,
  size?: { width: number; height: number },
  subtitleOpts?: { burnSubtitles?: boolean; shots?: Shot[] },
) {
  const outputDir = join(getDataDir(), "output", projectId);
  await mkdir(outputDir, { recursive: true });
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const fileName = `film_${Date.now()}.mp4`;
  const outputPath = join(outputDir, fileName);
  await writeFile(outputPath, buf);

  let probe = await probeMedia(outputPath).catch(() => undefined);
  if (!probe || !probe.duration || probe.duration <= 0) {
    throw new Error("生成的视频文件损坏或无法解码，已阻止写入成片库");
  }
  let subtitlesBurned = false;
  let subtitleWarning: string | undefined;
  if (subtitleOpts?.burnSubtitles !== false && subtitleOpts?.shots?.length) {
    const actualDuration = probe?.duration ?? filmTotalSeconds(subtitleOpts.shots);
    const speechIntervals = probe?.hasAudio === true
      ? await detectSpeechIntervals(outputPath, actualDuration).catch(() => [])
      : [];
    const cues = buildSyncedFilmSubtitleCuesForWindow(subtitleOpts.shots, 0, actualDuration, speechIntervals);
    if (cues.length > 0) {
      const w = Math.max(2, Math.round((probe?.width ?? size?.width ?? 720) / 2) * 2);
      const h = Math.max(2, Math.round((probe?.height ?? size?.height ?? 1280) / 2) * 2);
      const rawPath = join(outputDir, `.film_raw_${stamp}.mp4`);
      const filterPath = join(outputDir, `.film_sub_filter_${stamp}.txt`);
      const assPath = join(outputDir, `.film_sub_${stamp}.ass`);
      let createdAss: string | undefined;
      try {
        const stage = await buildFilmSubtitleFilterStage({
          inputLabel: "0:v",
          outputLabel: "vsub",
          cues,
          width: w,
          height: h,
          assFilePath: assPath,
          writeAss: (p, content) => writeFile(p, content, "utf8"),
        });
        if (stage) {
          createdAss = stage.createdAssPath;
          await writeFile(rawPath, buf);
          const runBurn = async (filterStr: string) => {
            await writeFile(filterPath, filterStr, "utf8");
            const scriptFlag = await filterScriptFlag();
            await execFileAsync(
              ffmpegBin(),
              [
                "-y",
                "-i", rawPath,
                scriptFlag, filterPath,
                "-map", "[vsub]",
                "-map", "0:a?",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p",
                "-c:a", "copy",
                "-movflags", "+faststart",
                outputPath,
              ],
              { maxBuffer: 50 * 1024 * 1024, timeout: 10 * 60 * 1000 },
            );
          };
          try {
            await runBurn(stage.filter);
          } catch (assErr) {
            const fallbackChain = createdAss ? buildFilmDrawtextChain(cues, w, h) : "";
            if (!fallbackChain) throw assErr;
            console.warn("[storyboard-film] ASS burn-in failed, retrying with clean drawtext:", assErr);
            await runBurn(`[0:v]${fallbackChain}[vsub]`);
          }
          subtitlesBurned = true;
          probe = await probeMedia(outputPath).catch(() => probe);
        }
      } catch (err) {
        console.warn("[storyboard-film] subtitle burn-in failed, keeping raw film:", err);
        subtitleWarning = "字幕烧录未成功，已完整保留原视频（不会重新扣费）。";
        await writeFile(outputPath, buf).catch(() => {});
      } finally {
        await Promise.all([
          rm(rawPath, { force: true }).catch(() => {}),
          rm(filterPath, { force: true }).catch(() => {}),
          createdAss ? rm(createdAss, { force: true }).catch(() => {}) : Promise.resolve(),
        ]);
      }
    }
  }

  const shortSide = size ? Math.min(size.width, size.height) : 720;
  const db = getDb();
  const [comp] = await db
    .insert(compositions)
    .values({
      projectId,
      scriptId,
      outputPath,
      resolution: shortSide >= 1080 ? "1080p" : "720p",
      aspectRatio: "9:16",
      ...(probe?.duration ? { duration: Math.round(probe.duration * 1000) } : {}),
      // one-call native generation: no badge burned in — the release gate reports this honestly
      aigcBadge: false,
      label: `短剧整片 · ${model.split("/").slice(0, 2).pop() ?? model}`.slice(0, 60),
      status: "done",
    })
    .returning();
  await db.update(projects).set({ status: "done", updatedAt: new Date() }).where(eq(projects.id, projectId));
  return {
    url: `/api/output/${projectId}/${fileName}`,
    compositionId: comp.id,
    fileName,
    subtitlesBurned,
    ...(subtitleWarning ? { subtitleWarning } : {}),
  };
}

/** Stitch multi-segment AI clips seamlessly with FFmpeg, optionally burn per-segment subtitles in the same pass, and register the merged composition. */
async function persistSegmentedFilm(
  projectId: string,
  scriptId: string,
  segmentBuffers: Buffer[],
  model: string,
  size: { width: number; height: number },
  subtitleOpts?: { burnSubtitles?: boolean; segmentShots?: Shot[][]; segmentPlannedDurations?: number[] },
) {
  const outputDir = join(getDataDir(), "output", projectId);
  await mkdir(outputDir, { recursive: true });
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const segPaths: string[] = [];
  const filterPath = join(outputDir, `.seg_filter_${stamp}.txt`);
  const assPath = join(outputDir, `.seg_sub_${stamp}.ass`);
  let createdAss: string | undefined;
  let subtitlesBurned = false;
  let subtitleWarning: string | undefined;
  const fileName = `film_${Date.now()}.mp4`;
  const outputPath = join(outputDir, fileName);
  try {
    for (let i = 0; i < segmentBuffers.length; i++) {
      const p = join(outputDir, `.seg_${stamp}_${i}.mp4`);
      await writeFile(p, segmentBuffers[i]);
      segPaths.push(p);
    }
    const probes = await Promise.all(segPaths.map((p) => probeMedia(p).catch(() => undefined)));
    const anyHasAudio = probes.some((p) => p?.hasAudio === true);
    const inputArgs = segPaths.flatMap((p) => ["-i", p]);
    const n = segPaths.length;
    const w = Math.max(2, Math.round(size.width / 2) * 2);
    const h = Math.max(2, Math.round(size.height / 2) * 2);
    const vFilters = segPaths.map(
      (_, i) => `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=30[v${i}]`,
    );

    // Build optional subtitle cues aligned to each segment's exact probed duration AND real
    // detected speech intervals so captions never pop early during silent beats or lag behind speech.
    let subStage: { filter: string; createdAssPath?: string } | null = null;
    let fallbackDrawtextFilter: string | null = null;
    if (subtitleOpts?.burnSubtitles !== false && subtitleOpts?.segmentShots?.length === n) {
      const realDurations = probes.map((p, i) => p?.duration ?? subtitleOpts.segmentPlannedDurations?.[i] ?? 10);
      const speechPerSeg = await Promise.all(
        segPaths.map((p, i) =>
          probes[i]?.hasAudio === true ? detectSpeechIntervals(p, realDurations[i]).catch(() => []) : Promise.resolve([]),
        ),
      );
      const cues = buildSegmentedFilmSubtitleCues(subtitleOpts.segmentShots, realDurations, speechPerSeg);
      if (cues.length > 0) {
        subStage = await buildFilmSubtitleFilterStage({
          inputLabel: "vout",
          outputLabel: "vsub",
          cues,
          width: w,
          height: h,
          assFilePath: assPath,
          writeAss: (p, content) => writeFile(p, content, "utf8"),
        });
        createdAss = subStage?.createdAssPath;
        if (createdAss) {
          const dtChain = buildFilmDrawtextChain(cues, w, h);
          if (dtChain) fallbackDrawtextFilter = `[vout]${dtChain}[vsub]`;
        }
      }
    }

    const scriptFlag = await filterScriptFlag();
    const runStitch = async (subFilterOverride?: string | null) => {
      const activeSubFilter = subFilterOverride === undefined ? subStage?.filter : subFilterOverride;
      const videoMap = activeSubFilter ? "[vsub]" : "[vout]";
      const subSuffix = activeSubFilter ? `;${activeSubFilter}` : "";
      if (anyHasAudio) {
        const aFilters = segPaths.map((_, i) =>
          buildSegmentedAudioFilter(i, probes[i]?.duration ?? 5, probes[i]?.hasAudio === true),
        );
        const concatInputs = segPaths.map((_, i) => `[v${i}][a${i}]`).join("");
        const filterComplex = `${vFilters.join(";")};${aFilters.join(";")};${concatInputs}concat=n=${n}:v=1:a=1[vout][aout]${subSuffix}`;
        await writeFile(filterPath, filterComplex, "utf8");
        await execFileAsync(
          ffmpegBin(),
          [
            "-y",
            ...inputArgs,
            scriptFlag, filterPath,
            "-map", videoMap,
            "-map", "[aout]",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart",
            outputPath,
          ],
          { maxBuffer: 50 * 1024 * 1024, timeout: 10 * 60 * 1000 },
        );
      } else {
        const concatInputs = segPaths.map((_, i) => `[v${i}]`).join("");
        const filterComplex = `${vFilters.join(";")};${concatInputs}concat=n=${n}:v=1:a=0[vout]${subSuffix}`;
        await writeFile(filterPath, filterComplex, "utf8");
        await execFileAsync(
          ffmpegBin(),
          [
            "-y",
            ...inputArgs,
            scriptFlag, filterPath,
            "-map", videoMap,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            outputPath,
          ],
          { maxBuffer: 50 * 1024 * 1024, timeout: 10 * 60 * 1000 },
        );
      }
    };

    if (subStage) {
      try {
        await runStitch(subStage.filter);
        subtitlesBurned = true;
      } catch (err) {
        if (fallbackDrawtextFilter) {
          try {
            console.warn("[storyboard-film] segmented ASS subtitle failed, retrying with clean drawtext:", err);
            await runStitch(fallbackDrawtextFilter);
            subtitlesBurned = true;
          } catch (dtErr) {
            console.warn("[storyboard-film] segmented subtitle burn-in failed, retrying without subtitles:", dtErr);
            subtitleWarning = "字幕烧录未成功，已完整保留拼接好的连贯整片（不会重新扣费）。";
            await runStitch(null);
          }
        } else {
          console.warn("[storyboard-film] segmented subtitle burn-in failed, retrying without subtitles:", err);
          subtitleWarning = "字幕烧录未成功，已完整保留拼接好的连贯整片（不会重新扣费）。";
          await runStitch(null);
        }
      }
    } else {
      await runStitch(null);
    }
  } finally {
    await Promise.all([
      ...segPaths.map((p) => rm(p, { force: true }).catch(() => {})),
      rm(filterPath, { force: true }).catch(() => {}),
      createdAss ? rm(createdAss, { force: true }).catch(() => {}) : Promise.resolve(),
    ]);
  }

  const probe = await probeMedia(outputPath).catch(() => undefined);
  if (!probe || !probe.duration || probe.duration <= 0) {
    throw new Error("拼接后的整片文件无法解码，请重试拼接");
  }
  const db = getDb();
  const [comp] = await db
    .insert(compositions)
    .values({
      projectId,
      scriptId,
      outputPath,
      resolution: Math.min(size.width, size.height) >= 1080 ? "1080p" : "720p",
      aspectRatio: "9:16",
      ...(probe?.duration ? { duration: Math.round(probe.duration * 1000) } : {}),
      aigcBadge: false,
      label: `短剧整片（${segmentBuffers.length}场）· ${model.split("/").slice(0, 2).pop() ?? model}`.slice(0, 60),
      status: "done",
    })
    .returning();
  await db.update(projects).set({ status: "done", updatedAt: new Date() }).where(eq(projects.id, projectId));
  return {
    url: `/api/output/${projectId}/${fileName}`,
    compositionId: comp.id,
    fileName,
    subtitlesBurned,
    ...(subtitleWarning ? { subtitleWarning } : {}),
  };
}

interface HeroShotRouteParams {
  projectId: string;
  scriptId?: string;
  providerName?: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  options?: Record<string, unknown>;
  characterSheetUrl?: string;
  dryRun?: boolean;
  spendCapCny?: number;
  acknowledgeOverCap?: boolean;
  confirmedPreviewKey?: string;
  heroPresetId?: string;
  omnimodalHero?: Partial<HeroShotPlanInput>;
}

/**
 * Opt-in 15–30s Omnimodal Single-Pass Hero Shot flow wired via `buildHeroShotPlan`.
 * Supports both explicit `omnimodalHero` payloads and auto-deriving beats/references from
 * an existing project + script in SQLite.
 */
async function handleHeroShotFilm(req: NextRequest, p: HeroShotRouteParams): Promise<NextResponse> {
  const heroCfg = p.omnimodalHero ?? {};
  const requestedPreset = (heroCfg.presetId || p.heroPresetId || p.model || "seedance-2.5-hero-30s").trim();
  const preset = getHeroPreset(requestedPreset);
  if (!preset) {
    return apiError(
      req,
      `未知全模态主角大片预设「${requestedPreset}」，可选：${listHeroPresets().map((x) => x.id).join("、")}`,
      `Unknown omnimodal hero preset "${requestedPreset}". Available: ${listHeroPresets().map((x) => x.id).join(", ")}`,
      400
    );
  }

  const db = getDb();
  const [project] = await db.select().from(projects).where(eq(projects.id, p.projectId));
  let script: typeof scripts.$inferSelect | undefined;
  if (p.scriptId) {
    [script] = await db
      .select()
      .from(scripts)
      .where(and(eq(scripts.id, p.scriptId), eq(scripts.projectId, p.projectId)));
    if (!script) return apiError(req, "脚本不存在", "Script not found", 404);
  } else if (project) {
    const scriptRows = await db.select().from(scripts).where(eq(scripts.projectId, p.projectId));
    script = scriptRows.find((s) => s.selected) ?? scriptRows[0];
  }

  // Resolve timecoded beats: explicit payload > derived from script shots
  let beats: HeroBeat[] = Array.isArray(heroCfg.beats) && heroCfg.beats.length > 0 ? heroCfg.beats : [];
  if (beats.length === 0 && script && Array.isArray(script.shots) && script.shots.length > 0) {
    const charById = new Map((script.characters ?? []).map((c) => [c.id, c.name]));
    let cursor = 0;
    beats = script.shots.map((shot) => {
      const dur = Number.isFinite(shot.duration) && shot.duration > 0 ? shot.duration : 3;
      const startSec = Number(cursor.toFixed(1));
      const endSec = Number((cursor + dur).toFixed(1));
      cursor = endSec;
      return {
        startSec,
        endSec,
        visual: shot.description || `Shot ${shot.shotId}`,
        ...(shot.camera ? { camera: shot.camera } : {}),
        ...(shot.voiceover ? { dialogue: shot.voiceover } : {}),
        ...(shot.characterId && charById.get(shot.characterId) ? { speaker: charById.get(shot.characterId) } : {}),
      };
    });
  }

  // Resolve references: explicit payload > auto-collected from characterSheetUrl + productImages + shot keyframes
  let references: HeroReferenceInput[] =
    Array.isArray(heroCfg.references) && heroCfg.references.length > 0 ? heroCfg.references : [];
  if (references.length === 0) {
    const collected: HeroReferenceInput[] = [];
    if (p.characterSheetUrl?.trim()) {
      collected.push({ url: p.characterSheetUrl.trim(), role: "actor_identity" });
    }
    const productImgs = Array.isArray(project?.productImages) ? project.productImages : [];
    productImgs.forEach((imgUrl, idx) => {
      if (typeof imgUrl === "string" && imgUrl.trim()) {
        collected.push({ url: imgUrl.trim(), role: idx === 0 ? "product_hero" : "product_angle" });
      }
    });
    if (script && Array.isArray(script.shots)) {
      const assetRows = await db
        .select()
        .from(assets)
        .where(and(eq(assets.projectId, p.projectId), eq(assets.scriptId, script.id), eq(assets.selected, true)));
      const byShot = new Map(assetRows.map((a) => [a.shotId, a]));
      for (const shot of script.shots) {
        const kf = shotKeyframe(byShot.get(shot.shotId));
        if (kf && !collected.some((r) => r.url === kf)) {
          collected.push({ url: kf, role: "scene_anchor", label: `Shot ${shot.shotId}` });
        }
      }
    }
    references = collected.slice(0, Math.min(preset.quotas.maxImages, preset.quotas.maxTotalRefs));
  }

  const productName =
    heroCfg.productName?.trim() || project?.productName?.trim() || project?.name?.trim() || "Featured Product";
  const lastBeatEnd = beats.length > 0 ? beats[beats.length - 1].endSec : preset.defaultSeconds;
  const durationSeconds =
    heroCfg.durationSeconds ??
    Math.min(preset.maxSeconds, Math.max(preset.minSeconds, Math.ceil(lastBeatEnd)));

  const plan = buildHeroShotPlan({
    presetId: preset.id,
    productName,
    hook: heroCfg.hook,
    durationSeconds,
    aspectRatio: heroCfg.aspectRatio,
    references,
    beats,
    locale: heroCfg.locale,
    visualStyle: heroCfg.visualStyle,
    soundDesign: heroCfg.soundDesign,
  });

  if(plan.preset.modelId !== p.model) return apiError(req,"当前燃点模型不支持该预设","Unsupported Randian preset",400);
  const platform = p.providerName || "atlas-cloud";
  const configuredEndpoint = p.baseUrl?.trim() || (platform === "atlas-cloud" ? ATLAS_BASE_URL : "");
  const url = URL.canParse(configuredEndpoint) ? new URL(configuredEndpoint) : undefined;
  if (url) url.pathname = url.pathname.replace(/\/+$/, "");
  const endpoint = url?.href || configuredEndpoint;
  const opts = (p.options ?? {}) as { width?: number; height?: number };
  const size = { width: opts.width ?? 720, height: opts.height ?? 1280 };
  const rawCap = Number(p.spendCapCny);
  const cap = Number.isFinite(rawCap) && rawCap > 0 ? rawCap : 0;
  const checkCap = cap > 0 && p.acknowledgeOverCap !== true;

  if (p.dryRun || p.confirmedPreviewKey !== undefined || checkCap) {
    const preview = {
      dryRun: true,
      heroShotMode: true,
      presetId: plan.preset.id,
      preset: plan.preset,
      prompt: plan.prompt,
      seconds: plan.durationSeconds,
      model: plan.preset.modelId,
      aspectRatio: plan.aspectRatio,
      locale: plan.locale,
      referenceSlots: plan.referenceSlots,
      validation: plan.validation,
      providerOptions: plan.providerOptions,
      ...size,
      platform: url?.host || platform,
    };
    const previewKey = createHash("sha256")
      .update(JSON.stringify([p.projectId, script?.id ?? null, platform, endpoint, cap, preview]))
      .digest("hex");
    const reviewed = { ...preview, previewKey };
    if (p.dryRun) return NextResponse.json(reviewed);
    if (p.confirmedPreviewKey !== undefined && p.confirmedPreviewKey !== previewKey) {
      return NextResponse.json(
        {
          code: "FILM_PREVIEW_CHANGED",
          preview: reviewed,
          error: errText(
            req,
            "全模态主角大片设置或报价已变化，请核对新预览后再生成。",
            "The Hero Shot setup or estimate changed. Review the updated preview before generating."
          ),
        },
        { status: 409 }
      );
    }
    if (checkCap) {
      return apiError(
        req,
        `无法核实这条线路是否低于单次上限 ¥${cap}。请核对燃点计费后再确认。`,
        `The rate for this endpoint is unknown. Check your provider's price and confirm the ¥${cap} spending limit override.`,
        400
      );
    }
  }

  if (!plan.validation.ok) {
    return NextResponse.json(
      {
        error: plan.validation.errors.join("; "),
        heroShotMode: true,
        presetId: plan.preset.id,
        validation: plan.validation,
      },
      { status: 400 }
    );
  }

  if (!p.providerName) {
    return apiError(req, "缺少 provider", "Missing provider", 400);
  }
  const isLocalVideo = p.providerName === "local-video";
  if (!isLocalVideo && !p.apiKey) {
    return apiError(
      req,
      "缺少 API Key，请先在设置中配置视频平台",
      "Missing API key — configure a video provider in settings first",
      400
    );
  }
  if (isLocalVideo && !configuredEndpoint) {
    return apiError(req, "缺少本地视频服务地址（baseUrl）", "Missing local video baseUrl", 400);
  }

  const provider = createProvider({
    name: p.providerName,
    apiKey: p.apiKey ?? "",
    baseUrl: configuredEndpoint,
    ...(isLocalVideo ? { extra: { modelId: plan.preset.modelId } } : {}),
  });

  const firstFrameUrl = plan.providerOptions.firstFrameUrl
    ? await toRemoteUsableImage(plan.providerOptions.firstFrameUrl)
    : undefined;
  const lastFrameUrl = plan.providerOptions.lastFrameUrl
    ? await toRemoteUsableImage(plan.providerOptions.lastFrameUrl)
    : undefined;
  const referenceImageUrls = plan.providerOptions.referenceImageUrls
    ? (await Promise.all(plan.providerOptions.referenceImageUrls.map(toRemoteUsableImage))).filter(
        (u): u is string => Boolean(u)
      )
    : undefined;

  const videoOptions = {
    ...(p.options ?? {}),
    ...plan.providerOptions,
    ...(firstFrameUrl ? { firstFrameUrl } : {}),
    ...(lastFrameUrl ? { lastFrameUrl } : {}),
    ...(referenceImageUrls?.length ? { referenceImageUrls } : {}),
    ...size,
  };

  const resolvedScriptId = script?.id ?? p.scriptId ?? "hero-shot";

  if (!provider.submitVideoTask || !provider.waitForTask) {
    const result = await provider.generateVideo(videoOptions);
    const saved = await persistFilm(p.projectId, resolvedScriptId, result.videoUrls?.[0], plan.preset.modelId);
    return NextResponse.json({
      ...saved,
      heroShotMode: true,
      presetId: plan.preset.id,
      taskId: result.taskId,
      modelId: result.modelId,
      seconds: plan.durationSeconds,
      validation: plan.validation,
    });
  }

  const { taskId, modelId } = await provider.submitVideoTask(videoOptions);
  const rowId = await recordAiTask({
    projectId: p.projectId,
    ...(script?.id ? { scriptId: script.id } : {}),
    provider: p.providerName,
    model: modelId,
    mediaType: "video",
    mode: plan.providerOptions.mode,
    prompt: plan.prompt,
    taskId,
  });

  try {
    const finalStatus = await provider.waitForTask(taskId, { interval: 5000 });
    const result = finalStatus.result;
    const videoUrl = result && "videoUrls" in result ? result.videoUrls?.[0] : undefined;
    if (!videoUrl) {
      await updateAiTask(rowId, { status: "unknown", error: "任务完成但未返回视频地址" });
      return NextResponse.json(
        {
          error: errText(req, "任务完成但未返回视频地址", "Task completed but returned no video URL"),
          heroShotMode: true,
          presetId: plan.preset.id,
          taskId,
          modelId,
          recoverable: true,
        },
        { status: 502 }
      );
    }
    await updateAiTask(rowId, { status: "completed", resultUrls: [videoUrl], error: null });
    const saved = await persistFilm(p.projectId, resolvedScriptId, videoUrl, modelId);
    return NextResponse.json({
      ...saved,
      heroShotMode: true,
      presetId: plan.preset.id,
      taskId,
      modelId,
      seconds: plan.durationSeconds,
      validation: plan.validation,
    });
  } catch (error) {
    const failed = error instanceof ProviderError && error.code === "TASK_FAILED";
    const message = error instanceof Error ? error.message : String(error);
    await updateAiTask(rowId, { status: failed ? "failed" : "unknown", error: message });
    return NextResponse.json(
      {
        error: failed
          ? message
          : errText(
              req,
              `${message}。任务 ID ${taskId} 已保存，请勿重复提交`,
              `${message}. Task ID ${taskId} has been saved — do not resubmit`
            ),
        heroShotMode: true,
        presetId: plan.preset.id,
        taskId,
        modelId,
        recoverable: !failed,
      },
      { status: failed ? 500 : 504 }
    );
  }
}
