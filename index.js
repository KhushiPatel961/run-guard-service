const express = require('express');

const app = express();
app.use(express.json({ limit: '10mb' }));

/**
 * Recursively canonicalize argument structures:
 * 1. Ignore keys named 'trace_id' or 'traceid' (case-insensitive)
 * 2. Normalize whitespace in strings (trim & collapse consecutive whitespace)
 * 3. Sort object keys deterministically
 */
function canonicalize(val) {
  if (val === null || val === undefined) {
    return null;
  }

  if (typeof val === 'string') {
    // Collapse whitespace: "  hello   world " -> "hello world"
    return val.trim().replace(/\s+/g, ' ');
  }

  if (typeof val === 'number' || typeof val === 'boolean') {
    return val;
  }

  if (Array.isArray(val)) {
    return val.map(canonicalize);
  }

  if (typeof val === 'object') {
    const sortedKeys = Object.keys(val)
      .filter(k => k.toLowerCase() !== 'trace_id' && k.toLowerCase() !== 'traceid')
      .sort();

    const result = {};
    for (const key of sortedKeys) {
      result[key] = canonicalize(val[key]);
    }
    return result;
  }

  return val;
}

/**
 * Convert a tool call step into a unique string signature
 */
function getStepSignature(step) {
  const tool = step.tool || '';
  const canonicalArgs = canonicalize(step.args || {});
  return `${tool}::${JSON.stringify(canonicalArgs)}`;
}

app.post('/check-run', (req, res) => {
  const { budget_tokens, steps } = req.body;

  const budget = typeof budget_tokens === 'number' ? budget_tokens : 50000;
  const history = Array.isArray(steps) ? steps : [];

  // 1. Budget Rule Check
  const totalTokensUsed = history.reduce((sum, s) => sum + (s.tokens_used || 0), 0);

  if (totalTokensUsed >= budget) {
    return res.json({
      decision: 'halt',
      reason: `Cumulative tokens_used (${totalTokensUsed}) reached or exceeded budget (${budget}).`
    });
  }

  // If fewer than 3 steps, 3-in-a-row or 6-step cycle loops are impossible
  if (history.length < 3) {
    return res.json({
      decision: 'continue',
      reason: 'Under budget and insufficient step history to detect loops.'
    });
  }

  // Generate canonical signatures for all steps
  const signatures = history.map(getStepSignature);

  // 2. Loop Check: 3 consecutive identical tool calls
  const n = signatures.length;
  if (n >= 3) {
    const last1 = signatures[n - 1];
    const last2 = signatures[n - 2];
    const last3 = signatures[n - 3];

    if (last1 === last2 && last2 === last3) {
      return res.json({
        decision: 'halt',
        reason: 'Halted due to loop detection: same tool called 3 or more times consecutively with identical arguments.'
      });
    }
  }

  // 3. Loop Check: 2-step cycle repeating for 6 or more trailing steps (A, B, A, B, A, B)
  if (n >= 6) {
    const s1 = signatures[n - 6];
    const s2 = signatures[n - 5];
    const s3 = signatures[n - 4];
    const s4 = signatures[n - 3];
    const s5 = signatures[n - 2];
    const s6 = signatures[n - 1];

    if (s1 === s3 && s3 === s5 && s2 === s4 && s4 === s6 && s1 !== s2) {
      return res.json({
        decision: 'halt',
        reason: 'Halted due to loop detection: 2-step alternating cycle (A-B-A-B-A-B) detected over the last 6 steps.'
      });
    }
  }

  return res.json({
    decision: 'continue',
    reason: 'Under token budget and no repeating loop patterns detected.'
  });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Run-guard service listening on port ${PORT}`);
});
