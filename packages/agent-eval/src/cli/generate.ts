import { Command } from 'commander';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadConfig } from '../config.js';
import { parseAgentDefinition } from '../generator/agent-parser.js';
import {
  generateTestCases,
  buildEvalSpec,
  serializeEvalSpec,
} from '../generator/case-generator.js';

export const generateCommand = new Command('generate')
  .description('Generate eval specs from agent definitions using AI')
  .option('--agent <name>', 'Generate for a specific agent')
  .option('--all', 'Generate for all agents in .opencode/agents/')
  .option('--dir <path>', 'Project directory to scan', '.')
  .option('--append', 'Append to existing eval spec instead of overwriting')
  .option('--model <model>', 'LLM model for generation')
  .action(async (opts: {
    agent?: string;
    all?: boolean;
    dir: string;
    append?: boolean;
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

    const evalsDir = resolve(config.evals_dir);
    mkdirSync(evalsDir, { recursive: true });

    let totalCases = 0;

    for (const file of agentFiles) {
      const definition = parseAgentDefinition(file);
      console.log(`Generating test cases for ${definition.name}...`);

      try {
        const cases = await generateTestCases(
          definition,
          opts.model ?? config.runner.model,
          config.runner.server
        );
        const evalPath = join(evalsDir, `${definition.name}.eval.yaml`);

        if (opts.append && existsSync(evalPath)) {
          const existing = parse(readFileSync(evalPath, 'utf-8')) as Record<string, unknown>;
          const existingCases = (existing['test_cases'] as Array<{ id: string }>) ?? [];
          const existingIds = new Set(existingCases.map((tc) => tc.id));
          const newCases = cases.filter((tc) => !existingIds.has(tc.id));
          existing['test_cases'] = [...existingCases, ...newCases];
          writeFileSync(evalPath, serializeEvalSpec(existing as any));
          console.log(`  Appended ${newCases.length} test cases to ${evalPath}`);
          totalCases += newCases.length;
        } else {
          const spec = buildEvalSpec(definition, cases);
          writeFileSync(evalPath, serializeEvalSpec(spec));
          console.log(`  Created ${evalPath} (${cases.length} test cases)`);
          totalCases += cases.length;
        }
      } catch (err) {
        console.error(
          `  Failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    console.log(
      `\nDone! Generated ${totalCases} test cases for ${agentFiles.length} agent(s).`
    );
    console.log('Run: agent-eval run');
  });
