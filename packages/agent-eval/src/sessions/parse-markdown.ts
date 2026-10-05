import { EMPTY_TOKENS, addTokens, type Session, type ToolCall, type Turn } from './model.js';
import { maskSecretsDeep, maskSecretsInText } from './redact.js';
import { assignStages } from './stage.js';
import { MAX_TEXT_CHARS, MAX_TOOL_INPUT_CHARS, MAX_TOOL_OUTPUT_CHARS, cap, estimateTokens, stableStringify } from './util.js';

/**
 * Parser for the markdown the OpenCode TUI exports (`# title`, `**Session ID:**`, `## User`, `## Assistant (Agent · Model · 31.7s)`,
 * `**Tool: name**` + fenced `**Input:**` / `**Output:**`). The file carries **no token counts or cost** and no per-tool timing:
 * tokens are estimated from text length and flagged `tokensEstimated`; durations come from the assistant headings.
 */

const USER_HEADING = /^## User\s*$/;
const ASSISTANT_HEADING = /^## Assistant(?:\s+\((.*)\))?\s*$/;
const TOOL_HEADING = /^\*\*Tool:\s*(.+?)\*\*\s*$/;
const BLOCK_LABEL = /^\*\*(Input|Output|Error):\*\*\s*$/;
const THINKING = /^_Thinking:_\s*$/;

function parseDuration(s: string): number | undefined {
  const m = /^(?:(\d+)m\s*)?(?:(\d+(?:\.\d+)?)s)?$/.exec(s.trim());
  if (m && (m[1] || m[2])) return Math.round((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 1000);
  const ms = /^(\d+(?:\.\d+)?)ms$/.exec(s.trim());
  return ms ? Math.round(Number(ms[1])) : undefined;
}

/** A fence closes at a ``` line that is followed (past blank lines) by something that can only start a new block. */
function readFence(lines: string[], start: number): { content: string; next: number } | undefined {
  let i = start;
  while (i < lines.length && lines[i]!.trim() === '') i++;
  if (i >= lines.length || !lines[i]!.startsWith('```')) return undefined;
  const body: string[] = [];
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j]!.trim() === '```') {
      let k = j + 1;
      while (k < lines.length && lines[k]!.trim() === '') k++;
      const after = lines[k];
      if (after === undefined || /^(---\s*$|## |\*\*(Tool|Input|Output|Error)|_Thinking)/.test(after)) return { content: body.join('\n'), next: j + 1 };
    }
    body.push(lines[j]!);
  }
  return { content: body.join('\n'), next: lines.length };
}

function parseJsonLoose(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v };
  } catch {
    return text.trim() ? { raw: text } : {};
  }
}

function buildTool(turnIndex: number, n: number, name: string, inputRaw: string, outputRaw: string, failed: boolean): ToolCall {
  const input = maskSecretsDeep(parseJsonLoose(inputRaw));
  const inputText = stableStringify(input);
  const output = maskSecretsInText(outputRaw);
  const call: ToolCall = {
    id: `t${turnIndex}.${n}`,
    tool: name,
    status: failed || /<task id="[^"]*" state="(?!completed)[^"]*"/.test(output) ? 'error' : 'completed',
    input,
    inputText: cap(inputText, MAX_TOOL_INPUT_CHARS),
    inputChars: inputText.length,
    outputText: cap(output, MAX_TOOL_OUTPUT_CHARS),
    outputChars: outputRaw.length,
  };
  if (name === 'task') {
    const sub = typeof input['subagent_type'] === 'string' ? input['subagent_type'] : undefined;
    if (sub) call.subagent = sub;
    const child = /<task id="(ses_[A-Za-z0-9]+)"/.exec(outputRaw)?.[1];
    if (child) call.childSessionId = child;
  } else if (name === 'skill') {
    const skill = typeof input['name'] === 'string' ? input['name'] : undefined;
    if (skill) call.skill = skill;
  }
  return call;
}

function parseDate(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const t = new Date(s).getTime();
  return Number.isFinite(t) ? t : undefined;
}

