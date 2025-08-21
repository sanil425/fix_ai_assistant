/**
 * HTTP callers for the Python FIX engine
 * All functions are async and throw on non-200 responses
 */

const FIX_ENGINE_URL = process.env.FIX_ENGINE_URL || 'http://localhost:8000';

async function makeRequest(endpoint, options = {}) {
  const url = `${FIX_ENGINE_URL}${endpoint}`;
  const response = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...options.headers
    },
    ...options
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`HTTP ${response.status}: ${errorText}`);
  }

  return response.json();
}

export async function lookupTag(tag) {
  const result = await makeRequest(`/fix/lookup?tag=${tag}&fix_version=4.4`);
  return {
    tag: result.tag,
    name: result.name,
    type: result.type,
    requiredFor: result.requiredFor || [],
    description: result.description
  };
}

export async function parseFix(raw_fix) {
  const result = await makeRequest('/fix/parse', {
    method: 'POST',
    body: JSON.stringify({ raw_fix, delimiter: '|', fix_version: '4.4' })
  });
  return {
    fields: result.fields,
    meta: result.meta
  };
}

export async function validateFix(raw_fix) {
  const result = await makeRequest('/fix/validate', {
    method: 'POST',
    body: JSON.stringify({ raw_fix, fix_version: '4.4' })
  });
  return {
    ok: result.ok,
    errors: result.errors,
    meta: result.meta
  };
}

export async function buildFix({ symbol, side, qty, ordType, price }) {
  const fields = {
    '11': `ORDER_${Date.now()}`,
    '55': symbol,
    '54': side === 'buy' ? '1' : '2',
    '38': qty,
    '40': ordType === 'market' ? '1' : '2',
    '59': '0' // Day
  };
  
  if (price && ordType === 'limit') {
    fields['44'] = price;
  }

  const result = await makeRequest('/fix/build', {
    method: 'POST',
    body: JSON.stringify({ fields, fix_version: '4.4' })
  });
  
  return {
    raw_fix: result.raw_fix,
    meta: result.meta
  };
}

export async function explainExecReport(raw_fix) {
  const result = await makeRequest('/fix/explain', {
    method: 'POST',
    body: JSON.stringify({ raw_fix, fix_version: '4.4' })
  });
  
  return {
    explanation: result.explanation,
    meta: result.meta
  };
}
