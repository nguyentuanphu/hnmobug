// SSR HTML templates for /account, /account/claim, /auth/client, and /auth/mobile-return (tracker i122).
// Zero third-party wording, zero GitHub links, zero secret env names; enforces Server plan / Gói server wording.

const headerHtml = (activeAccount = true) => `
  <a class="skip" href="#main" data-vi="Đến nội dung chính">Skip to content</a>
  <header class="site-header">
    <div class="shell header-inner">
      <a class="wordmark" href="/" aria-label="HNMO home" data-vi-label="Trang chủ HNMO"><span aria-hidden="true">H</span> HNMO</a>
      <nav class="main-nav" aria-label="Main menu" data-vi-label="Menu chính">
        <a href="/game/" data-vi="Game">Game</a>
        <a href="/panel/" data-vi="Bảng quản trị">Admin panel</a>
        <a href="/downloads/" data-vi="Tải về">Download</a>
        <a href="/setup.html" data-vi="Hướng dẫn">Guides</a>
        <a href="/support/" data-vi="Hỗ trợ">Support</a>
      </nav>
      <div class="header-actions">
        <button type="button" data-language lang="vi" hidden>Tiếng Việt</button>
        <a href="/account" class="sign-in"${activeAccount ? ' aria-current="page"' : ''} data-vi="Tài khoản">My account</a>
      </div>
    </div>
  </header>`;

const footerHtml = () => `
  <footer class="site-footer">
    <div class="shell footer-inner">
      <div>
        <a class="wordmark" href="/">HNMO</a>
        <p class="footer-note" data-vi="hnmo.au là nơi chủ server tải HNMO. Người chơi: hãy hỏi chủ server địa chỉ để vào game.">hnmo.au is where hosts download HNMO. Players: ask your host for the game address.</p>
      </div>
      <nav class="footer-nav" aria-label="Site links" data-vi-label="Liên kết">
        <a href="/game/" data-vi="Game">Game</a>
        <a href="/panel/" data-vi="Bảng quản trị">Admin panel</a>
        <a href="/downloads/" data-vi="Tải về">Download</a>
        <a href="/setup.html" data-vi="Hướng dẫn">Guides</a>
        <a href="/directory/" data-vi="Danh sách server">Servers</a>
        <a href="/support/" data-vi="Hỗ trợ">Support</a>
        <a href="/privacy/" data-vi="Quyền riêng tư">Privacy</a>
        <a href="/terms/" data-vi="Điều khoản">Terms</a>
        <a href="/login" data-vi="Bảng điều khiển">Console</a>
      </nav>
    </div>
  </footer>`;

const privacyNoticeHtml = () => `
  <section class="player-note" id="auth-privacy-notice" style="margin-top:1.5rem">
    <details>
      <summary style="cursor:pointer"><strong data-vi="HNMO lưu những gì khi bạn đăng nhập">What HNMO collects when you sign in</strong></summary>
      <p style="margin:.5rem 0" data-vi="Khi bạn đăng nhập bằng Google, HNMO lưu email của bạn ở dạng mã hóa. HNMO không lưu mật khẩu Google và không thu thập tài khoản người chơi.">When you sign in with Google, HNMO stores your encrypted email. HNMO never stores Google passwords or player accounts.</p>
      <p style="margin:.5rem 0 0"><span data-vi="Xem chi tiết tại ">Details: </span><a href="/privacy/" data-vi="Quyền riêng tư">Privacy Policy</a><span data-vi=" và "> &amp; </span><a href="/terms/" data-vi="Điều khoản">Terms</a>.</p>
    </details>
  </section>`;

/**
 * Whether the site offers the 6-digit code by e-mail. It needs a mail account with a verified sender, so the owner
 * switches it on (EMAIL_SIGN_IN=on) after a test mail has arrived; until then only Google is shown.
 */
export const emailSignInEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  (env.EMAIL_SIGN_IN || '').trim() === 'on' && (env.EMAIL_API_KEY || '').trim() !== '';

const turnstileHtml = (siteKey: string): string =>
  siteKey ? `<div id="turnstile-widget" class="cf-turnstile" data-sitekey="${escapeAttr(siteKey)}" data-action="hub_auth"></div>` : '';

