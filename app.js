/* 渋谷クロ 開発状況ページ
 * ブラウザから GitHub の公開API（認証なし）を読むだけ。書き込み・ログイン・Secret は使わない。
 * 表示するリポジトリは ?repo=owner/name で変えられる。 */
'use strict';

const DEFAULT_REPO = 'KurokirishimaDaigoro/shibuyaSuiri';
const GAME_URL = 'https://kurokirishimadaigoro.github.io/shibuyaSuiri/';
const CODEX_BOT = 'chatgpt-codex-connector[bot]';
const REQUIRED_CHECK = 'build-and-test';
const LABEL_SMALL = '区分:小さな改善';
const LABEL_GAME = '区分:ゲーム性';
const LABEL_HUMAN = '人の判断が必要';
const LABEL_CONTROL = 'ai-control';
const CACHE_SEC = 120;
const STOP_URL_OF = (repo) => 'https://github.com/' + repo + '/actions/workflows/ai-stop.yml';

const params = new URLSearchParams(location.search);
const REPO = /^[\w.-]+\/[\w.-]+$/.test(params.get('repo') || '') ? params.get('repo') : DEFAULT_REPO;

let rateLeft = null;
let rateReset = null;
let forceFresh = false;
let usedStale = false;

/* ---------- 通信 ---------- */
class RateLimited extends Error {}

async function api(path) {
  const key = 'gh:' + REPO + ':' + path;
  let hit = null;
  try { hit = JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { /* 壊れたキャッシュは無視 */ }
  if (hit && !forceFresh && Date.now() - hit.t < CACHE_SEC * 1000) return hit.v;
  const res = await fetch('https://api.github.com/' + path, { headers: { Accept: 'application/vnd.github+json' } });
  const left = res.headers.get('x-ratelimit-remaining');
  if (left !== null) { rateLeft = +left; rateReset = +res.headers.get('x-ratelimit-reset'); }
  if ((res.status === 403 || res.status === 429) && rateLeft === 0) {
    /* 上限に達したら、前に読んだ結果があればそれを出す */
    if (hit) { usedStale = true; return hit.v; }
    throw new RateLimited();
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('GitHub ' + res.status + ' ' + path);
  const v = await res.json();
  try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), v })); } catch (_) { /* 容量不足は無視 */ }
  return v;
}

async function raw(branch, file) {
  const res = await fetch('https://raw.githubusercontent.com/' + REPO + '/' + encodeURIComponent(branch) + '/' + file, { cache: 'no-cache' });
  return res.ok ? res.text() : null;
}

/* ---------- 表示の部品（文字はすべて textContent で入れる） ---------- */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'href') { if (safeUrl(v)) { el.href = v; el.target = '_blank'; el.rel = 'noopener'; } }
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
function safeUrl(u) {
  try {
    const x = new URL(u, location.href);
    return x.protocol === 'https:' && /(^|\.)github\.com$|(^|\.)github\.io$/.test(x.hostname);
  } catch (_) { return false; }
}
function fill(id, ...kids) {
  const body = document.querySelector('#' + id + ' .body');
  body.replaceChildren(...kids.flat().filter(Boolean));
}
const st = (cls, text) => h('span', { class: 'st st-' + cls }, text);
const tag = (text, cls) => h('span', { class: 'tag' + (cls ? ' ' + cls : '') }, text);

const fmtTime = (iso) => new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'たった今';
  if (s < 3600) return Math.floor(s / 60) + '分前';
  if (s < 86400) return Math.floor(s / 3600) + '時間前';
  return Math.floor(s / 86400) + '日前';
}

/* ---------- PRの状態 ---------- */
function codexState(comments) {
  /* Codex のまとめコメントに入る機械向けの状態（<!-- codex-review-state:v1 {...} -->）の最新を読む */
  let best = null;
  for (const c of comments || []) {
    if (c.user?.login !== CODEX_BOT) continue;
    const m = /<!--\s*codex-review-state:v1\s*(\{[\s\S]*?\})\s*-->/.exec(c.body || '');
    if (!m) continue;
    try { const j = JSON.parse(m[1]); if (j.code_review) best = { ...j.code_review, at: c.updated_at }; } catch (_) { /* 読めない形式は無視 */ }
  }
  return best;
}

