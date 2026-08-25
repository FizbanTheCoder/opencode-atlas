'use client';

import { Fragment, useEffect, useState } from 'react';

interface SessionLog {
  id: string;
  testCaseId: string;
  runner: string;
  command: string;
  args: string[];
  cwd?: string;
  stdout: string;
  stderr: string;
  events?: string;
  exitCode?: number;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  sessionId?: string;
  metadata?: Record<string, unknown>;
}

export function SessionLogsTable({ runId }: { runId: string }) {
  const [logs, setLogs] = useState<SessionLog[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLogs(null);
    setError(null);
    fetch(`/api/runs/${runId}/session-logs`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<{ logs?: SessionLog[]; error?: string }>;
      })
      .then((data) => {
        if (cancelled) return;
        if (data.error) throw new Error(data.error);
        setLogs(data.logs ?? []);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  if (error) {
    return <div style={{ color: '#ef4444' }}>Failed to load session logs</div>;
  }

  if (!logs) {
    return <div>Loading session logs...</div>;
  }

  if (logs.length === 0) {
    return (
      <div style={{ color: '#94a3b8', fontStyle: 'italic' }}>
        No session logs available for this run.
      </div>
    );
  }

  return (
    <div style={{ marginTop: '2rem' }}>
      <h3 style={{ marginBottom: '1rem' }}>Session Logs</h3>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ borderBottom: '1px solid #334155' }}>
            <th style={{ textAlign: 'left', padding: '0.75rem' }}>Test Case</th>
            <th style={{ textAlign: 'left', padding: '0.75rem' }}>Runner</th>
            <th style={{ textAlign: 'left', padding: '0.75rem' }}>Exit Code</th>
            <th style={{ textAlign: 'left', padding: '0.75rem' }}>Duration</th>
            <th style={{ textAlign: 'left', padding: '0.75rem' }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => (
            <Fragment key={log.id}>
              <tr style={{ borderBottom: '1px solid #1e293b' }}>
                <td style={{ padding: '0.75rem' }}>{log.testCaseId}</td>
                <td style={{ padding: '0.75rem' }}>{log.runner}</td>
                <td style={{ padding: '0.75rem' }}>
                  {log.exitCode !== undefined ? log.exitCode : 'N/A'}
                </td>
                <td style={{ padding: '0.75rem' }}>
                  {log.durationMs !== undefined ? `${log.durationMs}ms` : 'N/A'}
                </td>
                <td style={{ padding: '0.75rem' }}>
                  <button
                    onClick={() =>
                      setExpandedId(expandedId === log.id ? null : log.id)
                    }
                    style={{
                      marginRight: '0.5rem',
                      padding: '0.25rem 0.75rem',
                      backgroundColor: '#3b82f6',
                      color: 'white',
                      border: 'none',
                      borderRadius: '0.25rem',
                      cursor: 'pointer',
                    }}
                  >
                    {expandedId === log.id ? 'Hide' : 'View'} Log
                  </button>
                  <a
                    href={`/api/test-cases/${log.testCaseId}/session-log?download=true`}
                    download
                    style={{
                      padding: '0.25rem 0.75rem',
                      backgroundColor: '#10b981',
                      color: 'white',
                      textDecoration: 'none',
                      borderRadius: '0.25rem',
                    }}
                  >
                    Download
                  </a>
                </td>
              </tr>
              {expandedId === log.id && (
                <tr>
                  <td colSpan={5} style={{ padding: '1rem', backgroundColor: '#0f172a' }}>
                    <div style={{ fontFamily: 'monospace', fontSize: '0.875rem' }}>
                      <div style={{ marginBottom: '1rem' }}>
                        <strong>Command:</strong> {log.command} {log.args.join(' ')}
                      </div>
                      {log.cwd && (
                        <div style={{ marginBottom: '1rem' }}>
                          <strong>Working Directory:</strong> {log.cwd}
                        </div>
                      )}
                      <details style={{ marginBottom: '1rem' }}>
                        <summary style={{ cursor: 'pointer', fontWeight: 'bold' }}>
                          STDOUT ({log.stdout.length} bytes)
                        </summary>
                        <pre style={{
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-all',
                          backgroundColor: '#1e293b',
                          padding: '1rem',
                          borderRadius: '0.25rem',
                          marginTop: '0.5rem',
                          maxHeight: '400px',
                          overflow: 'auto',
                        }}>
                          {log.stdout || '(empty)'}
                        </pre>
                      </details>
                      <details style={{ marginBottom: '1rem' }}>
                        <summary style={{ cursor: 'pointer', fontWeight: 'bold' }}>
                          STDERR ({log.stderr.length} bytes)
                        </summary>
                        <pre style={{
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-all',
                          backgroundColor: '#1e293b',
                          padding: '1rem',
                          borderRadius: '0.25rem',
                          marginTop: '0.5rem',
                          maxHeight: '400px',
                          overflow: 'auto',
                          color: '#ef4444',
                        }}>
                          {log.stderr || '(empty)'}
                        </pre>
                      </details>
                      {log.events && (
                        <details>
                          <summary style={{ cursor: 'pointer', fontWeight: 'bold' }}>
                            Events (JSONL)
                          </summary>
                          <pre style={{
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-all',
                            backgroundColor: '#1e293b',
                            padding: '1rem',
                            borderRadius: '0.25rem',
                            marginTop: '0.5rem',
                            maxHeight: '400px',
                            overflow: 'auto',
                          }}>
                            {log.events}
                          </pre>
                        </details>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
