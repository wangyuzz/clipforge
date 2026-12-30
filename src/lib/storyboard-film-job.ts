/**
 * Persistent, restart-resumable background job manager for continuous drama films
 * (`storyboard-film`).
 *
 * Solves two painful real-world failure modes:
 * 1. Navigating away from the Assets page (or closing the tab) used to abort the
 *    HTTP SSE request, halting subsequent scenes and losing live progress UI.
 * 2. Closing and reopening the Electron app mid-generation left an already-billed
 *    cloud `taskId` orphaned in `ai_tasks` with no way to retrieve or finish the
 *    multi-scene film.
 *
 * Every job persists its exact segment plan, downloaded segment MP4s, extracted
 * tail frames, and in-flight cloud `taskId`s under `getDataDir()/film-jobs/`.
 * - Leaving the page never cancels the detached background runner; returning to
 *   the page reconnects via `GET /api/project/[id]/storyboard-film`.
 * - Restarting the app marks any stale `"running"` job on disk as `"interrupted"`,
 *   and `POST { resume: true }` polls the ALREADY-PAID `taskId` (never re-submits!)
 *   and finishes remaining scenes + stitching + subtitle burn-in.
 */
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getDataDir } from "@/lib/paths";
import type { ScriptCharacter, Shot } from "@/lib/db/schema";

export type FilmJobStage =
  | "preparing"
  | "submitting"
  | "generating"
  | "extracting_tail"
  | "stitching"
  | "done"
  | "failed"
  | "cancelled";

export type FilmJobStatus = "running" | "done" | "failed" | "interrupted" | "cancelled";

export interface FilmJobSegmentRecord {
  shotIndices: number[];
  duration: number;
  /** Cloud task ID saved the instant submitVideoTask succeeds (never re-submitted on resume). */
  taskId?: string;
  aiTaskRowId?: string | null;
  modelId?: string;
  /** Relative filename inside this job's directory once downloaded (e.g. "seg_0.mp4"). */
  fileName?: string;
  /** Relative filename of the extracted tail frame JPEG (e.g. "tail_0.jpg"). */
  tailFileName?: string;
}

export interface FilmJobResult {
  url: string;
  compositionId: string;
  fileName: string;
  subtitlesBurned?: boolean;
  subtitleWarning?: string;
  seconds: number;
  segmentCount: number;
  taskId: string;
  modelId: string;
}

export interface FilmJobState {
  jobId: string;
  projectId: string;
  scriptId: string;
  status: FilmJobStatus;
  stage: FilmJobStage;
  segmentIndex: number;
  segmentCount: number;
  segmentDuration: number;
  totalSeconds: number;
  progress?: number;
  startedAt: number;
  updatedAt: number;
  provider: string;
  model: string;
  baseUrl: string;
  width: number;
  height: number;
  resolution?: string;
  burnSubtitles: boolean;
  characterSheetUrl?: string;
  productImageUrl?: string;
  useProductReference?: boolean;
  allowCustomPassthrough?: boolean;
  options?: Record<string, unknown>;
  keyframes: string[];
  segments: FilmJobSegmentRecord[];
  /** Immutable snapshot of script shots/characters at job creation so resume never mixes edited shots. */
  snapshotShots?: Shot[];
  snapshotCharacters?: ScriptCharacter[] | null;
  cancelRequested?: boolean;
  dismissed?: boolean;
  result?: FilmJobResult;
  error?: string;
}

export interface ActiveFilmRunner {
  cancelRequested: boolean;
  abortController: AbortController;
  promise?: Promise<void>;
}

const GLOBAL_RUNNERS_KEY = "__clipforgeActiveFilmRunners";

function getRunnerMap(): Map<string, ActiveFilmRunner> {
  const g = globalThis as unknown as Record<string, Map<string, ActiveFilmRunner> | undefined>;
  if (!g[GLOBAL_RUNNERS_KEY]) {
    g[GLOBAL_RUNNERS_KEY] = new Map<string, ActiveFilmRunner>();
  }
  return g[GLOBAL_RUNNERS_KEY]!;
}

export function filmJobKey(projectId: string, scriptId: string): string {
  return `${projectId}:${scriptId}`;
}

export function isFilmJobActive(projectId: string, scriptId: string): boolean {
  const runner = getRunnerMap().get(filmJobKey(projectId, scriptId));
  return Boolean(runner && !runner.cancelRequested);
}

export function getActiveFilmRunner(projectId: string, scriptId: string): ActiveFilmRunner | undefined {
  return getRunnerMap().get(filmJobKey(projectId, scriptId));
}

export function registerFilmRunner(projectId: string, scriptId: string): ActiveFilmRunner {
  const runner: ActiveFilmRunner = { cancelRequested: false, abortController: new AbortController() };
  getRunnerMap().set(filmJobKey(projectId, scriptId), runner);
  return runner;
}

/**
 * Atomically claim the runner slot for `(projectId, scriptId)` before any async I/O so
 * concurrent POSTs can never double-submit paid cloud video tasks.
 * Crucially, a runner in `cancelRequested` state STILL holds exclusive ownership until its
 * `finally` block finishes persisting any in-flight paid `taskId` and calls `unregisterFilmRunner`.
 */
