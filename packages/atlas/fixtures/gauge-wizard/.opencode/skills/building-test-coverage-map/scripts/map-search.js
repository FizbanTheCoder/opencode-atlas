const fs = require('fs');
const path = require('path');

const DEFAULT_MAP_PATH = path.join(process.cwd(), 'artifacts', 'map', 'test-coverage-map.json');
const mapPath = process.env.COVERAGE_MAP || DEFAULT_MAP_PATH;

function loadMap() {
  if (!fs.existsSync(mapPath)) {
    throw new Error(`Map not found at ${mapPath}. Run rebuild first.`);
  }
  return JSON.parse(fs.readFileSync(mapPath, 'utf8'));
}

function normalize(str) {
  return String(str).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function normalizeExact(str) {
  return String(str).toLowerCase().replace(/\s+/g, ' ').trim();
}

function matches(haystack, needle, exact) {
  if (exact) {
    const n = normalizeExact(needle);
    if (!n) return false;
    return normalizeExact(haystack) === n;
  }
  const n = normalize(needle);
  if (!n) return false;
  return normalize(haystack).includes(n);
}

function entryText(entry) {
  const values = Object.values(entry).flat();
  return values.filter(v => typeof v === 'string').join(' ');
}

function entryStringValues(entry) {
  return Object.values(entry).flat().filter(v => typeof v === 'string');
}

function find(needle, section, exact) {
  const map = loadMap();
  const sections = section ? [section] : ['steps', 'endpoints', 'helpers', 'schemas', 'scenarios'];
  const results = [];
  for (const sec of sections) {
    const entries = map[sec] || [];
    for (const entry of entries) {
      const matched = exact
        ? entryStringValues(entry).some(value => matches(value, needle, true))
        : matches(entryText(entry), needle, false);
      if (matched) {
        results.push({ section: sec, ...entry });
      }
    }
  }
  return results;
}

function search(needle, section, exact) {
  return find(needle, section, exact);
}

module.exports = { find, search };
