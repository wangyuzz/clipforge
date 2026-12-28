"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { usePathname } from "next/navigation";

interface RecentProject {
  id: string;
  name: string;
  productName: string | null;
  productImages?: string[] | null;
  status: string;
  savedShots: number;
  totalShots: number;
  updatedAt: string | null;
}

// navigate to the appropriate step based on project status
export const stepFor = (status: string) =>
  status === "done"
    ? "export"
    : status === "composing" || status === "video"
      ? "video"
      : status === "assets"
        ? "assets"
        : "script";

// map project status to the short stage-label i18n key shown on recent-project cards
export const stageKeyFor = (status: string) =>
  status === "done"
    ? "pjStageDone"
    : status === "video" || status === "composing"
      ? "pjStageVideo"
      : status === "assets"
        ? "pjStageAssets"
        : "pjStageScript";

export function useProjectList() {
  const pathname = usePathname();
  const [inProgress, setInProgress] = useState(0);
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [recentStatus, setRecentStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  // fetch recent projects to give returning users a "continue" entry point (replaces the old homepage project list so they are not left stranded)
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/project");
        if (!res.ok) throw new Error("Project list unavailable");
        const data = await res.json();
        const list: RecentProject[] = Array.isArray(data) ? data : [];
        // sort by updatedAt desc so "recent" truly reflects last-edited order (null/invalid timestamps sink to the end)
        const ts = (p: RecentProject) => {
          if (!p.updatedAt) return 0;
          const time = new Date(p.updatedAt).getTime();
          return Number.isFinite(time) ? time : 0;
        };
        if (!cancelled) {
          setInProgress(
            list.filter((project) =>
              ["scripting", "assets", "composing", "video"].includes(
                project.status,
              ),
            ).length,
          );
          setRecent([...list].sort((a, b) => ts(b) - ts(a)).slice(0, 4));
          setRecentStatus("ready");
        }
      } catch {
        if (!cancelled) setRecentStatus("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pathname, revision]);

  const refreshProjects = useCallback(() => setRevision((n) => n + 1), []);
  return {
    recent,
    recentStatus,
    inProgress,
    refreshProjects,
  };
}
export const ProjectListContext = createContext<ReturnType<
  typeof useProjectList
> | null>(null);
export function useRecentProjects() {
  const value = useContext(ProjectListContext);
  if (!value) throw new Error("Missing project list provider");
  return value;
}
