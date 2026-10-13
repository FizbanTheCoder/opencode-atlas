import { EMPTY_TOKENS, addTokens, type Session, type TokenCounts, type ToolCall, type ToolStatus, type Turn } from './model.js';
import { maskSecretsDeep, maskSecretsInText } from './redact.js';
import { assignStages } from './stage.js';
import { isOpenCodeV2Export, openCodeV2ToV1 } from './parse-json-v2.js';
import { MAX_TEXT_CHARS, MAX_TOOL_INPUT_CHARS, MAX_TOOL_OUTPUT_CHARS, cap, stableStringify } from './util.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const KNOWN_PARTS = new Set(['text', 'reasoning', 'tool', 'step-start', 'step-finish', 'snapshot', 'patch', 'file', 'agent', 'retry', 'compaction', 'subtask']);

function tokensOf(v: unknown): TokenCounts | undefined {
  if (!isObj(v)) return undefined;
  const cache = isObj(v['cache']) ? v['cache'] : {};
  return {
    input: num(v['input']) ?? 0,
    output: num(v['output']) ?? 0,
    reasoning: num(v['reasoning']) ?? 0,
    cacheRead: num(cache['read']) ?? 0,
    cacheWrite: num(cache['write']) ?? 0,
  };
}

function toolStatus(v: unknown): ToolStatus {
  if (v === 'completed') return 'completed';
  if (v === 'error') return 'error';
  if (v === 'pending' || v === 'running') return 'pending';
  return 'unknown';
}

function toolCall(part: Obj, turnIndex: number, n: number): ToolCall {
  const state = isObj(part['state']) ? part['state'] : {};
  const rawInput = isObj(state['input']) ? state['input'] : {};
  const input = maskSecretsDeep(rawInput);
  const inputText = stableStringify(input);
  const rawOutput = str(state['output']) ?? str(state['error']) ?? '';
  const outputText = maskSecretsInText(rawOutput);
  const time = isObj(state['time']) ? state['time'] : {};
  const startedAt = num(time['start']);
  const endedAt = num(time['end']);
  const metadata = isObj(state['metadata']) ? state['metadata'] : {};
  const tool = str(part['tool']) ?? 'unknown';
  const call: ToolCall = {
    id: str(part['callID']) ?? str(part['id']) ?? `t${turnIndex}.${n}`,
    tool,
    status: toolStatus(state['status']),
    input,
    inputText: cap(inputText, MAX_TOOL_INPUT_CHARS),
    inputChars: inputText.length,
    outputText: cap(outputText, MAX_TOOL_OUTPUT_CHARS),
    outputChars: rawOutput.length,
  };
  const title = str(state['title']);
  if (title) call.title = title;
  if (startedAt !== undefined) call.startedAt = startedAt;
  if (endedAt !== undefined) call.endedAt = endedAt;
  if (startedAt !== undefined && endedAt !== undefined) call.durationMs = Math.max(0, endedAt - startedAt);
  if (tool === 'task') {
    const sub = str(input['subagent_type']);
    if (sub) call.subagent = sub;
    const child = str(metadata['sessionId']) ?? str(metadata['sessionID']) ?? /<task id="(ses_[A-Za-z0-9]+)"/.exec(rawOutput)?.[1];
    if (child) call.childSessionId = child;
  } else if (tool === 'skill') {
    const name = str(input['name']) ?? str(input['skill']) ?? str(input['id']);
    if (name) call.skill = name;
  }
  return call;
}

/**
 * Parses the JSON of `opencode export <sessionID>` (the full, non-sanitized form — `--sanitize` blanks tool inputs and metadata,
 * which removes the subagent names this tool links to the graph). Unknown shapes become warnings, never exceptions.
 */
