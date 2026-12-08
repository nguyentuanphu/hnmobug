// Read-only demo of the HNMO admin panel: pages are snapshots with sample data; nothing is saved.
(() => {
  const PAGES = new Set(["","server-control","logged-in","economy-dashboard","website-appearance","payments","server-plan","accounts","news","character-tools","guilds","leaderboards","anti-cheat","cash-shop-catalog","market","vip","timetable","castle-siege","s9-events","gift-codes","servers","rate-tuning","gameplay-rules","resets-relife","qol-settings","item-definitions","edit-item-drops","seasons","admin-guide"]);
  const banner = document.createElement('div');
  banner.className = 'hnmo-demo-banner';
  banner.innerHTML = 'Bản demo admin panel HNMO, dữ liệu mẫu, không lưu thay đổi. <a href="/">Về trang HNMO</a>';
  document.body.appendChild(banner);
  const toast = document.createElement('div');
  toast.className = 'hnmo-demo-toast';
  document.body.appendChild(toast);
  let timer;
  const say = (text) => { toast.textContent = text; toast.classList.add('show'); clearTimeout(timer); timer = setTimeout(() => toast.classList.remove('show'), 2600); };
  const route = (a) => { const u = new URL(a.href, location.href); if (u.origin !== location.origin || u.pathname === '/') return null; if (!u.pathname.startsWith('/demo/')) return '(outside)'; return u.pathname.slice(6).replace(/\/+$/, '').replace(/\/index\.html$/, ''); };
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (a) {
      const r = route(a);
      if (r === null) return;
      if (!PAGES.has(r)) { e.preventDefault(); say('Trang này chưa có trong bản demo. Cài HNMO để dùng đủ tất cả trang.'); }
      return;
    }
    const b = e.target.closest('button, input[type=submit], input[type=button], [role=button]');
    if (b && !b.closest('nav, .sidebar')) { e.preventDefault(); e.stopPropagation(); say('Bản demo: thay đổi không được lưu.'); }
  }, true);
  document.addEventListener('submit', (e) => { e.preventDefault(); say('Bản demo: thay đổi không được lưu.'); }, true);
})();