const authCardHtml = (opts: { turnstileSiteKey: string; clientPollId?: string; clientState?: string; googleEnabled: boolean }) => `
  <div class="card" style="background:var(--panel);border:1px solid var(--line);border-radius:.65rem;padding:1.5rem;max-width:30rem" id="auth-card">
    <button type="button" id="google-btn" class="button primary" style="width:100%;cursor:pointer"${opts.googleEnabled ? '' : ' disabled'} data-vi="Tiếp tục với Google">Continue with Google</button>
    <details id="google-cookie-help" style="margin:.6rem 0 0;font-size:.82rem;color:var(--muted)">
      <summary style="cursor:pointer" data-vi="Gặp lỗi &quot;Cookie bị vô hiệu hóa&quot;?">Seeing &quot;Cookies are disabled&quot;?</summary>
      <p style="margin:.4rem 0 0;line-height:1.45" data-vi="Hãy mở bằng cửa sổ Chrome hoặc Edge thông thường (không dùng Ẩn danh/InPrivate), bật cho phép cookie cho accounts.google.com và hnmo.au, rồi bấm lại &quot;Tiếp tục với Google&quot;.">Open in a regular Chrome or Edge window (not Incognito/InPrivate), allow cookies for <code>accounts.google.com</code> and <code>hnmo.au</code>, then click &quot;Continue with Google&quot; again to retry.</p>
    </details>
    <p style="text-align:center;color:var(--muted);margin:.55rem 0 0;font-size:.82rem"><a href="/privacy/" data-vi="Chính sách quyền riêng tư">Privacy Policy</a></p>
    ${emailSignInEnabled() ? `<p style="text-align:center;color:var(--muted);margin:1rem 0;font-size:.9rem" data-vi="hoặc dùng email của bạn">or use your email</p>
    <form id="email-request-form" style="display:grid;gap:.75rem">
      <label style="display:grid;gap:.35rem">
        <span data-vi="Địa chỉ email">Email address</span>
        <input id="auth-email" type="email" autocomplete="email" required maxlength="254" placeholder="host@example.com" style="min-height:2.75rem;padding:.55rem .75rem;border:1px solid var(--line);border-radius:.35rem;background:var(--background);color:var(--text);font:inherit">
      </label>
      ${turnstileHtml(opts.turnstileSiteKey)}
      <button type="submit" id="send-code-btn" class="button secondary" style="width:100%;cursor:pointer" data-vi="Gửi mã 6 chữ số">Send 6-digit code</button>
    </form>
    <form id="email-verify-form" hidden style="display:grid;gap:.75rem;margin-top:1rem">
      <p id="verify-target" style="color:var(--muted);margin:0"></p>
      <label style="display:grid;gap:.35rem">
        <span data-vi="Mã 6 chữ số">6-digit code</span>
        <input id="auth-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required placeholder="000000" style="min-height:2.75rem;padding:.55rem .75rem;border:1px solid var(--line);border-radius:.35rem;background:var(--background);color:var(--text);font:inherit;letter-spacing:.2em">
      </label>
      <div class="actions">
        <button type="submit" id="verify-code-btn" class="button primary" style="cursor:pointer" data-vi="Xác nhận và tiếp tục">Verify and continue</button>
        <button type="button" id="resend-code-btn" class="button secondary" style="cursor:pointer" data-vi="Gửi lại mã">Resend code</button>
      </div>
    </form>` : `<div style="margin-top:1rem">${turnstileHtml(opts.turnstileSiteKey)}</div>`}
    <p id="auth-status" role="status" style="margin:.85rem 0 0;color:var(--gold)"></p>
  </div>`;

export interface InitialPortalAccount {
  signedIn: boolean;
  account: { id: string; maskedEmail: string; authMethods: string[] } | null;
}

