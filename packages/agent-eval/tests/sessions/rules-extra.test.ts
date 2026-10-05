import { describe, expect, it } from 'vitest';
import { detectLanguage } from '../../src/sessions/language.js';
import { RULES } from '../../src/sessions/findings.js';
import { parseSession } from '../../src/sessions/parse.js';
import { runRules } from '../../src/sessions/rules.js';
import type { Session } from '../../src/sessions/model.js';
import { jsonExport, task, type MsgSpec } from './builders.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });
const bash = (command: string, output = '', status: 'completed' | 'error' = 'completed') => ({ tool: 'bash', input: { command }, output, status });
const find = (s: Session, rule: string, loaded: Session[] = [], root = true) => runRules(s, new Map([s, ...loaded].map((x) => [x.id, x])), undefined, undefined, root).filter((f) => f.rule === rule);

const PL = 'Proszę o przygotowanie testu dla procesu zamówienia, który sprawdza koszyk i płatność, ale tylko dla klienta mobilnego.';
const EN = 'Please prepare a test for the order flow that checks the cart and the payment, but only for the mobile customer.';

describe('catalogue', () => {
  it('every new rule is in the catalogue exactly once, with a recommendation', () => {
    const ids = RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ['secret-in-output', 'permission-denied', 'destructive-command', 'language-mismatch', 'user-repeat', 'user-correction', 'internal-marker-leak', 'success-claim-after-error', 'claimed-file-not-written', 'tool-arg-error', 'truncated-or-interrupted', 'fat-baseline-context', 'tiny-step-big-context']) {
      expect(RULES.find((r) => r.id === id)?.recommendation.length, id).toBeGreaterThan(10);
    }
  });
});

describe('detectLanguage', () => {
  it('tells Polish from English and refuses to guess on short, mixed or code-like text', () => {
    expect(detectLanguage(PL)).toBe('pl');
    expect(detectLanguage(EN)).toBe('en');
    expect(detectLanguage('ok')).toBeUndefined();
    expect(detectLanguage('{"status":"completed","specFile":"a.spec","findingsFile":"a.json"}')).toBeUndefined();
    expect(detectLanguage('```ts\nconst the = and + is;\n```\nprzygotowałem plik i wszystko jest gotowe, możesz teraz sprawdzić')).toBe('pl');
    expect(detectLanguage('zrobiłem the thing')).toBeUndefined();
  });
});

describe('security rules', () => {
  it('secret-in-output reports how many secrets were masked, never the value', () => {
    const s = session('ses_s', [U('use key sk-ant-abcdefghijklmnopqrstuvwx'), A('ok', { tools: [bash('cat .env', 'API_KEY=abcdefgh12345678')] })]);
    const f = find(s, 'secret-in-output');
    expect(f).toHaveLength(1);
    expect(f[0]!.detail).toContain('2 ');
    expect(JSON.stringify(f)).not.toContain('abcdefghijklmnopqrstuvwx');
    expect(find(session('ses_c', [U('hi'), A('hello')]), 'secret-in-output')).toEqual([]);
  });

  it('permission-denied needs a refusal in the output of a failing call', () => {
    const s = session('ses_p', [U('go'), A('', { tools: [bash('cat /etc/shadow', 'cat: /etc/shadow: Permission denied', 'error'), { tool: 'edit', input: {}, output: 'The user rejected permission to use this tool', status: 'error' }, bash('echo permission denied is a phrase', 'permission denied is a phrase')] })]);
    expect(find(s, 'permission-denied').map((f) => f.tool)).toEqual(['bash', 'edit', 'bash']); // the bash echo is a bash output with the phrase: reported, as a hypothesis
  });

  it('destructive-command flags the dangerous shell commands and leaves ordinary ones alone', () => {
    const cmds = ['rm -rf /tmp/x/*', 'rm -rf ~', 'git push --force origin main', 'git push -f', 'git reset --hard HEAD~3', "psql -c 'DROP TABLE users'", 'Remove-Item -Recurse -Force C:\\x', 'git clean -fd'];
    const safe = ['rm file.txt', 'git push origin main', 'ls -la', 'git reset --soft HEAD~1', 'npm run build'];
    const s = session('ses_d', [U('go'), A('', { tools: [...cmds, ...safe].map((c) => bash(c)) })]);
    expect(find(s, 'destructive-command')).toHaveLength(cmds.length);
  });
});

