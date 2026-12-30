// Desktop online updater for 片小二 (Electron main process).
// Primary feed: Aliyun OSS (https://mamamafeng.oss-cn-shanghai.aliyuncs.com/pianxiaoer/desktop-update.json)
// Fallback feed: GitHub Releases (https://github.com/wangyuzz/clipforge/releases/latest/download/desktop-update.json)
// Supports:
//  - Semver comparison, Cache-Control: no-cache, OSS -> GitHub automatic failover
//  - Resumable HTTP Range download with real-time progress/speed and SHA-256 verification
//  - Safe install on Windows (both NSIS Setup .exe and portable unpacked .zip), macOS (.dmg), and Linux (.AppImage)
//  - User data (%AppData%/ClipForge/data) is strictly outside the app directory and never touched.

const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const path = require("path");
const { spawn } = require("child_process");

const DEFAULT_OSS_BASE = "https://mamamafeng.oss-cn-shanghai.aliyuncs.com/pianxiaoer";
const DEFAULT_GITHUB_LATEST = "https://github.com/wangyuzz/clipforge/releases/latest/download";

function getFeedUrls() {
  const custom = (process.env.PIANXIAOER_UPDATE_FEED_URL || "").trim();
  const urls = [];
  if (custom && /^https:\/\//i.test(custom)) urls.push(custom);
  urls.push(`${DEFAULT_OSS_BASE}/desktop-update.json`);
  urls.push(`${DEFAULT_GITHUB_LATEST}/desktop-update.json`);
  return urls;
}

function normalizeVersion(raw) {
  const cleaned = String(raw || "").trim().replace(/^v/i, "");
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Returns >0 if a > b, <0 if a < b, 0 if equal (or invalid). */
function compareSemver(a, b) {
  const pa = normalizeVersion(a);
  const pb = normalizeVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function currentPlatformKey(platform = process.platform, arch = process.arch) {
  if (platform === "win32") return "windows-amd64";
  if (platform === "darwin") return arch === "arm64" ? "darwin-arm64" : "darwin-amd64";
  if (platform === "linux") return "linux-amd64";
  return `${platform}-${arch}`;
}

function isNsisInstalled(execPath) {
  if (process.platform !== "win32" || !execPath) return false;
  try {
    const dir = path.dirname(execPath);
    const entries = fs.readdirSync(dir);
    return entries.some((name) => /^Uninstall\s+.*\.exe$/i.test(name));
  } catch {
    return false;
  }
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function isTrustedUpdateUrl(urlStr) {
  return typeof urlStr === "string" && /^https:\/\//i.test(urlStr.trim());
}

/** Pick candidate download URLs and mandatory sha256/size for the current platform & install mode. */
function pickPlatformPackage(manifest, opts = {}) {
  const platformKey = opts.platformKey || currentPlatformKey();
  const platforms = manifest && typeof manifest.platforms === "object" ? manifest.platforms : {};
  const entry = platforms[platformKey];
  if (!entry || typeof entry !== "object") return null;

  const preferInstaller =
    platformKey === "windows-amd64" &&
    (opts.isNsisInstalled === true || (!Array.isArray(entry.urls) || entry.urls.length === 0));

  const installerUrls = Array.isArray(entry.installerUrls)
    ? entry.installerUrls.filter(isTrustedUpdateUrl)
    : [];
  const archiveUrls = Array.isArray(entry.urls)
    ? entry.urls.filter(isTrustedUpdateUrl)
    : isTrustedUpdateUrl(entry.url)
      ? [entry.url]
      : [];

  const installerSha = typeof entry.installerSha256 === "string" ? entry.installerSha256.trim().toLowerCase() : "";
  const archiveSha = typeof entry.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "";

  if (preferInstaller && installerUrls.length > 0 && SHA256_HEX_RE.test(installerSha)) {
    return {
      urls: installerUrls,
      sha256: installerSha,
      size: typeof entry.installerSize === "number" ? entry.installerSize : 0,
      kind: "installer",
    };
  }
  if (archiveUrls.length > 0 && SHA256_HEX_RE.test(archiveSha)) {
    return {
      urls: archiveUrls,
      sha256: archiveSha,
      size: typeof entry.size === "number" ? entry.size : 0,
      kind: archiveUrls[0].toLowerCase().endsWith(".zip") ? "zip" : "installer",
    };
  }
  if (installerUrls.length > 0 && SHA256_HEX_RE.test(installerSha)) {
    return {
      urls: installerUrls,
      sha256: installerSha,
      size: typeof entry.installerSize === "number" ? entry.installerSize : 0,
      kind: "installer",
    };
  }
  return null;
}

function requestWithRedirects(urlStr, headers = {}, maxRedirects = 6, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      return reject(new Error("更新地址格式无效"));
    }
    if (parsed.protocol !== "https:") {
      return reject(new Error("仅允许通过 HTTPS 获取更新清单与安装包"));
    }
    const req = https.get(
      parsed,
      {
        headers: {
          "User-Agent": "PianXiaoEr-Desktop-Updater/1.0",
          "Cache-Control": "no-cache",
          ...headers,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const code = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
          res.resume();
          if (maxRedirects <= 0) {
            return reject(new Error("更新源重定向次数过多"));
          }
          const nextUrl = new URL(res.headers.location, parsed).href;
          if (!/^https:\/\//i.test(nextUrl)) {
            return reject(new Error("更新源重定向到非 HTTPS 地址，已中止"));
          }
          return requestWithRedirects(nextUrl, headers, maxRedirects - 1, timeoutMs).then(resolve, reject);
        }
        resolve(res);
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("连接更新服务器超时"));
    });
    req.on("error", reject);
  });
}

