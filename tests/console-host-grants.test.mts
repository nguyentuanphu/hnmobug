import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { sign, SESSION_DAYS } from '../netlify/lib/auth.mts';
import { MASTER_6TAB_OWNER_SWITCH_REGISTRY } from '../netlify/lib/hub-brain-expansion-ui.mts';
import { EXCLUSIVE_4_TIER_PRIZE_LADDER } from '../netlify/lib/referral-timegate-ui.mts';
import { memoryStore } from './memory-store.mts';
import consoleFn from '../netlify/functions/console.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const SLUG = process.env.CONSOLE_SLUG;
const CTX = { ip: '203.0.113.9' };
const DAY = 86400_000;

test('HMB-AD-01: Tab 2 switches & Referral Prize Ladder surface autoplay_human_loop, smart_bots_v2, and mobile_afk_companion (DEFAULT OFF, EN/VI)', () => {
  const tab2 = MASTER_6TAB_OWNER_SWITCH_REGISTRY.find((t) => t.tabOrder === 2)!;
  for (const key of ['autoplay_human_loop', 'smart_bots_v2', 'mobile_afk_companion'] as const) {
    const sw = tab2.switches.find((s) => s.key === key);
    assert.ok(sw, `${key} missing from Tab 2`);
    assert.equal(sw.defaultOff, true);
    assert.ok(sw.labelEn.length > 0 && sw.labelVi.length > 0);
  }

  const ladderText = JSON.stringify(EXCLUSIVE_4_TIER_PRIZE_LADDER);
  assert.ok(ladderText.includes('mobile_afk_companion'));
  assert.ok(ladderText.includes('autoplay_human_loop'));
  assert.ok(ladderText.includes('smart_bots_v2'));
});

test('HMB-AD-01: Console HTML injects switches.js & host-picker-grants.js and both modules pass 375px/EN-VI/0-GitHub checks', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('devices/mine', { id: 'mine', name: 'owner-browser', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });

  const pageRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/`, { method: 'GET', headers: { Cookie: cookie, 'X-Console': '1' } }),
    CTX,
  );
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();
  assert.match(html, /<script src="\/console\/switches\.js" defer><\/script>/);
  assert.match(html, /<script src="\/console\/host-picker-grants\.js" defer><\/script>/);

  const swSrc = readFileSync(new URL('../public/console/switches.js', import.meta.url), 'utf8');
  assert.equal(/github\.com/i.test(swSrc), false);
  assert.match(swSrc, /minmax\(min\(220px,100%\),1fr\)/);
  assert.match(swSrc, /role:\s*'alert'/);
  const swSandbox: { HnmoHmbSwitchesConsole?: {
    HMB_SWITCH_CATALOG: Array<{ key: string; defaultOff: boolean }>;
    SWITCHES_STRINGS: { en: Record<string, string>; vi: Record<string, string> };
  } } = {};
  runInNewContext(swSrc, swSandbox);
  assert.deepStrictEqual(
    [...swSandbox.HnmoHmbSwitchesConsole!.HMB_SWITCH_CATALOG.map((s) => s.key)],
    ['autoplay_human_loop', 'smart_bots_v2', 'mobile_afk_companion'],
  );

  const grantsSrc = readFileSync(new URL('../public/console/host-picker-grants.js', import.meta.url), 'utf8');
  assert.equal(/github\.com/i.test(grantsSrc), false);
  assert.match(grantsSrc, /\/api\/console\/host-picker/);
  assert.match(grantsSrc, /hpg-host-picker/);
  assert.match(grantsSrc, /minmax\(min\(210px,100%\),1fr\)/);
  assert.match(grantsSrc, /role:\s*'alert'/);
  const grSandbox: { HnmoHostPickerGrantsConsole?: {
    GRANTABLE_FEATURES: Array<{ key: string }>;
    GRANTS_STRINGS: { en: Record<string, string>; vi: Record<string, string> };
  } } = {};
  runInNewContext(grantsSrc, grSandbox);
  assert.ok(grSandbox.HnmoHostPickerGrantsConsole!.GRANTS_STRINGS.en.revokeBtn);
  assert.ok(grSandbox.HnmoHostPickerGrantsConsole!.GRANTS_STRINGS.vi.revokeBtn);
});
