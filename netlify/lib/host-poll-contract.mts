// i514-HOST-POLL signed host-poll command envelope, non-restart v1 allowlist, and feature-switch validator.
import { createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';

export const HOST_POLL_SIGN_DOMAIN = 'HNMO-I514-HOST-POLL-V1\n';
export const V1_ALLOWED_POLL_COMMANDS = new Set(['config-sync', 'feature-switch', 'notice', 'graceful-drain'] as const);
const CONSENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MACHINE_ID_RE = /^[0-9a-f]{16}$/;

export interface HostPollFeatureSwitches {
  remoteControlEnabled: boolean;
  publicTermsAccepted: boolean;
}

export interface HostPollCommand {
  id: string;
  kind: 'config-sync' | 'feature-switch' | 'notice' | 'graceful-drain';
  issuedAt: string;
}

export interface HostPollEnvelope {
  commands: HostPollCommand[];
  switches: HostPollFeatureSwitches;
  after: string;
}

export interface HostPollRequestContext {
  req: Request;
  body: Record<string, unknown>;
  isOwnerServer: boolean;
  hasSignedOwnerLink?: boolean;
  hasLocalConfirmation?: boolean;
  consentId?: unknown;
  switches: HostPollFeatureSwitches;
}

export type HostPollValidationResult =
  | { ok: true; machineId: string; after: string | null; switches: HostPollFeatureSwitches; authMode: 'owner-link' | 'external-consent' }
  | { ok: false; status: 400 | 401 | 403; error: string };

/** Validates the 3-outer-field poll request (`machineId`, `after`, `switches`) with header-only Bearer auth. */
export function validateHostPollRequest(ctx: HostPollRequestContext): HostPollValidationResult {
  const auth = ctx.req.headers.get('authorization') || '';
  if (!/^Bearer\s+\S{16,}$/.test(auth)) {
    return { ok: false, status: 401, error: 'bearer_header_required' };
  }
  if ('token' in ctx.body || 'authToken' in ctx.body || 'authorization' in ctx.body) {
    return { ok: false, status: 400, error: 'token_in_body_forbidden' };
  }

  const machineId = typeof ctx.body.machineId === 'string' ? ctx.body.machineId.trim().toLowerCase() : '';
  if (!MACHINE_ID_RE.test(machineId)) {
    return { ok: false, status: 400, error: 'invalid_machine_id' };
  }

  const after = typeof ctx.body.after === 'string' && ctx.body.after.length <= 128 ? ctx.body.after : null;
  const switches: HostPollFeatureSwitches = {
    remoteControlEnabled: Boolean(ctx.switches.remoteControlEnabled),
    publicTermsAccepted: Boolean(ctx.switches.publicTermsAccepted),
  };

  if (ctx.isOwnerServer) {
    if (ctx.hasSignedOwnerLink !== true || ctx.hasLocalConfirmation !== true) {
      return { ok: false, status: 403, error: 'owner_link_and_local_confirm_required' };
    }
    return { ok: true, machineId, after, switches, authMode: 'owner-link' };
  }

  const consentId = typeof ctx.consentId === 'string' ? ctx.consentId.trim() : '';
  if (!CONSENT_ID_RE.test(consentId) || !switches.publicTermsAccepted) {
    return { ok: false, status: 403, error: 'external_host_consent_required' };
  }
  return { ok: true, machineId, after, switches, authMode: 'external-consent' };
}

/** Filters & validates v1 poll commands (rejects `restart`, strips unknown fields). */
export function sanitizeV1PollCommands(
  rawCommands: unknown[],
): { ok: true; commands: HostPollCommand[] } | { ok: false; error: 'restart_disallowed_in_v1' | 'invalid_command' } {
  const out: HostPollCommand[] = [];
  for (const item of rawCommands) {
    if (!item || typeof item !== 'object') return { ok: false, error: 'invalid_command' };
    const c = item as Record<string, unknown>;
    if (c.kind === 'restart') return { ok: false, error: 'restart_disallowed_in_v1' };
    if (
      typeof c.id !== 'string' || !c.id.trim()
      || typeof c.kind !== 'string' || !V1_ALLOWED_POLL_COMMANDS.has(c.kind as HostPollCommand['kind'])
      || typeof c.issuedAt !== 'string' || !Number.isFinite(Date.parse(c.issuedAt))
    ) {
      return { ok: false, error: 'invalid_command' };
    }
    out.push({
      id: c.id.trim().slice(0, 64),
      kind: c.kind as HostPollCommand['kind'],
      issuedAt: c.issuedAt,
    });
  }
  return { ok: true, commands: out };
}

export function signHostPollEnvelope(envelope: HostPollEnvelope, privateKeyPem: string): string {
  const payload = Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
  const sig = edSign(null, Buffer.from(`${HOST_POLL_SIGN_DOMAIN}${payload}`, 'utf8'), createPrivateKey(privateKeyPem)).toString('base64url');
  return `${payload}.${sig}`;
}

export function verifyHostPollEnvelope(
  signedEnvelope: string,
  publicKeyPem: string,
): { ok: true; envelope: HostPollEnvelope } | { ok: false; error: 'bad_signature' | 'malformed' | 'restart_disallowed_in_v1' | 'invalid_command' } {
  if (typeof signedEnvelope !== 'string' || !signedEnvelope.includes('.')) return { ok: false, error: 'malformed' };
  const [payload, sigB64] = signedEnvelope.split('.');
  if (!payload || !sigB64) return { ok: false, error: 'malformed' };

  let valid = false;
  try {
    valid = edVerify(
      null,
      Buffer.from(`${HOST_POLL_SIGN_DOMAIN}${payload}`, 'utf8'),
      createPublicKey(publicKeyPem),
      Buffer.from(sigB64, 'base64url'),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, error: 'bad_signature' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, error: 'malformed' };
  }
  if (!parsed || typeof parsed !== 'object') return { ok: false, error: 'malformed' };
  const env = parsed as Record<string, unknown>;
  if (!Array.isArray(env.commands) || typeof env.after !== 'string' || !env.switches || typeof env.switches !== 'object') {
    return { ok: false, error: 'malformed' };
  }
  const checked = sanitizeV1PollCommands(env.commands);
  if (!checked.ok) return checked;
  const sw = env.switches as Record<string, unknown>;
  return {
    ok: true,
    envelope: {
      commands: checked.commands,
      switches: {
        remoteControlEnabled: Boolean(sw.remoteControlEnabled),
        publicTermsAccepted: Boolean(sw.publicTermsAccepted),
      },
      after: env.after,
    },
  };
}

export const hostPollContractGuard = {
  validateHostPollRequest,
  sanitizeV1PollCommands,
  signHostPollEnvelope,
  verifyHostPollEnvelope,
};
