import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The command line a dashboard-started training run uses. Everything arrives from a browser, so every value is checked here: the
 * target must look like `skill:<name>`/`agent:<name>`, the dataset must be an entry of the project's datasets folder (never a path),
 * numbers are bounded, model ids are plain tokens. The result is an argv for `agent-eval train run`, never a shell string.
 */

export interface StartRequest {
  target?: unknown;
  dataset?: unknown;
  model?: unknown;
  optimizerModel?: unknown;
  optimizerProvider?: unknown;
  judgeModel?: unknown;
  judgeProvider?: unknown;
  backend?: unknown;
  workspace?: unknown;
  steps?: unknown;
  batch?: unknown;
  repeats?: unknown;
  maxRuns?: unknown;
  parallel?: unknown;
  stratify?: unknown;
  strict?: unknown;
  /** Save memory: one run at a time, waits while memory is short, rests between runs (slower). */
  lowMemory?: unknown;
  /** MB that must be free before a run starts (0 = no guard). */
  minFreeMem?: unknown;
  /** Do not reuse or save results. */
  noCache?: unknown;
}

const MODEL = /^[A-Za-z0-9][\w.\/:@+-]{0,119}$/;
const PROVIDER = /^[A-Za-z0-9][\w.-]{0,59}$/;

function int(name: string, v: unknown, min: number, max: number, fallback?: number): number | undefined {
  if (v === undefined || v === null || v === '') return fallback;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

function token(name: string, v: unknown, re: RegExp): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !re.test(v.trim())) throw new Error(`${name} is not a valid id`);
  return v.trim();
}

/** Entries (`*.eval.yaml` files and folders) of the datasets directory. */
export function datasetEntries(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((e) => /\.eval\.ya?ml$/i.test(e) || statSync(join(dir, e)).isDirectory()).sort();
}

export function buildTrainArgs(req: StartRequest, ctx: { project: string; datasetsDir: string; confirm: boolean }): string[] {
  const target = typeof req.target === 'string' ? req.target.trim() : '';
  if (!/^(skill|agent):[A-Za-z0-9][\w.-]*$/.test(target)) throw new Error('target must look like skill:<name> or agent:<name>');
  const dataset = typeof req.dataset === 'string' ? req.dataset : '';
  if (!datasetEntries(ctx.datasetsDir).includes(dataset)) throw new Error('dataset must be one of the datasets listed for the project');
  const workspace = req.workspace === undefined || req.workspace === '' ? 'auto' : req.workspace;
  if (workspace !== 'auto' && workspace !== 'minimal' && workspace !== 'full') throw new Error('workspace must be auto, minimal or full');
  const backend = req.backend === undefined || req.backend === '' ? 'opencode' : req.backend;
  if (backend !== 'opencode' && backend !== 'copilot' && backend !== 'claude') throw new Error('backend must be opencode, copilot or claude');

  const args = ['train', 'run', '--project-dir', ctx.project, '--target', target, '--dataset', join(ctx.datasetsDir, dataset), '--backend', backend as string, '--workspace', workspace as string];
  const model = token('model', req.model, MODEL);
  if (model) args.push('--model', model);
  for (const [flag, v, re] of [['--optimizer-provider', req.optimizerProvider, PROVIDER], ['--optimizer-model', req.optimizerModel, MODEL], ['--judge-provider', req.judgeProvider, PROVIDER], ['--judge-model', req.judgeModel, MODEL]] as const) {
    const t = token(flag, v, re);
    if (t) args.push(flag, t);
  }
  const numbers: Array<[string, string, number | undefined]> = [
    ['--steps', 'steps', int('steps', req.steps, 0, 20, 5)],
    ['--batch', 'batch', int('batch', req.batch, 1, 30, 6)],
    ['--repeats', 'repeats', int('repeats', req.repeats, 1, 5, 2)],
    ['--max-runs', 'maxRuns', int('maxRuns', req.maxRuns, 1, 2000)],
    ['--parallel', 'parallel', int('parallel', req.parallel, 1, 6, 3)],
  ];
  for (const [flag, , value] of numbers) if (value !== undefined) args.push(flag, String(value));
  const minFree = int('minFreeMem', req.minFreeMem, 0, 262144);
  if (req.lowMemory === true) args.push('--low-memory');
  if (minFree !== undefined) args.push('--min-free-mem', String(minFree));
  if (req.noCache === true) args.push('--no-cache');
  if (req.stratify === true) args.push('--stratify');
  if (req.strict === true) args.push('--strict');
  args.push(ctx.confirm ? '--yes' : '--dry-run');
  return args;
}
