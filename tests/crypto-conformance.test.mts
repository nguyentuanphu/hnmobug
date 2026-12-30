import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeEqualUtf8 } from '../netlify/lib/admin-auth.mts';

const collectMtsFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return collectMtsFiles(full);
    return entry.name.endsWith('.mts') ? [full] : [];
  });

test('No netlify/lib or netlify/functions file uses Math.random()', () => {
  const files = [
    ...collectMtsFiles(join(process.cwd(), 'netlify', 'lib')),
    ...collectMtsFiles(join(process.cwd(), 'netlify', 'functions')),
  ];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(src), false, `Forbidden Math.random() in ${file}`);
  }
});

test('No netlify/lib or netlify/functions file uses MD5 or non-TOTP SHA-1', () => {
  const files = [
    ...collectMtsFiles(join(process.cwd(), 'netlify', 'lib')),
    ...collectMtsFiles(join(process.cwd(), 'netlify', 'functions')),
  ];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    assert.equal(/create(?:Hash|Hmac)\s*\(\s*['"]md5['"]/i.test(src), false, `Forbidden md5 in ${file}`);
    if (/create(?:Hash|Hmac)\s*\(\s*['"]sha1['"]/i.test(src)) {
      assert.equal(file.endsWith(join('netlify', 'lib', 'auth.mts')), true, `Unexpected sha1 outside TOTP auth.mts: ${file}`);
    }
  }
});

test('safeEqualUtf8 handles equal-char-length multi-byte UTF-8 strings without throwing', () => {
  assert.equal(safeEqualUtf8('secret-token-value-1', 'secret-token-value-1'), true);
  assert.equal(safeEqualUtf8('a'.repeat(20), 'é'.repeat(20)), false);
  assert.equal(safeEqualUtf8('', ''), false);
});
