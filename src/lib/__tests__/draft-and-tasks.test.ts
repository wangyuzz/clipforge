import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { useDraftStore } from "@/lib/stores/draft-store";

describe("useDraftStore persistence across navigation", () => {
  const memoryStorage = new Map<string, string>();
  const originalWindowStorage =
    typeof window !== "undefined" ? (window as Window & { clipforgeStorage?: unknown }).clipforgeStorage : undefined;

  beforeEach(() => {
    memoryStorage.clear();
    if (typeof window !== "undefined") {
      (window as Window & { clipforgeStorage?: unknown }).clipforgeStorage = {
        getItem: (key: string) => memoryStorage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          memoryStorage.set(key, value);
        },
        removeItem: (key: string) => {
          memoryStorage.delete(key);
        },
      };
    }
    useDraftStore.getState().resetStartDraft();
    useDraftStore.getState().resetRemixDraft("drama-palace-bird-nest");
    useDraftStore.getState().setActiveRemixTemplateId(null);
  });

  afterEach(() => {
    if (typeof window !== "undefined") {
      (window as Window & { clipforgeStorage?: unknown }).clipforgeStorage = originalWindowStorage;
    }
  });

  it("retains remix slot replacements, explicit clears, prompt fields, and resets cleanly", () => {
    const store = useDraftStore.getState();
    store.patchRemixDraft("drama-palace-bird-nest", {
      slotImages: { lead: null, product: "/api/files/templates/custom-nest.jpg" },
      productName: "鲜炖燕窝礼盒",
      sellingPoints: "零添加当天鲜炖",
      resolution: "720p",
      durationSec: 15,
    });
    store.setActiveRemixTemplateId("drama-palace-bird-nest");

    const saved = useDraftStore.getState().remixDrafts["drama-palace-bird-nest"];
    expect(saved.slotImages).toEqual({
      lead: null,
      product: "/api/files/templates/custom-nest.jpg",
    });
    expect(saved.productName).toBe("鲜炖燕窝礼盒");
    expect(saved.resolution).toBe("720p");
    expect(saved.durationSec).toBe(15);
    expect(useDraftStore.getState().activeRemixTemplateId).toBe("drama-palace-bird-nest");

    // Partial update merges without wiping existing slotImages
    useDraftStore.getState().patchRemixDraft("drama-palace-bird-nest", {
      slotImages: { lead: "/api/files/templates/custom-actor.jpg" },
    });
    expect(useDraftStore.getState().remixDrafts["drama-palace-bird-nest"].slotImages).toEqual({
      lead: "/api/files/templates/custom-actor.jpg",
      product: "/api/files/templates/custom-nest.jpg",
    });

    useDraftStore.getState().resetRemixDraft("drama-palace-bird-nest");
    expect(useDraftStore.getState().remixDrafts["drama-palace-bird-nest"]).toBeUndefined();
  });

  it("retains start-page inputs and uploaded product URLs until explicitly reset", () => {
    useDraftStore.getState().patchStartDraft({
      mode: "upload",
      genMode: "ai",
      productName: "便携榨汁杯",
      sellingPoints: "40秒鲜榨",
      imageUrls: ["/api/files/templates/cup.png"],
    });
    expect(useDraftStore.getState().startDraft).toMatchObject({
      mode: "upload",
      genMode: "ai",
      productName: "便携榨汁杯",
      sellingPoints: "40秒鲜榨",
      imageUrls: ["/api/files/templates/cup.png"],
    });

    useDraftStore.getState().resetStartDraft();
    expect(useDraftStore.getState().startDraft.productName).toBe("");
    expect(useDraftStore.getState().startDraft.imageUrls).toEqual([]);
    // Keeps user's preferred mode/genMode
    expect(useDraftStore.getState().startDraft.mode).toBe("upload");
    expect(useDraftStore.getState().startDraft.genMode).toBe("ai");
  });
});

describe("DELETE /api/tasks", () => {
  let dataDir: string;

  beforeEach(() => {
    vi.resetModules();
    dataDir = mkdtempSync(join(tmpdir(), "clipforge-tasks-test-"));
    vi.stubEnv("APP_DATA_DIR", dataDir);
  });

  afterEach(async () => {
    const { closeDbForTests } = await import("@/lib/db");
    closeDbForTests();
    vi.unstubAllEnvs();
    try {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* SQLite file handle on Windows releases at worker exit */
    }
  });

  it("dismisses failed pipeline runs and unknown ai tasks individually and in bulk", async () => {
    const { getDb } = await import("@/lib/db");
    const { aiTasks, pipelineRuns, projects } = await import("@/lib/db/schema");
    const { GET, DELETE } = await import("@/app/api/tasks/route");
    const db = getDb();

    db.insert(projects).values({ id: "p-fail", name: "京东失败项", productName: "京东" }).run();
    db.insert(projects).values({ id: "p-nba", name: "NBA失败项", productName: "NBA" }).run();
    // Insert two failed runs on the same project — dismissing the latest must clear both so the older one doesn't resurface
    db.insert(pipelineRuns)
      .values([
        { id: "run-1", projectId: "p-fail", status: "failed", stage: "compose", error: "err1" },
        { id: "run-2", projectId: "p-fail", status: "failed", stage: "compose", error: "err2" },
        { id: "run-3", projectId: "p-nba", status: "failed", stage: "compose", error: "err3" },
      ])
      .run();
    db.insert(aiTasks)
      .values({
        id: "ai-unk-1",
        projectId: "p-nba",
        provider: "randian",
        model: "doubao-seedance-2-0-s",
        mediaType: "video",
        taskId: "video:abc",
        status: "unknown",
      })
      .run();

    const before = await (await GET()).json();
    expect(before.attention).toHaveLength(3);

    // Dismiss single project's failed pipeline run
    const delOne = await DELETE(
      new NextRequest("http://localhost/api/tasks", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "pipeline_failed", id: "run-2", projectId: "p-fail" }),
      }),
    );
    expect(delOne.status).toBe(200);
    const afterOne = await (await GET()).json();
    expect(afterOne.attention).toHaveLength(2);
    expect(afterOne.attention.some((r: { projectId: string }) => r.projectId === "p-fail")).toBe(false);

    // Clear remaining attention items in bulk
    const delAll = await DELETE(
      new NextRequest("http://localhost/api/tasks", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "attention" }),
      }),
    );
    expect(delAll.status).toBe(200);
    const afterAll = await (await GET()).json();
    expect(afterAll.attention).toHaveLength(0);
  }, 15000);
});
