import { Command } from 'commander';
import { execSync, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

/**
 * Resolve the dashboard directory.
 * Looks for src/dashboard relative to project root (where package.json lives).
 */
function findDashboardDir(): string {
  // Walk up from cwd to find the agent-eval root (has src/dashboard/)
  let dir = process.cwd();
  const srcDash = resolve(dir, 'src', 'dashboard');
  if (existsSync(resolve(srcDash, 'package.json'))) {
    return srcDash;
  }
  // Fallback: maybe we're running from the repo itself
  return srcDash;
}

export const dashboardCommand = new Command('dashboard')
  .description('Launch the eval results dashboard')
  .option('--port <port>', 'Port to listen on', '3000')
  .option('--prod', 'Run in production mode (next start instead of next dev)')
  .action((opts: { port: string; prod?: boolean }) => {
    const dashboardDir = findDashboardDir();
    const cmd = opts.prod ? 'start' : 'dev';

    if (!existsSync(resolve(dashboardDir, 'package.json'))) {
      console.error(`Dashboard not found at: ${dashboardDir}`);
      console.error('Make sure you are running from the agent-eval project root.');
      process.exit(1);
    }

    if (!existsSync(resolve(dashboardDir, 'node_modules'))) {
      console.log('Installing dashboard dependencies...');
      execSync(process.platform === 'win32' ? 'npm.cmd install' : 'npm install', { cwd: dashboardDir, stdio: 'inherit' });
    }

    console.log(`Starting dashboard (next ${cmd}) on port ${opts.port}...`);
    console.log(`Dashboard directory: ${dashboardDir}`);

    // Use npx next directly — cross-platform compatible
    const isWindows = process.platform === 'win32';
    const npxCmd = isWindows ? 'npx.cmd' : 'npx';

    const child = spawn(npxCmd, ['next', cmd, '--port', opts.port], {
      cwd: dashboardDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        AGENT_EVAL_DB: resolve(process.cwd(), 'agent-eval.db'),
      },
    });

    child.on('error', (err) => {
      console.error(`Failed to start dashboard: ${err.message}`);
      process.exit(1);
    });

    child.on('exit', (code) => {
      process.exit(code ?? 0);
    });
  });
