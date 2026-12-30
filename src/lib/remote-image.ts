import { existsSync, statSync } from "fs";
import { readFile } from "fs/promises";
import { join, sep } from "path";
import { getDataDir } from "@/lib/paths";

/**
 * Resolve a local `/api/files/{relative-path}` reference to a safe absolute path inside the uploads directory.
 *
 * Security note: `m[1]` comes from the request body and is attacker-controlled. A value containing `../` could
 * let join escape the uploads directory, reading arbitrary files (which toRemoteUsableImage would then base64-encode
 * and leak to a remote provider configured by the attacker).
 * join already normalises `..`; we then verify the result still lives inside uploads — any escape returns null (rejected).
 *
 * Pure function, easy to unit-test (no disk access). Returns a safe absolute path, or null (non-/api/files path or path traversal).
 */
export function resolveUploadFilePath(ref: string): string | null {
  const m = ref.match(/\/api\/files\/(.+)/);
  if (!m) return null;
  const uploadsRoot = join(getDataDir(), "uploads");
  const filePath = join(uploadsRoot, m[1]);
  if (filePath !== uploadsRoot && !filePath.startsWith(uploadsRoot + sep)) return null; // path traversal detected, reject
  return filePath;
}

/**
 * Resolve a bundled read-only media path (`/templates/...` or `/examples/...`) to an absolute
 * file under `public/` so reference videos/images can be uploaded to Randian OSS.
 * Strictly whitelists the two subdirectories and rejects any path traversal.
 */
export function resolveBundledPublicMediaPath(ref: string): string | null {
  const trimmed = ref.trim().split(/[?#]/)[0];
  const m = trimmed.match(/^\/(templates|examples)\/(.+)$/);
  if (!m) return null;
  const allowedRoot = join(process.cwd(), "public", m[1]);
  const filePath = join(allowedRoot, m[2]);
  if (filePath !== allowedRoot && !filePath.startsWith(allowedRoot + sep)) return null;
  if (!existsSync(filePath)) return null;
  try {
    return statSync(filePath).isFile() ? filePath : null;
  } catch {
    return null;
  }
}

/** Resolve either a user-uploaded `/api/files/...` file or a bundled `/templates/...` / `/examples/...` asset. */
export function resolveLocalMediaPath(ref: string): string | null {
  return resolveUploadFilePath(ref) ?? resolveBundledPublicMediaPath(ref);
}

/**
 * Convert a local `/api/files`, `/templates`, or `/examples` path to a base64 data URI (remote providers cannot access localhost and require a data URI or public URL).
 * http(s) URLs and data URIs are passed through unchanged; non-local paths or path-traversal attempts return ref as-is (no disk read).
 */
export async function toRemoteUsableImage(ref: string | undefined): Promise<string | undefined> {
  if (!ref) return undefined;
  if (ref.startsWith("http") || ref.startsWith("data:")) return ref;
  const filePath = resolveLocalMediaPath(ref);
  if (!filePath) return ref; // not a whitelisted local path or path traversal — skip disk read, return as-is
  try {
    const buf = await readFile(filePath);
    const ext = filePath.split(".").pop()?.toLowerCase() || "png";
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
    return `data:${mime};base64,${buf.toString("base64")}`;
  } catch {
    return ref;
  }
}
