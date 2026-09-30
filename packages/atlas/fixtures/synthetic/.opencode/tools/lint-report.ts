// synthetic custom tool (docs: .opencode/tools/) - NOT a plugin, NOT a script referenced by prompts
import { tool } from "@opencode-ai/plugin";
export default tool({
  description: "Return a lint report",
  args: {},
  async execute() { return "ok"; },
});
