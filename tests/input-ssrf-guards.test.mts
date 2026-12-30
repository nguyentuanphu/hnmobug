import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { validateAdminCallbackUrl } from '../netlify/lib/admin-auth.mts';
import { cleanDirectoryInput, validatePublicServerUrl } from '../netlify/lib/directory.mts';
import { hasProtoPollutionKey } from '../netlify/lib/hub.mts';
import { savePushSubscription } from '../netlify/lib/push.mts';
import { cleanBug, cleanRequest, cleanSetup, cleanWeekly } from '../netlify/lib/report.mts';
import { parseStatisticsPayload } from '../netlify/lib/statistics.mts';
import { memoryStore } from './memory-store.mts';

test('Prototype-pollution keys (__proto__, constructor, prototype) are rejected across JSON parsers and cleaners', () => {
  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
  const ctorPayload = JSON.parse('{"nested":{"constructor":{"prototype":{"polluted":true}}}}') as Record<string, unknown>;
  const protoKeyPayload = JSON.parse('{"prototype":{"polluted":true}}') as Record<string, unknown>;

  assert.equal(hasProtoPollutionKey(protoPayload), true);
  assert.equal(hasProtoPollutionKey(ctorPayload), true);
  assert.equal(hasProtoPollutionKey(protoKeyPayload), true);
  assert.equal(hasProtoPollutionKey({ safe: { nested: [1, 2, 'ok'] } }), false);

  assert.equal(cleanDirectoryInput({ ...protoPayload, code: 'dragon-s6', name: 'Dragon', connectUrl: 'https://dragon.example.com' }, 'a1b2c3d4e5f60708'), null);
  assert.equal(cleanWeekly(protoPayload), null);
  assert.equal(cleanSetup({ ...ctorPayload, system: { os: 'Linux' } }), null);
  assert.equal(cleanBug({ ...protoKeyPayload, text: 'Valid bug text >= 10' }), null);
  assert.equal(cleanRequest({ ...protoPayload, name: 'Host', token: 't'.repeat(32) }), null);

  const statsProto = parseStatisticsPayload(JSON.stringify({
    ...protoPayload,
    machine: 'a1b2c3d4e5f60708',
    version: '1.1.0',
    os: 'Windows',
    at: '2026-12-29T00:00:00Z',
    uptimeSeconds: 100,
    crashes: 0,
    restarts: 0,
    backupOk: true,
    backupAt: null,
    seasons: { s6: { days: { '2026-12-29': { hours: Array(24).fill(0), logins: 0, newCharacters: 0, folderPeak: 0 } } } },
  }));
  assert.equal(statsProto.ok, false);
});

test('savePushSubscription and URL validators block localhost, RFC1918, metadata, and IPv6 loopback SSRF targets', async () => {
  const store = memoryStore();
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  const p256dh = Buffer.concat([Buffer.from([0x04]), x, y]).toString('base64url');
  const auth = Buffer.alloc(16, 7).toString('base64url');
  const now = new Date('2026-12-29T00:00:00Z');

  for (const unsafe of [
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://127.0.0.1/hook',
    'https://10.0.0.1/hook',
    'https://172.16.0.1/hook',
    'https://192.168.1.1/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/hook',
    'https://[::1]/hook',
    'https://user:pass@fcm.googleapis.com/fcm/send/abc',
  ]) {
    assert.equal(await savePushSubscription(store, { endpoint: unsafe, keys: { p256dh, auth } }, 'Test', now), null, `push rejects ${unsafe}`);
    assert.equal(validatePublicServerUrl(unsafe), null, `directory rejects ${unsafe}`);
    assert.equal(validateAdminCallbackUrl(unsafe), null, `admin-auth rejects ${unsafe}`);
  }

  const okSub = await savePushSubscription(
    store,
    { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys: { p256dh, auth } },
    'Owner Browser',
    now,
  );
  assert.ok(okSub);
  assert.equal(okSub.endpoint, 'https://fcm.googleapis.com/fcm/send/abc123');
});
