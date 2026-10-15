/**
 * The OpenCode skill (and an optional slash command) that teach an agent to run evals with `agent-eval verify`: after it has
 * written an eval, to run it; after it has fixed something, to run the regression check. The text is generated with the paths of
 * the machine it is installed on, so every command in it can be copied as it is.
 */

export interface SkillContext {
  /** Absolute path of the agent-eval executable script (`…/bin/agent-eval.js`). */
  cliPath: string;
  /** Absolute project directory the evals test (folder with `.opencode/`). */
  project: string;
  /** Absolute directory with the `*.eval.yaml` files. */
  evalsDir: string;
  /** Absolute path of the eval database (where baselines are read from). */
  dbPath: string;
  platform: NodeJS.Platform;
}

export const SKILL_NAME = 'agent-eval';
export const COMMAND_NAME = 'verify-evals';

const q = (p: string): string => `"${p.replace(/\\/g, '/')}"`;

export function skillMarkdown(c: SkillContext): string {
  const cli = `node ${q(c.cliPath)}`;
  const base = `${cli} verify --project-dir ${q(c.project)} --evals-dir ${q(c.evalsDir)} --json`;
  const envNote = c.platform === 'win32'
    ? `PowerShell: \`$env:AGENT_EVAL_DB = ${q(c.dbPath)}\` once per shell, bash: \`export AGENT_EVAL_DB=${q(c.dbPath)}\``
    : `\`export AGENT_EVAL_DB=${q(c.dbPath)}\``;
  return `---
name: ${SKILL_NAME}
description: Run the project's evals with agent-eval and tell whether they pass and whether a fix broke anything that passed before. Use right after you create or edit an eval (to run it), and after you change an agent, skill, command or prompt (regression check).
---

# Running evals with agent-eval

Use this skill in two situations:

1. **You just wrote or changed an eval** (a \`*.eval.yaml\` file in the evals directory): run it and see whether it passes.
2. **You just fixed something** (an agent, skill, command, prompt or tool): run the evals that cover it and check that nothing that
   passed before stopped passing (a *regression*).

Do not run the whole suite for a small change: it is slow and costs tokens. Choose the narrowest selection below.

## Setup (already filled in for this machine)

| What | Value |
|---|---|
| Project under test | \`${c.project}\` |
| Evals directory | \`${c.evalsDir}\` |
| Eval database (baselines live here) | \`${c.dbPath}\` |

Set the database once per shell so baselines are found whatever directory you are in: ${envNote}.

Every command below prints **one JSON document** on stdout and sets the exit code:
\`0\` everything passes · \`1\` a case fails or regressed · \`2\` the evals could not run / nothing selected / bad usage.

## 1. After writing or editing an eval — run it

\`\`\`
${base} --changed
\`\`\`

\`--changed\` selects the eval files that are new or modified in git. If the evals directory is not in git, name the file:
\`${base} --suite <file-name-without-.eval.yaml>\`. Add \`--case <id>\` to run one test case while you refine it.
To see what would run without running anything: add \`--list\`.

## 2. After a fix — regression check

Run the eval files that cover what you changed (the agent / skill name is usually in the file name):

\`\`\`
${base} --suite <name>
${base} --suite <name-one> --suite <name-two>
\`\`\`

The result is compared with the previous run of the same eval file (\`--baseline last\`, the default). Use
\`--baseline last-pass\` to compare with the last run that passed, which is stricter when the previous run was already red.
Before a bigger change is merged you may run everything: \`${base} --all\` (tell the user first: it can take long).

## Reading the result

\`verdict\` is one of:

| verdict | meaning | what to do |
|---|---|---|
| \`pass\` | everything selected passes, nothing regressed | report it, done |
| \`regression\` | a case that passed before fails now | your change broke it: fix the change, not the eval |
| \`fail\` | no regression, but a case does not pass (a new eval not passing yet, or one that was already failing) | decide whether the agent or the eval is wrong (below) |
| \`error\` | the evals could not run (runner error, timeout, nothing recorded) | says nothing about the agent: see "When it cannot run" |

Per case (\`suites[].cases[]\`): \`change\` is \`regression\`, \`fixed\`, \`new\`, \`still-failing\` or \`pass\`; \`failedAssertions\` lists what
was expected and what happened; \`outputPreview\` is the beginning of what the agent actually answered. \`flags\` mention a big jump in
tokens or time against the baseline: report them, they do not change the verdict. \`next\` in the output repeats the advice.

## Rules

- **Never weaken an eval just to make it pass.** Change an expectation only when it is wrong (it asserts something the agent was never
  supposed to do, or it is vaguer than what you meant), and say so in your report.
- A regression is fixed in the agent / skill / prompt you changed. If you cannot tell which change did it, look at \`git diff\`.
- After each fix run the same selection again. **At most three attempts**; then stop and report what still fails and what you tried.
- Do not edit files under the project's \`.opencode/\` that you were not asked to change in order to get a green result.
- Evals call a model and cost tokens. Do not repeat a run without having changed something.
- Quote the numbers in your report: how many cases passed, which regressed, which were fixed.

## When it cannot run (verdict \`error\`)

- Exit code \`2\` with \`problems\` naming a missing evals directory or an unknown file: fix the path or the file name.
- \`the run of … exited with code …\`: run \`${cli} providers doctor\` and make sure the \`opencode\` CLI works; then retry once.
- \`no run was recorded\`: the run failed before it stored anything; read the lines the command printed on stderr.

## Looking at older results

\`${cli} history --limit 10\` lists runs; \`${cli} compare <baselineRunId> <currentRunId>\` compares two. The dashboard
(\`${cli} dashboard --prod --port 3003\`) shows the same runs with every assertion.
`;
}

export function commandMarkdown(c: SkillContext): string {
  const base = `node ${q(c.cliPath)} verify --project-dir ${q(c.project)} --evals-dir ${q(c.evalsDir)} --json`;
  return `---
description: Run the evals for what changed and report pass / regression (uses the agent-eval skill)
---

Load the \`${SKILL_NAME}\` skill and follow it.

Task: $ARGUMENTS

If no task is given, verify the eval files that are new or modified in git:
\`${base} --changed\`
Then report the verdict, the cases that regressed or fail (with what was expected and what happened), and what you changed.
`;
}
