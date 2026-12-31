import test from 'node:test';
import assert from 'node:assert/strict';

import directoryServersFn from '../netlify/functions/directory-servers.mts';
import {
  DIRECTORY_SERVERS_CACHE_HEADER,
  isValidPublicHostAndPort,
  OWNER_SWITCH_REGISTRY_KEY,
  validateDirectoryWebsiteUrl,
} from '../netlify/lib/directory-servers.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { defaultOwnerSwitchRegistryState } from '../netlify/lib/owner-switch-registry.mts';
import { memoryStore } from './memory-store.mts';

const NOW = new Date('2026-12-30T20:26:00Z');

test('LMD-T05: validateDirectoryWebsiteUrl & isValidPublicHostAndPort reject SSRF, non-HTTPS, userinfo, GitHub, private IPs, and invalid ports', () => {
  assert.equal(validateDirectoryWebsiteUrl('javascript:alert(1)'), null);
  assert.equal(validateDirectoryWebsiteUrl('data:text/html,<script>'), null);
  assert.equal(validateDirectoryWebsiteUrl('file:///etc/passwd'), null);
  assert.equal(validateDirectoryWebsiteUrl('http://play.example.com'), null);
  assert.equal(validateDirectoryWebsiteUrl('https://user:pass@play.example.com'), null);
  assert.equal(validateDirectoryWebsiteUrl('https://github.com/org/repo'), null);
  assert.equal(validateDirectoryWebsiteUrl('https://192.168.1.10'), null);
  assert.equal(validateDirectoryWebsiteUrl('https://10.0.0.5'), null);
  assert.equal(validateDirectoryWebsiteUrl('https://127.0.0.1'), null);
  assert.equal(validateDirectoryWebsiteUrl('https://metadata.google.internal'), null);
  assert.equal(validateDirectoryWebsiteUrl('https://play.example-host.invalid:443'), 'https://play.example-host.invalid/');

  assert.equal(isValidPublicHostAndPort('192.168.1.50', 44406).ok, false);
  assert.equal(isValidPublicHostAndPort('10.0.0.1', 44406).ok, false);
  assert.equal(isValidPublicHostAndPort('localhost', 44406).ok, false);
  assert.equal(isValidPublicHostAndPort('play.example-host.invalid', 0).ok, false);
  assert.equal(isValidPublicHostAndPort('play.example-host.invalid', 70000).ok, false);
  assert.deepEqual(isValidPublicHostAndPort('play.example-host.invalid', 44406), {
    ok: true,
    host: 'play.example-host.invalid',
    port: 44406,
  });
});

test('LMD-T04/T06: GET /api/directory/servers fails closed when hub-brain:public-directory is OFF, caches s-maxage=60, and strips PII/private hosts', async () => {
  const store = memoryStore();
  useStoreForTests(store);

  const validMachine = '0123456789abcdef';
  const offlineMachine = 'fedcba9876543210';
  const privateIpMachine = '1122334455667788';

  await store.setJSON(`directory-codes/valiant`, {
    code: 'valiant',
    machine: validMachine,
    name: 'Valiant S6 owner@example.com 203.0.113.5',
    description: 'Public realm',
    connectUrl: 'https://play.example-host.invalid',
    region: 'AU',
    seasons: ['s6', 'classic'],
    onlinePlayers: 12,
    maxPlayers: 100,
    listed: true,
    public: true,
    online: true,
    authMode: 'both',
    lastHeartbeatAt: new Date().toISOString(),
    createdAt: NOW.toISOString(),
    updatedAt: new Date().toISOString(),
  });

  await store.setJSON(`directory-codes/offline`, {
    code: 'offline',
    machine: offlineMachine,
    name: 'Offline Realm',
    description: 'Not online',
    connectUrl: 'https://offline.example-host.invalid',
    region: 'US',
    seasons: ['s9'],
    onlinePlayers: 0,
    maxPlayers: 100,
    listed: true,
    public: true,
    online: false,
    lastHeartbeatAt: new Date().toISOString(),
    createdAt: NOW.toISOString(),
    updatedAt: new Date().toISOString(),
  });

  await store.setJSON(`directory-codes/private`, {
    code: 'private',
    machine: privateIpMachine,
    name: 'LAN Only',
    description: 'Private IP',
    connectUrl: 'https://192.168.1.25',
    region: 'AU',
    seasons: ['classic'],
    onlinePlayers: 1,
    maxPlayers: 10,
    listed: true,
    public: true,
    online: true,
    lastHeartbeatAt: new Date().toISOString(),
    createdAt: NOW.toISOString(),
    updatedAt: new Date().toISOString(),
  });

  // 1. Default OFF -> fails closed with servers: []
  const offRes = await directoryServersFn(new Request('https://hub.example/api/directory/servers'));
  assert.equal(offRes.status, 200);
  assert.equal(offRes.headers.get('cache-control'), DIRECTORY_SERVERS_CACHE_HEADER);
  const offJson = (await offRes.json()) as { schemaVersion: number; servers: unknown[] };
  assert.equal(offJson.schemaVersion, 1);
  assert.deepEqual(offJson.servers, []);

  // 2. Enable hub-brain:public-directory -> returns ONLY public + online + valid non-PII host
  const reg = defaultOwnerSwitchRegistryState();
  reg.switches['hub-brain:public-directory'] = true;
  await store.setJSON(OWNER_SWITCH_REGISTRY_KEY, reg);

  const onRes = await directoryServersFn(new Request('https://hub.example/api/directory/servers'));
  assert.equal(onRes.status, 200);
  const onJson = (await onRes.json()) as {
    schemaVersion: number;
    updatedAtUtc: string;
    servers: Array<Record<string, unknown>>;
  };
  assert.equal(onJson.schemaVersion, 1);
  assert.equal(onJson.servers.length, 1);
  const s = onJson.servers[0];
  assert.notEqual(s.id, validMachine);
  assert.match(String(s.id), /^srv-[0-9a-f]{12}$/);
  assert.equal(s.host, 'play.example-host.invalid');
  assert.equal(s.port, 44406);
  assert.equal(s.websiteUrl, 'https://play.example-host.invalid/');
  assert.deepEqual(s.seasons, ['s6', 'classic']);
  assert.equal(s.region, 'AU');
  assert.equal(s.authMode, 'both');
  // Zero PII/emails/tokens/IPs leaked
  const serialized = JSON.stringify(onJson);
  assert.equal(serialized.includes('owner@example.com'), false);
  assert.equal(serialized.includes('203.0.113.5'), false);
  assert.equal(serialized.includes('192.168.1.25'), false);
  assert.equal(serialized.includes('github.com'), false);
});
