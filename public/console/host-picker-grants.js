(function (root) {
  'use strict';

  var GRANTABLE_FEATURES = [
    { key: 'autoplay_human_loop', labelEn: 'Human-Like AutoPlay Loop', labelVi: 'AutoPlay Giống Người' },
    { key: 'smart_bots_v2', labelEn: 'Smart Bots v2', labelVi: 'Bot Thông minh v2' },
    { key: 'mobile_afk_companion', labelEn: 'Mobile AFK Companion', labelVi: 'Trợ lý AFK Di động' },
  ];

  var GRANTS_STRINGS = {
    en: {
      tabLabel: 'Per-Host Test Grants',
      title: 'Per-Host Test Grants (Host-Picker)',
      subtitle: 'Grant Ed25519-signed feature access to individual hosts even while global switches stay OFF. Supports finite TTL or permanent grants and instant revoke.',
      hostPickerLabel: 'Select Registered Host (name, Google email, or ID)',
      hostSearchLabel: 'Search Host Name / Google Email',
      hostSearchPlaceholder: 'Type server name, Gmail, or HostId…',
      hostPickerManual: 'Enter manually…',
      hostIdLabel: 'Target HostId, Name, or Google Email',
      featuresLabel: 'Features to Grant',
      ttlLabel: 'Grant Duration',
      ttl7d: '7 days (Test Pilot)',
      ttl30d: '30 days (Extended Pilot)',
      ttlPerm: 'Permanent (Rolling Sync)',
      issueBtn: 'Issue Signed Host Grant',
      issuedOk: 'Signed per-host grant issued.',
      grantsTitle: 'Active Per-Host Grants',
      noGrants: 'No per-host test grants issued yet.',
      revokeBtn: 'Revoke',
      revokedOk: 'Host grant revoked.',
      refreshBtn: 'Refresh',
      langToggle: 'EN / VI',
      errGeneric: 'Action failed. Please select a host and at least one feature.',
      errAmbiguous: 'Multiple servers matched that name or Google account. Please choose the exact host below.',
      errNotFound: 'No registered host matched. Please select one from the list or enter a 16-character Host ID.',
      chooseHostTitle: 'Multiple matching hosts found — pick one:',
    },
    vi: {
      tabLabel: 'Cấp quyền Host',
      title: 'Cấp quyền Thử nghiệm Theo Host (Host-Picker)',
      subtitle: 'Cấp quyền ký Ed25519 cho từng host riêng lẻ ngay cả khi công tắc tổng đang TẮT. Hỗ trợ thời hạn TTL hoặc vĩnh viễn và thu hồi tức thì.',
      hostPickerLabel: 'Chọn Máy chủ (tên server, email Google, hoặc ID)',
      hostSearchLabel: 'Tìm theo Tên Server / Email Google',
      hostSearchPlaceholder: 'Nhập tên server, Gmail, hoặc HostId…',
      hostPickerManual: 'Nhập thủ công…',
      hostIdLabel: 'HostId, Tên Server, hoặc Email Google',
      featuresLabel: 'Tính năng được cấp',
      ttlLabel: 'Thời hạn cấp quyền',
      ttl7d: '7 ngày (Thử nghiệm)',
      ttl30d: '30 ngày (Mở rộng)',
      ttlPerm: 'Vĩnh viễn (Tự gia hạn khi đồng bộ)',
      issueBtn: 'Cấp Quyền Ký Số',
      issuedOk: 'Đã cấp quyền ký số cho host.',
      grantsTitle: 'Danh sách Quyền Theo Host',
      noGrants: 'Chưa có quyền thử nghiệm nào.',
      revokeBtn: 'Thu hồi',
      revokedOk: 'Đã thu hồi quyền của host.',
      refreshBtn: 'Làm mới',
      langToggle: 'EN / VI',
      errGeneric: 'Thao tác thất bại. Vui lòng chọn máy chủ và ít nhất một tính năng.',
      errAmbiguous: 'Có nhiều máy chủ trùng tên hoặc cùng tài khoản Google. Vui lòng chọn đúng máy chủ bên dưới.',
      errNotFound: 'Không tìm thấy máy chủ khớp. Vui lòng chọn từ danh sách hoặc nhập Host ID 16 ký tự.',
      chooseHostTitle: 'Tìm thấy nhiều máy chủ trùng — vui lòng chọn một:',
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
    var dict = GRANTS_STRINGS[lang === 'vi' ? 'vi' : 'en'];
    return dict[key] || GRANTS_STRINGS.en[key] || key;
  }

  function makeEl(doc, tag, attrs, children) {
    var node = doc.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'text') node.textContent = attrs[k];
        else if (k === 'class') node.className = attrs[k];
        else if (k === 'style') node.setAttribute('style', attrs[k]);
        else if (k === 'checked') node.checked = Boolean(attrs[k]);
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
    if (doc.getElementById('hpg-grants-styles')) return;
    var style = doc.createElement('style');
    style.id = 'hpg-grants-styles';
    style.textContent = [
      '.hpg-wrap{display:grid;gap:14px;max-width:100%;box-sizing:border-box}',
      '.hpg-card{border:1px solid rgba(128,128,128,.28);border-radius:10px;padding:14px;background:rgba(255,255,255,.03);box-sizing:border-box}',
      '.hpg-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}',
      '.hpg-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:10px}',
      '.hpg-field{display:grid;gap:4px;font-size:13px}',
      '.hpg-field input,.hpg-field select{min-height:44px;padding:8px 10px;border-radius:8px;border:1px solid rgba(128,128,128,.35);box-sizing:border-box;width:100%}',
      '.hpg-btn{min-height:44px;padding:8px 14px;border-radius:8px;border:1px solid rgba(128,128,128,.35);cursor:pointer;font-weight:600}',
      '.hpg-btn-primary{background:#2563eb;color:#fff;border-color:#2563eb}',
      '.hpg-btn-danger{background:#dc2626;color:#fff;border-color:#dc2626}',
      '.hpg-table-wrap{overflow-x:auto;max-width:100%}',
      '.hpg-table{width:100%;border-collapse:collapse;font-size:13px}',
      '.hpg-table th,.hpg-table td{padding:8px;border-bottom:1px solid rgba(128,128,128,.22);text-align:left;vertical-align:top}',
    ].join('\n');
    (doc.head || doc.documentElement).appendChild(style);
  }

  function renderHostGrantsPanel(container, options) {
    var doc = container.ownerDocument || document;
    injectStyles(doc);
    var opts = options || {};
    var lang = getLang(opts.lang);
    var registeredHosts = Array.isArray(opts.initialHosts) ? opts.initialHosts : [];
    var grants = Array.isArray(opts.initialGrants) ? opts.initialGrants : [];
    var ambiguousMatches = [];
    var pendingTargetText = '';
    var statusMsg = '';
    var loadError = '';

    var requestApi = opts.api || function (action, body) {
      if (typeof root.api === 'function') return root.api(action, body);
      var base = typeof root.BASE === 'string' ? root.BASE : '';
      var init = body !== undefined
        ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Console': '1' }, body: JSON.stringify(body) }
        : { method: 'GET', credentials: 'same-origin', headers: { 'X-Console': '1' } };
      return fetch(base + '/api/' + action, init).then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok) {
            var msg = (d && (lang === 'vi' ? d.errorVi : d.errorEn)) || (d && (d.errorEn || d.errorVi)) || str(lang, 'errGeneric');
            throw new Error(msg);
          }
          return d;
        });
      });
    };

    function draw() {
      container.innerHTML = '';
      var rootWrap = makeEl(doc, 'div', { class: 'hpg-wrap', 'data-testid': 'hpg-grants-panel' });

      var langBtn = makeEl(doc, 'button', { type: 'button', class: 'hpg-btn', text: lang.toUpperCase() + ' · ' + str(lang, 'langToggle') });
      langBtn.addEventListener('click', function () { lang = lang === 'en' ? 'vi' : 'en'; draw(); });
      var refreshBtn = makeEl(doc, 'button', { type: 'button', class: 'hpg-btn', text: str(lang, 'refreshBtn') });
      refreshBtn.addEventListener('click', reload);

      rootWrap.appendChild(makeEl(doc, 'div', { class: 'hpg-card' }, [
        makeEl(doc, 'div', { class: 'hpg-row' }, [
          makeEl(doc, 'div', {}, [
            makeEl(doc, 'h2', { text: str(lang, 'title'), style: 'margin:0 0 4px 0' }),
            makeEl(doc, 'p', { text: str(lang, 'subtitle'), style: 'margin:0;opacity:.85;font-size:13px' }),
          ]),
          makeEl(doc, 'div', { class: 'hpg-row' }, [langBtn, refreshBtn]),
        ]),
        loadError ? makeEl(doc, 'p', { role: 'alert', style: 'margin:8px 0 0 0;color:#fca5a5;font-size:13px', text: loadError }) : null,
        statusMsg ? makeEl(doc, 'p', { role: 'status', style: 'margin:8px 0 0 0;font-size:13px', text: statusMsg }) : null,
      ]));

      // Host-Picker (by host name, Google email, or HostId) + Grant Form
      var searchQuery = '';
      var searchInput = makeEl(doc, 'input', {
        type: 'search',
        placeholder: str(lang, 'hostSearchPlaceholder'),
        'data-testid': 'hpg-host-search',
      });
      var hostPickerSelect = makeEl(doc, 'select', { 'data-testid': 'hpg-host-picker' });
      var hostIdInput = makeEl(doc, 'input', { type: 'text', required: 'true', placeholder: 'HNMO-SG-01, host@gmail.com, or 16-hex', 'data-testid': 'hpg-hostid', value: pendingTargetText });

      function rebuildHostOptions() {
        var q = searchQuery.trim().toLowerCase();
        hostPickerSelect.innerHTML = '';
        hostPickerSelect.appendChild(makeEl(doc, 'option', { value: '', text: str(lang, 'hostPickerManual') }));
        registeredHosts.filter(function (h) {
          if (!q) return true;
          var hay = [h.serverName, h.ownerEmail, h.machineId, h.hostId].map(function (v) { return String(v || '').toLowerCase(); }).join(' ');
          return hay.indexOf(q) >= 0;
        }).forEach(function (h) {
          var id = String(h.machineId || h.hostId || '');
          var label = (h.serverName || id || 'Host')
            + (h.ownerEmail ? ' · ' + String(h.ownerEmail) : '')
            + ' (' + id + ') · ' + String(h.status || 'offline');
          hostPickerSelect.appendChild(makeEl(doc, 'option', { value: id, text: label }));
        });
      }
      rebuildHostOptions();
      searchInput.addEventListener('input', function () {
        searchQuery = searchInput.value || '';
        rebuildHostOptions();
      });
      hostPickerSelect.addEventListener('change', function () {
        if (hostPickerSelect.value) hostIdInput.value = hostPickerSelect.value;
      });

      function resolveHostTarget(rawTarget) {
        var val = String(rawTarget || '').trim();
        var lower = val.toLowerCase();
        if (/^[0-9a-f]{16}$/.test(lower)) return { ok: true, hostId: lower };
        var matches = registeredHosts.filter(function (h) {
          return String(h.serverName || '').trim().toLowerCase() === lower
            || String(h.ownerEmail || '').trim().toLowerCase() === lower
            || String(h.machineId || h.hostId || '').trim().toLowerCase() === lower;
        });
        if (matches.length === 1) {
          return { ok: true, hostId: String(matches[0].machineId || matches[0].hostId || '').toLowerCase() };
        }
        if (matches.length > 1) {
          return { ok: false, reason: 'ambiguous', matches: matches };
        }
        return { ok: false, reason: 'not_found', matches: [] };
      }

      var ttlSelect = makeEl(doc, 'select', { 'data-testid': 'hpg-ttl' }, [
        makeEl(doc, 'option', { value: '7d', text: str(lang, 'ttl7d') }),
        makeEl(doc, 'option', { value: '30d', text: str(lang, 'ttl30d') }),
        makeEl(doc, 'option', { value: 'permanent', text: str(lang, 'ttlPerm') }),
      ]);

      var featureBoxes = GRANTABLE_FEATURES.map(function (f) {
        var cb = makeEl(doc, 'input', { type: 'checkbox', value: f.key, checked: false, 'data-grant-feature': f.key, style: 'width:20px;min-height:20px' });
        return { key: f.key, cb: cb, label: makeEl(doc, 'label', { style: 'display:flex;gap:8px;align-items:center;min-height:44px;font-size:13px' }, [cb, lang === 'vi' ? f.labelVi : f.labelEn]) };
      });

      var disambigBox = ambiguousMatches.length > 1
        ? makeEl(doc, 'div', { class: 'hpg-card', 'data-testid': 'hpg-disambiguate-list', style: 'border-color:#f59e0b' }, [
            makeEl(doc, 'strong', { text: str(lang, 'chooseHostTitle'), style: 'display:block;margin-bottom:8px;font-size:13px' }),
            makeEl(doc, 'div', { class: 'hpg-row' }, ambiguousMatches.map(function (m) {
              var mid = String(m.machineId || m.hostId || '').toLowerCase();
              var label = (m.serverName || mid) + (m.ownerEmail ? ' · ' + m.ownerEmail : '') + ' (' + mid + ')';
              var pickBtn = makeEl(doc, 'button', { type: 'button', class: 'hpg-btn', 'data-pick-host': mid, text: label });
              pickBtn.addEventListener('click', function () {
                pendingTargetText = mid;
                ambiguousMatches = [];
                loadError = '';
                draw();
              });
              return pickBtn;
            })),
          ])
        : null;

      var issueBtn = makeEl(doc, 'button', { type: 'submit', class: 'hpg-btn hpg-btn-primary', 'data-testid': 'hpg-issue-btn', text: str(lang, 'issueBtn') });
      var form = makeEl(doc, 'form', { class: 'hpg-card' }, [
        makeEl(doc, 'div', { class: 'hpg-grid' }, [
          makeEl(doc, 'label', { class: 'hpg-field' }, [str(lang, 'hostSearchLabel'), searchInput]),
          makeEl(doc, 'label', { class: 'hpg-field' }, [str(lang, 'hostPickerLabel'), hostPickerSelect]),
          makeEl(doc, 'label', { class: 'hpg-field' }, [str(lang, 'hostIdLabel'), hostIdInput]),
          makeEl(doc, 'label', { class: 'hpg-field' }, [str(lang, 'ttlLabel'), ttlSelect]),
        ]),
        disambigBox,
        makeEl(doc, 'div', { style: 'margin:10px 0' }, [
          makeEl(doc, 'strong', { text: str(lang, 'featuresLabel'), style: 'font-size:13px' }),
          makeEl(doc, 'div', { class: 'hpg-grid' }, featureBoxes.map(function (x) { return x.label; })),
        ]),
        issueBtn,
      ]);

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        pendingTargetText = hostIdInput.value || '';
        var chosenFeatures = featureBoxes.filter(function (x) { return x.cb.checked; }).map(function (x) { return x.key; });
        var resolved = resolveHostTarget(pendingTargetText);
        if (!resolved.ok) {
          ambiguousMatches = resolved.matches || [];
          loadError = resolved.reason === 'ambiguous' ? str(lang, 'errAmbiguous') : str(lang, 'errNotFound');
          draw();
          return;
        }
        ambiguousMatches = [];
        if (chosenFeatures.length === 0) {
          loadError = str(lang, 'errGeneric');
          draw();
          return;
        }
        issueBtn.disabled = true;
        requestApi('host-features', {
          op: 'grant',
          hostId: resolved.hostId,
          featureKeys: chosenFeatures,
          permanent: ttlSelect.value === 'permanent',
          ttl: ttlSelect.value,
        }).then(function () {
          loadError = '';
          pendingTargetText = '';
          statusMsg = str(lang, 'issuedOk');
          return reload();
        }).catch(function (err) {
          loadError = err && err.message ? err.message : str(lang, 'errGeneric');
          draw();
        }).finally(function () { issueBtn.disabled = false; });
      });
      rootWrap.appendChild(form);

      // Grants Table (one row per host + feature so each has its own expiry & named revoke)
      var flatRows = [];
      grants.forEach(function (g) {
        if (g && g.perFeature && typeof g.perFeature === 'object') {
          Object.keys(g.perFeature).sort().forEach(function (fk) {
            var fe = g.perFeature[fk];
            flatRows.push({
              hostId: g.hostId,
              featureKey: fk,
              permanent: Boolean(fe && fe.permanent),
              expiresAtUtc: fe ? fe.expiresAtUtc : null,
            });
          });
        } else if (g && Array.isArray(g.featureKeys)) {
          g.featureKeys.forEach(function (fk) {
            flatRows.push({
              hostId: g.hostId,
              featureKey: fk,
              permanent: Boolean(g.permanent),
              expiresAtUtc: g.expiresAtUtc || null,
            });
          });
        }
      });

      var gCard = makeEl(doc, 'div', { class: 'hpg-card' }, [
        makeEl(doc, 'h3', { text: str(lang, 'grantsTitle') + ' (' + flatRows.length + ')', style: 'margin:0 0 10px 0' }),
      ]);
      if (flatRows.length === 0) {
        gCard.appendChild(makeEl(doc, 'p', { text: str(lang, 'noGrants'), style: 'margin:0;opacity:.8' }));
      } else {
        var tbody = makeEl(doc, 'tbody');
        flatRows.forEach(function (row) {
          var meta = GRANTABLE_FEATURES.find(function (f) { return f.key === row.featureKey; });
          var fLabel = meta ? (lang === 'vi' ? meta.labelVi : meta.labelEn) : row.featureKey;
          var revBtn = makeEl(doc, 'button', {
            type: 'button',
            class: 'hpg-btn hpg-btn-danger',
            'data-revoke-grant': row.hostId,
            'data-revoke-feature': row.featureKey,
            text: str(lang, 'revokeBtn') + ': ' + fLabel,
          });
          revBtn.addEventListener('click', function () {
            requestApi('host-features', { op: 'revoke', hostId: row.hostId, featureKey: row.featureKey }).then(function () {
              statusMsg = str(lang, 'revokedOk');
              return reload();
            }).catch(function (err) {
              loadError = err && err.message ? err.message : str(lang, 'errGeneric');
              draw();
            });
          });
          tbody.appendChild(makeEl(doc, 'tr', {}, [
            makeEl(doc, 'td', { text: String(row.hostId || '') }),
            makeEl(doc, 'td', { text: fLabel + ' (' + row.featureKey + ')' }),
            makeEl(doc, 'td', { text: row.permanent ? 'Permanent' : String(row.expiresAtUtc || '') }),
            makeEl(doc, 'td', {}, [revBtn]),
          ]));
        });
        gCard.appendChild(makeEl(doc, 'div', { class: 'hpg-table-wrap' }, [
          makeEl(doc, 'table', { class: 'hpg-table' }, [
            makeEl(doc, 'thead', {}, [
              makeEl(doc, 'tr', {}, [
                makeEl(doc, 'th', { text: 'HostId' }),
                makeEl(doc, 'th', { text: 'Features' }),
                makeEl(doc, 'th', { text: 'Expiry' }),
                makeEl(doc, 'th', { text: 'Action' }),
              ]),
            ]),
            tbody,
          ]),
        ]));
      }
      rootWrap.appendChild(gCard);
      container.appendChild(rootWrap);
    }

    function reload() {
      return Promise.all([
        typeof fetch === 'function'
          ? fetch('/api/console/host-picker', { credentials: 'same-origin', headers: { 'X-Console': '1' } })
              .then(function (r) { return r.ok ? r.json() : null; })
              .catch(function () { return null; })
          : Promise.resolve(null),
        requestApi('features').catch(function () { return null; }),
      ]).then(function (results) {
        loadError = '';
        if (results[0] && Array.isArray(results[0].hosts)) registeredHosts = results[0].hosts;
        if (results[1] && Array.isArray(results[1].grants)) grants = results[1].grants;
        draw();
      }).catch(function (err) {
        loadError = err && err.message ? err.message : str(lang, 'errGeneric');
        draw();
      });
    }

    draw();
    if (!opts.initialHosts && !opts.initialGrants) reload();
    return { reload: reload, draw: draw };
  }

  function mountIntoHubConsole() {
    if (typeof document === 'undefined') return;
    var tabsEl = document.getElementById('tabs');
    var viewEl = document.getElementById('view');
    var viewTitleEl = document.getElementById('view-title');
    var menuEl = document.getElementById('menu');
    if (!tabsEl || !viewEl || !viewTitleEl) return;
    if (tabsEl.querySelector('[data-tab="host-grants"]')) return;

    var tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.setAttribute('data-tab', 'host-grants');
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
      renderHostGrantsPanel(viewEl, {});
    });
    tabsEl.addEventListener('click', function (e) {
      if (e.target && e.target !== tabBtn && e.target.tagName === 'BUTTON') {
        tabBtn.setAttribute('aria-pressed', 'false');
      }
    });
  }

  var apiObj = {
    GRANTABLE_FEATURES: GRANTABLE_FEATURES,
    GRANTS_STRINGS: GRANTS_STRINGS,
    renderHostGrantsPanel: renderHostGrantsPanel,
    mountIntoHubConsole: mountIntoHubConsole,
  };

  root.HnmoHostPickerGrantsConsole = apiObj;
  if (typeof module !== 'undefined' && module.exports) module.exports = apiObj;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountIntoHubConsole);
    else mountIntoHubConsole();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
