import { createRequire } from 'module';
import http from 'http';

process.env.DEMO_BASIC_AUTH_USER = 'demo-test-user';
process.env.DEMO_BASIC_AUTH_PASSWORD = 'demo-test-pass-not-real';

const require = createRequire(import.meta.url);
const app = require('../demo-app/server.js');
const AUTH = 'Basic ' + Buffer.from('demo-test-user:demo-test-pass-not-real').toString('base64');

function assert(condition, message) {
  if (!condition) throw new Error('FAIL: ' + message);
}

function listen(serverApp) {
  return new Promise(function (resolve) {
    var server = serverApp.listen(0, '127.0.0.1', function () { resolve(server); });
  });
}

function request(port, method, rawPath) {
  return new Promise(function (resolve, reject) {
    var req = http.request({
      host: '127.0.0.1',
      port: port,
      method: method,
      path: rawPath,
      headers: { Authorization: AUTH },
    }, function (res) {
      var chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        resolve({ status: res.statusCode, body: Buffer.concat(chunks) });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

var denied = [
  '/gas/addr-master.gs',
  '/gas-proxy-code-token.gs',
  '/render.yaml',
  '/render-webhook-server.js',
  '/tests/fixtures/gds-fleet-audit/GDS_Weekly_Report-2026-09-13.csv',
  '/.env',
  '/.git/HEAD',
  '/.git/config',
  '/demo-app/server.js',
  '/server.js',
  '/package.json',
  '/static-public-policy.js',
  '/index.html/../render.yaml',
  '/..%2frender.yaml',
  '/%2e%2e/render.yaml',
  '/%252e%252e/render.yaml',
  '/rolling60h-core.js/..%2frender.yaml',
  '/gas%2faddr-master.gs/../../render.yaml',
];

var allowed = [
  ['/rolling60h-core.js', 'javascript'],
  ['/rolling60h-core.js?v=20260904-1', 'javascript'],
  ['/area-experience-core.js', 'javascript'],
  ['/assign-support.js', 'javascript'],
  ['/ofk3-delivery-map.js', 'javascript'],
  ['/demo-rolling.js', 'javascript'],
  ['/demo-data.js', 'javascript'],
  ['/demo-fixes.js', 'javascript'],
  ['/logo-gds.png', 'image'],
];

var server = await listen(app);
var port = server.address().port;

try {
  for (var i = 0; i < denied.length; i++) {
    var blocked = await request(port, 'GET', denied[i]);
    assert(blocked.status === 404, denied[i] + ' は 404');
    assert(blocked.body.toString('utf8') === 'Not found', denied[i] + ' の本文は Not found');
  }
  var head = await request(port, 'HEAD', '/render.yaml');
  assert(head.status === 404 && head.body.length === 0, 'HEAD でも render.yaml は返さない');

  for (var a = 0; a < allowed.length; a++) {
    var ok = await request(port, 'GET', allowed[a][0]);
    assert(ok.status === 200, allowed[a][0] + ' は 200');
    assert(ok.body.length > 32, allowed[a][0] + ' に中身がある');
  }

  var page = await request(port, 'GET', '/');
  assert(page.status === 200 && page.body.toString('utf8').indexOf('デモ版') >= 0, 'トップはデモ画面');
  var index = await request(port, 'GET', '/index.html');
  assert(index.status === 200 && index.body.toString('utf8').indexOf('デモ版') >= 0, '/index.html もデモ画面');
  assert(index.body.toString('utf8').indexOf('area-experience-core.js') >= 0, 'デモ画面が経験コアを読む');
} finally {
  await new Promise(function (resolve) { server.close(resolve); });
}

console.log('demo-static phase35: ok');
