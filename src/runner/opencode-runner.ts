import { readFileSync } from 'node:fs';
import type { AgentRunner } from './interface.js';
import type { RunConfig, RunOutput, TraceEntry } from '../types.js';
import { TraceCollector } from '../instrument/trace-collector.js';

/**
 * Agent runner using @opencode-ai/sdk.
 * Connects to a running OpenCode server or starts one.
 */
export class OpenCodeRunner implements AgentRunner {
  private serverUrl: string;
  private traceListener?: (event: TraceEntry) => void;

  constructor(serverUrl?: string) {
    this.serverUrl = serverUrl ?? 'http://localhost:4096';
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
      const { createOpencodeClient } = await import('@opencode-ai/sdk');
      const client = createOpencodeClient({ baseUrl: this.serverUrl });

      const session = await (client.session as any).create({
        body: { agent: config.agent },
      });

      // Subscribe to events for trace collection
      if (this.traceListener) {
        (client.event as any).subscribe((event: Record<string, unknown>) => {
          const entry: TraceEntry = {
            timestamp: Date.now(),
            type: (event['type'] as TraceEntry['type']) ?? 'model_call',
            name: (event['name'] as string) ?? 'unknown',
            input: event['input'] as string | undefined,
            output: event['output'] as string | undefined,
            duration: 0,
          };
          collector.push(entry);
          this.traceListener!(entry);
        });
      }

      const response = await (client.session as any).prompt({
        path: { id: session.data.id },
        body: {
          content: fullPrompt,
          ...(config.model ? { model: config.model } : {}),
        },
      });

      const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;

      const messages: Array<Record<string, unknown>> = response.data?.messages ?? [];
      let totalIn = 0;
      let totalOut = 0;
      let totalCost = 0;
      let lastOutput = '';

      for (const msg of messages) {
        if (msg['role'] === 'assistant') {
          const tokens = msg['tokens'] as Record<string, number> | undefined;
          totalIn += tokens?.['input'] ?? 0;
          totalOut += tokens?.['output'] ?? 0;
          totalCost += (msg['cost'] as number) ?? 0;
          lastOutput = (msg['content'] as string) ?? lastOutput;
        }
      }

      return {
        output: lastOutput,
        tokens: { input: totalIn, output: totalOut },
        cost: totalCost,
        duration: elapsed,
        trace: collector.getEntries(),
      };
    } catch (err) {
      const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;
      throw new Error(
        `OpenCode SDK runner failed after ${elapsed.toFixed(0)}ms: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }
}
