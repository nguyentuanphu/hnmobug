// Testers for a new release (i366, owner, 23 Dec 2026). The release job marks a new release as a test: it is stored here
// (config/test-release), apart from the public record (config/latest), and offered only to the linked hosts the owner
// picked (config/testers). Everyone else and the download page stay on the public release until the owner presses
// "Release to everyone" in the console (lib/publish-release.mts), also when no tester is picked; there is no timer.
// "Withdraw" stops the offer; a withdrawn version is not taken again, so what was tested can't be swapped for other files.
// Every press is in the log (audit/test-releases). Nothing about players is stored.
import { HOST_LINK_PREFIX, readHostLinkStatus, verifyHostLinkReceiptProof, type HostLinkRecord } from './host-links.mts';
import type { Store } from './hub.mts';
import { compareTags, TAG } from './latest-state.mts';
import { mutate } from './ledger.mts';
import type { Verification } from './release-check.mts';
import { releaseStorage, type LatestRelease } from './updates.mts';

export const TEST_RELEASE_KEY = 'config/test-release';
export const TESTERS_KEY = 'config/testers';
export const TESTER_CHECK_PREFIX = 'tester-checks/';
export const TEST_RELEASE_LOG_KEY = 'audit/test-releases';
const MAX_LOG = 100;

/** The newest release the job marked as a test. It stays stored after its release or withdrawal (see testReleaseWaits). */
export interface TestRelease {
  tag: string;
  stored: string;
  withdrawn?: string;
  manifestSha256: string;
  targetManifestSha256?: Record<string, string>;
  hasMacos: boolean;
  macosManifestSha256?: string;
  macosCommitSha?: string;
}

/** machine id -> the account that owned it when the owner picked it; another owner later is not a tester. */
type Testers = Record<string, { accountId: string; since: string }>;

interface TesterCheck { version: string; checkedAt: string }

export interface TestReleaseLogEntry {
  timestamp: string;
  /** The trusted browser that pressed, or 'release-job'. */
  by: string;
  action: 'stored' | 'released' | 'withdrawn' | 'tester-on' | 'tester-off';
  tag?: string;
  machine?: string;
}

type VerifiedOk = Extract<Verification, { ok: true }>;

export const readTestRelease = async (store: Store): Promise<TestRelease | null> => {
  const raw = (await store.get(TEST_RELEASE_KEY, { type: 'json' })) as TestRelease | null;
  return raw && typeof raw.tag === 'string' && TAG.test(raw.tag) && typeof raw.manifestSha256 === 'string' ? raw : null;
};

const readTesters = async (store: Store): Promise<Testers> => ((await store.get(TESTERS_KEY, { type: 'json' })) as Testers | null) ?? {};

/**
 * True while a test release is offered to testers: not withdrawn, and newer than every version ever offered to everyone
 * (so going back from a released version doesn't make it a test again).
 */
export const testReleaseWaits = (test: TestRelease | null, latest: LatestRelease | null): test is TestRelease =>
  Boolean(test && !test.withdrawn && (!latest?.highWaterTag || compareTags(test.tag, latest.highWaterTag) > 0));

/** True when the checked files are the ones that were tested; macOS files may have been added since. */
export const isTestedBuild = (test: TestRelease, checked: VerifiedOk): boolean =>
  checked.manifestSha256 === test.manifestSha256
  && Object.entries(test.targetManifestSha256 ?? {}).every(([target, sha]) => checked.targetManifestSha256?.[target] === sha)
  && (!test.hasMacos || (checked.hasMacos && checked.macosManifestSha256 === test.macosManifestSha256));

const log = (store: Store, entry: TestReleaseLogEntry): Promise<void> =>
  mutate<TestReleaseLogEntry[], void>(store, TEST_RELEASE_LOG_KEY, async (stored) =>
    ({ next: [entry, ...(Array.isArray(stored) ? stored : [])].slice(0, MAX_LOG), result: undefined }));

