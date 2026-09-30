const fs = require('fs');
const path = require('path');
const { buildStepSignatures, buildEndpointEntrySignature } = require('./signature-builder');

function relativePath(filePath) {
  return path.relative(process.cwd(), filePath).replace(/\\/g, '/');
}

function globSync(dir, pattern) {
  const result = [];
  if (!fs.existsSync(dir)) return result;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...globSync(full, pattern));
    } else if (entry.isFile() && entry.name.match(pattern)) {
      result.push(full);
    }
  }
  return result;
}

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function maskParams(text) {
  return text
    .replace(/"[^"]*"/g, '__P__')
    .replace(/<[^>]+>/g, '__P__')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
}

function parseGaugeSpecs(specFiles) {
  const scenarios = [];
  for (const file of specFiles) {
    const lines = readText(file).split(/\r?\n/);
    let specTitle = null;
    let specTags = [];
    let currentScenario = null;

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
        if (currentScenario) {
          // Tags line after a "##" heading belongs to THAT scenario.
          currentScenario.tags.push(...tags);
        } else {
          // Tags line before the first "##" heading is spec-level.
          specTags = tags;
        }
        continue;
      }

      const scenarioMatch = line.match(/^##\s+(.*)/);
      if (scenarioMatch) {
        currentScenario = {
          name: scenarioMatch[1].trim(),
          specTitle,
          specFile: relativePath(file),
          tags: [...specTags],
          steps: []
        };
        scenarios.push(currentScenario);
        continue;
      }

      const stepMatch = line.match(/^\*\s+(.*)/);
      if (stepMatch && currentScenario) {
        currentScenario.steps.push(stepMatch[1].trim());
      }
    }
  }
  return scenarios;
}

function extractBraceBlock(source, openBraceIndex) {
  let depth = 1;
  let i = openBraceIndex + 1;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(source, i, ch);
      if (i === -1) return null;
    } else if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i++;
    } else if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < source.length - 1 && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
    } else {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return source.substring(openBraceIndex, i + 1);
      }
      i++;
    }
  }
  return null;
}

function skipString(source, start, quote) {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return -1;
}

