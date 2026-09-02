import { describe, it, expect } from 'vitest';
import {
  PROGRESS_PREFIX,
  formatProgressLine,
  parseProgressLine,
  applyProgressEvent,
  emptyProgress,
  reduceProgressLog,
  type ProgressEvent,
} from '../../src/eval/progress.js';

describe('formatProgressLine / parseProgressLine', () => {
  it('round-trips a plan event as a single stderr line', () => {
    const event: ProgressEvent = {
      type: 'plan',
      total: 3,
      specs: [
        { name: 'greeter', cases: 1 },
        { name: 'calculator', cases: 2 },
      ],
    };
    const line = formatProgressLine(event);
    expect(line.startsWith(`${PROGRESS_PREFIX} `)).toBe(true);
    expect(parseProgressLine(line)).toEqual(event);
  });

  it('parses case-done from a chunk that includes trailing newline and noise', () => {
    const event: ProgressEvent = {
      type: 'case-done',
      index: 0,
      total: 2,
      spec: 'calculator',
      caseId: 'tc001_add',
      repeat: 0,
      status: 'pass',
      durationMs: 1200,
      completed: 1,
    };
    const line = formatProgressLine(event) + '\n';
    expect(parseProgressLine(line)).toEqual(event);
    expect(parseProgressLine('not a progress line')).toBeNull();
    expect(parseProgressLine(`${PROGRESS_PREFIX} {not-json}`)).toBeNull();
  });
});

describe('applyProgressEvent', () => {
  it('tracks percent complete from plan + case-done events', () => {
    let state = emptyProgress();
    state = applyProgressEvent(state, {
      type: 'plan',
      total: 4,
      specs: [{ name: 'calculator', cases: 4 }],
    });
    expect(state.total).toBe(4);
    expect(state.percent).toBe(0);

    state = applyProgressEvent(state, {
      type: 'case-start',
      index: 0,
      total: 4,
      spec: 'calculator',
      caseId: 'tc001_add',
      repeat: 0,
    });
    expect(state.current).toEqual({ spec: 'calculator', caseId: 'tc001_add', repeat: 0 });
    expect(state.cases[0]?.status).toBe('running');
    expect(state.percent).toBe(0);

    state = applyProgressEvent(state, {
      type: 'case-done',
      index: 0,
      total: 4,
      spec: 'calculator',
      caseId: 'tc001_add',
      repeat: 0,
      status: 'pass',
      durationMs: 800,
      completed: 1,
    });
    expect(state.completed).toBe(1);
    expect(state.percent).toBe(25);
    expect(state.cases[0]?.status).toBe('pass');
    expect(state.current).toBeNull();
  });
});

describe('reduceProgressLog', () => {
  it('rebuilds a snapshot from mixed stdout that contains progress lines', () => {
    const events: ProgressEvent[] = [
      { type: 'plan', total: 2, specs: [{ name: 'greeter', cases: 2 }] },
      { type: 'case-start', index: 0, total: 2, spec: 'greeter', caseId: 'a', repeat: 0 },
      { type: 'case-done', index: 0, total: 2, spec: 'greeter', caseId: 'a', repeat: 0, status: 'fail', durationMs: 10, completed: 1 },
      { type: 'case-start', index: 1, total: 2, spec: 'greeter', caseId: 'b', repeat: 0 },
    ];
    const log = [
      '▶ runner: opencode (1 spec(s))',
      ...events.map(formatProgressLine),
      'still running…',
    ].join('\n');
    const snap = reduceProgressLog(log);
    expect(snap.total).toBe(2);
    expect(snap.completed).toBe(1);
    expect(snap.percent).toBe(50);
    expect(snap.current).toEqual({ spec: 'greeter', caseId: 'b', repeat: 0 });
    expect(snap.cases.map((c) => c.status)).toEqual(['fail', 'running']);
  });
});
