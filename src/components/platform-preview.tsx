"use client";

import { useEffect, useRef, type RefObject } from "react";
import { getPlatformSafeZone } from "@/lib/ecommerce-overlays";
import { PLATFORM_SPECS } from "@/lib/platform-specs";
import type { VideoFraming } from "@/lib/video-framing";

// Draw from the original player so both views share one decoder and one clock.
// The separate still-frame check runs the exact FFmpeg export filter.
export function PlatformPreview({ video, platform, sourceId, framing, guide, still, label }: {
  video: RefObject<HTMLVideoElement | null>;
  platform: string;
  sourceId: string;
  framing: VideoFraming;
  guide: boolean;
  still?: string;
  label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { w, h } = PLATFORM_SPECS[platform];
  const safe = getPlatformSafeZone(platform, w, h);
  const width = 540;
  const height = Math.round(width * h / w);

  useEffect(() => {
    const source = video.current;
    const ctx = canvas.current?.getContext("2d");
    if (!source || !ctx || still) return;
    const draw = () => {
      const { videoWidth: sw, videoHeight: sh } = source;
      if (!sw || !sh || source.readyState < 2) return;
      const fit = Math.min(width / sw, height / sh);
      const fill = Math.max(width / sw, height / sh);
      ctx.fillStyle = "black";
      ctx.fillRect(0, 0, width, height);
      const layer = (scale: number, x = 0.5, y = 0.5) => {
        const dw = sw * scale;
        const dh = sh * scale;
        ctx.drawImage(source, (width - dw) * x, (height - dh) * y, dw, dh);
      };
      if (framing.mode === "blur" && Math.abs(fill - fit) > 0.0001) {
        ctx.save();
        ctx.filter = "blur(14px)";
        layer(fill * 1.08);
        ctx.restore();
      }
      if (framing.mode === "crop") layer(fill, framing.positionX, framing.positionY);
      else layer(fit);
    };
    let handle: number | undefined;
    const frame = () => {
      draw();
      if (source.requestVideoFrameCallback) handle = source.requestVideoFrameCallback(frame);
    };
    frame();
    const events = ["loadeddata", "seeked", "pause", "timeupdate"];
    events.forEach(event => source.addEventListener(event, draw));
    return () => {
      if (handle !== undefined) source.cancelVideoFrameCallback(handle);
      events.forEach(event => source.removeEventListener(event, draw));
    };
  }, [video, sourceId, framing, width, height, still]);

  return (
    <div className="relative overflow-hidden bg-black" style={{ aspectRatio: w / h, width: `min(100%, ${100 * w / h}cqh)` }}>
      <canvas ref={canvas} width={width} height={height} aria-label={label} className="block size-full" />
      {/* eslint-disable-next-line @next/next/no-img-element -- local FFmpeg frame */}
      {still && <img alt={label} src={still} className="absolute inset-0 size-full" />}
      {guide && <div aria-hidden="true" className="pointer-events-none absolute border border-dashed border-white/95"
        style={{
          left: `${safe.left / w * 100}%`, right: `${safe.right / w * 100}%`,
          top: `${safe.top / h * 100}%`, bottom: `${safe.bottom / h * 100}%`,
          boxShadow: "0 0 0 100vmax rgb(0 0 0 / 42%)",
        }} />}
    </div>
  );
}
