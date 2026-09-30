// synthetic plugin declared in opencode.json "plugin": ["plugins/audit.ts"]
import type { Plugin } from "@opencode-ai/plugin";
export const AuditPlugin: Plugin = async ({ directory }) => ({
  "tool.execute.before": async (input, output) => {
    if (input.tool === "write" && String(output.args.filePath).includes(".opencode/state/")) {
      throw new Error("audit: state files are written only by the orchestrator");
    }
  },
});