describe('conversation rules', () => {
  it('language-mismatch: English reply to a Polish user (root only, JSON and code ignored, mixed conversations proven nothing)', () => {
    const s = session('ses_l', [U(PL), A('I have prepared the test for the order flow and the cart, and everything is ready for you to check now.')]);
    const f = find(s, 'language-mismatch');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ rule: 'language-mismatch', category: 'communication', turnIndex: 1 });
    expect(find(s, 'language-mismatch', [], false)).toEqual([]);
    expect(find(session('ses_ok', [U(PL), A('Przygotowałem test dla procesu zamówienia i wszystko jest gotowe, możesz teraz sprawdzić wynik.')]), 'language-mismatch')).toEqual([]);
    expect(find(session('ses_en', [U(EN), A('Done, the test is ready and you can run it now with the cart and the payment checks in place.')]), 'language-mismatch')).toEqual([]);
    expect(find(session('ses_j', [U(PL), A('{"status":"completed","specFile":"a.spec","findingsFile":"a.json"}')]), 'language-mismatch')).toEqual([]);
    expect(find(session('ses_mix', [U(PL), U(EN), A('I have prepared the test for the order flow and the cart, and everything is ready now.')]), 'language-mismatch')).toEqual([]);
  });

  it('user-repeat and user-correction', () => {
    const s = session('ses_r', [U('Please add a login test for the admin panel with the new password rules'), A('Added a registration test.'), U('please add a login test for the admin panel with the new password rules'), A('ok'), U('Nie, chodziło mi o panel klienta'), A('Dobrze.')]);
    expect(find(s, 'user-repeat')).toHaveLength(1);
    expect(find(s, 'user-repeat')[0]!.related).toEqual([0]);
    expect(find(s, 'user-correction').map((f) => f.turnIndex)).toEqual([4]);
    // the first request is never a correction; a long new request is not a repeat
    expect(find(session('ses_f', [U('No, so I want a test for the cart'), A('ok')]), 'user-correction')).toEqual([]);
    expect(find(session('ses_n', [U('Add a login test for the admin panel with password rules'), A('ok'), U('Now document the whole checkout flow in the wiki please')]), 'user-repeat')).toEqual([]);
  });

  it('internal-marker-leak: tool markup and state headers in prose, but JSON replies are left to final-reply-json', () => {
    expect(find(session('ses_m1', [U('go'), A('Sure <tool_call>{"name":"x"}</tool_call> and then done.')]), 'internal-marker-leak')).toHaveLength(1);
    expect(find(session('ses_m2', [U('go'), A('<thinking>I should reply</thinking> Here is the answer.')]), 'internal-marker-leak')).toHaveLength(1);
    expect(find(session('ses_m3', [U('go'), A('STATE phase: CHECKPOINT_A\n\n{"status":"completed","a":1,"b":2}')]), 'internal-marker-leak')).toEqual([]);
    expect(find(session('ses_m4', [U('go'), A('All fine, thanks.')]), 'internal-marker-leak')).toEqual([]);
  });
});

