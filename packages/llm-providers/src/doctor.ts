import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { looksLikeSecret } from "./mask.js";
import type { ResolvedSettings } from "./resolve.js";
import { expandHome } from "./settings.js";

export interface DoctorFinding {
  level: "ok" | "warn" | "error";
  provider?: string;
  role?: string;
  message: string;
}

export interface DoctorOptions {
  /** Extra files to scan for raw keys (e.g. `graph.json`, `atlas-runtime.json`, log files). */
  scanFiles?: string[];
  home?: string;
}

function isInside(file: string, dir: string): boolean {
  const rel = path.relative(dir, file);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function gitignored(projectRoot: string, file: string): boolean {
  const gi = path.join(projectRoot, ".gitignore");
  if (!existsSync(gi)) return false;
  const rel = path.relative(projectRoot, file).split(path.sep).join("/");
  const patterns = readFileSync(gi, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  return patterns.some((p) => {
    if (p.startsWith("!")) return false;
    const anchored = p.startsWith("/") || p.slice(0, -1).includes("/");
    const clean = p.replace(/^\//, "").replace(/\/$/, "");
    const re = globToRegExp(clean);
    if (anchored) return re.test(rel) || rel.split("/").some((_, i, segs) => re.test(segs.slice(0, i + 1).join("/")));
    // unanchored: matches any path segment (file or ancestor directory)
    return rel.split("/").some((seg) => re.test(seg));
  });
}

/** Minimal gitignore glob → RegExp (`*`, `**`, `?`); enough for key files and output dirs. */
function globToRegExp(glob: string): RegExp {
  let out = "^";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      out += ".*";
      i++;
      if (glob[i + 1] === "/") i++;
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$");
}

/**
 * Security / sanity checks: inline keys, key files inside the repo or world-readable, unavailable credentials for
 * bound roles, roles bound to unknown providers, raw keys in output files, broken settings files.
 */
export function doctor(resolved: ResolvedSettings, options: DoctorOptions = {}): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  const home = options.home ?? process.env.HOME ?? process.env.USERPROFILE ?? "";
  for (const file of [resolved.files.user, resolved.files.project, ...resolved.files.extended]) {
    if (file.error) out.push({ level: "error", message: file.error });
  }
  for (const w of resolved.warnings) if (!out.some((f) => f.message === w)) out.push({ level: "warn", message: w });

  const boundProviders = new Set(Object.values(resolved.roles).map((r) => r.provider));
  for (const p of resolved.providers) {
    const bound = boundProviders.has(p.id);
    const c = p.credential;
    if (c.kind === "inline") out.push({ level: "warn", provider: p.id, message: `inline API key in settings (${p.origin.layer}${p.origin.source ? ` ${p.origin.source}` : ""}) — move it to an env var or a key file with mode 600` });
    if (c.kind === "file") {
      const file = path.resolve(expandHome(c.path, home || undefined));
      if (isInside(file, resolved.projectRoot) && !gitignored(resolved.projectRoot, file)) out.push({ level: "error", provider: p.id, message: `key file ${file} is inside the project and not gitignored — it will end up in the repo` });
    }
    if (p.origin.layer === "project" && c.kind === "inline") out.push({ level: "error", provider: p.id, message: `inline key in the PROJECT settings file ${p.origin.source ?? ""} — keep keys out of project files` });
    // Status warnings (missing binary, loose file mode) only matter for providers a role actually uses.
    if (bound) for (const w of p.status.warnings) if (!out.some((f) => f.message === w)) out.push({ level: "warn", provider: p.id, message: w });
    if (bound && !p.status.available) out.push({ level: "error", provider: p.id, message: `used by ${Object.values(resolved.roles).filter((r) => r.provider === p.id).map((r) => r.role).join(", ")} but no credential: ${p.status.detail}` });
    else if (bound) out.push({ level: "ok", provider: p.id, message: `credential ${p.status.detail}` });
  }
  for (const r of Object.values(resolved.roles)) {
    if (!resolved.providers.some((p) => p.id === r.provider)) out.push({ level: "error", role: r.role, message: `bound to unknown provider "${r.provider}"` });
    else if (!r.model && resolved.providers.find((p) => p.id === r.provider)?.type !== "harness") out.push({ level: "error", role: r.role, message: `no model (provider ${r.provider} has no defaultModel)` });
  }
  for (const f of options.scanFiles ?? []) {
    if (!existsSync(f)) continue;
    try {
      if (looksLikeSecret(readFileSync(f, "utf8"))) out.push({ level: "error", message: `${f} contains something that looks like an API key` });
    } catch {
      /* unreadable */
    }
  }
  if (!out.some((f) => f.level !== "ok")) out.push({ level: "ok", message: "no problems found" });
  return out;
}
