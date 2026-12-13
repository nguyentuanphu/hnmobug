// Scheduled daily digest (~20:00 Australia/Sydney = 09:00 UTC), sent once per day if anything changed.
import { hub } from '../lib/hub.mts';
import { sendDailyDigest } from '../lib/notify.mts';

export default async () => {
  await sendDailyDigest(hub(), new Date());
};

export const config = { schedule: '0 9 * * *' };
