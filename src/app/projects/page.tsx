"use client";

import { stepFor, useRecentProjects } from "@/components/recent-projects";
import { useDraftStore } from "@/lib/stores/draft-store";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { LuPlus, LuFolderOpen, LuLoader, LuTrash2, LuDownload, LuImage, LuPlay } from "react-icons/lu";
import { useT, useLocale } from "@/lib/i18n";
import { formatRelativeTime } from "@/lib/relative-time";

interface ProjectRow {
  id: string;
  name: string;
  productName: string | null;
  productImages?: string[] | null;
  sourceType?: string | null;
  status: string;
  savedShots: number;
  totalShots: number;
  updatedAt: string | null;
}

interface WorkRow {
  id: string;
  projectId: string;
  projectName: string | null;
  productName: string | null;
  label: string | null;
  duration: number | null;
  createdAt: string | null;
  url: string;
  thumbnailUrl: string | null;
}

// project status → common.status* i18n key
function statusKeyFor(status: string): string {
  switch (status) {
    case "done": return "statusDone";
    case "composing": return "statusComposing";
    case "video": return "statusVideo";
    case "assets": return "statusAssets";
    case "scripting": return "statusScripting";
    default: return "statusDraft";
  }
}

/**
 * Project library with two views:
 * - Projects: every project, searchable, resuming at the right step — now with a poster
 *   (latest render's first frame, falling back to the product photo) and a delete entrance.
 * - Works: the cross-project feed of finished videos, newest first, found by their pictures
 *   instead of by opening N export pages one by one.
 */
