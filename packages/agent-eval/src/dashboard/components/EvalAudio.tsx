'use client';

import { useEffect, useState } from 'react';

interface AudioMeta {
  hasInput: boolean;
  hasReply: boolean;
  audioAgent?: boolean;
  input?: { source: 'say' | 'file'; said?: string; lang?: string; transcript?: string; durationMs?: number };
  reply?: { transcript?: string; heard?: string; replyText?: string; durationMs?: number; missing?: string };
}

const h4: React.CSSProperties = { color: '#94a3b8', fontSize: '0.8rem', margin: '0 0 0.5rem', textTransform: 'uppercase', letterSpacing: '0.05em' };
const box: React.CSSProperties = { flex: '1 1 320px', padding: '0.75rem', backgroundColor: '#1e293b', borderRadius: '0.25rem' };
const line: React.CSSProperties = { margin: '0.35rem 0 0', color: '#cbd5e1', fontSize: '0.8rem', wordBreak: 'break-word' };
const dim: React.CSSProperties = { color: '#64748b' };

const seconds = (ms?: number): string => (ms === undefined ? '' : ` · ${(ms / 1000).toFixed(1)} s`);

/**
 * Listen to a classic eval case: the voice sample that was sent to the agent and the audio it answered with, with what the speech
 * engine heard in each — so a person can judge whether a case that passed really did. Renders nothing for cases without audio.
 */
export function EvalAudio({ testCaseId }: { testCaseId: string }) {
  const [meta, setMeta] = useState<AudioMeta | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`/api/test-cases/${encodeURIComponent(testCaseId)}/audio`)
      .then((r) => (r.ok ? (r.json() as Promise<AudioMeta>) : null))
      .then((m) => alive && setMeta(m))
      .catch(() => alive && setMeta(null));
    return () => {
      alive = false;
    };
  }, [testCaseId]);

  if (!meta) return null;
  const src = (kind: 'input' | 'reply') => `/api/test-cases/${encodeURIComponent(testCaseId)}/audio?kind=${kind}`;
  const input = meta.input;
  const reply = meta.reply;

  return (
    <div style={{ marginTop: '0.75rem' }}>
      <h4 style={h4}>Audio</h4>
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
        <div style={box}>
          <div style={{ color: '#e2e8f0', fontWeight: 600, fontSize: '0.85rem' }}>
            Input — what the agent was told{input ? <span style={dim}>{seconds(input.durationMs)}</span> : null}
          </div>
          {meta.hasInput ? <audio controls preload="none" src={src('input')} style={{ width: '100%', marginTop: '0.5rem' }} /> : <p style={{ ...line, ...dim }}>No input audio.</p>}
          {input?.said ? (
            <p style={line}>
              <span style={dim}>Said{input.lang ? ` (${input.lang})` : ''}: </span>
              {input.said}
            </p>
          ) : null}
          {input?.transcript ? (
            <p style={line}>
              <span style={dim}>Heard in the sample: </span>
              {input.transcript}
            </p>
          ) : null}
          {input?.source === 'file' ? <p style={{ ...line, ...dim }}>A recording from the spec.</p> : null}
        </div>
        <div style={box}>
          <div style={{ color: '#e2e8f0', fontWeight: 600, fontSize: '0.85rem' }}>
            Output — what the agent answered{reply ? <span style={dim}>{seconds(reply.durationMs)}</span> : null}
          </div>
          {meta.hasReply ? (
            <audio controls preload="none" src={src('reply')} style={{ width: '100%', marginTop: '0.5rem' }} />
          ) : (
            <p style={{ ...line, color: '#fca5a5' }}>{reply?.missing ?? 'The agent produced no audio.'}</p>
          )}
          {reply?.transcript ? (
            <p style={line}>
              <span style={dim}>Heard in the answer: </span>
              {reply.transcript}
            </p>
          ) : null}
          {reply?.replyText ? (
            <p style={line}>
              <span style={dim}>The agent&apos;s own text: </span>
              {reply.replyText}
            </p>
          ) : null}
          {reply?.heard ? (
            <p style={line}>
              <span style={dim}>What the agent understood: </span>
              {reply.heard}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
