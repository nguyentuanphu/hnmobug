import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanDirectoryInput,
  DIRECTORY_LIST_TTL_MS,
  listPublicDirectory,
  upsertDirectoryEntry,
  validatePublicServerUrl,
} from '../netlify/lib/directory.mts';
import type { Store } from '../netlify/lib/hub.mts';

function makeMemoryStore(): Store {
  const map = new Map<string, unknown>();
  let seq = 1;
  const etags = new Map<string, string>();
  return {
    async get(key: string, opts?: { type?: string }) {
      const val = map.get(key);
      if (val === undefined) return null;
      return opts?.type === 'text' ? String(val) : structuredClone(val);
    },
    async getWithMetadata(key: string) {
      const val = map.get(key);
      if (val === undefined) return null;
      return { data: structuredClone(val), etag: etags.get(key) ?? '1', metadata: {} };
    },
    async setJSON(key: string, value: unknown) {
      map.set(key, structuredClone(value));
      const etag = String(++seq);
      etags.set(key, etag);
      return { etag, modified: true };
    },
    async set(key: string, value: string) {
      map.set(key, value);
      etags.set(key, String(++seq));
      return { etag: etags.get(key), modified: true };
    },
    async delete(key: string) {
      map.delete(key);
      etags.delete(key);
    },
    async list(opts?: { prefix?: string }) {
      const prefix = opts?.prefix ?? '';
      const blobs = [...map.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((key) => ({ key, etag: etags.get(key) ?? '1' }));
      return { blobs, directories: [] };
    },
  } as unknown as Store;
}

test('Row 88: validatePublicServerUrl rejects private, loopback, Tailscale, HTTP, and GitHub URLs', () => {
  assert.equal(validatePublicServerUrl('http://play.example.com'), null);
  assert.equal(validatePublicServerUrl('https://localhost:5000'), null);
  assert.equal(validatePublicServerUrl('https://127.0.0.1'), null);
  assert.equal(validatePublicServerUrl('https://192.168.1.5'), null);
  assert.equal(validatePublicServerUrl('https://10.0.0.2'), null);
  assert.equal(validatePublicServerUrl('https://100.64.0.1'), null);
  assert.equal(validatePublicServerUrl('https://github.com/org/repo'), null);
  assert.equal(validatePublicServerUrl('https://play.emeraldmu.org/'), 'https://play.emeraldmu.org/');
});

test('Row 88: directory lists opted-in online servers, hides stale entries after TTL, and rejects bad inputs', async () => {
  const store = makeMemoryStore();
  const t0 = new Date('2027-01-01T00:00:00Z');
  const machine = '1122334455667788';

  // Empty by default
  assert.deepEqual(await listPublicDirectory(store, t0), []);

  // Rejects bad/private URLs
  assert.equal(cleanDirectoryInput({ code: 'demo', name: 'Emerald MU', connectUrl: 'https://192.168.1.10' }, machine), null);

  // Accepts valid public opt-in entry
  const input = cleanDirectoryInput({
    code: 'emerald',
    name: 'Emerald MU',
    connectUrl: 'https://play.emeraldmu.org',
    seasons: ['s6'],
  }, machine);
  assert.ok(input);
  const saved = await upsertDirectoryEntry(store, machine, input, t0);
  assert.equal(saved.ok, true);

  // Visible while online
  const online = await listPublicDirectory(store, new Date(t0.getTime() + 60_000));
  assert.equal(online.length, 1);
  assert.equal(online[0].name, 'Emerald MU');
  assert.equal(online[0].connectUrl, 'https://play.emeraldmu.org/');

  // Gone after TTL expires (host went offline)
  const stale = await listPublicDirectory(store, new Date(t0.getTime() + DIRECTORY_LIST_TTL_MS + 60_000));
  assert.equal(stale.length, 0);
});
