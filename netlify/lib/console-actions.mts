// Every POST action of the console and what it needs. An action which is not in this list does not run (a test compares
// the list with functions/console.mts), so a new one can't be forgotten.
//   open:    works without a session (the sign-in itself; each has its own checks and limits)
//   session: needs a session
//   step-up: needs a session and a fresh confirmation by the owner (lib/owner-auth.mts), checked before anything changes:
//            whatever publishes, takes money, gives or takes a licence or a function, moves a computer, touches a key,
//            deletes for good, or would silence the alerts
export type ActionLevel = 'open' | 'session' | 'step-up';

export const CONSOLE_POST_ACTIONS: Readonly<Record<string, ActionLevel>> = {
  'setup': 'open',
  'login': 'open',
  'google-start': 'open',

  'logout': 'session',
  'step-up': 'session',
  'step-up-google': 'session',

  // Releases: publish, promote, roll back, who may download.
  'latest': 'step-up',
  'latest-resume': 'step-up',
  'hvr-latest': 'step-up',
  'hvr-latest-resume': 'step-up',
  'test-release': 'step-up',
  'tester': 'step-up',
  'download-policy': 'step-up',

  // Prices, where the money goes, and orders which give a licence.
  'licence-commerce': 'step-up',
  'shop-payos': 'step-up',
  'shop-bank': 'step-up',
  'shop-donate': 'step-up',
  'shop-order-paid': 'step-up',
  'shop-order-cancel': 'session',
  'shop-donation-paid': 'session',
  'shop-donation-cancel': 'session',

  // Licences and what servers may do.
  'issue': 'step-up',
  'grant-licences': 'step-up',
  'revoke': 'step-up',
  'delete-licence': 'step-up',
  'decline': 'session',
  'legacy-cutover': 'step-up',
  'limits-enforce': 'step-up',
  'limits-aside': 'session',
  'features-policy': 'step-up',
  'host-features': 'step-up',
  'host-rules': 'step-up',
  'seasons': 'step-up',

  // Computers and accounts of hosts.
  'confirm-computer': 'step-up',
  'confirm-computer-switch': 'step-up',
  'reset-client-key': 'step-up',
  'developer-machine': 'step-up',
  'host-account-action': 'step-up',
  'delete-machine': 'step-up',
  'forget': 'step-up',
  'mark': 'session',

  // Keys.
  'make-key': 'step-up',
  'make-release-key': 'step-up',
  'managed-key': 'step-up',
  'retire-release-publish-key': 'step-up',

  // The console itself. Removing a browser stays quick: it only takes access away.
  'forget-device': 'session',
  'directory-manage': 'session',
  'reports': 'session',
  'notify-settings': 'session',
  'push-subscribe': 'session',
  'push-unsubscribe': 'step-up',
  'push-test': 'session',
  'verify-audit': 'session',

  // 1.1.0 Canary, Dev/QA, Incidents, Payment Policy, Backup & Maintenance.
  'canary-step-up': 'session',
  'canary-tester': 'step-up',
  'pilot-release': 'step-up',
  'canary-promote': 'step-up',
  'dev-qa-toggle': 'step-up',
  'dev-qa-issue': 'step-up',
  'dev-qa-revoke': 'step-up',
  'incidents-action': 'session',
  'payment-policy': 'step-up',
  'backup-step-up': 'session',
  'hub-backup': 'step-up',
  'maintenance-step-up': 'session',
  'maintenance-mode': 'step-up',
};

/** What this request needs; null for an action nobody classified, which must not run. */
export function actionLevel(action: string, body: Record<string, unknown>): ActionLevel | null {
  if (!Object.hasOwn(CONSOLE_POST_ACTIONS, action)) return null;
  // A preview of licences only tells what would change (the handler writes nothing on `preview: true`).
  if (action === 'grant-licences' && body.preview === true) return 'session';
  return CONSOLE_POST_ACTIONS[action];
}
