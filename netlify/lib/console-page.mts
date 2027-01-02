// The console's page (one HTML file with its script) and the public "not found" page. Everything a server sent is
// put on the page as text (textContent), never as HTML. English and Vietnamese, switched on the page.

export function notFoundPage(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page not found · HNMO</title><link rel="stylesheet" href="/showcase.css"></head>
<body><main class="shell section"><h1>Page not found</h1><p><a href="/">Back to HNMO</a></p></main></body></html>`;
}

/** Changes with public/console.css, so a browser never draws the new page with the style sheet it kept (a test compares it). */
export const CONSOLE_CSS = 'e0542d18b449';

export function consolePage(base: string, configured?: boolean): string {
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="theme-color" content="#111411"><meta name="apple-mobile-web-app-capable" content="yes"><title>HNMO console</title>
<link rel="manifest" href="${base}/manifest.webmanifest"><link rel="apple-touch-icon" href="${base}/icon.svg">
<link rel="stylesheet" href="/console.css?v=${CONSOLE_CSS}"></head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <p class="brand"><span class="monogram" aria-hidden="true">H</span> <span data-t="console"></span></p>
    <button id="reload" type="button" data-t="reload"></button><button id="lang" type="button" lang="en">English</button><button id="logout" type="button" hidden></button>
  </div>
</header>
<main>
  <form id="setup" class="card auth" hidden>
    <h1 data-t="setupTitle"></h1>
    <p class="muted" data-t="setupHint"></p>
    <label for="setup-key" data-t="hubKey"></label><input id="setup-key" autocomplete="off" required>
    <label for="setup-password" data-t="newPassword"></label><input id="setup-password" type="password" autocomplete="new-password" minlength="12" required>
    <label for="setup-again" data-t="again"></label><input id="setup-again" type="password" autocomplete="new-password" minlength="12" required>
    <p id="setup-error" class="bad" role="alert"></p>
    <button class="primary" type="submit" data-t="setupSave"></button>
  </form>
  <form id="setup-done" class="card auth" hidden>
    <h1 data-t="appTitle"></h1>
    <p data-t="appHint"></p>
    <p><span data-t="appKey"></span> <code id="setup-secret"></code></p>
    <p><a id="setup-link" data-t="appLink"></a></p>
    <label for="setup-code" data-t="code"></label><input id="setup-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
    <p id="setup-done-error" class="bad" role="alert"></p>
    <button class="primary" type="submit" data-t="signIn"></button>
  </form>
  <form id="login" class="card auth" hidden>
    <h1 data-t="signIn"></h1>
    <label for="password" data-t="password"></label><input id="password" type="password" autocomplete="current-password" required>
    <div id="code-row" hidden><label for="code" data-t="code"></label><input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"></div>
    <p id="login-error" class="bad" role="alert"></p>
    <button class="primary" type="submit" data-t="signIn"></button>
  </form>
  <div id="app" hidden>
    <div id="navigation">
      <button id="menu" type="button" aria-expanded="false" aria-controls="tabs"></button>
      <nav id="tabs"></nav>
    </div>
    <div>
      <div class="overview" id="queue-actions"></div>
      <h1 id="view-title" tabindex="-1"></h1>
      <div id="view"></div>
      <footer id="console-footer" class="console-footer">
        <span class="muted" data-t="footerNote"></span>
        <button id="footer-keys-link" type="button" data-t="keysAndSecrets"></button>
      </footer>
    </div>
  </div>
</main>
<script>
const BASE = ${JSON.stringify(base)};
const CONFIGURED = ${configured === undefined ? 'null' : JSON.stringify(configured)};
const T = {
  en: { console:'HNMO console', pendingRequests:'Pending licence requests', pendingReports:'Pending bug reports', menu:'Sections', trustHint:'Browser trust renews for 365 days each time you sign in. Remove a browser to end its trust and sign it out.', active:'Active', expired:'Expired', unbound:'Any computer', noExpiry:'No expiry', setupTitle:'First use: set your sign-in', setupHint:'Paste the hub key (HUB_KEY from the site settings) to prove it is you, and choose the console password. This is asked only once.', hubKey:'Hub key (HUB_KEY)', newPassword:'New password (12 characters or more)', again:'The password again', setupSave:'Save', differ:'The two passwords differ or are shorter than 12 characters.', appTitle:'Add the console to your authenticator app', appHint:'In Google Authenticator or Microsoft Authenticator: add an account, choose "Enter a setup key", name it HNMO console, and type the key below (time based). Then type the 6-digit code it shows.', appKey:'Key:', appLink:'or open this link on the phone', password:'Password', code:'6-digit code from your authenticator app (new browser)', signIn:'Sign in', wrong:'Wrong password or code.', wait:'Too many tries; wait an hour.', signOut:'Sign out',
    kindPlan:'Plan', kindAddon:'Add-on', kindTrial:'Free trial', bMonth:'Monthly', bYear:'Yearly', bLifetime:'One-off, lifetime', bOnce:'One-off', aPlayers:'More players', aUpgrade:'Upgrade to a plan', aMove:'Move to another computer', aSecond:'Second computer', aFeature:'Feature pack', pkgFeatures:'Features', pkgId:'ID (letters, digits, dashes)', pkgKind:'Kind', pkgName:'Name', pkgDesc:'Description', pkgPlayers:'Players at once', pkgBilling:'Payment', pkgOrder:'Order (small first)', seasonsLabel:'Seasons:', 'season-s6':'Season 6.3', 'season-s9':'Season 9', 'season-classic':'Classic 0.97d', 'season-arena':'Arena', pkgActive:'On sale', pkgHighlight:'Highlighted', addonKind:'Add-on does', addPlayers:'Extra players', upgradeTo:'Upgrades to', priceVnd:'VND (whole đồng)', priceAud:'AUD (dollars, e.g. 19.90)', priceUsd:'USD (dollars, e.g. 12.50)', addPackage:'Add a package', removePackage:'Remove this package', removePackageAsk:'Remove this package? It is gone when you press Save.', stripeLive:'Card payments: ready (live keys found).', stripeTest:'Card payments: test keys found (no real money).', stripeOff:'Card payments: no Stripe keys yet (set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in the site settings, then deploy).', webhookIs:'Webhook address:', stripeMin:'Stripe does not take a card payment below about 0.50 AUD or USD, so a test with real money cannot be 1 or 2 cents.', payosOn:'PayOS keys saved', payosOff:'PayOS: no keys yet, the PayOS button stays hidden', payosSite:'PayOS keys are set in the site settings', payosHint:'Paste the three keys from your PayOS channel (Client ID, API Key, Checksum Key) and save. They are stored encrypted and never shown again. Set the webhook address below in PayOS.', invalidPayos:'Could not save the PayOS keys. Check the three values.', pickBank:'Pick the bank',
    pkgIdAuto:'(made from the name if empty)', aFolders:'More server folders', addFolders:'Extra folders', playersShort:'players', daysShort:'days', stFree:'Free', stOff:'Off', stOn:'On sale', stNoPrice:'No price yet', stHidden:'Hidden (feature gate/kill)', newPackage:'New package', pricesTitle:'Prices', pricesHint:'Fill in any currency; empty means not sold in it. Stripe takes cards from about 0.50 AUD or USD. VND is for bank transfers (PayOS, VietQR).', advanced:'Advanced (ID, order)', copyPackage:'Duplicate', statsLine:'{on} on sale · {none} without a price · {off} off', previewTitle:'What buyers see', previewHint:'The Server plan page (/server-plan) of every server lists exactly this, after you press Save.', previewPlans:'Plans', previewExtras:'Add-ons', previewNone:'Nothing is on sale yet: give a package a price.', unsaved:'Unsaved changes', 'tpl-month':'Monthly plan', 'tpl-year':'Yearly plan', 'tpl-lifetime':'Lifetime plan', 'tpl-players':'More players', 'tpl-folders':'More server folders', 'tpl-second':'Second computer', 'tpl-upgrade':'Plan upgrade', 'tpl-move':'Move to another computer', 'tpl-feature':'Feature pack add-on', createFromTemplate:'Create', newPackageTitle:'New package from a template:', ready:'ready', notReady:'not set up', paymentTitle:'Ways to pay',
    featuresTitle:'Commercial feature gates', featuresHint:'When OFF (default), all features run freely AND feature pack add-ons stay hidden in the shop. Emergency kill-switches below ALWAYS apply.', featuresTurnOn:'Turn feature gates on', featuresTurnOff:'Turn feature gates off', featuresOn:'gates ON', featuresOff:'gates OFF', featuresOnNote:'ON: commercial packs require a signed add-on claim or per-host enable override.', featuresOffNote:'OFF (default): every feature runs freely and linked feature add-ons are hidden from buyers.', killSwitchTitle:'Emergency global kill-switch (always active)', killSwitchHint:'Tick packs or enter sub-feature IDs to disable across ALL servers immediately and hide any linked shop add-on.', killCustomLabel:'Extra sub-feature IDs to kill (comma-separated, e.g. ultimate-autoplay:boss-alerts)', killSave:'Save kill-switch',
    hostOverridesTitle:'Per-host feature overrides', hostEnable:'Force ON', hostDisable:'Force OFF', hostNote:'Note', hostSave:'Save overrides', hostReset:'Clear overrides',
    hostLicensedFeatures:'Licensed features', hostEffectiveFeatures:'Effective enabled', hostDisabledFeatures:'Blocked features', issueFeatures:'Commercial features',
    pickNone:'No features chosen', pickCount:'{n} chosen', pickOther:'Other codes (rarely needed)', pickOff:'The features switch is off now, so every host has all features anyway.',
    grantTitle:'Give a licence to hosts', grantHint:'Tick one or more hosts, choose a package, then press the button. A host that has just asked gets it by itself within an hour; a request older than 6 hours can take up to a day. Version 1.0.8 can\u2019t fetch a licence without a request: such a host presses "Send the request" once on its Server plan page.',
    grantHosts:'1. Hosts', grantPackage:'2. Package', grantCustom:'My own numbers', grantAllShown:'Tick all shown', grantNoneShown:'Untick all', grantRealOnly:'Hide test machines', grantAsked:'asked for a licence', grantNow:'now', grantFree:'free, 10 players', grantPlayersN:'{n} players', grantUntil:'until {d}', grantForever:'no end date', grantFolders:'Server folders', grantSeasons:'Seasons', grantButton:'Give to {n} hosts', grantPick:'Tick a host first', grantAsk:'Give this licence to {n} hosts?', grantLess:'These hosts would get LESS than they have now:', grantAccounts:'Google or email account that gets it:', grantNoAccount:'no account linked, so the host has to press Ask for a plan', grantOtherAccount:'the licence belongs to another account than the one linked now, so the host has to press Ask for a plan', grantGiven:'Given', grantWaiting:'Saved. Version 1.0.8: the host presses "Send the request" once, then "Check now"', grantChanged:'the licence just changed (bought something?), nothing was touched; look again and press once more', grantBad:'Not given', grantCheck:'Check the players, the end date and the Seasons.', grantUnnamed:'Server without a name', grantManual:'Issue by computer id (for a computer that is not in the list)',
    directoryTitle:'Public server directory (/j links)', directoryEmpty:'No servers listed yet.', directoryBlock:'Block', directoryUnblock:'Unblock', directoryRemove:'Remove', directoryBlocked:'Blocked',
    limitsTitle:'One folder per computer', limitsHint:'A licence runs one server folder on one computer; the Extra folders add-on allows more. Free computers sharing one public address are flagged too.', limitsTurnOn:'Turn on', limitsTurnOff:'Turn off', limitsOn:'on', limitsOff:'off', limitsOnNote:'On: a server holds a place per folder on its computer; a second folder gets no players until a place is free.', limitsOffNote:'Off while you test: everyone may run as many folders as they like. The hub still notes and flags them.', flagsTitle:'Flags (for you to judge, nothing is blocked by itself)', flagFolders:'{machine} runs {count} folders, allowed {allowed}', flagAddress:'{count} free computers share the public address {code}', flagAside:'Set aside', noFlags:'No flags.', reportsTitle:'What servers send and when', reportsHint:'Servers send the bug reports their host forwarded on their own, and a weekly report. Every answer tells them these numbers.', bugHours:'Hours between two bug sends (per server folder)', bugsPerDay:'Bug reports a day (per computer)', weeklyMinDays:'Days between two weekly reports (per server folder)', reportsBad:'Use whole numbers: hours 1–168, bugs 1–200, days 1–30.',
    'grp-trial':'Free trial', 'grp-month':'Monthly plans', 'grp-year':'Yearly plans', 'grp-lifetime':'Lifetime plans', 'grp-addon':'Add-ons', pkgCount:'packages', delete:'Delete', swipeHint:'Swipe left (or drag with the mouse) to delete an entry.', askMachine:'Remove this computer from the hub? It shows up again if it reports again.', askRequest:'Delete this licence request? A licence already issued stays.', askOrder:'Delete this unpaid order?', reload:'Refresh',
    commerce:'Server plans & shop', orderReview:'Older test orders', commerceHint:'Open a package to edit it. Fill in a price in any currency; a package with no price is not sold, and the trial is free. Saving updates the Server plan page (/server-plan) of every server. Licences are signed by themselves once a payment is confirmed.', shopOrders:'Orders', bankTitle:'Bank transfer (VietQR)', bankHint:'Your account for ordinary transfers: the server shows its VietQR code with the amount and the order note. Mark an order paid when the money is on your statement; unpaid ones end after 7 days.', bankBin:'Bank', bankAccount:'Account number', bankName:'Account name', bankPrefix:'Note starts with', bankClear:'Remove', markPaid:'Mark as paid', cancelOrder:'Cancel', confirmPaid:'Did you see this amount with this note on your bank statement?', noShopOrders:'No orders yet.', 'st-pending':'Waiting for payment', 'st-awaiting-transfer':'Waiting for the transfer', 'st-paid':'Paid', 'st-issued':'Licence issued', 'st-refunded':'Refunded · withdrawn', 'st-failed':'Paid · nothing to change', 'st-paid-needs-review':'Money received · needs your decision (refund by hand)', 'st-cancelled':'Cancelled', 'st-expired':'Ended unpaid', invalidBank:'Check the bank: 6-digit BIN, account number, the account name in capitals.', invalidPackages:'Could not save. Review the package fields and make sure each ID is unique.', commerceUnavailable:'Could not load Server plan shop.', paid:'Test payment verified', review:'Refund or dispute — review required',
    orderStatus:'Status', allOrders:'All statuses', orderFrom:'From date (Sydney)', orderTo:'To date (Sydney)',
    pendingOrder:'Awaiting test payment', filterOrders:'Apply filters', resetOrders:'Clear filters', exportOrders:'Download filtered CSV',
    ordersLoading:'Loading test orders…', ordersUnavailable:'Could not load test orders.', ordersInvalid:'Enter a valid Sydney date range.',
    noOrders:'No test orders match these filters.', previousOrders:'Previous', nextOrders:'Next', orderPage:'Page',
    hosts:'Hosts', real:'Real hosts', test:'Test machines', setups:'First setups', requests:'Licence requests', licences:'Licences', bugs:'Bug reports', security:'Security',
    lastSeen:'Last report', licence:'Licence', version:'Version', players:'Players (most at once / limit)', accounts:'Accounts / characters', health:'Crashes / errors this week', files:'Files', features:'Features',
    none:'None yet.', free:'free (10 players)', issue:'Issue a licence', decline:'Decline', revoke:'Withdraw', undo:'Give back', deleteLicence:'Delete licence', deleteLicenceAsk:'Erase all stored IPs for this licence (clones, limits, setup, hosts, update-checks, tied sign-in IPs)? The licence record and any withdrawal stay intact.', deleteMachine:'Delete machine', deleteMachineAsk:'Delete this machine and erase all its stored IPs across clones, limits, setup, hosts, update-checks, and machine-tied sign-in IPs?', name:'Name', contact:'Contact', asked:'Players asked', note:'Note', machine:'Computer id', expires:'Last day (empty: none)', maxPlayers:'Players at once', bind:'Only this computer',
    open:'waiting', issued:'issued', declined:'declined', withdrawn:'withdrawn', copy:'Copy file', copied:'Copied', pending:'reports wait for the daily filing as issues', openIssues:'Open the issues',
    searchList:'Search…', showMore:'Show more', noMatch:'Nothing matches.', showPublicKey:'Show public key', signsNewest:'newest', lastSeenAt:'last used', fullAgent:'Full browser details', thisDevice:'this browser',
    makeKey:'Make the licence key', keyMade:'Licence key made', keyHint:'Give this public key to Claude to put into HNMO (licence-pub.pem), once:', relKeyTitle:'Release signing key', relKeyHint:'Signs every HNMO release (the integrity list and the update manifest). It is made here and never leaves the hub: the package workflow asks the hub to sign. Give the public key and its id to Claude to put into HNMO, once:', makeRelKey:'Make the release key', relKeyMade:'Release key made', relKeyId:'Key id', replaceRelKey:'Replace the release key', replaceRelKeyAsk:'Replace the release key? HNMO builds that know only the old key will not trust releases signed with the new one.', relSigns:'Last signatures', noRelSigns:'Nothing signed yet.', devices:'Trusted browsers', forget:'Remove', thisOne:'this browser', saved:'Done.', grace:'over the limit since', uptime:'Up', os:'System', integrity:{ok:'unchanged', modified:'MODIFIED', unsigned:'unsigned build', unknown:'unknown'},
    host:'Host', system:'System', game:'Game', place:'IP and nearest town', placeGuess:'the town is a guess from the address', defaultName:'default name', withdrawnMoved:'moved', withdrawnRefunded:'refunded', withdrawnDisputed:'disputed', computers:'Computers seen', cloneFlagged:'clone flagged (passive)', manyOk:'more computers allowed', sentTimes:'times sent', oldId:'old id',
    legacyCutoverTitle:'Legacy machine ID cutover (UTC)', legacyCutoverUnset:'Not set yet (recorded on first heartbeat or save below)', legacyCutoverHint:'Only licences issued before this UTC timestamp (and not yet retired) may migrate once from an old computer-name ID. All newly issued licences require an exact 16-hex machine ID.', legacyCutoverSave:'Save cutover', legacyCutoverBad:'Enter a valid ISO UTC timestamp, e.g. 2026-12-20T00:00:00Z.', concurrentBootsFlag:'concurrent boot IDs', activeBoots:'Active boots (2.5h)', allowedBoots:'Boots (active/allowed)', sharedFlagged:'shared-computer flag (review only)', legacyRetiredLabel:'legacy ID retired', parentLicence:'Parent licence', revokeExtras:'Withdraw paid extras (keep Free 10)', withdrawnExtras:'extras withdrawn (Free 10)', resetClientKey:'Reset beat key', resetClientKeyAsk:'Clear the pinned heartbeat key for machine {machine} on this licence? The next heartbeat from that machine will pin a new key.',
    testTitle:'Test a new release first', testHint:'A new release goes to your testers first. Everyone else and the download page stay on the old release until you press "Release to everyone", also when you have no tester. Pick testers under Hosts (only linked hosts).', testNone:'No release is waiting.', stepLeft:'One step is left: HNMO {v} is released here, but the update check of the hosts still names {o}. The job "HNMO release to everyone" is started by hand: ask Main to start it.', stepNewer:'HNMO {v} is released here, but the update check of the hosts still names the newer {o}. Going back there is done by hand: ask Main to take {o} back.', stepNothing:'no version', stepDone:'Done: the update check of the hosts names HNMO {v}.', stepUnknown:'HNMO {v} is released here. Whether the update check of the hosts names it could not be checked just now.', stepAgain:'Check again', testWaits:'Waiting for you:', testStored:'stored', testOnTest:'{n} of {total} testers run it', testNoTesters:'No testers picked', testTesters:'Testers', testNotLinked:'link ended: gets the public release', testNotSeen:'not seen yet', testRelease:'Release to everyone', testWithdraw:'Withdraw', testReleaseAsk:'Release HNMO {v} to everyone now? Every host gets it.', testWithdrawAsk:'Withdraw HNMO {v}? Testers are no longer offered it, and this version can not be tested or released with this button again.', testReleased:'released to everyone', testWithdrawn:'withdrawn', testLog:'Log', testLogStored:'stored as a test', testLogOn:'tester added', testLogOff:'tester removed', testerOn:'Make this host a tester', testerOff:'Stop testing on this host', testerBadge:'Tester', testNoMac:'without macOS files so far', testErrHeld:'The release is held after you went back or unpublished. Press "Resume automatic publishing" below first.', testErrFiles:'The files on the storage are not the tested ones, or some are missing. Nothing was released.', testErrBusy:'The storage did not answer. Nothing was released; try again in a minute.', testErrGone:'This release is not waiting any more.', testErrLink:'Only a host that is linked to a Hub account can be a tester.',
    ownOn:'It is my own computer', ownOff:'It is no longer my own computer', ownBadge:'My computer', ownOnHint:'My own computer: as many HNMO folders at once as I like, and every function without a Google sign-in (from HNMO 1.0.9).', ownAsk:'Mark this as your own computer? It then runs any number of HNMO folders at once and has every function without a Google sign-in. The server learns it the next time it asks the Hub.', noMuName:'(unnamed server)', noHost:'host not filled in', markTest:'It is a test machine', markReal:'It is a real host', allTest:'Mark every real host here as a test machine', allTestAsk:'Mark all these as your test machines?', details:'Details', firstSetup:'First setup', noReport:'no weekly report yet', latestTitle:'Newest HNMO release', latestHint:'The version HNMO servers are offered (their admin panel shows it with an Update button). Build it first: the package workflow uploads each version to the update storage. Empty version: none offered. The download link may stay empty (the version’s HNMO.zip on the update storage).', latestTag:'Version (1.0.0)', latestHeld:'Held by you: the package workflow cannot publish a release until you resume it. The highest version offered so far is ', latestResume:'Resume automatic publishing', latestResumed:'Resumed.', latestHeldSaved:'Saved. Automatic publishing is held until you resume it.', latestUrl:'Download link of the whole folder (optional)', latestNotes:'Notes', save:'Save', machineId:'Machine id', plugins:'plug-ins', reportsSent:'bug reports', none2:'No test machines.',
    stats:'Statistics', notifications:'Notifications', turnOnPush:'Turn on notifications', sendTestPush:'Send test notification', pushOff:'Push keys (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT) are not set on the site.', pushReady:'Push notifications ready.', pushNeedHttps:'Push requires HTTPS and a supported browser.', pushIosHint:'iPhone / iPad: requires iOS 16.4+ and adding this console to your Home Screen from Safari.', pushDevices:'Notification devices', pushNone:'No notification devices yet.', crashThreshold:'Crash spike alert threshold (weekly crashes)', statsActive:'Active hosts', statsSilent:'Silent (14+ days)', statsAbandoned:'Abandoned (60+ days)', statsPeak:'Highest player peak', statsUptime:'Total uptime (hours)', statsCountries:'By country', statsOs:'By OS', statsVersions:'By version', statsSources:'Host sources', statsNewWeek:'New hosts per week', statsDownloads:'Downloads by source', statsGatedDownloads:'Signed-in host downloads (per day)', statsGatedTotal:'Total signed-in downloads', statsHosts:'Host runtimes', statsRunDays:'days',
    statsViewServers:'Servers', statsViewGrowth:'System growth', statsCallNote:'Each server sends 1 report every 48h (~15 calls/month). This page makes 1 call on open.', statsAtLastReport:'Players at last report', statsLastReportTime:'Last report', statsNoReportYet:'No report yet',
    statsPartSummary:'Summary & hosts', statsPartCharts:'Player & login charts', statsPartHealth:'Health & warnings', statsPartDist:'Downloads & distributions',
    statsPartTestBots:'Test bots', statsBotLevel:'Level {n}', statsBotNoFindings:'No findings', statsBotFinding:'{msg} · ×{count} ({first} → {last})', botFindings:{ 'Merchant did not open':'Merchant did not open', 'No winner (timeout)':'No winner (timeout)', 'Bot died':'Bot died', 'Skill failed':'Skill failed', 'Stuck in safe zone':'Stuck in safe zone' },
    statsAllSeasons:'All seasons', statsStatusActive:'Active', statsStatusSilent:'Silent 14+d', statsStatusAbandoned:'Abandoned 60+d', statsUptime14:'14-day activity',
    statsTrendTitle:'Player trend', stats24h:'24h', stats7d:'7d', stats30d:'30d', statsHeatmapTitle:'Weekly 7×24 heatmap', statsSeasonSplit:'Season split', statsLogins7d:'Logins & new characters (7 days)',
    statsCrashes:'Crashes', statsRestarts:'Restarts', statsBackupsOk:'Backups OK', statsNoWarnings:'No warnings.', statsWarnCrashes:'{n} crashes', statsWarnBackup:'Backup failed', statsWarnSilent:'Silent for {n} days',
    statsGrowthNewWeek:'New this week', statsGrowthDownloads:'Total downloads', statsGrowthActiveRate:'Active rate', statsGrowth12w:'12-week new hosts & downloads', statsFunnel:'Host lifecycle funnel',
    statsColTime:'Time / Day', statsColPlayers:'Players', statsColPeak:'Peak', statsColAvg:'Average', statsColLogins:'Logins', statsColNewChars:'New chars', statsColDay:'Day', statsColNewHosts:'New hosts', statsColDownloads:'Downloads', statsColStage:'Stage', statsColCount:'Count', statsColSeason:'Season', statsColHosts:'Hosts',
    statsChartHint:'Use Tab / Enter on bars or cells to read exact values.', statsViewData:'View data', statsTzNote:'Time zone: Sydney', statsActiveSummary:'{a} active · {s} silent · {ab} abandoned', statsUptimeHoursFmt:'{h} hours up', statsUnnamedShort:'Unnamed ({id})', statsDaysMon:'Mon', statsDaysTue:'Tue', statsDaysWed:'Wed', statsDaysThu:'Thu', statsDaysFri:'Fri', statsDaysSat:'Sat', statsDaysSun:'Sun',
    downloads:'Downloads', downloadsTitle:'Public Downloads & Auto-Updates', downloadsHint:'Control what visitors and HNMO servers can download or update from hnmo.au.', downloadsCacheNote:'Links copied before turning a switch OFF may still work until cached/expired.', downloadsEdgeNote:'Every change purges Netlify CDN tags (latest, download-policy); public metadata caches expire within 60s. Client manifests and signatures stay enabled.', downloadsOn:'ON', downloadsOff:'OFF', downloadsMasterOff:'OFF (master OFF)', downloadsMacosComingSoon:'OFF · macOS version coming soon', downloadsMacosComingSoonHint:'macOS version coming soon — macOS assets are not yet published for this release; /download?os=macos returns 503 and macOS auto-updates stay on the previous macOS version until macOS files exist.', downloadsTurnOn:'Turn ON', downloadsTurnOff:'Turn OFF', downloadsUpdatedAt:'Last changed', downloadsAuditTitle:'Recent switch changes', downloadsAuditEmpty:'No switch changes recorded yet.', downloadsAuditDevice:'Device', downloadsAuditNoDiff:'No switch values changed', downloadsClientTitle:'Client download (HNMO-client.zip)', downloadsClientHint:'Controls /download?os=client and client_url in /api/latest. Never blocks client-manifest or client-signature.', downloadsServerTitle:'Server & portable packages (HNMO.zip / master)', downloadsServerHint:'Controls /download?os=all (HNMO.zip), html_url in /api/latest, and acts as master switch for all server OS packages below.', downloadsWindowsTitle:'Windows server package', downloadsWindowsHint:'Controls /download?os=windows and default /download.', downloadsMacosTitle:'macOS server package', downloadsMacosHint:'Controls /download?os=macos and /download?os=mac.', downloadsLinuxTitle:'Linux server packages', downloadsLinuxHint:'Controls /download?os=linux, deb, linux-tar, linux-arm64, and linux-arm64-tar.', downloadsMacosClientTitle:'macOS desktop client (.dmg)', downloadsMacosClientHint:'Default OFF (Coming soon until 1.1.0 .dmg ships). Controls macos_client_available in /api/latest.', downloadsIosTitle:'iOS mobile app', downloadsIosHint:'Default OFF (Coming soon — players can play via Safari Web Game). Controls ios_available in /api/latest.', downloadsAndroidTitle:'Android mobile app', downloadsAndroidHint:'Default OFF (Coming soon — players can play via Chrome Web Game). Controls android_available in /api/latest.', downloadsComingSoonBadge:'OFF · Coming soon', downloadsAutoUpdatesTitle:'Auto-Updates (/api/update-check & /api/update-file)', downloadsAutoUpdatesHint:'When OFF, POST /api/update-check returns HTTP 200 { available: false, limits, featurePolicy } so servers cleanly clear offers instead of triggering 404 refused, and /api/update-file is blocked.', downloadsStatusUrl:'Public status endpoint', downloadsError:'Could not update download switch.', downloadsAnalyticsTitle:'Download analytics', downloadsAnalyticsLoading:'Loading download counts…', downloadsAnalyticsEmpty:'No download analytics recorded yet.', downloadsAnalyticsError:'Could not load download analytics.', downloadsAnalyticsTotal:'Total', downloadsAnalyticsToday:'Today', downloadsAnalyticsServer:'Server', downloadsAnalyticsClient:'Client', downloadsAnalyticsByOs:'By OS (Total / Today)', downloadsAnalyticsTopVersions:'Top versions', downloadsAnalyticsNoVersions:'No version breakdown yet.', downloadsAnalyticsVersion:'Version', downloadsAnalyticsRefresh:'Refresh', downloadsAnalyticsUpdated:'Updated',
    hvr:'HVR', hvrTitle:'HNMO VPS Remote (HVR) — Package Downloads & Auto-Update', hvrHint:'Download HVR builds directly from your dedicated hnmo-hvr Cloudflare R2 bucket and manage automatic updates pushed to connected HVR installations.', hvrCurrent:'Current HVR release', hvrNone:'No HVR release has been published yet. GitHub OIDC (dktx, environment hvr-release) auto-signs with your HVR key, or enter an uploaded tag below.', hvrDownloadExe:'Download HVR.exe (Windows single-file app)', hvrDownloadZip:'Download HVR-Windows-x64.zip (Full bundle: HVR.exe + Control Plane)', hvrDownloadLinux:'Download HVR-linux-control-plane.tar.gz (Linux VPS bundle)', hvrDownloadsTitle:'Packages on Cloudflare R2', hvrEndpointLabel:'Auto-update feed', hvrKeyLabel:'Dedicated HVR Ed25519 signing key', hvrAuthLabel:'CI publish authentication', hvrAuthOidc:'GitHub OIDC only (nguyentuanphu/dktx, environment hvr-release)', hvrStorageLabel:'Cloudflare R2 storage (bucket hnmo-hvr via HVR_UPDATES_URL)', hvrNotConfigured:'HVR_UPDATES_URL is not configured on this site yet.', hvrNoRelKey:'Auto-created on first use when LICENCE_KEY_SECRET is set — manage or rotate in Keys & secrets.', hvrManageKeysBtn:'Open Keys & secrets', hvrManageTitle:'Manage HVR release', hvrManageHint:'CI updates this automatically via GitHub OIDC. Leave Version empty and Save to unpublish & hold automatic updates.', hvrTagLabel:'HVR Version (e.g. 0.2.0)', hvrNotesEn:'Release notes (English)', hvrNotesVi:'Release notes (Vietnamese)', hvrHeld:'Held by you: HVR auto-publish cannot move forward until you resume. Highest offered: ', hvrResume:'Resume HVR automatic publishing', hvrChecklist:'GitHub OIDC and Cloudflare R2 configuration required in the HVR repository (dktx, id-token: write):',
    managedKeysTitle:'Hub Signing Keys (Auto-Created on First Use)', managedKeysHint:'Each dedicated Ed25519 key (HVR, admin-auth, hvr-auth, hub-link) is auto-generated on first use and sealed in Blobs per purpose with HKDF-SHA256. Rotate any key anytime here or in Keys & secrets (Netlify env overrides still take precedence when set).', managedKeyRotate:'Rotate key', managedKeyRotateAsk:'Rotate this key now? Existing tokens/configs relying only on the old key must use the new one.', managedKeySourceEnv:'Env override', managedKeySourceBlob:'Console Blob', managedKeyNotCreated:'Auto-created on first use', managedKeyEnvOverrideHint:'Netlify env override is currently active for this purpose and takes precedence over any Blob key until removed.', managedKeyKeyId:'Key id', managedKeyMade:'Created in Blob', managedKeyRetired:'Retired public keys kept', managedKeyPurposeHvr:'HVR signing key', managedKeyPurposeHvrHint:'Signs HVR release manifests (/api/hvr/release-sign). Rotating keeps old HVR public keys in Blobs so older HVR releases keep verifying.', managedKeyPurposeAdminAuth:'Admin-auth assertion key', managedKeyPurposeAdminAuthHint:'Signs AdminPanel Google OIDC relay assertions (/api/admin-auth/exchange).', managedKeyPurposeHvrAuth:'HVR-auth assertion key', managedKeyPurposeHvrAuthHint:'Signs HVR Google OIDC relay assertions (/api/hvr-auth/exchange).', managedKeyPurposeHubLink:'Hub-link receipt key', managedKeyPurposeHubLinkHint:'Signs Host-link unlimited-season receipts (/api/hub-link/key).', managedKeyAuditTitle:'Keys & secrets audit log', managedKeyAuditEmpty:'No key or secrets audit events recorded yet.', managedKeyAuditActionCreate:'auto-created', managedKeyAuditActionRotate:'rotated', managedKeyAuditActionView:'viewed secrets', managedKeyAuditActionRetire:'retired HMAC', managedKeyAuditDevice:'Device', managedKeyError:'Could not update key.',
    keys:'Keys & secrets', keysAndSecrets:'Keys & secrets', footerNote:'Hub console', keysTitle:'Keys & secrets inventory', keysHint:'Owner-only view of every Hub, GitHub, and Cloudflare credential. Secret values are never displayed or returned by the server.', keysWhereNetlify:'Netlify', keysWhereStore:'Hub store', keysWhereHnmo:'GitHub HNMO', keysWhereDktx:'GitHub dktx', keysWhereCloudflare:'Cloudflare',
    keysColName:'Name', keysColWhere:'Where it lives', keysColPurpose:'Purpose', keysColDate:'Created / Rotated / Last used', keysColStatus:'Status', keysColActions:'Actions & leak response',
    keysStOk:'OK', keysStMissing:'Missing', keysStToRetire:'To retire', keysStRetired:'Retired', keysStPending:'Pending', keysStExternal:'External',
    keysDatePresence:'Present (Netlify env)', keysDateDerived:'Derived', keysDateNever:'Not yet recorded', keysLeakTitle:'If this leaks, do this:',
    keysRetireBtn:'Retire old publish key', keysRetireAsk:'Permanently retire RELEASE_PUBLISH_KEY HMAC auth? After confirming, only GitHub OIDC from nguyentuanphu/HNMO (main) will be accepted.', keysRetireDone:'Old RELEASE_PUBLISH_KEY retired in Hub. Now delete RELEASE_PUBLISH_KEY from GitHub nguyentuanphu/HNMO Actions secrets and Netlify env.',
    hostsSummary:'{total} servers: {google} Google, {email} email code, {offline} offline',
    hostsReportsOffNote:'Note: servers that turned Hub reporting off do not appear here.',
    hostsFilterAll:'All', hostsFilterGoogle:'Google', hostsFilterEmail:'Email code', hostsFilterOffline:'Offline', hostsFilterTest:'Test machines',
    hostsColServer:'Server', hostsColHost:'Host', hostsColOwner:'Owner', hostsColPlan:'Plan', hostsColRealTest:'Real/test',
    hostsOwnerGoogle:'Google', hostsOwnerEmail:'Email code', hostsOwnerOffline:'Offline', hostsOwnerOfflineNote:'no Hub account', hostsOwnerDisabled:'Disabled',
    hostsPlanFree1:'Free, 1 season', hostsPlanFreeAll:'Free, all seasons (linked)', hostsPlanTrial:'Trial ({days} days left)', hostsPlanPaid:'Paid',
    hostsDrawerTitle:'Owner & sign-in details', hostsOwnerAccount:'Owner account', hostsOwnerName:'Display name', hostsOwnerMethods:'Sign-in methods', hostsOwnerCreated:'Created', hostsOwnerLastSignIn:'Last sign-in', hostsOwnerOtherServers:'Other servers of this owner', hostsOwnerNoOtherServers:'None', hostsOwnerHistory:'Sign-in history (times, method & IP)', hostsOwnerNoHistory:'No sign-in events recorded yet.', hostsOwnerIpHash:'IP', hostsMethodGoogle:'Google', hostsMethodEmail:'Email code',
    agreement:'Host agreement', agreementAccepted:'accepted {date}', agreementNone:'not received yet', agreementNoneHint:'It arrives once the server is linked to a Hub account and its host has accepted it.', agreementNewOwner:'the present account has not accepted yet', agreementNoOwner:'no account is linked now', agreementFormer:'A former account of this computer accepted it. That evidence is in the CSV, under Host agreements at the end of this page.', agreementOpened:'Opened the text', agreementNotOpened:'Did not open the text', agreementOpenUnknown:'Not known whether the text was opened', agreementVersion:'Version', agreementReceived:'Received by the Hub', agreementUnknown:'This wording is not one the Hub knows', agreementLangs:{ en:'English', vi:'Vietnamese' }, agreementVias:{ google:'with Google sign-in', offline:'offline', 'command-line':'on the command line', update:'after an update' }, agreementsTitle:'Host agreements', agreementsHint:'Every acceptance the Hub received, also from deleted accounts. The records are never deleted.', agreementsCsv:'Download all (CSV)',
    hostsDisableAccount:'Disable account', hostsDisableAsk:'Disable this host account? Its link receipts and host links will be revoked so servers fall back to 1 season on next check (running games stay running).',
    hostsEnableAccount:'Re-enable account', hostsEnableAsk:'Re-enable this host account so its owner can link servers again on next sign-in?',
    hostsDeleteAccount:'Delete account', hostsDeleteAsk:'Permanently delete this host account? Encrypted email, display name, Google index, and links will be erased immediately so machines become unowned. The host agreement records stay as evidence.',
    hostsAuditTitle:'Hosts view & owner action audit log', hostsAuditEmpty:'No views or owner actions recorded yet.', hostsAuditViewed:'viewed hosts ({n} servers)', hostsAuditDisabled:'disabled account', hostsAuditEnabled:'re-enabled account', hostsAuditDeleted:'deleted account', hostsAuditCount:'{n} entries · latest {t}', hostsAuditMore:'Show {n} more', hostsAuditColTime:'Time', hostsAuditColAction:'Action', hostsAuditColDevice:'Device',
    donateTitle:'Host donation strip', donateHint:'Shown at the top of every host Admin Dashboard whenever enabled and at least one method is active (no hide button on host). Never issues a licence.', donateEnable:'Show donation strip on Admin Dashboard', donateQr:'Bank QR (PayOS)', donateTransfer:'Bank transfer', donateOther:'Other (Apple Pay, Google Pay, card via Stripe)', donateAmounts:'Suggested amounts (VND, comma-separated, min 10000)', donateTitleEn:'Strip title (EN)', donateTitleVi:'Strip title (VI)', donateMsgEn:'Strip message (EN)', donateMsgVi:'Strip message (VI)', donateBtnEn:'Button label (EN)', donateBtnVi:'Button label (VI)', donateThanksEn:'Thank-you text (EN)', donateThanksVi:'Thank-you text (VI)', donateBad:'Check donation settings: non-empty EN/VI texts (thank-you must not claim payment was received) and up to 10 integer VND amounts (10000–500000000).', donateOff:'OFF', donateOn:'ON', donationsListTitle:'Donations', noDonations:'No donations yet.', askDonation:'Delete this unpaid donation?', confirmDonationPaid:'Did you see this donation amount with this note on your bank statement?', donateStFailed:'Checkout failed', donateStRefunded:'Refunded', donateStandalone:'standalone',
    seasons:'Seasons', seasonsTitle:'Remote season switch', seasonsHint:'Control each realm remotely through the existing Ed25519-signed featurePolicy channel. Every change bumps the policy revision and is logged with before/after values.', seasonsTurnOffHint:'Turn off: running instances keep running until their next stop, restart, update, or crash, and cannot start again while off.', seasonsEmergencyHint:'Emergency stop: sends an in-game EN/VI notice, saves, then gracefully stops (never force-kills), and blocks starts like Turn off.', seasonsRev:'Policy revision', seasonsStatusOn:'ON', seasonsStatusOff:'Turned off', seasonsStatusEmergency:'Emergency stop', seasonsStatusExpired:'Expired (ON)', seasonsScope:'Scope', seasonsScopeGlobal:'All hosts (global)', seasonsScopeHosts:'Selected hosts', seasonsPickSearch:'Search hosts by name, machine ID, or season…', seasonsPickSelected:'{n} selected', seasonsPickClear:'Clear selection', seasonsPickEmpty:'No matching hosts.', seasonsOfflineTag:'not in current host list', seasonsReasonEn:'Reason (English, required)', seasonsReasonVi:'Reason (Vietnamese, required)', seasonsUntil:'Auto-expire until (optional ISO-8601 UTC)', seasonsUntilHint:'Leave empty for indefinite. Example: 2026-12-22T06:00:00Z', seasonsUntilPreview:'UTC: {utc} · Sydney: {syd}', seasonsUntilActive:'Active until', seasonsUntilExpired:'Expired at {utc} ({syd}) — realm is ON', seasonsUntilNone:'No auto-expiry (until turned back on)', seasonsBtnTurnOff:'Turn off', seasonsBtnEmergency:'Emergency stop', seasonsBtnTurnOn:'Turn back on', seasonsErrReasonEn:'Enter a non-empty English reason (max 300 characters).', seasonsErrReasonVi:'Enter a non-empty Vietnamese reason (max 300 characters).', seasonsErrHosts:'Select at least one valid host machine ID.', seasonsErrUntil:'Enter a future ISO-8601 UTC timestamp (e.g. 2026-12-22T06:00:00Z) or leave empty.', seasonsErrSave:'Could not update season switch.', seasonsWarnAuditPending:'Season switch is active, but the audit log flush is pending and will retry automatically.', seasonsWarnAuditError:'Could not load the full audit log. Existing or pending entries are shown where available.', seasonsConfirmTitle:'Confirm emergency stop: {season}', seasonsConfirmWarn:'This sends an in-game EN/VI notice, saves player data, performs a graceful stop (never force-kill), and keeps the realm blocked from starting until turned back on or expired.', seasonsConfirmSeason:'Season', seasonsConfirmScope:'Scope', seasonsConfirmHostsCount:'{n} selected host(s)', seasonsConfirmReasonEn:'Reason (EN)', seasonsConfirmReasonVi:'Reason (VI)', seasonsConfirmUntil:'Until', seasonsConfirmAction:'Confirm emergency stop', seasonsConfirmCancel:'Cancel', seasonsAuditTitle:'Season switch audit log', seasonsAuditEmpty:'No season switch changes recorded yet.', seasonsAuditColTime:'Time', seasonsAuditColActor:'Device', seasonsAuditColSeason:'Season', seasonsAuditColAction:'Action', seasonsAuditColRev:'Rev', seasonsAuditColDiff:'Before → After', seasonsActionTurnOff:'Turn off', seasonsActionEmergency:'Emergency stop', seasonsActionTurnOn:'Turn back on', seasonsUnknownHost:'(unnamed server)', seasonsRuleCurrent:'Current rule' },
  vi: { console:'Quản lý HNMO', pendingRequests:'Yêu cầu giấy phép đang chờ', pendingReports:'Báo lỗi đang chờ', menu:'Các mục', trustHint:'Mỗi lần đăng nhập, trình duyệt được tin cậy thêm 365 ngày. Xóa một trình duyệt để hủy tin cậy và đăng xuất trình duyệt đó.', active:'Đang hoạt động', expired:'Đã hết hạn', unbound:'Bất kỳ máy nào', noExpiry:'Không hết hạn', setupTitle:'Lần đầu: đặt cách đăng nhập', setupHint:'Dán khoá hub (HUB_KEY trong cài đặt site) để chứng minh là anh, rồi chọn mật khẩu khu quản lý. Chỉ hỏi một lần.', hubKey:'Khoá hub (HUB_KEY)', newPassword:'Mật khẩu mới (12 ký tự trở lên)', again:'Nhập lại mật khẩu', setupSave:'Lưu', differ:'Hai mật khẩu khác nhau hoặc ngắn hơn 12 ký tự.', appTitle:'Thêm khu quản lý vào app xác thực', appHint:'Trong Google Authenticator hoặc Microsoft Authenticator: thêm tài khoản, chọn "Nhập khoá thiết lập", đặt tên HNMO console, gõ khoá bên dưới (theo thời gian). Rồi gõ mã 6 số app hiện ra.', appKey:'Khoá:', appLink:'hoặc mở link này trên điện thoại', password:'Mật khẩu', code:'Mã 6 số từ app xác thực (trình duyệt mới)', signIn:'Đăng nhập', wrong:'Sai mật khẩu hoặc mã.', wait:'Thử quá nhiều lần; đợi một giờ.', signOut:'Đăng xuất',
    kindPlan:'Gói', kindAddon:'Mua thêm', kindTrial:'Dùng thử miễn phí', bMonth:'Theo tháng', bYear:'Theo năm', bLifetime:'Mua một lần, vĩnh viễn', bOnce:'Mua một lần', aPlayers:'Thêm người chơi', aUpgrade:'Nâng lên gói khác', aMove:'Chuyển sang máy khác', aSecond:'Máy thứ hai', aFeature:'Gói tính năng', pkgFeatures:'Tính năng', pkgId:'Mã (chữ, số, gạch ngang)', pkgKind:'Loại', pkgName:'Tên', pkgDesc:'Mô tả', pkgPlayers:'Người chơi cùng lúc', pkgBilling:'Cách trả tiền', pkgOrder:'Thứ tự (nhỏ trước)', seasonsLabel:'Season:', 'season-s6':'Season 6.3', 'season-s9':'Season 9', 'season-classic':'Classic 0.97d', 'season-arena':'Arena', pkgActive:'Đang bán', pkgHighlight:'Nổi bật', addonKind:'Mua thêm để', addPlayers:'Số người chơi thêm', upgradeTo:'Nâng lên gói', priceVnd:'VND (số đồng)', priceAud:'AUD (đô la, vd 19.90)', priceUsd:'USD (đô la, vd 12.50)', addPackage:'Thêm gói', removePackage:'Xoá gói này', removePackageAsk:'Xoá gói này? Gói sẽ mất khi anh bấm Lưu.', stripeLive:'Thanh toán thẻ: sẵn sàng (đã có khoá thật).', stripeTest:'Thanh toán thẻ: đang dùng khoá thử (không mất tiền thật).', stripeOff:'Thanh toán thẻ: chưa có khoá Stripe (đặt STRIPE_SECRET_KEY và STRIPE_WEBHOOK_SECRET trong cài đặt site rồi deploy).', webhookIs:'Địa chỉ webhook:', stripeMin:'Stripe không nhận thanh toán thẻ dưới khoảng 0,50 AUD hoặc USD, nên thử bằng tiền thật không thể chỉ 1-2 cent.', payosOn:'Đã lưu khoá PayOS', payosOff:'PayOS: chưa có khoá, nút PayOS đang ẩn', payosSite:'Khoá PayOS đang đặt trong cài đặt site', payosHint:'Dán ba khoá từ kênh PayOS của anh (Client ID, API Key, Checksum Key) rồi lưu. Khoá được lưu mã hoá và không hiện lại. Điền địa chỉ webhook bên dưới vào PayOS.', invalidPayos:'Không lưu được khoá PayOS. Kiểm tra lại ba giá trị.', pickBank:'Chọn ngân hàng',
    pkgIdAuto:'(tự đặt theo tên nếu để trống)', aFolders:'Thêm folder server', addFolders:'Số folder thêm', playersShort:'người chơi', daysShort:'ngày', stFree:'Miễn phí', stOff:'Tắt', stOn:'Đang bán', stNoPrice:'Chưa có giá', stHidden:'Đang ẩn (cổng tính năng/ngắt khẩn)', newPackage:'Gói mới', pricesTitle:'Giá', pricesHint:'Điền giá ở tiền tệ nào cũng được; để trống là không bán bằng tiền tệ đó. Stripe nhận thẻ từ khoảng 0,50 AUD hoặc USD. VND dành cho chuyển khoản (PayOS, VietQR).', advanced:'Nâng cao (mã, thứ tự)', copyPackage:'Nhân bản', statsLine:'{on} đang bán · {none} chưa có giá · {off} đang tắt', previewTitle:'Người mua thấy gì', previewHint:'Trang Gói server (/server-plan) của mọi server hiện đúng danh sách này sau khi anh bấm Lưu.', previewPlans:'Gói', previewExtras:'Mua thêm', previewNone:'Chưa gói nào được bán: hãy đặt giá cho một gói.', unsaved:'Có thay đổi chưa lưu', 'tpl-month':'Gói theo tháng', 'tpl-year':'Gói theo năm', 'tpl-lifetime':'Gói vĩnh viễn', 'tpl-players':'Thêm người chơi', 'tpl-folders':'Thêm folder server', 'tpl-second':'Máy thứ hai', 'tpl-upgrade':'Nâng cấp gói', 'tpl-move':'Chuyển sang máy khác', 'tpl-feature':'Mua thêm gói tính năng', createFromTemplate:'Tạo', newPackageTitle:'Tạo gói mới từ mẫu:', ready:'sẵn sàng', notReady:'chưa cài', paymentTitle:'Cách thanh toán',
    featuresTitle:'Cổng tính năng thương mại', featuresHint:'Khi TẮT (mặc định), mọi tính năng đều mở miễn phí VÀ các gói mua thêm tính năng bị ẩn khỏi cửa hàng. Ngắt khẩn cấp bên dưới LUÔN có hiệu lực.', featuresTurnOn:'Bật cổng tính năng', featuresTurnOff:'Tắt cổng tính năng', featuresOn:'đang BẬT', featuresOff:'đang TẮT', featuresOnNote:'Đang BẬT: gói thương mại cần có gói tính năng đã ký hoặc bật riêng cho từng máy.', featuresOffNote:'Đang TẮT (mặc định): mọi tính năng dùng tự do và gói mua thêm tính năng tự động ẩn với người mua.', killSwitchTitle:'Ngắt khẩn cấp toàn hệ thống (luôn hoạt động)', killSwitchHint:'Tích chọn hoặc nhập mã tính năng phụ để tắt ngay trên TẤT CẢ server và tự ẩn gói mua thêm tương ứng.', killCustomLabel:'Mã tính năng phụ cần tắt thêm (phân cách dấu phẩy, vd ultimate-autoplay:boss-alerts)', killSave:'Lưu ngắt khẩn cấp',
    hostOverridesTitle:'Bật/tắt tính năng riêng cho máy này', hostEnable:'Ép BẬT', hostDisable:'Ép TẮT', hostNote:'Ghi chú', hostSave:'Lưu thiết lập máy', hostReset:'Xoá thiết lập riêng',
    hostLicensedFeatures:'Tính năng đã cấp', hostEffectiveFeatures:'Đang bật thực tế', hostDisabledFeatures:'Đang chặn', issueFeatures:'Tính năng thương mại',
    pickNone:'Chưa chọn tính năng', pickCount:'Đã chọn {n}', pickOther:'Mã khác (ít khi cần)', pickOff:'Công tắc tính năng đang tắt, nên mọi host vẫn đang có đủ tính năng.',
    grantTitle:'Cấp gói cho host', grantHint:'Tick một hoặc nhiều host, chọn gói rồi bấm nút. Host vừa gửi yêu cầu sẽ tự nhận trong vòng một giờ; yêu cầu đã gửi quá 6 giờ có thể mất tới một ngày. Bản 1.0.8 chưa tự lấy được giấy phép khi chưa có yêu cầu: host đó bấm "Gửi yêu cầu" một lần ở trang Gói server.',
    grantHosts:'1. Host', grantPackage:'2. Gói', grantCustom:'Tự chọn số', grantAllShown:'Tick hết danh sách đang hiện', grantNoneShown:'Bỏ tick hết', grantRealOnly:'Ẩn máy thử', grantAsked:'đang xin giấy phép', grantNow:'đang có', grantFree:'miễn phí, 10 người', grantPlayersN:'{n} người', grantUntil:'đến {d}', grantForever:'không hết hạn', grantFolders:'Số folder server', grantSeasons:'Season', grantButton:'Cấp cho {n} host', grantPick:'Hãy tick host trước', grantAsk:'Cấp gói này cho {n} host?', grantLess:'Các host này sẽ nhận ÍT HƠN đang có:', grantAccounts:'Tài khoản Google hoặc email sẽ nhận:', grantNoAccount:'chưa liên kết tài khoản, host phải bấm Xin gói', grantOtherAccount:'giấy phép thuộc tài khoản khác với tài khoản đang liên kết, host phải bấm Xin gói', grantGiven:'Đã cấp', grantWaiting:'Đã lưu. Bản 1.0.8: host bấm "Gửi yêu cầu" một lần, rồi "Kiểm tra ngay"', grantChanged:'giấy phép vừa đổi (host mới mua thêm?), chưa sửa gì, xem lại rồi bấm lần nữa', grantBad:'Chưa cấp được', grantCheck:'Kiểm tra lại số người, ngày hết hạn và Season.', grantUnnamed:'Server chưa đặt tên', grantManual:'Cấp bằng mã máy (cho máy không có trong danh sách)',
    directoryTitle:'Danh sách server công khai (link /j)', directoryEmpty:'Chưa có server nào đăng ký.', directoryBlock:'Chặn', directoryUnblock:'Bỏ chặn', directoryRemove:'Xoá', directoryBlocked:'Đã chặn',
    limitsTitle:'Một folder mỗi máy', limitsHint:'Một licence chạy một folder server trên một máy; gói Thêm folder cho phép nhiều hơn. Các máy miễn phí cùng một địa chỉ công cộng cũng bị cắm cờ.', limitsTurnOn:'Bật', limitsTurnOff:'Tắt', limitsOn:'đang bật', limitsOff:'đang tắt', limitsOnNote:'Bật: server giữ một chỗ cho mỗi folder trên máy của nó; folder thứ hai không có người chơi cho tới khi có chỗ trống.', limitsOffNote:'Tắt khi đang test: ai cũng chạy bao nhiêu folder tùy ý. Hub vẫn ghi nhận và cắm cờ.', flagsTitle:'Cờ (để anh xem xét, không có gì bị chặn tự động)', flagFolders:'{machine}: chạy {count} folder, được phép {allowed}', flagAddress:'{count} máy miễn phí dùng chung địa chỉ công cộng {code}', flagAside:'Bỏ qua', noFlags:'Không có cờ.', reportsTitle:'Server gửi gì và khi nào', reportsHint:'Server tự gửi các báo lỗi mà host đã chuyển tiếp, và một báo cáo hằng tuần. Mỗi câu trả lời của hub báo cho server các con số này.', bugHours:'Số giờ giữa hai lần gửi báo lỗi (mỗi folder server)', bugsPerDay:'Số báo lỗi mỗi ngày (mỗi máy)', weeklyMinDays:'Số ngày giữa hai báo cáo tuần (mỗi folder server)', reportsBad:'Dùng số nguyên: giờ 1–168, báo lỗi 1–200, ngày 1–30.',
    'grp-trial':'Dùng thử', 'grp-month':'Gói theo tháng', 'grp-year':'Gói theo năm', 'grp-lifetime':'Gói vĩnh viễn', 'grp-addon':'Mua thêm', pkgCount:'gói', delete:'Xoá', swipeHint:'Vuốt sang trái (hoặc kéo chuột) để xoá một mục.', askMachine:'Xoá máy này khỏi hub? Máy sẽ hiện lại nếu nó báo cáo lần nữa.', askRequest:'Xoá yêu cầu này? Tệp đã cấp vẫn còn.', askOrder:'Xoá đơn chưa trả tiền này?', reload:'Làm mới',
    commerce:'Gói server', orderReview:'Đơn thử nghiệm cũ', commerceHint:'Bấm vào từng gói để sửa. Điền giá ở tiền tệ nào cũng được; gói không có giá thì không bán, gói dùng thử miễn phí. Lưu xong, trang Gói server (/server-plan) của mọi server cập nhật theo. Gói tự được ký khi thanh toán được xác nhận.', shopOrders:'Đơn hàng', bankTitle:'Chuyển khoản ngân hàng (VietQR)', bankHint:'Tài khoản nhận chuyển khoản thường: server hiện mã VietQR có sẵn số tiền và nội dung của đơn. Bấm "Đã nhận tiền" khi thấy tiền trong sao kê; đơn chưa trả quá 7 ngày tự hết hạn.', bankBin:'Ngân hàng', bankAccount:'Số tài khoản', bankName:'Tên chủ tài khoản', bankPrefix:'Nội dung bắt đầu bằng', bankClear:'Xoá', markPaid:'Đã nhận tiền', cancelOrder:'Huỷ', confirmPaid:'Anh đã thấy đúng số tiền với nội dung này trong sao kê chưa?', noShopOrders:'Chưa có đơn nào.', 'st-pending':'Chờ thanh toán', 'st-awaiting-transfer':'Chờ chuyển khoản', 'st-paid':'Đã trả tiền', 'st-issued':'Đã cấp gói', 'st-refunded':'Đã hoàn tiền · đã thu hồi', 'st-failed':'Đã trả · không có gì để đổi', 'st-paid-needs-review':'Đã nhận tiền · cần anh quyết (mặc định hoàn tiền thủ công)', 'st-cancelled':'Đã huỷ', 'st-expired':'Hết hạn, chưa trả', invalidBank:'Kiểm tra ngân hàng: mã BIN 6 số, số tài khoản, tên chủ tài khoản viết hoa.', invalidPackages:'Không lưu được. Kiểm tra các trường và đảm bảo mỗi mã gói là duy nhất.', commerceUnavailable:'Không tải được danh sách Gói server.', paid:'Đã xác minh thanh toán thử', review:'Có hoàn tiền hoặc tranh chấp, cần kiểm tra',
    orderStatus:'Trạng thái', allOrders:'Mọi trạng thái', orderFrom:'Từ ngày (giờ Sydney)', orderTo:'Đến ngày (giờ Sydney)',
    pendingOrder:'Đang chờ thanh toán thử', filterOrders:'Lọc đơn', resetOrders:'Xóa bộ lọc', exportOrders:'Tải CSV theo bộ lọc',
    ordersLoading:'Đang tải đơn thử nghiệm…', ordersUnavailable:'Không tải được đơn thử nghiệm.', ordersInvalid:'Nhập khoảng ngày hợp lệ theo giờ Sydney.',
    noOrders:'Không có đơn thử nghiệm nào khớp bộ lọc.', previousOrders:'Trang trước', nextOrders:'Trang sau', orderPage:'Trang',
    hosts:'Server', real:'Server thật', test:'Máy test', setups:'Cài đặt lần đầu', requests:'Yêu cầu giấy phép', licences:'Giấy phép', bugs:'Báo lỗi', security:'Bảo mật',
    lastSeen:'Báo cáo gần nhất', licence:'Giấy phép', version:'Phiên bản', players:'Người chơi (cao nhất / giới hạn)', accounts:'Tài khoản / nhân vật', health:'Sập / lỗi tuần này', files:'File', features:'Tính năng',
    none:'Chưa có.', free:'miễn phí (10 người)', issue:'Cấp giấy phép', decline:'Từ chối', revoke:'Thu hồi', undo:'Trả lại', deleteLicence:'Xoá giấy phép', deleteLicenceAsk:'Xoá toàn bộ IP đã lưu của giấy phép này (nhân bản, giới hạn, cài đặt, server, cập nhật, IP đăng nhập gắn với máy/giấy phép)? Bản ghi giấy phép và trạng thái thu hồi vẫn được giữ nguyên.', deleteMachine:'Xoá máy', deleteMachineAsk:'Xoá máy này và xoá toàn bộ IP đã lưu của nó (nhân bản, giới hạn, cài đặt, server, cập nhật và IP đăng nhập gắn với máy)?', name:'Tên', contact:'Liên lạc', asked:'Số người xin', note:'Ghi chú', machine:'Mã máy', expires:'Ngày cuối (trống: không hạn)', maxPlayers:'Số người cùng lúc', bind:'Chỉ máy này',
    open:'đang chờ', issued:'đã cấp', declined:'đã từ chối', withdrawn:'đã thu hồi', copy:'Copy file', copied:'Đã copy', pending:'báo lỗi chờ được chuyển thành issue mỗi ngày', openIssues:'Mở danh sách issue',
    searchList:'Tìm…', showMore:'Xem thêm', noMatch:'Không có kết quả.', showPublicKey:'Xem khóa công khai', signsNewest:'mới nhất', lastSeenAt:'dùng lần cuối', fullAgent:'Chi tiết trình duyệt', thisDevice:'trình duyệt này',
    makeKey:'Tạo khóa giấy phép', keyMade:'Đã có khóa giấy phép', keyHint:'Đưa public key này cho Claude để đặt vào HNMO (licence-pub.pem), một lần:', relKeyTitle:'Khóa ký bản phát hành', relKeyHint:'Ký mọi bản HNMO (danh sách toàn vẹn và manifest cập nhật). Khóa được tạo ở đây và không bao giờ rời hub: workflow đóng gói nhờ hub ký. Đưa public key và mã khóa này cho Claude để đặt vào HNMO, một lần:', makeRelKey:'Tạo khóa ký bản phát hành', relKeyMade:'Đã có khóa ký bản phát hành', relKeyId:'Mã khóa', replaceRelKey:'Thay khóa ký bản phát hành', replaceRelKeyAsk:'Thay khóa ký bản phát hành? Các bản HNMO chỉ biết khóa cũ sẽ không tin các bản được ký bằng khóa mới.', relSigns:'Các lần ký gần nhất', noRelSigns:'Chưa ký lần nào.', devices:'Trình duyệt tin cậy', forget:'Xóa', thisOne:'trình duyệt này', saved:'Xong.', grace:'vượt giới hạn từ', uptime:'Chạy', os:'Hệ điều hành', integrity:{ok:'nguyên vẹn', modified:'BỊ SỬA', unsigned:'bản chưa ký', unknown:'chưa rõ'},
    host:'Chủ server', system:'Hệ thống', game:'Game', place:'IP và nơi gần nhất', placeGuess:'thành phố chỉ là ước đoán theo IP', defaultName:'tên mặc định', withdrawnMoved:'đã chuyển máy', withdrawnRefunded:'đã hoàn tiền', withdrawnDisputed:'tranh chấp', computers:'Các máy đã thấy', cloneFlagged:'nghi nhân bản (chỉ gắn cờ)', manyOk:'cho phép nhiều máy', sentTimes:'lần gửi', oldId:'mã cũ',
    legacyCutoverTitle:'Mốc ngừng dùng mã máy cũ (UTC)', legacyCutoverUnset:'Chưa đặt (tự ghi UTC ở heartbeat đầu tiên hoặc lưu bên dưới)', legacyCutoverHint:'Chỉ các giấy phép cấp trước mốc UTC này (và chưa thu hồi mã cũ) mới được chuyển một lần từ mã tên máy cũ. Mọi giấy phép cấp mới bắt buộc mã máy 16 ký tự hex.', legacyCutoverSave:'Lưu mốc', legacyCutoverBad:'Nhập thời gian ISO UTC hợp lệ, vd 2026-12-20T00:00:00Z.', concurrentBootsFlag:'trùng phiên chạy (boot ID)', activeBoots:'Phiên chạy đang hoạt động (2.5h)', allowedBoots:'Phiên chạy (đang chạy/cho phép)', sharedFlagged:'cảnh báo dùng nhiều máy (chỉ gắn cờ)', legacyRetiredLabel:'đã ngừng mã cũ', parentLicence:'Giấy phép gốc', revokeExtras:'Thu hồi gói trả phí (giữ Miễn phí 10)', withdrawnExtras:'đã thu hồi gói trả phí (Miễn phí 10)', resetClientKey:'Đặt lại khoá heartbeat', resetClientKeyAsk:'Xoá khoá heartbeat đã ghim của máy {machine} trên giấy phép này? Lần heartbeat tiếp theo từ máy đó sẽ ghim khoá mới.',
    testTitle:'Thử bản mới trước', testHint:'Bản mới đến người thử trước. Mọi người khác và trang tải vẫn dùng bản cũ cho đến khi bạn bấm "Phát hành cho mọi người", kể cả khi chưa có người thử. Chọn người thử ở mục Server (chỉ host đã liên kết).', testNone:'Không có bản nào đang chờ.', stepLeft:'Còn một bước: HNMO {v} đã được phát hành ở đây, nhưng phần kiểm tra cập nhật của các host vẫn báo {o}. Công việc "HNMO release to everyone" được chạy bằng tay: hãy nhờ Main chạy.', stepNewer:'HNMO {v} đang được phát hành ở đây, nhưng phần kiểm tra cập nhật của các host vẫn báo bản mới hơn là {o}. Việc quay lại ở đó làm bằng tay: hãy nhờ Main thu hồi {o}.', stepNothing:'chưa có bản nào', stepDone:'Xong: phần kiểm tra cập nhật của các host đã báo HNMO {v}.', stepUnknown:'HNMO {v} đã được phát hành ở đây. Lúc này chưa kiểm tra được phần kiểm tra cập nhật của các host đã báo bản này chưa.', stepAgain:'Kiểm tra lại', testWaits:'Đang chờ bạn:', testStored:'lưu lúc', testOnTest:'{n} trên {total} người thử đang chạy', testNoTesters:'Chưa chọn người thử', testTesters:'Người thử', testNotLinked:'đã hết liên kết: nhận bản công khai', testNotSeen:'chưa thấy', testRelease:'Phát hành cho mọi người', testWithdraw:'Thu hồi', testReleaseAsk:'Phát hành HNMO {v} cho mọi người ngay? Mọi host sẽ nhận được.', testWithdrawAsk:'Thu hồi HNMO {v}? Người thử sẽ không được mời cập nhật nữa, và phiên bản này không thể thử hay phát hành bằng nút này lần nữa.', testReleased:'đã phát hành cho mọi người', testWithdrawn:'đã thu hồi', testLog:'Nhật ký', testLogStored:'đã lưu làm bản thử', testLogOn:'thêm người thử', testLogOff:'bỏ người thử', testerOn:'Cho host này thử bản mới', testerOff:'Ngừng thử trên host này', testerBadge:'Người thử', testNoMac:'chưa có tệp macOS', testErrHeld:'Bản phát hành đang bị giữ sau khi bạn quay lại hoặc gỡ bản. Hãy bấm "Bật lại tự đăng bản mới" bên dưới trước.', testErrFiles:'Tệp trên kho không phải tệp đã thử, hoặc bị thiếu. Chưa phát hành gì.', testErrBusy:'Kho lưu trữ không trả lời. Chưa phát hành gì; hãy thử lại sau một phút.', testErrGone:'Bản này không còn chờ nữa.', testErrLink:'Chỉ host đã liên kết với tài khoản Hub mới làm người thử được.',
    ownOn:'Đây là máy của tôi', ownOff:'Không còn là máy của tôi', ownBadge:'Máy của tôi', ownOnHint:'Máy của tôi: chạy cùng lúc bao nhiêu thư mục HNMO cũng được, và dùng mọi chức năng không cần đăng nhập Google (từ HNMO 1.0.9).', ownAsk:'Đánh dấu đây là máy của bạn? Máy này sẽ chạy cùng lúc bao nhiêu thư mục HNMO cũng được và dùng mọi chức năng không cần đăng nhập Google. Server biết việc này ở lần hỏi Hub tiếp theo.', noMuName:'(server chưa có tên)', noHost:'chưa điền chủ server', markTest:'Đây là máy test', markReal:'Đây là server thật', allTest:'Đánh dấu tất cả máy ở đây là máy test', allTestAsk:'Đánh dấu tất cả những máy này là máy test của anh?', details:'Chi tiết', firstSetup:'Cài đặt lần đầu', noReport:'chưa có báo cáo tuần', latestTitle:'Bản HNMO mới nhất', latestHint:'Phiên bản được đưa cho các server HNMO (admin panel của họ hiện kèm nút Cập nhật). Build trước: workflow đóng gói tự đưa mỗi phiên bản lên kho cập nhật. Để trống phiên bản: không đưa bản nào. Link tải có thể để trống (dùng HNMO.zip của phiên bản đó trên kho cập nhật).', latestTag:'Phiên bản (1.0.0)', latestHeld:'Đang giữ theo ý anh: workflow đóng gói không thể đưa bản mới lên cho tới khi anh bật lại. Phiên bản cao nhất từng được đưa là ', latestResume:'Bật lại tự đăng bản mới', latestResumed:'Đã bật lại.', latestHeldSaved:'Đã lưu. Tự đăng bản mới đang bị giữ cho tới khi anh bật lại.', latestUrl:'Link tải trọn bộ (không bắt buộc)', latestNotes:'Ghi chú', save:'Lưu', machineId:'Mã máy', plugins:'plug-in', reportsSent:'báo lỗi', none2:'Không có máy test.',
    stats:'Thống kê', notifications:'Thông báo', turnOnPush:'Bật thông báo', sendTestPush:'Gửi thông báo thử', pushOff:'Chưa đặt khoá push (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT) trên site.', pushReady:'Thông báo đẩy sẵn sàng.', pushNeedHttps:'Thông báo đẩy cần HTTPS và trình duyệt hỗ trợ.', pushIosHint:'iPhone / iPad: cần iOS 16.4+ và thêm trang quản lý này vào Màn hình chính từ Safari.', pushDevices:'Thiết bị nhận thông báo', pushNone:'Chưa có thiết bị nào.', crashThreshold:'Ngưỡng cảnh báo sập tuần (số lần sập)', statsActive:'Máy đang chạy', statsSilent:'Im lặng (14+ ngày)', statsAbandoned:'Ngừng hẳn (60+ ngày)', statsPeak:'Người chơi cao nhất', statsUptime:'Tổng giờ chạy', statsCountries:'Theo quốc gia', statsOs:'Theo hệ điều hành', statsVersions:'Theo phiên bản', statsSources:'Nguồn biết đến', statsNewWeek:'Máy mới theo tuần', statsDownloads:'Lượt tải theo nguồn', statsGatedDownloads:'Lượt tải server (đã đăng nhập, theo ngày)', statsGatedTotal:'Tổng lượt tải đã đăng nhập', statsHosts:'Thời gian chạy từng máy', statsRunDays:'ngày',
    statsViewServers:'Server', statsViewGrowth:'Tăng trưởng hệ thống', statsCallNote:'Mỗi server gửi 1 báo cáo mỗi 48 giờ (~15 lượt/tháng). Trang này chỉ gọi 1 lần khi mở.', statsAtLastReport:'Người chơi lúc báo cáo cuối', statsLastReportTime:'Báo cáo cuối', statsNoReportYet:'Chưa có báo cáo',
    statsPartSummary:'Tổng quan & server', statsPartCharts:'Biểu đồ người chơi & đăng nhập', statsPartHealth:'Sức khoẻ & cảnh báo', statsPartDist:'Lượt tải & phân bố',
    statsPartTestBots:'Bot thử', statsBotLevel:'Cấp {n}', statsBotNoFindings:'Không có lỗi', statsBotFinding:'{msg} · ×{count} ({first} → {last})', botFindings:{ 'Merchant did not open':'Người bán không mở cửa hàng', 'No winner (timeout)':'Hoà (hết giờ)', 'Bot died':'Bot bị hạ', 'Skill failed':'Dùng chiêu thất bại', 'Stuck in safe zone':'Kẹt trong vùng an toàn' },
    statsAllSeasons:'Tất cả season', statsStatusActive:'Đang chạy', statsStatusSilent:'Im lặng 14+ ngày', statsStatusAbandoned:'Ngừng hẳn 60+ ngày', statsUptime14:'Hoạt động 14 ngày',
    statsTrendTitle:'Biểu đồ người chơi', stats24h:'24 giờ', stats7d:'7 ngày', stats30d:'30 ngày', statsHeatmapTitle:'Bản đồ nhiệt tuần 7×24', statsSeasonSplit:'Tỉ lệ theo Season', statsLogins7d:'Đăng nhập & nhân vật mới (7 ngày)',
    statsCrashes:'Số lần sập', statsRestarts:'Khởi động lại', statsBackupsOk:'Sao lưu ổn', statsNoWarnings:'Không có cảnh báo.', statsWarnCrashes:'{n} lần sập', statsWarnBackup:'Sao lưu lỗi', statsWarnSilent:'Im lặng {n} ngày',
    statsGrowthNewWeek:'Mới tuần này', statsGrowthDownloads:'Tổng lượt tải', statsGrowthActiveRate:'Tỉ lệ hoạt động', statsGrowth12w:'Máy mới & lượt tải 12 tuần', statsFunnel:'Vòng đời server',
    statsColTime:'Giờ / Ngày', statsColPlayers:'Người chơi', statsColPeak:'Cao nhất', statsColAvg:'Trung bình', statsColLogins:'Đăng nhập', statsColNewChars:'Nhân vật mới', statsColDay:'Thứ', statsColNewHosts:'Máy mới', statsColDownloads:'Lượt tải', statsColStage:'Giai đoạn', statsColCount:'Số lượng', statsColSeason:'Season', statsColHosts:'Server',
    statsChartHint:'Dùng phím Tab / Enter vào cột hoặc ô để nghe số liệu chi tiết.', statsViewData:'Xem số liệu', statsTzNote:'Múi giờ: giờ Sydney', statsActiveSummary:'{a} đang chạy · {s} im lặng · {ab} bỏ hẳn', statsUptimeHoursFmt:'chạy {h} giờ', statsUnnamedShort:'Chưa đặt tên ({id})', statsDaysMon:'T2', statsDaysTue:'T3', statsDaysWed:'T4', statsDaysThu:'T5', statsDaysFri:'T6', statsDaysSat:'T7', statsDaysSun:'CN',
    downloads:'Tải xuống', downloadsTitle:'Quản lý Tải xuống & Tự động cập nhật', downloadsHint:'Bật hoặc tắt các gói tải công khai và kiểm tra cập nhật tự động của server trên hnmo.au.', downloadsCacheNote:'Các đường dẫn đã sao chép trước khi tắt công tắc vẫn có thể hoạt động cho đến khi hết hạn cache.', downloadsEdgeNote:'Mỗi thay đổi sẽ xóa cache Netlify CDN ngay lập tức (latest, download-policy); dữ liệu công khai tự hết hạn trong tối đa 60 giây. Manifest và chữ ký client luôn được giữ mở.', downloadsOn:'Đang BẬT', downloadsOff:'Đang TẮT', downloadsMasterOff:'Đang TẮT (công tắc chính TẮT)', downloadsMacosComingSoon:'Đang TẮT · macOS version coming soon', downloadsMacosComingSoonHint:'macOS version coming soon — Phiên bản hiện tại chưa có gói macOS; /download?os=macos trả về 503 và cập nhật tự động macOS vẫn giữ ở bản có macOS trước đó cho đến khi có tệp macOS.', downloadsTurnOn:'Bật', downloadsTurnOff:'Tắt', downloadsUpdatedAt:'Thay đổi gần nhất', downloadsAuditTitle:'Lịch sử bật/tắt gần nhất', downloadsAuditEmpty:'Chưa có thay đổi công tắc nào được ghi nhận.', downloadsAuditDevice:'Thiết bị', downloadsAuditNoDiff:'Không có công tắc nào thay đổi giá trị', downloadsClientTitle:'Tải client game (HNMO-client.zip)', downloadsClientHint:'Điều khiển /download?os=client và client_url trong /api/latest. Không bao giờ chặn client-manifest hoặc client-signature.', downloadsServerTitle:'Gói server & bản đầy đủ (HNMO.zip / công tắc chính)', downloadsServerHint:'Điều khiển /download?os=all (HNMO.zip), html_url trong /api/latest và là công tắc chính cho toàn bộ gói server theo hệ điều hành bên dưới.', downloadsWindowsTitle:'Gói server Windows', downloadsWindowsHint:'Điều khiển /download?os=windows và /download mặc định.', downloadsMacosTitle:'Gói server macOS', downloadsMacosHint:'Điều khiển /download?os=macos và /download?os=mac.', downloadsLinuxTitle:'Các gói server Linux', downloadsLinuxHint:'Điều khiển /download?os=linux, deb, linux-tar, linux-arm64 và linux-arm64-tar.', downloadsMacosClientTitle:'Client macOS (.dmg)', downloadsMacosClientHint:'Mặc định TẮT (Sắp ra mắt cho đến khi có .dmg 1.1.0). Điều khiển macos_client_available trong /api/latest.', downloadsIosTitle:'Ứng dụng iOS', downloadsIosHint:'Mặc định TẮT (Sắp ra mắt — người chơi có thể chơi qua Web Game trên Safari). Điều khiển ios_available trong /api/latest.', downloadsAndroidTitle:'Ứng dụng Android', downloadsAndroidHint:'Mặc định TẮT (Sắp ra mắt — người chơi có thể chơi qua Web Game trên Chrome). Điều khiển android_available trong /api/latest.', downloadsComingSoonBadge:'Đang TẮT · Sắp ra mắt', downloadsAutoUpdatesTitle:'Tự động cập nhật (/api/update-check & /api/update-file)', downloadsAutoUpdatesHint:'Khi TẮT, POST /api/update-check trả HTTP 200 { available: false, limits, featurePolicy } để server tự xoá thông báo cập nhật sạch sẽ thay vì báo lỗi 404/refused, và /api/update-file bị chặn.', downloadsStatusUrl:'Endpoint trạng thái công khai', downloadsError:'Không lưu được công tắc tải xuống.', downloadsAnalyticsTitle:'Thống kê lượt tải xuống', downloadsAnalyticsLoading:'Đang tải số liệu lượt tải…', downloadsAnalyticsEmpty:'Chưa có dữ liệu lượt tải nào.', downloadsAnalyticsError:'Không tải được thống kê lượt tải.', downloadsAnalyticsTotal:'Tổng cộng', downloadsAnalyticsToday:'Hôm nay', downloadsAnalyticsServer:'Server', downloadsAnalyticsClient:'Client', downloadsAnalyticsByOs:'Theo hệ điều hành (Tổng / Hôm nay)', downloadsAnalyticsTopVersions:'Phiên bản tải nhiều', downloadsAnalyticsNoVersions:'Chưa có lượt tải theo phiên bản.', downloadsAnalyticsVersion:'Phiên bản', downloadsAnalyticsRefresh:'Làm mới', downloadsAnalyticsUpdated:'Cập nhật',
    hvr:'HVR', hvrTitle:'HNMO VPS Remote (HVR) — Tải gói & Tự động cập nhật', hvrHint:'Tải các gói HVR trực tiếp từ bucket Cloudflare R2 riêng (hnmo-hvr) và quản lý phiên bản tự động đẩy xuống các máy đang dùng HVR.', hvrCurrent:'Phiên bản HVR hiện tại', hvrNone:'Chưa có bản phát hành HVR nào được đăng. GitHub OIDC (dktx, environment hvr-release) sẽ tự ký bằng khoá HVR, hoặc nhập version đã upload bên dưới.', hvrDownloadExe:'Tải HVR.exe (File đơn Windows chạy ngay)', hvrDownloadZip:'Tải HVR-Windows-x64.zip (Trọn bộ Windows: HVR.exe + Server/Web)', hvrDownloadLinux:'Tải HVR-linux-control-plane.tar.gz (Gói Linux VPS)', hvrDownloadsTitle:'Gói tải trên Cloudflare R2', hvrEndpointLabel:'Link kiểm tra cập nhật tự động', hvrKeyLabel:'Khoá ký Ed25519 riêng cho HVR', hvrAuthLabel:'Xác thực phát hành CI', hvrAuthOidc:'Chỉ dùng GitHub OIDC (nguyentuanphu/dktx, environment hvr-release)', hvrStorageLabel:'Kho Cloudflare R2 (bucket hnmo-hvr qua HVR_UPDATES_URL)', hvrNotConfigured:'Site chưa cấu hình biến môi trường HVR_UPDATES_URL.', hvrNoRelKey:'Tự tạo khi dùng lần đầu nếu đã đặt LICENCE_KEY_SECRET — quản lý hoặc xoay vòng trong Khoá & bí mật.', hvrManageKeysBtn:'Mở Khoá & bí mật', hvrManageTitle:'Quản lý bản phát hành HVR', hvrManageHint:'CI tự động đẩy và công bố bản mới bằng GitHub OIDC. Để trống ô Version và bấm Lưu để gỡ & tạm giữ tự động đăng.', hvrTagLabel:'Phiên bản HVR (vd: 0.2.0)', hvrNotesEn:'Ghi chú phát hành (Tiếng Anh)', hvrNotesVi:'Ghi chú phát hành (Tiếng Việt)', hvrHeld:'Đang giữ theo ý anh: CI không tự nâng bản HVR cho tới khi anh bật lại. Phiên bản cao nhất từng phát: ', hvrResume:'Bật lại tự động phát hành HVR', hvrChecklist:'Cấu hình GitHub OIDC và Cloudflare R2 cần có trong repo HVR (dktx, quyền id-token: write):',
    managedKeysTitle:'Khoá ký của Hub (tự tạo khi dùng lần đầu)',
    donateTitle:'Thanh ủng hộ nhà phát triển (trên Dashboard host)', donateHint:'Hiện ở đầu Dashboard của mọi AdminPanel khi bật và có ít nhất 1 cách thanh toán bật (host không có nút ẩn). Không bao giờ cấp licence.', donateEnable:'Hiện thanh ủng hộ trên Admin Dashboard', donateQr:'Quét QR ngân hàng (PayOS)', donateTransfer:'Chuyển khoản ngân hàng', donateOther:'Khác (Apple Pay, Google Pay, thẻ qua Stripe)', donateAmounts:'Các mức tiền gợi ý (VND, cách nhau dấu phẩy, tối thiểu 10000)', donateTitleEn:'Tiêu đề thanh (EN)', donateTitleVi:'Tiêu đề thanh (VI)', donateMsgEn:'Nội dung thanh (EN)', donateMsgVi:'Nội dung thanh (VI)', donateBtnEn:'Chữ nút bấm (EN)', donateBtnVi:'Chữ nút bấm (VI)', donateThanksEn:'Lời cảm ơn (EN)', donateThanksVi:'Lời cảm ơn (VI)', donateBad:'Kiểm tra cài đặt ủng hộ: chữ EN/VI không được trống (lời cảm ơn không được ghi đã nhận tiền) và tối đa 10 mức tiền nguyên VND (10000–500000000).', donateOff:'Đang TẮT', donateOn:'Đang BẬT', donationsListTitle:'Danh sách ủng hộ', noDonations:'Chưa có lượt ủng hộ nào.', askDonation:'Xoá lượt ủng hộ chưa thanh toán này?', confirmDonationPaid:'Anh đã thấy đúng số tiền ủng hộ với nội dung này trong sao kê chưa?', donateStFailed:'Tạo thanh toán lỗi', donateStRefunded:'Đã hoàn tiền', donateStandalone:'độc lập', managedKeysHint:'Mỗi khoá Ed25519 riêng (HVR, admin-auth, hvr-auth, hub-link) được tự tạo khi dùng lần đầu và bọc trong Blob theo từng mục đích bằng HKDF-SHA256. Anh có thể xoay vòng bất kỳ lúc nào tại đây hoặc trong Khoá & bí mật (biến env Netlify vẫn được ưu tiên nếu đặt).', managedKeyRotate:'Xoay vòng khoá', managedKeyRotateAsk:'Xoay vòng khoá này ngay? Các phiên/tài nguyên chỉ tin khoá cũ sẽ cần dùng khoá mới.', managedKeySourceEnv:'Biến môi trường (Env)', managedKeySourceBlob:'Blob Console', managedKeyNotCreated:'Tự tạo khi dùng lần đầu', managedKeyEnvOverrideHint:'Biến môi trường Netlify đang bật cho mục đích này và được ưu tiên dùng thay cho khoá Blob cho tới khi xoá biến đó.', managedKeyKeyId:'Mã khoá (keyId)', managedKeyMade:'Đã tạo trong Blob', managedKeyRetired:'Số khoá công khai cũ được giữ', managedKeyPurposeHvr:'Khoá ký HVR', managedKeyPurposeHvrHint:'Ký manifest phát hành HVR (/api/hvr/release-sign). Khi xoay vòng vẫn giữ khoá công khai cũ trong Blob để bản HVR cũ tiếp tục xác thực.', managedKeyPurposeAdminAuth:'Khoá xác nhận Admin-auth', managedKeyPurposeAdminAuthHint:'Ký phản hồi Google OIDC relay cho AdminPanel (/api/admin-auth/exchange).', managedKeyPurposeHvrAuth:'Khoá xác nhận HVR-auth', managedKeyPurposeHvrAuthHint:'Ký phản hồi Google OIDC relay cho HVR (/api/hvr-auth/exchange).', managedKeyPurposeHubLink:'Khoá xác nhận Hub-link', managedKeyPurposeHubLinkHint:'Ký biên nhận liên kết server mở toàn bộ season (/api/hub-link/key).', managedKeyAuditTitle:'Nhật ký khoá & bí mật', managedKeyAuditEmpty:'Chưa có sự kiện nào về khoá hoặc bí mật.', managedKeyAuditActionCreate:'tự tạo lần đầu', managedKeyAuditActionRotate:'xoay vòng', managedKeyAuditActionView:'đã xem bí mật', managedKeyAuditActionRetire:'đã ngừng HMAC', managedKeyAuditDevice:'Thiết bị', managedKeyError:'Không cập nhật được khoá.',
    keys:'Khoá & bí mật', keysAndSecrets:'Khoá & bí mật', footerNote:'Bảng điều khiển Hub', keysTitle:'Danh sách Khoá & bí mật', keysHint:'Trang chỉ dành cho chủ Hub liệt kê mọi khoá & bí mật trên Hub, GitHub và Cloudflare. Giá trị bí mật không bao giờ được hiển thị hay trả về.', keysWhereNetlify:'Netlify', keysWhereStore:'Hub store', keysWhereHnmo:'GitHub HNMO', keysWhereDktx:'GitHub dktx', keysWhereCloudflare:'Cloudflare',
    keysColName:'Tên', keysColWhere:'Nơi lưu', keysColPurpose:'Mục đích', keysColDate:'Ngày tạo / Đổi / Dùng cuối', keysColStatus:'Trạng thái', keysColActions:'Thao tác & xử lý nếu lộ',
    keysStOk:'OK', keysStMissing:'Thiếu', keysStToRetire:'Cần ngừng dùng', keysStRetired:'Đã ngừng', keysStPending:'Chờ chạy', keysStExternal:'Quản lý ngoài Hub',
    keysDatePresence:'Đã đặt (Netlify env)', keysDateDerived:'Tự suy xuất', keysDateNever:'Chưa ghi nhận', keysLeakTitle:'Nếu bị lộ, hãy làm:',
    keysRetireBtn:'Ngừng dùng khoá phát hành cũ', keysRetireAsk:'Ngừng vĩnh viễn RELEASE_PUBLISH_KEY HMAC? Sau khi xác nhận, Hub chỉ nhận GitHub OIDC từ nguyentuanphu/HNMO (main).', keysRetireDone:'Đã ngừng dùng RELEASE_PUBLISH_KEY trong Hub. Hãy xoá RELEASE_PUBLISH_KEY khỏi GitHub Actions secrets của nguyentuanphu/HNMO và Netlify env.',
    hostsSummary:'{total} server: {google} Google, {email} mã email, {offline} offline',
    hostsReportsOffNote:'Lưu ý: các server tắt báo cáo sẽ không hiện ở đây.',
    hostsFilterAll:'Tất cả', hostsFilterGoogle:'Google', hostsFilterEmail:'Mã email', hostsFilterOffline:'Offline', hostsFilterTest:'Máy test',
    hostsColServer:'Server', hostsColHost:'Người quản lý', hostsColOwner:'Chủ sở hữu', hostsColPlan:'Gói', hostsColRealTest:'Thật/test',
    hostsOwnerGoogle:'Google', hostsOwnerEmail:'Mã email', hostsOwnerOffline:'Offline', hostsOwnerOfflineNote:'không có tài khoản Hub', hostsOwnerDisabled:'Đã vô hiệu hóa',
    hostsPlanFree1:'Miễn phí, 1 season', hostsPlanFreeAll:'Miễn phí, tất cả season (đã liên kết)', hostsPlanTrial:'Dùng thử (còn {days} ngày)', hostsPlanPaid:'Trả phí',
    hostsDrawerTitle:'Chi tiết chủ sở hữu & đăng nhập', hostsOwnerAccount:'Tài khoản chủ sở hữu', hostsOwnerName:'Tên hiển thị', hostsOwnerMethods:'Cách đăng nhập', hostsOwnerCreated:'Ngày tạo', hostsOwnerLastSignIn:'Đăng nhập gần nhất', hostsOwnerOtherServers:'Các server khác của cùng chủ', hostsOwnerNoOtherServers:'Không có', hostsOwnerHistory:'Lịch sử đăng nhập (thời gian, phương thức & IP)', hostsOwnerNoHistory:'Chưa có lịch sử đăng nhập.', hostsOwnerIpHash:'IP', hostsMethodGoogle:'Google', hostsMethodEmail:'Mã email',
    agreement:'Cam kết của chủ server', agreementAccepted:'đã đồng ý {date}', agreementNone:'chưa nhận được', agreementNoneHint:'Sẽ có khi server đã liên kết với tài khoản Hub và chủ server đã đồng ý.', agreementNewOwner:'tài khoản hiện tại chưa đồng ý', agreementNoOwner:'hiện không liên kết tài khoản nào', agreementFormer:'Tài khoản trước của máy này đã đồng ý. Bằng chứng đó nằm trong file CSV, ở mục Các bản cam kết cuối trang này.', agreementOpened:'Đã mở xem nội dung', agreementNotOpened:'Không mở xem nội dung', agreementOpenUnknown:'Không rõ có mở xem nội dung hay không', agreementVersion:'Phiên bản', agreementReceived:'Hub nhận lúc', agreementUnknown:'Hub không nhận ra nội dung này', agreementLangs:{ en:'tiếng Anh', vi:'tiếng Việt' }, agreementVias:{ google:'khi đăng nhập Google', offline:'ngoại tuyến', 'command-line':'bằng dòng lệnh', update:'sau khi cập nhật' }, agreementsTitle:'Các bản cam kết', agreementsHint:'Mọi lần đồng ý mà Hub đã nhận, kể cả của tài khoản đã xóa. Bản ghi không bao giờ bị xóa.', agreementsCsv:'Tải tất cả (CSV)',
    hostsDisableAccount:'Vô hiệu hóa tài khoản', hostsDisableAsk:'Vô hiệu hóa tài khoản chủ server này? Mọi biên nhận/liên kết server sẽ bị thu hồi để lần kiểm tra kế tiếp quay về 1 season (game đang chạy vẫn tiếp tục).',
    hostsEnableAccount:'Mở lại tài khoản', hostsEnableAsk:'Mở lại tài khoản chủ server này để có thể liên kết server khi đăng nhập lại?',
    hostsDeleteAccount:'Xóa tài khoản', hostsDeleteAsk:'Xóa vĩnh viễn tài khoản chủ server này? Email mã hóa, tên hiển thị, chỉ mục Google và liên kết server sẽ bị xóa ngay. Bản ghi đồng ý cam kết được giữ lại làm bằng chứng.',
    hostsAuditTitle:'Nhật ký xem email & thao tác tài khoản', hostsAuditEmpty:'Chưa có lượt xem hay thay đổi nào.', hostsAuditViewed:'đã xem danh sách server ({n} máy)', hostsAuditDisabled:'đã vô hiệu hóa tài khoản', hostsAuditEnabled:'đã mở lại tài khoản', hostsAuditDeleted:'đã xóa tài khoản', hostsAuditCount:'{n} mục · mới nhất {t}', hostsAuditMore:'Xem thêm {n} mục', hostsAuditColTime:'Thời gian', hostsAuditColAction:'Thao tác', hostsAuditColDevice:'Thiết bị',
    seasons:'Season', seasonsTitle:'Công tắc bật/tắt Season từ xa', seasonsHint:'Điều khiển từng season qua chính sách featurePolicy ký Ed25519 hiện có. Mọi thay đổi đều tăng số revision và ghi nhật ký trước/sau.', seasonsTurnOffHint:'Tắt: server đang chạy vẫn tiếp tục chạy cho đến lần dừng, khởi động lại, cập nhật hoặc crash kế tiếp và không thể khởi động lại khi đang tắt.', seasonsEmergencyHint:'Dừng khẩn cấp: gửi thông báo trong game (EN/VI), lưu dữ liệu, rồi dừng êm (không bao giờ force-kill), đồng thời chặn khởi động lại như nút Tắt.', seasonsRev:'Phiên bản chính sách', seasonsStatusOn:'Đang BẬT', seasonsStatusOff:'Đã tắt', seasonsStatusEmergency:'Dừng khẩn cấp', seasonsStatusExpired:'Hết hạn (Đang BẬT)', seasonsScope:'Phạm vi', seasonsScopeGlobal:'Tất cả server (global)', seasonsScopeHosts:'Chỉ các máy đã chọn', seasonsPickSearch:'Tìm server theo tên, mã máy hoặc season…', seasonsPickSelected:'Đã chọn {n}', seasonsPickClear:'Bỏ chọn hết', seasonsPickEmpty:'Không có server phù hợp.', seasonsOfflineTag:'không có trong danh sách hiện tại', seasonsReasonEn:'Lý do (Tiếng Anh, bắt buộc)', seasonsReasonVi:'Lý do (Tiếng Việt, bắt buộc)', seasonsUntil:'Tự mở lại lúc (tùy chọn ISO-8601 UTC)', seasonsUntilHint:'Để trống nếu không giới hạn thời gian. Ví dụ: 2026-12-22T06:00:00Z', seasonsUntilPreview:'UTC: {utc} · Sydney: {syd}', seasonsUntilActive:'Hiệu lực đến', seasonsUntilExpired:'Đã hết hạn lúc {utc} ({syd}) — season đang BẬT', seasonsUntilNone:'Không tự hết hạn (cho đến khi bật lại)', seasonsBtnTurnOff:'Tắt', seasonsBtnEmergency:'Dừng khẩn cấp', seasonsBtnTurnOn:'Bật lại', seasonsErrReasonEn:'Nhập lý do tiếng Anh (không trống, tối đa 300 ký tự).', seasonsErrReasonVi:'Nhập lý do tiếng Việt (không trống, tối đa 300 ký tự).', seasonsErrHosts:'Chọn ít nhất một mã server hợp lệ.', seasonsErrUntil:'Nhập thời điểm ISO-8601 UTC ở tương lai (vd: 2026-12-22T06:00:00Z) hoặc để trống.', seasonsErrSave:'Không lưu được công tắc season.', seasonsWarnAuditPending:'Công tắc season đã có hiệu lực, nhưng nhật ký đang chờ ghi đồng bộ và sẽ tự thử lại.', seasonsWarnAuditError:'Không thể tải đầy đủ nhật ký. Đang hiển thị các mục hiện có hoặc đang chờ.', seasonsConfirmTitle:'Xác nhận dừng khẩn cấp: {season}', seasonsConfirmWarn:'Thao tác này gửi thông báo trong game (EN/VI), lưu dữ liệu người chơi, dừng êm (không force-kill), và chặn khởi động lại season cho đến khi bật lại hoặc hết hạn.', seasonsConfirmSeason:'Season', seasonsConfirmScope:'Phạm vi', seasonsConfirmHostsCount:'{n} máy đã chọn', seasonsConfirmReasonEn:'Lý do (EN)', seasonsConfirmReasonVi:'Lý do (VI)', seasonsConfirmUntil:'Đến lúc', seasonsConfirmAction:'Xác nhận dừng khẩn cấp', seasonsConfirmCancel:'Huỷ', seasonsAuditTitle:'Nhật ký thay đổi công tắc season', seasonsAuditEmpty:'Chưa có thay đổi công tắc season nào.', seasonsAuditColTime:'Thời gian', seasonsAuditColActor:'Thiết bị', seasonsAuditColSeason:'Season', seasonsAuditColAction:'Thao tác', seasonsAuditColRev:'Rev', seasonsAuditColDiff:'Trước → Sau', seasonsActionTurnOff:'Tắt', seasonsActionEmergency:'Dừng khẩn cấp', seasonsActionTurnOn:'Bật lại', seasonsUnknownHost:'(server chưa có tên)', seasonsRuleCurrent:'Quy tắc hiện tại' },
};
// Words instead of codes (owner, 24 Dec 2026).
Object.assign(T.en, { boxWho:'Who runs it', boxPlan:'Plan', boxServer:'Server', boxWeek:'This week', playersShort:'players', playersAtReport:'at the last report: {n}', lastReportShort:'report', factCrashes:'{n} crashes', factModified:'files modified', factOver:'too many players', factAsked:'asks for a plan', factDisabled:'account disabled', countryIp:'Place', seasonsRun:'Seasons', giveHere:'Give this server a plan', featureBox:'Features: {n} of {t} on', featureFree:'The feature switch is off, so every server has every feature which you haven\u2019t blocked, with or without a licence.', featureOn:'on', featureOff:'off', featureBlocked:'blocked by you', featureLicensed:'in the licence', grantSummary:'Open to choose servers and a plan', grantSummaryN:'{n} servers chosen', grantSummaryOne:'chosen: {name}', grantButtonOne:'Give to this host', grantAskOne:'Give this licence to {name}?', factCrash:'1 crash', askedFor:'asks for {n} players', requestOf:'Server', licenceFor:'Server', otherId:'Computer id', licenceProblems:{ expired:'The licence is over', withdrawn:'The licence was withdrawn', broken:'The licence file is damaged', signature:'The licence is not genuine' }, sources:{ fb:'Facebook', yt:'YouTube', google:'Google', friend:'A friend', other:'Other', unknown:'Not known' }, statPeak:'most players', statSilent:'no news' });
Object.assign(T.vi, { boxWho:'Ai quản lý', boxPlan:'Gói', boxServer:'Server', boxWeek:'Tuần này', playersShort:'người chơi', playersAtReport:'ở lần báo cáo trước: {n}', lastReportShort:'báo cáo', factCrashes:'sập {n} lần', factModified:'file bị sửa', factOver:'quá số người', factAsked:'đang xin gói', factDisabled:'tài khoản bị khoá', countryIp:'Nơi đặt máy', seasonsRun:'Season', giveHere:'Cấp gói cho máy này', featureBox:'Tính năng: đang bật {n} / {t}', featureFree:'Công tắc tính năng đang tắt, nên mọi server đều có mọi tính năng anh chưa chặn, có giấy phép hay không cũng vậy.', featureOn:'đang bật', featureOff:'đang tắt', featureBlocked:'anh đang chặn', featureLicensed:'có trong giấy phép', grantSummary:'Bấm để chọn server và gói', grantSummaryN:'đã chọn {n} server', grantSummaryOne:'đã chọn: {name}', grantButtonOne:'Cấp cho host này', grantAskOne:'Cấp gói này cho {name}?', factCrash:'sập 1 lần', askedFor:'xin {n} người', requestOf:'Server', licenceFor:'Server', otherId:'Mã máy', licenceProblems:{ expired:'Giấy phép đã hết hạn', withdrawn:'Giấy phép đã bị thu hồi', broken:'File giấy phép bị hỏng', signature:'Giấy phép không thật' }, sources:{ fb:'Facebook', yt:'YouTube', google:'Google', friend:'Bạn bè', other:'Khác', unknown:'Chưa rõ' }, statPeak:'đông nhất', statSilent:'im lặng' });
Object.assign(T.en, { killMore:'Only a part of a feature (for experts)', foldBox:'Open or close this box', grantLessPlayers:'players', grantLessEnds:'end', grantLessFolders:'server folders', grantLessSeasons:'Seasons', grantLessFeatures:'features', grantNever:'never', grantKeepNow:'Take the numbers of the plan it has now', grantFind:'Name, e-mail, town or computer id', grantFeaturesN:'{n} extra features', grantFoldersN:'{n} server folders', grantAllSeasons:'all Seasons' });
Object.assign(T.vi, { killMore:'Chỉ tắt một phần của tính năng (nâng cao)', foldBox:'Mở hoặc gập ô này', grantLessPlayers:'số người', grantLessEnds:'ngày hết hạn', grantLessFolders:'số folder', grantLessSeasons:'season', grantLessFeatures:'tính năng', grantNever:'không hết hạn', grantKeepNow:'Lấy đúng số của gói đang có', grantFind:'Tên, email, nơi ở hoặc mã máy', grantFeaturesN:'{n} tính năng thêm', grantFoldersN:'{n} folder', grantAllSeasons:'đủ season' });
let lang = (() => { try { return localStorage.getItem('hnmo-console-lang') === 'en' ? 'en' : 'vi'; } catch { return 'vi'; } })();
// A host's new computer (/account?confirm=computer).
Object.assign(T.en, { homeComputers:'New computers to approve: {n}', pcTitle:'New computers to approve', pcOld:'Computer until now', pcNew:'New computer', pcSame:'the same computer, installed again', pcAsked:'Asked', pcLast:'Last confirmed alone', pcNever:'never', pcApprove:'Approve', pcRefuse:'Refuse', pcApproveAsk:'Move this licence to {name}? The old computer then goes back to the free plan.', pcRefuseAsk:'Refuse {name}? The licence stays on the old computer.', pcGone:'This request no longer applies: the licence changed or it was answered already.', pcFailed:'That didn\u2019t work. Try again.', pcSettings:'When a host changes computers', pcSelf:'hosts confirm alone, once in 90 days', pcAlways:'you approve every one', pcHint:'After a new installation or a new part, the host confirms the new computer on hnmo.au. They can do it alone once in 90 days for each licence. Another time in that period, or going back to a computer the licence left in that period, needs your approval.', pcSwitch:'Every new computer needs my approval', pcHistory:'Lately', pcLog:{ confirmed:'host confirmed alone', asked:'host asked you', approved:'you approved', refused:'you refused' }, pcLogSwitchOn:'you approve every new computer from now on', pcLogSwitchOff:'hosts may confirm alone again' });
Object.assign(T.vi, { homeComputers:'Máy mới chờ anh duyệt: {n}', pcTitle:'Máy mới chờ anh duyệt', pcOld:'Máy trước đây', pcNew:'Máy mới', pcSame:'vẫn máy cũ, vừa cài lại', pcAsked:'Gửi lúc', pcLast:'Lần cuối tự xác nhận', pcNever:'chưa lần nào', pcApprove:'Duyệt', pcRefuse:'Từ chối', pcApproveAsk:'Chuyển giấy phép này sang {name}? Máy cũ sẽ về gói miễn phí.', pcRefuseAsk:'Từ chối {name}? Giấy phép vẫn ở máy cũ.', pcGone:'Yêu cầu này không còn hiệu lực: giấy phép đã thay đổi hoặc đã được trả lời.', pcFailed:'Chưa làm được. Hãy thử lại.', pcSettings:'Khi host đổi máy', pcSelf:'host tự xác nhận, 90 ngày một lần', pcAlways:'anh duyệt mọi lần', pcHint:'Sau khi cài lại hoặc thay linh kiện, host xác nhận máy mới trên hnmo.au. Mỗi giấy phép, host tự làm được một lần trong 90 ngày. Thêm lần nữa, hoặc quay lại máy vừa rời đi, trong thời gian đó thì cần anh duyệt.', pcSwitch:'Mọi máy mới đều cần anh duyệt', pcHistory:'Gần đây', pcLog:{ confirmed:'host tự xác nhận', asked:'host gửi yêu cầu cho anh', approved:'anh đã duyệt', refused:'anh đã từ chối' }, pcLogSwitchOn:'từ giờ anh duyệt mọi máy mới', pcLogSwitchOff:'host lại được tự xác nhận' });
Object.assign(T.en, { revokeExtrasAsk:'Withdraw the paid licence of {host} ({server})? At its next contact with the Hub, usually within an hour, the server goes back to the free plan: players who are in stay in, but nobody new gets in while 10 or more play. You can give it back at any time.', undoAsk:'Give the licence back to {host} ({server})? The server takes up the full plan at its next contact with the Hub, usually within an hour.', declineAsk:'Decline the request of {name}? They get no licence for it and see that it was declined.', forgetDeviceAsk:'Forget this device: {name}? It is no longer trusted and has to sign in to the console from the start.', pushForgetAsk:'Stop notifications on {name}? This device gets no more alerts.', directoryBlockAsk:'Block {name} in the server directory? Players no longer find it there or join with its code. The server itself keeps running.', directoryRemoveAsk:'Remove {name} from the server directory? Players no longer find it there until the server registers again.', limitsOnAsk:'Turn the limits on? From now on servers that are over them are refused.', featuresOnAsk:'Turn the feature rules on? Servers above the free plan then lose features their licence doesn\u2019t have.', killAsk:'Turn these off on every server: {names}? Hosts and players can\u2019t use them until you turn them on again.', downloadsOffAsk:'Turn off: {name}? Hosts and players can\u2019t get it until you turn it on again.', hostDisableAsk:'Change the features of {name}? This takes away: {names}.', withdrawnAuto:'withdrawn automatically', autoTitle:'Withdrawn automatically', autoHint:'The Hub withdrew these by itself in the past, because the licence was seen on several computers. It doesn\u2019t do that any more. Open one and press Give back if the host may go on using it.', twoLicences:'This server also has: {list}. Both licences count until you withdraw one; the bigger one is used for new purchases.', cancelOrderAsk:'Cancel this order: {order}? The host can\\u2019t pay for it any more.', seasonsOffAsk:'Turn off {name} for: {where}? Servers that run now go on until they stop or restart. After that nobody can play it there until you turn it on again.', homeTwoLicences:'Servers with two licences after a change of computer: {n}', pcBack:'used before', pcOther:'The new computer already has: {list}' });
Object.assign(T.vi, { revokeExtrasAsk:'Thu hồi gói trả phí của {host} ({server})? Lần liên lạc Hub kế tiếp, thường trong vòng một giờ, server sẽ về gói miễn phí: ai đang chơi vẫn chơi tiếp, nhưng không ai vào thêm được khi đã có từ 10 người. Anh trả lại được bất cứ lúc nào.', undoAsk:'Trả lại giấy phép cho {host} ({server})? Server sẽ dùng lại đủ gói ở lần liên lạc Hub kế tiếp, thường trong vòng một giờ.', declineAsk:'Từ chối yêu cầu của {name}? Họ sẽ không được cấp giấy phép và thấy là đã bị từ chối.', forgetDeviceAsk:'Quên thiết bị này: {name}? Thiết bị sẽ không còn được tin cậy và phải đăng nhập bảng điều khiển lại từ đầu.', pushForgetAsk:'Ngừng gửi thông báo tới {name}? Thiết bị này sẽ không nhận cảnh báo nữa.', directoryBlockAsk:'Chặn {name} trong danh bạ server? Người chơi sẽ không tìm thấy hoặc vào bằng mã của server này nữa. Bản thân server vẫn chạy.', directoryRemoveAsk:'Gỡ {name} khỏi danh bạ server? Người chơi sẽ không tìm thấy cho đến khi server đăng ký lại.', limitsOnAsk:'Bật giới hạn? Từ giờ server nào vượt giới hạn sẽ bị từ chối.', featuresOnAsk:'Bật luật tính năng? Server trên gói miễn phí sẽ mất những tính năng không có trong giấy phép.', killAsk:'Tắt các mục này trên mọi server: {names}? Host và người chơi sẽ không dùng được cho đến khi anh bật lại.', downloadsOffAsk:'Tắt: {name}? Host và người chơi sẽ không tải được cho đến khi anh bật lại.', hostDisableAsk:'Đổi tính năng của {name}? Thao tác này lấy đi: {names}.', withdrawnAuto:'tự động thu hồi', autoTitle:'Đã tự động thu hồi', autoHint:'Trước đây Hub đã thu hồi các giấy phép này mà không hỏi anh, vì thấy chúng trên nhiều máy. Giờ Hub không làm vậy nữa. Mở từng giấy phép và bấm Trả lại nếu host được dùng tiếp.', twoLicences:'Server này còn có: {list}. Cả hai giấy phép đều có hiệu lực cho đến khi anh thu hồi một cái; cái lớn hơn được dùng khi mua thêm.', cancelOrderAsk:'Huỷ đơn này: {order}? Host sẽ không trả tiền cho đơn này được nữa.', seasonsOffAsk:'Tắt {name} cho: {where}? Server đang chạy vẫn chạy tiếp đến khi dừng hoặc khởi động lại. Sau đó không ai chơi được mùa này ở đó cho đến khi anh bật lại.', homeTwoLicences:'Server có hai giấy phép sau khi đổi máy: {n}', pcBack:'máy từng dùng', pcOther:'Máy mới đã có sẵn: {list}' });
// Plain words for the tabs Overview, Owners, Seasons, Downloads, Security, Keys and HVR (owner, 24 Dec 2026).
Object.assign(T.en, { home:'Overview', owners:'Owners', homeTodo:'What needs you today', homeNothing:'Nothing needs you right now.', homeRequests:'Licence requests to answer: {n}', homeBugs:'Bug reports to look at: {n}', homeProblems:'Servers with a problem: {n}', homeExpiring:'Licences which end within 14 days: {n}',
  homeSeasonOff:'{name} is switched off for everybody', homeSeasonOffSome:'{name} is switched off for chosen servers: {n}', homeDownloadsOff:'Switched off for download: {names}', homeNumbers:'In short', homeServers:'Real servers', homeActive:'Heard from this week', homePlayers:'Most players at once', homeLicences:'Licences in use', homeOwners:'Owners with an account', homeTests:'Test machines', homeProblemList:'Servers with a problem', open:'Open',
  ownersHint:'One line per owner with everything they have. Servers without a linked account are at the end.', ownerNone:'Servers without an account', ownerServers:'{n} servers', ownerServer:'1 server', ownerLicences:'{n} licences', ownerLicence:'1 licence', ownerLastSign:'last sign-in', ownerNever:'never signed in', ownerListServers:'Servers', ownerListLicences:'Licences', ownerListSigns:'Last sign-ins', ownerSince:'Account since', ownerHow:'Signs in with', ownerNoLicence:'No licence, free plan', ownersEmpty:'No servers yet.', ownersFailed:'Could not load the owners.',
  moreActions:'More actions', technical:'Technical details', deviceGone:'removed browser',
  seasonsTitle:'Switch seasons on and off', seasonsHint:'Works for all servers or only for those you choose. Every change is recorded below.', seasonsTurnOffHint:'Turn off: servers which run now go on until they stop or restart, then they can\u2019t start this season.', seasonsEmergencyHint:'Emergency stop: players get a message, everything is saved, then the season stops at once.', seasonsHow:'What the buttons do',
  seasonsAllOn:'on for everybody', seasonsScope:'For whom', seasonsScopeGlobal:'All servers', seasonsScopeHosts:'Only the servers I choose', seasonsPickSearch:'Search servers by name or season…', seasonsConfirmHostsCount:'{n} chosen servers', seasonsConfirmHostsOne:'1 chosen server', seasonsErrHosts:'Choose at least one server.',
  seasonsReady:'Message', seasonsReadyOwn:'Write my own', seasonsReasonEn:'Message in English', seasonsReasonVi:'Message in Vietnamese', seasonsUntil:'On again by itself (Sydney time)', seasonsUntilHint:'Empty: it stays off until you turn it on again.', seasonsUntilPreview:'On again: {syd} Sydney time', seasonsUntilActive:'on again', seasonsUntilExpired:'was on again {syd}', seasonsUntilNone:'until you turn it on again', seasonsErrUntil:'Choose a time in the future, or leave it empty.', seasonsIn2h:'In 2 hours', seasonsTomorrow:'Tomorrow 8:00', seasonsNoTime:'No time',
  seasonsStatusExpired:'ON', seasonsConfirmSeason:'Season', seasonsConfirmScope:'For whom', seasonsConfirmReasonEn:'Message (English)', seasonsConfirmReasonVi:'Message (Vietnamese)', seasonsConfirmUntil:'On again', seasonsAuditTitle:'What was changed', seasonsAuditColActor:'Browser', seasonsAuditColSeason:'Season', seasonsAuditColRev:'No.',
  readyReasons:[['Scheduled maintenance', 'Bảo trì định kỳ'], ['We are correcting an urgent fault', 'Đang sửa lỗi gấp'], ['A new version is being installed', 'Đang cập nhật phiên bản mới'], ['Temporarily closed by HNMO', 'HNMO tạm đóng']],
  downloadsTitle:'What people can download', downloadsHint:'Each switch works at once on hnmo.au.', downloadsClientTitle:'Game for players', downloadsClientHint:'The client download on hnmo.au.', downloadsServerTitle:'Server for hosts, all systems', downloadsServerHint:'The main switch: off closes the three systems below too.', downloadsWindowsTitle:'Server for Windows', downloadsWindowsHint:'', downloadsMacosTitle:'Server for macOS', downloadsMacosHint:'', downloadsLinuxTitle:'Server for Linux', downloadsLinuxHint:'', downloadsAutoUpdatesTitle:'Updates of servers in use', downloadsAutoUpdatesHint:'Off: servers in use aren\u2019t offered a new version.', downloadsMasterOff:'OFF (main switch is off)', downloadsMacosComingSoonHint:'It isn\u2019t open yet. The website shows "coming soon".', downloadsCacheNote:'Links copied before turning a switch OFF may still work for a short time.', downloadsAuditDevice:'Browser',
  secIn:'Signed in browsers', secKeys:'Signing keys', secMade:'ready', secNotMade:'not made yet', licKeyTitle:'Key for licences', managedKeysTitle:'Keys the Hub makes by itself', managedKeysHint:'You never have to do anything here. Change a key only if it may have leaked.', managedKeyRotate:'Change this key', managedKeyRotateAsk:'Change this key now? What was signed with the old key only must be signed again.', managedKeySourceEnv:'set in Netlify', managedKeySourceBlob:'ready', managedKeyNotCreated:'made at first use', managedKeyPurposeHvr:'Releases of HVR', managedKeyPurposeAdminAuth:'Google sign-in in the admin panel', managedKeyPurposeHvrAuth:'Google sign-in in HVR', managedKeyPurposeHubLink:'Link between a server and its account',
  managedKeyAuditTitle:'What happened with the keys', managedKeyAuditDevice:'Browser', managedKeyAuditActionCreate:'made by itself', managedKeyAuditActionRotate:'changed', managedKeyAuditActionView:'list looked at', managedKeyAuditActionRetire:'old key stopped',
  keysTitle:'All keys in one list', keysHint:'Open a line to see where a key lives and what to do if it leaks. The keys themselves are never shown.', keysAllGood:'Everything is in order.', keysLook:'Keys to look at: {n}', keysStOk:'in order', keysStExternal:'kept elsewhere', keysTechName:'Technical name',
  hvrTitle:'HVR, remote control for servers', hvrHint:'Download HVR here. Copies in use update by themselves.', hvrDownloadExe:'HVR for Windows, one file', hvrDownloadZip:'HVR for Windows, everything', hvrDownloadLinux:'HVR for Linux servers', hvrDownloadsTitle:'Downloads', hvrManageTitle:'Change or stop the version on offer', hvrManageHint:'New versions arrive by themselves. Empty the version and save: no version is offered, and new ones wait for you.', hvrNone:'No version of HVR has been published yet.' });
Object.assign(T.vi, { home:'Tổng quan', owners:'Chủ server', homeTodo:'Việc cần anh hôm nay', homeNothing:'Hiện không có việc gì cần anh.', homeRequests:'{n} yêu cầu giấy phép chờ trả lời', homeBugs:'{n} báo lỗi chờ xem', homeProblems:'{n} server có vấn đề', homeExpiring:'{n} giấy phép hết hạn trong 14 ngày tới',
  homeSeasonOff:'{name} đang tắt cho mọi server', homeSeasonOffSome:'{name} đang tắt cho {n} server được chọn', homeDownloadsOff:'Đang tắt tải xuống: {names}', homeNumbers:'Tóm tắt', homeServers:'Server thật', homeActive:'Có tin trong tuần', homePlayers:'Đông nhất cùng lúc', homeLicences:'Giấy phép đang dùng', homeOwners:'Chủ có tài khoản', homeTests:'Máy test', homeProblemList:'Server có vấn đề', open:'Mở',
  ownersHint:'Mỗi chủ một dòng, gồm mọi thứ của họ. Server chưa liên kết tài khoản nằm ở cuối.', ownerNone:'Server chưa có tài khoản', ownerServers:'{n} server', ownerServer:'1 server', ownerLicences:'{n} giấy phép', ownerLicence:'1 giấy phép', ownerLastSign:'đăng nhập', ownerNever:'chưa đăng nhập', ownerListServers:'Server', ownerListLicences:'Giấy phép', ownerListSigns:'Các lần đăng nhập gần đây', ownerSince:'Có tài khoản từ', ownerHow:'Đăng nhập bằng', ownerNoLicence:'Chưa có giấy phép, dùng gói miễn phí', ownersEmpty:'Chưa có server nào.', ownersFailed:'Không tải được danh sách chủ server.',
  moreActions:'Thao tác khác', technical:'Chi tiết kỹ thuật', deviceGone:'trình duyệt đã xoá',
  seasonsTitle:'Bật và tắt season', seasonsHint:'Áp dụng cho mọi server hoặc chỉ những máy anh chọn. Mọi thay đổi đều được ghi lại bên dưới.', seasonsTurnOffHint:'Tắt: server đang chạy vẫn chạy tới khi dừng hoặc khởi động lại, sau đó không mở được season này.', seasonsEmergencyHint:'Dừng khẩn cấp: người chơi nhận thông báo, dữ liệu được lưu, rồi season dừng ngay.', seasonsHow:'Các nút làm gì',
  seasonsAllOn:'đang mở cho mọi người', seasonsScope:'Áp dụng cho', seasonsScopeGlobal:'Tất cả server', seasonsScopeHosts:'Chỉ server được chọn', seasonsPickSearch:'Tìm server theo tên hoặc season…', seasonsConfirmHostsCount:'{n} server đã chọn', seasonsConfirmHostsOne:'1 server đã chọn', seasonsErrHosts:'Chọn ít nhất một server.',
  seasonsReady:'Lời nhắn', seasonsReadyOwn:'Tự viết', seasonsReasonEn:'Lời nhắn tiếng Anh', seasonsReasonVi:'Lời nhắn tiếng Việt', seasonsUntil:'Tự mở lại lúc (giờ Sydney)', seasonsUntilHint:'Để trống: tắt cho tới khi anh bật lại.', seasonsUntilPreview:'Mở lại: {syd} giờ Sydney', seasonsUntilActive:'mở lại lúc', seasonsUntilExpired:'đã mở lại lúc {syd}', seasonsUntilNone:'tới khi anh bật lại', seasonsErrUntil:'Chọn một thời điểm ở tương lai, hoặc để trống.', seasonsIn2h:'2 giờ nữa', seasonsTomorrow:'8 giờ sáng mai', seasonsNoTime:'Không hẹn giờ',
  seasonsStatusExpired:'Đang BẬT', seasonsConfirmTitle:'Dừng khẩn cấp {season}?', seasonsConfirmWarn:'Người chơi nhận thông báo trong game, dữ liệu được lưu, rồi season dừng ngay. Season không mở lại được cho tới khi anh bật lại hoặc hết giờ đã hẹn.', seasonsConfirmSeason:'Season', seasonsConfirmScope:'Áp dụng cho', seasonsConfirmReasonEn:'Lời nhắn (tiếng Anh)', seasonsConfirmReasonVi:'Lời nhắn (tiếng Việt)', seasonsConfirmUntil:'Mở lại', seasonsConfirmAction:'Dừng khẩn cấp', seasonsAuditTitle:'Những gì đã thay đổi', seasonsAuditColActor:'Trình duyệt', seasonsAuditColSeason:'Season', seasonsAuditColRev:'Số',
  downloadsTitle:'Mọi người tải được gì', downloadsHint:'Mỗi công tắc có tác dụng ngay trên hnmo.au.', downloadsClientTitle:'Game cho người chơi', downloadsClientHint:'Bản tải cho người chơi trên hnmo.au.', downloadsServerTitle:'Server cho host, mọi hệ điều hành', downloadsServerHint:'Công tắc chính: tắt là cả ba hệ điều hành bên dưới cũng đóng.', downloadsWindowsTitle:'Server cho Windows', downloadsWindowsHint:'', downloadsMacosTitle:'Server cho macOS', downloadsMacosHint:'', downloadsLinuxTitle:'Server cho Linux', downloadsLinuxHint:'', downloadsAutoUpdatesTitle:'Cập nhật cho server đang dùng', downloadsAutoUpdatesHint:'Tắt: server đang dùng không được mời lên bản mới.', downloadsMacosComingSoon:'Chưa mở', downloadsMacosComingSoonHint:'Chưa mở. Trang web đang ghi "sắp có".', downloadsCacheNote:'Link đã chép trước khi tắt có thể vẫn dùng được thêm một lúc ngắn.', downloadsAuditDevice:'Trình duyệt',
  secIn:'Trình duyệt đã đăng nhập', secKeys:'Khoá ký', secMade:'đã có', secNotMade:'chưa tạo', licKeyTitle:'Khoá cho giấy phép', managedKeysTitle:'Khoá Hub tự tạo', managedKeysHint:'Anh không cần làm gì ở đây. Chỉ đổi khoá khi nghi bị lộ.', managedKeyRotate:'Đổi khoá này', managedKeyRotateAsk:'Đổi khoá này ngay? Những gì chỉ ký bằng khoá cũ sẽ phải ký lại.', managedKeySourceEnv:'đặt ở Netlify', managedKeySourceBlob:'đã có', managedKeyNotCreated:'tự tạo khi cần', managedKeyPurposeHvr:'Bản phát hành HVR', managedKeyPurposeAdminAuth:'Đăng nhập Google ở admin panel', managedKeyPurposeHvrAuth:'Đăng nhập Google ở HVR', managedKeyPurposeHubLink:'Liên kết server với tài khoản',
  managedKeyAuditTitle:'Những gì đã xảy ra với các khoá', managedKeyAuditDevice:'Trình duyệt', managedKeyAuditActionCreate:'tự tạo', managedKeyAuditActionRotate:'đã đổi', managedKeyAuditActionView:'xem danh sách', managedKeyAuditActionRetire:'ngừng khoá cũ',
  keysTitle:'Mọi khoá trong một danh sách', keysHint:'Bấm vào một dòng để xem khoá nằm ở đâu và phải làm gì nếu bị lộ. Bản thân khoá không bao giờ hiện ra.', keysAllGood:'Mọi thứ đều ổn.', keysLook:'{n} khoá cần xem', keysStOk:'ổn', keysStExternal:'giữ ở nơi khác', keysTechName:'Tên kỹ thuật',
  hvrTitle:'HVR, điều khiển server từ xa', hvrHint:'Tải HVR ở đây. Các bản đang dùng tự cập nhật.', hvrDownloadExe:'HVR cho Windows, một file', hvrDownloadZip:'HVR cho Windows, trọn bộ', hvrDownloadLinux:'HVR cho server Linux', hvrDownloadsTitle:'Tải xuống', hvrManageTitle:'Đổi hoặc ngừng phiên bản đang đưa ra', hvrManageHint:'Bản mới tự lên. Để trống phiên bản rồi lưu: không đưa ra bản nào, và bản mới phải chờ anh.', hvrNone:'Chưa có bản HVR nào.' });
// The switches of the functions of a host (owner, 25 Dec 2026): offline and Google, and per single host.
Object.assign(T.en, { offlineNoName:'Offline account, no name yet', hfTitle:'Functions of the hosts', hfChanged:'{n} changed', hfAllDefault:'all as set by default', hfHint:'Two kinds of hosts: with a Google account, and offline (without one). A single host can be switched in its own box below; that goes first. A server takes the change over at its next contact with the Hub, usually within an hour.', hfNotice:'Offline servers which were in use before 1.0.9 keep everything for 14 days after their update.', hfFunction:'Function', hfOffline:'Offline', hfGoogle:'Google', hfOn:'On', hfOff:'Off', hfMark:'changed', hfOnlyHost:'only per host', hfPlayers:'Players at once', hfBots:'Bots at once in a season', hfByLicence:'by the licence', hfNoLimit:'no limit', hfDefaultN:'usually {n}', hfSave:'Save', hfReset:'Everything back to default', hfAllOn:'Turn all ON (all hosts)', hfAllOff:'Turn all OFF (all hosts)', hfAllOnAsk:'Turn every switch ON for ALL hosts (Offline and Google)?', hfAllOffAsk:'Turn every switch OFF for ALL hosts (Offline and Google)?', hfResetAsk:'Set all functions and numbers for both kinds of hosts back to default?', hfLoseAsk:'These functions will be switched off:', hfBad:'Please check the numbers: whole numbers only, players at least 1.', hfFailed:'Not saved. Please try again.', hfHostTitle:'Functions of this host', hfHostHint:'This host counts as: {kind}. "As usual" follows the box for all hosts.', hfUsual:'As usual ({state})', hfHostColumn:'This host', hfHostReset:'Everything as usual', hfHostAllOn:'Turn all ON (this host)', hfHostAllOff:'Turn all OFF (this host)', hfHostAllOnAsk:'Turn EVERY switch ON for {name}?', hfHostAllOffAsk:'Turn EVERY switch OFF for {name}?', hfHostResetAsk:'Remove all switches made only for {name}?' });
Object.assign(T.vi, { offlineNoName:'Tài khoản offline, chưa có tên', hfTitle:'Chức năng của các host', hfChanged:'đã đổi {n} mục', hfAllDefault:'tất cả theo mặc định', hfHint:'Có hai loại host: có tài khoản Google và offline (không có). Muốn đổi riêng một host thì mở ô của host đó bên dưới; cái đặt riêng được ưu tiên. Server nhận thay đổi ở lần liên lạc Hub kế tiếp, thường trong vòng một giờ.', hfNotice:'Server offline đã dùng từ trước bản 1.0.9 vẫn giữ đủ chức năng 14 ngày sau khi cập nhật.', hfFunction:'Chức năng', hfOffline:'Offline', hfGoogle:'Google', hfOn:'Đang bật', hfOff:'Đang tắt', hfMark:'đã đổi', hfOnlyHost:'chỉ bật riêng từng host', hfPlayers:'Số người chơi cùng lúc', hfBots:'Số bot cùng lúc mỗi season', hfByLicence:'theo giấy phép', hfNoLimit:'không giới hạn', hfDefaultN:'thường là {n}', hfSave:'Lưu', hfReset:'Đưa tất cả về mặc định', hfAllOn:'Bật tất cả (mọi host)', hfAllOff:'Tắt tất cả (mọi host)', hfAllOnAsk:'Bật MỌI công tắc cho TẤT CẢ host (Offline và Google)?', hfAllOffAsk:'Tắt MỌI công tắc cho TẤT CẢ host (Offline và Google)?', hfResetAsk:'Đưa mọi chức năng và con số của cả hai loại host về mặc định?', hfLoseAsk:'Những chức năng này sẽ bị tắt:', hfBad:'Xem lại các con số: chỉ nhận số nguyên, số người chơi ít nhất là 1.', hfFailed:'Chưa lưu được, anh thử lại.', hfHostTitle:'Chức năng riêng của host này', hfHostHint:'Host này thuộc loại: {kind}. "Theo chung" là theo bảng cho tất cả host.', hfUsual:'Theo chung ({state})', hfHostColumn:'Host này', hfHostReset:'Đưa tất cả về theo chung', hfHostAllOn:'Bật tất cả (host này)', hfHostAllOff:'Tắt tất cả (host này)', hfHostAllOnAsk:'Bật MỌI công tắc cho {name}?', hfHostAllOffAsk:'Tắt MỌI công tắc cho {name}?', hfHostResetAsk:'Bỏ mọi công tắc đặt riêng cho {name}?' });
/** What a key is for, in plain words, by the id of the inventory. */
const KEY_NAMES = {
  'key-hvr':['Releases of HVR', 'Bản phát hành HVR'], 'key-admin-auth':['Google sign-in in the admin panel', 'Đăng nhập Google ở admin panel'], 'key-hvr-auth':['Google sign-in in HVR', 'Đăng nhập Google ở HVR'], 'key-hub-link':['Link between a server and its account', 'Liên kết server với tài khoản'],
  'key-release':['Releases of HNMO', 'Bản phát hành HNMO'], 'key-licence':['Licences', 'Giấy phép'], 'oidc-hnmo':['GitHub may publish HNMO', 'GitHub được đăng bản HNMO'], 'hmac-release-publish':['Old key for publishing HNMO', 'Khoá cũ để đăng bản HNMO'], 'oidc-dktx':['GitHub may publish HVR', 'GitHub được đăng bản HVR'],
  'env-licence-key-secret':['Main key which protects the other keys', 'Khoá chính bảo vệ các khoá khác'], 'env-session-secret':['Your sign-in to this console', 'Đăng nhập console của anh'], 'env-console-slug':['Secret address of this console', 'Địa chỉ bí mật của console'], 'store-console-creds':['Your password and 6-digit code', 'Mật khẩu và mã 6 số của anh'],
  'env-hub-salt':['Counting visits per day', 'Đếm lượt truy cập theo ngày'], 'env-update-token-secret':['Update downloads of servers', 'Tải bản cập nhật của server'], 'env-account-secrets':['Accounts of the owners', 'Tài khoản của chủ server'], 'env-google-oauth':['Sign in with Google', 'Đăng nhập bằng Google'],
  'env-email-resend':['Sending e-mail', 'Gửi email'], 'env-payments':['Payments', 'Thanh toán'], 'store-vapid':['Notifications on your phone', 'Thông báo về điện thoại'], 'cf-turnstile':['Check against robots at sign-in', 'Chặn robot khi đăng nhập'],
  'cf-r2-and-edge':['Storage and address at Cloudflare', 'Kho lưu và tên miền ở Cloudflare'],
};
const t = (k) => T[lang][k] ?? T.en[k] ?? k;
const parseCsv = (val) => String(val || '').split(/[\\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
let state = null, tab = 'home', hostFilter = 'all';
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn); else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); } for (const kid of kids) if (kid != null) e.append(kid); return e; };
const when = (iso) => iso ? new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-AU', { timeZone:'Australia/Sydney', dateStyle:'medium', timeStyle:'short' }).format(new Date(iso)) : '';
const shortAt = (iso) => { if (!iso) return ''; const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone:'Australia/Sydney', day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false }).formatToParts(new Date(iso)).map((x) => [x.type, x.value])); return p.hour + ':' + p.minute + ' ' + p.day + '/' + p.month; };
const uaName = (ua) => { ua = String(ua || ''); const has = (x) => ua.includes(x); const dev = has('iPhone') ? 'iPhone' : has('iPad') ? 'iPad' : has('Android') ? 'Android' : has('Windows') ? 'Windows' : (has('Mac OS X') || has('Macintosh')) ? 'Mac' : has('Linux') ? 'Linux' : '?'; const br = has('Edg/') ? 'Edge' : has('Firefox/') ? 'Firefox' : (has('CriOS') || has('Chrome/')) ? 'Chrome' : has('Safari/') ? 'Safari' : ''; return br ? dev + ' · ' + br : dev; };
const SEASON_NAMES = { s6:'Season 6.3', s9:'Season 9', arena:'Arena', classic:'Classic 0.97d' };
const seasonNames = (ids) => (Array.isArray(ids) && ids.length ? ids : ['s6']).map((id) => SEASON_NAMES[id] || id).join(', ');
/** The country in the language of the page: from its code, or from the "VN · Vietnam" the Hub keeps. */
const countryName = (code) => { const two = /^([A-Z]{2})( · |$)/.exec(code || ''); try { return two ? new Intl.DisplayNames([lang], { type:'region' }).of(two[1]) : (code || ''); } catch { return code || ''; } };
/** A value of a list in the statistics; the server's "unknown" in the language of the page. */
const valueName = (value) => !value || /^unknown$/i.test(value) ? t('unknown') : value;
/** A feature's name; a part of a feature ("feature:part") keeps its part behind the name. */
const featureName = (id) => { const [main, ...part] = String(id).split(':'); const f = ((state && state.featureCatalog) || []).find((x) => x.id === main); return ((f && f.name && (f.name[lang] || f.name.en)) || main) + (part.length ? ' (' + part.join(':') + ')' : ''); };
const featureNames = (ids) => (ids || []).map(featureName).join(', ');
/** A closed box around a part of a page: its name, and in a few words how it stands. */
const part = (key, title, badge, ...body) => fold(key, [el('strong', { class:'grp-title', text: title }), badge ? el('span', { class:'badge ' + badge[0], text: badge[1] }) : null], { class:'item gap' }, ...body);
/** A browser by its name, from the id in the logs. */
const deviceName = (id) => { const d = ((state && state.devices) || []).find((x) => x.id === id); return d ? uaName(d.name) : String(id || '') || t('deviceGone'); };
const SYDNEY = 'Australia/Sydney';
/** An instant as a Sydney wall-clock time, in the form a datetime-local field takes. */
const sydneyLocal = (iso) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone:SYDNEY, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value])); return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute; };
/** The instant of a Sydney wall-clock time. In the hour which the clock change skips or repeats, the time of before the change counts. */
const sydneyToIso = (local) => {
  const wall = Date.parse(local + ':00Z');
  if (!Number.isFinite(wall)) return null;
  if (typeof Temporal !== 'undefined') return new Date(Temporal.ZonedDateTime.from(local + '[' + SYDNEY + ']', { disambiguation:'compatible' }).epochMilliseconds).toISOString();
  const offsetAt = (ms) => Date.parse(sydneyLocal(new Date(ms).toISOString()) + ':00Z') - ms;
  const first = wall - offsetAt(wall - 24 * 3600000), second = wall - offsetAt(first);
  const isIt = (ms) => sydneyLocal(new Date(ms).toISOString()) === local;
  return new Date(isIt(first) || !isIt(second) ? first : second).toISOString();
};
/** A box which is one line until it is opened; which ones are open survives a re-render. */
const openMem = {};
function fold(key, head, attrs, ...body) {
  const box = el('details', { ...attrs, class:'grp ' + ((attrs && attrs.class) || '') }, el('summary', { class:'grp-head' }, ...head), el('div', { class:'fold-body' }, ...body));
  if (openMem[key]) box.open = true;
  box.addEventListener('toggle', () => { openMem[key] = box.open; });
  return box;
}
// Lists that grow over time (owner, 14 Dec 2026): show the first few, a search box once the list is long, and
// "Show more". What was typed and how far it was opened survive a re-render of the tab.
const growMem = {};
function grow(key, items, render, text, size = 5, hint = 'searchList') {
  const mem = growMem[key] || (growMem[key] = { q:'', n:size });
  const box = el('div', { class:'grow' }), list = el('div'), more = el('button', { type:'button', class:'more' });
  const search = text && items.length > size ? el('input', { type:'search', placeholder:t(hint), 'aria-label':t(hint) }) : null;
  if (!search) mem.q = '';
  const draw = () => {
    const q = mem.q.trim().toLowerCase();
    const hits = q ? items.filter((i) => String(text(i)).toLowerCase().includes(q)) : items;
    list.replaceChildren(...hits.slice(0, mem.n).map(render));
    if (!hits.length && items.length) list.append(el('p', { class:'muted', text:t('noMatch') }));
    const rest = hits.length - mem.n;
    more.hidden = rest <= 0;
    more.textContent = t('showMore') + ' (' + Math.max(rest, 0) + ')';
  };
  more.addEventListener('click', () => { mem.n += Math.max(size, 20); draw(); });
  if (search) { search.value = mem.q; search.addEventListener('input', () => { mem.q = search.value; mem.n = size; draw(); }); box.append(el('div', { class:'list-search' }, search)); }
  box.append(list, more);
  draw();
  return box;
}
async function api(action, body) {
  const headers = { 'X-Console':'1' };
  const opts = body === undefined
    ? { credentials:'same-origin', headers }
    : { method:'POST', credentials:'same-origin', headers:{ ...headers, 'Content-Type':'application/json' }, body:JSON.stringify(body) };
  const r = await fetch(BASE + '/api/' + action, opts);
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && action !== 'login' && action !== 'setup') { showLogin(); throw new Error('sign in'); }
  if (!r.ok) throw new Error(data.error || data.message || r.status);
  return data;
}
function labels() {
  document.querySelectorAll('[data-t]').forEach((n) => { n.textContent = t(n.dataset.t); });
  const languageButton = document.getElementById('lang');
  languageButton.textContent = lang === 'vi' ? 'EN' : 'VI';
  languageButton.setAttribute('aria-label', lang === 'vi' ? 'English' : 'Tiếng Việt');
  languageButton.lang = lang === 'vi' ? 'en' : 'vi';
  document.getElementById('logout').textContent = t('signOut');
  if (typeof tabsLogout !== 'undefined') tabsLogout.textContent = t('signOut');
  document.documentElement.lang = lang;
}
let tabCache = {};
const cachedApi = (key, action) => (key in tabCache) ? Promise.resolve(tabCache[key]) : api(action).then((d) => { tabCache[key] = d; return d; });
let activeDialogCleanup = null;
function clearActiveDialog(skipFocusRestore) {
  if (activeDialogCleanup) { const fn = activeDialogCleanup; activeDialogCleanup = null; fn(skipFocusRestore); }
}
function showSetup() { clearActiveDialog(true); document.getElementById('app').hidden = true; document.getElementById('login').hidden = true; document.getElementById('setup').hidden = false; labels(); }
function showLogin() { clearActiveDialog(true); document.getElementById('setup').hidden = true; document.getElementById('setup-done').hidden = true; document.getElementById('app').hidden = true; document.getElementById('logout').hidden = true; document.getElementById('login').hidden = false; labels(); }
let editing = false, lastLoad = 0;
async function load(background) {
  const next = await api('state');
  lastLoad = Date.now();
  // A refresh in the background changes nothing on screen unless the data changed and nobody is busy in the page.
  if (background && state) {
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    const busy = document.activeElement && view.contains(document.activeElement) && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
    if (busy || view.querySelector('details[open]') || view.querySelector('[role="dialog"]')) { state = next; tabCache = {}; return; }
  }
  state = next; tabCache = {}; editing = false;
  document.getElementById('login').hidden = true; document.getElementById('app').hidden = false; document.getElementById('logout').hidden = false;
  const top = window.scrollY;
  render();
  if (background) window.scrollTo(0, top);
}
const menu = document.getElementById('menu');
const tabs = document.getElementById('tabs');
const viewTitle = document.getElementById('view-title');
const view = document.getElementById('view');
/**
 * Every box with a heading is one line until it is opened (owner, 26 Dec 2026), only the overview stays open. The button stands inside the heading, so a screen reader
 * still finds the heading; a box which draws itself again gets its button back and stays as it was.
 */
function foldCards() {
  for (const card of view.querySelectorAll('.card')) {
    const head = card.firstElementChild;
    if (!head || !/^H[23]$/.test(head.tagName) || head.querySelector('.fold-btn') || card.classList.contains('season-dialog')) continue;
    const key = 'card-' + tab + '-' + [...head.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join('').trim();
    if (!(key in foldMem)) foldMem[key] = tab !== 'home';
    const mark = el('button', { type:'button', class:'fold-btn', 'aria-expanded': String(!foldMem[key]), title: t('foldBox') });
    mark.append(...head.childNodes);
    head.append(mark);
    card.classList.toggle('folded', !!foldMem[key]);
    mark.addEventListener('click', () => { foldMem[key] = !foldMem[key]; card.classList.toggle('folded', foldMem[key]); mark.setAttribute('aria-expanded', String(!foldMem[key])); });
  }
}
const foldMem = {};
if (typeof MutationObserver === 'function') new MutationObserver(foldCards).observe(view, { childList:true, subtree:true });
function goTo(id) {
  tab = id;
  editing = false;
  menu.setAttribute('aria-expanded', 'false');
  render();
  viewTitle.focus({ preventScroll:true });
  viewTitle.scrollIntoView({ block:'nearest' });
}
menu.addEventListener('click', () => {
  menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') !== 'true'));
});
const doLogout = async () => { await api('logout', {}).catch(() => {}); state = null; showLogin(); };
const tabButtons = new Map();
for (const id of ['home', 'hosts', 'owners', 'stats', 'seasons', 'licences', 'commerce', 'bugs', 'downloads', 'hvr', 'security']) {
  const button = el('button', { type:'button', on:{ click:() => goTo(id) } });
  tabButtons.set(id, button);
  tabs.append(button);
}
const tabsLogout = el('button', { type:'button', class:'tabs-logout', text: t('signOut'), on:{ click:() => { menu.setAttribute('aria-expanded', 'false'); void doLogout(); } } });
tabs.append(tabsLogout);
const queueActions = document.getElementById('queue-actions');
const queues = [['licences', 'pendingRequests'], ['bugs', 'pendingReports']].map(([id, label]) => {
  const count = el('strong');
  const title = el('span');
  queueActions.append(el('button', { type:'button', on:{ click:() => goTo(id) } }, count, title));
  return { id, label, count, title };
});
function render() {
  clearActiveDialog(true);
  labels();
  const openRequests = state.requests.filter((r) => r.status === 'open').length + ((state.computerConfirm && state.computerConfirm.open) || []).length;
  const counts = { hosts: allMachines().length, licences: openRequests, bugs: state.pendingBugs };
  menu.textContent = t('menu') + ' · ' + t(tab);
  tabs.setAttribute('aria-label', t('menu'));
  for (const [id, button] of tabButtons) {
    button.textContent = t(id) + (id in counts ? ' (' + counts[id] + ')' : '');
    button.setAttribute('aria-pressed', String(tab === id));
  }
  for (const queue of queues) {
    queue.count.textContent = counts[queue.id];
    queue.title.textContent = t(queue.label);
  }
  viewTitle.textContent = t(tab);
  view.replaceChildren(VIEWS[tab]());
}
function orderResults(initial) {
  const results = el('div');
  const status = el('select', { id:'order-status' },
    ...[['', 'allOrders'], ['pending', 'pendingOrder'], ['verified', 'paid'], ['review', 'review']]
      .map(([value, label]) => el('option', { value, text:t(label) })));
  const from = el('input', { id:'order-from', type:'date' });
  const to = el('input', { id:'order-to', type:'date' });
  const submit = el('button', { type:'submit', class:'primary', text:t('filterOrders') });
  const clear = el('button', { type:'button', text:t('resetOrders'), on:{ click:() => {
    status.value = from.value = to.value = '';
    loadOrders(1, '');
  } } });
  const download = el('a', { text:t('exportOrders'), download:'' });
  const message = el('p', { role:'status' });
  const previous = el('button', { type:'button', text:t('previousOrders'), on:{ click:() => loadOrders(page - 1, applied) } });
  const next = el('button', { type:'button', text:t('nextOrders'), on:{ click:() => loadOrders(page + 1, applied) } });
  const pagination = el('div', { class:'row' }, previous, next);
  const list = el('div');
  let page = 1, applied = '';
  let pending = false;
  const field = (label, input) => el('label', {}, t(label), input);
  const form = el('form', { on:{ submit:event => {
    event.preventDefault();
    if (from.value && to.value && from.value > to.value) {
      message.textContent = t('ordersInvalid');
      return;
    }
    const query = new URLSearchParams();
    if (status.value) query.set('status', status.value);
    if (from.value) query.set('from', from.value);
    if (to.value) query.set('to', to.value);
    loadOrders(1, query.toString());
  } } }, el('div', { class:'grid' }, field('orderStatus', status), field('orderFrom', from), field('orderTo', to)),
    el('p', { class:'row' }, submit, clear, download));

  function display(data, number, query) {
    page = number;
    applied = query;
    const renderOrder = (order) => {
      const { currency, unitAmount, name } = order.package;
      const amount = new Intl.NumberFormat(lang, { style:'currency', currency }).format(currency === 'vnd' ? unitAmount : unitAmount / 100);
      const labels = [when(order.at), name, amount, order.id, t(order.paid ? 'paid' : 'pendingOrder'), order.flagged ? t('review') : ''];
      return el('div', { class:'line-row', text:labels.filter(Boolean).join(' · ') });
    };
    list.replaceChildren(data.orders.length ? grow('orders-page-' + number, data.orders, renderOrder, null, 5) : el('span'));
    previous.disabled = page === 1;
    next.disabled = !data.hasMore;
    pagination.hidden = page === 1 && !data.hasMore;
    message.textContent = data.orders.length ? t('orderPage') + ' ' + number : t('noOrders');
    download.href = BASE + '/api/licence-orders.csv' + (query ? '?' + query : '');
    download.hidden = data.orders.length === 0;
  }

  async function loadOrders(number, query) {
    if (pending) return;
    pending = true;
    const wasPreviousDisabled = previous.disabled;
    const wasNextDisabled = next.disabled;
    submit.disabled = clear.disabled = previous.disabled = next.disabled = true;
    message.textContent = t('ordersLoading');
    try {
      const params = new URLSearchParams(query);
      params.set('page', String(number));
      const data = await api('licence-orders?' + params.toString());
      display(data, number, query);
    } catch (error) {
      message.textContent = t(error.message === 'filters' ? 'ordersInvalid' : 'ordersUnavailable');
      previous.disabled = wasPreviousDisabled;
      next.disabled = wasNextDisabled;
    } finally {
      pending = false;
      submit.disabled = clear.disabled = false;
    }
  }

  results.append(form, message, list, pagination);
  display(initial, 1, '');
  return results;
}

const VIEWS = {
  home() {
    const wrap = el('div');
    const real = machines(false), week = Date.now() - 7 * 86400000;
    const inDays = (d) => (Date.parse(d) - Date.parse(state.today)) / 86400000;
    const inUse = (state.licences || []).filter((l) => !l.revoked && (!l.expires || l.expires >= state.today));
    const enrichedItems = (state.hostsEnrichment && state.hostsEnrichment.items) || [];
    const problems = real.map((m) => {
      const meta = enrichedItems.find((x) => x.machine === m.machine);
      return { m, flags: machineFlags(m, meta && meta.owner, meta && meta.plan).filter(([cls]) => cls === 'bad') };
    }).filter((x) => x.flags.length);
    const todo = el('div', { class:'todo' });
    const add = (cls, text, go) => todo.append(el('button', { type:'button', class:'todo-row', on:{ click: go } }, el('span', { class:'badge ' + cls, text: cls === 'bad' ? '!' : '•' }), el('span', { text }), el('span', { class:'muted', text: t('open') })));
    const openRequests = (state.requests || []).filter((r) => r.status === 'open').length;
    const expiring = inUse.filter((l) => l.expires && inDays(l.expires) <= 14).length;
    const say = (key, n) => t(key).replace('{n}', String(n));
    const nothing = el('p', { class:'ok', text: t('homeNothing') });
    const settle = () => { nothing.hidden = todo.children.length > 0; };
    const newComputers = ((state.computerConfirm && state.computerConfirm.open) || []).length;
    if (newComputers) add('warn', say('homeComputers', newComputers), () => goTo('licences'));
    const twoLicences = new Set(inUse.filter((l) => (l.confirmedFrom || []).length && otherLicencesHere(l).length).map((l) => l.machine)).size;
    if (twoLicences) add('warn', say('homeTwoLicences', twoLicences), () => goTo('licences'));
    if (openRequests) add('warn', say('homeRequests', openRequests), () => goTo('licences'));
    if (state.pendingBugs) add('warn', say('homeBugs', state.pendingBugs), () => goTo('bugs'));
    if (problems.length) add('bad', say('homeProblems', problems.length), () => { const box = view.querySelector('#home-problems'); if (box) { box.open = true; box.scrollIntoView({ block:'start' }); } });
    if (expiring) add('warn', say('homeExpiring', expiring), () => goTo('licences'));
    const dp = state.downloadPolicy;
    if (dp) {
      const names = [['client', 'downloadsClientTitle'], ['server', 'downloadsServerTitle'], ['windows', 'downloadsWindowsTitle'], ['macos', 'downloadsMacosTitle'], ['linux', 'downloadsLinuxTitle'], ['autoUpdates', 'downloadsAutoUpdatesTitle']].filter(([k]) => dp[k] === false).map(([, k]) => t(k));
      if (names.length) add('warn', t('homeDownloadsOff').replace('{names}', names.join(', ')), () => goTo('downloads'));
    }
    cachedApi('seasons', 'seasons').then((d) => { for (const r of (d && d.rules) || []) if (r.active) add('warn', t(r.scope === 'global' ? 'homeSeasonOff' : 'homeSeasonOffSome').replace('{name}', seasonNames([r.season])).replace('{n}', String((r.machineIds || []).length)), () => goTo('seasons')); settle(); }).catch(() => {});
    settle();
    wrap.append(el('div', { class:'card' }, el('h2', { text: t('homeTodo') }), nothing, todo));
    const peak = real.reduce((n, m) => Math.max(n, (m.host && m.host.latest && m.host.latest.players && m.host.latest.players.peak) || 0), 0);
    const owners = el('span', { text:'…' });
    const showOwners = (d) => { owners.textContent = String(new Set(Object.values((d && d.byMachine) || {}).map((x) => x.owner && x.owner.accountId).filter(Boolean)).size); };
    if (state.hostsEnrichment) showOwners(state.hostsEnrichment);
    else api('hosts').then((d) => { if (d && d.summary) state.hostsEnrichment = d; showOwners(d); }).catch(() => { owners.textContent = '–'; });
    wrap.append(el('div', { class:'card' }, el('h2', { text: t('homeNumbers') }), el('div', { class:'stats' }, stat('homeServers', String(real.length)), stat('homeActive', String(real.filter((m) => m.host && Date.parse(m.host.lastSeen) > week).length)),
      stat('homePlayers', String(peak)), stat('homeLicences', String(inUse.length)), el('div', {}, el('span', { class:'k', text: t('homeOwners') }), owners), stat('homeTests', String(machines(true).length)))));
    if (problems.length) wrap.append(fold('home-problems', [el('strong', { class:'grp-title', text: t('homeProblemList') }), el('span', { class:'badge bad', text: String(problems.length) })], { class:'item gap', id:'home-problems' },
      grow('home-problems', problems, ({ m, flags }) => el('div', { class:'line-row' }, el('div', {}, el('strong', { text: hostName(m) }), el('div', { class:'chips' }, ...flags.map(([cls, text]) => el('span', { class:'badge ' + cls, text })))), el('button', { type:'button', text: t('open'), on:{ click: () => openServer(m.machine) } })), ({ m }) => hostName(m), 5)));
    return wrap;
  },
  owners() {
    const wrap = el('div', {}, el('p', { class:'muted', text: t('ownersHint') }));
    const box = el('div');
    const draw = (data) => {
      const byM = (data && data.byMachine) || {}, groups = new Map();
      const everyone = allMachines();
      const machineById = (id) => everyone.find((x) => x.machine === id) || everyone.find((x) => provenOldId(x) === id);
      for (const m of everyone) {
        const o = (byM[m.machine] && byM[m.machine].owner) || null, id = (o && o.accountId) || '';
        if (!groups.has(id)) groups.set(id, { id, owner:o, list:[] });
        groups.get(id).list.push(m);
      }
      const all = [...groups.values()].sort((a, b) => !a.id - !b.id || String(b.owner && b.owner.lastLoginAt).localeCompare(String(a.owner && a.owner.lastLoginAt)));
      const nameOf = (g) => g.id ? (g.owner.displayName || g.owner.email || ownerDisplayText(g.owner)) : t('ownerNone');
      const some = (n, one, many) => n === 1 ? t(one) : t(many).replace('{n}', String(n));
      box.replaceChildren(all.length ? grow('owners', all, (g) => {
        const o = g.owner || {}, licences = (state.licences || []).filter((l) => l.machine && !l.revoked && (!l.expires || l.expires >= state.today) && g.list.includes(machineById(l.machine)));
        const facts = [g.id && o.displayName && o.email ? o.email : '', some(g.list.length, 'ownerServer', 'ownerServers'), licences.length ? some(licences.length, 'ownerLicence', 'ownerLicences') : '', g.id ? (o.lastLoginAt ? t('ownerLastSign') + ' ' + short(o.lastLoginAt) : t('ownerNever')) : ''].filter(Boolean).join(' · ');
        const section = (key, rows) => el('section', { class:'host-group' }, el('strong', { text: t(key) }), ...rows);
        return fold('owner-' + g.id, [el('strong', { class:'grp-title', text: nameOf(g) }), o.disabledAt ? el('span', { class:'badge bad', text: t('factDisabled') }) : null, el('span', { class:'muted facts', text: facts })], { class:'item gap' },
          g.id ? el('div', { class:'stats' }, stat('ownerSince', short(o.createdAt) || '–'), stat('ownerHow', ownerDisplayText(o))) : null,
          section('ownerListServers', [grow('owner-servers-' + g.id, g.list, (m) => el('div', { class:'line-row' }, el('div', {}, el('strong', { text: hostName(m) }), m.test ? el('span', { class:'badge warn', text: t('hostsFilterTest') }) : null, el('div', { class:'muted', text: [planText(licenceOf(m.machine)), m.host ? t('lastReportShort') + ' ' + short(m.host.lastSeen) : t('noReport')].join(' · ') })),
            el('button', { type:'button', text: t('open'), on:{ click: () => openServer(m.machine) } })), (m) => hostName(m) + ' ' + m.machine, 5)]),
          section('ownerListLicences', [licences.length ? grow('owner-licences-' + g.id, licences, (l) => el('div', { text: serverName(l.machine) + ': ' + planText(l) }), null, 5) : el('p', { class:'muted', text: t('ownerNoLicence') })]),
          g.id && (o.signInHistory || []).length ? section('ownerListSigns', [grow('owner-signs-' + g.id, o.signInHistory, (x) => el('div', { class:'muted', text: when(x.at) + ' · ' + x.method + ' · IP ' + (x.ip || '–') }), null, 5)]) : null);
      }, (g) => JSON.stringify([g.owner, g.list.map(hostName)]), 5) : el('p', { class:'muted', text: t('ownersEmpty') }));
    };
    if (state.hostsEnrichment) draw(state.hostsEnrichment); else box.append(el('p', { class:'muted', text:'…' }));
    api('hosts').then((d) => { if (d && d.summary) { state.hostsEnrichment = d; if (!box.querySelector || !box.querySelector('details[open]')) draw(d); } }).catch(() => { if (!state.hostsEnrichment) box.replaceChildren(el('p', { class:'bad', text: t('ownersFailed') })); });
    wrap.append(box);
    return wrap;
  },
  hosts() { return unifiedHostsView(); },
  requests() {
    const wrap = el('div');
    if (!state.requests.length) wrap.append(el('p', { class:'muted', text:t('none') })); else wrap.append(el('p', { class:'muted', text:t('swipeHint') }));
    const reqs = [...state.requests].sort((a, b) => (b.status === 'open') - (a.status === 'open') || String(b.at).localeCompare(String(a.at)));
    wrap.append(grow('requests', reqs, (r) => {
      const status = r.status === 'open' ? 'warn' : r.status === 'issued' ? 'ok' : 'muted';
      const parts = [
        el('div', { class:'stats' }, stat('requestOf', serverName(r.machine)), stat('contact', r.accountEmail || r.contact || '–'), stat('asked', r.players || '–'),
          stat('version', r.version), r.licensee ? stat('licence', r.licensee) : null, stat('machine', r.machine)),
        r.message ? el('p', { text:r.message }) : null];
      if (r.status === 'open') parts.push(issueForm({ request:r.id, licensee:r.name, maxPlayers:r.players || 30, machine:r.machine }),
        el('div', { class:'row' }, el('button', { type:'button', class:'danger', text:t('decline'), on:{ click:async () => { if (!confirm(t('declineAsk').replace('{name}', () => r.name))) return; await api('decline', { request:r.id }); await load(); } } })));
      const card = fold('request-' + r.id, [el('strong', { class:'grp-title', text:r.name }), el('span', { class:'badge ' + status, text:t(r.status) }),
        el('span', { class:'muted facts', text:[r.players ? t('askedFor').replace('{n}', String(r.players)) : '', when(r.at)].filter(Boolean).join(' · ') })], { class:'item' }, ...parts);
      return swipeable(card, t('askRequest'), () => forget('request', r.id));
    }, (r) => JSON.stringify(r), 5));
    return wrap;
  },
  commerce() {
    const panel = el('div', { 'aria-live':'polite' });
    const SEASONS = ['s6', 's9', 'classic', 'arena'];
    const BANKS = [['970436','Vietcombank'],['970407','Techcombank'],['970415','VietinBank'],['970418','BIDV'],['970405','Agribank'],['970422','MB Bank'],['970416','ACB'],['970432','VPBank'],['970423','TPBank'],['970403','Sacombank'],['970437','HDBank'],['970441','VIB'],['970443','SHB'],['970431','Eximbank'],['970426','MSB'],['970448','OCB'],['970440','SeABank'],['970449','LPBank'],['970454','Bản Việt (BVBank)'],['970429','SCB'],['970452','KienlongBank'],['970409','Bac A Bank'],['970425','ABBANK'],['970428','Nam A Bank'],['970433','VietBank'],['970427','VietABank'],['970412','PVcomBank'],['970419','NCB'],['970430','PGBank'],['970400','Saigonbank'],['970406','Vikki Bank (DongA Bank)'],['970424','Shinhan Bank'],['970458','UOB'],['970457','Woori Bank'],['963388','Timo'],['546034','CAKE by VPBank'],['546035','Ubank by VPBank']];
    const TEMPLATES = {
      month:    { kind:'plan', billing:'month', durationDays:31, maxPlayers:50, seasons:['s6'], vi:['Gói tháng', 'Tối đa 50 người chơi cùng lúc, nhận mọi bản cập nhật.'], en:['Monthly plan', 'Up to 50 players at once, every update.'] },
      year:     { kind:'plan', billing:'year', durationDays:366, maxPlayers:50, seasons:['s6'], vi:['Gói năm', 'Tối đa 50 người chơi cùng lúc trong 12 tháng, nhận mọi bản cập nhật.'], en:['Yearly plan', 'Up to 50 players at once for 12 months, every update.'] },
      lifetime: { kind:'plan', billing:'lifetime', durationDays:null, maxPlayers:50, seasons:['s6'], vi:['Gói vĩnh viễn', 'Tối đa 50 người chơi cùng lúc, trả một lần, dùng mãi.'], en:['Lifetime plan', 'Up to 50 players at once, paid once, yours for good.'] },
      players:  { kind:'addon', addon:'players', addPlayers:10, vi:['Thêm 10 người chơi', 'Thêm 10 người chơi cùng lúc cho license đang dùng.'], en:['+10 players', '10 more players at once on your licence.'] },
      folders:  { kind:'addon', addon:'folders', addFolders:1, vi:['Thêm 1 folder server', 'Cho chạy thêm 1 folder server cùng lúc trên máy đã có license.'], en:['+1 server folder', 'One more server folder at once on your licensed computer.'] },
      second:   { kind:'addon', addon:'second-machine', maxPlayers:20, vi:['Máy thứ hai', 'License cho máy thứ hai, tối đa 20 người, hết hạn cùng license chính.'], en:['Second computer', 'A licence for a second computer with up to 20 players.'] },
      upgrade:  { kind:'addon', addon:'upgrade', vi:['Nâng cấp gói', 'Nâng lên gói cao hơn cho thời gian còn lại của license.'], en:['Plan upgrade', 'Move to a higher plan for the rest of your licence.'] },
      move:     { kind:'addon', addon:'move', vi:['Chuyển sang máy khác', 'Chuyển license sang máy mới; máy này về bản miễn phí.'], en:['Move to another computer', 'Moves the licence to a new computer.'] },
      feature:  { kind:'addon', addon:'feature', features:['payments-vip'], vi:['Gói tính năng thương mại', 'Mở khoá gói tính năng thương mại/độc quyền trên server của bạn.'], en:['Commercial feature pack', 'Unlocks commercial and exclusive HNMO add-on features.'] },
    };
    const cents = text => { const n = Math.round(parseFloat(String(text).replace(',', '.')) * 100); return Number.isFinite(n) && n > 0 ? n : 0; };
    const dollars = value => value ? (value / 100).toFixed(2) : '';
    const both = (vi, en) => { vi = vi.trim(); en = en.trim(); return { vi:vi || en, en:en || vi }; };
    const slug = text => String(text).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
    const field = (label, input, hint) => el('label', {}, label, input, hint ? el('span', { class:'muted', text:hint }) : null);
    const choice = (options, value) => { const s = el('select'); for (const [v, text] of options) s.append(el('option', { value:v, text })); s.value = value; return s; };
    const check = (label, on) => { const i = el('input', { type:'checkbox' }); i.checked = !!on; return { i, node:el('label', { class:'check' }, i, el('span', { text:label })) }; };
    const badge = (text, cls) => el('span', { class:'badge' + (cls ? ' ' + cls : ''), text });
    const chip = (text, cls) => el('span', { class:'chip' + (cls ? ' ' + cls : ''), text });
    const money = (out, only) => {
      const parts = [];
      if (out.prices.vnd) parts.push(out.prices.vnd.toLocaleString('vi-VN') + ' ₫');
      if (out.prices.aud) parts.push('A$' + (out.prices.aud / 100).toFixed(2));
      if (out.prices.usd) parts.push('US$' + (out.prices.usd / 100).toFixed(2));
      return only ? parts : parts.join(' · ');
    };
    const priced = out => !!(out.prices.vnd || out.prices.aud || out.prices.usd);

    let policyView = { enforceFeatureGates: false, globalDisable: [], catalog: [] };
    const isFeaturePkgVisible = (o) => {
      if (o.addon !== 'feature') return true;
      if (!policyView.enforceFeatureGates) return false;
      const killed = policyView.globalDisable || [];
      return (o.features || []).length > 0 && !(o.features || []).some((fid) => killed.includes(fid) || killed.some((k) => fid.startsWith(k + ':')));
    };

    const packageCard = (p, getPlanIds, onRemove, onCopy, onChange) => {
      const f = {
        id: el('input', { maxlength:'40', value:p.id ?? '', placeholder:t('pkgIdAuto') }),
        kind: choice([['plan', t('kindPlan')], ['addon', t('kindAddon')], ['trial', t('kindTrial')]], p.kind),
        nameVi: el('input', { maxlength:'80', value:p.name?.vi ?? '' }), nameEn: el('input', { maxlength:'80', value:p.name?.en ?? '' }),
        descVi: el('textarea', { rows:'2', maxlength:'600' }), descEn: el('textarea', { rows:'2', maxlength:'600' }),
        players: el('input', { type:'number', min:'1', value:String(p.maxPlayers ?? 50) }),
        billing: choice([['month', t('bMonth')], ['year', t('bYear')], ['lifetime', t('bLifetime')]], p.billing === 'once' ? 'lifetime' : (p.billing ?? 'month')),
        vnd: el('input', { inputmode:'numeric', placeholder:'0', value:p.prices?.vnd ? String(p.prices.vnd) : '' }),
        aud: el('input', { inputmode:'decimal', placeholder:'0.00', value:dollars(p.prices?.aud) }),
        usd: el('input', { inputmode:'decimal', placeholder:'0.00', value:dollars(p.prices?.usd) }),
        order: el('input', { type:'number', value:String(p.order ?? 0) }),
        addon: choice([['players', t('aPlayers')], ['folders', t('aFolders')], ['upgrade', t('aUpgrade')], ['move', t('aMove')], ['second-machine', t('aSecond')], ['feature', t('aFeature')]], p.addon ?? 'players'),
        addPlayers: el('input', { type:'number', min:'1', value:String(p.addPlayers ?? 10) }),
        addFolders: el('input', { type:'number', min:'1', max:'50', value:String(p.addFolders ?? 1) }),
        upgradeTo: el('select'),
        featuresInput: featurePicker(p.features ?? []),
      };
      const fillUpgrade = () => { const keep = f.upgradeTo.value || p.upgradeTo || ''; f.upgradeTo.replaceChildren(...getPlanIds().map(id => el('option', { value:id, text:id }))); f.upgradeTo.value = keep; };
      f.descVi.value = p.description?.vi ?? ''; f.descEn.value = p.description?.en ?? '';
      const seasons = SEASONS.map(s => ({ s, ...check(t('season-' + s), (p.seasons ?? []).includes(s)) }));
      const active = check(t('pkgActive'), p.active !== false), highlight = check(t('pkgHighlight'), p.highlight === true);
      const addonBox = el('div', { class:'grid' }, field(t('addonKind'), f.addon), field(t('addPlayers'), f.addPlayers), field(t('addFolders'), f.addFolders), field(t('upgradeTo'), f.upgradeTo), pickerField('pkgFeatures', f.featuresInput));
      const seasonBox = el('div', { class:'row' }, el('strong', { text:t('seasonsLabel') }), ...seasons.map(x => x.node));
      const sync = () => {
        const addon = f.kind.value === 'addon', which = f.addon.value;
        addonBox.hidden = !addon;
        f.addPlayers.parentElement.hidden = !addon || which !== 'players';
        f.addFolders.parentElement.hidden = !addon || which !== 'folders';
        f.upgradeTo.parentElement.hidden = !addon || which !== 'upgrade';
        f.featuresInput.node.parentElement.hidden = !addon || which !== 'feature';
        f.players.parentElement.hidden = addon && which !== 'second-machine';
        seasonBox.hidden = addon;
        f.billing.parentElement.hidden = f.kind.value === 'trial' || addon;
      };
      const summary = el('summary', { class:'pkg-head' });
      const read = () => {
        const kind = f.kind.value;
        const out = { ...p, id:f.id.value.trim(), kind, name:both(f.nameVi.value, f.nameEn.value), description:both(f.descVi.value, f.descEn.value),
          order:Math.round(Number(f.order.value) || 0), active:active.i.checked, prices:{} };
        const vnd = Math.round(Number(f.vnd.value) || 0); if (vnd > 0) out.prices.vnd = vnd;
        const aud = cents(f.aud.value); if (aud) out.prices.aud = aud;
        const usd = cents(f.usd.value); if (usd) out.prices.usd = usd;
        if (highlight.i.checked) out.highlight = true; else delete out.highlight;
        out.seasons = kind === 'addon' ? (p.seasons ?? []) : seasons.filter(x => x.i.checked).map(x => x.s);
        out.billing = kind === 'trial' ? 'once' : kind === 'addon' ? 'lifetime' : f.billing.value;
        out.durationDays = out.billing === 'month' ? 31 : out.billing === 'year' ? 366 : (kind === 'trial' ? (p.durationDays ?? 14) : null);
        delete out.addon; delete out.addPlayers; delete out.addFolders; delete out.upgradeTo; delete out.maxPlayers; delete out.features;
        if (kind === 'addon') {
          out.addon = f.addon.value;
          if (out.addon === 'players') out.addPlayers = Math.round(Number(f.addPlayers.value) || 0);
          if (out.addon === 'folders') out.addFolders = Math.round(Number(f.addFolders.value) || 0);
          if (out.addon === 'second-machine') out.maxPlayers = Math.round(Number(f.players.value) || 0);
          if (out.addon === 'upgrade') out.upgradeTo = f.upgradeTo.value;
          if (out.addon === 'feature') out.features = f.featuresInput.get();
        } else out.maxPlayers = Math.round(Number(f.players.value) || 0);
        return out;
      };
      const facts = out => {
        if (out.kind === 'addon') return [t('kindAddon'), { players:'+' + out.addPlayers + ' ' + t('playersShort'), folders:'+' + out.addFolders + ' folder', upgrade:'→ ' + (out.upgradeTo || '?'), move:t('aMove'), 'second-machine':t('aSecond') + ' · ' + out.maxPlayers + ' ' + t('playersShort'), feature:(out.features || []).join(', ') || t('aFeature') }[out.addon] ?? ''];
        const span = out.kind === 'trial' ? (out.durationDays + ' ' + t('daysShort')) : out.billing === 'month' ? t('bMonth') : out.billing === 'year' ? t('bYear') : t('bLifetime');
        return [out.kind === 'trial' ? t('kindTrial') : t('kindPlan'), out.maxPlayers + ' ' + t('playersShort'), out.seasons.map(s => t('season-' + s).replace('Season ', 'S')).join(' + '), span];
      };
      const refresh = () => {
        const out = read();
        const hiddenNote = out.addon === 'feature' && !isFeaturePkgVisible(out);
        const state = out.kind === 'trial' ? badge(t('stFree'), 'ok') : !out.active ? badge(t('stOff'), 'bad') : hiddenNote ? badge(t('stHidden'), 'warn') : priced(out) ? badge(t('stOn'), 'ok') : badge(t('stNoPrice'), 'warn');
        summary.replaceChildren(el('span', { class:'pkg-name', text:(out.name[lang] || out.name.en || t('newPackage')) }),
          el('span', { class:'chips' }, ...money(out, true).map(x => chip(x, 'price'))), state,
          el('span', { class:'facts muted', text:facts(out).filter(Boolean).join(' · ') }));
        sync(); fillUpgrade(); onChange();
      };
      const body = el('div', { class:'pkg-body' },
        el('div', { class:'grid' }, field(t('pkgName') + ' (VI)', f.nameVi), field(t('pkgName') + ' (EN)', f.nameEn), field(t('pkgKind'), f.kind)),
        el('div', { class:'grid' }, field(t('pkgDesc') + ' (VI)', f.descVi), field(t('pkgDesc') + ' (EN)', f.descEn)),
        el('div', { class:'grid' }, field(t('pkgPlayers'), f.players), field(t('pkgBilling'), f.billing)),
        seasonBox, addonBox,
        el('h3', { text:t('pricesTitle') }), el('p', { class:'muted', text:t('pricesHint') }),
        el('div', { class:'grid' }, field(t('priceVnd'), f.vnd), field(t('priceAud'), f.aud), field(t('priceUsd'), f.usd)),
        el('div', { class:'row' }, active.node, highlight.node),
        el('details', {}, el('summary', { text:t('advanced') }), el('div', { class:'grid' }, field(t('pkgId'), f.id), field(t('pkgOrder'), f.order))),
        el('p', { class:'row' }, el('button', { type:'button', text:t('copyPackage'), on:{ click:onCopy } }),
          el('button', { type:'button', class:'danger', text:t('removePackage'), on:{ click:() => { if (confirm(t('removePackageAsk'))) onRemove(); } } })));
      const node = el('details', { class:'card pkg' }, summary, body);
      node.addEventListener('input', refresh); node.addEventListener('change', refresh);
      refresh();
      return { node, read, refresh };
    };

    api('licence-commerce?page=1').then(({ packages, orders, hasMore, shopOrders, bank, payStatus, donate, donations }) => {
      const cards = [];
      const GROUPS = ['trial', 'month', 'year', 'lifetime', 'addon'];
      const groupOf = o => o.kind === 'trial' ? 'trial' : o.kind === 'addon' ? 'addon' : o.billing === 'month' ? 'month' : o.billing === 'year' ? 'year' : 'lifetime';
      const groupBox = {};
      for (const g of GROUPS) { const head = el('summary', { class:'grp-head' }); const box = el('details', { class:'grp' }, head); groupBox[g] = { box, head, list:box.appendChild(el('div', { class:'pkg-list' })) }; }
      const packageList = el('div', { class:'pkg-groups' }, ...GROUPS.map(g => groupBox[g].box));
      const preview = el('div', { class:'card' });
      const stats = el('p', { class:'muted' });
      const bar = el('p', { class:'muted', role:'status' });
      const message = el('p', { role:'status' });
      const save = el('button', { type:'submit', class:'primary', text:t('save') });
      const savebar = el('div', { class:'savebar' }, save, bar, message);
      savebar.hidden = true;
      const planIds = () => cards.map(c => c.read()).filter(o => o.kind === 'plan' && o.id).map(o => o.id);
      const changed = () => {
        const all = cards.map(c => c.read());
        const on = all.filter(o => o.kind !== 'trial' && o.active && priced(o)).length, none = all.filter(o => o.kind !== 'trial' && o.active && !priced(o)).length, off = all.filter(o => !o.active).length;
        for (const g of GROUPS) {
          const members = cards.map(c => ({ c, o:c.read() })).filter(x => groupOf(x.o) === g);
          for (const x of members) if (x.c.node.parentElement !== groupBox[g].list) groupBox[g].list.append(x.c.node);
          const live = members.filter(x => x.o.kind === 'trial' || (x.o.active && priced(x.o))).length;
          groupBox[g].head.replaceChildren(el('span', { class:'grp-title', text:t('grp-' + g) }), chip(members.length + ' ' + t('pkgCount')), live ? badge(live + ' ' + t('stOn').toLowerCase(), 'ok') : badge(t('stNoPrice'), 'warn'));
          groupBox[g].box.hidden = members.length === 0;
        }
        stats.textContent = t('statsLine').replace('{on}', on).replace('{none}', none).replace('{off}', off);
        const shown = all.filter(o => o.active && (o.kind === 'trial' || priced(o)) && isFeaturePkgVisible(o)).sort((a, b) => a.order - b.order);
        const row = o => el('li', {}, el('strong', { text:(o.name[lang] || o.name.en) + ' ' }), el('span', { class:'muted', text:(o.description[lang] || o.description.en) + ' ' }), el('span', { class:'chips' }, ...(o.kind === 'trial' ? [chip(t('stFree'), 'price')] : money(o, true).map(x => chip(x, 'price')))));
        const plans = shown.filter(o => o.kind !== 'addon'), extras = shown.filter(o => o.kind === 'addon');
        preview.replaceChildren(el('h2', { text:t('previewTitle') }), el('p', { class:'muted', text:t('previewHint') }),
          shown.length ? el('div', {}, plans.length ? el('h3', { text:t('previewPlans') }) : null, plans.length ? el('ul', { class:'list' }, ...plans.map(row)) : null,
            extras.length ? el('h3', { text:t('previewExtras') }) : null, extras.length ? el('ul', { class:'list' }, ...extras.map(row)) : null) : el('p', { class:'warn', text:t('previewNone') }));
        bar.textContent = editing ? t('unsaved') : '';
        savebar.hidden = !editing && !message.textContent;
      };
      const groupLimit = Object.fromEntries(GROUPS.map((g) => [g, 5]));
      const syncGroupLimits = () => {
        for (const g of GROUPS) {
          const box = groupBox[g].list;
          const pkgNodes = [...box.children].filter((n) => n.classList && n.classList.contains('pkg-card'));
          for (const oldBtn of [...box.children].filter((n) => n.classList && n.classList.contains('more'))) oldBtn.remove();
          pkgNodes.forEach((n, idx) => { n.hidden = idx >= groupLimit[g]; });
          if (pkgNodes.length > groupLimit[g]) {
            box.append(el('button', { type:'button', class:'more', text: t('more').replace('{n}', String(pkgNodes.length - groupLimit[g])), on:{ click: () => { groupLimit[g] += 5; syncGroupLimits(); } } }));
          }
        }
      };
      const addCard = (p, open) => {
        const c = packageCard(p, planIds, () => { cards.splice(cards.indexOf(c), 1); c.node.remove(); editing = true; message.textContent = ''; changed(); syncGroupLimits(); },
          () => { const copy = { ...c.read(), id:'', name:{ vi:c.read().name.vi + ' (2)', en:c.read().name.en + ' (2)' }, order:c.read().order + 1 }; const n = addCard(copy, true); c.node.after(n.node); editing = true; message.textContent = ''; changed(); },
          () => { if (editing) bar.textContent = t('unsaved'); changed(); });
        cards.push(c); const g = groupOf(c.read()); groupBox[g].list.append(c.node); if (open) { c.node.open = true; groupBox[g].box.open = true; groupLimit[g] = Math.max(groupLimit[g], groupBox[g].list.children.length); } syncGroupLimits(); return c;
      };
      packages.forEach(p => addCard(p, false));
      changed();
      syncGroupLimits();

      const markEdited = () => { editing = true; message.textContent = ''; changed(); };
      packageList.addEventListener('input', markEdited);
      packageList.addEventListener('change', markEdited);
      const template = choice(Object.keys(TEMPLATES).map(k => [k, t('tpl-' + k)]), 'month');
      const create = el('button', { type:'button', class:'primary', text:t('createFromTemplate'), on:{ click:() => {
        const tpl = TEMPLATES[template.value];
        const base = { id:'', kind:tpl.kind, name:{ vi:tpl.vi[0], en:tpl.en[0] }, description:{ vi:tpl.vi[1], en:tpl.en[1] }, seasons:tpl.seasons ?? [], billing:tpl.billing ?? 'once',
          durationDays:tpl.durationDays ?? null, prices:{}, order:(cards.length + 1) * 10, active:true, addon:tpl.addon, addPlayers:tpl.addPlayers, addFolders:tpl.addFolders, maxPlayers:tpl.maxPlayers, features:tpl.features };
        const c = addCard(base, true); editing = true; message.textContent = ''; changed(); c.node.scrollIntoView({ block:'nearest' });
      } } });
      const uniqueIds = () => {
        const outs = cards.map(c => c.read()), used = new Set(outs.map(o => o.id).filter(Boolean));
        return outs.map(o => {
          if (o.id) return o;
          let base = slug(o.name.en) || (o.addon ? 'addon' : o.kind), id = base, n = 2;
          while (used.has(id)) id = base + '-' + n++;
          used.add(id); return { ...o, id };
        });
      };
      const form = el('form', { on:{ submit:async event => {
        event.preventDefault();
        save.disabled = true;
        try {
          const list = uniqueIds();
          await api('licence-commerce', { packages:list });
          cards.forEach((c, i) => { c.node.querySelector('input[maxlength="40"]').value = list[i].id; });
          editing = false; message.textContent = t('saved'); changed();
        } catch {
          message.textContent = t('invalidPackages');
          savebar.hidden = false;
        } finally {
          save.disabled = false;
        }
      } } }, el('p', { text:t('commerceHint') }), stats, packageList,
        el('div', { class:'card toolbar' }, el('div', { class:'row' }, el('strong', { text:t('newPackageTitle') }), template, create)),
        savebar);
      changed();

      const status = payStatus ?? {};
      const stripeBox = el('div', { class:'card' }, el('h2', {}, 'Stripe ', badge(status.stripe ? t('ready') : t('notReady'), status.stripe ? 'ok' : 'warn')),
        el('p', { class:'muted', text:status.stripe === 'live' ? t('stripeLive') : status.stripe === 'test' ? t('stripeTest') : t('stripeOff') }),
        el('p', { class:'muted', text:t('webhookIs') + ' ' + location.origin + '/api/licence-stripe' }), el('p', { class:'muted', text:t('stripeMin') }));

      const payosFields = { clientId:el('input', { type:'password', autocomplete:'off' }), apiKey:el('input', { type:'password', autocomplete:'off' }), checksumKey:el('input', { type:'password', autocomplete:'off' }) };
      const payosMessage = el('p', { role:'status' });
      const sendPayos = async value => {
        try { const r = await api('shop-payos', { payos:value }); payosMessage.textContent = t('saved') + ' · ' + (r.payStatus?.payos ? t('payosOn') : t('payosOff')); for (const i of Object.values(payosFields)) i.value = ''; } catch { payosMessage.textContent = t('invalidPayos'); }
      };
      const payosState = status.payos === 'site' ? t('payosSite') : status.payos === 'console' ? t('payosOn') + ' (…' + status.payosClientTail + ')' : t('payosOff');
      const payosBox = el('form', { class:'card', on:{ submit:event => { event.preventDefault(); sendPayos(Object.fromEntries(Object.entries(payosFields).map(([k, i]) => [k, i.value.trim()]))); } } },
        el('h2', {}, 'PayOS ', badge(status.payos ? t('ready') : t('notReady'), status.payos ? 'ok' : 'warn')), el('p', { class:'muted', text:t('payosHint') }), el('p', { text:payosState }),
        el('p', { class:'muted', text:t('webhookIs') + ' ' + location.origin + '/api/licence-payos' }),
        el('div', { class:'grid' }, field('Client ID', payosFields.clientId), field('API Key', payosFields.apiKey), field('Checksum Key', payosFields.checksumKey)),
        el('p', { class:'row' }, el('button', { type:'submit', class:'primary', text:t('save') }), el('button', { type:'button', text:t('bankClear'), on:{ click:() => sendPayos(null) } })), payosMessage);

      const bankSelect = el('select');
      bankSelect.append(el('option', { value:'', text:t('pickBank') }));
      const bankList = BANKS.slice();
      if (bank?.bin && !bankList.some(b => b[0] === bank.bin)) bankList.push([bank.bin, 'BIN ' + bank.bin]);
      for (const [bin, name] of bankList) bankSelect.append(el('option', { value:bin, text:name + ' (' + bin + ')' }));
      bankSelect.value = bank?.bin ?? '';
      const fields = {
        account: el('input', { maxlength:'19', value:bank?.account ?? '' }),
        accountName: el('input', { maxlength:'50', value:bank?.accountName ?? '' }),
        notePrefix: el('input', { maxlength:'8', value:bank?.notePrefix ?? 'HNMO' }),
      };
      const bankMessage = el('p', { role:'status' });
      const sendBank = async value => {
        try { await api('shop-bank', { bank:value }); bankMessage.textContent = t('saved'); } catch { bankMessage.textContent = t('invalidBank'); }
      };
      const bankForm = el('form', { class:'card', on:{ submit:event => { event.preventDefault(); sendBank({ bin:bankSelect.value, ...Object.fromEntries(Object.entries(fields).map(([k, i]) => [k, i.value])) }); } } },
        el('h2', {}, t('bankTitle') + ' ', badge(bank ? t('ready') : t('notReady'), bank ? 'ok' : 'warn')), el('p', { class:'muted', text:t('bankHint') }),
        el('div', { class:'grid' }, field(t('bankBin'), bankSelect), field(t('bankAccount'), fields.account),
          field(t('bankName'), fields.accountName), field(t('bankPrefix'), fields.notePrefix)),
        el('p', { class:'row' }, el('button', { type:'submit', class:'primary', text:t('save') }),
          el('button', { type:'button', text:t('bankClear'), on:{ click:() => sendBank(null) } })), bankMessage);

      // One folding row per payment method (owner, 14 Dec 2026): status on the row, details on tap.
      const fold = (box) => {
        const head = box.querySelector('h2');
        const summary = el('summary', { class:'grp-head' }, el('strong', {}, ...head.childNodes));
        head.remove();
        const body = el('div', { class:'fold-body' }, ...box.childNodes);
        box.classList.remove('card');
        box.append(el('details', { class:'grp' }, summary, body));
        return box;
      };
      [stripeBox, payosBox, bankForm].forEach(fold);
      const limitsBox = el('div', { class:'card' }, el('h2', { text:t('limitsTitle') }), el('p', { class:'muted', text:t('limitsHint') }), el('p', { class:'muted', text:t('commerceUnavailable') }));
      const drawLimits = state => {
        const toggle = el('button', { type:'button', class:state.enforce ? '' : 'primary', text:state.enforce ? t('limitsTurnOff') : t('limitsTurnOn'), on:{ click:async () => {
          if (!state.enforce && !confirm(t('limitsOnAsk'))) return;
          try { const next = await api('limits-enforce', { enforce:!state.enforce }).then(() => api('limits')); lastLimits = next; drawLimits(next); } catch { limitsBox.append(el('p', { class:'bad', text:t('invalidPackages') })); }
        } } });
        const flagText = flag => flag.kind === 'folders'
          ? t('flagFolders').replace('{machine}', () => serverName(flag.subject)).replace('{count}', (flag.capped ? '≥' : '') + flag.count).replace('{allowed}', flag.allowed)
          : t('flagAddress').replace('{code}', flag.subject).replace('{count}', (flag.capped ? '≥' : '') + flag.count);
        const aside = flag => el('button', { type:'button', text:t('flagAside'), on:{ click:async () => { try { await api('limits-aside', { key:flag.key, fingerprint:flag.fingerprint }); } catch {} const next = await api('limits'); lastLimits = next; drawLimits(next); } } });
        const flags = state.flags.length
          ? grow('commerce-flags', state.flags, flag => el('div', { class:'line-row' }, el('div', {}, el('strong', { text:flagText(flag) }), el('span', { class:'muted', text:' · ' + when(flag.last) + ' ' }),
              ...(flag.kind === 'folders' ? [flag.subject] : flag.machines || []).map((id) => el('div', { class:'who-box' }, el('strong', { text:serverName(id) }), ...whoLines(id)))), aside(flag)), null, 5)
          : el('p', { class:'muted', text:t('noFlags') });
        limitsBox.replaceChildren(el('h2', {}, t('limitsTitle') + ' ', badge(state.enforce ? t('limitsOn') : t('limitsOff'), state.enforce ? 'ok' : 'warn')), el('p', { class:'muted', text:t('limitsHint') }),
          el('p', { class:'muted', text:state.enforce ? t('limitsOnNote') : t('limitsOffNote') }), el('p', {}, toggle), el('h3', { text:t('flagsTitle') }), flags);
      };
      let lastLimits = null;
      api('limits').then((d) => { lastLimits = d; drawLimits(d); }).catch(() => {});
      withOwners(() => { if (lastLimits && limitsBox.isConnected) drawLimits(lastLimits); });

      const featuresBox = el('div', { class:'card' }, el('h2', { text:t('featuresTitle') }), el('p', { class:'muted', text:t('featuresHint') }), el('p', { class:'muted', text:'…' }));
      const drawFeatures = (fp) => {
        policyView = fp;
        const catalog = fp.catalog || [];
        const catalogIds = new Set(catalog.map(c => c.id));
        const customKilled = (fp.globalDisable || []).filter(id => !catalogIds.has(id));
        const gateBtn = el('button', { type:'button', class:fp.enforceFeatureGates ? '' : 'primary', text:fp.enforceFeatureGates ? t('featuresTurnOff') : t('featuresTurnOn'), on:{ click:async () => {
          if (!fp.enforceFeatureGates && !confirm(t('featuresOnAsk'))) return;
          try { const next = await api('features-policy', { enforceFeatureGates: !fp.enforceFeatureGates }); state.featurePolicy = next; drawFeatures(next); } catch {}
        } } });
        const killChecks = catalog.map(item => check((item.name[lang] || item.name.en), (fp.globalDisable || []).includes(item.id)));
        const customKillInput = el('input', { maxlength:'250', value:customKilled.join(', '), placeholder:'ultimate-autoplay:boss-alerts' });
        const killStatus = el('span', { class:'muted', role:'status' });
        const killSaveBtn = el('button', { type:'button', class:'danger', text:t('killSave'), on:{ click:async () => {
          const picked = catalog.filter((_, idx) => killChecks[idx].i.checked).map(item => item.id);
          const extra = parseCsv(customKillInput.value);
          const more = [...picked, ...extra].filter((id) => !(fp.globalDisable || []).includes(id));
          if (more.length && !confirm(t('killAsk').replace('{names}', () => featureNames(more)))) return;
          try {
            const next = await api('features-policy', { globalDisable: [...picked, ...extra] });
            state.featurePolicy = next;
            drawFeatures(next);
            killStatus.textContent = t('saved');
          } catch { killStatus.textContent = t('invalidPackages'); }
        } } });
        featuresBox.replaceChildren(
          el('h2', {}, t('featuresTitle') + ' ', badge(fp.enforceFeatureGates ? t('featuresOn') : t('featuresOff'), fp.enforceFeatureGates ? 'ok' : 'warn')),
          el('p', { class:'muted', text:t('featuresHint') }),
          el('p', { class:'muted', text:fp.enforceFeatureGates ? t('featuresOnNote') : t('featuresOffNote') }),
          el('p', {}, gateBtn),
          el('h3', { text:t('killSwitchTitle') }),
          el('p', { class:'muted', text:t('killSwitchHint') }),
          el('div', { class:'grid' }, ...killChecks.map(c => c.node)),
          el('details', { class:'picker' }, el('summary', { text:t('killMore') }), field(t('killCustomLabel'), customKillInput)),
          el('div', { class:'row', style:'margin-top:8px' }, killSaveBtn, killStatus)
        );
        cards.forEach(c => c.refresh());
        changed();
      };
      if (state.featurePolicy && state.featureCatalog) drawFeatures({ ...state.featurePolicy, catalog: state.featureCatalog });
      else api('features').then(drawFeatures).catch(() => {});

      const dCfg = donate || { enabled:false, methods:{ qr:true, transfer:true, other:true }, amounts:[50000, 100000, 200000, 500000], stripTitle:{ en:'Support HNMO', vi:'Ủng hộ phát triển HNMO' }, stripMessage:{ en:'Enjoying HNMO?', vi:'HNMO hữu ích với bạn?' }, buttonLabel:{ en:'Donate', vi:'Ủng hộ' }, thankYou:{ en:'Thank you for supporting HNMO!', vi:'Cảm ơn bạn đã ủng hộ HNMO!' } };
      const chk = (checked, label) => {
        const input = el('input', { type:'checkbox' });
        input.checked = !!checked;
        return { input, node:el('label', { class:'row' }, input, label) };
      };
      const dEnabled = chk(dCfg.enabled, t('donateEnable'));
      const dQr = chk(dCfg.methods?.qr, t('donateQr'));
      const dTransfer = chk(dCfg.methods?.transfer, t('donateTransfer'));
      const dOther = chk(dCfg.methods?.other, t('donateOther'));
      const dAmounts = el('input', { value:(dCfg.amounts || []).join(', ') });
      const dTitleEn = el('input', { maxlength:'80', value:dCfg.stripTitle?.en ?? '' });
      const dTitleVi = el('input', { maxlength:'80', value:dCfg.stripTitle?.vi ?? '' });
      const dMsgEn = el('input', { maxlength:'240', value:dCfg.stripMessage?.en ?? '' });
      const dMsgVi = el('input', { maxlength:'240', value:dCfg.stripMessage?.vi ?? '' });
      const dBtnEn = el('input', { maxlength:'40', value:dCfg.buttonLabel?.en ?? '' });
      const dBtnVi = el('input', { maxlength:'40', value:dCfg.buttonLabel?.vi ?? '' });
      const dThanksEn = el('input', { maxlength:'300', value:dCfg.thankYou?.en ?? '' });
      const dThanksVi = el('input', { maxlength:'300', value:dCfg.thankYou?.vi ?? '' });
      const donateMsg = el('p', { role:'status' });
      const donateBadge = badge(dCfg.enabled ? t('donateOn') : t('donateOff'), dCfg.enabled ? 'ok' : 'warn');
      const donateBox = el('form', { class:'card', on:{ submit:async event => {
        event.preventDefault();
        const rawAmounts = dAmounts.value.split(',').map(s => s.trim()).filter(Boolean);
        if (rawAmounts.some(s => !/^\\d+$/.test(s))) { donateMsg.textContent = t('donateBad'); return; }
        const parsedAmounts = rawAmounts.map(Number);
        try {
          const res = await api('shop-donate', { donate:{
            enabled: dEnabled.input.checked,
            methods: { qr:dQr.input.checked, transfer:dTransfer.input.checked, other:dOther.input.checked },
            amounts: parsedAmounts,
            stripTitle: { en:dTitleEn.value, vi:dTitleVi.value },
            stripMessage: { en:dMsgEn.value, vi:dMsgVi.value },
            buttonLabel: { en:dBtnEn.value, vi:dBtnVi.value },
            thankYou: { en:dThanksEn.value, vi:dThanksVi.value },
          } });
          dAmounts.value = (res.donate?.amounts || []).join(', ');
          donateBadge.textContent = res.donate?.enabled ? t('donateOn') : t('donateOff');
          donateBadge.className = 'badge ' + (res.donate?.enabled ? 'ok' : 'warn');
          donateMsg.textContent = t('saved');
        } catch { donateMsg.textContent = t('donateBad'); }
      } } },
        el('h2', {}, t('donateTitle') + ' ', donateBadge),
        el('p', { class:'muted', text:t('donateHint') }),
        el('div', { class:'grid' }, dEnabled.node, dQr.node, dTransfer.node, dOther.node),
        field(t('donateAmounts'), dAmounts),
        el('div', { class:'grid' },
          field(t('donateTitleEn'), dTitleEn), field(t('donateTitleVi'), dTitleVi),
          field(t('donateMsgEn'), dMsgEn), field(t('donateMsgVi'), dMsgVi),
          field(t('donateBtnEn'), dBtnEn), field(t('donateBtnVi'), dBtnVi),
          field(t('donateThanksEn'), dThanksEn), field(t('donateThanksVi'), dThanksVi)),
        el('p', { class:'row' }, el('button', { type:'submit', class:'primary', text:t('save') })),
        donateMsg);

      const list = el('ul', { class:'list' });
      if (!shopOrders.length) list.append(el('li', { class:'muted', text:t('noShopOrders') }));
      for (const o of shopOrders) {
        const name = o.name[lang] ?? o.name.en;
        const line = [when(o.at), name, o.amount, o.provider, t('st-' + o.status), o.transferCode, o.machine ? serverName(o.machine) : '', o.toMachine ? '→ ' + serverName(o.toMachine) : '', o.licenceId, o.note].filter(Boolean).join(' · ');
        const item = el('div', { class:'order-row', text:line });
        if (o.status === 'awaiting-transfer') {
          const act = (action, ask) => el('button', { type:'button', text:t(action === 'shop-order-paid' ? 'markPaid' : 'cancelOrder'), on:{ click:async () => {
            if (ask && !confirm(t('confirmPaid') + ' · ' + o.amount + ' · ' + o.transferCode)) return;
            if (!ask && !confirm(t('cancelOrderAsk').replace('{order}', () => [name, o.amount, o.transferCode].filter(Boolean).join(' · ')))) return;
            await api(action, { order:o.id });
            render();
          } } });
          item.append(' ', act('shop-order-paid', true), ' ', act('shop-order-cancel', false));
        }
        const deletable = ['pending', 'awaiting-transfer', 'cancelled', 'expired'].includes(o.status);
        list.append(el('li', {}, deletable ? swipeable(item, t('askOrder'), async () => { await api('forget', { kind:'order', id:o.id }); render(); }) : item));
      }

      const donationsList = el('ul', { class:'list' });
      const donationRows = donations || [];
      if (!donationRows.length) donationsList.append(el('li', { class:'muted', text:t('noDonations') }));
      for (const d of donationRows) {
        const statusLabel = d.status === 'failed' ? t('donateStFailed') : d.status === 'refunded' ? t('donateStRefunded') : t('st-' + d.status);
        const line = [when(d.at), d.machine ? serverName(d.machine) : '', d.request ? d.request : t('donateStandalone'), d.amount, d.provider, statusLabel, d.transferCode, d.orderCode ? 'PayOS#' + d.orderCode : '', d.note].filter(Boolean).join(' · ');
        const item = el('div', { class:'order-row', text:line });
        if (d.status === 'awaiting-transfer') {
          const act = (action, ask) => el('button', { type:'button', text:t(action === 'shop-donation-paid' ? 'markPaid' : 'cancelOrder'), on:{ click:async () => {
            if (ask && !confirm(t('confirmDonationPaid') + ' · ' + d.amount + ' · ' + d.transferCode)) return;
            await api(action, { donation:d.id });
            render();
          } } });
          item.append(' ', act('shop-donation-paid', true), ' ', act('shop-donation-cancel', false));
        }
        const deletable = ['pending', 'awaiting-transfer', 'cancelled', 'expired', 'failed'].includes(d.status);
        donationsList.append(el('li', {}, deletable ? swipeable(item, t('askDonation'), async () => { await api('forget', { kind:'donation', id:d.id }); render(); }) : item));
      }

      const rowsOf = (key, rows, ul) => rows.length ? grow(key, [...ul.children].map((li) => el('div', { class:'line-row' }, ...li.childNodes)), (x) => x, (x) => x.textContent) : ul;
      const waiting = (rows) => rows.filter((x) => x.status === 'awaiting-transfer').length;
      const count = (rows) => waiting(rows) ? ['warn', t('st-awaiting-transfer') + ': ' + waiting(rows)] : ['', String(rows.length)];
      const ledgers = [part('sec-orders', t('shopOrders'), count(shopOrders), rowsOf('orders', shopOrders, list)), part('sec-donations', t('donationsListTitle'), count(donationRows), rowsOf('donations', donationRows, donationsList))];

      panel.replaceChildren(form, preview, el('h2', { text:t('paymentTitle') }), el('div', { class:'methods' }, stripeBox, payosBox, bankForm), limitsBox, featuresBox, donateBox, ...ledgers, part('sec-old-orders', t('orderReview'), null, orderResults({ orders, hasMore })));
    }).catch((error) => { console.error(error); panel.textContent = t('commerceUnavailable'); });
    return panel;
  },
  licences() {
    // Requests and licences on one tab (owner, 14 Dec 2026): requests first, then legacy cutover config, the issue form, and every licence.
    const open = state.requests.filter((r) => r.status === 'open').length;
    const cutoverInput = el('input', { value: state.legacyCutoverUtc || '', placeholder:'2026-12-20T00:00:00Z', maxlength:'40' });
    const cutoverStatus = el('span', { class:'muted', role:'status' });
    const cutoverCard = el('form', {},
      el('p', { class:'muted', text: (state.legacyCutoverUtc ? state.legacyCutoverUtc + (state.legacyCutoverSource ? ' (' + state.legacyCutoverSource + ')' : '') : t('legacyCutoverUnset')) + ' — ' + t('legacyCutoverHint') }),
      el('div', { class:'row' }, cutoverInput, el('button', { type:'submit', text: t('legacyCutoverSave') }), cutoverStatus));
    cutoverCard.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('legacy-cutover', { legacyCutoverUtc: cutoverInput.value.trim() });
        cutoverStatus.textContent = t('saved');
        await load();
      } catch { cutoverStatus.textContent = t('legacyCutoverBad'); }
    });
    const wrap = el('div', {}, newComputersBox(), part('sec-requests', t('requests') + ' (' + open + ')', open ? ['warn', String(open)] : null, VIEWS.requests()), newComputersSettings(),
      grantForm(), fold('grant-manual', [el('strong', { class:'grp-title', text: t('grantManual') })], { class:'item gap' }, issueForm({})),
      fold('legacy-cutover', [el('strong', { class:'grp-title', text: t('legacyCutoverTitle') })], { class:'item gap' }, cutoverCard));
    const auto = state.licences.filter(isAutoWithdrawn);
    if (auto.length) wrap.append(fold('auto-withdrawn', [el('strong', { class:'grp-title', text: t('autoTitle') + ' (' + auto.length + ')' })], { class:'item gap' },
      el('p', { class:'muted', text: t('autoHint') }),
      grow('auto-withdrawn', auto, (l) => el('div', { class:'line-row' }, el('div', {}, el('strong', { text: l.licensee }), el('div', { class:'muted', text: [l.machine ? serverName(l.machine) : t('unbound'), planText(l), when(l.revoked)].join(' · ') })),
        el('button', { type:'button', text: t('undo'), on:{ click: async () => { if (!confirm(t('undoAsk').replace('{host}', () => l.licensee).replace('{server}', () => l.machine ? serverName(l.machine) : t('unbound')))) return; await api('revoke', { licence:l.id, undo:true }); await load(); } } })), (l) => l.licensee + ' ' + serverName(l.machine || ''), 5)));
    wrap.append(part('sec-licences', t('licences') + ' (' + state.licences.length + ')', null, grow('licences', state.licences, (l) => {
      const copy = el('button', { type:'button', text: t('copy'), on:{ click: async () => { await navigator.clipboard.writeText(l.file); copy.textContent = t('copied'); } } });
      const expired = l.expires && l.expires < state.today;
      const reasonText = String(l.revokedReason || '').toLowerCase();
      const status = l.revoked ? (l.revokedScope === 'extras' ? 'withdrawnExtras' : isAutoWithdrawn(l) ? 'withdrawnAuto' : reasonText.startsWith('moved to ') ? 'withdrawnMoved' : reasonText.includes('disput') ? 'withdrawnDisputed' : reasonText.includes('refund') ? 'withdrawnRefunded' : 'withdrawn') : expired ? 'expired' : 'active';
      const pinnedMachines = Array.isArray(l.pinnedKeyMachines) ? l.pinnedKeyMachines : [];
      const licFeatures = [...new Set([...(l.features || []), ...(l.bonusFeatures || [])])].sort();
      const boots = Array.isArray(l.boots) ? l.boots : [];
      const allowedBoots = typeof l.allowedConcurrentBoots === 'number' ? l.allowedConcurrentBoots : 1;
      const observedBoots = typeof l.observedConcurrentBoots === 'number' ? l.observedConcurrentBoots : boots.length;
      const hasConcurrent = Boolean(l.concurrentFlag) || observedBoots > allowedBoots;
      const others = otherLicencesHere(l);
      const parent = l.parentLicenceId ? state.licences.find((x) => x.id === l.parentLicenceId) : null;
      return fold('licence-' + l.id, [el('strong', { class:'grp-title', text:l.licensee }),
        hasConcurrent ? el('span', { class:'badge warn', text:t('concurrentBootsFlag') }) : null,
        el('span', { class:'badge ' + (l.revoked ? 'bad' : expired ? 'warn' : 'ok'), text:t(status) }),
        el('span', { class:'muted facts', text:[planText(l), l.machine ? serverName(l.machine) : t('unbound')].join(' · ') })], { class:'item gap' },
        el('div', { class:'stats' }, stat('licenceFor', l.machine ? serverName(l.machine) : t('unbound')), stat('maxPlayers', l.maxPlayers),
          stat('expires', l.expires || t('noExpiry')), stat('licence', l.id), l.machine ? stat('machine', l.machine) : null,
          stat('allowedBoots', observedBoots + '/' + allowedBoots, hasConcurrent ? 'warn' : '')),
        l.parentLicenceId ? el('div', { class:'muted', text:t('parentLicence') + ': ' + (parent ? parent.licensee + ' (' + l.parentLicenceId + ')' : l.parentLicenceId) }) : null,
        l.legacyRetired ? el('div', { class:'muted', text:t('legacyRetiredLabel') + (l.migratedFromLegacy ? ' (' + l.migratedFromLegacy + ' → ' + namedMachine(l.migratedToMachine || l.machine || '') + ')' : '') }) : null,
        licFeatures.length ? el('div', { class:'muted', text:t('hostLicensedFeatures') + ': ' + featureNames(licFeatures) }) : null,
        l.revoked ? el('div', { class:'muted', text:when(l.revoked) }) : null,
        l.revokedReason ? el('div', { class:'bad', text:l.revokedReason }) : null,
        others.length ? el('div', { class:'warn', text:t('twoLicences').replace('{list}', () => licenceList(others)) }) : null,
        l.sharedFlaggedAt ? el('div', { class:'warn', text:t('sharedFlagged') + (l.sharedFlagReason ? ': ' + l.sharedFlagReason : '') }) : null,
        l.clone && l.clone.flagged ? el('div', { class:'warn', text:t('cloneFlagged') + (l.clone.reason ? ': ' + l.clone.reason : '') }) : null,
        boots.length ? el('div', { class:'muted', text:t('activeBoots') + ': ' + boots.map((b) => (b.bootIdShort || String(b.bootId || '').slice(0, 8)) + ' · ' + namedMachine(b.machine) + ' · ' + when(b.lastSeenUtc)).join(' | ') }) : null,
        l.manyComputers ? el('div', { class:'muted', text:t('manyOk') }) : null,
        l.computers.length ? el('div', { class:'muted', text:t('computers') + ': ' + l.computers.map((c) => namedMachine(c.machine) + (c.legacy ? ' (' + t('oldId') + ' ' + c.legacy + ')' : '') + ' ' + when(c.last)).join(' · ') }) : null,
        el('div', { class:'row' },
          copy,
          el('button', { type:'button', class:l.revoked ? '' : 'danger', text:t(l.revoked ? 'undo' : 'revokeExtras'), on:{ click:async () => { if (!confirm((l.revoked ? t('undoAsk') : t('revokeExtrasAsk')).replace('{host}', () => l.licensee).replace('{server}', () => l.machine ? serverName(l.machine) : t('unbound')))) return; await api('revoke', l.revoked ? { licence:l.id, undo:true } : { licence:l.id, scope:'extras' }); await load(); } } }),
          ...pinnedMachines.map((pm) => el('button', { type:'button', text: pinnedMachines.length > 1 ? t('resetClientKey') + ' (' + serverName(pm) + ')' : t('resetClientKey'), on:{ click:async () => { if (!confirm(t('resetClientKeyAsk').replace('{machine}', namedMachine(pm)))) return; await api('reset-client-key', { licence:l.id, machine:pm }); await load(); } } })),
          el('button', { type:'button', class:'danger', text:t('deleteLicence'), on:{ click:async () => { if (!confirm(t('deleteLicenceAsk'))) return; await api('delete-licence', { licence:l.id }); await load(); } } })));
    }, (l) => JSON.stringify(l))));
    return wrap;
  },
  bugs() {
    const pending = el('div', { class:'card' }, el('h2', { text: t('bugs') }), el('p', { text: state.pendingBugs + ' ' + t('pending') }), state.issuesUrl ? el('a', { href: state.issuesUrl, target:'_blank', rel:'noopener', text: t('openIssues') }) : null);
    // How often servers send (owner, 10 Dec 2026): the developer sets the numbers here.
    const inputs = { bugHours: el('input', { type:'number', min:'1', max:'168', step:'1' }), bugsPerDay: el('input', { type:'number', min:'1', max:'200', step:'1' }), weeklyMinDays: el('input', { type:'number', min:'1', max:'30', step:'1' }) };
    const result = el('span', { class:'muted', role:'status' });
    const fill = (r) => { for (const [k, input] of Object.entries(inputs)) input.value = String(r[k]); };
    const form = el('form', { class:'card' }, el('h2', { text: t('reportsTitle') }), el('p', { class:'muted', text: t('reportsHint') }),
      ...Object.entries(inputs).map(([k, input]) => el('label', {}, el('span', { class:'muted', text: t(k) }), input)),
      el('div', { class:'row', style:'margin-top:8px' }, el('button', { class:'primary', type:'submit', text: t('save') }), result));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { const res = await api('reports', Object.fromEntries(Object.entries(inputs).map(([k, input]) => [k, Number(input.value)]))); tabCache.reports = res; fill(res); result.textContent = t('saved'); }
      catch { result.textContent = t('reportsBad'); }
    });
    cachedApi('reports', 'reports').then(fill).catch(() => {});
    return el('div', {}, pending, form);
  },
  security() {
    const wrap = el('div');
    const keyCard = part('sec-lic', t('licKeyTitle'), state.licenceKey ? ['ok', t('secMade')] : ['warn', t('secNotMade')]);
    const keyBody = keyCard.children[1];
    if (state.licenceKey) keyBody.append(el('p', { class:'ok', text: t('keyMade') + ' · ' + when(state.licenceKey.made) }), el('p', { class:'muted', text: t('keyHint') }), el('pre', { text: state.licenceKey.publicPem }));
    else keyBody.append(el('button', { type:'button', class:'primary', text: t('makeKey'), on:{ click: async () => { await api('make-key', {}); await load(); } } }));
    const relKey = state.releaseKey;
    const relResult = el('span', { class:'muted' });
    const makeRel = async (replace) => { try { await api('make-release-key', replace ? { replace: true } : {}); await load(); } catch (err) { relResult.textContent = String(err.message || err); } };
    const relPart = part('sec-rel', t('relKeyTitle'), relKey ? ['ok', t('secMade')] : ['warn', t('secNotMade')]);
    const relCard = relPart.children[1];
    if (relKey) relCard.append(el('p', { class:'ok', text: t('relKeyMade') + ' · ' + when(relKey.made) }), el('p', { class:'muted', text: t('relKeyHint') }),
      el('p', { text: t('relKeyId') + ': ' + relKey.keyId }), el('details', {}, el('summary', { text: t('showPublicKey') }), el('pre', { text: relKey.publicPem })),
      el('div', { class:'row' }, el('button', { type:'button', class:'danger', text: t('replaceRelKey'), on:{ click: () => { if (confirm(t('replaceRelKeyAsk'))) makeRel(true); } } }), relResult));
    else relCard.append(el('div', { class:'row' }, el('button', { type:'button', class:'primary', text: t('makeRelKey'), on:{ click: () => makeRel(false) } }), relResult));
    // Signs grouped by minute, version and address (owner, 14 Dec 2026: short and expandable).
    const signs = state.releaseSigns || [];
    if (!signs.length) relCard.append(el('h2', { text: t('relSigns') }), el('p', { class:'muted', text: t('noRelSigns') }));
    else {
      const groups = [];
      for (const n of signs) {
        const key = shortAt(n.at) + '|' + n.tag + '|' + n.ip;
        let g = groups[groups.length - 1];
        if (!g || g.key !== key) { g = { key, at:n.at, tag:n.tag, ip:n.ip, kinds:{}, items:[] }; groups.push(g); }
        g.kinds[n.kind] = (g.kinds[n.kind] || 0) + 1; g.items.push(n);
      }
      const kindText = (k) => Object.entries(k).map(([kind, c]) => kind + (c > 1 ? ' ×' + c : '')).join(', ');
      const box = el('details', { class:'grp' }, el('summary', { class:'grp-head' }, el('strong', { text: t('relSigns') + ' (' + signs.length + ')' }), el('span', { class:'muted', text: t('signsNewest') + ': ' + shortAt(signs[0].at) + ' · ' + signs[0].tag })));
      const list = el('div', { style:'padding:0 1rem .6rem' });
      list.append(grow('signs', groups, (g) => el('details', {}, el('summary', { text: shortAt(g.at) + ' · ' + g.tag + ' · ' + kindText(g.kinds) }),
        el('div', { class:'muted', text: g.ip }), ...g.items.map((n) => el('div', { class:'muted', text: n.kind + ' · ' + n.sha256.slice(0, 16) + '…' }))), (g) => g.tag + ' ' + g.ip + ' ' + Object.keys(g.kinds).join(' '), 5));
      box.append(list);
      relCard.append(el('div', { style:'margin-top:12px' }, box));
    }
    // Trusted browsers: one short line each, details on tap (owner, 14 Dec 2026).
    const devList = el('div', {}, el('p', { class:'muted', text:t('trustHint') }));
    const devSum = el('strong', { text: t('devices') + ' (' + state.devices.length + ')' });
    const devs = [...state.devices].sort((a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0) || String(b.lastSeen).localeCompare(String(a.lastSeen)));
    devList.append(grow('devices', devs, (d) => el('div', { class:'row device' },
      el('details', { style:'flex:1;min-width:0' }, el('summary', { text: uaName(d.name) + ' · ' + t('lastSeenAt') + ' ' + shortAt(d.lastSeen) + (d.current ? ' (' + t('thisDevice') + ')' : '') }),
        el('div', { class:'muted', text: when(d.added) + ' → ' + when(d.lastSeen) }), el('div', { class:'muted', style:'word-break:break-word', text: d.name })),
      el('button', { type:'button', class:'danger', text: t('forget'), on:{ click: async (e) => { if (!confirm(t('forgetDeviceAsk').replace('{name}', () => uaName(d.name)))) return; await api('forget-device', { device: d.id }); state.devices = state.devices.filter((x) => x.id !== d.id); devs.splice(devs.indexOf(d), 1); e.target.closest('.device').remove(); devSum.textContent = t('devices') + ' (' + state.devices.length + ')'; } } })), (d) => d.name, 5));
    const devices = fold('sec-devices', [devSum], { class:'item gap' }, devList);
    const latest = state.latest || {};
    const tagInput = el('input', { value: latest.tag || '' });
    const urlInput = el('input', { value: latest.url || '', placeholder: 'https://' });
    const notesInput = el('textarea', { rows: '3' }); notesInput.value = latest.notes || '';
    const latestResult = el('span', { class:'muted' });
    const latestCard = el('form', {}, el('p', { class:'muted', text: t('latestHint') }),
      latest.frozen ? el('p', { class:'warn' }, el('span', { text: t('latestHeld') + (latest.highWaterTag || '?') + '. ' }), el('button', { type:'button', text: t('latestResume'), on:{ click: async () => { try { await api('latest-resume', {}); latestResult.textContent = t('latestResumed'); await load(); } catch (err) { latestResult.textContent = String(err.message || err); } } } })) : null,
      el('label', {}, el('span', { class:'muted', text: t('latestTag') }), tagInput),
      el('label', {}, el('span', { class:'muted', text: t('latestUrl') }), urlInput),
      el('label', {}, el('span', { class:'muted', text: t('latestNotes') }), notesInput),
      el('div', { class:'row', style:'margin-top:8px' }, el('button', { class:'primary', type:'submit', text: t('save') }), latestResult));
    latestCard.addEventListener('submit', async (e) => { e.preventDefault(); try { const saved = await api('latest', { tag: tagInput.value, url: urlInput.value, notes: notesInput.value }); latestResult.textContent = saved.held ? t('latestHeldSaved') : t('saved'); await load(); } catch (err) { latestResult.textContent = String(err.message || err); } });
    const pushCard = part('sec-push', t('notifications'), null, el('p', { class:'muted', text: t('pushIosHint') }));
    const pushBody = el('div', {}, el('p', { class:'muted', text: '…' }));
    pushCard.children[1].append(pushBody);
    const b64ToU8 = (b64) => { const p = '='.repeat((4 - b64.length % 4) % 4); const raw = atob((b64 + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
    const loadPush = async (fresh) => {
      try {
        if (fresh) delete tabCache['push-status'];
        const ps = await cachedApi('push-status', 'push-status');
        const msg = el('span', { class:'muted', role:'status' });
        const threshold = el('input', { type:'number', min:'1', max:'10000', value: String(ps.settings?.crashThreshold ?? 5) });
        const saveThresh = el('button', { type:'button', text: t('save'), on:{ click: async () => { try { await api('notify-settings', { crashThreshold: Number(threshold.value) }); delete tabCache['push-status']; msg.textContent = t('saved'); } catch (e) { msg.textContent = String(e.message || e); } } } });
        const enableBtn = el('button', { type:'button', class:'primary', text: t('turnOnPush'), on:{ click: async () => {
          if (!ps.configured) { msg.textContent = t('pushOff'); return; }
          if (!('serviceWorker' in navigator) || !('PushManager' in window)) { msg.textContent = t('pushNeedHttps'); return; }
          try {
            const perm = await Notification.requestPermission();
            if (perm !== 'granted') { msg.textContent = perm; return; }
            const reg = await navigator.serviceWorker.register(BASE + '/sw.js', { scope: BASE + '/' });
            await navigator.serviceWorker.ready;
            // Drop an old subscription only when it was made with a different key; the same key reuses its endpoint.
            const key = b64ToU8(ps.publicKey);
            const old = await reg.pushManager.getSubscription();
            const oldKey = old && old.options && old.options.applicationServerKey ? new Uint8Array(old.options.applicationServerKey) : null;
            if (old && !(oldKey && oldKey.length === key.length && oldKey.every((b, i) => b === key[i]))) await old.unsubscribe();
            const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
            await api('push-subscribe', { subscription: sub.toJSON(), label: navigator.userAgent.slice(0, 80) });
            msg.textContent = t('saved');
            await loadPush(true);
          } catch (e) { msg.textContent = String(e.message || e); }
        } } });
        const testBtn = el('button', { type:'button', text: t('sendTestPush'), on:{ click: async () => {
          try { const r = await api('push-test', {}); msg.textContent = r.configured ? ('sent: ' + r.sent + ', removed: ' + r.removed) : t('pushOff'); await loadPush(true); } catch (e) { msg.textContent = String(e.message || e); }
        } } });
        const subList = el('div');
        if (!ps.subscriptions?.length) subList.append(el('p', { class:'muted', text: t('pushNone') }));
        else subList.append(grow('push', ps.subscriptions, (s) => el('div', { class:'row' }, el('span', { text: s.label + ' · ' + when(s.addedAt) }), el('button', { type:'button', text: t('forget'), on:{ click: async () => { if (!confirm(t('pushForgetAsk').replace('{name}', () => s.label))) return; await api('push-unsubscribe', { id: s.id }); await loadPush(true); } } })), (s) => s.label, 5));
        pushBody.replaceChildren(
          el('p', { class: ps.configured ? 'ok' : 'warn', text: ps.configured ? t('pushReady') : t('pushOff') }),
          el('div', { class:'row', style:'margin-bottom:8px' }, enableBtn, testBtn, msg),
          el('label', {}, el('span', { class:'muted', text: t('crashThreshold') }), threshold),
          el('div', { class:'row', style:'margin:6px 0 12px' }, saveThresh),
          el('h3', { text: t('pushDevices') }), subList
        );
      } catch (e) { pushBody.replaceChildren(el('p', { class:'bad', text: String(e.message || e) })); }
    };
    loadPush(false);
    const dirBox = el('div', {}, el('p', { class:'muted', text:'…' }));
    const loadDir = async (fresh) => {
      try {
        if (fresh) delete tabCache.directory;
        const res = await cachedApi('directory', 'directory');
        const entries = res.entries || [];
        if (!entries.length) { dirBox.replaceChildren(el('p', { class:'muted', text:t('directoryEmpty') })); return; }
        dirBox.replaceChildren(grow('sec-directory', entries, (e) => el('div', { class:'row', style:'justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line)' },
          el('span', { text: e.code + ' · ' + e.name + ' (' + e.region + ') · ' + e.connectUrl + (e.blocked ? ' [' + t('directoryBlocked') + ']' : '') }),
          el('div', { class:'row' },
            el('button', { type:'button', text: t(e.blocked ? 'directoryUnblock' : 'directoryBlock'), on:{ click: async () => { if (!e.blocked && !confirm(t('directoryBlockAsk').replace('{name}', () => e.name))) return; await api('directory-manage', { code: e.code, blocked: !e.blocked }); await loadDir(true); } } }),
            el('button', { type:'button', class:'danger', text: t('directoryRemove'), on:{ click: async () => { if (!confirm(t('directoryRemoveAsk').replace('{name}', () => e.name))) return; await api('directory-manage', { code: e.code, remove: true }); await loadDir(true); } } })
          )), (e) => e.name + ' ' + e.code + ' ' + e.region, 5));
      } catch {}
    };
    loadDir(false);
    const managedPart = part('sec-managed', t('managedKeysTitle'), null, el('p', { class:'muted', text: t('managedKeysHint') }), el('div', { class:'row' }, el('button', { type:'button', text: t('keysAndSecrets'), on:{ click: () => goTo('keys') } })));
    const managedCard = managedPart.children[1];
    const mkStatus = state.managedKeys || {};
    const mkErr = el('p', { class:'bad', role:'alert' });
    const purposeMeta = [
      { id:'hvr', title:'managedKeyPurposeHvr', hint:'managedKeyPurposeHvrHint' },
      { id:'admin-auth', title:'managedKeyPurposeAdminAuth', hint:'managedKeyPurposeAdminAuthHint' },
      { id:'hvr-auth', title:'managedKeyPurposeHvrAuth', hint:'managedKeyPurposeHvrAuthHint' },
      { id:'hub-link', title:'managedKeyPurposeHubLink', hint:'managedKeyPurposeHubLinkHint' },
    ];
    for (const pm of purposeMeta) {
      const info = mkStatus[pm.id] || { configured:false, source:null, keyId:null, publicPem:null, made:null, envOverridden:false, blobConfigured:false, blobKeyId:null, blobMade:null };
      const tech = [el('p', { class:'muted', text: t(pm.hint) })];
      const badgeCls = info.configured ? 'ok' : 'warn';
      const badgeText = info.source === 'env' ? t('managedKeySourceEnv') : info.source === 'blob' ? t('managedKeySourceBlob') : t('managedKeyNotCreated');
      if (info.envOverridden) tech.push(el('p', { class:'warn', text: t('managedKeyEnvOverrideHint') }));
      if (info.keyId) {
        const retiredPart = typeof info.retiredCount === 'number' && info.retiredCount > 0 ? (' · ' + t('managedKeyRetired') + ': ' + info.retiredCount) : '';
        tech.push(el('p', { text: t('managedKeyKeyId') + ': ' + info.keyId + retiredPart }));
      }
      if (info.blobConfigured) {
        tech.push(el('p', { class:'muted', text: t('managedKeyMade') + ' · ' + when(info.blobMade) + (info.blobKeyId ? ' (' + info.blobKeyId + ')' : '') }));
      }
      if (info.publicPem) {
        tech.push(el('details', {}, el('summary', { text: t('showPublicKey') }), el('pre', { text: info.publicPem })));
      }
      const btn = el('button', {
        type:'button',
        class: 'danger',
        text: t('managedKeyRotate'),
        on:{
          click: async () => {
            if (!confirm(t('managedKeyRotateAsk'))) return;
            mkErr.textContent = '';
            try {
              await api('managed-key', { purpose: pm.id, action: 'rotate' });
              await load();
            } catch (err) {
              mkErr.textContent = String(err.message || t('managedKeyError'));
            }
          },
        },
      });
      managedCard.append(fold('managed-' + pm.id, [el('strong', { class:'grp-title', text: t(pm.title) }), el('span', { class:'badge ' + badgeCls, text: badgeText })], {}, ...tech, el('div', { class:'row' }, btn)));
    }
    managedCard.append(mkErr);

    const fmtKeyAuditAction = (action) => action === 'rotate'
      ? t('managedKeyAuditActionRotate')
      : action === 'view-secrets'
        ? t('managedKeyAuditActionView')
        : action === 'retire-hmac'
          ? t('managedKeyAuditActionRetire')
          : t('managedKeyAuditActionCreate');
    const managedAuditCard = part('sec-audit', t('managedKeyAuditTitle'), null, keyAuditList('sec-key-audit', state.managedKeyAudit, fmtKeyAuditAction));

    wrap.append(devices, pushCard, testReleaseCard(), part('sec-latest', t('latestTitle'), latest.frozen ? ['warn', t('latestResume')] : latest.tag ? ['ok', latest.tag] : null, latestCard), part('sec-dir', t('directoryTitle'), null, dirBox), el('h2', { text: t('secKeys') }), keyCard, relPart, managedPart, managedAuditCard);
    return wrap;
  },
  stats() {
    const wrap = el('div', {}, el('p', { class:'muted', text: '…' }));
    const sourceName = (k) => (t('sources') && t('sources')[k]) || k;
    const seasonLabel = (k) => t('season-' + k) || k;
    const statusLabel = (st) => st === 'abandoned' ? t('statsStatusAbandoned') : st === 'silent' ? t('statsStatusSilent') : t('statsStatusActive');
    const statusBadgeClass = (st) => st === 'abandoned' ? 'bad' : st === 'silent' ? 'warn' : 'ok';
    const placeOf = (h) => {
      const c = h.country && h.country !== 'unknown' ? valueName(countryName(h.country)) : '';
      return h.city ? (c ? h.city + ', ' + c : h.city) : (c || '—');
    };
    const hostDisplayName = (h) => {
      if (machineOf(h.machine)) return serverName(h.machine);
      if (!h.gameName || h.gameName === '(unnamed)') {
        const shortId = h.machine ? String(h.machine).slice(0, 8) : '—';
        return t('statsUnnamedShort').replace('{id}', shortId);
      }
      return h.gameName;
    };
    const mapCard = (titleKey, obj, nameOf = (k) => k) => {
      const entries = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);
      return el('div', { class:'card' }, el('h3', { text: t(titleKey) }),
        entries.length ? grow('stats-' + titleKey, entries, ([k, v]) => el('div', { class:'line-row' }, el('div', { text: nameOf(k) }), el('strong', { text: String(v) })), ([k]) => nameOf(k), 5) : el('p', { class:'muted', text: t('none') }));
    };
    const fmt = (n) => Number(n || 0).toLocaleString(lang === 'vi' ? 'vi-VN' : 'en-US');
    const makeTable = (headers, rows) => {
      const thead = el('thead', {}, el('tr', {}, ...headers.map((h) => el('th', { scope:'col', text: h }))));
      const tbody = el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((cell) => el('td', { text: typeof cell === 'number' ? fmt(cell) : String(cell) })))));
      return el('details', { class:'chart-data-details' },
        el('summary', { text: t('statsViewData') }),
        el('div', { class:'table-wrap' }, el('table', { class:'secrets-table' }, thead, tbody)));
    };
    const makeBarChart = (items, valueOf, labelOf, ariaOf, headers, tableRows, tzNote = false) => {
      const maxVal = Math.max(1, ...items.map((x) => valueOf(x)));
      const readout = el('p', { class:'muted chart-readout', 'aria-live':'polite', text: t('statsChartHint') });
      const sparse = items.length >= 20;
      const bars = el('div', { class:'stat-bars', role:'list' }, ...items.map((item, idx) => {
        const val = valueOf(item);
        const pct = Math.max(2, Math.round((val / maxVal) * 100));
        const desc = ariaOf(item);
        const lbl = (!sparse || idx % 3 === 0) ? labelOf(item) : '';
        const bar = el('button', {
          type:'button',
          class:'stat-bar-btn',
          'aria-label': desc,
          on: {
            focus: () => { readout.textContent = desc; },
            click: () => { readout.textContent = desc; },
          },
        },
          el('span', { class:'stat-bar-track' }, el('span', { class:'stat-bar-fill', style:'height:' + pct + '%' })),
          el('span', { class:'stat-bar-lbl', text: lbl }));
        return bar;
      }));
      const kids = [bars, readout];
      if (tzNote) kids.push(el('p', { class:'muted', text: t('statsTzNote') }));
      kids.push(makeTable(headers, tableRows));
      return el('div', { class:'chart-block' }, ...kids);
    };

    let subView = 'servers';
    let seasonFilter = 'all';
    let rangeFilter = '24h';

    cachedApi('stats', 'stats').then((s) => {
      const draw = () => {
        const subTabs = el('div', { class:'row stats-subtabs' },
          el('button', { type:'button', class: subView === 'servers' ? 'primary' : '', 'aria-pressed': String(subView === 'servers'), on:{ click:() => { subView = 'servers'; draw(); } } }, t('statsViewServers')),
          el('button', { type:'button', class: subView === 'growth' ? 'primary' : '', 'aria-pressed': String(subView === 'growth'), on:{ click:() => { subView = 'growth'; draw(); } } }, t('statsViewGrowth')),
          el('span', { class:'muted', text: t('statsCallNote') }));

        if (subView === 'growth') {
          const g = s.growth || { newThisWeek: 0, newLastWeek: 0, totalDownloads: 0, activeRate: 0, weekly: [], funnel: { total: 0, active: 0, silent: 0, abandoned: 0 } };
          const kpis = el('div', { class:'card stats' },
            stat('statsActive', String(s.totalHosts || 0)),
            stat('statsGrowthNewWeek', '+' + String(g.newThisWeek || 0)),
            stat('statsGrowthDownloads', String(g.totalDownloads || 0)),
            stat('statsGrowthActiveRate', String(g.activeRate || 0) + '%'));

          const weekly = Array.isArray(g.weekly) ? g.weekly : [];
          const growthChart = el('div', { class:'card' }, el('h3', { text: t('statsGrowth12w') }),
            weekly.length
              ? makeBarChart(
                  weekly,
                  (w) => (w.newHosts || 0) + (w.downloads || 0),
                  (w) => w.week.slice(5),
                  (w) => w.week + ': ' + t('statsColNewHosts') + ' ' + w.newHosts + ', ' + t('statsColDownloads') + ' ' + w.downloads,
                  [t('statsColTime'), t('statsColNewHosts'), t('statsColDownloads')],
                  weekly.map((w) => [w.week, w.newHosts, w.downloads]))
              : el('p', { class:'muted', text: t('none') }));

          const f = g.funnel || { total: 0, active: 0, silent: 0, abandoned: 0 };
          const funnelRows = [
            [t('hostsFilterAll'), f.total],
            [t('statsStatusActive'), f.active],
            [t('statsStatusSilent'), f.silent],
            [t('statsStatusAbandoned'), f.abandoned],
          ];
          const funnelCard = el('div', { class:'card' }, el('h3', { text: t('statsFunnel') }),
            makeTable([t('statsColStage'), t('statsColCount')], funnelRows));

          const seasonRows = Object.entries(s.bySeason || {}).map(([sk, sv]) => [seasonLabel(sk), sv.hosts, sv.players]);
          const seasonCard = el('div', { class:'card' }, el('h3', { text: t('statsSeasonSplit') }),
            makeTable([t('statsColSeason'), t('statsColHosts'), t('statsAtLastReport')], seasonRows));

          wrap.replaceChildren(subTabs, kpis, growthChart, funnelCard, seasonCard, mapCard('statsCountries', s.byCountry, (c) => valueName(countryName(c))), mapCard('statsVersions', s.byVersion, valueName));
          return;
        }

        const servers = Array.isArray(s.servers) ? s.servers : [];
        const filtered = seasonFilter === 'all' ? servers : servers.filter((sv) => Array.isArray(sv.seasons) && sv.seasons.includes(seasonFilter));
        const lastReportText = s.lastReportAt ? when(s.lastReportAt) : t('statsNoReportYet');

        const summaryKpis = el('div', { class:'card' },
          el('h3', { text: t('statsPartSummary') }),
          el('div', { class:'stats' },
            stat('statsActive', t('statsActiveSummary').replace('{a}', fmt(s.activeHosts)).replace('{s}', fmt(s.silentHosts)).replace('{ab}', fmt(s.abandonedHosts || 0))),
            stat('statsAtLastReport', fmt(s.playersAtLastReport ?? 0) + ' (' + lastReportText + ')'),
            stat('statsPeak', fmt(s.highestPeak)),
            stat('statsUptime', fmt(s.totalUptimeHours))));

        const seasonPills = el('div', { class:'row season-pills' },
          ...['all', 's6', 's9', 'arena', 'classic'].map((sk) => el('button', {
            type:'button',
            class: seasonFilter === sk ? 'primary' : '',
            'aria-pressed': String(seasonFilter === sk),
            on:{ click:() => { seasonFilter = sk; draw(); } },
          }, sk === 'all' ? t('statsAllSeasons') : seasonLabel(sk))));

        const renderServerRow = (srv) => {
          const title = hostDisplayName(srv) + ' · ' + placeOf(srv);
          const badges = el('span', { class:'chips' },
            el('span', { class:'badge ' + statusBadgeClass(srv.status), text: statusLabel(srv.status) }),
            ...(srv.seasons || []).map((sk) => el('span', { class:'chip', text: seasonLabel(sk) })));
          const daysStrip = el('span', { class:'uptime-strip', 'aria-label': t('statsUptime14') },
            ...(srv.uptimeDays14 || []).map((st) => el('span', { class:'uptime-dot ' + st })));
          const meta = el('div', { class:'muted', text:
            'v' + valueName(srv.version) + ' · ' + valueName(srv.os) +
            ' · ' + t('statsLastReportTime') + ': ' + (srv.lastReportAt ? when(srv.lastReportAt) : when(srv.lastSeen)) +
            ' · ' + t('statsColPlayers') + ': ' + fmt(srv.lastPlayers) + ' / ' + t('statsColPeak') + ' ' + fmt(srv.peakPlayers) +
            ' · ' + t('statsUptimeHoursFmt').replace('{h}', fmt(srv.uptimeHours)) });
          return el('div', { class:'line-row' },
            el('div', {}, el('div', { class:'row' }, el('strong', { text: title }), badges), meta, daysStrip));
        };

        const serversBox = el('div', { class:'card' },
          seasonPills,
          filtered.length
            ? grow('stats-servers-' + seasonFilter, filtered, renderServerRow, (srv) => hostDisplayName(srv) + ' ' + placeOf(srv) + ' ' + srv.version + ' ' + (srv.seasons || []).join(' '), 5)
            : el('p', { class:'muted', text: t('none') }));

        const part1 = part('stats-part-summary', t('statsPartSummary'), ['ok', String(filtered.length)], summaryKpis, serversBox);

        const rangeButtons = el('div', { class:'row' },
          ...(['24h', '7d', '30d']).map((rk) => el('button', {
            type:'button',
            class: rangeFilter === rk ? 'primary' : '',
            'aria-pressed': String(rangeFilter === rk),
            on:{ click:() => { rangeFilter = rk; draw(); } },
          }, t('stats' + rk))));

        let trendNode;
        if (rangeFilter === '24h') {
          const pts = s.series24h || [];
          trendNode = makeBarChart(pts, (p) => p.players, (p) => p.label.slice(0, 2), (p) => p.label + ': ' + fmt(p.players) + ' ' + t('statsColPlayers'), [t('statsColTime'), t('statsColPlayers')], pts.map((p) => [p.label, p.players]), true);
        } else if (rangeFilter === '7d') {
          const pts = s.series7d || [];
          trendNode = makeBarChart(pts, (p) => p.peak, (p) => p.day.slice(5), (p) => p.day + ': ' + t('statsColPeak') + ' ' + fmt(p.peak) + ', ' + t('statsColAvg') + ' ' + fmt(p.avg), [t('statsColTime'), t('statsColPeak'), t('statsColAvg')], pts.map((p) => [p.day, p.peak, p.avg]), true);
        } else {
          const pts = s.series30d || [];
          trendNode = makeBarChart(pts, (p) => p.peak, (p) => p.day.slice(8), (p) => p.day + ': ' + t('statsColPeak') + ' ' + fmt(p.peak) + ', ' + t('statsColAvg') + ' ' + fmt(p.avg), [t('statsColTime'), t('statsColPeak'), t('statsColAvg')], pts.map((p) => [p.day, p.peak, p.avg]), true);
        }
        const trendCard = el('div', { class:'card' }, el('h3', { text: t('statsTrendTitle') }), rangeButtons, trendNode);

        const dayNames = [t('statsDaysMon'), t('statsDaysTue'), t('statsDaysWed'), t('statsDaysThu'), t('statsDaysFri'), t('statsDaysSat'), t('statsDaysSun')];
        const heatRows = s.heatmap7x24 || [];
        const heatMax = Math.max(1, ...heatRows.flatMap((r) => r.hours || []));
        const heatReadout = el('p', { class:'muted chart-readout', 'aria-live':'polite', text: t('statsChartHint') });
        const heatGrid = el('div', { class:'heatmap-grid' }, ...heatRows.map((r) => {
          const dLabel = dayNames[r.dayIndex] || String(r.dayIndex);
          return el('div', { class:'heatmap-row' },
            el('span', { class:'heatmap-day', text: dLabel }),
            ...(r.hours || []).map((val, hr) => {
              const lvl = val <= 0 ? 0 : Math.min(4, Math.ceil((val / heatMax) * 4));
              const desc = dLabel + ' ' + String(hr).padStart(2, '0') + ':00 — ' + val + ' ' + t('statsColPlayers');
              return el('button', {
                type:'button',
                class:'heat-cell lvl-' + lvl,
                'aria-label': desc,
                on: {
                  focus: () => { heatReadout.textContent = desc; },
                  click: () => { heatReadout.textContent = desc; },
                },
              });
            }));
        }));
        const heatTableRows = heatRows.map((r) => {
          const hrs = r.hours || [];
          const peak = hrs.length ? Math.max(...hrs) : 0;
          const avg = hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : 0;
          return [dayNames[r.dayIndex] || String(r.dayIndex), peak, avg];
        });
        const heatCard = el('div', { class:'card' }, el('h3', { text: t('statsHeatmapTitle') }), heatGrid, heatReadout, el('p', { class:'muted', text: t('statsTzNote') }), makeTable([t('statsColDay'), t('statsColPeak'), t('statsColAvg')], heatTableRows));

        const s7 = s.series7d || [];
        const loginsCard = el('div', { class:'card' }, el('h3', { text: t('statsLogins7d') }),
          makeBarChart(s7, (p) => p.logins, (p) => p.day.slice(5), (p) => p.day + ': ' + t('statsColLogins') + ' ' + p.logins + ', ' + t('statsColNewChars') + ' ' + p.newCharacters, [t('statsColTime'), t('statsColLogins'), t('statsColNewChars')], s7.map((p) => [p.day, p.logins, p.newCharacters])));

        const seasonSplitRows = Object.entries(s.bySeason || {}).map(([sk, sv]) => [seasonLabel(sk), sv.hosts, sv.players]);
        const seasonSplitCard = el('div', { class:'card' }, el('h3', { text: t('statsSeasonSplit') }),
          makeTable([t('statsColSeason'), t('statsColHosts'), t('statsAtLastReport')], seasonSplitRows));

        const part2 = part('stats-part-charts', t('statsPartCharts'), null, trendCard, heatCard, loginsCard, seasonSplitCard);

        const hl = s.health || { totalCrashes: 0, totalRestarts: 0, backupOkCount: 0, backupTotalCount: 0, warnings: [] };
        const healthKpis = el('div', { class:'card stats' },
          stat('statsCrashes', String(hl.totalCrashes || 0), hl.totalCrashes > 0 ? 'warn' : ''),
          stat('statsRestarts', String(hl.totalRestarts || 0)),
          stat('statsBackupsOk', String(hl.backupOkCount || 0) + ' / ' + String(hl.backupTotalCount || 0)));
        const warnList = Array.isArray(hl.warnings) ? hl.warnings : [];
        const warnCard = el('div', { class:'card' }, el('h3', { text: t('statsPartHealth') }),
          warnList.length
            ? grow('stats-warnings', warnList, (w) => {
                const msg = w.kind === 'crashes' ? t('statsWarnCrashes').replace('{n}', String(w.value))
                  : w.kind === 'backup' ? t('statsWarnBackup')
                  : t('statsWarnSilent').replace('{n}', String(w.value));
                return el('div', { class:'line-row' },
                  el('div', {}, el('strong', { text: hostDisplayName(w) + ' · ' + placeOf(w) }), el('div', { class:'muted', text: msg })),
                  el('span', { class:'badge ' + (w.kind === 'silent' ? 'warn' : 'bad'), text: msg }));
              }, (w) => hostDisplayName(w) + ' ' + placeOf(w), 5)
            : el('p', { class:'muted', text: t('statsNoWarnings') }));
        const part3 = part('stats-part-health', t('statsPartHealth'), warnList.length ? ['warn', String(warnList.length)] : ['ok', '0'], healthKpis, warnCard);

        const dlCard = el('div', { class:'card' }, el('h3', { text: t('statsDownloads') }),
          el('p', { text: Object.entries(s.downloads?.total || {}).map(([k, v]) => sourceName(k) + ': ' + v).join(' · ') || t('none') }),
          grow('stats-dl', s.downloads?.byDay || [], (d) => el('div', { class:'muted', text: d.day + ': ' + Object.entries(d.counts).filter(([, v]) => v > 0).map(([k, v]) => sourceName(k) + ' ' + v).join(', ') }), null, 5));
        const gd = s.gatedDownloads || { total: 0, byOs: {}, byDay: [] };
        const gatedOsSummary = Object.entries(gd.byOs || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => valueName(k) + ': ' + v).join(' · ');
        const gatedCard = el('div', { class:'card' }, el('h3', { text: t('statsGatedDownloads') }),
          el('p', { text: t('statsGatedTotal') + ': ' + String(gd.total || 0) + (gatedOsSummary ? (' (' + gatedOsSummary + ')') : '') }),
          gd.byDay?.length
            ? grow('stats-gated-dl', gd.byDay, (d) => {
                const osParts = Object.entries(d.byOs || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => valueName(k) + '=' + v).join(', ');
                return el('div', { class:'muted', text: d.day + ': ' + String(d.total) + (osParts ? (' (' + osParts + ')') : '') });
              }, null, 5)
            : el('p', { class:'muted', text: t('none') }));
        const part4 = part('stats-part-dist', t('statsPartDist'), null, dlCard, gatedCard, mapCard('statsCountries', s.byCountry, (c) => valueName(countryName(c))), mapCard('statsOs', s.byOs, valueName), mapCard('statsVersions', s.byVersion, valueName), mapCard('statsSources', s.bySource, sourceName));

        const fmtDur = (sec) => {
          const total = Math.max(0, Math.round(sec || 0));
          const h = Math.floor(total / 3600);
          const m = Math.floor((total % 3600) / 60);
          const ss = total % 60;
          return h > 0 ? (h + 'h ' + m + 'm') : m > 0 ? (m + 'm ' + ss + 's') : (ss + 's');
        };
        const botRuns = Array.isArray(s.testBots) ? s.testBots : [];
        const renderBotRun = (r) => {
          const title = hostDisplayName(r) + ' · ' + placeOf(r);
          const badges = el('span', { class:'chips' },
            el('span', { class:'chip', text: seasonLabel(r.season) }),
            el('span', { class:'chip', text: r.characterClass }),
            el('span', { class:'chip', text: t('statsBotLevel').replace('{n}', fmt(r.levelReached)) }),
            el('span', { class:'chip', text: fmtDur(r.durationSeconds) }));
          const finds = Array.isArray(r.findings) ? r.findings : [];
          const botFindingLabel = (msg) => (t('botFindings') && t('botFindings')[msg]) || msg;
          const findBox = finds.length
            ? el('ul', { class:'features' }, ...finds.map((f) => el('li', {
                class:'muted',
                text: t('statsBotFinding')
                  .replace('{msg}', botFindingLabel(f.message))
                  .replace('{count}', fmt(f.count))
                  .replace('{first}', when(f.firstAt))
                  .replace('{last}', when(f.lastAt)),
              })))
            : el('div', { class:'muted', text: t('statsBotNoFindings') });
          return el('div', { class:'line-row' },
            el('div', {}, el('div', { class:'row' }, el('strong', { text: title }), badges), el('div', { class:'muted', text: when(r.at) }), findBox));
        };
        const botBox = el('div', { class:'card' },
          botRuns.length
            ? grow('stats-testbots', botRuns, renderBotRun, (r) => hostDisplayName(r) + ' ' + seasonLabel(r.season) + ' ' + r.characterClass + ' ' + (r.findings || []).map((f) => f.message).join(' '), 5)
            : el('p', { class:'muted', text: t('none') }));
        const part5 = part('stats-part-testbots', t('statsPartTestBots'), botRuns.length ? ['ok', fmt(botRuns.length)] : null, botBox);

        wrap.replaceChildren(subTabs, part1, part2, part3, part4, part5);
      };
      draw();
    }).catch((e) => wrap.replaceChildren(el('p', { class:'bad', text: String(e.message || e) })));
    return wrap;
  },
  downloads() {
    const wrap = el('div');
    let dp = state.downloadPolicy || { client: true, server: true, windows: true, macos: true, linux: true, macosClient: false, ios: false, android: false, autoUpdates: true, updatedAt: null, audit: [] };
    const statusMsg = el('span', { class:'muted', role:'status' });
    const updatedLine = el('p', { class:'muted' });
    const itemsBox = el('div');
    const auditBox = el('div');
    const drawAudit = () => {
      const entries = Array.isArray(dp.audit) ? dp.audit : [];
      const kids = [];
      if (!entries.length) {
        kids.push(el('p', { class:'muted', text: t('downloadsAuditEmpty') }));
      } else {
        kids.push(grow('downloads-audit', entries, (entry) => {
          const changed = Array.isArray(entry.changed) ? entry.changed : [];
          const diffText = changed.length
            ? changed.map((k) => {
                const bv = entry.before && entry.before[k] !== false ? t('downloadsOn') : t('downloadsOff');
                const av = entry.after && entry.after[k] !== false ? t('downloadsOn') : t('downloadsOff');
                return t(({ client:'downloadsClientTitle', server:'downloadsServerTitle', windows:'downloadsWindowsTitle', macos:'downloadsMacosTitle', linux:'downloadsLinuxTitle', macosClient:'downloadsMacosClientTitle', ios:'downloadsIosTitle', android:'downloadsAndroidTitle', autoUpdates:'downloadsAutoUpdatesTitle' })[k] || k) + ': ' + bv + ' → ' + av;
              }).join(' · ')
            : t('downloadsAuditNoDiff');
          return el('div', { class:'line-row' }, el('div', {}, el('div', { text: diffText }), el('div', { class:'muted', text: (entry.timestamp ? when(entry.timestamp) : '') + ' · ' + t('downloadsAuditDevice') + ': ' + deviceName(entry.deviceId) })));
        }, null, 5));
      }
      auditBox.replaceChildren(part('downloads-audit', t('downloadsAuditTitle'), null, ...kids));
    };
    const draw = () => {
      updatedLine.textContent = t('downloadsUpdatedAt') + ': ' + (dp.updatedAt ? when(dp.updatedAt) : t('none'));
      const specs = [
        ['client', 'downloadsClientTitle', 'downloadsClientHint', dp.client],
        ['server', 'downloadsServerTitle', 'downloadsServerHint', dp.server],
        ['windows', 'downloadsWindowsTitle', 'downloadsWindowsHint', dp.server && dp.windows],
        ['macos', 'downloadsMacosTitle', 'downloadsMacosHint', dp.server && dp.macos && !dp.macosComingSoon],
        ['linux', 'downloadsLinuxTitle', 'downloadsLinuxHint', dp.server && dp.linux],
        ['macosClient', 'downloadsMacosClientTitle', 'downloadsMacosClientHint', dp.macosClient === true],
        ['ios', 'downloadsIosTitle', 'downloadsIosHint', dp.ios === true],
        ['android', 'downloadsAndroidTitle', 'downloadsAndroidHint', dp.android === true],
        ['autoUpdates', 'downloadsAutoUpdatesTitle', 'downloadsAutoUpdatesHint', dp.autoUpdates],
      ];
      itemsBox.replaceChildren(...specs.map(([key, titleKey, hintKey, effective]) => {
        const own = key === 'macosClient' || key === 'ios' || key === 'android' ? dp[key] === true : dp[key] !== false;
        const macPending = key === 'macos' && Boolean(dp.macosComingSoon);
        const comingSoonDefaultOff = (key === 'macosClient' || key === 'ios' || key === 'android') && !own;
        const badgeText = macPending
          ? (own ? t('downloadsMacosComingSoon') : t('downloadsOff'))
          : comingSoonDefaultOff
            ? t('downloadsComingSoonBadge')
            : (own ? (effective ? t('downloadsOn') : t('downloadsMasterOff')) : t('downloadsOff'));
        const badgeCls = macPending ? (own ? 'warn' : 'bad') : comingSoonDefaultOff ? 'warn' : (effective ? 'ok' : 'bad');
        const btn = el('button', {
          type: 'button',
          class: own ? 'danger' : 'primary',
          text: own ? t('downloadsTurnOff') : t('downloadsTurnOn'),
          on: {
            click: async () => {
              if (own && !confirm(t('downloadsOffAsk').replace('{name}', () => t(titleKey)))) return;
              btn.disabled = true;
              statusMsg.textContent = '…';
              try {
                const res = await api('download-policy', { [key]: !own });
                dp = res;
                state.downloadPolicy = res;
                statusMsg.textContent = res.warnings && res.warnings.length ? (t('saved') + ' (' + res.warnings.join(', ') + ')') : t('saved');
                draw();
              } catch {
                statusMsg.textContent = t('downloadsError');
                btn.disabled = false;
              }
            },
          },
        });
        return el('div', { class:'line-row' + (['windows', 'macos', 'linux'].includes(key) ? ' sub' : '') },
          el('div', {}, el('strong', { text: t(titleKey) }), el('span', { class:'badge ' + badgeCls, text: badgeText }),
            t(hintKey) ? el('div', { class:'muted', text: t(hintKey) }) : null, macPending ? el('div', { class:'muted', text: t('downloadsMacosComingSoonHint') }) : null), btn);
      }));
      drawAudit();
    };
    const analyticsBody = el('div', {}, el('p', { class:'muted', text: t('downloadsAnalyticsLoading') }));
    const analyticsUpdated = el('span', { class:'muted' });
    const renderAnalytics = (card) => {
      analyticsBody.textContent = '';
      if (!card || card.schemaVersion !== 1) {
        analyticsBody.append(el('p', { class:'muted', text: t('downloadsAnalyticsEmpty') }));
        analyticsUpdated.textContent = '';
        return;
      }
      analyticsUpdated.textContent = card.updatedAt ? (t('downloadsAnalyticsUpdated') + ': ' + when(card.updatedAt)) : '';
      const total = card.total || { downloads: 0, byArtifact: { server: 0, client: 0 }, byOs: { windows: 0, macos: 0, linux: 0 } };
      const today = card.today || { downloads: 0, byArtifact: { server: 0, client: 0 }, byOs: { windows: 0, macos: 0, linux: 0 } };
      const summary = el('div', { class:'kpi-grid' },
        el('div', { class:'card', 'data-kpi':'total' },
          el('div', { class:'muted', text: t('downloadsAnalyticsTotal') }),
          el('strong', { text: String(total.downloads || 0) }),
          el('div', { class:'muted', text: t('downloadsAnalyticsServer') + ': ' + String((total.byArtifact && total.byArtifact.server) || 0) + ' · ' + t('downloadsAnalyticsClient') + ': ' + String((total.byArtifact && total.byArtifact.client) || 0) })),
        el('div', { class:'card', 'data-kpi':'today' },
          el('div', { class:'muted', text: t('downloadsAnalyticsToday') + (card.todayDay ? ' (' + card.todayDay + ')' : '') }),
          el('strong', { text: String(today.downloads || 0) }),
          el('div', { class:'muted', text: t('downloadsAnalyticsServer') + ': ' + String((today.byArtifact && today.byArtifact.server) || 0) + ' · ' + t('downloadsAnalyticsClient') + ': ' + String((today.byArtifact && today.byArtifact.client) || 0) })));
      const osList = el('div', {},
        el('h4', { text: t('downloadsAnalyticsByOs') }),
        el('p', { class:'muted', text: 'Windows: ' + String((total.byOs && total.byOs.windows) || 0) + ' / ' + String((today.byOs && today.byOs.windows) || 0) + ' · macOS: ' + String((total.byOs && total.byOs.macos) || 0) + ' / ' + String((today.byOs && today.byOs.macos) || 0) + ' · Linux: ' + String((total.byOs && total.byOs.linux) || 0) + ' / ' + String((today.byOs && today.byOs.linux) || 0) }));
      const versions = Array.isArray(card.topVersions) ? card.topVersions.slice(0, 10) : [];
      const versionsNode = versions.length === 0
        ? el('p', { class:'muted', text: t('downloadsAnalyticsNoVersions') })
        : el('table', { class:'table' },
            el('thead', {}, el('tr', {}, el('th', { text: t('downloadsAnalyticsVersion') }), el('th', { text: t('downloadsAnalyticsTotal') }), el('th', { text: t('downloadsAnalyticsToday') }))),
            el('tbody', {}, ...versions.map((v) => el('tr', {}, el('td', { text: String(v.version || '') }), el('td', { text: String(v.total || 0) }), el('td', { text: String(v.today || 0) })))));
      analyticsBody.append(summary, osList, el('h4', { text: t('downloadsAnalyticsTopVersions') }), versionsNode);
    };
    const loadAnalytics = async () => {
      analyticsBody.textContent = '';
      analyticsBody.append(el('p', { class:'muted', text: t('downloadsAnalyticsLoading') }));
      try {
        const card = await api('download-analytics');
        renderAnalytics(card);
      } catch {
        analyticsBody.textContent = '';
        analyticsBody.append(el('p', { class:'muted', text: t('downloadsAnalyticsError') }));
      }
    };
    const analyticsRefreshBtn = el('button', { type:'button', text: t('downloadsAnalyticsRefresh'), on: { click: () => { void loadAnalytics(); } } });
    const analyticsCard = el('div', { class:'card', 'data-section':'download-analytics' },
      el('div', { class:'row' }, el('h3', { text: t('downloadsAnalyticsTitle') }), analyticsUpdated, analyticsRefreshBtn),
      analyticsBody);
    const guidesBody = el('div');
    const guidesStatus = el('span', { class:'muted', role:'status' });
    const guidesAuditBox = el('div');
    const gVi = () => state.lang === 'vi';
    const renderGuides = (payload) => {
      guidesBody.textContent = '';
      guidesAuditBox.textContent = '';
      const guides = payload && payload.manifest && Array.isArray(payload.manifest.guides) ? payload.manifest.guides : [];
      if (!guides.length) {
        guidesBody.append(el('p', { class:'muted', text: gVi() ? 'Chưa tải được danh sách video.' : 'No guides loaded.' }));
        return;
      }
      const rows = guides.map((g) => {
        const prevEn = g.videoSources && g.videoSources.en && g.videoSources.en.kind === 'youtube-unlisted' ? g.videoSources.en.url : '';
        const prevVi = g.videoSources && g.videoSources.vi && g.videoSources.vi.kind === 'youtube-unlisted' ? g.videoSources.vi.url : '';
        const enInput = el('input', { type:'url', value: prevEn, placeholder: gVi() ? 'EN: https://youtu.be/... hoặc watch?v=...' : 'EN: https://youtu.be/... or watch?v=...' });
        const viInput = el('input', { type:'url', value: prevVi, placeholder: gVi() ? 'VI: https://youtu.be/... hoặc watch?v=...' : 'VI: https://youtu.be/... or watch?v=...' });
        enInput.dataset.guideId = g.guideId;
        enInput.dataset.lang = 'en';
        enInput.dataset.initial = prevEn;
        viInput.dataset.guideId = g.guideId;
        viInput.dataset.lang = 'vi';
        viInput.dataset.initial = prevVi;
        return el('div', { class:'line-row', style:'display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;align-items:center' },
          el('div', { text: g.guideId + (g.guideId === 'g21-ai-player-bots' ? (gVi() ? ' (Chỉ Admin)' : ' (Admin only)') : '') }),
          enInput,
          viInput);
      });
      const saveBtn = el('button', { type:'button', text: gVi() ? 'Lưu link YouTube' : 'Save YouTube links', on: { click: async () => {
        const updates = [];
        const map = new Map();
        guidesBody.querySelectorAll('input[data-guide-id]').forEach((inp) => {
          const id = inp.dataset.guideId;
          const lang = inp.dataset.lang;
          const val = inp.value.trim();
          const initial = inp.dataset.initial || '';
          if (val === initial) return;
          if (!map.has(id)) map.set(id, { guideId: id });
          map.get(id)[lang] = val ? val : null;
        });
        map.forEach((v) => updates.push(v));
        if (!updates.length) { guidesStatus.textContent = gVi() ? 'Chưa có thay đổi nào để lưu.' : 'No changes to save.'; return; }
        guidesStatus.textContent = gVi() ? 'Đang lưu...' : 'Saving...';
        try {
          const saved = await api('guides-manifest', { updates });
          guidesStatus.textContent = gVi() ? ('Đã lưu (' + updates.length + ' video).') : ('Saved (' + updates.length + ' guides).');
          renderGuides(saved);
        } catch (err) {
          guidesStatus.textContent = (gVi() ? 'Lỗi: ' : 'Error: ') + String((err && err.message) || err);
        }
      } } });
      const undoBtn = el('button', { type:'button', disabled: !payload.canUndo, text: gVi() ? 'Hoàn tác lần sửa gần nhất' : 'Undo last change', on: { click: async () => {
        guidesStatus.textContent = gVi() ? 'Đang hoàn tác...' : 'Undoing...';
        try {
          const undone = await api('guides-manifest', { undo: true });
          guidesStatus.textContent = gVi() ? 'Đã hoàn tác.' : 'Undone.';
          renderGuides(undone);
        } catch (err) {
          guidesStatus.textContent = (gVi() ? 'Lỗi: ' : 'Error: ') + String((err && err.message) || err);
        }
      } } });
      guidesBody.append(el('div', { class:'row', style:'margin-bottom:8px' }, saveBtn, undoBtn, guidesStatus), ...rows);
      const audit = payload && Array.isArray(payload.audit) ? payload.audit : [];
      if (audit.length) {
        guidesAuditBox.append(...audit.slice(0, 5).map((a) => el('div', { class:'muted', text: (a.at ? when(a.at) + ' · ' : '') + a.action + ' · ' + (Array.isArray(a.guideIds) && a.guideIds.length ? a.guideIds.join(', ') : '-') })));
      }
    };
    const loadGuides = async () => {
      try { renderGuides(await api('guides-manifest')); } catch { guidesBody.textContent = gVi() ? 'Không tải được danh sách video hướng dẫn.' : 'Could not load video guides.'; }
    };
    const guidesCard = part('video-guides-youtube', gVi() ? 'Video hướng dẫn (link YouTube)' : 'Video Guides (YouTube links)', null,
      el('p', { class:'muted', text: gVi() ? 'Dán link youtu.be/..., watch?v=... hoặc shorts/.... Xóa trống ô để gỡ link. g21 luôn ẩn khỏi API công khai.' : 'Paste youtu.be/..., watch?v=..., or shorts/... links. Clear a field to remove its link. g21 stays hidden from public API.' }),
      guidesBody,
      guidesAuditBox);
    const headerCard = el('div', { class:'card' }, el('h2', { text: t('downloadsTitle') }), el('p', { class:'muted', text: t('downloadsHint') }), itemsBox, el('div', { class:'row' }, updatedLine, statusMsg));
    const techBox = part('downloads-tech', t('technical'), null, el('p', { text: t('downloadsCacheNote') }), el('p', { class:'muted', text: t('downloadsEdgeNote') }), el('p', { class:'muted', text: t('downloadsStatusUrl') + ': ' + location.origin + '/api/download-status' }));
    draw();
    if (!state.downloadPolicy) api('download-policy').then((fresh) => { dp = fresh; state.downloadPolicy = fresh; draw(); }).catch(() => {});
    void loadAnalytics();
    void loadGuides();
    wrap.append(headerCard, analyticsCard, guidesCard, auditBox, techBox);
    return wrap;
  },
  seasons() {
    const SEASON_IDS = ['s6', 's9', 'arena', 'classic'];
    const seasonLabel = (s) => seasonNames([s]);
    const wrap = el('div');
    const dialogHost = el('div');
    const statusMsg = el('span', { class:'muted', role:'status' });
    const revLine = el('p', { class:'muted' });
    const cardsBox = el('div');
    const auditBox = el('div', { class:'card' });
    let auditOpen = false;
    let auditShown = 5;
    let seasonWriteSeq = 0;
    const dirtySeasons = new Set();
    const cardEls = new Map();
    let activeDialogKeyHandler = null;
    let lastFocusedBeforeDialog = null;
    const UNSAFE_REASON_RE = /[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200b-\\u200f\\u202a-\\u202e\\u2060\\u2066-\\u2069]/g;
    const cleanReasonClient = (val) => String(val || '').replace(UNSAFE_REASON_RE, ' ').replace(/\\s+/g, ' ').trim();

    let seasonData = {
      revision: (state.featurePolicy && state.featurePolicy.revision) || 0,
      updatedAt: (state.featurePolicy && state.featurePolicy.updatedAt) || null,
      rules: SEASON_IDS.map((s) => ({ season: s, active: false, expired: false, rule: null })),
      audit: [],
      auditPending: false,
      auditError: false,
    };

    const parseIsoUtcStrict = (val) => {
      const s = String(val || '').trim();
      const m = /^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(?:\\.(\\d{1,3}))?(?:Z|([+-])(\\d{2}):(\\d{2}))$/.exec(s);
      if (!m) return null;
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      const hour = Number(m[4]);
      const minute = Number(m[5]);
      const second = Number(m[6]);
      const ms = m[7] ? Number(m[7].padEnd(3, '0')) : 0;
      if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
      const localAsUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms));
      if (
        localAsUtc.getUTCFullYear() !== year
        || localAsUtc.getUTCMonth() !== month - 1
        || localAsUtc.getUTCDate() !== day
      ) return null;
      let offsetMs = 0;
      if (m[8]) {
        const offH = Number(m[9]);
        const offM = Number(m[10]);
        if (offH > 23 || offM > 59) return null;
        offsetMs = (offH * 60 + offM) * 60000 * (m[8] === '+' ? 1 : -1);
      }
      const utcMs = localAsUtc.getTime() - offsetMs;
      return Number.isFinite(utcMs) ? new Date(utcMs).toISOString() : null;
    };
    /** The field gives a Sydney wall-clock time; a full time with its zone is taken as it is. */
    const untilToIso = (val) => { const s = String(val || '').trim(); return /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$/.test(s) ? sydneyToIso(s) : parseIsoUtcStrict(s); };

    const parseUntilPreview = (val) => {
      const iso = untilToIso(val);
      if (!iso) return '';
      return t('seasonsUntilPreview').replace('{utc}', iso).replace('{syd}', when(iso));
    };

    const validateUntil = (val) => {
      const s = String(val || '').trim();
      if (!s) return { ok:true, value:null };
      const iso = untilToIso(s);
      if (!iso || Date.parse(iso) <= Date.now()) return { ok:false, value:null };
      return { ok:true, value: iso };
    };

    const hostsText = (ids) => (ids.length === 1 ? t('seasonsConfirmHostsOne') : t('seasonsConfirmHostsCount').replace('{n}', String(ids.length))) + (ids.length ? ' (' + ids.map(serverNameId).join(', ') + ')' : '');
    const formatScopeShort = (rule) => {
      if (!rule) return '—';
      if (rule.scope === 'global') return t('seasonsScopeGlobal');
      const ids = Array.isArray(rule.machineIds) ? rule.machineIds : [];
      return hostsText(ids);
    };

    const formatRuleSummary = (rule) => {
      if (!rule) return t('seasonsStatusOn');
      const modeLbl = rule.mode === 'emergency-stop' ? t('seasonsStatusEmergency') : t('seasonsStatusOff');
      return [modeLbl, formatScopeShort(rule), rule.until ? t('seasonsUntilActive') + ' ' + when(rule.until) : t('seasonsUntilNone'), lang === 'vi' ? rule.reasonVi : rule.reasonEn].join(' · ');
    };

    const actionLabel = (act) => act === 'emergency-stop'
      ? t('seasonsActionEmergency')
      : act === 'turn-off'
        ? t('seasonsActionTurnOff')
        : t('seasonsActionTurnOn');

    const isHiddenAncestor = (node) => {
      let cur = node;
      while (cur) {
        if (cur.hidden === true) return true;
        cur = cur.parentElement || null;
      }
      return false;
    };

    const closeDialog = (skipFocusRestore) => {
      if (activeDialogKeyHandler && document.removeEventListener) {
        document.removeEventListener('keydown', activeDialogKeyHandler);
      }
      if (activeDialogCleanup === closeDialog) activeDialogCleanup = null;
      activeDialogKeyHandler = null;
      dialogHost.replaceChildren();
      const restore = lastFocusedBeforeDialog;
      lastFocusedBeforeDialog = null;
      if (!skipFocusRestore && restore && restore.isConnected !== false && !isHiddenAncestor(restore) && restore.focus) restore.focus();
    };

    const openEmergencyConfirm = (payload, onConfirm) => {
      closeDialog(true);
      lastFocusedBeforeDialog = document.activeElement || null;
      let dialogSaving = false;
      const cancelBtn = el('button', { type:'button', text: t('seasonsConfirmCancel'), on:{ click: () => { if (!dialogSaving) closeDialog(); } } });
      const dlgErr = el('p', { class:'bad', role:'alert' });
      const confirmBtn = el('button', { type:'button', class:'danger', text: t('seasonsConfirmAction'), on:{ click: async () => {
        if (dialogSaving) return;
        dialogSaving = true;
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
        dlgErr.textContent = '';
        try {
          await onConfirm();
          dialogSaving = false;
          closeDialog();
        } catch (err) {
          dialogSaving = false;
          const code = String((err && err.message) || '');
          dlgErr.textContent = code === 'reasonEn' ? t('seasonsErrReasonEn')
            : code === 'reasonVi' ? t('seasonsErrReasonVi')
            : code === 'machineIds' ? t('seasonsErrHosts')
            : code === 'until' ? t('seasonsErrUntil')
            : t('seasonsErrSave');
          confirmBtn.disabled = false;
          cancelBtn.disabled = false;
        }
      } } });
      const scopeDesc = payload.scope === 'global'
        ? t('seasonsScopeGlobal')
        : hostsText(payload.machineIds);
      const dlg = el('div', { class:'card season-dialog', role:'dialog', 'aria-modal':'true', tabindex:'-1', 'aria-label': t('seasonsConfirmTitle').replace('{season}', seasonLabel(payload.season)) },
        el('h2', { class:'bad', text: t('seasonsConfirmTitle').replace('{season}', seasonLabel(payload.season)) }),
        el('p', { class:'warn', text: t('seasonsConfirmWarn') }),
        el('dl', {},
          el('dt', { text: t('seasonsConfirmSeason') }), el('dd', { text: seasonLabel(payload.season) }),
          el('dt', { text: t('seasonsConfirmScope') }), el('dd', { text: scopeDesc }),
          el('dt', { text: t('seasonsConfirmReasonEn') }), el('dd', { text: payload.reasonEn }),
          el('dt', { text: t('seasonsConfirmReasonVi') }), el('dd', { text: payload.reasonVi }),
          el('dt', { text: t('seasonsConfirmUntil') }), el('dd', { text: payload.until ? when(payload.until) : t('seasonsUntilNone') })
        ),
        dlgErr,
        el('div', { class:'row' }, confirmBtn, cancelBtn)
      );
      const backdrop = el('div', { class:'season-dialog-backdrop' }, dlg);
      const handleKey = (e) => {
        if (!e) return;
        if (backdrop.isConnected === false) { closeDialog(true); return; }
        if (e.key === 'Escape') {
          if (e.preventDefault) e.preventDefault();
          if (!dialogSaving) closeDialog();
          return;
        }
        if (e.key === 'Tab') {
          const order = [confirmBtn, cancelBtn].filter((b) => !b.disabled);
          if (!order.length) {
            if (e.preventDefault) e.preventDefault();
            if (dlg.focus) dlg.focus();
            return;
          }
          const active = document.activeElement;
          const idx = order.indexOf(active);
          if (e.shiftKey) {
            if (idx <= 0) { if (e.preventDefault) e.preventDefault(); if (order[order.length - 1].focus) order[order.length - 1].focus(); }
          } else {
            if (idx === -1 || idx >= order.length - 1) { if (e.preventDefault) e.preventDefault(); if (order[0].focus) order[0].focus(); }
          }
        }
      };
      activeDialogKeyHandler = handleKey;
      activeDialogCleanup = closeDialog;
      if (document.addEventListener) document.addEventListener('keydown', handleKey);
      dialogHost.replaceChildren(backdrop);
      if (cancelBtn.focus) cancelBtn.focus();
    };

    const drawAudit = () => {
      const rows = Array.isArray(seasonData.audit) ? seasonData.audit : [];
      const head = el('summary', { style:'cursor:pointer;font-weight:700' }, t('seasonsAuditTitle'));
      if (rows.length) {
        head.append(el('span', { class:'muted', style:'font-weight:400;margin-left:8px', text:'(' + t('hostsAuditCount').replace('{n}', String(rows.length)).replace('{t}', when(rows[0].timestamp)) + ')' }));
      }
      const inner = el('div', { style:'margin-top:8px' });
      if (!rows.length) {
        inner.append(el('p', { class:'muted', text: t('seasonsAuditEmpty') }));
      } else {
        const th = (text) => el('th', { text });
        const tbody = el('tbody');
        for (const a of rows.slice(0, auditShown)) {
          tbody.append(el('tr', {},
            el('td', { text: when(a.timestamp) }),
            el('td', { text: deviceName(a.deviceId) }),
            el('td', { text: a.season ? seasonLabel(a.season) : '' }),
            el('td', { text: actionLabel(a.action) }),
            el('td', { text: String(a.revision ?? '') }),
            el('td', { text: formatRuleSummary(a.before) + ' → ' + formatRuleSummary(a.after) })
          ));
        }
        inner.append(el('div', { class:'table-wrap' }, el('table', { class:'secrets-table' },
          el('thead', {}, el('tr', {}, th(t('seasonsAuditColTime')), th(t('seasonsAuditColActor')), th(t('seasonsAuditColSeason')), th(t('seasonsAuditColAction')), th(t('seasonsAuditColRev')), th(t('seasonsAuditColDiff')))),
          tbody
        )));
        if (rows.length > auditShown) {
          inner.append(el('button', { type:'button', class:'more', text: t('hostsAuditMore').replace('{n}', String(Math.min(5, rows.length - auditShown))), on:{ click: () => { auditOpen = true; auditShown += 5; drawAudit(); } } }));
        }
      }
      const hasAuditWarn = Boolean(seasonData.auditPending || seasonData.auditError || (Array.isArray(seasonData.warnings) && seasonData.warnings.includes('audit-pending')));
      const auditWarn = hasAuditWarn
        ? el('p', { class:'warn', role:'status', text: seasonData.auditPending || (Array.isArray(seasonData.warnings) && seasonData.warnings.includes('audit-pending')) ? t('seasonsWarnAuditPending') : t('seasonsWarnAuditError') })
        : null;
      const details = el('details', {}, head, inner);
      if (auditOpen) details.open = true;
      details.addEventListener('toggle', () => { auditOpen = Boolean(details.open); });
      auditBox.replaceChildren(...(auditWarn ? [auditWarn, details] : [details]));
    };

    const buildCard = (seasonId, entry, knownMachines) => {
      const rule = entry.rule;
      const badgeText = entry.active
        ? (rule.mode === 'emergency-stop' ? t('seasonsStatusEmergency') : t('seasonsStatusOff'))
        : (entry.expired ? t('seasonsStatusExpired') : t('seasonsStatusOn'));
      const badgeCls = entry.active
        ? (rule.mode === 'emergency-stop' ? 'bad' : 'warn')
        : 'ok';

      let currentScope = rule && rule.scope === 'hosts' ? 'hosts' : 'global';
      const selected = new Set(rule && Array.isArray(rule.machineIds) ? rule.machineIds : []);
      const scopeSelect = el('select', { 'aria-label': t('seasonsScope') },
        el('option', { value:'global', text: t('seasonsScopeGlobal') }),
        el('option', { value:'hosts', text: t('seasonsScopeHosts') })
      );
      scopeSelect.value = currentScope;

      const searchInput = el('input', { type:'search', placeholder: t('seasonsPickSearch'), 'aria-label': t('seasonsPickSearch') });
      const selectedLine = el('span', { class:'muted' });
      const listBox = el('div', { class:'host-picker-list' });
      const pickerWrap = el('div', { class:'host-picker' });
      pickerWrap.hidden = currentScope !== 'hosts';

      const markDirty = () => { dirtySeasons.add(seasonId); editing = true; };

      const candidateList = () => {
        const seen = new Set();
        const out = [];
        for (const m of knownMachines) {
          seen.add(m.machine);
          const gName = (m.host && m.host.latest && m.host.latest.game && m.host.latest.game.name) || (m.setup && m.setup.game && m.setup.game.name) || '';
          const hName = (m.host && m.host.latest && m.host.latest.host && m.host.latest.host.name) || (m.setup && m.setup.host && m.setup.host.name) || '';
          const ver = (m.host && m.host.latest && m.host.latest.version) || (m.setup && m.setup.version) || '';
          const activeSeasons = [];
          if (m.host && m.host.latest && m.host.latest.features) {
            activeSeasons.push('s6');
            if (m.host.latest.features.season9) activeSeasons.push('s9');
            if (m.host.latest.features.arena) activeSeasons.push('arena');
            if (m.host.latest.features.classic) activeSeasons.push('classic');
          } else if (m.setup && m.setup.game && Array.isArray(m.setup.game.seasons)) {
            for (const s of m.setup.game.seasons) if (!activeSeasons.includes(s)) activeSeasons.push(s);
          }
          out.push({ machine: m.machine, gameName: gName, hostName: hName, version: ver, seasons: activeSeasons, offline: false });
        }
        for (const id of selected) {
          if (!seen.has(id)) out.push({ machine: id, gameName: '', hostName: '', version: '', seasons: [], offline: true });
        }
        return out;
      };

      let pickerLimit = 5;
      const drawPicker = () => {
        const q = searchInput.value.trim().toLowerCase();
        const items = candidateList().filter((item) => {
          if (!q) return true;
          return [item.machine, item.offline ? '' : serverName(item.machine), item.gameName, item.hostName, item.version, item.seasons.length ? seasonNames(item.seasons) : ''].join(' ').toLowerCase().includes(q);
        });
        selectedLine.textContent = t('seasonsPickSelected').replace('{n}', String(selected.size));
        if (!items.length) {
          listBox.replaceChildren(el('p', { class:'muted', text: t('seasonsPickEmpty') }));
          return;
        }
        const nodes = items.slice(0, pickerLimit).map((item) => {
          const cb = el('input', { type:'checkbox' });
          cb.checked = selected.has(item.machine);
          cb.addEventListener('change', () => {
            markDirty();
            if (cb.checked) selected.add(item.machine);
            else selected.delete(item.machine);
            selectedLine.textContent = t('seasonsPickSelected').replace('{n}', String(selected.size));
          });
          const title = item.offline ? t('seasonsUnknownHost') + ' · …' + item.machine.slice(-4) : serverNameId(item.machine);
          const meta = [item.hostName, item.version ? ('v' + item.version) : '', item.seasons.length ? seasonNames(item.seasons) : '', item.offline ? t('seasonsOfflineTag') : ''].filter(Boolean).join(' · ');
          return el('label', { class:'host-picker-item' }, cb, el('div', {}, el('div', { text: title }), meta ? el('div', { class:'muted', text: meta }) : null));
        });
        if (items.length > pickerLimit) {
          nodes.push(el('button', { type:'button', class:'more', text: t('more').replace('{n}', String(items.length - pickerLimit)), on:{ click: () => { pickerLimit += 5; drawPicker(); } } }));
        }
        listBox.replaceChildren(...nodes);
      };
      const clearBtn = el('button', { type:'button', text: t('seasonsPickClear'), on:{ click: () => { markDirty(); selected.clear(); drawPicker(); } } });
      searchInput.addEventListener('input', () => { pickerLimit = 5; drawPicker(); });
      scopeSelect.addEventListener('change', () => {
        markDirty();
        currentScope = scopeSelect.value === 'hosts' ? 'hosts' : 'global';
        pickerWrap.hidden = currentScope !== 'hosts';
        if (currentScope === 'hosts') drawPicker();
      });
      pickerWrap.append(searchInput, el('div', { class:'row' }, selectedLine, clearBtn), listBox);
      if (currentScope === 'hosts') drawPicker();

      const reasonEnInput = el('input', { maxlength:'300', value: rule ? rule.reasonEn : '', placeholder: T.en.readyReasons[0][0] });
      const reasonViInput = el('input', { maxlength:'300', value: rule ? rule.reasonVi : '', placeholder: T.en.readyReasons[0][1] });
      const untilInput = el('input', { type:'datetime-local', value: rule && rule.until && !entry.expired ? sydneyLocal(rule.until) : '' });
      const setUntil = (value) => { markDirty(); untilInput.value = value; untilPreview.textContent = parseUntilPreview(value); };
      const ready = T.en.readyReasons;
      const readySelect = el('select', {}, el('option', { value:'', text: t('seasonsReadyOwn') }), ...ready.map((x, i) => el('option', { value: String(i), text: x[lang === 'vi' ? 1 : 0] })));
      const readyNow = rule ? ready.findIndex((x) => x[0] === rule.reasonEn && x[1] === rule.reasonVi) : -1;
      readySelect.value = readyNow < 0 ? '' : String(readyNow);
      readySelect.addEventListener('change', () => { const x = ready[Number(readySelect.value)]; if (readySelect.value === '' || !x) return; markDirty(); reasonEnInput.value = x[0]; reasonViInput.value = x[1]; });
      const untilPreview = el('div', { class:'muted', text: parseUntilPreview(untilInput.value) });
      for (const input of [reasonEnInput, reasonViInput]) input.addEventListener('input', () => { markDirty(); readySelect.value = ''; });
      untilInput.addEventListener('input', () => { markDirty(); untilPreview.textContent = parseUntilPreview(untilInput.value); });
      const cardMsg = el('p', { class:'bad', role:'alert' });

      const gatherPayload = (action) => {
        const reasonEn = cleanReasonClient(reasonEnInput.value);
        const reasonVi = cleanReasonClient(reasonViInput.value);
        if (!reasonEn || reasonEn.length > 300) { cardMsg.textContent = t('seasonsErrReasonEn'); return null; }
        if (!reasonVi || reasonVi.length > 300) { cardMsg.textContent = t('seasonsErrReasonVi'); return null; }
        const machineIds = currentScope === 'hosts' ? [...selected].sort() : [];
        if (currentScope === 'hosts' && !machineIds.length) { cardMsg.textContent = t('seasonsErrHosts'); return null; }
        const untilCheck = validateUntil(untilInput.value);
        // A half-filled date reads as empty: without this it would mean 'no end'.
        if (!untilCheck.ok || (untilInput.validity && untilInput.validity.badInput)) { cardMsg.textContent = t('seasonsErrUntil'); return null; }
        cardMsg.textContent = '';
        return { season: seasonId, action, scope: currentScope, machineIds, reasonEn, reasonVi, until: untilCheck.value };
      };

      const submitSeason = async (body) => {
        statusMsg.setAttribute('class', 'muted');
        statusMsg.textContent = '…';
        try {
          const fresh = await api('seasons', body);
          seasonWriteSeq++;
          const freshRev = Number(fresh && fresh.revision) || 0;
          const curRev = Number(seasonData && seasonData.revision) || 0;
          const pendingAudit = Boolean(fresh && (fresh.auditPending || (Array.isArray(fresh.warnings) && fresh.warnings.includes('audit-pending'))));
          if (freshRev >= curRev) {
            seasonData = fresh;
            tabCache.seasons = fresh;
            if (state.featurePolicy) {
              state.featurePolicy.revision = fresh.revision;
              state.featurePolicy.updatedAt = fresh.updatedAt;
            }
          }
          dirtySeasons.delete(seasonId);
          editing = dirtySeasons.size > 0;
          if (pendingAudit) {
            statusMsg.setAttribute('class', 'warn');
            statusMsg.textContent = t('saved') + ' · ' + t('seasonsWarnAuditPending');
          } else {
            statusMsg.setAttribute('class', 'muted');
            statusMsg.textContent = t('saved');
          }
          drawCards(seasonId);
          drawAudit();
        } catch (err) {
          const code = String((err && err.message) || '');
          cardMsg.textContent = code === 'reasonEn' ? t('seasonsErrReasonEn')
            : code === 'reasonVi' ? t('seasonsErrReasonVi')
            : code === 'machineIds' ? t('seasonsErrHosts')
            : code === 'until' ? t('seasonsErrUntil')
            : t('seasonsErrSave');
          statusMsg.setAttribute('class', 'muted');
          statusMsg.textContent = '';
          throw err;
        }
      };

      let turnOnBtn = null;
      const setCardSaving = (saving) => {
        turnOffBtn.disabled = saving;
        emergencyBtn.disabled = saving;
        if (turnOnBtn) turnOnBtn.disabled = saving;
      };

      const turnOffBtn = el('button', { type:'button', text: t('seasonsBtnTurnOff'), on:{ click: async () => {
        const payload = gatherPayload('turn-off');
        if (!payload) return;
        if (!confirm(t('seasonsOffAsk').replace('{name}', () => seasonNames([seasonId])).replace('{where}', () => payload.scope === 'hosts' ? payload.machineIds.map(serverName).join(', ') : t('seasonsScopeGlobal')))) return;
        setCardSaving(true);
        try { await submitSeason(payload); } catch { setCardSaving(false); }
      } } });

      const emergencyBtn = el('button', { type:'button', class:'danger', text: t('seasonsBtnEmergency'), on:{ click: () => {
        const payload = gatherPayload('emergency-stop');
        if (!payload) return;
        openEmergencyConfirm(payload, async () => {
          setCardSaving(true);
          try { await submitSeason({ ...payload, confirmEmergencyStop: true }); }
          catch (err) { setCardSaving(false); throw err; }
        });
      } } });

      turnOnBtn = rule ? el('button', { type:'button', class:'primary', text: t('seasonsBtnTurnOn'), on:{ click: async () => {
        setCardSaving(true);
        try { await submitSeason({ season: seasonId, action: 'turn-on' }); } catch { setCardSaving(false); }
      } } }) : null;

      const untilDesc = rule
        ? (rule.until ? (entry.expired ? t('seasonsUntilExpired').replace('{syd}', when(rule.until)) : t('seasonsUntilActive') + ' ' + when(rule.until)) : t('seasonsUntilNone'))
        : '';
      const facts = entry.active ? formatScopeShort(rule) + ' · ' + untilDesc : [t('seasonsAllOn'), untilDesc].filter(Boolean).join(' · ');
      return fold('season-' + seasonId, [el('strong', { class:'grp-title', text: seasonLabel(seasonId) }), el('span', { class:'badge ' + badgeCls, text: badgeText }), el('span', { class:'muted facts', text: facts })], { class:'item gap', 'data-season': seasonId },
        turnOnBtn ? el('div', { class:'row' }, turnOnBtn) : null,
        el('label', {}, el('span', { class:'muted', text: t('seasonsScope') }), scopeSelect),
        pickerWrap,
        el('label', {}, el('span', { class:'muted', text: t('seasonsReady') }), readySelect),
        el('div', { class:'grid' },
          el('label', {}, el('span', { class:'muted', text: t('seasonsReasonEn') }), reasonEnInput),
          el('label', {}, el('span', { class:'muted', text: t('seasonsReasonVi') }), reasonViInput)
        ),
        el('div', {}, el('label', {}, el('span', { class:'muted', text: t('seasonsUntil') }), untilInput),
          el('div', { class:'row', style:'margin-top:8px' }, el('button', { type:'button', text: t('seasonsIn2h'), on:{ click: () => setUntil(sydneyLocal(new Date(Date.now() + 2 * 3600000).toISOString())) } }),
            el('button', { type:'button', text: t('seasonsTomorrow'), on:{ click: () => setUntil(new Date(Date.parse(sydneyLocal(new Date().toISOString()).slice(0, 10) + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) + 'T08:00') } }),
            el('button', { type:'button', text: t('seasonsNoTime'), on:{ click: () => setUntil('') } })),
          el('div', { class:'muted', text: t('seasonsUntilHint') }), untilPreview),
        el('div', { class:'row' }, turnOffBtn, emergencyBtn),
        cardMsg
      );
    };

    const drawCards = (forceSeason) => {
      revLine.textContent = t('seasonsRev') + ': ' + String(seasonData.revision || 0) + (seasonData.updatedAt ? ' · ' + when(seasonData.updatedAt) : '');
      const knownMachines = allMachines();
      const ruleMap = new Map((seasonData.rules || []).map((r) => [r.season, r]));
      const nextCards = SEASON_IDS.map((seasonId) => {
        if (forceSeason !== seasonId && dirtySeasons.has(seasonId) && cardEls.has(seasonId)) {
          return cardEls.get(seasonId);
        }
        const entry = ruleMap.get(seasonId) || { season: seasonId, active: false, expired: false, rule: null };
        const built = buildCard(seasonId, entry, knownMachines);
        cardEls.set(seasonId, built);
        return built;
      });
      cardsBox.replaceChildren(...nextCards);
    };

    const headerCard = el('div', { class:'card' }, el('h2', { text: t('seasonsTitle') }), el('p', { class:'muted', text: t('seasonsHint') }), el('div', { class:'row' }, statusMsg));
    const howBox = part('seasons-how', t('seasonsHow'), null, el('p', { text: t('seasonsTurnOffHint') }), el('p', { text: t('seasonsEmergencyHint') }), revLine);
    drawCards();
    drawAudit();
    const getEpoch = seasonWriteSeq;
    cachedApi('seasons', 'seasons').then((fresh) => {
      if (getEpoch !== seasonWriteSeq) return;
      const freshRev = Number(fresh && fresh.revision) || 0;
      const curRev = Number(seasonData && seasonData.revision) || 0;
      if (freshRev < curRev) return;
      const preservedAudit = fresh.auditError && (!Array.isArray(fresh.audit) || !fresh.audit.length) && Array.isArray(seasonData.audit) && seasonData.audit.length
        ? seasonData.audit
        : (Array.isArray(fresh.audit) ? fresh.audit : []);
      seasonData = { ...fresh, audit: preservedAudit };
      drawCards();
      drawAudit();
    }).catch(() => {});
    wrap.append(headerCard, cardsBox, howBox, auditBox, dialogHost);
    return wrap;
  },
  hvr() {
    const wrap = el('div');
    const hl = state.hvrLatest || null;
    const storageUrl = state.hvrStorageUrl || '';
    const hvrKey = state.hvrReleaseKey || null;
    const mb = (bytes) => bytes ? (bytes / (1024 * 1024)).toFixed(2) + ' MB' : '';
    const assetMeta = (entry) => entry ? (' · ' + mb(entry.size)) : '';

    const techPart = part('hvr-tech', t('technical'), storageUrl && hvrKey ? null : ['warn', t('keysStMissing')],
      el('p', { class: storageUrl ? 'ok' : 'warn', text: t('hvrStorageLabel') + ': ' + (storageUrl ? (storageUrl + '/hvr/') : t('hvrNotConfigured')) }),
      el('p', { class: hvrKey ? 'ok' : 'warn', text: t('hvrKeyLabel') + ': ' + (hvrKey ? ('Key ID ' + hvrKey.keyId) : t('hvrNoRelKey')) }),
      el('p', { class: 'ok', text: t('hvrAuthLabel') + ': ' + t('hvrAuthOidc') }),
      el('p', { class:'muted', text: t('hvrEndpointLabel') + ': ' + location.origin + '/api/hvr/latest' }),
      el('div', { class:'row' }, el('button', { type:'button', text: t('hvrManageKeysBtn'), on:{ click: () => goTo('keys') } })));

    const dlCard = el('div', { class:'card' }, el('h2', { text: t('hvrTitle') }), el('p', { class:'muted', text: t('hvrHint') }));
    if (hl && hl.tag) {
      const releaseBase = storageUrl ? (storageUrl + '/hvr/releases/' + encodeURIComponent(hl.tag)) : '';
      const dlHref = (kind, fallbackFile) => releaseBase ? (releaseBase + '/' + fallbackFile) : ('/download/hvr?asset=' + kind);
      const a = hl.assets || {};
      dlCard.append(
        el('div', { class:'host-head', style:'margin-bottom:8px' },
          el('strong', { text: t('hvrCurrent') + ': v' + hl.tag }),
          el('span', { class:'badge ok', text: when(hl.published) })
        ),
        (hl.notes || hl.notesVi) ? el('p', { text: (lang === 'vi' && hl.notesVi) ? hl.notesVi : (hl.notes || hl.notesVi) }) : null,
        el('div', { style:'display:flex;flex-direction:column;gap:8px;margin-top:10px' },
          el('div', { class:'row', style:'justify-content:space-between;flex-wrap:wrap;gap:8px' },
            el('a', { class:'primary', style:'display:inline-block;padding:8px 14px;border-radius:8px;text-decoration:none', href: dlHref('exe', 'HVR.exe'), target:'_blank', rel:'noopener', text: t('hvrDownloadExe') }),
            el('span', { class:'muted', text: 'HVR.exe' + assetMeta(a.windowsExe) })
          ),
          el('div', { class:'row', style:'justify-content:space-between;flex-wrap:wrap;gap:8px' },
            el('a', { style:'display:inline-block;padding:8px 14px;border-radius:8px;border:1px solid var(--line);text-decoration:none', href: dlHref('zip', 'HVR-Windows-x64.zip'), target:'_blank', rel:'noopener', text: t('hvrDownloadZip') }),
            el('span', { class:'muted', text: 'HVR-Windows-x64.zip' + assetMeta(a.windowsZip) })
          ),
          el('div', { class:'row', style:'justify-content:space-between;flex-wrap:wrap;gap:8px' },
            el('a', { style:'display:inline-block;padding:8px 14px;border-radius:8px;border:1px solid var(--line);text-decoration:none', href: dlHref('linux', 'HVR-linux-control-plane.tar.gz'), target:'_blank', rel:'noopener', text: t('hvrDownloadLinux') }),
            el('span', { class:'muted', text: 'HVR-linux-control-plane.tar.gz' + assetMeta(a.linuxTar) })
          )
        )
      );
    } else {
      dlCard.append(el('p', { class:'muted', text: t('hvrNone') }));
    }

    const tagInput = el('input', { value: (hl && hl.tag) || '', placeholder: '0.2.0' });
    const notesEnInput = el('textarea', { rows:'2' }); notesEnInput.value = (hl && hl.notes) || '';
    const notesViInput = el('textarea', { rows:'2' }); notesViInput.value = (hl && hl.notesVi) || '';
    const formMsg = el('span', { class:'muted', role:'status' });
    const manageForm = el('form', {},
      el('p', { class:'muted', text: t('hvrManageHint') }),
      (hl && hl.frozen)
        ? el('p', { class:'warn' },
            el('span', { text: t('hvrHeld') + (hl.highWaterTag || '?') + '. ' }),
            el('button', { type:'button', text: t('hvrResume'), on:{ click: async () => {
              try { await api('hvr-latest-resume', {}); formMsg.textContent = t('latestResumed'); await load(); }
              catch (err) { formMsg.textContent = String(err.message || err); }
            } } }))
        : null,
      el('label', {}, el('span', { class:'muted', text: t('hvrTagLabel') }), tagInput),
      el('label', {}, el('span', { class:'muted', text: t('hvrNotesEn') }), notesEnInput),
      el('label', {}, el('span', { class:'muted', text: t('hvrNotesVi') }), notesViInput),
      el('div', { class:'row', style:'margin-top:8px' }, el('button', { type:'submit', class:'primary', text: t('save') }), formMsg)
    );
    manageForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('hvr-latest', { tag: tagInput.value, notes: notesEnInput.value, notesVi: notesViInput.value });
        formMsg.textContent = res.held ? t('latestHeldSaved') : t('saved');
        await load();
      } catch (err) {
        formMsg.textContent = String(err.message || err);
      }
    });

    const checklistCard = el('div', {},
      el('p', { class:'muted', text: t('hvrChecklist') }),
      el('pre', { text: 'Secrets: DKTX_R2_ACCOUNT_ID, DKTX_R2_ACCESS_KEY_ID, DKTX_R2_SECRET_ACCESS_KEY, DKTX_R2_BUCKET (= hnmo-hvr)\\nOIDC: GitHub Actions id-token: write -> https://hnmo.au (environment: hvr-release)\\nVariables: HUB_URL = https://hnmo.au · Repo key pin: hvr-release-key.json (keyId ' + (hvrKey ? hvrKey.keyId : '<auto>') + ')' })
    );

    techPart.children[1].append(checklistCard);
    wrap.append(dlCard, part('hvr-manage', t('hvrManageTitle'), hl && hl.frozen ? ['warn', t('hvrResume')] : null, manageForm), techPart);
    return wrap;
  },
  keys() {
    const wrap = el('div');
    const msg = el('span', { class:'muted', role:'status' });
    const tableBox = el('div', {}, el('p', { class:'muted', text: '…' }));
    const auditCard = el('div');
    const sumLine = el('p', { class:'muted' });
    const whereLabel = (w) => {
      if (w === 'netlify') return t('keysWhereNetlify');
      if (w === 'hub-store') return t('keysWhereStore');
      if (w === 'github-hnmo') return t('keysWhereHnmo');
      if (w === 'github-dktx') return t('keysWhereDktx');
      return t('keysWhereCloudflare');
    };
    const statusMeta = (st) => {
      if (st === 'ok' || st === 'retired') return [st === 'ok' ? 'ok' : '', t(st === 'ok' ? 'keysStOk' : 'keysStRetired')];
      if (st === 'to-retire' || st === 'pending') return ['warn', t(st === 'to-retire' ? 'keysStToRetire' : 'keysStPending')];
      if (st === 'external') return ['', t('keysStExternal')];
      return ['bad', t('keysStMissing')];
    };
    const dateText = (row) => {
      if (row.timestamp) return when(row.timestamp);
      if (row.dateKind === 'derived') return t('keysDateDerived');
      if (row.dateKind === 'presence-only') return row.status === 'ok' ? t('keysDatePresence') : t('keysStMissing');
      if (row.dateKind === 'external') return t('keysStExternal');
      return t('keysDateNever');
    };
    const pickText = (copy) => copy ? (lang === 'vi' ? copy.vi : copy.en) : '';
    const fmtAction = (action) => action === 'rotate'
      ? t('managedKeyAuditActionRotate')
      : action === 'view-secrets'
        ? t('managedKeyAuditActionView')
        : action === 'retire-hmac'
          ? t('managedKeyAuditActionRetire')
          : t('managedKeyAuditActionCreate');

    const drawAudit = (entries) => { auditCard.replaceChildren(part('keys-audit', t('managedKeyAuditTitle'), null, keyAuditList('keys-audit', entries, fmtAction))); };

    const needsLook = (st) => !['ok', 'retired', 'external'].includes(st);
    const draw = (data) => {
      const cards = [];
      const rows = [...(data.inventory || [])].sort((a, b) => needsLook(b.status) - needsLook(a.status));
      const look = rows.filter((x) => needsLook(x.status)).length;
      sumLine.textContent = look ? t('keysLook').replace('{n}', String(look)) : t('keysAllGood');
      sumLine.setAttribute('class', look ? 'warn' : 'ok');
      for (const row of rows) {
        const [stCls, stText] = statusMeta(row.status);
        const whereKids = [el('div', { text: whereLabel(row.where) })];
        if (row.whereDetail) whereKids.push(el('div', { class:'muted', text: pickText(row.whereDetail) }));

        const purpKids = [el('div', { text: pickText(row.purpose) })];
        if (row.keyId) purpKids.push(el('div', { class:'muted', text: t('managedKeyKeyId') + ': ' + row.keyId }));

        const actKids = [];
        if (row.rotatePurpose) {
          actKids.push(el('button', {
            type:'button',
            class:'danger',
            text: t('managedKeyRotate'),
            on:{ click: async () => {
              if (!confirm(t('managedKeyRotateAsk'))) return;
              msg.textContent = '…';
              try {
                await api('managed-key', { purpose: row.rotatePurpose, action: 'rotate' });
                msg.textContent = t('saved');
                await refresh();
              } catch (err) {
                msg.textContent = String(err.message || err);
              }
            } },
          }));
        }
        if (row.canRetire) {
          actKids.push(el('button', {
            type:'button',
            class:'primary',
            text: t('keysRetireBtn'),
            on:{ click: async () => {
              if (!confirm(t('keysRetireAsk'))) return;
              msg.textContent = '…';
              try {
                const updated = await api('retire-release-publish-key', {});
                tabCache['keys-secrets'] = updated;
                msg.textContent = t('keysRetireDone');
                draw(updated);
              } catch (err) {
                msg.textContent = String(err.message || err);
              }
            } },
          }));
        }
        const leakEl = el('div', { class:'leak-note', text: t('keysLeakTitle') + ' ' + pickText(row.leakSteps) });

        const line = (key, ...kids) => el('div', {}, el('span', { class:'k muted', text: t(key) }), ...kids);
        cards.push(fold('key-' + row.id, [el('strong', { class:'grp-title', text: KEY_NAMES[row.id] ? KEY_NAMES[row.id][lang === 'vi' ? 1 : 0] : row.name }), el('span', { class:'badge ' + stCls, text: stText })], { class:'item gap' },
          row.statusDetail ? el('p', { text: pickText(row.statusDetail) }) : null, leakEl, actKids.length ? el('div', { class:'row' }, ...actKids) : null,
          line('keysColWhere', ...whereKids), line('keysColDate', el('div', { text: dateText(row) })), line('keysTechName', el('div', { text: row.name })), line('keysColPurpose', ...purpKids)));
      }
      tableBox.replaceChildren(...cards);
      drawAudit(data.audit);
    };

    const refresh = async (force) => {
      try {
        if (force) delete tabCache['keys-secrets'];
        const fresh = await cachedApi('keys-secrets', 'keys-secrets');
        draw(fresh);
      } catch (err) {
        tableBox.replaceChildren(el('p', { class:'bad', style:'padding:1rem', text: String(err.message || err) }));
      }
    };

    const headerCard = el('div', { class:'card' },
      el('div', { class:'host-head' },
        el('h2', { text: t('keysTitle') }),
        el('button', { type:'button', text: t('reload'), on:{ click: () => { refresh(true); } } })
      ),
      el('p', { class:'muted', text: t('keysHint') }), sumLine,
      el('div', { class:'row' }, msg)
    );

    wrap.append(headerCard, tableBox, auditCard);
    refresh(false);
    return wrap;
  },
};
const short = (iso) => iso ? new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-AU', { timeZone:'Australia/Sydney', day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' }).format(new Date(iso)) : '';
/** Every computer once: its weekly report and its first-setup report together, optionally filtered by test. */
function allMachines() {
  const all = new Map();
  for (const h of state.hosts) all.set(h.machine, { machine: h.machine, host: h, setup: null, test: h.test, at: h.lastSeen });
  for (const s of state.setups) {
    const m = all.get(s.machine) || { machine: s.machine, host: null, setup: null, test: s.test, at: s.at };
    m.setup = s; m.test = m.host ? (m.host.marked ? m.host.test : (s.marked ? s.test : (s.at > m.host.lastSeen ? s.test : m.host.test))) : s.test;
    if (s.at > m.at) m.at = s.at;
    all.set(s.machine, m);
  }
  return [...all.values()].sort((a, b) => b.at.localeCompare(a.at));
}
function machines(test) {
  return allMachines().filter((m) => !!m.test === test);
}
/** What happened with the keys, newest first: a few lines, more on tap. */
function keyAuditList(key, rows, actionText) {
  const names = { hvr:'managedKeyPurposeHvr', 'admin-auth':'managedKeyPurposeAdminAuth', 'hvr-auth':'managedKeyPurposeHvrAuth', 'hub-link':'managedKeyPurposeHubLink', 'keys-secrets':'keysTitle' };
  if (!Array.isArray(rows) || !rows.length) return el('p', { class:'muted', text: t('managedKeyAuditEmpty') });
  return grow(key, rows, (a) => el('div', { class:'line-row' }, el('div', {}, el('div', { text: (names[a.purpose] ? t(names[a.purpose]) : a.purpose) + ': ' + actionText(a.action) }),
    el('div', { class:'muted', text: when(a.timestamp) + ' · ' + t('managedKeyAuditDevice') + ': ' + deviceName(a.deviceId) + (a.keyId ? ' · ' + t('managedKeyKeyId') + ' ' + a.keyId : '') }))), null, 5);
}
function stat(key, value, cls) { return el('div', {}, el('span', { class:'k', text: t(key) }), el('span', { class: cls || '', text: value })); }
function swipeable(card, ask, run) {
  const wrap = el('div', { class:'swipe' });
  const front = el('div', { class:'swipe-front' }, card);
  const del = el('button', { type:'button', class:'swipe-del', text:t('delete') });
  const REVEAL = 96;
  let x = 0, drag = null, moved = false;
  const set = (value, smooth) => { x = value; front.style.transition = smooth ? 'transform .15s' : 'none'; front.style.transform = 'translateX(' + value + 'px)'; };
  const close = () => set(0, true);
  front.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || e.target.closest('input, textarea, select')) return;
    drag = { x:e.clientX, y:e.clientY, base:x, id:e.pointerId, on:false }; moved = false;
  });
  front.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.on) {
      if (Math.abs(dx) < 8 || Math.abs(dy) > Math.abs(dx)) { if (Math.abs(dy) > 8) drag = null; return; }
      drag.on = true; moved = true; front.setPointerCapture(e.pointerId); front.style.userSelect = 'none';
    }
    set(Math.max(-REVEAL, Math.min(0, drag.base + dx)), false);
  });
  const finish = () => { if (drag && drag.on) set(x < -REVEAL / 2 ? -REVEAL : 0, true); front.style.userSelect = ''; drag = null; };
  front.addEventListener('pointerup', finish); front.addEventListener('pointercancel', finish);
  front.addEventListener('click', (e) => { if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; } else if (x !== 0) close(); }, true);
  del.addEventListener('focus', () => set(-REVEAL, true));
  del.addEventListener('blur', () => { if (!drag) close(); });
  del.addEventListener('click', async () => {
    if (!confirm(ask)) { close(); return; }
    try { await run(); } catch { close(); }
  });
  wrap.append(del, front);
  return wrap;
}
async function forget(kind, id) { await api('forget', { kind, id }); await load(); }
function hostFeatureInfo(m) {
  if (state.hostFeatures && state.hostFeatures[m.machine]) return state.hostFeatures[m.machine];
  const h = m.host, s = m.setup;
  const grantLegacy = s && s.legacyMachine && s.legacyMachineVerified === true ? s.legacyMachine : null;
  const restrictLegacy = s && s.legacyMachine ? s.legacyMachine : null;
  const fp = state.featurePolicy || { enforceFeatureGates: false, globalDisable: [], hostOverrides: {} };
  const ov = (fp.hostOverrides && fp.hostOverrides[m.machine]) || {};
  const grantLegOv = (grantLegacy && fp.hostOverrides && fp.hostOverrides[grantLegacy]) || {};
  const restrictLegOv = (restrictLegacy && fp.hostOverrides && fp.hostOverrides[restrictLegacy]) || {};
  const disabledSet = new Set([...(fp.globalDisable || []), ...(ov.disable || []), ...(grantLegOv.disable || []), ...(restrictLegOv.disable || [])]);
  const isDis = (id) => disabledSet.has(id) || (id.indexOf(':') > 0 && disabledSet.has(id.slice(0, id.indexOf(':'))));
  const licSet = new Set();
  for (const l of (state.licences || [])) {
    if (l.revoked || (l.expires && l.expires < state.today)) continue;
    const matches = (h && h.licenceId && l.id === h.licenceId) || l.machine === m.machine || (grantLegacy && l.machine === grantLegacy);
    if (!matches) continue;
    for (const fid of [...(l.features || []), ...(l.bonusFeatures || [])]) licSet.add(fid);
  }
  const catalogIds = (state.featureCatalog || []).map((c) => c.id);
  const candidates = fp.enforceFeatureGates
    ? [...new Set([...licSet, ...(ov.enable || []), ...(grantLegOv.enable || [])])]
    : [...new Set([...catalogIds, ...licSet, ...(ov.enable || []), ...(grantLegOv.enable || [])])];
  return {
    licensedFeatures: [...licSet].sort(),
    enabledFeatures: candidates.filter((id) => !isDis(id)).sort(),
    disabledFeatures: [...disabledSet].sort(),
  };
}
function ownerDisplayText(owner) {
  if (!owner || owner.kind === 'offline') return t('hostsOwnerOffline') + ' (' + t('hostsOwnerOfflineNote') + ')';
  const kindLabel = owner.kind === 'google' ? t('hostsOwnerGoogle') : t('hostsOwnerEmail');
  const emailPart = owner.email ? (' (' + owner.email + ')') : '';
  return kindLabel + emailPart + (owner.disabledAt ? ' [' + t('hostsOwnerDisabled') + ']' : '');
}
function planDisplayText(plan, h, s) {
  if (plan) {
    if (plan.kind === 'trial') return t('hostsPlanTrial').replace('{days}', String(plan.trialDaysLeft ?? 0));
    if (plan.kind === 'paid') return t('hostsPlanPaid') + (plan.licensee ? (' · ' + plan.licensee) : '') + (plan.expires ? (' -> ' + plan.expires) : '');
    if (plan.kind === 'free-all-seasons') return t('hostsPlanFreeAll');
    return t('hostsPlanFree1');
  }
  if (h && h.licensee) return t('hostsPlanPaid') + ' · ' + h.licensee + (h.licenceExpires ? ' -> ' + h.licenceExpires : '');
  if (s && s.licensee) return t('hostsPlanPaid') + ' · ' + s.licensee;
  return t('hostsPlanFree1');
}
/** The player limit that counts now (single-host switch, paid/trial licence, linked=10, offline=3 or kind switch). */
function playerLimitFor(m, owner, plan) {
  const rules = hostRules();
  const hostSw = rules.hosts && rules.hosts[m.machine];
  if (hostSw && hostSw.players !== null && hostSw.players !== undefined) return hostSw.players;
  const h = m.host;
  const activeLic = (state.licences || []).find(
    (l) => !l.revoked && (!l.expires || l.expires >= state.today) && ((h && h.licenceId && l.id === h.licenceId) || l.machine === m.machine) && !l.featureAddonOnly,
  );
  if (plan && (plan.kind === 'paid' || plan.kind === 'trial')) {
    if (plan.maxPlayers > 0) return plan.maxPlayers;
    if (activeLic && activeLic.maxPlayers > 0) return activeLic.maxPlayers;
  } else if (!plan && activeLic && activeLic.maxPlayers > 0) {
    return activeLic.maxPlayers;
  }
  const linked = (owner && owner.kind !== 'offline') || (plan && plan.kind === 'free-all-seasons');
  const kind = linked ? 'linked' : 'offline';
  const kindSw = rules[kind];
  if (kindSw && kindSw.players !== null && kindSw.players !== undefined) return kindSw.players;
  const kindDefault = state.hostLimits && state.hostLimits[kind] && state.hostLimits[kind].players;
  if (kindDefault !== null && kindDefault !== undefined) return kindDefault;
  return linked ? 10 : 3;
}
/** What needs a look at a server: [colour, words]. */
function machineFlags(m, owner, plan) {
  const h = m.host, latest = h ? h.latest : null, p = latest ? latest.players : null, hl = latest ? latest.health : null;
  const limit = playerLimitFor(m, owner, plan);
  return [
    h && h.licenceProblem ? ['bad', t('licenceProblems')[h.licenceProblem] || h.licenceProblem] : null,
    p && p.peak > limit ? ['bad', t('factOver')] : null,
    hl && hl.integrity === 'modified' ? ['bad', t('factModified')] : null,
    hl && hl.crashes ? ['warn', hl.crashes === 1 ? t('factCrash') : t('factCrashes').replace('{n}', String(hl.crashes))] : null,
    owner && owner.disabledAt ? ['bad', t('factDisabled')] : null,
    (state.requests || []).some((r) => r.status === 'open' && r.machine === m.machine) ? ['warn', t('factAsked')] : null].filter(Boolean);
}
function machineCard(m, enriched, onOwnerChanged) {
  const h = m.host, s = m.setup, latest = h ? h.latest : null;
  const muName = gameNameOf(m);
  const givenHost = (latest && latest.host && latest.host.name) || (s && s.host.name) || '';
  const contact = (latest && latest.host && latest.host.contact) || (s && s.host.contact) || '';
  const owner = enriched && enriched.owner ? enriched.owner : { kind: 'offline', accountId: null, email: null, displayName: null, authMethods: [], createdAt: null, lastLoginAt: null, disabledAt: null, signInHistory: [], otherServers: [], linkActive: false };
  const plan = enriched && enriched.plan ? enriched.plan : null;
  const ownerText = ownerDisplayText(owner);
  const planText = planDisplayText(plan, h, s);
  const planCls = h && h.licenceProblem ? 'bad' : (plan && (plan.kind === 'paid' || plan.kind === 'free-all-seasons')) ? 'ok' : (plan && plan.kind === 'trial') ? 'warn' : '';
  const seasonsText = seasonNames((latest && latest.game && latest.game.seasons) || (s && s.game && s.game.seasons));
  const version = (latest && latest.version) || (s && s.version) || '';
  const where = placeOf(m), machineIp = where.ip, machinePlace = where.place;
  const p = latest ? latest.players : null, hl = latest ? latest.health : null;
  const limit = playerLimitFor(m, owner, plan);
  const reportedLimit = p && p.limit > 0 ? p.limit : null;
  const problem = h && h.licenceProblem ? (t('licenceProblems')[h.licenceProblem] || h.licenceProblem) : '';
  // What needs a look, already on the closed line.
  const flags = machineFlags(m, owner, plan);
  const noName = t(owner.kind === 'offline' ? 'offlineNoName' : 'noHost');
  const facts = [givenHost ? '👤 ' + givenHost : noName, p ? p.peak + '/' + limit + ' ' + t('playersShort') : t('noReport'), seasonsText, h ? t('lastReportShort') + ' ' + short(h.lastSeen) : ''].filter(Boolean).join(' · ');
  const shell = fold('host-' + m.machine, [
    el('strong', { class:'grp-title host-name', text: hostName(m) }),
    isDefaultName(muName) ? el('span', { class:'badge', text: t('defaultName') }) : null,
    m.test ? el('span', { class:'badge warn', text: t('hostsFilterTest') }) : null,
    testerOf(m.machine) ? el('span', { class:'badge ok', text: t('testerBadge') }) : null,
    (m.host && m.host.developer) || (m.setup && m.setup.developer) ? el('span', { class:'badge ok', text: t('ownBadge') }) : null,
    el('span', { class:'badge ' + planCls, text: planText }),
    el('span', { class:'muted facts', text: facts }),
    flags.length ? el('span', { class:'facts chips' }, ...flags.map(([cls, text]) => el('span', { class:'badge ' + cls, text }))) : null], { class:'host-fold', 'data-machine': m.machine });
  const card = shell.children[1];
  const group = (key, ...kids) => card.append(el('section', { class:'host-group' }, el('strong', { text: t(key) }), el('div', { class:'stats' }, ...kids)));
  group('boxWho', stat('hostsColHost', givenHost || noName), contact ? stat('contact', contact) : null,
    stat('hostsColOwner', ownerText, owner.disabledAt ? 'bad' : owner.kind === 'offline' ? 'muted' : 'ok'),
    machineIp || machinePlace ? stat('countryIp', [machinePlace, machineIp].filter(Boolean).join(' · ')) : null,
    stat('machineId', m.machine));
  group('boxServer', stat('seasonsRun', seasonsText), stat('version', version || '-'), stat('hostsColPlan', planText, planCls), stat('lastSeen', h ? short(h.lastSeen) : t('noReport')));
  if (h) group('boxWeek', stat('players', p.peak + ' / ' + limit, p.peak > limit ? 'bad' : ''),
    stat('accounts', p.accounts + ' / ' + p.characters),
    stat('health', hl.crashes + ' / ' + hl.errors, hl.crashes ? 'warn' : ''),
    stat('files', t('integrity')[hl.integrity] ?? hl.integrity, hl.integrity === 'modified' ? 'bad' : hl.integrity === 'ok' ? 'ok' : ''));
  if (p && p.graceStarted) card.append(el('div', { class:'warn', text: t('grace') + ' ' + when(p.graceStarted) }));
  if (problem) card.append(el('div', { class:'bad', text: problem }));
  card.append(el('div', { class:'row' }, el('button', { type:'button', class:'primary', text: t('giveHere'), on:{ click: () => {
    grantMem.picked = new Set([m.machine]); grantMem.results = null; openMem.grant = true; delete growMem['grant-hosts'];
    goTo('licences');
    const box = view.querySelector('#grant-box');
    if (box) box.scrollIntoView({ block:'start' });
  } } })));
  const info = [];
  if (h) {
    const f = latest.features;
    if (reportedLimit !== null && reportedLimit !== limit) info.push(t('playersAtReport').replace('{n}', String(reportedLimit)));
    info.push(t('os') + ': ' + latest.os + ' · ' + t('uptime') + ' ' + latest.uptimeHours + ' h');
    info.push(t('features') + ': ' + [f.season9 ? 'Season 9' : '', f.classic ? 'Classic 0.97d' : '', f.arena ? 'Arena' : '', 'EXP ' + f.expRate, f.dropRate ? 'drop ' + f.dropRate : ''].filter(Boolean).join(' · ') + ' · ' + f.plugins.length + ' ' + t('plugins') + ' · ' + h.bugsSent + ' ' + t('reportsSent'));
  }
  if (s) {
    const sy = s.system, g = s.game;
    info.push(t('system') + ': ' + sy.os + ' · ' + sy.arch + ' · ' + sy.cpu + ' · ' + sy.cores + ' cores · ' + sy.ramGb + ' GB RAM · ' + (sy.freeDiskGb ?? '?') + ' GB free · ' + sy.dotnet);
    info.push(t('game') + ': ' + [seasonNames(g.seasons), g.servers.length + ' servers', g.publicAddress, g.language].filter(Boolean).join(' · '));
    if (machineIp || machinePlace) info.push(t('place') + ': ' + [machineIp, machinePlace].filter(Boolean).join(', ') + (where.town ? ' (' + t('placeGuess') + ')' : ''));
    info.push(t('firstSetup') + ': ' + when(s.firstAt) + ' · ' + s.times + ' ' + t('sentTimes'));
  } else if (machineIp) {
    info.push(t('place') + ': ' + [machineIp, machinePlace].filter(Boolean).join(', ') + (where.town ? ' (' + t('placeGuess') + ')' : ''));
  }
  info.push(t('machineId') + ': ' + m.machine + (s && s.legacyMachine ? ' · ' + t('oldId') + ' ' + s.legacyMachine : ''));
  card.append(el('details', {}, el('summary', { text: t('details') }), ...info.map((line) => el('div', { class:'muted', text: line }))));
  if (enriched) card.append(agreementBox(enriched.agreement, enriched.agreementOfFormer, !!owner.accountId));
  if (owner && owner.accountId) {
    const fmtM = (x) => x === 'google' ? t('hostsMethodGoogle') : x === 'email' ? t('hostsMethodEmail') : String(x);
    const methodsText = (owner.authMethods || []).map(fmtM).join(', ') || '—';
    const otherEls = (owner.otherServers || []).length
      ? owner.otherServers.map((o) => el('div', { class:'muted', text: (o.serverName || t('noMuName')) + ' (' + o.machine + ')' + (o.version ? (' · v' + o.version) : '') }))
      : [el('div', { class:'muted', text: t('hostsOwnerNoOtherServers') })];
    const histEls = (owner.signInHistory || []).length
      ? owner.signInHistory.map((e) => el('div', { class:'muted', text: when(e.at) + ' · ' + fmtM(e.method) + ((e.ip || e.ipHash) ? (' · ' + t('hostsOwnerIpHash') + ': ' + (e.ip || e.ipHash)) : '') }))
      : [el('div', { class:'muted', text: t('hostsOwnerNoHistory') })];
    const ownerMsg = el('span', { class:'muted', role:'status' });
    const ownerBtns = el('div', { class:'row', style:'margin-top:8px' });
    if (owner.disabledAt) {
      ownerBtns.append(el('button', {
        type:'button',
        class:'primary',
        text: t('hostsEnableAccount'),
        on:{
          click: async () => {
            if (!confirm(t('hostsEnableAsk'))) return;
            try {
              await api('host-account-action', { accountId: owner.accountId, action: 'enable' });
              if (onOwnerChanged) await onOwnerChanged(); else await load();
            } catch (err) { ownerMsg.textContent = String(err.message || err); }
          },
        },
      }));
    } else {
      ownerBtns.append(el('button', {
        type:'button',
        text: t('hostsDisableAccount'),
        on:{
          click: async () => {
            if (!confirm(t('hostsDisableAsk'))) return;
            try {
              await api('host-account-action', { accountId: owner.accountId, action: 'disable' });
              if (onOwnerChanged) await onOwnerChanged(); else await load();
            } catch (err) { ownerMsg.textContent = String(err.message || err); }
          },
        },
      }));
    }
    ownerBtns.append(el('button', {
      type:'button',
      class:'danger',
      text: t('hostsDeleteAccount'),
      on:{
        click: async () => {
          if (!confirm(t('hostsDeleteAsk'))) return;
          try {
            await api('host-account-action', { accountId: owner.accountId, action: 'delete' });
            if (onOwnerChanged) await onOwnerChanged(); else await load();
          } catch (err) { ownerMsg.textContent = String(err.message || err); }
        },
      },
    }));
    ownerBtns.append(ownerMsg);
    card.append(el('details', {},
      el('summary', { text: t('hostsDrawerTitle') }),
      el('div', { class:'muted', text: t('hostsOwnerAccount') + ': ' + (owner.email || owner.accountId) + (owner.displayName ? (' · ' + t('hostsOwnerName') + ': ' + owner.displayName) : '') }),
      el('div', { class:'muted', text: t('hostsOwnerMethods') + ': ' + methodsText }),
      el('div', { class:'muted', text: t('hostsOwnerCreated') + ': ' + when(owner.createdAt) + ' · ' + t('hostsOwnerLastSignIn') + ': ' + when(owner.lastLoginAt) }),
      el('div', { style:'margin-top:6px' }, el('strong', { text: t('hostsOwnerOtherServers') }), ...otherEls),
      el('div', { style:'margin-top:6px' }, el('strong', { text: t('hostsOwnerHistory') }), ...histEls),
      ownerBtns));
  }
  card.append(hostFunctionsOf(m, owner));
  const hf = hostFeatureInfo(m);
  card.append(featureList(m, hf));
  const curOv = (state.featurePolicy && state.featurePolicy.hostOverrides && state.featurePolicy.hostOverrides[m.machine]) || {};
  const legOv = (s && s.legacyMachine && s.legacyMachineVerified === true && state.featurePolicy && state.featurePolicy.hostOverrides && state.featurePolicy.hostOverrides[s.legacyMachine]) || null;
  const ovEnInput = featurePicker(curOv.enable || [], true);
  const ovDisInput = featurePicker(curOv.disable || [], true);
  const ovNoteInput = el('input', { value: curOv.note || '', maxlength: '160' });
  const ovStatus = el('span', { class:'muted', role:'status' });
  const saveOv = async (en, dis, note) => {
    const less = [...new Set([...dis.filter((id) => !(curOv.disable || []).includes(id)), ...(curOv.enable || []).filter((id) => !en.includes(id))])];
    if (less.length && !confirm(t('hostDisableAsk').replace('{name}', () => hostName(m)).replace('{names}', () => featureNames(less)))) return;
    try {
      const r = await api('host-features', { machine: m.machine, enable: en, disable: dis, note });
      state.featurePolicy = r.policy;
      ovStatus.textContent = t('saved');
      await load();
    } catch { ovStatus.textContent = t('invalidPackages'); }
  };
  const ovCount = (curOv.enable ? curOv.enable.length : 0) + (curOv.disable ? curOv.disable.length : 0);
  card.append(el('details', {},
    el('summary', { text: t('hostOverridesTitle') + (ovCount ? ' (' + ovCount + ')' : '') }),
    legOv ? el('div', { class:'muted', style:'margin-bottom:6px', text: t('oldId') + ' ' + s.legacyMachine + ': ' + t('hostEnable') + ' ' + (featureNames(legOv.enable) || '-') + ' · ' + t('hostDisable') + ' ' + (featureNames(legOv.disable) || '-') }) : null,
    el('div', { class:'grid' },
      pickerField('hostEnable', ovEnInput),
      pickerField('hostDisable', ovDisInput),
      el('label', {}, el('span', { class:'muted', text: t('hostNote') }), ovNoteInput)),
    el('div', { class:'row', style:'margin-top:8px' },
      el('button', { type:'button', class:'primary', text: t('hostSave'), on:{ click: () => saveOv(ovEnInput.get(), ovDisInput.get(), ovNoteInput.value) } }),
      el('button', { type:'button', text: t('hostReset'), on:{ click: () => saveOv([], [], '') } }),
      ovStatus)));
  const isTester = !!testerOf(m.machine), testerMsg = el('span', { class:'muted', role:'status' });
  if (isTester || owner.linkActive) card.append(el('div', { class:'row' },
    el('button', { type:'button', text: isTester ? t('testerOff') : t('testerOn'), on:{ click: async () => { try { await api('tester', { machine: m.machine, on: !isTester }); await load(); } catch (err) { testerMsg.textContent = testErrorText(err); } } } }), testerMsg));
  const isOwn = !!((m.host && m.host.developer) || (m.setup && m.setup.developer)), ownMsg = el('span', { class:'muted', role:'status', text: isOwn ? t('ownOnHint') : '' });
  card.append(el('div', { class:'row' },
    el('button', { type:'button', text: isOwn ? t('ownOff') : t('ownOn'), on:{ click: async () => { if (!isOwn && !confirm(t('ownAsk'))) return; try { await api('developer-machine', { machine: m.machine, on: !isOwn }); await load(); } catch (err) { ownMsg.textContent = testErrorText(err); } } } }), ownMsg));
  card.append(el('div', { class:'row' },
    el('button', { type:'button', text: m.test ? t('markReal') : t('markTest'), on:{ click: async () => { await api('mark', { machine: m.machine, test: !m.test }); await load(); } } }),
    el('button', { type:'button', class:'danger', text: t('deleteMachine'), on:{ click: async () => { if (!confirm(t('deleteMachineAsk'))) return; await api('delete-machine', { machine: m.machine }); await load(); } } })));
  return shell;
}
const NO_SWITCHES = { features:{}, players:null, bots:null };
const hostRules = () => (state.featurePolicy && state.featurePolicy.hostRules) || { offline:NO_SWITCHES, linked:NO_SWITCHES, hosts:{} };
const hostFunctions = () => (state.hostFunctions || []).flatMap((g) => g.functions);
/** Whether a kind of host has a function: as switched, else the default. */
const kindHas = (kind, f) => { const set = hostRules()[kind].features[f.key]; return set !== undefined ? set : !f.singleHostOnly && (kind === 'linked' || f.offline); };
const switchCount = (s) => Object.keys(s.features).length + (s.players === null ? 0 : 1) + (s.bots === null ? 0 : 1);
const hfName = (f) => f.name[lang] || f.name.en;
/** An empty field keeps the default (null); undefined: not a number the Hub takes. */
const hfNumber = (input, min) => { if (input.validity && input.validity.badInput) return undefined; if (input.value === '') return null; const n = Number(input.value); return Number.isInteger(n) && n >= min && n <= 100000 ? n : undefined; };
const hfLimitText = (kind, which) => { const n = state.hostLimits && state.hostLimits[kind][which]; return n === null || n === undefined ? t(which === 'players' ? 'hfByLicence' : 'hfNoLimit') : t('hfDefaultN').replace('{n}', String(n)); };
const hfLimitInput = (label, which, value, hint) => el('input', { type:'number', min: which === 'players' ? '1' : '0', max:'100000', step:'1', inputmode:'numeric', 'aria-label':label, placeholder:hint, value: value === null ? '' : String(value) });
/** A table with a heading row for every group; the columns get their names again on a narrow screen. */
function hfTable(title, columns, cells, limits) {
  const row = (name, kids) => el('tr', {}, el('th', { scope:'row', text:name }), ...kids.map((kid, i) => el('td', columns.length > 1 ? { 'data-label':columns[i] } : {}, kid)));
  const parts = (state.hostFunctions || []).map((g) => el('tbody', {}, el('tr', { class:'hf-group' }, el('th', { scope:'rowgroup', colspan:String(columns.length + 1), text: g.name[lang] || g.name.en })), ...g.functions.map((f) => row(hfName(f), cells(f)))));
  return el('div', { class:'hf-wrap' }, el('table', { class:'hf-table', 'aria-label':title },
    el('thead', {}, el('tr', {}, el('th', { scope:'col', text:t('hfFunction') }), ...columns.map((c) => el('th', { scope:'col', text:c })))),
    el('tbody', {}, row(t('hfPlayers'), limits.players), row(t('hfBots'), limits.bots)), ...parts));
}
/** The switches for all hosts: one column for offline hosts, one for hosts with a Google account. */
function hostFunctionsBox() {
  const rules = hostRules(), kinds = ['offline', 'linked'], columns = [t('hfOffline'), t('hfGoogle')];
  const count = switchCount(rules.offline) + switchCount(rules.linked);
  const boxes = { offline:new Map(), linked:new Map() };
  const status = el('span', { class:'muted', role:'status' });
  const cell = (f, kind, i) => {
    if (f.singleHostOnly) return el('span', { class:'muted', text:t('hfOnlyHost') });
    const usual = kind === 'linked' || f.offline;
    // The label names the present state, so nobody has to guess what a press will do.
    const box = el('input', { type:'checkbox', switch:'', role:'switch', 'aria-label': hfName(f) + ', ' + columns[i] });
    box.checked = kindHas(kind, f);
    const word = el('span'), mark = el('span', { class:'badge warn', text:t('hfMark') });
    const show = () => { word.textContent = t(box.checked ? 'hfOn' : 'hfOff'); mark.hidden = box.checked === usual; };
    box.addEventListener('change', show);
    boxes[kind].set(f, box);
    show();
    return el('label', { class:'hf-switch' }, box, word, mark);
  };
  const inputs = { offline:{}, linked:{} };
  const limitCells = (which) => kinds.map((kind, i) => (inputs[kind][which] = hfLimitInput(t(which === 'players' ? 'hfPlayers' : 'hfBots') + ', ' + columns[i], which, rules[kind][which], hfLimitText(kind, which))));
  const send = async (body) => {
    status.textContent = '';
    try { const r = await api('host-rules', body); state.featurePolicy = r.policy; } catch { status.textContent = t('hfFailed'); return; }
    await load();
  };
  const save = async () => {
    const body = {}, lose = [];
    for (const [i, kind] of kinds.entries()) {
      const players = hfNumber(inputs[kind].players, 1), bots = hfNumber(inputs[kind].bots, 0);
      if (players === undefined || bots === undefined) { status.textContent = t('hfBad'); return; }
      body[kind] = { features: Object.fromEntries([...boxes[kind]].map(([f, box]) => [f.key, box.checked])), players, bots };
      for (const [f, box] of boxes[kind]) if (!box.checked && kindHas(kind, f)) lose.push(columns[i] + ': ' + hfName(f));
    }
    if (lose.length && !confirm(t('hfLoseAsk') + '\\n' + lose.join('\\n'))) return;
    await send(body);
  };
  const flipAll = async (enabled) => {
    if (!confirm(t(enabled ? 'hfAllOnAsk' : 'hfAllOffAsk'))) return;
    const body = {};
    for (const kind of kinds) {
      for (const [, box] of boxes[kind]) { box.checked = enabled; box.dispatchEvent(new Event('change')); }
      const players = hfNumber(inputs[kind].players, 1), bots = hfNumber(inputs[kind].bots, 0);
      if (players === undefined || bots === undefined) { status.textContent = t('hfBad'); return; }
      body[kind] = { features: Object.fromEntries([...boxes[kind]].map(([f]) => [f.key, enabled])), players, bots };
    }
    await send(body);
  };
  return part('host-functions', t('hfTitle'), [count ? 'warn' : '', count ? t('hfChanged').replace('{n}', String(count)) : t('hfAllDefault')],
    el('p', { class:'muted', text:t('hfHint') }), el('p', { class:'muted', text:t('hfNotice') }),
    hfTable(t('hfTitle'), columns, (f) => kinds.map((kind, i) => cell(f, kind, i)), { players:limitCells('players'), bots:limitCells('bots') }),
    el('div', { class:'row' }, el('button', { type:'button', class:'primary', text:t('hfSave'), on:{ click:save } }),
      el('button', { type:'button', text:t('hfAllOn'), on:{ click:() => flipAll(true) } }),
      el('button', { type:'button', text:t('hfAllOff'), on:{ click:() => flipAll(false) } }),
      el('button', { type:'button', text:t('hfReset'), on:{ click: async () => { if (confirm(t('hfResetAsk'))) await send({ offline:NO_SWITCHES, linked:NO_SWITCHES }); } } }), status));
}
/** The switches of one host. Drawn when it is opened: a console with many hosts would hold thousands of fields. */
function hostFunctionsOf(m, owner) {
  const set = hostRules().hosts[m.machine] || NO_SWITCHES, kind = owner.linkActive ? 'linked' : 'offline', count = switchCount(set);
  const key = 'functions-' + m.machine;
  const box = el('details', {}, el('summary', { text:t('hfHostTitle') + (count ? ' (' + t('hfChanged').replace('{n}', String(count)) + ')' : '') }));
  let drawn = false;
  const draw = () => {
    if (drawn) return;
    drawn = true;
    const choices = new Map(), inputs = {}, status = el('span', { class:'muted', role:'status' });
    const cell = (f) => {
      const usual = t('hfUsual').replace('{state}', () => t(kindHas(kind, f) ? 'hfOn' : 'hfOff').toLocaleLowerCase(lang));
      const select = el('select', { 'aria-label':hfName(f) }, el('option', { value:'', text:usual }), el('option', { value:'on', text:t('hfOn') }), el('option', { value:'off', text:t('hfOff') }));
      const now = set.features[f.key];
      select.value = now === undefined ? '' : now ? 'on' : 'off';
      choices.set(f, select);
      return [select];
    };
    const limitCell = (which) => { const usual = hostRules()[kind][which]; return [(inputs[which] = hfLimitInput(t(which === 'players' ? 'hfPlayers' : 'hfBots'), which, set[which], usual === null ? hfLimitText(kind, which) : t('hfDefaultN').replace('{n}', String(usual))))]; };
    const send = async (host) => {
      status.textContent = '';
      try { const r = await api('host-rules', { machine:m.machine, host }); state.featurePolicy = r.policy; } catch { status.textContent = t('hfFailed'); return; }
      await load();
    };
    const save = async () => {
      const players = hfNumber(inputs.players, 1), bots = hfNumber(inputs.bots, 0);
      if (players === undefined || bots === undefined) { status.textContent = t('hfBad'); return; }
      const features = {}, lose = [];
      for (const [f, select] of choices) {
        const before = set.features[f.key] ?? kindHas(kind, f);
        if (select.value) features[f.key] = select.value === 'on';
        if (before && !(features[f.key] ?? kindHas(kind, f))) lose.push(hfName(f));
      }
      if (lose.length && !confirm(hostName(m) + '\\n' + t('hfLoseAsk') + '\\n' + lose.join('\\n'))) return;
      await send({ features, players, bots });
    };
    const flipHostAll = async (enabled) => {
      if (!confirm(t(enabled ? 'hfHostAllOnAsk' : 'hfHostAllOffAsk').replace('{name}', () => hostName(m)))) return;
      const players = hfNumber(inputs.players, 1), bots = hfNumber(inputs.bots, 0);
      if (players === undefined || bots === undefined) { status.textContent = t('hfBad'); return; }
      const features = Object.fromEntries([...choices].map(([f, select]) => { select.value = enabled ? 'on' : 'off'; return [f.key, enabled]; }));
      await send({ features, players, bots });
    };
    box.append(el('p', { class:'muted', text:t('hfHostHint').replace('{kind}', () => t(kind === 'linked' ? 'hfGoogle' : 'hfOffline')) }),
      hfTable(t('hfHostTitle'), [t('hfHostColumn')], cell, { players:limitCell('players'), bots:limitCell('bots') }),
      el('div', { class:'row' }, el('button', { type:'button', class:'primary', text:t('hfSave'), on:{ click:save } }),
        el('button', { type:'button', text:t('hfHostAllOn'), on:{ click:() => flipHostAll(true) } }),
        el('button', { type:'button', text:t('hfHostAllOff'), on:{ click:() => flipHostAll(false) } }),
        el('button', { type:'button', text:t('hfHostReset'), on:{ click: async () => { if (confirm(t('hfHostResetAsk').replace('{name}', () => hostName(m)))) await send(NO_SWITCHES); } } }), status));
  };
  if (openMem[key]) { box.open = true; draw(); }
  box.addEventListener('toggle', () => { openMem[key] = box.open; if (box.open) draw(); });
  return box;
}
/** Whether the host of one server accepted the host agreement, and how. */
function agreementBox(a, former, linked) {
  if (!a && former) return el('details', {}, el('summary', { text: t('agreement') + ': ' + t(linked ? 'agreementNewOwner' : 'agreementNoOwner') }), el('div', { class:'muted', text: t('agreementFormer') }));
  if (!a) return el('details', {}, el('summary', { text: t('agreement') + ': ' + t('agreementNone') }), el('div', { class:'muted', text: t('agreementNoneHint') }));
  return el('details', {},
    el('summary', { text: t('agreement') + ': ' + t('agreementAccepted').replace('{date}', when(a.acceptedAt)) }),
    el('div', { class:'muted', text: [t('agreementVersion') + ' ' + a.version, t('agreementLangs')[a.language] || a.language, t('agreementVias')[a.via] || a.via].join(', ') }),
    el('div', { class:'muted', text: t(a.opened === true ? 'agreementOpened' : a.opened === false ? 'agreementNotOpened' : 'agreementOpenUnknown') }),
    el('div', { class:'muted', text: t('agreementReceived') + ' ' + when(a.receivedAt) }),
    a.known ? null : el('div', { class:'warn', text: t('agreementUnknown') }));
}
/** Every feature of one server by name, with what it does and whether it is on. */
function featureList(m, hf) {
  const catalog = (state.featureCatalog || []).map((f) => f.id);
  const ids = [...new Set([...catalog, ...hf.licensedFeatures, ...hf.enabledFeatures, ...hf.disabledFeatures])];
  const free = !(state.featurePolicy && state.featurePolicy.enforceFeatureGates);
  const row = (id) => {
    const f = (state.featureCatalog || []).find((x) => x.id === id);
    const blocked = hf.disabledFeatures.includes(id), on = hf.enabledFeatures.includes(id);
    return el('li', { class:'feature' }, el('div', { class:'row' }, el('strong', { text: featureName(id) }),
      el('span', { class:'badge ' + (blocked ? 'bad' : on ? 'ok' : ''), text: t(blocked ? 'featureBlocked' : on ? 'featureOn' : 'featureOff') }),
      hf.licensedFeatures.includes(id) ? el('span', { class:'badge', text: t('featureLicensed') }) : null),
      f && f.summary ? el('div', { class:'muted', text: f.summary[lang] || f.summary.en }) : null);
  };
  const box = el('details', {}, el('summary', { text: t('featureBox').replace('{n}', String(ids.filter((id) => hf.enabledFeatures.includes(id)).length)).replace('{t}', String(ids.length)) }),
    free ? el('p', { class:'muted', text: t('featureFree') }) : null, el('ul', { class:'features' }, ...ids.map(row)));
  const key = 'features-' + m.machine;
  if (openMem[key]) box.open = true;
  box.addEventListener('toggle', () => { openMem[key] = box.open; });
  return box;
}
const testErrorText = (err) => t({ held:'testErrHeld', 'not-uploaded':'testErrFiles', 'not-waiting':'testErrGone', 'not-linked':'testErrLink', storage:'testErrBusy', busy:'testErrBusy', superseded:'testErrGone' }[err && err.message] || '') || String((err && err.message) || err);
const testerOf = (machine) => ((state.testRelease && state.testRelease.testers) || []).find((x) => x.machine === machine) || null;
// The job after "Release to everyone" is started by hand: says that this step is left until the update check names the version.
function releaseStepLine() {
  const box = el('div', { 'data-card':'release-step', role:'status' });
  const draw = async (force) => {
    let step;
    try {
      if (force) delete tabCache['release-step'];
      step = await cachedApi('release-step', 'release-step');
    } catch { box.replaceChildren(); return; }
    if (step.state === 'none') { box.replaceChildren(); return; }
    const text = t({ done:'stepDone', left:'stepLeft', newer:'stepNewer' }[step.state] || 'stepUnknown').replace('{v}', step.released).replaceAll('{o}', step.offered ? 'HNMO ' + step.offered : t('stepNothing'));
    const line = el('p', { class: step.state === 'done' ? 'muted' : 'warn', text });
    box.replaceChildren(line);
    if (step.state !== 'done') box.append(el('button', { type:'button', text: t('stepAgain'), on:{ click: () => draw(true) } }));
  };
  void draw(false);
  return box;
}
// Testers for a new release (i366): what waits, who tests it, "Release to everyone" and "Withdraw".
function testReleaseCard() {
  const view = state.testRelease || { release: null, testers: [], active: 0, onTest: 0, log: [] };
  const r = view.release, waiting = !!(r && r.waiting);
  const card = el('div', { class:'card', 'data-card':'test-release' }, el('h2', { text: t('testTitle') }), el('p', { class:'muted', text: t('testHint') }));
  card.append(releaseStepLine());
  if (!waiting) card.append(el('p', { text: t('testNone') }));
  else {
    const msg = el('span', { class:'muted', role:'status' });
    const press = (action, ask) => async () => {
      if (!confirm(t(ask).replace('{v}', r.tag))) return;
      try { await api('test-release', { action, tag: r.tag }); await load(); } catch (err) { msg.textContent = testErrorText(err); }
    };
    card.append(
      el('p', { class:'ok' }, el('strong', { text: t('testWaits') + ' HNMO ' + r.tag }), el('span', { text: ' · ' + t('testStored') + ' ' + when(r.stored) + (r.hasMacos ? '' : ' · ' + t('testNoMac')) })),
      el('p', { text: view.active ? t('testOnTest').replace('{n}', String(view.onTest)).replace('{total}', String(view.active)) : t('testNoTesters') }),
      el('div', { class:'row' },
        el('button', { type:'button', class:'primary', text: t('testRelease'), on:{ click: press('release', 'testReleaseAsk') } }),
        el('button', { type:'button', class:'danger', text: t('testWithdraw'), on:{ click: press('withdraw', 'testWithdrawAsk') } }),
        msg));
  }
  const nameOf = (machine) => { const m = machineOf(machine); return m ? hostName(m) : t('otherId') + ' ' + machine; };
  // Who is who: the same lines as everywhere else, five at a time.
  if (view.testers.length) {
    withOwners(render);
    const row = (x) => el('div', { class:'item' }, el('strong', { text: nameOf(x.machine) }), ...whoLines(x.machine),
      el('div', { class: x.linked ? 'muted' : 'warn', text: x.linked ? (x.version ? 'v' + x.version + ' · ' + when(x.checkedAt) : t('testNotSeen')) : t('testNotLinked') }));
    card.append(el('strong', { text: t('testTesters') + ' (' + view.testers.length + ')' }),
      grow('testers', view.testers, row, (x) => nameOf(x.machine) + ' ' + whoLines(x.machine).map((l) => l.textContent).join(' ') + ' ' + x.machine, 5));
  }
  const actions = { stored:'testLogStored', released:'testReleased', withdrawn:'testWithdrawn', 'tester-on':'testLogOn', 'tester-off':'testLogOff' };
  if (view.log.length) card.append(el('details', {}, el('summary', { text: t('testLog') + ' (' + view.log.length + ')' }),
    grow('test-log', view.log, (x) => el('div', { class:'muted', text: when(x.timestamp) + ' · ' + (x.tag ? 'HNMO ' + x.tag : nameOf(x.machine)) + ' · ' + t(actions[x.action] || x.action) }), null, 5)));
  return card;
}
function unifiedHostsView() {
  const wrap = el('div');
  const summaryLine = el('p', { style:'font-weight:700;margin-bottom:4px' });
  const offNote = el('p', { class:'muted', text: t('hostsReportsOffNote') });
  const chipsRow = el('div', { class:'row', style:'margin:10px 0' });
  const listWrap = el('div');
  const auditBox = el('div', { class:'card' });

  let enriched = state.hostsEnrichment || null;

  // Collapsed by default (owner, 19 Dec): one summary line; open it for a compact table, 5 rows at a time.
  let auditOpen = false;
  let auditShown = 5;
  const accountName = (id) => { for (const x of Object.values((enriched && enriched.byMachine) || {})) if (x.owner && x.owner.accountId === id) return x.owner.email || x.owner.displayName || id; return id; };
  const drawAudit = (entries) => {
    const rows = Array.isArray(entries) ? entries : [];
    const actionText = (a) => a.action === 'disable'
      ? t('hostsAuditDisabled') + (a.accountId ? ' (' + accountName(a.accountId) + ')' : '')
      : a.action === 'enable'
        ? t('hostsAuditEnabled') + (a.accountId ? ' (' + accountName(a.accountId) + ')' : '')
        : a.action === 'delete'
          ? t('hostsAuditDeleted') + (a.accountId ? ' (' + accountName(a.accountId) + ')' : '')
          : t('hostsAuditViewed').replace('{n}', String(a.serversViewed ?? 0));
    const head = el('summary', { style:'cursor:pointer;font-weight:700' }, t('hostsAuditTitle'));
    if (rows.length) head.append(el('span', { class:'muted', style:'font-weight:400;margin-left:8px', text: '(' + t('hostsAuditCount').replace('{n}', String(rows.length)).replace('{t}', when(rows[0].timestamp)) + ')' }));
    const box = el('details', {}, head);
    if (auditOpen) box.open = true;
    box.addEventListener('toggle', () => { auditOpen = box.open; });
    if (!rows.length) box.append(el('p', { class:'muted', text: t('hostsAuditEmpty') }));
    else {
      const th = (text) => el('th', { style:'text-align:left;padding:4px 8px' }, text);
      const table = el('table', { style:'width:100%;border-collapse:collapse;font-size:.9em;margin-top:8px' },
        el('thead', {}, el('tr', {}, th(t('hostsAuditColTime')), th(t('hostsAuditColAction')), th(t('hostsAuditColDevice')))));
      const body = el('tbody');
      for (const a of rows.slice(0, auditShown)) {
        const dev = String(a.deviceId || '');
        body.append(el('tr', { style:'border-top:1px solid var(--line)' },
          el('td', { style:'padding:4px 8px;vertical-align:top;white-space:nowrap' }, when(a.timestamp)),
          el('td', { style:'padding:4px 8px;vertical-align:top' }, actionText(a)),
          el('td', { title: dev, class:'muted', style:'padding:4px 8px;vertical-align:top;font-family:monospace' }, dev.slice(0, 8))));
      }
      table.append(body);
      box.append(el('div', { style:'overflow-x:auto' }, table));
      if (rows.length > auditShown) {
        const more = el('button', { class:'more', type:'button', style:'margin-top:8px' }, t('hostsAuditMore').replace('{n}', String(Math.min(5, rows.length - auditShown))));
        more.addEventListener('click', () => { auditShown += 5; drawAudit(rows); });
        box.append(more);
      }
    }
    auditBox.replaceChildren(box);
  };

  const draw = () => {
    const base = allMachines();
    const byM = (enriched && enriched.byMachine) || {};
    const counts = (enriched && enriched.summary) || {
      total: base.length,
      google: 0,
      email: 0,
      offline: base.length,
      test: base.filter((m) => !!m.test).length,
    };
    summaryLine.textContent = t('hostsSummary')
      .replace('{total}', String(counts.total))
      .replace('{google}', String(counts.google))
      .replace('{email}', String(counts.email))
      .replace('{offline}', String(counts.offline));

    const chipDefs = [
      ['all', 'hostsFilterAll'],
      ['google', 'hostsFilterGoogle'],
      ['email', 'hostsFilterEmail'],
      ['offline', 'hostsFilterOffline'],
      ['test', 'hostsFilterTest'],
    ];
    chipsRow.replaceChildren(...chipDefs.map(([key, labelKey]) => el('button', {
      type:'button',
      'aria-pressed': String(hostFilter === key),
      class: hostFilter === key ? 'primary' : '',
      text: t(labelKey),
      on:{ click: () => { hostFilter = key; draw(); } },
    })));

    const filtered = base.filter((m) => {
      if (hostFilter === 'test') return !!m.test;
      const meta = byM[m.machine];
      const kind = meta && meta.owner ? meta.owner.kind : 'offline';
      if (hostFilter === 'google') return kind === 'google';
      if (hostFilter === 'email') return kind === 'email';
      if (hostFilter === 'offline') return kind === 'offline';
      return true;
    });

    const listKids = [], lastKids = [];
    const realHosts = base.filter((m) => !m.test);
    if (!filtered.length) {
      listKids.push(el('p', { class:'muted', text: hostFilter === 'test' ? t('none2') : t('none') }));
    } else {
      if (hostFilter === 'all' && realHosts.length) {
        lastKids.push(part('hosts-more', t('moreActions'), null, el('button', { type:'button', class:'danger', text: t('allTest'), on:{ click: async () => { if (!confirm(t('allTestAsk'))) return; await api('mark', { machines: realHosts.map((m) => m.machine), test: true }); await load(); } } })));
      }
      listKids.push(el('p', { class:'muted', text: t('swipeHint') }));
      listKids.push(grow('hosts-' + hostFilter, filtered, (m) => {
        const meta = byM[m.machine] || null;
        return swipeable(machineCard(m, meta, refreshHosts), t('askMachine'), () => forget('machine', m.machine));
      }, (m) => JSON.stringify({ m, meta: byM[m.machine] || null })));
    }
    listWrap.replaceChildren(...listKids, ...lastKids);
    drawAudit((enriched && enriched.audit) || []);
  };

  const refreshHosts = async () => {
    try {
      const fresh = await api('hosts');
      if (fresh && fresh.summary) {
        enriched = fresh;
        state.hostsEnrichment = fresh;
        draw();
      }
    } catch {}
  };

  wrap.append(
    el('div', { class:'card' },
      el('div', { class:'host-head' },
        summaryLine,
        el('button', { id:'hosts-keys-link', type:'button', text: t('keysAndSecrets'), on:{ click: () => goTo('keys') } })
      ),
      offNote,
      chipsRow
    ),
    hostFunctionsBox(),
    listWrap,
    part('host-agreements', t('agreementsTitle'), null, el('p', { class:'muted', text: t('agreementsHint') }),
      el('a', { href: BASE + '/api/host-agreements.csv', download:'', style:'justify-self:start;padding:.65rem .8rem;border:1px solid var(--line);border-radius:.4rem;background:var(--surface);color:inherit;text-decoration:none', text: t('agreementsCsv') })),
    auditBox
  );
  draw();
  refreshHosts();
  return wrap;
}
/** A list of features to tick, by name (owner, 24 Dec 2026: never type codes). extra: also a field for codes that are not in the list. */
function featurePicker(chosen, extra) {
  const catalog = state.featureCatalog || [];
  const known = new Set(catalog.map((f) => f.id));
  const others = (chosen || []).filter((id) => !known.has(id));
  const rows = [...catalog, ...(extra ? [] : others.map((id) => ({ id })))].map((f) => {
    const box = el('input', { type:'checkbox' });
    box.checked = (chosen || []).includes(f.id);
    return { id:f.id, box, node: el('label', { class:'pick-row' }, box, el('span', {}, el('strong', { text: (f.name && (f.name[lang] || f.name.en)) || f.id }), f.summary ? el('span', { class:'muted', text: f.summary[lang] || f.summary.en }) : null)) };
  });
  const other = extra ? el('input', { value: others.join(', '), maxlength:'250' }) : null;
  const head = el('summary');
  const get = () => [...rows.filter((x) => x.box.checked).map((x) => x.id), ...(other ? parseCsv(other.value) : [])];
  const draw = () => {
    const ids = get();
    const names = ids.map((id) => { const f = catalog.find((x) => x.id === id); return (f && f.name && (f.name[lang] || f.name.en)) || id; });
    head.textContent = !ids.length ? t('pickNone') : ids.length < 3 ? names.join(', ') : t('pickCount').replace('{n}', String(ids.length));
  };
  for (const x of rows) x.box.addEventListener('change', draw);
  if (other) other.addEventListener('input', draw);
  draw();
  const node = el('details', { class:'picker' }, head, el('div', { class:'pick-list' }, ...rows.map((x) => x.node), other ? el('label', { class:'pick-other' }, el('span', { class:'muted', text: t('pickOther') }), other) : null));
  return { node, get, set: (ids) => { for (const x of rows) x.box.checked = ids.includes(x.id); draw(); } };
}
const pickerField = (key, picker) => el('div', { class:'pick-field' }, el('span', { class:'muted', text: t(key) }), picker.node);
const planText = (l) => l ? t('grantPlayersN').replace('{n}', String(l.maxPlayers)) + ', ' + (l.expires ? t('grantUntil').replace('{d}', l.expires) : t('grantForever')) : t('grantFree');
/** The name of the server with this computer id; the id itself when no server with a name has it. */
/** The machine with this id. Its own id counts first; an old id only when the Hub has proof of it, never when a server just claims it. */
const machineOf = (id) => { const all = allMachines(); return all.find((x) => x.machine === id) || all.find((x) => provenOldId(x) === id) || null; };
const provenOldId = (m) => (m.setup && m.setup.legacyMachine && m.setup.legacyMachineVerified === true ? m.setup.legacyMachine : null);
const serverName = (machine) => {
  const m = machineOf(machine);
  if (m) return hostName(m);
  const id = String(machine || '');
  return id ? (t('seasonsUnknownHost') + ' · …' + id.slice(-4)) : t('grantUnnamed');
};
const namedMachine = (machine) => { const name = serverName(machine); return machine ? name + ' (' + machine + ')' : name; };
/** Name and the end of the id, where two servers with the same name must not be mixed up. */
const serverNameId = (machine) => { const name = serverName(machine), end = '…' + String(machine || '').slice(-4); return name.endsWith(end) ? name : name + ' · ' + end; };
/** The name every new server starts with; a server which still has it is told apart by its host, its town and its id. */
const DEFAULT_GAME_NAME = 'HenryN Mu Online';
const gameNameOf = (m) => (m.host && m.host.latest && m.host.latest.game && m.host.latest.game.name) || (m.setup && m.setup.game && m.setup.game.name) || '';
const isDefaultName = (name) => String(name || '').trim().toLowerCase() === DEFAULT_GAME_NAME.toLowerCase();
/** Who runs the server: the name the host gave, else the Google or e-mail account, else the contact. */
const hostOf = (m) => {
  const latest = (m.host && m.host.latest && m.host.latest.host) || {}, first = (m.setup && m.setup.host) || {};
  const more = state && state.hostsEnrichment && state.hostsEnrichment.byMachine && state.hostsEnrichment.byMachine[m.machine];
  const owner = (more && more.owner) || {};
  return latest.name || first.name || owner.displayName || owner.email || latest.contact || first.contact || '';
};
/** Where the newest address is: the nearest town and the country, as far as they are known. A guess from the address. */
const placeOf = (m) => {
  const h = m.host || {}, s = m.setup || {}, fromHost = !!(h.lastCountry || h.lastCity);
  return { ip: h.lastIp || s.ip || '', place: [fromHost ? h.lastCity : s.city, countryName(fromHost ? h.lastCountry : s.country)].filter(Boolean).join(', '), town: (fromHost ? h.lastCity : s.city) || '' };
};
/** How many servers have each name. Counted once for each load of the lists. */
let nameCounts = { of: null, counts: new Map() };
const sameName = (name) => {
  if (nameCounts.of !== state) {
    const counts = new Map();
    for (const m of allMachines()) { const key = gameNameOf(m).trim().toLowerCase(); counts.set(key, (counts.get(key) || 0) + 1); }
    nameCounts = { of: state, counts };
  }
  return (nameCounts.counts.get(String(name).trim().toLowerCase()) || 0) > 1;
};
const hostName = (m) => {
  const name = gameNameOf(m), end = '…' + m.machine.slice(-4);
  if (name && !isDefaultName(name) && !sameName(name)) return name;
  const who = [hostOf(m), placeOf(m).town || placeOf(m).place].filter(Boolean).join(', ');
  return (name || t('grantUnnamed')) + (who ? ' (' + who + ')' : '') + ' · ' + end;
};
/** The running licence of a computer: the newest one that is not withdrawn and not over. */
const licenceOf = (machine) => (state.licences || []).find((l) => l.machine === machine && !l.revoked && (!l.expires || l.expires >= state.today)) || null;
const isInForce = (l) => !l.revoked && (!l.expires || l.expires >= state.today);
/** Withdrawn by an older version of the Hub, not by the owner or the shop. */
const isAutoWithdrawn = (l) => Boolean(l.revoked) && String(l.revokedReason || '').toLowerCase().startsWith('seen on ');
const otherLicencesHere = (l) => l.machine && isInForce(l) ? (state.licences || []).filter((x) => x.id !== l.id && x.machine === l.machine && isInForce(x)) : [];
const licenceList = (list) => list.map((x) => x.licensee + ' (' + planText(x) + ')').join('; ');
/** Hosts whose server runs on a new computer and who need the owner's yes (a second time in 90 days, or the switch is on). */
function newComputersBox() {
  const open = (state.computerConfirm && state.computerConfirm.open) || [];
  if (!open.length) return null;
  return el('div', {}, el('h2', { text: t('pcTitle') + ' (' + open.length + ')' }), ...open.map((o) => {
    const licence = (state.licences || []).find((l) => l.id === o.licence) || null;
    const status = el('span', { class:'muted', role:'status' });
    const buttons = [];
    const answer = (decision, ask) => async () => {
      if (!confirm(t(ask).replace('{name}', serverNameId(o.to)))) return;
      for (const b of buttons) b.disabled = true;
      try { await api('confirm-computer', { licence:o.licence, id:o.id, decision }); await load(); }
      catch (error) { for (const b of buttons) b.disabled = false; if (error.message === 'gone') { alert(t('pcGone')); await load(); } else status.textContent = t('pcFailed'); }
    };
    buttons.push(el('button', { type:'button', class:'primary', text:t('pcApprove'), on:{ click:answer('approve', 'pcApproveAsk') } }), el('button', { type:'button', class:'danger', text:t('pcRefuse'), on:{ click:answer('refuse', 'pcRefuseAsk') } }));
    const there = (state.licences || []).filter((l) => l.machine === o.to && l.id !== o.licence && isInForce(l));
    return el('div', { class:'card' }, el('strong', { text:licence ? licence.licensee : t('licence') }),
      el('div', { class:'stats' }, stat('pcOld', serverNameId(o.from)), stat('pcNew', o.from === o.to ? t('pcSame') : serverNameId(o.to) + (o.returning ? ' (' + t('pcBack') + ')' : '')), stat('boxPlan', planText(licence)), stat('contact', o.accountEmail || '–'), stat('pcAsked', when(o.at)), stat('pcLast', o.lastSelfAt ? when(o.lastSelfAt) : t('pcNever'))),
      there.length ? el('div', { class:'warn', text:t('pcOther').replace('{list}', () => licenceList(there)) }) : null,
      el('div', { class:'row', style:'margin-top:8px' }, ...buttons, status));
  }));
}
/** The switch for new computers and what happened lately. */
function newComputersSettings() {
  const data = state.computerConfirm || { ownerOnly:false, audit:[] };
  const box = el('input', { type:'checkbox' });
  box.checked = data.ownerOnly;
  const status = el('span', { class:'muted', role:'status' });
  box.addEventListener('change', async () => {
    box.disabled = true;
    try { await api('confirm-computer-switch', { ownerOnly:box.checked }); await load(); }
    catch { box.checked = !box.checked; box.disabled = false; status.textContent = t('pcFailed'); }
  });
  const line = (a) => {
    const licence = (state.licences || []).find((l) => l.id === a.licenceId);
    const what = a.action === 'switch' ? t(a.ownerOnly ? 'pcLogSwitchOn' : 'pcLogSwitchOff') : t('pcLog')[a.action];
    return el('div', { class:'muted', text:[when(a.at), what, a.licenceId ? (licence ? licence.licensee : a.licenceId) : '', a.to ? (a.from === a.to ? t('pcSame') : serverNameId(a.from) + ' → ' + serverNameId(a.to)) : ''].filter(Boolean).join(' · ') });
  };
  return fold('new-computers', [el('strong', { class:'grp-title', text:t('pcSettings') }), el('span', { class:'muted facts', text:t(data.ownerOnly ? 'pcAlways' : 'pcSelf') })], { class:'item gap' },
    el('p', { class:'muted', text:t('pcHint') }), el('label', { class:'check' }, box, el('span', { text:t('pcSwitch') })), status,
    data.audit.length ? el('section', { class:'host-group' }, el('strong', { text:t('pcHistory') }), grow('new-computers-audit', data.audit, line, null, 5)) : null);
}
const grantMem = { picked: new Set(), hideTest: true, plan: null, values: null, results: null };
/** The Google or e-mail account of a server, once the list of the servers has been read. */
const ownerOf = (machine) => { const more = ((state.hostsEnrichment || {}).byMachine || {})[machine]; return (more && more.owner) || {}; };
/** The e-mail addresses come with the list of the servers: read it once, then draw again. */
const withOwners = (draw) => { if (!state.hostsEnrichment) api('hosts').then((d) => { if (d && d.summary) { state.hostsEnrichment = d; draw(); } }).catch(() => {}); };
/** Who is who, wherever the owner decides about a server (owner, 26 Dec 2026): host, e-mail, place; licence; version, last report, id. */
const whoLines = (id) => {
  const m = machineOf(id), line = (text) => el('span', { class:'muted who', text });
  if (!m) return [line(t('otherId') + ' ' + id)];
  const place = placeOf(m), latest = (m.host && m.host.latest) || m.setup || {};
  return [line('👤 ' + ([...new Set([hostOf(m), ownerOf(m.machine).email])].filter(Boolean).join(' · ') || t('offlineNoName')) + (place.place || place.ip ? ' · 📍 ' + [place.place, place.ip].filter(Boolean).join(' · ') : '')),
    line(t('grantNow') + ': ' + licenceLine(licenceOf(m.machine))),
    line([latest.version, m.host ? t('lastReportShort') + ' ' + short(m.host.lastSeen) : t('noReport'), t('otherId') + ' ' + m.machine].filter(Boolean).join(' · '))];
};
/** A part of the form which is open at first and can be closed. */
const openPart = (key, title, ...kids) => { if (!(key in openMem)) openMem[key] = true; return fold(key, [el('strong', { class:'grp-title', text: title })], { class:'item gap' }, ...kids); };
/** The whole licence in one line. */
const licenceLine = (l) => l ? [planText(l), t('grantFoldersN').replace('{n}', String(l.folders || 1)), l.seasons ? seasonNames(l.seasons) : t('grantAllSeasons'), (l.features || []).length ? t('grantFeaturesN').replace('{n}', String(l.features.length)) : ''].filter(Boolean).join(' · ') : planText(l);
/** What exactly would be less: each thing with the old and the new value (the same rule as grantsLess of the shop). */
const lessLine = (now, grant) => {
  const all = ['s6', 's9', 'arena', 'classic'], out = [];
  if (grant.maxPlayers < now.maxPlayers) out.push(t('grantLessPlayers') + ' ' + now.maxPlayers + ' → ' + grant.maxPlayers);
  if (grant.expires && (!now.expires || grant.expires < now.expires)) out.push(t('grantLessEnds') + ' ' + (now.expires || t('grantNever')) + ' → ' + grant.expires);
  if (grant.folders < (now.folders || 1)) out.push(t('grantLessFolders') + ' ' + (now.folders || 1) + ' → ' + grant.folders);
  const seasons = (now.seasons || all).filter((x) => !grant.seasons.includes(x));
  if (seasons.length) out.push(t('grantLessSeasons') + ' -' + seasonNames(seasons));
  const lost = (now.features || []).filter((x) => !grant.features.includes(x));
  if (lost.length) out.push(t('grantLessFeatures') + ' -' + lost.map(featureName).join(', -'));
  return out.join('; ') || planText(now);
};
/** One licence for one host or for many at once (owner, 24 Dec 2026). */
function grantForm() {
  const plans = state.plans || [];
  const asking = new Set((state.requests || []).filter((r) => r.status === 'open').map((r) => r.machine));
  const hosts = allMachines();
  for (const r of (state.requests || [])) if (r.status === 'open' && !hosts.some((h) => h.machine === r.machine)) hosts.push({ machine:r.machine, host:null, setup:{ game:{ name:r.name } }, test:false, at:r.at });
  hosts.sort((a, b) => asking.has(b.machine) - asking.has(a.machine));
  const findText = (h) => [hostName(h), gameNameOf(h), hostOf(h), ownerOf(h.machine).email, placeOf(h).place, h.machine].filter(Boolean).join(' ');
  const known = new Set(hosts.map((h) => h.machine));
  for (const m of [...grantMem.picked]) if (!known.has(m)) grantMem.picked.delete(m);
  // The chosen ones first, so a server chosen elsewhere is always in sight.
  hosts.sort((a, b) => grantMem.picked.has(b.machine) - grantMem.picked.has(a.machine));
  const nameOf = (machine) => { const h = hosts.find((x) => x.machine === machine); return h ? hostName(h) : serverName(machine); };

  const listBox = el('div');
  const button = el('button', { class:'primary', type:'submit' });
  const status = el('span', { class:'muted', role:'status' });
  const chosen = el('span', { class:'muted facts' });
  const keepNow = el('button', { type:'button', text: t('grantKeepNow'), on:{ click: () => { const l = licenceOf([...grantMem.picked][0]); if (!l) return; planSelect.value = ''; fill({ ...l, seasons: l.seasons || ['s6', 's9', 'arena', 'classic'] }); features.set(l.features || []); keep(); } } });
  const count = () => { const n = grantMem.picked.size; button.disabled = !n; button.textContent = n === 1 ? t('grantButtonOne') : n ? t('grantButton').replace('{n}', String(n)) : t('grantPick'); keepNow.hidden = !(n === 1 && licenceOf([...grantMem.picked][0])); chosen.textContent = n === 1 ? t('grantSummaryOne').replace('{name}', () => nameOf([...grantMem.picked][0])) : n ? t('grantSummaryN').replace('{n}', String(n)) : t('grantSummary'); };
  const shown = () => hosts.filter((h) => !grantMem.hideTest || !h.test || asking.has(h.machine) || grantMem.picked.has(h.machine));
  const drawHosts = () => {
    const rows = shown();
    listBox.replaceChildren(rows.length ? grow('grant-hosts', rows, (h) => {
      const box = el('input', { type:'checkbox' });
      box.checked = grantMem.picked.has(h.machine);
      box.addEventListener('change', () => { if (box.checked) grantMem.picked.add(h.machine); else grantMem.picked.delete(h.machine); count(); });
      return el('label', { class:'pick-row' }, box, el('span', {}, el('strong', { text: hostName(h) }), asking.has(h.machine) ? el('span', { class:'badge warn', text: t('grantAsked') }) : null,
        h.test ? el('span', { class:'badge', text: t('hostsFilterTest') }) : null,
        ...whoLines(h.machine)));
    }, findText, 5, 'grantFind') : el('p', { class:'muted', text: t('none') }));
    count();
  };
  const hide = el('input', { type:'checkbox' });
  hide.checked = grantMem.hideTest;
  hide.addEventListener('change', () => { grantMem.hideTest = hide.checked; drawHosts(); });
  const all = el('button', { type:'button', text: t('grantAllShown'), on:{ click: () => {
    const q = ((growMem['grant-hosts'] || {}).q || '').trim().toLowerCase();
    // Only what is on the screen: a server further down the list is never chosen unseen.
    for (const h of shown().filter((x) => !q || findText(x).toLowerCase().includes(q)).slice(0, (growMem['grant-hosts'] || {}).n || 5)) grantMem.picked.add(h.machine);
    drawHosts();
  } } });
  const none = el('button', { type:'button', text: t('grantNoneShown'), on:{ click: () => { grantMem.picked.clear(); drawHosts(); } } });

  const planSelect = el('select', {}, ...plans.map((p) => el('option', { value:p.id, text: (p.name[lang] || p.name.en) + ' (' + t('grantPlayersN').replace('{n}', String(p.maxPlayers)) + ')' })), el('option', { value:'', text: t('grantCustom') }));
  const players = el('input', { type:'number', min:'1', max:'100000', step:'1', required:'' });
  const expires = el('input', { type:'date', min: state.today });
  const folders = el('input', { type:'number', min:'1', max:'50', step:'1', required:'' });
  const seasonBoxes = [['s6', 'Season 6.3'], ['s9', 'Season 9'], ['arena', 'Arena'], ['classic', 'Classic 0.97d']].map(([id, name]) => {
    const box = el('input', { type:'checkbox' });
    return { id, box, node: el('label', { class:'check' }, box, el('span', { text:name })) };
  });
  const old = grantMem.values;
  const features = featurePicker(old ? old.features : []);
  const read = () => ({ package: planSelect.value || null, maxPlayers: Number(players.value), expires: expires.value || null, folders: Number(folders.value), seasons: seasonBoxes.filter((x) => x.box.checked).map((x) => x.id), features: features.get() });
  const keep = () => { grantMem.values = read(); };
  const fill = (v) => { players.value = String(v.maxPlayers); expires.value = v.expires || ''; folders.value = String(v.folders || 1); for (const x of seasonBoxes) x.box.checked = v.seasons.includes(x.id); };
  const endOf = (p) => { if (!p.durationDays) return null; const d = new Date(state.today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + p.durationDays); return d.toISOString().slice(0, 10); };
  const usePlan = () => { const p = plans.find((x) => x.id === planSelect.value); if (p) fill({ maxPlayers:p.maxPlayers, expires:endOf(p), folders:1, seasons:p.seasons }); keep(); };
  if (old) { planSelect.value = old.package || ''; fill(old); }
  else { const first = plans.find((p) => p.kind === 'plan') || plans[0]; planSelect.value = first ? first.id : ''; fill({ maxPlayers:50, expires:null, folders:1, seasons:['s6', 's9', 'arena', 'classic'] }); usePlan(); }
  planSelect.addEventListener('change', usePlan);

  const resultBox = el('div', { 'aria-live':'polite' });
  const drawResults = () => resultBox.replaceChildren(...(grantMem.results || []).map((r) => el('div', { class:'pick-result' },
    el('span', { class:'badge ' + (r.state !== 'given' ? 'bad' : r.waiting ? 'warn' : 'ok'), text: t(r.state !== 'given' ? 'grantBad' : r.waiting ? 'grantWaiting' : 'grantGiven') }), el('span', { text: nameOf(r.machine) + (r.error === 'licence-changed' ? ': ' + t('grantChanged') : r.error ? ' (' + r.error + ')' : '') }))));
  const f = el('form', { class:'grant' }, el('p', { class:'muted', text: t('grantHint') }),
    part('grant-part-hosts', t('grantHosts'), null, el('div', { class:'row' }, all, none, el('label', { class:'check' }, hide, el('span', { text: t('grantRealOnly') }))), listBox),
    part('grant-part-plan', t('grantPackage'), null, el('div', { class:'row' }, keepNow),
    el('div', { class:'grid' }, el('label', {}, el('span', { class:'muted', text: t('grantPackage').replace(/^2. /, '') }), planSelect), el('label', {}, el('span', { class:'muted', text: t('maxPlayers') }), players), el('label', {}, el('span', { class:'muted', text: t('expires') }), expires), el('label', {}, el('span', { class:'muted', text: t('grantFolders') }), folders)),
    el('div', { class:'pick-field' }, el('span', { class:'muted', text: t('grantSeasons') }), el('div', { class:'row' }, ...seasonBoxes.map((x) => x.node))),
    pickerField('issueFeatures', features),
    state.featurePolicy && !state.featurePolicy.enforceFeatureGates ? el('p', { class:'muted', text: t('pickOff') }) : null),
    el('div', { class:'row' }, button, status), resultBox);
  f.addEventListener('change', keep);
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const grant = read();
    const machines = [...grantMem.picked];
    if (!machines.length) return;
    if (!Number.isInteger(grant.maxPlayers) || grant.maxPlayers < 1 || !Number.isInteger(grant.folders) || grant.folders < 1 || !grant.seasons.length || (grant.expires && grant.expires < state.today)) { status.textContent = t('grantCheck'); return; }
    button.disabled = true;
    try {
      const look = await api('grant-licences', { machines, grant, preview:true });
      const less = look.results.filter((r) => r.less);
      const ask = (machines.length === 1 ? t('grantAskOne').replace('{name}', () => nameOf(machines[0]) + ' (' + machines[0] + ')') : t('grantAsk').replace('{n}', String(machines.length))) + (less.length ? '\\n\\n' + t('grantLess') + '\\n' + less.map((r) => nameOf(r.machine) + ': ' + lessLine(r.now, grant)).join('\\n') : '')
        + '\\n\\n' + t('grantAccounts') + '\\n' + look.results.slice(0, 15).map((r) => nameOf(r.machine) + ': ' + (r.account ? r.account.email || r.account.id : t(r.otherAccount ? 'grantOtherAccount' : 'grantNoAccount'))).join('\\n') + (look.results.length > 15 ? '\\n+' + (look.results.length - 15) : '');
      if (!confirm(ask)) { count(); return; }
      // Ten hosts at a time, with what was shown for each: a host that bought something meanwhile stays as it is.
      const batch = crypto.randomUUID();
      const seen = Object.fromEntries(look.results.map((r) => [r.machine, r.now ? r.now.id + ':' + r.now.revision : '']));
      const accounts = Object.fromEntries(look.results.map((r) => [r.machine, r.account ? r.account.id : '']));
      grantMem.results = [];
      for (let i = 0; i < machines.length; i += 10) {
        status.textContent = i + ' / ' + machines.length;
        const part = machines.slice(i, i + 10);
        const done = await api('grant-licences', { machines: part, grant, batch, seen: Object.fromEntries(part.map((m) => [m, seen[m] || ''])), accounts: Object.fromEntries(part.map((m) => [m, accounts[m] || ''])) });
        grantMem.results.push(...done.results);
        for (const x of done.results) if (x.state === 'given') grantMem.picked.delete(x.machine);
      }
      await load();
    } catch (err) { status.textContent = String(err.message || err); drawResults(); count(); }
  });
  drawHosts();
  drawResults();
  withOwners(drawHosts);
  if (grantMem.results) openMem.grant = true;
  return fold('grant', [el('strong', { class:'grp-title', text: t('grantTitle') }), chosen], { class:'item gap', id:'grant-box' }, f);
}
function issueForm(start) {
  const f = el('form', { class:'grid' });
  const field = (key, input) => el('label', {}, el('span', { class:'muted', text: t(key) }), input);
  const licensee = el('input', { value: start.licensee || '', required:'' });
  const players = el('input', { type:'number', min:'1', value: String(start.maxPlayers || 30) });
  const expires = el('input', { type:'date' });
  const listId = 'servers-' + (start.request || 'new');
  const machine = el('input', { value: start.machine || '', placeholder: t('seasonsPickSearch'), list: listId, required:'', pattern:'[0-9a-fA-F]{16}', minlength:'16', maxlength:'16' });
  const servers = el('datalist', { id: listId }, ...allMachines().map((m) => el('option', { value: m.machine, label: hostName(m), text: hostName(m) })));
  const features = featurePicker(Array.isArray(start.features) ? start.features : []);
  const result = el('span', { class:'muted', role:'status' });
  f.append(field('name', licensee), field('maxPlayers', players), field('expires', expires), field('machine', machine), servers, pickerField('issueFeatures', features), el('div', { class:'row' }, el('button', { class:'primary', type:'submit', text: t('issue') }), result));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const feats = features.get();
      await api('issue', {
        request: start.request,
        licensee: licensee.value,
        maxPlayers: Number(players.value),
        expires: expires.value || null,
        machine: machine.value.trim().toLowerCase() || null,
        ...(feats.length ? { features: feats } : {}),
      });
      result.textContent = t('saved');
      await load();
    } catch (err) { result.textContent = String(err.message || err); }
  });
  return f;
}
document.getElementById('lang').addEventListener('click', () => { lang = lang === 'vi' ? 'en' : 'vi'; try { localStorage.setItem('hnmo-console-lang', lang); } catch {} if (state) render(); else labels(); });
document.getElementById('footer-keys-link').addEventListener('click', () => { if (state) goTo('keys'); });
document.getElementById('logout').addEventListener('click', doLogout);
document.getElementById('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = document.getElementById('login-error'); error.textContent = '';
  const codeRow = document.getElementById('code-row');
  try {
    const answer = await api('login', { password: document.getElementById('password').value, code: codeRow.hidden ? undefined : document.getElementById('code').value });
    if (answer.needCode) {
      codeRow.hidden = false;
      document.getElementById('code').required = true;
      document.getElementById('code').focus();
      return;
    }
    codeRow.hidden = true;
    document.getElementById('code').required = false;
    document.getElementById('password').value = ''; document.getElementById('code').value = '';
    await load();
  } catch (err) { error.textContent = String(err.message) === 'wait' ? t('wait') : t('wrong'); }
});
let setupPassword = '';
document.getElementById('setup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = document.getElementById('setup-error'); error.textContent = '';
  const password = document.getElementById('setup-password').value, again = document.getElementById('setup-again').value;
  if (password.length < 12 || password !== again) { error.textContent = t('differ'); return; }
  try {
    const answer = await api('setup', { hubKey: document.getElementById('setup-key').value, password });
    setupPassword = password;
    document.getElementById('setup').hidden = true;
    document.getElementById('setup-secret').textContent = answer.totpSecret;
    document.getElementById('setup-link').href = answer.otpauth;
    document.getElementById('setup-done').hidden = false;
    labels();
  } catch (err) { error.textContent = String(err.message) === 'wait' ? t('wait') : t('wrong'); }
});
document.getElementById('setup-done').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = document.getElementById('setup-done-error'); error.textContent = '';
  try {
    await api('login', { password: setupPassword, code: document.getElementById('setup-code').value });
    setupPassword = '';
    document.getElementById('setup-done').hidden = true;
    await load();
  } catch { error.textContent = t('wrong'); }
});
labels();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(BASE + '/sw.js', { scope: BASE + '/' }).catch(() => {});
}
function applyHash() {
  const h = location.hash || '';
  if (h === '#stats') { if (state) goTo('stats'); else tab = 'stats'; return; }
  if (h === '#seasons') { if (state) goTo('seasons'); else tab = 'seasons'; return; }
  if (h === '#keys') { if (state) goTo('keys'); else tab = 'keys'; return; }
  if (h.startsWith('#host=') && state) openServer(decodeURIComponent(h.slice(6)));
}
/** Goes to one server in the tab of the servers and opens its box. */
function openServer(target) {
  const isTest = machines(true).some((m) => m.machine === target);
  hostFilter = isTest ? 'test' : 'all';
  const key = 'hosts-' + hostFilter, at = (isTest ? machines(true) : allMachines()).findIndex((m) => m.machine === target);
  growMem[key] = { q:'', n:Math.max(growMem[key]?.n ?? 20, at + 1) };
  openMem['host-' + target] = true;
  goTo('hosts');
  const card = view.querySelector('[data-machine="' + CSS.escape(target) + '"]');
  if (card) card.scrollIntoView({ block:'center' });
}
window.addEventListener('hashchange', applyHash);
function startConsole(configured) {
  if (!configured) { showSetup(); return; }
  load().then(applyHash).catch(() => showLogin());
  // New requests, reports and servers show up when the tab is opened again after a while (a refresh asks the hub for
  // everything, so there is no timer), or when the Refresh button is pressed; never while a form has unsaved typing.
  document.getElementById('view').addEventListener('input', (e) => { if (e.target.type !== 'search') editing = true; });
  const refresh = () => { if (document.visibilityState === 'visible' && !document.getElementById('app').hidden && !editing && Date.now() - lastLoad > 10 * 60000) load(true).catch(() => {}); };
  document.addEventListener('visibilitychange', refresh);
  document.getElementById('reload').addEventListener('click', () => { editing = false; load().catch(() => {}); });
}
if (CONFIGURED !== null) startConsole(CONFIGURED);
else fetch(BASE + '/api/status', { credentials: 'same-origin' }).then((r) => r.json()).then((s) => startConsole(Boolean(s.configured))).catch(() => showLogin());
</script>
</body></html>`;
}
