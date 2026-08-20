import { Command } from 'commander';
import { resolve } from 'node:path';
import { scanProject } from '../discovery/scanner.js';

export const mapCommand = new Command('map')
  .description('Discover and map project agents and skills')
  .option('--dir <path>', 'Project directory to scan', '.')
  .option('--json', 'Output as JSON')
  .option('--graph', 'Output as Mermaid dependency graph')
  .action((opts: { dir: string; json?: boolean; graph?: boolean }) => {
    const cwd = resolve(opts.dir);
    const map = scanProject(cwd);

    if (opts.json) {
      console.log(JSON.stringify(map, null, 2));
      return;
    }

    if (opts.graph) {
      console.log('```mermaid');
      console.log('graph TD');
      for (const dep of map.dependencies) {
        const style = dep.type === 'skill' ? '-.->|skill|' : '-->|subagent|';
        console.log(`  ${dep.from} ${style} ${dep.to}`);
      }
      console.log('```');
      return;
    }

    console.log(`\nProject Map — ${cwd}\n`);

    console.log(`Agents (${map.agents.length}):`);
    for (const a of map.agents) {
      const subs = a.subagents.length > 0 ? ` → [${a.subagents.join(', ')}]` : '';
      const sk = a.skills.length > 0 ? ` (skills: ${a.skills.join(', ')})` : '';
      console.log(`  ${a.name}${subs}${sk}`);
    }

    console.log(`\nSkills (${map.skills.length}):`);
    if (map.skills.length > 0) {
      console.log(`  ${map.skills.map((s) => s.name).join(', ')}`);
    }

    console.log(`\nCommands (${map.commands.length}):`);
    if (map.commands.length > 0) {
      console.log(`  ${map.commands.map((c) => c.name).join(', ')}`);
    }

    if (map.agentsMd) {
      console.log(`\nAGENTS.md: ${map.agentsMd.hardInvariants.length} hard invariants`);
      for (const inv of map.agentsMd.hardInvariants) {
        console.log(`  • ${inv}`);
      }
    }

    console.log(`\nDependencies (${map.dependencies.length}):`);
    for (const d of map.dependencies) {
      console.log(`  ${d.from} --[${d.type}]--> ${d.to}`);
    }
    console.log('');
  });
