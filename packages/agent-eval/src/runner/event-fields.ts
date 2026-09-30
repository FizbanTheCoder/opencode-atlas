/** Pull string fields off loosely-typed OpenCode/Copilot JSONL events. */

export function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

export function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

export function formatModelId(provider?: string, model?: string): string | undefined {
  if (provider && model) return `${provider}/${model}`;
  return model ?? provider;
}

function modelFromBlob(blob: Record<string, unknown>): string | undefined {
  const nested = asRecord(blob['model']);
  if (nested) {
    const formatted = formatModelId(
      asString(nested['providerID'] ?? nested['providerId'] ?? nested['provider']),
      asString(nested['modelID'] ?? nested['modelId'] ?? nested['id'] ?? nested['model']),
    );
    if (formatted) return formatted;
  }
  const modelField = blob['model'];
  if (typeof modelField === 'string' && modelField.trim()) {
    const provider = asString(blob['providerID'] ?? blob['providerId'] ?? blob['provider']);
    return formatModelId(provider, modelField.trim());
  }
  return formatModelId(
    asString(blob['providerID'] ?? blob['providerId'] ?? blob['provider']),
    asString(blob['modelID'] ?? blob['modelId']),
  );
}

/** Resolve `provider/model` from an event and/or its `part` (not tool metadata). */
export function extractModel(
  event: Record<string, unknown>,
  part?: Record<string, unknown>,
): string | undefined {
  const blobs = [event, part, asRecord(event['info']), asRecord(part?.['info'])];
  for (const blob of blobs) {
    if (!blob) continue;
    const model = modelFromBlob(blob);
    if (model) return model;
  }
  return undefined;
}

export function extractMetadataModel(meta?: Record<string, unknown>): string | undefined {
  return meta ? modelFromBlob(meta) : undefined;
}

/** Resolve agent / subagent name from an event and/or its `part`. */
export function extractAgent(
  event: Record<string, unknown>,
  part?: Record<string, unknown>,
): string | undefined {
  const blobs = [event, part, asRecord(event['info']), asRecord(part?.['info'])];
  for (const blob of blobs) {
    if (!blob) continue;
    const agent = asString(blob['agent'] ?? blob['agentName']);
    if (agent) return agent;
  }
  return undefined;
}

export function extractSessionId(
  event: Record<string, unknown>,
  part?: Record<string, unknown>,
): string | undefined {
  return (
    asString(event['sessionID'] ?? event['sessionId']) ??
    asString(part?.['sessionID'] ?? part?.['sessionId'])
  );
}

export function extractToolMetadata(part?: Record<string, unknown>): Record<string, unknown> | undefined {
  return asRecord(asRecord(part?.['state'])?.['metadata']);
}

export function metadataSessionId(meta?: Record<string, unknown>): string | undefined {
  if (!meta) return undefined;
  return asString(meta['sessionId'] ?? meta['sessionID'] ?? meta['task_id'] ?? meta['taskId']);
}
