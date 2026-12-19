// SSR HTML templates for /account, /account/claim, /auth/client, and /auth/mobile-return (tracker i122).
// Zero third-party wording, zero GitHub links, zero secret env names; enforces Server plan / Gói máy chủ wording.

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
    <strong data-vi="HNMO lưu những gì khi bạn đăng nhập">What HNMO collects when you sign in</strong>
    <p style="margin:.5rem 0" data-vi="Bạn có thể mở server HNMO miễn phí cho tối đa 10 người chơi cùng lúc. Tài khoản HNMO được dùng khi bạn đăng nhập để tải gói máy chủ trên hnmo.au, nhận gói trải nghiệm miễn phí 14 ngày hoặc mua và quản lý Gói máy chủ trả phí.">You can host a free HNMO server for up to 10 players at once. An HNMO account is required to download host server packages from hnmo.au, claim the 14-day free trial, or buy and manage a paid Server plan.</p>
    <p style="margin:.5rem 0" data-vi="Khi đăng nhập bằng Google hoặc mã xác nhận email 6 chữ số, HNMO chỉ lưu email (được mã hóa), lịch sử tải gói máy chủ gắn với tài khoản (email được mã hóa, thời gian, hệ điều hành, phiên bản và nguồn giới thiệu), mã định danh một chiều để mỗi máy/thư mục/tài khoản nhận tối đa một lần trải nghiệm miễn phí 14 ngày, địa chỉ IP thật của các lần đăng nhập (lưu cho đến khi xóa), cookie phiên và mã đối soát thanh toán. HNMO không lưu mật khẩu Google và không thu thập tài khoản người chơi.">When you sign in with Google or a 6-digit email code, HNMO stores only your encrypted email, host download records linked to your account (encrypted email, time, OS, version, and source), one-way hashes to enforce one 14-day trial per computer/folder/account, the real IP address of your sign-ins (kept until deleted), short-lived session cookies, and payment references. HNMO never stores Google passwords or player accounts.</p>
    <p style="margin:.5rem 0 0"><span data-vi="Bạn có thể xóa tài khoản và bản ghi lượt tải bất cứ lúc nào tại mục Tài khoản của tôi -> Xóa tài khoản. Xem chi tiết tại ">You can delete your account and stored download records anytime under </span><a href="/privacy/" data-vi="Quyền riêng tư">Privacy Policy</a><span data-vi=" và "> &amp; </span><a href="/terms/" data-vi="Điều khoản">Terms</a>.</p>
  </section>`;

const authCardHtml = (opts: { turnstileSiteKey: string; clientPollId?: string; clientState?: string; googleEnabled: boolean }) => `
  <div class="card" style="background:var(--panel);border:1px solid var(--line);border-radius:.65rem;padding:1.5rem;max-width:30rem" id="auth-card">
    <button type="button" id="google-btn" class="button primary" style="width:100%;cursor:pointer"${opts.googleEnabled ? '' : ' disabled'} data-vi="Tiếp tục với Google">Continue with Google</button>
    <p style="text-align:center;color:var(--muted);margin:.55rem 0 0;font-size:.82rem"><a href="/privacy/" data-vi="Chính sách quyền riêng tư">Privacy Policy</a></p>
    <p style="text-align:center;color:var(--muted);margin:1rem 0;font-size:.9rem" data-vi="hoặc dùng email của bạn">or use your email</p>
    <form id="email-request-form" style="display:grid;gap:.75rem">
      <label style="display:grid;gap:.35rem">
        <span data-vi="Địa chỉ email">Email address</span>
        <input id="auth-email" type="email" autocomplete="email" required maxlength="254" placeholder="host@example.com" style="min-height:2.75rem;padding:.55rem .75rem;border:1px solid var(--line);border-radius:.35rem;background:var(--background);color:var(--text);font:inherit">
      </label>
      ${opts.turnstileSiteKey ? `<div id="turnstile-widget" class="cf-turnstile" data-sitekey="${escapeAttr(opts.turnstileSiteKey)}" data-action="hub_auth"></div>` : ''}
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
    </form>
    <p id="auth-status" role="status" style="margin:.85rem 0 0;color:var(--gold)"></p>
  </div>`;

const authClientScript = (opts: { mode: 'portal' | 'client'; pollId?: string; clientState?: string; challenge?: string; nextPath?: string }) => `
<script>
(() => {
  const MODE = ${JSON.stringify(opts.mode)};
  const CLIENT_META = ${JSON.stringify({ pollId: opts.pollId || '', state: opts.clientState || '', challenge: opts.challenge || '' })};
  const NEXT_PATH = ${JSON.stringify(opts.nextPath || '')};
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
      trialReady: 'Eligible for 14-day free trial',
      trialUsed: '14-day free trial already claimed',
      noPlans: 'No Server plans linked yet.',
      deleted: 'Account personal details deleted.',
      confirmDelete: 'Type DELETE to remove your email, sessions, and download records (trial anti-abuse hashes and order records remain):',
      downloadPlan: 'Download license.hnmo',
      active: 'Active',
      revoked: 'Withdrawn',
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
      trialReady: 'Đủ điều kiện trải nghiệm miễn phí 14 ngày',
      trialUsed: 'Đã sử dụng gói trải nghiệm 14 ngày',
      noPlans: 'Chưa có Gói máy chủ nào được liên kết.',
      deleted: 'Đã xóa thông tin cá nhân khỏi tài khoản.',
      confirmDelete: 'Gõ DELETE để xóa email, bản ghi lượt tải và mọi phiên đăng nhập (mã băm chống nhận trùng dùng thử và mã đơn hàng vẫn giữ lại):',
      downloadPlan: 'Tải tệp kích hoạt',
      active: 'Đang hoạt động',
      revoked: 'Đã thu hồi',
    },
  };
  const lang = () => (document.documentElement.lang === 'vi' ? 'vi' : 'en');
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
        setStatus(S[lang()].errPrefix + (data.error || res.status), true);
        return;
      }
      location.href = data.url;
    } catch {
      resetTurnstile();
      setStatus(S[lang()].errPrefix + 'network', true);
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
      setStatus(S[lang()].errPrefix + (data.error || res.status), true);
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
      setStatus(S[lang()].errPrefix + (data.error || res.status), true);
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
      const res = await fetch('/api/account/me');
      if (!res.ok) return;
      const data = await res.json();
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
      document.getElementById('account-trial').textContent = data.account.trialEligible ? S[lang()].trialReady : S[lang()].trialUsed;
      const list = document.getElementById('account-plans');
      list.replaceChildren();
      if (!data.licences?.length) {
        const p = document.createElement('p');
        p.textContent = S[lang()].noPlans;
        list.append(p);
      } else {
        for (const item of data.licences) {
          const card = document.createElement('article');
          const h3 = document.createElement('h3');
          h3.textContent = (item.licensee || 'HNMO Server') + ' · ' + item.maxPlayers + ' players';
          const meta = document.createElement('p');
          meta.textContent = [item.id, item.expires || 'No expiry', item.revoked ? S[lang()].revoked : S[lang()].active].join(' · ');
          const link = document.createElement('a');
          link.className = 'button secondary';
          link.href = '/api/account/licence/' + encodeURIComponent(item.id);
          link.textContent = S[lang()].downloadPlan;
          card.append(h3, meta, link);
          list.append(card);
        }
      }
    };
    loadPortal();

    document.getElementById('logout-btn')?.addEventListener('click', async () => {
      await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      location.reload();
    });

    document.getElementById('delete-account-btn')?.addEventListener('click', async () => {
      const answer = prompt(S[lang()].confirmDelete);
      if (answer !== 'DELETE') return;
      const res = await fetch('/api/account/me', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'DELETE' }),
      });
      if (res.ok) {
        alert(S[lang()].deleted);
        location.reload();
      } else {
        const data = await res.json().catch(() => ({}));
        setStatus(S[lang()].errPrefix + (data.error || res.status), true);
      }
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