async function fetchJsonText(urlStr) {
  const res = await requestWithRedirects(urlStr, { Accept: "application/json" }, 6, 15000);
  if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
    res.resume();
    throw new Error(`HTTP ${res.statusCode}`);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    res.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) {
        res.destroy(new Error("更新清单体积异常"));
        return;
      }
      chunks.push(chunk);
    });
    res.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("更新清单 JSON 解析失败"));
      }
    });
    res.on("error", reject);
  });
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

async function downloadFileWithResume(urls, destPath, expectedSize, expectedSha256, onProgress) {
  const partPath = `${destPath}.part`;
  let lastError = null;
  for (const url of urls) {
    let retried416 = false;
    while (true) {
      try {
        let existingBytes = 0;
        try {
          const st = fs.statSync(partPath);
          if (st.isFile() && st.size > 0) existingBytes = st.size;
        } catch {
          existingBytes = 0;
        }
        const reqHeaders = existingBytes > 0 ? { Range: `bytes=${existingBytes}-` } : {};
        const res = await requestWithRedirects(url, reqHeaders, 8, 30000);
        const status = res.statusCode || 0;
        if (status === 416 && !retried416) {
          res.resume();
          fs.rmSync(partPath, { force: true });
          retried416 = true;
          continue;
        }
        if (status !== 200 && status !== 206) {
          res.resume();
          throw new Error(`下载失败 HTTP ${status}`);
        }
        let append = status === 206 && existingBytes > 0;
        if (append) {
          const contentRange = String(res.headers["content-range"] || "");
          const match = contentRange.match(/^bytes\s+(\d+)-/i);
          if (!match || Number(match[1]) !== existingBytes) {
            res.resume();
            fs.rmSync(partPath, { force: true });
            if (!retried416) {
              retried416 = true;
              continue;
            }
            throw new Error("服务器返回的分段偏移不匹配");
          }
        }
        const startBytes = append ? existingBytes : 0;
        const contentLen = Number(res.headers["content-length"] || 0);
        const totalBytes = contentLen > 0 ? startBytes + contentLen : expectedSize || 0;

        await new Promise((resolve, reject) => {
          const out = fs.createWriteStream(partPath, { flags: append ? "a" : "w" });
          let transferred = startBytes;
          let lastTick = Date.now();
          let lastBytes = transferred;

          res.on("data", (chunk) => {
            transferred += chunk.length;
            const now = Date.now();
            if (now - lastTick >= 250 || (totalBytes > 0 && transferred >= totalBytes)) {
              const elapsedSec = Math.max(0.05, (now - lastTick) / 1000);
              const speed = Math.round((transferred - lastBytes) / elapsedSec);
              lastTick = now;
              lastBytes = transferred;
              const percent = totalBytes > 0 ? Math.min(99, Math.round((transferred / totalBytes) * 100)) : 0;
              onProgress?.({ percent, transferredBytes: transferred, totalBytes, bytesPerSecond: speed });
            }
          });
          res.on("error", (err) => {
            out.destroy();
            reject(err);
          });
          out.on("error", (err) => {
            res.destroy();
            reject(err);
          });
          out.on("finish", resolve);
          res.pipe(out);
        });

        if (expectedSha256) {
          const digest = await sha256File(partPath);
          if (digest !== expectedSha256) {
            fs.rmSync(partPath, { force: true });
            throw new Error("安装包 SHA-256 校验失败，正在切换备用镜像重试");
          }
        }

        fs.rmSync(destPath, { force: true });
        fs.renameSync(partPath, destPath);
        return url;
      } catch (err) {
        lastError = err;
        // Clear partial file before switching to another mirror so chunks never mix across sources.
        fs.rmSync(partPath, { force: true });
        break;
      }
    }
  }
  throw lastError || new Error("所有更新镜像均下载失败");
}

