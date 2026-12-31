"use client";

/* eslint-disable @next/next/no-img-element */
import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Flame,
  Heart,
  Play,
  Clock3,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { MobileStudio } from "@/app/start/use-mobile-studio";
import { MobileLibrary } from "./mobile-library";
import { MobilePreview } from "./mobile-preview";
import { TemplatePoster } from "@/components/templates/template-poster";
import { CustomTemplateModal } from "@/components/templates/custom-template-modal";
import {
  BUILTIN_INSPIRATION_TEMPLATES,
  INSPIRATION_CATEGORIES,
  type InspirationCategoryId,
  type InspirationTemplate,
} from "@/lib/inspiration-templates";
import { useLocale, useT } from "@/lib/i18n";
import styles from "@/app/templates/templates-plaza.module.css";

const FAVORITES_KEY = "clipforge_inspiration_favorites_v1";

const categories = {
  hot: ["热门", "Trending"],
  remix: ["创意反转", "Remix"],
  drama: ["剧情短片", "Drama"],
  commerce: ["商品展示", "Products"],
  womenswear: ["女装", "Womenswear"],
  menswear: ["男装", "Menswear"],
  beauty: ["美妆护肤", "Beauty"],
  store_visit: ["探店", "Store visits"],
  crossborder: ["跨境电商", "Cross-border"],
} satisfies Record<InspirationCategoryId, string[]>;

// Lead with flagship templates bundled with real 720p vertical sample videos.
const featured = [
  "drama-alien-science", "drama-table-reversal", "hot-trunk-haul", "hot-warehouse-direct",
  "hot-color-palette", "remix-super-absorbent", "remix-tsunami-coming",
  "commerce-elevator-pose", "store-hotpot-tour", "crossborder-foundation-ugc",
  "womenswear-road-high-angle", "hot-wardrobe-carry", "beauty-skincare-ugc",
  "store-sichuan-bistro", "menswear-subway-look", "remix-louvre-down-jacket",
];
const order = new Map(BUILTIN_INSPIRATION_TEMPLATES.map((item) => {
  const index = featured.indexOf(item.id);
  return [item.id, index < 0 ? featured.length : index];
}));

type GalleryTab = "templates" | "favorites" | "recent" | "trends";

interface TemplatesPlazaProps {
  mobile: MobileStudio | null;
  openAccess: () => void;
  onRemix: (template: InspirationTemplate) => void;
  hasRecent?: boolean;
  recentProjects: React.ReactNode;
  trends: React.ReactNode;
}

