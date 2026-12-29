import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const FUNCTIONS_DIR = join(process.cwd(), 'netlify', 'functions');
const NETLIFY_TOML = readFileSync(join(process.cwd(), 'netlify.toml'), 'utf8');

function hasNetlifyTomlRule(fnBaseName: string): boolean {
  const escaped = fnBaseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`to\\s*=\\s*["']\\/\\.netlify\\/functions\\/${escaped}(?:\\/[^"']*)?["']`).test(NETLIFY_TOML);
}

test('every file in netlify/functions declares a path (or schedule) or has a rule in netlify.toml', async () => {
  const files = readdirSync(FUNCTIONS_DIR).filter((f) => /\.(?:[cm]?ts|[cm]?js)$/.test(f)).sort();
  assert.ok(files.length > 0, 'netlify/functions should not be empty');

  const missing: string[] = [];
  for (const file of files) {
    const source = readFileSync(join(FUNCTIONS_DIR, file), 'utf8');
    const mod = await import(pathToFileURL(join(FUNCTIONS_DIR, file)).href);
    const cfg = mod.config as { path?: unknown; schedule?: unknown } | undefined;
    const hasPath = typeof cfg?.path === 'string'
      ? cfg.path.trim().length > 0
      : Array.isArray(cfg?.path) && cfg.path.length > 0 && cfg.path.every((p) => typeof p === 'string' && p.trim().length > 0);
    const hasSchedule = typeof cfg?.schedule === 'string' && cfg.schedule.trim().length > 0;
    const base = basename(file).replace(/\.(?:[cm]?ts|[cm]?js)$/, '');
    const hasToml = hasNetlifyTomlRule(base);
    if (!hasPath && !hasSchedule && !hasToml) {
      missing.push(file);
    }
    if (!hasToml && !hasSchedule) {
      assert.match(source, /export\s+const\s+config\s*=/, `${file} should export config`);
    }
  }

  assert.deepEqual(missing, [], `Functions without config.path/schedule or netlify.toml rule: ${missing.join(', ')}`);
});

test('statistics and test-bots expose their expected /api/* paths', async () => {
  const statsMod = await import(pathToFileURL(join(FUNCTIONS_DIR, 'statistics.mts')).href);
  const botsMod = await import(pathToFileURL(join(FUNCTIONS_DIR, 'test-bots.mts')).href);
  assert.equal(statsMod.config?.path, '/api/statistics');
  assert.equal(botsMod.config?.path, '/api/test-bots');
});
