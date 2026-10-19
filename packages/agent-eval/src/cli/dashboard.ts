import { Command } from 'commander';
import { spawn, spawnSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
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

/** Newest mtime (ms) of the source files `next build` compiles; node_modules and build output are skipped. */
function newestSourceMtime(dir: string): number {
  let newest = 0;
  if (!existsSync(dir)) return 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestSourceMtime(full));
    else if (/\.(tsx?|jsx?|css|json|mjs|cjs)$/.test(entry.name) && entry.name !== 'tsconfig.tsbuildinfo') newest = Math.max(newest, statSync(full).mtimeMs);
  }
  return newest;
}

/** `dist/` of the workspace packages the dashboard bundle links in (atlas, llm-providers, agent-eval itself). */
function defaultWorkspaceDirs(dashboardDir: string): string[] {
  const packages = resolve(dashboardDir, '..', '..', '..');
  return [join(packages, 'atlas', 'dist'), join(packages, 'llm-providers', 'dist'), join(packages, 'agent-eval', 'dist')];
}

/**
 * Is there no usable production build in `<dashboardDir>/.next`? (S15) `next start` needs the output of `next build`, and
 * `next dev --turbopack` writes into the same `.next` directory: after a dev session the manifests no longer match and
 * `next start` dies with `routesManifest.dataRoutes is not iterable`. A build is also stale when a source file is newer
 * than it. Returns the reason, or `undefined` when the build can be used.
 */
export function prodBuildProblem(dashboardDir: string, workspaceDirs: string[] = defaultWorkspaceDirs(dashboardDir)): string | undefined {
  const buildId = join(dashboardDir, '.next', 'BUILD_ID');
  const routes = join(dashboardDir, '.next', 'routes-manifest.json');
  if (!existsSync(buildId)) return 'no production build yet';
  try {
    const manifest = JSON.parse(readFileSync(routes, 'utf-8')) as { dataRoutes?: unknown };
    if (!Array.isArray(manifest.dataRoutes)) return '.next was overwritten by `next dev` (routes-manifest has no dataRoutes)';
  } catch {
    return 'routes-manifest.json is missing or unreadable';
  }
  try {
    const builtAt = statSync(buildId).mtimeMs;
    if (newestSourceMtime(dashboardDir) > builtAt) return 'dashboard sources are newer than the build';
    // The server bundle also contains the workspace libraries (their linked dist/ is compiled in, e.g. opencode-atlas): a
    // rebuilt library must trigger a rebuild too, otherwise `--prod` keeps serving the old library code.
    for (const dir of workspaceDirs) if (newestSourceMtime(dir) > builtAt) return `${basename(resolve(dir, '..'))}/${basename(dir)} is newer than the build`;
  } catch {
    return 'could not compare sources with the build';
  }
  return undefined;
}

/**
 * `next build` of the dashboard. On Windows the first build usually fails at its very last step: copying the traced files into
 * `.next/standalone` needs symlinks, a privilege most accounts lack. By then everything `next start` needs is built (the build id
 * and the manifests exist); the standalone folder is not used by `next start` at all. So when that is the situation, drop the
 * half-written folder and carry on, instead of sending every new Windows user to the troubleshooting page.
 */
export function buildDashboardForProd(
  dashboardDir: string,
  deps: {
    run?: (command: string, args: string[], cwd: string) => { status: number | null };
    platform?: NodeJS.Platform;
    remove?: (dir: string) => void;
    /** Is `.next` a usable production build (defaults to `prodBuildProblem(dir) === undefined`)? */
    usable?: (dir: string) => boolean;
    log?: (s: string) => void;
  } = {},
): boolean {
  const run = deps.run ?? xSpawnSync;
  const log = deps.log ?? ((s: string) => console.log(s));
  const remove = deps.remove ?? ((dir: string) => rmSync(dir, { recursive: true, force: true }));
  const usable = deps.usable ?? ((dir: string) => prodBuildProblem(dir) === undefined);
  const standalone = join(dashboardDir, '.next', 'standalone');
  if (run('npx', ['next', 'build'], dashboardDir).status === 0) return true;
  if ((deps.platform ?? process.platform) !== 'win32' || !existsSync(standalone) || !usable(dashboardDir)) return false;
  remove(standalone);
  log('The build finished except for copying files into .next/standalone (Windows symlink permission). That folder is not needed to run the dashboard; continuing.');
  return true;
}

/** Argv for `npx next …` — always binds loopback so the UI is not on 0.0.0.0. */
export function dashboardNextArgs(opts: { port: string; prod?: boolean }): string[] {
  const cmd = opts.prod ? 'start' : 'dev';
  const args = ['next', cmd, '--hostname', '127.0.0.1', '--port', opts.port];
  if (!opts.prod) args.push('--turbopack');
  return args;
}

/**
 * The agent-eval package root (the directory that holds `src/dashboard`). It used to be `process.cwd()`, so the command only
 * worked from `packages/agent-eval`; now it also works from anywhere (repo root, a project directory) by falling back to the
 * package this file belongs to. The DB, config and projects file still follow the *current* directory / AGENT_EVAL_DB.
 */
export function resolveAgentEvalRoot(cwd: string, moduleUrl: string): string {
  if (existsSync(resolve(cwd, 'src', 'dashboard', 'package.json'))) return cwd;
  // dist/cli/dashboard.js → package root; src/cli/dashboard.ts (tests) → package root
  const fromModule = resolve(dirname(fileURLToPath(moduleUrl)), '..', '..');
  return existsSync(resolve(fromModule, 'src', 'dashboard', 'package.json')) ? fromModule : cwd;
}

export const dashboardCommand = new Command('dashboard')
  .description('Launch the eval results dashboard')
  .option('--port <port>', 'Port to listen on')
  .option('--prod', 'Run in production mode (next start instead of next dev)')
  .action((opts: { port?: string; prod?: boolean }) => {
    const pkgRoot = resolveAgentEvalRoot(process.cwd(), import.meta.url);
    const dashboardDir = resolve(pkgRoot, 'src', 'dashboard');
    const cmd = opts.prod ? 'start' : 'dev';

    if (!existsSync(resolve(dashboardDir, 'package.json'))) {
      console.error(`Dashboard not found at: ${dashboardDir}`);
      console.error('Reinstall or run this command from the agent-eval package (packages/agent-eval).');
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
    const srcRun = resolve(pkgRoot, 'src', 'cli', 'run.ts');
    if (existsSync(srcRun)) {
      const distRun = resolve(pkgRoot, 'dist', 'cli', 'run.js');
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
        const result = xSpawnSync('npm', ['run', 'build'], pkgRoot);
        if (result.status !== 0) {
          console.error('Failed to build agent-eval.');
          console.error('Try running `npm run build` from the agent-eval repo root.');
          process.exit(1);
        }
      }
    }

    // `--prod` (S15): the long-running mode — a dev server keeps growing (compilation caches, HMR); production stays flat.
    // Build on demand so `--prod` also works right after a dev session or an update.
    if (opts.prod) {
      const problem = prodBuildProblem(dashboardDir);
      if (problem) {
        console.log(`Building the dashboard for production (${problem})...`);
        if (!buildDashboardForProd(dashboardDir)) {
          console.error('Failed to build the dashboard (next build).');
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
