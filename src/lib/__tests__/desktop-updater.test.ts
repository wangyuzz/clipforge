import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const updater = require("../../../electron/updater.cjs");

describe("electron desktop updater", () => {
  it("compares semantic versions with or without leading v", () => {
    expect(updater.compareSemver("0.16.0", "0.15.0")).toBeGreaterThan(0);
    expect(updater.compareSemver("v0.15.1", "0.15.0")).toBeGreaterThan(0);
    expect(updater.compareSemver("v0.15.0", "0.15.0")).toBe(0);
    expect(updater.compareSemver("0.14.9", "0.15.0")).toBeLessThan(0);
  });

  it("points primary feed to mamamafeng.oss-cn-shanghai.aliyuncs.com/pianxiaoer", () => {
    expect(updater.DEFAULT_OSS_BASE).toBe("https://mamamafeng.oss-cn-shanghai.aliyuncs.com/pianxiaoer");
  });

  it("picks zip for portable Windows installs and installer exe for NSIS installs, requiring valid HTTPS + SHA-256", () => {
    const shaA = "a".repeat(64);
    const shaB = "b".repeat(64);
    const manifest = {
      version: "0.16.0",
      platforms: {
        "windows-amd64": {
          urls: ["https://mamamafeng.oss-cn-shanghai.aliyuncs.com/pianxiaoer/releases/v0.16.0/pianxiaoer-Windows-v0.16.0-x64.zip"],
          sha256: shaA,
          size: 100,
          installerUrls: ["https://mamamafeng.oss-cn-shanghai.aliyuncs.com/pianxiaoer/releases/v0.16.0/pianxiaoer-Setup-v0.16.0-x64.exe"],
          installerSha256: shaB,
          installerSize: 200,
        },
      },
    };
    const portable = updater.pickPlatformPackage(manifest, { platformKey: "windows-amd64", isNsisInstalled: false });
    expect(portable?.kind).toBe("zip");
    expect(portable?.urls[0]).toContain("pianxiaoer-Windows-v0.16.0-x64.zip");
    expect(portable?.sha256).toBe(shaA);

    const installed = updater.pickPlatformPackage(manifest, { platformKey: "windows-amd64", isNsisInstalled: true });
    expect(installed?.kind).toBe("installer");
    expect(installed?.urls[0]).toContain("pianxiaoer-Setup-v0.16.0-x64.exe");
    expect(installed?.sha256).toBe(shaB);

    // Reject missing/invalid SHA-256 or non-HTTPS URLs
    const insecure = {
      version: "0.16.0",
      platforms: {
        "windows-amd64": {
          urls: ["http://example.com/app.zip"],
          sha256: shaA,
        },
      },
    };
    expect(updater.pickPlatformPackage(insecure, { platformKey: "windows-amd64" })).toBeNull();
    const unsigned = {
      version: "0.16.0",
      platforms: {
        "windows-amd64": {
          urls: ["https://example.com/app.zip"],
          sha256: "short",
        },
      },
    };
    expect(updater.pickPlatformPackage(unsigned, { platformKey: "windows-amd64" })).toBeNull();
  });

  it("rejects HTTP downgrade in requestWithRedirects", async () => {
    await expect(updater.requestWithRedirects("http://example.com/desktop-update.json")).rejects.toThrow(/HTTPS/i);
  });
});
