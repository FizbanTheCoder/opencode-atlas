import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { RunResult, TestCaseResult } from '../types.js';

function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function caseName(tc: TestCaseResult, index: number, counts: Map<string, number>): string {
  const total = counts.get(tc.caseId) ?? 1;
  if (total <= 1) return tc.caseId;
  return `${tc.caseId}[${index}/${total}]`;
}

function testCaseXml(tc: TestCaseResult, name: string, classname: string): string {
  const time = `time="${(tc.duration / 1000).toFixed(3)}"`;
  const open = `    <testcase name="${escXml(name)}" classname="${escXml(classname)}" ${time}`;
  if (tc.status === 'pass') {
    return `${open} />`;
  }
  if (tc.status === 'error' || tc.status === 'timeout') {
    const msg = tc.output || tc.status;
    return [
      `${open}>`,
      `      <error message="${escXml(msg)}">${escXml(msg)}</error>`,
      `    </testcase>`,
    ].join('\n');
  }
  const failures = tc.assertions.filter((a) => !a.passed);
  const failMsgs = failures.length > 0
    ? failures.map((f) => `[${f.type}] ${f.message ?? 'failed'}`).join('\n')
    : (tc.output || 'assertion failed');
  const first = failures[0]?.message ?? 'assertion failed';
  return [
    `${open}>`,
    `      <failure message="${escXml(first)}">${escXml(failMsgs)}</failure>`,
    `    </testcase>`,
  ].join('\n');
}

/** Generate JUnit XML from run results and write to file. */
export function generateJunit(
  results: RunResult[],
  outputPath: string
): void {
  const suites: string[] = [];

  for (const run of results) {
    const counts = new Map<string, number>();
    for (const tc of run.testCases) {
      counts.set(tc.caseId, (counts.get(tc.caseId) ?? 0) + 1);
    }
    const seen = new Map<string, number>();
    const cases: string[] = [];
    for (const tc of run.testCases) {
      const n = (seen.get(tc.caseId) ?? 0) + 1;
      seen.set(tc.caseId, n);
      cases.push(testCaseXml(tc, caseName(tc, n, counts), run.agent));
    }

    const failCount = run.testCases.filter(
      (tc) => tc.status !== 'pass'
    ).length;
    suites.push(
      [
        `  <testsuite name="${escXml(run.agent)}" tests="${run.testCases.length}" failures="${failCount}" time="${(run.totalDuration / 1000).toFixed(3)}">`,
        ...cases,
        `  </testsuite>`,
      ].join('\n')
    );
  }

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<testsuites>',
    ...suites,
    '</testsuites>',
  ].join('\n');

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, xml, 'utf-8');
}
