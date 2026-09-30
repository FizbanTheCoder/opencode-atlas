#!/usr/bin/env node
/**
 * Tag proposal engine for Gauge scenarios.
 *
 * Subcommands:
 *   propose [--spec <path>]   Input JSON { scenarioText, specFile?, intents? } via argv or stdin,
 *                            or analyze every scenario in <path>.
 *   check                    Validate catalog + scan gauge/specs for uncatalogued tags.
 *   catalog-add <literal> --categories a,b [--description "..."]
 *                            Append a spec-sourced tag (user-approved).
 *
 * Exports: { tagKey, loadCatalog, CATALOG_PATH }
 */
'use strict';

const fs = require('fs');
const path = require('path');

const CATALOG_PATH = process.env.TAG_CATALOG ||
  path.join(process.cwd(), '.opencode', 'skills', 'building-test-coverage-map', 'reference', 'tag-catalog.json');

function loadCatalog() {
  if (!fs.existsSync(CATALOG_PATH)) {
    throw new Error('Tag catalog not found at ' + CATALOG_PATH);
  }
  return JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
}

function tagKey(t) {
  return t
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .sort()
    .join(' ');
}

// ---- spec parsing (regexes copied from map-builder.js parseGaugeSpecs) ----

function relativePath(filePath) {
  return path.relative(process.cwd(), filePath).replace(/\\/g, '/');
}