const authClientScript = (opts: { mode: 'portal' | 'client'; pollId?: string; clientState?: string; challenge?: string; nextPath?: string; initialAccount?: InitialPortalAccount }) => `
<script>
(() => {
  const MODE = ${JSON.stringify(opts.mode)};
  const CLIENT_META = ${JSON.stringify({ pollId: opts.pollId || '', state: opts.clientState || '', challenge: opts.challenge || '' })};
  const NEXT_PATH = ${JSON.stringify(opts.nextPath || '')};
  const INITIAL_ACCOUNT = ${opts.initialAccount ? JSON.stringify(opts.initialAccount).replace(/</g, '\\u003c') : 'null'};
  const S = {
    en: {
      needTurnstile: 'Complete the security check first.',
      sent: 'Code sent to ',
      countdown: ' (valid 10:00)',
      resendWait: 'Resend code in ',
      resendReady: 'Resend code',
      badCode: 'Enter a valid 6-digit code.',
      errPrefix: 'Sign-in error: ',
      signedOut: 'Signed out.',
      errors: {
        'email-unavailable': 'The code could not be sent. Please use “Continue with Google”.',
        limit: 'Too many tries. Please wait a while and try again.',
        cooldown: 'A code was just sent. Please wait a minute before the next one.',
        'bot-check-failed': 'Please complete the security check and try again.',
        'invalid-email': 'This email address does not look right.',
        network: 'No connection. Please check your network and try again.',
      },
    },
    vi: {
      needTurnstile: 'Vui lòng hoàn tất bước kiểm tra bảo mật trước.',
      sent: 'Đã gửi mã tới ',
      countdown: ' (hiệu lực 10:00)',
      resendWait: 'Gửi lại sau ',
      resendReady: 'Gửi lại mã',
      badCode: 'Nhập đúng 6 chữ số.',
      errPrefix: 'Lỗi đăng nhập: ',
      signedOut: 'Đã đăng xuất.',
      errors: {
        'email-unavailable': 'Chưa gửi được mã. Vui lòng bấm “Tiếp tục với Google”.',
        limit: 'Bạn thử quá nhiều lần. Vui lòng chờ một lúc rồi thử lại.',
        cooldown: 'Mã vừa được gửi. Vui lòng chờ một phút rồi xin mã mới.',
        'bot-check-failed': 'Vui lòng hoàn tất bước kiểm tra bảo mật rồi thử lại.',
        'invalid-email': 'Địa chỉ email chưa đúng.',
        network: 'Mất kết nối. Vui lòng kiểm tra mạng rồi thử lại.',
      },
    },
  };
  const lang = () => (document.documentElement.lang === 'vi' ? 'vi' : 'en');
  const errorText = (code) => S[lang()].errors[code] || S[lang()].errPrefix + code;
  const statusEl = document.getElementById('auth-status');
  const setStatus = (msg, isError) => {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.style.color = isError ? 'var(--bad)' : 'var(--gold)';
  };
  const turnstileToken = () => {
    const inp = document.querySelector('input[name="cf-turnstile-response"]');
    return inp ? inp.value : '';
  };
  // A Turnstile token is single-use on the server: get a fresh one after every request.
  const resetTurnstile = () => {
    try { if (window.turnstile) window.turnstile.reset('#turnstile-widget'); } catch {}
  };

  let challengeId = '';
  let lastEmail = '';
  let cooldownTimer = null;

  document.getElementById('google-btn')?.addEventListener('click', async () => {
    const t = turnstileToken();
    try {
      const res = await fetch('/api/auth/google/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          turnstileToken: t,
          ...(MODE === 'client' ? { pollId: CLIENT_META.pollId, state: CLIENT_META.state } : (NEXT_PATH ? { next: NEXT_PATH } : {})),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.url) {
        resetTurnstile();
        setStatus(errorText(data.error || res.status), true);
        return;
      }
      location.href = data.url;
    } catch {
      resetTurnstile();
      setStatus(errorText('network'), true);
    }
  });

  const startResendCooldown = (seconds) => {
    const btn = document.getElementById('resend-code-btn');
    if (!btn) return;
    clearInterval(cooldownTimer);
    let left = seconds;
    btn.disabled = true;
    const tick = () => {
      if (left <= 0) {
        clearInterval(cooldownTimer);
        btn.disabled = false;
        btn.textContent = S[lang()].resendReady;
        return;
      }
      btn.textContent = S[lang()].resendWait + left + 's';
      left -= 1;
    };
    tick();
    cooldownTimer = setInterval(tick, 1000);
  };

  const requestCode = async (email) => {
    const t = turnstileToken();
    const res = await fetch('/api/auth/email/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        lang: lang(),
        turnstileToken: t,
        ...(MODE === 'client' ? { pollId: CLIENT_META.pollId, state: CLIENT_META.state } : (NEXT_PATH ? { next: NEXT_PATH } : {})),
      }),
    });
    const data = await res.json();
    resetTurnstile();
    if (!res.ok) {
      setStatus(errorText(data.error || res.status), true);
      return;
    }
    challengeId = data.challengeId;
    lastEmail = email;
    const vf = document.getElementById('email-verify-form');
    const vt = document.getElementById('verify-target');
    if (vt) vt.textContent = S[lang()].sent + (data.maskedEmail || email) + S[lang()].countdown;
    if (vf) vf.hidden = false;
    startResendCooldown(data.cooldownSeconds || 60);
    setStatus('', false);
  };

  document.getElementById('email-request-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('auth-email')?.value || '';
    await requestCode(email);
  });

  document.getElementById('resend-code-btn')?.addEventListener('click', async () => {
    if (lastEmail) await requestCode(lastEmail);
  });

  document.getElementById('email-verify-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = (document.getElementById('auth-code')?.value || '').trim();
    if (!/^[0-9]{6}$/.test(code)) {
      setStatus(S[lang()].badCode, true);
      return;
    }
    const res = await fetch('/api/auth/email/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId, email: lastEmail, code, ...(MODE === 'client' ? { pollId: CLIENT_META.pollId, state: CLIENT_META.state } : (NEXT_PATH ? { next: NEXT_PATH } : {})) }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatus(errorText(data.error || res.status), true);
      return;
    }
    if (data.redirectUrl) {
      location.href = data.redirectUrl;
      return;
    }
    location.reload();
  });

  if (MODE === 'portal') {
    const loadPortal = async () => {
      const signedInEl = document.getElementById('portal-signed-in');
      const authWrap = document.getElementById('portal-signed-out');
      if (!signedInEl || !authWrap) return;
      let data = INITIAL_ACCOUNT;
      if (!data) {
        const res = await fetch('/api/account/me');
        if (!res.ok) return;
        data = await res.json();
      }
      if (!data.signedIn) {
        authWrap.hidden = false;
        signedInEl.hidden = true;
        return;
      }
      if (NEXT_PATH) {
        location.href = NEXT_PATH;
        if (!NEXT_PATH.startsWith('/download?')) return;
      }
      authWrap.hidden = true;
      signedInEl.hidden = false;
      document.getElementById('account-email').textContent = data.account.maskedEmail;
      document.getElementById('account-methods').textContent = (data.account.authMethods || []).join(', ');
    };
    loadPortal();

    document.getElementById('logout-btn')?.addEventListener('click', async () => {
      await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      location.reload();
    });

  }
})();
</script>`;

