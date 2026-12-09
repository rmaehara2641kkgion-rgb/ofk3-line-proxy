/**
 * index.html の配信ヘッダと /__version（読み取り専用）のテスト。実際にサーバーを起動して確認する。
 * 認証情報はダミー値のみ使用。
 */
import { spawn } from 'child_process';
import http from 'http';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
function ok(c, m) {
  if (!c) throw new Error('FAIL: ' + m);
  passed++;
}

async function start(port, extraEnv) {
  const env = Object.assign({}, process.env, { PORT: String(port), NODE_ENV: 'development', CHANNEL_ACCESS_TOKEN: 'dummy', ADMIN_LINE_ID: 'dummy', TENKO_SYNC_TOKEN: 'dummy-sync-token', PROXY_SECRET: 'DUMMY_SECRET_VALUE_123' }, extraEnv || {});
  delete env.HTTPS_PROXY; delete env.https_proxy; delete env.HTTP_PROXY; delete env.http_proxy;
  const child = spawn(process.execPath, ['render-webhook-server.js'], { cwd: REPO, env, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/__version');
      if (r.status) return child;
    } catch (e) { /* 起動待ち */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error('server did not start');
}

const child = await start(18791, { RENDER_GIT_COMMIT: '33c1e7f34f995469aa6f56e66c32f1e585140740' });
try {
  const base = 'http://127.0.0.1:18791';
  const a = await fetch(base + '/');
  const aBody = await a.text();
  const b = await fetch(base + '/index.html');
  const bBody = await b.text();
  ok(a.status === 200 && b.status === 200, '/ と /index.html は 200');
  ok(aBody === bBody, '/ と /index.html は同一内容');
  ok(a.headers.get('cache-control') === 'no-cache', '/ は Cache-Control: no-cache');
  ok(b.headers.get('cache-control') === 'no-cache', '/index.html は Cache-Control: no-cache');
  ok(!!a.headers.get('etag'), 'ETag は維持（304による再検証が可能）');
  // 条件付きリクエスト（fetch は条件ヘッダ付きだと Cache-Control: no-cache を足して再検証を強制するため http で送る）
  const cStatus = await new Promise((resolve, reject) => {
    http.get(base + '/index.html', { headers: { 'If-None-Match': a.headers.get('etag') } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject);
  });
  ok(cStatus === 304, '同一ETagなら 304');
  ok(aBody.indexOf('/course-optimizer-core.js') >= 0 && aBody.indexOf('/course-optimizer-ui.js') >= 0, '新モジュールのscriptタグを含む');
  ok(aBody.indexOf('function generateOptimizationSuggestions') < 0, '旧関数を含まない');

  const v = await fetch(base + '/__version');
  const vText = await v.text();
  const vj = JSON.parse(vText);
  ok(v.status === 200 && v.headers.get('cache-control') === 'no-store', '/__version は 200 / no-store');
  ok(Object.keys(vj).sort().join(',') === 'commit,indexHtmlSha256', '返すのは commit と indexHtmlSha256 のみ');
  ok(vj.commit === '33c1e7f34f995469aa6f56e66c32f1e585140740', 'commit は RENDER_GIT_COMMIT');
  ok(vj.indexHtmlSha256 === crypto.createHash('sha256').update(aBody).digest('hex'), 'ハッシュは配信HTMLのSHA-256と一致');
  ok(vText.indexOf('DUMMY_SECRET_VALUE_123') < 0 && vText.indexOf('dummy-sync-token') < 0, '認証情報を含まない');
  ok(vText.indexOf(REPO) < 0 && !/\/(home|root|opt)\//.test(vText), 'ファイルパスを含まない');
  const post = await fetch(base + '/__version', { method: 'POST' });
  ok(post.status !== 200, 'POST は受け付けない');

  // 既存の公開許可リストへの影響なし
  ok((await fetch(base + '/package.json')).status === 404, '/package.json は 404 のまま');
  ok((await fetch(base + '/render-webhook-server.js')).status === 404, 'サーバーソースは 404 のまま');
  ok((await fetch(base + '/course-optimizer-core.js')).status === 200, '許可済みJSは 200 のまま');
} finally {
  child.kill();
}

// 不正な形式の commit は返さない（null）
const child2 = await start(18792, { RENDER_GIT_COMMIT: '../../etc/passwd' });
try {
  const vj = await (await fetch('http://127.0.0.1:18792/__version')).json();
  ok(vj.commit === null, '不正な commit 値は null');
} finally {
  child2.kill();
}
const child3 = await start(18793, { RENDER_GIT_COMMIT: '' });
try {
  const vj = await (await fetch('http://127.0.0.1:18793/__version')).json();
  ok(vj.commit === null && /^[0-9a-f]{64}$/.test(vj.indexHtmlSha256), 'commit 未設定は null、ハッシュは返る');
} finally {
  child3.kill();
}

console.log('index-delivery.test.mjs: all tests passed (' + passed + ' assertions)');
