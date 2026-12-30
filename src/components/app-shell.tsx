"use client";

import { useEffect, useState } from "react";
import { ProjectListContext, useProjectList, stepFor, stageKeyFor } from "./recent-projects";
import Link from "next/link";
import {
  Sun,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Trash2,
  FolderPlus,
  Folder,
  FolderOpen,
  FolderInput,
  ChevronRight,
  ChevronDown,
  Pencil,
  Check,
  X,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { LanguageToggle } from "@/components/language-toggle";
import { TaskCenter } from "@/components/task-center";
import { SidebarUpdatePill } from "@/components/desktop-updater";
import { useLocale, useT } from "@/lib/i18n";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { useDraftStore } from "@/lib/stores/draft-store";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/* eslint-disable @next/next/no-img-element -- the logo is a small local svg; next/image adds nothing here */

interface NavItem {
  key: string;
  href: string;
  icon: string;
  /** Director-mode-only entrance: hidden in beginner mode so creation stays a single path (工作台) */
  proOnly?: boolean;
}

// Sidebar navigation model: two labeled sections + settings pinned at the bottom.
// `href` doubles as the active-state match target (longest matching prefix wins).
const NAV_SECTIONS: { labelKey: string; items: NavItem[] }[] = [
  {
    labelKey: "navSectionCreate",
    items: [
      { key: "navHome", href: "/start", icon: "spark" },
      { key: "navNew", href: "/project/new", icon: "plus", proOnly: true },
      { key: "navMediaLab", href: "/media-lab", icon: "scan", proOnly: true },
      { key: "navBatch", href: "/batch", icon: "layers", proOnly: true },
    ],
  },
  {
    labelKey: "navSectionLibrary",
    items: [
      { key: "navProjects", href: "/projects", icon: "folder" },
      { key: "navProducts", href: "/products", icon: "box" },
      { key: "navPresenters", href: "/presenters", icon: "user" },
    ],
  },
];

// localStorage key for the collapsed-sidebar preference
const NAV_COLLAPSED_KEY = "clipforge_nav_collapsed";

// Minimal inline icon set (16px stroke icons) so the sidebar has zero icon-lib deps
function NavIcon({ name }: { name: string }) {
  const paths: Record<string, React.ReactNode> = {
    home: <path d="M3 10.5 12 3l9 7.5M5 9.5V21h14V9.5" />,
    plus: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v8M8 12h8" />
      </>
    ),
    spark: (
      <path d="m12 3 1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7L12 3ZM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" />
    ),
    film: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M8 4v16M16 4v16M3 9h5m8 0h5M3 15h5m8 0h5"/></>,
    scan: <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 12h8" />,
    layers: <path d="m12 3 9 5-9 5-9-5 9-5ZM3 13l9 5 9-5" />,
    folder: <path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z" />,
    box: <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 0v9m8-4.5L12 12 4 7.5" />,
    user: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
      </>
    ),
    gear: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </>
    ),
    chevron: <path d="m15 6-6 6 6 6" />,
  };
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      {paths[name]}
    </svg>
  );
}

/**
 * Global application shell: a persistent desktop sidebar (md+) plus a slim
 * mobile top bar. Mounted once in the root layout so every page shares ONE
 * logo, ONE language toggle and ONE set of module entrances.
 *
 * The sidebar carries two global switches:
 * - UI mode 小白/导演 — beginner mode keeps pages on the happy path, director
 *   mode reveals the pro tooling (director panel, per-shot camera etc.);
 * - collapse — icon-only rail, persisted per device.
 */
