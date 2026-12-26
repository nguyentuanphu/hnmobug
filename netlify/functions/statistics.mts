// POST /api/statistics: receives 48-hour totals-only server statistics reports.
// No player names or player IPs are accepted or stored. Rejects unknown fields (400) and >64KB payloads (413).
import { hub, json } from '../lib/hub.mts';
import { parseStatisticsPayload, recordStatisticsReport } from '../lib/statistics.mts';

export default async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const raw = await req.text();
  const parsed = parseStatisticsPayload(raw);
  if (!parsed.ok) {
    return json(
      parsed.field ? { error: parsed.error, field: parsed.field } : { error: parsed.error },
      parsed.status,
    );
  }
  const result = await recordStatisticsReport(hub(), parsed.report);
  return json({ ok: true, ...result });
};
