import { Command } from 'commander';
import { runCommand } from './run.js';
import { historyCommand } from './history.js';
import { compareCommand } from './compare.js';
import { initCommand } from './init.js';
import { dashboardCommand } from './dashboard.js';
import { generateCommand } from './generate.js';
import { mapCommand } from './map.js';
import { exportAtlasCommand } from './export-atlas.js';
import { providersCommand } from './providers.js';
import { sessionsCommand } from './sessions.js';
import { voiceCommand } from './voice.js';
import { verifyCommand } from './verify.js';
import { skillCommand } from './skill.js';
import { trainCommand } from './train.js';

/** The whole `agent-eval` command tree (also read by `skill check`, which validates the commands named in the skills). */
export function buildProgram(): Command {
  const program = new Command()
    .name('agent-eval')
    .description('Evaluation framework for OpenCode agents and skills')
    .version('0.1.0');

  program.addCommand(runCommand);
  program.addCommand(historyCommand);
  program.addCommand(compareCommand);
  program.addCommand(initCommand);
  program.addCommand(dashboardCommand);
  program.addCommand(generateCommand);
  program.addCommand(mapCommand);
  program.addCommand(exportAtlasCommand);
  program.addCommand(providersCommand);
  program.addCommand(sessionsCommand);
  program.addCommand(voiceCommand);
  program.addCommand(verifyCommand);
  program.addCommand(skillCommand);
  program.addCommand(trainCommand);
  return program;
}
