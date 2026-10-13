type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * OpenCode 2 exports sessions (`opencode session export <id>`) as `{ info, messages }` again, but the shape differs: `info` is flat
 * (`location.directory`, `model`, `tokens`, `outcome`), a message is `{ type: user | assistant | idle, content: [...] }` with the
 * agent / model / finish / tokens / cost on the message itself, and a tool item is `{ type: tool, name, state: { status, input,
 * content: [{ text }] }, time: { created, completed } }`. This maps it onto the v1 shape the session parser reads, so both
 * versions go through one code path.
 */
export function isOpenCodeV2Export(raw: unknown): boolean {
  if (!isObj(raw) || !Array.isArray(raw['messages'])) return false;
  const first = raw['messages'].find(isObj);
  return first !== undefined && !isObj(first['info']) && typeof first['type'] === 'string';
}

function toolPart(item: Obj): Obj {
  const state = isObj(item['state']) ? item['state'] : {};
  const time = isObj(item['time']) ? item['time'] : {};
  const content = Array.isArray(state['content']) ? state['content'].filter(isObj) : [];
  const output = content.map((c) => str(c['text']) ?? '').join('');
  const status = str(state['status']);
  const out: Obj = {
    type: 'tool',
    callID: str(item['id']),
    tool: str(item['name']) ?? 'unknown',
    state: {
      status,
      input: isObj(state['input']) ? state['input'] : {},
      metadata: isObj(state['metadata']) ? state['metadata'] : {},
      time: { start: time['created'], end: time['completed'] },
      ...(status === 'error' ? { error: str(state['error']) ?? output } : { output }),
    },
  };
  return out;
}

function parts(m: Obj): Obj[] {
  if (m['type'] === 'user') return [{ type: 'text', text: str(m['text']) ?? '' }];
  const items = Array.isArray(m['content']) ? m['content'].filter(isObj) : [];
  return items.map((it): Obj => {
    const t = str(it['type']);
    if (t === 'tool') return toolPart(it);
    if (t === 'reasoning') {
      const time = isObj(it['time']) ? it['time'] : {};
      return { type: 'reasoning', text: str(it['text']) ?? '', time: { start: time['created'], end: time['completed'] } };
    }
    if (t === 'text') return { type: 'text', text: str(it['text']) ?? '' };
    return { type: t ?? 'unknown' };
  });
}

export function openCodeV2ToV1(raw: Obj): Obj {
  const info = isObj(raw['info']) ? raw['info'] : {};
  const location = isObj(info['location']) ? info['location'] : {};
  const messages: Obj[] = [];
  for (const m of raw['messages'] as unknown[]) {
    if (!isObj(m) || (m['type'] !== 'user' && m['type'] !== 'assistant')) continue; // `idle` marks the end of the run
    const model = isObj(m['model']) ? m['model'] : {};
    const err = isObj(m['error']) ? m['error'] : undefined;
    messages.push({
      info: {
        id: m['id'],
        role: m['type'],
        time: m['time'],
        agent: m['agent'],
        modelID: model['id'],
        providerID: model['providerID'],
        finish: m['finish'],
        tokens: m['tokens'],
        cost: m['cost'],
        ...(err ? { error: { name: str(err['type']) ?? 'error', data: { message: str(err['message']) ?? '' } } } : {}),
      },
      parts: parts(m),
    });
  }
  return { info: { ...info, directory: str(location['directory']), parentID: str(info['parentID']) ?? str(info['parentId']) ?? str(info['parent']) }, messages };
}
