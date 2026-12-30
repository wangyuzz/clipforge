import type { NextConfig } from "next";
import { delimiter, join } from "node:path";

// Electron injects explicit paths. Let next dev/start on Windows also find
// the installed media tools when the machine has no system FFmpeg.
if (process.platform === "win32") {
  const modules = join(process.cwd(), "node_modules");
  const paths = new Set(process.env.PATH?.split(delimiter));
  paths.add(join(modules, "ffmpeg-static"));
  paths.add(join(modules, "@ffprobe-installer", `win32-${process.arch}`));
  process.env.PATH = [...paths].join(delimiter);
}

const nextConfig: NextConfig = {
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // Corner badges overlap the phone navigation and preview actions.
  devIndicators: false,
  // standalone output: next build additionally emits .next/standalone (minimal server.js + nft-traced dependency subset),
  // used by the Electron main process to fork-start the server without requiring npm install on the user's machine. Does not affect next dev.
  output: "standalone",
  // Disable /_next/image optimization endpoint completely (mitigates Image Optimizer / sharp attack surface)
  images: {
    unoptimized: true,
  },
  // Allow large multipart video/audio uploads (up to 80MB in API routes) to pass through src/proxy.ts without hitting Next.js 16's 10MB default proxy buffer cap.
  experimental: {
    proxyClientMaxBodySize: "100mb",
  },
  // better-sqlite3 and sharp are native modules; mark them external (loaded via require, so the bundler won't try to bundle .node files)
  serverExternalPackages: ["better-sqlite3", "sharp"],
  // Keep the file trace honest: nft's conservative directory collection was dragging the local
  // data/ (user uploads/outputs — 96MB of it), the docs site and other repo-only folders into
  // .next/standalone, which then shipped inside every desktop installer (issue: 330MB dmg).
  // data/ is a runtime-created directory (Electron uses userData anyway), never a build input.
  outputFileTracingExcludes: {
    "/**": ["./.git/**", "./.github/**", "./data/**", "./docs/**", "./tasks/**", "./release/**", "./release-*/**", "./integrations/**", "./e2e/**", "./remotion/**"],
  },
};

export default nextConfig;
