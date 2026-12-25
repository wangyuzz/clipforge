"use client";

/* eslint-disable @next/next/no-img-element */
import { useRef, useState } from "react";
import { ChevronLeft, Ellipsis, Heart, Play, Sparkles, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { MobileStudio } from "@/app/start/use-mobile-studio";
import { useLocale, useT } from "@/lib/i18n";
import type { InspirationTemplate } from "@/lib/inspiration-templates";
import { TemplatePoster } from "./template-poster";
import { TemplateRemixStudio } from "./template-remix-studio";
import styles from "./mobile-library.module.css";

interface PreviewProps {
  mobile: MobileStudio;
  template: InspirationTemplate;
  favorite: boolean;
  onFavorite: () => void;
}

export function MobilePreview({ mobile, template, favorite, onFavorite }: PreviewProps) {
  const t = useT("templates");
  const common = useT("common");
  const locale = useLocale();
  const [details, setDetails] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const title = locale === "en" ? template.titleEn : template.title;
  const tags = locale === "en" ? template.tagsEn : template.tags;
  const hasVideo = !!template.previewVideoUrl && !failed;
  const editing = mobile.layer === "remix";

  return (
    <Dialog open onOpenChange={(open) => { if (!open) mobile.back(); }}>
      <DialogContent showCloseButton={false} className={`${styles.screen} translate-x-0 translate-y-0`}>
        <DialogTitle className="sr-only">{editing ? t("remixHeaderTitle") : title}</DialogTitle>
        {editing ? (
          <TemplateRemixStudio mobile template={template} onBack={mobile.back}
            onSwitchTemplate={mobile.switchTemplate} />
        ) : (
          <div className={styles.preview}>
            <header className={styles.previewHeader}>
              <button onClick={mobile.back} aria-label={common("back")}><ChevronLeft size={24} /></button>
              <button aria-label={t("templateInfo")} aria-expanded={details} onClick={() => { player.current?.pause(); setDetails(!details); }}>
                {details ? <X size={21} /> : <Ellipsis size={21} />}
              </button>
            </header>
            <div className={styles.stage}>
              {playing && template.coverUrl && <img className={styles.backdrop} src={template.coverUrl} alt="" />}
              {hasVideo && (
                <video ref={player} src={template.previewVideoUrl} playsInline controls={playing}
                  preload="metadata" onError={() => { setPlaying(false); setFailed(true); }} onEnded={() => setPlaying(false)}
                  onPlay={() => setPlaying(true)} />
              )}
              {!playing && (
                <>
                  <TemplatePoster template={template} locale={locale} />
                  {hasVideo && <button aria-label={t("playSample")} className={styles.play}
                    onClick={() => player.current?.play().catch(() => setFailed(true))}>
                    <Play size={23} fill="currentColor" />
                  </button>}
                  <div className={styles.overlay}>
                    {failed && <span role="status">{t("sampleError")}</span>}
                    <div className={styles.tags}>{tags.map(tag => <span key={tag}>{tag}</span>)}</div>
                    <div className={styles.summary}>
                      <strong>{title}</strong>
                      <div>
                        {template.slots.map(slot => slot.defaultImageUrl && (
                          <img key={slot.key} src={slot.defaultImageUrl} alt={locale === "en" ? slot.labelEn : slot.label} />
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              )}
              {details && (
                <section className={styles.details}>
                  <h2>{title}</h2>
                  <p>{template.durationSec}s · {template.aspectRatio} · {template.defaultResolution.toUpperCase()}</p>
                  <p>{locale === "en" ? template.subtitleEn : template.subtitle}</p>
                  <h3>{t("previewSlotsTitle")}</h3>
                  {template.slots.map(slot => <p key={slot.key}>
                    {locale === "en" ? slot.labelEn : slot.label} · {t(slot.required ? "slotRequired" : "slotOptional")}
                  </p>)}
                  {template.beatOutline.length > 0 && <h3>{t("previewBeatsTitle")}</h3>}
                  {template.beatOutline.map((beat, i) => <p key={i}>{beat}</p>)}
                </section>
              )}
            </div>
            <footer className={styles.previewActions}>
              <button onClick={() => mobile.go(mobile.section, "remix", template.id)}>
                <Sparkles size={19} fill="currentColor" />{t("makeSameStyle")}
              </button>
              <button onClick={onFavorite} aria-label={t(favorite ? "unfavorite" : "favorite")} aria-pressed={favorite}>
                <Heart size={21} fill={favorite ? "currentColor" : "none"} />
              </button>
            </footer>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
