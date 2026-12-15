/*
 * 나의 자산 — 화면 동작
 * 데이터는 서버(server.mjs)를 통해 엑셀 파일(data/assets.xlsx)에 저장한다.
 */
(function () {
  'use strict';

  const C = window.AssetCore;

  // ---------- 상태 ----------
  const state = {
    items: [],
    loading: true,
    loadError: null, // 불러오기 실패 메시지
    warnings: [], // 엑셀에서 형식이 맞지 않아 건너뛴 행
    file: '',
    pending: new Set(), // 저장 중인 체크박스 id
    filter: 'all', // 'all' | category id
    editingId: null, // null이면 추가 모드
    deletingId: null,
    saving: false,
  };

  // ---------- 서버 API ----------
  // 저장 요청이 시작될 때마다 늘어난다.
  // 서버는 저장을 받은 순서대로 처리하므로, 가장 마지막 저장의 응답이 가장 최신 데이터다.
  // 그보다 먼저 시작한 불러오기·저장의 응답은 오래된 데이터라 화면에 반영하지 않는다.
  let writeSeq = 0;

  async function write(method, url, body) {
    const seq = ++writeSeq;
    const data = await api(method, url, body);
    if (seq === writeSeq) applyData(data);
    return data;
  }

  async function api(method, url, body) {
    let res;
    try {
      res = await fetch(url, {
        method: method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new Error('서버에 연결할 수 없어요. 터미널에서 npm start로 서버를 켠 뒤 http://localhost:3000 으로 열어 주세요.');
    }
    let data = null;
    try { data = await res.json(); } catch (err) { /* JSON이 아닌 응답 */ }
    if (!res.ok) {
      const error = new Error((data && data.error) || '요청을 처리하지 못했어요. (' + res.status + ')');
      error.status = res.status;
      error.fields = data && data.fields;
      throw error;
    }
    return data;
  }

  function applyData(data) {
    state.items = data.items;
    state.warnings = data.warnings || [];
    state.file = data.file || '';
  }

  /** quiet: 이미 화면이 있으면 로딩 표시 없이 조용히 새로 읽는다 (엑셀에서 고친 내용 반영) */
  async function loadItems(quiet) {
    if (!quiet) {
      state.loading = true;
      state.loadError = null;
      render();
    }
    const seqAtStart = writeSeq;
    try {
      const data = await api('GET', '/api/assets');
      if (seqAtStart !== writeSeq) return; // 그사이 저장이 있었음: 저장 응답이 더 최신
      applyData(data);
      state.loadError = null;
    } catch (err) {
      if (seqAtStart !== writeSeq && quiet) return;
      console.error('불러오기 실패', err);
      if (!quiet) state.items = [];
      state.loadError = err.message;
    }
    state.loading = false;
    render();
  }

  function busy() {
    return state.saving || state.pending.size > 0 || formDialog.open || deleteDialog.open;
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
    renderDbBar();
    renderWarnings();
    renderList();
    $('#add-btn').disabled = state.loading || Boolean(state.loadError);
  }

  function renderDbBar() {
    const info = $('#db-file');
    info.replaceChildren();
    if (state.loading) info.textContent = '엑셀 DB 연결 중…';
    else if (state.loadError) info.textContent = '엑셀 DB에 연결되지 않았어요';
    else info.append('저장 위치: ', el('strong', { text: state.file }));
    $('#reload-btn').disabled = state.loading;
  }

  function renderWarnings() {
    const box = $('#sheet-warnings');
    box.replaceChildren();
    if (state.loading || state.loadError || state.warnings.length === 0) return;
    box.append(el('details', { class: 'sheet-warn' }, [
      el('summary', { text: '⚠ 엑셀 파일에서 형식이 맞지 않는 행 ' + state.warnings.length + '개는 목록과 합계에서 빠졌어요' }),
      el('ul', null, state.warnings.map((w) => el('li', {
        text: w.row + '행' + (w.name ? ' (' + w.name + ')' : '') + ': ' + w.message,
      }))),
    ]));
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
        el('p', { class: 'state-title', text: '엑셀 DB를 불러오지 못했어요' }),
        el('p', { text: state.loadError }),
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
          disabled: state.pending.has(item.id),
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
  function setIncluded(id, value) {
    state.items = state.items.map((it) => (it.id === id ? Object.assign({}, it, { includedInTotal: value }) : it));
  }

  async function toggleIncluded(id, checked) {
    if (!state.items.some((it) => it.id === id) || state.pending.has(id)) return;
    // 합계는 바로 바꿔 보여 주고, 저장에 실패하면 이 항목만 되돌린다.
    setIncluded(id, checked);
    state.pending.add(id);
    render();
    try {
      await write('PATCH', '/api/assets/' + encodeURIComponent(id), { includedInTotal: checked });
    } catch (err) {
      setIncluded(id, !checked);
      toast(err.message + ' 이전 상태로 되돌렸어요.', 'error');
      if (err.status === 404) loadItems(true);
    }
    state.pending.delete(id);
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

    const editingId = state.editingId;
    const body = Object.assign({}, result.value, { amount: result.value.amountKrw });
    const request = editingId
      ? write('PUT', '/api/assets/' + encodeURIComponent(editingId), body)
      : write('POST', '/api/assets', body);

    request.then(() => {
      finishSaving(saveBtn, label);
      closeForm();
      render();
      toast(editingId ? '‘' + result.value.name + '’을(를) 수정했어요' : '‘' + result.value.name + '’을(를) 추가했어요');
    }).catch((err) => {
      finishSaving(saveBtn, label);
      if (err.fields) setErrors(err.fields);
      $('#form-error').textContent = err.message + ' 입력한 내용은 그대로 남아 있어요.';
    });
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

  $('#delete-confirm').addEventListener('click', async () => {
    const id = state.deletingId;
    const target = state.items.find((it) => it.id === id);
    if (!target) { deleteDialog.close(); render(); return; }

    const btn = $('#delete-confirm');
    btn.disabled = true;
    btn.textContent = '삭제 중…';
    $('#delete-error').textContent = '';
    try {
      await write('DELETE', '/api/assets/' + encodeURIComponent(id));
    } catch (err) {
      $('#delete-error').textContent = err.message;
      return;
    } finally {
      btn.disabled = false;
      btn.textContent = '삭제';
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

  $('#reload-btn').addEventListener('click', () => loadItems(!state.loadError));

  // 엑셀에서 고치고 돌아오면 최신 내용을 다시 읽는다.
  window.addEventListener('focus', () => {
    if (!state.loading && !state.loadError && !busy()) loadItems(true);
  });

  // ---------- 시작 ----------
  buildCategoryOptions();
  loadItems();
})();
