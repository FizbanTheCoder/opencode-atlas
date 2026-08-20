import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { projectFilter } from '../../../lib/project-filter';
import { getRepoRoot } from '../../../lib/agent-eval-paths';

export const dynamic = 'force-dynamic';

const execFileAsync = promisify(execFile);
const DB_PATH = process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db';

/** Live current branch of the git repo at `dir`, or null. */
async function currentBranch(dir: string): Promise<string | null> {
  if (!existsSync(dir)) return null;
  try {
    const { stdout } = await execFileAsync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = stdout.trim();
    return branch && branch !== 'HEAD' ? branch : null;
  } catch {
    return null;
  }
}

/**
 * List the git branches that have recorded runs (optionally scoped to a
 * project), plus the live current branch of that project's repo so the UI can
 * offer "the branch I'm on now".
 */
export async function GET(request: NextRequest) {
  const project = request.nextUrl.searchParams.get('project');
  try {
    const db = new Database(DB_PATH, { readonly: true });
    const pf = projectFilter(project);
    const where = pf.clause ? `WHERE ${pf.clause} AND git_branch IS NOT NULL` : 'WHERE git_branch IS NOT NULL';
    const rows = db
      .prepare(`SELECT DISTINCT git_branch FROM runs ${where} ORDER BY git_branch`)
      .all(...pf.params) as { git_branch: string }[];
    db.close();

    const branches = rows.map((r) => r.git_branch);

    // Resolve the live current branch of the selected project (or the repo root).
    const dir = project && project !== 'all' && project !== 'unassigned' ? project : getRepoRoot();
    const current = await currentBranch(dir);

    return NextResponse.json({ branches, current });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
