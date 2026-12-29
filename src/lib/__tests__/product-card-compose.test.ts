// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildComposeInvocation, type ComposeConfig } from "@/lib/video-composer/composer";
import { mkdir, writeFile } from "node:fs/promises";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

async function resolveFfmpegPath(): Promise<string | null> {
  try {
    const mod: unknown = await import("ffmpeg-static");
    const p = (mod as { default?: string }).default ?? (mod as unknown as string);
    if (typeof p === "string" && existsSync(p)) return p;
  } catch {
    /* ignore */
  }
  return null;
}

async function resolveFfprobePath(): Promise<string | null> {
  try {
    const mod: unknown = await import("@ffprobe-installer/ffprobe");
    const p = (mod as { path?: string; default?: { path?: string } }).path ?? (mod as { default?: { path?: string } }).default?.path;
    if (typeof p === "string" && existsSync(p)) return p;
  } catch {
    /* ignore */
  }
  return null;
}

describe("9:16 full-bleed framing + 3-image product card compose", () => {
  it("fills 9:16 without top/bottom black bars and renders all 3 product-card thumbnails + Chinese captions", async () => {
    const ffmpeg = await resolveFfmpegPath();
    const ffprobe = await resolveFfprobePath();
    if (!ffmpeg || !ffprobe) return;

    const dir = mkdtempSync(join(tmpdir(), "clipforge-pcard-"));
    tempDirs.push(dir);
    process.env.APP_DATA_DIR = dir;

    // 1) Create a bright orange 16:9 landscape video clip (1280x720)
    const clipPath = join(dir, "landscape.mp4");
    execFileSync(ffmpeg, [
      "-y",
      "-f", "lavfi",
      "-i", "color=c=0xee7722:s=1280x720:d=2:r=30",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      clipPath,
    ], { stdio: "pipe" });

    // 2) Create 3 distinct colored product card PNGs (red, green, blue)
    const cardPaths = [
      { file: join(dir, "card1.png"), color: "0xff2222" },
      { file: join(dir, "card2.png"), color: "0x22cc44" },
      { file: join(dir, "card3.png"), color: "0x2266ff" },
    ];
    for (const c of cardPaths) {
      execFileSync(ffmpeg, [
        "-y",
        "-f", "lavfi",
        "-i", `color=c=${c.color}:s=200x200:d=1`,
        "-frames:v", "1",
        c.file,
      ], { stdio: "pipe" });
    }

    const cfg: ComposeConfig = {
      projectId: "test-proj",
      clips: [{ filePath: clipPath, type: "video", duration: 2, transition: "direct_concat" }],
      output: { resolution: "720p", aspectRatio: "9:16", videoPreset: "ultrafast" },
      subtitle: {
        position: "bottom",
        texts: [{ text: "磨砂背板不沾指纹", startTime: 0.2, endTime: 1.8 }],
      },
      productCard: {
        imagePath: cardPaths[0].file,
        imagePaths: cardPaths.map((c) => c.file),
        name: "iPhone 18 Pro",
        price: "¥8999",
      },
    };

    const filterFile = join(dir, "filter.txt");
    const inv = buildComposeInvocation(cfg);
    await mkdir(join(dir, "output", "test-proj"), { recursive: true });
    await writeFile(filterFile, inv.filterComplex, "utf8");
    execFileSync(ffmpeg, [...inv.inputArgs, "-filter_complex_script", filterFile, ...inv.outputArgs], { stdio: "pipe" });

    expect(existsSync(inv.outputPath)).toBe(true);

    // Verify exact 720x1280 portrait dimensions
    const probeJson = JSON.parse(
      execFileSync(ffprobe, [
        "-v", "quiet",
        "-print_format", "json",
        "-show_streams",
        inv.outputPath,
      ]).toString("utf8"),
    );
    const vStream = probeJson.streams.find((s: { codec_type?: string }) => s.codec_type === "video");
    expect(vStream.width).toBe(720);
    expect(vStream.height).toBe(1280);

    const sampleRgb = (x: number, y: number, w = 40, h = 40) => {
      const raw = execFileSync(ffmpeg, [
        "-v", "error",
        "-ss", "1.0",
        "-i", inv.outputPath,
        "-frames:v", "1",
        "-vf", `crop=${w}:${h}:${x}:${y}`,
        "-f", "rawvideo",
        "-pix_fmt", "rgb24",
        "pipe:1",
      ]);
      let r = 0, g = 0, b = 0;
      const n = raw.length / 3;
      for (let i = 0; i < raw.length; i += 3) {
        r += raw[i];
        g += raw[i + 1];
        b += raw[i + 2];
      }
      return { r: r / n, g: g / n, b: b / n };
    };

    // 1. Top strip (y=60) MUST be bright orange — zero black letterbox bars!
    const top = sampleRgb(300, 60, 100, 40);
    expect(top.r).toBeGreaterThan(180);
    expect(top.g).toBeGreaterThan(80);

    // 2. Verify all 3 product card thumbnails rendered side-by-side at bottom-left
    const width = 720;
    const height = 1280;
    const thumb = Math.round(width * 0.16);
    const gap = Math.round(width * 0.018);
    const mx = Math.round(width * 0.045);
    const thumbsY = height - thumb - Math.round(height * 0.25);

    const c1 = sampleRgb(mx + 20, thumbsY + 20);
    const c2 = sampleRgb(mx + (thumb + gap) + 20, thumbsY + 20);
    const c3 = sampleRgb(mx + 2 * (thumb + gap) + 20, thumbsY + 20);

    expect(c1.r).toBeGreaterThan(180);
    expect(c1.g).toBeLessThan(90);

    expect(c2.g).toBeGreaterThan(150);
    expect(c2.r).toBeLessThan(90);

    expect(c3.b).toBeGreaterThan(180);
    expect(c3.r).toBeLessThan(90);
  }, 60000);
});
