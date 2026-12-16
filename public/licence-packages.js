// Server plans shown from GET /api/licence-packages. Buying and 14-day trial activation happen from your HNMO
// admin panel's Server plan page (/server-plan) linked to your verified HNMO host account.
const copy = {
  en: {
    title: 'Server plans',
    mode: 'Open the Server plan page (/server-plan) in your HNMO admin panel to try it free for 14 days or buy a plan: it knows your server and activates automatically.',
    empty: 'No paid packages are on sale yet.',
    paid: 'You are back from the payment page. The payment is being confirmed; your updated Server plan arrives automatically on the Server plan page (/server-plan) of your admin panel.',
    cancelled: 'The payment was cancelled. Nothing was charged.',
    free: 'Try it free for 14 days',
    players: 'players',
    error: 'The Server plans could not be loaded. Please try again.',
  },
  vi: {
    title: 'Gói máy chủ',
    mode: 'Mở trang Gói máy chủ (/server-plan) trong bảng quản trị HNMO của bạn để trải nghiệm miễn phí 14 ngày hoặc nâng cấp: trang đó nhận biết đúng máy của bạn và gói sẽ tự về máy chủ.',
    empty: 'Chưa có gói trả phí nào đang mở bán.',
    paid: 'Bạn đã quay lại từ trang thanh toán. Giao dịch đang được xác nhận; gói mới sẽ tự động cập nhật ở trang Gói máy chủ (/server-plan) trong bảng quản trị.',
    cancelled: 'Đã huỷ thanh toán. Không có khoản nào bị trừ.',
    free: 'Trải nghiệm miễn phí 14 ngày',
    players: 'người chơi',
    error: 'Không tải được danh sách gói máy chủ. Vui lòng thử lại.',
  },
};

const languageBtn = document.querySelector('[data-language]');
const status = document.querySelector('#status');
const packageList = document.querySelector('#packages');
const result = new URLSearchParams(location.search).get('checkout');
let catalogue = null;
let failure = false;

const currentLang = () => (document.documentElement.lang === 'vi' ? 'vi' : 'en');
const money = (amount, currency, lang) => new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-AU', { style: 'currency', currency })
  .format(currency === 'vnd' ? amount : amount / 100);

function renderPackages() {
  const lang = currentLang();
  const strings = copy[lang];
  document.title = strings.title + ' — HNMO';
  const modeEl = document.querySelector('#mode');
  if (modeEl) modeEl.textContent = strings.mode;
  status.textContent = failure ? strings.error
    : result === 'paid' ? strings.paid
    : result === 'cancelled' ? strings.cancelled
    : catalogue?.packages?.length === 0 ? strings.empty : '';
  packageList.replaceChildren();
  for (const item of catalogue?.packages ?? []) {
    const card = document.createElement('article');
    if (item.highlight) card.className = 'highlight';
    const name = document.createElement('h2');
    const description = document.createElement('p');
    const price = document.createElement('p');
    name.textContent = item.kind === 'trial' ? strings.free : (item.name?.[lang] ?? item.name?.en ?? item.id);
    description.textContent = item.description?.[lang] ?? item.description?.en ?? '';
    const prices = Object.entries(item.prices ?? {}).map(([currency, amount]) => money(amount, currency, lang));
    price.textContent = item.kind === 'trial' ? strings.free : prices.join(' · ');
    card.append(name, description, price);
    packageList.append(card);
  }
}

languageBtn?.addEventListener('click', () => setTimeout(renderPackages, 0));
renderPackages();
fetch('/api/licence-packages').then(async response => {
  if (!response.ok) throw new Error('catalogue');
  catalogue = await response.json();
}).catch(() => {
  failure = true;
}).finally(renderPackages);
