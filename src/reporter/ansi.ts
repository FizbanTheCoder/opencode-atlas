/** Strip CSI/ANSI color sequences so OpenCode warnings stay readable in logs. */
export function stripAnsi(text: string): string {
  return text.replace(/\u001B\[[0-9;]*m/g, '');
}
