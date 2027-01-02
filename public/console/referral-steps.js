(function () {
  'use strict';

  const API_URL = '/api/console';

  function isVi() {
    return (document.documentElement.lang || '').toLowerCase().startsWith('vi');
  }

  function txt(en, vi) {
    return isVi() ? vi : en;
  }

  function formatAction(action) {
    if (isVi()) return action === 'add' ? 'Thêm' : action === 'edit' ? 'Sửa' : 'Xóa';
    return action === 'add' ? 'Added' : action === 'edit' ? 'Edited' : 'Removed';
  }

  function formatActor(by) {
    return isVi() && String(by || '').toLowerCase() === 'owner' ? 'chủ dự án' : String(by || 'owner');
  }

  function formatSydney(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso || '');
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Australia/Sydney',
        day: 'numeric',
        month: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(d);
      const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
      return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
    } catch {
      return String(iso || '');
    }
  }

  function giftLabel(key, allowedGifts) {
    const found = (allowedGifts || []).find((g) => g.key === key);
    if (!found) return key;
    return isVi() ? found.labelVi : found.labelEn;
  }

  async function post(payload) {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ action: 'referral-program', ...payload }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      const msg = isVi() ? (data.errorVi || data.error || 'Lưu thất bại.') : (data.errorEn || data.error || 'Save failed.');
      throw new Error(msg);
    }
    return data;
  }

  function createPanel() {
    let section = document.getElementById('hnmo-referral-steps-console');
    if (section) return section;
    section = document.createElement('section');
    section.id = 'hnmo-referral-steps-console';
    section.style.cssText = 'margin:20px 0;padding:16px;border:1px solid #303b32;border-radius:10px;background:#191f1b;color:#edf1e9;';
    const host = document.querySelector('main') || document.body;
    host.appendChild(section);
    return section;
  }

  let state = { steps: [], history: [], allowedGifts: [], editingId: null, confirmDeleteId: null, error: '' };

  function render() {
    const root = createPanel();
    root.innerHTML = '';

    const heading = document.createElement('h3');
    heading.style.cssText = 'margin:0 0 10px;color:#f1c67e;font-size:17px;';
    heading.textContent = txt('Referral reward steps', 'Bậc thưởng giới thiệu');
    root.appendChild(heading);

    if (state.error) {
      const err = document.createElement('div');
      err.setAttribute('role', 'alert');
      err.style.cssText = 'margin:0 0 10px;padding:8px 12px;border:1px solid #a85651;border-radius:6px;background:#2a1d1c;color:#f5d6d4;font-size:13px;';
      err.textContent = state.error;
      root.appendChild(err);
    }

    const list = document.createElement('ul');
    list.style.cssText = 'list-style:none;padding:0;margin:0 0 12px;display:grid;gap:8px;';
    for (const step of state.steps) {
      const li = document.createElement('li');
      li.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border:1px solid #303b32;border-radius:8px;background:#131815;';
      const dur = step.durationDays === null ? txt('forever', 'vĩnh viễn') : txt(`${step.durationDays} days`, `${step.durationDays} ngày`);
      const label = document.createElement('span');
      label.textContent = `${step.requiredHosts} ${txt('hosts', 'host')} · ${giftLabel(step.gift, state.allowedGifts)} (${dur})`;
      li.appendChild(label);

      const btns = document.createElement('div');
      btns.style.cssText = 'display:flex;gap:6px;';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.textContent = txt('Edit', 'Sửa');
      editBtn.onclick = () => { state.editingId = step.id; state.confirmDeleteId = null; state.error = ''; render(); };
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.textContent = txt('Remove', 'Xóa');
      rmBtn.onclick = () => {
        const hasHistory = state.history.some((h) => h.stepId === step.id);
        if (hasHistory) {
          state.confirmDeleteId = step.id;
          render();
        } else {
          doRemove(step.id);
        }
      };
      btns.appendChild(editBtn);
      btns.appendChild(rmBtn);
      li.appendChild(btns);
      list.appendChild(li);
    }
    root.appendChild(list);

    if (state.confirmDeleteId) {
      const box = document.createElement('div');
      box.setAttribute('role', 'alertdialog');
      box.style.cssText = 'margin:0 0 12px;padding:10px 12px;border:1px solid #8f4742;border-radius:8px;background:#2a1d1c;color:#f5d6d4;font-size:13px;';
      const p = document.createElement('p');
      p.style.margin = '0 0 8px';
      p.textContent = txt(
        'This step has change history. Hosts who already earned it keep their gift. Remove this step?',
        'Bậc thưởng này đã có lịch sử thay đổi. Host đã nhận quà vẫn giữ nguyên phần quà. Bạn chắc chắn muốn xóa bậc này?',
      );
      box.appendChild(p);
      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.textContent = txt('Confirm remove', 'Xác nhận xóa');
      confirmBtn.onclick = () => doRemove(state.confirmDeleteId);
      const keepBtn = document.createElement('button');
      keepBtn.type = 'button';
      keepBtn.style.marginLeft = '6px';
      keepBtn.textContent = txt('Keep step', 'Giữ lại');
      keepBtn.onclick = () => { state.confirmDeleteId = null; render(); };
      box.appendChild(confirmBtn);
      box.appendChild(keepBtn);
      root.appendChild(box);
    }

    const editing = state.steps.find((s) => s.id === state.editingId) || null;
    const form = document.createElement('form');
    form.style.cssText = 'display:grid;gap:8px;max-width:480px;margin:0 0 14px;';
    const hostsInput = document.createElement('input');
    hostsInput.type = 'number';
    hostsInput.min = '1';
    hostsInput.max = '1000';
    hostsInput.value = editing ? String(editing.requiredHosts) : '5';
    const giftSelect = document.createElement('select');
    for (const g of state.allowedGifts) {
      const opt = document.createElement('option');
      opt.value = g.key;
      opt.textContent = isVi() ? g.labelVi : g.labelEn;
      if (editing && editing.gift === g.key) opt.selected = true;
      giftSelect.appendChild(opt);
    }
    const durInput = document.createElement('input');
    durInput.type = 'number';
    durInput.min = '1';
    durInput.max = '3650';
    durInput.placeholder = txt('Empty = forever', 'Để trống = vĩnh viễn');
    durInput.value = editing && editing.durationDays !== null ? String(editing.durationDays) : '';

    const wrap = (lbl, el) => {
      const l = document.createElement('label');
      l.style.cssText = 'display:grid;gap:4px;font-size:13px;';
      l.textContent = lbl;
      l.appendChild(el);
      return l;
    };
    form.appendChild(wrap(txt('Number of hosts (1–1000)', 'Số lượng host (1–1000)'), hostsInput));
    form.appendChild(wrap(txt('Gift (allowed list only)', 'Phần quà (chỉ từ danh sách được phép)'), giftSelect));
    form.appendChild(wrap(txt('Duration (days, empty = forever)', 'Thời hạn (ngày, để trống = vĩnh viễn)'), durInput));

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.textContent = editing ? txt('Save changes', 'Lưu thay đổi') : txt('Add step', 'Thêm bậc thưởng');
    actions.appendChild(saveBtn);
    if (editing) {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.textContent = txt('Cancel', 'Hủy');
      cancelBtn.onclick = () => { state.editingId = null; state.error = ''; render(); };
      actions.appendChild(cancelBtn);
    }
    form.appendChild(actions);

    form.onsubmit = async (ev) => {
      ev.preventDefault();
      state.error = '';
      const payload = {
        op: editing ? 'step-edit' : 'step-add',
        ...(editing ? { id: editing.id } : {}),
        requiredHosts: Number(hostsInput.value),
        gift: giftSelect.value,
        durationDays: durInput.value.trim() === '' ? null : Number(durInput.value),
      };
      try {
        const res = await post(payload);
        state.steps = res.steps || [];
        state.history = res.history || [];
        state.allowedGifts = res.allowedGifts || state.allowedGifts;
        state.editingId = null;
        render();
      } catch (e) {
        state.error = e.message || txt('Could not save step.', 'Không thể lưu bậc thưởng.');
        render();
      }
    };
    root.appendChild(form);

    const hTitle = document.createElement('h4');
    hTitle.style.cssText = 'margin:12px 0 6px;font-size:13px;color:#a3b1a6;';
    hTitle.textContent = txt('Change history', 'Lịch sử thay đổi');
    root.appendChild(hTitle);

    const hList = document.createElement('ul');
    hList.style.cssText = 'list-style:none;padding:0;margin:0;display:grid;gap:4px;font-size:12px;color:#c7d1ca;';
    for (const h of state.history) {
      const li = document.createElement('li');
      const d = h.durationDays === null ? txt('forever', 'vĩnh viễn') : txt(`${h.durationDays} days`, `${h.durationDays} ngày`);
      li.textContent = `${formatAction(h.action)} · ${h.requiredHosts} ${txt('hosts', 'host')} · ${giftLabel(h.gift, state.allowedGifts)} (${d}) · ${formatActor(h.by)} · ${formatSydney(h.atUtc)}`;
      hList.appendChild(li);
    }
    root.appendChild(hList);
  }

  async function doRemove(id) {
    state.error = '';
    try {
      const res = await post({ op: 'step-remove', id });
      state.steps = res.steps || [];
      state.history = res.history || [];
      state.confirmDeleteId = null;
      if (state.editingId === id) state.editingId = null;
      render();
    } catch (e) {
      state.error = e.message || txt('Could not remove step.', 'Không thể xóa bậc thưởng.');
      render();
    }
  }

  async function init() {
    try {
      const res = await post({ op: 'steps-list' });
      state.steps = res.steps || [];
      state.history = res.history || [];
      state.allowedGifts = res.allowedGifts || [];
      render();
    } catch {
      // Console user not signed in yet or endpoint unavailable — leave page clean.
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
