import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanDirectoryInput, upsertDirectoryEntry } from '../netlify/lib/directory.mts';
import { countOnce } from '../netlify/lib/hub.mts';
import { mutate, TransientError } from '../netlify/lib/ledger.mts';
import { consumeRateLimit } from '../netlify/lib/rate-limit.mts';
import { memoryStore } from './memory-store.mts';

test('Concurrent upsertDirectoryEntry on same slug: 1 wins, 1 loses cleanly with 409 code-taken', async () => {
  const store = memoryStore();
  const machineA = '1111222233334444';
  const machineB = '5555666677778888';
  const inputA = cleanDirectoryInput({ code: 'race-mu', name: 'Server A', connectUrl: 'https://a.example.com' }, machineA);
  const inputB = cleanDirectoryInput({ code: 'race-mu', name: 'Server B', connectUrl: 'https://b.example.com' }, machineB);
  assert.ok(inputA && inputB);

  const [resA, resB] = await Promise.all([
    upsertDirectoryEntry(store, machineA, inputA),
    upsertDirectoryEntry(store, machineB, inputB),
  ]);

  const wins = [resA, resB].filter((r) => r.ok);
  const conflicts = [resA, resB].filter((r) => !r.ok);
  assert.equal(wins.length, 1);
  assert.equal(conflicts.length, 1);
  if (!conflicts[0].ok) {
    assert.equal(conflicts[0].status, 409);
    assert.equal(conflicts[0].error, 'code-taken');
  }
});

test('Concurrent countOnce and consumeRateLimit never lose increments under parallel callers', async () => {
  const store = memoryStore();
  const countResults = await Promise.all(Array.from({ length: 10 }, () => countOnce(store, 'limits/cas-count', 3)));
  assert.equal(countResults.filter(Boolean).length, 3);
  assert.equal(await store.get('limits/cas-count'), '3');

  const rlResults = await Promise.all(Array.from({ length: 10 }, () => consumeRateLimit(store, 'cas-rl', 4, 60_000)));
  assert.equal(rlResults.filter((r) => r.allowed).length, 4);
  assert.equal(rlResults.filter((r) => !r.allowed).length, 6);
});

test('mutate throws TransientError when CAS writes always conflict across MAX_TRIES', async () => {
  const base = memoryStore();
  const alwaysConflictStore = {
    ...base,
    async setJSON() {
      return { modified: false };
    },
  } as unknown as ReturnType<typeof memoryStore>;

  await assert.rejects(
    () => mutate(alwaysConflictStore, 'conflict-key', async () => ({ next: { v: 1 }, result: true })),
    (err: unknown) => err instanceof TransientError,
  );
});
