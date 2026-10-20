import type { TraceEntry } from '../types.js';
import { extractTaskSubagentNames } from '../instrument/invocation-tracker.js';

/** Minimal shape of the OpenCode message parts we care about. */
interface OpenCodePart {
  type?: string;
  tool?: string;
  callID?: string;
  state?: {
    status?: string;
    input?: Record<string, unknown>;
    output?: string;
    error?: string;
    time?: { start?: number; end?: number };
  };
  // SubtaskPart fields
  agent?: string;
  prompt?: string;
  description?: string;
}

// OpenCode built-in tools that read/write files. Mapping these to file_read /
// file_write lets the invocation tracker detect skill loads (reads of
// `.opencode/skills/<name>/SKILL.md`) while still exposing the tool name.
const FILE_READ_TOOLS = new Set(['read']);
const FILE_WRITE_TOOLS = new Set(['write', 'edit', 'patch']);

function toolEntryType(tool: string): TraceEntry['type'] {
  if (FILE_READ_TOOLS.has(tool)) return 'file_read';
  if (FILE_WRITE_TOOLS.has(tool)) return 'file_write';
  return 'tool_call';
}

function durationMs(time?: { start?: number; end?: number }): number {
  if (!time || typeof time.start !== 'number' || typeof time.end !== 'number') return 0;
  const d = time.end - time.start;
  return d > 0 ? d : 0;
}

/**
 * Input string for a tool part. For file tools we prefer `filePath` so that
 * skill/file detection (which matches `.opencode/skills/<name>/SKILL.md`) works;
 * otherwise the full input object is serialized.
 */
function toolInput(state: OpenCodePart['state']): string | undefined {
  const input = state?.input;
  if (input == null) return undefined;
  const fp = (input as { filePath?: unknown }).filePath;
  if (typeof fp === 'string') return fp;
  try {
    return JSON.stringify(input);
  } catch {
    return undefined;
  }
}

/**
 * Map OpenCode message parts to agent-eval `TraceEntry[]`.
 *
 * Handles `ToolPart` (`type: 'tool'`) and `SubtaskPart` (`type: 'subtask'`);
 * all other part types (text, step-start/finish, reasoning, …) are ignored.
 * `entry.name` is always the tool/agent name so `trajectory` (name subsequence)
 * and `invocation` (subagent / skill detection) assertions can consume it.
 *
 * Defensive: accepts unknown input and never throws on malformed parts.
 */
export function parseOpenCodeTrace(parts: unknown): TraceEntry[] {
  if (!Array.isArray(parts)) return [];
  const entries: TraceEntry[] = [];

  for (const raw of parts) {
    if (!raw || typeof raw !== 'object') continue;
    const part = raw as OpenCodePart;

    if (part.type === 'tool' && typeof part.tool === 'string') {
      const state = part.state ?? {};
      const output = state.status === 'error' ? state.error : state.output;
      const input = toolInput(state);
      const agent =
        /^(task|subagent)$/i.test(part.tool) && input
          ? extractTaskSubagentNames(input)[0]
          : undefined;
      entries.push({
        timestamp: state.time?.start ?? 0,
        type: toolEntryType(part.tool),
        name: part.tool,
        input,
        output: typeof output === 'string' ? output : undefined,
        duration: durationMs(state.time),
        agent,
      });
    } else if (part.type === 'subtask' && typeof part.agent === 'string') {
      entries.push({
        timestamp: 0,
        type: 'subagent',
        name: part.agent,
        agent: part.agent,
        input: typeof part.prompt === 'string' ? part.prompt : undefined,
        duration: 0,
      });
    }
  }

  return entries;
}
