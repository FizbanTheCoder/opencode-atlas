const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'to', 'of', 'in', 'on', 'at', 'by', 'with', 'from', 'as', 'for', 'it', 'this', 'that',
  'using', 'into', 'onto'
]);

function collapseWhitespace(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function normalizeText(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function buildTextSignature(rawStepText) {
  return collapseWhitespace(
    String(rawStepText)
      .replace(/"[^"]*"/g, '<arg>')
      .replace(/<[^>]+>/g, '<arg>')
      .toLowerCase()
  );
}

function buildTokenSignature(rawStepText) {
  const normalized = String(rawStepText)
    .toLowerCase()
    .replace(/"[^"]*"/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const useful = tokens.filter(token => !STOP_WORDS.has(token) && token.length > 1);
  return Array.from(new Set(useful)).sort();
}

function buildEndpointSignature(method, path) {
  if (!path) return null;
  const normalizedMethod = String(method || 'GET').toLowerCase();
  const normalizedPath = String(path)
    .toLowerCase()
    .replace(/\{[^}]+\}/g, '{id}')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
  return `${normalizedMethod} ${normalizedPath}`;
}

function buildStepSignatures(rawStepText) {
  return {
    text: buildTextSignature(rawStepText),
    tokens: buildTokenSignature(rawStepText),
    endpoint: null
  };
}

function buildEndpointEntrySignature(method, path) {
  return {
    signature: buildEndpointSignature(method, path),
    method: String(method || 'GET').toUpperCase(),
    path: String(path)
  };
}

module.exports = {
  buildStepSignatures,
  buildEndpointEntrySignature,
  buildEndpointSignature,
  buildTextSignature,
  buildTokenSignature
};
