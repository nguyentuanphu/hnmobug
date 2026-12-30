import test from 'node:test';
import assert from 'node:assert/strict';

import {
  defaultCommunityLinksConfig,
  updateCommunityLinksConfig,
} from '../netlify/lib/community-links-guard.mts';
import {
  defaultCrossHostArenaPolicy,
  issueCharacterPassport,
  validateCharacterPassport,
} from '../netlify/lib/cross-host-arena-policy.mts';
import {
  createCrossHostLeaderboardStore,
  ingestCrossHostMatchResult,
  issueOriginDecidedTitleVoucher,
} from '../netlify/lib/cross-host-leaderboard.mts';
import {
  DEFAULT_OFF_CATALOG_FEATURE_IDS,
  DEFAULT_OFF_FEATURE_CATALOG,
  evaluateHostFeatures,
} from '../netlify/lib/features.mts';
import {
  RELAY_AUDIT_RETENTION_DAYS,
  RELAY_AUDIT_RETENTION_MS,
  createOutboundRelaySession,
  enqueueRelayCommand,
  pollOutboundRelayCommands,
  revokeRelaySession,
} from '../netlify/lib/remote-admin-relay-contract.mts';
import { requestSignedCatalogDownload } from '../netlify/lib/signed-catalog-guard.mts';

const HOST_ID = '0123456789abcdef';
const KEY_ID = 'fedcba9876543210';

test('HUB-110-W2-ROLLUP: Cross-Host Arena, Leaderboard, and Voucher fail closed while enabled=false (DEFAULT OFF)', () => {
  const policy = defaultCrossHostArenaPolicy();
  assert.equal(policy.enabled, false);
  assert.equal(policy.hubMasterGateState, 'off');
  assert.equal(policy.hostOptInEnabled, false);
  assert.equal(policy.adminPanelEnabled, false);
  assert.equal(policy.clientMenuVisible, false);

  const passportRes = issueCharacterPassport({
    state: policy,
    venueId: 'vps-au-1',
    snapshot: {
      originHostId: HOST_ID,
      characterName: 'Knight01',
      characterClass: 'BK',
      totalStatPoints: 1000,
      maxItemLevel: 13,
      maxExcellentOptions: 2,
    },
  });
  assert.equal(passportRes.ok, false);
  if (!passportRes.ok) assert.equal(passportRes.error, 'arena_disabled');

  const verifyRes = validateCharacterPassport({
    state: policy,
    passport: {
      passportId: 'p1',
      venueId: 'vps-au-1',
      originHostId: HOST_ID,
      characterName: 'Knight01',
      characterClass: 'BK',
      balanceMode: 'equalized',
      effectiveTotalStatPoints: 2000,
      effectiveMaxItemLevel: 13,
      effectiveMaxExcellentOptions: 2,
      oneWaySnapshot: true,
      allowOriginDbWriteBack: false,
      issuedAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
    },
  });
  assert.equal(verifyRes.ok, false);
  if (!verifyRes.ok) assert.equal(verifyRes.error, 'arena_disabled');

  const store = createCrossHostLeaderboardStore();
  const ingestRes = ingestCrossHostMatchResult({
    policy,
    store,
    result: {
      schemaVersion: 1,
      matchId: 'm1',
      nonce: 'n1',
      venueId: 'vps-au-1',
      venueType: 'dedicated_hub_linux_vps',
      rulesMode: 'equalized',
      matchFormat: '1v1',
      startedAtUtc: '2026-12-30T00:00:00.000Z',
      endedAtUtc: '2026-12-30T00:03:00.000Z',
      durationSeconds: 180,
      displayOnly: true,
      disclaimer: 'Display-only.',
      disputedFlag: false,
      participants: [{ displayName: 'Knight01', hostTag: 'H1', classCode: 'BK', outcome: 'win', score: 1 }],
      signatureDomain: 'HNMO-CROSS-HOST-VENUE-V1',
      venueKid: KEY_ID,
      venueSignature: 'sig',
    },
  });
  assert.equal(ingestRes.ok, false);
  if (!ingestRes.ok) assert.equal(ingestRes.error, 'arena_disabled');

  const voucherRes = issueOriginDecidedTitleVoucher({
    policy,
    store,
    matchId: 'm1',
    passportId: 'p1',
    recipientDisplayName: 'Knight01',
    recipientHostTag: 'H1',
    awardedTier: 'champion',
    suggestedTitleCode: 'CHAMP',
    hubKid: KEY_ID,
  });
  assert.equal(voucherRes.ok, false);
  if (!voucherRes.ok) assert.equal(voucherRes.error, 'arena_disabled');
});

