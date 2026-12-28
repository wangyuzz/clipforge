// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeDbForTests, getDb } from "@/lib/db";
import { assets, compositions, projects, scripts, type Shot } from "@/lib/db/schema";
import { projectsWithProgress } from "@/lib/project-progress";
import { saveAssetCandidate } from "@/lib/asset-persistence";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "project-progress-"));
  vi.stubEnv("APP_DATA_DIR", dir);
  const db = getDb();
  db.insert(projects).values({ id: "p", name: "Test", status: "scripting", updatedAt: new Date(1000) }).run();
  const shots = Array.from({ length: 7 }, (_, i) => ({ shotId: i + 1 })) as Shot[];
  for (const id of ["active", "other"]) {
    db.insert(scripts).values({ id, projectId: "p", selected: id === "active", shots, styleType: "scene" }).run();
  }
});
afterEach(() => {
  closeDbForTests();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const take = { projectId: "p", scriptId: "active", shotId: 1, type: "ai_generated", status: "done", filePath: "/one.jpg" } as const;

it("advances the stored stage only when the active variant receives a take", async () => {
  const stage = () => getDb().select().from(projects).get()?.status;
  await saveAssetCandidate({ ...take, scriptId: "other" });
  expect(stage()).toBe("scripting");
  await saveAssetCandidate(take);
  expect(stage()).toBe("assets");
  getDb().update(projects).set({ status: "composing" }).run();
  await saveAssetCandidate({ ...take, shotId: 2 });
  expect(stage()).toBe("composing");
});

it("resumes the current script despite a stale project stage and an older standalone film", () => {
  const db = getDb();
  db.insert(compositions).values({ projectId: "p", status: "done", outputPath: "previous.mp4" }).run();
  db.insert(projects).values({ id: "draft", name: "Unrelated", updatedAt: new Date(2000) }).run();
  for (let shotId = 1; shotId <= 7; shotId++) {
    db.insert(assets).values({ ...take, shotId, filePath: shotId <= 3 ? "/clip.mp4" : "/image.jpg" }).run();
  }
  const [first, second] = projectsWithProgress();
  expect(first).toMatchObject({ id: "p", status: "assets", totalShots: 7, savedShots: 7 });
  expect(second).toMatchObject({ status: "draft", savedShots: 0 });
  expect(projectsWithProgress("p")).toEqual([first]);
  expect(db.select().from(projects).where(eq(projects.id, "p")).get()?.status).toBe("scripting");
});

it("ignores unselected, foreign, missing, failed and obsolete shots", () => {
  const db = getDb();
  db.insert(assets).values([
    { ...take, selected: false }, { ...take, scriptId: "other" },
    { ...take, filePath: "" }, { ...take, status: "failed" }, { ...take, shotId: 9 },
  ]).run();
  expect(projectsWithProgress()[0]).toMatchObject({ status: "scripting", savedShots: 0 });
  db.insert(assets).values(take).run();
  expect(projectsWithProgress()[0]).toMatchObject({ status: "assets", savedShots: 1 });
});

it.each(["composing", "video", "done"] as const)("preserves the later %s stage", status => {
  const db = getDb();
  db.insert(assets).values(take).run();
  db.update(projects).set({ status }).run();
  expect(projectsWithProgress("p")[0].status).toBe(status);
});
