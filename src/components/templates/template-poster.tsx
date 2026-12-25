"use client";

/* eslint-disable @next/next/no-img-element */
import { useState } from "react";
import type { InspirationTemplate } from "@/lib/inspiration-templates";
import styles from "@/app/templates/templates-plaza.module.css";

interface TemplatePosterProps {
  template: InspirationTemplate;
  locale: "zh" | "en";
  playVideo?: boolean;
  controls?: boolean;
  className?: string;
}

/**
 * Renders a template's visual cover:
 * - Plays `previewVideoUrl` when `playVideo` is enabled (preview modal / remix player)
 * - Otherwise shows `coverUrl` when available and reachable
 * - Gracefully falls back to a crisp art-directed gradient poster so cards never show broken images offline
 */
export function TemplatePoster({
  template,
  locale,
  playVideo = false,
  controls = false,
  className,
}: TemplatePosterProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [c1, c2, c3] = template.posterPalette;
  const primaryTag =
    (locale === "en" ? template.tagsEn[0] : template.tags[0]) ??
    (locale === "en" ? template.titleEn : template.title);

  if (playVideo && template.previewVideoUrl) {
    return (
      <div className={`${styles.posterWrap} ${className ?? ""}`}>
        <video
          src={template.previewVideoUrl}
          poster={!imgFailed ? template.coverUrl : undefined}
          controls={controls}
          autoPlay={!controls}
          loop
          muted={!controls}
          playsInline
          className={styles.posterMedia}
        />
      </div>
    );
  }

  if (template.coverUrl && !imgFailed) {
    return (
      <div className={`${styles.posterWrap} ${className ?? ""}`}>
        <img
          src={template.coverUrl}
          alt={locale === "en" ? template.titleEn : template.title}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className={styles.posterMedia}
        />
      </div>
    );
  }

  return (
    <div
      className={`${styles.posterArtwork} ${className ?? ""}`}
      style={{
        background: `linear-gradient(155deg, ${c1} 0%, ${c2} 52%, ${c3} 100%)`,
      }}
    >
      <div className={styles.posterGlow} />
      <span className={styles.posterEmoji} aria-hidden="true">
        {template.posterEmoji}
      </span>
      <span className={styles.posterTag}>{primaryTag}</span>
    </div>
  );
}
