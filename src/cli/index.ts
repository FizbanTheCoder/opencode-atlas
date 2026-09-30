import path from "node:path";
import { readdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Command } from "commander";
import type { RegisterCommand } from "./shared.js";

const program = new Command();
program.name("atlas").description("OpenCode configuration atlas — scan, graph and lint .opencode/ projects").version("0.1.0");

/**
 * Auto-register every module in ./commands/. Works under tsx (.ts sources) and from dist/ (.js).
 * Modules are loaded in alphabetical order so `atlas --help` output is stable.
 */
async function loadCommands(): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const ext = path.extname(fileURLToPath(import.meta.url)); // ".ts" under tsx, ".js" in dist
  const dir = path.join(here, "commands");
  const files = (await readdir(dir)).filter((f) => f.endsWith(ext) && !f.endsWith(`.d${ext}`)).sort();
  for (const file of files) {
    const mod = (await import(pathToFileURL(path.join(dir, file)).href)) as { register?: RegisterCommand };
    if (typeof mod.register !== "function") throw new Error(`cli/commands/${file} does not export register(program)`);
    mod.register(program);
  }
}

loadCommands()
  .then(() => program.parseAsync(process.argv))
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 2;
  });
