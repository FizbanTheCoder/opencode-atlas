import { Command } from 'commander';

export const mapCommand = new Command('map')
  .description('Discover and map project agents and skills')
  .option('--dir <path>', 'Project directory to scan', '.')
  .action(() => {
    console.log('Project discovery — coming soon');
  });
