// Fetches GET /api/directory and renders public servers with hnmo.au/j/:code short links.
(() => {
  const listEl = document.getElementById('dir-list');
  const statusEl = document.getElementById('dir-status');
  const searchEl = document.getElementById('dir-search');
  const seasonEl = document.getElementById('dir-season');
  const regionEl = document.getElementById('dir-region');
  const langBtn = document.querySelector('[data-language]');

  const copy = {
    en: {
      loading: 'Loading public servers…',
      empty: 'No public servers are listed right now.',
      error: 'Could not load the server directory. Please try again.',
      play: 'Play Web',
      openClient: 'Open in Client',
      copy: 'Copy short link',
      copied: 'Copied',
      players: 'players online',
      lastHeard: 'Last heard',
      searchPlaceholder: 'Search server name or region…',
      allSeasons: 'All seasons',
      allRegions: 'All regions',
      showMore: 'Show more',
      tierOwnerVerified: 'Verified host',
      tierAccountLinked: 'Account linked',
      tierUnverified: 'Unverified',
      tierTooltipVerified: 'Confirms the host account link and public endpoint at review time, not gameplay fairness or endorsement by HNMO.',
      tierTooltipLinked: 'Host linked an active HNMO account to this server.',
      tierTooltipUnverified: 'Unlinked listing; no account verification.',
    },
    vi: {
      loading: 'Đang tải danh sách server công khai…',
      empty: 'Hiện chưa có server công khai nào đang liệt kê.',
      error: 'Không tải được danh sách server. Vui lòng thử lại.',
      play: 'Chơi Web',
      openClient: 'Mở bằng Client',
      copy: 'Chép link ngắn',
      copied: 'Đã chép',
      players: 'người đang chơi',
      lastHeard: 'Tín hiệu gần nhất',
      searchPlaceholder: 'Tìm tên server hoặc khu vực…',
      allSeasons: 'Tất cả Season',
      allRegions: 'Tất cả khu vực',
      showMore: 'Xem thêm',
      tierOwnerVerified: 'Chủ server đã xác minh',
      tierAccountLinked: 'Đã liên kết tài khoản',
      tierUnverified: 'Chưa xác minh',
      tierTooltipVerified: 'Xác nhận liên kết tài khoản và điểm kết nối tại thời điểm kiểm tra, không bảo đảm công bằng trong game hay chứng thực từ HNMO.',
      tierTooltipLinked: 'Chủ server đã liên kết tài khoản HNMO đang hoạt động.',
      tierTooltipUnverified: 'Danh sách chưa liên kết tài khoản xác minh.',
    },
  };

  let servers = [];
  let loaded = false;
  let failed = false;
  let visibleLimit = 5;

  const lang = () => (document.documentElement.lang === 'vi' ? 'vi' : 'en');

  function syncRegions(strings) {
    if (!regionEl) return;
    const prev = regionEl.value;
    const regions = Array.from(new Set(servers.map(s => (s.region || '').trim()).filter(Boolean))).sort();
    regionEl.replaceChildren();
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = strings.allRegions;
    regionEl.append(allOpt);
    for (const r of regions) {
      const opt = document.createElement('option');
      opt.value = r;
      opt.textContent = r;
      regionEl.append(opt);
    }
    if (regions.includes(prev)) regionEl.value = prev;
  }

  function formatLastHeard(iso, l) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString(l === 'vi' ? 'vi-VN' : 'en-AU', { dateStyle: 'short', timeStyle: 'short' });
  }

  function render() {
    const l = lang();
    const strings = copy[l];
    if (searchEl) searchEl.placeholder = strings.searchPlaceholder;
    const allOpt = seasonEl?.querySelector('option[value=""]');
    if (allOpt) allOpt.textContent = strings.allSeasons;
    syncRegions(strings);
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
    const reg = regionEl?.value || '';
    const hits = servers.filter(item => {
      if (s && !(item.seasons || []).includes(s)) return false;
      if (reg && (item.region || '').trim() !== reg) return false;
      if (q && !`${item.name} ${item.region} ${item.description}`.toLowerCase().includes(q)) return false;
      return true;
    });

    statusEl.textContent = hits.length ? '' : strings.empty;
    listEl.replaceChildren();
    for (const item of hits.slice(0, visibleLimit)) {
      const card = document.createElement('article');
      const title = document.createElement('h2');
      title.textContent = item.name;
      const tier = item.verificationTier || 'unverified';
      const badge = document.createElement('span');
      badge.style.cssText = 'display:inline-block;margin-bottom:.35rem;padding:.15rem .5rem;border-radius:.25rem;font-size:.8rem;border:1px solid var(--line)';
      if (tier === 'owner-verified') {
        badge.textContent = strings.tierOwnerVerified;
        badge.title = strings.tierTooltipVerified;
        badge.style.borderColor = '#4caf50';
      } else if (tier === 'account-linked') {
        badge.textContent = strings.tierAccountLinked;
        badge.title = strings.tierTooltipLinked;
      } else {
        badge.textContent = strings.tierUnverified;
        badge.title = strings.tierTooltipUnverified;
        badge.style.color = 'var(--muted)';
      }
      const desc = document.createElement('p');
      desc.textContent = item.description || '';
      const meta = document.createElement('p');
      meta.style.color = 'var(--muted)';
      meta.textContent = `${(item.seasons || []).join(' · ').toUpperCase()} · ${item.onlinePlayers}/${item.maxPlayers} ${strings.players} · ${item.region} · ${strings.lastHeard}: ${formatLastHeard(item.lastHeartbeatAt || item.updatedAt, l)}`;
      const shortPath = `/j/${encodeURIComponent(item.code)}`;
      const actions = document.createElement('div');
      actions.className = 'actions';
      const playLink = document.createElement('a');
      playLink.className = 'button primary';
      playLink.href = shortPath;
      playLink.style.minHeight = '44px';
      playLink.textContent = strings.play;
      // The launcher opens a link only with a host; it asks the website for the port and the realms.
      let clientLink = null;
      try {
        if (item.connectUrl) {
          const website = new URL(item.connectUrl);
          const joinParams = new URLSearchParams({ host: website.hostname, name: String(item.name || website.hostname), url: website.origin });
          if (item.seasons?.length) joinParams.set('season', item.seasons[0]);
          clientLink = document.createElement('a');
          clientLink.className = 'button secondary';
          clientLink.href = `hnmo://join?${joinParams.toString()}`;
          clientLink.style.minHeight = '44px';
          clientLink.textContent = strings.openClient;
        }
      } catch {}
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'button secondary';
      copyBtn.style.minHeight = '44px';
      copyBtn.textContent = strings.copy;
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(location.origin + shortPath);
          copyBtn.textContent = strings.copied;
        } catch {}
      });
      if (clientLink) actions.append(playLink, clientLink, copyBtn);
      else actions.append(playLink, copyBtn);
      card.append(title, badge, desc, meta, actions);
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
  regionEl?.addEventListener('change', () => { visibleLimit = 5; render(); });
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