async function prDetail(pr) {
  const [checks, comments] = await Promise.all([
    api('repos/' + REPO + '/commits/' + pr.head.sha + '/check-runs?per_page=50'),
    api('repos/' + REPO + '/issues/' + pr.number + '/comments?per_page=100'),
  ]);
  const runs = checks?.check_runs || [];
  const req = runs.find((r) => r.name === REQUIRED_CHECK);
  const ci = !req ? 'none' : req.status !== 'completed' ? 'running' : req.conclusion === 'success' ? 'pass' : 'fail';
  let codex = codexState(comments);
  let codexView;
  if (!codex) {
    const reacted = (pr.reactions?.['+1'] || 0) > 0;
    codexView = reacted ? 'ok' : 'none';
  } else if (codex.status && codex.status !== 'completed') codexView = 'running';
  else if (codex.commit_sha && codex.commit_sha !== pr.head.sha) codexView = codex.has_unresolved_findings ? 'findings-old' : 'stale';
  else codexView = codex.has_unresolved_findings ? 'findings' : 'ok';
  return { ci, codex: codexView };
}

function judge(pr, d) {
  const labels = pr.labels.map((l) => l.name);
  const isGame = labels.includes(LABEL_GAME);
  const isSmall = labels.includes(LABEL_SMALL) && !isGame;
  const isRecords = pr.head.ref === 'ai/records';
  if (pr.draft) return { cls: 'off', text: '下書き', you: false, why: 'まだ作業の途中です。' };
  if (labels.includes(LABEL_HUMAN)) return { cls: 'you', text: 'あなたの判断が必要', you: true, why: 'AIだけでは決められない点があります。PRのコメントを読んでください。' };
  if (d.ci === 'fail') return { cls: 'bad', text: 'テスト失敗', you: false, why: isSmall ? 'AIが直すのを待っています。' : '修正が必要です。' };
  if (d.ci === 'running' || d.ci === 'none') return { cls: 'wait', text: 'テスト中', you: false, why: '自動テストの結果待ちです。' };
  if (d.codex === 'findings' || d.codex === 'findings-old') return { cls: 'wait', text: 'Codexの指摘に対応中', you: false, why: d.codex === 'findings-old' ? '修正済みのコミットは、まだ再レビューされていません。' : '指摘が解決していません。' };
  if (isRecords) return { cls: 'you', text: '記録の確認', you: true, why: 'タスクの状態と作業記録のまとめです。好きなときにマージしてください。' };
  if (isSmall) {
    if (d.codex === 'none' || d.codex === 'running') return { cls: 'wait', text: 'レビュー待ち', you: false, why: 'Codexのレビューを待っています。' };
    return { cls: 'ok', text: '自動マージ待ち', you: false, why: '条件がそろっています。自動で main に入ります。' };
  }
  if (isGame) return { cls: 'you', text: 'あなたの許可待ち', you: true, why: 'ゲーム性を変える変更です。よければ GitHub でマージしてください。' };
  return { cls: 'you', text: 'マージ待ち（手動）', you: true, why: '区分のラベルがないので自動ではマージされません。内容を見てマージしてください。' };
}

const ciText = { pass: ['ok', 'テスト合格'], fail: ['bad', 'テスト失敗'], running: ['wait', 'テスト中'], none: ['off', 'テスト未実行'] };
const codexText = { ok: ['ok', 'Codex 指摘なし'], findings: ['bad', 'Codex 指摘あり'], 'findings-old': ['wait', 'Codex 再レビュー待ち'], stale: ['wait', 'Codex 再レビュー待ち'], running: ['wait', 'Codex レビュー中'], none: ['off', 'Codex 未レビュー'] };

