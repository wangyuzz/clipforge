import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isFilmJobActive,
  readFilmJob,
  registerFilmRunner,
  requestCancelFilmRunner,
  toPublicFilmJob,
  tryRegisterFilmRunner,
  unregisterFilmRunner,
  writeFilmJob,
  type FilmJobState,
} from "@/lib/storyboard-film-job";

describe("storyboard-film-job persistence and restart recovery", () => {
  let tmpDataDir = "";
  let prevDataDir: string | undefined;

  beforeEach(async () => {
    tmpDataDir = await mkdtemp(join(tmpdir(), "cf-film-job-"));
    prevDataDir = process.env.CLIPFORGE_DATA_DIR;
    process.env.CLIPFORGE_DATA_DIR = tmpDataDir;
  });

  afterEach(async () => {
    unregisterFilmRunner("proj-1", "script-1");
    if (prevDataDir === undefined) delete process.env.CLIPFORGE_DATA_DIR;
    else process.env.CLIPFORGE_DATA_DIR = prevDataDir;
    await rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
  });

  const sampleJob = (overrides?: Partial<FilmJobState>): FilmJobState => ({
    jobId: "job-123",
    projectId: "proj-1",
    scriptId: "script-1",
    status: "running",
    stage: "generating",
    segmentIndex: 2,
    segmentCount: 4,
    segmentDuration: 15,
    totalSeconds: 45,
    progress: 42,
    startedAt: 1700000000000,
    updatedAt: 1700000010000,
    provider: "randian",
    model: "doubao-seedance-2-0-mini",
    baseUrl: "https://airandian.com",
    width: 480,
    height: 854,
    resolution: "480p",
    burnSubtitles: true,
    keyframes: ["/api/files/a.png", "/api/files/b.png"],
    segments: [
      { shotIndices: [0, 1], duration: 14, taskId: "task-seg-1", fileName: "seg_0.mp4", tailFileName: "tail_0.jpg" },
      { shotIndices: [2, 3], duration: 15, taskId: "task-seg-2" },
      { shotIndices: [4, 5], duration: 10 },
      { shotIndices: [6], duration: 6 },
    ],
    ...overrides,
  });

  it("reports running when an in-process runner is active, and interrupted after restart", async () => {
    const job = sampleJob();
    await writeFilmJob(job);

    // No runner registered -> simulates server/app restart
    const afterRestart = await readFilmJob("proj-1", "script-1");
    expect(afterRestart?.status).toBe("interrupted");
    const pubRestart = toPublicFilmJob(afterRestart!);
    expect(pubRestart.resumable).toBe(true);
    expect(pubRestart.completedSegments).toBe(1);
    expect(pubRestart.currentTaskId).toBe("task-seg-2");
    expect(pubRestart.activeTaskIds).toEqual(["task-seg-1", "task-seg-2"]);

    // With active runner -> stays running and supports graceful cancel of remaining scenes
    const runner = registerFilmRunner("proj-1", "script-1");
    expect(isFilmJobActive("proj-1", "script-1")).toBe(true);
    const live = await readFilmJob("proj-1", "script-1");
    expect(live?.status).toBe("running");

    expect(requestCancelFilmRunner("proj-1", "script-1")).toBe(true);
    expect(runner.cancelRequested).toBe(true);
    expect(runner.abortController.signal.aborted).toBe(true);
    // Once cancel is requested, sidebar/progress immediately stops showing "running",
    // BUT tryRegisterFilmRunner still holds exclusive ownership until `unregisterFilmRunner` runs in finally.
    expect(isFilmJobActive("proj-1", "script-1")).toBe(false);
    const contended = tryRegisterFilmRunner("proj-1", "script-1");
    expect(contended.acquired).toBe(false);
    if (!contended.acquired) expect(contended.cancelling).toBe(true);

    unregisterFilmRunner("proj-1", "script-1", runner);
    const reclaimed = tryRegisterFilmRunner("proj-1", "script-1");
    expect(reclaimed.acquired).toBe(true);
  });

  it("marks failed or cancelled job with paid segments as resumable until dismissed", async () => {
    const failedJob = sampleJob({ status: "failed", stage: "failed", error: "network timeout" });
    await writeFilmJob(failedJob);
    const readFailed = await readFilmJob("proj-1", "script-1");
    expect(readFailed?.status).toBe("failed");
    expect(toPublicFilmJob(readFailed!).resumable).toBe(true);

    const cancelledJob = sampleJob({ status: "cancelled", stage: "cancelled", cancelRequested: true, error: undefined });
    await writeFilmJob(cancelledJob);
    const readCancelled = await readFilmJob("proj-1", "script-1");
    expect(readCancelled?.status).toBe("cancelled");
    expect(toPublicFilmJob(readCancelled!).cancelRequested).toBe(true);
    expect(toPublicFilmJob(readCancelled!).resumable).toBe(true);

    cancelledJob.dismissed = true;
    await writeFilmJob(cancelledJob);
    const readDismissed = await readFilmJob("proj-1", "script-1");
    expect(toPublicFilmJob(readDismissed!).resumable).toBe(false);
  });
});
