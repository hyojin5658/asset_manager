/*
 * 나의 자산 — 핵심 로직 (DOM과 무관한 순수 함수)
 * 기획서 7장(분류·필드), 8장(계산 규칙), 10장(검증)을 구현한다.
 * 브라우저에서는 window.AssetCore, Node 테스트에서는 module.exports로 쓴다.
 */
(function (root) {
  'use strict';

  const CATEGORIES = [
    { id: 'deposit', label: '예금' },
    { id: 'stock', label: '주식' },
    { id: 'checking_account', label: '입출금 통장' },
  ];
  const CATEGORY_IDS = CATEGORIES.map((c) => c.id);

  // 15자리 이하 정수만 허용해 Number.MAX_SAFE_INTEGER(약 9천조) 안에 머문다.
  const MAX_AMOUNT = 999999999999999;
  const NAME_MAX = 50;
  const MEMO_MAX = 500;

  const numberFormat = new Intl.NumberFormat('ko-KR');

  function categoryLabel(id) {
    const found = CATEGORIES.find((c) => c.id === id);
    return found ? found.label : '알 수 없음';
  }

  function formatNumber(n) {
    return numberFormat.format(n);
  }

  function formatWon(n) {
    return numberFormat.format(n) + '원';
  }

  /** 금액 문자열 → { ok, value } 또는 { ok:false, error } */
  function parseAmount(raw) {
    const s = String(raw == null ? '' : raw)
      .trim()
      .replace(/원$/, '')
      .replace(/[\s,]/g, '');

    if (s === '') return { ok: false, error: '금액을 입력해 주세요.' };
    if (s.startsWith('-')) return { ok: false, error: '음수는 입력할 수 없어요.' };
    if (/^\d*\.\d*$/.test(s) && s !== '.') {
      return { ok: false, error: '소수점 없이 원 단위 정수로 입력해 주세요.' };
    }
    if (!/^\d+$/.test(s)) return { ok: false, error: '숫자만 입력해 주세요.' };

    const digits = s.replace(/^0+(?=\d)/, '');
    if (digits.length > 15 || Number(digits) > MAX_AMOUNT) {
      return { ok: false, error: '최대 ' + formatWon(MAX_AMOUNT) + '까지 입력할 수 있어요.' };
    }
    return { ok: true, value: Number(digits) };
  }

  /** 폼 입력 검증. 통과하면 정규화된 값을 돌려준다. */
  function validateInput(input) {
    const errors = {};
    const value = {};

    if (!CATEGORY_IDS.includes(input.category)) {
      errors.category = '분류를 선택해 주세요.';
    } else {
      value.category = input.category;
    }

    const name = String(input.name == null ? '' : input.name).trim();
    if (name === '') {
      errors.name = '이름을 입력해 주세요.';
    } else if (name.length > NAME_MAX) {
      errors.name = '이름은 ' + NAME_MAX + '자 이하로 입력해 주세요.';
    } else {
      value.name = name;
    }

    const amount = parseAmount(input.amount);
    if (!amount.ok) errors.amount = amount.error;
    else value.amountKrw = amount.value;

    const memo = String(input.memo == null ? '' : input.memo).trim();
    if (memo.length > MEMO_MAX) {
      errors.memo = '메모는 ' + MEMO_MAX + '자 이하로 입력해 주세요.';
    } else {
      value.memo = memo === '' ? null : memo;
    }

    value.includedInTotal = Boolean(input.includedInTotal);

    const ok = Object.keys(errors).length === 0;
    return ok ? { ok: true, value: value, errors: {} } : { ok: false, errors: errors };
  }

  function createItem(value, nowIso, id) {
    return {
      id: id,
      category: value.category,
      name: value.name,
      amountKrw: value.amountKrw,
      memo: value.memo,
      includedInTotal: value.includedInTotal,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  function applyUpdate(item, value, nowIso) {
    return Object.assign({}, item, value, { updatedAt: nowIso });
  }

  /** 포함 체크된 항목만 더한다. 분류별 합계는 항상 항목에서 다시 계산한다. */
  function computeTotals(items) {
    const byCategory = {};
    const countByCategory = {};
    const includedByCategory = {};
    CATEGORY_IDS.forEach((id) => {
      byCategory[id] = 0;
      countByCategory[id] = 0;
      includedByCategory[id] = 0;
    });

    let total = 0;
    let includedCount = 0;
    items.forEach((item) => {
      countByCategory[item.category] += 1;
      if (item.includedInTotal) {
        total += item.amountKrw;
        byCategory[item.category] += item.amountKrw;
        includedByCategory[item.category] += 1;
        includedCount += 1;
      }
    });

    return {
      total: total,
      byCategory: byCategory,
      count: items.length,
      includedCount: includedCount,
      countByCategory: countByCategory,
      includedByCategory: includedByCategory,
    };
  }

  /** 최근 수정 순 정렬 (같으면 최근 생성 순) */
  function sortItems(items) {
    return items.slice().sort((a, b) => {
      if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
      return a.createdAt < b.createdAt ? 1 : -1;
    });
  }

  /** 저장소에서 읽은 값이 올바른 항목인지 확인 */
  function isValidStoredItem(x) {
    return (
      x !== null &&
      typeof x === 'object' &&
      typeof x.id === 'string' &&
      CATEGORY_IDS.includes(x.category) &&
      typeof x.name === 'string' &&
      Number.isSafeInteger(x.amountKrw) &&
      x.amountKrw >= 0 &&
      (x.memo === null || typeof x.memo === 'string') &&
      typeof x.includedInTotal === 'boolean' &&
      typeof x.createdAt === 'string' &&
      typeof x.updatedAt === 'string'
    );
  }

  const api = {
    CATEGORIES: CATEGORIES,
    CATEGORY_IDS: CATEGORY_IDS,
    MAX_AMOUNT: MAX_AMOUNT,
    NAME_MAX: NAME_MAX,
    MEMO_MAX: MEMO_MAX,
    categoryLabel: categoryLabel,
    formatNumber: formatNumber,
    formatWon: formatWon,
    parseAmount: parseAmount,
    validateInput: validateInput,
    createItem: createItem,
    applyUpdate: applyUpdate,
    computeTotals: computeTotals,
    sortItems: sortItems,
    isValidStoredItem: isValidStoredItem,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AssetCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
