import { readFileSync } from 'node:fs';
import type { AgentsMdInfo } from '../types.js';

/**
 * Parse an AGENTS.md file to extract hard invariants, commands, and architecture text.
 */
export function parseAgentsMd(filepath: string): AgentsMdInfo {
  const content = readFileSync(filepath, 'utf-8');
  return {
    filepath,
    hardInvariants: extractListItems(content, /^## Hard invariants\b/im),
    commands: extractListItems(content, /^## Commands\b/im),
    architecture: extractSectionText(content, /^## Architecture\b/im),
  };
}

/**
 * Extract bullet/numbered list items from the section starting at `headingRe`
 * until the next `##` heading or EOF.
 */
function extractListItems(content: string, headingRe: RegExp): string[] {
  const match = headingRe.exec(content);
  if (!match) return [];

  const afterHeading = content.slice(match.index + match[0].length);
  const nextSection = afterHeading.search(/^## /m);
  const sectionBody = nextSection === -1 ? afterHeading : afterHeading.slice(0, nextSection);

  const items: string[] = [];
  // Match numbered list (1. …) or bullet list (- … / * …)
  for (const line of sectionBody.split('\n')) {
    const trimmed = line.trim();
    const listMatch = /^(?:\d+\.\s+|[-*]\s+)(.+)$/.exec(trimmed);
    if (listMatch?.[1]) {
      items.push(listMatch[1].trim());
    }
  }
  return items;
}

/**
 * Extract the raw text body of a `##` section (between heading and next `##` or EOF).
 */
function extractSectionText(content: string, headingRe: RegExp): string {
  const match = headingRe.exec(content);
  if (!match) return '';

  const afterHeading = content.slice(match.index + match[0].length);
  const nextSection = afterHeading.search(/^## /m);
  const sectionBody = nextSection === -1 ? afterHeading : afterHeading.slice(0, nextSection);
  return sectionBody.trim();
}
