'use strict';

const TO_TELL_TYPE = '伝えたいこと';
const TOLD_TYPE = '伝えたこと';
const HISTORY_NOTE_TYPES = [TOLD_TYPE, '様子・気づき', '課題・次回', 'その他'];
const NOTE_TYPES = [TOLD_TYPE, TO_TELL_TYPE, ...HISTORY_NOTE_TYPES.slice(1)];
const GRADES = ['1', '2', '3'];
const POSITIONS = ['投手', '捕手', '一塁手', '二塁手', '三塁手', '遊撃手', '外野手', 'マネージャー'];
const HANDS = ['右', '左', '両'];

const CONFIG_KEY = 'zk_note_config';
const CACHE_KEY = 'zk_note_cache';
const DEMO_DATA_KEY = 'zk_note_demo_data';

// ======================================================================
// I/O: localStorage
// ======================================================================
function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function writeJson(key, value) { localStorage.setItem(key, JSON.stringify(value)); }

const loadConfig = () => readJson(CONFIG_KEY, {});
const saveConfig = (config) => writeJson(CONFIG_KEY, config);
const isRemoteConfigured = (config) => Boolean(config.apiUrl && config.token);

// ======================================================================
// I/O: backends (remote = Apps Script, demo = this device only)
// ======================================================================
async function callRemoteApi(config, action, payload) {
  const res = await fetch(config.apiUrl, {
    method: 'POST',
    // text/plain avoids a CORS preflight, which Apps Script web apps cannot answer.
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ token: config.token, action, payload }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || 'API error');
  return json.data;
}

async function callDemoApi(action, payload) {
  const data = readJson(DEMO_DATA_KEY, { players: [], notes: [] });
  let result;
  switch (action) {
    case 'list': result = data; break;
    case 'savePlayer': result = upsertRecord(data.players, payload); break;
    case 'deletePlayer':
      data.players = data.players.filter((p) => p.id !== payload.id);
      data.notes = data.notes.filter((n) => n.player_id !== payload.id);
      result = { id: payload.id }; break;
    case 'saveNote': result = upsertRecord(data.notes, payload); break;
    case 'deleteNote':
      data.notes = data.notes.filter((n) => n.id !== payload.id);
      result = { id: payload.id }; break;
    default: throw new Error(`unknown action: ${action}`);
  }
  writeJson(DEMO_DATA_KEY, data);
  return structuredClone(result);
}

function callApi(action, payload = {}) {
  const config = loadConfig();
  return isRemoteConfigured(config)
    ? callRemoteApi(config, action, payload)
    : callDemoApi(action, payload);
}

// ======================================================================
// Logic (pure)
// ======================================================================
function nowLocalIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
const todayLocal = () => nowLocalIso().slice(0, 10);

/** Mutates `list`; mirrors the Apps Script upsert so demo mode behaves the same. */
function upsertRecord(list, payload) {
  const now = nowLocalIso();
  const idx = payload.id ? list.findIndex((r) => r.id === payload.id) : -1;
  const existing = idx >= 0 ? list[idx] : {};
  const rec = {
    ...existing, ...payload,
    id: payload.id || crypto.randomUUID(),
    created_at: existing.created_at || now,
    updated_at: now,
  };
  if (idx >= 0) list[idx] = rec; else list.push(rec);
  return rec;
}

function replaceById(list, rec) {
  const idx = list.findIndex((r) => r.id === rec.id);
  return idx >= 0 ? list.map((r, i) => (i === idx ? rec : r)) : [...list, rec];
}

function sortPlayers(players) {
  const num = (v) => (v === '' || v == null ? Infinity : Number(v));
  return [...players].sort((a, b) =>
    (Number(b.grade) || 0) - (Number(a.grade) || 0)
    || num(a.number) - num(b.number)
    || String(a.name).localeCompare(String(b.name), 'ja'));
}

function filterPlayers(players, { query, grade }) {
  const q = query.trim().toLowerCase();
  return players.filter((p) =>
    (grade === 'all' || p.grade === grade)
    && (!q || [p.name, p.position, p.number].some((v) => String(v || '').toLowerCase().includes(q))));
}

