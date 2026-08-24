import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { getCliPath, getRepoRoot, getDbPath } from '../../../lib/agent-eval-paths';

export const dynamic = 'force-dynamic';

type JobStatus = 'running' | 'done' | 'error';

interface Job {
  id: string;
  status: JobStatus;
  log: string;
  exitCode: number | null;
  startedAt: string;
  finishedAt: string | null;
  projectPath: string;
  evalsDir: string;
  runIds: string[];
  error?: string;
}

// Module-level job registry. Persists for the lifetime of the dashboard
// server process, which is sufficient for a local single-user dashboard.
const jobs = new Map<string, Job>();

function existingRunIds(): Set<string> {
  try {
    const db = new Database(getDbPath(), { readonly: true });
    try {
      const rows = db.prepare('SELECT run_id FROM runs').all() as { run_id: string }[];
      return new Set(rows.map((r) => r.run_id));
    } finally {
      db.close();
    }
  } catch {
    return new Set();
  }
}

export async function POST(request: NextRequest) {
  let body: { projectPath?: string; projectName?: string; evalsDir?: string; agent?: string; tag?: string; spec?: string; case?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const rawProject = (body.projectPath ?? '').trim();
  if (!rawProject) {
    return NextResponse.json({ error: 'projectPath is required' }, { status: 400 });
  }
  const projectPath = resolve(rawProject);
  if (!existsSync(projectPath) || !statSync(projectPath).isDirectory()) {
    return NextResponse.json({ error: `Not a directory: ${projectPath}` }, { status: 400 });
  }

  const evalsDir = body.evalsDir?.trim()
    ? resolve(body.evalsDir.trim())
    : join(projectPath, 'evals');
  if (!existsSync(evalsDir) || !statSync(evalsDir).isDirectory()) {
    return NextResponse.json(
      { error: `Evals directory not found: ${evalsDir}` },
      { status: 400 },
    );
  }

  const args = [
    getCliPath(),
    'run',
    '--project-dir',
    projectPath,
    '--evals-dir',
    evalsDir,
  ];
  if (body.projectName?.trim()) args.push('--project-name', body.projectName.trim());
  if (body.agent?.trim()) args.push('--agent', body.agent.trim());
  if (body.tag?.trim()) args.push('--tag', body.tag.trim());
  if (body.spec?.trim()) args.push('--spec', body.spec.trim());
  if (body.case?.trim()) args.push('--case', body.case.trim());

  const before = existingRunIds();
  const id = randomUUID();
  const job: Job = {
    id,
    status: 'running',
    log: '',
    exitCode: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    projectPath,
    evalsDir,
    runIds: [],
  };
  jobs.set(id, job);

  const child = spawn(process.execPath, args, {
    cwd: getRepoRoot(),
    env: { ...process.env, AGENT_EVAL_DB: getDbPath() },
  });

  child.stdout.on('data', (d: Buffer) => { job.log += d.toString(); });
  child.stderr.on('data', (d: Buffer) => { job.log += d.toString(); });
  child.on('error', (err) => {
    job.status = 'error';
    job.error = err.message;
    job.finishedAt = new Date().toISOString();
  });
  child.on('close', (code) => {
    job.exitCode = code;
    job.finishedAt = new Date().toISOString();
    const after = existingRunIds();
    job.runIds = [...after].filter((rid) => !before.has(rid));
    if (job.status !== 'error') {
      job.status = code === 0 ? 'done' : 'error';
    }
  });

  return NextResponse.json({ jobId: id, status: job.status }, { status: 202 });
}

export function GET(request: NextRequest) {
  const jobId = request.nextUrl.searchParams.get('jobId');
  if (!jobId) {
    return NextResponse.json({ error: 'jobId is required' }, { status: 400 });
  }
  const job = jobs.get(jobId);
  if (!job) {
    return NextResponse.json({ error: 'Job not found' }, { status: 404 });
  }
  return NextResponse.json(job);
}