function parseStepsFile(file) {
  const source = readText(file);
  const results = [];
  const stepRegex = /step\(\s*(['"`])(.+?)\1\s*,/g;
  let match;
  while ((match = stepRegex.exec(source)) !== null) {
    const pattern = match[2];
    const bodyStart = source.indexOf('{', match.index + match[0].length);
    if (bodyStart === -1) continue;
    const body = extractBraceBlock(source, bodyStart);
    if (body === null) continue;
    results.push({ pattern, body, file: relativePath(file) });
  }
  return results;
}

function parseSharedHelpers(sharedFiles) {
  const helpers = [];
  for (const file of sharedFiles) {
    const source = readText(file);
    const fnRegex = /export\s+(?:async\s+)?function\s+(\w+)/g;
    let match;
    while ((match = fnRegex.exec(source)) !== null) {
      helpers.push({ name: match[1], file: relativePath(file) });
    }
    const constRegex = /export\s+const\s+(\w+)\s*=/g;
    while ((match = constRegex.exec(source)) !== null) {
      helpers.push({ name: match[1], file: relativePath(file) });
    }
  }
  return helpers;
}

function parseEndpointConstants(sharedFiles) {
  const endpointConsts = {};
  for (const file of sharedFiles) {
    if (!file.includes('endpoints')) continue;
    const source = readText(file);
    const constRegex = /export\s+const\s+(\w+_ENDPOINTS)\s*=\s*\{([\s\S]*?)\}\s*(?:as\s+const)?\s*;/g;
    let match;
    while ((match = constRegex.exec(source)) !== null) {
      const constName = match[1];
      const body = match[2];
      endpointConsts[constName] = endpointConsts[constName] || {};
      const propRegex = /(\w+)\s*:\s*['"`]([^'"`]+)['"`]/g;
      let propMatch;
      while ((propMatch = propRegex.exec(body)) !== null) {
        endpointConsts[constName][propMatch[1]] = propMatch[2];
      }
    }
  }
  return endpointConsts;
}

function resolveEndpointPath(reference, endpointConsts) {
  if (!reference) return null;
  const direct = /^['"`]([^'"`]+)['"`]$/.exec(reference.trim());
  if (direct) return direct[1];
  const constRef = /^(\w+_ENDPOINTS)\.(\w+)/.exec(reference.trim());
  if (constRef) {
    const [_, constName, prop] = constRef;
    if (endpointConsts[constName] && endpointConsts[constName][prop]) {
      return endpointConsts[constName][prop];
    }
  }
  return null;
}

function parseHelperEndpoints(sharedFiles, endpointConsts) {
  const helperEndpoints = {};
  for (const file of sharedFiles) {
    const source = readText(file);
    const fnRegex = /export\s+(?:async\s+)?function\s+(\w+)\s*\([^)]*\)\s*[:=]?/g;
    let match;
    while ((match = fnRegex.exec(source)) !== null) {
      const helperName = match[1];
      const bodyStart = source.indexOf('{', match.index);
      if (bodyStart === -1) continue;
      const body = extractBraceBlock(source, bodyStart);
      if (!body) continue;

      const methodMatch = body.match(/method\s*:\s*['"`](\w+)['"`]/);
      const pathTemplateMatch = body.match(/pathTemplate\s*:\s*([^,\n}]+)/);
      const callMatch = body.match(/\b(CART_ENDPOINTS|CHECKOUT_ENDPOINTS|TECHNICAL_ENDPOINTS|SUPERMARKET_ENDPOINTS|DEBUG_ENDPOINTS|CONFIG_ENDPOINTS)\.(\w+)/);
      const methodFromCall = body.match(/(?:apiContext|response)\.(get|put|post|delete|patch)\s*\(/i);

      let resolvedPath = null;
      let method = null;
      if (pathTemplateMatch) {
        resolvedPath = resolveEndpointPath(pathTemplateMatch[1], endpointConsts);
      }
      if (callMatch && !resolvedPath) {
        const constName = callMatch[1];
        const prop = callMatch[2];
        if (endpointConsts[constName] && endpointConsts[constName][prop]) {
          resolvedPath = endpointConsts[constName][prop];
        }
      }
      if (!resolvedPath) {
        const literalPathMatch = body.match(/['"`](\/(?:api\/)?[^'"`]+)['"`]/);
        if (literalPathMatch) resolvedPath = literalPathMatch[1];
      }
      if (methodMatch) {
        method = methodMatch[1].toUpperCase();
      } else if (methodFromCall) {
        method = methodFromCall[1].toUpperCase();
      }

      if (resolvedPath || method) {
        helperEndpoints[helperName] = {
          method: method || 'GET',
          path: resolvedPath || null,
          helper: helperName,
          file: relativePath(file)
        };
      }
    }
  }
  return helperEndpoints;
}

function parseSchemas(sharedFiles) {
  const schemas = [];
  for (const file of sharedFiles) {
    if (!file.includes('schemas')) continue;
    const source = readText(file);
    const schemaRegex = /export\s+const\s+(\w+Schema)\s*=/g;
    let match;
    while ((match = schemaRegex.exec(source)) !== null) {
      schemas.push({ name: match[1], file: relativePath(file), usedBy: [] });
    }
  }
  return schemas;
}

function findMatchingPattern(concreteStep, stepPatterns) {
  const masked = maskParams(concreteStep);
  for (const p of stepPatterns) {
    if (maskParams(p.pattern) === masked) return p;
  }
  for (const p of stepPatterns) {
    if (p.pattern === concreteStep) return p;
  }
  return null;
}

function collectUsedNames(body, nameSet) {
  const used = [];
  const regex = new RegExp(`\\b(${Array.from(nameSet).join('|')})\\b`, 'g');
  let match;
  while ((match = regex.exec(body)) !== null) {
    if (!used.includes(match[1])) used.push(match[1]);
  }
  return used;
}

function buildMap() {
  const specFiles = globSync(path.join(process.cwd(), 'gauge', 'specs'), /\.spec$/);
  const stepsFiles = globSync(path.join(process.cwd(), 'tests', 'gauge-ts'), /\.steps\.ts$/);
  const sharedFiles = globSync(path.join(process.cwd(), 'tests', 'shared'), /\.ts$/);
  const scenarios = parseGaugeSpecs(specFiles);
  const stepPatterns = stepsFiles.flatMap(parseStepsFile);
  const helpers = parseSharedHelpers(sharedFiles);
  const helperNames = new Set(helpers.map(h => h.name));
  const endpointConsts = parseEndpointConstants(sharedFiles);
  const helperEndpoints = parseHelperEndpoints(sharedFiles, endpointConsts);
  const schemas = parseSchemas(sharedFiles);
  const schemaNames = new Set(schemas.map(s => s.name));

  const steps = [];
  const endpoints = [];
  const endpointIndex = {};
  const helperUsedBy = {};
  const schemaUsedBy = {};
  const linkedStepTexts = new Set();

  function addStepEntry(concreteStep, matchedPattern, options = {}) {
    const signatures = buildStepSignatures(concreteStep);
    const stepEntry = {
      step: concreteStep,
      pattern: matchedPattern ? matchedPattern.pattern : null,
      signatures,
      helpers: [],
      endpoints: [],
      schemas: [],
      file: matchedPattern ? matchedPattern.file : null,
      orphaned: options.orphaned || false,
      usedByScenarios: options.usedByScenarios || undefined
    };

    if (matchedPattern) {
      const body = matchedPattern.body;
      const usedHelpers = collectUsedNames(body, helperNames);
      const usedSchemas = collectUsedNames(body, schemaNames);

      stepEntry.helpers = usedHelpers;
      stepEntry.schemas = usedSchemas;

      for (const h of usedHelpers) {
        helperUsedBy[h] = helperUsedBy[h] || [];
        helperUsedBy[h].push(concreteStep);

        if (helperEndpoints[h]) {
          const ep = helperEndpoints[h];
          const key = `${ep.method} ${ep.path}`;
          if (key.includes('null')) continue;
          if (!endpointIndex[key]) {
            const epEntry = buildEndpointEntrySignature(ep.method, ep.path);
            endpointIndex[key] = {
              ...epEntry,
              steps: [],
              helpers: []
            };
            endpoints.push(endpointIndex[key]);
          }
          if (!endpointIndex[key].steps.includes(concreteStep)) {
            endpointIndex[key].steps.push(concreteStep);
          }
          if (!endpointIndex[key].helpers.includes(h)) {
            endpointIndex[key].helpers.push(h);
          }
          stepEntry.endpoints.push(key);
          signatures.endpoint = endpointIndex[key].signature;
        }
      }

      for (const s of usedSchemas) {
        schemaUsedBy[s] = schemaUsedBy[s] || [];
        schemaUsedBy[s].push(concreteStep);
      }
    }

    steps.push(stepEntry);
    return stepEntry;
  }

  for (const scenario of scenarios) {
    for (const concreteStep of scenario.steps) {
      linkedStepTexts.add(concreteStep);
      const matchedPattern = findMatchingPattern(concreteStep, stepPatterns);
      addStepEntry(concreteStep, matchedPattern);
    }
  }

  for (const stepPattern of stepPatterns) {
    if (linkedStepTexts.has(stepPattern.pattern)) continue;
    addStepEntry(stepPattern.pattern, stepPattern, { orphaned: true, usedByScenarios: [] });
  }

  for (const h of helpers) {
    h.usedBy = helperUsedBy[h.name] || [];
  }
  for (const s of schemas) {
    s.usedBy = schemaUsedBy[s.name] || [];
  }

  return {
    scenarios,
    steps,
    helpers,
    endpoints,
    schemas
  };
}

module.exports = { buildMap };
