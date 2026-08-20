import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';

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

export const initCommand = new Command('init')
  .description('Initialize agent-eval project structure')
  .option('--from-opencode', 'Generate eval stubs from OpenCode project')
  .action((opts: { fromOpencode?: boolean }) => {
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
      // Stub generation from OpenCode project
      console.log('\n  --from-opencode: Scanning for agents and skills...');
      // Look for .opencode directory
      const opencodeDir = join(cwd, '.opencode');
      if (existsSync(opencodeDir)) {
        console.log('  Found .opencode/ — generating stubs...');
        // Generate stub eval specs for discovered agents
        const agentStubPath = join(evalsDir, 'opencode-agent.eval.yaml');
        if (!existsSync(agentStubPath)) {
          const stub = `agent: opencode-default
description: "Auto-generated eval stub for OpenCode agent"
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
          writeFileSync(agentStubPath, stub, 'utf-8');
          console.log('✓ Created evals/opencode-agent.eval.yaml');
        }
      } else {
        console.log('  No .opencode/ directory found — skipping stub generation.');
      }
    }

    console.log('\nDone! Edit evals/*.eval.yaml and run: agent-eval run');
  });
