import type { Session, ToolCall, Turn } from './model.js';
import { maskSecretsDeep, maskSecretsInText } from './redact.js';
import { MAX_TEXT_CHARS, MAX_TOOL_INPUT_CHARS, MAX_TOOL_OUTPUT_CHARS, cap, stableStringify } from './util.js';
import { finishSession, isObj, num, readJsonl, str, textOf, titleFrom, toMs, type Obj } from './session-build.js';

/**
 * Claude Code session: `~/.claude/projects/<project>/<sessionId>.jsonl`, one JSON object per line. The conversation is the entries
 *   { type: "user", message: { role: "user", content: string | [blocks] } }
 *   { type: "assistant", message: { id, model, content: [ text | thinking | tool_use { id, name, input } ], usage, stop_reason } }
 * Claude Code writes one line per content block of an assistant message (the same `message.id`); they are merged back into one turn.
 * A tool result is a `user` entry with `tool_result { tool_use_id, content, is_error }` blocks and belongs to the call, not to a turn.
 * Everything else (attachment, system, queue-operation, last-prompt, mode, permission-mode, …) is bookkeeping and is skipped, as are
 * entries of side chains (`isSidechain`: subagent threads kept inside the file).
 * Verified against real files (version 2.1.x) for the entry types and the text/usage shapes. The `tool_use` / `tool_result` blocks follow
 * Anthropic's message format and have been exercised on a synthetic file only — see tests; a real file with tools is the next check.
 */

const CONVERSATION = new Set(['user', 'assistant']);
const BOOKKEEPING = new Set(['attachment', 'system', 'queue-operation', 'last-prompt', 'mode', 'permission-mode', 'atis-latch', 'file-history-snapshot', 'summary', 'progress', 'api-request', 'api-request-shape', 'api-request-blob', 'cost-state']);

function toolCallOf(block: Obj, turnIndex: number, n: number): ToolCall {
  const input = maskSecretsDeep(isObj(block['input']) ? block['input'] : {});
  const inputText = stableStringify(input);
  const name = str(block['name']) ?? 'unknown';
  const call: ToolCall = { id: str(block['id']) ?? `t${turnIndex}.${n}`, tool: name, status: 'pending', input, inputText: cap(inputText, MAX_TOOL_INPUT_CHARS), inputChars: inputText.length, outputText: '', outputChars: 0 };
  // Claude Code names a delegation "Task" (or "Agent") and a loaded skill "Skill": mapped to the names the rest of agent-eval uses
  if (name === 'Task' || name === 'Agent') {
    call.tool = 'task';
    const sub = str(input['subagent_type']);
    if (sub) call.subagent = sub;
  } else if (name === 'Skill') {
    call.tool = 'skill';
    const skill = str(input['skill']) ?? str(input['name']);
    if (skill) call.skill = skill;
  }
  return call;
}