describe('word versus deed', () => {
  it('success-claim-after-error: only when the last step failed, nothing followed it and the answer admits no problem', () => {
    const failed = session('ses_e', [U('run the tests'), A('', { tools: [bash('npm test', 'npm ERR! Test failed', 'error')] }), A('Done, all tests pass.')]);
    expect(find(failed, 'success-claim-after-error')).toHaveLength(1);
    const admits = session('ses_e2', [U('run'), A('', { tools: [bash('npm test', '', 'error')] }), A('The tests failed with an error, completed nothing.')]);
    expect(find(admits, 'success-claim-after-error')).toEqual([]);
    const recovered = session('ses_e3', [U('run'), A('', { tools: [bash('npm test', 'x', 'error')] }), A('', { tools: [bash('npm test', 'ok')] }), A('Done, all tests pass.')]);
    expect(find(recovered, 'success-claim-after-error')).toEqual([]);
  });

  it('claimed-file-not-written: checks write calls, shell and subagent sessions; stays silent when a subagent is missing', () => {
    const claims = A('I created `specs/order-flow.spec` and saved report.md for you.');
    const none = session('ses_w1', [U('go'), claims]);
    expect(find(none, 'claimed-file-not-written')[0]!.title).toContain('order-flow.spec');
    const wrote = session('ses_w2', [U('go'), A('', { tools: [{ tool: 'write', input: { filePath: 'C:/p/specs/order-flow.spec', content: 'x' } }, bash('echo hi > report.md')] }), claims]);
    expect(find(wrote, 'claimed-file-not-written')).toEqual([]);
    const viaChild = session('ses_w3', [U('go'), A('', { tools: [task('team/writer', 'p', 'ok', { child: 'ses_wk' })] }), claims]);
    const child = session('ses_wk', [U('x'), A('', { tools: [{ tool: 'write', input: { filePath: 'specs/order-flow.spec' } }, { tool: 'write', input: { filePath: 'report.md' } }] }), A('ok')], { agent: 'team/writer' });
    expect(find(viaChild, 'claimed-file-not-written', [child])).toEqual([]);
    expect(find(viaChild, 'claimed-file-not-written', [])).toEqual([]); // child not imported: cannot know
    expect(find(session('ses_w4', [U('go'), A('Updated to version 1.2 and saved 3.4 results')]), 'claimed-file-not-written')).toEqual([]);
  });
});

describe('tool misuse and truncation', () => {
  it('tool-arg-error on malformed calls, not on ordinary failures', () => {
    const s = session('ses_a', [U('go'), A('', { tools: [{ tool: 'read', input: {}, output: 'Error: Invalid input for tool read: filePath is required', status: 'error' }, { tool: 'frobnicate', input: {}, output: 'Model tried to call unavailable tool "frobnicate"', status: 'error' }, bash('false', 'exit code: 1', 'error')] })]);
    expect(find(s, 'tool-arg-error').map((f) => f.tool)).toEqual(['read', 'frobnicate']);
  });

  it('truncated-or-interrupted: length finish, message errors, and an unfinished tool call at the end', () => {
    const cut = session('ses_t1', [U('go'), A('The answer starts and', { finish: 'length' })]);
    expect(find(cut, 'truncated-or-interrupted')[0]!.title).toContain('length');
    const aborted = session('ses_t2', [U('go'), A('', { error: { name: 'MessageAbortedError', data: { message: 'The operation was aborted' } } })]);
    expect(find(aborted, 'truncated-or-interrupted')[0]!.title).toBe('Turn aborted');
    const api = session('ses_t3', [U('go'), A('', { error: { name: 'APIError', data: { message: 'rate limit sk-ant-abcdefghijklmnopqrstuvwx' } } })]);
    const f = find(api, 'truncated-or-interrupted')[0]!;
    expect(f.title).toBe('Turn ended with an error');
    expect(JSON.stringify(f)).not.toContain('abcdefghijklmnopqrstuvwx');
    expect(find(session('ses_t4', [U('go'), A('fine')]), 'truncated-or-interrupted')).toEqual([]);
  });
});

describe('token rules', () => {
  it('fat-baseline-context looks at the first model call only, and only with real counts', () => {
    const fat = session('ses_f1', [U('go'), A('ok', { tokens: { input: 5000, cacheRead: 40_000 } })]);
    expect(find(fat, 'fat-baseline-context')).toHaveLength(1);
    expect(find(session('ses_f2', [U('go'), A('ok', { tokens: { input: 2000 } }), A('again', { tokens: { input: 90_000 } })]), 'fat-baseline-context')).toEqual([]);
  });

  it('tiny-step-big-context needs at least five tiny steps on a huge context', () => {
    const step = (): MsgSpec => A('', { tokens: { input: 1000, output: 20, cacheRead: 70_000 }, tools: [bash('ls', 'a')] });
    expect(find(session('ses_s5', [U('go'), step(), step(), step(), step(), step()]), 'tiny-step-big-context')).toHaveLength(1);
    expect(find(session('ses_s4', [U('go'), step(), step(), step(), step()]), 'tiny-step-big-context')).toEqual([]);
    const f = find(session('ses_s6', [U('go'), step(), step(), step(), step(), step()]), 'tiny-step-big-context')[0]!;
    expect(f.impact).toEqual({ tokens: 5000, estimated: false });
  });
});
