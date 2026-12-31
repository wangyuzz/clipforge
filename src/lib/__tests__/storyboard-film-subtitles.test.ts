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
  buildFilmViralAss,
  buildSegmentedFilmSubtitleCues,
  buildSyncedFilmSubtitleCuesForWindow,
  cleanCaptionDisplay,
  splitCaptionSentences,
  splitViralCaptionChunks,
} from "@/lib/storyboard-film-subtitles";
import {
  alignPiecesToAsrWords,
  alignWindowCuesToSpeechIntervals,
  speechIntervalsFromSilences,
} from "@/lib/film-subtitle-sync";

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
      const assPath = join(dir, "sub.ass");
      const stage = await buildFilmSubtitleFilterStage({
        inputLabel: "0:v",
        outputLabel: "vsub",
        cues,
        width: 360,
        height: 640,
        assFilePath: assPath,
        writeAss: (p, content) => writeFile(p, content, "utf8"),
      });
      expect(stage).not.toBeNull();
      expect(buildFilmDrawtextChain(cues, 360, 640)).toContain("drawtext=");
      expect(buildFilmDrawtextChain(cues, 360, 640)).not.toContain("box=1");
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

  it("splits viral short chunks cleanly without trailing commas/periods or broken numbers", () => {
    expect(cleanCaptionDisplay("果柄还是青的，")).toBe("果柄还是青的");
    expect(cleanCaptionDisplay("你不是外星来的吗？")).toBe("你不是外星来的吗？");
    const chunks = splitViralCaptionChunks("你们地球人买樱桃的时候，怎么都只知道挑大的啊？这盒29.9元。");
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.some((c) => c.includes("29.9元"))).toBe(true);
    expect(chunks.every((c) => !/[，。；、]$/.test(c))).toBe(true);
  });

  it("aligns cues onto real speech intervals so leading and mid-scene silences never cause early/lagging captions", () => {
    // 0.0-0.8s opening silence, 0.8-4.2s speech 1, 4.2-6.5s silent hologram scan, 6.5-10.2s speech 2, 10.2-11.0s tail silence
    const intervals = speechIntervalsFromSilences(
      [
        { start: 0, end: 0.8 },
        { start: 4.2, end: 6.5 },
        { start: 10.2, end: 11.0 },
      ],
      11.0,
    );
    expect(intervals).toEqual([
      { startSec: 0.8, endSec: 4.2 },
      { startSec: 6.5, endSec: 10.2 },
    ]);

    const shots = [
      shot(1, 5, "你不是外星来的吗？梗全黄了。"),
      shot(2, 6, "果柄还是青的，断面还在渗汁。"),
    ];
    const aligned = alignWindowCuesToSpeechIntervals(shots, 0, 11.0, intervals, splitViralCaptionChunks);
    expect(aligned).not.toBeNull();
    expect(aligned!.length).toBeGreaterThanOrEqual(3);
    // First caption waits for real speech onset (~0.8s), never popping at 0.05s during silence
    expect(aligned![0].startTime).toBeGreaterThanOrEqual(0.7);
    // No caption straddles the 4.2-6.5s silent hologram scan window
    const spansSilentGap = aligned!.some((c) => c.startTime < 4.5 && c.endTime > 6.2);
    expect(spansSilentGap).toBe(false);
    // Strictly monotonic non-overlapping
    for (let i = 1; i < aligned!.length; i++) {
      expect(aligned![i].startTime).toBeGreaterThanOrEqual(aligned![i - 1].endTime);
    }
    // Falls back gracefully when speech detection yields nothing
    const fallback = buildSyncedFilmSubtitleCuesForWindow(shots, 0, 11.0, []);
    expect(fallback.length).toBeGreaterThan(0);
  });

  it("locks shot-to-shot cut boundaries to nearby real pauses so Shot 1 never bleeds into Shot 2's scene", () => {
    // Reproduces the exact real E2E SEG 1 timing: Shot 1 (5s) finishes at 3.57s, hard cut at 4.60s, Shot 2 (5s) speaks 4.63-10.08s
    const intervals = [
      { startSec: 0.427, endSec: 1.541 },
      { startSec: 2.406, endSec: 3.566 },
      { startSec: 4.627, endSec: 6.932 },
      { startSec: 7.309, endSec: 8.408 },
      { startSec: 8.823, endSec: 10.08 },
    ];
    const seg1Shots = [
      shot(1, 5, "你们管这叫樱桃？我扫到一半就想走。"),
      shot(2, 5, "上周那盒，打开一半是软的，果柄全黄了。"),
    ];
    const aligned = alignWindowCuesToSpeechIntervals(seg1Shots, 0, 10.08, intervals, splitViralCaptionChunks)!;
    expect(aligned.length).toBe(5);
    // Both lines of Shot 1 MUST finish before the 4.63s cut into Shot 2!
    expect(aligned[0].text).toBe("你们管这叫樱桃？");
    expect(aligned[1].text).toBe("我扫到一半就想走");
    expect(aligned[1].endTime).toBeLessThanOrEqual(4.63);
    // Shot 2's opening line starts right at 4.60s when Shot 2 begins
    expect(aligned[2].text).toBe("上周那盒");
    expect(aligned[2].startTime).toBeGreaterThanOrEqual(4.55);
  });

  it("aligns script chunks to ASR word timestamps while preserving exact script spelling", () => {
    const cues = alignPiecesToAsrWords(
      ["这盒樱桃29.9元", "果柄还是青的"],
      [
        { text: "这盒", startSec: 0.5, endSec: 1.0 },
        { text: "樱桃", startSec: 1.0, endSec: 1.6 },
        { text: "二十九块九", startSec: 1.6, endSec: 2.5 },
        { text: "果柄", startSec: 3.8, endSec: 4.3 },
        { text: "还是", startSec: 4.3, endSec: 4.7 },
        { text: "青的", startSec: 4.7, endSec: 5.2 },
      ],
      10,
      6,
    );
    expect(cues).not.toBeNull();
    expect(cues![0].text).toBe("这盒樱桃29.9元");
    expect(cues![0].startTime).toBeCloseTo(10.5, 1);
    expect(cues![1].text).toBe("果柄还是青的");
    expect(cues![1].startTime).toBeCloseTo(13.8, 1);
  });

  it("generates crisp boxless viral ASS with spring pop-in animation and numeric gold accent", () => {
    const ass = buildFilmViralAss(
      [{ text: "这盒只要29.9元，果柄青绿。", startTime: 1.0, endTime: 3.0 }],
      720,
      1280,
    );
    expect(ass).toContain("Style: Viral,");
    expect(ass).toContain(",-1,0,0,0,"); // Bold enabled
    expect(ass).toContain(",1,"); // BorderStyle=1 (outlined, no black box)
    expect(ass).toContain("\\fscx93\\fscy93\\t(0,65,\\fscx103\\fscy103)");
    expect(ass).toContain("\\1c&H0048E0FF&}29.9元");
    expect(ass).not.toContain("果柄青绿。"); // trailing period stripped

    const topAss = buildFilmViralAss(
      [{ text: "顶置提示", startTime: 0.2, endTime: 1.5 }],
      720,
      1280,
      { position: "top" },
    );
    expect(topAss).toContain(",8,43,43,102,1"); // Alignment=8 (top-center), MarginV=8% of 1280
  });
});
