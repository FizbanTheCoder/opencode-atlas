import { Command } from 'commander';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { analyzeAudio } from '../addons/voice/metrics.js';
import { createLocalProvider, createProvider, labHome, pythonPath } from '../addons/voice/providers.js';
import { buildJudge, judgeOverrides, listVoiceSpecs, requireVoice, runVoiceForProject, type VoiceEnv } from '../addons/voice/service.js';
import { listRuns, readRun, resolveVoiceDir } from '../addons/voice/store.js';
import { writeVoiceReport } from '../addons/voice/run.js';
import { parseWav } from '../addons/voice/wav.js';
import { projectsFilePath, readProjectEntries, setAddon, voiceAddon } from '../addons/registry.js';
import { loadConfig } from '../config.js';
import { resolveAgentEvalLlm } from './providers.js';
import { resolveDbPath } from './db-path.js';
import { initDatabase } from '../storage/database.js';
import { mirrorVoiceRun } from '../addons/voice/mirror.js';
import { findProject } from '../addons/registry.js';

/**
 * `agent-eval voice …` — the OPTIONAL voice add-on: evals for voice agents (spoken question in, spoken reply out), Polish and
 * English. Off until a project enables it (`voice enable`); `run`, `runs` and `report` refuse projects where it is off.
 */

interface Common {
  project: string;
}

function setup(opts: Common): { project: string; env: VoiceEnv; dbPath: string } {
  const dbPath = resolveDbPath({ configStorage: loadConfig().storage });
  return { project: resolve(opts.project), dbPath, env: { projectsFile: projectsFilePath(dbPath), voiceDir: resolveVoiceDir({ dbPath }) } };
}

/** Also records a voice run in the eval database, so it is listed under Runs with the question and the answer to play. Never fails the run. */
function mirror(dbPath: string, env: VoiceEnv, project: string, voiceRunId: string, run: Parameters<typeof mirrorVoiceRun>[2]): boolean {
  try {
    const db = initDatabase(dbPath);
    try {
      return mirrorVoiceRun(db, voiceRunId, run, { project, projectName: findProject(env.projectsFile, project)?.['name'] as string | undefined });
    } finally {
      db.close();
    }
  } catch (e) {
    console.error(`(the run could not be added to Runs: ${e instanceof Error ? e.message : String(e)})`);
    return false;
  }
}

const common = (c: Command): Command => c.option('--project <dir>', 'Project (a directory registered in agent-eval.projects.json)', '.');
const fail = (e: unknown): void => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
};

export const voiceCommand = new Command('voice').description('OPTIONAL add-on: evals for voice agents — spoken input, spoken output, Polish and English (enable per project)');

common(voiceCommand.command('enable').description('Switch the voice add-on on for a project (the project must be registered: dashboard project picker)'))
  .option('--provider <name>', 'speech provider: local | mock | openai', 'local')
  .option('--specs <dir>', 'where the *.voice.yaml specs live (default <project>/voice-evals)')
  .option('--judge-provider <id>', 'LLM source of the model judge: a provider id from `providers list` (e.g. claude-code, opencode, openrouter)')
  .option('--judge-model <model>', 'model of the judge (provider default when omitted)')
  .action((opts: Common & { provider: string; specs?: string; judgeProvider?: string; judgeModel?: string }) => {
    try {
      const { project, env } = setup(opts);
      setAddon(env.projectsFile, project, 'voice', { enabled: true, provider: opts.provider as 'local', ...(opts.specs ? { specsDir: opts.specs } : {}), ...(opts.judgeProvider || opts.judgeModel ? { judge: { ...(opts.judgeProvider ? { provider: opts.judgeProvider } : {}), ...(opts.judgeModel ? { model: opts.judgeModel } : {}) } } : {}) });
      console.log(`voice add-on enabled for ${project} (speech: ${opts.provider}; specs: ${opts.specs ?? 'voice-evals'}; judge: ${opts.judgeProvider ?? 'the judge role of agent-eval'}${opts.judgeModel ? `/${opts.judgeModel}` : ''})`);
      if (opts.provider === 'openai') console.log('NOTE: the openai provider sends questions and replies to OpenAI and is billed to OPENAI_API_KEY.');
    } catch (e) {
      fail(e);
    }
  });

common(voiceCommand.command('disable').description('Switch the voice add-on off for a project (stored runs are kept)')).action((opts: Common) => {
  try {
    const { project, env } = setup(opts);
    setAddon(env.projectsFile, project, 'voice', null);
    console.log(`voice add-on disabled for ${project}`);
  } catch (e) {
    fail(e);
  }
});

