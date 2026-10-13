import os from "node:os";
import path from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { maskSecret } from "./mask.js";
import { expandHome, type CredentialSource, type Harness, type ProviderConfig } from "./settings.js";

/** What `providers list` / the dashboard show for a credential — never the key itself. */
export interface CredentialStatus {
  available: boolean;
  /** Human-readable origin: `$ANTHROPIC_API_KEY (set)`, `auth.json: 5 entries (opencode, github-copilot, …)`, `claude binary not found`. */
  detail: string;
  /** Masked key when one was resolved (`sk-…abcd`). */
  masked?: string;
  warnings: string[];
}

export interface ResolvedCredential extends CredentialStatus {
  /** The raw key — only used by clients, never serialised. Undefined for harness credentials. */
  key?: string;
}

export interface CredentialEnv {
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** PATH lookup for harness binaries (tests inject a stub). */
  which?: (bin: string) => string | undefined;
}

/** `~/.local/share/opencode/auth.json` — OpenCode's credential store (api keys + OAuth), one entry per provider id. */
export function openCodeAuthPath(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_DATA_HOME ? path.resolve(env.XDG_DATA_HOME) : path.join(home, ".local", "share");
  return path.join(base, "opencode", "auth.json");
}

export interface OpenCodeAuthEntry {
  id: string;
  type: string;
}

/** Lists the provider ids stored in auth.json (types only — keys stay in the file). Empty when the file is missing/invalid. */
export function readOpenCodeAuth(file = openCodeAuthPath()): { entries: OpenCodeAuthEntry[]; raw?: Record<string, { type?: string; key?: string }> } {
  if (!existsSync(file)) return { entries: [] };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, { type?: string; key?: string }>;
    if (!raw || typeof raw !== "object") return { entries: [] };
    return { entries: Object.entries(raw).map(([id, v]) => ({ id, type: typeof v?.type === "string" ? v.type : "unknown" })), raw };
  } catch {
    return { entries: [] };
  }
}

const BIN_NAMES: Record<Harness, string[]> = {
  opencode: ["opencode"],
  "claude-code": ["claude"],
  copilot: ["copilot"],
};

/**
 * Cross-platform `which`: PATH entries plus the usual user-local install dirs. On Windows only `.exe`/`.cmd`/`.bat`
 * count (an extensionless npm shim is a sh script — `spawn` fails with ENOENT), and the real `opencode.exe` under
 * `%APPDATA%
pm
ode_modulesopencode-aiin` is preferred over the `.cmd` shim (which needs a shell).
 */
export function findExecutable(bin: string, env: NodeJS.ProcessEnv = process.env, home = os.homedir(), platform = process.platform): string | undefined {
  const exts = platform === "win32" ? [".exe", ".cmd", ".bat"] : [""];
  const dirs: string[] = [];
  // OpenCode 2 is the npm package `@opencode/cli`, OpenCode 1 is `opencode-ai`; both ship a real .exe next to the shim.
  if (platform === "win32" && env.APPDATA && bin === "opencode") for (const pkg of [["@opencode", "cli"], ["opencode-ai"]]) dirs.push(path.join(env.APPDATA, "npm", "node_modules", ...pkg, "bin"));
  dirs.push(...(env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean));
  dirs.push(path.join(home, ".local", "bin"));
  if (platform === "win32" && env.APPDATA) dirs.push(path.join(env.APPDATA, "npm"));
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
      } catch {
        /* unreadable dir */
      }
    }
  }
  return undefined;
}

function harnessStatus(harness: Harness, provider: ProviderConfig | undefined, ctx: CredentialEnv): ResolvedCredential {
  const env = ctx.env ?? process.env;
  const home = ctx.home ?? os.homedir();
  const which = ctx.which ?? ((b: string) => findExecutable(b, env, home));
  const bin = BIN_NAMES[harness].map(which).find(Boolean);
  const warnings: string[] = [];
  if (harness === "opencode") {
    const authFile = openCodeAuthPath(home, env);
    const auth = readOpenCodeAuth(authFile);
    // OpenCode Zen is OpenAI-compatible: the key is what `opencode auth login` stored under "opencode".
    if (provider?.type === "opencode-zen") {
      const key = auth.raw?.opencode?.key;
      if (!key) return { available: false, detail: `no "opencode" api key in ${authFile} — run \`opencode auth login\` (OpenCode Zen) or set OPENCODE_API_KEY`, warnings };
      return { available: true, detail: `auth.json: opencode (api)`, masked: maskSecret(key), key, warnings };
    }
    if (!bin) warnings.push("opencode binary not found on PATH");
    if (!auth.entries.length) return { available: false, detail: `${authFile} missing or empty — run \`opencode auth login\``, warnings };
    const names = auth.entries.map((e) => `${e.id} (${e.type})`);
    return { available: !!bin, detail: `auth.json: ${auth.entries.length} credential${auth.entries.length === 1 ? "" : "s"} — ${names.join(", ")}${bin ? "" : "; opencode binary not found"}`, warnings };
  }
  if (harness === "claude-code") {
    if (!bin) return { available: false, detail: "claude binary not found on PATH (install Claude Code and run `claude` once to log in)", warnings };
    return { available: true, detail: `claude at ${bin} (uses the user's Claude subscription / login)`, warnings };
  }
  if (!bin) return { available: false, detail: "copilot binary not found on PATH", warnings };
  return { available: true, detail: `copilot at ${bin}`, warnings };
}

/**
 * Turns a credential source into a usable key (or a harness availability check). Never throws: a missing key is
 * `available: false` with a detail that names the fix.
 */
export function resolveCredential(source: CredentialSource, provider?: ProviderConfig, ctx: CredentialEnv = {}): ResolvedCredential {
  const env = ctx.env ?? process.env;
  const home = ctx.home ?? os.homedir();
  const warnings: string[] = [];
  switch (source.kind) {
    case "env": {
      const value = env[source.name]?.trim();
      if (!value) return { available: false, detail: `$${source.name} (not set)`, warnings };
      return { available: true, detail: `$${source.name} (set)`, masked: maskSecret(value), key: value, warnings };
    }
    case "file": {
      const file = path.resolve(expandHome(source.path, home));
      if (!existsSync(file)) return { available: false, detail: `file ${file} (missing)`, warnings };
      let value: string;
      try {
        value = readFileSync(file, "utf8").trim();
      } catch (err) {
        return { available: false, detail: `file ${file} (unreadable: ${err instanceof Error ? err.message : String(err)})`, warnings };
      }
      if (!value) return { available: false, detail: `file ${file} (empty)`, warnings };
      if (process.platform !== "win32") {
        try {
          const mode = statSync(file).mode & 0o777;
          if (mode & 0o077) warnings.push(`${file} is readable by other users (mode ${mode.toString(8)}) — chmod 600`);
        } catch {
          /* ignore */
        }
      }
      return { available: true, detail: `file ${file}`, masked: maskSecret(value), key: value, warnings };
    }
    case "inline":
      warnings.push("inline credential in a settings file — prefer an env var or a key file (0600) outside the repo");
      if (!source.value.trim()) return { available: false, detail: "inline (empty)", warnings };
      return { available: true, detail: "inline value in settings", masked: maskSecret(source.value), key: source.value.trim(), warnings };
    case "harness":
      return harnessStatus(source.harness, provider, ctx);
  }
}

/** Public view of a credential (no key). */
export function credentialStatus(source: CredentialSource, provider?: ProviderConfig, ctx: CredentialEnv = {}): CredentialStatus {
  const { key: _key, ...status } = resolveCredential(source, provider, ctx);
  return status;
}
