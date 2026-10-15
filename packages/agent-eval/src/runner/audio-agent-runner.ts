import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgent, type AgentConfig, type VoiceAgent } from '../addons/voice/agents.js';
import { speechProvider } from '../audio/eval-audio.js';
import type { RunConfig, RunOutput } from '../types.js';
import type { AgentRunner } from './interface.js';

/**
 * Runner for an agent that is spoken to: the test case's audio goes in (an HTTP service, a command or a module — the same adapters
 * the Voice add-on uses, see `addons/voice/agents.ts`), the agent's spoken answer comes back as a file. Selected by `audio_agent:`
 * in an eval spec. The answer's text (`reply_text` from the service, else the speech engine's transcript of the audio) is the
 * `output` the ordinary text assertions see; the audio, the agent's own `heard` text, its `meta` and its timings are handed to the
 * `type: audio` assertions through `RunOutput.audio`.
 */
export class AudioAgentRunner implements AgentRunner {
  readonly attaches = true;
  private agent: Promise<VoiceAgent> | undefined;

  constructor(
    private readonly def: AgentConfig,
    private readonly opts: { baseDir: string; speech?: string | undefined; fetchImpl?: typeof fetch },
  ) {}

  private get(): Promise<VoiceAgent> {
    this.agent ??= createAgent(this.def, { provider: speechProvider(this.opts.speech), baseDir: this.opts.baseDir, ...(this.opts.fetchImpl ? { fetchImpl: this.opts.fetchImpl } : {}) });
    return this.agent;
  }

  async invoke(_prompt: string, config: RunConfig): Promise<RunOutput> {
    const audio = config.attachments?.[0];
    if (!audio) throw new Error('an audio_agent needs a spoken input: give the test case `audio:` (file or say)');
    const started = Date.now();
    const agent = await this.get();
    const outDir = mkdtempSync(join(tmpdir(), 'agent-eval-audio-agent-'));
    try {
      const answer = await agent.ask({ audio, lang: config.audioLang, caseId: config.testCaseId ?? 'case', outDir });
      return {
        output: answer.replyText ?? '',
        tokens: { input: 0, output: 0 },
        cost: 0,
        duration: Date.now() - started,
        trace: [],
        audio: {
          replyAudio: answer.replyAudio,
          ...(answer.replyText ? { replyText: answer.replyText } : {}),
          ...(answer.heard ? { heard: answer.heard } : {}),
          ...(answer.meta ? { meta: answer.meta } : {}),
          timings: answer.timings,
          cleanup: () => rmSync(outDir, { recursive: true, force: true }),
        },
      };
    } catch (err) {
      rmSync(outDir, { recursive: true, force: true });
      throw err;
    }
  }

  close(): void {
    void this.agent?.then((a) => a.close()).catch(() => undefined);
  }
}
