// RHA-AF-01 (i514): Outbound-only Remote Hub <-> Host Admin Panel API
// - POST /api/remote-admin/command (authenticated host owner in My Servers)
// - GET  /api/remote-admin/poll    (Host HNMO Server with signed host Bearer token)
// - POST /api/remote-admin/ack     (Host HNMO Server with signed host Bearer token)
// - GET  /api/remote-admin/audit   (authenticated host owner 30-day audit query)
import { hub, json } from '../lib/hub.mts';
import {
  ackRemoteAdminCommand,
  enqueueRemoteAdminCommand,
  issueHostBearerToken,
  pollRemoteAdminCommands,
  readRemoteAdminAudit,
  RHA_ALLOWED_ACTIONS,
  type RhaAction,
  validateRhaParams,
  verifyHostBearerToken,
  verifyHostOwnerAccount,
} from '../lib/remote-admin.mts';

export const config = {
  path: [
    '/api/remote-admin/token',
    '/api/remote-admin/command',
    '/api/remote-admin/poll',
    '/api/remote-admin/ack',
    '/api/remote-admin/audit',
  ],
};

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export default async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '');
  const store = hub();

  if (path === '/api/remote-admin/token') {
    if (req.method !== 'POST') {
      return json({ error: 'method-not-allowed' }, 405, { Allow: 'POST', ...NO_STORE_HEADERS });
    }
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ error: 'invalid_json_body' }, 400, NO_STORE_HEADERS);
    }
    const issued = await issueHostBearerToken(req, store, body);
    if (!issued.ok) return issued.response;
    return json(issued, 200, NO_STORE_HEADERS);
  }

  if (path === '/api/remote-admin/command') {
    if (req.method !== 'POST') {
      return json({ error: 'method-not-allowed' }, 405, { Allow: 'POST', ...NO_STORE_HEADERS });
    }
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ error: 'invalid_json_body' }, 400, NO_STORE_HEADERS);
    }

    const owner = await verifyHostOwnerAccount(req, store, String(body.hostId ?? ''));
    if (!owner.ok) return owner.response;

    const action = typeof body.action === 'string' ? body.action.trim() : '';
    if (!(RHA_ALLOWED_ACTIONS as readonly string[]).includes(action)) {
      return json({ error: 'invalid_action' }, 400, NO_STORE_HEADERS);
    }

    const validatedParams = validateRhaParams(action as RhaAction, body.params);
    if (!validatedParams.ok) {
      return json({ error: validatedParams.error }, validatedParams.status, NO_STORE_HEADERS);
    }

    const queued = await enqueueRemoteAdminCommand(store, {
      hostId: owner.hostId,
      accountId: owner.accountId,
      action: action as RhaAction,
      params: validatedParams.params,
      ttlSeconds: body.ttlSeconds === undefined ? undefined : Number(body.ttlSeconds),
    });
    if (!queued.ok) {
      return json({ error: queued.error }, queued.status, NO_STORE_HEADERS);
    }
    return json({ ok: true, command: queued.envelope }, 202, NO_STORE_HEADERS);
  }

  if (path === '/api/remote-admin/poll') {
    if (req.method !== 'GET') {
      return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET', ...NO_STORE_HEADERS });
    }
    const hostAuth = await verifyHostBearerToken(req, store);
    if (!hostAuth.ok) return hostAuth.response;

    const commands = await pollRemoteAdminCommands(store, hostAuth.hostId);
    return json({ ok: true, hostId: hostAuth.hostId, commands }, 200, NO_STORE_HEADERS);
  }

  if (path === '/api/remote-admin/ack') {
    if (req.method !== 'POST') {
      return json({ error: 'method-not-allowed' }, 405, { Allow: 'POST', ...NO_STORE_HEADERS });
    }
    const hostAuth = await verifyHostBearerToken(req, store);
    if (!hostAuth.ok) return hostAuth.response;

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ error: 'invalid_json_body' }, 400, NO_STORE_HEADERS);
    }

    const commandId = typeof body.commandId === 'string' ? body.commandId.trim() : '';
    const nonce = typeof body.nonce === 'string' ? body.nonce.trim() : '';
    const status = body.status === 'succeeded' || body.status === 'failed' ? body.status : null;
    if (!commandId || !nonce || !status) {
      return json({ error: 'invalid_ack_payload' }, 400, NO_STORE_HEADERS);
    }

    const acked = await ackRemoteAdminCommand(store, {
      hostId: hostAuth.hostId,
      commandId,
      nonce,
      status,
      result:
        body.result && typeof body.result === 'object' && !Array.isArray(body.result)
          ? (body.result as Record<string, string | number | boolean | null>)
          : undefined,
      error: typeof body.error === 'string' ? body.error.slice(0, 200) : null,
    });
    if (!acked.ok) {
      return json({ error: acked.error }, acked.status, NO_STORE_HEADERS);
    }
    return json({ ok: true, entry: acked.entry }, 200, NO_STORE_HEADERS);
  }

  if (path === '/api/remote-admin/audit') {
    if (req.method !== 'GET') {
      return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET', ...NO_STORE_HEADERS });
    }
    const owner = await verifyHostOwnerAccount(req, store, url.searchParams.get('hostId') || '');
    if (!owner.ok) return owner.response;

    const entries = await readRemoteAdminAudit(store, owner.hostId);
    return json({ ok: true, hostId: owner.hostId, count: entries.length, entries }, 200, NO_STORE_HEADERS);
  }

  return json({ error: 'not_found' }, 404, NO_STORE_HEADERS);
};