function sortNotesNewestFirst(notes) {
  return [...notes].sort((a, b) =>
    String(b.date).localeCompare(String(a.date))
    || String(b.created_at).localeCompare(String(a.created_at)));
}

const isToTell = (n) => n.type === TO_TELL_TYPE;

function historyNotesOfPlayer(notes, playerId, type = 'all') {
  return sortNotesNewestFirst(notes.filter((n) =>
    n.player_id === playerId && !isToTell(n) && (type === 'all' || n.type === type)));
}

function toTellNotesOfPlayer(notes, playerId) {
  return notes.filter((n) => n.player_id === playerId && isToTell(n))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
}

function latestHistoryNoteByPlayer(notes) {
  const map = new Map();
  for (const n of sortNotesNewestFirst(notes.filter((x) => !isToTell(x)))) if (!map.has(n.player_id)) map.set(n.player_id, n);
  return map;
}

function countToTellByPlayer(notes) {
  const map = new Map();
  for (const n of notes) if (isToTell(n)) map.set(n.player_id, (map.get(n.player_id) || 0) + 1);
  return map;
}

/** A delivered to-tell item becomes a 伝えたこと record dated the day it was told. */
const markToTellAsTold = (note) => ({ ...note, type: TOLD_TYPE, date: todayLocal() });

function formatHand(throws, bats) {
  if (!throws && !bats) return '';
  return `${throws || '?'}投${bats || '?'}打`;
}

// ======================================================================
// State & orchestration
// ======================================================================
const state = {
  players: [],
  notes: [],
  listFilter: { query: '', grade: 'all' },
  noteTypeFilter: 'all',
  editingNoteId: null,
  playerDetailsOpen: false,
};

function applyData(data) {
  state.players = data.players || [];
  state.notes = data.notes || [];
  writeJson(CACHE_KEY, { players: state.players, notes: state.notes });
}

async function refreshFromApi() {
  setSyncLabel('同期中…');
  try {
    applyData(await callApi('list'));
    setSyncLabel(isRemoteConfigured(loadConfig()) ? `同期 ${nowLocalIso().slice(11, 16)}` : 'デモ（この端末のみ）');
  } catch (e) {
    setSyncLabel('同期失敗');
    showToast(`読み込みに失敗: ${e.message}`);
  }
  render();
}

async function mutate(action, payload, applyResult) {
  setSyncLabel('保存中…');
  try {
    const result = await callApi(action, payload);
    applyResult(result);
    writeJson(CACHE_KEY, { players: state.players, notes: state.notes });
    setSyncLabel('保存しました');
    return result;
  } catch (e) {
    setSyncLabel('保存失敗');
    showToast(`保存に失敗: ${e.message}`);
    throw e;
  }
}

const savePlayer = (p) => mutate('savePlayer', p, (rec) => { state.players = replaceById(state.players, rec); });
const deletePlayer = (id) => mutate('deletePlayer', { id }, () => {
  state.players = state.players.filter((p) => p.id !== id);
  state.notes = state.notes.filter((n) => n.player_id !== id);
});
const saveNote = (n) => mutate('saveNote', n, (rec) => { state.notes = replaceById(state.notes, rec); });
const deleteNote = (id) => mutate('deleteNote', { id }, () => { state.notes = state.notes.filter((n) => n.id !== id); });

