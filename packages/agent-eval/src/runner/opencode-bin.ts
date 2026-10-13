import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runTimedProcess } from './process.js';

/**
 * Resolve the `opencode` executable.
 *
 * Node's `spawn(name)` on Windows does not search PATHEXT for extensionless
 * names, so the npm shim `opencode` (no suffix) fails with ENOENT. Spawning
 * `opencode.cmd` without a shell fails with EINVAL. Prefer the real
 * `opencode.exe` under the npm prefix, then an explicit override.
 */
export function resolveOpenCodeExecutable(
  configured?: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromOpts = configured?.trim();
  if (fromOpts) return fromOpts;
  const fromEnv = env['AGENT_EVAL_OPENCODE_BIN']?.trim();
  if (fromEnv) return fromEnv;
  if (platform === 'win32') {
    const appdata = env['APPDATA'];
    if (appdata) {
      // OpenCode 2 ships as `@opencode/cli`, OpenCode 1 as `opencode-ai`.
      for (const pkg of [['@opencode', 'cli'], ['opencode-ai']]) {
        const exe = join(appdata, 'npm', 'node_modules', ...pkg, 'bin', 'opencode.exe');
        if (existsSync(exe)) return exe;
      }
      const npmShim = join(appdata, 'npm', 'opencode.cmd');
      if (existsSync(npmShim)) return npmShim;
    }
    return 'opencode.exe';
  }
  return 'opencode';
}

const majors = new Map<string, number>();

/**
 * Major version of the OpenCode binary (`opencode --version`, cached per executable). OpenCode 2 changed the command line:
 * no `run --dir` / `--attach` (the process directory and `--server` replace them) and `session export <id>` instead of `export <id>`.
 * `AGENT_EVAL_OPENCODE_MAJOR` overrides; an unreadable version (a test stub, an old build) means 1.
 */
export async function opencodeMajor(exe: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const forced = Number(env['AGENT_EVAL_OPENCODE_MAJOR']);
  if (Number.isInteger(forced) && forced > 0) return forced;
  const known = majors.get(exe);
  if (known !== undefined) return known;
  let major = 1;
  try {
    const r = await runTimedProcess(exe, ['--version'], 15_000);
    major = Number(/^\s*(?:opencode\s+)?v?(\d+)\.\d+/i.exec(r.stdout)?.[1]) || 1;
  } catch {
    // not runnable: keep the v1 command line
  }
  majors.set(exe, major);
  return major;
}
