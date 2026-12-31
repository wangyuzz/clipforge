import { authorize } from "@/lib/randian-session";
import { referenceLocked, writableShot, sameShot, ShotConflict } from "@/lib/shot-ownership";
import { NextRequest, NextResponse } from "next/server";
import { execFile } from "child_process";
import { promisify } from "util";
import { writeFile, mkdir } from "fs/promises";
import { join } from "path";
import { getDataDir } from "@/lib/paths";
import { getDb } from "@/lib/db";
import { scripts, assets } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { createProvider } from "@/lib/providers";
import { toRemoteUsableImage } from "@/lib/remote-image";
import {
  buildStandaloneShotKeyframePrompt,
  buildStoryboardGridPrompt,
  computeGridCells,
  GRID_MAX_SHOTS,
  isCinematicStoryboard,
  isMultiSceneStoryboard,
} from "@/lib/storyboard-grid";
import { FILM_MAX_SHOTS } from "@/lib/storyboard-film";
import { ffmpegBin } from "@/lib/ffmpeg-path";
import { probeMedia } from "@/lib/media-probe";
import { apiError, errText } from "@/lib/api-error";

const execFileAsync = promisify(execFile);

/** Download or decode a generated image into the project uploads dir; returns physical + public paths. */
async function persistGeneratedImage(
  projectId: string,
  sourceUrl: string,
  filePrefix: string,
): Promise<{ absPath: string; publicPath: string }> {
  const dir = join(getDataDir(), "uploads", projectId);
  await mkdir(dir, { recursive: true });
  let buf: Buffer;
  let ext = "png";
  if (sourceUrl.startsWith("data:")) {
    const comma = sourceUrl.indexOf(",");
    if (comma === -1) throw new Error("无法解析 data URI 图片");
    const meta = sourceUrl.slice(5, comma);
    buf = /;base64/i.test(meta)
      ? Buffer.from(sourceUrl.slice(comma + 1), "base64")
      : Buffer.from(decodeURIComponent(sourceUrl.slice(comma + 1)), "utf-8");
    if (meta.includes("webp")) ext = "webp";
    else if (meta.includes("jpeg") || meta.includes("jpg")) ext = "jpg";
  } else if (/^https?:\/\//.test(sourceUrl)) {
    const resp = await fetch(sourceUrl);
    if (!resp.ok) throw new Error(`下载生图结果失败: ${resp.status}`);
    buf = Buffer.from(await resp.arrayBuffer());
    const ct = resp.headers.get("content-type") || "";
    if (ct.includes("webp")) ext = "webp";
    else if (ct.includes("jpeg") || ct.includes("jpg")) ext = "jpg";
  } else {
    throw new Error("不支持的图片来源");
  }
  const fileName = `${filePrefix}-${crypto.randomUUID()}.${ext}`;
  const absPath = join(dir, fileName);
  await writeFile(absPath, buf);
  return { absPath, publicPath: `/api/files/${projectId}/${fileName}` };
}

/** Run async tasks with bounded concurrency so multi-scene HD keyframes complete quickly without rate-limit spikes. */
async function runWithConcurrency<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      await worker(items[idx]);
    }
  });
  await Promise.all(workers);
}

