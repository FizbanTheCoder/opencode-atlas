import { Command } from 'commander';
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { initDatabase } from '../storage/database.js';

const IS_WIN = process.platform === 'win32';

/**
 * Spawn a process cross-platform.
 * On Windows wraps with `cmd /c` so that .cmd/.bat scripts resolve.
 */
function xSpawn(command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
  if (IS_WIN) {
    return spawn('cmd', ['/c', command, ...args], { cwd, stdio: 'inherit', env });
  }
  return spawn(command, args, { cwd, stdio: 'inherit', env });
}

function xSpawnSync(command: string, args: string[], cwd: string) {
  if (IS_WIN) {
    return spawnSync('cmd', ['/c', command, ...args], { cwd, stdio: 'inherit' });
  }
  return spawnSync(command, args, { cwd, stdio: 'inherit' });
}

export const dashboardCommand = new Command('dashboard')
  .description('Launch the eval results dashboard')
  .option('--port <port>', 'Port to listen on', '3000')
  .option('--prod', 'Run in production mode (next start instead of next dev)')
  .action((opts: { port: string; prod?: boolean }) => {
    const dashboardDir = resolve(process.cwd(), 'src', 'dashboard');
    const cmd = opts.prod ? 'start' : 'dev';

    if (!existsSync(resolve(dashboardDir, 'package.json'))) {
      console.error(`Dashboard not found at: ${dashboardDir}`);
      console.error('Run this command from the agent-eval project root.');
      process.exit(1);
    }

    if (!existsSync(resolve(dashboardDir, 'node_modules'))) {
      console.log('Installing dashboard dependencies...');
      const result = xSpawnSync('npm', ['install'], dashboardDir);
      if (result.status !== 0) {
        console.error('Failed to install dashboard dependencies.');
        process.exit(1);
      }
    }

    // Migrate the eval DB before Next opens it read-only (adds columns like
    // `runner` that older databases may lack).
    const dbPath = resolve(process.cwd(), 'agent-eval.db');
    initDatabase(dbPath).close();

    console.log(`Starting dashboard (next ${cmd}) on port ${opts.port}...`);
    console.log(`  → http://localhost:${opts.port}`);

    const child = xSpawn('npx', ['next', cmd, '--port', opts.port], dashboardDir, {
      ...process.env,
      AGENT_EVAL_DB: dbPath,
      AGENT_EVAL_ROOT: process.cwd(),
    });

    child.on('error', (err: Error) => {
      console.error(`Failed to start dashboard: ${err.message}`);
      process.exit(1);
    });

    child.on('exit', (code: number | null) => {
      process.exit(code ?? 0);
    });
  });
