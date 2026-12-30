const languageButton = document.querySelector('[data-language]');
const description = document.querySelector('meta[name="description"]');
const englishDescription = description?.content ?? '';
const translations = [...document.querySelectorAll('[data-vi], [data-vi-label], [data-vi-alt]')].map(element => ({
  element,
  english: element.textContent,
  label: element.getAttribute('aria-label'),
  alt: element.getAttribute('alt'),
  src: element.getAttribute('src'),
}));

let language = navigator.language?.toLowerCase().startsWith('vi') ? 'vi' : 'en';
try {
  const saved = localStorage.getItem('hnmo-site-language');
  if (saved === 'en' || saved === 'vi') language = saved;
} catch {}

function applyLanguage() {
  const vietnamese = language === 'vi';
  document.documentElement.lang = language;
  if (description) {
    const viDescription = description.dataset?.viContent;
    description.content = vietnamese && viDescription ? viDescription : englishDescription;
  }
  if (languageButton) {
    languageButton.lang = vietnamese ? 'en' : 'vi';
    languageButton.textContent = vietnamese ? 'English' : 'Tiếng Việt';
  }
  for (const { element, english, label, alt, src } of translations) {
    if (element.dataset.vi) element.textContent = vietnamese ? element.dataset.vi : english;
    if (element.dataset.viLabel) element.setAttribute('aria-label', vietnamese ? element.dataset.viLabel : label);
    if (element.dataset.viAlt) element.alt = vietnamese ? element.dataset.viAlt : alt;
    if (element.dataset.viSrc) element.src = vietnamese ? element.dataset.viSrc : src;
  }
  // Links into the admin panel demo open it in the page's language (Vietnamese at /demo/, English at /demo/en/).
  for (const link of document.querySelectorAll('a[data-demo-page]')) {
    const page = link.dataset.demoPage;
    link.href = `/demo/${vietnamese ? '' : 'en/'}${page ? page + '/' : ''}`;
  }
}

if (languageButton) {
  languageButton.hidden = false;
  languageButton.addEventListener('click', () => {
    language = language === 'en' ? 'vi' : 'en';
    try { localStorage.setItem('hnmo-site-language', language); } catch {}
    applyLanguage();
  });
}
applyLanguage();

const tourButtons = [...document.querySelectorAll('[data-tour]')];
for (const button of tourButtons) {
  button.addEventListener('click', () => {
    for (const option of tourButtons) {
      option.setAttribute('aria-pressed', String(option === button));
      const panel = document.getElementById(option.dataset.tour);
      if (panel) panel.hidden = option !== button;
    }
  });
}

document.getElementById('rate-demo')?.addEventListener('submit', event => {
  event.preventDefault();
  document.getElementById('applied-rate').textContent = document.getElementById('demo-rate').value;
});

const rawFrom = new URLSearchParams(location.search).get('from');
if (rawFrom && rawFrom.trim()) {
  const from = ['fb', 'yt', 'google', 'friend', 'other'].includes(rawFrom.trim().toLowerCase())
    ? rawFrom.trim().toLowerCase()
    : 'other';
  for (const link of [...document.querySelectorAll('a[href^="/download"]')].filter(a => { const h = a.getAttribute('href') || ''; return h === '/download' || h.startsWith('/download?'); })) {
    const target = new URL(link.getAttribute('href'), location.origin);
    if (!target.searchParams.has('from')) target.searchParams.set('from', from);
    link.setAttribute('href', target.pathname + target.search);
  }
}

const releaseNotes = [...document.querySelectorAll('[data-latest-release]')];
if (releaseNotes.length) {
  fetch('/api/latest').then(async response => {
    if (!response.ok) return;
    const latest = await response.json();
    if (!latest?.tag_name) return;
    const date = latest.published_at ? new Date(latest.published_at).toISOString().slice(0, 10) : '';
    const renderLatest = () => {
      const text = language === 'vi'
        ? `Phiên bản mới nhất: ${latest.tag_name}${date ? ` · ${date}` : ''}`
        : `Current release: ${latest.tag_name}${date ? ` · ${date}` : ''}`;
      for (const el of releaseNotes) {
        el.textContent = text;
        el.hidden = false;
      }
    };
    renderLatest();
    languageButton?.addEventListener('click', renderLatest);
  }).catch(() => {});
}

