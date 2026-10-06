#!/usr/bin/env node
// voice-eval — EXPERIMENT: evals for voice agents (spoken question in, spoken answer out), Polish and English.
//   voice-eval doctor
//   voice-eval run <spec.voice-eval.json> [--provider local|mock|openai] [--out dir] [--case id] [--keep-going]
//   voice-eval say  "text" --lang pl|en --out file.wav [--provider ...]
//   voice-eval hear file.wav [--lang pl|en] [--provider ...]
//   voice-eval analyze file.wav
//   voice-eval report [runDir] [--open]     HTML report with audio players (newest run by default)
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createAgent, loadPromotions } from '../src/agents.js';
import { analyzeAudio } from '../src/audio-metrics.js';
import { createProvider, labHome, pythonPath } from '../src/providers.js';
import { loadSpec, runSpec, writeReport } from '../src/run.js';
import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseWav } from '../src/wav.js';

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) opt[key] = true;
      else { (opt[key] = opt[key] === undefined ? next : [].concat(opt[key], next)); i++; }
    } else pos.push(a);
  }
  return { pos, opt };
}

const { pos, opt } = parseArgs(process.argv.slice(2));
const [cmd, ...rest] = pos;
const provName = opt.provider ?? 'local';

async function main() {
  if (!cmd || opt.help) {
    console.log('voice-eval (experiment): doctor | run <spec> | say "text" --lang pl --out f.wav | hear f.wav | analyze f.wav\nSee experiments/voice-eval/README.md');
    return;
  }
  if (cmd === 'doctor') return doctor();
  if (cmd === 'report') return report();
  if (cmd === 'analyze') {
    const w = parseWav(readFileSync(rest[0]));
    return console.log(JSON.stringify({ file: rest[0], sampleRate: w.sampleRate, ...analyzeAudio(w.samples, w.sampleRate) }, null, 2));
  }
  const provider = createProvider(provName);
  try {
    if (cmd === 'say') {
      const out = resolve(String(opt.out ?? 'say.wav'));
      const r = await provider.tts({ text: rest.join(' '), lang: String(opt.lang ?? 'en'), out });
      return console.log(`written ${out} (${r.durationMs} ms, synthesised in ${r.elapsedMs} ms by ${provider.name})`);
    }
    if (cmd === 'hear') {
      const r = await provider.stt({ audio: resolve(rest[0]), lang: opt.lang && opt.lang !== true ? String(opt.lang) : undefined });
      return console.log(JSON.stringify({ language: r.language, languageProbability: r.languageProbability, text: r.text, elapsedMs: r.elapsedMs }, null, 2));
    }
    if (cmd === 'run') return await run(provider);
    console.error(`unknown command "${cmd}"`);
    process.exitCode = 2;
  } finally {
    provider.close();
  }
}

async function run(provider) {
  const specFile = resolve(rest[0] ?? '');
  if (!existsSync(specFile)) throw new Error(`spec not found: ${specFile}`);
  if (provName === 'openai') console.error('NOTE: --provider openai sends the generated questions and the agent replies to OpenAI and is billed to OPENAI_API_KEY.');
  const spec = loadSpec(specFile);
  const deps = { provider, promotions: loadPromotions() };
  const agent = createAgent(spec.agent, deps);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = resolve(String(opt.out ?? join(labHome(), 'runs', `${spec.name ?? 'run'}-${stamp}`)));
  const only = opt.case ? [].concat(opt.case).map(String) : undefined;
  console.log(`voice-eval: ${spec.cases.length} case(s), provider ${provider.name}, agent ${agent.name} → ${outDir}`);
  const result = await runSpec(spec, { provider, agent, makeAgent: (cfg) => createAgent(cfg, deps), outDir, specDir: dirname(specFile), ...(only ? { only } : {}), log: (s) => console.log(s) });
  const files = writeReport(result);
  console.log(`\n${result.summary.passed}/${result.summary.cases} passed — report: ${files.md}`);
  agent.close();
  if (result.summary.failed > 0 && !opt['keep-going']) process.exitCode = 1;
}

/** `report [runDir]` — (re)builds report.html of a run (default: the newest run) and, with --open, shows it in the browser. */
function report() {
  const runs = join(labHome(), 'runs');
  let dir = rest[0] ? resolve(rest[0]) : undefined;
  if (!dir) {
    const all = existsSync(runs) ? readdirSync(runs).map((n) => join(runs, n)).filter((p) => existsSync(join(p, 'report.json'))).sort((a, b) => statSync(join(b, 'report.json')).mtimeMs - statSync(join(a, 'report.json')).mtimeMs) : [];
    if (all.length === 0) throw new Error(`no runs in ${runs} — run \`voice-eval run …\` first`);
    dir = all[0];
  }
  const result = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf-8'));
  result.outDir = dir;
  const files = writeReport(result);
  const url = pathToFileURL(files.html).href;
  console.log(`report: ${files.html}
${url}`);
  if (opt.open) {
    const cmdline = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', files.html]] : process.platform === 'darwin' ? ['open', [files.html]] : ['xdg-open', [files.html]];
    spawn(cmdline[0], cmdline[1], { detached: true, stdio: 'ignore' }).unref();
  }
}

async function doctor() {
  const home = labHome();
  const py = pythonPath();
  const line = (ok, what, hint = '') => console.log(`${ok ? 'ok  ' : 'MISS'} ${what}${ok || !hint ? '' : `  → ${hint}`}`);
  console.log(`voice-eval doctor (lab home: ${home})`);
  line(true, `node ${process.version}`);
  line(existsSync(py), `python environment: ${py}`, 'python -m venv venv && venv/Scripts/pip install faster-whisper piper-tts (see README)');
  for (const v of ['pl_PL-gosia-medium', 'en_US-lessac-medium']) line(existsSync(join(home, 'voices', `${v}.onnx`)), `voice ${v}`, `python -m piper.download_voices ${v} (run inside ${join(home, 'voices')})`);
  if (existsSync(py)) {
    const p = createProvider('local');
    try {
      const r = await p.ping();
      line(true, `speech worker answers (voices: ${r.voices.join(', ')}, whisper: ${r.whisper}, device: ${r.device})`);
    } catch (e) {
      line(false, `speech worker: ${e.message}`);
    } finally {
      p.close();
    }
  }
  console.log(`info OPENAI_API_KEY ${process.env.OPENAI_API_KEY ? 'is set (only used with --provider openai)' : 'is not set (not needed for the local provider)'}`);
}

main().catch((e) => {
  console.error(`voice-eval: ${e.message}`);
  process.exitCode = 1;
});