export function accountPortalPage(opts: { turnstileSiteKey: string; googleEnabled: boolean; nextPath?: string }): string {
  const nextBanner = opts.nextPath
    ? (opts.nextPath.startsWith('/download')
      ? `<p class="player-note" id="auth-next-banner" data-vi="Đăng nhập bằng Google hoặc mã email 6 chữ số để tiếp tục tải HNMO.">Sign in with Google or a 6-digit email code to continue to your HNMO download.</p>`
      : `<p class="player-note" id="auth-next-banner" data-vi="Đăng nhập để tiếp tục.">Sign in to continue.</p>`)
    : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Sign in to your HNMO host account to download HNMO server packages, claim the 14-day free trial, or manage your paid Server plans." data-vi-content="Đăng nhập tài khoản chủ server HNMO để tải gói máy chủ HNMO, nhận gói trải nghiệm miễn phí 14 ngày hoặc quản lý Gói máy chủ trả phí.">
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
      <p class="section-lead" data-vi="Đăng nhập bằng Google hoặc mã email 6 chữ số để tải gói máy chủ HNMO, nhận trải nghiệm miễn phí 14 ngày hoặc quản lý Gói máy chủ trả phí.">Sign in with Google or a 6-digit email code to download HNMO server packages, claim the 14-day free trial, or manage your paid Server plans.</p>
      ${authCardHtml(opts)}
      ${privacyNoticeHtml()}
    </div>
    <div id="portal-signed-in" hidden>
      <div class="hosting-options" style="margin-bottom:1.5rem">
        <article>
          <h2 data-vi="Tài khoản">Account</h2>
          <p><strong id="account-email"></strong></p>
          <p><span data-vi="Phương thức xác thực: ">Verified with: </span><span id="account-methods"></span></p>
          <p id="account-trial"></p>
          <div class="actions" style="margin-top:.75rem">
            <button type="button" id="logout-btn" class="button secondary" style="cursor:pointer" data-vi="Đăng xuất">Sign out</button>
            <button type="button" id="delete-account-btn" class="button secondary" style="cursor:pointer;color:var(--bad)" data-vi="Xóa tài khoản">Delete account</button>
          </div>
        </article>
        <article>
          <h2 data-vi="Gói máy chủ">Server plans</h2>
          <p data-vi="Mở trang Gói máy chủ (/server-plan) trong bảng quản trị HNMO để liên kết máy chủ của bạn với tài khoản này.">Open the Server plan page (/server-plan) in your HNMO admin panel to link your server with this account.</p>
          <a href="/packages.html" data-vi="Xem các Gói máy chủ">View Server plans</a>
        </article>
      </div>
      <h2 data-vi="Gói máy chủ đã liên kết">Linked Server plans</h2>
      <div id="account-plans" class="package-grid"></div>
      ${privacyNoticeHtml()}
    </div>
  </main>
${footerHtml()}
${authClientScript({ mode: 'portal', nextPath: opts.nextPath })}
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
    <p class="eyebrow" data-vi="Liên kết máy chủ &amp; tài khoản">Link server &amp; account sign-in</p>
    <h1 data-vi="Tiếp tục với tài khoản HNMO.">Sign in with your HNMO account.</h1>
    <p class="section-lead" data-vi="Đăng nhập bằng Google hoặc email để liên kết máy chủ HNMO này với tài khoản Hub của bạn, mở khóa miễn phí toàn bộ Season, rồi quay lại HNMO.">Sign in with Google or email to link this HNMO server to your Hub account for free unlimited seasons, then return to HNMO.</p>
    <p style="color:var(--muted);margin:-.5rem 0 1.25rem;max-width:44rem" data-vi="Máy chủ của bạn nhận biên nhận liên kết đã ký từ Hub để mở khóa Season 6, Season 9, Classic 0.97d và Arena miễn phí không cần nâng cấp trả phí.">Your server receives a signed Hub link receipt unlocking Season 6, Season 9, Classic 0.97d, and Arena free without a paid upgrade.</p>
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
  <meta name="description" content="Link your HNMO host folder to your account to activate your Server plan or 14-day free trial." data-vi-content="Liên kết máy chủ HNMO với tài khoản của bạn để áp dụng Gói máy chủ hoặc gói trải nghiệm 14 ngày.">
  <meta name="robots" content="noindex">
  <title data-vi="Liên kết máy chủ — HNMO">Link server — HNMO</title>
  <link rel="stylesheet" href="/showcase.css">
  <script src="/showcase.js" defer></script>
</head>
<body>
${headerHtml(true)}
  <main id="main" class="shell section">
    <p class="eyebrow" data-vi="Gói máy chủ">Server plan</p>
    <h1 data-vi="Liên kết máy chủ với tài khoản.">Link server to your account.</h1>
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
