import type { RunConfig, RunOutput, TraceEntry } from '../types.js';

/** Interface for invoking agents and collecting results. */
export interface AgentRunner {
  /** Invoke an agent with a prompt and return structured output. */
  invoke(prompt: string, config: RunConfig): Promise<RunOutput>;
  /** True when the runner passes `RunConfig.attachments` (files) to the agent; others get the file path in the prompt text. */
  readonly attaches?: boolean;
  /** Optional: subscribe to real-time trace events during invocation. */
  subscribe?(listener: (event: TraceEntry) => void): void;
}
