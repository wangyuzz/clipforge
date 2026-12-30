#!/usr/bin/env node
/**
 * Build and publish desktop-update.json + desktop release installers to Aliyun OSS
 * (default: https://mamamafeng.oss-cn-shanghai.aliyuncs.com/pianxiaoer/).
 *
 * Zero external dependencies — uses Node built-in crypto/https/fs only.
 *
 * Usage:
 *   # Dry-run: generate desktop-update.json locally (e.g. for GitHub Release attachment)
 *   node scripts/publish-desktop-oss.mjs --assets-dir release-assets --version v0.16.0 --notes "本次更新..." --dry-run --output release-assets/desktop-update.json
 *
 *   # Publish binaries + desktop-update.json directly to Aliyun OSS
 *   ALIYUN_OSS_ACCESS_KEY_ID=xxx ALIYUN_OSS_ACCESS_KEY_SECRET=yyy \
 *     node scripts/publish-desktop-oss.mjs --assets-dir release-assets --version v0.16.0 --notes "本次更新..."
 */
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";

const DEFAULT_BUCKET = "mamamafeng";
const DEFAULT_ENDPOINT = "oss-cn-shanghai.aliyuncs.com";
const DEFAULT_PREFIX = "pianxiaoer";
const DEFAULT_GITHUB_REPO = "wangyuzz/clipforge";

const CONTENT_TYPES = {
  ".json": "application/json; charset=utf-8",
  ".zip": "application/zip",
  ".exe": "application/vnd.microsoft.portable-executable",
  ".dmg": "application/x-apple-diskimage",
  ".appimage": "application/octet-stream",
};

function parseArgs(argv) {
  const opts = {
    assetsDir: "",
    version: "",
    notes: "",
    bucket: process.env.OSS_BUCKET || DEFAULT_BUCKET,
    endpoint: process.env.OSS_ENDPOINT || DEFAULT_ENDPOINT,
    prefix: process.env.OSS_PREFIX || DEFAULT_PREFIX,
    githubRepo: process.env.GITHUB_REPOSITORY || DEFAULT_GITHUB_REPO,
    output: "",
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--assets-dir") opts.assetsDir = argv[++i] || "";
    else if (k === "--version") opts.version = argv[++i] || "";
    else if (k === "--notes") opts.notes = argv[++i] || "";
    else if (k === "--bucket") opts.bucket = argv[++i] || opts.bucket;
    else if (k === "--endpoint") opts.endpoint = argv[++i] || opts.endpoint;
    else if (k === "--prefix") opts.prefix = argv[++i] || opts.prefix;
    else if (k === "--github-repo") opts.githubRepo = argv[++i] || opts.githubRepo;
    else if (k === "--output") opts.output = argv[++i] || "";
    else if (k === "--dry-run") opts.dryRun = true;
  }
  return opts;
}

function sha256AndSize(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    let size = 0;
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => {
      size += chunk.length;
      hash.update(chunk);
    });
    stream.on("end", () => resolve({ sha256: hash.digest("hex"), size }));
    stream.on("error", reject);
  });
}

async function buildManifest({ assetsDir, version, notes, bucket, endpoint, prefix, githubRepo }) {
  const cleanVer = version.trim().replace(/^v/i, "");
  if (!/^\d+\.\d+\.\d+/.test(cleanVer)) {
    throw new Error(`Invalid version "${version}" (expected vMAJOR.MINOR.PATCH)`);
  }
  const tag = `v${cleanVer}`;
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, "");
  const ossBase = `https://${bucket}.${endpoint}/${cleanPrefix}`;
  const ghBase = `https://github.com/${githubRepo}/releases/download/${tag}`;

  const entries = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];
  const findAsset = (re) => entries.find((name) => re.test(name));

  const uploads = [];
  const platforms = {};

  const winZip = findAsset(/^pianxiaoer-Windows-.*\.zip$/i);
  const winSetup = findAsset(/^pianxiaoer-Setup-.*\.exe$/i);
  if (winZip || winSetup) {
    const winEntry = {};
    if (winZip) {
      const full = path.join(assetsDir, winZip);
      const { sha256, size } = await sha256AndSize(full);
      winEntry.urls = [`${ossBase}/releases/${tag}/${winZip}`, `${ghBase}/${winZip}`];
      winEntry.sha256 = sha256;
      winEntry.size = size;
      uploads.push({ objectKey: `${cleanPrefix}/releases/${tag}/${winZip}`, localPath: full, immutable: true });
    }
    if (winSetup) {
      const full = path.join(assetsDir, winSetup);
      const { sha256, size } = await sha256AndSize(full);
      winEntry.installerUrls = [`${ossBase}/releases/${tag}/${winSetup}`, `${ghBase}/${winSetup}`];
      winEntry.installerSha256 = sha256;
      winEntry.installerSize = size;
      uploads.push({ objectKey: `${cleanPrefix}/releases/${tag}/${winSetup}`, localPath: full, immutable: true });
    }
    platforms["windows-amd64"] = winEntry;
  }

  const macArm = findAsset(/^pianxiaoer-macOS-.*arm64\.dmg$/i);
  if (macArm) {
    const full = path.join(assetsDir, macArm);
    const { sha256, size } = await sha256AndSize(full);
    platforms["darwin-arm64"] = {
      urls: [`${ossBase}/releases/${tag}/${macArm}`, `${ghBase}/${macArm}`],
      sha256,
      size,
    };
    uploads.push({ objectKey: `${cleanPrefix}/releases/${tag}/${macArm}`, localPath: full, immutable: true });
  }

  const macX64 = findAsset(/^pianxiaoer-macOS-.*(?:x64|amd64|intel)\.dmg$/i);
  if (macX64) {
    const full = path.join(assetsDir, macX64);
    const { sha256, size } = await sha256AndSize(full);
    platforms["darwin-amd64"] = {
      urls: [`${ossBase}/releases/${tag}/${macX64}`, `${ghBase}/${macX64}`],
      sha256,
      size,
    };
    uploads.push({ objectKey: `${cleanPrefix}/releases/${tag}/${macX64}`, localPath: full, immutable: true });
  }

  const linuxApp = findAsset(/^pianxiaoer-Linux-.*\.AppImage$/i);
  if (linuxApp) {
    const full = path.join(assetsDir, linuxApp);
    const { sha256, size } = await sha256AndSize(full);
    platforms["linux-amd64"] = {
      urls: [`${ossBase}/releases/${tag}/${linuxApp}`, `${ghBase}/${linuxApp}`],
      sha256,
      size,
    };
    uploads.push({ objectKey: `${cleanPrefix}/releases/${tag}/${linuxApp}`, localPath: full, immutable: true });
  }

  if (Object.keys(platforms).length === 0) {
    throw new Error(`No desktop release packages found in ${assetsDir}; refusing to publish an empty manifest.`);
  }

  const manifest = {
    schema: 1,
    version: cleanVer,
    notes: notes.trim() || `片小二 ${tag} 正式版更新`,
    publishedAt: new Date().toISOString(),
    platforms,
  };
  return { manifest, uploads, feedObjectKey: `${cleanPrefix}/desktop-update.json` };
}

