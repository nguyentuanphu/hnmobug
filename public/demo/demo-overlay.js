// Read-only demo of the HNMO admin panel: pages are snapshots with sample data; nothing is saved.
// Vietnamese pages are at /demo/<page>, English ones at /demo/en/<page>; both use <base href="/demo/">.
// What works without a server: the menu button on small screens, opening and closing the menu groups, the page's tabs,
// the EN/VI switch and moving between the pages of the demo. Everything else shows a notice.
// Moving to another page changes only the main part, so the menu stays where it is and nothing is loaded again;
// the next page is already fetched while the pointer rests on its link.
(() => {
  const PAGES = new Set(["","servers","accounts","edit-item-drops","timetable"]);
  const lang = location.pathname.startsWith('/demo/en/') || location.pathname === '/demo/en' ? 'en' : 'vi';
  const T = lang === 'en'
    ? { banner: 'HNMO admin panel demo: sample data, changes are not saved.', home: 'Back to HNMO', missing: 'See more in HNMO', missingText: 'The demo shows five pages. Download HNMO to open this page and use the whole admin panel on your own server.', get: 'Download HNMO', stay: 'Stay in the demo', saved: 'Demo: changes are not saved.' }
    : { banner: 'Bản demo admin panel HNMO, dữ liệu mẫu, không lưu thay đổi.', home: 'Về trang HNMO', missing: 'Tải HNMO để xem thêm', missingText: 'Bản demo chỉ có năm trang. Tải HNMO để mở trang này và dùng đủ bảng quản trị trên server của bạn.', get: 'Tải HNMO', stay: 'Xem tiếp demo', saved: 'Bản demo: thay đổi không được lưu.' };

  const banner = document.createElement('div');
  banner.className = 'hnmo-demo-banner';
  banner.append(T.banner + ' ');
  const homeLink = document.createElement('a');
  homeLink.href = '/';
  homeLink.textContent = T.home;
  banner.append(homeLink);
  document.body.appendChild(banner);
  const toast = document.createElement('div');
  toast.className = 'hnmo-demo-toast';
  toast.setAttribute('role', 'status');
  document.body.appendChild(toast);
  let timer;
  const say = (text) => { toast.textContent = text; toast.classList.add('show'); clearTimeout(timer); timer = setTimeout(() => toast.classList.remove('show'), 2600); };

  const getLink = document.createElement('a');
  getLink.href = '/downloads/';
  getLink.textContent = T.get;
  banner.append(getLink);

  // A page which is not in the demo: say so and offer the download.
  const more = document.createElement('dialog');
  more.className = 'hnmo-demo-more';
  more.setAttribute('aria-labelledby', 'hnmo-demo-more-title');
  const moreTitle = document.createElement('h2');
  moreTitle.id = 'hnmo-demo-more-title';
  moreTitle.textContent = T.missing;
  const moreText = document.createElement('p');
  moreText.textContent = T.missingText;
  const moreActions = document.createElement('div');
  const moreGet = document.createElement('a');
  moreGet.href = '/downloads/';
  moreGet.textContent = T.get;
  const moreStay = document.createElement('button');
  moreStay.type = 'button';
  moreStay.textContent = T.stay;
  moreActions.append(moreGet, moreStay);
  more.append(moreTitle, moreText, moreActions);
  document.body.appendChild(more);

  // The page a link goes to ('' = the dashboard), '(outside)' for another part of the site, null for the home page.
  const SEASONS = ['s9', 'arena', 'classic'];
  const parseDemoLoc = (pathname) => {
    let rest = pathname.slice(6).replace(/^en(\/|$)/, '').replace(/\/index\.html$/, '').replace(/\/+$/, '');
    let season = 's6';
    for (const s of SEASONS) {
      if (rest === s || rest.startsWith(s + '/')) { season = s; rest = rest.slice(s.length).replace(/^\//, ''); break; }
    }
    return { season, page: rest };
  };
  const route = (a) => {
    const u = new URL(a.getAttribute('href'), document.baseURI);
    if (u.origin !== location.origin || u.pathname === '/') return null;
    if (!u.pathname.startsWith('/demo/')) return '(outside)';
    return parseDemoLoc(u.pathname);
  };
  const pageUrl = (r, language, season = hereSeason) =>
    `/demo/${language === 'en' ? 'en/' : ''}${season === 's6' ? '' : season + '/'}${r ? r + '/' : ''}`;
  const locHere = () => parseDemoLoc(location.pathname);
  let { season: hereSeason, page: here } = locHere();

  // Menu groups: open or close one; at first only the group of this page is open, so every group's name shows.
  const groups = [...document.querySelectorAll('.hn-nav-group')];
  const itemsOf = (group) => { const next = group.nextElementSibling; return next && next.classList.contains('hn-nav-group__items') ? next : null; };
  const setOpen = (group, open) => {
    group.classList.toggle('is-open', open);
    const toggle = group.querySelector('.hn-nav-group__toggle');
    if (toggle) toggle.setAttribute('aria-expanded', String(open));
    const chevron = group.querySelector('.hn-nav-group__chevron');
    if (chevron) { chevron.classList.toggle('oi-chevron-bottom', open); chevron.classList.toggle('oi-chevron-right', !open); }
    const items = itemsOf(group);
    if (items) items.hidden = !open;
  };
  const holdsPage = (group) => { const items = itemsOf(group); return !!items && [...items.querySelectorAll('a[href]')].some((a) => { const r = route(a); return r && typeof r === 'object' && r.page === here; }); };
  for (const group of groups) setOpen(group, holdsPage(group));

  // The pages which were fetched, by address; a failed one is forgotten, so the next click tries again. A redirect is the sign-in.
  const fetched = new Map();
  const load = (url) => {
    let page = fetched.get(url);
    if (!page) {
      page = fetch(url).then((r) => (r.ok && !r.redirected ? r.text() : Promise.reject(new Error(String(r.status)))));
      page.catch(() => fetched.delete(url));
      fetched.set(url, page);
    }
    return page;
  };

  const markMenu = () => {
    for (const a of document.querySelectorAll('.hn-sidebar a.nav-link, .hn-sidebar a.hn-brand')) {
      const r = route(a);
      const on = r && typeof r === 'object' && r.page === here && r.season === hereSeason;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    for (const group of groups) if (holdsPage(group)) setOpen(group, true);
  };

  let visit = 0;
  const show = async (url, isBack) => {
    const mine = ++visit;
    document.documentElement.classList.add('hnmo-demo-loading');
    try {
      const next = new DOMParser().parseFromString(await load(url), 'text/html');
      if (mine !== visit) return; // another link was clicked meanwhile
      const main = next.querySelector('main');
      if (!main) throw new Error('no main part');
      if (!isBack) history.pushState(null, '', url);
      ({ season: hereSeason, page: here } = locHere());
      const change = () => {
        document.title = next.title;
        document.querySelector('main').replaceWith(document.adoptNode(main));
        for (const old of document.querySelectorAll('body > template.hnmo-demo-tab')) old.remove();
        for (const tab of next.querySelectorAll('template.hnmo-demo-tab')) document.body.appendChild(document.adoptNode(tab));
        markMenu();
        const list = document.querySelector('.nav-scrollable');
        if (list && document.querySelector('.navbar-toggler')?.offsetParent) list.classList.add('collapse');
        if (!isBack) scrollTo(0, 0);
        const title = document.querySelector('main h1');
        if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
      };
      if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(change);
      else change();
    } catch {
      if (mine === visit) location.href = url;
    } finally {
      if (mine === visit) document.documentElement.classList.remove('hnmo-demo-loading');
    }
  };
  addEventListener('popstate', () => { const l = locHere(); show(pageUrl(l.page, lang, l.season), true); });
  const fetchAhead = (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
    if (!a || a.closest('.hnmo-demo-banner')) return;
    const r = route(a);
    if (r && typeof r === 'object' && (r.page !== here || r.season !== hereSeason) && PAGES.has(r.page)) load(pageUrl(r.page, lang, r.season)).catch(() => {});
  };
  document.addEventListener('pointerover', fetchAhead);
  document.addEventListener('focusin', fetchAhead);

  // The page's tabs (the snapshot holds each tab's panel in a <template class="hnmo-demo-tab">).
  const showTab = (tab) => {
    const id = tab.getAttribute('aria-controls');
    const saved = document.querySelector(`template.hnmo-demo-tab[data-panel="${CSS.escape(id)}"]`);
    const shown = document.querySelector('[role="tabpanel"]');
    if (!saved || !shown) return false;
    shown.replaceWith(saved.content.cloneNode(true));
    for (const other of tab.closest('[role="tablist"]')?.querySelectorAll('[role="tab"]') ?? [tab]) {
      const on = other === tab;
      other.setAttribute('aria-selected', String(on));
      other.classList.toggle('active', on);
    }
    return true;
  };

  document.addEventListener('click', (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    if (target.closest('.hnmo-demo-more')) { if (target === moreStay || target === more) more.close(); return; }
    const a = target.closest('a[href]');
    if (a && !a.closest('.hnmo-demo-banner')) {
      const r = route(a);
      if (r === null) return;
      e.preventDefault();
      if (r === '(outside)' || !PAGES.has(r.page)) { more.showModal(); return; }
      if (r.page !== here || r.season !== hereSeason) show(pageUrl(r.page, lang, r.season), false);
      return;
    }
    const menu = target.closest('.navbar-toggler');
    if (menu) {
      e.preventDefault(); e.stopPropagation();
      const list = document.querySelector('.nav-scrollable');
      if (list) { const collapsed = list.classList.toggle('collapse'); menu.setAttribute('aria-expanded', String(!collapsed)); }
      return;
    }
    const groupToggle = target.closest('.hn-nav-group__toggle');
    if (groupToggle) {
      e.preventDefault(); e.stopPropagation();
      const group = groupToggle.closest('.hn-nav-group');
      setOpen(group, !group.classList.contains('is-open'));
      return;
    }
    const language = target.closest('#language-en, #language-vi, .hn-lang-switch__option');
    if (language) {
      e.preventDefault(); e.stopPropagation();
      const wanted = language.getAttribute('lang') === 'en' || language.id === 'language-en' ? 'en' : 'vi';
      if (wanted !== lang) location.href = pageUrl(here, wanted);
      return;
    }
    const tab = target.closest('[role="tab"][aria-controls]');
    if (tab) {
      e.preventDefault(); e.stopPropagation();
      if (!showTab(tab)) say(T.saved);
      return;
    }
    const b = target.closest('button, input[type=submit], input[type=button], [role=button]');
    if (b && !b.closest('nav, .sidebar')) { e.preventDefault(); e.stopPropagation(); say(T.saved); }
  }, true);
  document.addEventListener('submit', (e) => { e.preventDefault(); say(T.saved); }, true);
})();
