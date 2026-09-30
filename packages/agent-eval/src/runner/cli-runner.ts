import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentRunner } from './interface.js';
import type { RunConfig, RunOutput } from '../types.js';
import { SessionLogRecorder } from '../storage/session-log-recorder.js';

const execFileAsync = promisify(execFile);
const IS_WIN = process.platform === 'win32';

/**
 * Fallback runner using `opencode run` CLI.
 * Used when SDK is not available or when command override is specified.
 */
export class CliRunner implements AgentRunner {
  constructor(private recorder?: SessionLogRecorder) {}

  async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
    const overallStartTime = Date.now();
    const startTime = process.hrtime.bigint();
    const command = IS_WIN ? 'opencode.cmd' : 'opencode';
    const args = ['run'];

    if (config.model) {
      args.push('--model', config.model);
    }
    args.push(prompt);

    try {
      const { stdout, stderr } = await execFileAsync(command, args, {
        cwd: config.cwd,
        timeout: (config.timeout ?? 300) * 1000,
        maxBuffer: 10 * 1024 * 1024,
      });

      const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;

      this.recorder?.record({
        testCaseId: config.testCaseId ?? 'unknown',
        runner: 'cli',
        command,
        args,
        cwd: config.cwd,
        stdout,
        stderr: stderr ?? '',
        exitCode: 0,
        startedAt: new Date(overallStartTime).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - overallStartTime,
      });

      return {
        output: stdout,
        tokens: { input: 0, output: 0 },
        cost: 0,
        duration: elapsed,
        trace: [],
      };
    } catch (err) {
      const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;

      this.recorder?.record({
        testCaseId: config.testCaseId ?? 'unknown',
        runner: 'cli',
        command,
        args,
        cwd: config.cwd,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        exitCode: undefined,
        startedAt: new Date(overallStartTime).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - overallStartTime,
        metadata: { error: err instanceof Error ? err.message : String(err) },
      });

      throw new Error(
        `CLI runner failed after ${elapsed.toFixed(0)}ms: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }
}
