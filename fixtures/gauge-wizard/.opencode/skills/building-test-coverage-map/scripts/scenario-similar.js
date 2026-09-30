#!/usr/bin/env node
/**
 * Top-N similar-scenario lookup for the test-coverage map (Test Summoner pathfinder).
 *
 * Usage from the repo root:
 *   node scenario-similar.js '<json>'            (or JSON via stdin)
 *   input: { "title": "...", "intents": ["...", "..."], "topN": 3 }
 *     - title:   working title of the new test case (draft)
 *     - intents: logical step phrases from the expectations draft (EN preferred)
 *     - topN:    default 3
 * Output: { "candidates": [ { name, specFile, specTitle, tags, steps, score,
 *            titleScore, stepCoverage, matchedIntents:[{intent, bestStep, sim}] } ] }
 */
const fs = require('fs');
const path = require('path');
const { buildStepSignatures } = require('./signature-builder');

const DEFAULT_MAP_PATH = path.join(process.cwd(), 'artifacts', 'map', 'test-coverage-map.json');
const mapPath = process.env.COVERAGE_MAP || DEFAULT_MAP_PATH;

function levenshtein(a, b) {
  const matrix = Array.from({ length: a.length + 1 }, () => []);
  for (let i = 0; i <= a.length; i++) matrix[i][0] = i;
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(matrix[i - 1][j] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j - 1] + cost);
    }
  }
  return matrix[a.length][b.length];
}
function textSim(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  return maxLen === 0 ? 1 : 1 - levenshtein(a, b) / maxLen;
}
function tokenOverlap(aT, bT) {
  if (!aT.length || !bT.length) return 0;
  const aS = new Set(aT), bS = new Set(bT);
  const inter = new Set([...aS].filter(x => bS.has(x)));
  return inter.size / Math.max(aS.size, bS.size);
}
function phraseScore(a, b) {
  const sa = buildStepSignatures(a), sb = buildStepSignatures(b);
  return textSim(sa.text, sb.text) * 0.5 + tokenOverlap(sa.tokens, sb.tokens) * 0.5;
}

function run(input) {
  const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  const title = input.title || '';
  const intents = input.intents || [];
  const topN = input.topN || 3;

  const scored = (map.scenarios || []).map(sc => {
    const titleScore = phraseScore(title, sc.name);
    const matchedIntents = intents.map(intent => {
      let best = null, bestSim = 0;
      for (const st of sc.steps || []) {
        const s = phraseScore(intent, st);
        if (s > bestSim) { bestSim = s; best = st; }
      }
      return { intent, bestStep: best, sim: Number(bestSim.toFixed(2)) };
    });
    const covered = matchedIntents.filter(m => m.sim >= 0.45).length;
    const stepCoverage = intents.length ? covered / intents.length : 0;
    const score = titleScore * 0.45 + stepCoverage * 0.55;
    return {
      name: sc.name, specFile: sc.specFile, specTitle: sc.specTitle,
      tags: sc.tags, steps: sc.steps,
      score: Number(score.toFixed(3)),
      titleScore: Number(titleScore.toFixed(2)),
      stepCoverage: Number(stepCoverage.toFixed(2)),
      matchedIntents
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return { candidates: scored.slice(0, topN) };
}

async function main() {
  let arg = process.argv.slice(2).join(' ');
  if (!arg) {
    arg = await new Promise((res, rej) => {
      let d = ''; process.stdin.setEncoding('utf8');
      process.stdin.on('data', c => d += c);
      process.stdin.on('end', () => res(d.trim()));
      process.stdin.on('error', rej);
    });
  }
  if (!arg) { console.error("Usage: scenario-similar '<json>' or echo '<json>' | scenario-similar"); process.exit(2); }
  console.log(JSON.stringify(run(JSON.parse(arg)), null, 2));
}
main().catch(e => { console.error(e.message); process.exit(1); });
