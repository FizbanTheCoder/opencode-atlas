#!/usr/bin/env node
/**
 * Zero-token lookup tool for the test-coverage map.
 *
 * Usage from the repo root:
 *   node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js find "add article"
 *   node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js search "cartId"
 *   node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js search 'Add article <planId> with parameters "{}" to cart'
 *   node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js validate
 *   node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js rebuild
 *   node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js deep '<json>'
 *
 * When the query contains shell-special characters such as angle brackets (< >),
 * quotes, or braces, wrap the whole query in single quotes to avoid escaping.
 */

const fs = require('fs');
const path = require('path');
const { buildMap } = require('./map-builder');
const { find, search } = require('./map-search');
const { analyze } = require('./deep-analyze');

const DEFAULT_MAP_PATH = path.join(process.cwd(), 'artifacts', 'map', 'test-coverage-map.json');
const mapPath = process.env.COVERAGE_MAP || DEFAULT_MAP_PATH;

function loadMap() {
  if (!fs.existsSync(mapPath)) {
    throw new Error(`Map not found at ${mapPath}. Run rebuild first.`);
  }
  const raw = fs.readFileSync(mapPath, 'utf8');
  return JSON.parse(raw);
}

function validate() {
  const map = loadMap();
  const required = ['scenarios', 'steps', 'helpers', 'endpoints', 'schemas'];
  for (const key of required) {
    if (!Array.isArray(map[key])) {
      throw new Error(`Map missing or invalid section: ${key}`);
    }
  }
  const warnings = [];
  for (const s of map.steps) {
    if (!s.step) warnings.push('Step missing "step" field');
    if (!s.signatures) warnings.push(`Step "${s.step}" missing signatures`);
    if (typeof s.orphaned !== 'boolean') warnings.push(`Step "${s.step}" missing boolean "orphaned" field`);
  }
  return { valid: true, warnings };
}

function rebuild() {
  const dir = path.dirname(mapPath);
  fs.mkdirSync(dir, { recursive: true });
  const map = buildMap();
  map.generatedAt = new Date().toISOString();
  fs.writeFileSync(mapPath, JSON.stringify(map, null, 2));
  return {
    rebuilt: true,
    path: mapPath,
    summary: {
      scenarios: map.scenarios.length,
      steps: map.steps.length,
      helpers: map.helpers.length,
      endpoints: map.endpoints.length,
      schemas: map.schemas.length
    }
  };
}

function deepAnalyze(jsonArg) {
  let input;
  try {
    input = JSON.parse(jsonArg);
  } catch (err) {
    throw new Error(`Invalid JSON input: ${err.message}`);
  }
  const map = loadMap();
  const result = analyze(map, input.scenarioTitle || '', input.scenarioSteps || [], input.missingSteps || []);
  return result;
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { data += chunk; });
    process.stdin.on('end', () => resolve(data.trim()));
    process.stdin.on('error', reject);
  });
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);

  switch (cmd) {
    case 'find':
    case 'search': {
      const sectionFlag = args.findIndex(a => a === '--section');
      const section = sectionFlag >= 0 ? args[sectionFlag + 1] : undefined;
      const exact = args.includes('--exact');
      const queryArgs = args.filter((_, i) => {
        if (sectionFlag >= 0 && (i === sectionFlag || i === sectionFlag + 1)) return false;
        if (args[i] === '--exact') return false;
        return true;
      });
      const query = queryArgs.join(' ');
      if (!query) {
        console.error(`Usage: ${cmd} <query> [--section section] [--exact]`);
        process.exit(2);
      }
      const results = cmd === 'find' ? find(query, section, exact) : search(query, section, exact);
      console.log(JSON.stringify(results, null, 2));
      process.exit(results.length ? 0 : 1);
    }
    case 'validate': {
      console.log(JSON.stringify(validate(), null, 2));
      break;
    }
    case 'rebuild': {
      console.log(JSON.stringify(rebuild(), null, 2));
      break;
    }
    case 'deep': {
      const input = args.join(' ') || await readStdin();
      if (!input) {
        console.error('Usage: deep \'<json>\' or echo \'<json>\' | deep');
        process.exit(2);
      }
      console.log(JSON.stringify(deepAnalyze(input), null, 2));
      break;
    }
    default: {
      console.error(`Unknown command: ${cmd}`);
      console.error('Usage: find|search <query> [--section section] [--exact]');
      console.error('       validate|rebuild');
      console.error('       deep \'<json>\' or echo \'<json>\' | deep');
      process.exit(2);
    }
  }
}

module.exports = { loadMap, validate, rebuild, deepAnalyze };

main().catch(err => {
  console.error(err.message);
  process.exit(1);
});
