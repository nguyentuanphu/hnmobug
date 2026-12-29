// Fetches GET /api/directory and renders public servers with hnmo.au/j/:code short links.
(() => {
  const listEl = document.getElementById('dir-list');
  const statusEl = document.getElementById('dir-status');
  const searchEl = document.getElementById('dir-search');
  const seasonEl = document.getElementById('dir-season');
  const langBtn = document.querySelector('[data-language]');

  const copy = {
    en: {
      loading: 'Loading public servers…',
      empty: 'No public servers are listed right now.',
      error: 'Could not load the server directory. Please try again.',
      play: 'Play now',
      copy: 'Copy short link',
      copied: 'Copied',
      players: 'players online',
      searchPlaceholder: 'Search server name or region…',
      allSeasons: 'All seasons',
      showMore: 'Show more',
    },
    vi: {
      loading: 'Đang tải danh sách server công khai…',
      empty: 'Hiện chưa có server công khai nào đang liệt kê.',
      error: 'Không tải được danh sách server. Vui lòng thử lại.',
      play: 'Vào chơi',
      copy: 'Chép link ngắn',
      copied: 'Đã chép',
      players: 'người đang chơi',
      searchPlaceholder: 'Tìm tên server hoặc khu vực…',
      allSeasons: 'Tất cả Season',
      showMore: 'Xem thêm',
    },
  };

  let servers = [];
  let loaded = false;
  let failed = false;
  let visibleLimit = 5;

  const lang = () => (document.documentElement.lang === 'vi' ? 'vi' : 'en');

  function render() {
    const l = lang();
    const strings = copy[l];
    if (searchEl) searchEl.placeholder = strings.searchPlaceholder;
    const allOpt = seasonEl?.querySelector('option[value=""]');
    if (allOpt) allOpt.textContent = strings.allSeasons;
    if (!loaded) {
      statusEl.textContent = strings.loading;
      return;
    }
    if (failed) {
      statusEl.textContent = strings.error;
      listEl.replaceChildren();
      return;
    }

    const q = (searchEl?.value || '').trim().toLowerCase();
    const s = seasonEl?.value || '';
    const hits = servers.filter(item => {
      if (s && !(item.seasons || []).includes(s)) return false;
      if (q && !`${item.name} ${item.region} ${item.description}`.toLowerCase().includes(q)) return false;
      return true;
    });

    statusEl.textContent = hits.length ? '' : strings.empty;
    listEl.replaceChildren();
    for (const item of hits.slice(0, visibleLimit)) {
      const card = document.createElement('article');
      const title = document.createElement('h2');
      title.textContent = item.name;
      const desc = document.createElement('p');
      desc.textContent = item.description || '';
      const meta = document.createElement('p');
      meta.style.color = 'var(--muted)';
      meta.textContent = `${(item.seasons || []).join(' · ').toUpperCase()} · ${item.onlinePlayers}/${item.maxPlayers} ${strings.players} · ${item.region}`;
      const shortPath = `/j/${encodeURIComponent(item.code)}`;
      const actions = document.createElement('div');
      actions.className = 'actions';
      const playLink = document.createElement('a');
      playLink.className = 'button primary';
      playLink.href = shortPath;
      playLink.textContent = strings.play;
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'button secondary';
      copyBtn.textContent = strings.copy;
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(location.origin + shortPath);
          copyBtn.textContent = strings.copied;
        } catch {}
      });
      actions.append(playLink, copyBtn);
      card.append(title, desc, meta, actions);
      listEl.append(card);
    }
    if (hits.length > visibleLimit) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'button secondary';
      moreBtn.textContent = `${strings.showMore} (${Math.min(5, hits.length - visibleLimit)})`;
      moreBtn.addEventListener('click', () => {
        visibleLimit += 5;
        render();
      });
      listEl.append(moreBtn);
    }
  }

  searchEl?.addEventListener('input', () => { visibleLimit = 5; render(); });
  seasonEl?.addEventListener('change', () => { visibleLimit = 5; render(); });
  langBtn?.addEventListener('click', () => setTimeout(render, 0));
  render();

  fetch('/api/directory').then(async res => {
    if (!res.ok) throw new Error('dir');
    const data = await res.json();
    servers = Array.isArray(data?.servers) ? data.servers : [];
  }).catch(() => {
    failed = true;
  }).finally(() => {
    loaded = true;
    render();
  });
})();
