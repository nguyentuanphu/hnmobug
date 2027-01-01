(function (root) {
  'use strict';

  var INCIDENT_STRINGS = {
    en: {
      tabLabel: 'Incidents & Telemetry',
      title: 'Incident & Telemetry Dashboard (Owner Only)',
      subtitle: 'Deduped crash, network/protocol, gameplay bug, and security anomaly telemetry. Zero PII, zero Giftcode/Referral, zero Cash Shop/Revenue data.',
      catAll: 'All categories',
      cat_crash: 'Crash',
      cat_network_protocol: 'Network / Protocol',
      cat_gameplay_bug: 'Gameplay Bug',
      cat_security_anomaly: 'Security Anomaly',
      filterSeverity: 'Severity',
      filterVersion: 'Version',
      filterPlatform: 'OS / Platform',
      filterGpu: 'GPU',
      filterStatus: 'Status',
      all: 'All',
      stOpen: 'Open',
      stResolved: 'Resolved',
      stMuted: 'Muted',
      noIncidents: 'No incidents match the selected filters.',
      detailsBtn: 'Redacted Details',
      resolveBtn: 'Resolve',
      muteBtn: 'Mute',
      reopenBtn: 'Reopen',
      closeBtn: 'Close',
      modalTitle: 'Redacted Incident Details',
      refreshBtn: 'Refresh',
      langToggle: 'EN / VI',
      errGeneric: 'Failed to load incident telemetry.',
    },
    vi: {
      tabLabel: 'Sự cố & Telemetry',
      title: 'Bảng điều khiển Sự cố & Telemetry (Chỉ Owner)',
      subtitle: 'Tổng hợp lỗi crash, mạng/giao thức, lỗi gameplay và bất thường bảo mật. Không PII, không Giftcode/Giới thiệu, không Cash Shop/Doanh thu.',
      catAll: 'Tất cả nhóm',
      cat_crash: 'Crash',
      cat_network_protocol: 'Mạng / Giao thức',
      cat_gameplay_bug: 'Lỗi Gameplay',
      cat_security_anomaly: 'Bất thường Bảo mật',
      filterSeverity: 'Mức độ',
      filterVersion: 'Phiên bản',
      filterPlatform: 'Hệ điều hành',
      filterGpu: 'GPU',
      filterStatus: 'Trạng thái',
      all: 'Tất cả',
      stOpen: 'Đang mở',
      stResolved: 'Đã xử lý',
      stMuted: 'Đã tắt tiếng',
      noIncidents: 'Không có sự cố nào khớp bộ lọc.',
      detailsBtn: 'Chi tiết đã che PII',
      resolveBtn: 'Đánh dấu xong',
      muteBtn: 'Tắt tiếng',
      reopenBtn: 'Mở lại',
      closeBtn: 'Đóng',
      modalTitle: 'Chi tiết Sự cố (Đã che PII)',
      refreshBtn: 'Làm mới',
      langToggle: 'EN / VI',
      errGeneric: 'Không thể tải dữ liệu sự cố.',
    },
  };

  function getLang(overrideLang) {
    if (overrideLang === 'vi' || overrideLang === 'en') return overrideLang;
    try {
      if (typeof localStorage !== 'undefined') {
        var saved = localStorage.getItem('hnmo_console_lang');
        if (saved === 'vi' || saved === 'en') return saved;
      }
    } catch (_e) { /* ignore */ }
    if (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang === 'vi') return 'vi';
    return 'en';
  }

  function str(lang, key) {
    var dict = INCIDENT_STRINGS[lang === 'vi' ? 'vi' : 'en'];
    return dict[key] || INCIDENT_STRINGS.en[key] || key;
  }

  function filterIncidents(incidents, filters) {
    var list = Array.isArray(incidents) ? incidents : [];
    var f = filters || {};
    return list.filter(function (inc) {
      if (f.category && f.category !== 'all' && inc.category !== f.category) return false;
      if (f.severity && f.severity !== 'all' && inc.severity !== f.severity) return false;
      if (f.version && f.version !== 'all' && inc.version !== f.version) return false;
      if (f.platform && f.platform !== 'all' && inc.platform !== f.platform) return false;
      if (f.gpu && f.gpu !== 'all' && inc.gpu !== f.gpu) return false;
      if (f.status && f.status !== 'all' && inc.status !== f.status) return false;
      return true;
    });
  }

  function makeEl(doc, tag, attrs, children) {
    var node = doc.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'text') node.textContent = attrs[k];
        else if (k === 'class') node.className = attrs[k];
        else if (k === 'style') node.setAttribute('style', attrs[k]);
        else if (k === 'disabled') node.disabled = Boolean(attrs[k]);
        else node.setAttribute(k, String(attrs[k]));
      });
    }
    if (Array.isArray(children)) {
      children.forEach(function (c) {
        if (c !== null && c !== undefined) node.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
      });
    }
    return node;
  }

  function injectStyles(doc) {
    if (doc.getElementById('incident-console-styles')) return;
    var style = doc.createElement('style');
    style.id = 'incident-console-styles';
    style.textContent = [
      '.inc-wrap{display:grid;gap:14px;max-width:100%;box-sizing:border-box}',
      '.inc-card{border:1px solid rgba(128,128,128,.28);border-radius:10px;padding:14px;background:rgba(255,255,255,.03);box-sizing:border-box;min-width:0;max-width:100%;overflow-wrap:anywhere}',
      '.inc-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}',
      '.inc-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:10px}',
      '.inc-field{display:grid;gap:4px;font-size:13px;min-width:0;max-width:100%}',
      '.inc-field select{min-height:44px;padding:8px 10px;border-radius:8px;border:1px solid rgba(128,128,128,.35);box-sizing:border-box;width:100%;max-width:100%;text-overflow:ellipsis}',
      '.inc-btn{min-height:44px;padding:8px 12px;border-radius:8px;border:1px solid rgba(128,128,128,.35);cursor:pointer;font-weight:600;max-width:100%;white-space:normal;text-align:center}',
      '.inc-badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700}',
      '.inc-p0{background:#dc2626;color:#fff}',
      '.inc-p1{background:#d97706;color:#fff}',
      '.inc-p2{background:#2563eb;color:#fff}',
      '.inc-open{background:#2563eb;color:#fff}',
      '.inc-resolved{background:#16a34a;color:#fff}',
      '.inc-muted{background:#6b7280;color:#fff}',
      '.inc-table-wrap{overflow-x:auto;max-width:100%}',
      '.inc-table{width:100%;border-collapse:collapse;font-size:13px}',
      '.inc-table th,.inc-table td{padding:8px;border-bottom:1px solid rgba(128,128,128,.22);text-align:left;vertical-align:top}',
      '.inc-modal-bg{position:fixed;inset:0;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:16px;z-index:9999}',
      '.inc-modal{max-width:640px;width:100%;max-height:90vh;overflow:auto;background:#111827;color:#f9fafb;border-radius:12px;padding:16px;border:1px solid rgba(255,255,255,.18)}',
      '.inc-pre{max-height:260px;overflow:auto;padding:10px;border-radius:8px;background:rgba(0,0,0,.28);font-size:12px;white-space:pre-wrap;word-break:break-word}',
    ].join('\n');
    (doc.head || doc.documentElement).appendChild(style);
  }

  function renderIncidentsPanel(container, options) {
    var doc = container.ownerDocument || document;
    injectStyles(doc);
    var opts = options || {};
    var lang = getLang(opts.lang);
    var stateData = opts.initialState || null;
    var loadError = '';
    var filters = { category: 'all', severity: 'all', version: 'all', platform: 'all', gpu: 'all', status: 'all' };

    var requestApi = opts.api || function (action, body) {
      if (typeof root.api === 'function') return root.api(action, body);
      var base = typeof root.BASE === 'string' ? root.BASE : '';
      var init = body !== undefined
        ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Console': '1' }, body: JSON.stringify(body) }
        : { method: 'GET', credentials: 'same-origin', headers: { 'X-Console': '1' } };
      return fetch(base + '/api/' + action, init).then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok) throw new Error(d && d.error ? d.error : 'request_failed');
          return d;
        });
      });
    };

    function openDetailModal(inc) {
      var existing = doc.getElementById('inc-detail-modal');
      if (existing) existing.remove();
      var closeBtn = makeEl(doc, 'button', { type: 'button', class: 'inc-btn', text: str(lang, 'closeBtn') });
      var modal = makeEl(doc, 'div', { class: 'inc-modal' }, [
        makeEl(doc, 'div', { class: 'inc-row' }, [
          makeEl(doc, 'strong', { text: str(lang, 'modalTitle') + ' · ' + String(inc.code || '') }),
          closeBtn,
        ]),
        makeEl(doc, 'p', { text: inc.summaryRedacted || '', style: 'font-size:13px;margin:10px 0' }),
        makeEl(doc, 'pre', { class: 'inc-pre', text: JSON.stringify(inc.contextRedacted || {}, null, 2) }),
      ]);
      var backdrop = makeEl(doc, 'div', {
        id: 'inc-detail-modal',
        class: 'inc-modal-bg',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': str(lang, 'modalTitle'),
      }, [modal]);
      function close() { backdrop.remove(); doc.removeEventListener('keydown', onKey); }
      function onKey(e) { if (e.key === 'Escape') close(); }
      closeBtn.addEventListener('click', close);
      backdrop.addEventListener('click', function (e) { if (e.target === backdrop) close(); });
      doc.addEventListener('keydown', onKey);
      doc.body.appendChild(backdrop);
      closeBtn.focus();
    }

    function draw() {
      container.innerHTML = '';
      var data = stateData || { incidents: [], categoryCounts: { crash: 0, network_protocol: 0, gameplay_bug: 0, security_anomaly: 0 }, facets: { versions: [], platforms: [], gpus: [] } };
      var counts = data.categoryCounts || {};
      var facets = data.facets || { versions: [], platforms: [], gpus: [] };
      var rootWrap = makeEl(doc, 'div', { class: 'inc-wrap', 'data-testid': 'inc-dashboard' });

      var langBtn = makeEl(doc, 'button', { type: 'button', class: 'inc-btn', text: lang.toUpperCase() + ' · ' + str(lang, 'langToggle') });
      langBtn.addEventListener('click', function () { lang = lang === 'en' ? 'vi' : 'en'; draw(); });
      var refreshBtn = makeEl(doc, 'button', { type: 'button', class: 'inc-btn', text: str(lang, 'refreshBtn') });
      refreshBtn.addEventListener('click', reload);

      rootWrap.appendChild(makeEl(doc, 'div', { class: 'inc-card' }, [
        makeEl(doc, 'div', { class: 'inc-row' }, [
          makeEl(doc, 'div', {}, [
            makeEl(doc, 'h2', { text: str(lang, 'title'), style: 'margin:0 0 4px 0' }),
            makeEl(doc, 'p', { text: str(lang, 'subtitle'), style: 'margin:0;opacity:.85;font-size:13px' }),
          ]),
          makeEl(doc, 'div', { class: 'inc-row' }, [langBtn, refreshBtn]),
        ]),
        loadError ? makeEl(doc, 'p', { role: 'alert', style: 'margin:8px 0 0 0;color:#fca5a5;font-size:13px', text: loadError }) : null,
      ]));

      // 4 category summary cards
      var catCards = ['crash', 'network_protocol', 'gameplay_bug', 'security_anomaly'].map(function (cat) {
        return makeEl(doc, 'div', { class: 'inc-card', 'data-category-card': cat }, [
          makeEl(doc, 'div', { text: str(lang, 'cat_' + cat), style: 'font-size:12px;opacity:.85' }),
          makeEl(doc, 'strong', { text: String(counts[cat] || 0), style: 'font-size:20px' }),
        ]);
      });
      rootWrap.appendChild(makeEl(doc, 'div', { class: 'inc-grid' }, catCards));

      // Filters
      function makeFilterSelect(key, labelKey, items) {
        var sel = makeEl(doc, 'select', { 'data-filter': key }, [
          makeEl(doc, 'option', { value: 'all', text: str(lang, 'all') }),
        ].concat(items.map(function (item) {
          return makeEl(doc, 'option', { value: item.value, text: item.label });
        })));
        sel.value = filters[key];
        sel.addEventListener('change', function () { filters[key] = sel.value; draw(); });
        return makeEl(doc, 'label', { class: 'inc-field' }, [str(lang, labelKey), sel]);
      }

      var filterCard = makeEl(doc, 'div', { class: 'inc-card' }, [
        makeEl(doc, 'div', { class: 'inc-grid' }, [
          makeFilterSelect('category', 'catAll', [
            { value: 'crash', label: str(lang, 'cat_crash') },
            { value: 'network_protocol', label: str(lang, 'cat_network_protocol') },
            { value: 'gameplay_bug', label: str(lang, 'cat_gameplay_bug') },
            { value: 'security_anomaly', label: str(lang, 'cat_security_anomaly') },
          ]),
          makeFilterSelect('severity', 'filterSeverity', ['P0', 'P1', 'P2'].map(function (x) { return { value: x, label: x }; })),
          makeFilterSelect('version', 'filterVersion', (facets.versions || []).map(function (x) { return { value: x, label: x }; })),
          makeFilterSelect('platform', 'filterPlatform', (facets.platforms || []).map(function (x) { return { value: x, label: x }; })),
          makeFilterSelect('gpu', 'filterGpu', (facets.gpus || []).map(function (x) { return { value: x, label: x }; })),
          makeFilterSelect('status', 'filterStatus', [
            { value: 'open', label: str(lang, 'stOpen') },
            { value: 'resolved', label: str(lang, 'stResolved') },
            { value: 'muted', label: str(lang, 'stMuted') },
          ]),
        ]),
      ]);
      rootWrap.appendChild(filterCard);

      var filtered = filterIncidents(data.incidents, filters);
      var tableCard = makeEl(doc, 'div', { class: 'inc-card' });
      if (filtered.length === 0) {
        tableCard.appendChild(makeEl(doc, 'p', { text: str(lang, 'noIncidents'), style: 'margin:0;opacity:.8' }));
      } else {
        var tbody = makeEl(doc, 'tbody');
        filtered.forEach(function (inc) {
          var sevClass = 'inc-' + String(inc.severity || 'P2').toLowerCase();
          var stClass = 'inc-' + String(inc.status || 'open');
          var stLabel = str(lang, inc.status === 'resolved' ? 'stResolved' : inc.status === 'muted' ? 'stMuted' : 'stOpen');

          var detailsBtn = makeEl(doc, 'button', { type: 'button', class: 'inc-btn', text: str(lang, 'detailsBtn') });
          detailsBtn.addEventListener('click', function () { openDetailModal(inc); });

          var actionBtns = [detailsBtn];
          if (inc.status !== 'resolved') {
            var resBtn = makeEl(doc, 'button', { type: 'button', class: 'inc-btn', text: str(lang, 'resolveBtn') });
            resBtn.addEventListener('click', function () { requestApi('incidents-action', { errorFingerprint: inc.errorFingerprint, op: 'resolve' }).then(reload); });
            actionBtns.push(resBtn);
          }
          if (inc.status !== 'muted') {
            var muteBtn = makeEl(doc, 'button', { type: 'button', class: 'inc-btn', text: str(lang, 'muteBtn') });
            muteBtn.addEventListener('click', function () { requestApi('incidents-action', { errorFingerprint: inc.errorFingerprint, op: 'mute' }).then(reload); });
            actionBtns.push(muteBtn);
          }
          if (inc.status !== 'open') {
            var reopenBtn = makeEl(doc, 'button', { type: 'button', class: 'inc-btn', text: str(lang, 'reopenBtn') });
            reopenBtn.addEventListener('click', function () { requestApi('incidents-action', { errorFingerprint: inc.errorFingerprint, op: 'reopen' }).then(reload); });
            actionBtns.push(reopenBtn);
          }

          tbody.appendChild(makeEl(doc, 'tr', {}, [
            makeEl(doc, 'td', {}, [
              makeEl(doc, 'span', { class: 'inc-badge ' + sevClass, text: inc.severity || 'P2' }),
              ' ',
              makeEl(doc, 'strong', { text: str(lang, 'cat_' + (inc.category || 'gameplay_bug')) }),
              makeEl(doc, 'div', { text: inc.code || '', style: 'font-size:12px;opacity:.8' }),
            ]),
            makeEl(doc, 'td', { text: String(inc.occurrenceCount || 1) + 'x' }),
            makeEl(doc, 'td', { text: [inc.version, inc.platform, inc.gpu].filter(Boolean).join(' · ') }),
            makeEl(doc, 'td', {}, [makeEl(doc, 'span', { class: 'inc-badge ' + stClass, text: stLabel })]),
            makeEl(doc, 'td', {}, [makeEl(doc, 'div', { class: 'inc-row' }, actionBtns)]),
          ]));
        });
        tableCard.appendChild(makeEl(doc, 'div', { class: 'inc-table-wrap' }, [
          makeEl(doc, 'table', { class: 'inc-table' }, [
            makeEl(doc, 'thead', {}, [
              makeEl(doc, 'tr', {}, [
                makeEl(doc, 'th', { text: 'Incident' }),
                makeEl(doc, 'th', { text: 'Hits' }),
                makeEl(doc, 'th', { text: 'Version / OS / GPU' }),
                makeEl(doc, 'th', { text: 'Status' }),
                makeEl(doc, 'th', { text: 'Actions' }),
              ]),
            ]),
            tbody,
          ]),
        ]));
      }
      rootWrap.appendChild(tableCard);
      container.appendChild(rootWrap);
    }

    function reload() {
      return requestApi('incidents').then(function (res) {
        loadError = '';
        stateData = res;
        draw();
      }).catch(function (err) {
        loadError = err && err.message ? err.message : str(lang, 'errGeneric');
        draw();
      });
    }

    if (stateData) draw();
    else { draw(); reload(); }

    return { reload: reload, draw: draw };
  }

  function mountIntoHubConsole() {
    if (typeof document === 'undefined') return;
    var tabsEl = document.getElementById('tabs');
    var viewEl = document.getElementById('view');
    var viewTitleEl = document.getElementById('view-title');
    var menuEl = document.getElementById('menu');
    if (!tabsEl || !viewEl || !viewTitleEl) return;
    if (tabsEl.querySelector('[data-tab="incidents"]')) return;

    var tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.setAttribute('data-tab', 'incidents');
    tabBtn.setAttribute('aria-pressed', 'false');
    tabBtn.textContent = str(getLang(), 'tabLabel');

    var logoutBtn = tabsEl.querySelector('.tabs-logout');
    if (logoutBtn) tabsEl.insertBefore(tabBtn, logoutBtn);
    else tabsEl.appendChild(tabBtn);

    tabBtn.addEventListener('click', function () {
      var buttons = tabsEl.querySelectorAll('button');
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].setAttribute('aria-pressed', buttons[i] === tabBtn ? 'true' : 'false');
      }
      if (menuEl) menuEl.setAttribute('aria-expanded', 'false');
      viewTitleEl.textContent = str(getLang(), 'tabLabel');
      viewEl.innerHTML = '';
      renderIncidentsPanel(viewEl, {});
    });
    tabsEl.addEventListener('click', function (e) {
      if (e.target && e.target !== tabBtn && e.target.tagName === 'BUTTON') {
        tabBtn.setAttribute('aria-pressed', 'false');
      }
    });
  }

  var apiObj = {
    INCIDENT_STRINGS: INCIDENT_STRINGS,
    filterIncidents: filterIncidents,
    renderIncidentsPanel: renderIncidentsPanel,
    mountIntoHubConsole: mountIntoHubConsole,
  };

  root.HnmoIncidentsConsole = apiObj;
  if (typeof module !== 'undefined' && module.exports) module.exports = apiObj;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountIntoHubConsole);
    else mountIntoHubConsole();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
