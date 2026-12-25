import { NextRequest, NextResponse } from "next/server";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getDataDir } from "@/lib/paths";
import { apiError } from "@/lib/api-error";

const IMAGE_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/bmp",
]);
const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "webp", "gif", "bmp"]);

const VIDEO_MIME = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-m4v",
]);
const VIDEO_EXT = new Set(["mp4", "webm", "mov", "m4v"]);

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES = 80 * 1024 * 1024;

/**
 * Upload a reference image or reference video for custom inspiration templates.
 * Files are stored under `<dataDir>/uploads/templates/` and served via `/api/files/templates/<name>`.
 */
export async function POST(req: NextRequest) {
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return apiError(req, "无效的表单数据", "Invalid form data", 400);
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return apiError(req, "请选择要上传的文件", "Please choose a file to upload", 400);
  }

  const rawName = file.name.replace(/[/\\]/g, "");
  const ext = rawName.split(".").pop()?.toLowerCase() || "";
  const isImage = IMAGE_MIME.has(file.type) && IMAGE_EXT.has(ext);
  const isVideo = VIDEO_MIME.has(file.type) && VIDEO_EXT.has(ext);

  if (!isImage && !isVideo) {
    return apiError(
      req,
      "仅支持常见图片（JPG/PNG/WebP）或短视频（MP4/WebM/MOV）",
      "Only common images (JPG/PNG/WebP) or short videos (MP4/WebM/MOV) are supported",
      400,
    );
  }

  const maxBytes = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  if (file.size > maxBytes) {
    return apiError(
      req,
      isVideo ? "参考视频不能超过 80MB" : "参考图片不能超过 20MB",
      isVideo ? "Reference video exceeds 80MB" : "Reference image exceeds 20MB",
      400,
    );
  }

  const uploadDir = join(getDataDir(), "uploads", "templates");
  await mkdir(uploadDir, { recursive: true });

  const fileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const buffer = Buffer.from(await file.arrayBuffer());
  await writeFile(join(uploadDir, fileName), buffer);

  return NextResponse.json({
    path: `/api/files/templates/${fileName}`,
    kind: isVideo ? "video" : "image",
  });
}
