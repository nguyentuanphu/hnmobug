import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeEqualUtf8 } from '../netlify/lib/hub.mts';

const collectMtsFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return collectMtsFiles(full);
    return entry.name.endsWith('.mts') ? [full] : [];
  });

test('netlify/**/*.mts uses timingSafeEqual instead of raw ===/!== on secret/challenge/HMAC values', () => {
  const files = collectMtsFiles(join(process.cwd(), 'netlify'));
  const forbidden = /\b(?:codeChallenge|clientState|challengeExpected|exchangeNonce|nonceHash|authCodeHash|pollSecretHash|expectedHex)\s*(?:===|!==)/;
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/typeof\s+/.test(line)) return;
      assert.equal(forbidden.test(line), false, `Raw secret comparison at ${file}:${idx + 1}: ${line.trim()}`);
    });
  }
});

test('safeEqualUtf8 uses UTF-8 byte-length pre-check and never throws on multi-byte strings', () => {
  assert.equal(safeEqualUtf8('token-12345', 'token-12345'), true);
  assert.equal(safeEqualUtf8('token-12345', 'token-12346'), false);
  assert.equal(safeEqualUtf8('a'.repeat(16), 'é'.repeat(16)), false);
  assert.equal(safeEqualUtf8('', ''), false);
});