export function parseOpenCodeMarkdown(markdown: string): Session {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const title = /^#\s+(.+?)\s*$/.exec(lines[0] ?? '')?.[1] ?? '(untitled)';
  const meta = (label: string): string | undefined => {
    const re = new RegExp(`^\\*\\*${label}:\\*\\*\\s*(.+?)\\s*$`);
    for (const l of lines.slice(0, 20)) {
      const m = re.exec(l);
      if (m) return m[1];
    }
    return undefined;
  };
  const id = meta('Session ID') ?? 'unknown';
  const createdAt = parseDate(meta('Created'));
  const updatedAt = parseDate(meta('Updated'));

  // split into turn sections
  const sections: Array<{ role: 'user' | 'assistant'; header?: string; body: string[] }> = [];
  for (const line of lines) {
    if (USER_HEADING.test(line)) sections.push({ role: 'user', body: [] });
    else {
      const a = ASSISTANT_HEADING.exec(line);
      if (a) sections.push({ role: 'assistant', ...(a[1] !== undefined ? { header: a[1] } : {}), body: [] });
      else sections.at(-1)?.body.push(line);
    }
  }

  const turns: Turn[] = [];
  const children: string[] = [];
  let contextChars = 0;
  let tokens = EMPTY_TOKENS;
  let toolCalls = 0;
  let activeMs = 0;

  for (const sec of sections) {
    const index = turns.length;
    const body = sec.body;
    const textLines: string[] = [];
    const calls: ToolCall[] = [];
    let i = 0;
    while (i < body.length) {
      const line = body[i]!;
      const tool = sec.role === 'assistant' ? TOOL_HEADING.exec(line) : null;
      if (tool) {
        let input = '';
        let output = '';
        let failed = false;
        i++;
        for (;;) {
          while (i < body.length && body[i]!.trim() === '') i++;
          const label = i < body.length ? BLOCK_LABEL.exec(body[i]!) : null;
          if (!label) break;
          const fence = readFence(body, i + 1);
          if (!fence) {
            i++;
            break;
          }
          if (label[1] === 'Input') input = fence.content;
          else {
            output = fence.content;
            if (label[1] === 'Error') failed = true;
          }
          i = fence.next;
        }
        calls.push(buildTool(index, calls.length, tool[1]!, input, output, failed));
        continue;
      }
      if (!THINKING.test(line) && !/^---\s*$/.test(line)) textLines.push(line);
      i++;
    }
    const text = maskSecretsInText(textLines.join('\n').trim());
    const turn: Turn = { index, id: `m${index}`, role: sec.role, tokensEstimated: true, text: cap(text, MAX_TEXT_CHARS), textChars: text.length, reasoningChars: 0, toolCalls: calls };
    if (sec.role === 'assistant' && sec.header !== undefined) {
      const parts = sec.header.split(' · ').map((p) => p.trim());
      const dur = parts.length > 1 ? parseDuration(parts[parts.length - 1]!) : undefined;
      if (dur !== undefined) {
        turn.durationMs = dur;
        activeMs += dur;
        parts.pop();
      }
      // the TUI prints display names ("Test-Summoner"); agent ids are lower-case and dash-separated
      if (parts[0]) turn.agent = parts[0].toLowerCase().replace(/\s+/g, '-');
      if (parts[1]) turn.model = parts[1];
    }
    if (sec.role === 'assistant') {
      const toolInChars = calls.reduce((n, c) => n + c.inputChars, 0);
      const toolOutChars = calls.reduce((n, c) => n + c.outputChars, 0);
      // context grows with everything said and every tool result so far; billed input is not knowable here (no caching info)
      const t = { input: estimateTokens(contextChars), output: estimateTokens(text.length + toolInChars), reasoning: 0, cacheRead: 0, cacheWrite: 0 };
      turn.tokens = t;
      tokens = addTokens(tokens, t);
      contextChars += text.length + toolInChars + toolOutChars;
    } else {
      contextChars += text.length;
    }
    for (const c of calls) if (c.childSessionId && !children.includes(c.childSessionId)) children.push(c.childSessionId);
    toolCalls += calls.length;
    turns.push(turn);
  }

  assignStages(turns);
  const session: Session = {
    id,
    title: maskSecretsInText(title),
    source: 'opencode-markdown',
    turns,
    totals: {
      tokens,
      cost: 0,
      durationMs: createdAt !== undefined && updatedAt !== undefined ? Math.max(0, updatedAt - createdAt) : activeMs,
      tokensEstimated: true,
      turns: turns.length,
      toolCalls,
    },
    children,
    warnings: ['markdown export: token counts and cost are not in the file — tokens are estimated from text length, cost is unknown, tool timings are missing'],
  };
  const agent = turns.find((t) => t.role === 'assistant')?.agent;
  if (agent) session.agent = agent;
  const model = turns.find((t) => t.model)?.model;
  if (model) session.model = model;
  if (createdAt !== undefined) session.createdAt = createdAt;
  if (updatedAt !== undefined) session.updatedAt = updatedAt;
  return session;
}
