import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import fg from "fast-glob";
import type { AtlasConfig } from "../config.js";

export type FileRole = "agent" | "skill" | "skill-misplaced" | "command" | "plugin" | "script" | "tool" | "instruction";

export interface ScannedFile {
  role: FileRole;
  absPath: string;
  /** posix, relative to project root */
  relPath: string;
}

export interface OpenCodeConfigFile {
  relPath: string;
  data: Record<string, unknown>;
  error?: string;
}

export interface ScanResult {
  root: string;
  files: ScannedFile[];
  config?: OpenCodeConfigFile;
  packageJsonPath?: string;
  packageScripts: Record<string, string>;
}

export const toPosix = (p: string): string => p.split(path.sep).join("/");

export function relPosix(root: string, abs: string): string {
  return toPosix(path.relative(root, abs));
}

/** Tolerant JSONC: strips line and block comments outside strings, plus trailing commas. */
export function parseJsonc(text: string): unknown {
  let out = "";
  let i = 0;
  let inString = false;
  let quote = "";
  while (i < text.length) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\" && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) inString = false;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  out = out.replace(/,(\s*[}\]])/g, "$1").replace(/^﻿/, "");
  return JSON.parse(out);
}

async function glob(root: string, patterns: string[], ignore: string[]): Promise<string[]> {
  if (patterns.length === 0) return [];
  const hits = await fg(patterns, { cwd: root, ignore, dot: true, onlyFiles: true, followSymbolicLinks: false, unique: true });
  return hits.map(toPosix).sort();
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/**
 * Finds every OpenCode-relevant file in `root`. Pure discovery — no parsing except opencode.json(c) and package.json,
 * which the graph builder needs for inline definitions and `npm run` resolution.
 */
export async function scanProject(rootInput: string, config: AtlasConfig): Promise<ScanResult> {
  const root = path.resolve(rootInput);
  if (!(await stat(root).then((s) => s.isDirectory()).catch(() => false))) {
    throw new Error(`not a directory: ${root}`);
  }
  const { globs } = config;
  const ignore = globs.ignore;

  const files: ScannedFile[] = [];
  const push = (role: FileRole, rels: string[]) => {
    for (const rel of rels) files.push({ role, relPath: rel, absPath: path.join(root, ...rel.split("/")) });
  };

  push("agent", await glob(root, globs.agents, ignore));
  const skillFiles = await glob(root, globs.skills, ignore);
  push("skill", skillFiles);
  const skillSet = new Set(skillFiles);
  const allSkillMd = await glob(root, [".opencode/**/SKILL.md"], ignore);
  push(
    "skill-misplaced",
    allSkillMd.filter((f) => !skillSet.has(f)),
  );
  push("command", await glob(root, globs.commands, ignore));
  push("plugin", await glob(root, globs.plugins, ignore));
  push("tool", await glob(root, globs.tools, ignore));
  const pluginSet = new Set(files.filter((f) => f.role === "plugin" || f.role === "tool").map((f) => f.relPath));
  push(
    "script",
    (await glob(root, globs.scripts, ignore)).filter((f) => !pluginSet.has(f)),
  );

  // opencode.json / opencode.jsonc (first match wins, jsonc preferred by default order)
  let configFile: OpenCodeConfigFile | undefined;
  for (const candidate of globs.config) {
    const abs = path.join(root, candidate);
    if (await isFile(abs)) {
      try {
        const data = parseJsonc(await readFile(abs, "utf8"));
        configFile = { relPath: candidate, data: (data && typeof data === "object" ? data : {}) as Record<string, unknown> };
      } catch (err) {
        configFile = { relPath: candidate, data: {}, error: err instanceof Error ? err.message : String(err) };
      }
      break;
    }
  }

  // instruction files: opencode.json `instructions` (paths or globs) + configured defaults (AGENTS.md)
  const instructionPatterns = [...globs.instructions];
  const declared = configFile?.data.instructions;
  if (Array.isArray(declared)) {
    for (const entry of declared) if (typeof entry === "string") instructionPatterns.push(toPosix(entry));
  }
  const instructionHits = new Set<string>();
  for (const pattern of instructionPatterns) {
    const hits = await glob(root, [pattern.replace(/^\.\//, "")], ignore);
    for (const h of hits) instructionHits.add(h);
  }
  push("instruction", [...instructionHits].sort());

  // package.json scripts for `npm run <x>` resolution
  let packageScripts: Record<string, string> = {};
  let packageJsonPath: string | undefined;
  const pkgAbs = path.join(root, "package.json");
  if (await isFile(pkgAbs)) {
    try {
      const pkg = JSON.parse(await readFile(pkgAbs, "utf8")) as { scripts?: Record<string, string> };
      packageScripts = pkg.scripts ?? {};
      packageJsonPath = "package.json";
    } catch {
      /* ignore broken package.json — not our file */
    }
  }

  const result: ScanResult = { root, files, packageScripts };
  if (configFile) result.config = configFile;
  if (packageJsonPath) result.packageJsonPath = packageJsonPath;
  return result;
}
