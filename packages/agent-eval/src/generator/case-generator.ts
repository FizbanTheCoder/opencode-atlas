import { stringify } from 'yaml';
import { extractJson, type LlmClient, type Usage } from 'llm-providers';
import type { TestCaseDef, EvalSpec } from '../types.js';
import type { AgentDefinition } from './agent-parser.js';

/**
 * Build the prompt that asks the LLM to generate test cases from an agent definition.
 */
export function buildGenerationPrompt(definition: AgentDefinition): string {
  const sectionList = definition.sections
    .map((s) => `- ${s.title}`)
    .join('\n');

  return `You are a test case generator for AI agent evaluation.

## Agent Definition
Name: ${definition.name}
Goal: ${definition.goal}

Sections:
${sectionList}

Full definition:
${definition.fullContent}

## Task
Generate diverse test cases for this agent. For each test case produce:
- id: unique identifier (gen_tcNNN_category)
- description: what this tests
- prompt: the exact input to send to the agent
- assert: array of assertions (use types: contains, not_contains, regex, schema, trajectory, guideline-check)
- tags: array of categories (happy-path, edge-case, error-handling, subagent-delegation, constraint-enforcement, regression)

Generate 6-10 test cases covering:
1. Happy path — normal successful execution
2. Edge cases — unusual inputs, boundary conditions
3. Error handling — invalid inputs, failure scenarios
4. Subagent delegation — correct delegation patterns
5. Constraint enforcement — agent respects its own rules (cycles, limits)
6. At least 2 cases with guideline-check assertions pointing to the agent definition file

Return ONLY a JSON array of test case objects. No markdown, no explanation.`;
}

/** JSON schema handed to the client (`CompleteRequest.json`): providers that support structured output enforce it. */
export const GENERATED_CASES_SCHEMA: Record<string, unknown> = {
  type: 'array',
  items: {
    type: 'object',
    required: ['id', 'prompt', 'assert'],
    properties: {
      id: { type: 'string' },
      description: { type: 'string' },
      prompt: { type: 'string' },
      assert: { type: 'array', items: { type: 'object', required: ['type'], properties: { type: { type: 'string' } }, additionalProperties: true } },
      tags: { type: 'array', items: { type: 'string' } },
    },
    additionalProperties: true,
  },
};

/** `provider/model`, or `provider (harness default)` when the harness picked the model itself (empty model id). */
export function describeGenerator(provider: string, model: string): string {
  return model ? `${provider}/${model}` : `${provider} (harness default)`;
}

export interface GeneratedCases {
  cases: TestCaseDef[];
  /** Items the model returned that were not usable (no prompt, not an object) — reported, never silently dropped. */
  rejected: { index: number; reason: string }[];
  provider: string;
  model: string;
  usage: Usage;
  durationMs: number;
}

/**
 * Turn whatever the model returned into test cases. Accepts a bare array or an object wrapping it (`test_cases`,
 * `cases`, `tests`); fills missing `id`s (`gen_tcNNN`), defaults `assert` to `[]`, de-duplicates ids, and lists what it
 * had to reject so the caller can show it.
 */