function parseSpecText(text, specFile) {
  const lines = text.split(/\r?\n/);
  let specTitle = null;
  let specTags = [];
  let current = null;
  const scenarios = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const specTitleMatch = line.match(/^#\s+(.*)/);
    if (specTitleMatch) {
      specTitle = specTitleMatch[1].trim();
      continue;
    }

    const tagsMatch = line.match(/^Tags:\s*(.+)/i);
    if (tagsMatch) {
      const tags = tagsMatch[1].split(/,\s*/).map(t => t.trim()).filter(Boolean);
      if (current) {
        current.scenarioTags.push(...tags);
      } else {
        specTags.push(...tags);
      }
      continue;
    }

    const scenarioMatch = line.match(/^##\s+(.*)/);
    if (scenarioMatch) {
      current = {
        name: scenarioMatch[1].trim(),
        specTitle,
        specFile: specFile ? relativePath(specFile) : null,
        scenarioTags: [],
        steps: [],
        tableCells: []
      };
      scenarios.push(current);
      continue;
    }

    const stepMatch = line.match(/^\*\s+(.*)/);
    if (stepMatch && current) {
      current.steps.push(stepMatch[1].trim());
      continue;
    }

    if (line.startsWith('|') && current) {
      if (/^[\s|:-]+$/.test(line)) continue;
      const cells = line.split('|').map(c => c.trim()).filter(Boolean);
      for (const cell of cells) {
        if (!/^[\s|:-]+$/.test(cell)) current.tableCells.push(cell);
      }
    }
  }
  return { specTitle, specTags, scenarios };
}

function makeRegex(ruleSrc) {
  let flags = 'i';
  let src = ruleSrc;
  if (src.startsWith('(?-i)')) {
    flags = '';
    src = src.slice(5);
  }
  return new RegExp(src, flags);
}

function detectTags(catalog, scenario) {
  const sources = [
    { kind: 'title', text: scenario.name },
    ...scenario.steps.map(s => ({ kind: 'step', text: s })),
    ...scenario.tableCells.map(c => ({ kind: 'table', text: c }))
  ];
  const detected = new Map();
  for (const [literal, entry] of Object.entries(catalog.tags)) {
    const rules = entry.detect || [];
    if (!rules.length) continue;
    for (const ruleSrc of rules) {
      let re;
      try { re = makeRegex(ruleSrc); } catch (e) { continue; }
      for (const src of sources) {
        if (re.test(src.text)) {
          if (!detected.has(literal)) detected.set(literal, []);
          detected.get(literal).push({ source: src.kind, text: src.text, rule: ruleSrc });
        }
      }
    }
  }
  return detected;
}

function applyImplies(catalog, detected) {
  const visited = new Set(detected.keys());
  const queue = [...detected.keys()];
  while (queue.length) {
    const tag = queue.shift();
    const entry = catalog.tags[tag];
    if (!entry) continue;
    for (const imp of (entry.implies || [])) {
      if (!visited.has(imp)) {
        visited.add(imp);
        if (!detected.has(imp)) detected.set(imp, []);
        detected.get(imp).push({ source: 'implied', text: '<by tag ' + tag + '>', rule: 'implies' });
        queue.push(imp);
      }
    }
  }
  return detected;
}

function findNearest(catalog, tag) {
  const k = tagKey(tag);
  for (const literal of Object.keys(catalog.tags)) {
    if (tagKey(literal) === k) return literal;
  }
  return null;
}

function isMemberOfAnyExclusiveGroup(tag, catalog) {
  for (const group of (catalog.exclusiveGroups || [])) {
    if (group.includes(tag)) return true;
  }
  return false;
}

function buildProposals(catalog, scenario, inheritedSpecTags) {
  const detected = applyImplies(catalog, detectTags(catalog, scenario));

  const specTags = inheritedSpecTags || [];
  const scenarioTags = scenario.scenarioTags || [];
  const presentSet = new Set([...specTags, ...scenarioTags]);
  const present = [...presentSet];

  const catalogLiterals = new Set(Object.keys(catalog.tags));

  const add = [];
  const keep = [];
  const unsupported = [];
  const unknown = [];

  for (const literal of Object.keys(catalog.tags)) {
    const isDetected = detected.has(literal);
    const isPresent = presentSet.has(literal);
    if (isDetected && isPresent) {
      keep.push({ tag: literal, evidence: detected.get(literal) });
    } else if (isDetected && !isPresent) {
      add.push({ tag: literal, categories: catalog.tags[literal].categories, evidence: detected.get(literal) });
    } else if (!isDetected && isPresent) {
      unsupported.push({ tag: literal, note: 'existing tag; no step/title evidence — kept, review only' });
    }
  }

  for (const t of present) {
    if (!catalogLiterals.has(t)) {
      const nearest = findNearest(catalog, t);
      const reason = nearest ? 'same key: differs only by case/separator/token order' : 'no catalog literal with matching key';
      unknown.push({ tag: t, nearest, reason });
    }
  }

  const conflicts = [];
  const ambiguities = [];
  const addLiterals = new Set(add.map(a => a.tag));
  const presentAndAdd = new Set([...presentSet, ...addLiterals]);
  const toRemoveFromAdd = new Set();

  for (const group of (catalog.exclusiveGroups || [])) {
    const membersPresent = group.filter(m => presentAndAdd.has(m));
    if (membersPresent.length >= 2) {
      const evidenceByMember = {};
      for (const m of membersPresent) {
        evidenceByMember[m] = detected.get(m) || [];
      }
      conflicts.push({ group: [...group], present: membersPresent, evidence: evidenceByMember });
      ambiguities.push({
        id: 'AMB-' + String(ambiguities.length + 1).padStart(2, '0'),
        kind: 'exclusive_conflict',
        question: 'Exclusive conflict between ' + membersPresent.join(', ') + ' — which side(s) should the scenario carry?',
        options: [...membersPresent, 'keep all']
      });
      for (const m of membersPresent) {
        if (addLiterals.has(m)) toRemoveFromAdd.add(m);
      }
      for (const aTag of addLiterals) {
        if (toRemoveFromAdd.has(aTag)) continue;
        const entry = catalog.tags[aTag];
        if (!entry) continue;
        const implies = entry.implies || [];
        const impliesMember = implies.some(imp => membersPresent.includes(imp));
        if (impliesMember && isMemberOfAnyExclusiveGroup(aTag, catalog)) {
          toRemoveFromAdd.add(aTag);
        }
      }
    }
  }

  const filteredAdd = add.filter(a => !toRemoveFromAdd.has(a.tag));

  for (const u of unknown) {
    if (u.nearest != null) {
      ambiguities.push({
        id: 'AMB-' + String(ambiguities.length + 1).padStart(2, '0'),
        kind: 'unknown_tag',
        question: 'Replace `' + u.tag + '` with catalog literal `' + u.nearest + '`?',
        options: ['replace', 'keep both', 'keep ' + u.tag + ' only']
      });
    } else {
      ambiguities.push({
        id: 'AMB-' + String(ambiguities.length + 1).padStart(2, '0'),
        kind: 'unknown_tag',
        question: 'Tag `' + u.tag + '` is not in the catalog — add it or keep as-is?',
        options: ['add to catalog', 'keep as-is']
      });
    }
  }

  const scenarioTagOrder = [];
  const seen = new Set();
  for (const t of scenarioTags) {
    if (!seen.has(t)) { seen.add(t); scenarioTagOrder.push(t); }
  }
  for (const a of filteredAdd) {
    if (!seen.has(a.tag)) { seen.add(a.tag); scenarioTagOrder.push(a.tag); }
  }

  return {
    scenarioTitle: scenario.name,
    existingTags: { spec: specTags, scenario: scenarioTags },
    proposals: {
      add: filteredAdd,
      keep,
      unsupported,
      conflicts,
      unknown
    },
    ambiguities,
    proposedTagLine: scenarioTagOrder.join(', ')
  };
}

function proposeScenario(input) {
  const catalog = loadCatalog();
  let scenarioText = input.scenarioText;
  let specFilePath = input.specFile;
  let inheritedSpecTags = [];

  if (!scenarioText && specFilePath) {
    scenarioText = fs.readFileSync(specFilePath, 'utf8');
  }

  if (specFilePath && fs.existsSync(specFilePath)) {
    const parsed = parseSpecText(fs.readFileSync(specFilePath, 'utf8'), specFilePath);
    inheritedSpecTags = parsed.specTags;
  }

  const parsed = parseSpecText(scenarioText || '', specFilePath);
  const specTags = [...new Set([...parsed.specTags, ...inheritedSpecTags])];

  const scenarios = [];
  for (const sc of parsed.scenarios) {
    scenarios.push(buildProposals(catalog, sc, specTags));
  }

  return {
    catalogVersion: catalog.version,
    catalogTags: Object.keys(catalog.tags),
    exclusiveGroups: catalog.exclusiveGroups || [],
    scenarios
  };
}

// ---- check ----

function collectSpecFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...collectSpecFiles(full));
    } else if (e.name.endsWith('.spec')) {
      out.push(full);
    }
  }
  return out;
}

