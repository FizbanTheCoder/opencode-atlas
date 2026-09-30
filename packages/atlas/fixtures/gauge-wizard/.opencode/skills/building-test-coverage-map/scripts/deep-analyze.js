const {
  buildStepSignatures,
  buildTextSignature,
  buildTokenSignature,
  buildEndpointSignature
} = require('./signature-builder');

function levenshtein(a, b) {
  const matrix = Array.from({ length: a.length + 1 }, () => []);
  for (let i = 0; i <= a.length; i++) matrix[i][0] = i;
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost
      );
    }
  }
  return matrix[a.length][b.length];
}

function textSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  const dist = levenshtein(a, b);
  return 1 - dist / maxLen;
}

function tokenOverlap(aTokens, bTokens) {
  if (!aTokens.length || !bTokens.length) return 0;
  const aSet = new Set(aTokens);
  const bSet = new Set(bTokens);
  const intersection = new Set([...aSet].filter(x => bSet.has(x)));
  return intersection.size / Math.max(aSet.size, bSet.size);
}

function scoreStepCandidate(userStep, candidateStep) {
  const userSigs = buildStepSignatures(userStep);
  const candidateSigs = candidateStep.signatures || buildStepSignatures(candidateStep.step);

  const textSim = textSimilarity(userSigs.text, candidateSigs.text);
  const tokenOver = tokenOverlap(userSigs.tokens, candidateSigs.tokens);
  let score = textSim * 0.5 + tokenOver * 0.5;

  if (candidateSigs.endpoint && userSigs.endpoint && candidateSigs.endpoint === userSigs.endpoint) {
    score = Math.min(1, score + 0.10);
  } else if (candidateSigs.endpoint && buildEndpointSignature(null, userStep) === candidateSigs.endpoint) {
    score = Math.min(1, score + 0.10);
  }

  return { textSimilarity: textSim, tokenOverlap: tokenOver, score };
}

function scoreEndpointCandidate(userStep, endpoint) {
  const sig = buildEndpointSignature(null, userStep);
  if (!sig || !endpoint.signature) return null;
  if (sig === endpoint.signature) {
    return { score: 0.90, reason: 'endpoint signature exact match' };
  }
  if (sig.endsWith(endpoint.signature.split(' ')[1]) || endpoint.signature.endsWith(sig.split(' ')[1])) {
    return { score: 0.60, reason: 'partial endpoint path match' };
  }
  return null;
}

function containsNegation(text) {
  return /\b(not|no|never|none|without)\b/.test(String(text).toLowerCase());
}

function hasSemanticInversion(userStep, candidateText) {
  const userNeg = containsNegation(userStep);
  const candidateNeg = containsNegation(candidateText || '');
  return userNeg !== candidateNeg;
}

function classify(score, textSimilarity, candidateType, userStep, candidateText) {
  if (score < 0.75) return 'needsReview';
  if (hasSemanticInversion(userStep, candidateText)) return 'C';
  if (candidateType === 'step') {
    if (textSimilarity >= 0.80) return 'B';
    return 'A';
  }
  if (['helper', 'endpoint', 'schema'].includes(candidateType)) return 'A';
  return 'B';
}

function findSimilarScenario(coverageMap, scenarioTitle, scenarioSteps) {
  const titleSig = buildStepSignatures(scenarioTitle);
  let best = null;
  let bestScore = 0;
  for (const scenario of coverageMap.scenarios || []) {
    const scenarioTitleSig = buildStepSignatures(scenario.name);
    const textSim = textSimilarity(titleSig.text, scenarioTitleSig.text);
    const tokenOver = tokenOverlap(titleSig.tokens, scenarioTitleSig.tokens);
    const titleScore = textSim * 0.5 + tokenOver * 0.5;

    const sharedSteps = (scenarioSteps || []).filter(s =>
      (scenario.steps || []).some(cs => textSimilarity(buildStepSignatures(s).text, buildStepSignatures(cs).text) >= 0.80)
    ).length;
    const stepRatio = scenarioSteps && scenario.steps ? sharedSteps / Math.max(scenarioSteps.length, scenario.steps.length) : 0;

    const score = titleScore * 0.6 + stepRatio * 0.4;
    if (score > bestScore && score >= 0.40) {
      bestScore = score;
      best = scenario;
    }
  }
  return best;
}

