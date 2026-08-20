import { readFileSync } from 'node:fs';
import type { AgentRunner } from './interface.js';
import type { RunConfig, RunOutput, TraceEntry } from '../types.js';
import { TraceCollector } from '../instrument/trace-collector.js';

/**
 * Agent runner using OpenCode REST API.
 * Connects to a running OpenCode server (opencode serve).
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

    // Build the actual prompt — for skill mode, prepend SKILL.md content
    let fullPrompt = prompt;
    if (config.mode === 'skill' && config.skillPath) {
      const skillContent = readFileSync(config.skillPath, 'utf-8');
      fullPrompt = `You are using the following skill:\n\n${skillContent}\n\n---\n\nUser request:\n${prompt}`;
    }

    try {
      // Create session
      const sessionResp = await fetch(`${this.serverUrl}/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!sessionResp.ok) {
        throw new Error(`Failed to create session: ${sessionResp.status} ${await sessionResp.text()}`);
      }
      const session = await sessionResp.json() as { id: string };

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

      // Record model call in trace
      collector.push({
        timestamp: 0,
        type: 'model_call',
        name: `${msgData.info?.providerID ?? 'unknown'}/${msgData.info?.modelID ?? 'unknown'}`,
        duration: elapsed,
        tokens,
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
      const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;
      throw new Error(
        `OpenCode runner failed after ${elapsed.toFixed(0)}ms: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }
}
