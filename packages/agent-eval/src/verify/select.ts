import { execFile } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { loadEvalSpec } from '../eval/spec-loader.js';
import { stripEvalSuffix, suiteNameFromSpec } from '../eval/suite.js';

/**
 * Which eval suites a verification should run: the ones named, the ones changed in git (new files, edits, since a ref),
 * or the ones that never ran for this project. A suite = one `*.eval.yaml` file; its name is the file stem.
 */

export interface SuiteFile {
  suite: string;
  file: string;
  caseIds: string[];
}

export interface SuiteListing {
  suites: SuiteFile[];
  /** Files that could not be read (invalid YAML / schema): listed, never silently skipped. */
  broken: Array<{ file: string; error: string }>;
}

export function listSuites(evalsDir: string): SuiteListing {
  const suites: SuiteFile[] = [];
  const broken: SuiteListing['broken'] = [];
  for (const entry of readdirSync(evalsDir).sort()) {
    if (!/\.eval\.ya?ml$/i.test(entry)) continue;
    const file = join(evalsDir, entry);
    try {
      const spec = loadEvalSpec(file);
      suites.push({ suite: suiteNameFromSpec(spec), file, caseIds: spec.test_cases.map((c) => c.id) });
    } catch (err) {
      broken.push({ file, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { suites, broken };
}

function git(cwd: string, args: string[]): Promise<string | undefined> {
  return new Promise((done) => {
    execFile('git', args, { cwd, timeout: 15_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (err, stdout) => done(err ? undefined : stdout));
  });
}

/**
 * A path as a comparable key: symlinks resolved (so `/var` and `/private/var` on macOS are one path) and case-folded
 * (the filesystems git may report on are usually case-insensitive). Falls back to the resolved path when the file is
 * gone (deleted in the working tree), so it never throws.
 *
 * `realpathSync.native` and not `realpathSync`: the JS version walks the path component by component and keeps the
 * name it was given, so on Windows a path addressed by its 8.3 short name (`C:\Users\RUNNER~1\…`) stays short while git
 * reports the same directory by its long name (`C:\Users\runneradmin\…`). The native call canonicalises through the OS,
 * so both sides end up as the same path and the comparison holds.
 */
function pathKey(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync.native(abs).toLowerCase();
  } catch {
    return abs.toLowerCase();
  }
}

/**
 * Eval files that are new or modified in the working tree, plus (with `since`) the ones changed in commits after that ref.
 * Returns undefined when the evals directory is not inside a git repository (the caller says so instead of guessing).
 */
export async function changedSuiteFiles(evalsDir: string, since?: string): Promise<Set<string> | undefined> {
  const top = (await git(evalsDir, ['rev-parse', '--show-toplevel']))?.trim();
  if (!top) return undefined;
  const files = new Set<string>();
  const add = (out: string | undefined, fromRoot: boolean): void => {
    for (const line of (out ?? '').split(/\r?\n/)) {
      const name = line.trim();
      if (!name) continue;
      const abs = resolve(fromRoot ? top : evalsDir, name);
      if (/\.eval\.ya?ml$/i.test(abs)) files.add(abs);
    }
  };
  // `status --porcelain` lines look like "XY path" (the path is relative to the repository root)
  const status = await git(evalsDir, ['status', '--porcelain', '--untracked-files=all', '--', '.']);
  add((status ?? '').split(/\r?\n/).map((l) => l.slice(3).replace(/^"|"$/g, '')).join('\n'), true);
  if (since) add(await git(evalsDir, ['diff', '--name-only', `${since}`, '--', '.']), true);
  return files;
}

/** Suites (by name) selected by `--changed`. */
export async function selectChanged(evalsDir: string, listing: SuiteListing, since?: string): Promise<{ suites: SuiteFile[]; note?: string }> {
  const changed = await changedSuiteFiles(evalsDir, since);
  if (!changed) return { suites: [], note: `the evals directory is not inside a git repository, so "changed" cannot be told: ${evalsDir}` };
  const set = new Set([...changed].map(pathKey));
  return { suites: listing.suites.filter((s) => set.has(pathKey(s.file))) };
}

/** Suites by name (file stem, with or without `.eval.yaml`). */
export function selectNamed(listing: SuiteListing, names: string[]): { suites: SuiteFile[]; unknown: string[] } {
  const suites: SuiteFile[] = [];
  const unknown: string[] = [];
  for (const raw of names) {
    const want = stripEvalSuffix(basename(raw));
    const hit = listing.suites.find((s) => s.suite === want);
    if (hit) suites.push(hit);
    else unknown.push(raw);
  }
  return { suites, unknown };
}

export const evalsDirExists = (dir: string): boolean => existsSync(dir);
