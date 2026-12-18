// Unit tests for GitHub Actions OIDC strict algorithm, JWK, job_workflow_ref, dktx tag/owner policy, and publish digest binding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import {
  clearGithubJwksCacheForTests,
  GITHUB_OIDC_ISSUER,
  GITHUB_OIDC_TARGETS,
  useGithubJwksFetcherForTests,
  verifyGithubOidcToken,
  type GithubJwk,
  type GithubOidcTarget,
} from '../netlify/lib/github-oidc.mts';
import { BASE, ctx, latest, setup, sha } from './release-fixtures.mts';
import publishFn from '../netlify/functions/publish-release.mts';
import { memoryStore } from './memory-store.mts';

const NOW = new Date('2026-12-18T03:00:00Z');
const NOW_SEC = Math.floor(NOW.getTime() / 1000);

const b64u = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');

function makeClaims(
  target: GithubOidcTarget,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const spec = GITHUB_OIDC_TARGETS[target];
  const ref = (overrides.ref as string | undefined) ?? 'refs/heads/main';
  return {
    iss: GITHUB_OIDC_ISSUER,
    aud: 'https://hnmo.au',
    sub: `repo:${spec.repository}:environment:${spec.environment}`,
    jti: `jti-${Math.random().toString(36).slice(2)}-${Date.now()}`,
    iat: NOW_SEC - 10,
    exp: NOW_SEC + 300,
    repository: spec.repository,
    repository_id: spec.repositoryId,
    repository_owner: spec.repositoryOwner,
    repository_owner_id: spec.repositoryOwnerId,
    event_name: 'push',
    ref,
    environment: spec.environment,
    workflow_ref: `${spec.repository}/${spec.workflowFile}@${ref}`,
    job_workflow_ref: `${spec.repository}/${spec.workflowFile}@${ref}`,
    ...overrides,
  };
}