common(voiceCommand.command('status').description('Which projects have the add-on on, and whether the local speech stack is ready')).action(async (opts: Common) => {
  const { env } = setup(opts);
  const projects = readProjectEntries(env.projectsFile);
  const on = projects.filter((p) => typeof p.path === 'string' && voiceAddon(env.projectsFile, p.path));
  console.log(on.length ? `enabled for: ${on.map((p) => String(p.path)).join(', ')}` : 'enabled for no project');
  console.log(`lab home: ${labHome()}  python: ${pythonPath()} ${existsSync(pythonPath()) ? '(found)' : '(MISSING — see docs/voice-addon.md)'}`);
});

common(voiceCommand.command('doctor').description('Check the local speech stack (Python, voices, Whisper)')).action(async () => {
  const home = labHome();
  const line = (ok: boolean, what: string, hint = ''): void => console.log(`${ok ? 'ok  ' : 'MISS'} ${what}${ok || !hint ? '' : `  → ${hint}`}`);
  console.log(`voice add-on doctor (lab home: ${home})`);
  line(true, `node ${process.version}`);
  line(existsSync(pythonPath()), `python environment: ${pythonPath()}`, 'python -m venv venv && venv/Scripts/pip install -r packages/agent-eval/tools/requirements.txt');
  for (const v of ['pl_PL-gosia-medium', 'en_US-lessac-medium']) line(existsSync(join(home, 'voices', `${v}.onnx`)), `voice ${v}`, `python -m piper.download_voices ${v} (inside ${join(home, 'voices')})`);
  if (existsSync(pythonPath())) {
    const p = createLocalProvider();
    try {
      const r = await p.ping();
      line(true, `speech worker answers (voices: ${r.voices.join(', ')}, whisper: ${r.whisper}, device: ${r.device})`);
    } catch (e) {
      line(false, `speech worker: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      p.close();
    }
  }
  console.log(`info OPENAI_API_KEY ${process.env['OPENAI_API_KEY'] ? 'is set (only used with provider openai)' : 'is not set (not needed for the local provider)'}`);
});

common(voiceCommand.command('specs').description('List the voice specs of the project')).action((opts: Common) => {
  try {
    const { project, env } = setup(opts);
    const { specsDir } = requireVoice(env, project);
    const specs = listVoiceSpecs(specsDir);
    console.log(specs.length ? specs.map((s) => `  ${s}`).join('\n') : `no *.voice.yaml in ${specsDir}`);
  } catch (e) {
    fail(e);
  }
});

common(voiceCommand.command('run').description('Run a voice spec: speak the questions, ask the agent, listen to the replies, assert'))
  .argument('<spec>', 'spec file name in the specs directory')
  .option('--provider <name>', 'speech provider override: local | mock | openai')
  .option('--case <id...>', 'only these cases')
  .option('--no-judge', 'skip llm_judge assertions (no model call)')
  .option('--judge-provider <id>', 'LLM source of the judge for this run (default: the add-on setting, then the judge role)')
  .option('--judge-model <model>', 'model of the judge for this run')
  .option('--keep-going', 'exit 0 even when cases fail')
  .action(async (spec: string, opts: Common & { provider?: string; case?: string[]; judge: boolean; keepGoing?: boolean; judgeProvider?: string; judgeModel?: string }) => {
    try {
      const { project, env, dbPath } = setup(opts);
      const { cfg } = requireVoice(env, project);
      let judge;
      if (opts.judge) {
        try {
          const cli = judgeOverrides(cfg, { provider: opts.judgeProvider, model: opts.judgeModel });
          judge = buildJudge(resolveAgentEvalLlm({ projectRoot: project, ...(cli ? { cli } : {}) }), project);
          if (cli) console.log(`judge: ${cli.roles.judge.provider ?? '(role provider)'}${cli.roles.judge.model ? `/${cli.roles.judge.model}` : ''}`);
        } catch (e) {
          console.error(`judge not available (${e instanceof Error ? e.message : String(e)}): llm_judge assertions will be skipped`);
        }
      }
      if (opts.provider === 'openai') console.error('NOTE: --provider openai sends questions and replies to OpenAI and is billed to OPENAI_API_KEY.');
      const r = await runVoiceForProject({ env, project, spec, ...(opts.provider ? { provider: opts.provider } : {}), judge, ...(opts.case ? { only: opts.case } : {}), log: (s) => console.log(s) });
      console.log(`\n${r.result.summary.passed}/${r.result.summary.cases} passed (${r.result.summary.attempts} attempts) — report: ${r.files.md}\nin the browser: ${pathToFileURL(r.files.html).href}  (or the Voice page of the dashboard)`);
      if (mirror(dbPath, env, project, r.runId, r.result)) console.log('also listed under Runs (runner: voice), with the question and the answer to play');
      if (r.result.summary.failed > 0 && !opts.keepGoing) process.exitCode = 1;
    } catch (e) {
      fail(e);
    }
  });

common(voiceCommand.command('runs').description('List stored runs of the project')).action((opts: Common) => {
  try {
    const { project, env } = setup(opts);
    requireVoice(env, project);
    const runs = listRuns(env.voiceDir, project);
    if (!runs.length) return void console.log('no runs yet');
    for (const r of runs) console.log(`${r.id}  ${r.summary.passed}/${r.summary.cases} passed  ${r.provider}${r.judge ? '+judge' : ''}  ${r.startedAt}`);
  } catch (e) {
    fail(e);
  }
});

common(voiceCommand.command('sync').description('Add the stored voice runs of the project that are not yet under Runs (they are added automatically from now on)')).action((opts: Common) => {
  try {
    const { project, env, dbPath } = setup(opts);
    requireVoice(env, project);
    let added = 0;
    for (const h of listRuns(env.voiceDir, project)) {
      const run = readRun(env.voiceDir, project, h.id);
      if (run && mirror(dbPath, env, project, h.id, run)) added += 1;
    }
    console.log(`${added} run(s) added to Runs`);
  } catch (e) {
    fail(e);
  }
});

common(voiceCommand.command('report').description('Rebuild report.html of a run (newest by default) and optionally open it in the browser'))
  .argument('[runId]')
  .option('--open', 'open it in the default browser')
  .action((runId: string | undefined, opts: Common & { open?: boolean }) => {
    try {
      const { project, env } = setup(opts);
      requireVoice(env, project);
      const id = runId ?? listRuns(env.voiceDir, project)[0]?.id;
      if (!id) throw new Error('no runs yet');
      const run = readRun(env.voiceDir, project, id);
      if (!run) throw new Error(`run not found: ${id}`);
      const files = writeVoiceReport(run);
      console.log(`report: ${files.html}\n${pathToFileURL(files.html).href}`);
      if (opts.open) {
        const cmd: [string, string[]] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', files.html]] : process.platform === 'darwin' ? ['open', [files.html]] : ['xdg-open', [files.html]];
        spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref();
      }
    } catch (e) {
      fail(e);
    }
  });

// small tools, independent of any project
voiceCommand.command('say').description('Speak a text to a WAV file').argument('<text...>').requiredOption('--out <file>').option('--lang <lang>', 'pl | en', 'en').option('--provider <name>', 'local | mock | openai', 'local')
  .action(async (text: string[], opts: { out: string; lang: string; provider: string }) => {
    const p = createProvider(opts.provider);
    try {
      const r = await p.tts({ text: text.join(' '), lang: opts.lang, out: resolve(opts.out) });
      console.log(`written ${resolve(opts.out)} (${r.durationMs} ms, synthesised in ${r.elapsedMs} ms by ${p.name})`);
    } catch (e) {
      fail(e);
    } finally {
      p.close();
    }
  });

voiceCommand.command('hear').description('Transcribe a WAV file').argument('<wav>').option('--lang <lang>', 'pl | en (default: detect)').option('--provider <name>', 'local | mock | openai', 'local')
  .action(async (wav: string, opts: { lang?: string; provider: string }) => {
    const p = createProvider(opts.provider);
    try {
      const r = await p.stt({ audio: resolve(wav), ...(opts.lang ? { lang: opts.lang } : {}) });
      console.log(JSON.stringify({ language: r.language, languageProbability: r.languageProbability, text: r.text, elapsedMs: r.elapsedMs }, null, 2));
    } catch (e) {
      fail(e);
    } finally {
      p.close();
    }
  });

voiceCommand.command('analyze').description('Signal metrics of a WAV file (level, silence, pauses, clipping)').argument('<wav>').action((wav: string) => {
  try {
    const w = parseWav(readFileSync(resolve(wav)));
    console.log(JSON.stringify({ file: wav, sampleRate: w.sampleRate, ...analyzeAudio(w.samples, w.sampleRate) }, null, 2));
  } catch (e) {
    fail(e);
  }
});