function runCheck() {
  const catalog = loadCatalog();
  const errors = [];

  const keyToLiterals = new Map();
  for (const literal of Object.keys(catalog.tags)) {
    const k = tagKey(literal);
    if (!keyToLiterals.has(k)) keyToLiterals.set(k, []);
    keyToLiterals.get(k).push(literal);
  }
  const duplicates = [];
  for (const [k, lits] of keyToLiterals) {
    if (lits.length > 1) duplicates.push({ key: k, literals: lits });
  }
  console.log('duplicates: ' + duplicates.length);
  if (duplicates.length) {
    for (const d of duplicates) {
      errors.push('duplicate key "' + d.key + '": ' + d.literals.join(', '));
    }
  }

  const catIds = new Set(Object.keys(catalog.categories));
  for (const [literal, entry] of Object.entries(catalog.tags)) {
    for (const c of (entry.categories || [])) {
      if (!catIds.has(c)) errors.push('tag "' + literal + '" references unknown category "' + c + '"');
    }
  }

  const literals = new Set(Object.keys(catalog.tags));
  for (const [literal, entry] of Object.entries(catalog.tags)) {
    for (const imp of (entry.implies || [])) {
      if (!literals.has(imp)) errors.push('tag "' + literal + '" implies non-existent "' + imp + '"');
    }
  }
  for (const group of (catalog.exclusiveGroups || [])) {
    for (const m of group) {
      if (!literals.has(m)) errors.push('exclusiveGroup [' + group.join(', ') + '] references non-existent "' + m + '"');
    }
  }

  const specDir = path.join(process.cwd(), 'gauge', 'specs');
  const files = collectSpecFiles(specDir);
  const uncatalogued = [];
  const catalogLiterals = new Set(Object.keys(catalog.tags));
  for (const f of files) {
    const parsed = parseSpecText(fs.readFileSync(f, 'utf8'), f);
    const allTags = new Set([...parsed.specTags]);
    for (const sc of parsed.scenarios) {
      for (const t of sc.scenarioTags) allTags.add(t);
    }
    for (const t of allTags) {
      if (!catalogLiterals.has(t)) {
        uncatalogued.push({ tag: t, file: relativePath(f) });
      }
    }
  }
  const seen = new Set();
  const dedupedUncat = [];
  for (const u of uncatalogued) {
    const k = u.tag + '@' + u.file;
    if (!seen.has(k)) { seen.add(k); dedupedUncat.push(u); }
  }
  console.log('uncatalogued spec tags: ' + JSON.stringify(dedupedUncat.map(u => u.tag)));
  if (dedupedUncat.length) {
    for (const u of dedupedUncat) {
      errors.push('uncatalogued tag "' + u.tag + '" in ' + u.file);
    }
  }

  if (errors.length) {
    for (const e of errors) console.error(e);
    process.exit(1);
  }
}

