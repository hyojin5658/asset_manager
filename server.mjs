/*
 * 나의 자산 — 엑셀(.xlsx) 파일을 DB로 쓰는 서버
 *
 *   npm install
 *   npm start            → http://localhost:3000
 *
 * - DB 파일: data/assets.xlsx (없으면 처음 실행할 때 만든다. ASSET_DB 환경변수로 바꿀 수 있다.)
 * - 요청마다 엑셀 파일을 새로 읽으므로, 엑셀에서 직접 고친 내용도 새로고침하면 반영된다.
 * - 저장은 한 번에 하나씩(쓰기 대기열) 처리하고, 임시 파일에 쓴 뒤 바꿔치기한다.
 *   바꾸기 직전 파일은 assets.backup.xlsx로 남긴다.
 */
import { createServer } from 'node:http';
import { readFile, rename, copyFile, mkdir, unlink, access } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

// 브라우저와 같은 검증·계산 규칙. core.js는 일반 스크립트라 실행하면 globalThis.AssetCore를 만든다.
await import('./core.js');
const C = globalThis.AssetCore;

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const DB_FILE = process.env.ASSET_DB
  ? path.resolve(process.env.ASSET_DB)
  : path.join(ROOT, 'data', 'assets.xlsx');
const BACKUP_FILE = DB_FILE.replace(/\.xlsx$/i, '') + '.backup.xlsx';
const SHEET = '자산';
const DATA_ROWS_WITH_VALIDATION = 2000;

