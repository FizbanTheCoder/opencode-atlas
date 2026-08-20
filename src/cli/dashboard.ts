import { Command } from 'commander';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const dashboardDir = resolve(__dirname, '..', 'dashboard');

export const dashboardCommand = new Command('dashboard')
  .description('Launch the eval results dashboard')
  .option('--port <port>', 'Port to listen on', '3000')
  .option('--prod', 'Run in production mode (next start instead of next dev)')
  .action((opts: { port: string; prod?: boolean }) => {
    const cmd = opts.prod ? 'start' : 'dev';
    const args = [cmd, '--port', opts.port];

    console.log(`Starting dashboard (next ${cmd}) on port ${opts.port}...`);
    console.log(`Dashboard directory: ${dashboardDir}`);

    const child = spawn('npx', ['next', ...args], {
      cwd: dashboardDir,
      stdio: 'inherit',
      shell: true,
    });

    child.on('error', (err) => {
      console.error(`Failed to start dashboard: ${err.message}`);
      console.error('Make sure to run "npm install" in src/dashboard/ first.');
      process.exit(1);
    });

    child.on('exit', (code) => {
      process.exit(code ?? 0);
    });
  });
