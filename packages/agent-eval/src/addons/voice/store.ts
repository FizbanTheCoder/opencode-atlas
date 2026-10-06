import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { projectKey } from '../../sessions/store.js';
import type { VoiceRunResult } from './run.js';

/**
 * Runs of the voice add-on live beside the eval DB, not in the project: `<db dir>/agent-eval.voice/<projectKey>/<runId>/`
 * (report.json / report.md / report.html + inputs/ + replies/ audio). Delete the directory to forget everything.
 */

export function resolveVoiceDir(opts: { env?: NodeJS.ProcessEnv; dbPath: string }): string {
  const env = opts.env ?? process.env;
  const fromEnv = env['AGENT_EVAL_VOICE']?.trim();
  return fromEnv ? resolve(fromEnv) : join(dirname(resolve(opts.dbPath)), 'agent-eval.voice');
}

export const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;

export function newRunId(specName: string, now: Date = new Date()): string {
  const safe = specName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'run';
  return `${safe}-${now.toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
}

export function runDir(dir: string, project: string, runId: string): string {
  if (!RUN_ID_RE.test(runId)) throw new Error(`invalid run id "${runId.slice(0, 40)}"`);
  return join(dir, projectKey(project), runId);
}

export interface RunHeader {
  id: string;
  name: string;
  startedAt: string;
  provider: string;
  judge: boolean;
  agent: string;
  summary: VoiceRunResult['summary'];
}

export function listRuns(dir: string, project: string): RunHeader[] {
  const base = join(dir, projectKey(project));
  if (!existsSync(base)) return [];
  const out: RunHeader[] = [];
  for (const id of readdirSync(base)) {
    if (!RUN_ID_RE.test(id)) continue;
    try {
      const r = JSON.parse(readFileSync(join(base, id, 'report.json'), 'utf-8')) as VoiceRunResult;
      out.push({ id, name: r.name, startedAt: r.startedAt, provider: r.provider, judge: r.judge, agent: r.agent, summary: r.summary });
    } catch {
      // a run without a readable report (interrupted) is not listed
    }
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** The report with audio paths made relative to the run (the browser asks for them through `audioFile`). */
export function readRun(dir: string, project: string, runId: string): (VoiceRunResult & { id: string }) | undefined {
  const root = runDir(dir, project, runId);
  const file = join(root, 'report.json');
  if (!existsSync(file)) return undefined;
  const r = JSON.parse(readFileSync(file, 'utf-8')) as VoiceRunResult;
  return { ...r, id: runId, outDir: root };
}

/** Resolves `inputs/x.wav` / `replies/y.wav` of a run; refuses anything outside the run directory or not a .wav. */
export function audioFile(dir: string, project: string, runId: string, relPath: string): string | undefined {
  const root = resolve(runDir(dir, project, runId));
  const file = resolve(root, relPath);
  if (!file.startsWith(root + sep) || extname(file).toLowerCase() !== '.wav') return undefined;
  const top = file.slice(root.length + 1).split(sep)[0];
  if (top !== 'inputs' && top !== 'replies') return undefined; // recordings referenced by a spec live elsewhere and are not served
  return existsSync(file) && statSync(file).isFile() ? file : undefined;
}

export function deleteRun(dir: string, project: string, runId: string): boolean {
  const root = runDir(dir, project, runId);
  if (!existsSync(root)) return false;
  rmSync(root, { recursive: true, force: true });
  return true;
}

export const ensureDir = (p: string): void => {
  mkdirSync(p, { recursive: true });
};
