"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { usePathname } from "next/navigation";

export interface RecentProject {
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

export interface ProjectFolderItem {
  id: string;
  name: string;
  createdAt: string;
}

// navigate to the appropriate step based on project status, source type & whether a script exists
export const stepFor = (status: string, sourceType?: string | null, totalShots?: number | null) => {
  const isDirectClone = sourceType === "clone" && !(typeof totalShots === "number" && totalShots > 0);
  if (status === "done" || isDirectClone) return "export";
  if (status === "generating") return "assets";
  if (status === "composing" || status === "video") return "video";
  if (status === "assets") return "assets";
  return "script";
};

// map project status to the short stage-label i18n key shown on recent-project cards
export const stageKeyFor = (status: string) =>
  status === "done"
    ? "pjStageDone"
    : status === "generating"
      ? "pjStageGenerating"
      : status === "failed"
        ? "pjStageFailed"
        : status === "video" || status === "composing"
          ? "pjStageVideo"
          : status === "assets"
            ? "pjStageAssets"
            : "pjStageScript";

export function useProjectList() {
  const pathname = usePathname();
  const [inProgress, setInProgress] = useState(0);
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [totalProjects, setTotalProjects] = useState(0);
  const [recentStatus, setRecentStatus] = useState<"loading" | "ready" | "error">("loading");
  const [folders, setFolders] = useState<ProjectFolderItem[]>([]);
  const [folderAssignments, setFolderAssignments] = useState<Record<string, string>>({});
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [projRes, folderRes] = await Promise.all([
          fetch("/api/project"),
          fetch("/api/project-folders").catch(() => null),
        ]);
        if (!projRes.ok) throw new Error("Project list unavailable");
        const data = await projRes.json();
        const list: RecentProject[] = Array.isArray(data) ? data : [];
        const ts = (p: RecentProject) => {
          if (!p.updatedAt) return 0;
          const time = new Date(p.updatedAt).getTime();
          return Number.isFinite(time) ? time : 0;
        };
        const sorted = [...list].sort((a, b) => ts(b) - ts(a));
        if (!cancelled) {
          setTotalProjects(sorted.length);
          setInProgress(
            sorted.filter((project) =>
              ["scripting", "assets", "composing", "video", "generating"].includes(project.status),
            ).length,
          );
          setRecent(sorted.slice(0, 30));
          setRecentStatus("ready");
        }
        if (folderRes?.ok) {
          const fdata = await folderRes.json().catch(() => null);
          if (!cancelled && fdata && Array.isArray(fdata.folders)) {
            setFolders(fdata.folders as ProjectFolderItem[]);
            setFolderAssignments(
              fdata.assignments && typeof fdata.assignments === "object"
                ? (fdata.assignments as Record<string, string>)
                : {},
            );
          }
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

  const mutateFolders = useCallback(async (payload: Record<string, unknown>) => {
    const res = await fetch("/api/project-folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && Array.isArray(data.folders)) {
      setFolders(data.folders as ProjectFolderItem[]);
      setFolderAssignments(
        data.assignments && typeof data.assignments === "object"
          ? (data.assignments as Record<string, string>)
          : {},
      );
    }
    return data;
  }, []);

  const createFolder = useCallback(
    (name: string) => mutateFolders({ action: "create", name }),
    [mutateFolders],
  );
  const renameFolder = useCallback(
    (folderId: string, name: string) => mutateFolders({ action: "rename", folderId, name }),
    [mutateFolders],
  );
  const deleteFolder = useCallback(
    (folderId: string) => mutateFolders({ action: "delete", folderId }),
    [mutateFolders],
  );
  const assignProjectFolder = useCallback(
    (projectId: string, folderId: string | null) =>
      mutateFolders({ action: "assign", projectId, folderId }),
    [mutateFolders],
  );

  return {
    recent,
    totalProjects,
    recentStatus,
    inProgress,
    folders,
    folderAssignments,
    refreshProjects,
    createFolder,
    renameFolder,
    deleteFolder,
    assignProjectFolder,
  };
}

export const ProjectListContext = createContext<ReturnType<typeof useProjectList> | null>(null);

export function useRecentProjects() {
  const value = useContext(ProjectListContext);
  if (!value) throw new Error("Missing project list provider");
  return value;
}