export function parseOpenCodeJson(input: unknown): Session {
  const sourceMessages = isObj(input) && Array.isArray(input['messages']) ? input['messages'].filter((m) => !(isObj(m) && m['type'] === 'idle')).length : 0;
  const raw = isOpenCodeV2Export(input) ? openCodeV2ToV1(input as Obj) : input;
  if (!isObj(raw) || !isObj(raw['info']) || !Array.isArray(raw['messages'])) throw new Error('not an OpenCode session export (expected { info, messages })');
  const info = raw['info'];
  const warnings: string[] = [];
  const unknownParts = new Set<string>();
  const turns: Turn[] = [];
  const children: string[] = [];

  for (const msg of raw['messages']) {
    if (!isObj(msg) || !isObj(msg['info'])) continue;
    const mi = msg['info'];
    const role = mi['role'] === 'user' ? 'user' : mi['role'] === 'assistant' ? 'assistant' : undefined;
    if (!role) continue;
    const parts = Array.isArray(msg['parts']) ? msg['parts'].filter(isObj) : [];
    const index = turns.length;
    const time = isObj(mi['time']) ? mi['time'] : {};
    const model = isObj(mi['model']) ? mi['model'] : {};
    const texts: string[] = [];
    const calls: ToolCall[] = [];
    let reasoningChars = 0;
    let reasoningMs = 0;
    let stepTokens: TokenCounts | undefined;
    let stepCost = 0;
    let sawStepCost = false;
    for (const part of parts) {
      const type = str(part['type']) ?? 'unknown';
      if (!KNOWN_PARTS.has(type)) unknownParts.add(type);
      if (type === 'text') texts.push(str(part['text']) ?? '');
      else if (type === 'reasoning') {
        reasoningChars += (str(part['text']) ?? '').length;
        const t = isObj(part['time']) ? part['time'] : {};
        const s = num(t['start']);
        const e = num(t['end']);
        if (s !== undefined && e !== undefined) reasoningMs += Math.max(0, e - s);
      } else if (type === 'tool') calls.push(toolCall(part, index, calls.length));
      else if (type === 'step-finish') {
        const t = tokensOf(part['tokens']);
        if (t) stepTokens = addTokens(stepTokens ?? EMPTY_TOKENS, t);
        const c = num(part['cost']);
        if (c !== undefined) {
          stepCost += c;
          sawStepCost = true;
        }
      }
    }
    for (const c of calls) if (c.childSessionId && !children.includes(c.childSessionId)) children.push(c.childSessionId);
    const text = maskSecretsInText(texts.join('\n\n').trim());
    const created = num(time['created']);
    const completed = num(time['completed']);
    const turn: Turn = {
      index,
      id: str(mi['id']) ?? `m${index}`,
      role,
      tokensEstimated: false,
      text: cap(text, MAX_TEXT_CHARS),
      textChars: text.length,
      reasoningChars,
      toolCalls: calls,
    };
    const agent = str(mi['agent']);
    if (agent) turn.agent = agent;
    const modelId = str(mi['modelID']) ?? str(model['id']) ?? str(model['modelID']);
    if (modelId) turn.model = modelId;
    const provider = str(mi['providerID']) ?? str(model['providerID']);
    if (provider) turn.provider = provider;
    if (created !== undefined) turn.createdAt = created;
    if (completed !== undefined) turn.completedAt = completed;
    if (created !== undefined && completed !== undefined) turn.durationMs = Math.max(0, completed - created);
    if (role === 'assistant') {
      const tokens = stepTokens ?? tokensOf(mi['tokens']);
      if (tokens) turn.tokens = tokens;
      const cost = sawStepCost ? stepCost : num(mi['cost']);
      if (cost !== undefined) turn.cost = cost;
      const finish = str(mi['finish']);
      if (finish) turn.finish = finish;
      const err = mi['error'];
      if (err && typeof err === 'object') {
        const e = err as Record<string, unknown>;
        const data = e['data'] && typeof e['data'] === 'object' ? (e['data'] as Record<string, unknown>) : {};
        const msg = [str(e['name']), str(data['message'])].filter(Boolean).join(': ');
        if (msg) turn.error = maskSecretsInText(msg).slice(0, 400);
      }
      if (reasoningMs > 0) turn.reasoningMs = reasoningMs;
    }
    turns.push(turn);
  }
  if (sourceMessages > 0 && turns.length === 0) throw new Error('no readable messages in this session export (an unsupported OpenCode export format?)');
  if (unknownParts.size) warnings.push(`unrecognised part types ignored: ${[...unknownParts].join(', ')}`);

  assignStages(turns);

  let tokens = EMPTY_TOKENS;
  let cost = 0;
  let toolCalls = 0;
  for (const t of turns) {
    if (t.tokens) tokens = addTokens(tokens, t.tokens);
    cost += t.cost ?? 0;
    toolCalls += t.toolCalls.length;
  }
  const time = isObj(info['time']) ? info['time'] : {};
  const createdAt = num(time['created']) ?? turns.find((t) => t.createdAt !== undefined)?.createdAt;
  const updatedAt = num(time['updated']) ?? [...turns].reverse().find((t) => (t.completedAt ?? t.createdAt) !== undefined)?.completedAt;
  const model = isObj(info['model']) ? info['model'] : {};
  const session: Session = {
    id: str(info['id']) ?? 'unknown',
    title: maskSecretsInText(str(info['title']) ?? '(untitled)'),
    source: 'opencode-json',
    turns,
    totals: {
      tokens,
      cost: cost || num(info['cost']) || 0,
      durationMs: createdAt !== undefined && updatedAt !== undefined ? Math.max(0, updatedAt - createdAt) : 0,
      tokensEstimated: false,
      turns: turns.length,
      toolCalls,
    },
    children,
    warnings,
  };
  const agent = str(info['agent']) ?? turns.find((t) => t.role === 'assistant')?.agent;
  if (agent) session.agent = agent;
  const modelId = str(model['id']) ?? str(model['modelID']) ?? turns.find((t) => t.model)?.model;
  if (modelId) session.model = modelId;
  const provider = str(model['providerID']) ?? turns.find((t) => t.provider)?.provider;
  if (provider) session.provider = provider;
  const directory = str(info['directory']);
  if (directory) session.directory = directory;
  if (createdAt !== undefined) session.createdAt = createdAt;
  if (updatedAt !== undefined) session.updatedAt = updatedAt;
  const parent = str(info['parentID']);
  if (parent) session.parentSessionId = parent;
  return session;
}