function createDesktopUpdater({ app, shell, killServer, log, onState }) {
  const currentVersion = app.getVersion();
  const updatesDir = path.join(app.getPath("userData"), "updates");
  let activeDownload = null;
  let pendingManifest = null;
  let pendingPackage = null;
  let downloadedFilePath = "";

  let state = {
    status: "idle", // idle | checking | available | not-available | downloading | downloaded | installing | error
    currentVersion,
    latestVersion: "",
    notes: "",
    publishedAt: "",
    feedSource: DEFAULT_OSS_BASE,
    percent: 0,
    transferredBytes: 0,
    totalBytes: 0,
    bytesPerSecond: 0,
    canInstall: false,
    isPackaged: app.isPackaged,
    checkedAt: 0,
    error: "",
  };

  function emit(patch) {
    state = { ...state, ...patch };
    try {
      onState?.(state);
    } catch {
      /* ignore */
    }
    return state;
  }

  function getState() {
    return { ...state };
  }

  async function checkForUpdates({ silent = false } = {}) {
    if (state.status === "checking" || state.status === "downloading" || state.status === "installing") {
      return getState();
    }
    emit({ status: "checking", error: "" });
    const feedUrls = getFeedUrls();
    const nsisInstalled = isNsisInstalled(process.execPath);
    let bestCandidate = null;
    let lastErr = null;

    // Query all configured feeds (OSS primary + GitHub Releases fallback) and pick the highest
    // compatible version so a stale OSS manifest never hides a newer GitHub Release.
    for (const feedUrl of feedUrls) {
      try {
        const candidateManifest = await fetchJsonText(feedUrl);
        if (!candidateManifest || typeof candidateManifest.version !== "string") continue;
        const candidateVer = candidateManifest.version.trim().replace(/^v/i, "");
        if (!normalizeVersion(candidateVer)) continue;
        const candidatePkg = pickPlatformPackage(candidateManifest, { isNsisInstalled: nsisInstalled });
        if (!bestCandidate) {
          bestCandidate = { manifest: candidateManifest, version: candidateVer, pkg: candidatePkg, feedUrl };
        } else {
          const cmpBest = compareSemver(candidateVer, bestCandidate.version);
          if (cmpBest > 0 && candidatePkg) {
            bestCandidate = { manifest: candidateManifest, version: candidateVer, pkg: candidatePkg, feedUrl };
          } else if (cmpBest === 0 && !bestCandidate.pkg && candidatePkg) {
            bestCandidate = { manifest: candidateManifest, version: candidateVer, pkg: candidatePkg, feedUrl };
          }
        }
      } catch (err) {
        lastErr = err;
        log?.(`检查更新源失败 (${feedUrl}): ${err.message || err}`);
      }
    }

    if (!bestCandidate) {
      const msg = lastErr ? `检查更新失败：${lastErr.message || String(lastErr)}` : "无法解析更新清单";
      if (silent) {
        return emit({ status: "idle", checkedAt: Date.now() });
      }
      return emit({ status: "error", error: msg, checkedAt: Date.now() });
    }

    const { manifest, version: latestVersion, pkg, feedUrl: usedFeed } = bestCandidate;
    const cmp = compareSemver(latestVersion, currentVersion);

    if (cmp <= 0 || !pkg) {
      pendingManifest = null;
      pendingPackage = null;
      return emit({
        status: "not-available",
        latestVersion,
        notes: typeof manifest.notes === "string" ? manifest.notes : "",
        publishedAt: typeof manifest.publishedAt === "string" ? manifest.publishedAt : "",
        feedSource: usedFeed,
        canInstall: false,
        checkedAt: Date.now(),
        error: "",
      });
    }

    pendingManifest = manifest;
    pendingPackage = pkg;

    // Check if the exact target file was already downloaded & verified earlier (mandatory SHA-256).
    const fileName = path.basename(new URL(pkg.urls[0]).pathname) || `pianxiaoer-v${latestVersion}.bin`;
    const candidatePath = path.join(updatesDir, `v${latestVersion}`, fileName);
    if (fs.existsSync(candidatePath) && pkg.sha256) {
      try {
        const ok = (await sha256File(candidatePath)) === pkg.sha256;
        if (ok) {
          downloadedFilePath = candidatePath;
          return emit({
            status: "downloaded",
            latestVersion,
            notes: typeof manifest.notes === "string" ? manifest.notes : "",
            publishedAt: typeof manifest.publishedAt === "string" ? manifest.publishedAt : "",
            feedSource: usedFeed,
            percent: 100,
            totalBytes: pkg.size || fs.statSync(candidatePath).size,
            transferredBytes: pkg.size || fs.statSync(candidatePath).size,
            canInstall: true,
            checkedAt: Date.now(),
            error: "",
          });
        }
      } catch {
        /* ignore stale file */
      }
    }

    return emit({
      status: "available",
      latestVersion,
      notes: typeof manifest.notes === "string" ? manifest.notes : "",
      publishedAt: typeof manifest.publishedAt === "string" ? manifest.publishedAt : "",
      feedSource: usedFeed,
      percent: 0,
      transferredBytes: 0,
      totalBytes: pkg.size || 0,
      bytesPerSecond: 0,
      canInstall: false,
      checkedAt: Date.now(),
      error: "",
    });
  }

  async function downloadUpdate() {
    if (activeDownload) return activeDownload;
    if (!pendingManifest || !pendingPackage) {
      await checkForUpdates({ silent: false });
    }
    if (!pendingManifest || !pendingPackage) {
      return getState();
    }
    const latestVersion = pendingManifest.version.trim().replace(/^v/i, "");
    const targetDir = path.join(updatesDir, `v${latestVersion}`);
    fs.mkdirSync(targetDir, { recursive: true });
    const fileName = path.basename(new URL(pendingPackage.urls[0]).pathname) || `pianxiaoer-v${latestVersion}.bin`;
    const destPath = path.join(targetDir, fileName);

    emit({
      status: "downloading",
      percent: 0,
      transferredBytes: 0,
      totalBytes: pendingPackage.size || 0,
      bytesPerSecond: 0,
      error: "",
    });

    activeDownload = (async () => {
      try {
        if (!pendingPackage.sha256 || !SHA256_HEX_RE.test(pendingPackage.sha256)) {
          throw new Error("更新清单缺少有效的 SHA-256 校验值，已拒绝下载");
        }
        const usedUrl = await downloadFileWithResume(
          pendingPackage.urls,
          destPath,
          pendingPackage.size,
          pendingPackage.sha256,
          (prog) => emit({ status: "downloading", ...prog }),
        );
        downloadedFilePath = destPath;
        log?.(`更新包下载完成: v${latestVersion} <- ${usedUrl}`);
        const finalSize = fs.statSync(destPath).size;
        return emit({
          status: "downloaded",
          percent: 100,
          transferredBytes: finalSize,
          totalBytes: finalSize,
          bytesPerSecond: 0,
          canInstall: true,
          error: "",
        });
      } catch (err) {
        log?.(`更新包下载失败: ${err.message || err}`);
        return emit({
          status: "error",
          error: `下载更新失败：${err.message || String(err)}`,
          canInstall: false,
        });
      } finally {
        activeDownload = null;
      }
    })();

    return activeDownload;
  }

  async function installUpdate() {
    if (!downloadedFilePath || !fs.existsSync(downloadedFilePath)) {
      return emit({ status: "error", error: "未找到已下载的更新包，请重新下载" });
    }
    emit({ status: "installing", error: "" });
    try {
      if (pendingPackage?.sha256 && (await sha256File(downloadedFilePath)) !== pendingPackage.sha256) {
        fs.rmSync(downloadedFilePath, { force: true });
        throw new Error("安装前 SHA-256 复验失败，已取消安装，请重新下载");
      }
      const lower = downloadedFilePath.toLowerCase();
      if (process.platform === "win32") {
        if (lower.endsWith(".exe")) {
          // NSIS Setup installer: verify child process spawns cleanly before quitting.
          const child = spawn(downloadedFilePath, [], { detached: true, stdio: "ignore" });
          await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("spawn", resolve);
          });
          child.unref();
          killServer?.();
          setTimeout(() => app.quit(), 300);
          return getState();
        }
        if (lower.endsWith(".zip") && app.isPackaged) {
          // Portable / unpacked Windows folder: verify target is an app dir, extract & copy over
          // using /E (never /MIR so unrelated user files in the folder are never deleted), check exit code,
          // preserve %AppData%\ClipForge\data completely, then relaunch 片小二.exe.
          const appDir = path.dirname(process.execPath);
          const exeName = path.basename(process.execPath);
          if (!fs.existsSync(path.join(appDir, "resources", "app.asar"))) {
            throw new Error("未确认当前目录为片小二安装目录，已取消自动覆盖；请手动解压更新包。");
          }
          const stageDir = path.join(updatesDir, `stage-${Date.now()}`);
          const helperScript = path.join(updatesDir, `apply-update-${Date.now()}.ps1`);
          const psContent = [
            "$ErrorActionPreference = 'Stop'",
            `for ($i = 0; $i -lt 60; $i++) { if (-not (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 500 }`,
            `Expand-Archive -LiteralPath '${downloadedFilePath.replace(/'/g, "''")}' -DestinationPath '${stageDir.replace(/'/g, "''")}' -Force`,
            `$src = '${stageDir.replace(/'/g, "''")}'`,
            `$nested = Get-ChildItem -LiteralPath $src -Directory`,
            `if ($nested.Count -eq 1 -and (Test-Path (Join-Path $nested[0].FullName '${exeName.replace(/'/g, "''")}'))) { $src = $nested[0].FullName }`,
            `if (-not (Test-Path (Join-Path $src '${exeName.replace(/'/g, "''")}'))) { throw '更新包缺少主程序' }`,
            `if (-not (Test-Path (Join-Path $src 'resources\\app.asar'))) { throw '更新包结构不完整' }`,
            `robocopy $src '${appDir.replace(/'/g, "''")}' /E /R:3 /W:1 /NFL /NDL /NJH /NJS > $null`,
            `if ($LASTEXITCODE -ge 8) { throw "更新文件复制失败 (robocopy=$LASTEXITCODE)" }`,
            `Remove-Item -LiteralPath '${stageDir.replace(/'/g, "''")}' -Recurse -Force -ErrorAction SilentlyContinue`,
            `Start-Process -FilePath (Join-Path '${appDir.replace(/'/g, "''")}' '${exeName.replace(/'/g, "''")}')`,
          ].join("\r\n");
          fs.writeFileSync(helperScript, "\uFEFF" + psContent, "utf8");
          const child = spawn(
            "powershell.exe",
            ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", helperScript],
            { detached: true, stdio: "ignore" },
          );
          await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("spawn", resolve);
          });
          child.unref();
          killServer?.();
          setTimeout(() => app.quit(), 300);
          return getState();
        }
      }
      if (process.platform === "darwin" && lower.endsWith(".dmg")) {
        const errText = await shell.openPath(downloadedFilePath);
        if (errText) throw new Error(errText);
        return emit({ status: "downloaded", canInstall: true, error: "" });
      }
      if (process.platform === "linux" && lower.endsWith(".appimage")) {
        fs.chmodSync(downloadedFilePath, 0o755);
        shell.showItemInFolder(downloadedFilePath);
        return emit({ status: "downloaded", canInstall: true, error: "" });
      }
      const errText = await shell.openPath(downloadedFilePath);
      if (errText) throw new Error(errText);
      return emit({ status: "downloaded", canInstall: true, error: "" });
    } catch (err) {
      log?.(`安装更新失败: ${err.message || err}`);
      return emit({ status: "error", error: `启动更新安装失败：${err.message || String(err)}` });
    }
  }

  return {
    getState,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
  };
}

module.exports = {
  DEFAULT_OSS_BASE,
  DEFAULT_GITHUB_LATEST,
  compareSemver,
  currentPlatformKey,
  pickPlatformPackage,
  requestWithRedirects,
  createDesktopUpdater,
};
