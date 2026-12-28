import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { projects, scripts, assets } from "@/lib/db/schema";

// A project's stored stage can predate the delivered takes. Resolve progress
// on read, including for old desktop databases, without rewriting their data.
export function projectsWithProgress(id?: string) {
  const db = getDb();
  const rows = db.select({
    project: projects,
    activeScriptId: scripts.id,
    savedShots: sql<number>`count(distinct ${assets.shotId})`,
    totalShots: sql<number>`coalesce(json_array_length(${scripts.shots}), 0)`,
    lastAsset: sql<number | null>`max(${assets.createdAt})`,
  }).from(projects)
    .leftJoin(scripts, eq(scripts.id, sql`(
      select s.id from scripts s where s.project_id = ${projects.id}
      order by s.selected desc, s.created_at desc, s.id desc limit 1
    )`))
    .leftJoin(assets, and(
      eq(assets.projectId, projects.id), eq(assets.scriptId, scripts.id),
      eq(assets.selected, true), eq(assets.status, "done"),
      sql`length(trim(${assets.filePath})) > 0`,
      sql`${assets.shotId} in (select json_extract(value, '$.shotId') from json_each(${scripts.shots}))`,
    ))
    .where(id === undefined ? undefined : eq(projects.id, id))
    .groupBy(projects.id)
    .orderBy(desc(sql`max(coalesce(${projects.updatedAt}, 0), coalesce(max(${assets.createdAt}), 0))`))
    .all();

  return rows.map(({ project, activeScriptId, savedShots, totalShots, lastAsset }) => ({
    ...project,
    activeScriptId, savedShots, totalShots,
    status: savedShots > 0 && (project.status === "draft" || project.status === "scripting")
      ? "assets" as const : project.status,
    updatedAt: lastAsset && lastAsset * 1000 > (project.updatedAt?.getTime() ?? 0)
      ? new Date(lastAsset * 1000) : project.updatedAt,
  }));
}
