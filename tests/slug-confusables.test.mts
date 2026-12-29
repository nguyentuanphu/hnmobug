import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanShortCode } from '../netlify/lib/directory.mts';

test('cleanShortCode normalizes case and rejects leading/trailing hyphens, Punycode, and Unicode confusables', () => {
  assert.equal(cleanShortCode('  MyRealm-01  '), 'myrealm-01');
  assert.equal(cleanShortCode('MYREALM-01'), 'myrealm-01');

  const invalid = [
    '-myrealm',
    'myrealm-',
    'my--realm',
    'xn--myrealm',
    'XN--90AE',
    'my\u0430realm', // Cyrillic 'а'
    'ｍｙｒｅａｌｍ', // Fullwidth ASCII
    'my\u200brealm', // Zero-width space
    'ab',
    'a'.repeat(25),
    '',
    null,
  ];
  for (const raw of invalid) {
    assert.equal(cleanShortCode(raw), null, `Expected null for ${String(raw)}`);
  }
});

test('cleanShortCode rejects reserved brand/system names and impersonation prefixes', () => {
  const reserved = [
    'admin',
    'ADMIN',
    'api',
    'console',
    'support',
    'billing',
    'hnmo',
    'official',
    'admin-panel',
    'api-v1',
    'console-1',
    'support-desk',
    'billing-help',
    'hnmo-official',
    'official-server',
  ];
  for (const slug of reserved) {
    assert.equal(cleanShortCode(slug), null, `Expected reserved slug rejection for ${slug}`);
  }
});
