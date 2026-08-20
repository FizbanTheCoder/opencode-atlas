import type { RunConfig, RunOutput, TraceEntry } from '../types.js';

/** Interface for invoking agents and collecting results. */
export interface AgentRunner {
  /** Invoke an agent with a prompt and return structured output. */
  invoke(prompt: string, config: RunConfig): Promise<RunOutput>;
  /** Optional: subscribe to real-time trace events during invocation. */
  subscribe?(listener: (event: TraceEntry) => void): void;
}
