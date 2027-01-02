(function (root) {
  'use strict';

  var STRINGS = {
    en: {
      tabLabel: 'Referral steps',
      heading: 'Referral reward steps',
      subtitle: 'Configure which gifts hosts earn by inviting verified hosts. Editing or removing a step never takes back gifts already earned.',
      hostsUnit: 'hosts',
      forever: 'forever',
      daysUnit: 'days',
      edit: 'Edit',
      remove: 'Remove',
      confirmRemoveTitle: 'This step has change history. Hosts who already earned it keep their gift. Remove this step?',
      confirmRemove: 'Confirm remove',
      keepStep: 'Keep step',
      hostsLabel: 'Number of hosts (1–1000)',
      giftLabel: 'Gift (allowed list only)',
      durationLabel: 'Duration (days, empty = forever)',
      durationPlaceholder: 'Empty = forever',
      saveChanges: 'Save changes',
      addStep: 'Add step',
      cancel: 'Cancel',
      historyTitle: 'Change history',
      emptySteps: 'No steps configured yet.',
      emptyHistory: 'No changes recorded yet.',
      refresh: 'Refresh',
      langToggle: 'EN / VI',
      loadFailed: 'Could not load referral steps.',
      saveFailed: 'Could not save step.',
      removeFailed: 'Could not remove step.',
      corruptAlertPrefix: 'Warning: unreadable earned-gift file(s) detected. Please inspect before the 14-day policy expires: ',
      added: 'Added',
      edited: 'Edited',
      removed: 'Removed',
      ownerActor: 'owner',
    },
    vi: {
      tabLabel: 'Bậc giới thiệu',
      heading: 'Bậc thưởng giới thiệu',
      subtitle: 'Thiết lập phần quà host nhận được khi mời thêm host hợp lệ. Sửa hoặc xóa bậc thưởng không bao giờ thu hồi quà đã nhận.',
      hostsUnit: 'host',
      forever: 'vĩnh viễn',
      daysUnit: 'ngày',
      edit: 'Sửa',
      remove: 'Xóa',
      confirmRemoveTitle: 'Bậc thưởng này đã có lịch sử thay đổi. Host đã nhận quà vẫn giữ nguyên phần quà. Bạn chắc chắn muốn xóa bậc này?',
      confirmRemove: 'Xác nhận xóa',
      keepStep: 'Giữ lại',
      hostsLabel: 'Số lượng host (1–1000)',
      giftLabel: 'Phần quà (chỉ từ danh sách được phép)',
      durationLabel: 'Thời hạn (ngày, để trống = vĩnh viễn)',
      durationPlaceholder: 'Để trống = vĩnh viễn',
      saveChanges: 'Lưu thay đổi',
      addStep: 'Thêm bậc thưởng',
      cancel: 'Hủy',
      historyTitle: 'Lịch sử thay đổi',
      emptySteps: 'Chưa có bậc thưởng nào.',
      emptyHistory: 'Chưa có lịch sử thay đổi.',
      refresh: 'Làm mới',
      langToggle: 'EN / VI',
      loadFailed: 'Không thể tải bậc thưởng giới thiệu.',
      saveFailed: 'Không thể lưu bậc thưởng.',
      removeFailed: 'Không thể xóa bậc thưởng.',
      corruptAlertPrefix: 'Cảnh báo: phát hiện tệp quà đã nhận bị hỏng. Vui lòng kiểm tra trước khi policy 14 ngày hết hạn: ',
      added: 'Thêm',
      edited: 'Sửa',
      removed: 'Xóa',
      ownerActor: 'chủ dự án',
    },
  };

  function getLang(overrideLang) {
    if (overrideLang === 'vi' || overrideLang === 'en') return overrideLang;
    try {
      if (typeof localStorage !== 'undefined') {
        var saved = localStorage.getItem('hnmo-console-lang');
        if (saved === 'vi' || saved === 'en') return saved;
      }
    } catch (_e) { /* ignore */ }
    if (typeof document !== 'undefined' && document.documentElement) {
      var docLang = String(document.documentElement.lang || '').toLowerCase();
      if (docLang.indexOf('vi') === 0) return 'vi';
    }
    return 'en';
  }

  function str(lang, key) {
    var dict = STRINGS[lang === 'vi' ? 'vi' : 'en'];
    return dict[key] || STRINGS.en[key] || key;
  }

  function formatAction(lang, action) {
    if (action === 'add') return str(lang, 'added');
    if (action === 'edit') return str(lang, 'edited');
    return str(lang, 'removed');
  }

  function formatActor(lang, by) {
    var raw = String(by || 'owner');
    return lang === 'vi' && raw.toLowerCase() === 'owner' ? str(lang, 'ownerActor') : raw;
  }

  function formatSydney(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    try {
      var parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Australia/Sydney',
        day: 'numeric',
        month: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(d);
      var get = function (t) {
        for (var i = 0; i < parts.length; i++) {
          if (parts[i].type === t) return parts[i].value || '';
        }
        return '';
      };
      return get('day') + '/' + get('month') + '/' + get('year') + ' ' + get('hour') + ':' + get('minute');
    } catch (_e) {
      return String(iso || '');
    }
  }

  function giftLabel(lang, key, allowedGifts) {
    var list = allowedGifts || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].key === key) {
        return lang === 'vi' ? list[i].labelVi : list[i].labelEn;
      }
    }
    return key;
  }

  function getConsoleBase() {
    if (typeof BASE === 'string') return BASE;
    if (typeof root.BASE === 'string') return root.BASE;
    return '';
  }

  function makeRequestApi(opts, getCurrentLang) {
    if (opts && typeof opts.api === 'function') return opts.api;
    return function (action, body) {
      // Call fetch directly (same URL/header/credentials as console api()) so errorEn/errorVi are preserved instead of raw code.
      var base = getConsoleBase();
      var init = body !== undefined
        ? {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-Console': '1' },
            body: JSON.stringify(body),
          }
        : {
            method: 'GET',
            credentials: 'same-origin',
            headers: { 'X-Console': '1' },
          };
      return fetch(base + '/api/' + action, init).then(function (r) {
        if (r.status === 401) {
          if (typeof showLogin === 'function') showLogin();
          else if (typeof root.showLogin === 'function') root.showLogin();
        }
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok || (d && d.ok === false)) {
            var lang = getCurrentLang();
            var msg = (d && (lang === 'vi' ? d.errorVi : d.errorEn)) ||
              (d && (d.errorEn || d.errorVi || d.error)) ||
              str(lang, 'saveFailed');
            throw new Error(msg);
          }
          return d;
        });
      });
    };
  }

  function renderReferralStepsPanel(container, options) {
    var doc = container.ownerDocument || document;
    var opts = options || {};
    var lang = getLang(opts.lang);
    var state = {
      steps: Array.isArray(opts.initialSteps) ? opts.initialSteps.slice() : [],
      history: Array.isArray(opts.initialHistory) ? opts.initialHistory.slice() : [],
      allowedGifts: Array.isArray(opts.allowedGifts) ? opts.allowedGifts.slice() : [],
      corruptAlerts: Array.isArray(opts.corruptAlerts) ? opts.corruptAlerts.slice() : [],
      editingId: null,
      confirmDeleteId: null,
      error: '',
      loading: false,
    };

    var requestApi = makeRequestApi(opts, function () { return lang; });

    function draw() {
      container.innerHTML = '';
      var section = doc.createElement('section');
      section.id = 'hnmo-referral-steps-console';
      section.setAttribute('data-testid', 'referral-steps-panel');
      section.style.cssText = 'display:grid;gap:14px;padding:16px;border:1px solid #303b32;border-radius:10px;background:#191f1b;color:#edf1e9;max-width:760px;box-sizing:border-box;';

      var header = doc.createElement('div');
      header.style.cssText = 'display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:10px;';
      var titleBox = doc.createElement('div');
      titleBox.style.cssText = 'display:grid;gap:4px;';
      var heading = doc.createElement('h3');
      heading.style.cssText = 'margin:0;color:#f1c67e;font-size:17px;';
      heading.textContent = str(lang, 'heading');
      var sub = doc.createElement('p');
      sub.style.cssText = 'margin:0;font-size:13px;color:#b8c4bc;';
      sub.textContent = str(lang, 'subtitle');
      titleBox.appendChild(heading);
      titleBox.appendChild(sub);

      var topActions = doc.createElement('div');
      topActions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
      var langBtn = doc.createElement('button');
      langBtn.type = 'button';
      langBtn.style.cssText = 'min-height:36px;padding:6px 12px;border-radius:6px;border:1px solid #445347;background:#131815;color:#edf1e9;cursor:pointer;';
      langBtn.textContent = lang.toUpperCase() + ' · ' + str(lang, 'langToggle');
      langBtn.addEventListener('click', function () {
        lang = lang === 'en' ? 'vi' : 'en';
        try {
          if (typeof localStorage !== 'undefined') localStorage.setItem('hnmo-console-lang', lang);
        } catch (_e) { /* ignore */ }
        draw();
      });
      var refreshBtn = doc.createElement('button');
      refreshBtn.type = 'button';
      refreshBtn.style.cssText = 'min-height:36px;padding:6px 12px;border-radius:6px;border:1px solid #445347;background:#131815;color:#edf1e9;cursor:pointer;';
      refreshBtn.textContent = str(lang, 'refresh');
      refreshBtn.addEventListener('click', reload);
      topActions.appendChild(langBtn);
      topActions.appendChild(refreshBtn);

      header.appendChild(titleBox);
      header.appendChild(topActions);
      section.appendChild(header);

      if (state.corruptAlerts.length > 0) {
        var warn = doc.createElement('div');
        warn.setAttribute('role', 'alert');
        warn.style.cssText = 'padding:8px 12px;border:1px solid #c99d55;border-radius:6px;background:#2b2416;color:#f7e2b5;font-size:13px;';
        warn.textContent = str(lang, 'corruptAlertPrefix') + state.corruptAlerts.map(function (a) { return a.accountKey; }).join(', ');
        section.appendChild(warn);
      }

      if (state.error) {
        var err = doc.createElement('div');
        err.setAttribute('role', 'alert');
        err.style.cssText = 'padding:8px 12px;border:1px solid #a85651;border-radius:6px;background:#2a1d1c;color:#f5d6d4;font-size:13px;';
        err.textContent = state.error;
        section.appendChild(err);
      }

      var list = doc.createElement('ul');
      list.style.cssText = 'list-style:none;padding:0;margin:0;display:grid;gap:8px;';
      if (state.steps.length === 0) {
        var emptyLi = doc.createElement('li');
        emptyLi.style.cssText = 'padding:10px 12px;border:1px dashed #303b32;border-radius:8px;color:#a3b1a6;font-size:13px;';
        emptyLi.textContent = str(lang, 'emptySteps');
        list.appendChild(emptyLi);
      } else {
        state.steps.forEach(function (step) {
          var li = doc.createElement('li');
          li.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border:1px solid #303b32;border-radius:8px;background:#131815;';
          var dur = step.durationDays === null
            ? str(lang, 'forever')
            : step.durationDays + ' ' + str(lang, 'daysUnit');
          var label = doc.createElement('span');
          label.textContent = step.requiredHosts + ' ' + str(lang, 'hostsUnit') + ' · ' + giftLabel(lang, step.gift, state.allowedGifts) + ' (' + dur + ')';
          li.appendChild(label);

          var btns = doc.createElement('div');
          btns.style.cssText = 'display:flex;gap:6px;';
          var editBtn = doc.createElement('button');
          editBtn.type = 'button';
          editBtn.style.cssText = 'min-height:34px;padding:4px 10px;border-radius:6px;border:1px solid #445347;background:#202923;color:#edf1e9;cursor:pointer;';
          editBtn.textContent = str(lang, 'edit');
          editBtn.addEventListener('click', function () {
            state.editingId = step.id;
            state.confirmDeleteId = null;
            state.error = '';
            draw();
          });
          var rmBtn = doc.createElement('button');
          rmBtn.type = 'button';
          rmBtn.style.cssText = 'min-height:34px;padding:4px 10px;border-radius:6px;border:1px solid #8f4742;background:#2a1d1c;color:#f5d6d4;cursor:pointer;';
          rmBtn.textContent = str(lang, 'remove');
          rmBtn.addEventListener('click', function () {
            var hasHistory = state.history.some(function (h) { return h.stepId === step.id; });
            if (hasHistory) {
              state.confirmDeleteId = step.id;
              draw();
            } else {
              doRemove(step.id);
            }
          });
          btns.appendChild(editBtn);
          btns.appendChild(rmBtn);
          li.appendChild(btns);
          list.appendChild(li);
        });
      }
      section.appendChild(list);

      if (state.confirmDeleteId) {
        var box = doc.createElement('div');
        box.setAttribute('role', 'alertdialog');
        box.style.cssText = 'padding:10px 12px;border:1px solid #8f4742;border-radius:8px;background:#2a1d1c;color:#f5d6d4;font-size:13px;';
        var p = doc.createElement('p');
        p.style.margin = '0 0 8px';
        p.textContent = str(lang, 'confirmRemoveTitle');
        box.appendChild(p);
        var confirmBtn = doc.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.style.cssText = 'min-height:34px;padding:4px 10px;border-radius:6px;border:1px solid #a85651;background:#8f302b;color:#fff;cursor:pointer;';
        confirmBtn.textContent = str(lang, 'confirmRemove');
        confirmBtn.addEventListener('click', function () { doRemove(state.confirmDeleteId); });
        var keepBtn = doc.createElement('button');
        keepBtn.type = 'button';
        keepBtn.style.cssText = 'min-height:34px;padding:4px 10px;margin-left:6px;border-radius:6px;border:1px solid #445347;background:#131815;color:#edf1e9;cursor:pointer;';
        keepBtn.textContent = str(lang, 'keepStep');
        keepBtn.addEventListener('click', function () {
          state.confirmDeleteId = null;
          draw();
        });
        box.appendChild(confirmBtn);
        box.appendChild(keepBtn);
        section.appendChild(box);
      }

      var editing = null;
      for (var j = 0; j < state.steps.length; j++) {
        if (state.steps[j].id === state.editingId) {
          editing = state.steps[j];
          break;
        }
      }

      var form = doc.createElement('form');
      form.style.cssText = 'display:grid;gap:8px;max-width:480px;';
      var hostsInput = doc.createElement('input');
      hostsInput.type = 'number';
      hostsInput.min = '1';
      hostsInput.max = '1000';
      hostsInput.value = editing ? String(editing.requiredHosts) : '5';
      hostsInput.style.cssText = 'min-height:36px;padding:6px 8px;border-radius:6px;border:1px solid #445347;background:#101412;color:#edf1e9;';

      var giftSelect = doc.createElement('select');
      giftSelect.style.cssText = 'min-height:36px;padding:6px 8px;border-radius:6px;border:1px solid #445347;background:#101412;color:#edf1e9;';
      state.allowedGifts.forEach(function (g) {
        var opt = doc.createElement('option');
        opt.value = g.key;
        opt.textContent = lang === 'vi' ? g.labelVi : g.labelEn;
        if (editing && editing.gift === g.key) opt.selected = true;
        giftSelect.appendChild(opt);
      });

      var durInput = doc.createElement('input');
      durInput.type = 'number';
      durInput.min = '1';
      durInput.max = '3650';
      durInput.placeholder = str(lang, 'durationPlaceholder');
      durInput.value = editing && editing.durationDays !== null ? String(editing.durationDays) : '';
      durInput.style.cssText = 'min-height:36px;padding:6px 8px;border-radius:6px;border:1px solid #445347;background:#101412;color:#edf1e9;';

      function wrap(lbl, el) {
        var l = doc.createElement('label');
        l.style.cssText = 'display:grid;gap:4px;font-size:13px;';
        l.textContent = lbl;
        l.appendChild(el);
        return l;
      }

      form.appendChild(wrap(str(lang, 'hostsLabel'), hostsInput));
      form.appendChild(wrap(str(lang, 'giftLabel'), giftSelect));
      form.appendChild(wrap(str(lang, 'durationLabel'), durInput));

      var actions = doc.createElement('div');
      actions.style.cssText = 'display:flex;gap:8px;margin-top:4px;';
      var saveBtn = doc.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.style.cssText = 'min-height:38px;padding:6px 14px;border-radius:6px;border:1px solid #c99d55;background:#f1c67e;color:#171c18;font-weight:700;cursor:pointer;';
      saveBtn.textContent = editing ? str(lang, 'saveChanges') : str(lang, 'addStep');
      actions.appendChild(saveBtn);
      if (editing) {
        var cancelBtn = doc.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.style.cssText = 'min-height:38px;padding:6px 14px;border-radius:6px;border:1px solid #445347;background:#131815;color:#edf1e9;cursor:pointer;';
        cancelBtn.textContent = str(lang, 'cancel');
        cancelBtn.addEventListener('click', function () {
          state.editingId = null;
          state.error = '';
          draw();
        });
        actions.appendChild(cancelBtn);
      }
      form.appendChild(actions);

      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        state.error = '';
        var payload = {
          op: editing ? 'step-edit' : 'step-add',
          requiredHosts: Number(hostsInput.value),
          gift: giftSelect.value,
          durationDays: durInput.value.trim() === '' ? null : Number(durInput.value),
        };
        if (editing) payload.id = editing.id;
        requestApi('referral-program', payload).then(function (res) {
          state.steps = res.steps || [];
          state.history = res.history || [];
          state.allowedGifts = res.allowedGifts || state.allowedGifts;
          state.editingId = null;
          draw();
        }).catch(function (e) {
          state.error = (e && e.message) || str(lang, 'saveFailed');
          draw();
        });
      });
      section.appendChild(form);

      var hTitle = doc.createElement('h4');
      hTitle.style.cssText = 'margin:8px 0 0;font-size:13px;color:#a3b1a6;';
      hTitle.textContent = str(lang, 'historyTitle');
      section.appendChild(hTitle);

      var hList = doc.createElement('ul');
      hList.style.cssText = 'list-style:none;padding:0;margin:0;display:grid;gap:4px;font-size:12px;color:#c7d1ca;';
      if (state.history.length === 0) {
        var emptyH = doc.createElement('li');
        emptyH.style.cssText = 'color:#8f9e93;';
        emptyH.textContent = str(lang, 'emptyHistory');
        hList.appendChild(emptyH);
      } else {
        state.history.forEach(function (h) {
          var li = doc.createElement('li');
          var d = h.durationDays === null
            ? str(lang, 'forever')
            : h.durationDays + ' ' + str(lang, 'daysUnit');
          li.textContent = formatAction(lang, h.action) + ' · ' + h.requiredHosts + ' ' + str(lang, 'hostsUnit') + ' · ' + giftLabel(lang, h.gift, state.allowedGifts) + ' (' + d + ') · ' + formatActor(lang, h.by) + ' · ' + formatSydney(h.atUtc);
          hList.appendChild(li);
        });
      }
      section.appendChild(hList);

      container.appendChild(section);
    }

    function doRemove(id) {
      state.error = '';
      requestApi('referral-program', { op: 'step-remove', id: id }).then(function (res) {
        state.steps = res.steps || [];
        state.history = res.history || [];
        state.confirmDeleteId = null;
        if (state.editingId === id) state.editingId = null;
        draw();
      }).catch(function (e) {
        state.error = (e && e.message) || str(lang, 'removeFailed');
        draw();
      });
    }

    function reload() {
      state.loading = true;
      return requestApi('referral-program', { op: 'steps-list' }).then(function (res) {
        state.loading = false;
        state.error = '';
        state.steps = res.steps || [];
        state.history = res.history || [];
        state.allowedGifts = res.allowedGifts || [];
        state.corruptAlerts = Array.isArray(res.corruptAlerts) ? res.corruptAlerts : [];
        draw();
      }).catch(function (e) {
        state.loading = false;
        state.error = (e && e.message) || str(lang, 'loadFailed');
        draw();
      });
    }

    draw();
    if (!opts.initialSteps) {
      reload();
    }

    return { reload: reload, draw: draw, setLang: function (next) { lang = getLang(next); draw(); } };
  }

  function mountIntoHubConsole() {
    if (typeof document === 'undefined') return;
    var tabsEl = document.getElementById('tabs');
    var viewEl = document.getElementById('view');
    var viewTitleEl = document.getElementById('view-title');
    var menuEl = document.getElementById('menu');
    if (!tabsEl || !viewEl || !viewTitleEl) return;
    if (tabsEl.querySelector('[data-tab="referral-steps"]')) return;

    var tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.setAttribute('data-tab', 'referral-steps');
    tabBtn.setAttribute('aria-pressed', 'false');
    tabBtn.textContent = str(getLang(), 'tabLabel');

    var logoutBtn = tabsEl.querySelector('.tabs-logout');
    if (logoutBtn) tabsEl.insertBefore(tabBtn, logoutBtn);
    else tabsEl.appendChild(tabBtn);

    var activePanel = null;

    tabBtn.addEventListener('click', function () {
      var buttons = tabsEl.querySelectorAll('button');
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].setAttribute('aria-pressed', buttons[i] === tabBtn ? 'true' : 'false');
      }
      if (menuEl) menuEl.setAttribute('aria-expanded', 'false');
      viewTitleEl.textContent = str(getLang(), 'tabLabel');
      viewEl.innerHTML = '';
      activePanel = renderReferralStepsPanel(viewEl, {});
    });

    tabsEl.addEventListener('click', function (e) {
      if (e.target && e.target !== tabBtn && e.target.tagName === 'BUTTON') {
        tabBtn.setAttribute('aria-pressed', 'false');
        activePanel = null;
      }
    });

    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      var obs = new MutationObserver(function () {
        var nextLang = getLang();
        tabBtn.textContent = str(nextLang, 'tabLabel');
        if (tabBtn.getAttribute('aria-pressed') === 'true') {
          viewTitleEl.textContent = str(nextLang, 'tabLabel');
          if (activePanel) activePanel.setLang(nextLang);
        }
      });
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    }
  }

  var apiObj = {
    STRINGS: STRINGS,
    renderReferralStepsPanel: renderReferralStepsPanel,
    mountIntoHubConsole: mountIntoHubConsole,
  };

  root.HnmoReferralStepsConsole = apiObj;
  if (typeof module !== 'undefined' && module.exports) module.exports = apiObj;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountIntoHubConsole);
    else mountIntoHubConsole();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
