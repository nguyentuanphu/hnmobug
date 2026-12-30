// Admin-only GET /api/console/host-picker for QA & Dev Bots and Canary Pre-Release host dropdowns.
import { listRegisteredHostPickerItems } from '../lib/host-picker.mts';
import { hub, json } from '../lib/hub.mts';
import { verifyOwnerConsoleSession } from '../lib/telemetry-incident.mts';

export const config = {
  path: '/api/console/host-picker',
};

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'GET') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET', ...NO_STORE_HEADERS });
  }

  const store = hub();
  const auth = await verifyOwnerConsoleSession(req, store);
  if (!auth.ok) return auth.response;

  const url = new URL(req.url);
  const hosts = await listRegisteredHostPickerItems(store, {
    q: url.searchParams.get('q') || undefined,
    onlineOnly: url.searchParams.get('onlineOnly') === '1',
    testOnly: url.searchParams.get('testOnly') === '1',
  });

  return json({ ok: true, count: hosts.length, hosts }, 200, NO_STORE_HEADERS);
};
