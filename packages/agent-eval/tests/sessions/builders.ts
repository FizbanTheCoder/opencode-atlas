/**
 * Synthetic OpenCode exports for the session tests (S24). They reproduce the *shape* of `opencode export` JSON and of the TUI
 * markdown export — no real session content.
 */
type Obj = Record<string, unknown>;

export const T0 = 1_790_000_000_000;

export interface ToolSpec {
  tool: string;
  input?: Obj;
  output?: string;
  status?: 'completed' | 'error';
  startOffset?: number;
  durationMs?: number;
  child?: string;
}

export interface MsgSpec {
  role: 'user' | 'assistant';
  agent?: string;
  text?: string;
  reasoning?: string;
  tools?: ToolSpec[];
  offsetMs?: number;
  durationMs?: number;
  tokens?: Partial<{ input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number }>;
  cost?: number;
  finish?: string;
  error?: Obj;
}

export function task(subagent: string, prompt: string, output: string, extra: Partial<ToolSpec> = {}): ToolSpec {
  return { tool: 'task', input: { description: `call ${subagent}`, subagent_type: subagent, prompt }, output: `<task id="${extra.child ?? 'ses_child'}" state="completed">\n<task_result>\n${output}\n</task_result>\n</task>`, ...extra };
}

export function jsonExport(id: string, messages: MsgSpec[], info: Obj = {}): Obj {
  let clock = T0;
  const msgs = messages.map((m, i) => {
    const created = T0 + (m.offsetMs ?? clock - T0);
    const completed = created + (m.durationMs ?? 1000);
    clock = completed;
    const tokens = { input: 100, output: 50, reasoning: 0, cacheRead: 0, cacheWrite: 0, ...m.tokens };
    const parts: Obj[] = [];
    if (m.role === 'assistant') parts.push({ type: 'step-start', id: `s${i}a` });
    if (m.reasoning) parts.push({ type: 'reasoning', text: m.reasoning, time: { start: created, end: created + 5 }, id: `r${i}` });
    (m.tools ?? []).forEach((t, n) => {
      const start = created + (t.startOffset ?? 100 * (n + 1));
      parts.push({
        type: 'tool',
        tool: t.tool,
        callID: `call_${i}_${n}`,
        id: `p${i}_${n}`,
        state: {
          status: t.status ?? 'completed',
          input: t.input ?? {},
          output: t.output ?? '',
          title: `${t.tool} call`,
          metadata: t.child ? { sessionId: t.child } : {},
          time: { start, end: start + (t.durationMs ?? 200) },
        },
      });
    });
    if (m.text !== undefined) parts.push({ type: 'text', text: m.text, id: `t${i}` });
    if (m.role === 'assistant') {
      parts.push({
        type: 'step-finish',
        reason: m.finish ?? ((m.tools ?? []).length ? 'tool-calls' : 'stop'),
        tokens: { total: tokens.input + tokens.output, input: tokens.input, output: tokens.output, reasoning: tokens.reasoning, cache: { read: tokens.cacheRead, write: tokens.cacheWrite } },
        cost: m.cost ?? 0.001,
        id: `s${i}f`,
      });
    }
    return {
      info: {
        id: `msg_${i}`,
        role: m.role,
        agent: m.agent ?? 'orchestrator',
        modelID: 'model-x',
        providerID: 'prov',
        time: { created, ...(m.role === 'assistant' ? { completed } : {}) },
        finish: m.role === 'assistant' ? m.finish ?? ((m.tools ?? []).length ? 'tool-calls' : 'stop') : undefined,
        tokens: { total: 0, input: tokens.input, output: tokens.output, reasoning: tokens.reasoning, cache: { read: tokens.cacheRead, write: tokens.cacheWrite } },
        cost: m.cost ?? 0.001,
        ...(m.error ? { error: m.error } : {}),
      },
      parts,
    };
  });
  return {
    info: { id, title: `Session ${id}`, agent: 'orchestrator', model: { id: 'model-x', providerID: 'prov' }, directory: 'C:/proj', time: { created: T0, updated: clock }, ...info },
    messages: msgs,
  };
}

/** A markdown export in the TUI's format. */
export function markdownExport(id: string, blocks: Array<{ role: 'user'; text: string } | { role: 'assistant'; header: string; body: string }>, created = '10/5/2026, 1:00:00 PM', updated = '10/5/2026, 1:10:00 PM'): string {
  const out = [`# Title of ${id}`, '', `**Session ID:** ${id}`, `**Created:** ${created}`, `**Updated:** ${updated}`, '', '---', ''];
  for (const b of blocks) {
    out.push(b.role === 'user' ? '## User' : `## Assistant (${b.header})`, '', b.role === 'user' ? b.text : b.body, '', '---', '');
  }
  return out.join('\n');
}

export function mdTool(name: string, input: Obj, output: string): string {
  return ['**Tool: ' + name + '**', '', '**Input:**', '```json', JSON.stringify(input, null, 2), '```', '', '**Output:**', '```', output, '```'].join('\n');
}
