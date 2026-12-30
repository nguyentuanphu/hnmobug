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

let latestPromise = null;
const getLatest = () => {
  if (!latestPromise) {
    latestPromise = fetch('/api/latest').then(r => (r.ok ? r.json() : null)).catch(() => null);
  }
  return latestPromise;
};

const releaseNotes = [...document.querySelectorAll('[data-latest-release]')];
if (releaseNotes.length) {
  getLatest().then(latest => {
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

const dlTabs = [...document.querySelectorAll('[data-dl-tab]')];
const dlPanels = [...document.querySelectorAll('[data-dl-panel]')];
if (dlTabs.length && dlPanels.length) {
  const activateDlTab = target => {
    for (const tabBtn of dlTabs) {
      const active = tabBtn.getAttribute('data-dl-tab') === target;
      tabBtn.setAttribute('aria-selected', active ? 'true' : 'false');
      if (tabBtn.classList) {
        tabBtn.classList.toggle('primary', active);
        tabBtn.classList.toggle('secondary', !active);
      }
    }
    for (const panel of dlPanels) {
      panel.hidden = panel.getAttribute('data-dl-panel') !== target;
    }
  };
  for (const tabBtn of dlTabs) {
    tabBtn.addEventListener('click', () => activateDlTab(tabBtn.getAttribute('data-dl-tab')));
  }
  if (location.hash === '#players') activateDlTab('client');
}

const detectedOsEl = document.querySelector('[data-detected-os]');
if (detectedOsEl && typeof navigator !== 'undefined') {
  const ua = navigator.userAgent || '';
  const detectedName = /android/i.test(ua)
    ? 'Android'
    : /iphone|ipad|ipod/i.test(ua)
      ? 'iOS'
      : /mac/i.test(ua)
        ? 'macOS (Apple Silicon / Intel)'
        : /linux/i.test(ua)
          ? 'Linux'
          : 'Windows (64-bit)';
  const renderDetected = () => {
    detectedOsEl.textContent = language === 'vi'
      ? `Hệ điều hành gợi ý cho bạn: ${detectedName}`
      : `Detected for your device: ${detectedName}`;
  };
  renderDetected();
  languageButton?.addEventListener('click', renderDetected);
}

const downloadLinks = [...document.querySelectorAll('a[href^="/download"]')].filter(a => { const h = a.getAttribute('href') || ''; return h === '/download' || h.startsWith('/download?'); });
const downloadNotices = [...document.querySelectorAll('[data-download-notice]')];
const switchCards = [...document.querySelectorAll('[data-download-switch]')];
if (downloadLinks.length || downloadNotices.length || switchCards.length) {
  const downloadBucketFor = href => {
    try {
      const parsed = new URL(href, location.origin);
      const os = (parsed.searchParams.get('os') || 'windows').trim().toLowerCase();
      if (os === 'client-manifest' || os === 'client-signature') return null;
      if (os === 'client') return 'windows_client_available';
      if (os === 'all') return 'server';
      if (os === 'macos-client') return 'macos_client_available';
      if (os === 'ios') return 'ios_available';
      if (os === 'android') return 'android_available';
      if (os === 'macos' || os === 'mac' || os === 'macos-arm64' || os === 'macos-intel') return 'macos_server_available';
      if (os === 'linux' || os === 'deb' || os === 'linux-tar' || os === 'linux-arm64' || os === 'linux-arm64-tar') {
        return 'linux_server_available';
      }
      return 'windows_server_available';
    } catch {
      return null;
    }
  };
  Promise.all([
    fetch('/api/download-status').then(r => (r.ok ? r.json() : null)).catch(() => null),
    switchCards.length ? getLatest() : Promise.resolve(null),
  ]).then(([statusRaw, latestRaw]) => {
    const status = (statusRaw && typeof statusRaw === 'object') ? statusRaw : {};
    const latest = (latestRaw && typeof latestRaw === 'object') ? latestRaw : {};
    const switches = {
      windows_server_available: latest.windows_server_available ?? status.windows ?? true,
      windows_client_available: latest.windows_client_available ?? status.client ?? true,
      linux_server_available: latest.linux_server_available ?? status.linux ?? true,
      macos_server_available: latest.macos_server_available ?? latest.macos_available ?? status.macos ?? true,
      macos_client_available: latest.macos_client_available ?? false,
      ios_available: latest.ios_available ?? false,
      android_available: latest.android_available ?? false,
    };
    const disabledText = key => {
      const vi = language === 'vi';
      if (key === 'macos_client_available' || key === 'ios_available' || key === 'android_available') {
        return vi ? 'Sắp ra mắt' : 'Coming soon';
      }
      if (key === 'macos_server_available' || key === 'macos') {
        if (status.macosComingSoon) {
          const msg = status.macosMessage || 'macOS version coming soon';
          return vi ? `Phiên bản macOS sẽ sớm ra mắt (${msg}).` : `${msg}.`;
        }
        return vi ? 'Tải gói macOS tạm thời đang tạm dừng.' : 'macOS download is temporarily unavailable.';
      }
      if (key === 'windows_server_available' || key === 'windows') {
        return vi ? 'Tải gói Windows tạm thời đang tạm dừng.' : 'Windows download is temporarily unavailable.';
      }
      if (key === 'linux_server_available' || key === 'linux') {
        return vi ? 'Tải gói Linux tạm thời đang tạm dừng.' : 'Linux downloads are temporarily unavailable.';
      }
      if (key === 'windows_client_available' || key === 'client') {
        return vi ? 'Tải bản game cho máy tính tạm thời đang tạm dừng.' : 'Desktop game client download is temporarily unavailable.';
      }
      return vi ? 'Gói tải xuống tạm thời đang tạm dừng.' : 'Download is temporarily unavailable.';
    };
    for (const link of downloadLinks) {
      const originalHref = link.dataset?.originalHref || link.getAttribute('href') || '';
      if (link.dataset && !link.dataset.originalHref && originalHref) link.dataset.originalHref = originalHref;
      const bucket = downloadBucketFor(originalHref);
      const isAvailable = bucket ? switches[bucket] !== false : true;
      if (isAvailable) continue;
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
        const mapped = key === 'windows' ? 'windows_server_available'
          : key === 'linux' ? 'linux_server_available'
          : key === 'macos' ? 'macos_server_available'
          : key === 'client' ? 'windows_client_available'
          : key;
        if (!mapped || switches[mapped] !== false) {
          box.hidden = true;
          box.textContent = '';
          continue;
        }
        box.textContent = disabledText(mapped);
        box.hidden = false;
      }
      for (const btn of document.querySelectorAll('[data-coming-soon-btn]')) {
        const key = btn.getAttribute('data-coming-soon-btn') || '';
        if (!key) continue;
        if (switches[key] === true) {
          const osParam = key === 'macos_client_available' ? 'macos-client' : key === 'ios_available' ? 'ios' : 'android';
          btn.setAttribute('href', `/download?os=${osParam}`);
          btn.removeAttribute('aria-disabled');
          btn.removeAttribute('tabindex');
          btn.classList?.remove('is-disabled');
          btn.classList?.remove('secondary');
          btn.classList?.add('primary');
          btn.textContent = language === 'vi' ? 'Tải xuống' : 'Download';
        }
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
