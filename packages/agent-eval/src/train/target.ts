import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { TrainTarget } from './evaluate.js';

export interface TargetSpec {
  kind: 'skill' | 'agent';
  name: string;
}

/** `skill:gauge-code-guard` / `agent:questmaster` → what to train and where its document lives inside the project. */
export function parseTarget(text: string): TargetSpec {
  const m = /^(skill|agent):([A-Za-z0-9][\w.-]*)$/.exec(text.trim());
  if (!m) throw new Error(`--target must look like skill:<name> or agent:<name> (got "${text}")`);
  return { kind: m[1] as TargetSpec['kind'], name: m[2]! };
}

export function resolveTrainTarget(projectDir: string, spec: TargetSpec, wiring: 'inline' | 'installed' = 'inline'): { target: TrainTarget; absPath: string } {
  const relPath = spec.kind === 'skill' ? `.opencode/skills/${spec.name}/SKILL.md` : `.opencode/agents/${spec.name}.md`;
  const absPath = join(projectDir, relPath);
  if (!existsSync(absPath)) throw new Error(`${spec.kind} "${spec.name}" not found: ${absPath}`);
  return { target: { kind: spec.kind, name: spec.name, relPath, ...(spec.kind === 'skill' ? { wiring } : {}) }, absPath };
}
