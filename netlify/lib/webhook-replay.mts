// Signed-webhook replay-window, event-id deduplication, and monotonic event-ordering guards.
import { mutate } from './ledger.mts';
import type { Store } from './hub.mts';

export const WEBHOOK_REPLAY_TOLERANCE_SEC = 300;
const EVENT_ID_RE = /^[A-Za-z0-9._:-]{4,128}$/;
const ENTITY_KEY_RE = /^[A-Za-z0-9._:-]{2,128}$/;

/** Enforces symmetric ±300s replay tolerance (rejecting both stale and far-future timestamps). */
export function verifySignedWebhookTimestamp(stampSec: number, nowMs = Date.now()): boolean {
  if (!Number.isInteger(stampSec) || stampSec <= 0) return false;
  const nowSec = Math.floor(nowMs / 1000);
  return Math.abs(nowSec - stampSec) <= WEBHOOK_REPLAY_TOLERANCE_SEC;
}

/** Atomically claims `eventId` once; returns `'duplicate'` on replay. */
export async function claimWebhookEventId(
  store: Store,
  eventId: string,
  nowMs = Date.now(),
): Promise<'claimed' | 'duplicate' | 'invalid'> {
  if (!EVENT_ID_RE.test(eventId)) return 'invalid';
  const res = await store.setJSON(
    `webhook-events/${eventId}`,
    { seenAt: new Date(nowMs).toISOString() },
    { onlyIfNew: true },
  );
  return res.modified ? 'claimed' : 'duplicate';
}

/**
 * Enforces monotonic `created` ordering per entity (`lastEventCreated`),
 * returning `false` when an out-of-order delayed event arrives (`eventCreatedSec < lastEventCreated`).
 */
export async function acceptOrderedWebhookEvent(
  store: Store,
  entityKey: string,
  eventCreatedSec: number,
): Promise<boolean> {
  if (!ENTITY_KEY_RE.test(entityKey) || !Number.isFinite(eventCreatedSec) || eventCreatedSec < 0) return false;
  return mutate<{ lastEventCreated: number }, boolean>(
    store,
    `webhook-order/${entityKey}`,
    async (current) => {
      if (current && typeof current.lastEventCreated === 'number' && eventCreatedSec < current.lastEventCreated) {
        return { keep: false };
      }
      return { next: { lastEventCreated: eventCreatedSec }, result: true };
    },
  );
}
