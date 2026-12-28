import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { settings } from "@/lib/db/schema";
import { apiError } from "@/lib/api-error";

export const PROJECT_FOLDERS_KEY = "project_folders_v1";

export interface ProjectFolder {
  id: string;
  name: string;
  createdAt: string;
}

export interface ProjectFoldersState {
  folders: ProjectFolder[];
  /** projectId -> folderId */
  assignments: Record<string, string>;
}

function normalizeState(raw: unknown): ProjectFoldersState {
  if (!raw || typeof raw !== "object") return { folders: [], assignments: {} };
  const obj = raw as { folders?: unknown; assignments?: unknown };
  const folders: ProjectFolder[] = [];
  const validIds = new Set<string>();
  if (Array.isArray(obj.folders)) {
    for (const item of obj.folders) {
      if (!item || typeof item !== "object") continue;
      const f = item as { id?: unknown; name?: unknown; createdAt?: unknown };
      const id = typeof f.id === "string" ? f.id.trim() : "";
      const name = typeof f.name === "string" ? f.name.trim() : "";
      if (!id || !name || validIds.has(id)) continue;
      validIds.add(id);
      folders.push({
        id,
        name: name.slice(0, 32),
        createdAt: typeof f.createdAt === "string" ? f.createdAt : new Date().toISOString(),
      });
    }
  }
  const assignments: Record<string, string> = {};
  if (obj.assignments && typeof obj.assignments === "object" && !Array.isArray(obj.assignments)) {
    for (const [projectId, folderId] of Object.entries(obj.assignments as Record<string, unknown>)) {
      if (typeof projectId === "string" && typeof folderId === "string" && validIds.has(folderId)) {
        assignments[projectId] = folderId;
      }
    }
  }
  return { folders, assignments };
}

function readState(): ProjectFoldersState {
  const db = getDb();
  const rows = db.select().from(settings).where(eq(settings.key, PROJECT_FOLDERS_KEY)).all();
  return normalizeState(rows[0]?.value);
}

function writeState(next: ProjectFoldersState): void {
  const db = getDb();
  db.insert(settings)
    .values({ key: PROJECT_FOLDERS_KEY, value: next, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: next, updatedAt: new Date() },
    })
    .run();
}

export async function GET() {
  try {
    return NextResponse.json(readState());
  } catch (error) {
    console.error("读取项目文件夹失败:", error);
    return NextResponse.json({ folders: [], assignments: {} });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body.action !== "string") {
      return apiError(req, "无效的操作类型", "Invalid folder action", 400);
    }
    const state = readState();
    switch (body.action) {
      case "create": {
        const name = typeof body.name === "string" ? body.name.trim().slice(0, 32) : "";
        if (!name) return apiError(req, "请输入文件夹名称", "Folder name is required", 400);
        const folder: ProjectFolder = {
          id: `fld_${crypto.randomUUID().slice(0, 12)}`,
          name,
          createdAt: new Date().toISOString(),
        };
        const next: ProjectFoldersState = {
          folders: [...state.folders, folder],
          assignments: { ...state.assignments },
        };
        writeState(next);
        return NextResponse.json({ ...next, folder }, { status: 201 });
      }
      case "rename": {
        const folderId = typeof body.folderId === "string" ? body.folderId.trim() : "";
        const name = typeof body.name === "string" ? body.name.trim().slice(0, 32) : "";
        if (!folderId || !name) return apiError(req, "参数不完整", "Missing folderId or name", 400);
        if (!state.folders.some((f) => f.id === folderId)) {
          return apiError(req, "文件夹不存在", "Folder not found", 404);
        }
        const next: ProjectFoldersState = {
          folders: state.folders.map((f) => (f.id === folderId ? { ...f, name } : f)),
          assignments: { ...state.assignments },
        };
        writeState(next);
        return NextResponse.json(next);
      }
      case "delete": {
        const folderId = typeof body.folderId === "string" ? body.folderId.trim() : "";
        if (!folderId) return apiError(req, "缺少 folderId", "Missing folderId", 400);
        const nextAssignments: Record<string, string> = {};
        for (const [pid, fid] of Object.entries(state.assignments)) {
          if (fid !== folderId) nextAssignments[pid] = fid;
        }
        const next: ProjectFoldersState = {
          folders: state.folders.filter((f) => f.id !== folderId),
          assignments: nextAssignments,
        };
        writeState(next);
        return NextResponse.json(next);
      }
      case "assign": {
        const projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
        const folderId = typeof body.folderId === "string" && body.folderId.trim() ? body.folderId.trim() : null;
        if (!projectId) return apiError(req, "缺少 projectId", "Missing projectId", 400);
        if (folderId && !state.folders.some((f) => f.id === folderId)) {
          return apiError(req, "目标文件夹不存在", "Target folder not found", 404);
        }
        const nextAssignments = { ...state.assignments };
        if (folderId) nextAssignments[projectId] = folderId;
        else delete nextAssignments[projectId];
        const next: ProjectFoldersState = {
          folders: state.folders,
          assignments: nextAssignments,
        };
        writeState(next);
        return NextResponse.json(next);
      }
      default:
        return apiError(req, "不支持的操作", "Unsupported action", 400);
    }
  } catch (error) {
    console.error("更新项目文件夹失败:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "更新项目文件夹失败" },
      { status: 500 },
    );
  }
}