export function tryRegisterFilmRunner(
  projectId: string,
  scriptId: string,
): { acquired: true; runner: ActiveFilmRunner } | { acquired: false; runner: ActiveFilmRunner; cancelling: boolean } {
  const key = filmJobKey(projectId, scriptId);
  const existing = getRunnerMap().get(key);
  if (existing) {
    return { acquired: false, runner: existing, cancelling: Boolean(existing.cancelRequested) };
  }
  const runner: ActiveFilmRunner = { cancelRequested: false, abortController: new AbortController() };
  getRunnerMap().set(key, runner);
  return { acquired: true, runner };
}

export function unregisterFilmRunner(projectId: string, scriptId: string, expected?: ActiveFilmRunner): void {
  const key = filmJobKey(projectId, scriptId);
  if (expected && getRunnerMap().get(key) !== expected) return;
  getRunnerMap().delete(key);
}

export function requestCancelFilmRunner(projectId: string, scriptId: string): boolean {
  const runner = getRunnerMap().get(filmJobKey(projectId, scriptId));
  if (!runner) return false;
  runner.cancelRequested = true;
  try {
    runner.abortController.abort();
  } catch {
    // ignore abort listener errors
  }
  return true;
}

function safeFilePart(v: string): string {
  return v.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function filmJobDir(projectId: string, scriptId: string): string {
  return join(getDataDir(), "film-jobs", `${safeFilePart(projectId)}__${safeFilePart(scriptId)}`);
}

export function filmJobStatePath(projectId: string, scriptId: string): string {
  return join(filmJobDir(projectId, scriptId), "state.json");
}

function parseFilmJobJson(raw: string, projectId: string, scriptId: string): FilmJobState | null {
  try {
    const parsed = JSON.parse(raw) as FilmJobState;
    if (!parsed || typeof parsed !== "object" || parsed.projectId !== projectId || parsed.scriptId !== scriptId) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function readFilmJob(projectId: string, scriptId: string): Promise<FilmJobState | null> {
  const path = filmJobStatePath(projectId, scriptId);
  const bakPath = `${path}.bak`;
  let parsed: FilmJobState | null = null;
  for (const candidate of [path, bakPath]) {
    if (!existsSync(candidate)) continue;
    try {
      const raw = await readFile(candidate, "utf8");
      parsed = parseFilmJobJson(raw, projectId, scriptId);
      if (parsed) break;
    } catch {
      /* try backup */
    }
  }
  if (!parsed) return null;
  // If disk says "running" but no in-process runner exists, the app/server was restarted mid-job.
  if (parsed.status === "running" && !isFilmJobActive(projectId, scriptId)) {
    return { ...parsed, status: "interrupted" };
  }
  return parsed;
}

export async function writeFilmJob(job: FilmJobState): Promise<void> {
  const dir = filmJobDir(job.projectId, job.scriptId);
  await mkdir(dir, { recursive: true });
  job.updatedAt = Date.now();
  const target = filmJobStatePath(job.projectId, job.scriptId);
  const bakPath = `${target}.bak`;
  const tmpPath = `${target}.${process.pid}.${Date.now()}.tmp`;
  const payload = JSON.stringify(job, null, 2);
  await writeFile(tmpPath, payload, "utf8");
  // Keep previous valid checkpoint as .bak before atomic swap so crash mid-write never loses paid taskIds.
  if (existsSync(target)) {
    await copyFile(target, bakPath).catch(() => {});
  }
  await rename(tmpPath, target);
}

export async function cleanupFilmJobSegments(projectId: string, scriptId: string, job: FilmJobState): Promise<void> {
  const dir = filmJobDir(projectId, scriptId);
  const files = job.segments.flatMap((s) => [s.fileName, s.tailFileName].filter((f): f is string => Boolean(f)));
  await Promise.all(files.map((f) => rm(join(dir, f), { force: true }).catch(() => {})));
}

/** Public view of a FilmJob safe for returning to the browser (strips internal filesystem paths). */
export function toPublicFilmJob(job: FilmJobState) {
  const completedSegments = job.segments.filter((s) => Boolean(s.fileName)).length;
  const activeTaskIds = job.segments.map((s) => s.taskId).filter((t): t is string => Boolean(t));
  const currentSeg = job.segments[Math.max(0, job.segmentIndex - 1)];
  return {
    jobId: job.jobId,
    projectId: job.projectId,
    scriptId: job.scriptId,
    status: job.status,
    stage: job.stage,
    segmentIndex: job.segmentIndex,
    segmentCount: job.segmentCount,
    segmentDuration: job.segmentDuration,
    totalSeconds: job.totalSeconds,
    progress: job.progress,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    model: job.model,
    provider: job.provider,
    burnSubtitles: job.burnSubtitles,
    completedSegments,
    currentTaskId: currentSeg?.taskId,
    activeTaskIds,
    cancelRequested: Boolean(job.cancelRequested),
    dismissed: Boolean(job.dismissed),
    resumable:
      !job.dismissed &&
      (job.status === "interrupted" ||
        ((job.status === "failed" || job.status === "cancelled") &&
          (completedSegments > 0 || job.segments.some((s) => Boolean(s.taskId && !s.fileName))))),
    result: job.result,
    error: job.error,
  };
}
