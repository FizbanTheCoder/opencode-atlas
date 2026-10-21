import { extractJson, type LlmClient } from 'llm-providers';
import type { Edit, EditOp } from './document.js';
import type { Reflect, ReflectInput } from './loop.js';
import { hashKey, type ResultCache } from './cache.js';

/**
 * The optimizer's side (F5, F7): turns failed runs into a short list of edits to the document. Adapted from SkillOpt's analyst
 * prompt (MIT). The feedback it sees is **semantic only** — what behaviour was missing, never the pattern or string a check looks
 * for — because an optimizer shown the verifier learns to emit the verifier's string, not to do the task (reward hacking).
 */

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

export function buildReflectPrompt(input: ReflectInput): string {
  const fail = input.failures
    .map((f, i) => [`### Failed run ${i + 1}`, `Task: ${clip(f.task.prompt, 600)}`, `Agent reply (start): ${clip(f.score.output, 600) || '(empty)'}`, `Not satisfied:`, ...(f.score.failures.length ? f.score.failures.map((x) => `- ${clip(x, 300)}`) : ['- the reply did not meet the task criteria'])].join('\n'))
    .join('\n\n');
  const ok = input.successes.slice(0, 3).map((s) => `- ${clip(s.task.prompt, 160)}`).join('\n');
  return `You improve an instruction document (a skill or an agent definition) that a language model follows. The model is fixed; only this document can change.

## Current document
${input.doc}

## Runs that failed
${fail}
${ok ? `\n## Tasks that already work (do not break them)\n${ok}\n` : ''}
## Your job
Find the most common, systematic gaps behind the failures and fix them with at most ${input.budget} edits. Rules:
- Edits must generalise to similar tasks; never hardcode values from one task.
- Patch gaps only; do not repeat what the document already says. Prefer replacing a vague rule over adding a second one.
- Do not touch text between ${'<!-- LOCKED_START -->'} and ${'<!-- LOCKED_END -->'}, and never edit a YAML frontmatter block.
- Keep the document short. Remove or merge before you add.

Reply with ONLY a JSON object, no fences:
{"edits":[{"op":"append","content":"..."},{"op":"insert_after","target":"<exact existing text>","content":"..."},{"op":"replace","target":"<exact existing text>","content":"..."},{"op":"delete","target":"<exact existing text>"}]}
An empty "edits" list is fine when no change is warranted.`;
}

const OPS: ReadonlySet<string> = new Set<EditOp>(['append', 'insert_after', 'replace', 'delete']);

/** Accepts the object or a bare array; drops anything that is not a well-formed edit. */
export function parseEdits(raw: unknown): Edit[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['edits'] : undefined;
  if (!Array.isArray(list)) return [];
  const out: Edit[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const op = typeof o['op'] === 'string' ? o['op'].trim().toLowerCase() : '';
    if (!OPS.has(op)) continue;
    out.push({ op: op as EditOp, ...(typeof o['target'] === 'string' ? { target: o['target'] } : {}), ...(typeof o['content'] === 'string' ? { content: o['content'] } : {}) });
  }
  return out;
}

/** A `Reflect` backed by an llm-providers client (the `optimize` role). One retry with a firmer instruction when the reply is not JSON. */
export function llmReflector(client: LlmClient): Reflect {
  return async (input) => {
    const prompt = buildReflectPrompt(input);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await client.complete({ messages: [{ role: 'user', content: attempt === 0 ? prompt : `${prompt}\n\nYour previous reply was not valid JSON. Reply with ONLY the JSON object.` }], temperature: 0.3, maxTokens: 4096 });
      if (res.stopReason === 'refusal' || res.stopReason === 'error') throw new Error(`optimizer ${res.provider}/${res.model}: ${res.stopReason}${res.stopDetail ? ` (${res.stopDetail})` : ''}`);
      const raw = res.json !== undefined ? res.json : extractJson(res.text);
      if (raw !== undefined && raw !== null) return parseEdits(raw);
    }
    return [];
  };
}

/**
 * The optimizer's reply is saved under everything it was asked (document, failures, budget, which optimizer). A run that is resumed
 * therefore meets the same candidate at the same step, and the executions saved for it are reused. An empty answer (no edit, or a
 * reply that could not be read) is not saved: it is asked again.
 */
export function cachedReflector(inner: Reflect, cache: ResultCache, context: string): Reflect {
  return async (input) => {
    const key = hashKey('reflect', context, input.doc, input.budget, input.failures.map((f) => [f.task.id, f.score.output, f.score.failures]), input.successes.map((s) => s.task.id));
    const hit = cache.get<Edit[]>('reflect', key);
    if (hit) return hit;
    const edits = await inner(input);
    if (edits.length > 0) cache.set('reflect', key, edits);
    return edits;
  };
}
