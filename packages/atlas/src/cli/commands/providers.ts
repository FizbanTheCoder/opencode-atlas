import { attachProvidersCli } from "llm-providers";
import type { RegisterCommand } from "../shared.js";

/**
 * `atlas providers list|doctor|models|set|test|usage` — atlas's own LLM settings (roles `enrich`, `group-suggest`):
 * `~/.config/opencode-atlas/atlas.llm.yaml`, `<project>/.opencode-atlas/atlas.llm.yaml`, `ATLAS_LLM_*`.
 * Implemented once in packages/llm-providers (agent-eval registers the same commands for its own files/roles).
 */
export const register: RegisterCommand = (program) => {
  attachProvidersCli(program, { tool: "atlas" });
};
