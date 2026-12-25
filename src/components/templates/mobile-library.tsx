"use client";

import Link from "next/link";
import Image from "next/image";
import {
  Box, ChevronLeft, ChevronRight, Clapperboard, Film, FolderClosed, Flame, Play, Settings2, Sparkles,
  Heart, House, Layers, Lightbulb, Moon, Plus, Scan, Search, Settings, Sun, UserRound,
} from "lucide-react";
import { TaskCenter } from "@/components/task-center";
import { LanguageToggle } from "@/components/language-toggle";
import { useLocale, useT } from "@/lib/i18n";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { formatQuotaYuan } from "@/lib/randian";
import {
  INSPIRATION_CATEGORIES,
  type InspirationCategoryId,
  type InspirationTemplate,
} from "@/lib/inspiration-templates";
import type { MobileStudio } from "@/app/start/use-mobile-studio";
import { TemplatePoster } from "./template-poster";
import styles from "./mobile-library.module.css";

const sections = [
  ["home", House, "mobileHome"],
  ["discover", Lightbulb, "mobileDiscover"],
  ["works", FolderClosed, "mobileWorks"],
  ["me", UserRound, "mobileMe"],
] as const;

const shelfOrder: InspirationCategoryId[] = [
  "hot", "remix", "drama", "commerce", "womenswear", "store_visit", "crossborder", "beauty", "menswear",
];

interface LibraryProps {
  mobile: MobileStudio;
  openAccess: () => void;
  templates: InspirationTemplate[];
  recentProjects: React.ReactNode;
  browse: (filter?: InspirationCategoryId | "favorites") => void;
  children: React.ReactNode;
}

