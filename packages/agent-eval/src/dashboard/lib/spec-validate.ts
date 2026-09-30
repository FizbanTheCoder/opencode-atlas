import { parse } from 'yaml';

export interface SpecValidation {
  ok: boolean;
  errors: string[];
}

/**
 * Lightweight structural validation of an eval-spec YAML document. The CLI's
 * zod schema (src/eval/spec-loader.ts) does full validation at run time; this
 * catches the common authoring mistakes in the browser before saving.
 */
export function validateSpecContent(content: string): SpecValidation {
  let doc: unknown;
  try {
    doc = parse(content);
  } catch (e) {
    return { ok: false, errors: [`YAML parse error: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, errors: ['Spec must be a YAML mapping (object).'] };
  }

  const errors: string[] = [];
  const s = doc as Record<string, unknown>;
  const mode = typeof s['mode'] === 'string' ? (s['mode'] as string) : undefined;

  if (mode === 'skill') {
    if (typeof s['skill'] !== 'string' || !(s['skill'] as string).trim()) {
      errors.push('`skill` is required when mode is "skill".');
    }
  } else if (mode === 'command') {
    if (typeof s['command'] !== 'string' || !(s['command'] as string).trim()) {
      errors.push('`command` is required when mode is "command".');
    }
  } else if (typeof s['agent'] !== 'string' || !(s['agent'] as string).trim()) {
    errors.push('`agent` is required (or set `mode: skill` / `mode: command`).');
  }

  const tcs = s['test_cases'];
  if (!Array.isArray(tcs) || tcs.length === 0) {
    errors.push('`test_cases` must be a non-empty list.');
  } else {
    tcs.forEach((tc, i) => {
      if (!tc || typeof tc !== 'object') {
        errors.push(`test_cases[${i}] must be a mapping.`);
        return;
      }
      const t = tc as Record<string, unknown>;
      if (typeof t['id'] !== 'string' || !(t['id'] as string).trim()) {
        errors.push(`test_cases[${i}].id is required.`);
      }
      if (typeof t['prompt'] !== 'string' || !(t['prompt'] as string).trim()) {
        errors.push(`test_cases[${i}].prompt is required.`);
      }
      if (!Array.isArray(t['assert']) || (t['assert'] as unknown[]).length === 0) {
        errors.push(`test_cases[${i}].assert must be a non-empty list.`);
      }
    });
  }

  return { ok: errors.length === 0, errors };
}

const BASE_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/i;

/** Sanitize a user-provided spec name into a safe `<name>.eval.yaml` filename. */
export function specFileName(name: string): string {
  let base = name
    .trim()
    .replace(/\.eval\.ya?ml$/i, '')
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  if (!base) base = 'spec';
  return `${base}.eval.yaml`;
}

/** True when a spec name (with or without the .eval.yaml suffix) is safe. */
export function isValidSpecName(name: string): boolean {
  const base = name.trim().replace(/\.eval\.ya?ml$/i, '');
  return BASE_NAME_RE.test(base);
}
