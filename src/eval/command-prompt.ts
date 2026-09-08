/**
 * OpenCode slash-command helpers: `.opencode/commands/<name>.md` files use
 * YAML frontmatter (`agent`, `description`) and `$ARGUMENTS` in the body.
 */

export interface CommandFrontmatter {
  agent?: string;
  description?: string;
  body: string;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

function frontmatterValue(block: string, key: string): string | undefined {
  const re = new RegExp(`^${key}\\s*:\\s*(.+)$`, 'im');
  const m = re.exec(block);
  if (!m?.[1]) return undefined;
  return m[1].trim().replace(/^['"]|['"]$/g, '');
}

/** Split an OpenCode command markdown file into frontmatter fields + body. */
export function parseCommandFrontmatter(md: string): CommandFrontmatter {
  const match = FRONTMATTER_RE.exec(md);
  if (!match) return { body: md };
  const block = match[1] ?? '';
  const body = md.slice(match[0].length);
  return {
    agent: frontmatterValue(block, 'agent'),
    description: frontmatterValue(block, 'description'),
    body,
  };
}

/**
 * Substitute `$ARGUMENTS` with the eval prompt. When the template has no
 * `$ARGUMENTS`, the prompt is appended as the user request (skill-style).
 */
export function expandCommandTemplate(body: string, userPrompt: string): string {
  if (/\$ARGUMENTS/.test(body)) {
    return body.replaceAll('$ARGUMENTS', userPrompt);
  }
  const trimmed = body.trimEnd();
  return `${trimmed}\n\n---\n\nUser request:\n${userPrompt}`;
}

/** Full prompt OpenCode/Copilot runners send for `mode: command`. */
export function wrapCommandPrompt(
  commandMd: string,
  commandName: string,
  userPrompt: string,
): string {
  const parsed = parseCommandFrontmatter(commandMd);
  const expanded = expandCommandTemplate(parsed.body, userPrompt);
  return [
    `You are executing the OpenCode command "/${commandName}".`,
    'Follow the command instructions below.',
    '',
    expanded.trim(),
  ].join('\n');
}