export function MobileLibrary({ mobile, openAccess, templates, recentProjects, browse, children }: LibraryProps) {
  const t = useT("templates");
  const common = useT("common");
  const locale = useLocale();
  const { section, go, back } = mobile;
  const account = useSettingsStore((state) => state.account);
  const isHome = section === "home";
  const start = useT("start");
  const video = useSettingsStore(state => state.defaultVideoModel);
  const token = account?.tokens.find(item => item.id === account.selected);
  const balance = formatQuotaYuan(account?.quota);

  return (
    <div className={styles.library}>
      <header className={styles.top}>
        {isHome ? (
          <>
            <div className={styles.wordmark}>
              <Image src="/randian-logo.png" width={31} height={31} alt="" priority />randianClip
            </div>
            <button aria-label={t("search")} className={styles.search} onClick={() => {
              browse();
              requestAnimationFrame(() => document.querySelector<HTMLInputElement>("#templates input[type=search]")?.focus());
            }}><Search size={20} /></button>
            <button className={styles.login} onClick={openAccess}>
              {account ? <><UserRound size={15} /> <span>{balance || account.name}</span></> : t("signInRandian")}
            </button>
          </>
        ) : (
          <>
            <button aria-label={common("back")} onClick={back}><ChevronLeft /></button>
            <h1>{t(sections.find(([key]) => key === section)?.[2] ?? "mobileHome")}</h1>
            <TaskCenter collapsed />
          </>
        )}
      </header>

      {isHome && (
        <>
        <section className={styles.launch}>
          <button className={styles.art} aria-label={t("playSample")} onClick={() => go("home", "preview", "remix-tsunami-coming")}>
            <Image src="/templates/covers/hot-color-palette-preview.jpg" width={100} height={136} alt="" />
            <Image src="/templates/covers/remix-tsunami-coming.jpg" width={100} height={136} alt="" />
            <span><Play size={15} fill="currentColor" /></span>
          </button>
          <h1>{start("mobileHeadline")}</h1>
          {token ? (
            <p className={styles.currentModel}>{token.name} · {video || start("noModels")}</p>
          ) : <p>{start("mobileIntro")}</p>}
          <div className={styles.launchButtons}>
            <button className={styles.create} onClick={() => go("create")}><Sparkles size={15} />{t("startCreating")}</button>
            <button onClick={openAccess}><Settings2 size={15} />{start("selectModels")}</button>
          </div>
        </section>
        <div className={styles.shelves}>
          {shelfOrder.map((category) => {
            const cat = INSPIRATION_CATEGORIES.find((item) => item.id === category);
            const items = templates.filter((item) => item.category === category);
            if (!cat || !items.length) return null;
            const title = locale === "en" ? cat.titleEn : cat.title;
            return (
              <section key={cat.id} aria-label={title}>
                <h2>
                  <button className={styles.heading} onClick={() => browse(category)}>
                    {cat.badge && <Flame size={18} color="var(--studio-accent)" fill="var(--studio-accent)" />}
                    {title}
                    <span className={styles.more}>{t("viewAll")}<ChevronRight size={14} /></span>
                  </button>
                </h2>
                <div className={styles.rail}>
                  {items.map((item) => {
                    const name = locale === "en" ? item.titleEn : item.title;
                    return (
                      <article key={item.id}>
                        <button aria-label={name} onClick={() => go("home", "preview", item.id)}>
                          <TemplatePoster template={item} locale={locale} />
                          {item.previewVideoUrl && <span className={styles.sample}><Play size={10} fill="currentColor" /></span>}
                          <span className={styles.caption}>{name}</span>
                        </button>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
        </>
      )}
      {section === "discover" && children}
      {section === "works" && <div className={styles.works}>{recentProjects}</div>}
      {section === "me" && <Profile openAccess={openAccess} favorites={() => browse("favorites")} />}

      <nav className={styles.dock} aria-label={common("navMenu")}>
        {sections.map(([key, Icon, label]) => {
          const active = section === key;
          return (
            <button key={key} aria-current={active ? "page" : undefined}
              onClick={() => {
                if (active) window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
                else if (key === "discover") browse();
                else go(key);
              }}>
              <Icon size={21} strokeWidth={active ? 2.2 : 1.7} />{t(label)}
            </button>
          );
        })}
      </nav>
    </div>
  );
}

function Profile({ favorites, openAccess }: { favorites: () => void; openAccess: () => void }) {
  const t = useT("templates");
  const common = useT("common");
  const { account, theme, setTheme, uiMode, setUiMode } = useSettingsStore();
  const start = useT("start");
  const pro = uiMode === "pro";
  const dark = theme === "dark";
  return (
    <div className={styles.profile}>
      <button className={styles.profileAccount} onClick={openAccess}>
        <Image src="/randian-logo.png" width={34} height={34} alt="" />
        {account?.name || t("signInRandian")} {formatQuotaYuan(account?.quota)}
        <ChevronRight />
      </button>
      <button onClick={openAccess}><Settings2 />{start("modelDefaults")}<ChevronRight /></button>
      <button onClick={favorites}><Heart />{t("filterFavorites")}<ChevronRight /></button>
      <Link href="/project/clone"><Film />{common("navClone")}<ChevronRight /></Link>
      <Link href="/products"><Box />{common("navProducts")}<ChevronRight /></Link>
      <Link href="/presenters"><UserRound />{common("navPresenters")}<ChevronRight /></Link>
      {pro && <>
        <Link href="/project/new"><Plus />{common("navNew")}<ChevronRight /></Link>
        <Link href="/media-lab"><Scan />{common("navMediaLab")}<ChevronRight /></Link>
        <Link href="/batch"><Layers />{common("navBatch")}<ChevronRight /></Link>
      </>}
      <button onClick={() => setUiMode(pro ? "simple" : "pro")}>
        <Clapperboard />{common(pro ? "switchToBasic" : "switchToDirector")}
      </button>
      <Link href="/settings"><Settings />{common("settings")}<ChevronRight /></Link>
      <button onClick={() => setTheme(dark ? "light" : "dark")}>
        {dark ? <Sun /> : <Moon />}{common(dark ? "themeLight" : "themeDark")}
      </button>
      <LanguageToggle />
    </div>
  );
}