// ---- catalog-add ----

function runCatalogAdd(args) {
  const literal = args[0];
  if (!literal) { console.error('Usage: catalog-add <literal> --categories a,b [--description "..."]'); process.exit(2); }
  let categories = null;
  let description = '';
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--categories') { categories = args[i + 1].split(',').map(s => s.trim()).filter(Boolean); i++; }
    else if (args[i] === '--description') { description = args[i + 1]; i++; }
  }
  if (!categories) { console.error('Missing --categories'); process.exit(2); }

  const catalog = loadCatalog();
  const catIds = new Set(Object.keys(catalog.categories));
  for (const c of categories) {
    if (!catIds.has(c)) { console.error('Unknown category: ' + c); process.exit(1); }
  }
  const k = tagKey(literal);
  for (const existing of Object.keys(catalog.tags)) {
    if (tagKey(existing) === k) {
      console.error('key collision: "' + literal + '" shares key "' + k + '" with existing literal "' + existing + '"');
      process.exit(1);
    }
  }
  catalog.tags[literal] = { categories, description, source: 'spec', detect: [], implies: [] };
  fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2) + '\n');
  console.log('added: ' + literal);
}

// ---- CLI ----

async function readStdin() {
  return await new Promise((res, rej) => {
    let d = ''; process.stdin.setEncoding('utf8');
    process.stdin.on('data', c => d += c);
    process.stdin.on('end', () => res(d.trim()));
    process.stdin.on('error', rej);
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (cmd === 'propose') {
    const rest = argv.slice(1);
    let input;
    if (rest[0] === '--spec') {
      const specFile = rest[1];
      if (!specFile) { console.error('Usage: propose --spec <path>'); process.exit(2); }
      input = { specFile };
    } else {
      const arg = await readStdin();
      if (!arg) { console.error("Usage: propose '<json>' or echo '<json>' | propose, or propose --spec <path>"); process.exit(2); }
      try { input = JSON.parse(arg); }
      catch (e) { console.error('Invalid JSON input: ' + e.message); process.exit(1); }
    }
    console.log(JSON.stringify(proposeScenario(input), null, 2));
  } else if (cmd === 'check') {
    runCheck();
  } else if (cmd === 'catalog-add') {
    runCatalogAdd(argv.slice(1));
  } else {
    console.error('Usage: tag-propose.js propose|check|catalog-add [...]');
    process.exit(2);
  }
}

module.exports = { tagKey, loadCatalog, CATALOG_PATH };

if (require.main === module) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
