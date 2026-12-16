const languageButton = document.querySelector('[data-language]');
const description = document.querySelector('meta[name="description"]');
const englishDescription = description?.content ?? '';
const translations = [...document.querySelectorAll('[data-vi], [data-vi-label], [data-vi-alt]')].map(element => ({
  element,
  english: element.textContent,
  label: element.getAttribute('aria-label'),
  alt: element.getAttribute('alt'),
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
  for (const { element, english, label, alt } of translations) {
    if (element.dataset.vi) element.textContent = vietnamese ? element.dataset.vi : english;
    if (element.dataset.viLabel) element.setAttribute('aria-label', vietnamese ? element.dataset.viLabel : label);
    if (element.dataset.viAlt) element.alt = vietnamese ? element.dataset.viAlt : alt;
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
  for (const link of document.querySelectorAll('a[href^="/download"]')) {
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
