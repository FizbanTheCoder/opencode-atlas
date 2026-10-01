import os from "node:os";
import path from "node:path";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentialStatus, findExecutable, openCodeAuthPath, readOpenCodeAuth, resolveCredential } from "../src/credentials.js";
import { isSecretKey, looksLikeSecret, maskSecret, redact } from "../src/mask.js";
import type { ProviderConfig } from "../src/settings.js";

describe("mask", () => {
  it("maskSecret keeps a prefix and the last 4 characters", () => {
    expect(maskSecret("sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234")).toBe("sk-…1234");
    expect(maskSecret("sk-or-v1-0123456789abcdef")).toBe("sk-…cdef");
    expect(maskSecret("ghu_ABCDEFGHIJKLMNOPQRSTUV")).toBe("ghu…QRSTUV".slice(0, 3) + "…" + "QRSTUV".slice(-4));
    expect(maskSecret("short")).toBe("…");
    expect(maskSecret("")).toBe("");
    expect(maskSecret(undefined)).toBe("");
  });

  it("redact masks inline credentials, *key/*token fields and auth headers, leaves the rest", () => {
    const input = {
      providers: [{ id: "a", credential: { kind: "inline", value: "sk-ant-0123456789abcdefXYZW" }, headers: { Authorization: "Bearer sk-or-v1-0123456789abcdef", "X-Title": "atlas" } }],
      roles: { enrich: { provider: "a", model: "m" } },
      apiKey: "sk-live-0123456789abcdef",
      refresh_token: "ghu_0123456789abcdefghij",
      path: "C:/keys/anthropic.key",
      name: "ANTHROPIC_API_KEY",
    };
    const out = redact(input);
    expect(out.providers[0]!.credential.value).toBe("sk-…XYZW");
    expect(out.providers[0]!.headers.Authorization).toBe("Bearer sk-…cdef");
    expect(out.providers[0]!.headers["X-Title"]).toBe("atlas");
    expect(out.apiKey).toBe("sk-…cdef");
    expect(out.refresh_token).toBe("ghu…ghij");
    expect(out.path).toBe("C:/keys/anthropic.key");
    expect(out.name).toBe("ANTHROPIC_API_KEY");
    expect(out.roles).toEqual(input.roles);
    expect(input.apiKey).toBe("sk-live-0123456789abcdef"); // not mutated
  });

  it("isSecretKey / looksLikeSecret", () => {
    expect(isSecretKey("apiKey")).toBe(true);
    expect(isSecretKey("x-api-key")).toBe(true);
    expect(isSecretKey("ACCESS_TOKEN")).toBe(true);
    expect(isSecretKey("model")).toBe(false);
    expect(isSecretKey("monkey")).toBe(false);
    expect(looksLikeSecret("key=sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ")).toBe(true);
    expect(looksLikeSecret("the sk- prefix alone")).toBe(false);
  });
});

