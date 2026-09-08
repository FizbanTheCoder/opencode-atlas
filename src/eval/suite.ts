import type { EvalSpec } from '../types.js';

/** Strip the `.eval.yaml` / `.eval.yml` suffix for suite-name comparisons. */
export function stripEvalSuffix(value: string): string {
  return value.replace(/\.eval\.ya?ml$/i, '');
}

/**
 * Stable identity for an eval YAML file (the test suite).
 * Prefer the source filename stem so two specs that share an agent/skill
 * remain distinct in the dashboard.
 */
export function suiteNameFromSpec(spec: EvalSpec): string {
  if (spec.sourceFile) return stripEvalSuffix(spec.sourceFile);
  return declaredTargetName(spec);
}

/**
 * Human-readable target this spec exercises (agent, skill, or command).
 * Used for progress labels and the `runs.agent` column fallback.
 */
export function declaredTargetName(spec: EvalSpec): string {
  if (spec.mode === 'command' && spec.command) return spec.command;
  if (spec.mode === 'skill' && spec.skill) return spec.skill;
  return spec.agent ?? spec.skill ?? spec.command ?? 'unknown';
}

/** Progress / CLI label: suite file when known, otherwise the declared target. */
export function specLabel(spec: EvalSpec): string {
  return suiteNameFromSpec(spec);
}

export type TargetKind = 'agent' | 'skill' | 'command' | 'unknown';

export interface DeclaredTarget {
  kind: TargetKind;
  name: string;
  mode?: EvalSpec['mode'];
  parent?: string;
}

export type SpecTargetFields = Pick<EvalSpec, 'agent' | 'skill' | 'command' | 'mode' | 'parent'>;

/** Kind + name of what the spec is evaluating, independent of the suite file. */
export function declaredTarget(spec: SpecTargetFields): DeclaredTarget {
  if (spec.mode === 'command' && spec.command) {
    return { kind: 'command', name: spec.command, mode: spec.mode, parent: spec.parent };
  }
  if (spec.mode === 'skill' && spec.skill) {
    return { kind: 'skill', name: spec.skill, mode: spec.mode };
  }
  if (spec.agent) {
    return { kind: 'agent', name: spec.agent, mode: spec.mode, parent: spec.parent };
  }
  if (spec.skill) return { kind: 'skill', name: spec.skill, mode: spec.mode };
  if (spec.command) return { kind: 'command', name: spec.command, mode: spec.mode };
  return { kind: 'unknown', name: 'unknown', mode: spec.mode };
}

/** Compact label like `skill:gauge-code-guard` or `agent:test-wizard (via parent)`. */
export function formatDeclaredTarget(spec: SpecTargetFields): string {
  const t = declaredTarget(spec);
  if (t.kind === 'unknown') return 'unknown';
  const via = t.parent ? ` via ${t.parent}` : '';
  return `${t.kind}:${t.name}${via}`;
}
