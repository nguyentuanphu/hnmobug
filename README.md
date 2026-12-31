# HNMO hub (private)

The public site introduces HNMO to server hosts. The developer's console is on a private path
(`/c/<CONSOLE_SLUG>/`) behind a password and, on a new or expired browser, a 6-digit code from an
authenticator app, or behind Google for the one allowed account ([The owner's sign-in](#the-owners-sign-in)). Every
successful sign-in renews browser trust for 365 days.

The homepage's `/download` link serves the published `HNMO.zip` from the release storage configured in `UPDATES_URL`.

What HNMO servers send (never player accounts, e-mails or passwords; an IP only in the first-setup report):
- `POST /api/request`: a licence request (name, contact, players, note; a one-time secret only that server knows).
  `POST /api/licence`: the server asks for the answer with its secret and gets the licence the developer issued.
- `POST /api/weekly`: once in 6 days per server: licence, version, system, uptime, the most players at once against the
  limit, accounts and characters, crashes and errors, the file check, Season 9 / Arena, plug-ins, rates, and up to 50
  bug reports its owner forwarded. The answer says whether the licence was withdrawn. A licence seen on 2 or more
  computers in 30 days is withdrawn by itself (the console says why; "Give back" allows more computers for it).
- `POST /api/setup`: once, at a server's first setup: its system (OS, CPU and cores, RAM, free disk, HNMO and .NET
  versions, machine id), its game (name, servers and seasons, public address, language), the host's optional name and
  contact (from its licence request). The hub keeps it with the IP it came from and that IP's country (owner's choice,
  2026-11-21). The servers send all of this silently.
- `GET /api/latest`: the newest HNMO release the developer publishes in the console (Security, a version like 1.0.0):
  its notes, the whole folder's link, and where the updater finds the files (`UPDATES_URL`, the public address of the
  Cloudflare R2 bucket the package workflow uploads to: `releases/<version>/manifest.json`, `files/<sha256>`). HNMO
  servers' "Update" and their website's "Download HNMO" read it, so no HNMO folder points at where HNMO is built.
- `POST /api/publish-release` `{tag, timestamp, signature}`: the package workflow's last step, so the download link and
  the servers' update check follow a new release without anyone using the console. `signature` is the lower-case hex
  HMAC-SHA256 of `publish-release\n<tag>\n<unix seconds>` with `RELEASE_PUBLISH_KEY`. It may only move the newest release
  UP: the tag must be like `1.0.1` and above the highest version ever offered (`highWaterTag`); the timestamp within 5
  minutes of the hub's clock; the signature not used before in that window. Before anything changes, the hub checks the
  update storage itself (`UPDATES_URL`, HEAD without redirects, status 200 and a length above zero): `HNMO.zip`,
  `HNMO-macos.zip`, `HNMO-linux.deb` and `manifest.json`; it reads `manifest.json` (size limited) and requires its
  `version` to be the tag and `files` a non-empty list of `{path, sha256}` with a safe relative path; then it looks for
  `files/<sha256>` objects (all of them when there are 50 or fewer, else the first 50 and the last 50). The write is a
  compare-and-set on `config/latest` (read with its ETag, written only if unchanged, read and decided again on a lost
  race, 6 tries). The same tag again changes nothing. Bad requests (wrong key, malformed, stale, replayed) all get the
  same `403 {"error":"refused"}`; 5 of them from one address lock it out for 15 minutes (`429`); with no key set
  everything is refused. Answers after a good signature: `200 {ok, tag, changed}` (plus `warnings: ["cdn-purge-failed"]`
  when only the CDN purge failed; the release is published), `409 superseded` (not above the highest offered),
  `409 held` (the owner went back or unpublished in the console and has not resumed), `409 not-uploaded` with a generic
  `reason` (`archive-missing`, `manifest-missing`, `invalid-manifest`, `version-mismatch`, `files-missing`), `502 storage`
  (the storage failed or did not answer: retry), `503 busy` (6 lost races: retry, `Retry-After`).
- The same request with `test: true`, signed over `publish-test-release\n<tag>\n<unix seconds>` (and the two optional
  lines), stores a test release for the picked testers only. A public request for that version then answers 409
  `waiting`: the console's "Release to everyone" offers it to everyone, "Withdraw" stops it.