// ======================================================================
// View helpers
// ======================================================================
const $app = document.getElementById('app');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const options = (values, selected, blankLabel) =>
  (blankLabel !== undefined ? `<option value="">${esc(blankLabel)}</option>` : '')
  + values.map((v) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(v)}</option>`).join('');

function setSyncLabel(text) { document.getElementById('sync').textContent = text; }

let toastTimer;
function showToast(text) {
  const el = document.getElementById('toast');
  el.textContent = text; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2500);
}

const formToObject = (form) => Object.fromEntries(new FormData(form).entries());

// ======================================================================
// Views
// ======================================================================
function renderPlayerList() {
  const { query, grade } = state.listFilter;
  const players = filterPlayers(sortPlayers(state.players), state.listFilter);
  const latest = latestHistoryNoteByPlayer(state.notes);
  const toTellCounts = countToTellByPlayer(state.notes);
  const demoBanner = isRemoteConfigured(loadConfig()) ? ''
    : `<div class="banner">デモモードです（この端末にだけ保存）。<a href="#/settings"><u>設定</u></a>でスプレッドシートと接続できます。</div>`;

  $app.innerHTML = `
    ${demoBanner}
    <div class="toolbar"><input id="q" type="search" placeholder="名前・ポジション・背番号で検索" value="${esc(query)}"></div>
    <div class="chips">
      ${['all', ...GRADES].map((g) => `<button class="chip" data-grade="${g}" aria-pressed="${g === grade}">${g === 'all' ? '全員' : `${g}年`}</button>`).join('')}
      <span class="meta" style="align-self:center">${players.length}人</span>
    </div>
    <div class="stack">
      ${players.length ? players.map((p) => {
        const last = latest.get(p.id);
        const toTell = toTellCounts.get(p.id);
        return `<a class="card player-row" href="#/player/${esc(p.id)}">
          <div class="num">${esc(p.number || '–')}</div>
          <div class="main">
            <div class="name">${esc(p.name)}${toTell ? ` <span class="badge">伝えたい ${toTell}</span>` : ''}</div>
            <div class="meta">${[p.grade && `${p.grade}年`, p.position, formatHand(p.throws, p.bats)].filter(Boolean).map(esc).join(' · ')}</div>
            ${last ? `<div class="meta ellipsis">${esc(last.date)}｜${esc(last.content)}</div>` : ''}
          </div></a>`;
      }).join('') : `<div class="empty">${state.players.length ? '該当する選手がいません' : 'まだ選手がいません。右下の＋から登録'}</div>`}
    </div>
    <a class="fab" href="#/player-new" aria-label="選手を追加">＋</a>`;

  const q = document.getElementById('q');
  q.addEventListener('input', () => {
    state.listFilter.query = q.value;
    const pos = q.selectionStart;
    renderPlayerList();
    const q2 = document.getElementById('q'); q2.focus(); q2.setSelectionRange(pos, pos);
  });
  $app.querySelectorAll('[data-grade]').forEach((b) => b.addEventListener('click', () => {
    state.listFilter.grade = b.dataset.grade; renderPlayerList();
  }));
}

function renderPlayerDetail(id) {
  const p = state.players.find((x) => x.id === id);
  if (!p) { $app.innerHTML = '<div class="empty">選手が見つかりません</div>'; return; }
  const notes = historyNotesOfPlayer(state.notes, id, state.noteTypeFilter);
  const toTell = toTellNotesOfPlayer(state.notes, id);
  const editing = state.notes.find((n) => n.id === state.editingNoteId) || null;
  const details = [
    ['ポジション', p.position], ['投打', formatHand(p.throws, p.bats)],
    ['身長', p.height && `${p.height} cm`], ['体重', p.weight && `${p.weight} kg`],
  ].filter(([, v]) => v);

  $app.innerHTML = `
    <div class="row"><a href="#/" class="meta">← 一覧</a><a class="btn small" href="#/player-edit/${esc(id)}">情報を編集</a></div>
    <div class="player-head">
      <div class="num lg">${esc(p.number || '–')}</div>
      <div><h1>${esc(p.name)}</h1><div class="meta">${esc(p.grade ? `${p.grade}年` : '学年未設定')}</div></div>
    </div>
    <details class="card" id="player-details" ${state.playerDetailsOpen ? 'open' : ''}>
      <summary>詳細情報<span class="meta">${esc(details.slice(0, 2).map(([, v]) => v).join(' · '))}</span></summary>
      <div class="details-body">
        ${details.length ? `<dl class="kv">${details.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : '<div class="meta">未入力</div>'}
        ${p.profile ? `<div class="profile">${esc(p.profile)}</div>` : ''}
        <div class="meta" style="margin-top:8px">更新 ${esc(String(p.updated_at || '').slice(0, 10))}</div>
      </div>
    </details>

    <h2>伝えたいこと（${toTell.length}）</h2>
    <div class="stack">
      ${toTell.length ? toTell.map((n) => `
        <div class="card note" data-type="${esc(n.type)}">
          <div class="body">${esc(n.content)}</div>
          <div class="row" style="margin-top:8px">
            <span class="meta">${esc(n.date)} 記録</span>
            <span><button class="btn small" data-edit="${esc(n.id)}">編集</button>
            <button class="btn small danger" data-del="${esc(n.id)}">削除</button>
            <button class="btn small primary" data-told="${esc(n.id)}">伝えた ✓</button></span>
          </div>
        </div>`).join('') : '<div class="meta">次に伝えたいことはありません。下のフォームで種類「伝えたいこと」を選んで追加できます</div>'}
    </div>

    <h2>${editing ? 'メモを編集' : 'メモを追加'}</h2>
    <form id="note-form" class="card stack">
      <div class="grid2">
        <div><label for="n-date">日付</label><input id="n-date" name="date" type="date" value="${esc(editing?.date || todayLocal())}" required></div>
        <div><label for="n-type">種類</label><select id="n-type" name="type">${options(NOTE_TYPES, editing?.type || NOTE_TYPES[0])}</select></div>
      </div>
      <div><label for="n-content">内容</label><textarea id="n-content" name="content" required placeholder="伝えたこと、次に伝えたいこと、様子、課題など">${esc(editing?.content || '')}</textarea></div>
      <div class="row">
        ${editing ? '<button type="button" class="btn" id="cancel-edit">キャンセル</button>' : '<span></span>'}
        <button class="btn primary" type="submit">${editing ? '更新' : '保存'}</button>
      </div>
    </form>

    <h2>メモ履歴（${notes.length}）</h2>
    <div class="chips">
      ${['all', ...HISTORY_NOTE_TYPES].map((t) => `<button class="chip" data-type="${esc(t)}" aria-pressed="${t === state.noteTypeFilter}">${t === 'all' ? 'すべて' : esc(t)}</button>`).join('')}
    </div>
    <div class="stack">
      ${notes.length ? notes.map((n) => `
        <div class="card note" data-type="${esc(n.type)}">
          <div class="head"><span>${esc(n.date)}　<span class="tag">${esc(n.type)}</span></span>
            <span><button class="btn small" data-edit="${esc(n.id)}">編集</button>
            <button class="btn small danger" data-del="${esc(n.id)}">削除</button></span></div>
          <div class="body">${esc(n.content)}</div>
        </div>`).join('') : '<div class="empty">メモはまだありません</div>'}
    </div>`;

  const detailsEl = document.getElementById('player-details');
  detailsEl.addEventListener('toggle', () => { state.playerDetailsOpen = detailsEl.open; });
  const form = document.getElementById('note-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]'); btn.disabled = true;
    try {
      await saveNote({ ...formToObject(form), player_id: id, ...(editing ? { id: editing.id } : {}) });
      state.editingNoteId = null;
      showToast('メモを保存しました');
      renderPlayerDetail(id);
    } catch { btn.disabled = false; }
  });
  document.getElementById('cancel-edit')?.addEventListener('click', () => { state.editingNoteId = null; renderPlayerDetail(id); });
  $app.querySelectorAll('[data-type]').forEach((b) => b.tagName === 'BUTTON' && b.addEventListener('click', () => {
    state.noteTypeFilter = b.dataset.type; renderPlayerDetail(id);
  }));
  $app.querySelectorAll('[data-told]').forEach((b) => b.addEventListener('click', async () => {
    const note = state.notes.find((n) => n.id === b.dataset.told);
    if (!note) return;
    b.disabled = true;
    try {
      await saveNote(markToTellAsTold(note));
      showToast('「伝えたこと」に移しました');
      renderPlayerDetail(id);
    } catch { b.disabled = false; }
  }));
  $app.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
    state.editingNoteId = b.dataset.edit; renderPlayerDetail(id); document.getElementById('note-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));
  $app.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('このメモを削除しますか？')) return;
    await deleteNote(b.dataset.del).catch(() => {});
    renderPlayerDetail(id);
  }));
}