export function escapeAttr(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function accountPortalPage(opts: { turnstileSiteKey: string; googleEnabled: boolean; nextPath?: string; initialAccount?: InitialPortalAccount }): string {
  const nextBanner = opts.nextPath
    ? (opts.nextPath.startsWith('/download')
      ? `<p class="player-note" id="auth-next-banner" data-vi="Đăng nhập bằng Google để tiếp tục tải HNMO.">Sign in with Google to continue to your HNMO download.</p>`
      : opts.nextPath.startsWith('/account?confirm=')
      ? `<p class="player-note" id="auth-next-banner" data-vi="Hãy đăng nhập bằng tài khoản đã liên kết với giấy phép để xác nhận máy của bạn.">Sign in with the account linked to your licence to confirm your computer.</p>`
      : opts.nextPath.startsWith('/demo')
        ? `<p class="player-note" id="auth-next-banner" data-vi="Đăng nhập bằng Google để xem bản demo bảng quản trị.">Sign in with Google to see the admin panel demo.</p>`
        : `<p class="player-note" id="auth-next-banner" data-vi="Đăng nhập để tiếp tục.">Sign in to continue.</p>`)
    : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Sign in to your HNMO host account to download HNMO server packages and manage your Hub account." data-vi-content="Đăng nhập tài khoản chủ server HNMO để tải phần mềm server HNMO và quản lý tài khoản Hub của bạn.">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#111411">
  <title data-vi="Tài khoản chủ server — HNMO">My account — HNMO</title>
  <link rel="stylesheet" href="/showcase.css">
  ${opts.turnstileSiteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
  <script src="/showcase.js" defer></script>
</head>
<body>
${headerHtml(true)}
  <main id="main" class="shell section">
    <p class="eyebrow" data-vi="Tài khoản chủ server">Host account</p>
    <h1 data-vi="Tài khoản chủ server HNMO.">Your HNMO host account.</h1>
    <div id="portal-signed-out">
      ${nextBanner}
      <p class="section-lead" data-vi="Đăng nhập bằng Google để tải phần mềm server HNMO và quản lý tài khoản của bạn.">Sign in with Google to download HNMO server packages and manage your account.</p>
      ${authCardHtml(opts)}
      ${privacyNoticeHtml()}
    </div>
    <div id="portal-signed-in" hidden>
      <div class="hosting-options" style="margin-bottom:1.5rem">
        <article>
          <details open>
            <summary style="cursor:pointer"><h2 style="display:inline" data-vi="Tài khoản">Account</h2></summary>
            <p style="margin-top:.75rem"><strong id="account-email"></strong></p>
            <p><span data-vi="Phương thức xác thực: ">Verified with: </span><span id="account-methods"></span></p>
            <div class="actions" style="margin-top:.75rem">
              <button type="button" id="logout-btn" class="button secondary" style="cursor:pointer" data-vi="Đăng xuất">Sign out</button>
            </div>
          </details>
        </article>
      </div>
      ${privacyNoticeHtml()}
    </div>
  </main>
${footerHtml()}
${authClientScript({ mode: 'portal', nextPath: opts.nextPath, initialAccount: opts.initialAccount })}
</body>
</html>`;
}

/**
 * /account?confirm=computer, signed in: the host says that the server's new computer is theirs. The page shows names and
 * times only. All texts come from the script, in both languages.
 */
export function confirmComputerPage(opts: { maskedEmail: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Confirm your server's computer after a new installation or a new part." data-vi-content="Xác nhận máy của server sau khi cài lại hoặc thay linh kiện.">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#111411">
  <title data-vi="Xác nhận máy — HNMO">Confirm your computer — HNMO</title>
  <link rel="stylesheet" href="/showcase.css">
  <style>
    #confirm-list { display: grid; gap: 1rem; max-width: 44rem; }
    .confirm-card { min-width: 0; padding: 1.25rem; border: 1px solid var(--line); border-radius: .65rem; background: var(--panel); overflow-wrap: anywhere; }
    .confirm-card h2 { font: inherit; font-size: 1.3rem; font-weight: 700; letter-spacing: 0; margin-bottom: .35rem; }
    .confirm-card dl { display: grid; gap: .75rem; margin: 1rem 0; }
    .confirm-card dl > div { padding: .8rem 1rem; border: 1px solid var(--line); border-radius: .45rem; }
    .confirm-card dt { color: var(--muted); font-size: .9rem; }
    .confirm-card dd { margin: .15rem 0 0; }
    .confirm-card .button { width: 100%; cursor: pointer; font-size: 1rem; }
    .confirm-card .button[disabled] { opacity: .6; cursor: default; }
    .confirm-note { color: var(--muted); }
    .confirm-card .button + .confirm-note { margin: .75rem 0 0; }
    .confirm-result { margin: 0 0 .5rem; padding: .85rem 1rem; border: 1px solid var(--line); border-left: 3px solid var(--gold); border-radius: .4rem; }
    .confirm-result.bad { border-left-color: var(--bad); }
  </style>
  <script src="/showcase.js" defer></script>
</head>
<body>
${headerHtml(true)}
  <main id="main" class="shell section">
    <p class="eyebrow" data-vi="Tài khoản chủ server">Host account</p>
    <h1 style="font-size:clamp(2.2rem,6vw,4rem);max-width:18ch" data-vi="Xác nhận máy của bạn.">Confirm your computer.</h1>
    <p class="section-lead" data-vi="Bạn vừa cài lại Windows hoặc thay linh kiện? Hãy cho HNMO biết máy mới là của bạn để giấy phép dùng tiếp trên máy đó.">Did you reinstall Windows or replace a part? Tell HNMO that the new computer is yours, and your licence goes on there.</p>
    ${opts.maskedEmail ? `<p class="confirm-note"><span data-vi="Đang đăng nhập: ">Signed in as: </span><strong>${escapeHtml(opts.maskedEmail)}</strong></p>` : ''}
    <p id="confirm-message" class="confirm-result" role="status" hidden></p>
    <div id="confirm-list"></div>
  </main>
${footerHtml()}
<script>
(() => {
  const S = {
    en: {
      loading: 'Loading…', failed: 'That didn\\'t work. Check your connection and try again.', busy: 'Too many tries. Please wait a while and try again.', retry: 'Try again',
      licence: 'Licence: ', until: 'Valid until ', forever: 'No end date', before: 'Computer until now', after: 'New computer', now: 'Computer in use',
      again: 'Same computer, installed again', noName: 'Server without a name', seen: 'Last seen: ', never: 'not known',
      back: 'Computer you used before', button: 'This is my computer now', goBack: 'Go back to this computer', sending: 'One moment…',
      alone: 'After that, the licence works only on the new computer. You can do this yourself once in 90 days.',
      asks: 'After that, the HNMO team checks your request first. The licence stays as it is until then.',
      done: 'Done. This is your computer now. Your server takes it up by itself, usually within an hour. You don\\'t have to do anything else.',
      owner: 'Your request was sent. The HNMO team will answer it, and your server takes the answer up by itself.',
      refused: 'The HNMO team did not accept this computer. If you think that is a mistake, write to us:',
      changed: 'Something changed in the meantime. This is how things stand now.',
      nothing: 'No new computer is waiting. Start your server and keep it connected to the internet. A new computer shows up here within about an hour.',
      none: 'This account has no licence for a server. Sign in with the account that is linked to your licence. Need help?', support: 'Support',
    },
    vi: {
      loading: 'Đang tải…', failed: 'Chưa làm được. Hãy kiểm tra kết nối mạng rồi thử lại.', busy: 'Bạn đã thử quá nhiều lần. Hãy đợi một lúc rồi thử lại.', retry: 'Thử lại',
      licence: 'Giấy phép: ', until: 'Dùng đến ', forever: 'Không có ngày hết hạn', before: 'Máy trước đây', after: 'Máy mới', now: 'Máy đang dùng',
      again: 'Vẫn máy cũ, vừa cài lại', noName: 'Server chưa đặt tên', seen: 'Thấy lần cuối: ', never: 'chưa rõ',
      back: 'Máy từng dùng trước đây', button: 'Đây là máy của tôi', goBack: 'Dùng lại máy này', sending: 'Đợi một chút…',
      alone: 'Sau đó giấy phép chỉ dùng được trên máy mới. Bạn tự làm được một lần trong 90 ngày.',
      asks: 'Sau đó đội ngũ HNMO sẽ xem yêu cầu của bạn trước. Trong lúc chờ, giấy phép vẫn giữ nguyên.',
      done: 'Xong. Đây là máy của bạn. Server sẽ tự nhận, thường trong vòng một giờ. Bạn không cần làm gì thêm.',
      owner: 'Đã gửi yêu cầu. Đội ngũ HNMO sẽ trả lời và server của bạn sẽ tự nhận kết quả.',
      refused: 'Đội ngũ HNMO không chấp nhận máy này. Nếu bạn thấy có nhầm lẫn, hãy nhắn cho chúng tôi:',
      changed: 'Vừa có thay đổi. Đây là tình trạng hiện tại.',
      nothing: 'Không có máy mới nào đang chờ. Hãy bật server và giữ kết nối mạng. Máy mới sẽ hiện ở đây trong khoảng một giờ.',
      none: 'Tài khoản này không có giấy phép cho server nào. Hãy đăng nhập bằng tài khoản đã liên kết với giấy phép. Cần giúp?', support: 'Hỗ trợ',
    },
  };
  const list = document.getElementById('confirm-list');
  const message = document.getElementById('confirm-message');
  let licences = null, note = '', failed = '', sending = '';
  const t = (key) => S[document.documentElement.lang === 'vi' ? 'vi' : 'en'][key];
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const when = (at) => at ? new Date(at).toLocaleString(document.documentElement.lang === 'vi' ? 'vi-VN' : 'en-AU', { dateStyle: 'medium', timeStyle: 'short' }) : t('never');
  const day = (d) => new Date(d + 'T12:00:00').toLocaleDateString(document.documentElement.lang === 'vi' ? 'vi-VN' : 'en-AU', { dateStyle: 'medium' });
  const computer = (label, c) => {
    const box = el('div'), dd = el('dd');
    dd.append(el('strong', '', c.name || t('noName')), el('div', 'confirm-note', t('seen') + when(c.lastSeen)));
    box.append(el('dt', '', label), dd);
    return box;
  };
  const supportLink = () => { const a = el('a', '', t('support')); a.href = '/support/'; return a; };
  const card = (l) => {
    const box = el('article', 'confirm-card');
    box.append(el('h2', '', t('licence') + l.licensee), el('p', 'confirm-note', l.expires ? t('until') + day(l.expires) : t('forever')));
    if (l.done) box.append(el('p', 'confirm-result', t('done')));
    const dl = el('dl');
    dl.append(computer(t(l.waiting.some((w) => !w.returning) ? 'before' : 'now'), l.current));
    box.append(dl);
    for (const w of l.waiting) {
      const next = el('dl');
      next.append(computer(t(w.same ? 'again' : w.returning ? 'back' : 'after'), w));
      box.append(next);
      if (w.state === 'ready') {
        const button = el('button', 'button ' + (w.returning ? 'secondary' : 'primary'), t(sending === w.ref ? 'sending' : w.returning ? 'goBack' : 'button'));
        button.type = 'button';
        button.disabled = !!sending;
        button.addEventListener('click', () => send(w.ref));
        box.append(button, el('p', 'confirm-note', t(w.asksOwner ? 'asks' : 'alone')));
      } else {
        const result = el('p', 'confirm-result' + (w.state === 'refused' ? ' bad' : ''), t(w.state));
        if (w.state === 'refused') result.append(' ', supportLink());
        box.append(result);
      }
    }
    if (!l.waiting.length && !l.done) box.append(el('p', 'confirm-note', t('nothing')));
    return box;
  };
  const render = () => {
    const text = failed || note;
    message.hidden = !text;
    message.className = 'confirm-result' + (failed ? ' bad' : '');
    message.textContent = text ? t(text) : '';
    if (failed && !licences) {
      const again = el('button', 'button secondary', t('retry'));
      again.type = 'button';
      again.addEventListener('click', load);
      list.replaceChildren(again);
      return;
    }
    if (!licences) { list.replaceChildren(el('p', 'confirm-note', t('loading'))); return; }
    if (!licences.length) {
      const none = el('p', 'confirm-note', t('none'));
      none.append(' ', supportLink());
      list.replaceChildren(none);
      return;
    }
    list.replaceChildren(...[...licences].sort((a, b) => b.waiting.length - a.waiting.length).map(card));
  };
  const ask = async (options) => {
    try {
      const res = await fetch('/api/account/confirm-computer', options);
      if (res.status === 401) { location.reload(); return; }
      if (!res.ok) { failed = res.status === 429 ? 'busy' : 'failed'; return; }
      const data = await res.json();
      licences = data.licences;
      failed = '';
      note = data.result === 'changed' ? 'changed' : '';
    } catch { failed = 'failed'; }
  };
  const load = async () => { failed = ''; render(); await ask(); render(); };
  const send = async (ref) => {
    if (sending) return;
    sending = ref;
    render();
    try {
      const stepRes = await fetch('/api/account/step-up', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose: 'machine-move', ref }),
      });
      if (stepRes.status === 401) { location.reload(); return; }
      if (!stepRes.ok) {
        const errData = await stepRes.json().catch(() => ({}));
        if (errData.error === 'recent-auth-required') {
          location.href = '/account?next=' + encodeURIComponent('/account?confirm=computer');
          return;
        }
        failed = stepRes.status === 429 ? 'busy' : 'failed';
        sending = '';
        render();
        return;
      }
      const stepData = await stepRes.json();
      await ask({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref, stepUpToken: stepData.stepUpToken }),
      });
    } catch { failed = 'failed'; }
    sending = '';
    render();
  };
  // The language button changes the page's lang: the texts follow it.
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  load();
})();
</script>
</body>
</html>`;
}

export function clientAuthPage(opts: { turnstileSiteKey: string; googleEnabled: boolean; pollId: string; clientState: string; challenge: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Sign in with your HNMO account in your browser to authorize the HNMO app." data-vi-content="Đăng nhập tài khoản HNMO trên trình duyệt để xác nhận cho ứng dụng HNMO.">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#111411">
  <title data-vi="Đăng nhập HNMO — Ứng dụng">Sign in to HNMO — App handoff</title>
  <link rel="stylesheet" href="/showcase.css">
  ${opts.turnstileSiteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
  <script src="/showcase.js" defer></script>
</head>
<body>
${headerHtml(false)}
  <main id="main" class="shell section">
    <p class="eyebrow" data-vi="Liên kết server &amp; tài khoản">Link server &amp; account sign-in</p>
    <h1 data-vi="Tiếp tục với tài khoản HNMO.">Sign in with your HNMO account.</h1>
    <p class="section-lead" data-vi="Đăng nhập bằng Google để liên kết server HNMO này với tài khoản Hub của bạn, mở khóa miễn phí toàn bộ Season, rồi quay lại HNMO.">Sign in with Google to link this HNMO server to your Hub account for free unlimited seasons, then return to HNMO.</p>
    <p style="color:var(--muted);margin:-.5rem 0 1.25rem;max-width:44rem" data-vi="Server của bạn nhận biên nhận liên kết đã ký từ Hub để mở khóa Season 6, Season 9, Classic 0.97d và Arena miễn phí không cần nâng cấp trả phí.">Your server receives a signed Hub link receipt unlocking Season 6, Season 9, Classic 0.97d, and Arena free without a paid upgrade.</p>
    ${authCardHtml(opts)}
    ${privacyNoticeHtml()}
  </main>
${footerHtml()}
${authClientScript({ mode: 'client', pollId: opts.pollId, clientState: opts.clientState, challenge: opts.challenge })}
</body>
</html>`;
}

export function mobileReturnPage(deepLinkUrl: string): string {
  const safeHref = escapeAttr(deepLinkUrl);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Sign-in complete. Return to the HNMO app to continue." data-vi-content="Đăng nhập hoàn tất. Quay lại ứng dụng HNMO để tiếp tục.">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#111411">
  <title data-vi="Hoàn tất đăng nhập — HNMO">Sign-in complete — HNMO</title>
  <link rel="stylesheet" href="/showcase.css">
  <script src="/showcase.js" defer></script>
</head>
<body>
  <header class="site-header">
    <div class="shell header-inner">
      <a class="wordmark" href="/" aria-label="HNMO home" data-vi-label="Trang chủ HNMO"><span aria-hidden="true">H</span> HNMO</a>
      <div class="header-actions">
        <button type="button" data-language lang="vi" hidden>Tiếng Việt</button>
      </div>
    </div>
  </header>
  <main id="main" class="shell section">
    <h1 data-vi="Hoàn tất đăng nhập">Sign-in complete</h1>
    <p class="section-lead" data-vi="Bạn có thể quay lại ứng dụng HNMO ngay bây giờ.">You may now return to HNMO.</p>
    <div class="actions">
      <a class="button primary" href="${safeHref}" data-vi="Quay lại HNMO">Return to HNMO</a>
    </div>
  </main>
</body>
</html>`;
}

export function claimServerPage(opts: { machine: string; folder: string; requestId: string; signedIn: boolean; maskedEmail?: string }): string {
  const safeM = escapeHtml(opts.machine);
  const safeF = escapeHtml(opts.folder);
  const safeR = escapeHtml(opts.requestId);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Link your HNMO host folder to your account." data-vi-content="Liên kết server HNMO với tài khoản của bạn.">
  <meta name="robots" content="noindex">
  <title data-vi="Liên kết server — HNMO">Link server — HNMO</title>
  <link rel="stylesheet" href="/showcase.css">
  <script src="/showcase.js" defer></script>
</head>
<body>
${headerHtml(true)}
  <main id="main" class="shell section">
    <p class="eyebrow" data-vi="Tài khoản chủ server">Host account</p>
    <h1 data-vi="Liên kết server với tài khoản.">Link server to your account.</h1>
    ${opts.signedIn ? `
      <div class="card" style="background:var(--panel);border:1px solid var(--line);border-radius:.65rem;padding:1.5rem;max-width:34rem">
        <p><span data-vi="Tài khoản: ">Account: </span><strong>${escapeHtml(opts.maskedEmail || '')}</strong></p>
        <p><span data-vi="Mã máy: ">Computer ID: </span><code>${safeM}</code></p>
        <p><span data-vi="Thư mục: ">Folder ID: </span><code>${safeF}</code></p>
        <button type="button" id="mint-claim-btn" class="button primary" style="cursor:pointer" data-vi="Xác nhận liên kết &amp; lấy mã">Confirm link &amp; get code</button>
        <pre id="claim-result" hidden style="margin-top:1rem;padding:.75rem;border:1px solid var(--line);border-radius:.4rem;overflow:auto"></pre>
      </div>
      <script>
        document.getElementById('mint-claim-btn')?.addEventListener('click', async () => {
          const res = await fetch('/api/account/link-server', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ machine: ${JSON.stringify(opts.machine)}, folder: ${JSON.stringify(opts.folder)}, request: ${JSON.stringify(opts.requestId)} }),
          });
          const data = await res.json();
          const out = document.getElementById('claim-result');
          if (!out) return;
          out.hidden = false;
          out.textContent = res.ok ? (data.accountClaim || 'Linked') : ('Error: ' + (data.error || res.status));
        });
      </script>
    ` : `<p class="section-lead"><a class="button primary" href="/account" data-vi="Đăng nhập trước">Sign in first</a></p>`}
  </main>
${footerHtml()}
</body>
</html>`;
}
