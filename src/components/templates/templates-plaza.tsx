"use client";

/* eslint-disable @next/next/no-img-element */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ChevronRight,
  Heart,
  Play,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TemplatePoster } from "@/components/templates/template-poster";
import { TemplateRemixStudio } from "@/components/templates/template-remix-studio";
import { CustomTemplateModal } from "@/components/templates/custom-template-modal";
import {
  BUILTIN_INSPIRATION_TEMPLATES,
  INSPIRATION_CATEGORIES,
  type InspirationCategoryId,
  type InspirationTemplate,
} from "@/lib/inspiration-templates";
import { formatQuotaYuan } from "@/lib/randian";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { useLocale, useT } from "@/lib/i18n";
import styles from "@/app/templates/templates-plaza.module.css";

const FAVORITES_KEY = "clipforge_inspiration_favorites_v1";

type FilterKey = "all" | "favorites" | InspirationCategoryId;

export function TemplatesPlaza() {
  const t = useT("templates");
  const locale = useLocale();
  const account = useSettingsStore((s) => s.account);
  const balance = formatQuotaYuan(account?.quota);

  const [templates, setTemplates] = useState<InspirationTemplate[]>([
    ...BUILTIN_INSPIRATION_TEMPLATES,
  ]);
  const [activeFilter, setActiveFilter] = useState<FilterKey>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [favorites, setFavorites] = useState<string[]>([]);

  // Modal & Remix navigation states
  const [previewTemplate, setPreviewTemplate] = useState<InspirationTemplate | null>(null);
  const [remixTemplate, setRemixTemplate] = useState<InspirationTemplate | null>(null);
  const [customModalOpen, setCustomModalOpen] = useState(false);

  // Load favorites from localStorage after mount (microtask avoids sync setState in effect)
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      try {
        const raw = localStorage.getItem(FAVORITES_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            setFavorites(parsed.filter((id): id is string => typeof id === "string"));
          }
        }
      } catch {
        /* ignore storage errors */
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load merged catalog (custom + remote feed + built-in) from /api/templates
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/templates", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data?.templates) && data.templates.length > 0) {
          setTemplates(data.templates as InspirationTemplate[]);
        }
      } catch {
        /* fallback to built-in catalog already loaded */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleFavorite = (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setFavorites((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const handleDeleteCustom = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const res = await fetch(`/api/templates?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) return;
      setTemplates((prev) => prev.filter((item) => item.id !== id));
      if (previewTemplate?.id === id) setPreviewTemplate(null);
      if (remixTemplate?.id === id) setRemixTemplate(null);
    } catch {
      /* ignore */
    }
  };

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return templates.filter((item) => {
      if (activeFilter === "favorites" && !favorites.includes(item.id)) return false;
      if (
        activeFilter !== "all" &&
        activeFilter !== "favorites" &&
        item.category !== activeFilter
      ) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        item.title,
        item.titleEn,
        item.subtitle,
        item.subtitleEn,
        ...item.tags,
        ...item.tagsEn,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [templates, activeFilter, favorites, searchQuery]);

  const renderCard = (item: InspirationTemplate) => {
    const isFav = favorites.includes(item.id);
    const title = locale === "en" ? item.titleEn : item.title;
    return (
      <div
        key={item.id}
        role="button"
        tabIndex={0}
        onClick={() => setPreviewTemplate(item)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setPreviewTemplate(item);
          }
        }}
        className={styles.card}
      >
        <TemplatePoster template={item} locale={locale} />

        <div className={styles.cardTopBadges}>
          <span className={styles.badgeDark}>
            {item.previewVideoUrl && <Play size={10} fill="currentColor" />}
            {item.durationSec}s · {t("slotCountBadge", { count: item.slots.length })}
          </span>
          <div className="flex items-center gap-1">
            {item.custom && (
              <button
                type="button"
                aria-label={t("deleteCustom")}
                onClick={(e) => void handleDeleteCustom(item.id, e)}
                className={styles.favBtn}
              >
                <Trash2 size={13} />
              </button>
            )}
            <button
              type="button"
              aria-label={isFav ? t("unfavorite") : t("favorite")}
              onClick={(e) => toggleFavorite(item.id, e)}
              className={styles.favBtn}
            >
              <Heart
                size={13}
                className={isFav ? "fill-rose-500 text-rose-500" : ""}
              />
            </button>
          </div>
        </div>

        <div className={styles.cardScrim}>
          <h3 className={styles.cardTitle}>{title}</h3>
          <div className={styles.cardMeta}>
            <span className="truncate">
              {(locale === "en" ? item.tagsEn[0] : item.tags[0]) ?? ""}
            </span>
            <span>{item.defaultResolution.toUpperCase()}</span>
          </div>
        </div>
      </div>
    );
  };

  // Switch cleanly into the "做同款" Remix Studio view
  if (remixTemplate) {
    return (
      <div className={styles.page}>
        <div className={styles.container}>
          <TemplateRemixStudio
            key={remixTemplate.id}
            template={remixTemplate}
            onBack={() => setRemixTemplate(null)}
            onSwitchTemplate={() => setRemixTemplate(null)}
          />
        </div>
      </div>
    );
  }

  const showShelves = activeFilter === "all" && !searchQuery.trim();

  return (
    <div className={styles.page}>
      <div className={styles.container}>
        {/* Top Bar */}
        <div className={styles.topBar}>
          <div className={styles.titleGroup}>
            <div>
              <h1 className={styles.title}>{t("pageTitle")}</h1>
              <p className={styles.subtitle}>{t("pageSubtitle")}</p>
            </div>
            <Link href="/start" className={styles.startCreateBtn}>
              <Plus size={15} />
              {t("startCreating")}
            </Link>
          </div>

          <div className={styles.actions}>
            <div className={styles.searchWrap}>
              <Search size={15} className={styles.searchIcon} />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("searchPlaceholder")}
                className={styles.searchInput}
              />
            </div>

            <button
              type="button"
              onClick={() => setCustomModalOpen(true)}
              className={styles.createBtn}
            >
              <Upload size={14} />
              {t("importCustomTemplate")}
            </button>

            <Link href="/settings?tab=providers" className={styles.accountChip}>
              <img src="/randian-logo.png" width={18} height={18} alt="" />
              <span>{account?.name || t("signInRandian")}</span>
              {balance && <strong>{balance}</strong>}
            </Link>
          </div>
        </div>

        {/* Category Pills */}
        <div className={styles.pills} role="tablist" aria-label={t("categoryFilter")}>
          <button
            type="button"
            role="tab"
            aria-selected={activeFilter === "all"}
            onClick={() => setActiveFilter("all")}
            className={`${styles.pill} ${activeFilter === "all" ? styles.pillActive : ""}`}
          >
            {t("filterAll")} ({templates.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeFilter === "favorites"}
            onClick={() => setActiveFilter("favorites")}
            className={`${styles.pill} ${activeFilter === "favorites" ? styles.pillActive : ""}`}
          >
            <Heart size={12} />
            {t("filterFavorites")} ({favorites.length})
          </button>
          {INSPIRATION_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={activeFilter === cat.id}
              onClick={() => setActiveFilter(cat.id)}
              className={`${styles.pill} ${activeFilter === cat.id ? styles.pillActive : ""}`}
            >
              {cat.badge && <span>{cat.badge}</span>}
              {locale === "en" ? cat.titleEn : cat.title}
            </button>
          ))}
        </div>

        {/* Horizontal Category Shelves OR Filtered Grid */}
        {showShelves ? (
          <div className={styles.shelves}>
            {INSPIRATION_CATEGORIES.map((cat) => {
              const items = templates.filter((item) => item.category === cat.id);
              if (items.length === 0) return null;
              return (
                <section key={cat.id}>
                  <div className={styles.shelfHeader}>
                    <h2 className={styles.shelfTitle}>
                      {cat.badge && <span>{cat.badge}</span>}
                      <span>{locale === "en" ? cat.titleEn : cat.title}</span>
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveFilter(cat.id)}
                      className={styles.shelfMore}
                    >
                      {t("viewAll")}
                      <ChevronRight size={14} />
                    </button>
                  </div>
                  <div className={styles.shelfRail}>{items.map(renderCard)}</div>
                </section>
              );
            })}
          </div>
        ) : filteredTemplates.length > 0 ? (
          <div className={styles.grid}>{filteredTemplates.map(renderCard)}</div>
        ) : (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border py-16 text-center">
            <Sparkles size={28} className="mb-3 text-muted-foreground" />
            <p className="text-sm font-medium">{t("emptyResult")}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("emptyResultHint")}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-4"
              onClick={() => {
                setActiveFilter("all");
                setSearchQuery("");
              }}
            >
              {t("resetFilters")}
            </Button>
          </div>
        )}
      </div>

      {/* Template Preview Modal */}
      {previewTemplate && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label={locale === "en" ? previewTemplate.titleEn : previewTemplate.title}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreviewTemplate(null);
          }}
        >
          <div className={styles.previewDialog}>
            {/* Left: 9:16 Stage */}
            <div className={styles.previewStage}>
              <div className={styles.previewMediaFill}>
                <TemplatePoster
                  template={previewTemplate}
                  locale={locale}
                  playVideo={Boolean(previewTemplate.previewVideoUrl)}
                  controls={Boolean(previewTemplate.previewVideoUrl)}
                />
              </div>

              <div className={styles.previewStageOverlay}>
                <div className={styles.tagRow}>
                  {(locale === "en" ? previewTemplate.tagsEn : previewTemplate.tags).map((tag) => (
                    <span key={tag} className={styles.stageTag}>
                      {tag}
                    </span>
                  ))}
                </div>
                <div className={styles.stageBottom}>
                  <div>
                    <h2 className="text-lg font-bold leading-snug">
                      {locale === "en" ? previewTemplate.titleEn : previewTemplate.title}
                    </h2>
                    <span className="text-xs text-white/75">
                      {previewTemplate.durationSec}s · {previewTemplate.aspectRatio}
                    </span>
                  </div>
                  <div className={styles.slotMiniList}>
                    {previewTemplate.slots.map((slot) => (
                      <div
                        key={slot.key}
                        className={styles.slotMini}
                        title={locale === "en" ? slot.labelEn : slot.label}
                      >
                        {slot.defaultImageUrl ? (
                          <img src={slot.defaultImageUrl} alt={slot.label} />
                        ) : (
                          <span>
                            {(locale === "en" ? slot.labelEn : slot.label).slice(0, 3)}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Right: Structure, Slots & "做同款" CTA */}
            <div className={styles.previewDetail}>
              <div className={styles.previewDetailBody}>
                <div className="mb-4 flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold">
                      {locale === "en" ? previewTemplate.titleEn : previewTemplate.title}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {locale === "en" ? previewTemplate.subtitleEn : previewTemplate.subtitle}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewTemplate(null)}
                    aria-label={t("close")}
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X size={18} />
                  </button>
                </div>

                {/* Replaceable slots overview */}
                <div className="mb-4">
                  <div className="mb-2 text-xs font-semibold text-muted-foreground">
                    {t("previewSlotsTitle")}
                  </div>
                  <div className="space-y-1.5">
                    {previewTemplate.slots.map((slot, i) => (
                      <div
                        key={slot.key}
                        className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-muted-foreground">
                            0{i + 1}
                          </span>
                          <span className="font-medium">
                            {locale === "en" ? slot.labelEn : slot.label}
                          </span>
                        </div>
                        <Badge
                          variant={slot.required ? "default" : "secondary"}
                          className="text-[10px]"
                        >
                          {slot.required ? t("slotRequired") : t("slotOptional")}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Beat structure */}
                {previewTemplate.beatOutline.length > 0 && (
                  <div className="mb-4">
                    <div className="mb-2 text-xs font-semibold text-muted-foreground">
                      {t("previewBeatsTitle")}
                    </div>
                    <ol className="space-y-1.5 text-xs leading-relaxed text-foreground/90">
                      {previewTemplate.beatOutline.map((beat, idx) => (
                        <li
                          key={idx}
                          className="rounded-lg bg-muted/40 px-3 py-2"
                        >
                          {beat}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {previewTemplate.sourceAttribution && (
                  <p className="text-[11px] text-muted-foreground">
                    {t("sourceLabel")}: {previewTemplate.sourceAttribution}
                  </p>
                )}
              </div>

              {/* Bottom CTA bar (✨ 做同款 + ❤️) */}
              <div className={styles.previewDetailFoot}>
                <button
                  type="button"
                  onClick={() => {
                    const picked = previewTemplate;
                    setPreviewTemplate(null);
                    setRemixTemplate(picked);
                  }}
                  className={styles.ctaMint}
                >
                  <Sparkles size={16} />
                  {t("makeSameStyle")}
                </button>
                <button
                  type="button"
                  aria-label={
                    favorites.includes(previewTemplate.id) ? t("unfavorite") : t("favorite")
                  }
                  onClick={() => toggleFavorite(previewTemplate.id)}
                  className={styles.heartSquare}
                >
                  <Heart
                    size={18}
                    className={
                      favorites.includes(previewTemplate.id)
                        ? "fill-rose-500 text-rose-500"
                        : ""
                    }
                  />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Custom Template Creation / Import Modal */}
      <CustomTemplateModal
        open={customModalOpen}
        onClose={() => setCustomModalOpen(false)}
        onCreated={(created) => {
          setTemplates((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
        }}
      />
    </div>
  );
}
