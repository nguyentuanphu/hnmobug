import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const collectMtsFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return collectMtsFiles(full);
    return entry.name.endsWith('.mts') ? [full] : [];
  });

test('netlify/**/*.mts has zero eval, new Function, child_process, or dynamic new RegExp', () => {
  const files = collectMtsFiles(join(process.cwd(), 'netlify'));
  assert.ok(files.length > 0, 'Expected netlify/**/*.mts files');
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    assert.equal(/\beval\s*\(/.test(src), false, `Forbidden eval() in ${file}`);
    assert.equal(/\bnew\s+Function\s*\(/.test(src), false, `Forbidden new Function() in ${file}`);
    assert.equal(/\bchild_process\b/.test(src), false, `Forbidden child_process in ${file}`);
    assert.equal(/\bnew\s+RegExp\s*\(/.test(src), false, `Forbidden dynamic new RegExp() in ${file}`);
  }
});

test('netlify/**/*.mts has zero hardcoded Stripe secrets, PEM private keys, or local Windows paths', () => {
  const files = collectMtsFiles(join(process.cwd(), 'netlify'));
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    assert.equal(/\bsk_live_[A-Za-z0-9]{10,}/.test(src), false, `Hardcoded Stripe live key in ${file}`);
    assert.equal(/\bwhsec_[A-Za-z0-9]{10,}/.test(src), false, `Hardcoded Stripe webhook secret in ${file}`);
    assert.equal(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(src), false, `Hardcoded PEM private key in ${file}`);
    assert.equal(/[A-Za-z]:[/\\]{1,2}Users[/\\]{1,2}/i.test(src), false, `Hardcoded local Windows path in ${file}`);
  }
});

test('netlify/**/*.mts has zero console.log dumping raw Authorization or Cookie headers', () => {
  const files = collectMtsFiles(join(process.cwd(), 'netlify'));
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    assert.equal(
      /console\.(?:log|info|warn|error)\([^\)]*(?:headers\.get\(['"](?:authorization|cookie)['"]\)|req\.headers\b)/i.test(src),
      false,
      `Forbidden header dump in console log in ${file}`,
    );
  }
});
