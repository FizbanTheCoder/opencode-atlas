import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';

export interface TimedSpawnResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export class TimedProcessError extends Error {
  readonly stdout: string;
  readonly stderr: string;

  constructor(message: string, stdout = '', stderr = '') {
    super(message);
    this.name = 'TimedProcessError';
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

function winQuote(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

/**
 * Spawn an executable with argv (never a shell string on POSIX).
 * On Windows `.cmd`/`.bat` shims go through `cmd /s /c` with one quoted
 * command line so prompt text cannot be reparsed as extra commands.
 */
export function spawnArgv(exe: string, args: string[], cwd?: string, piped = false): ChildProcess {
  const stdio: StdioOptions = [piped ? 'pipe' : 'ignore', 'pipe', 'pipe'];
  // OpenCode 2 takes its working directory from $PWD (set by Git Bash / MSYS shells) before the real cwd, so keep the two in step.
  const env = cwd ? { ...process.env, PWD: cwd } : undefined;
  if (/\.(mjs|cjs|js)$/i.test(exe)) {
    return spawn(process.execPath, [exe, ...args], { stdio, cwd, env, detached: process.platform !== 'win32' });
  }
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe)) {
    const comspec = process.env['ComSpec'] || 'cmd.exe';
    return spawn(comspec, ['/d', '/s', '/c', windowsCmdLine(exe, args)], {
      stdio,
      cwd,
      env,
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(exe, args, {
    stdio,
    cwd,
    env,
    detached: process.platform !== 'win32',
  });
}

export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill('SIGKILL');
    } catch {
      /* gone */
    }
    return;
  }
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F']);
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
}

/**
 * Run a process with a timeout and optional AbortSignal. Stdio is always
 * captured, including on timeout/abort, so callers can record session logs. `stdin`, when given, is written to the process and closed.
 */
export function runTimedProcess(
  exe: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
  cwd?: string,
  stdin?: string,
): Promise<TimedSpawnResult> {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) {
      reject(new Error('Run cancelled'));
      return;
    }
    const child = spawnArgv(exe, args, cwd, stdin !== undefined);
    if (stdin !== undefined) {
      child.stdin?.on('error', () => undefined); // the process may exit before it has read everything
      child.stdin?.end(stdin);
    }
    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (err?: Error, result?: TimedSpawnResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolvePromise(result!);
    };

    const timer = setTimeout(() => {
      killProcessTree(child);
      finish(new TimedProcessError(`timed out after ${timeoutMs}ms`, stdout, stderr));
    }, timeoutMs);

    const onAbort = () => {
      killProcessTree(child);
      finish(new TimedProcessError('Run cancelled', stdout, stderr));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', (err) => finish(err));
    child.on('close', (code) => finish(undefined, { stdout, stderr, code }));
  });
}

/**
 * The command line for `cmd /d /s /c`.
 *
 * Every token is quoted, so a prompt with `&`, `|` or parentheses stays one argument. The whole
 * line is wrapped in a second pair of quotes: `/s` strips the first and the last quote character
 * of the string it receives, so without that pair cmd would run `prog" "arg` and report that it
 * is not a known command.
 */
export function windowsCmdLine(exe: string, args: string[]): string {
  return `"${[exe, ...args].map(winQuote).join(' ')}"`;
}
