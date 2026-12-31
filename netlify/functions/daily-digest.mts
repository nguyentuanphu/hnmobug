// Scheduled daily digest (~20:00 Australia/Sydney = 09:00 UTC), sent once per day if anything changed, plus ephemeral cleanup.
import { cleanupAccountEphemera } from '../lib/accounts.mts';
import { cleanupAdminAuthEphemera } from '../lib/admin-auth.mts';
import { cleanupHvrAuthEphemera } from '../lib/hvr-auth.mts';
import { hub } from '../lib/hub.mts';
import { sendDailyDigest } from '../lib/notify.mts';
import { cleanupOwnerAuth } from '../lib/owner-auth.mts';

export default async () => {
  const store = hub();
  const now = new Date();
  await cleanupAccountEphemera(store, now);
  await cleanupAdminAuthEphemera(store, now);
  await cleanupHvrAuthEphemera(store, now);
  await cleanupOwnerAuth(store, now);
  await sendDailyDigest(store, now);
};

export const config = { schedule: '0 9 * * *' };
