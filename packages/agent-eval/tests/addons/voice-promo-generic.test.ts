import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgent } from '../../src/addons/voice/agents.js';
import { createMockProvider } from '../../src/addons/voice/providers.js';

const EXAMPLE = resolve(__dirname, '..', '..', 'examples', 'voice-promo', 'voice-evals');
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'voice-promo-generic-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the promotions stand-in answers a question that names no product', () => {
  const ask = async (say: string, lang: string) => {
    const provider = createMockProvider();
    const agent = await createAgent({ type: 'module', path: join(EXAMPLE, 'agent.mjs'), config: {} }, { provider, baseDir: EXAMPLE });
    const q = join(dir, `${Math.abs(say.length * 31 + lang.length)}.wav`);
    await provider.tts({ text: say, lang, out: q });
    const a = await agent.ask({ audio: q, lang, caseId: `c${say.length}`, outDir: dir });
    agent.close();
    return a;
  };

  it('"what promotions are there now" lists the best current deals (also with a garbled recognition)', async () => {
    for (const [say, lang] of [['Powiedz, jakie macie aktualnie promocje.', 'pl'], ['Powiecie, jakie ma ci aktualnie promocje.', 'pl'], ['What promotions do you have now?', 'en']] as const) {
      const a = await ask(say, lang);
      expect(a.replyText, say).toMatch(/\d+/);
      expect(a.replyText, say).not.toMatch(/niestety|sorry/i);
      expect((a.meta?.['hits'] as string[]).length, say).toBe(2);
    }
  });

  it('a question about something that is not on offer still gets the "nothing found" answer', async () => {
    const a = await ask('Szukam promocji na samochód elektryczny.', 'pl');
    expect(a.replyText).toMatch(/niestety/i);
    expect(a.meta?.['hits']).toEqual([]);
  });
});
