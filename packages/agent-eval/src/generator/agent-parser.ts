import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parse as parseYaml } from 'yaml';

/** A section extracted from an agent markdown definition. */
export interface AgentSection {
  title: string;
  depth: number;
  content: string;
}

/** Structured representation of an OpenCode agent definition. */
export interface AgentDefinition {
  name: string;
  filepath: string;
  frontmatter: Record<string, unknown>;
  goal: string;
  fullContent: string;
  sections: AgentSection[];
}

/**
 * Parse an OpenCode agent markdown definition into structured data.
 * Extracts YAML frontmatter, heading sections, and goal statement.
 */
export function parseAgentDefinition(filepath: string): AgentDefinition {
  const raw = readFileSync(filepath, 'utf-8');
  const name = basename(filepath, '.md');

  // Extract frontmatter
  let frontmatter: Record<string, unknown> = {};
  let body = raw;
  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (fmMatch) {
    try {
      frontmatter = parseYaml(fmMatch[1]!) as Record<string, unknown>;
    } catch {
      /* ignore parse errors */
    }
    body = fmMatch[2]!;
  }

  // Extract sections by heading
  const sections: AgentSection[] = [];
  const lines = body.split('\n');
  let currentSection: AgentSection | null = null;
  const contentLines: string[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+)/);
    if (headingMatch) {
      if (currentSection) {
        currentSection.content = contentLines.join('\n').trim();
        sections.push(currentSection);
        contentLines.length = 0;
      }
      currentSection = {
        title: headingMatch[2]!.trim(),
        depth: headingMatch[1]!.length,
        content: '',
      };
    } else {
      contentLines.push(line);
    }
  }
  if (currentSection) {
    currentSection.content = contentLines.join('\n').trim();
    sections.push(currentSection);
  }

  // Extract goal
  const goalMatch = body.match(/GOAL:\s*(.+?)(?:\n|$)/i);
  const goal = goalMatch?.[1]?.trim() ?? '';

  return { name, filepath, frontmatter, goal, fullContent: body, sections };
}