function RecentProjects({
  recent,
  totalProjects,
  folders,
  folderAssignments,
  refreshProjects,
  createFolder,
  renameFolder,
  deleteFolder,
  assignProjectFolder,
}: Pick<
  ReturnType<typeof useProjectList>,
  | "recent"
  | "totalProjects"
  | "folders"
  | "folderAssignments"
  | "refreshProjects"
  | "createFolder"
  | "renameFolder"
  | "deleteFolder"
  | "assignProjectFolder"
>) {
  const pathname = usePathname();
  const router = useRouter();
  const t = useT("start");
  const locale = useLocale();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({});
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  if (!recent.length && !folders.length) return null;

  const toggleFolder = (folderId: string) => {
    setOpenFolders((prev) => ({ ...prev, [folderId]: !(prev[folderId] ?? true) }));
  };

  const submitCreateFolder = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      setCreatingFolder(false);
      return;
    }
    const created = await createFolder(trimmed);
    if (created?.folder?.id) {
      setOpenFolders((prev) => ({ ...prev, [created.folder.id]: true }));
    }
    setNewFolderName("");
    setCreatingFolder(false);
  };

  const submitRenameFolder = async (folderId: string) => {
    const trimmed = renameDraft.trim();
    if (trimmed) await renameFolder(folderId, trimmed);
    setRenamingFolderId(null);
    setRenameDraft("");
  };

  const handleDelete = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    try {
      const res = await fetch(`/api/project/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (res.ok) {
        setConfirmId(null);
        useDraftStore.getState().clearProjectRemixRefs(id);
        refreshProjects();
        if (pathname.startsWith(`/project/${id}/`)) {
          router.push("/");
        }
      }
    } finally {
      setDeletingId(null);
    }
  };

  const projectsByFolder = new Map<string, typeof recent>();
  const ungrouped: typeof recent = [];
  const validFolderIds = new Set(folders.map((f) => f.id));
  for (const project of recent) {
    const fid = folderAssignments[project.id];
    if (fid && validFolderIds.has(fid)) {
      const bucket = projectsByFolder.get(fid) ?? [];
      bucket.push(project);
      projectsByFolder.set(fid, bucket);
    } else {
      ungrouped.push(project);
    }
  }

  const renderProjectRow = (project: (typeof recent)[number]) => {
    const confirming = confirmId === project.id;
    const deleting = deletingId === project.id;
    const currentFolderId = folderAssignments[project.id] ?? null;
    return (
      <div
        key={project.id}
        className="rc-history-row group"
        onMouseLeave={() => {
          if (confirming && !deleting) setConfirmId(null);
        }}
      >
        <Link
          aria-current={pathname.startsWith(`/project/${project.id}/`) ? "page" : undefined}
          href={`/project/${project.id}/${stepFor(project.status, project.sourceType, project.totalShots)}`}
        >
          <span>{project.name || project.productName || t("untitledProject")}</span>
          <small
            className={`inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums ${
              project.status === "generating"
                ? "font-medium text-[var(--studio-accent)]"
                : project.status === "failed"
                  ? "text-destructive/80"
                  : "text-muted-foreground"
            }`}
          >
            {project.status === "generating" && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--studio-accent)] animate-pulse" />
            )}
            {t(stageKeyFor(project.status))}
            {project.status === "assets" && project.savedShots > 0 ? ` ${project.savedShots}/${project.totalShots}` : ""}
          </small>
        </Link>
        {!confirming && folders.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              title={locale === "zh" ? "移动到文件夹" : "Move to folder"}
              aria-label={locale === "zh" ? "移动到文件夹" : "Move to folder"}
              className="rc-history-del rc-history-move"
            >
              <FolderInput size={12} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {folders.map((f) => (
                <DropdownMenuItem
                  key={f.id}
                  onClick={() => void assignProjectFolder(project.id, f.id)}
                >
                  {currentFolderId === f.id ? "✓ " : ""}{f.name}
                </DropdownMenuItem>
              ))}
              {currentFolderId && (
                <DropdownMenuItem onClick={() => void assignProjectFolder(project.id, null)}>
                  {locale === "zh" ? "移出文件夹" : "Remove from folder"}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {confirming ? (
          <button
            type="button"
            disabled={deleting}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void handleDelete(project.id);
            }}
            className="rc-history-confirm"
            aria-label={locale === "zh" ? "确认删除项目" : "Confirm delete project"}
          >
            {deleting ? "…" : locale === "zh" ? "删除" : "Del"}
          </button>
        ) : (
          <button
            type="button"
            disabled={Boolean(deletingId)}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setConfirmId(project.id);
            }}
            title={locale === "zh" ? "删除项目" : "Delete project"}
            aria-label={locale === "zh" ? "删除项目" : "Delete project"}
            className="rc-history-del"
          >
            <Trash2 size={12} />
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="rc-history">
      <div className="rc-history-head cf-shell-section">
        <span>
          {t("recentLabel")}
          {totalProjects > 0 ? ` (${totalProjects})` : ""}
        </span>
        <div className="rc-history-head-actions">
          <button
            type="button"
            className="rc-history-icon-btn"
            title={locale === "zh" ? "新建文件夹" : "New folder"}
            aria-label={locale === "zh" ? "新建文件夹" : "New folder"}
            onClick={() => {
              setCreatingFolder((v) => !v);
              setNewFolderName("");
            }}
          >
            <FolderPlus size={13} />
          </button>
        </div>
      </div>

      {creatingFolder && (
        <form
          className="mb-1.5 flex items-center gap-1 px-1"
          onSubmit={(e) => {
            e.preventDefault();
            void submitCreateFolder();
          }}
        >
          <input
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setCreatingFolder(false);
                setNewFolderName("");
              }
            }}
            placeholder={locale === "zh" ? "文件夹名…" : "Folder name…"}
            maxLength={32}
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary"
          />
          <button type="submit" className="rc-history-icon-btn" aria-label={locale === "zh" ? "确定" : "Create"}>
            <Check size={12} />
          </button>
          <button
            type="button"
            className="rc-history-icon-btn"
            aria-label={locale === "zh" ? "取消" : "Cancel"}
            onClick={() => {
              setCreatingFolder(false);
              setNewFolderName("");
            }}
          >
            <X size={12} />
          </button>
        </form>
      )}

      <div className="rc-history-scroll">
        {folders.map((folder) => {
          const items = projectsByFolder.get(folder.id) ?? [];
          const expanded = openFolders[folder.id] ?? true;
          const renaming = renamingFolderId === folder.id;
          return (
            <div key={folder.id} className="mb-0.5">
              {renaming ? (
                <form
                  className="flex items-center gap-1 px-1 py-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitRenameFolder(folder.id);
                  }}
                >
                  <input
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setRenamingFolderId(null);
                    }}
                    maxLength={32}
                    className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5 text-xs outline-none focus:border-primary"
                  />
                  <button type="submit" className="rc-history-icon-btn"><Check size={12} /></button>
                  <button type="button" className="rc-history-icon-btn" onClick={() => setRenamingFolderId(null)}><X size={12} /></button>
                </form>
              ) : (
                <div className="rc-folder-row group">
                  <button
                    type="button"
                    className="rc-folder-toggle"
                    onClick={() => toggleFolder(folder.id)}
                  >
                    {expanded ? <ChevronDown size={12} className="shrink-0 text-muted-foreground" /> : <ChevronRight size={12} className="shrink-0 text-muted-foreground" />}
                    {expanded ? <FolderOpen size={13} className="shrink-0 text-primary/80" /> : <Folder size={13} className="shrink-0 text-primary/80" />}
                    <span className="font-medium">{folder.name}</span>
                    <small className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{items.length}</small>
                  </button>
                  <button
                    type="button"
                    className="rc-history-del rc-history-move"
                    title={locale === "zh" ? "重命名文件夹" : "Rename folder"}
                    onClick={() => {
                      setRenamingFolderId(folder.id);
                      setRenameDraft(folder.name);
                    }}
                  >
                    <Pencil size={11} />
                  </button>
                  <button
                    type="button"
                    className="rc-history-del"
                    title={locale === "zh" ? "删除文件夹（不删项目）" : "Delete folder (keeps projects)"}
                    onClick={() => void deleteFolder(folder.id)}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              )}
              {expanded && (
                <div className="rc-folder-children">
                  {items.length > 0 ? (
                    items.map(renderProjectRow)
                  ) : (
                    <div className="px-2 py-1 text-[11px] text-muted-foreground/70">
                      {locale === "zh" ? "空文件夹，悬停项目可移入" : "Empty folder"}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {ungrouped.map(renderProjectRow)}

        {totalProjects > recent.length && (
          <Link
            href="/projects"
            className="mt-1 block px-2.5 py-1.5 text-center text-[11px] text-muted-foreground hover:text-foreground"
          >
            {locale === "zh" ? `查看全部 ${totalProjects} 个项目 →` : `View all ${totalProjects} projects →`}
          </Link>
        )}
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const projects = useProjectList();
  const t = useT("common");
  const pathname = usePathname();
  const router = useRouter();
  const uiMode = useSettingsStore((s) => s.uiMode);
  const setUiMode = useSettingsStore((s) => s.setUiMode);

  // collapsed preference (loaded post-mount so SSR markup stays stable)
  const [collapsed, setCollapsed] = useState(false);
  const light = useSettingsStore(store => store.theme === "light");
  const setTheme = useSettingsStore(store => store.setTheme);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", !light);
  }, [light]);
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      try {
        if (localStorage.getItem(NAV_COLLAPSED_KEY) === "1") setCollapsed(true);
      } catch { /* storage unavailable → stay expanded */ }
    });
    return () => { cancelled = true; };
  }, []);
  const themeButton = (
    <button type="button" className="cf-theme-button" aria-label={t(light ? "themeDark" : "themeLight")} title={t(light ? "themeDark" : "themeLight")}
      onClick={() => setTheme(light ? "dark" : "light")}>
      {light ? <Moon size={15}/> : <Sun size={15}/>}
    </button>
  );
  const toggleCollapsed = () => {
    setCollapsed((v) => {
      const next = !v;
      try { localStorage.setItem(NAV_COLLAPSED_KEY, next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  // beginner mode keeps ONE creation entrance (工作台); pro-only entrances stay in director mode
  const sections = NAV_SECTIONS.map((s) => ({
    ...s,
    items: s.items.filter((i) => uiMode === "pro" || !i.proOnly),
  })).filter((s) => s.items.length > 0);
  const visibleItems = sections.flatMap((s) => s.items);

  const active = visibleItems.reduce<string | null>((best, item) => {
    if (!pathname) return best;
    const matched =
      item.href === "/start"
        ? pathname === "/" || pathname === "/start" || pathname === "/templates"
        : pathname.startsWith(item.href);
    if (!matched) return best;
    return best && best.length >= item.href.length ? best : item.href;
  }, null);
  const settingsActive = pathname?.startsWith("/settings") ?? false;

  const resetStartHome = () => {
    useDraftStore.getState().setActiveRemixTemplateId(null);
    if (pathname === "/" || pathname === "/start") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const navLink = (item: NavItem) => (
    <Link
      key={item.key}
      href={item.href}
      onClick={item.href === "/start" ? resetStartHome : undefined}
      title={collapsed ? t(item.key) : undefined}
      aria-label={t(item.key)}
      aria-current={active === item.href ? "page" : undefined}
      data-collapsed={collapsed}
      className="cf-shell-nav"
    >
      <NavIcon name={item.icon} />
      {!collapsed && t(item.key)}
    </Link>
  );

  return (
    <div className="flex min-h-screen bg-sidebar">
      {/* Desktop sidebar */}
      <aside className={`sticky top-0 cf-shell-side hidden h-dvh shrink-0 flex-col border-r-0 transition-[width] md:flex ${collapsed ? "w-16" : "w-60"}`}>
        <div className="rc-brand-row" data-collapsed={collapsed}>
          <Link href="/" onClick={resetStartHome} aria-label="片小二" className="cf-shell-brand">
            <img src="/randian-logo.png" alt="" width={30} height={30} />
            {!collapsed && <span>片小二</span>}
          </Link>
          <button type="button" onClick={toggleCollapsed}
            aria-label={t(collapsed ? "navExpand" : "navCollapse")}
            title={t(collapsed ? "navExpand" : "navCollapse")}>
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        </div>
        <nav className={`flex flex-1 flex-col overflow-hidden pb-3 ${collapsed ? "px-2" : "px-3"}`}>
          <div className="shrink-0">
            {sections.map((section) => (
              <div key={section.labelKey} className="space-y-0.5">
                {!collapsed && section.labelKey !== "navSectionCreate" && (
                  <div className="cf-shell-section">
                    {t(section.labelKey)}
                  </div>
                )}
                {section.items.map(navLink)}
              </div>
            ))}
          </div>
          {!collapsed && (
            <RecentProjects
              recent={projects.recent}
              totalProjects={projects.totalProjects}
              folders={projects.folders}
              folderAssignments={projects.folderAssignments}
              refreshProjects={projects.refreshProjects}
              createFolder={projects.createFolder}
              renameFolder={projects.renameFolder}
              deleteFolder={projects.deleteFolder}
              assignProjectFolder={projects.assignProjectFolder}
            />
          )}
        </nav>
        <div className={`space-y-1.5 border-t border-sidebar-border py-3 ${collapsed ? "px-2" : "px-3"}`}>
          {/* UI mode: beginner ⇄ director (hidden when collapsed — expand to switch) */}
          {!collapsed && (
            <div className="mb-1.5 flex rounded-xl bg-foreground/[0.045] p-1 dark:bg-white/[0.05]" title={t("uiModeTip")}>
              {(["simple", "pro"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={uiMode === m}
                  onClick={() => setUiMode(m)}
                  className={`flex-1 rounded-lg py-1.5 text-xs transition-[color,background-color,box-shadow] duration-150 ${
                    uiMode === m
                      ? "bg-card font-semibold text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {t(m === "simple" ? "uiModeSimple" : "uiModePro")}
                </button>
              ))}
            </div>
          )}
          {/* task center: cross-project running/attention feed (the "global" word would make eslint parse this comment as a globals directive) */}
          <div className={collapsed ? "flex justify-center" : ""}>
            <TaskCenter collapsed={collapsed} />
          </div>
          <SidebarUpdatePill collapsed={collapsed} />
          <Link
            href="/settings"
            title={collapsed ? t("settings") : undefined}
            className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${collapsed ? "justify-center px-0" : ""} ${
              settingsActive
                ? "bg-sidebar-accent font-medium text-foreground"
                : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            }`}
          >
            <NavIcon name="gear" />
            {!collapsed && t("settings")}
          </Link>
          <div className={`flex items-center ${collapsed ? "justify-center" : "justify-between px-1.5"}`}>
            {!collapsed && <LanguageToggle />}
            {themeButton}

          </div>
        </div>
      </aside>

      {/* Content column; mobile gets a slim top bar with a menu */}
      <div className="flex min-w-0 flex-1 flex-col">
        {pathname !== "/" && pathname !== "/start" && <header className="sticky top-0 z-50 flex h-12 items-center justify-between border-b border-border/50 bg-sidebar px-4 md:hidden">
          <Link href="/" onClick={resetStartHome} aria-label="片小二" className="flex items-center gap-2">
            <img src="/randian-logo.png" alt="" width={24} height={24} className="rounded-[7px]" />
            <span className="hidden text-base font-semibold tracking-tight min-[370px]:inline">片小二</span>
          </Link>
          <div className="flex items-center gap-1">
            <TaskCenter collapsed />
            {themeButton}
            <LanguageToggle />
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label={t("navMenu")}
                className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <line x1="4" y1="7" x2="20" y2="7" />
                  <line x1="4" y1="12" x2="20" y2="12" />
                  <line x1="4" y1="17" x2="20" y2="17" />
                </svg>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {/* Base UI menu items don't take asChild — navigate via router */}
                {visibleItems.map((item) => (
                  <DropdownMenuItem
                    key={item.key}
                    onClick={() => {
                      if (item.href === "/start") resetStartHome();
                      router.push(item.href);
                    }}
                  >
                    {t(item.key)}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem onClick={() => setUiMode(uiMode === "simple" ? "pro" : "simple")}>
                  {t(uiMode === "simple" ? "switchToDirector" : "switchToBasic")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => router.push("/settings")}>
                  {t("settings")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>}
        <div className="min-w-0 flex-1 bg-background md:my-2 md:mr-2 md:overflow-x-clip md:rounded-2xl md:border md:border-border/70 md:shadow-[0_1px_3px_rgba(0,0,0,0.04)]"><ProjectListContext.Provider value={projects}>{children}</ProjectListContext.Provider></div>
      </div>
    </div>
  );
}
