import type { Session, ToolCall, Turn } from './model.js';
import { maskSecretsDeep, maskSecretsInText } from './redact.js';
import { MAX_TEXT_CHARS, MAX_TOOL_INPUT_CHARS, MAX_TOOL_OUTPUT_CHARS, cap, stableStringify } from './util.js';
import { finishSession, isObj, num, readJsonl, str, textOf, titleFrom, toMs, type Obj } from './session-build.js';

/**
 * Pi (pi-coding-agent) session: `~/.pi/agent/sessions/<project>/<time>_<id>.jsonl`. One JSON object per line:
 *   { type: "session", version, id, cwd, timestamp }            — once
 *   { type: "model_change" | "thinking_level_change", ... }     — settings
 *   { type: "message", id, parentId, message: { role: user | assistant | toolResult | system, content: [blocks], ... } }
 * The entries form a tree (`id` / `parentId`, an edit or a retry makes a branch); the conversation is the branch that ends at the last
 * entry. An assistant block is `text`, `thinking` or `toolCall { id, name, arguments }`; a `toolResult` message answers it by `toolCallId`.
 * Shapes verified against real Pi sessions (version 3 files); anything else becomes a warning, never an exception.
 */

const KNOWN_ENTRY = new Set(['session', 'message', 'model_change', 'thinking_level_change']);

/** The entries of the active branch, root first. A file whose entries have no ids (a linear log) is taken in file order. */
export function activeBranch(entries: readonly Obj[]): { branch: Obj[]; otherBranches: number } {
  const messages = entries.filter((e) => e['type'] !== 'session');
  if (messages.some((e) => typeof e['id'] !== 'string')) return { branch: messages, otherBranches: 0 };
  const byId = new Map(messages.map((e) => [e['id'] as string, e]));
  let leaf = messages[messages.length - 1];
  const out: Obj[] = [];
  const seen = new Set<string>();
  while (leaf && !seen.has(leaf['id'] as string)) {
    seen.add(leaf['id'] as string);
    out.push(leaf);
    const parent = leaf['parentId'];
    leaf = typeof parent === 'string' ? byId.get(parent) : undefined;
  }
  out.reverse();
  return { branch: out, otherBranches: messages.length - out.length };
}

function toolCallOf(block: Obj, turnIndex: number, n: number): ToolCall {
  const input = maskSecretsDeep(isObj(block['arguments']) ? block['arguments'] : {});
  const inputText = stableStringify(input);
  return { id: str(block['id']) ?? `t${turnIndex}.${n}`, tool: str(block['name']) ?? 'unknown', status: 'pending', input, inputText: cap(inputText, MAX_TOOL_INPUT_CHARS), inputChars: inputText.length, outputText: '', outputChars: 0 };
}

export function parsePiJsonl(text: string): Session {
  const { entries, skipped } = readJsonl(text);
  const header = entries.find((e) => e['type'] === 'session');
  if (!header || typeof header['cwd'] !== 'string') throw new Error('not a Pi session (no "session" header line with a cwd)');
  const warnings: string[] = [];
  if (skipped) warnings.push(`${skipped} line(s) were not valid JSON and were ignored`);
  const unknown = new Set(entries.map((e) => str(e['type']) ?? '?').filter((t) => !KNOWN_ENTRY.has(t)));
  if (unknown.size) warnings.push(`unrecognised entry types ignored: ${[...unknown].join(', ')}`);
  const { branch, otherBranches } = activeBranch(entries);
  if (otherBranches > 0) warnings.push(`${otherBranches} entr${otherBranches === 1 ? 'y' : 'ies'} on other branches of the session tree were left out (only the active conversation is read)`);

  const turns: Turn[] = [];
  const callIndex = new Map<string, ToolCall>();
  let provider: string | undefined;
  let modelId: string | undefined;
  for (const e of branch) {
    if (e['type'] === 'model_change') {
      provider = str(e['provider']) ?? provider;
      modelId = str(e['modelId']) ?? modelId;
      continue;
    }
    if (e['type'] !== 'message' || !isObj(e['message'])) continue;
    const m = e['message'];
    const role = m['role'];
    const at = toMs(m['timestamp']) ?? toMs(e['timestamp']);
    if (role === 'user' || role === 'assistant') {
      const index = turns.length;
      const content = Array.isArray(m['content']) ? m['content'].filter(isObj) : [];
      const calls: ToolCall[] = [];
      let reasoning = 0;
      for (const b of content) {
        if (b['type'] === 'toolCall') calls.push(toolCallOf(b, index, calls.length));
        else if (b['type'] === 'thinking') reasoning += (str(b['thinking']) ?? '').length;
      }
      for (const c of calls) callIndex.set(c.id, c);
      const body = maskSecretsInText(textOf(m['content']).trim());
      const turn: Turn = { index, id: str(e['id']) ?? `m${index}`, role, tokensEstimated: false, text: cap(body, MAX_TEXT_CHARS), textChars: body.length, reasoningChars: reasoning, toolCalls: calls };
      if (at !== undefined) turn.createdAt = at;
      if (role === 'assistant') {
        const model = str(m['model']) ?? modelId;
        const prov = str(m['provider']) ?? provider;
        if (model) turn.model = model;
        if (prov) turn.provider = prov;
        const u = isObj(m['usage']) ? m['usage'] : undefined;
        if (u) {
          turn.tokens = { input: num(u['input']) ?? 0, output: num(u['output']) ?? 0, reasoning: num(u['reasoning']) ?? 0, cacheRead: num(u['cacheRead']) ?? 0, cacheWrite: num(u['cacheWrite']) ?? 0 };
          const cost = isObj(u['cost']) ? num(u['cost']['total']) : undefined;
          if (cost !== undefined) turn.cost = cost;
        }
        const stop = str(m['stopReason']);
        if (stop) turn.finish = stop;
        const err = str(m['errorMessage']);
        if (stop === 'error' || err) turn.error = maskSecretsInText(err ?? 'error').slice(0, 400);
      }
      turns.push(turn);
    } else if (role === 'toolResult') {
      const call = callIndex.get(str(m['toolCallId']) ?? '');
      if (!call) {
        warnings.push(`a tool result without its call was ignored (${str(m['toolName']) ?? 'unknown tool'})`);
        continue;
      }
      const out = maskSecretsInText(textOf(m['content']));
      call.outputText = cap(out, MAX_TOOL_OUTPUT_CHARS);
      call.outputChars = out.length;
      call.status = m['isError'] === true ? 'error' : 'completed';
    }
    // role "system" is the system prompt (tools, rules, skills): large and not part of the conversation
  }
  if (turns.length === 0) throw new Error('no readable user/assistant messages in this Pi session');
  for (const c of callIndex.values()) if (c.status === 'pending') c.status = 'unknown';
  return finishSession({ id: str(header['id']) ?? 'unknown', title: titleFrom(turns), source: 'pi-jsonl', turns, warnings, directory: header['cwd'] as string });
}
