import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { existsSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { getCliPath, getRepoRoot, getDbPath } from '../../../lib/agent-eval-paths';
import { startEvalJob, getJob, listJobs, cancelJob } from '../../../lib/run-jobs';
import { existingAllowedProject, projectEvalsDir } from '../../../lib/allowed-project';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let body: { projectPath?: string; projectName?: string; evalsDir?: string; agent?: string; tag?: string; spec?: string; case?: string; ref?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const rawProject = (body.projectPath ?? '').trim();
  if (!rawProject) {
    return NextResponse.json({ error: 'projectPath is required' }, { status: 400 });
  }
  const projectPath = existingAllowedProject(rawProject);
  if (!projectPath) {
    return NextResponse.json({ error: `Not an allowlisted project directory: ${resolve(rawProject)}` }, { status: 400 });
  }
  if (!existsSync(projectPath) || !statSync(projectPath).isDirectory()) {
    return NextResponse.json({ error: `Not a directory: ${projectPath}` }, { status: 400 });
  }

  const evalsDir = body.evalsDir?.trim()
    ? resolve(body.evalsDir.trim())
    : projectEvalsDir(projectPath); // `evalsDir` from agent-eval.projects.json, else <project>/evals
  if (!existsSync(evalsDir) || !statSync(evalsDir).isDirectory()) {
    return NextResponse.json(
      { error: `Evals directory not found: ${evalsDir}` },
      { status: 400 },
    );
  }

  // One Run-tab click = one run (#50), whatever the spec count. The batch id is
  // minted once per invocation here and passed to the CLI, which stamps it on
  // every run row it writes — so 20 specs still produce a single run in the UI.
  const jobId = randomUUID();
  const args = [
    getCliPath(),
    'run',
    '--project-dir',
    projectPath,
    '--evals-dir',
    evalsDir,
    '--job-id',
    jobId,
  ];
  if (body.projectName?.trim()) args.push('--project-name', body.projectName.trim());
  if (body.agent?.trim()) args.push('--agent', body.agent.trim());
  if (body.tag?.trim()) args.push('--tag', body.tag.trim());
  if (body.spec?.trim()) args.push('--spec', body.spec.trim());
  if (body.case?.trim()) args.push('--case', body.case.trim());
  // A ref run needs its own worktree (the CLI enforces `--isolation worktree` for --ref), and that
  // is the whole point: evaluate another branch without switching the project's checkout (#35).
  if (body.ref?.trim()) args.push('--ref', body.ref.trim(), '--isolation', 'worktree');

  const job = startEvalJob({
    projectPath,
    evalsDir,
    jobId,
    args,
    repoRoot: getRepoRoot(),
    env: { ...process.env, AGENT_EVAL_DB: getDbPath() },
  });

  return NextResponse.json({ jobId: job.id, status: job.status, progress: job.progress }, { status: 202 });
}

export function GET(request: NextRequest) {
  const jobId = request.nextUrl.searchParams.get('jobId');
  if (!jobId) {
    return NextResponse.json({ jobs: listJobs() });
  }
  const job = getJob(jobId);
  if (!job) {
    return NextResponse.json({ error: 'Job not found' }, { status: 404 });
  }
  return NextResponse.json(job);
}

export function DELETE(request: NextRequest) {
  const jobId = request.nextUrl.searchParams.get('jobId');
  if (!jobId) {
    return NextResponse.json({ error: 'jobId is required' }, { status: 400 });
  }
  try {
    const job = cancelJob(jobId);
    return NextResponse.json(job);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /not found/i.test(message) ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
