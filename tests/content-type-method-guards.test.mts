import assert from 'node:assert/strict';
import test from 'node:test';
import bugsHandler from '../netlify/functions/bugs.mts';
import directoryHandler from '../netlify/functions/directory.mts';
import hostMarkHandler from '../netlify/functions/host-mark.mts';
import hostPolicyHandler from '../netlify/functions/host-policy.mts';
import stripeHandler from '../netlify/functions/licence-stripe.mts';
import statisticsHandler from '../netlify/functions/statistics.mts';
import weeklyHandler from '../netlify/functions/weekly.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.90' };

test('JSON mutating endpoints reject non-JSON Content-Type (text/plain, form-urlencoded, missing) with 415', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const endpoints: Array<[string, (req: Request) => Promise<Response>]> = [
      ['https://hnmo.au/api/statistics', (r) => statisticsHandler(r)],
      ['https://hnmo.au/api/host-policy', (r) => hostPolicyHandler(r, CTX)],
      ['https://hnmo.au/api/bugs', (r) => bugsHandler(r, CTX)],
      ['https://hnmo.au/api/weekly', (r) => weeklyHandler(r, CTX)],
      ['https://hnmo.au/api/directory', (r) => directoryHandler(r, CTX)],
    ];

    for (const [url, handler] of endpoints) {
      for (const badCt of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', '']) {
        const headers: Record<string, string> = badCt ? { 'Content-Type': badCt } : {};
        const res = await handler(new Request(url, { method: 'POST', headers, body: '{}' }));
        assert.equal(res.status, 415, `${url} must return 415 for Content-Type=${badCt || '<missing>'}`);
      }

      // application/json; charset=utf-8 is accepted (not 415)
      const okCt = await handler(new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: '{}',
      }));
      assert.notEqual(okCt.status, 415, `${url} must accept application/json; charset=utf-8`);
    }
  } finally {
    useStoreForTests(null);
  }
});

test('405 Method Not Allowed responses include explicit Allow headers', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const postOnly: Array<[string, (req: Request) => Promise<Response>]> = [
      ['https://hnmo.au/api/statistics', (r) => statisticsHandler(r)],
      ['https://hnmo.au/api/host-policy', (r) => hostPolicyHandler(r, CTX)],
      ['https://hnmo.au/api/bugs', (r) => bugsHandler(r, CTX)],
      ['https://hnmo.au/api/weekly', (r) => weeklyHandler(r, CTX)],
      ['https://hnmo.au/api/licence-stripe', (r) => stripeHandler(r)],
    ];

    for (const [url, handler] of postOnly) {
      const res = await handler(new Request(url, { method: 'GET' }));
      assert.equal(res.status, 405, `${url} GET should be 405`);
      assert.equal(res.headers.get('allow'), 'POST', `${url} 405 must set Allow: POST`);
    }

    const hmRes = await hostMarkHandler(new Request('https://hnmo.au/api/host-mark', { method: 'POST' }));
    assert.equal(hmRes.status, 405);
    assert.equal(hmRes.headers.get('allow'), 'GET, HEAD');
  } finally {
    useStoreForTests(null);
  }
});
