import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { RunResult } from '../types.js';

function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Generate JUnit XML from run results and write to file. */
export function generateJunit(
  results: RunResult[],
  outputPath: string
): void {
  const suites: string[] = [];

  for (const run of results) {
    const cases: string[] = [];
    for (const tc of run.testCases) {
      const failures = tc.assertions.filter((a) => !a.passed);
      if (failures.length === 0) {
        cases.push(
          `    <testcase name="${escXml(tc.caseId)}" classname="${escXml(run.agent)}" time="${(tc.duration / 1000).toFixed(3)}" />`
        );
      } else {
        const failMsgs = failures
          .map((f) => `[${f.type}] ${f.message ?? 'failed'}`)
          .join('\n');
        cases.push(
          [
            `    <testcase name="${escXml(tc.caseId)}" classname="${escXml(run.agent)}" time="${(tc.duration / 1000).toFixed(3)}">`,
            `      <failure message="${escXml(failures[0]!.message ?? 'assertion failed')}">${escXml(failMsgs)}</failure>`,
            `    </testcase>`,
          ].join('\n')
        );
      }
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