/**
 * POST /api/project/[id]/storyboard-grid — unified storyboard keyframe generator.
 *
 * Automatically chooses the best physical strategy for the script:
 *  - Multi-scene scripts (distinct `sceneId`s, `cutaway`/`visualization` shots, or 10–12 shots):
 *    generates isolated full-resolution 9:16 keyframes per shot (4-way parallel) so cutaway
 *    B-roll and visual-impact scenes NEVER suffer backdrop/curtain bleed from neighboring grid cells,
 *    while main-scene shots share the first main-scene anchor + character sheet + product photo.
 *  - Single-scene scripts (<= 9 shots): renders a single 3x3 storyboard grid and crops cells
 *    (1 fast API call with physical pixel-level room/person lock).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!/^[a-zA-Z0-9-]+$/.test(id)) {
      return apiError(req, "无效的项目ID", "Invalid project id", 400);
    }
    const body = await req.json();
    const denied = authorize(req, body, "image");
    if (denied) return denied;
    const { scriptId, provider: providerName, model, apiKey, baseUrl, options, characterSheetUrl, productImageUrl } = body as {
      scriptId?: string;
      provider?: string;
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      options?: Record<string, unknown>;
      characterSheetUrl?: string;
      productImageUrl?: string;
    };
    if (!scriptId || !providerName || !model) {
      return apiError(req, "缺少 scriptId / provider / model", "Missing scriptId / provider / model", 400);
    }
    if (!apiKey) {
      return apiError(req, "缺少 API Key，请先在设置中配置生图平台", "Missing API key — configure an image provider in settings first", 400);
    }

    const db = getDb();
    const [script] = await db
      .select()
      .from(scripts)
      .where(and(eq(scripts.id, scriptId), eq(scripts.projectId, id)));
    if (!script) return apiError(req, "脚本不存在", "Script not found", 404);
    const shots = Array.isArray(script.shots) ? script.shots : [];
    if (shots.length < 2) {
      return apiError(req, "分镜太少，一键分镜至少需要 2 个分镜", "Too few shots — needs at least 2", 400);
    }
    if (shots.length > FILM_MAX_SHOTS) {
      return apiError(
        req,
        `一键分镜最多支持 ${FILM_MAX_SHOTS} 个分镜（当前 ${shots.length} 个）——请精简分镜或逐镜生成`,
        `Storyboard keyframe pass holds at most ${FILM_MAX_SHOTS} shots (this script has ${shots.length})`,
        400,
      );
    }

    if (shots.some(referenceLocked)) {
      throw new ShotConflict("请先解锁参考镜头再重做整组分镜 / Unlock the reference shots before rebuilding the grid");
    }

    const provider = createProvider({ name: providerName, apiKey, baseUrl: baseUrl ?? "" });
    for (const shot of shots) writableShot(id, scriptId, shot.shotId);

    const sheetRemote = characterSheetUrl ? await toRemoteUsableImage(characterSheetUrl) : undefined;
    const productRemote = productImageUrl ? await toRemoteUsableImage(productImageUrl) : undefined;
    const multiScene = isMultiSceneStoryboard(shots);

    // ── Path A: Multi-scene or 10–12 shot scripts -> isolated full-res 9:16 keyframes (4-way parallel)
    // Physically prevents main-room curtains/tables from bleeding into cutaway/visualization shots!
    if (multiScene) {
      const isCinematic = isCinematicStoryboard(shots, script.characters);
      const mainAnchorShotIdx = Math.max(
        0,
        shots.findIndex((s) => !s.sceneRole || s.sceneRole === "main" || s.sceneRole === "reaction"),
      );
      const mainSceneId = (shots[mainAnchorShotIdx]?.sceneId ?? "").trim() || undefined;
      const savedByIndex = new Array<{ shotId: number; filePath: string; prompt: string } | null>(shots.length).fill(null);

      const generateOneShot = async (idx: number, mainAnchorRemote?: string) => {
        const shot = shots[idx];
        const role = shot.sceneRole;
        const shotSceneId = (shot.sceneId ?? "").trim() || undefined;
        const isCutaway = role === "cutaway";
        const isVisual = role === "visualization";
        const isProductShot = role === "product" || shot.type === "product_reveal" || shot.type === "cta";
        const sameSpaceAsMain =
          idx !== mainAnchorShotIdx &&
          Boolean(mainAnchorRemote) &&
          !isCutaway &&
          !isVisual &&
          (!mainSceneId || !shotSceneId || shotSceneId === mainSceneId);

        const isBadExampleCutaway =
          isCutaway &&
          /(普通|劣质|踩坑|发黄|干枯|起皱|软斑|坏果|上周那|以前买|别人|假货|烂|塌|瘪|差评)/i.test(
            `${shot.description ?? ""} ${shot.voiceover ?? ""}`,
          );
        const isStandaloneProductMacro =
          isProductShot &&
          Boolean(mainSceneId && shotSceneId && shotSceneId !== mainSceneId) &&
          !(shot.visibleCharacterIds && shot.visibleCharacterIds.length > 0);

        const wantsCharacterAnchor =
          !isCutaway &&
          !isVisual &&
          !isStandaloneProductMacro &&
          Boolean(sheetRemote || (idx !== mainAnchorShotIdx && mainAnchorRemote)) &&
          (Boolean(shot.characterId) ||
            Boolean(shot.visibleCharacterIds?.length) ||
            role === "main" ||
            role === "reaction" ||
            (script.characters?.length ?? 0) > 0);

        const chosenCharacterRef = wantsCharacterAnchor
          ? sameSpaceAsMain
            ? (mainAnchorRemote ?? sheetRemote)
            : (sheetRemote ?? mainAnchorRemote)
          : undefined;

        // Attach product photo on product/visualization/main/cta shots; skip on negative pain-point
        // cutaways (e.g. showing spoiled/inferior store fruit) so our hero product never overrides the bad example.
        const attachProduct =
          Boolean(productRemote) &&
          !isBadExampleCutaway &&
          (isProductShot ||
            isVisual ||
            !isCutaway ||
            /(商品|产品|包装|礼盒|原图|本品|这盒|这瓶|这碗|这袋|仓库|冷链|发货)/i.test(shot.description ?? ""));

        const refs = [
          ...(chosenCharacterRef ? [chosenCharacterRef] : []),
          ...(attachProduct && productRemote ? [productRemote] : []),
        ];
        const prompt = buildStandaloneShotKeyframePrompt(shot, idx, shots.length, script.characters, {
          characterAnchor: Boolean(chosenCharacterRef),
          productImage: attachProduct && Boolean(productRemote),
          sameSpaceAsAnchor: sameSpaceAsMain && chosenCharacterRef === mainAnchorRemote,
          isCinematic,
        });

        const res = await provider.generateImage({
          width: 720,
          height: 1280,
          ...(options ?? {}),
          modelId: model,
          mode: refs.length > 0 ? "image-to-image" : "text-to-image",
          ...(refs.length > 0 && { referenceImageUrls: refs }),
          prompt,
        });
        const imgUrl = res.imageUrls?.[0];
        if (!imgUrl) throw new Error(`第 ${idx + 1} 镜生图未返回图片`);
        const persisted = await persistGeneratedImage(id, imgUrl, `asset-${shot.shotId}-scene`);
        savedByIndex[idx] = {
          shotId: shot.shotId,
          filePath: persisted.publicPath,
          prompt: `[multi-scene 第${idx + 1}镜${shot.sceneId ? ` · ${shot.sceneId}` : ""}] ${shot.description ?? ""}`.trim(),
        };
        return persisted.publicPath;
      };

      // Step 1: render the anchor main-scene shot first so remaining main-scene shots lock onto the real generated look.
      const anchorPublicPath = await generateOneShot(mainAnchorShotIdx);
      const anchorRemote = await toRemoteUsableImage(anchorPublicPath).catch(() => undefined);

      // Step 2: render all remaining scenes & cutaways in 4-way parallel with isolated scene references.
      const restIndices = shots.map((_, i) => i).filter((i) => i !== mainAnchorShotIdx);
      await runWithConcurrency(restIndices, 4, async (idx) => {
        await generateOneShot(idx, anchorRemote);
      });

      const saved = savedByIndex.filter((x): x is { shotId: number; filePath: string; prompt: string } => Boolean(x));
      db.transaction((tx) => {
        for (const item of saved) {
          writableShot(id, scriptId, item.shotId, tx);
          tx.update(assets).set({ selected: false }).where(sameShot(id, scriptId, item.shotId)).run();
          tx.insert(assets)
            .values({
              projectId: id,
              scriptId,
              shotId: item.shotId,
              type: "ai_generated",
              filePath: item.filePath,
              provider: providerName,
              model,
              prompt: item.prompt,
              selected: true,
              status: "done",
            })
            .run();
        }
      });

      const sceneCount = Math.max(
        1,
        new Set(shots.map((s) => (s.sceneId ?? s.sceneRole ?? "main").trim()).filter(Boolean)).size,
      );
      return NextResponse.json({
        mode: "multi_scene",
        sceneCount,
        count: saved.length,
        assets: saved.map(({ shotId, filePath }) => ({ shotId, filePath })),
      });
    }

    // ── Path B: Single-scene <= 9 shots -> one fast 3x3 storyboard grid + cell crop
    const referenceImageUrls = [sheetRemote, productRemote].filter((u): u is string => Boolean(u));
    const prompt = buildStoryboardGridPrompt(shots, script.characters, {
      characterSheet: !!sheetRemote,
      productImage: !!productRemote,
    });
    const result = await provider.generateImage({
      width: 720,
      height: 1280,
      ...(options ?? {}),
      modelId: model,
      mode: referenceImageUrls.length > 0 ? "image-to-image" : "text-to-image",
      ...(referenceImageUrls.length > 0 && { referenceImageUrls }),
      prompt,
    });
    const gridUrl = result.imageUrls?.[0];
    if (!gridUrl) throw new Error("生图未返回图片");

    const { absPath, publicPath } = await persistGeneratedImage(id, gridUrl, "storyboard-grid");
    const probe = await probeMedia(absPath);
    if (!probe.width || !probe.height) throw new Error("无法读取九宫格图片尺寸");
    const cells = computeGridCells(probe.width, probe.height);

    const dir = join(getDataDir(), "uploads", id);
    const saved: { shotId: number; filePath: string }[] = [];
    for (let i = 0; i < shots.length; i++) {
      const cell = cells[i];
      const fileName = `asset-${shots[i].shotId}-${crypto.randomUUID()}-grid.png`;
      const outPath = join(dir, fileName);
      await execFileAsync(ffmpegBin(), [
        "-y",
        "-i", absPath,
        "-vf", `crop=${cell.w}:${cell.h}:${cell.x}:${cell.y}`,
        "-frames:v", "1",
        outPath,
      ]);
      const filePath = `/api/files/${id}/${fileName}`;
      saved.push({ shotId: shots[i].shotId, filePath });
    }
    db.transaction((tx) => {
      for (const [index, cell] of saved.entries()) {
        writableShot(id, scriptId, cell.shotId, tx);
        tx.update(assets).set({ selected: false }).where(sameShot(id, scriptId, cell.shotId)).run();
        tx.insert(assets)
          .values({
            projectId: id,
            scriptId,
            shotId: cell.shotId,
            type: "ai_generated",
            filePath: cell.filePath,
            provider: providerName,
            model,
            prompt: `[storyboard-grid 第${index + 1}格] ${shots[index].description ?? ""}`.trim(),
            selected: true,
            status: "done",
          })
          .run();
      }
    });

    return NextResponse.json({
      mode: "grid",
      gridImage: publicPath,
      count: saved.length,
      assets: saved,
    });
  } catch (error) {
    if (error instanceof ShotConflict) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("九宫格分镜生成失败:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : errText(req, "分镜关键帧生成失败", "Storyboard keyframe generation failed") },
      { status: 500 },
    );
  }
}