function renderPlayerForm(id) {
  const p = id ? state.players.find((x) => x.id === id) : {};
  if (!p) { $app.innerHTML = '<div class="empty">選手が見つかりません</div>'; return; }
  const back = id ? `#/player/${esc(id)}` : '#/';

  $app.innerHTML = `
    <a href="${back}" class="meta">← 戻る</a>
    <h1>${id ? '選手情報を編集' : '選手を登録'}</h1>
    <form id="player-form" class="card stack">
      <div><label for="p-name">名前 *</label><input id="p-name" name="name" required value="${esc(p.name)}"></div>
      <div class="grid2">
        <div><label for="p-grade">学年</label><select id="p-grade" name="grade">${options(GRADES, p.grade, '—')}</select></div>
        <div><label for="p-number">背番号</label><input id="p-number" name="number" inputmode="numeric" value="${esc(p.number)}"></div>
      </div>
      <div><label for="p-pos">ポジション</label><select id="p-pos" name="position">${options(POSITIONS, p.position, '—')}</select></div>
      <div class="grid2">
        <div><label for="p-throws">投</label><select id="p-throws" name="throws">${options(HANDS.slice(0, 2), p.throws, '—')}</select></div>
        <div><label for="p-bats">打</label><select id="p-bats" name="bats">${options(HANDS, p.bats, '—')}</select></div>
      </div>
      <div class="grid2">
        <div><label for="p-height">身長 (cm)</label><input id="p-height" name="height" inputmode="decimal" value="${esc(p.height)}"></div>
        <div><label for="p-weight">体重 (kg)</label><input id="p-weight" name="weight" inputmode="decimal" value="${esc(p.weight)}"></div>
      </div>
      <div><label for="p-profile">特徴・目標・メモ</label><textarea id="p-profile" name="profile">${esc(p.profile)}</textarea></div>
      <button class="btn primary block" type="submit">保存</button>
      ${id ? '<button class="btn danger block" type="button" id="del-player">この選手を削除</button>' : ''}
    </form>`;

  const form = document.getElementById('player-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]'); btn.disabled = true;
    try {
      const rec = await savePlayer({ ...formToObject(form), ...(id ? { id } : {}) });
      showToast('保存しました');
      location.hash = `#/player/${rec.id}`;
    } catch { btn.disabled = false; }
  });
  document.getElementById('del-player')?.addEventListener('click', async () => {
    if (!confirm(`${p.name} とそのメモをすべて削除しますか？`)) return;
    await deletePlayer(id).then(() => { location.hash = '#/'; }).catch(() => {});
  });
}

