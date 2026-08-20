import { Command } from 'commander';

export const generateCommand = new Command('generate')
  .description('Generate eval specs from project analysis')
  .option('--agent <name>', 'Agent to generate evals for')
  .action(() => {
    console.log('AI test generation — coming soon');
  });