function analyze(coverageMap, scenarioTitle, scenarioSteps, missingSteps) {
  const gaps = [];

  for (const userStep of missingSteps) {
    const userSigs = buildStepSignatures(userStep);
    const candidates = [];

    for (const candidateStep of coverageMap.steps || []) {
      const scores = scoreStepCandidate(userStep, candidateStep);
      candidates.push({
        type: 'step',
        name: candidateStep.step,
        file: candidateStep.file,
        pattern: candidateStep.pattern,
        ...scores
      });
    }

    for (const endpoint of coverageMap.endpoints || []) {
      const epScore = scoreEndpointCandidate(userStep, endpoint);
      if (epScore) {
        candidates.push({
          type: 'endpoint',
          name: endpoint.signature,
          file: null,
          ...epScore
        });
      }
    }

    for (const helper of coverageMap.helpers || []) {
      const hTextSim = textSimilarity(userSigs.text, buildTextSignature(helper.name));
      const hTokenOver = tokenOverlap(userSigs.tokens, buildTokenSignature(helper.name));
      const hScore = hTextSim * 0.5 + hTokenOver * 0.5;
      if (hScore >= 0.40) {
        candidates.push({
          type: 'helper',
          name: helper.name,
          file: helper.file,
          textSimilarity: hTextSim,
          tokenOverlap: hTokenOver,
          score: hScore
        });
      }
    }

    for (const schema of coverageMap.schemas || []) {
      const sTextSim = textSimilarity(userSigs.text, buildTextSignature(schema.name));
      const sTokenOver = tokenOverlap(userSigs.tokens, buildTokenSignature(schema.name));
      const sScore = sTextSim * 0.5 + sTokenOver * 0.5;
      if (sScore >= 0.40) {
        candidates.push({
          type: 'schema',
          name: schema.name,
          file: schema.file,
          textSimilarity: sTextSim,
          tokenOverlap: sTokenOver,
          score: sScore
        });
      }
    }

    const uniqueCandidates = [];
    const seen = new Set();
    for (const c of candidates) {
      const key = `${c.type}|${c.name}|${c.file || ''}|${c.pattern || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      uniqueCandidates.push(c);
    }

    uniqueCandidates.sort((a, b) => b.score - a.score);
    const top = uniqueCandidates[0];
    const topCandidateText = top ? (top.name || '') : '';
    const decision = top ? classify(top.score, top.textSimilarity, top.type, userStep, topCandidateText) : 'C';

    const gap = {
      userStep,
      decision,
      confidence: top ? top.score : 0,
      candidates: uniqueCandidates.slice(0, 5)
    };

    if (decision === 'A' || decision === 'B') {
      gap.canonicalStep = top.type === 'step' ? top.name : null;
      gap.matchedAsset = {
        type: top.type,
        name: top.name,
        file: top.file
      };
      gap.reasoning = decision === 'B'
        ? `Surface mismatch; closest match has textSimilarity ${top.textSimilarity.toFixed(2)}.`
        : `Reuses existing ${top.type}: ${top.name}.`;
    } else if (decision === 'needsReview') {
      gap.reasoning = `Low confidence (${top.score.toFixed(2)}); requires LLM review.`;
    } else if (decision === 'C') {
      gap.missingAssetType = inferMissingAssetType(userStep);
      gap.reasoning = hasSemanticInversion(userStep, topCandidateText)
        ? `Semantic inversion detected versus existing ${top.type}: ${top.name}.`
        : 'No coverage-map asset matches this step.';
    }

    gaps.push(gap);
  }

  const similarScenario = findSimilarScenario(coverageMap, scenarioTitle, scenarioSteps);

  return {
    gaps,
    similarScenario: similarScenario
      ? {
          name: similarScenario.name,
          specFile: similarScenario.specFile,
          specTitle: similarScenario.specTitle
        }
      : null
  };
}

function inferMissingAssetType(userStep) {
  const lower = userStep.toLowerCase();
  if (lower.includes('schema') || lower.includes('payload') || lower.includes('body')) return 'schema';
  if (lower.includes('endpoint') || lower.includes('api') || lower.includes('request') || lower.includes('status')) return 'endpoint or helper';
  return 'step';
}

module.exports.inferMissingAssetType = inferMissingAssetType;

module.exports = { analyze };