function signRsaJwt(
  claims: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  kid: string,
  alg = 'RS256',
): string {
  const header = b64u({ alg, typ: 'JWT', kid });
  const payload = b64u(claims);
  const signingInput = Buffer.from(`${header}.${payload}`, 'ascii');
  const digest = alg === 'RS384' ? 'RSA-SHA384' : alg === 'RS512' ? 'RSA-SHA512' : 'RSA-SHA256';
  const sig = cryptoSign(digest, signingInput, privateKey).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

test('verifyGithubOidcToken enforces RS256-only alg, RSA/RS256 JWK, required job_workflow_ref, and dktx tag/owner rules', async (t) => {
  const store = memoryStore();
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaJwk = rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
  const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ecJwk = ec.publicKey.export({ format: 'jwk' }) as Record<string, unknown>;

  let jwksKeys: GithubJwk[] = [
    { ...rsaJwk, kty: 'RSA', kid: 'kid-rsa-rs256', alg: 'RS256', use: 'sig' },
    { ...rsaJwk, kty: 'RSA', kid: 'kid-rsa-noalg', use: 'sig' },
    { ...rsaJwk, kty: 'RSA', kid: 'kid-rsa-wrongalg', alg: 'RS384', use: 'sig' },
    { ...rsaJwk, kty: 'RSA', kid: 'kid-rsa-es256alg', alg: 'ES256', use: 'sig' },
    { ...ecJwk, kty: 'EC', kid: 'kid-ec', alg: 'ES256', use: 'sig' },
    { kty: 'oct', k: b64u('shared-secret-value'), kid: 'kid-oct', alg: 'HS256', use: 'sig' },
  ];

  useGithubJwksFetcherForTests((async () => Response.json({ keys: jwksKeys })) as typeof fetch);
  t.after(() => {
    useGithubJwksFetcherForTests(null);
    clearGithubJwksCacheForTests();
  });

  // 1. Rejects alg: 'none', HS256, ES256, RS384, RS512 (strictly RS256 ONLY).
  const noneHeader = b64u({ alg: 'none', typ: 'JWT', kid: 'kid-rsa-rs256' });
  const nonePayload = b64u(makeClaims('hnmo'));
  const noneJwt = `${noneHeader}.${nonePayload}.sig`;
  assert.deepEqual(
    await verifyGithubOidcToken(noneJwt, store, 'hnmo', 'test', { now: NOW }),
    { ok: false, reason: 'bad-alg' },
  );

  const hsHeader = b64u({ alg: 'HS256', typ: 'JWT', kid: 'kid-oct' });
  const hsPayload = b64u(makeClaims('hnmo'));
  const hsSig = createHmac('sha256', 'secret').update(`${hsHeader}.${hsPayload}`).digest('base64url');
  assert.deepEqual(
    await verifyGithubOidcToken(`${hsHeader}.${hsPayload}.${hsSig}`, store, 'hnmo', 'test', { now: NOW }),
    { ok: false, reason: 'bad-alg' },
  );

  const esHeader = b64u({ alg: 'ES256', typ: 'JWT', kid: 'kid-ec' });
  const esPayload = b64u(makeClaims('hnmo'));
  const esSig = cryptoSign('sha256', Buffer.from(`${esHeader}.${esPayload}`), {
    key: ec.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  assert.deepEqual(
    await verifyGithubOidcToken(`${esHeader}.${esPayload}.${esSig}`, store, 'hnmo', 'test', { now: NOW }),
    { ok: false, reason: 'bad-alg' },
  );

  for (const disallowedRsaAlg of ['RS384', 'RS512'] as const) {
    assert.deepEqual(
      await verifyGithubOidcToken(
        signRsaJwt(makeClaims('hnmo'), rsa.privateKey, 'kid-rsa-rs256', disallowedRsaAlg),
        store,
        'hnmo',
        'test',
        { now: NOW },
      ),
      { ok: false, reason: 'bad-alg' },
    );
  }

  // 2. Rejects JWK with non-RSA kty or wrong JWK alg; accepts RSA with RS256 or omitted JWK alg.
  for (const badKid of ['kid-ec', 'kid-oct', 'kid-rsa-wrongalg', 'kid-rsa-es256alg']) {
    clearGithubJwksCacheForTests();
    const res = await verifyGithubOidcToken(
      signRsaJwt(makeClaims('hnmo'), rsa.privateKey, badKid, 'RS256'),
      store,
      'hnmo',
      'test',
      { now: NOW },
    );
    assert.deepEqual(res, { ok: false, reason: 'unknown-kid' }, `JWK ${badKid} must be rejected`);
  }

  for (const okKid of ['kid-rsa-rs256', 'kid-rsa-noalg']) {
    clearGithubJwksCacheForTests();
    const res = await verifyGithubOidcToken(
      signRsaJwt(makeClaims('hnmo'), rsa.privateKey, okKid, 'RS256'),
      store,
      'hnmo',
      'test',
      { now: NOW },
    );
    assert.equal(res.ok, true, `RSA JWK ${okKid} should verify with RS256`);
  }

  // 3. Missing or mismatched job_workflow_ref is strictly rejected.
  const noJobRefClaims = makeClaims('hnmo');
  delete noJobRefClaims.job_workflow_ref;
  assert.deepEqual(
    await verifyGithubOidcToken(
      signRsaJwt(noJobRefClaims, rsa.privateKey, 'kid-rsa-rs256', 'RS256'),
      store,
      'hnmo',
      'test',
      { now: NOW },
    ),
    { ok: false, reason: 'policy-mismatch' },
  );

  // 4. Successful dktx tag push (refs/tags/v*).
  const dktxTagRes = await verifyGithubOidcToken(
    signRsaJwt(
      makeClaims('dktx', { event_name: 'push', ref: 'refs/tags/v1.2.3' }),
      rsa.privateKey,
      'kid-rsa-rs256',
      'RS256',
    ),
    store,
    'dktx',
    'hvr-publish',
    { now: NOW },
  );
  assert.equal(dktxTagRes.ok, true);

  // 5. dktx token with wrong repository_owner_id rejected even if repository_owner string matches.
  const wrongOwnerIdRes = await verifyGithubOidcToken(
    signRsaJwt(
      makeClaims('dktx', { event_name: 'push', ref: 'refs/tags/v1.2.3', repository_owner_id: '99999999' }),
      rsa.privateKey,
      'kid-rsa-rs256',
      'RS256',
    ),
    store,
    'dktx',
    'hvr-publish',
    { now: NOW },
  );
  assert.deepEqual(wrongOwnerIdRes, { ok: false, reason: 'policy-mismatch' });
});

test('HNMO OIDC publish-release preserves #66 digest/commitSha echo and 409 mismatch gating', async (t) => {
  const s = setup(t);
  const relKey = await s.seedReleaseKey();
  s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
  const macSha = createHash('sha256')
    .update(s.objects.get(`${BASE}/releases/1.0.8/manifest-macos.json`)!.body!)
    .digest('hex');
  const manSha = createHash('sha256')
    .update(s.objects.get(`${BASE}/releases/1.0.8/manifest.json`)!.body!)
    .digest('hex');
  const commit1 = 'a'.repeat(40);
  const commit2 = 'b'.repeat(40);

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaJwk = rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
  const origFetch = globalThis.fetch;
  useGithubJwksFetcherForTests((async () =>
    Response.json({ keys: [{ ...rsaJwk, kty: 'RSA', kid: 'hnmo-k1', alg: 'RS256', use: 'sig' }] })) as typeof fetch);
  t.after(() => {
    useGithubJwksFetcherForTests(null);
    clearGithubJwksCacheForTests();
    globalThis.fetch = origFetch;
  });

  const makeAuthHeader = (jti: string) =>
    `Bearer ${signRsaJwt(makeClaims('hnmo', { jti, iat: Math.floor(Date.now() / 1000) - 5, exp: Math.floor(Date.now() / 1000) + 300 }), rsa.privateKey, 'hnmo-k1', 'RS256')}`;

  const res1 = await publishFn(new Request('https://hnmo.au/api/publish-release', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: makeAuthHeader('jti-pub-108-a') },
    body: JSON.stringify({ tag: '1.0.8', macosManifestSha256: macSha, commitSha: commit1 }),
  }), ctx);
  assert.equal(res1.status, 200);
  assert.deepEqual(await res1.json(), {
    ok: true,
    tag: '1.0.8',
    changed: true,
    manifestSha256: manSha,
    macosManifestSha256: macSha,
    commitSha: commit1,
  });
  assert.equal((await latest(s))?.macosCommitSha, commit1);

  const resConflict = await publishFn(new Request('https://hnmo.au/api/publish-release', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: makeAuthHeader('jti-pub-108-b') },
    body: JSON.stringify({ tag: '1.0.8', macosManifestSha256: macSha, commitSha: commit2 }),
  }), ctx);
  assert.equal(resConflict.status, 409);
  assert.deepEqual(await resConflict.json(), { error: 'not-uploaded', reason: 'manifest-mismatch' });
});
