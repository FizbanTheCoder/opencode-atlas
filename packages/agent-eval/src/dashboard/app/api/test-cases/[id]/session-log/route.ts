import { NextResponse } from 'next/server';
import { openDashboardDb } from '../../../../../lib/db';
import { getSessionLog } from '../../../../../../storage/session-logs';

function formatSessionLogForDownload(log: {
  testCaseId: string;
  runner: string;
  command: string;
  args: string[];
  cwd?: string;
  exitCode?: number;
  durationMs?: number;
  startedAt: string;
  completedAt?: string;
  stdout: string;
  stderr: string;
  events?: string;
  metadata?: Record<string, unknown>;
}): string {
  const lines = [
    `Test Case: ${log.testCaseId}`,
    `Runner: ${log.runner}`,
    `Command: ${log.command} ${log.args.join(' ')}`,
    `Working Directory: ${log.cwd ?? 'N/A'}`,
    `Exit Code: ${log.exitCode ?? 'N/A'}`,
    `Duration: ${log.durationMs ?? 'N/A'}ms`,
    `Started: ${log.startedAt}`,
    `Completed: ${log.completedAt ?? 'N/A'}`,
    '',
    '=== STDOUT ===',
    log.stdout || '(empty)',
    '',
    '=== STDERR ===',
    log.stderr || '(empty)',
  ];

  if (log.events) {
    lines.push('', '=== EVENTS (JSONL) ===', log.events);
  }

  if (log.metadata) {
    lines.push('', '=== METADATA ===', JSON.stringify(log.metadata, null, 2));
  }

  return lines.join('\n');
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const download = searchParams.get('download') === 'true';

    const db = openDashboardDb({ readonly: true });
    const log = getSessionLog(db, id);
    db.close();

    if (!log) {
      return NextResponse.json(
        { error: 'Session log not found' },
        { status: 404 },
      );
    }

    if (download) {
      const content = formatSessionLogForDownload(log);
      return new Response(content, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${id}-session.log"`,
        },
      });
    }

    return NextResponse.json(log);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('Error fetching session log:', message);
    return NextResponse.json(
      { error: 'Failed to fetch session log' },
      { status: 500 },
    );
  }
}