test('HUB-110-W2-ROLLUP: Community Links reject HTTP and GitHub/GitLab URLs; Relay & Catalog enforce allowlists and 30d audit retention', () => {
  const def = defaultCommunityLinksConfig();
  assert.equal(def.discordEnabled, false);
  assert.equal(def.zaloEnabled, false);

  for (const url of [
    'http://discord.gg/hnmo',
    'https://github.com/nguyentuanphu/HNMO',
    'https://gitlab.com/nguyentuanphu/HNMO',
  ]) {
    const res = updateCommunityLinksConfig({
      actorRole: 'owner_superadmin',
      isOwnerTrustedDevice: true,
      next: { discordEnabled: true, discordUrl: url },
    });
    assert.equal(res.ok, false);
  }

  const t0 = new Date('2026-12-30T00:20:00.000Z');
  let session = createOutboundRelaySession(HOST_ID, 'owner@hnmo.au', undefined, t0);
  assert.ok(session);
  assert.equal(session.outboundHttpsOnly, true);
  assert.equal(session.auditRetentionDays, RELAY_AUDIT_RETENTION_DAYS);
  assert.equal(RELAY_AUDIT_RETENTION_DAYS, 30);

  const denied = enqueueRelayCommand({
    session,
    commandType: 'fs.dump',
    idempotencyKey: 'idem-denied',
    now: t0,
  });
  assert.equal(denied.ok, false);

  session = {
    ...session,
    audit: [
      {
        timestampMs: t0.getTime() - RELAY_AUDIT_RETENTION_MS - 5000,
        timestamp: new Date(t0.getTime() - RELAY_AUDIT_RETENTION_MS - 5000).toISOString(),
        sessionId: session.sessionId,
        hostId: HOST_ID,
        actor: 'owner@hnmo.au',
        action: 'session.created',
        reason: 'expired_audit',
      },
      ...session.audit,
    ],
  };
  session = revokeRelaySession(session, 'owner@hnmo.au', 'manual_revoke', new Date(t0.getTime() + 1000));
  assert.equal(session.audit.some((a) => a.reason === 'expired_audit'), false);
  assert.equal(session.consentRevision, 2);

  const pollRevoked = pollOutboundRelayCommands({ session, hostId: HOST_ID, now: new Date(t0.getTime() + 2000) });
  assert.equal(pollRevoked.ok, false);

  const catalogDenied = requestSignedCatalogDownload({
    entry: {
      id: 'hd-1',
      kind: 'hd-texture-pack',
      titleEn: 'HD Pack',
      titleVi: 'Goi HD',
      version: '1.1.0',
      minHnmoVersion: '1.1.0',
      requiredTier: 'Pro',
      sha256: 'a'.repeat(64),
      signatureVerified: false,
      signatureKeyId: null,
      r2Url: 'https://files.hnmo.au/catalog/hd.zip',
    },
    hostVersion: '1.1.0',
    hostTier: 'Pro',
    now: t0,
  });
  assert.equal(catalogDenied.ok, false);
});

test('HUB-110-W2-ROLLUP: Part A engagement feature IDs are registered in FEATURE_CATALOG and default OFF (fail-closed)', () => {
  const partAIds = [
    'engagement:daily-quests-pass',
    'engagement:off-store',
    'engagement:weekly-rankings',
  ] as const;

  for (const id of partAIds) {
    const meta = DEFAULT_OFF_FEATURE_CATALOG.find((f) => f.id === id);
    assert.ok(meta, `Missing ${id} in DEFAULT_OFF_FEATURE_CATALOG`);
    assert.equal(meta.defaultOff, true, `${id} must defaultOff: true`);
    assert.ok(DEFAULT_OFF_CATALOG_FEATURE_IDS.includes(id));
  }

  // Even when enforceFeatureGates is false, all 3 Part A features fail closed by default
  const defaultEval = evaluateHostFeatures(
    { enforceFeatureGates: false, globalDisable: [], hostOverrides: {} },
    HOST_ID,
    [],
  );
  for (const id of partAIds) {
    assert.equal(
      defaultEval.enabledFeatures.includes(id),
      false,
      `${id} must default false until explicitly enabled by Hub owner`,
    );
  }

  // Explicitly enabling via Hub owner hostOverrides turns only the enabled feature ON
  const enabledEval = evaluateHostFeatures(
    {
      enforceFeatureGates: false,
      globalDisable: [],
      hostOverrides: {
        [HOST_ID]: { enable: ['engagement:daily-quests-pass', 'engagement:weekly-rankings'] },
      },
    },
    HOST_ID,
    [],
  );
  assert.equal(enabledEval.enabledFeatures.includes('engagement:daily-quests-pass'), true);
  assert.equal(enabledEval.enabledFeatures.includes('engagement:weekly-rankings'), true);
  assert.equal(enabledEval.enabledFeatures.includes('engagement:off-store'), false);

  // Emergency globalDisable still blocks even if hostOverrides enables it
  const killedEval = evaluateHostFeatures(
    {
      enforceFeatureGates: false,
      globalDisable: ['engagement:daily-quests-pass'],
      hostOverrides: {
        [HOST_ID]: { enable: ['engagement:daily-quests-pass'] },
      },
    },
    HOST_ID,
    [],
  );
  assert.equal(killedEval.enabledFeatures.includes('engagement:daily-quests-pass'), false);
});
