import { Command } from 'commander';

export const dashboardCommand = new Command('dashboard')
  .description('Launch the eval results dashboard')
  .option('--port <port>', 'Port to listen on', '3000')
  .action(() => {
    console.log('Next.js dashboard — coming soon');
  });
