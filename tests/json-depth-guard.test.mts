import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX_JSON_DEPTH,
  DEFAULT_MAX_JSON_KEYS,
  DEFAULT_MAX_JSON_NODES,
  parseBoundedJson,
  validateJsonComplexity,
} from '../netlify/lib/json-guard.mts';

test('parseBoundedJson accepts normal nested objects within complexity bounds', () => {
  const payload = JSON.stringify({
    machine: 'a'.repeat(16),
    nested: { a: { b: { c: [1, 2, 3] } } },
  });
  const parsed = parseBoundedJson(payload);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.ok(parsed.maxObservedDepth <= DEFAULT_MAX_JSON_DEPTH);
    assert.ok(parsed.nodes <= DEFAULT_MAX_JSON_NODES);
  }
});

test('validateJsonComplexity and parseBoundedJson fail closed with 400 payload_too_complex on deep, wide, or node-heavy bombs', async () => {
  let deep = '{"a":1}';
  for (let i = 0; i < DEFAULT_MAX_JSON_DEPTH; i += 1) {
    deep = `{"k":${deep}}`;
  }
  const deepRes = parseBoundedJson(deep);
  assert.equal(deepRes.ok, false);
  if (!deepRes.ok) {
    assert.equal(deepRes.status, 400);
    assert.equal(deepRes.error, 'payload_too_complex');
    assert.deepEqual(await deepRes.response.json(), { error: 'payload_too_complex' });
  }

  const wideObj: Record<string, number> = {};
  for (let i = 0; i <= DEFAULT_MAX_JSON_KEYS; i += 1) {
    wideObj[`k${i}`] = i;
  }
  const wideRes = validateJsonComplexity(wideObj);
  assert.deepEqual(wideRes, { ok: false, error: 'payload_too_complex', reason: 'max_keys' });

  const manyNodes = Array.from({ length: DEFAULT_MAX_JSON_NODES }, (_, i) => i);
  const nodeRes = validateJsonComplexity(manyNodes);
  assert.deepEqual(nodeRes, { ok: false, error: 'payload_too_complex', reason: 'max_nodes' });

  const badJson = parseBoundedJson('{not-json');
  assert.equal(badJson.ok, false);
  if (!badJson.ok) {
    assert.equal(badJson.status, 400);
    assert.equal(badJson.error, 'invalid_json');
  }
});