export function normalizeGeneratedCases(raw: unknown): { cases: TestCaseDef[]; rejected: { index: number; reason: string }[] } {
  let list: unknown;
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    list = o['test_cases'] ?? o['cases'] ?? o['tests'];
  }
  if (!Array.isArray(list)) throw new Error('model did not return a JSON array of test cases');

  const cases: TestCaseDef[] = [];
  const rejected: { index: number; reason: string }[] = [];
  const seen = new Set<string>();
  list.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      rejected.push({ index, reason: 'not an object' });
      return;
    }
    const o = item as Record<string, unknown>;
    const prompt = typeof o['prompt'] === 'string' ? o['prompt'].trim() : '';
    if (!prompt) {
      rejected.push({ index, reason: 'missing prompt' });
      return;
    }
    let id = typeof o['id'] === 'string' && o['id'].trim() ? o['id'].trim() : `gen_tc${String(index + 1).padStart(3, '0')}`;
    if (seen.has(id)) {
      let n = 2;
      while (seen.has(`${id}_${n}`)) n++;
      id = `${id}_${n}`;
    }
    seen.add(id);
    const assert = Array.isArray(o['assert']) ? (o['assert'].filter((a) => a && typeof a === 'object' && typeof (a as Record<string, unknown>)['type'] === 'string') as TestCaseDef['assert']) : [];
    const tags = Array.isArray(o['tags']) ? o['tags'].filter((t): t is string => typeof t === 'string') : undefined;
    cases.push({
      id,
      ...(typeof o['description'] === 'string' ? { description: o['description'] } : {}),
      prompt,
      assert,
      ...(tags && tags.length ? { tags } : {}),
      ...(typeof o['repeats'] === 'number' ? { repeats: o['repeats'] } : {}),
      ...(typeof o['pass_threshold'] === 'number' ? { pass_threshold: o['pass_threshold'] } : {}),
    });
  });
  return { cases, rejected };
}

/**
 * Generate test cases from an agent definition through an llm-providers client bound to the `generate` role (S13):
 * OpenCode / Claude Code harness, Anthropic, OpenRouter, OpenCode Zen or any OpenAI-compatible endpoint — whatever
 * `agent-eval providers list` shows for `generate`. No `opencode serve`, no SDK. Every call lands in the usage log
 * when the client was created with `usage`.
 */
export async function generateTestCases(definition: AgentDefinition, client: LlmClient): Promise<GeneratedCases> {
  const prompt = buildGenerationPrompt(definition);
  const res = await client.complete({ messages: [{ role: 'user', content: prompt }], json: GENERATED_CASES_SCHEMA, temperature: 0.7, maxTokens: 8192 });
  const where = describeGenerator(res.provider, res.model);
  if (res.stopReason === 'refusal') throw new Error(`Test case generation failed: ${where} refused (${res.stopDetail ?? 'refusal'})`);
  if (res.stopReason === 'error') throw new Error(`Test case generation failed: ${where} error: ${res.stopDetail ?? 'unknown'}`);
  const raw = res.json !== undefined ? res.json : extractJson(res.text);
  if (raw === undefined || raw === null) {
    const head = res.text.trim().slice(0, 200).replace(/\s+/g, ' ');
    throw new Error(`Test case generation failed: ${where} did not return JSON${res.stopReason === 'max_tokens' ? ' (reply cut off at maxTokens)' : ''}: "${head}${res.text.length > 200 ? '…' : ''}"`);
  }
  let normalized: ReturnType<typeof normalizeGeneratedCases>;
  try {
    normalized = normalizeGeneratedCases(raw);
  } catch (err) {
    throw new Error(`Test case generation failed: ${where}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { ...normalized, provider: res.provider, model: res.model, usage: res.usage, durationMs: res.durationMs };
}

/** Build a complete EvalSpec from generated test cases. */
export function buildEvalSpec(
  definition: AgentDefinition,
  testCases: TestCaseDef[]
): EvalSpec {
  return {
    agent: definition.name,
    description: `Auto-generated eval for ${definition.name}`,
    test_cases: testCases,
    metrics: {
      token_budget: 80000,
      time_budget: 180,
    },
  };
}

/** Serialize EvalSpec to YAML string with generation header. */
export function serializeEvalSpec(spec: EvalSpec, generatedBy?: string): string {
  const header = [
    '# Auto-generated by agent-eval generate',
    `# Agent: ${spec.agent ?? spec.skill ?? 'unknown'}`,
    ...(generatedBy ? [`# Model: ${generatedBy}`] : []),
    `# Generated: ${new Date().toISOString()}`,
    '',
  ].join('\n');
  return header + stringify(spec);
}