export default function ProjectsPage() {
  const t = useT("projectsPage");
  const tc = useT("common");
  const locale = useLocale();
  const [rows, setRows] = useState<ProjectRow[]>([]);
  const [works, setWorks] = useState<WorkRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"projects" | "works">("projects");
  const [selectedFolder, setSelectedFolder] = useState<string>("all");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const {
    folders,
    folderAssignments,
    refreshProjects,
    createFolder,
    deleteFolder,
    assignProjectFolder,
  } = useRecentProjects();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [projRes, workRes] = await Promise.all([
          fetch("/api/project"),
          fetch("/api/works").catch(() => null),
        ]);
        if (!projRes.ok) throw new Error(String(projRes.status));
        const data = await projRes.json();
        const list: ProjectRow[] = Array.isArray(data) ? data : [];
        const ts = (p: ProjectRow) => {
          if (!p.updatedAt) return 0;
          const time = new Date(p.updatedAt).getTime();
          return Number.isFinite(time) ? time : 0;
        };
        if (!cancelled) setRows([...list].sort((a, b) => ts(b) - ts(a)));
        if (workRes?.ok) {
          const w = await workRes.json().catch(() => ({}));
          if (!cancelled && Array.isArray(w?.works)) setWorks(w.works as WorkRow[]);
        }
      } catch {
        if (!cancelled) setLoadError(t("loadError"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetch once; t is stable per locale
  }, []);

  // works are newest-first → first occurrence per project = its latest poster
  const posterByProject = useMemo(() => {
    const m = new Map<string, string>();
    for (const w of works) {
      if (w.thumbnailUrl && !m.has(w.projectId)) m.set(w.projectId, w.thumbnailUrl);
    }
    return m;
  }, [works]);

  const validFolderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((p) => {
      const assigned = folderAssignments[p.id];
      const validAssigned = assigned && validFolderIds.has(assigned) ? assigned : null;
      if (selectedFolder === "ungrouped" && validAssigned !== null) return false;
      if (selectedFolder !== "all" && selectedFolder !== "ungrouped" && validAssigned !== selectedFolder) {
        return false;
      }
      if (!q) return true;
      return (p.name || "").toLowerCase().includes(q) || (p.productName || "").toLowerCase().includes(q);
    });
  }, [rows, query, selectedFolder, folderAssignments, validFolderIds]);

  const handleCreateFolder = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      setCreatingFolder(false);
      return;
    }
    const created = await createFolder(trimmed);
    if (created?.folder?.id) setSelectedFolder(created.folder.id);
    setNewFolderName("");
    setCreatingFolder(false);
  };

  // delete = destructive: text-level confirm first; the row disappears only after the API succeeds
  const handleDelete = async (p: ProjectRow) => {
    if (!window.confirm(t("deleteConfirm", { name: p.name || p.productName || t("untitled") }))) return;
    try {
      const res = await fetch(`/api/project/${p.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(String(res.status));
      useDraftStore.getState().clearProjectRemixRefs(p.id);
      refreshProjects();
      setRows((prev) => prev.filter((r) => r.id !== p.id));
      setWorks((prev) => prev.filter((w) => w.projectId !== p.id));
    } catch {
      window.alert(t("deleteFailed"));
    }
  };

  return (
    <div className="min-h-screen grid-bg">
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
        {/* Page header: title + primary action, same pattern as the other library pages */}
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">{t("pageTitle")}</h1>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{t("pageSubtitle")}</p>
          </div>
          <Link href="/project/new">
            <Button size="sm" className="brand-gradient min-h-10 rounded-xl px-4 text-sm font-medium text-white">
              <LuPlus className="h-4 w-4" />
              <span className="ml-1.5">{t("newProject")}</span>
            </Button>
          </Link>
        </div>

        {/* projects / works view switch */}
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <div className="flex rounded-full border border-border/60 bg-secondary/70 p-1">
            {(["projects", "works"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                  view === v ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t(v === "projects" ? "tabProjects" : "tabWorks")}
                {v === "works" && works.length > 0 && <span className="ml-1 opacity-70">({works.length})</span>}
              </button>
            ))}
          </div>
          {view === "projects" && rows.length > 0 && (
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("searchPlaceholder")}
              className="max-w-sm text-sm"
            />
          )}
        </div>

        {/* Project folder filter bar */}
        {view === "projects" && (
          <div className="mb-5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedFolder("all")}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                selectedFolder === "all"
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border/60 text-muted-foreground hover:text-foreground"
              }`}
            >
              {locale === "zh" ? `全部项目 (${rows.length})` : `All (${rows.length})`}
            </button>
            {folders.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedFolder("ungrouped")}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  selectedFolder === "ungrouped"
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border/60 text-muted-foreground hover:text-foreground"
                }`}
              >
                {locale === "zh" ? "未分类" : "Ungrouped"}
              </button>
            )}
            {folders.map((folder) => {
              const count = rows.filter((r) => folderAssignments[r.id] === folder.id).length;
              const active = selectedFolder === folder.id;
              return (
                <div
                  key={folder.id}
                  className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "border-primary bg-primary/15 text-primary"
                      : "border-border/60 text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <button type="button" onClick={() => setSelectedFolder(folder.id)} className="inline-flex items-center gap-1.5">
                    <LuFolderOpen className="h-3.5 w-3.5" />
                    <span>{folder.name}</span>
                    <span className="opacity-70">({count})</span>
                  </button>
                  {active && (
                    <button
                      type="button"
                      title={locale === "zh" ? "删除文件夹（不删项目）" : "Delete folder (keeps projects)"}
                      onClick={() => {
                        void deleteFolder(folder.id);
                        setSelectedFolder("all");
                      }}
                      className="ml-1 rounded-full p-0.5 hover:bg-destructive/15 hover:text-destructive"
                    >
                      <LuTrash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}
            {creatingFolder ? (
              <form
                className="inline-flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleCreateFolder();
                }}
              >
                <Input
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder={locale === "zh" ? "输入文件夹名称…" : "Folder name…"}
                  maxLength={32}
                  className="h-7 w-36 text-xs"
                />
                <Button type="submit" size="sm" className="h-7 px-2.5 text-xs">
                  {locale === "zh" ? "确定" : "Add"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setCreatingFolder(false);
                    setNewFolderName("");
                  }}
                >
                  {locale === "zh" ? "取消" : "Cancel"}
                </Button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setCreatingFolder(true)}
                className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
              >
                <LuPlus className="h-3.5 w-3.5" />
                <span>{locale === "zh" ? "新建文件夹" : "New folder"}</span>
              </button>
            )}
          </div>
        )}

        {loading ? (
          <div className="flex items-center gap-2 py-16 justify-center text-sm text-muted-foreground">
            <LuLoader className="h-4 w-4 animate-spin" />
            {tc("loading")}
          </div>
        ) : loadError ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {loadError}
          </div>
        ) : view === "works" ? (
          works.length === 0 ? (
            <Card className="rounded-2xl bg-card py-0 border-border/80 shadow-sm">
              <CardContent className="flex flex-col items-center gap-3 py-14 text-center">
                <LuImage className="h-8 w-8 text-muted-foreground/60" />
                <div>
                  <p className="font-medium">{t("worksEmpty")}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{t("worksEmptyDesc")}</p>
                </div>
                <Link href="/start"><Button size="sm" className="mt-2">{t("goStart")}</Button></Link>
              </CardContent>
            </Card>
          ) : (
            <>
              <p className="mb-3 text-xs text-muted-foreground">{t("worksCount", { n: works.length })}</p>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 sm:gap-6">
                {works.map((w) => {
                  const rel = formatRelativeTime(w.createdAt, locale);
                  return (
                    <Card key={w.id} className="group h-full overflow-hidden rounded-2xl bg-card py-0 border-border/70 shadow-sm transition-[translate,box-shadow] duration-200 motion-safe:hover:-translate-y-1 hover:shadow-lg">
                      <CardContent className="p-0">
                        <Link href={`/project/${w.projectId}/export?compositionId=${encodeURIComponent(w.id)}`} className="block">
                          <div className="relative aspect-[3/4] overflow-hidden bg-secondary">
                            {w.thumbnailUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element -- local file server, next/image adds nothing
                              <img src={w.thumbnailUrl} alt="" loading="lazy" className="h-full w-full object-cover motion-safe:transition-transform duration-500 ease-out motion-safe:group-hover:scale-105" />
                            ) : (
                              <div className="absolute inset-0 flex items-center justify-center">
                                <LuPlay className="h-7 w-7 text-muted-foreground/50" />
                              </div>
                            )}
                            {w.label && (
                              <span className="absolute left-3 top-3 max-w-[85%] truncate rounded-full bg-black/60 px-2.5 py-1 text-xs text-white backdrop-blur-md">
                                {w.label}
                              </span>
                            )}
                          </div>
                        </Link>
                        <div className="flex items-center justify-between gap-2 p-3 sm:p-4">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold">{w.productName || w.projectName || t("untitled")}</p>
                            <p className="mt-1 truncate text-xs text-muted-foreground">{rel}</p>
                          </div>
                          <a
                            href={`${w.url}?download=1`}
                            title={t("download")}
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                          >
                            <LuDownload className="h-3.5 w-3.5" />
                          </a>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            </>
          )
        ) : rows.length === 0 ? (
          <Card className="rounded-2xl bg-card py-0 border-border/80 shadow-sm">
            <CardContent className="flex flex-col items-center gap-3 py-14 text-center">
              <LuFolderOpen className="h-8 w-8 text-muted-foreground/60" />
              <div>
                <p className="font-medium">{t("empty")}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t("emptyDesc")}</p>
              </div>
              <div className="mt-2 flex gap-2">
                <Link href="/start"><Button size="sm">{t("goStart")}</Button></Link>
                <Link href="/project/new"><Button size="sm" variant="outline">{t("goNew")}</Button></Link>
              </div>
            </CardContent>
          </Card>
        ) : filtered.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{t("noMatch")}</p>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((p) => {
              const rel = formatRelativeTime(p.updatedAt, locale);
              const poster = posterByProject.get(p.id) ?? (p.productImages?.[0] || null);
              return (
                <Card key={p.id} className="group h-full overflow-hidden rounded-2xl bg-card py-0 border-border/70 shadow-sm transition-[translate,box-shadow] duration-200 motion-safe:hover:-translate-y-1 hover:shadow-lg">
                  <CardContent className="p-0">
                    <Link href={`/project/${p.id}/${stepFor(p.status, p.sourceType, p.totalShots)}`} className="block">
                      {/* poster: latest render's first frame, falling back to the product photo */}
                      <div className="relative aspect-video overflow-hidden bg-secondary">
                        {poster ? (
                          // eslint-disable-next-line @next/next/no-img-element -- local file server, next/image adds nothing
                          <img src={poster} alt="" loading="lazy" className="h-full w-full object-cover motion-safe:transition-transform duration-500 ease-out motion-safe:group-hover:scale-105" />
                        ) : (
                          <div className="absolute inset-0 flex items-center justify-center">
                            <LuImage className="h-7 w-7 text-muted-foreground/40" />
                          </div>
                        )}
                        <Badge
                          variant={p.status === "done" ? "default" : "secondary"}
                          className="absolute left-3 top-3 rounded-full text-xs"
                        >
                          {p.status === "generating"
                            ? (locale === "zh" ? "生成中" : "Generating")
                            : p.status === "failed"
                              ? (locale === "zh" ? "生成失败" : "Failed")
                              : tc(statusKeyFor(p.status))}
                        </Badge>
                      </div>
                      <div className="p-4 pb-3">
                        <p className="min-w-0 truncate text-base font-semibold">
                          {p.name || p.productName || t("untitled")}
                        </p>
                        <p className="mt-1.5 truncate text-xs text-muted-foreground">
                          {p.productName || ""}
                          {p.productName && rel ? " · " : ""}
                          {rel || ""}
                        </p>
                      </div>
                    </Link>
                    <div className="mx-4 flex flex-wrap items-center gap-2 border-t border-border/60 py-3 text-xs">
                      {p.totalShots > 0 && <Link className="rounded-full bg-secondary/70 px-3 py-2 font-medium transition-colors hover:bg-accent" href={`/project/${p.id}/assets`}>
                        {locale === "zh" ? "素材" : "Media"} {p.savedShots}/{p.totalShots}
                      </Link>}
                      {p.sourceType === "clone" && p.totalShots === 0 ? (
                        <Link className="rounded-full bg-secondary/70 px-3 py-2 font-medium transition-colors hover:bg-accent" href={`/project/${p.id}/export`}>
                          {p.status === "generating"
                            ? (locale === "zh" ? "查看进度" : "View progress")
                            : (locale === "zh" ? "查看成片" : "View video")}
                        </Link>
                      ) : (p.status === "done" || p.status === "video" || p.status === "composing" || (p.totalShots > 0 && p.savedShots === p.totalShots)) && (
                        <Link className="rounded-full bg-secondary/70 px-3 py-2 font-medium transition-colors hover:bg-accent" href={`/project/${p.id}/video`}>{locale === "zh" ? "合成设置" : "Render settings"}</Link>
                      )}
                      <div className="flex-1" />
                      {folders.length > 0 && (
                        <select
                          value={folderAssignments[p.id] && validFolderIds.has(folderAssignments[p.id]) ? folderAssignments[p.id] : ""}
                          onChange={(e) => void assignProjectFolder(p.id, e.target.value || null)}
                          aria-label={locale === "zh" ? "所属文件夹" : "Folder"}
                          className="h-8 max-w-[110px] truncate rounded-full border border-border/70 bg-card px-2 text-xs text-muted-foreground hover:border-foreground/30"
                        >
                          <option value="">{locale === "zh" ? "未分类" : "No folder"}</option>
                          {folders.map((f) => (
                            <option key={f.id} value={f.id}>{f.name}</option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDelete(p)}
                        title={t("deleteProject")}
                        className="flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                      >
                        <LuTrash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
