import { Command } from 'commander';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { createClient, formatOrigin, formatUsage, LlmError, type LlmClient, type ResolvedSettings } from 'llm-providers';
import { loadConfig } from '../config.js';
import { parseAgentDefinition } from '../generator/agent-parser.js';
import {
  generateTestCases,
  buildEvalSpec,
  describeGenerator,
  serializeEvalSpec,
} from '../generator/case-generator.js';
import { resolveAgentEvalLlm } from './providers.js';

export interface GenerateLlmOptions {
  provider?: string;
  model?: string;
}

/**
 * Resolve agent-eval's LLM settings with the `generate` role overridden by `--provider` / `--model` (S13). Same layers
 * as `run`: files → `agent-eval.config.yaml` `llm:` → `AGENT_EVAL_LLM_*` → flags. The legacy `runner.model` is *not*
 * used for generation: it describes the agent under test, not the model that writes its tests.
 */
export function resolveGenerateLlm(config: ReturnType<typeof loadConfig>, projectRoot: string, opts: GenerateLlmOptions): ResolvedSettings {
  return resolveAgentEvalLlm({
    config,
    projectRoot,
    ...(opts.provider || opts.model
      ? { cli: { roles: { generate: { ...(opts.provider ? { provider: opts.provider } : {}), ...(opts.model ? { model: opts.model } : {}) } } } }
      : {}),
  });
}

/** Client for the `generate` role; every completion is usage-logged under `agent-eval generate`. */
export function createGenerateClient(llm: ResolvedSettings, project: string): LlmClient {
  return createClient('generate', llm, { usage: { caller: 'agent-eval generate', project } });
}

export const generateCommand = new Command('generate')
  .description('Generate eval specs from agent definitions using the LLM bound to the `generate` role (agent-eval providers list)')
  .option('--agent <name>', 'Generate for a specific agent')
  .option('--all', 'Generate for all agents in .opencode/agents/')
  .option('--dir <path>', 'Project directory to scan', '.')
  .option('--append', 'Append to existing eval spec instead of overwriting')
  .option('--provider <id>', 'Provider for the generate role (overrides llm.roles.generate.provider)')
  .option('--model <id>', 'Model for the generate role (overrides llm.roles.generate.model)')
  .action(async (opts: {
    agent?: string;
    all?: boolean;
    dir: string;
    append?: boolean;
    provider?: string;
    model?: string;
  }) => {
    const config = loadConfig();
    const cwd = resolve(opts.dir);
    const agentsDir = join(cwd, '.opencode', 'agents');

    if (!existsSync(agentsDir)) {
      console.error(`No .opencode/agents/ directory found in ${cwd}`);
      process.exit(1);
    }

    let agentFiles: string[] = [];

    if (opts.agent) {
      const file = join(agentsDir, `${opts.agent}.md`);
      if (!existsSync(file)) {
        console.error(`Agent definition not found: ${file}`);
        process.exit(1);
      }
      agentFiles = [file];
    } else if (opts.all) {
      agentFiles = readdirSync(agentsDir)
        .filter((f) => f.endsWith('.md'))
        .map((f) => join(agentsDir, f));
    } else {
      console.error('Specify --agent <name> or --all');
      process.exit(1);
    }

    // S13: the generator goes through llm-providers (role `generate`) — no `opencode serve`, no SDK.
    let client: LlmClient;
    try {
      const llm = resolveGenerateLlm(config, cwd, opts);
      for (const w of llm.warnings) console.warn(`  warning (llm settings): ${w}`);
      const binding = llm.roles.generate;
      console.log(`generate: ${binding.provider}/${binding.model || '(harness default)'} (${formatOrigin(binding.origin)})`);
      client = createGenerateClient(llm, cwd);
    } catch (err) {
      console.error(err instanceof LlmError ? `${err.message}\nSee: agent-eval providers list / doctor` : err instanceof Error ? err.message : String(err));
      process.exit(1);
    }

    const evalsDir = resolve(config.evals_dir);
    mkdirSync(evalsDir, { recursive: true });

    let totalCases = 0;
    let failed = 0;

    for (const file of agentFiles) {
      const definition = parseAgentDefinition(file);
      console.log(`Generating test cases for ${definition.name}...`);

      try {
        const gen = await generateTestCases(definition, client);
        const generatedBy = describeGenerator(gen.provider, gen.model);
        console.log(`  ${gen.cases.length} test cases from ${generatedBy} in ${(gen.durationMs / 1000).toFixed(1)} s (${formatUsage(gen.usage)})`);
        for (const r of gen.rejected) console.warn(`  skipped item ${r.index + 1}: ${r.reason}`);
        if (gen.cases.length === 0) throw new Error('no usable test cases in the reply');

        const evalPath = join(evalsDir, `${definition.name}.eval.yaml`);

        if (opts.append && existsSync(evalPath)) {
          const existing = parse(readFileSync(evalPath, 'utf-8')) as Record<string, unknown>;
          const existingCases = (existing['test_cases'] as Array<{ id: string }>) ?? [];
          const existingIds = new Set(existingCases.map((tc) => tc.id));
          const newCases = gen.cases.filter((tc) => !existingIds.has(tc.id));
          existing['test_cases'] = [...existingCases, ...newCases];
          writeFileSync(evalPath, serializeEvalSpec(existing as any, generatedBy));
          console.log(`  Appended ${newCases.length} test cases to ${evalPath}`);
          totalCases += newCases.length;
        } else {
          const spec = buildEvalSpec(definition, gen.cases);
          writeFileSync(evalPath, serializeEvalSpec(spec, generatedBy));
          console.log(`  Created ${evalPath} (${gen.cases.length} test cases)`);
          totalCases += gen.cases.length;
        }
      } catch (err) {
        failed++;
        console.error(
          `  Failed: ${err instanceof Error ? err.message : String(err)}`
        );
        // Credentials / model problems hit every agent the same way — stop instead of failing N times.
        if (err instanceof LlmError && err.fatal) {
          console.error('  Stopping: fix the provider (agent-eval providers doctor) and re-run.');
          process.exitCode = 1;
          return;
        }
      }
    }

    console.log(
      `\nDone! Generated ${totalCases} test cases for ${agentFiles.length - failed}/${agentFiles.length} agent(s).`
    );
    if (failed) process.exitCode = 1;
    else console.log('Run: agent-eval run');
  });
