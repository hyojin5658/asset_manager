/*
 * 나의 자산 — 화면 동작
 * 데이터는 이 브라우저의 localStorage에 저장한다 (기획서 11장: 단일 기기 로컬 앱).
 */
(function () {
  'use strict';

  const C = window.AssetCore;
  const STORAGE_KEY = 'my-assets:v1';

  // ---------- 상태 ----------
  const state = {
    items: [],
    loading: true,
    loadError: false,
    filter: 'all', // 'all' | category id
    editingId: null, // null이면 추가 모드
    deletingId: null,
    saving: false,
  };

  // ---------- 저장소 ----------
  const store = {
    load() {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error('저장된 데이터 형식이 올바르지 않습니다.');
      return parsed.filter(C.isValidStoredItem);
    },
    save(items) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    },
  };

  /** 저장에 성공했을 때만 상태를 바꾼다. 실패하면 이전 상태가 그대로 남는다. */
  function persist(nextItems) {
    try {
      store.save(nextItems);
      state.items = nextItems;
      return true;
    } catch (err) {
      console.error('저장 실패', err);
      return false;
    }
  }

  function loadItems() {
    state.loading = true;
    state.loadError = false;
    render();
    // 로딩 상태가 0원으로 보이지 않도록 한 프레임 뒤에 읽는다.
    requestAnimationFrame(() => {
      try {
        state.items = store.load();
      } catch (err) {
        console.error('불러오기 실패', err);
        state.items = [];
        state.loadError = true;
      }
      state.loading = false;
      render();
    });
  }

  function newId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  // ---------- DOM 헬퍼 ----------
  const $ = (sel) => document.querySelector(sel);

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach((key) => {
        const v = attrs[key];
        if (v === null || v === undefined || v === false) return;
        if (key === 'class') node.className = v;
        else if (key === 'text') node.textContent = v;
        else if (key === 'dataset') Object.assign(node.dataset, v);
        else if (v === true) node.setAttribute(key, '');
        else node.setAttribute(key, v);
      });
    }
    (children || []).forEach((child) => {
      if (child === null || child === undefined || child === false) return;
      node.append(child);
    });
    return node;
  }

  const dateFormat = new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  function formatDate(iso) {
    const d = new Date(iso);
    return isNaN(d) ? '' : dateFormat.format(d);
  }

  // ---------- 렌더링 ----------
  function render() {
    renderSummary();
    renderFilters();
    renderList();
    $('#add-btn').disabled = state.loading || state.loadError;
  }

  function renderSummary() {
    const totalEl = $('#total-amount');
    const hintEl = $('#total-hint');
    const catList = $('#cat-cards');
    catList.replaceChildren();

    if (state.loading) {
      totalEl.textContent = '불러오는 중…';
      totalEl.classList.add('is-loading');
      hintEl.textContent = '';
      C.CATEGORIES.forEach((cat) => {
        catList.append(el('li', { class: 'card cat-card cat-' + cat.id }, [
          el('p', { class: 'cat-label', text: cat.label }),
          el('p', { class: 'cat-amount is-loading', text: '불러오는 중…' }),
        ]));
      });
      return;
    }
    totalEl.classList.remove('is-loading');

    if (state.loadError) {
      totalEl.textContent = '—';
      hintEl.textContent = '데이터를 불러오지 못했어요.';
      return;
    }

    const t = C.computeTotals(state.items);
    totalEl.textContent = C.formatWon(t.total);
    const excluded = t.count - t.includedCount;
    hintEl.textContent = t.count === 0
      ? '아직 등록한 자산이 없어요'
      : '포함 ' + t.includedCount + '개' + (excluded > 0 ? ' · 제외 ' + excluded + '개' : '');

    C.CATEGORIES.forEach((cat) => {
      const n = t.countByCategory[cat.id];
      const inc = t.includedByCategory[cat.id];
      catList.append(el('li', { class: 'card cat-card cat-' + cat.id }, [
        el('p', { class: 'cat-label' }, [el('span', { class: 'dot', 'aria-hidden': 'true' }), cat.label]),
        el('p', { class: 'cat-amount', text: C.formatWon(t.byCategory[cat.id]) }),
        el('p', { class: 'cat-count', text: n === 0 ? '항목 없음' : '포함 ' + inc + ' / ' + n + '개' }),
      ]));
    });
  }

  function renderFilters() {
    const wrap = $('#filters');
    wrap.replaceChildren();
    const counts = C.computeTotals(state.items).countByCategory;
    const options = [{ id: 'all', label: '전체', count: state.items.length }].concat(
      C.CATEGORIES.map((c) => ({ id: c.id, label: c.label, count: counts[c.id] }))
    );
    options.forEach((opt) => {
      wrap.append(el('button', {
        type: 'button',
        class: 'chip',
        'aria-pressed': String(state.filter === opt.id),
        dataset: { filter: opt.id },
        disabled: state.loading || state.loadError,
      }, [opt.label, el('span', { class: 'chip-count', text: state.loading ? '' : String(opt.count) })]));
    });
  }

  function renderList() {
    const list = $('#asset-list');
    const status = $('#list-status');
    list.replaceChildren();
    status.replaceChildren();

    if (state.loading) {
      status.append(el('div', { class: 'state-box', role: 'status' }, [
        el('span', { class: 'spinner', 'aria-hidden': 'true' }),
        el('p', { text: '자산을 불러오는 중이에요…' }),
      ]));
      return;
    }

    if (state.loadError) {
      status.append(el('div', { class: 'state-box state-error', role: 'alert' }, [
        el('p', { class: 'state-title', text: '저장된 자산을 불러오지 못했어요' }),
        el('p', { text: '기존 데이터를 보호하기 위해 추가·수정을 잠시 막았어요. 다시 시도해 보세요.' }),
        el('button', { type: 'button', class: 'btn btn-primary', dataset: { action: 'retry' }, text: '다시 시도' }),
      ]));
      return;
    }

    if (state.items.length === 0) {
      status.append(el('div', { class: 'state-box' }, [
        el('p', { class: 'state-emoji', 'aria-hidden': 'true', text: '💰' }),
        el('p', { class: 'state-title', text: '첫 자산을 등록해 보세요' }),
        el('p', { text: '예금, 주식, 입출금 통장 금액을 입력하면 총 자산을 한눈에 볼 수 있어요.' }),
        el('button', { type: 'button', class: 'btn btn-primary', dataset: { action: 'add' }, text: '＋ 자산 추가' }),
      ]));
      return;
    }

    const visible = C.sortItems(
      state.filter === 'all' ? state.items : state.items.filter((it) => it.category === state.filter)
    );

    if (visible.length === 0) {
      const label = C.categoryLabel(state.filter);
      status.append(el('div', { class: 'state-box' }, [
        el('p', { class: 'state-title', text: label + ' 항목이 없어요' }),
        el('button', {
          type: 'button', class: 'btn btn-secondary',
          dataset: { action: 'add', category: state.filter }, text: '＋ ' + label + ' 추가',
        }),
      ]));
      return;
    }

    visible.forEach((item) => list.append(renderItem(item)));
  }

  function renderItem(item) {
    const included = item.includedInTotal;
    return el('li', {
      class: 'asset cat-' + item.category + (included ? '' : ' is-excluded'),
      dataset: { id: item.id },
    }, [
      el('label', { class: 'include' }, [
        el('input', {
          type: 'checkbox',
          class: 'include-input',
          checked: included,
          'aria-label': item.name + ' 총 자산에 포함',
          dataset: { action: 'toggle' },
        }),
        el('span', { class: 'include-text', 'aria-hidden': 'true', text: included ? '포함' : '제외' }),
      ]),
      el('div', { class: 'asset-main' }, [
        el('div', { class: 'asset-tags' }, [
          el('span', { class: 'badge', text: C.categoryLabel(item.category) }),
          included ? null : el('span', { class: 'excluded-tag', text: '⊘ 합계 제외' }),
        ]),
        el('p', { class: 'asset-name', text: item.name, title: item.name }),
        item.memo ? el('p', { class: 'asset-memo', text: item.memo, title: item.memo }) : null,
        el('p', { class: 'asset-meta', text: '수정 ' + formatDate(item.updatedAt) }),
      ]),
      el('div', { class: 'asset-side' }, [
        el('p', { class: 'asset-amount', text: C.formatWon(item.amountKrw) }),
        el('div', { class: 'asset-actions' }, [
          el('button', {
            type: 'button', class: 'btn btn-small btn-ghost',
            'aria-label': item.name + ' 수정', dataset: { action: 'edit' }, text: '수정',
          }),
          el('button', {
            type: 'button', class: 'btn btn-small btn-ghost-danger',
            'aria-label': item.name + ' 삭제', dataset: { action: 'delete' }, text: '삭제',
          }),
        ]),
      ]),
    ]);
  }

  // ---------- 토스트 ----------
  let toastTimer = null;
  function toast(message, kind) {
    const t = $('#toast');
    t.textContent = message;
    t.className = 'toast is-visible' + (kind === 'error' ? ' is-error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, kind === 'error' ? 5000 : 2500);
  }

  // ---------- 포함 여부 토글 ----------
  function toggleIncluded(id, checked) {
    const target = state.items.find((it) => it.id === id);
    if (!target) return;
    const next = state.items.map((it) => (it.id === id ? Object.assign({}, it, { includedInTotal: checked }) : it));
    // 체크 토글은 목록 순서가 흔들리지 않도록 수정 시각을 바꾸지 않는다.
    if (!persist(next)) {
      toast('저장하지 못해 이전 상태로 되돌렸어요. 잠시 후 다시 시도해 주세요.', 'error');
    }
    render();
    const box = document.querySelector('.asset[data-id="' + CSS.escape(id) + '"] .include-input');
    if (box) box.focus();
  }

  // ---------- 추가/수정 폼 ----------
  const formDialog = $('#form-dialog');
  const form = $('#asset-form');
  const fields = {
    name: $('#f-name'),
    amount: $('#f-amount'),
    memo: $('#f-memo'),
    included: $('#f-included'),
  };
  let lastFocus = null;

  function buildCategoryOptions() {
    const wrap = $('#category-options');
    C.CATEGORIES.forEach((cat) => {
      wrap.append(el('label', { class: 'seg cat-' + cat.id }, [
        el('input', { type: 'radio', name: 'category', value: cat.id }),
        el('span', { text: cat.label }),
      ]));
    });
  }

  function selectedCategory() {
    const checked = form.querySelector('input[name="category"]:checked');
    return checked ? checked.value : '';
  }

  function setErrors(errors) {
    ['category', 'name', 'amount', 'memo'].forEach((key) => {
      const msg = errors[key] || '';
      $('#err-' + key).textContent = msg;
      const input = key === 'category' ? null : fields[key];
      if (input) {
        if (msg) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
      }
    });
    $('#category-options').classList.toggle('is-invalid', Boolean(errors.category));
  }

  function updateMemoCount() {
    $('#memo-count').textContent = fields.memo.value.length + ' / ' + C.MEMO_MAX;
  }

  function openForm(item, presetCategory) {
    lastFocus = document.activeElement;
    state.editingId = item ? item.id : null;
    $('#form-title').textContent = item ? '자산 수정' : '자산 추가';
    $('#save-btn').textContent = item ? '수정 저장' : '저장';
    $('#form-error').textContent = '';
    setErrors({});

    const category = item ? item.category : (presetCategory || 'deposit');
    form.querySelectorAll('input[name="category"]').forEach((r) => { r.checked = r.value === category; });
    fields.name.value = item ? item.name : '';
    fields.amount.value = item ? C.formatNumber(item.amountKrw) : '';
    fields.memo.value = item && item.memo ? item.memo : '';
    fields.included.checked = item ? item.includedInTotal : true;
    updateMemoCount();

    formDialog.showModal();
    fields.name.focus();
  }

  function closeForm() {
    if (formDialog.open) formDialog.close();
  }

  formDialog.addEventListener('close', () => {
    state.editingId = null;
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.saving) return; // 중복 제출 방지

    const result = C.validateInput({
      category: selectedCategory(),
      name: fields.name.value,
      amount: fields.amount.value,
      memo: fields.memo.value,
      includedInTotal: fields.included.checked,
    });

    setErrors(result.errors);
    $('#form-error').textContent = '';
    if (!result.ok) {
      const order = ['category', 'name', 'amount', 'memo'];
      const first = order.find((k) => result.errors[k]);
      if (first === 'category') form.querySelector('input[name="category"]').focus();
      else fields[first].focus();
      return;
    }

    const saveBtn = $('#save-btn');
    const label = saveBtn.textContent;
    state.saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = '저장 중…';

    const now = new Date().toISOString();
    const editingId = state.editingId;
    let next;
    if (editingId) {
      if (!state.items.some((it) => it.id === editingId)) {
        finishSaving(saveBtn, label);
        $('#form-error').textContent = '이 항목은 이미 삭제되었어요. 창을 닫고 목록을 확인해 주세요.';
        return;
      }
      next = state.items.map((it) => (it.id === editingId ? C.applyUpdate(it, result.value, now) : it));
    } else {
      next = [C.createItem(result.value, now, newId())].concat(state.items);
    }

    const ok = persist(next);
    finishSaving(saveBtn, label);

    if (!ok) {
      $('#form-error').textContent =
        '저장하지 못했어요. 브라우저 저장 공간을 확인한 뒤 다시 시도해 주세요. 입력한 내용은 그대로 남아 있어요.';
      return;
    }

    closeForm();
    render();
    toast(editingId ? '‘' + result.value.name + '’을(를) 수정했어요' : '‘' + result.value.name + '’을(를) 추가했어요');
  });

  function finishSaving(btn, label) {
    state.saving = false;
    btn.disabled = false;
    btn.textContent = label;
  }

  // 금액: 입력을 마치면 천 단위 구분 기호로 정리
  fields.amount.addEventListener('blur', () => {
    const parsed = C.parseAmount(fields.amount.value);
    if (parsed.ok) fields.amount.value = C.formatNumber(parsed.value);
  });
  fields.memo.addEventListener('input', updateMemoCount);

  formDialog.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', closeForm));

  // ---------- 삭제 ----------
  const deleteDialog = $('#delete-dialog');

  function openDelete(item) {
    lastFocus = document.activeElement;
    state.deletingId = item.id;
    $('#delete-name').textContent = '‘' + item.name + '’';
    $('#delete-error').textContent = '';
    deleteDialog.showModal();
    $('#delete-cancel').focus(); // 실수 방지: 기본 포커스는 취소
  }

  $('#delete-cancel').addEventListener('click', () => deleteDialog.close());

  $('#delete-confirm').addEventListener('click', () => {
    const id = state.deletingId;
    const target = state.items.find((it) => it.id === id);
    if (!target) { deleteDialog.close(); render(); return; }

    if (!persist(state.items.filter((it) => it.id !== id))) {
      $('#delete-error').textContent = '삭제하지 못했어요. 잠시 후 다시 시도해 주세요.';
      return;
    }
    lastFocus = $('#add-btn');
    deleteDialog.close();
    render();
    toast('‘' + target.name + '’을(를) 삭제했어요');
  });

  deleteDialog.addEventListener('close', () => {
    state.deletingId = null;
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  });

  // ---------- 이벤트 ----------
  $('#add-btn').addEventListener('click', () => {
    openForm(null, state.filter !== 'all' ? state.filter : null);
  });

  $('#filters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    state.filter = btn.dataset.filter;
    render();
    const again = document.querySelector('[data-filter="' + state.filter + '"]');
    if (again) again.focus();
  });

  $('#list-status').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'retry') loadItems();
    if (btn.dataset.action === 'add') openForm(null, btn.dataset.category || null);
  });

  $('#asset-list').addEventListener('change', (e) => {
    const input = e.target.closest('[data-action="toggle"]');
    if (!input) return;
    toggleIncluded(input.closest('.asset').dataset.id, input.checked);
  });

  $('#asset-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const item = state.items.find((it) => it.id === btn.closest('.asset').dataset.id);
    if (!item) return;
    if (btn.dataset.action === 'edit') openForm(item);
    if (btn.dataset.action === 'delete') openDelete(item);
  });

  // 다른 탭에서 바뀐 내용 반영
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY && !formDialog.open && !deleteDialog.open) loadItems();
  });

  // ---------- 시작 ----------
  buildCategoryOptions();
  loadItems();
})();
