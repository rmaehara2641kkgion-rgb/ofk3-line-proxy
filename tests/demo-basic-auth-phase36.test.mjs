import { createRequire } from 'module';
import { readFileSync } from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

const USER = 'demo-test-user';
const PASS = 'demo-test-pass-not-real';
const AUTH = 'Basic ' + Buffer.from(USER + ':' + PASS).toString('base64');

process.env.DEMO_BASIC_AUTH_USER = USER;
process.env.DEMO_BASIC_AUTH_PASSWORD = PASS;

const require = createRequire(import.meta.url);
const app = require('../demo-app/server.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function assert(condition, message) {
  if (!condition) throw new Error('FAIL: ' + message);
}

function listen(serverApp) {
  return new Promise(function (resolve) {
    var server = serverApp.listen(0, '127.0.0.1', function () { resolve(server); });
  });
}

function request(port, method, rawPath, headers) {
  return new Promise(function (resolve, reject) {
    var req = http.request({
      host: '127.0.0.1',
      port: port,
      method: method,
      path: rawPath,
      headers: headers || {},
    }, function (res) {
      var chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        resolve({
          status: res.statusCode,
          body: Buffer.concat(chunks).toString('utf8'),
          www: res.headers['www-authenticate'] || '',
          cache: res.headers['cache-control'] || '',
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function basic(user, pass) {
  return { Authorization: 'Basic ' + Buffer.from(user + ':' + pass).toString('base64') };
}

var cdnHosts = {
  'cdn.tailwindcss.com': true,
  'cdnjs.cloudflare.com': true,
  'cdn.jsdelivr.net': true,
  'unpkg.com': true,
  'fonts.googleapis.com': true,
  'fonts.gstatic.com': true,
};

var server = await listen(app);
var port = server.address().port;

try {
  var open = await request(port, 'GET', '/rolling60h-core.js');
  assert(open.status === 401 && open.body === 'Authentication required', '認証なしは 401');
  assert(open.www.indexOf('Basic') === 0, 'Basic 認証を要求する');
  assert(open.body.indexOf('function') < 0, '認証なしでスクリプトを返さない');

  var secret = await request(port, 'GET', '/render.yaml');
  assert(secret.status === 401 && secret.body === 'Authentication required', '認証なしでは設定ファイルに届かない');

  var wrong = await request(port, 'GET', '/', basic(USER, 'wrong-pass'));
  assert(wrong.status === 401, '誤ったパスワードは 401');

  var other = await request(port, 'GET', '/', basic('other-user', PASS));
  assert(other.status === 401, '誤ったユーザーは 401');

  var page = await request(port, 'GET', '/', basic(USER, PASS));
  assert(page.status === 200 && page.body.indexOf('デモ版') >= 0, '正しい認証でデモ画面');
  assert(page.cache === 'no-store', 'デモ画面は no-store');
  assert(page.body.indexOf(PASS) < 0 && page.body.indexOf(USER) < 0, '画面に認証情報を埋め込まない');

  var hidden = await request(port, 'GET', '/gas/addr-master.gs', basic(USER, PASS));
  assert(hidden.status === 404 && hidden.body === 'Not found', '認証後も GAS ソースは 404');
  var yaml = await request(port, 'GET', '/render.yaml', basic(USER, PASS));
  assert(yaml.status === 404 && yaml.body === 'Not found', '認証後も render.yaml は 404');

  delete process.env.DEMO_BASIC_AUTH_USER;
  var missingUser = await request(port, 'GET', '/', basic(USER, PASS));
  assert(missingUser.status === 503 && missingUser.body === 'Demo authentication is not configured', 'ユーザー未設定では公開しない');
  process.env.DEMO_BASIC_AUTH_USER = USER;
  process.env.DEMO_BASIC_AUTH_PASSWORD = '';
  var blankPass = await request(port, 'GET', '/demo-data.js', basic(USER, PASS));
  assert(blankPass.status === 503, '空のパスワードでは認証を無効にしない');
  process.env.DEMO_BASIC_AUTH_PASSWORD = PASS;

  var html = readFileSync(path.join(root, 'demo-app/index.html'), 'utf8');
  var urls = [];
  var assetRe = /<(?:script|link)\b[^>]*(?:src|href)="(https:[^"]+)"/g;
  var assetMatch;
  while ((assetMatch = assetRe.exec(html))) urls.push(assetMatch[1]);
  assert(urls.length > 0, '初期読込の外部URLがある');
  urls.forEach(function (url) {
    var parsed = new URL(url);
    assert(cdnHosts[parsed.host] === true, '想定外の初期CDN ' + parsed.host);
    assert(!parsed.username && !parsed.password, 'CDN URL にユーザー情報がない');
    assert(url.indexOf(USER) < 0 && url.indexOf(PASS) < 0, 'CDN URL に認証情報がない');
  });
  assert(html.indexOf('window.fetch = function') >= 0, 'デモは許可外の fetch を止める');
  var serverSource = readFileSync(path.join(root, 'demo-app/server.js'), 'utf8');
  assert(serverSource.indexOf(PASS) < 0, 'サーバーにテスト用パスワードを埋め込まない');
} finally {
  await new Promise(function (resolve) { server.close(resolve); });
}

console.log('demo-basic-auth phase36: ok');
