import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  applyGlobalSwitchForAllHosts,
  defaultOwnerSwitchRegistryState,
  isOwnerSwitchEnabledForHost,
} from '../netlify/lib/owner-switch-registry.mts';

test('Row 105: single global switch flips all non-revoked hosts at once and clears overrides', () => {
  const initial = defaultOwnerSwitchRegistryState();
  initial.hostOverrides['0011223344556677'] = { 'map-studio:enabled': false, 'hub-brain:preset-library': true };
  initial.hostOverrides['8899aabbccddeeff'] = { 'map-studio:enabled': false };
  initial.revokedHosts = ['deadbeefdeadbeef'];

  const onRes = applyGlobalSwitchForAllHosts({
    current: initial,
    expectedRevision: initial.revision,
    switchKey: 'map-studio:enabled',
    enabled: true,
  });
  assert.equal(onRes.ok, true);
  if (!onRes.ok) return;
  assert.equal(onRes.clearedOverrides, 2);
  assert.equal(isOwnerSwitchEnabledForHost(onRes.state, 'map-studio:enabled', '0011223344556677'), true);
  assert.equal(isOwnerSwitchEnabledForHost(onRes.state, 'map-studio:enabled', '8899aabbccddeeff'), true);
  assert.equal(isOwnerSwitchEnabledForHost(onRes.state, 'map-studio:enabled', 'deadbeefdeadbeef'), false);
  // Unrelated host override preserved
  assert.equal(onRes.state.hostOverrides['0011223344556677']['hub-brain:preset-library'], true);

  // Flip OFF globally -> all hosts off
  const offRes = applyGlobalSwitchForAllHosts({
    current: onRes.state,
    expectedRevision: onRes.state.revision,
    switchKey: 'map-studio:enabled',
    enabled: false,
  });
  assert.equal(offRes.ok, true);
  if (!offRes.ok) return;
  assert.equal(isOwnerSwitchEnabledForHost(offRes.state, 'map-studio:enabled', '0011223344556677'), false);
  assert.equal(isOwnerSwitchEnabledForHost(offRes.state, 'map-studio:enabled', '8899aabbccddeeff'), false);

  // CAS conflict & unknown key fail closed
  assert.equal(
    applyGlobalSwitchForAllHosts({
      current: offRes.state,
      expectedRevision: 0,
      switchKey: 'map-studio:enabled',
      enabled: true,
    }).ok,
    false,
  );
  assert.equal(
    applyGlobalSwitchForAllHosts({
      current: offRes.state,
      expectedRevision: offRes.state.revision,
      switchKey: 'unknown:switch',
      enabled: true,
    }).ok,
    false,
  );
});

test('Row 105: console draft exposes EN/VI global ON/OFF buttons for all hosts', () => {
  const src = fs.readFileSync(new URL('../netlify/lib/console-page.mts', import.meta.url), 'utf8');
  assert.match(src, /hfAllOn:'Turn all ON \(all hosts\)'/);
  assert.match(src, /hfAllOff:'Turn all OFF \(all hosts\)'/);
  assert.match(src, /hfAllOn:'Bật tất cả \(mọi host\)'/);
  assert.match(src, /hfAllOff:'Tắt tất cả \(mọi host\)'/);
  assert.match(src, /flipAll\(true\)/);
  assert.match(src, /flipAll\(false\)/);
});

test('Row 105: console draft exposes EN/VI single-host ON/OFF buttons inside hostFunctionsOf', () => {
  const src = fs.readFileSync(new URL('../netlify/lib/console-page.mts', import.meta.url), 'utf8');
  assert.match(src, /hfHostAllOn:'Turn all ON \(this host\)'/);
  assert.match(src, /hfHostAllOff:'Turn all OFF \(this host\)'/);
  assert.match(src, /hfHostAllOn:'Bật tất cả \(host này\)'/);
  assert.match(src, /hfHostAllOff:'Tắt tất cả \(host này\)'/);
  assert.match(src, /flipHostAll\(true\)/);
  assert.match(src, /flipHostAll\(false\)/);
});