function prItem(pr, d, j) {
  const labels = pr.labels.map((l) => l.name);
  const kind = labels.includes(LABEL_GAME) ? tag('ゲーム性', 'game') : labels.includes(LABEL_SMALL) ? tag('小さな改善', 'small') : null;
  return h('div', { class: 'item' },
    h('div', { class: 'title' }, st(j.cls, j.text), h('a', { href: pr.html_url }, h('span', { class: 'num' }, '#' + pr.number), pr.title)),
    h('div', { class: 'meta' },
      kind,
      tag(ciText[d.ci][1], ''),
      tag(codexText[d.codex][1], ''),
      tag(pr.user.login.replace('[bot]', ''), ''),
      h('span', { class: 'muted' }, '更新 ' + ago(pr.updated_at))),
    h('div', { class: 'why' }, j.why));
}

/* ---------- 管理用Issue ---------- */
function controlState(issue) {
  /* 管理用Issueの本文に、ワークフローが <!-- ai-state:v1 {...} --> の形で状態を書く（A-3） */
  const m = /<!--\s*ai-state:v1\s*(\{[\s\S]*?\})\s*-->/.exec(issue?.body || '');
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch (_) { return null; }
}

function meter(label, used, max) {
  const pct = max ? Math.min(100, (used / max) * 100) : 0;
  return [h('dt', {}, label), h('dd', {}, (used ?? 0) + ' / ' + (max ?? '—') + ' 回',
    h('div', { class: 'bar' }, h('i', { class: pct >= 90 ? 'hot' : '', style: 'width:' + pct + '%' })))];
}

function events(list) {
  if (!Array.isArray(list) || !list.length) return null;
  return h('details', {}, h('summary', {}, '最近の操作', h('span', { class: 'count' }, list.length + '件')),
    list.slice(0, 10).map((e) => h('div', { class: 'task' }, h('span', { class: 'id' }, fmtTime(e.at)), ' ', String(e.what || ''),
      e.by && e.by !== 'system' ? h('span', { class: 'muted' }, '（' + e.by + '）') : null)));
}

function renderControl(issue) {
  if (!issue) {
    return fill('auto', h('p', {}, st('off', '準備中'), '管理用Issueはまだありません。'),
      h('p', { class: 'muted' }, '自動開発の司令塔（TASKS.md の A-3）ができると、ここに稼働状況・今日の実行回数・停止の理由が出ます。今は自動開発は動いていません。'));
  }
  const s = controlState(issue);
  document.getElementById('ctrlNote').hidden = true;
  const link = h('p', { class: 'links' },
    h('a', { href: issue.html_url + '#new_comment_field' }, '管理用Issueでコメントする'),
    h('a', { href: STOP_URL }, '🛑 緊急停止'));
  if (!s) return fill('auto', h('p', {}, st('off', '状態不明'), '管理用Issueに状態がまだ書かれていません。'), link);
  const running = !!s.running;
  const t = s.today || {};
  const L = s.limits || {};
  const kv = h('dl', { class: 'kv' },
    h('dt', {}, '状態'), h('dd', {}, running ? st('ok', '稼働中') : st('off', '停止中'), running && s.until ? fmtTime(s.until) + ' まで' : ''),
    !running && s.stopReason ? [h('dt', {}, '止まった理由'), h('dd', {}, s.stopReason)] : null,
    s.focus ? [h('dt', {}, '改善の方針'), h('dd', {}, s.focus)] : null,
    s.task ? [h('dt', {}, '今のタスク'), h('dd', {}, s.task)] : null,
    meter('Claude の修正', t.claude, L.claude),
    meter('Codex のレビュー', t.codex, L.codex),
    meter('自動マージ', t.merge, L.merge),
    s.updatedAt ? [h('dt', {}, '状態の更新'), h('dd', {}, fmtTime(s.updatedAt))] : null);
  fill('auto', kv,
    !running ? h('p', { class: 'muted' }, '使用枠が回復しても自動では再開しません。続けるときは管理用Issueに /ai start とコメントしてください。') : null,
    events(s.events),
    link);
}