describe("credentials", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), "llm-cred-"));
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("env: set / not set, with a masked key", () => {
    expect(resolveCredential({ kind: "env", name: "K" }, undefined, { env: { K: "sk-test-0123456789abcdef" } })).toMatchObject({ available: true, detail: "$K (set)", masked: "sk-…cdef", key: "sk-test-0123456789abcdef" });
    expect(resolveCredential({ kind: "env", name: "K" }, undefined, { env: {} })).toMatchObject({ available: false, detail: "$K (not set)" });
    expect(credentialStatus({ kind: "env", name: "K" }, undefined, { env: { K: "sk-test-0123456789abcdef" } })).not.toHaveProperty("key");
  });

  it("file: reads the trimmed key, reports missing/empty, warns about loose permissions (posix)", () => {
    const file = path.join(tmp, "anthropic.key");
    writeFileSync(file, "sk-file-0123456789abcdef\n");
    const r = resolveCredential({ kind: "file", path: file });
    expect(r).toMatchObject({ available: true, key: "sk-file-0123456789abcdef", masked: "sk-…cdef" });
    if (process.platform !== "win32") {
      chmodSync(file, 0o644);
      expect(resolveCredential({ kind: "file", path: file }).warnings[0]).toMatch(/readable by other users/);
      chmodSync(file, 0o600);
      expect(resolveCredential({ kind: "file", path: file }).warnings).toEqual([]);
    }
    expect(resolveCredential({ kind: "file", path: path.join(tmp, "nope") })).toMatchObject({ available: false, detail: expect.stringMatching(/missing/) });
    writeFileSync(file, "  \n");
    expect(resolveCredential({ kind: "file", path: file })).toMatchObject({ available: false, detail: expect.stringMatching(/empty/) });
    expect(resolveCredential({ kind: "file", path: "~/x.key" }, undefined, { home: tmp }).detail).toContain(path.join(tmp, "x.key"));
  });

  it("inline: works but always warns", () => {
    const r = resolveCredential({ kind: "inline", value: "sk-inline-0123456789abcdef" });
    expect(r).toMatchObject({ available: true, masked: "sk-…cdef" });
    expect(r.warnings[0]).toMatch(/inline credential/);
  });

  it("harness opencode: lists auth.json entries by id/type only; opencode-zen reads the 'opencode' api key", () => {
    const home = path.join(tmp, "home");
    const authFile = openCodeAuthPath(home, {});
    mkdirSync(path.dirname(authFile), { recursive: true });
    writeFileSync(authFile, JSON.stringify({ opencode: { type: "api", key: "sk-zen-0123456789abcdef" }, "github-copilot": { type: "oauth", refresh: "r", access: "a", expires: 1 }, minimax: { type: "api", key: "x" } }));
    expect(readOpenCodeAuth(authFile).entries).toEqual([{ id: "opencode", type: "api" }, { id: "github-copilot", type: "oauth" }, { id: "minimax", type: "api" }]);

    const which = (b: string) => (b === "opencode" ? "/usr/bin/opencode" : undefined);
    const r = resolveCredential({ kind: "harness", harness: "opencode" }, undefined, { home, env: {}, which });
    expect(r).toMatchObject({ available: true, detail: "auth.json: 3 credentials — opencode (api), github-copilot (oauth), minimax (api)" });
    expect(r.key).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain("sk-zen");

    const noBin = resolveCredential({ kind: "harness", harness: "opencode" }, undefined, { home, env: {}, which: () => undefined });
    expect(noBin.available).toBe(false);
    expect(noBin.warnings).toEqual(["opencode binary not found on PATH"]);

    const zen: ProviderConfig = { id: "opencode-zen", type: "opencode-zen", credential: { kind: "harness", harness: "opencode" } };
    expect(resolveCredential(zen.credential, zen, { home, env: {}, which })).toMatchObject({ available: true, key: "sk-zen-0123456789abcdef", masked: "sk-…cdef", detail: "auth.json: opencode (api)" });

    const emptyHome = path.join(tmp, "empty");
    expect(resolveCredential({ kind: "harness", harness: "opencode" }, undefined, { home: emptyHome, env: {}, which })).toMatchObject({ available: false, detail: expect.stringMatching(/missing or empty/) });
    expect(resolveCredential(zen.credential, zen, { home: emptyHome, env: {}, which })).toMatchObject({ available: false, detail: expect.stringMatching(/OPENCODE_API_KEY/) });
  });

  it("harness claude-code / copilot: availability = binary on PATH", () => {
    expect(resolveCredential({ kind: "harness", harness: "claude-code" }, undefined, { env: {}, which: (b) => (b === "claude" ? "/bin/claude" : undefined) })).toMatchObject({ available: true, detail: expect.stringContaining("/bin/claude") });
    expect(resolveCredential({ kind: "harness", harness: "claude-code" }, undefined, { env: {}, which: () => undefined })).toMatchObject({ available: false });
    expect(resolveCredential({ kind: "harness", harness: "copilot" }, undefined, { env: {}, which: () => undefined })).toMatchObject({ available: false, detail: expect.stringMatching(/copilot binary/) });
  });

  it("findExecutable scans PATH (Windows: .exe/.cmd only, opencode-ai's real exe first; never an extensionless shim)", () => {
    const bin = path.join(tmp, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "opencode.cmd"), "");
    writeFileSync(path.join(bin, "opencode"), "#!/bin/sh"); // npm shim — not spawnable on Windows
    writeFileSync(path.join(bin, "claude"), "");
    expect(findExecutable("opencode", { PATH: bin }, tmp, "win32")).toBe(path.join(bin, "opencode.cmd"));
    const appdata = path.join(tmp, "appdata");
    mkdirSync(path.join(appdata, "npm", "node_modules", "opencode-ai", "bin"), { recursive: true });
    writeFileSync(path.join(appdata, "npm", "node_modules", "opencode-ai", "bin", "opencode.exe"), "");
    expect(findExecutable("opencode", { PATH: bin, APPDATA: appdata }, tmp, "win32")).toBe(path.join(appdata, "npm", "node_modules", "opencode-ai", "bin", "opencode.exe"));
    expect(findExecutable("claude", { PATH: bin }, tmp, "win32")).toBeUndefined();
    expect(findExecutable("opencode", { PATH: bin }, tmp, "linux")).toBe(path.join(bin, "opencode")); // POSIX: the extensionless file is the binary
    expect(findExecutable("claude", { PATH: bin }, tmp, "linux")).toBe(path.join(bin, "claude"));
    expect(findExecutable("nothing", { PATH: bin }, tmp, "linux")).toBeUndefined();
  });
});
