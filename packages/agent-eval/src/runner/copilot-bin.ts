import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Resolve the `copilot` executable.
 *
 * Node's `spawn(name)` on Windows does not search PATHEXT for extensionless
 * names, so the npm shim `copilot` (no suffix) fails with ENOENT. Prefer an
 * explicit override, then the npm `.cmd` shim, then the VS Code Copilot CLI
 * install path.
 */
export function resolveCopilotExecutable(
  configured?: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromOpts = configured?.trim();
  if (fromOpts) return fromOpts;
  const fromEnv = env['AGENT_EVAL_COPILOT_BIN']?.trim();
  if (fromEnv) return fromEnv;
  if (platform === 'win32') {
    const appdata = env['APPDATA'];
    if (appdata) {
      const npmShim = join(appdata, 'npm', 'copilot.cmd');
      if (existsSync(npmShim)) return npmShim;
      const vscodeCli = join(
        appdata,
        'Code',
        'User',
        'globalStorage',
        'github.copilot-chat',
        'copilotCli',
        'copilot.cmd',
      );
      if (existsSync(vscodeCli)) return vscodeCli;
      const vscodeBare = join(
        appdata,
        'Code',
        'User',
        'globalStorage',
        'github.copilot-chat',
        'copilotCli',
        'copilot',
      );
      if (existsSync(vscodeBare)) return vscodeBare;
    }
    return 'copilot.cmd';
  }
  return 'copilot';
}