const downloadLinks = [...document.querySelectorAll('a[href^="/download"]')].filter(a => { const h = a.getAttribute('href') || ''; return h === '/download' || h.startsWith('/download?'); });
const downloadNotices = [...document.querySelectorAll('[data-download-notice]')];
if (downloadLinks.length || downloadNotices.length) {
  const downloadBucketFor = href => {
    try {
      const parsed = new URL(href, location.origin);
      const os = (parsed.searchParams.get('os') || 'windows').trim().toLowerCase();
      if (os === 'client-manifest' || os === 'client-signature') return null;
      if (os === 'client') return 'client';
      if (os === 'all') return 'server';
      if (os === 'macos' || os === 'mac' || os === 'macos-arm64' || os === 'macos-intel') return 'macos';
      if (os === 'linux' || os === 'deb' || os === 'linux-tar' || os === 'linux-arm64' || os === 'linux-arm64-tar') {
        return 'linux';
      }
      return 'windows';
    } catch {
      return null;
    }
  };
  fetch('/api/download-status').then(async response => {
    if (!response.ok) return;
    const status = await response.json();
    if (!status || typeof status !== 'object') return;
    const disabledText = key => {
      const vi = language === 'vi';
      if (key === 'macos') {
        if (status.macosComingSoon) {
          const msg = status.macosMessage || 'macOS version coming soon';
          return vi ? `Phiên bản macOS sẽ sớm ra mắt (${msg}).` : `${msg}.`;
        }
        return vi ? 'Tải gói macOS tạm thời đang tạm dừng.' : 'macOS download is temporarily unavailable.';
      }
      if (key === 'windows') {
        return vi ? 'Tải gói Windows tạm thời đang tạm dừng.' : 'Windows download is temporarily unavailable.';
      }
      if (key === 'linux') {
        return vi ? 'Tải gói Linux tạm thời đang tạm dừng.' : 'Linux downloads are temporarily unavailable.';
      }
      if (key === 'client') {
        return vi ? 'Tải bản game cho máy tính tạm thời đang tạm dừng.' : 'Desktop game client download is temporarily unavailable.';
      }
      return vi ? 'Gói tải xuống tạm thời đang tạm dừng.' : 'Download is temporarily unavailable.';
    };
    for (const link of downloadLinks) {
      const originalHref = link.dataset?.originalHref || link.getAttribute('href') || '';
      if (link.dataset && !link.dataset.originalHref && originalHref) link.dataset.originalHref = originalHref;
      const bucket = downloadBucketFor(originalHref);
      if (!bucket || status[bucket] !== false) continue;
      link.setAttribute('aria-disabled', 'true');
      link.setAttribute('tabindex', '-1');
      if (link.classList) link.classList.add('is-disabled');
      if (link.removeAttribute) link.removeAttribute('href');
      else link.setAttribute('href', '#unavailable');
      link.addEventListener('click', event => event.preventDefault());
    }
    const renderNotices = () => {
      for (const box of downloadNotices) {
        const key = box.dataset?.downloadNotice || box.getAttribute('data-download-notice') || '';
        if (!key || status[key] !== false) {
          box.hidden = true;
          box.textContent = '';
          continue;
        }
        box.textContent = disabledText(key);
        box.hidden = false;
      }
    };
    renderNotices();
    languageButton?.addEventListener('click', renderNotices);
  }).catch(() => {});
}

const downloadAuthBanner = document.querySelector('[data-account-download-banner]');
if (downloadAuthBanner) {
  const noteEl = downloadAuthBanner.querySelector('[data-download-auth-note]');
  const actionsEl = downloadAuthBanner.querySelector('[data-download-auth-actions]');
  const signInLink = actionsEl?.querySelector('a[href^="/account"]');
  if (rawFrom && rawFrom.trim() && signInLink) {
    const cleanFrom = ['fb', 'yt', 'google', 'friend', 'other'].includes(rawFrom.trim().toLowerCase())
      ? rawFrom.trim().toLowerCase()
      : 'other';
    signInLink.setAttribute('href', `/account?next=${encodeURIComponent(`/downloads/?from=${cleanFrom}`)}`);
  }
  const hasSignedInHint = typeof document.cookie !== 'string' || /(?:^|;\s*)hnmo_signed_in=1(?:;|$)/.test(document.cookie);
  if (hasSignedInHint) {
    fetch('/api/account/me').then(async response => {
      if (!response.ok) return;
      const data = await response.json();
      if (!data?.signedIn || !data.account) return;
      const masked = String(data.account.maskedEmail || '');
      const renderSignedIn = () => {
        const vi = language === 'vi';
        if (noteEl) {
          noteEl.textContent = vi
            ? ` — Đã đăng nhập (${masked}). Bạn có thể tải gói cài đặt server ngay bên dưới.`
            : ` — Signed in (${masked}). You can download the host server packages below.`;
        }
        if (signInLink) {
          signInLink.setAttribute('href', '/account');
          signInLink.textContent = vi ? 'Tài khoản' : 'My account';
        }
      };
      renderSignedIn();
      languageButton?.addEventListener('click', renderSignedIn);
    }).catch(() => {});
  }
}

const donationBanner = document.querySelector('[data-donation-banner]');
const donationParam = new URLSearchParams(location.search).get('donation');
if (donationBanner && donationParam !== null && donationParam.trim()) {
  const status = donationParam.trim().toLowerCase();
  const rawOrder = new URLSearchParams(location.search).get('order')?.trim() ?? '';
  const safeOrder = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawOrder)
    ? rawOrder.toLowerCase()
    : '';
  const textEl = donationBanner.querySelector('[data-donation-text]') || donationBanner;
  const renderDonationBanner = () => {
    const vi = language === 'vi';
    const ref = safeOrder ? (vi ? ` (Mã: ${safeOrder})` : ` (Ref: ${safeOrder})`) : '';
    if (status === 'cancelled') {
      textEl.textContent = vi
        ? `Bạn đã huỷ bước ủng hộ HNMO.${ref} Cảm ơn bạn đã ghé thăm!`
        : `Donation checkout was cancelled.${ref} Thank you for visiting HNMO!`;
    } else {
      textEl.textContent = vi
        ? `Cảm ơn bạn đã bắt đầu lượt ủng hộ HNMO!${ref} Bước xác nhận thanh toán được xử lý riêng và ủng hộ không cấp giấy phép.`
        : `Thank you for starting a donation to HNMO!${ref} Payment confirmation happens separately and donations do not issue a licence.`;
    }
    donationBanner.hidden = false;
  };
  renderDonationBanner();
  languageButton?.addEventListener('click', renderDonationBanner);
}
