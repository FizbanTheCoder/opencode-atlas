import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { scanProject } from '../discovery/scanner.js';

const DEFAULT_CONFIG = `evals_dir: ./evals
storage: ./agent-eval.db
runner:
  type: opencode
  timeout: 300
dashboard:
  port: 3000
  host: localhost
ci:
  junit: true
  threshold: 90
`;

const EXAMPLE_EVAL = `agent: my-agent
description: "Example eval — replace with your agent"

runner:
  model: anthropic/claude-sonnet-4-20250514
  timeout: 60

test_cases:
  - id: tc001_hello
    description: "Agent responds to a greeting"
    prompt: "Say hello and introduce yourself."
    assert:
      - type: contains
        value: "hello"
    tags: [smoke]

metrics:
  token_budget: 10000
  time_budget: 30
`;

/** Write one eval stub per discovered agent/skill. Returns created filenames. */
export async function generateOpencodeEvalStubs(cwd: string, evalsDir: string): Promise<string[]> {
  const created: string[] = [];
  const map = await scanProject(cwd);
  for (const agent of map.agents) {
    // Nested agents (`folder/name`) get their short name — the form eval specs and @mentions use.
    const name = agent.shortName ?? agent.name;
    const file = `${name}.eval.yaml`;
    const dest = join(evalsDir, file);
    if (existsSync(dest)) continue;
    writeFileSync(dest, agentStubYaml(name), 'utf-8');
    created.push(file);
  }
  for (const skill of map.skills) {
    const file = `${skill.name}.eval.yaml`;
    const dest = join(evalsDir, file);
    if (existsSync(dest)) continue;
    writeFileSync(dest, skillStubYaml(skill.name), 'utf-8');
    created.push(file);
  }
  return created;
}

function agentStubYaml(name: string): string {
  return `agent: ${name}
description: "Auto-generated eval stub for ${name}"
level: e2e
mode: standalone

runner:
  timeout: 120

test_cases:
  - id: tc001_basic
    description: "Agent handles a basic prompt"
    prompt: "List the files in the current directory."
    assert:
      - type: contains
        value: "."
    tags: [smoke, auto-generated]
`;
}

function skillStubYaml(name: string): string {
  return `skill: ${name}
mode: skill
description: "Auto-generated eval stub for skill ${name}"
level: e2e

runner:
  timeout: 120

test_cases:
  - id: tc001_basic
    description: "Skill handles a basic prompt"
    prompt: "Follow the ${name} skill."
    assert:
      - type: contains
        value: "."
    tags: [smoke, auto-generated]
`;
}

export const initCommand = new Command('init')
  .description('Initialize agent-eval project structure')
  .option('--from-opencode', 'Generate eval stubs from OpenCode project')
  .action(async (opts: { fromOpencode?: boolean }) => {
    const cwd = process.cwd();
    const evalsDir = join(cwd, 'evals');
    const configPath = join(cwd, 'agent-eval.config.yaml');

    // Create evals directory
    if (!existsSync(evalsDir)) {
      mkdirSync(evalsDir, { recursive: true });
      console.log('✓ Created evals/');
    } else {
      console.log('  evals/ already exists');
    }

    // Create config file
    if (!existsSync(configPath)) {
      writeFileSync(configPath, DEFAULT_CONFIG, 'utf-8');
      console.log('✓ Created agent-eval.config.yaml');
    } else {
      console.log('  agent-eval.config.yaml already exists');
    }

    // Create example eval if evals dir is empty or new
    const examplePath = join(evalsDir, 'example.eval.yaml');
    if (!existsSync(examplePath)) {
      writeFileSync(examplePath, EXAMPLE_EVAL, 'utf-8');
      console.log('✓ Created evals/example.eval.yaml');
    } else {
      console.log('  evals/example.eval.yaml already exists');
    }

    if (opts.fromOpencode) {
      console.log('\n  --from-opencode: Scanning for agents and skills...');
      const opencodeDir = join(cwd, '.opencode');
      if (existsSync(opencodeDir)) {
        const created = await generateOpencodeEvalStubs(cwd, evalsDir);
        if (created.length === 0) {
          console.log('  Found .opencode/ — stubs already exist or nothing to generate.');
        } else {
          for (const file of created) {
            console.log(`✓ Created evals/${file}`);
          }
        }
      } else {
        console.log('  No .opencode/ directory found — skipping stub generation.');
      }
    }

    console.log('\nDone! Edit evals/*.eval.yaml and run: agent-eval run');
  });