// 엑셀 시트의 열 정의 (머리글 이름으로 찾으므로 열 순서를 바꿔도 된다)
const COLUMNS = [
  { key: 'id', header: 'ID', width: 38 },
  { key: 'category', header: '분류', width: 14 },
  { key: 'name', header: '이름', width: 28 },
  { key: 'amountKrw', header: '금액(원)', width: 18 },
  { key: 'memo', header: '메모', width: 40 },
  { key: 'includedInTotal', header: '총 자산 포함', width: 13 },
  { key: 'createdAt', header: '생성일시', width: 20 },
  { key: 'updatedAt', header: '수정일시', width: 20 },
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- 값 변환 (엑셀 셀 ⇄ 앱 데이터) ----------
const pad = (n) => String(n).padStart(2, '0');

/** ISO 시각 → 엑셀에 보이는 로컬 시각 문자열 "2026-12-15 14:52:03" */
function toCellTime(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 셀 값 → ISO 시각. 알아볼 수 없으면 null */
function fromCellTime(v) {
  if (v instanceof Date) {
    // 엑셀 날짜 셀은 벽시계 시각이 UTC로 들어오므로 로컬 시각으로 되돌린다.
    const d = new Date(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate(),
      v.getUTCHours(), v.getUTCMinutes(), v.getUTCSeconds());
    return isNaN(d) ? null : d.toISOString();
  }
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (m) {
    const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    return isNaN(d) ? null : d.toISOString();
  }
  const d = new Date(s);
  return s && !isNaN(d) ? d.toISOString() : null;
}

/** exceljs 셀 값(수식·서식 텍스트 등)을 평범한 값으로 */
function plain(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date || typeof v !== 'object') return v;
  if ('result' in v) return plain(v.result);
  if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
  if ('text' in v) return v.text;
  if ('error' in v) return null;
  return null;
}

function isBlank(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

function categoryFromCell(v) {
  const s = String(v ?? '').trim();
  const found = C.CATEGORIES.find((c) => c.label === s || c.id === s);
  return found ? found.id : null;
}

/** 포함 여부: 비어 있으면 포함(기획서 기본값 켬) */
function includedFromCell(v) {
  if (isBlank(v)) return true;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toUpperCase();
  if (['포함', 'TRUE', 'Y', 'YES', 'O', '1', '✓', '✔'].includes(s)) return true;
  if (['제외', 'FALSE', 'N', 'NO', 'X', '0'].includes(s)) return false;
  return null;
}

// ---------- 워크북 ----------
function styleHeader(ws, colIndexByKey) {
  const header = ws.getRow(1);
  COLUMNS.forEach((col) => {
    const cell = header.getCell(colIndexByKey[col.key]);
    cell.value = col.header;
    cell.font = { bold: true, color: { argb: 'FF1B1F27' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCE6FB' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getColumn(colIndexByKey[col.key]).width = col.width;
  });
  header.height = 22;
}

function newWorkbook() {
  const wb = new ExcelJS.Workbook();
  wb.creator = '나의 자산';
  const ws = wb.addWorksheet(SHEET, { views: [{ state: 'frozen', ySplit: 1 }] });
  const map = {};
  COLUMNS.forEach((c, i) => { map[c.key] = i + 1; });
  styleHeader(ws, map);
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };

  // 엑셀에서 직접 입력할 때 도움이 되도록 목록·숫자 검증을 걸어 둔다.
  const colLetter = (key) => ws.getColumn(map[key]).letter;
  const range = (key) => `${colLetter(key)}2:${colLetter(key)}${DATA_ROWS_WITH_VALIDATION}`;
  ws.dataValidations.add(range('category'), {
    type: 'list', allowBlank: true, formulae: ['"' + C.CATEGORIES.map((c) => c.label).join(',') + '"'],
    showErrorMessage: true, errorTitle: '분류', error: '예금, 주식, 입출금 통장 중에서 고르세요.',
  });
  ws.dataValidations.add(range('includedInTotal'), {
    type: 'list', allowBlank: true, formulae: ['"포함,제외"'],
    showErrorMessage: true, errorTitle: '총 자산 포함', error: '포함 또는 제외를 고르세요. 비워 두면 포함입니다.',
  });
  ws.dataValidations.add(range('amountKrw'), {
    type: 'whole', operator: 'between', allowBlank: true, formulae: [0, C.MAX_AMOUNT],
    showErrorMessage: true, errorTitle: '금액', error: '0 이상의 원 단위 정수만 입력할 수 있어요.',
  });
  return wb;
}

async function loadWorkbook() {
  try {
    await access(DB_FILE);
  } catch (err) {
    if (err.code === 'ENOENT') return { wb: newWorkbook(), created: true };
    throw new HttpError(500, `엑셀 파일에 접근할 수 없어요: ${DB_FILE}`);
  }
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.readFile(DB_FILE);
  } catch (err) {
    console.error(err);
    throw new HttpError(500, `엑셀 파일을 열 수 없어요: ${path.basename(DB_FILE)}. 손상되었거나 다른 형식인지 확인해 주세요.`);
  }
  return { wb, created: false };
}

async function saveWorkbook(wb) {
  await mkdir(path.dirname(DB_FILE), { recursive: true });
  const tmp = path.join(path.dirname(DB_FILE), `.${path.basename(DB_FILE)}.${process.pid}.tmp`);
  try {
    await wb.xlsx.writeFile(tmp);
    try {
      await copyFile(DB_FILE, BACKUP_FILE);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    await rename(tmp, DB_FILE);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    console.error(err);
    if (['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) {
      throw new HttpError(423, '엑셀에서 파일이 열려 있어 저장하지 못했어요. 엑셀에서 파일을 닫고 다시 시도해 주세요.');
    }
    throw new HttpError(500, '엑셀 파일에 저장하지 못했어요. 디스크 공간과 폴더 권한을 확인해 주세요.');
  }
}

/** 시트를 읽어 항목과 문제 행 목록을 만든다. fix가 true면 ID·시각이 빠진 행을 채운다. */
function readSheet(wb, { fix }) {
  const ws = wb.getWorksheet(SHEET);
  if (!ws) throw new HttpError(500, `엑셀 파일에 '${SHEET}' 시트가 없어요. 시트 이름을 '${SHEET}'으로 바꿔 주세요.`);

  const map = {};
  ws.getRow(1).eachCell((cell, colNumber) => {
    const text = String(plain(cell.value) ?? '').trim();
    const col = COLUMNS.find((c) => c.header === text);
    if (col && !map[col.key]) map[col.key] = colNumber;
  });
  const missing = COLUMNS.filter((c) => !map[c.key]).map((c) => c.header);
  if (missing.length) {
    throw new HttpError(500, `'${SHEET}' 시트 1행에 머리글이 없어요: ${missing.join(', ')}`);
  }

  const now = new Date().toISOString();
  const items = [];
  const warnings = [];
  const rows = new Map(); // id → rowNumber
  let changed = false;
  let lastUsedRow = 1;

  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const raw = {};
    COLUMNS.forEach((c) => { raw[c.key] = plain(row.getCell(map[c.key]).value); });
    const dataKeys = ['category', 'name', 'amountKrw', 'memo'];
    if (dataKeys.every((k) => isBlank(raw[k]))) continue; // 빈 행
    lastUsedRow = r;

    const problems = [];
    const category = categoryFromCell(raw.category);
    if (!category) problems.push('분류는 예금·주식·입출금 통장 중 하나여야 해요');

    const name = String(raw.name ?? '').trim();
    if (!name) problems.push('이름이 비어 있어요');
    else if (name.length > C.NAME_MAX) problems.push(`이름은 ${C.NAME_MAX}자 이하여야 해요`);

    let amountKrw = null;
    if (typeof raw.amountKrw === 'number') {
      if (Number.isSafeInteger(raw.amountKrw) && raw.amountKrw >= 0 && raw.amountKrw <= C.MAX_AMOUNT) amountKrw = raw.amountKrw;
      else problems.push('금액은 0 이상의 원 단위 정수여야 해요');
    } else {
      const p = C.parseAmount(raw.amountKrw);
      if (p.ok) amountKrw = p.value;
      else problems.push('금액: ' + p.error.replace(/\.$/, ''));
    }

    const memo = isBlank(raw.memo) ? null : String(raw.memo).trim();
    if (memo && memo.length > C.MEMO_MAX) problems.push(`메모는 ${C.MEMO_MAX}자 이하여야 해요`);

    const includedInTotal = includedFromCell(raw.includedInTotal);
    if (includedInTotal === null) problems.push("총 자산 포함은 '포함' 또는 '제외'여야 해요");

    if (problems.length) {
      warnings.push({ row: r, name: name || null, message: problems.join(' · ') });
      continue;
    }

    // ID가 없거나 겹치면 새로 매긴다. 시각이 없으면 지금으로 채운다.
    let id = isBlank(raw.id) ? '' : String(raw.id).trim();
    let createdAt = fromCellTime(raw.createdAt);
    let updatedAt = fromCellTime(raw.updatedAt);
    const needsId = !id || rows.has(id);
    if (fix && (needsId || !createdAt || !updatedAt)) {
      if (needsId) { id = randomUUID(); row.getCell(map.id).value = id; }
      if (!createdAt) { createdAt = updatedAt || now; row.getCell(map.createdAt).value = toCellTime(createdAt); }
      if (!updatedAt) { updatedAt = createdAt; row.getCell(map.updatedAt).value = toCellTime(updatedAt); }
      changed = true;
    }
    if (!id || rows.has(id) || !createdAt || !updatedAt) continue; // fix 전 미리보기에서는 건너뜀

    rows.set(id, r);
    items.push({ id, category, name, amountKrw, memo, includedInTotal, createdAt, updatedAt });
  }

  return { ws, map, items, warnings, rows, changed, lastUsedRow };
}

function writeItem(ws, map, rowNumber, item) {
  const row = ws.getRow(rowNumber);
  row.getCell(map.id).value = item.id;
  row.getCell(map.category).value = C.categoryLabel(item.category);
  row.getCell(map.name).value = item.name;
  const amount = row.getCell(map.amountKrw);
  amount.value = item.amountKrw;
  amount.numFmt = '#,##0';
  row.getCell(map.memo).value = item.memo;
  const inc = row.getCell(map.includedInTotal);
  inc.value = item.includedInTotal ? '포함' : '제외';
  inc.alignment = { horizontal: 'center' };
  row.getCell(map.createdAt).value = toCellTime(item.createdAt);
  row.getCell(map.updatedAt).value = toCellTime(item.updatedAt);
  row.commit();
}

// ---------- 쓰기 대기열: 읽기→수정→저장을 한 번에 하나씩 ----------
let queue = Promise.resolve();
function exclusive(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

function snapshot(sheet) {
  return {
    items: sheet.items,
    warnings: sheet.warnings,
    file: path.relative(ROOT, DB_FILE) || path.basename(DB_FILE),
  };
}

/** 최신 파일을 읽고(필요하면 ID 등을 채워 저장) 목록을 돌려준다 */
function listAssets() {
  return exclusive(async () => {
    const { wb, created } = await loadWorkbook();
    const sheet = readSheet(wb, { fix: true });
    if (created || sheet.changed) await saveWorkbook(wb);
    return snapshot(sheet);
  });
}

/** 파일을 읽어 change(sheet)로 고친 뒤 저장하고, 다시 읽은 목록을 돌려준다 */
function mutate(change) {
  return exclusive(async () => {
    const { wb } = await loadWorkbook();
    const sheet = readSheet(wb, { fix: true });
    await change(sheet);
    await saveWorkbook(wb);
    return snapshot(readSheet(wb, { fix: false }));
  });
}

function rowOf(sheet, id) {
  const r = sheet.rows.get(id);
  if (!r) throw new HttpError(404, '이 항목을 찾을 수 없어요. 엑셀에서 삭제되었거나 바뀌었을 수 있어요. 목록을 새로고침해 주세요.');
  return r;
}

function validated(body) {
  const result = C.validateInput({
    category: body.category,
    name: body.name,
    amount: body.amount ?? body.amountKrw,
    memo: body.memo,
    includedInTotal: body.includedInTotal,
  });
  if (!result.ok) {
    const err = new HttpError(400, Object.values(result.errors).join(' '));
    err.fields = result.errors;
    throw err;
  }
  return result.value;
}

// ---------- HTTP ----------
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/core.js': ['core.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req, limit = 16 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '요청이 너무 커요.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, '요청 형식이 올바르지 않아요.');
  }
}

async function handleApi(req, res, url) {
  const m = /^\/api\/assets(?:\/([^/]+))?$/.exec(url.pathname);
  if (!m) throw new HttpError(404, '없는 주소예요.');
  const id = m[1] ? decodeURIComponent(m[1]) : null;

  if (!id && req.method === 'GET') return sendJson(res, 200, await listAssets());

  if (!id && req.method === 'POST') {
    const value = validated(await readJson(req));
    const now = new Date().toISOString();
    const item = C.createItem(value, now, randomUUID());
    const data = await mutate((s) => writeItem(s.ws, s.map, s.lastUsedRow + 1, item));
    return sendJson(res, 201, Object.assign({ id: item.id }, data));
  }

  if (id && req.method === 'PUT') {
    const value = validated(await readJson(req));
    const data = await mutate((s) => {
      const r = rowOf(s, id);
      const current = s.items.find((it) => it.id === id);
      writeItem(s.ws, s.map, r, C.applyUpdate(current, value, new Date().toISOString()));
    });
    return sendJson(res, 200, data);
  }

  if (id && req.method === 'PATCH') {
    const body = await readJson(req);
    if (typeof body.includedInTotal !== 'boolean') throw new HttpError(400, 'includedInTotal은 true 또는 false여야 해요.');
    const data = await mutate((s) => {
      const r = rowOf(s, id);
      const current = s.items.find((it) => it.id === id);
      // 체크 토글은 목록 순서가 흔들리지 않도록 수정 시각을 바꾸지 않는다.
      writeItem(s.ws, s.map, r, Object.assign({}, current, { includedInTotal: body.includedInTotal }));
    });
    return sendJson(res, 200, data);
  }

  if (id && req.method === 'DELETE') {
    const data = await mutate((s) => { s.ws.spliceRows(rowOf(s, id), 1); });
    return sendJson(res, 200, data);
  }

  throw new HttpError(405, '지원하지 않는 요청이에요.');
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);

    const entry = req.method === 'GET' && STATIC[url.pathname];
    if (!entry) throw new HttpError(404, 'Not found');
    const body = await readFile(path.join(ROOT, entry[0]));
    res.writeHead(200, { 'Content-Type': entry[1], 'Cache-Control': 'no-store' });
    return res.end(body);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (!(err instanceof HttpError)) console.error(err);
    const message = err instanceof HttpError ? err.message : '서버에서 문제가 생겼어요.';
    if (url.pathname.startsWith('/api/')) return sendJson(res, status, { error: message, fields: err.fields });
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(message);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`나의 자산: http://localhost:${PORT}`);
  console.log(`DB 파일: ${DB_FILE}`);
});
