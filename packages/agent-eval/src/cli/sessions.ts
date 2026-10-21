import { Command } from 'commander';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadConfig } from '../config.js';
import { generateEvalDrafts } from '../sessions/evalgen.js';
import { importFromOpenCode } from '../sessions/import-opencode.js';
import { exportSessionsZip } from '../sessions/export.js';
import { formatAdvice } from '../sessions/advice.js';
import { fetchMissingChildren, findMissingChildren } from '../sessions/missing.js';
import { createClient } from 'llm-providers';
import { readdirSync, statSync } from 'node:fs';
import { formatTree, importSet } from '../sessions/set.js';
import { resolveAgentEvalLlm } from './providers.js';
import { analyzeStored, reviewStored, autoLinkSubagents, compareStored, fixTextStored, formatAnalysis, formatComparison, importText, suggestGroups } from '../sessions/service.js';
import { clearTriage, loadTriage, setTriage } from '../sessions/triage.js';
import { attachSession, cleanTags, labelSession, setTags, deleteSession, listSessions, projectKey, putSession, resolveSessionsDir } from '../sessions/store.js';
import { resolveDbPath } from './db-path.js';

/**
 * `agent-eval sessions …` (S24): import recorded OpenCode sessions, analyse them, and turn the findings into eval drafts.
 * Nothing here touches the project under analysis: sessions go to the session store, drafts to `<evals>/drafts/`.
 */

interface Common {
  project: string;
}

function setup(opts: Common): { dir: string; key: string; project: string } {
  const project = resolve(opts.project);
  const config = loadConfig();
  return { dir: resolveSessionsDir({ dbPath: resolveDbPath({ configStorage: config.storage }) }), key: projectKey(project), project };
}

const common = (c: Command): Command => c.option('--project <dir>', 'Project the sessions belong to (a directory with .opencode/)', '.');

export const sessionsCommand = new Command('sessions').description('Analyse recorded OpenCode sessions: problems, token burn, structure links, eval drafts');

