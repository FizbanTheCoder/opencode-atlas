import { Command } from 'commander';
import { loadConfig } from '../config.js';
import { initDatabase } from '../storage/database.js';
import { getRun } from '../storage/runs.js';
import { resolveDbPath } from './db-path.js';

function pctChange(prev: number, curr: number): string {
  if (prev === 0) return 'N/A';
  const delta = ((curr - prev) / prev) * 100;
  const sign = delta >= 0 ? '+' : '';
  return `${sign}${delta.toFixed(1)}%`;
}

export const compareCommand = new Command('compare')
  .description('Compare two eval runs side-by-side')
  .argument('<runId1>', 'First run ID (baseline)')
  .argument('<runId2>', 'Second run ID (current)')
  .action((runId1: string, runId2: string) => {
    const config = loadConfig();
    const db = initDatabase(resolveDbPath({ configStorage: config.storage }));

    const run1 = getRun(db, runId1);
    const run2 = getRun(db, runId2);

    if (!run1) {
      console.error(`Run not found: ${runId1}`);
      process.exitCode = 1;
      db.close();
      return;
    }
    if (!run2) {
      console.error(`Run not found: ${runId2}`);
      process.exitCode = 1;
      db.close();
      return;
    }

    const tok1 = run1.totalTokens.input + run1.totalTokens.output;
    const tok2 = run2.totalTokens.input + run2.totalTokens.output;

    console.log('agent-eval — Run Comparison\n');
    console.log(''.padEnd(20) + 'Baseline'.padStart(15) + 'Current'.padStart(15) + 'Change'.padStart(15));
    console.log('─'.repeat(65));
    console.log(
      'Status'.padEnd(20) +
      run1.status.padStart(15) +
      run2.status.padStart(15)
    );
    console.log(
      'Tokens'.padEnd(20) +
      tok1.toLocaleString().padStart(15) +
      tok2.toLocaleString().padStart(15) +
      pctChange(tok1, tok2).padStart(15)
    );
    console.log(
      'Cost'.padEnd(20) +
      ('$' + run1.totalCost.toFixed(2)).padStart(15) +
      ('$' + run2.totalCost.toFixed(2)).padStart(15) +
      pctChange(run1.totalCost, run2.totalCost).padStart(15)
    );
    console.log(
      'Duration'.padEnd(20) +
      ((run1.totalDuration / 1000).toFixed(1) + 's').padStart(15) +
      ((run2.totalDuration / 1000).toFixed(1) + 's').padStart(15) +
      pctChange(run1.totalDuration, run2.totalDuration).padStart(15)
    );

    // Find regressions
    const regressions: string[] = [];
    for (const tc2 of run2.testCases) {
      const tc1 = run1.testCases.find((t) => t.caseId === tc2.caseId);
      if (tc1 && tc1.status === 'pass' && tc2.status !== 'pass') {
        regressions.push(tc2.caseId);
      }
    }

    // Find improvements
    const improvements: string[] = [];
    for (const tc2 of run2.testCases) {
      const tc1 = run1.testCases.find((t) => t.caseId === tc2.caseId);
      if (tc1 && tc1.status !== 'pass' && tc2.status === 'pass') {
        improvements.push(tc2.caseId);
      }
    }

    console.log('');
    if (regressions.length > 0) {
      console.log(`⚠ Regressions (${regressions.length}):`);
      for (const id of regressions) {
        console.log(`  ✗ ${id}`);
      }
    } else {
      console.log('✓ No regressions');
    }

    if (improvements.length > 0) {
      console.log(`✓ Improvements (${improvements.length}):`);
      for (const id of improvements) {
        console.log(`  ✓ ${id}`);
      }
    }

    db.close();
  });
