(function (root) {
  'use strict';

  var CANARY_STRINGS = {
    en: {
      tabLabel: 'Canary Release',
      title: 'Staged Release & Canary Testers',
      subtitle: 'Manage Staged (Canary Only) vs Public releases, Google-linked tester allowlists, instant lease revocation, and PII-free download audit logs.',
      bannerStaged: 'STAGED (CANARY ONLY)',
      bannerPublic: 'PUBLIC RELEASE',
      bannerNone: 'NO STAGED PILOT',
      stagedTag: 'Staged tag',
      publicTag: 'Public tag',
      promoteBtn: 'Promote Staged -> Public',
      promoteModalTitle: 'Confirm Promote Staged -> Public',
      promoteModalBody: 'Promote staged canary release {tag} to the public release channel for all hosts?',
      confirmPromote: 'Yes, Promote to Public',
      cancel: 'Cancel',
      promotedOk: 'Promoted staged release to public.',
      assignTitle: 'Assign Canary Tester (Google-Linked Host)',
      machineIdLabel: 'Target MachineId (16-hex)',
      emailLabel: 'Google Account Email (optional verification)',
      addTesterBtn: 'Add Canary Tester',
      allowlistTitle: 'Canary Tester Allowlist',
      noTesters: 'No canary testers assigned.',
      copyBtn: 'Copy',
      copied: 'Copied!',
      removeBtn: 'Remove',
      revokeBtn: 'Revoke Lease',
      statusActive: 'Active',
      statusRevoked: 'Lease Revoked',
      auditTitle: 'PII-Free Canary Download Audit (audit/canary-downloads)',
      noAudit: 'No canary download audit entries yet.',
      refreshBtn: 'Refresh',
      langToggle: 'EN / VI',
      hostPickerLabel: 'Registered Host (auto-fill)',
      hostPickerManual: 'Enter manually…',
      errGeneric: 'Action failed. Check inputs and try again.',
    },
    vi: {
      tabLabel: 'Phát hành Canary',
      title: 'Phát hành Thử nghiệm & Danh sách Tester Canary',
      subtitle: 'Quản lý trạng thái Staged (Chỉ Canary) và Công khai, danh sách máy liên kết Google, thu hồi lease tức thì và nhật ký tải không chứa PII.',
      bannerStaged: 'STAGED (CHỈ CANARY)',
      bannerPublic: 'ĐÃ PHÁT HÀNH CÔNG KHAI',
      bannerNone: 'CHƯA CÓ BẢN THỬ NGHIỆM',
      stagedTag: 'Phiên bản thử nghiệm',
      publicTag: 'Phiên bản công khai',
      promoteBtn: 'Đưa Staged -> Công khai',
      promoteModalTitle: 'Xác nhận Phát hành Công khai',
      promoteModalBody: 'Đưa bản thử nghiệm {tag} lên kênh công khai cho tất cả chủ server?',
      confirmPromote: 'Đồng ý, Phát hành Công khai',
      cancel: 'Hủy',
      promotedOk: 'Đã phát hành bản thử nghiệm lên công khai.',
      assignTitle: 'Thêm Tester Canary (Máy đã liên kết Google)',
      machineIdLabel: 'MachineId mục tiêu (16-hex)',
      emailLabel: 'Email Tài khoản Google (tùy chọn xác minh)',
      addTesterBtn: 'Thêm Tester Canary',
      allowlistTitle: 'Danh sách Tester Canary',
      noTesters: 'Chưa có tester canary nào.',
      copyBtn: 'Sao chép',
      copied: 'Đã sao chép!',
      removeBtn: 'Gỡ bỏ',
      revokeBtn: 'Thu hồi Lease',
      statusActive: 'Hoạt động',
      statusRevoked: 'Đã thu hồi Lease',
      auditTitle: 'Nhật ký Tải Canary Không PII (audit/canary-downloads)',
      noAudit: 'Chưa có nhật ký tải canary nào.',
      refreshBtn: 'Làm mới',
      langToggle: 'EN / VI',
      hostPickerLabel: 'Máy chủ đã đăng ký (tự điền)',
      hostPickerManual: 'Nhập thủ công…',
      errGeneric: 'Thao tác thất bại. Kiểm tra lại dữ liệu.',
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
    var dict = CANARY_STRINGS[lang === 'vi' ? 'vi' : 'en'];
    return dict[key] || CANARY_STRINGS.en[key] || key;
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
    if (doc.getElementById('canary-console-styles')) return;
    var style = doc.createElement('style');
    style.id = 'canary-console-styles';
    style.textContent = [
      '.cnr-wrap{display:grid;gap:14px;max-width:100%;box-sizing:border-box}',
      '.cnr-card{border:1px solid rgba(128,128,128,.28);border-radius:10px;padding:14px;background:rgba(255,255,255,.03);box-sizing:border-box}',
      '.cnr-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}',
      '.cnr-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:10px}',
      '.cnr-field{display:grid;gap:4px;font-size:13px;min-width:0;max-width:100%}',
      '.cnr-field input,.cnr-field select{min-height:44px;padding:8px 10px;border-radius:8px;border:1px solid rgba(128,128,128,.35);box-sizing:border-box;width:100%;max-width:100%;text-overflow:ellipsis}',
      '.cnr-btn{min-height:44px;padding:8px 14px;border-radius:8px;border:1px solid rgba(128,128,128,.35);cursor:pointer;font-weight:600}',
      '.cnr-btn-primary{background:#2563eb;color:#fff;border-color:#2563eb}',
      '.cnr-btn-danger{background:#dc2626;color:#fff;border-color:#dc2626}',
      '.cnr-badge{display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700}',
      '.cnr-staged{background:#d97706;color:#fff}',
      '.cnr-public{background:#16a34a;color:#fff}',
      '.cnr-revoked{background:#dc2626;color:#fff}',
      '.cnr-table-wrap{overflow-x:auto;max-width:100%}',
      '.cnr-table{width:100%;border-collapse:collapse;font-size:13px}',
      '.cnr-table th,.cnr-table td{padding:8px;border-bottom:1px solid rgba(128,128,128,.22);text-align:left;vertical-align:top}',
      '.cnr-modal-bg{position:fixed;inset:0;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:16px;z-index:9999}',
      '.cnr-modal{max-width:520px;width:100%;background:#111827;color:#f9fafb;border-radius:12px;padding:16px;border:1px solid rgba(255,255,255,.18)}',
    ].join('\n');
    (doc.head || doc.documentElement).appendChild(style);
  }

  function renderCanaryPanel(container, options) {
    var doc = container.ownerDocument || document;
    injectStyles(doc);
    var opts = options || {};
    var lang = getLang(opts.lang);
    var stateData = opts.initialState || null;
    var registeredHosts = Array.isArray(opts.initialHosts) ? opts.initialHosts : [];
    var statusMsg = '';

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

    function copyText(text, btn) {
      var prev = btn ? btn.textContent : '';
      var done = function () {
        if (btn) {
          btn.textContent = str(lang, 'copied');
          setTimeout(function () { btn.textContent = prev; }, 1400);
        }
      };
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(done);
      } else {
        done();
      }
    }

    function openPromoteModal(pilot) {
      var existing = doc.getElementById('cnr-promote-modal');
      if (existing) existing.remove();
      var cancelBtn = makeEl(doc, 'button', { type: 'button', class: 'cnr-btn', text: str(lang, 'cancel') });
      var confirmBtn = makeEl(doc, 'button', { type: 'button', class: 'cnr-btn cnr-btn-primary', 'data-testid': 'cnr-confirm-promote', text: str(lang, 'confirmPromote') });
      var modal = makeEl(doc, 'div', { class: 'cnr-modal' }, [
        makeEl(doc, 'h3', { text: str(lang, 'promoteModalTitle'), style: 'margin:0 0 8px 0' }),
        makeEl(doc, 'p', { text: str(lang, 'promoteModalBody').replace('{tag}', String(pilot.tag || '')), style: 'margin:0 0 14px 0' }),
        makeEl(doc, 'div', { class: 'cnr-row' }, [cancelBtn, confirmBtn]),
      ]);
      var backdrop = makeEl(doc, 'div', {
        id: 'cnr-promote-modal',
        class: 'cnr-modal-bg',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': str(lang, 'promoteModalTitle'),
      }, [modal]);
      function close() {
        backdrop.remove();
        doc.removeEventListener('keydown', onKey);
      }
      function onKey(e) {
        if (e.key === 'Escape') close();
      }
      cancelBtn.addEventListener('click', close);
      backdrop.addEventListener('click', function (e) { if (e.target === backdrop) close(); });
      doc.addEventListener('keydown', onKey);
      confirmBtn.addEventListener('click', function () {
        confirmBtn.disabled = true;
        requestApi('canary-promote', { confirmPromote: true, expectedRevision: pilot.revision }).then(function () {
          statusMsg = str(lang, 'promotedOk');
          close();
          return reload();
        }).catch(function (err) {
          statusMsg = err && err.message ? err.message : str(lang, 'errGeneric');
          close();
          draw();
        });
      });
      doc.body.appendChild(backdrop);
      cancelBtn.focus();
    }

    function draw() {
      container.innerHTML = '';
      var data = stateData || { pilot: null, latestTag: null, testers: [], downloadAudit: [] };
      var pilot = data.pilot;
      var rootWrap = makeEl(doc, 'div', { class: 'cnr-wrap', 'data-testid': 'cnr-studio' });

      var langBtn = makeEl(doc, 'button', { type: 'button', class: 'cnr-btn', text: lang.toUpperCase() + ' · ' + str(lang, 'langToggle') });
      langBtn.addEventListener('click', function () { lang = lang === 'en' ? 'vi' : 'en'; draw(); });
      var refreshBtn = makeEl(doc, 'button', { type: 'button', class: 'cnr-btn', text: str(lang, 'refreshBtn') });
      refreshBtn.addEventListener('click', reload);

      rootWrap.appendChild(makeEl(doc, 'div', { class: 'cnr-card' }, [
        makeEl(doc, 'div', { class: 'cnr-row' }, [
          makeEl(doc, 'div', {}, [
            makeEl(doc, 'h2', { text: str(lang, 'title'), style: 'margin:0 0 4px 0' }),
            makeEl(doc, 'p', { text: str(lang, 'subtitle'), style: 'margin:0;opacity:.85;font-size:13px' }),
          ]),
          makeEl(doc, 'div', { class: 'cnr-row' }, [langBtn, refreshBtn]),
        ]),
      ]));

      // Staged vs Public Banner
      var isCanary = pilot && (pilot.status === 'staged' || pilot.status === 'pilot');
      var bannerClass = isCanary ? 'cnr-staged' : 'cnr-public';
      var bannerText = isCanary ? str(lang, 'bannerStaged') : (pilot && pilot.status === 'promoted' ? str(lang, 'bannerPublic') : str(lang, 'bannerNone'));
      var bannerCardChildren = [
        makeEl(doc, 'div', {}, [
          makeEl(doc, 'span', { class: 'cnr-badge ' + bannerClass, 'data-testid': 'cnr-state-banner', text: bannerText }),
          makeEl(doc, 'div', { style: 'margin-top:6px;font-size:13px' }, [
            str(lang, 'stagedTag') + ': ' + String((pilot && pilot.tag) || 'none') + ' · ' + str(lang, 'publicTag') + ': ' + String(data.latestTag || 'none'),
          ]),
        ]),
      ];
      if (isCanary) {
        var promoteBtn = makeEl(doc, 'button', { type: 'button', class: 'cnr-btn cnr-btn-primary', 'data-testid': 'cnr-promote-btn', text: str(lang, 'promoteBtn') });
        promoteBtn.addEventListener('click', function () { openPromoteModal(pilot); });
        bannerCardChildren.push(promoteBtn);
      }
      rootWrap.appendChild(makeEl(doc, 'div', { class: 'cnr-card' }, [
        makeEl(doc, 'div', { class: 'cnr-row' }, bannerCardChildren),
        statusMsg ? makeEl(doc, 'p', { role: 'alert', style: 'margin:8px 0 0 0;font-size:13px', text: statusMsg }) : null,
      ]));

      // Assign tester form
      var hostPickerSelect = makeEl(doc, 'select', { 'data-testid': 'cnr-host-picker', style: 'min-height:44px;padding:8px 10px;border-radius:8px;border:1px solid rgba(128,128,128,.35);width:100%' }, [
        makeEl(doc, 'option', { value: '', text: str(lang, 'hostPickerManual') }),
      ].concat(registeredHosts.map(function (h) {
        var label = (h.serverName || h.hostId || h.machineId || 'Host') + ' (' + String(h.machineId || h.hostId || '') + ') · ' + String(h.status || 'offline');
        return makeEl(doc, 'option', { value: String(h.machineId || h.hostId || ''), text: label });
      })));
      var mInput = makeEl(doc, 'input', { type: 'text', maxlength: '16', required: 'true', placeholder: '0123456789abcdef', 'data-testid': 'cnr-machine-input' });
      var eInput = makeEl(doc, 'input', { type: 'email', placeholder: 'tester@example.com', 'data-testid': 'cnr-email-input' });
      hostPickerSelect.addEventListener('change', function () {
        var chosen = registeredHosts.find(function (h) { return String(h.machineId || h.hostId || '') === hostPickerSelect.value; });
        if (!chosen) return;
        mInput.value = String(chosen.machineId || chosen.hostId || '');
        if (chosen.ownerEmail) eInput.value = String(chosen.ownerEmail);
      });
      var addBtn = makeEl(doc, 'button', { type: 'submit', class: 'cnr-btn cnr-btn-primary', 'data-testid': 'cnr-add-btn', text: str(lang, 'addTesterBtn') });
      var assignForm = makeEl(doc, 'form', { class: 'cnr-card' }, [
        makeEl(doc, 'h3', { text: str(lang, 'assignTitle'), style: 'margin:0 0 10px 0' }),
        makeEl(doc, 'label', { class: 'cnr-field', style: 'margin-bottom:10px' }, [str(lang, 'hostPickerLabel'), hostPickerSelect]),
        makeEl(doc, 'div', { class: 'cnr-grid' }, [
          makeEl(doc, 'label', { class: 'cnr-field' }, [str(lang, 'machineIdLabel'), mInput]),
          makeEl(doc, 'label', { class: 'cnr-field' }, [str(lang, 'emailLabel'), eInput]),
        ]),
        makeEl(doc, 'div', { style: 'margin-top:10px' }, [addBtn]),
      ]);
      assignForm.addEventListener('submit', function (e) {
        e.preventDefault();
        addBtn.disabled = true;
        requestApi('canary-tester', {
          op: 'add',
          machineId: mInput.value.trim(),
          accountEmail: eInput.value.trim(),
        }).then(function () {
          statusMsg = '';
          return reload();
        }).catch(function (err) {
          statusMsg = err && err.message ? err.message : str(lang, 'errGeneric');
          draw();
        }).finally(function () { addBtn.disabled = false; });
      });
      rootWrap.appendChild(assignForm);

      // Allowlist table
      var testers = Array.isArray(data.testers) ? data.testers : [];
      var tCard = makeEl(doc, 'div', { class: 'cnr-card' }, [
        makeEl(doc, 'h3', { text: str(lang, 'allowlistTitle') + ' (' + testers.length + ')', style: 'margin:0 0 10px 0' }),
      ]);
      if (testers.length === 0) {
        tCard.appendChild(makeEl(doc, 'p', { text: str(lang, 'noTesters'), style: 'margin:0;opacity:.8' }));
      } else {
        var tBody = makeEl(doc, 'tbody');
        testers.forEach(function (tItem) {
          var copyBtn = makeEl(doc, 'button', { type: 'button', class: 'cnr-btn', text: str(lang, 'copyBtn') });
          copyBtn.addEventListener('click', function () { copyText(tItem.machineIdHash || tItem.machineId, copyBtn); });
          var remBtn = makeEl(doc, 'button', { type: 'button', class: 'cnr-btn', text: str(lang, 'removeBtn') });
          remBtn.addEventListener('click', function () {
            requestApi('canary-tester', { op: 'remove', machineId: tItem.machineId }).then(reload);
          });
          var revBtn = makeEl(doc, 'button', { type: 'button', class: 'cnr-btn cnr-btn-danger', 'data-revoke-machine': tItem.machineId, text: str(lang, 'revokeBtn') });
          revBtn.addEventListener('click', function () {
            requestApi('canary-tester', { op: 'revoke', machineId: tItem.machineId }).then(reload);
          });
          tBody.appendChild(makeEl(doc, 'tr', {}, [
            makeEl(doc, 'td', { text: tItem.machineId || '' }),
            makeEl(doc, 'td', { text: (tItem.machineIdHash || '').slice(0, 16) + '…' }),
            makeEl(doc, 'td', { text: tItem.linkedAccount || '-' }),
            makeEl(doc, 'td', {}, [
              makeEl(doc, 'span', {
                class: 'cnr-badge ' + (tItem.leaseRevoked ? 'cnr-revoked' : 'cnr-public'),
                text: str(lang, tItem.leaseRevoked ? 'statusRevoked' : 'statusActive'),
              }),
            ]),
            makeEl(doc, 'td', {}, [makeEl(doc, 'div', { class: 'cnr-row' }, [copyBtn, remBtn, revBtn])]),
          ]));
        });
        tCard.appendChild(makeEl(doc, 'div', { class: 'cnr-table-wrap' }, [
          makeEl(doc, 'table', { class: 'cnr-table' }, [
            makeEl(doc, 'thead', {}, [
              makeEl(doc, 'tr', {}, [
                makeEl(doc, 'th', { text: 'MachineId' }),
                makeEl(doc, 'th', { text: 'Machine Hash' }),
                makeEl(doc, 'th', { text: 'Google Account' }),
                makeEl(doc, 'th', { text: 'Status' }),
                makeEl(doc, 'th', { text: 'Actions' }),
              ]),
            ]),
            tBody,
          ]),
        ]));
      }
      rootWrap.appendChild(tCard);

      // PII-free audit log
      var audit = Array.isArray(data.downloadAudit) ? data.downloadAudit : [];
      var aCard = makeEl(doc, 'div', { class: 'cnr-card' }, [
        makeEl(doc, 'h3', { text: str(lang, 'auditTitle') + ' (' + audit.length + ')', style: 'margin:0 0 10px 0' }),
      ]);
      if (audit.length === 0) {
        aCard.appendChild(makeEl(doc, 'p', { text: str(lang, 'noAudit'), style: 'margin:0;opacity:.8' }));
      } else {
        var aBody = makeEl(doc, 'tbody');
        audit.forEach(function (row) {
          aBody.appendChild(makeEl(doc, 'tr', {}, [
            makeEl(doc, 'td', { text: row.timestamp || '' }),
            makeEl(doc, 'td', { text: String(row.machineIdHash || '').slice(0, 12) + '…' }),
            makeEl(doc, 'td', { text: String(row.accountHash || '').slice(0, 12) + '…' }),
            makeEl(doc, 'td', { text: String(row.versionTag || '') + ' · ' + String(row.artifactName || '') }),
            makeEl(doc, 'td', { text: String(row.outcome || '') + (row.reason ? ' (' + row.reason + ')' : '') }),
          ]));
        });
        aCard.appendChild(makeEl(doc, 'div', { class: 'cnr-table-wrap' }, [
          makeEl(doc, 'table', { class: 'cnr-table' }, [
            makeEl(doc, 'thead', {}, [
              makeEl(doc, 'tr', {}, [
                makeEl(doc, 'th', { text: 'Time' }),
                makeEl(doc, 'th', { text: 'Machine Hash' }),
                makeEl(doc, 'th', { text: 'Account Hash' }),
                makeEl(doc, 'th', { text: 'Artifact' }),
                makeEl(doc, 'th', { text: 'Outcome' }),
              ]),
            ]),
            aBody,
          ]),
        ]));
      }
      rootWrap.appendChild(aCard);
      container.appendChild(rootWrap);
    }

    function reload() {
      return Promise.all([
        requestApi('canary-state'),
        typeof fetch === 'function'
          ? fetch('/api/console/host-picker', { credentials: 'same-origin', headers: { 'X-Console': '1' } })
              .then(function (r) { return r.ok ? r.json() : null; })
              .catch(function () { return null; })
          : Promise.resolve(null),
      ]).then(function (results) {
        stateData = results[0];
        if (results[1] && Array.isArray(results[1].hosts)) registeredHosts = results[1].hosts;
        draw();
      }).catch(function (err) {
        statusMsg = err && err.message ? err.message : str(lang, 'errGeneric');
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
    if (tabsEl.querySelector('[data-tab="canary"]')) return;

    var tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.setAttribute('data-tab', 'canary');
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
      renderCanaryPanel(viewEl, {});
    });
    tabsEl.addEventListener('click', function (e) {
      if (e.target && e.target !== tabBtn && e.target.tagName === 'BUTTON') {
        tabBtn.setAttribute('aria-pressed', 'false');
      }
    });
  }

  var apiObj = {
    CANARY_STRINGS: CANARY_STRINGS,
    renderCanaryPanel: renderCanaryPanel,
    mountIntoHubConsole: mountIntoHubConsole,
  };

  root.HnmoCanaryConsole = apiObj;
  if (typeof module !== 'undefined' && module.exports) module.exports = apiObj;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountIntoHubConsole);
    else mountIntoHubConsole();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
