(function (root) {
  'use strict';

  var HMB_SWITCH_CATALOG = [
    {
      key: 'autoplay_human_loop',
      defaultOff: true,
      labelEn: 'Human-Like AutoPlay Loop (Auto-Reset, Auto-Stat, Map Progression, Anti-PK)',
      labelVi: 'AutoPlay Giống Người (Tự Reset, Cộng điểm, Chuyển Map, Tránh PK)',
    },
    {
      key: 'smart_bots_v2',
      defaultOff: true,
      labelEn: 'Smart Bots v2 (Yield-to-Player, Dynamic Population, Natural Cycle)',
      labelVi: 'Bot Thông minh v2 (Nhường Bãi, Điều chỉnh Số lượng, Chu kỳ Tự nhiên)',
    },
    {
      key: 'mobile_afk_companion',
      defaultOff: true,
      labelEn: 'Mobile AFK Companion (Zero-3D Status, Loot Feed & 4 Quick Actions)',
      labelVi: 'Trợ lý AFK Di động (Theo dõi Nhẹ, Vật phẩm & 4 Thao tác Nhanh)',
    },
  ];

  var SWITCHES_STRINGS = {
    en: {
      tabLabel: 'AutoPlay & Smart Bots',
      title: 'Tab 2 · Human AutoPlay, Smart Bots v2 & Mobile Companion Switches',
      subtitle: 'All 3 switches default OFF (false) and fail closed. Hosts only unlock when enabled globally, via Referral Prize Ladder, or via an Ed25519 per-host Test Grant.',
      statusOn: 'ON',
      statusOff: 'OFF (DEFAULT)',
      turnOn: 'Turn ON',
      turnOff: 'Turn OFF',
      refreshBtn: 'Refresh',
      langToggle: 'EN / VI',
      saveFailed: 'Could not save switch. Please try again.',
      errGeneric: 'Failed to update switch state.',
      referralTitle: 'Host Referral Prize Program (AutoPlay at 5 qualified hosts)',
      referralSub: 'Opt-in referral program: invited hosts linked via Account Portal accumulate days & uptime from server heartbeats.',
    },
    vi: {
      tabLabel: 'AutoPlay & Bot v2',
      title: 'Tab 2 · Công tắc AutoPlay Giống Người, Bot v2 & Trợ lý Di động',
      subtitle: 'Cả 3 công tắc mặc định TẮT (false). Host chỉ mở khóa khi bật toàn cục, qua Bậc Thưởng Giới thiệu hoặc qua Cấp Quyền Thử nghiệm ký Ed25519.',
      statusOn: 'BẬT',
      statusOff: 'TẮT (MẶC ĐỊNH)',
      turnOn: 'Bật',
      turnOff: 'Tắt',
      refreshBtn: 'Làm mới',
      langToggle: 'EN / VI',
      saveFailed: 'Không thể lưu công tắc. Vui lòng thử lại.',
      errGeneric: 'Không thể cập nhật trạng thái công tắc.',
      referralTitle: 'Chương trình Thưởng Giới thiệu Host (AutoPlay ở mốc 5 host)',
      referralSub: 'Chương trình giới thiệu tự nguyện: host được mời liên kết qua Cổng Tài khoản sẽ tích lũy ngày và giờ hoạt động từ heartbeat.',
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
    var dict = SWITCHES_STRINGS[lang === 'vi' ? 'vi' : 'en'];
    return dict[key] || SWITCHES_STRINGS.en[key] || key;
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
    if (doc.getElementById('hmb-switches-styles')) return;
    var style = doc.createElement('style');
    style.id = 'hmb-switches-styles';
    style.textContent = [
      '.hms-wrap{display:grid;gap:14px;max-width:100%;box-sizing:border-box}',
      '.hms-card{border:1px solid rgba(128,128,128,.28);border-radius:10px;padding:14px;background:rgba(255,255,255,.03);box-sizing:border-box}',
      '.hms-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}',
      '.hms-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:10px}',
      '.hms-btn{min-height:44px;padding:8px 14px;border-radius:8px;border:1px solid rgba(128,128,128,.35);cursor:pointer;font-weight:600}',
      '.hms-btn-on{background:#2563eb;color:#fff;border-color:#2563eb}',
      '.hms-btn-off{background:#dc2626;color:#fff;border-color:#dc2626}',
      '.hms-badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700}',
      '.hms-on{background:#16a34a;color:#fff}',
      '.hms-off{background:#6b7280;color:#fff}',
    ].join('\n');
    (doc.head || doc.documentElement).appendChild(style);
  }

  function renderSwitchesPanel(container, options) {
    var doc = container.ownerDocument || document;
    injectStyles(doc);
    var opts = options || {};
    var lang = getLang(opts.lang);
    var switchState = opts.initialSwitches || {
      autoplay_human_loop: false,
      smart_bots_v2: false,
      mobile_afk_companion: false,
    };
    var referralEnabled = Boolean(opts.initialReferralEnabled);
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
            var msg = (d && (lang === 'vi' ? d.errorVi : d.errorEn)) || (d && (d.errorEn || d.errorVi)) || str(lang, 'saveFailed');
            throw new Error(msg);
          }
          return d;
        });
      });
    };

    function draw() {
      container.innerHTML = '';
      var rootWrap = makeEl(doc, 'div', { class: 'hms-wrap', 'data-testid': 'hmb-switches-panel' });

      var langBtn = makeEl(doc, 'button', { type: 'button', class: 'hms-btn', text: lang.toUpperCase() + ' · ' + str(lang, 'langToggle') });
      langBtn.addEventListener('click', function () { lang = lang === 'en' ? 'vi' : 'en'; draw(); });
      var refreshBtn = makeEl(doc, 'button', { type: 'button', class: 'hms-btn', text: str(lang, 'refreshBtn') });
      refreshBtn.addEventListener('click', reload);

      rootWrap.appendChild(makeEl(doc, 'div', { class: 'hms-card' }, [
        makeEl(doc, 'div', { class: 'hms-row' }, [
          makeEl(doc, 'div', {}, [
            makeEl(doc, 'h2', { text: str(lang, 'title'), style: 'margin:0 0 4px 0' }),
            makeEl(doc, 'p', { text: str(lang, 'subtitle'), style: 'margin:0;opacity:.85;font-size:13px' }),
          ]),
          makeEl(doc, 'div', { class: 'hms-row' }, [langBtn, refreshBtn]),
        ]),
        loadError ? makeEl(doc, 'p', { role: 'alert', style: 'margin:8px 0 0 0;color:#fca5a5;font-size:13px', text: loadError }) : null,
      ]));

      var cards = HMB_SWITCH_CATALOG.map(function (item) {
        var enabled = Boolean(switchState[item.key]);
        var btn = makeEl(doc, 'button', {
          type: 'button',
          class: 'hms-btn ' + (enabled ? 'hms-btn-off' : 'hms-btn-on'),
          'data-switch-toggle': item.key,
          text: str(lang, enabled ? 'turnOff' : 'turnOn'),
        });
        btn.addEventListener('click', function () {
          btn.disabled = true;
          requestApi('features-policy', { switchKey: item.key, enabled: !enabled })
            .then(function (res) {
              if (!res || res.ok === false) throw new Error(str(lang, 'saveFailed'));
              if (res.switches && typeof res.switches === 'object') {
                HMB_SWITCH_CATALOG.forEach(function (entry) {
                  switchState[entry.key] = Boolean(res.switches[entry.key]);
                });
              } else {
                switchState[item.key] = !enabled;
              }
              loadError = '';
              draw();
            })
            .catch(function (err) {
              btn.disabled = false;
              loadError = err && err.message ? err.message : str(lang, 'saveFailed');
              draw();
            });
        });
        return makeEl(doc, 'div', { class: 'hms-card', 'data-switch-card': item.key }, [
          makeEl(doc, 'div', { class: 'hms-row' }, [
            makeEl(doc, 'div', {}, [
              makeEl(doc, 'strong', { text: item.key }),
              ' ',
              makeEl(doc, 'span', { class: 'hms-badge ' + (enabled ? 'hms-on' : 'hms-off'), text: str(lang, enabled ? 'statusOn' : 'statusOff') }),
              makeEl(doc, 'p', { text: lang === 'vi' ? item.labelVi : item.labelEn, style: 'margin:6px 0 0 0;font-size:13px;opacity:.85' }),
            ]),
            btn,
          ]),
        ]);
      });

      rootWrap.appendChild(makeEl(doc, 'div', { class: 'hms-grid' }, cards));

      var refBtn = makeEl(doc, 'button', {
        type: 'button',
        class: 'hms-btn ' + (referralEnabled ? 'hms-btn-off' : 'hms-btn-on'),
        'data-referral-toggle': 'true',
        text: str(lang, referralEnabled ? 'turnOff' : 'turnOn'),
      });
      refBtn.addEventListener('click', function () {
        refBtn.disabled = true;
        requestApi('referral-program', { op: 'toggle', enabled: !referralEnabled })
          .then(function (res) {
            referralEnabled = Boolean(res && res.config ? res.config.enabled : !referralEnabled);
            loadError = '';
            draw();
          })
          .catch(function (err) {
            refBtn.disabled = false;
            loadError = err && err.message ? err.message : str(lang, 'saveFailed');
            draw();
          });
      });
      rootWrap.appendChild(makeEl(doc, 'div', { class: 'hms-card', 'data-referral-card': 'true' }, [
        makeEl(doc, 'div', { class: 'hms-row' }, [
          makeEl(doc, 'div', {}, [
            makeEl(doc, 'strong', { text: str(lang, 'referralTitle') }),
            ' ',
            makeEl(doc, 'span', { class: 'hms-badge ' + (referralEnabled ? 'hms-on' : 'hms-off'), text: str(lang, referralEnabled ? 'statusOn' : 'statusOff') }),
            makeEl(doc, 'p', { text: str(lang, 'referralSub'), style: 'margin:6px 0 0 0;font-size:13px;opacity:.85' }),
          ]),
          refBtn,
        ]),
      ]));

      container.appendChild(rootWrap);
    }

    function reload() {
      return requestApi('features').then(function (res) {
        loadError = '';
        if (res && res.switches && typeof res.switches === 'object') {
          HMB_SWITCH_CATALOG.forEach(function (item) {
            switchState[item.key] = Boolean(res.switches[item.key]);
          });
        }
        if (res && res.referralProgram) {
          referralEnabled = Boolean(res.referralProgram.enabled);
        }
        draw();
      }).catch(function (err) {
        loadError = err && err.message ? err.message : str(lang, 'errGeneric');
        draw();
      });
    }

    draw();
    if (!opts.initialSwitches) reload();
    return { reload: reload, draw: draw };
  }

  function mountIntoHubConsole() {
    if (typeof document === 'undefined') return;
    var tabsEl = document.getElementById('tabs');
    var viewEl = document.getElementById('view');
    var viewTitleEl = document.getElementById('view-title');
    var menuEl = document.getElementById('menu');
    if (!tabsEl || !viewEl || !viewTitleEl) return;
    if (tabsEl.querySelector('[data-tab="hmb-switches"]')) return;

    var tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.setAttribute('data-tab', 'hmb-switches');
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
      renderSwitchesPanel(viewEl, {});
    });
    tabsEl.addEventListener('click', function (e) {
      if (e.target && e.target !== tabBtn && e.target.tagName === 'BUTTON') {
        tabBtn.setAttribute('aria-pressed', 'false');
      }
    });
  }

  var apiObj = {
    HMB_SWITCH_CATALOG: HMB_SWITCH_CATALOG,
    SWITCHES_STRINGS: SWITCHES_STRINGS,
    renderSwitchesPanel: renderSwitchesPanel,
    mountIntoHubConsole: mountIntoHubConsole,
  };

  root.HnmoHmbSwitchesConsole = apiObj;
  if (typeof module !== 'undefined' && module.exports) module.exports = apiObj;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountIntoHubConsole);
    else mountIntoHubConsole();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
