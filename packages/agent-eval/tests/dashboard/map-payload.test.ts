import { describe, it, expect } from 'vitest';
import { mergeMapPayload, type MapPayload } from '../../src/dashboard/lib/atlas-client.js';

/**
 * #57 — the map API already reports the spec files it had to skip
 * (`invalid spec skipped: <file>: <reason>`), but the page never showed them: the payload type
 * had no `warnings` field and the SSE update replaced the whole payload, so anything only the
 * initial fetch carried was dropped on the first live event.
 */

const graph = { nodes: [], edges: [], meta: {} } as unknown as MapPayload['graph'];

describe('mergeMapPayload', () => {
  it('keeps the warnings of the previous payload when the update carries none', () => {
    const prev: MapPayload = { graph, warnings: ['invalid spec skipped: evals/broken.eval.yaml: parse error'] };

    const merged = mergeMapPayload(prev, { graph });

    expect(merged?.warnings).toEqual(['invalid spec skipped: evals/broken.eval.yaml: parse error']);
  });

  it('replaces the warnings when the update carries its own', () => {
    const prev: MapPayload = { graph, warnings: ['old'] };

    const merged = mergeMapPayload(prev, { graph, warnings: ['new'] });

    expect(merged?.warnings).toEqual(['new']);
  });

  it('returns the update itself when there is no previous payload', () => {
    const merged = mergeMapPayload(null, { graph, warnings: ['only'] });

    expect(merged?.warnings).toEqual(['only']);
    expect(merged?.graph).toBe(graph);
  });
});