export function TemplatesPlaza({ mobile, openAccess, onRemix, recentProjects, trends, hasRecent }: TemplatesPlazaProps) {
  const t = useT("templates");
  const start = useT("start");
  const locale = useLocale();
  const [tab, setTab] = useState<GalleryTab | null>(null);
  const currentTab = tab === "trends" && !trends ? "templates" : tab ?? (!mobile && hasRecent ? "recent" : "templates");
  const showGallery = currentTab === "templates" || currentTab === "favorites";
  const [deleteError, setDeleteError] = useState(false);
  const [templates, setTemplates] = useState<InspirationTemplate[]>([
    ...BUILTIN_INSPIRATION_TEMPLATES,
  ]);
  const [activeFilter, setActiveFilter] = useState<"all" | InspirationCategoryId>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [expandedGallery, setExpandedGallery] = useState(false);

  const filterBar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = filterBar.current;
    const active = bar?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!bar || !active || bar.scrollWidth <= bar.clientWidth) return;
    const delta = active.getBoundingClientRect().left - bar.getBoundingClientRect().left;
    bar.scrollLeft += delta - (bar.clientWidth - active.offsetWidth) / 2;
  }, [activeFilter, mobile?.section, showGallery, locale]);

  // Modal & Remix navigation states
  const [previewTemplate, setPreviewTemplate] = useState<InspirationTemplate | null>(null);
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
            setFavorites([...new Set(parsed.filter((id): id is string => typeof id === "string"))]);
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

  const toggleFavorite = (id: string) => {
    const next = favorites.includes(id) ? favorites.filter((x) => x !== id) : [...favorites, id];
    setFavorites(next);
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
    } catch {
      // Favorites remain usable in memory if storage is blocked.
    }
  };

  const handleDeleteCustom = async (id: string, title: string) => {
    if (!window.confirm(t("deleteConfirm", { title }))) return;
    setDeleteError(false);
    try {
      const res = await fetch(`/api/templates?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error();
      setTemplates((prev) => prev.filter((item) => item.id !== id));
      if (favorites.includes(id)) toggleFavorite(id);
    } catch {
      setDeleteError(true);
    }
  };

  const resetFilters = () => {
    setTab("templates");
    setActiveFilter("all");
    setSearchQuery("");
  };
  const emptyFavorites = !templates.some((item) => favorites.includes(item.id));
  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matches = templates.filter((item) => {
      if (currentTab === "favorites" && !favorites.includes(item.id)) return false;
      if (activeFilter !== "all" && item.category !== activeFilter) return false;
      if (!q) return true;
      const category = INSPIRATION_CATEGORIES.find((cat) => cat.id === item.category);
      const haystack = [
        category?.title,
        category?.titleEn,
        ...categories[item.category],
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
    if (activeFilter === "all" && !q) {
      matches.sort((a, b) => (order.get(a.id) ?? -1) - (order.get(b.id) ?? -1));
    }
    return matches;
  }, [templates, activeFilter, currentTab, favorites, searchQuery]);

  const renderCard = (item: InspirationTemplate) => {
    const isFav = favorites.includes(item.id);
    const title = locale === "en" ? item.titleEn : item.title;
    return (
      <article key={item.id} className={styles.card}>
        <TemplatePoster template={item} locale={locale} />
        <button className={styles.previewButton} onClick={() => mobile ? mobile.go("discover", "preview", item.id) : setPreviewTemplate(item)} aria-label={title}>
          <span className={styles.cardTitle}>{title}</span>
          <span className={styles.cardMeta}>
            {item.previewVideoUrl ? <Play size={12} fill="currentColor" /> : <Clock3 size={12} />}
            {item.durationSec}s
            <span>·</span>
            <span className="truncate">{(locale === "en" ? item.tagsEn : item.tags)[0] || item.aspectRatio}</span>
          </span>
        </button>
        <div className={styles.cardActions}>
          {item.custom && (
            <button aria-label={t("deleteCustom")} onClick={() => void handleDeleteCustom(item.id, title)}>
              <Trash2 size={15} />
            </button>
          )}
          <button aria-label={isFav ? t("unfavorite") : t("favorite")}
            aria-pressed={isFav} onClick={() => toggleFavorite(item.id)}>
            <Heart size={16} fill={isFav ? "currentColor" : "none"} />
          </button>
        </div>
      </article>
    );
  };

  const noFavorites = currentTab === "favorites" && emptyFavorites;
  const selected = mobile?.id && templates.find((template) => template.id === mobile.id);
  const gallery = (!mobile || mobile.section === "discover") && (
    <section id="templates" className={styles.gallery} aria-label={t("pageTitle")}>
      <div className={styles.topBar}>
        <div className={styles.tabs}>
          <button aria-pressed={currentTab === "templates"} onClick={resetFilters}>{t("pageTitle")}</button>
          <button aria-pressed={currentTab === "favorites"} onClick={() => {
            resetFilters();
            setTab("favorites");
          }}>{t("filterFavorites")}</button>
          {!mobile && <button aria-pressed={currentTab === "recent"} onClick={() => setTab("recent")}>{start("recentLabel")}</button>}
          {trends && <button aria-pressed={currentTab === "trends"} onClick={() => setTab("trends")}>{start("trendsLabel")}</button>}
        </div>
        {showGallery && (
          <div className={styles.actions}>
            <label className={styles.search}>
              <Search size={16} />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label={t("searchPlaceholder")}
                placeholder={t("searchPlaceholder")}
              />
            </label>
            <button onClick={() => setCustomModalOpen(true)} className={styles.importButton}>
              <Upload size={15} />{t("importCustomTemplate")}
            </button>
          </div>
        )}
      </div>

      {currentTab === "recent" && recentProjects}
      {currentTab === "trends" && trends}
      {showGallery && (
        <>
          <div ref={filterBar} className={styles.filters} role="group" aria-label={t("categoryFilter")}>
            <button aria-pressed={activeFilter === "all"} onClick={() => setActiveFilter("all")}>
              {t("filterAll")}
            </button>
            {INSPIRATION_CATEGORIES.map((cat) => (
              <button key={cat.id} aria-pressed={activeFilter === cat.id} onClick={() => setActiveFilter(cat.id)}>
                {cat.id === "hot" && <Flame size={15} fill="currentColor" />}
                {categories[cat.id][locale === "zh" ? 0 : 1]}
              </button>
            ))}
          </div>
          {deleteError && <p role="alert" className="mb-3 text-sm text-destructive">{t("deleteFailed")}</p>}
          {filteredTemplates.length ? (
            <>
              <div className={styles.grid}>
                {(expandedGallery || searchQuery.trim() || activeFilter !== "all" || currentTab === "favorites"
                  ? filteredTemplates
                  : filteredTemplates.slice(0, 10)
                ).map(renderCard)}
              </div>
              {!searchQuery.trim() && activeFilter === "all" && currentTab !== "favorites" && filteredTemplates.length > 10 && (
                <div className="mt-6 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setExpandedGallery((v) => !v)}
                    className={styles.expandButton}
                  >
                    {expandedGallery
                      ? (locale === "zh" ? "收起部分模板" : "Show fewer templates")
                      : (locale === "zh"
                          ? `展开全部模板（还有 ${filteredTemplates.length - 10} 条）`
                          : `Show all templates (+${filteredTemplates.length - 10})`)}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-col items-center py-16 text-center">
              {noFavorites ? <Heart size={26} /> : <Search size={26} />}
              <p className="mt-3 text-sm font-medium">{t(noFavorites ? "emptyFavorites" : "emptyResult")}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t(noFavorites ? "emptyFavoritesHint" : "emptyResultHint")}</p>
              <Button variant="outline" size="sm" className="mt-4" onClick={resetFilters}>
                {noFavorites ? t("pageTitle") : t("resetFilters")}
              </Button>
            </div>
          )}
        </>
      )}

    </section>
  );

  return (
    <>
      {mobile ? (
        <MobileLibrary
          mobile={mobile}
          openAccess={openAccess}
          templates={templates}
          recentProjects={recentProjects}
          browse={(filter) => {
            setTab(filter === "favorites" ? "favorites" : "templates");
            setActiveFilter(filter && filter !== "favorites" ? filter : "all");
            setSearchQuery("");
            mobile.go("discover");
          }}
        >
          {gallery}
        </MobileLibrary>
      ) : gallery}
      {mobile && selected && (
        <MobilePreview key={mobile.layer + selected.id} mobile={mobile} template={selected}
          favorite={favorites.includes(selected.id)} onFavorite={() => toggleFavorite(selected.id)} />
      )}
      {previewTemplate && (
        <Dialog open onOpenChange={(open) => { if (!open) setPreviewTemplate(null); }}>
          <DialogContent showCloseButton={false} className={`${styles.previewDialog} gap-0 p-0 sm:max-w-[900px]`}>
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

              {!previewTemplate.previewVideoUrl && <div className={styles.previewStageOverlay}>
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
              </div>}
            </div>

            {/* Right: Structure, Slots & "做同款" CTA */}
            <div className={styles.previewDetail}>
              <div className={styles.previewDetailBody}>
                <div className="mb-4 flex items-start justify-between gap-2">
                  <div>
                    <DialogTitle className="text-lg font-bold">
                      {locale === "en" ? previewTemplate.titleEn : previewTemplate.title}
                    </DialogTitle>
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
                    onRemix(picked);
                  }}
                  className={styles.remixButton}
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
          </DialogContent>
        </Dialog>
      )}

      {/* Custom Template Creation / Import Modal */}
      <CustomTemplateModal
        open={customModalOpen}
        onClose={() => setCustomModalOpen(false)}
        onCreated={(created) => {
          resetFilters();
          setTemplates((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
        }}
      />
    </>
  );
}
