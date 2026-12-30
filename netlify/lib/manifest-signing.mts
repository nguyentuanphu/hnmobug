// Pure-Node Ed25519 signed manifest & pack signer/verifier for Hub "The Brain" v2.
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';

export const MANIFEST_SIGN_DOMAIN = 'HNMO-BRAIN-MANIFEST-V2\n';

export type SignedArtifactKind = 'preset-pack' | 'hd-visual-pack' | 'config-manifest';

export interface SignedPackManifest {
  version: 2;
  kind: SignedArtifactKind;
  packId: string;
  contentSha256: string;
  issuedAt: string;
  expiresAt: string;
  kid: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface SignedManifestEnvelope {
  manifest: SignedPackManifest;
  signature: string;
}

export type ManifestVerifyResult =
  | { ok: true; manifest: SignedPackManifest }
  | { ok: false; reason: 'malformed' | 'unknown_kid' | 'bad_signature' | 'expired' | 'invalid_manifest' };

const VALID_KINDS = new Set<SignedArtifactKind>(['preset-pack', 'hd-visual-pack', 'config-manifest']);
const SHA256_RE = /^[0-9a-f]{64}$/;
const KID_RE = /^[A-Za-z0-9._-]{3,64}$/;
const PACK_ID_RE = /^[A-Za-z0-9._:-]{2,64}$/;

function canonicalManifestBytes(manifest: SignedPackManifest): Buffer {
  const ordered = {
    version: manifest.version,
    kind: manifest.kind,
    packId: manifest.packId,
    contentSha256: manifest.contentSha256,
    issuedAt: manifest.issuedAt,
    expiresAt: manifest.expiresAt,
    kid: manifest.kid,
    ...(manifest.metadata ? { metadata: Object.fromEntries(Object.entries(manifest.metadata).sort(([a], [b]) => a.localeCompare(b))) } : {}),
  };
  return Buffer.concat([
    Buffer.from(MANIFEST_SIGN_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(ordered), 'utf8'),
  ]);
}

function isValidManifestShape(raw: unknown): raw is SignedPackManifest {
  if (!raw || typeof raw !== 'object') return false;
  const m = raw as Partial<SignedPackManifest>;
  if (m.version !== 2) return false;
  if (typeof m.kind !== 'string' || !VALID_KINDS.has(m.kind as SignedArtifactKind)) return false;
  if (typeof m.packId !== 'string' || !PACK_ID_RE.test(m.packId)) return false;
  if (typeof m.contentSha256 !== 'string' || !SHA256_RE.test(m.contentSha256)) return false;
  if (typeof m.kid !== 'string' || !KID_RE.test(m.kid)) return false;
  const iat = typeof m.issuedAt === 'string' ? Date.parse(m.issuedAt) : NaN;
  const exp = typeof m.expiresAt === 'string' ? Date.parse(m.expiresAt) : NaN;
  if (!Number.isFinite(iat) || !Number.isFinite(exp) || exp <= iat) return false;
  if (m.metadata !== undefined) {
    if (!m.metadata || typeof m.metadata !== 'object' || Array.isArray(m.metadata)) return false;
    for (const val of Object.values(m.metadata)) {
      if (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') return false;
    }
  }
  return true;
}

export function sha256Hex(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

export function signPackManifest(manifest: SignedPackManifest, privateKeyPem: string): SignedManifestEnvelope {
  if (!isValidManifestShape(manifest)) throw new Error('invalid_manifest');
  const bytes = canonicalManifestBytes(manifest);
  const sig = edSign(null, bytes, createPrivateKey(privateKeyPem)).toString('base64url');
  return { manifest, signature: sig };
}

export function verifyPackManifest(
  envelope: unknown,
  publicKeysByKid: Readonly<Record<string, string>>,
  options: { nowMs?: number } = {},
): ManifestVerifyResult {
  if (!envelope || typeof envelope !== 'object') return { ok: false, reason: 'malformed' };
  const env = envelope as Partial<SignedManifestEnvelope>;
  if (!env.manifest || typeof env.signature !== 'string' || !env.signature) {
    return { ok: false, reason: 'malformed' };
  }
  if (!isValidManifestShape(env.manifest)) return { ok: false, reason: 'invalid_manifest' };

  const pubPem = publicKeysByKid[env.manifest.kid];
  if (!pubPem) return { ok: false, reason: 'unknown_kid' };

  let valid = false;
  try {
    valid = edVerify(
      null,
      canonicalManifestBytes(env.manifest),
      createPublicKey(pubPem),
      Buffer.from(env.signature, 'base64url'),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'bad_signature' };

  const nowMs = options.nowMs ?? Date.now();
  if (Date.parse(env.manifest.expiresAt) <= nowMs) {
    return { ok: false, reason: 'expired' };
  }

  return { ok: true, manifest: env.manifest };
}
