# One folder per computer: what the hub and a server tell each other

Owner decision (2026-11-28): a licence runs one HNMO server folder on one computer; an add-on allows more folders.
The hub has a switch (console, Packages page, "One folder per computer"), **off** while the owner tests.

## Server → hub
- `folder` (top level of the weekly report `POST /api/weekly` and the setup report `POST /api/setup`): 16 hex digits,
  the first 16 of SHA-256(`installId|absolute folder path`); `installId` is random, made once, kept in the folder's save.
  Every program (S6, S9, Arena) of a folder sends the same id. No extra call is made.

## Hub → server
- `limits: { "enforce": boolean }` in the answers of `/api/weekly`, `/api/setup` and `/api/update-check`. Missing = false.
  A server keeps the last value up to 14 days; after that, or when the hub can't be reached, it counts as false.
- Licence payload: optional integer `folders` (1–50, default 1): folders allowed at once on the licensed computer.
  More than 50 counts as 50; below 1, not a whole number or missing counts as 1. Signing and reading both apply this.
  Bought with the "folders" add-on (`addon: "folders"`, `addFolders`), kept through renewals, upgrades and moves.

## What the hub does with it
- `limit-folders/<machine>`: folder ids seen in the last 14 days; more than the licence's `folders` (1 on the free build)
  is flagged. The hub retains the 64 latest distinct folder ids and shows the count as a lower bound when that
  sample is full. The hub uses the current signed licence in its records when it knows the reported licence ID.
  It updates that entitlement on accepted setup or weekly reports and never uses a licence bound to a different
  computer. An observation expires at exactly 14 days since its last sighting.
- `limit-addresses/<hash>`: free computers seen from one public address in the last 14 days; more than one is flagged.
  The address is stored only as a salted hash and never shown.
- Flags are for the owner to read in the console; the owner can set one aside for the observed members and allowance. A different
  member set or folder entitlement can bring it back even when the count stays the same. Nothing is blocked by the hub.

The hub only sees accepted setup and weekly reports. Their existing rate limits and reporting schedules still apply.
Update-check returns the switch on success and in its 404 answers (no release, no manifest), and does not record a folder.

## Buying folders (shop contract)

- A licence allows 1 to 50 folders (1 is the default). A folders package may add 1 to 49 (older stored packages up to 50 stay
  readable but can never be bought).
- `POST /api/licence-checkout` for a folders package that does not fit the licence's current folders answers
  **409 `{"error":"folder-capacity","current":n,"requested":n,"remaining":n,"max":50}`** before any order, reference,
  provider call or bank details exist. The same answer comes when places held by other unpaid orders leave too little room
  (`remaining` then counts them). Add-ons are paid by card or bank transfer; PayOS answers 400 `addon-provider`.
- A folders order holds its places: 30 minutes (card, PayOS), 24 hours (bank transfer). The same request, package, currency
  and provider again returns the same order and payment page.
- Paid money is recorded (receipt) before it is acknowledged; each order and each Stripe invoice changes the licence once.
  Money that cannot be turned into folders (licence ended, withdrawn, moved or replaced, place lost, no room) keeps the order
  in `paid-needs-review`; nothing is issued. The owner decides each one (default: refund by hand).
- `POST /api/licence` answers also carry `licenceRevision` (of the licence file in `licence`) and `order`
  `{id, status, licence?, revision?}` with `status` in `pending`, `awaiting-transfer`, `paid`, `needs-review`, `issued`,
  `refunded`, `failed`, `cancelled`, `expired` (never the reason of a review). A licence file with the same id and a higher
  `revision` is the newer entitlement of that licence; a server installs it only when the order id, its computer and the
  signature are right.
