import type { AgentRunner } from './interface.js';
import type { RunConfig, RunOutput } from '../types.js';
import { runTimedProcess, TimedProcessError } from './process.js';
import { SessionLogRecorder } from '../storage/session-log-recorder.js';

const IS_WIN = process.platform === 'win32';

/**
 * Fallback runner using `opencode run` CLI.
 * Used when SDK is not available or when command override is specified.
 *
 * The binary is spawned through `runTimedProcess` (→ `spawnArgv`), not `execFile`: a `.cmd`/`.bat`
 * shim cannot be executed on Windows without a shell (EINVAL), and a `.js` file is not executable
 * on its own. The other runners already go through `spawnArgv`; this one did not, which made
 * `agent-eval run --runner cli` fail on every Windows machine.
 */
export class CliRunner implements AgentRunner {
  constructor(private recorder?: SessionLogRecorder) {}

  /** The `opencode` executable: an explicit override first, then the platform default. */
  private resolveCommand(): string {
    const override = process.env['AGENT_EVAL_CLI_BIN']?.trim();
    if (override) return override;
    return IS_WIN ? 'opencode.cmd' : 'opencode';
  }

  async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
    const overallStartTime = Date.now();
    const startTime = process.hrtime.bigint();
    const command = this.resolveCommand();
    const args = ['run'];

    if (config.model) {
      args.push('--model', config.model);
    }
    args.push(prompt);

    let stdout = '';
    let stderr = '';
    let exitCode: number | undefined;
    let failure: Error | undefined;

    try {
      const res = await runTimedProcess(
        command,
        args,
        (config.timeout ?? 300) * 1000,
        undefined,
        config.cwd,
      );
      stdout = res.stdout;
      stderr = res.stderr;
      exitCode = res.code ?? undefined;
      if (exitCode !== 0) {
        failure = new Error(
          `opencode exited ${String(exitCode)}${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
        );
      }
    } catch (err) {
      failure = err instanceof Error ? err : new Error(String(err));
      if (err instanceof TimedProcessError) {
        stdout = err.stdout;
        stderr = err.stderr;
      }
    }

    const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;

    this.recorder?.record({
      testCaseId: config.testCaseId ?? 'unknown',
      runner: 'cli',
      command,
      args,
      cwd: config.cwd,
      stdout,
      stderr: failure ? stderr || failure.message : stderr,
      exitCode,
      startedAt: new Date(overallStartTime).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - overallStartTime,
      ...(failure ? { metadata: { error: failure.message } } : {}),
    });

    if (failure) {
      throw new Error(`CLI runner failed after ${elapsed.toFixed(0)}ms: ${failure.message}`);
    }

    return {
      output: stdout,
      tokens: { input: 0, output: 0 },
      cost: 0,
      duration: elapsed,
      trace: [],
    };
  }
}
