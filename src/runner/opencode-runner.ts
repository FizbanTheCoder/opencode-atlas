import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentRunner } from './interface.js';
import type { RunConfig, RunOutput, TraceEntry } from '../types.js';
import { TraceCollector } from '../instrument/trace-collector.js';
import { parseOpenCodeTrace } from './trace-parse.js';
import { wrapCommandPrompt } from '../eval/command-prompt.js';

/**
 * Agent runner using OpenCode REST API.
 * Connects to a running OpenCode server (opencode serve).
 *
 * OpenCode creates sessions in the context of the current working directory.
 * To run agents defined in a different project, the runner temporarily
 * changes cwd before creating the session.
 */
export class OpenCodeRunner implements AgentRunner {
  private serverUrl: string;
  private traceListener?: (event: TraceEntry) => void;

  constructor(serverUrl?: string) {
    this.serverUrl = (serverUrl ?? 'http://localhost:4096').replace(/\/$/, '');
  }

  subscribe(listener: (event: TraceEntry) => void): void {
    this.traceListener = listener;
  }

  async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
    const startTime = process.hrtime.bigint();
    const collector = new TraceCollector();

    // Build the full prompt with agent/skill context
    let fullPrompt = prompt;

    // For skill mode — prepend SKILL.md content
    if (config.mode === 'skill' && config.skillPath) {
      const skillContent = readFileSync(config.skillPath, 'utf-8');
      fullPrompt = `You are using the following skill:\n\n${skillContent}\n\n---\n\nUser request:\n${prompt}`;
    } else if (config.mode === 'command' && config.commandPath && existsSync(config.commandPath)) {
      const commandMd = readFileSync(config.commandPath, 'utf-8');
      const name = config.commandPath.replace(/\\/g, '/').split('/').pop()?.replace(/\.md$/i, '') ?? 'command';
      fullPrompt = wrapCommandPrompt(commandMd, name, prompt);
    }

    // For agent/subagent mode — load agent definition as system context
    if ((config.mode === 'standalone' || config.mode === 'subagent' || !config.mode) && config.agent && config.cwd) {
      const agentDefPath = join(config.cwd, '.opencode', 'agents', `${config.agent}.md`);
      if (existsSync(agentDefPath)) {
        const agentDef = readFileSync(agentDefPath, 'utf-8');
        fullPrompt = `You are the agent "${config.agent}". Follow these instructions:\n\n${agentDef}\n\n---\n\nUser input:\n${prompt}`;
      }
    }

    // Temporarily change cwd so OpenCode creates session in the target project
    const originalCwd = process.cwd();
    if (config.cwd) {
      process.chdir(config.cwd);
    }

    try {
      // Create session with agent specified
      const sessionBody: Record<string, unknown> = {};
      if (config.agent) {
        sessionBody['agent'] = config.agent;
      }

      const sessionResp = await fetch(`${this.serverUrl}/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sessionBody),
      });
      if (!sessionResp.ok) {
        throw new Error(`Failed to create session: ${sessionResp.status} ${await sessionResp.text()}`);
      }
      const session = await sessionResp.json() as { id: string; projectID: string; directory: string };

      // Restore cwd immediately after session creation
      process.chdir(originalCwd);

      // Send message
      const msgResp = await fetch(`${this.serverUrl}/session/${session.id}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parts: [{ type: 'text', text: fullPrompt }],
        }),
      });
      if (!msgResp.ok) {
        throw new Error(`Failed to send message: ${msgResp.status} ${await msgResp.text()}`);
      }
      const msgData = await msgResp.json() as {
        info: {
          cost: number;
          tokens: {
            total: number;
            input: number;
            output: number;
            reasoning: number;
            cache: { read: number; write: number };
          };
          modelID: string;
          providerID: string;
        };
        parts: Array<{
          type: string;
          content?: string;
          text?: string;
        }>;
      };

      const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;

      // Extract output text from parts
      const textParts = msgData.parts
        .filter((p) => p.type === 'text')
        .map((p) => p.content ?? p.text ?? '');
      const output = textParts.join('\n').trim();

      // Extract tokens and cost
      const tokens = {
        input: msgData.info?.tokens?.input ?? 0,
        output: msgData.info?.tokens?.output ?? 0,
      };
      const cost = msgData.info?.cost ?? 0;

      // Record the real tool/subagent trace from the message parts, in order,
      // so trajectory/invocation assertions evaluate actual behavior.
      for (const entry of parseOpenCodeTrace(msgData.parts)) {
        collector.push(entry);
      }

      // Record model call in trace
      collector.push({
        timestamp: 0,
        type: 'model_call',
        name: `${msgData.info?.providerID ?? 'unknown'}/${msgData.info?.modelID ?? 'unknown'}`,
        model: `${msgData.info?.providerID ?? 'unknown'}/${msgData.info?.modelID ?? 'unknown'}`,
        agent: config.agent,
        duration: elapsed,
        tokens,
        cost,
      });

      if (this.traceListener) {
        for (const entry of collector.getEntries()) {
          this.traceListener(entry);
        }
      }

      return {
        output,
        tokens,
        cost,
        duration: elapsed,
        trace: collector.getEntries(),
      };
    } catch (err) {
      // Always restore cwd on error
      process.chdir(originalCwd);
      const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;
      throw new Error(
        `OpenCode runner failed after ${elapsed.toFixed(0)}ms: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }
}
