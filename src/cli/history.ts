import { Command } from 'commander';
import { loadConfig } from '../config.js';
import { initDatabase } from '../storage/database.js';
import { listRuns } from '../storage/runs.js';
import { resolveDbPath } from './db-path.js';

export const historyCommand = new Command('history')
  .description('List previous eval runs')
  .option('--agent <name>', 'Filter by agent name')
  .option('--limit <n>', 'Maximum number of runs to show', '20')
  .action((opts: { agent?: string; limit: string }) => {
    const config = loadConfig();
    const db = initDatabase(resolveDbPath({ configStorage: config.storage }));

    const runs = listRuns(db, {
      agent: opts.agent,
      limit: parseInt(opts.limit, 10),
    });

    if (runs.length === 0) {
      console.log('No runs found.');
      db.close();
      return;
    }

    // Header
    console.log(
      'Run ID'.padEnd(38) +
      'Agent'.padEnd(20) +
      'Status'.padEnd(10) +
      'Duration'.padStart(10) +
      'Cost'.padStart(10) +
      'Timestamp'.padStart(22)
    );
    console.log('─'.repeat(110));

    for (const run of runs) {
      const dur = (run.total_duration / 1000).toFixed(1) + 's';
      const cost = '$' + run.total_cost.toFixed(2);
      const icon = run.status === 'pass' ? '✓' : run.status === 'fail' ? '✗' : '!';
      console.log(
        run.run_id.padEnd(38) +
        run.agent.padEnd(20) +
        `${icon} ${run.status}`.padEnd(10) +
        dur.padStart(10) +
        cost.padStart(10) +
        run.timestamp.padStart(22)
      );
    }

    console.log(`\n${runs.length} run(s) shown.`);
    db.close();
  });
