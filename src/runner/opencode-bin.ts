import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Resolve the `opencode` executable.
 *
 * Node's `spawn(name)` on Windows does not search PATHEXT for extensionless
 * names, so the npm shim `opencode` (no suffix) fails with ENOENT even when
 * `opencode.cmd` is on PATH. Prefer an explicit override, then a resolved
 * npm shim, then `opencode.cmd`, then the bare name.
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
      const npmShim = join(appdata, 'npm', 'opencode.cmd');
      if (existsSync(npmShim)) return npmShim;
      const exe = join(appdata, 'npm', 'node_modules', 'opencode-ai', 'bin', 'opencode.exe');
      if (existsSync(exe)) return exe;
    }
    return 'opencode.cmd';
  }
  return 'opencode';
}