common(sessionsCommand.command('import').description('Import session exports: files (`opencode export` JSON or the TUI markdown) and/or --id <sessionId> via the local opencode CLI (children are fetched too)'))
  .argument('[files...]', 'session export files')
  .option('--id <sessionId...>', 'import by id with `opencode export`')
  .option('--no-children', 'with --id: do not fetch subagent sessions')
  .option('--name <name>', 'name for the imported session (with several files: the same name for all)')
  .option('--parent <sessionId>', 'treat the imported session(s) as subagent sessions of this stored session (one whole)')
  .option('--set <name>', 'import all files / folders as one set: tag them and rebuild the agent -> subagent tree automatically')
  .action(async (files: string[], opts: Common & { id?: string[]; children: boolean; name?: string; parent?: string; set?: string }) => {
    const { dir, key, project } = setup(opts);
    let n = 0;
    // a folder stands for the session files in it
    const expanded = files.flatMap((f) => (existsSync(f) && statSync(f).isDirectory() ? readdirSync(f).filter((x) => /\.(jsonl?|md|markdown)$/i.test(x)).map((x) => join(f, x)) : [f]));
    if (opts.set !== undefined || expanded.length > 1 || expanded.length !== files.length) {
      const readable = expanded.filter((f) => existsSync(f));
      for (const f of expanded.filter((x) => !existsSync(x))) console.error(`${f}: file not found`);
      if (readable.length > 0) {
        const r = importSet(dir, key, readable.map((f) => ({ name: f, text: readFileSync(f, 'utf-8') })), opts.set ? { setName: opts.set } : {});
        for (const i of r.imported) console.log(`${i.replaced ? 'updated ' : 'imported'} ${i.id}  ${i.title}`);
        for (const f of r.failed) { console.error(`${f.file}: ${f.error}`); process.exitCode = 1; }
        console.log(`\n${r.imported.length} session(s) -> ${r.tree.length} tree(s)${r.tag ? `, tagged ${r.tag}` : ''}${r.link.linked.length ? `, ${r.link.linked.length} linked automatically` : ''}\n`);
        process.stdout.write(formatTree(r.tree));
        for (const a of r.link.ambiguous) console.log(`ambiguous ${a.child}: could belong to ${a.candidates.join(', ')} - use \`sessions attach\``);
        for (const l of r.loose) console.log(`not placed: ${l} (looks like a subagent session; its parent may be missing)`);
        n += r.imported.length;
      }
      files = [];
    }
    for (const file of files) {
      try {
        if (!existsSync(file)) throw new Error('file not found');
        const { session, replaced } = importText(dir, key, readFileSync(file, 'utf-8'), opts.name);
        if (opts.parent) attachSession(dir, key, session.id, opts.parent);
        console.log(`${replaced ? 'updated ' : 'imported'} ${session.id}  ${session.title}  (${session.source}, ${session.totals.turns} turns, ${session.children.length} child session(s))${session.totals.tokensEstimated ? '  tokens estimated' : ''}`);
        for (const w of session.warnings) console.log(`  note: ${w}`);
        n++;
      } catch (err) {
        console.error(`${file}: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
      }
    }
    for (const id of opts.id ?? []) {
      try {
        const r = await importFromOpenCode(id, project, { withChildren: opts.children });
        for (const s of r.sessions) {
          const { replaced } = putSession(dir, key, s);
          console.log(`${replaced ? 'updated ' : 'imported'} ${s.id}  ${s.title}  (${s.turns.length} turns)`);
          n++;
        }
        for (const f of r.failed) console.error(`  child ${f.id} not imported: ${f.error}`);
      } catch (err) {
        console.error(`${id}: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
      }
    }
    if (n === 0 && !process.exitCode) console.error('nothing to import: pass files and/or --id <sessionId>');
  });

common(sessionsCommand.command('list').description('List stored sessions of the project')).action((opts: Common) => {
  const { dir, key } = setup(opts);
  const rows = listSessions(dir, key);
  if (rows.length === 0) return void console.log('no sessions stored for this project');
  for (const r of rows) console.log(`${r.root ? 'root ' : '  └ '} ${r.id}  ${r.label ? `${r.label} — ` : ''}${r.title}${r.tags?.length ? `  #${r.tags.join(' #')}` : ''}  [${r.agent ?? '?'}]  added ${r.importedAt ? new Date(r.importedAt).toISOString().slice(0, 16).replace('T', ' ') : '?'}, ${r.turns} turns, ${r.toolCalls} tool calls, ${r.tokensEstimated ? '~' : ''}${r.tokens} tokens${r.childIds.length ? `, ${r.childIds.length} child` : ''}${r.unreadable ? '  UNREADABLE' : ''}`);
});

common(sessionsCommand.command('analyze').description('Analyse stored sessions (default: the 10 newest roots) and print problems, token burn and structure links'))
  .argument('[ids...]', 'root session ids (1-10)')
  .option('--atlas-config <file>', 'atlas config kept outside the project (groups etc.)')
  .option('--thresholds <file>', 'JSON file overriding rule thresholds, e.g. {"largeToolOutputChars": 50000}')
  .option('--expect <file>', 'JSON file with expected behaviour: {"stages": [...], "agents": {"name": {"requireSkills": [...]}}}')
  .option('--prices <file>', 'JSON file with USD per million tokens per model, e.g. {"gpt-x": {"input": 1, "output": 4}} (lets the advice speak about money)')
  .option('--format <fmt>', 'table | md | json', 'table')
  .option('--out <file>', 'write the report to a file instead of stdout')
  .action(async (ids: string[], opts: Common & { atlasConfig?: string; thresholds?: string; expect?: string; prices?: string; format: string; out?: string }) => {
    try {
      const { dir, key, project } = setup(opts);
      const { analysis, warning } = await analyzeStored(dir, key, { ids, project, ...(opts.prices ? { prices: JSON.parse(readFileSync(resolve(opts.prices), 'utf-8')) as unknown } : {}), ...(opts.atlasConfig ? { atlasConfig: resolve(opts.atlasConfig) } : {}), ...(opts.thresholds ? { thresholds: JSON.parse(readFileSync(resolve(opts.thresholds), 'utf-8')) as unknown } : {}), ...(opts.expect ? { expect: JSON.parse(readFileSync(resolve(opts.expect), 'utf-8')) as unknown } : {}) });
      if (warning) console.error(`warning: ${warning}`);
      const text = opts.format === 'json' ? JSON.stringify(analysis, null, 2) + '\n' : formatAnalysis(analysis, opts.format === 'md' ? 'md' : 'table');
      if (opts.out) {
        writeFileSync(resolve(opts.out), text, 'utf-8');
        console.log(`written: ${resolve(opts.out)}  (${analysis.findings.length} finding(s))`);
      } else process.stdout.write(text);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

common(sessionsCommand.command('evals').description('Generate eval drafts from the findings into <evals-dir>/drafts/ (never overwrites, nothing runs until you move a draft up)'))
  .argument('[ids...]', 'root session ids (1-10)')
  .option('--atlas-config <file>', 'atlas config kept outside the project')
  .option('--thresholds <file>', 'JSON file overriding rule thresholds')
  .option('--expect <file>', 'JSON file with expected behaviour (see analyze --help)')
  .option('--evals-dir <dir>', 'evals directory (default: <project>/evals, then config evals_dir)')
  .option('--dry-run', 'print what would be written')
  .action(async (ids: string[], opts: Common & { atlasConfig?: string; thresholds?: string; expect?: string; evalsDir?: string; dryRun?: boolean }) => {
    try {
      const { dir, key, project } = setup(opts);
      const { analysis, sessions } = await analyzeStored(dir, key, { ids, project, ...(opts.atlasConfig ? { atlasConfig: resolve(opts.atlasConfig) } : {}), ...(opts.thresholds ? { thresholds: JSON.parse(readFileSync(resolve(opts.thresholds), 'utf-8')) as unknown } : {}), ...(opts.expect ? { expect: JSON.parse(readFileSync(resolve(opts.expect), 'utf-8')) as unknown } : {}) });
      const drafts = generateEvalDrafts(sessions, analysis.findings);
      if (drafts.length === 0) return void console.log('no draft: the sessions have no root agent or no user message to replay');
      const evalsDir = resolve(opts.evalsDir ?? (existsSync(join(project, 'evals')) ? join(project, 'evals') : loadConfig().evals_dir));
      const draftsDir = join(evalsDir, 'drafts');
      for (const d of drafts) {
        const target = join(draftsDir, d.fileName);
        if (opts.dryRun) {
          console.log(`--- ${target}\n${d.yaml}`);
          continue;
        }
        if (existsSync(target)) {
          console.error(`skipped ${target} — already exists (review or delete it first)`);
          continue;
        }
        mkdirSync(draftsDir, { recursive: true });
        writeFileSync(target, d.yaml, 'utf-8');
        console.log(`wrote ${target}  (${d.spec.test_cases.length} case(s); covers: ${d.covers.join(', ') || 'budgets and happy-path only'}${d.notCovered.length ? `; not covered: ${d.notCovered.map((n) => n.rule).join(', ')}` : ''})`);
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

common(sessionsCommand.command('name').description('Give a stored session a name (empty name clears it)')).argument('<id>').argument('<name>').action((id: string, name: string, opts: Common) => {
  const { dir, key } = setup(opts);
  console.log(labelSession(dir, key, id, name) ? `named ${id}` : `${id}: not found`);
});

common(sessionsCommand.command('attach').description('Treat a stored session as a subagent session of another, so the analysis counts them as one whole; --detach undoes it'))
  .argument('<child>')
  .argument('[parent]')
  .option('--detach', 'make the session a standalone root again')
  .action((child: string, parent: string | undefined, opts: Common & { detach?: boolean }) => {
    try {
      const { dir, key } = setup(opts);
      if (!opts.detach && !parent) throw new Error('give the parent session id (or --detach)');
      attachSession(dir, key, child, opts.detach ? undefined : parent);
      console.log(opts.detach ? `${child} is a root again` : `${child} is now a subagent session of ${parent}`);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

common(sessionsCommand.command('tag').description('Set the tags of a stored session (used to group sessions for comparison); no tags clears them'))
  .argument('<id>')
  .argument('[tags...]')
  .action((id: string, tags: string[], opts: Common) => {
    const { dir, key } = setup(opts);
    console.log(setTags(dir, key, id, tags) ? `${id}: ${cleanTags(tags).join(', ') || '(no tags)'}` : `${id}: not found`);
  });

const triage = sessionsCommand.command('triage').description('Decide which kinds of finding are false alarms (dismissed: removed from analyses and evals) or known (accepted: kept, marked)');
common(triage.command('list').description('Show the decisions')).action((opts: Common) => {
  const { dir, key } = setup(opts);
  const entries = loadTriage(dir, key);
  if (entries.length === 0) return void console.log('no triage decisions');
  for (const e of entries) console.log(`${e.status.padEnd(9)} ${e.key}${e.note ? `  — ${e.note}` : ''}  (${e.at.slice(0, 10)})`);
});
for (const status of ['dismiss', 'accept'] as const) {
  common(triage.command(status).description(status === 'dismiss' ? 'Mark a rule (optionally for one agent / tool) as a false alarm' : 'Mark a rule (optionally for one agent / tool) as a known, real problem'))
    .argument('<rule>')
    .option('--agent <agent>', 'only for this agent')
    .option('--tool <tool>', 'only for this tool')
    .option('--note <text>', 'why')
    .action((rule: string, opts: Common & { agent?: string; tool?: string; note?: string }) => {
      try {
        const { dir, key } = setup(opts);
        const e = setTriage(dir, key, { rule, status: status === 'dismiss' ? 'dismissed' : 'accepted', ...(opts.agent ? { agent: opts.agent } : {}), ...(opts.tool ? { tool: opts.tool } : {}), ...(opts.note ? { note: opts.note } : {}) });
        console.log(`${e.status}: ${e.key}`);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    });
}
common(triage.command('clear').description('Remove a decision (key as shown by `triage list`, e.g. tool-error|*|*)')).argument('<key>').action((k: string, opts: Common) => {
  const { dir, key } = setup(opts);
  console.log(clearTriage(dir, key, k) ? `cleared ${k}` : `${k}: no such decision`);
});

common(sessionsCommand.command('similar').description('Suggest which stored sessions look like the same task (to compare them)')).action((opts: Common) => {
  const { dir, key } = setup(opts);
  const groups = suggestGroups(dir, key);
  if (groups.length === 0) return void console.log('no similar sessions found');
  groups.forEach((g, i) => console.log(`group ${i + 1}: ${g.ids.join(' ')}\n  ${g.title}`));
});

common(sessionsCommand.command('compare').description('Compare sessions (each id a column), or groups by tag (--tags before after): metrics, rules, stages, agents, path divergence'))
  .argument('[ids...]', 'root session ids')
  .option('--tags <tags...>', 'one column per tag, e.g. --tags before-fix after-fix')
  .option('--atlas-config <file>', 'atlas config kept outside the project')
  .option('--format <fmt>', 'table | json', 'table')
  .action(async (ids: string[], opts: Common & { tags?: string[]; atlasConfig?: string; format: string }) => {
    try {
      const { dir, key, project } = setup(opts);
      const r = await compareStored(dir, key, { ids, ...(opts.tags ? { tags: opts.tags } : {}) }, { project, ...(opts.atlasConfig ? { atlasConfig: resolve(opts.atlasConfig) } : {}) });
      process.stdout.write(opts.format === 'json' ? JSON.stringify(r.comparison, null, 2) + '\n' : formatComparison(r.comparison));
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

common(sessionsCommand.command('advice').description('Savings and speed suggestions for stored sessions: what to change to spend fewer tokens or finish sooner, with the estimated gain as a range, how sure it is, and what could go wrong'))
  .argument('[ids...]', 'root session ids (default: the newest roots)')
  .option('--atlas-config <file>', 'atlas config kept outside the project')
  .option('--thresholds <file>', 'JSON file overriding rule thresholds')
  .option('--expect <file>', 'JSON file with expected behaviour')
  .option('--prices <file>', 'JSON file with USD per million tokens per model')
  .option('--format <fmt>', 'table | md | json', 'table')
  .action(async (ids: string[], opts: Common & { atlasConfig?: string; thresholds?: string; expect?: string; prices?: string; format: string }) => {
    try {
      const { dir, key, project } = setup(opts);
      const read = (f: string): unknown => JSON.parse(readFileSync(resolve(f), 'utf-8')) as unknown;
      const { analysis, warning } = await analyzeStored(dir, key, { ids, project, ...(opts.atlasConfig ? { atlasConfig: resolve(opts.atlasConfig) } : {}), ...(opts.thresholds ? { thresholds: read(opts.thresholds) } : {}), ...(opts.expect ? { expect: read(opts.expect) } : {}), ...(opts.prices ? { prices: read(opts.prices) } : {}) });
      if (warning) console.error(`warning: ${warning}`);
      process.stdout.write(opts.format === 'json' ? JSON.stringify(analysis.advice, null, 2) + '\n' : formatAdvice(analysis.advice, opts.format === 'md'));
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

common(sessionsCommand.command('fetch-missing').description('Fetch the subagent sessions that stored sessions reference but that are not stored yet (local `opencode export`, every level); --list only shows them'))
  .option('--list', 'only list the missing sessions')
  .action(async (opts: Common & { list?: boolean }) => {
    const { dir, key, project } = setup(opts);
    if (opts.list) {
      const m = findMissingChildren(dir, key);
      for (const x of m) console.log(`${x.id}  level ${x.depth}  started by ${x.parentId}`);
      if (m.length === 0) console.log('nothing missing');
      return;
    }
    const r = await fetchMissingChildren(dir, key, project);
    for (const f of r.fetched) console.log(`fetched ${f.id}  level ${f.depth}  ${f.title}`);
    for (const f of r.failed) { console.error(`not fetched ${f.id}: ${f.error}`); process.exitCode = 1; }
    console.log(`${r.fetched.length} fetched, ${r.failed.length} failed, ${r.remaining.length} still missing`);
  });

common(sessionsCommand.command('export').description('Export sessions with all their subagent sessions as Markdown files in a ZIP (overview tree, one file per session, analysis)'))
  .argument('<ids...>', 'main session ids')
  .option('--out <file>', 'ZIP file to write', 'sessions-export.zip')
  .option('--no-analysis', 'leave the analysis out')
  .action(async (ids: string[], opts: Common & { out: string; analysis: boolean }) => {
    const { dir, key, project } = setup(opts);
    const r = await exportSessionsZip(dir, key, ids, { project, withAnalysis: opts.analysis });
    writeFileSync(opts.out, r.zip);
    console.log(`${opts.out}: ${r.files.length} file(s)${r.missing.length ? `; ${r.missing.length} referenced subagent session(s) not stored (run \`sessions fetch-missing\` first)` : ''}`);
  });

common(sessionsCommand.command('autolink').description('Link subagent sessions (titled "... (@agent subagent)") to the delegation that started them, at any depth'))
  .action((opts: Common) => {
    const { dir, key } = setup(opts);
    const r = autoLinkSubagents(dir, key);
    for (const l of r.linked) console.log(`linked ${l.child} -> ${l.parent} (${l.how})`);
    for (const a of r.ambiguous) console.log(`ambiguous ${a.child}: could belong to ${a.candidates.join(', ')} — use \`sessions attach\``);
    for (const u of r.unmatched) console.log(`no delegation found for ${u}`);
    if (r.linked.length + r.ambiguous.length + r.unmatched.length === 0) console.log('nothing to link');
  });

common(sessionsCommand.command('fix-prompt').description('Print a compact prompt (for Claude / OpenCode) or a tracker issue description for the warnings and errors found'))
  .argument('[ids...]', 'root session ids')
  .option('--format <fmt>', 'prompt | issue', 'prompt')
  .option('--lang <lang>', 'en | pl', 'en')
  .option('--min-severity <sev>', 'error | warning | info', 'warning')
  .option('--max-problems <n>', 'at most this many problems', '15')
  .option('--atlas-config <file>', 'atlas config kept outside the project')
  .option('--out <file>', 'write to a file instead of stdout')
  .action(async (ids: string[], opts: Common & { format: string; lang: string; minSeverity: string; maxProblems: string; atlasConfig?: string; out?: string }) => {
    try {
      const { dir, key, project } = setup(opts);
      const r = await fixTextStored(dir, key, { ...(ids.length ? { ids } : {}), format: opts.format === 'issue' ? 'issue' : 'prompt', lang: opts.lang === 'pl' ? 'pl' : 'en', minSeverity: (['error', 'warning', 'info'].includes(opts.minSeverity) ? opts.minSeverity : 'warning') as 'error' | 'warning' | 'info', maxProblems: Math.max(1, Number(opts.maxProblems) || 15) }, { project, ...(opts.atlasConfig ? { atlasConfig: resolve(opts.atlasConfig) } : {}) });
      if (opts.out) {
        writeFileSync(resolve(opts.out), r.text, 'utf-8');
        console.log(`written: ${resolve(opts.out)}  (${r.problems} problem(s), ~${r.tokens} tokens)`);
      } else process.stdout.write(r.text);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

common(sessionsCommand.command('review').description('Optional model review of the findings (verify) or of the final replies (opinion). Shows what would be sent; nothing is sent without --send'))
  .argument('[ids...]', 'root session ids')
  .option('--mode <mode>', 'verify | opinion', 'verify')
  .option('--send', 'really call the model (the judge role of agent-eval; see `agent-eval providers list`)')
  .option('--atlas-config <file>', 'atlas config kept outside the project')
  .action(async (ids: string[], opts: Common & { mode: string; send?: boolean; atlasConfig?: string }) => {
    try {
      const { dir, key, project } = setup(opts);
      const settings = opts.send ? resolveAgentEvalLlm({ projectRoot: project }) : undefined;
      const client = settings ? createClient('judge', settings, { usage: { caller: 'agent-eval sessions review', project } }) : undefined;
      const r = await reviewStored(dir, key, { ...(ids.length ? { ids } : {}), mode: opts.mode === 'opinion' ? 'opinion' : 'verify', confirm: !!opts.send }, { project, ...(opts.atlasConfig ? { atlasConfig: resolve(opts.atlasConfig) } : {}), ...(client ? { client } : {}) });
      if (!r.sent) {
        console.log(`Would send ${r.preview.items.length} item(s), ~${r.preview.estTokens} input tokens, to the judge role. Nothing was sent (use --send).`);
        for (const i of r.preview.items) console.log(`\n--- ${i.label} (${i.chars} chars)\n${i.text}`);
        return;
      }
      for (const x of r.results) console.log(`${x.verdict.padEnd(11)} ${x.id}${x.clarity ? `  clarity ${x.clarity}/5` : ''}  ${x.reason}${x.problems?.length ? `  [${x.problems.join('; ')}]` : ''}`);
      for (const e of r.errors) console.error(`failed ${e.id}: ${e.error}`);
      console.log(`\n${r.results.length} reviewed, tokens used: ${r.tokens.input} in / ${r.tokens.output} out. These are opinions of a model, not facts.`);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

common(sessionsCommand.command('rm').description('Remove stored sessions')).argument('<ids...>').action((ids: string[], opts: Common) => {
  const { dir, key } = setup(opts);
  for (const id of ids) console.log(deleteSession(dir, key, id) ? `removed ${id}` : `${id}: not found`);
});