export const logRelease = (store: Store, tag: string, by: string, now: Date): Promise<void> =>
  log(store, { timestamp: now.toISOString(), by, action: 'released', tag });

export type StageOutcome = 'stored' | 'same' | 'superseded' | 'withdrawn' | 'manifest-mismatch';

/** Why the job may not store `tag` as a test, before its files are looked at; null: go on. */
export const stageProblem = (test: TestRelease | null, tag: string): 'superseded' | 'withdrawn' | null =>
  !test || compareTags(tag, test.tag) > 0 ? null : tag !== test.tag ? 'superseded' : test.withdrawn ? 'withdrawn' : null;

/** Stores a checked release as the test release. The same version again only adds macOS files that came later. */
export async function stageTestRelease(store: Store, tag: string, checked: VerifiedOk, commitSha: string, now: Date): Promise<StageOutcome> {
  const outcome = await mutate<TestRelease, StageOutcome>(store, TEST_RELEASE_KEY, async (test) => {
    const problem = stageProblem(test, tag);
    if (problem) return { keep: problem };
    const same = test?.tag === tag ? test : null;
    if (same && !isTestedBuild(same, checked)) return { keep: 'manifest-mismatch' };
    if (same && (same.hasMacos || !checked.hasMacos)) return { keep: 'same' };
    return {
      next: {
        tag,
        stored: same?.stored ?? now.toISOString(),
        manifestSha256: checked.manifestSha256,
        ...(checked.targetManifestSha256 ? { targetManifestSha256: checked.targetManifestSha256 } : {}),
        hasMacos: checked.hasMacos,
        ...(checked.macosManifestSha256 ? { macosManifestSha256: checked.macosManifestSha256 } : {}),
        ...(checked.hasMacos && commitSha ? { macosCommitSha: commitSha } : {}),
      },
      result: 'stored',
    };
  });
  if (outcome === 'stored') await log(store, { timestamp: now.toISOString(), by: 'release-job', action: 'stored', tag });
  return outcome;
}

/** Stops the offer of `tag`; false when it isn't the test release that waits. */
export async function withdrawTestRelease(store: Store, tag: string, latest: LatestRelease | null, by: string, now = new Date()): Promise<boolean> {
  const done = await mutate<TestRelease, boolean>(store, TEST_RELEASE_KEY, async (test) =>
    testReleaseWaits(test, latest) && test.tag === tag
      ? { next: { ...test, withdrawn: now.toISOString() }, result: true }
      : { keep: false });
  if (done) await log(store, { timestamp: now.toISOString(), by, action: 'withdrawn', tag });
  return done;
}

/** Makes a linked host a tester, or ends it. Only a host with an active link can become one. */
export async function setTester(store: Store, machine: string, on: boolean, by: string, now = new Date()): Promise<'ok' | 'not-linked'> {
  const link = on ? await readHostLinkStatus(store, machine) : null;
  if (link && (!link.active || !link.accountId)) return 'not-linked';
  const changed = await mutate<Testers, boolean>(store, TESTERS_KEY, async (testers) => {
    const { [machine]: before, ...others } = testers ?? {};
    if (!link) return before ? { next: others, result: true } : { keep: false };
    if (before?.accountId === link.accountId) return { keep: false };
    return { next: { ...others, [machine]: { accountId: link.accountId!, since: now.toISOString() } }, result: true };
  });
  if (!on) await store.delete(`${TESTER_CHECK_PREFIX}${machine}`);
  if (changed) await log(store, { timestamp: now.toISOString(), by, action: on ? 'tester-on' : 'tester-off', machine });
  return 'ok';
}

/** A deleted computer: no tester any more, and nothing about it stays in the log. */
export async function forgetTester(store: Store, machine: string): Promise<void> {
  await mutate<Testers, void>(store, TESTERS_KEY, async (testers) => {
    if (!testers?.[machine]) return { keep: undefined };
    const { [machine]: _gone, ...others } = testers;
    return { next: others, result: undefined };
  });
  await mutate<TestReleaseLogEntry[], void>(store, TEST_RELEASE_LOG_KEY, async (stored) =>
    Array.isArray(stored) && stored.some((entry) => entry.machine === machine)
      ? { next: stored.filter((entry) => entry.machine !== machine), result: undefined }
      : { keep: undefined });
  await store.delete(`${TESTER_CHECK_PREFIX}${machine}`);
}

