(function (root) {
  'use strict';

  var DEV_QA_STRINGS = {
    en: {
      tabLabel: 'QA & Dev Bots',
      title: 'QA & Dev Bots Studio (Private)',
      subtitle: 'Issue Ed25519-signed Dev/QA leases, revoke active bots instantly, and inspect private PASS/FAIL reports.',
      masterTitle: 'Master Switch (dev-qa:bot-studio)',
      masterHint: 'DEFAULT OFF. Without a valid non-revoked lease and this switch ON, F9 is inert and clients never load the bot runner.',
      masterOn: 'ON',
      masterOff: 'OFF (DEFAULT)',
      turnOn: 'Turn ON',
      turnOff: 'Turn OFF',
      policyRev: 'Policy revision',
      issueTitle: 'Issue Dev/QA Lease',
      emailLabel: 'Dev Google Email',
      emailPlaceholder: 'dev@example.com',
      hostIdLabel: 'Target HostId (16-hex MachineId)',
      hostIdPlaceholder: '0123456789abcdef',
      originLabel: 'Target Origin / IP / CIDR',
      originPlaceholder: 'https://staging.example.com or 203.0.113.10',
      ttlLabel: 'Expiry TTL',
      ttl24h: '24 hours (86,400s)',
      ttl7d: '7 days (604,800s)',
      visibleBotsLabel: 'Max Visible Bots (1–5)',
      swarmBotsLabel: 'Max Swarm Bots (10–50)',
      speedLabel: 'Allow isolated test speed multiplier (locked OFF on production hosts)',
      issueBtn: 'Issue Signed Lease',
      issuing: 'Issuing…',
      issuedOk: 'Signed Ed25519 lease issued.',
      copyLease: 'Copy Lease JSON',
      copied: 'Copied!',
      leasesTitle: 'Active & Revoked Leases',
      noLeases: 'No Dev/QA leases issued yet.',
      revokeBtn: 'Revoke Now',
      revoking: 'Revoking…',
      revokedOk: 'Lease revoked and policy revision bumped.',
      statusActive: 'Active',
      statusRevoked: 'Revoked',
      statusExpired: 'Expired',
      reportsTitle: 'Live PASS/FAIL QA Reports',
      filterStatus: 'Status',
      filterSeverity: 'Severity',
      all: 'All',
      noReports: 'No QA reports match the current filters.',
      viewScreenshot: 'Screenshot',
      packetsBtn: 'Packets',
      copyReport: 'Copy Report',
      closeModal: 'Close',
      screenshotTitle: 'Failure Screenshot (Canvas Only)',
      packetsTitle: 'Redacted Packet Tail (max 10)',
      noPackets: 'No redacted packets attached.',
      hostPickerLabel: 'Registered Host (auto-fill)',
      hostPickerManual: 'Enter manually…',
      errGeneric: 'Action failed. Check inputs and try again.',
      refreshBtn: 'Refresh',
      langToggle: 'EN / VI',
    },
    vi: {
      tabLabel: 'QA & Dev Bots',
      title: 'Studio QA & Dev Bots (Riêng tư)',
      subtitle: 'Cấp lease ký Ed25519 cho Dev/QA, thu hồi bot tức thì và xem báo cáo PASS/FAIL riêng tư.',
      masterTitle: 'Công tắc tổng (dev-qa:bot-studio)',
      masterHint: 'MẶC ĐỊNH TẮT. Nếu không có lease hợp lệ hoặc công tắc này TẮT, phím F9 vô hiệu và client không tải bot runner.',
      masterOn: 'BẬT',
      masterOff: 'TẮT (MẶC ĐỊNH)',
      turnOn: 'Bật',
      turnOff: 'Tắt',
      policyRev: 'Phiên bản policy',
      issueTitle: 'Cấp Lease Dev/QA',
      emailLabel: 'Email Google Dev',
      emailPlaceholder: 'dev@example.com',
      hostIdLabel: 'HostId mục tiêu (16-hex MachineId)',
      hostIdPlaceholder: '0123456789abcdef',
      originLabel: 'Origin / IP / CIDR mục tiêu',
      originPlaceholder: 'https://staging.example.com hoặc 203.0.113.10',
      ttlLabel: 'Thời hạn TTL',
      ttl24h: '24 giờ (86.400s)',
      ttl7d: '7 ngày (604.800s)',
      visibleBotsLabel: 'Bot hiển thị tối đa (1–5)',
      swarmBotsLabel: 'Bot swarm tối đa (10–50)',
      speedLabel: 'Cho phép tăng tốc ở máy test cô lập (luôn KHÓA TẮT trên host thật)',
      issueBtn: 'Cấp Lease đã ký',
      issuing: 'Đang cấp…',
      issuedOk: 'Đã cấp lease ký Ed25519.',
      copyLease: 'Sao chép Lease JSON',
      copied: 'Đã sao chép!',
      leasesTitle: 'Danh sách Lease (Đang hoạt động & Đã thu hồi)',
      noLeases: 'Chưa có lease Dev/QA nào.',
      revokeBtn: 'Thu hồi ngay',
      revoking: 'Đang thu hồi…',
      revokedOk: 'Đã thu hồi lease và tăng policy revision.',
      statusActive: 'Hoạt động',
      statusRevoked: 'Đã thu hồi',
      statusExpired: 'Hết hạn',
      reportsTitle: 'Báo cáo QA PASS/FAIL trực tiếp',
      filterStatus: 'Trạng thái',
      filterSeverity: 'Mức độ',
      all: 'Tất cả',
      noReports: 'Không có báo cáo QA nào khớp bộ lọc.',
      viewScreenshot: 'Ảnh lỗi',
      packetsBtn: 'Gói tin',
      copyReport: 'Sao chép báo cáo',
      closeModal: 'Đóng',
      screenshotTitle: 'Ảnh chụp lỗi (Chỉ trong khung game)',
      packetsTitle: 'Chuỗi gói tin đã che dữ liệu nhạy cảm (tối đa 10)',
      noPackets: 'Không có gói tin đính kèm.',
      hostPickerLabel: 'Máy chủ đã đăng ký (tự điền)',
      hostPickerManual: 'Nhập thủ công…',
      errGeneric: 'Thao tác thất bại. Kiểm tra lại dữ liệu.',
      refreshBtn: 'Làm mới',
      langToggle: 'EN / VI',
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
    if (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang === 'vi') {
      return 'vi';
    }
    return 'en';
  }

  function str(lang, key) {
    var dict = DEV_QA_STRINGS[lang === 'vi' ? 'vi' : 'en'];
    return dict[key] || DEV_QA_STRINGS.en[key] || key;
  }

  function formatPacketsTail(packets) {
    if (!Array.isArray(packets)) return [];
    return packets.slice(0, 10).map(function (pkt) {
      var p = pkt && typeof pkt === 'object' ? pkt : {};
      return {
        opcode: String(p.opcode || '0x00'),
        direction: p.direction === 'S2C' ? 'S2C' : 'C2S',
        bytes: Number(p.bytes || 0),
        offsetMs: Number(p.offsetMs || 0),
        preview: String(p.preview || '<redacted>'),
      };
    });
  }

  function filterReports(reports, statusFilter, severityFilter) {
    var list = Array.isArray(reports) ? reports : [];
    return list.filter(function (rep) {
      if (statusFilter && statusFilter !== 'all' && rep.status !== statusFilter) return false;
      if (severityFilter && severityFilter !== 'all') {
        var findings = Array.isArray(rep.findings) ? rep.findings : [];
        var hasSeverity = findings.some(function (f) { return f && f.severity === severityFilter; });
        var countKey = severityFilter.toLowerCase();
        var countVal = rep.counts && typeof rep.counts[countKey] === 'number' ? rep.counts[countKey] : 0;
        if (!hasSeverity && countVal <= 0) return false;
      }
      return true;
    });
  }

  function buildCopyReportText(report) {
    var r = report && typeof report === 'object' ? report : {};
    var findings = Array.isArray(r.findings) ? r.findings : [];
    var sanitized = {
      reportId: r.reportId || '',
      leaseId: r.leaseId || '',
      scenarioId: r.scenarioId || '',
      clientKind: r.clientKind || 'web',
      seasonCode: r.seasonCode || '',
      buildVersion: r.buildVersion || '',
      status: r.status || 'PASS',
      counts: r.counts || { total: 0, passed: 0, failed: 0, p0: 0, p1: 0, p2: 0 },
      findings: findings.map(function (f) {
        return {
          severity: f.severity || 'P2',
          code: f.code || '',
          messageEn: f.messageEn || '',
          messageVi: f.messageVi || '',
          mapId: typeof f.mapId === 'number' ? f.mapId : 0,
          coords: f.coords || { x: 0, y: 0 },
          lastPacketsRedacted: formatPacketsTail(f.lastPacketsRedacted),
        };
      }),
    };
    return JSON.stringify(sanitized, null, 2);
  }

  function leaseStatus(lease, nowMs) {
    var payload = lease && lease.envelope && lease.envelope.payload ? lease.envelope.payload : {};
    if (payload.revoked || lease.revokedAtUtc) return 'revoked';
    var exp = Date.parse(payload.expiresAtUtc || '');
    if (!Number.isNaN(exp) && exp <= nowMs) return 'expired';
    return 'active';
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
    if (doc.getElementById('dev-qa-console-styles')) return;
    var style = doc.createElement('style');
    style.id = 'dev-qa-console-styles';
    style.textContent = [
      '.dqb-wrap{display:grid;gap:14px;max-width:100%;box-sizing:border-box}',
      '.dqb-card{border:1px solid rgba(128,128,128,.28);border-radius:10px;padding:14px;background:rgba(255,255,255,.03);box-sizing:border-box}',
      '.dqb-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}',
      '.dqb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:10px}',
      '.dqb-field{display:grid;gap:4px;font-size:13px;min-width:0;max-width:100%}',
      '.dqb-field input,.dqb-field select{min-height:44px;padding:8px 10px;border-radius:8px;border:1px solid rgba(128,128,128,.35);box-sizing:border-box;width:100%;max-width:100%;text-overflow:ellipsis}',
      '.dqb-btn{min-height:44px;padding:8px 14px;border-radius:8px;border:1px solid rgba(128,128,128,.35);cursor:pointer;font-weight:600}',
      '.dqb-btn-primary{background:#2563eb;color:#fff;border-color:#2563eb}',
      '.dqb-btn-danger{background:#dc2626;color:#fff;border-color:#dc2626}',
      '.dqb-badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700}',
      '.dqb-on,.dqb-pass,.dqb-active{background:#16a34a;color:#fff}',
      '.dqb-off,.dqb-expired{background:#6b7280;color:#fff}',
      '.dqb-fail,.dqb-revoked,.dqb-p0{background:#dc2626;color:#fff}',
      '.dqb-p1{background:#d97706;color:#fff}',
      '.dqb-p2{background:#2563eb;color:#fff}',
      '.dqb-table-wrap{overflow-x:auto;max-width:100%}',
      '.dqb-table{width:100%;border-collapse:collapse;font-size:13px}',
      '.dqb-table th,.dqb-table td{padding:8px;border-bottom:1px solid rgba(128,128,128,.22);text-align:left;vertical-align:top}',
      '.dqb-pre{max-height:220px;overflow:auto;padding:10px;border-radius:8px;background:rgba(0,0,0,.22);font-size:12px;white-space:pre-wrap;word-break:break-word}',
      '.dqb-modal-bg{position:fixed;inset:0;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:16px;z-index:9999}',
      '.dqb-modal{max-width:720px;width:100%;max-height:90vh;overflow:auto;background:#111827;color:#f9fafb;border-radius:12px;padding:16px;border:1px solid rgba(255,255,255,.18)}',
      '.dqb-modal img{max-width:100%;height:auto;border-radius:8px;display:block;margin:10px 0}',
    ].join('\n');
    (doc.head || doc.documentElement).appendChild(style);
  }

  function renderDevQaPanel(container, options) {
    var doc = container.ownerDocument || document;
    injectStyles(doc);
    var opts = options || {};
    var lang = getLang(opts.lang);
    var statusFilter = 'all';
    var severityFilter = 'all';
    var lastIssuedEnvelope = null;
    var loadError = '';
    var stateData = opts.initialState || null;
    var registeredHosts = Array.isArray(opts.initialHosts) ? opts.initialHosts : [];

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

    function openScreenshotModal(screenshotRef, findingCode) {
      var existing = doc.getElementById('dqb-screenshot-modal');
      if (existing) existing.remove();
      var closeBtn = makeEl(doc, 'button', { type: 'button', class: 'dqb-btn', text: str(lang, 'closeModal') });
      var img = makeEl(doc, 'img', { src: screenshotRef, alt: findingCode || str(lang, 'screenshotTitle') });
      var modal = makeEl(doc, 'div', { class: 'dqb-modal' }, [
        makeEl(doc, 'div', { class: 'dqb-row' }, [
          makeEl(doc, 'strong', { text: str(lang, 'screenshotTitle') + (findingCode ? ' · ' + findingCode : '') }),
          closeBtn,
        ]),
        img,
      ]);
      var backdrop = makeEl(doc, 'div', {
        id: 'dqb-screenshot-modal',
        class: 'dqb-modal-bg',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': str(lang, 'screenshotTitle'),
      }, [modal]);
      function close() {
        backdrop.remove();
        doc.removeEventListener('keydown', onKey);
      }
      function onKey(e) {
        if (e.key === 'Escape') close();
      }
      closeBtn.addEventListener('click', close);
      backdrop.addEventListener('click', function (e) { if (e.target === backdrop) close(); });
      doc.addEventListener('keydown', onKey);
      doc.body.appendChild(backdrop);
      closeBtn.focus();
    }

    function draw() {
      container.innerHTML = '';
      var data = stateData || { featureSwitchEnabled: false, policyRevision: 0, leases: [], reports: [] };
      var rootWrap = makeEl(doc, 'div', { class: 'dqb-wrap', 'data-testid': 'dqb-studio' });

      // Header + controls
      var langBtn = makeEl(doc, 'button', { type: 'button', class: 'dqb-btn', text: lang.toUpperCase() + ' · ' + str(lang, 'langToggle') });
      langBtn.addEventListener('click', function () {
        lang = lang === 'en' ? 'vi' : 'en';
        draw();
      });
      var refreshBtn = makeEl(doc, 'button', { type: 'button', class: 'dqb-btn', text: str(lang, 'refreshBtn') });
      refreshBtn.addEventListener('click', reload);

      rootWrap.appendChild(makeEl(doc, 'div', { class: 'dqb-card' }, [
        makeEl(doc, 'div', { class: 'dqb-row' }, [
          makeEl(doc, 'div', {}, [
            makeEl(doc, 'h2', { text: str(lang, 'title'), style: 'margin:0 0 4px 0' }),
            makeEl(doc, 'p', { text: str(lang, 'subtitle'), style: 'margin:0;opacity:.85;font-size:13px' }),
          ]),
          makeEl(doc, 'div', { class: 'dqb-row' }, [langBtn, refreshBtn]),
        ]),
        loadError ? makeEl(doc, 'p', { role: 'alert', style: 'margin:8px 0 0 0;color:#fca5a5;font-size:13px', text: loadError }) : null,
      ]));

      // Master switch card
      var switchOn = Boolean(data.featureSwitchEnabled);
      var switchBtn = makeEl(doc, 'button', {
        type: 'button',
        class: 'dqb-btn ' + (switchOn ? 'dqb-btn-danger' : 'dqb-btn-primary'),
        'data-testid': 'dqb-master-toggle',
        text: str(lang, switchOn ? 'turnOff' : 'turnOn'),
      });
      switchBtn.addEventListener('click', function () {
        switchBtn.disabled = true;
        requestApi('dev-qa-toggle', { enabled: !switchOn }).then(reload).catch(function () { switchBtn.disabled = false; });
      });

      rootWrap.appendChild(makeEl(doc, 'div', { class: 'dqb-card' }, [
        makeEl(doc, 'div', { class: 'dqb-row' }, [
          makeEl(doc, 'div', {}, [
            makeEl(doc, 'strong', { text: str(lang, 'masterTitle') }),
            ' ',
            makeEl(doc, 'span', { class: 'dqb-badge ' + (switchOn ? 'dqb-on' : 'dqb-off'), text: str(lang, switchOn ? 'masterOn' : 'masterOff') }),
            makeEl(doc, 'div', { text: str(lang, 'masterHint'), style: 'font-size:12px;opacity:.85;margin-top:4px' }),
            makeEl(doc, 'div', { text: str(lang, 'policyRev') + ': #' + String(data.policyRevision || 0), style: 'font-size:12px;opacity:.75;margin-top:2px' }),
          ]),
          switchBtn,
        ]),
      ]));

      // Issue Lease form
      var hostPickerSelect = makeEl(doc, 'select', { 'data-testid': 'dqb-host-picker' }, [
        makeEl(doc, 'option', { value: '', text: str(lang, 'hostPickerManual') }),
      ].concat(registeredHosts.map(function (h) {
        var label = (h.serverName || h.hostId || h.machineId || 'Host') + ' (' + String(h.machineId || h.hostId || '') + ') · ' + String(h.status || 'offline');
        return makeEl(doc, 'option', { value: String(h.machineId || h.hostId || ''), text: label });
      })));
      var emailInput = makeEl(doc, 'input', { type: 'email', required: 'true', placeholder: str(lang, 'emailPlaceholder'), 'data-testid': 'dqb-email' });
      var hostInput = makeEl(doc, 'input', { type: 'text', placeholder: str(lang, 'hostIdPlaceholder'), maxlength: '16', 'data-testid': 'dqb-hostid' });
      var originInput = makeEl(doc, 'input', { type: 'text', placeholder: str(lang, 'originPlaceholder'), 'data-testid': 'dqb-origin' });
      hostPickerSelect.addEventListener('change', function () {
        var chosen = registeredHosts.find(function (h) { return String(h.machineId || h.hostId || '') === hostPickerSelect.value; });
        if (!chosen) return;
        hostInput.value = String(chosen.machineId || chosen.hostId || '');
        if (chosen.websiteOrigin) originInput.value = String(chosen.websiteOrigin);
        if (chosen.ownerEmail) emailInput.value = String(chosen.ownerEmail);
      });
      var ttlSelect = makeEl(doc, 'select', { 'data-testid': 'dqb-ttl' }, [
        makeEl(doc, 'option', { value: '24h', text: str(lang, 'ttl24h') }),
        makeEl(doc, 'option', { value: '7d', text: str(lang, 'ttl7d') }),
      ]);
      var visInput = makeEl(doc, 'input', { type: 'number', min: '1', max: '5', value: '5', 'data-testid': 'dqb-visible-bots' });
      var swarmInput = makeEl(doc, 'input', { type: 'number', min: '10', max: '50', value: '50', 'data-testid': 'dqb-swarm-bots' });
      var speedCheck = makeEl(doc, 'input', { type: 'checkbox', 'data-testid': 'dqb-speed-toggle', style: 'width:20px;min-height:20px' });
      var formStatus = makeEl(doc, 'p', { role: 'status', style: 'margin:6px 0 0 0;font-size:13px' });
      var issueBtn = makeEl(doc, 'button', { type: 'submit', class: 'dqb-btn dqb-btn-primary', text: str(lang, 'issueBtn'), 'data-testid': 'dqb-issue-btn' });

      var form = makeEl(doc, 'form', { class: 'dqb-card' }, [
        makeEl(doc, 'h3', { text: str(lang, 'issueTitle'), style: 'margin:0 0 10px 0' }),
        makeEl(doc, 'label', { class: 'dqb-field', style: 'margin-bottom:10px' }, [str(lang, 'hostPickerLabel'), hostPickerSelect]),
        makeEl(doc, 'div', { class: 'dqb-grid' }, [
          makeEl(doc, 'label', { class: 'dqb-field' }, [str(lang, 'emailLabel'), emailInput]),
          makeEl(doc, 'label', { class: 'dqb-field' }, [str(lang, 'hostIdLabel'), hostInput]),
          makeEl(doc, 'label', { class: 'dqb-field' }, [str(lang, 'originLabel'), originInput]),
          makeEl(doc, 'label', { class: 'dqb-field' }, [str(lang, 'ttlLabel'), ttlSelect]),
          makeEl(doc, 'label', { class: 'dqb-field' }, [str(lang, 'visibleBotsLabel'), visInput]),
          makeEl(doc, 'label', { class: 'dqb-field' }, [str(lang, 'swarmBotsLabel'), swarmInput]),
        ]),
        makeEl(doc, 'label', { style: 'display:flex;gap:8px;align-items:center;margin:10px 0;font-size:13px' }, [speedCheck, str(lang, 'speedLabel')]),
        issueBtn,
        formStatus,
      ]);

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        issueBtn.disabled = true;
        issueBtn.textContent = str(lang, 'issuing');
        formStatus.textContent = '';
        requestApi('dev-qa-issue', {
          devGoogleEmail: emailInput.value.trim(),
          targetHostId: hostInput.value.trim(),
          targetOrigin: originInput.value.trim(),
          ttl: ttlSelect.value,
          maxVisibleBots: Number(visInput.value),
          maxSwarmBots: Number(swarmInput.value),
          allowIsolatedTestSpeedMultiplier: Boolean(speedCheck.checked),
        }).then(function (res) {
          lastIssuedEnvelope = res && res.envelope ? res.envelope : null;
          formStatus.textContent = str(lang, 'issuedOk');
          return reload();
        }).catch(function (err) {
          formStatus.textContent = err && err.message ? err.message : str(lang, 'errGeneric');
        }).finally(function () {
          issueBtn.disabled = false;
          issueBtn.textContent = str(lang, 'issueBtn');
        });
      });
      rootWrap.appendChild(form);

      if (lastIssuedEnvelope) {
        var leaseJson = JSON.stringify(lastIssuedEnvelope, null, 2);
        var copyLeaseBtn = makeEl(doc, 'button', { type: 'button', class: 'dqb-btn', text: str(lang, 'copyLease') });
        copyLeaseBtn.addEventListener('click', function () { copyText(leaseJson, copyLeaseBtn); });
        rootWrap.appendChild(makeEl(doc, 'div', { class: 'dqb-card' }, [
          makeEl(doc, 'div', { class: 'dqb-row' }, [
            makeEl(doc, 'strong', { text: lastIssuedEnvelope.payload.leaseId }),
            copyLeaseBtn,
          ]),
          makeEl(doc, 'pre', { class: 'dqb-pre', text: leaseJson }),
        ]));
      }

      // Leases table
      var leases = Array.isArray(data.leases) ? data.leases : [];
      var leasesCard = makeEl(doc, 'div', { class: 'dqb-card' }, [
        makeEl(doc, 'h3', { text: str(lang, 'leasesTitle') + ' (' + leases.length + ')', style: 'margin:0 0 10px 0' }),
      ]);
      if (leases.length === 0) {
        leasesCard.appendChild(makeEl(doc, 'p', { text: str(lang, 'noLeases'), style: 'margin:0;opacity:.8' }));
      } else {
        var nowMs = Date.now();
        var lBody = makeEl(doc, 'tbody');
        leases.forEach(function (lease) {
          var p = lease.envelope && lease.envelope.payload ? lease.envelope.payload : {};
          var st = leaseStatus(lease, nowMs);
          var badgeClass = st === 'active' ? 'dqb-active' : st === 'revoked' ? 'dqb-revoked' : 'dqb-expired';
          var badgeText = str(lang, st === 'active' ? 'statusActive' : st === 'revoked' ? 'statusRevoked' : 'statusExpired');
          var actionCell = makeEl(doc, 'td');
          if (st === 'active') {
            var revBtn = makeEl(doc, 'button', {
              type: 'button',
              class: 'dqb-btn dqb-btn-danger',
              'data-revoke-id': p.leaseId,
              text: str(lang, 'revokeBtn'),
            });
            revBtn.addEventListener('click', function () {
              revBtn.disabled = true;
              revBtn.textContent = str(lang, 'revoking');
              requestApi('dev-qa-revoke', { leaseId: p.leaseId }).then(reload).catch(function () {
                revBtn.disabled = false;
                revBtn.textContent = str(lang, 'revokeBtn');
              });
            });
            actionCell.appendChild(revBtn);
          } else {
            actionCell.textContent = lease.revokedAtUtc || p.expiresAtUtc || '';
          }
          lBody.appendChild(makeEl(doc, 'tr', {}, [
            makeEl(doc, 'td', { text: p.leaseId || '' }),
            makeEl(doc, 'td', { text: lease.devGoogleMasked || '' }),
            makeEl(doc, 'td', { text: [p.targetHostId, lease.targetOriginLabel].filter(Boolean).join(' · ') }),
            makeEl(doc, 'td', { text: String(p.maxVisibleBots || 0) + ' / ' + String(p.maxSwarmBots || 0) }),
            makeEl(doc, 'td', {}, [makeEl(doc, 'span', { class: 'dqb-badge ' + badgeClass, text: badgeText })]),
            actionCell,
          ]));
        });
        leasesCard.appendChild(makeEl(doc, 'div', { class: 'dqb-table-wrap' }, [
          makeEl(doc, 'table', { class: 'dqb-table' }, [
            makeEl(doc, 'thead', {}, [
              makeEl(doc, 'tr', {}, [
                makeEl(doc, 'th', { text: 'Lease' }),
                makeEl(doc, 'th', { text: 'Dev' }),
                makeEl(doc, 'th', { text: 'Target' }),
                makeEl(doc, 'th', { text: 'Vis / Swarm' }),
                makeEl(doc, 'th', { text: 'Status' }),
                makeEl(doc, 'th', { text: 'Action' }),
              ]),
            ]),
            lBody,
          ]),
        ]));
      }
      rootWrap.appendChild(leasesCard);

      // Reports feed
      var allReports = Array.isArray(data.reports) ? data.reports : [];
      var filtered = filterReports(allReports, statusFilter, severityFilter);
      var statusSel = makeEl(doc, 'select', { 'data-testid': 'dqb-filter-status' }, [
        makeEl(doc, 'option', { value: 'all', text: str(lang, 'filterStatus') + ': ' + str(lang, 'all') }),
        makeEl(doc, 'option', { value: 'PASS', text: 'PASS' }),
        makeEl(doc, 'option', { value: 'FAIL', text: 'FAIL' }),
      ]);
      statusSel.value = statusFilter;
      statusSel.addEventListener('change', function () { statusFilter = statusSel.value; draw(); });

      var sevSel = makeEl(doc, 'select', { 'data-testid': 'dqb-filter-severity' }, [
        makeEl(doc, 'option', { value: 'all', text: str(lang, 'filterSeverity') + ': ' + str(lang, 'all') }),
        makeEl(doc, 'option', { value: 'P0', text: 'P0' }),
        makeEl(doc, 'option', { value: 'P1', text: 'P1' }),
        makeEl(doc, 'option', { value: 'P2', text: 'P2' }),
      ]);
      sevSel.value = severityFilter;
      sevSel.addEventListener('change', function () { severityFilter = sevSel.value; draw(); });

      var reportsCard = makeEl(doc, 'div', { class: 'dqb-card' }, [
        makeEl(doc, 'div', { class: 'dqb-row', style: 'margin-bottom:10px' }, [
          makeEl(doc, 'h3', { text: str(lang, 'reportsTitle') + ' (' + filtered.length + ')', style: 'margin:0' }),
          makeEl(doc, 'div', { class: 'dqb-row' }, [statusSel, sevSel]),
        ]),
      ]);

      if (filtered.length === 0) {
        reportsCard.appendChild(makeEl(doc, 'p', { text: str(lang, 'noReports'), style: 'margin:0;opacity:.8' }));
      } else {
        var rBody = makeEl(doc, 'tbody');
        filtered.forEach(function (rep) {
          var counts = rep.counts || { p0: 0, p1: 0, p2: 0 };
          var findings = Array.isArray(rep.findings) ? rep.findings : [];
          var sevCell = makeEl(doc, 'td', {}, [
            makeEl(doc, 'span', { class: 'dqb-badge dqb-p0', text: 'P0:' + String(counts.p0 || 0) }), ' ',
            makeEl(doc, 'span', { class: 'dqb-badge dqb-p1', text: 'P1:' + String(counts.p1 || 0) }), ' ',
            makeEl(doc, 'span', { class: 'dqb-badge dqb-p2', text: 'P2:' + String(counts.p2 || 0) }),
          ]);
          var detailsCell = makeEl(doc, 'td');
          findings.forEach(function (f) {
            var msg = lang === 'vi' ? (f.messageVi || f.messageEn) : (f.messageEn || f.messageVi);
            var coordsText = f.coords ? ' (' + f.coords.x + ',' + f.coords.y + ')' : '';
            var line = makeEl(doc, 'div', { style: 'margin-bottom:6px' }, [
              makeEl(doc, 'span', { class: 'dqb-badge dqb-' + String(f.severity || 'P2').toLowerCase(), text: f.severity || 'P2' }),
              ' ',
              makeEl(doc, 'strong', { text: f.code || '' }),
              ' [map ' + String(f.mapId || 0) + coordsText + '] ',
              msg || '',
            ]);
            if (f.screenshotRef) {
              var shotBtn = makeEl(doc, 'button', { type: 'button', class: 'dqb-btn', style: 'margin-left:6px;min-height:44px', text: str(lang, 'viewScreenshot') });
              shotBtn.addEventListener('click', function () { openScreenshotModal(f.screenshotRef, f.code); });
              line.appendChild(shotBtn);
            }
            var packets = formatPacketsTail(f.lastPacketsRedacted);
            if (packets.length > 0) {
              var pktDetails = makeEl(doc, 'details', { style: 'margin-top:4px' }, [
                makeEl(doc, 'summary', { text: str(lang, 'packetsBtn') + ' (' + packets.length + ')' }),
                makeEl(doc, 'pre', { class: 'dqb-pre', text: JSON.stringify(packets, null, 2) }),
              ]);
              line.appendChild(pktDetails);
            }
            detailsCell.appendChild(line);
          });

          var copyBtn = makeEl(doc, 'button', { type: 'button', class: 'dqb-btn', 'data-copy-report': rep.reportId, text: str(lang, 'copyReport') });
          copyBtn.addEventListener('click', function () { copyText(buildCopyReportText(rep), copyBtn); });

          rBody.appendChild(makeEl(doc, 'tr', {}, [
            makeEl(doc, 'td', { text: String(rep.scenarioId || '') + ' · ' + String(rep.clientKind || 'web') + ' (' + String(rep.seasonCode || '') + ')' }),
            makeEl(doc, 'td', {}, [makeEl(doc, 'span', { class: 'dqb-badge ' + (rep.status === 'FAIL' ? 'dqb-fail' : 'dqb-pass'), text: rep.status || 'PASS' })]),
            sevCell,
            detailsCell,
            makeEl(doc, 'td', {}, [copyBtn]),
          ]));
        });
        reportsCard.appendChild(makeEl(doc, 'div', { class: 'dqb-table-wrap' }, [
          makeEl(doc, 'table', { class: 'dqb-table' }, [
            makeEl(doc, 'thead', {}, [
              makeEl(doc, 'tr', {}, [
                makeEl(doc, 'th', { text: 'Scenario' }),
                makeEl(doc, 'th', { text: 'Status' }),
                makeEl(doc, 'th', { text: 'Severity' }),
                makeEl(doc, 'th', { text: 'Findings' }),
                makeEl(doc, 'th', { text: 'Report' }),
              ]),
            ]),
            rBody,
          ]),
        ]));
      }
      rootWrap.appendChild(reportsCard);
      container.appendChild(rootWrap);
    }

    function reload() {
      return Promise.all([
        requestApi('dev-qa'),
        typeof fetch === 'function'
          ? fetch('/api/console/host-picker', { credentials: 'same-origin', headers: { 'X-Console': '1' } })
              .then(function (r) { return r.ok ? r.json() : null; })
              .catch(function () { return null; })
          : Promise.resolve(null),
      ]).then(function (results) {
        loadError = '';
        stateData = results[0];
        if (results[1] && Array.isArray(results[1].hosts)) registeredHosts = results[1].hosts;
        draw();
      }).catch(function (err) {
        loadError = err && err.message ? err.message : str(lang, 'errGeneric');
        draw();
      });
    }

    if (stateData) {
      draw();
    } else {
      draw();
      reload();
    }

    return { reload: reload, draw: draw };
  }

  function mountIntoHubConsole() {
    if (typeof document === 'undefined') return;
    var tabsEl = document.getElementById('tabs');
    var viewEl = document.getElementById('view');
    var viewTitleEl = document.getElementById('view-title');
    var menuEl = document.getElementById('menu');
    if (!tabsEl || !viewEl || !viewTitleEl) return;
    if (tabsEl.querySelector('[data-tab="dev-qa"]')) return;

    var tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.setAttribute('data-tab', 'dev-qa');
    tabBtn.setAttribute('aria-pressed', 'false');
    tabBtn.textContent = str(getLang(), 'tabLabel');

    var logoutBtn = tabsEl.querySelector('.tabs-logout');
    if (logoutBtn) tabsEl.insertBefore(tabBtn, logoutBtn);
    else tabsEl.appendChild(tabBtn);

    function activateDevQaTab() {
      var buttons = tabsEl.querySelectorAll('button');
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].setAttribute('aria-pressed', buttons[i] === tabBtn ? 'true' : 'false');
      }
      if (menuEl) menuEl.setAttribute('aria-expanded', 'false');
      viewTitleEl.textContent = str(getLang(), 'tabLabel');
      viewEl.innerHTML = '';
      renderDevQaPanel(viewEl, {});
    }

    tabBtn.addEventListener('click', activateDevQaTab);
    tabsEl.addEventListener('click', function (e) {
      if (e.target && e.target !== tabBtn && e.target.tagName === 'BUTTON') {
        tabBtn.setAttribute('aria-pressed', 'false');
      }
    });
  }

  var apiObj = {
    DEV_QA_STRINGS: DEV_QA_STRINGS,
    formatPacketsTail: formatPacketsTail,
    filterReports: filterReports,
    buildCopyReportText: buildCopyReportText,
    renderDevQaPanel: renderDevQaPanel,
    mountIntoHubConsole: mountIntoHubConsole,
  };

  root.HnmoDevQaConsole = apiObj;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = apiObj;
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountIntoHubConsole);
    else mountIntoHubConsole();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
