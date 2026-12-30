import { describe, it, expect } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Shot } from "@/lib/db/schema";
import { ffmpegBin, filterScriptFlag } from "@/lib/ffmpeg-path";

function resolveTestFfmpeg(): string | null {
  if (process.env.FFMPEG_PATH && existsSync(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH;
  const bundled = join(process.cwd(), "node_modules", "ffmpeg-static", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
  if (existsSync(bundled)) return bundled;
  return null;
}
import {
  buildFilmDrawtextChain,
  buildFilmSubtitleCuesForWindow,
  buildFilmSubtitleFilterStage,
  buildSegmentedFilmSubtitleCues,
  splitCaptionSentences,
} from "@/lib/storyboard-film-subtitles";

const execFileAsync = promisify(execFile);

const shot = (id: number, duration: number, voiceover: string): Shot => ({
  shotId: id,
  type: "demo",
  duration,
  description: `Shot ${id}`,
  camera: "",
  visualSource: "ai_generate",
  transition: "ai_start_end",
  voiceover,
});

describe("storyboard-film subtitles", () => {
  it("splits long Chinese voiceovers cleanly at punctuation while keeping short lines intact", () => {
    expect(splitCaptionSentences("樱桃一碰就软、果梗发干？")).toEqual(["樱桃一碰就软、果梗发干？"]);
    expect(splitCaptionSentences("买回家两天就蔫，一捏还塌？放两天果梗发黑，孩子都不吃。")).toEqual([
      "买回家两天就蔫，一捏还塌？",
      "放两天果梗发黑，孩子都不吃。",
    ]);
    expect(splitCaptionSentences("先看果梗，[pause]再看果皮高光！")).toEqual(["先看果梗，再看果皮高光！"]);
  });

  it("maps single-window cues proportionally onto actual probed film duration", () => {
    const shots = [
      shot(1, 4, "樱桃一碰就软、果梗发干？"),
      shot(2, 4, ""),
      shot(3, 4, "换这盆，果梗还绿得发亮。"),
    ];
    const cues = buildFilmSubtitleCuesForWindow(shots, 0, 15);
    expect(cues).toHaveLength(2);
    expect(cues[0].startTime).toBeGreaterThanOrEqual(0);
    expect(cues[0].endTime).toBeLessThanOrEqual(5);
    expect(cues[1].startTime).toBeGreaterThanOrEqual(10);
    expect(cues[1].endTime).toBeLessThanOrEqual(15);
  });

  it("maps segmented film cues using each segment's real probed duration with zero drift", () => {
    const seg1 = [shot(1, 4, "第一场开场台词"), shot(2, 4, "第一场痛点台词")];
    const seg2 = [shot(3, 4, "第二场商品展示"), shot(4, 4, "第二场行动号召")];
    const cues = buildSegmentedFilmSubtitleCues([seg1, seg2], [11.5, 12.2]);
    expect(cues).toHaveLength(4);
    expect(cues[1].endTime).toBeLessThanOrEqual(11.5);
    expect(cues[2].startTime).toBeGreaterThanOrEqual(11.5);
    expect(cues[3].endTime).toBeLessThanOrEqual(23.7);
  });

  it("burns real Chinese subtitles onto a test MP4 via bundled ffmpeg without errors", async () => {
    const ffmpeg = resolveTestFfmpeg() ?? ffmpegBin();
    const prevEnv = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = ffmpeg;
    const dir = await mkdtemp(join(tmpdir(), "cf-film-sub-"));
    const inputPath = join(dir, "in.mp4");
    const filterPath = join(dir, "filter.txt");
    const outputPath = join(dir, "out.mp4");
    try {
      await execFileAsync(ffmpeg, [
        "-y",
        "-f", "lavfi", "-i", "color=c=0x1e293b:s=360x640:r=24:d=2",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        inputPath,
      ]);
      const cues = buildFilmSubtitleCuesForWindow([shot(1, 2, "樱桃一碰就软、果梗发干？")], 0, 2);
      const stage = await buildFilmSubtitleFilterStage({
        inputLabel: "0:v",
        outputLabel: "vsub",
        cues,
        width: 360,
        height: 640,
      });
      expect(stage).not.toBeNull();
      expect(buildFilmDrawtextChain(cues, 360, 640)).toContain("drawtext=");
      await writeFile(filterPath, stage!.filter, "utf8");
      const flag = await filterScriptFlag(ffmpeg);
      await execFileAsync(ffmpeg, [
        "-y",
        "-i", inputPath,
        flag, filterPath,
        "-map", "[vsub]",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        outputPath,
      ]);
      const info = await stat(outputPath);
      expect(info.size).toBeGreaterThan(2000);
    } finally {
      if (prevEnv === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = prevEnv;
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