function putOssObject({ bucket, endpoint, accessKeyId, accessKeySecret, objectKey, body, contentType, cacheControl }) {
  return new Promise((resolve, reject) => {
    const dateStr = new Date().toUTCString();
    const resource = `/${bucket}/${objectKey}`;
    const stringToSign = `PUT\n\n${contentType}\n${dateStr}\n${resource}`;
    const sig = crypto.createHmac("sha1", accessKeySecret).update(stringToSign, "utf8").digest("base64");
    const req = https.request(
      {
        host: `${bucket}.${endpoint}`,
        path: `/${encodeURI(objectKey)}`,
        method: "PUT",
        headers: {
          Date: dateStr,
          "Content-Type": contentType,
          "Content-Length": Buffer.isBuffer(body) ? body.length : fs.statSync(body).size,
          "Cache-Control": cacheControl,
          Authorization: `OSS ${accessKeyId}:${sig}`,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          if ((res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300) {
            resolve();
          } else {
            reject(new Error(`OSS PUT ${objectKey} failed HTTP ${res.statusCode}: ${Buffer.concat(chunks).toString("utf8").slice(0, 300)}`));
          }
        });
      },
    );
    req.on("error", reject);
    if (Buffer.isBuffer(body)) {
      req.end(body);
    } else {
      fs.createReadStream(body).pipe(req);
    }
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.assetsDir || !opts.version) {
    console.error("Usage: node scripts/publish-desktop-oss.mjs --assets-dir <dir> --version <vX.Y.Z> [--notes <text>] [--output <path>] [--dry-run]");
    process.exit(1);
  }
  const { manifest, uploads, feedObjectKey } = await buildManifest(opts);
  const manifestJson = JSON.stringify(manifest, null, 2) + "\n";

  if (opts.output) {
    fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true });
    fs.writeFileSync(opts.output, manifestJson, "utf8");
    console.log(`✓ Generated ${opts.output} (platforms: ${Object.keys(manifest.platforms).join(", ") || "none"})`);
  }
  if (opts.dryRun) {
    if (!opts.output) console.log(manifestJson);
    return;
  }

  const accessKeyId = (process.env.ALIYUN_OSS_ACCESS_KEY_ID || process.env.OSS_ACCESS_KEY_ID || "").trim();
  const accessKeySecret = (process.env.ALIYUN_OSS_ACCESS_KEY_SECRET || process.env.OSS_ACCESS_KEY_SECRET || "").trim();
  if (!accessKeyId || !accessKeySecret) {
    throw new Error("Missing ALIYUN_OSS_ACCESS_KEY_ID / ALIYUN_OSS_ACCESS_KEY_SECRET");
  }

  for (const item of uploads) {
    const ext = path.extname(item.localPath).toLowerCase();
    const contentType = CONTENT_TYPES[ext] || "application/octet-stream";
    console.log(`Uploading ${path.basename(item.localPath)} -> oss://${opts.bucket}/${item.objectKey}`);
    await putOssObject({
      bucket: opts.bucket,
      endpoint: opts.endpoint,
      accessKeyId,
      accessKeySecret,
      objectKey: item.objectKey,
      body: item.localPath,
      contentType,
      cacheControl: "public, max-age=31536000, immutable",
    });
  }

  console.log(`Publishing feed -> https://${opts.bucket}.${opts.endpoint}/${feedObjectKey}`);
  await putOssObject({
    bucket: opts.bucket,
    endpoint: opts.endpoint,
    accessKeyId,
    accessKeySecret,
    objectKey: feedObjectKey,
    body: Buffer.from(manifestJson, "utf8"),
    contentType: "application/json; charset=utf-8",
    cacheControl: "no-cache, max-age=60",
  });
  console.log("✓ Published desktop-update.json to Aliyun OSS");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
