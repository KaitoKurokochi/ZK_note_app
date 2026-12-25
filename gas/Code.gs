/**
 * ZK Note App — Google Apps Script backend
 *
 * スプレッドシートに紐づけて使う（拡張機能 → Apps Script）。
 * 1. このファイルの内容を貼り付けて保存
 * 2. 関数 `setup` を一度実行 → シート作成 & APIトークン発行（実行ログに表示）
 * 3. デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
 *    実行ユーザー: 自分 / アクセスできるユーザー: 全員
 * 4. 発行された /exec URL とトークンをアプリの「設定」に入力
 */

const TOKEN_PROP = 'API_TOKEN';

const SHEETS = {
  players: ['id', 'name', 'grade', 'number', 'position', 'throws', 'bats',
            'height', 'weight', 'profile', 'created_at', 'updated_at'],
  notes:   ['id', 'player_id', 'date', 'type', 'content', 'created_at', 'updated_at'],
};

function setup() {
  const ss = SpreadsheetApp.getActive();
  Object.keys(SHEETS).forEach(function (name) {
    const headers = SHEETS[name];
    const sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty(TOKEN_PROP)) props.setProperty(TOKEN_PROP, Utilities.getUuid());
  Logger.log('API token: ' + props.getProperty(TOKEN_PROP));
}

/** トークンを再発行したいときに実行（古いトークンは無効になる） */
function rotateToken() {
  const t = Utilities.getUuid();
  PropertiesService.getScriptProperties().setProperty(TOKEN_PROP, t);
  Logger.log('New API token: ' + t);
}

function doPost(e) {
  let res;
  try {
    const req = JSON.parse(e.postData.contents);
    const token = PropertiesService.getScriptProperties().getProperty(TOKEN_PROP);
    if (!token || req.token !== token) throw new Error('unauthorized');
    res = { ok: true, data: handle_(req.action, req.payload || {}) };
  } catch (err) {
    res = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(res))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput('ZK Note App API is running.');
}

function handle_(action, p) {
  switch (action) {
    case 'list':
      return { players: readAll_('players'), notes: readAll_('notes') };
    case 'savePlayer':
      if (!p.name) throw new Error('name is required');
      return upsert_('players', p);
    case 'deletePlayer':
      deleteWhere_('notes', 'player_id', p.id);
      deleteWhere_('players', 'id', p.id);
      return { id: p.id };
    case 'saveNote':
      if (!p.player_id || !p.content) throw new Error('player_id and content are required');
      return upsert_('notes', p);
    case 'deleteNote':
      deleteWhere_('notes', 'id', p.id);
      return { id: p.id };
    default:
      throw new Error('unknown action: ' + action);
  }
}

function sheet_(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new Error('sheet not found: ' + name + '（setup を実行してください）');
  return sh;
}

function readAll_(name) {
  const sh = sheet_(name);
  const headers = SHEETS[name];
  const last = sh.getLastRow();
  if (last < 2) return [];
  const rows = sh.getRange(2, 1, last - 1, headers.length).getDisplayValues();
  return rows.filter(function (r) { return r[0]; }).map(function (r) {
    const o = {};
    headers.forEach(function (h, i) { o[h] = r[i]; });
    return o;
  });
}

function upsert_(name, p) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = sheet_(name);
    const headers = SHEETS[name];
    const now = Utilities.formatDate(new Date(), 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm:ss");
    let rowIndex = -1;
    let existing = {};
    if (p.id) {
      rowIndex = findRow_(sh, p.id);
      if (rowIndex > 0) {
        const vals = sh.getRange(rowIndex, 1, 1, headers.length).getDisplayValues()[0];
        headers.forEach(function (h, i) { existing[h] = vals[i]; });
      }
    }
    const rec = {};
    headers.forEach(function (h) {
      rec[h] = (p[h] !== undefined && p[h] !== null) ? String(p[h]) : (existing[h] || '');
    });
    rec.id = p.id || Utilities.getUuid();
    rec.created_at = existing.created_at || now;
    rec.updated_at = now;
    const row = headers.map(function (h) { return rec[h]; });
    if (rowIndex < 0) rowIndex = sh.getLastRow() + 1;
    // 文字列として保存（日付や数値の自動変換を防ぐ）
    sh.getRange(rowIndex, 1, 1, headers.length).setNumberFormat('@').setValues([row]);
    return rec;
  } finally {
    lock.releaseLock();
  }
}

function findRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const ids = sh.getRange(2, 1, last - 1, 1).getDisplayValues();
  for (let i = 0; i < ids.length; i++) if (ids[i][0] === id) return i + 2;
  return -1;
}

function deleteWhere_(name, col, value) {
  if (!value) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = sheet_(name);
    const ci = SHEETS[name].indexOf(col);
    const last = sh.getLastRow();
    if (last < 2) return;
    const vals = sh.getRange(2, ci + 1, last - 1, 1).getDisplayValues();
    for (let i = vals.length - 1; i >= 0; i--) {
      if (vals[i][0] === value) sh.deleteRow(i + 2);
    }
  } finally {
    lock.releaseLock();
  }
}
