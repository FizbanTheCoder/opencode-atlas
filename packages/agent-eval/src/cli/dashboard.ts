import { Command } from 'commander';
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { initDatabase } from '../storage/database.js';
import { loadConfig } from '../config.js';
import { resolveDbPath } from './db-path.js';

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

/** Argv for `npx next …` — always binds loopback so the UI is not on 0.0.0.0. */
export function dashboardNextArgs(opts: { port: string; prod?: boolean }): string[] {
  const cmd = opts.prod ? 'start' : 'dev';
  const args = ['next', cmd, '--hostname', '127.0.0.1', '--port', opts.port];
  if (!opts.prod) args.push('--turbopack');
  return args;
}

export const dashboardCommand = new Command('dashboard')
  .description('Launch the eval results dashboard')
  .option('--port <port>', 'Port to listen on')
  .option('--prod', 'Run in production mode (next start instead of next dev)')
  .action((opts: { port?: string; prod?: boolean }) => {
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

    // The dashboard runs from `src/dashboard` (Next) and isn't compiled by `tsc`,
    // but it shells out to the compiled CLI in `dist/`. If `dist/` is stale,
    // dashboard filters (like `--spec`) can fail with "unknown option" errors.
    // In a repo checkout (src exists), rebuild when the CLI output is missing or
    // older than the sources.
    const srcRun = resolve(process.cwd(), 'src', 'cli', 'run.ts');
    if (existsSync(srcRun)) {
      const distRun = resolve(process.cwd(), 'dist', 'cli', 'run.js');
      let needsBuild = !existsSync(distRun);
      if (!needsBuild) {
        try {
          needsBuild = statSync(srcRun).mtimeMs > statSync(distRun).mtimeMs;
        } catch {
          needsBuild = true;
        }
      }

      if (needsBuild) {
        console.log('Building agent-eval (tsc) to sync CLI with dashboard...');
        const result = xSpawnSync('npm', ['run', 'build'], process.cwd());
        if (result.status !== 0) {
          console.error('Failed to build agent-eval.');
          console.error('Try running `npm run build` from the agent-eval repo root.');
          process.exit(1);
        }
      }
    }

    // Migrate the eval DB before Next opens it read-only (adds columns like
    // `runner` that older databases may lack). Honor AGENT_EVAL_DB / config.storage
    // instead of always rewriting to ./agent-eval.db.
    const config = loadConfig();
    const port = opts.port ?? String(config.dashboard.port || 3000);
    const dbPath = resolveDbPath({ configStorage: config.storage });
    initDatabase(dbPath).close();

    console.log(`Starting dashboard (next ${cmd}) on 127.0.0.1:${port}...`);
    console.log(`  → http://127.0.0.1:${port}`);

    const args = dashboardNextArgs({ port, prod: opts.prod });
    const child = xSpawn('npx', args, dashboardDir, {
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
