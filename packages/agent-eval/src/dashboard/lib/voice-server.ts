import { NextResponse } from 'next/server';
import { spawn, type ChildProcess } from 'node:child_process';
import { getCliPath, getDbPath, getProjectsFile, getRepoRoot } from './agent-eval-paths';
import { existingAllowedProject } from './allowed-project';
// Compiled agent-eval modules (the dashboard runs against `dist/`, which `agent-eval dashboard` keeps fresh).
import { AddonDisabledError, requireVoice, type VoiceEnv } from '../../../dist/addons/voice/service.js';
import { resolveVoiceDir } from '../../../dist/addons/voice/store.js';
import type { VoiceAddonConfig } from '../../../dist/addons/registry.js';

export interface VoiceScope {
  project: string;
  env: VoiceEnv;
  cfg: VoiceAddonConfig;
  specsDir: string;
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function voiceEnv(): VoiceEnv {
  return { projectsFile: getProjectsFile(), voiceDir: resolveVoiceDir({ dbPath: getDbPath() }) };
}

/**
 * Every voice endpoint starts here: the project must be allowlisted AND have the add-on switched on. Otherwise 403 — with the
 * add-on off the feature does not exist as far as the API is concerned.
 */
export function voiceScope(rawProject: string | null | undefined): VoiceScope | NextResponse {
  if (!rawProject) return NextResponse.json({ error: 'project is required' }, { status: 400 });
  const project = existingAllowedProject(rawProject);
  if (!project) return NextResponse.json({ error: 'Not an allowlisted project directory' }, { status: 400 });
  const env = voiceEnv();
  try {
    return { project, env, ...requireVoice(env, project) };
  } catch (e) {
    if (e instanceof AddonDisabledError) return NextResponse.json({ error: e.message, enabled: false }, { status: 403 });
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

// ---------- background runs (a spoken eval takes minutes: the dashboard starts the CLI and shows the result when it is done) ----------

export interface VoiceJob {
  id: string;
  project: string;
  spec: string;
  judge: boolean;
  status: 'running' | 'done' | 'error';
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  log: string;
}

const g = globalThis as unknown as { __voiceJobs?: Map<string, VoiceJob & { child?: ChildProcess }> };
const jobs = (g.__voiceJobs ??= new Map());
const MAX_LOG = 6000;

export function listJobs(project: string): VoiceJob[] {
  return [...jobs.values()].filter((j) => j.project === project).map(({ child: _c, ...j }) => j).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 10);
}

export function startJob(opts: { project: string; spec: string; judge: boolean; only?: string[] }): VoiceJob {
  const running = [...jobs.values()].find((j) => j.project === opts.project && j.spec === opts.spec && j.status === 'running');
  if (running) throw new Error('this spec is already running');
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const args = [getCliPath(), 'voice', 'run', opts.spec, '--project', opts.project, '--keep-going', ...(opts.judge ? [] : ['--no-judge']), ...(opts.only?.length ? ['--case', ...opts.only] : [])];
  const child = spawn(process.execPath, args, { cwd: getRepoRoot(), env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const job: VoiceJob & { child?: ChildProcess } = { id, project: opts.project, spec: opts.spec, judge: opts.judge, status: 'running', startedAt: new Date().toISOString(), finishedAt: null, exitCode: null, log: '', child };
  const append = (d: Buffer): void => {
    job.log = (job.log + d.toString()).slice(-MAX_LOG);
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  child.on('close', (code) => {
    job.status = code === 0 ? 'done' : 'error';
    job.exitCode = code;
    job.finishedAt = new Date().toISOString();
    delete job.child;
  });
  child.on('error', (e) => {
    job.status = 'error';
    job.log += `\n${e.message}`;
    job.finishedAt = new Date().toISOString();
  });
  jobs.set(id, job);
  while (jobs.size > 40) jobs.delete(jobs.keys().next().value as string);
  const { child: _x, ...pub } = job;
  return pub;
}
