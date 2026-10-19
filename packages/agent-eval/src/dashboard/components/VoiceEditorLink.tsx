'use client';

import { useEffect, useState } from 'react';
import { getCurrentProject } from '../lib/current-project';

/** On the eval editor: a pointer to the voice-spec editor, shown only while the voice add-on is on for the current project. */
export default function VoiceEditorLink() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const project = getCurrentProject();
    if (!project.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(project)) return;
    fetch(`/api/voice/status?project=${encodeURIComponent(project)}`)
      .then((r) => setOn(r.ok))
      .catch(() => setOn(false));
  }, []);
  if (!on) return null;
  return (
    <p style={{ margin: '0 0 1rem', padding: '0.6rem 0.9rem', backgroundColor: '#1e293b', borderRadius: '0.5rem', fontSize: '0.85rem' }}>
      An eval where the agent is <strong>spoken to</strong> and answers by voice: write it here with <strong>+ New audio spec</strong> — it runs
      and is listed under <a href="/runs" style={{ color: '#38bdf8' }}>Runs</a> like any eval, with the question and the answer to play. The
      separate <a href="/voice?tab=editor" style={{ color: '#38bdf8' }}>Voice spec editor</a> writes <code>*.voice.yaml</code> specs, which
      run and are listed on the Voice page only.
    </p>
  );
}