/**
 * The test release for this computer, or null. It must be a tester, and its HNMO must prove the link with the receipt it
 * got when it was linked (signed by the hub for this computer) while that link is still active with the same account.
 * Servers that send no receipt (every HNMO before 1.0.9) cost no extra store read.
 */
export async function testReleaseFor(
  store: Store,
  machine: string,
  receipt: unknown,
  version: unknown,
  latest: LatestRelease | null,
  now: Date,
): Promise<TestRelease | null> {
  if (!receipt) return null;
  const tester = (await readTesters(store))[machine];
  if (!tester) return null;
  const proof = await verifyHostLinkReceiptProof(store, machine, receipt, now);
  if (!proof.valid || proof.claims.accountId !== tester.accountId) return null;
  const link = await readHostLinkStatus(store, machine);
  if (!link.active || link.accountId !== tester.accountId) return null;
  if (typeof version === 'string' && TAG.test(version) && version.length <= 40) {
    await store.setJSON(`${TESTER_CHECK_PREFIX}${machine}`, { version, checkedAt: now.toISOString() } satisfies TesterCheck);
  }
  const test = await readTestRelease(store);
  return testReleaseWaits(test, latest) ? test : null;
}

/** Where a test release's own desktop client is: a tester's website offers it instead of the public one. */
export const testClientLinks = (tag: string): { url: string; manifestUrl: string; signatureUrl: string } | null => {
  const base = releaseStorage()?.replace(/\/+$/, '');
  if (!base) return null;
  const at = (name: string) => `${base}/releases/${encodeURIComponent(tag)}/${name}`;
  return {
    url: at('HNMO-client.zip'),
    manifestUrl: at('HNMO-client.manifest.json'),
    signatureUrl: at('HNMO-client.manifest.json.sig'),
  };
};

export interface TestReleaseView {
  release: { tag: string; stored: string; withdrawn: string | null; hasMacos: boolean; waiting: boolean } | null;
  testers: { machine: string; since: string; linked: boolean; version: string; checkedAt: string }[];
  /** How many testers run the test release. */
  onTest: number;
  log: TestReleaseLogEntry[];
}

/** What the console shows about the test release. */
export async function testReleaseView(store: Store, latest: LatestRelease | null): Promise<TestReleaseView> {
  const [test, testers, entries] = await Promise.all([
    readTestRelease(store),
    readTesters(store),
    store.get(TEST_RELEASE_LOG_KEY, { type: 'json' }) as Promise<TestReleaseLogEntry[] | null>,
  ]);
  const list = await Promise.all(Object.entries(testers).map(async ([machine, tester]) => {
    const [link, checked] = await Promise.all([
      store.get(`${HOST_LINK_PREFIX}${machine}`, { type: 'json' }) as Promise<HostLinkRecord | null>,
      store.get(`${TESTER_CHECK_PREFIX}${machine}`, { type: 'json' }) as Promise<TesterCheck | null>,
    ]);
    return {
      machine,
      since: tester.since,
      linked: Boolean(link?.active && !link.disabled && !link.deleted && link.accountId === tester.accountId),
      version: checked?.version ?? '',
      checkedAt: checked?.checkedAt ?? '',
    };
  }));
  return {
    release: test
      ? { tag: test.tag, stored: test.stored, withdrawn: test.withdrawn ?? null, hasMacos: test.hasMacos, waiting: testReleaseWaits(test, latest) }
      : null,
    testers: list,
    onTest: test ? list.filter((tester) => tester.version === test.tag).length : 0,
    log: Array.isArray(entries) ? entries.slice(0, 30) : [],
  };
}