export function parseClaudeJsonl(text: string): Session {
  const { entries, skipped } = readJsonl(text);
  const convo = entries.filter((e) => typeof e['type'] === 'string' && CONVERSATION.has(e['type'] as string) && isObj(e['message']));
  if (convo.length === 0 && !entries.some((e) => typeof e['sessionId'] === 'string')) throw new Error('not a Claude Code session (no entries with a sessionId)');
  const warnings: string[] = [];
  if (skipped) warnings.push(`${skipped} line(s) were not valid JSON and were ignored`);
  const unknown = new Set(entries.map((e) => str(e['type']) ?? '?').filter((t) => !CONVERSATION.has(t) && !BOOKKEEPING.has(t)));
  if (unknown.size) warnings.push(`unrecognised entry types ignored: ${[...unknown].join(', ')}`);
  const sidechain = convo.filter((e) => e['isSidechain'] === true).length;
  if (sidechain) warnings.push(`${sidechain} entr${sidechain === 1 ? 'y' : 'ies'} of subagent side chains were left out`);

  const turns: Turn[] = [];
  const callIndex = new Map<string, ToolCall>();
  let lastAssistant: { messageId: string | undefined; turn: Turn; reasoning: number } | undefined;

  for (const e of convo) {
    if (e['isSidechain'] === true || e['isMeta'] === true) continue;
    const m = e['message'] as Obj;
    const at = toMs(e['timestamp']);
    if (e['type'] === 'user') {
      const content = m['content'];
      const blocks = Array.isArray(content) ? content.filter(isObj) : [];
      for (const b of blocks) {
        if (b['type'] !== 'tool_result') continue;
        const call = callIndex.get(str(b['tool_use_id']) ?? '');
        if (!call) {
          warnings.push('a tool result without its call was ignored');
          continue;
        }
        const out = maskSecretsInText(typeof b['content'] === 'string' ? b['content'] : textOf(b['content']));
        call.outputText = cap(out, MAX_TOOL_OUTPUT_CHARS);
        call.outputChars = out.length;
        call.status = b['is_error'] === true ? 'error' : 'completed';
      }
      const body = maskSecretsInText((typeof content === 'string' ? content : textOf(content)).trim());
      if (!body) continue; // a user entry that only carries tool results is not something the person said
      lastAssistant = undefined;
      const turn: Turn = { index: turns.length, id: str(e['uuid']) ?? `m${turns.length}`, role: 'user', tokensEstimated: false, text: cap(body, MAX_TEXT_CHARS), textChars: body.length, reasoningChars: 0, toolCalls: [] };
      if (at !== undefined) turn.createdAt = at;
      turns.push(turn);
      continue;
    }
    // assistant: consecutive lines of one message are one turn
    const messageId = str(m['id']);
    const content = Array.isArray(m['content']) ? m['content'].filter(isObj) : [];
    let target = lastAssistant && messageId !== undefined && lastAssistant.messageId === messageId ? lastAssistant : undefined;
    if (!target) {
      const turn: Turn = { index: turns.length, id: messageId ?? str(e['uuid']) ?? `m${turns.length}`, role: 'assistant', tokensEstimated: false, text: '', textChars: 0, reasoningChars: 0, toolCalls: [] };
      if (at !== undefined) turn.createdAt = at;
      turns.push(turn);
      target = { messageId, turn, reasoning: 0 };
      lastAssistant = target;
    }
    const turn = target.turn;
    const newText = maskSecretsInText(textOf(content).trim());
    if (newText) {
      const joined = turn.text ? `${turn.text}\n\n${newText}` : newText;
      turn.text = cap(joined, MAX_TEXT_CHARS);
      turn.textChars = (turn.textChars ?? 0) + newText.length + (turn.textChars ? 2 : 0);
    }
    for (const b of content) {
      if (b['type'] === 'tool_use') {
        const call = toolCallOf(b, turn.index, turn.toolCalls.length);
        turn.toolCalls.push(call);
        callIndex.set(call.id, call);
      } else if (b['type'] === 'thinking') turn.reasoningChars += (str(b['thinking']) ?? '').length;
    }
    if (at !== undefined) turn.completedAt = at;
    const model = str(m['model']);
    if (model && model !== '<synthetic>') turn.model = model;
    const u = isObj(m['usage']) ? m['usage'] : undefined;
    if (u) {
      // every line of a message repeats the usage of the whole message: the last one is the figure, never a sum
      const details = isObj(u['output_tokens_details']) ? u['output_tokens_details'] : {};
      turn.tokens = { input: num(u['input_tokens']) ?? 0, output: num(u['output_tokens']) ?? 0, reasoning: num(details['thinking_tokens']) ?? 0, cacheRead: num(u['cache_read_input_tokens']) ?? 0, cacheWrite: num(u['cache_creation_input_tokens']) ?? 0 };
    }
    const stop = str(m['stop_reason']);
    if (stop) turn.finish = stop;
    if (e['isApiErrorMessage'] === true) turn.error = maskSecretsInText(turn.text || 'API error').slice(0, 400);
  }
  if (turns.length === 0) throw new Error('no readable user/assistant messages in this Claude Code session (it holds only bookkeeping entries: an empty or aborted session)');
  for (const c of callIndex.values()) if (c.status === 'pending') c.status = 'unknown';
  const first = entries.find((e) => typeof e['sessionId'] === 'string');
  const cwd = entries.find((e) => typeof e['cwd'] === 'string')?.['cwd'];
  return finishSession({ id: str(first?.['sessionId']) ?? 'unknown', title: titleFrom(turns), source: 'claude-jsonl', turns, warnings, ...(typeof cwd === 'string' ? { directory: cwd } : {}) });
}