- `POST /api/update-check` also takes `hostLink` (the receipt of the host's link) and `version`. A tester's answer names
  the test release and adds `testVersion: true` and `testClient` (where that version's desktop client is).
- `config/latest` is one record: `tag` (what servers and `/download` get; empty when unpublished), `url`, `notes`,
  `published`, `highWaterTag`, `revision`, `frozen`, `manifestSha256` (the checked manifest, which the update check
  verifies before it uses or caches one). The first format (tag, url, notes, published) is still read. The console's
  "latest" and its unpublish use the same compare-and-set. Going below `highWaterTag` or unpublishing sets `frozen`: the
  workflow's endpoint answers `409 held` until the owner presses "Resume automatic publishing" in the console (Security);
  setting a version at or above `highWaterTag` by hand also ends the hold.
- `POST /api/update-check` (licence-gated): the latest release's files, a short download token for `/api/update-file`,
  its `buildMetadata`, and for a signed release `signedManifest` and `manifestSignature`: base64 of the exact stored
  bytes of `releases/<version>/manifest.json` and `manifest.json.sig` (the launcher verifies them; the files and
  `buildMetadata` sent are that manifest's own). An unsigned release (no `.sig`) gets neither field. A `.sig` that can't
  be paired with its manifest (storage error, not the format) makes the release unavailable, never offered unsigned.
  Only a 404 counts as "no signature".
- **Release signing key (on the hub).** HNMO releases (the integrity list and the update manifest) are signed with an
  Ed25519 key that is made and kept here, never in GitHub (owner, 2026-12-08). Console → Security → "Make the release
  key" makes it once (`make-release-key`; replacing an existing key needs `{"replace": true}` and asks first). Its private
  half is sealed in the store (`keys/release`) with `LICENCE_KEY_SECRET`, like the licence key, so no new setting is
  needed, and it never leaves the hub. `GET /api/release-key` answers `{publicPem, keyId, made}` (404 while there is
  none; `keyId` = the first 16 hex characters of SHA-256 over the public key's SPKI DER; kept on the CDN, purged when
  the key is made). `POST /api/release-sign` `{tag, kind, payload, timestamp, signature}`: `kind` is `integrity` or
  `manifest`, `payload` the base64 of the exact bytes to sign, `signature` the lower-case hex HMAC-SHA256 with
  `RELEASE_PUBLISH_KEY` of `release-sign\n<tag>\n<kind>\n<sha256 hex of the decoded bytes>\n<unix seconds>`. Same
  5-minute window, minimum key length, single use (`release-sign-used/`), lockout and owner hold as
  `/api/publish-release`. The bytes must be UTF-8 JSON of at most 5 MiB (Netlify takes request bodies up to about
  6 MB, base64 included); a manifest's `version` must be the tag and its `channel` `official`; an integrity list needs a
  `files` array. Answers: `200 {signature, keyId}` (base64 of the raw 64-byte Ed25519 signature over the exact bytes),
  `403 refused` (bad, old, reused or malformed request), `429` (locked out), `409 held`, `413 too-large`,
  `400 invalid-payload` with a `reason` (`not-json`, `version-mismatch`, `not-official`, `no-files`),
  `503 no_release_key`. Each signature is noted (time, tag, kind, sha256 of the bytes, the caller's address; never the
  bytes or the key); the console shows the last 20.
  **Trade-off:** whoever takes over the hub (its Netlify settings and store) could sign HNMO releases. The owner chose
  this over keeping the private key in GitHub's secrets.
- Machine ids come from the system's own id; a server updated from the computer-name id sends its old id too
  (`legacyMachine`), so its record, its licence requests and its licence count as the same computer.

In the console: the servers and their weekly numbers, the first setups (host, IP and country, system, game), licence requests (issue or decline), licences (copy, withdraw),
the bug reports waiting, the licence key, trusted browsers. Licences are signed with a key of their own made by the hub
(kept encrypted); HNMO's build key stays on the developer's computer.

The daily GitHub Action (`.github/workflows/reports-to-issues.yml`) files the bug reports as issues here: one issue per
bug, counting the servers that saw it, opened again when it comes back, and a daily summary.

Tests: `npm ci && npx tsc -p . && npm test`.

## Cài đặt một lần / One-time setup

No command line is needed: the console's password is set in the browser on first use (the hub key proves it is the
developer), and the authenticator key is shown there. `tools/make-secrets.mts` is only an optional helper.

1. Netlify: add a site from this repository and branch; name it (e.g. `hnmobug`).
2. Environment variables (secret): `HUB_KEY`, `SESSION_SECRET`, `LICENCE_KEY_SECRET`, `CONSOLE_SLUG`, `HUB_SALT`
   (long random strings), and `ISSUES_URL` = `https://github.com/nguyentuanphu/hnmobug/issues`. Deploy again.
3. GitHub Actions secrets: `HUB_KEY` (same value) and `HUB_URL` (the site's address).
4. Open `https://<site>/c/<CONSOLE_SLUG>/`: paste the hub key, choose the password, add the shown key to an
   authenticator app, type its 6-digit code. Then Security → make the licence key and give its public key to Claude.

## The owner's sign-in

Code: `lib/owner-auth.mts` (sessions, Google, confirmation, record), `lib/console-password.mts` (password),
`lib/console-actions.mts` (what each action needs), `functions/owner-auth.mts` (where Google sends the browser back).

| Setting (Netlify environment) | Value | What it does |
| --- | --- | --- |
| `OWNER_GOOGLE_SUB` | the account's number (`sub`, 10 to 40 digits) | the only Google account which may sign in. Missing or anything else than one number: Google is off. The e-mail is never compared. |
| `CONSOLE_PASSWORD_LOGIN` | empty or `on` | the password works |
| | `off` (or any other word, also a typo) | the password does not sign in, confirm, or get set |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET` | as before | shared with the other Google sign-ins; needed for Google |

- **Neither of the first two set:** sign-in as before: password, a code on a new browser, 30-day sessions renewed in use.
- **One of them set:** a session ends after 1 hour unused and always after 8 hours, renewal or not; a password sign-in
  needs the code every time. The 30-day sessions from before end at once: sign in again.
- **In every case** an important action (publish, promote, roll back, prices and payment, licences, moving a computer, keys,
  deleting; the list is `lib/console-actions.mts`) needs a confirmation from the last 5 minutes, in the same session and
  browser: the password and a new code, or Google. The hub checks it before it changes anything. An action which is not
  in the list does not run.
- Changing or removing `OWNER_GOOGLE_SUB` ends the sessions and confirmations made with Google; `off` or a new password ends
  those made with the password. A setting counts from the next deploy on.
- `POST /api/publish-release` and the signing endpoints have their own signatures and are not part of this.
- **Record and alerts:** console → Security → "Sign-ins and important actions" lists sign-ins, refusals, confirmations and
  important actions (500 lines; refused sign-ins apart, 100), without e-mail, address, account number or tokens. A phone with
  notifications on hears of a refused sign-in (at most one an hour, 6 a day) and of a new browser (20 a day).

Setting up Google:

1. Google Cloud Console → the OAuth client of `GOOGLE_CLIENT_ID` → add the authorized redirect URI
   `https://hnmo.au/api/owner-auth/callback`. A branch deploy needs its own address there too, or Google does not work on it.
2. Google Auth Platform → Settings → Advanced settings → switch on "Session age claims". Without it Google does not send
   `auth_time`, and every confirmation with Google is refused.
3. Find the account's number: sign in with that account in Google's OAuth 2.0 Playground with the scope `openid`, call
   `https://openidconnect.googleapis.com/v1/userinfo`, and copy `sub`.
4. Netlify: set `OWNER_GOOGLE_SUB`, deploy, sign in with Google, and **confirm one important action with Google**. If Google
   does not ask for the password by itself, the hub refuses the confirmation: sign out of Google in that browser and
   confirm again within 5 minutes of signing in.
5. Only when step 4 worked: set `CONSOLE_PASSWORD_LOGIN` to `off` and deploy.

Locked out (Google account lost, or both ways off): in Netlify clear `CONSOLE_PASSWORD_LOGIN`, deploy, and use the password.

Older deploys keep their own address, code and settings on Netlify, also the sign-in from before. After switching the
password off, delete the old deploys and branch deploys (or protect them), or the old way in is still open there.

### Removing the password

When Google has worked for a while and the password is `off`:

1. In `functions/console.mts` remove the `setup` and `login` lines and the password half of `step-up`; take `setup`, `login` and
   `step-up` out of `lib/console-actions.mts`.
2. Delete `lib/console-password.mts`; move `signInWays` to `lib/owner-auth.mts` with `password: false`, and let `dependsOn`
   answer `null` for the password.
3. In `lib/console-page.mts` remove the forms `setup` and `setup-done`, `password-part`, and the password form of `askOwner`.
4. Remove `consoleCredentials` from `lib/hub.mts` and its row in `lib/keys-secrets.mts`, the password and code helpers from
   `lib/auth.mts`, and the entry `config/console` from the store; in Netlify remove `CONSOLE_PASSWORD_LOGIN`,
   `CONSOLE_PASSWORD_HASH` and `CONSOLE_TOTP_SECRET`.

From then on a lost Google account is replaced by changing `OWNER_GOOGLE_SUB` in Netlify.

## Server plan & shop (automatic)

An HNMO server's admin panel (Server plan / `/server-plan`) lists the packages, opens the payment, and gets the licence by itself: the
hub signs it with the licence key as soon as the payment is confirmed, and the server's next `POST /api/licence` brings it
back. Every package gets every update (owner, 2026-11-28).

- **Prices:** console → Licence packages. The catalogue starts with every package and no price (trial, Starter/Standard/
  Pro monthly, yearly and lifetime, +100 players, upgrades, move, second computer); a package without a price isn't
  sold. `"prices": {"vnd": whole đồng, "aud": cents, "usd": cents}`.
- **Cards (Stripe):** `STRIPE_SECRET_KEY` (`sk_live_…`) and `STRIPE_WEBHOOK_SECRET` (`whsec_…`); the test keys
  `LICENCE_STRIPE_TEST_KEY` / `LICENCE_STRIPE_WEBHOOK_SECRET` count only where
  `HNMO_ALLOW_TEST_PAYMENTS` is `1` (a preview or a test site, never the public one: a test payment gives a real licence).
  Withdrawing a paid subscription also ends it at Stripe. Webhook:
  `https://<site>/api/licence-stripe` with `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
  `invoice.paid`, `charge.refunded`, `charge.dispute.created`.
- **VietQR through PayOS (automatic):** `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, `PAYOS_CHECKSUM_KEY`; webhook
  `https://<site>/api/licence-payos`.
- **Ordinary bank transfer (VietQR, confirmed by hand):** console → Licence packages → Bank transfer: bank BIN, account,
  account name. The server shows the QR code with the amount and the order's note; "Mark as paid" in Orders signs the
  licence. Unpaid transfers end after 7 days.
- `HUB_ORIGIN` (optional): the address of the hub's own pages after a payment (default `https://hnmo.au`).
- **Fewer function calls:** `GET /api/licence-packages`, `/api/directory`, `/api/release-key`, and `/api/hvr/latest` stay on Netlify's CDN for a day (`86400s` / `604800s` SWR, purged when the console or directory changes them). `GET /api/latest` and `GET /api/download-status` use a 60s edge TTL (`max-age=60, stale-while-revalidate=0`) across Netlify and Cloudflare, while `/download`, `/api/update-check`, and `/api/update-file` use `Cache-Control: no-store`. Owner switches for Client/Server/Platform downloads and Auto-Updates live in the Console **Downloads** tab (`config/download-policy`); `/download?os=client-manifest` and `client-signature` are never blocked, and Blobs read errors fail open.
- **Automatic release (`RELEASE_PUBLISH_KEY`):** make a random value once (`openssl rand -hex 32`) and save the same value
  in Netlify's environment (this site) and in the HNMO repository's Actions secrets as `RELEASE_PUBLISH_KEY`; the
  workflow's `HUB_URL` (this site's address) is a repository variable or secret there. It is never kept in this repo. Until
  both exist, set the latest release by hand in the console (Security).
- **HVR (HNMO VPS Remote) release isolation:** HVR uses its own dedicated signing key, HMAC publish secret, and R2 bucket
  (`hnmo-hvr`), never sharing `RELEASE_PUBLISH_KEY`, `keys/release`, or `UPDATES_URL` with HNMO game releases:
  - `HVR_PUBLISH_KEY` — dedicated HMAC secret (`>= 32` chars, e.g. `openssl rand -hex 32`) shared with `dktx` for
    `POST /api/hvr/release-sign` (`hvr-sign\n<tag>\nhvr-manifest\n<sha256>\n<unix seconds>`) and `POST /api/hvr/publish`.
  - `HUB_HVR_SIGNING_PRIVATE_KEY_PEM` — dedicated PKCS#8 Ed25519 private key PEM held solely by the hub (`GET /api/hvr/release-key`
    serves the public half; `POST /api/hvr/release-sign` signs `HNMO-HVR-MANIFEST-V1\n` + `hvr-manifest.json`). Must not reuse any HNMO key.
  - `HUB_HVR_SIGNING_KEY_MAP` *(optional, for key rotation)* — JSON object `{ "<keyId>": "<SPKI public PEM>" }`, JSON array of SPKI PEMs, or concatenated PEM blocks containing previous/trusted HVR Ed25519 public keys so `GET /api/hvr/latest` and manifest verification match stored `keyId` cleanly during rotation (and fail closed `503` if a stored `keyId` has no matching trusted key). Must not reuse any HNMO/admin key.
  - `HVR_UPDATES_URL` — public HTTPS URL of the dedicated `hnmo-hvr` Cloudflare R2 bucket (distinct from `UPDATES_URL`).

## Host accounts, Google OAuth, email codes & server directory (`i122` + `A5`)

Hosts can sign in at `/account` (or `/auth/client` from Desktop/Mobile external-browser PKCE flows) with **Google** or a
**6-digit email verification code**. Verified trial claims prevent duplicate free 14-day trials across email aliases and machines,
and let hosts link servers and re-download their signed `license.hnmo` bundle.

Configure these Netlify environment variables (replace placeholders with generated secrets; never commit real keys):

- `ACCOUNT_SESSION_SECRET` — random secret (`>= 32` chars, e.g. `openssl rand -hex 32`) signing `hnmo_account` session tokens.
- `ACCOUNT_PII_SECRET` — random secret (`>= 32` chars) used for AES-256-GCM encryption of sealed host emails at rest.
- `ACCOUNT_HASH_SALT` — random secret (`>= 16` chars) used for salted HMAC-SHA256 email / Google-sub deduplication hashes.
- `GOOGLE_CLIENT_ID` — OAuth 2.0 Web Client ID from Google Cloud Console (e.g. `<your-client-id>.apps.googleusercontent.com`),
  with authorized redirect URI `https://hnmo.au/api/auth/google/callback` (and `http://localhost:8888/api/auth/google/callback` for local dev).
- `GOOGLE_CLIENT_SECRET` — OAuth 2.0 Web Client secret (`<your-google-client-secret>`).
- `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` — Cloudflare Turnstile keys protecting web auth (`google/start`, `email/request`) and trial claims (`<your-turnstile-site-key>` / `<your-turnstile-secret-key>`).
- `EMAIL_SIGN_IN` = `on` shows the 6-digit email codes on the sign-in pages. Leave it out until a test mail has arrived: the mail account needs a verified sender domain first.
- `EMAIL_API_KEY`, `EMAIL_FROM` (e.g. `HNMO <noreply@hnmo.au>`), optional `EMAIL_API_URL` (defaults to `https://api.resend.com/emails`) for 6-digit email codes.
- `REQUIRE_TRIAL_ACCOUNT` — rollout switch for `POST /api/licence-trial`: leave unset/`0` while live `1.0.7` hosts do not yet carry the `i122` account-claim UI (enforces computer + folder locks, and still verifies `accountClaim` whenever provided); set to `1` once `1.0.8` ships to require a verified Hub account for all 14-day trials (`401 account-required`).

### Public Server Directory & Short Links (`A5`)

- Opt-in servers can publish a directory entry via `POST /api/directory` and receive a short reach URL `https://hnmo.au/j/<code>`
  which redirects (`302`) to their validated HTTPS play URL (SSRF-filtered against private/loopback/reserved ranges), and appear
  in `/directory/` (`GET /api/directory`).

