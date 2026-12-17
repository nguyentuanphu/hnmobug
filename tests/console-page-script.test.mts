import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { consolePage } from '../netlify/lib/console-page.mts';

// The console page script lives in a template string, so escapes can silently break it. Parse it here.
test('the console page script parses', () => {
  const html = consolePage('/c/test-console-slug-1234');
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim());
  assert.ok(scripts.length >= 1);
  for (const s of scripts) assert.doesNotThrow(() => new vm.Script(s));
  assert.ok(html.includes("'hvr'") && html.includes('HNMO VPS Remote (HVR)'));
});
