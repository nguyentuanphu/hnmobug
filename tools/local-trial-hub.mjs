// Local trial Hub server for testing Arena + Season 9 without touching the live Hub.
// Runs in-memory using hub-next's real functions with a made-up host holding all 4 seasons.
// Usage:
//   node tools/local-trial-hub.mjs [--port 18100] [--machine <16hex>] [--self-test]
import http from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { memoryStore } from '../tests/memory-store.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import hubLinkKeyFn from '../netlify/functions/hub-link-key.mts';
import hostPolicyFn from '../netlify/functions/host-policy.mts';
import hostMarkFn from '../netlify/functions/host-mark.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import reportFn from '../netlify/functions/report.mts';
import bugsFn from '../netlify/functions/bugs.mts';
import setupFn from '../netlify/functions/setup.mts';
import latestFn from '../netlify/functions/latest.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import statisticsFn from '../netlify/functions/statistics.mts';
import testBotsFn from '../netlify/functions/test-bots.mts';

process.env.SESSION_SECRET ??= 'local-trial-hub-session-secret-0000000000';
process.env.LICENCE_KEY_SECRET ??= 'local-trial-hub-licence-secret-0000000000';
process.env.HUB_KEY ??= 'local-trial-hub-key-00000000000000000000';
process.env.UPDATE_TOKEN_SECRET ??= 'local-trial-hub-update-secret-00000000000';
process.env.HUB_SALT ??= 'local-trial-hub-salt-00000000000000000000';

const ALL_SEASONS = ['s6', 's9', 'arena', 'classic'];

function parseArgs(argv) {
  let port = 18100;
  let machine = '1122334455667788';
  let selfTest = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' && argv[i + 1]) port = Number(argv[++i]);
    else if (a === '--machine' && argv[i + 1]) machine = String(argv[++i]).toLowerCase();
    else if (a === '--self-test') selfTest = true;
  }
  return { port, machine, selfTest };
}

async function seedAllSeasonsHost(store, key, machine) {
  const licenceId = `L-2026-12-28-trial-${machine.slice(0, 6)}`;
  const file = signLicence(
    {
      licensee: 'Trial Host (All Seasons)',
      maxPlayers: 100,
      expires: '2028-12-31',
      machine,
      issued: '2026-12-28T00:00:00Z',
      id: licenceId,
      folders: 4,
      seasons: ALL_SEASONS,
    },
    privatePem(key),
  );
  await store.setJSON(`licences/${licenceId}`, {
    id: licenceId,
    licensee: 'Trial Host (All Seasons)',
    maxPlayers: 100,
    expires: '2028-12-31',
    machine,
    issued: '2026-12-28T00:00:00Z',
    requestId: null,
    revoked: null,
    file,
    folders: 4,
    seasons: ALL_SEASONS,
    features: ['s6', 's9', 'arena', 'classic', 'scale-bots:test-bots', 'directory:publish'],
  });
  await store.setJSON(`hosts/${machine}`, {
    machine,
    firstSeen: '2026-12-28T00:00:00Z',
    lastSeen: new Date().toISOString(),
    accountId: 'trial-host-account',
    linked: true,
    latest: { version: '1.0.9', host: { name: 'Trial Host (All Seasons)', contact: 'trial-host@local.invalid' } },
  });
  return { licenceId, file };
}

async function startLocalTrialHub({ port, machine }) {
  const store = memoryStore();
  useStoreForTests(store);

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);

  const linkPair = generateKeyPairSync('ed25519');
  const linkPub = linkPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const linkPriv = linkPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  process.env.HUB_LINK_SIGNING_PUBLIC_KEY_PEM ??= linkPub;
  process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM ??= linkPriv;
  await store.setJSON('keys/hub-link', {
    keyId: 'trial-hub-link-1',
    purpose: 'hnmo-host-link',
    publicPem: linkPub,
    privatePem: linkPriv,
  });

  await store.setJSON('config/latest', {
    version: '1.0.9',
    tag: '1.0.9',
    url: '',
    notes: 'Local trial Hub 1.0.9',
    published: '2026-12-28T00:00:00Z',
  });

  const seededMachines = new Set();
  const ensureSeeded = async (m) => {
    if (!m || !/^[0-9a-f]{16}$/i.test(m) || seededMachines.has(m)) return;
    seededMachines.add(m);
    await seedAllSeasonsHost(store, key, m);
  };
  await ensureSeeded(machine);

  const routes = new Map([
    ['/api/hub-link/key', hubLinkKeyFn],
    ['/api/host-policy', hostPolicyFn],
    ['/api/host-mark', hostMarkFn],
    ['/api/weekly', weeklyFn],
    ['/api/request', reportFn],
    ['/api/licence', reportFn],
    ['/api/bugs', bugsFn],
    ['/api/setup', setupFn],
    ['/api/latest', latestFn],
    ['/api/update-check', updateCheckFn],
    ['/api/statistics', statisticsFn],
    ['/api/test-bots', testBotsFn],
  ]);

  const server = http.createServer(async (req, res) => {
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const url = new URL(req.url || '/', origin);
      if (url.pathname === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, mode: 'local-trial-hub', seasons: ALL_SEASONS, seededMachines: [...seededMachines] }));
        return;
      }
      const handler = routes.get(url.pathname);
      if (!handler) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not-found', path: url.pathname }));
        return;
      }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const rawBody = Buffer.concat(chunks);
      if (rawBody.length > 0 && req.headers['content-type']?.includes('json')) {
        try {
          const parsed = JSON.parse(rawBody.toString('utf8'));
          if (typeof parsed?.machine === 'string') await ensureSeeded(parsed.machine.toLowerCase());
          if (typeof parsed?.machineId === 'string') await ensureSeeded(parsed.machineId.toLowerCase());
        } catch {
          // Leave malformed JSON for handler validation
        }
      }
      const webReq = new Request(url.toString(), {
        method: req.method,
        headers: req.headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : rawBody,
      });
      const webRes = await handler(webReq, { ip: '127.0.0.1' });
      const outHeaders = {};
      webRes.headers.forEach((v, k) => { outHeaders[k] = v; });
      res.writeHead(webRes.status, outHeaders);
      const buf = Buffer.from(await webRes.arrayBuffer());
      res.end(buf);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err?.message || err) }));
    }
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const actualPort = server.address().port;
  return { server, port: actualPort, store };
}

const opts = parseArgs(process.argv.slice(2));
const { server, port } = await startLocalTrialHub(opts);
console.log(`Local trial Hub listening on http://127.0.0.1:${port} (all seasons: ${ALL_SEASONS.join(', ')})`);

if (opts.selfTest) {
  const base = `http://127.0.0.1:${port}`;
  const health = await (await fetch(`${base}/api/health`)).json();
  const linkKey = await (await fetch(`${base}/api/hub-link/key`)).json();
  const policyRes = await fetch(`${base}/api/host-policy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: opts.machine }),
  });
  const policyJson = await policyRes.json();
  console.log('Self-test /api/health:', JSON.stringify(health));
  console.log('Self-test /api/hub-link/key:', linkKey.keyId, linkKey.purpose);
  console.log('Self-test /api/host-policy:', policyRes.status, 'ok=' + policyJson.ok, 'hasPolicy=' + Boolean(policyJson.featurePolicy));
  await new Promise((r) => server.close(r));
  useStoreForTests(null);
}
