(function (root) {
  'use strict';

  var RHA_EVENTS = [
    { id: 'BloodCastle', labelEn: 'Blood Castle', labelVi: 'Blood Castle' },
    { id: 'DevilSquare', labelEn: 'Devil Square', labelVi: 'Devil Square' },
    { id: 'ChaosCastle', labelEn: 'Chaos Castle', labelVi: 'Chaos Castle' },
    { id: 'WorldBoss', labelEn: 'World Boss', labelVi: 'Boss Thế Giới' },
  ];

  var RHA_STRINGS = {
    en: {
      sectionTitle: 'Remote Host Control (My Servers)',
      sectionLead: 'Manage your linked HNMO servers from anywhere over outbound-only signed commands.',
      signInPrompt: 'Sign in with Google to view and control your linked servers.',
      noHosts: 'No linked servers found yet. Link a server from your HNMO host window first.',
      online: 'Online',
      offline: 'Offline',
      playersLabel: 'Players',
      cpuLabel: 'CPU',
      ramLabel: 'RAM',
      uptimeLabel: 'Uptime',
      seasonsLabel: 'Active Seasons',
      noticeTitle: 'Send Global Notice',
      noticePlaceholder: 'Maintenance in 10 minutes…',
      sendNoticeBtn: 'Send Notice',
      eventTitle: 'Toggle Event',
      eventEnableBtn: 'Turn Event ON',
      eventDisableBtn: 'Turn Event OFF',
      comingSoon: 'Coming soon',
      timingNote: 'First command on an idle server can take up to 5 minutes; subsequent commands run within ~15 seconds.',
      modTitle: 'Kick / Ban Player',
      modTargetPlaceholder: 'Character / Account name',
      modReasonPlaceholder: 'Reason (optional)',
      modKick: 'Kick',
      modBan: 'Ban',
      modUnban: 'Unban',
      modUnbanComingSoon: 'Unban (Coming soon)',
      modSubmit: 'Apply Action',
      restartTitle: 'Safe Restart',
      restartGraceLabel: 'Grace delay (seconds)',
      restartBtn: 'Safe Restart',
      restartModalTitle: 'Confirm Safe Restart',
      restartModalBody: 'Queue a safe restart for {host} with {sec}s grace warning?',
      confirmBtn: 'Yes, Safe Restart',
      cancelBtn: 'Cancel',
      auditTitle: '30-Day Command Audit Log',
      noAudit: 'No remote commands recorded in the last 30 days.',
      refreshBtn: 'Refresh Telemetry',
      queuedOk: 'Command queued cleanly.',
      errGeneric: 'Action failed. Check your session or host link.',
    },
    vi: {
      sectionTitle: 'Điều khiển Server Từ xa (My Servers)',
      sectionLead: 'Quản lý các máy chủ HNMO đã liên kết mọi lúc qua lệnh ký số một chiều an toàn.',
      signInPrompt: 'Đăng nhập Google để xem và điều khiển các máy chủ đã liên kết.',
      noHosts: 'Chưa có máy chủ nào được liên kết. Hãy liên kết từ cửa sổ chủ máy HNMO trước.',
      online: 'Trực tuyến',
      offline: 'Ngoại tuyến',
      playersLabel: 'Người chơi',
      cpuLabel: 'CPU',
      ramLabel: 'RAM',
      uptimeLabel: 'Thời gian chạy',
      seasonsLabel: 'Season đang bật',
      noticeTitle: 'Gửi Thông báo Toàn Server',
      noticePlaceholder: 'Bảo trì sau 10 phút…',
      sendNoticeBtn: 'Gửi thông báo',
      eventTitle: 'Bật / Tắt Sự kiện',
      eventEnableBtn: 'Bật Sự kiện',
      eventDisableBtn: 'Tắt Sự kiện',
      comingSoon: 'Sắp ra mắt',
      timingNote: 'Lệnh đầu tiên trên server đang nghỉ có thể mất tới 5 phút; các lệnh tiếp theo chạy trong khoảng ~15 giây.',
      modTitle: 'Kick / Khóa Người chơi',
      modTargetPlaceholder: 'Tên nhân vật / tài khoản',
      modReasonPlaceholder: 'Lý do (tùy chọn)',
      modKick: 'Kick',
      modBan: 'Khóa (Ban)',
      modUnban: 'Mở khóa',
      modUnbanComingSoon: 'Mở khóa (Sắp ra mắt)',
      modSubmit: 'Thực hiện',
      restartTitle: 'Khởi động lại An toàn',
      restartGraceLabel: 'Thời gian chờ (giây)',
      restartBtn: 'Khởi động lại An toàn',
      restartModalTitle: 'Xác nhận Khởi động lại An toàn',
      restartModalBody: 'Đưa lệnh khởi động lại an toàn cho {host} sau {sec} giây cảnh báo?',
      confirmBtn: 'Đồng ý, Khởi động lại',
      cancelBtn: 'Hủy',
      auditTitle: 'Nhật ký Lệnh 30 Ngày',
      noAudit: 'Chưa có lệnh từ xa nào trong 30 ngày qua.',
      refreshBtn: 'Làm mới Trạng thái',
      queuedOk: 'Đã đưa lệnh vào hàng đợi.',
      errGeneric: 'Thao tác thất bại. Kiểm tra phiên đăng nhập hoặc liên kết.',
    },
  };

  function getLang(overrideLang) {
    if (overrideLang === 'vi' || overrideLang === 'en') return overrideLang;
    if (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang === 'vi') return 'vi';
    return 'en';
  }

  function str(lang, key) {
    var dict = RHA_STRINGS[lang === 'vi' ? 'vi' : 'en'];
    return dict[key] || RHA_STRINGS.en[key] || key;
  }

  function formatUptime(seconds) {
    var sec = Math.max(0, Math.floor(Number(seconds || 0)));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    return h > 0 ? h + 'h ' + m + 'm' : m + 'm';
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
    if (doc.getElementById('rha-panel-styles')) return;
    var style = doc.createElement('style');
    style.id = 'rha-panel-styles';
    style.textContent = [
      '.rha-wrap{display:grid;gap:14px;max-width:100%;box-sizing:border-box}',
      '.rha-card{border:1px solid var(--line,rgba(148,163,184,.3));border-radius:10px;padding:14px;background:var(--panel,rgba(255,255,255,.03));box-sizing:border-box;min-width:0;max-width:100%;overflow-wrap:anywhere}',
      '.rha-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}',
      '.rha-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:10px}',
      '.rha-badges{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}',
      '.rha-badge{display:inline-flex;align-items:center;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;border:1px solid var(--line,rgba(148,163,184,.35))}',
      '.rha-online{background:#16a34a;color:#fff;border-color:#16a34a}',
      '.rha-offline{background:#6b7280;color:#fff;border-color:#6b7280}',
      '.rha-control{border-top:1px solid var(--line,rgba(148,163,184,.25));padding-top:10px;margin-top:10px;display:grid;gap:8px;min-width:0;max-width:100%}',
      '.rha-input,.rha-select{min-height:44px;padding:8px 10px;border-radius:8px;border:1px solid var(--line,rgba(148,163,184,.35));background:var(--surface,#111411);color:var(--text,#f5f1e7);box-sizing:border-box;width:100%;max-width:100%}',
      '.rha-btn{min-height:44px;padding:8px 14px;border-radius:8px;border:1px solid var(--line,rgba(148,163,184,.35));cursor:pointer;font-weight:600;max-width:100%;white-space:normal;text-align:center}',
      '.rha-btn:disabled{opacity:.52;cursor:not-allowed}',
      '.rha-btn-danger{background:#dc2626;color:#fff;border-color:#dc2626}',
      '.rha-table-wrap{overflow-x:auto;max-width:100%}',
      '.rha-table{width:100%;border-collapse:collapse;font-size:13px}',
      '.rha-table th,.rha-table td{padding:8px;border-bottom:1px solid var(--line,rgba(148,163,184,.22));text-align:left;vertical-align:top}',
      '.rha-modal-bg{position:fixed;inset:0;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:16px;z-index:9999}',
      '.rha-modal{max-width:480px;width:100%;background:#111827;color:#f9fafb;border-radius:12px;padding:16px;border:1px solid rgba(255,255,255,.18)}',
    ].join('\n');
    (doc.head || doc.documentElement).appendChild(style);
  }

  function renderRemoteHostControlPanel(container, options) {
    var doc = container.ownerDocument || document;
    injectStyles(doc);
    var opts = options || {};
    var lang = getLang(opts.lang);
    var hosts = Array.isArray(opts.initialHosts) ? opts.initialHosts : [];
    var auditsByHost = opts.initialAudits || {};
    var signedIn = opts.signedIn !== undefined ? Boolean(opts.signedIn) : true;
    var loadError = '';
    var statusByHost = {};

    var sendCommand = opts.sendCommand || function (hostId, action, params) {
      return fetch('/api/remote-admin/command', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hostId: hostId, action: action, params: params }),
      }).then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok) throw new Error(d && d.error ? d.error : 'command_failed');
          return d;
        });
      });
    };

    var fetchAudit = opts.fetchAudit || function (hostId) {
      return fetch('/api/remote-admin/audit?hostId=' + encodeURIComponent(hostId), { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; });
    };

    function openRestartModal(host, graceSec) {
      var existing = doc.getElementById('rha-restart-modal');
      if (existing) existing.remove();
      var cancelBtn = makeEl(doc, 'button', { type: 'button', class: 'rha-btn', text: str(lang, 'cancelBtn') });
      var confirmBtn = makeEl(doc, 'button', { type: 'button', class: 'rha-btn rha-btn-danger', 'data-testid': 'rha-confirm-restart', text: str(lang, 'confirmBtn') });
      var msg = str(lang, 'restartModalBody')
        .replace('{host}', String(host.serverName || host.hostId))
        .replace('{sec}', String(graceSec));
      var modal = makeEl(doc, 'div', { class: 'rha-modal' }, [
        makeEl(doc, 'h3', { text: str(lang, 'restartModalTitle'), style: 'margin:0 0 8px 0' }),
        makeEl(doc, 'p', { text: msg, style: 'margin:0 0 14px 0' }),
        makeEl(doc, 'div', { class: 'rha-row' }, [cancelBtn, confirmBtn]),
      ]);
      var backdrop = makeEl(doc, 'div', {
        id: 'rha-restart-modal',
        class: 'rha-modal-bg',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': str(lang, 'restartModalTitle'),
      }, [modal]);
      function close() { backdrop.remove(); doc.removeEventListener('keydown', onKey); }
      function onKey(e) { if (e.key === 'Escape') close(); }
      cancelBtn.addEventListener('click', close);
      backdrop.addEventListener('click', function (e) { if (e.target === backdrop) close(); });
      doc.addEventListener('keydown', onKey);
      confirmBtn.addEventListener('click', function () {
        confirmBtn.disabled = true;
        sendCommand(host.hostId, 'safe_restart', { graceSeconds: graceSec }).then(function () {
          statusByHost[host.hostId] = str(lang, 'queuedOk');
          close();
          return reloadHostAudit(host.hostId);
        }).catch(function (err) {
          statusByHost[host.hostId] = err && err.message ? err.message : str(lang, 'errGeneric');
          close();
          draw();
        });
      });
      doc.body.appendChild(backdrop);
      cancelBtn.focus();
    }

    function reloadHostAudit(hostId) {
      return fetchAudit(hostId).then(function (res) {
        if (res && Array.isArray(res.entries)) auditsByHost[hostId] = res.entries;
        draw();
      });
    }

    function draw() {
      lang = getLang(opts.lang);
      container.innerHTML = '';
      var rootWrap = makeEl(doc, 'div', { class: 'rha-wrap', 'data-testid': 'rha-panel' });

      rootWrap.appendChild(makeEl(doc, 'div', { class: 'rha-card' }, [
        makeEl(doc, 'h2', { text: str(lang, 'sectionTitle'), style: 'margin:0 0 6px 0' }),
        makeEl(doc, 'p', { text: str(lang, 'sectionLead'), style: 'margin:0;opacity:.85;font-size:14px' }),
        makeEl(doc, 'p', { role: 'note', 'data-testid': 'rha-timing-note', text: str(lang, 'timingNote'), style: 'margin:8px 0 0 0;font-size:13px;opacity:.9' }),
        loadError ? makeEl(doc, 'p', { role: 'alert', style: 'margin:8px 0 0 0;color:#fca5a5;font-size:13px', text: loadError }) : null,
      ]));

      if (!signedIn) {
        rootWrap.appendChild(makeEl(doc, 'div', { class: 'rha-card' }, [
          makeEl(doc, 'p', { text: str(lang, 'signInPrompt'), style: 'margin:0 0 10px 0' }),
          makeEl(doc, 'a', { class: 'button primary', href: '/account?next=%2Fpanel%2F', style: 'min-height:44px', text: 'Sign in' }),
        ]));
        container.appendChild(rootWrap);
        return;
      }

      if (hosts.length === 0) {
        rootWrap.appendChild(makeEl(doc, 'div', { class: 'rha-card' }, [
          makeEl(doc, 'p', { text: str(lang, 'noHosts'), style: 'margin:0;opacity:.85' }),
        ]));
        container.appendChild(rootWrap);
        return;
      }

      hosts.forEach(function (host) {
        var isOnline = host.status === 'online';
        var seasons = Array.isArray(host.activeSeasons) && host.activeSeasons.length > 0
          ? host.activeSeasons.join(', ').toUpperCase()
          : '—';

        var refreshBtn = makeEl(doc, 'button', { type: 'button', class: 'rha-btn', text: str(lang, 'refreshBtn') });
        refreshBtn.addEventListener('click', function () {
          sendCommand(host.hostId, 'status_telemetry', {}).then(function () {
            statusByHost[host.hostId] = str(lang, 'queuedOk');
            return reloadHostAudit(host.hostId);
          }).catch(function (err) {
            statusByHost[host.hostId] = err && err.message ? err.message : str(lang, 'errGeneric');
            draw();
          });
        });

        // 1. Global Notice
        var noticeInput = makeEl(doc, 'input', { type: 'text', maxlength: '240', class: 'rha-input', placeholder: str(lang, 'noticePlaceholder'), 'data-testid': 'rha-notice-input-' + host.hostId });
        var noticeBtn = makeEl(doc, 'button', { type: 'button', class: 'rha-btn button primary', text: str(lang, 'sendNoticeBtn'), 'data-testid': 'rha-notice-btn-' + host.hostId });
        noticeBtn.addEventListener('click', function () {
          sendCommand(host.hostId, 'global_notice', { message: noticeInput.value.trim() }).then(function () {
            noticeInput.value = '';
            statusByHost[host.hostId] = str(lang, 'queuedOk');
            return reloadHostAudit(host.hostId);
          }).catch(function (err) {
            statusByHost[host.hostId] = err && err.message ? err.message : str(lang, 'errGeneric');
            draw();
          });
        });

        // 2. Toggle Event (Coming soon — disabled until server action is wired)
        var eventSelect = makeEl(doc, 'select', { class: 'rha-select', disabled: true, 'aria-disabled': 'true', 'data-testid': 'rha-event-select-' + host.hostId }, RHA_EVENTS.map(function (ev) {
          return makeEl(doc, 'option', { value: ev.id, text: lang === 'vi' ? ev.labelVi : ev.labelEn });
        }));
        var evOnBtn = makeEl(doc, 'button', { type: 'button', class: 'rha-btn', disabled: true, 'aria-disabled': 'true', 'data-testid': 'rha-event-on-' + host.hostId, text: str(lang, 'eventEnableBtn') });
        var evOffBtn = makeEl(doc, 'button', { type: 'button', class: 'rha-btn', disabled: true, 'aria-disabled': 'true', 'data-testid': 'rha-event-off-' + host.hostId, text: str(lang, 'eventDisableBtn') });

        // 3. Kick / Ban Player (Unban marked Coming soon & disabled until wired)
        var modOpSelect = makeEl(doc, 'select', { class: 'rha-select', 'data-testid': 'rha-mod-op-' + host.hostId }, [
          makeEl(doc, 'option', { value: 'kick', text: str(lang, 'modKick') }),
          makeEl(doc, 'option', { value: 'ban', text: str(lang, 'modBan') }),
          makeEl(doc, 'option', { value: 'unban', disabled: true, text: str(lang, 'modUnbanComingSoon') }),
        ]);
        var modTargetInput = makeEl(doc, 'input', { type: 'text', maxlength: '32', class: 'rha-input', placeholder: str(lang, 'modTargetPlaceholder'), 'data-testid': 'rha-mod-target-' + host.hostId });
        var modReasonInput = makeEl(doc, 'input', { type: 'text', maxlength: '160', class: 'rha-input', placeholder: str(lang, 'modReasonPlaceholder') });
        var modBtn = makeEl(doc, 'button', { type: 'button', class: 'rha-btn button secondary', text: str(lang, 'modSubmit') });
        modBtn.addEventListener('click', function () {
          if (modOpSelect.value === 'unban') return;
          sendCommand(host.hostId, 'player_moderation', {
            op: modOpSelect.value,
            target: modTargetInput.value.trim(),
            reason: modReasonInput.value.trim(),
          }).then(function () {
            modTargetInput.value = '';
            modReasonInput.value = '';
            statusByHost[host.hostId] = str(lang, 'queuedOk');
            return reloadHostAudit(host.hostId);
          }).catch(function (err) {
            statusByHost[host.hostId] = err && err.message ? err.message : str(lang, 'errGeneric');
            draw();
          });
        });

        // 4. Safe Restart
        var graceInput = makeEl(doc, 'input', { type: 'number', min: '0', max: '300', value: '30', class: 'rha-input', 'data-testid': 'rha-grace-' + host.hostId });
        var restartBtn = makeEl(doc, 'button', { type: 'button', class: 'rha-btn rha-btn-danger', text: str(lang, 'restartBtn'), 'data-testid': 'rha-restart-btn-' + host.hostId });
        restartBtn.addEventListener('click', function () {
          openRestartModal(host, Math.max(0, Math.min(300, Number(graceInput.value || 30))));
        });

        // 5. 30-Day Command Audit Log
        var auditRows = Array.isArray(auditsByHost[host.hostId]) ? auditsByHost[host.hostId] : [];
        var auditBlock = auditRows.length === 0
          ? makeEl(doc, 'p', { text: str(lang, 'noAudit'), style: 'margin:0;opacity:.8;font-size:13px' })
          : makeEl(doc, 'div', { class: 'rha-table-wrap' }, [
              makeEl(doc, 'table', { class: 'rha-table' }, [
                makeEl(doc, 'thead', {}, [
                  makeEl(doc, 'tr', {}, [
                    makeEl(doc, 'th', { text: 'Action' }),
                    makeEl(doc, 'th', { text: 'Status' }),
                    makeEl(doc, 'th', { text: 'Queued At' }),
                  ]),
                ]),
                makeEl(doc, 'tbody', {}, auditRows.slice(0, 20).map(function (entry) {
                  return makeEl(doc, 'tr', {}, [
                    makeEl(doc, 'td', { text: String(entry.action || '') }),
                    makeEl(doc, 'td', { text: String(entry.status || '') }),
                    makeEl(doc, 'td', { text: String(entry.queuedAtUtc || '') }),
                  ]);
                })),
              ]),
            ]);

        var card = makeEl(doc, 'article', { class: 'rha-card', 'data-remote-host-card': host.hostId }, [
          makeEl(doc, 'div', { class: 'rha-row' }, [
            makeEl(doc, 'h3', { text: String(host.serverName || host.hostId), style: 'margin:0' }),
            refreshBtn,
          ]),
          makeEl(doc, 'div', { class: 'rha-badges' }, [
            makeEl(doc, 'span', { class: 'rha-badge ' + (isOnline ? 'rha-online' : 'rha-offline'), text: str(lang, isOnline ? 'online' : 'offline') }),
            makeEl(doc, 'span', { class: 'rha-badge', text: str(lang, 'playersLabel') + ': ' + String(host.playerCount || 0) }),
            makeEl(doc, 'span', { class: 'rha-badge', text: str(lang, 'cpuLabel') + ': ' + String(host.cpuPercent || 0) + '%' }),
            makeEl(doc, 'span', { class: 'rha-badge', text: str(lang, 'ramLabel') + ': ' + String(host.ramMb || 0) + ' MB' }),
            makeEl(doc, 'span', { class: 'rha-badge', text: str(lang, 'uptimeLabel') + ': ' + formatUptime(host.uptimeSeconds) }),
            makeEl(doc, 'span', { class: 'rha-badge', text: str(lang, 'seasonsLabel') + ': ' + seasons }),
          ]),
          statusByHost[host.hostId]
            ? makeEl(doc, 'p', { role: 'status', style: 'margin:4px 0;font-size:13px', text: statusByHost[host.hostId] })
            : null,
          makeEl(doc, 'div', { class: 'rha-grid' }, [
            makeEl(doc, 'div', { class: 'rha-control' }, [
              makeEl(doc, 'strong', { text: str(lang, 'noticeTitle') }),
              noticeInput,
              noticeBtn,
            ]),
            makeEl(doc, 'div', { class: 'rha-control', 'data-testid': 'rha-event-section-' + host.hostId }, [
              makeEl(doc, 'div', { class: 'rha-row' }, [
                makeEl(doc, 'strong', { text: str(lang, 'eventTitle') }),
                makeEl(doc, 'span', { class: 'rha-badge', 'data-testid': 'rha-event-coming-soon-' + host.hostId, text: str(lang, 'comingSoon') }),
              ]),
              eventSelect,
              makeEl(doc, 'div', { class: 'rha-row' }, [evOnBtn, evOffBtn]),
            ]),
            makeEl(doc, 'div', { class: 'rha-control' }, [
              makeEl(doc, 'strong', { text: str(lang, 'modTitle') }),
              modOpSelect,
              modTargetInput,
              modReasonInput,
              modBtn,
            ]),
            makeEl(doc, 'div', { class: 'rha-control' }, [
              makeEl(doc, 'strong', { text: str(lang, 'restartTitle') }),
              makeEl(doc, 'label', { style: 'font-size:12px' }, [str(lang, 'restartGraceLabel'), graceInput]),
              restartBtn,
            ]),
          ]),
          makeEl(doc, 'div', { class: 'rha-control' }, [
            makeEl(doc, 'strong', { text: str(lang, 'auditTitle') }),
            auditBlock,
          ]),
        ]);
        rootWrap.appendChild(card);
      });

      container.appendChild(rootWrap);
    }

    function loadFromHub() {
      if (opts.initialHosts) {
        draw();
        return Promise.resolve();
      }
      return fetch('/api/account/me', { credentials: 'same-origin' }).then(function (r) {
        return r.ok ? r.json() : null;
      }).then(function (me) {
        if (!me || !me.signedIn) {
          signedIn = false;
          draw();
          return;
        }
        signedIn = true;
        hosts = Array.isArray(me.linkedHosts) ? me.linkedHosts : [];
        return Promise.all(hosts.map(function (h) { return fetchAudit(h.hostId).then(function (res) { if (res && Array.isArray(res.entries)) auditsByHost[h.hostId] = res.entries; }); }))
          .then(draw);
      }).catch(function (err) {
        loadError = err && err.message ? err.message : str(lang, 'errGeneric');
        draw();
      });
    }

    draw();
    if (!opts.initialHosts) loadFromHub();
    var langBtn = doc.querySelector('[data-language]');
    if (langBtn) langBtn.addEventListener('click', function () { setTimeout(draw, 0); });

    return { draw: draw, reloadHostAudit: reloadHostAudit };
  }

  function mountRemoteAdminPanel() {
    if (typeof document === 'undefined') return;
    var el = document.getElementById('remote-host-control');
    if (!el) return;
    renderRemoteHostControlPanel(el, {});
  }

  var apiObj = {
    RHA_EVENTS: RHA_EVENTS,
    RHA_STRINGS: RHA_STRINGS,
    formatUptime: formatUptime,
    renderRemoteHostControlPanel: renderRemoteHostControlPanel,
    mountRemoteAdminPanel: mountRemoteAdminPanel,
  };

  root.HnmoRemoteAdminUi = apiObj;
  if (typeof module !== 'undefined' && module.exports) module.exports = apiObj;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountRemoteAdminPanel);
    else mountRemoteAdminPanel();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