function renderSettings() {
  const c = loadConfig();
  $app.innerHTML = `
    <a href="#/" class="meta">← 一覧</a>
    <h1>設定</h1>
    <form id="settings-form" class="card stack">
      <div><label for="s-url">Apps Script ウェブアプリ URL（…/exec）</label><input id="s-url" name="apiUrl" type="url" value="${esc(c.apiUrl)}" placeholder="https://script.google.com/macros/s/…/exec"></div>
      <div><label for="s-token">API トークン</label><input id="s-token" name="token" type="password" autocomplete="off" value="${esc(c.token)}"></div>
      <div class="meta">URL とトークンはこの端末のブラウザにだけ保存されます。空にするとデモモードになります。</div>
      <button class="btn primary block" type="submit">保存して接続テスト</button>
    </form>`;
  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { apiUrl, token } = formToObject(e.target);
    saveConfig({ apiUrl: apiUrl.trim(), token: token.trim() });
    await refreshFromApi();
    location.hash = '#/';
  });
}

// ======================================================================
// Router
// ======================================================================
let lastPlayerRoute = null;
function render() {
  const [, route, id] = location.hash.replace(/^#/, '').split('/');
  if (route !== 'player' || id !== lastPlayerRoute) { state.editingNoteId = null; state.noteTypeFilter = 'all'; state.playerDetailsOpen = false; }
  lastPlayerRoute = route === 'player' ? id : null;
  switch (route) {
    case 'player': return renderPlayerDetail(id);
    case 'player-new': return renderPlayerForm(null);
    case 'player-edit': return renderPlayerForm(id);
    case 'settings': return renderSettings();
    default: return renderPlayerList();
  }
}

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

applyData(readJson(CACHE_KEY, { players: [], notes: [] }));
render();
refreshFromApi();
