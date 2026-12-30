import test from 'node:test';
import assert from 'node:assert/strict';

import latestFn from '../netlify/functions/latest.mts';
import {
  ANDROID_COMING_SOON_MESSAGE,
  DEFAULT_DOWNLOAD_POLICY,
  IOS_COMING_SOON_MESSAGE,
  isDownloadAllowed,
  MACOS_CLIENT_COMING_SOON_MESSAGE,
  normalizeDownloadPolicy,
  resolveDownloadStatus,
  saveDownloadPolicy,
} from '../netlify/lib/download-policy.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';

test('7 download platform switches: default states and /api/latest exposure', async () => {
  const store = memoryStore();
  useStoreForTests(store);

  await store.setJSON('config/latest', {
    tag: '1.0.9',
    published: '2026-12-30T00:00:00Z',
    notes: '1.0.9',
    macosTag: '1.0.9',
  });

  const def = normalizeDownloadPolicy(null);
  assert.equal(def.windows, true);
  assert.equal(def.client, true);
  assert.equal(def.linux, true);
  assert.equal(def.macos, true);
  assert.equal(def.macosClient, false);
  assert.equal(def.ios, false);
  assert.equal(def.android, false);

  assert.equal(isDownloadAllowed(DEFAULT_DOWNLOAD_POLICY, 'ios'), false);
  assert.equal(isDownloadAllowed(DEFAULT_DOWNLOAD_POLICY, 'android'), false);
  assert.equal(isDownloadAllowed(DEFAULT_DOWNLOAD_POLICY, 'macos-client'), false);

  const resDefault = await latestFn(new Request('https://hub.example/api/latest'));
  assert.equal(resDefault.status, 200);
  const bodyDefault = (await resDefault.json()) as Record<string, unknown>;
  assert.equal(bodyDefault.windows_server_available, true);
  assert.equal(bodyDefault.windows_client_available, true);
  assert.equal(bodyDefault.linux_server_available, true);
  assert.equal(bodyDefault.macos_server_available, true);
  assert.equal(bodyDefault.macos_client_available, false);
  assert.equal(bodyDefault.macos_client_coming_soon, true);
  assert.equal(bodyDefault.macos_client_message, MACOS_CLIENT_COMING_SOON_MESSAGE);
  assert.equal(bodyDefault.ios_available, false);
  assert.equal(bodyDefault.ios_coming_soon, true);
  assert.equal(bodyDefault.ios_message, IOS_COMING_SOON_MESSAGE);
  assert.equal(bodyDefault.android_available, false);
  assert.equal(bodyDefault.android_coming_soon, true);
  assert.equal(bodyDefault.android_message, ANDROID_COMING_SOON_MESSAGE);

  // Toggle mobile + macOS client ON, Windows server OFF
  const updated = await saveDownloadPolicy(store, {
    windows: false,
    macosClient: true,
    ios: true,
    android: true,
  });
  const status = resolveDownloadStatus(updated, { tag: '1.0.9', published: '2026-12-30T00:00:00Z', url: '', notes: '', macosTag: '1.0.9' });
  assert.equal(status.windowsServer, false);
  assert.equal(status.macosClient, true);
  assert.equal(status.macosClientComingSoon, false);
  assert.equal(status.ios, true);
  assert.equal(status.iosComingSoon, false);
  assert.equal(status.android, true);
  assert.equal(status.androidComingSoon, false);

  const resUpdated = await latestFn(new Request('https://hub.example/api/latest'));
  assert.equal(resUpdated.status, 200);
  const bodyUpdated = (await resUpdated.json()) as Record<string, unknown>;
  assert.equal(bodyUpdated.windows_server_available, false);
  assert.equal(bodyUpdated.macos_client_available, true);
  assert.equal(bodyUpdated.macos_client_coming_soon, false);
  assert.equal(bodyUpdated.ios_available, true);
  assert.equal(bodyUpdated.ios_coming_soon, false);
  assert.equal(bodyUpdated.android_available, true);
  assert.equal(bodyUpdated.android_coming_soon, false);
});