/* ---------- タスク ---------- */
function parseTasks(md) {
  const rows = [];
  let head = null;
  let section = '';
  for (const line of md.split('\n')) {
    const sec = /^##\s+(.+)/.exec(line);
    if (sec) { section = sec[1].trim(); head = null; continue; }
    if (!line.startsWith('|')) { head = null; continue; }
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    if (!head) { head = cells; continue; }
    const o = { section };
    head.forEach((k, i) => { o[k] = (cells[i] || '').replace(/`/g, ''); });
    if (o.ID) rows.push(o);
  }
  return rows;
}

const GROUPS = [
  ['動いているもの', (s) => /作業中|承認待ち/.test(s), true],
  ['着手可（次にやる）', (s) => /着手可/.test(s), true],
  ['提案（あなたの承認待ち）', (s) => /提案/.test(s), true],
  ['保留', (s) => /保留/.test(s), false],
  ['完了・中止', (s) => /完了|中止/.test(s), false],
];

function renderTasks(md, branch) {
  if (!md) return fill('tasks', h('p', { class: 'muted' }, 'TASKS.md が見つかりません。'));
  const rows = parseTasks(md);
  const used = new Set();
  const parts = [];
  for (const [name, test, open] of GROUPS) {
    const list = rows.filter((r) => !used.has(r) && test(r['状態'] || ''));
    list.forEach((r) => used.add(r));
    if (!list.length) continue;
    const d = h('details', open ? { open: '' } : {}, h('summary', {}, name, h('span', { class: 'count' }, list.length + '件')));
    for (const r of list) {
      const pr = /#(\d+)/.exec(r['状態'] || '');
      d.append(h('div', { class: 'task' },
        h('div', {}, h('span', { class: 'id' }, r.ID), tag(r['優先'] || '—', (r['優先'] || '').toLowerCase()), ' ', r['内容']),
        h('div', { class: 'meta' }, tag(r['分類'] || '—'), tag('担当 ' + (r['担当'] || '—')), tag(r['状態'] || '—'),
          pr ? h('a', { href: 'https://github.com/' + REPO + '/pull/' + pr[1] }, 'PR #' + pr[1]) : null,
          r['依存'] && r['依存'] !== '—' ? h('span', { class: 'muted' }, '依存 ' + r['依存']) : null)));
    }
    parts.push(d);
  }
  fill('tasks', branch !== 'main' ? h('p', { class: 'muted' }, 'ブランチ「' + branch + '」の内容です（main にはまだありません）。') : null, parts);
}

/* ---------- 全体 ---------- */
const RUN_NAMES = { 'CI': '自動テスト', 'Deploy to GitHub Pages': '公開版の更新' };
const runIcon = (r) => r.status !== 'completed' ? '⏳' : r.conclusion === 'success' ? '✅' : r.conclusion === 'cancelled' ? '⏹' : r.conclusion === 'skipped' ? '⏭' : '❌';

async function load() {
  const btn = document.getElementById('refresh');
  btn.disabled = true;
  document.getElementById('notice').hidden = true;
  usedStale = false;
  try {
    const [open, closed, runs, ctrl] = await Promise.all([
      api('repos/' + REPO + '/pulls?state=open&per_page=30'),
      api('repos/' + REPO + '/pulls?state=closed&sort=updated&direction=desc&per_page=20'),
      api('repos/' + REPO + '/actions/runs?per_page=10'),
      api('repos/' + REPO + '/issues?labels=' + encodeURIComponent(LABEL_CONTROL) + '&state=open&per_page=1'),
    ]);

    /* 作業中のPR */
    const openList = (open || []).slice(0, 12);
    const details = await Promise.all(openList.map(async (pr) => {
      const issue = await api('repos/' + REPO + '/issues/' + pr.number);
      pr.reactions = issue?.reactions;
      const d = await prDetail(pr);
      return { pr, d, j: judge(pr, d) };
    }));
    const you = details.filter((x) => x.j.you);
    fill('todo', you.length ? you.map((x) => prItem(x.pr, x.d, x.j)) : h('p', { class: 'muted' }, '今はありません。'));
    fill('prs', details.length ? details.map((x) => prItem(x.pr, x.d, x.j)) : h('p', { class: 'muted' }, '作業中のPRはありません。'));

    /* 最近マージされた変更 */
    const merged = (closed || []).filter((p) => p.merged_at).slice(0, 10);
    fill('merged', merged.length ? merged.map((p) => h('div', { class: 'item' },
      h('div', { class: 'title' }, h('a', { href: p.html_url }, h('span', { class: 'num' }, '#' + p.number), p.title)),
      h('div', { class: 'meta' },
        p.labels.some((l) => l.name === LABEL_GAME) ? tag('ゲーム性', 'game') : p.labels.some((l) => l.name === LABEL_SMALL) ? tag('小さな改善', 'small') : null,
        tag(/\[bot\]$/.test(p.merged_by?.login || '') || p.labels.some((l) => l.name === 'automerged') ? '自動マージ' : '手動マージ'),
        h('span', { class: 'muted' }, fmtTime(p.merged_at) + '（' + ago(p.merged_at) + '）')))) : h('p', { class: 'muted' }, 'PRでマージされた変更はまだありません。'));

    /* 自動処理 */
    const rl = runs?.workflow_runs || [];
    const pages = rl.find((r) => r.name === 'Deploy to GitHub Pages');
    fill('runs',
      pages ? h('p', {}, '公開版：', pages.conclusion === 'success' ? st('ok', '最新に更新済み') : pages.status !== 'completed' ? st('wait', '更新中') : st('bad', '更新に失敗'),
        h('span', { class: 'muted' }, fmtTime(pages.updated_at)), ' ', h('a', { href: GAME_URL }, 'ゲームを開く')) : null,
      rl.length ? h('div', {}, rl.map((r) => h('div', { class: 'run' },
        h('span', { class: 'ico' }, runIcon(r)),
        h('span', { class: 'name' }, h('a', { href: r.html_url }, RUN_NAMES[r.name] || r.name), h('span', { class: 'muted' }, '　' + (r.head_branch || ''))),
        h('span', { class: 'when' }, ago(r.created_at))))) : h('p', { class: 'muted' }, '実行の記録はありません。'));

    /* 管理用Issue */
    renderControl((ctrl || [])[0]);

    /* タスク：記録用ブランチ → main → 作業中のPRのブランチ の順に探す */
    const branches = ['ai/records', 'main', ...openList.map((p) => p.head.ref)];
    let md = null;
    let from = 'main';
    for (const b of [...new Set(branches)]) { md = await raw(b, 'TASKS.md'); if (md) { from = b; break; } }
    renderTasks(md, from);

    document.getElementById('updated').textContent = '更新：' + new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })
      + (rateLeft != null ? '　／　あと ' + rateLeft + ' 回読み込めます（1時間ごとに回復）' : '');
    if (usedStale) {
      const n = document.getElementById('notice');
      n.hidden = false;
      n.textContent = '読み込み回数の上限に達したため、一部は前に読んだ内容を表示しています。' + (rateReset ? new Date(rateReset * 1000).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' }) + ' ごろに回復します。' : '');
    }
  } catch (e) {
    const n = document.getElementById('notice');
    n.hidden = false;
    n.textContent = e instanceof RateLimited
      ? 'GitHub の読み込み回数の上限（1時間60回）に達しました。' + (rateReset ? new Date(rateReset * 1000).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' }) + ' ごろに回復します。' : 'しばらく待ってください。')
      : '読み込みに失敗しました：' + e.message;
    document.getElementById('updated').textContent = '更新できませんでした';
  } finally {
    btn.disabled = false;
    forceFresh = false;
  }
}

const STOP_URL = STOP_URL_OF(REPO);
document.getElementById('stopLink').href = STOP_URL;
document.getElementById('repoLine').append(
  h('a', { href: 'https://github.com/' + REPO }, REPO),
  h('a', { href: GAME_URL }, 'ゲームを遊ぶ'));
document.getElementById('refresh').addEventListener('click', () => { forceFresh = true; load(); });
load();
