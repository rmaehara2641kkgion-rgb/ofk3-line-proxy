var crypto = require('crypto');
var express = require('express');
var path = require('path');
var fs = require('fs');
var Policy = require('../static-public-policy.js');

var app = express();
var PORT = process.env.PORT || 3000;
var rootDir = path.join(__dirname, '..');

// デモが読むファイルだけ。本番の SEC-04 と同じ許可リスト方式（パス検査・実体一致・シンボリックリンク拒否）。
var demoFiles = [
  'demo-data.js',
  'demo-fixes.js',
  'demo-map.js',
  'demo-optimize.js',
  'demo-rolling.js',
  'demo-tenko-mentor.png',
  'demo-tenko-qr.png'
];

var sharedFiles = [
  'area-experience-core.js',
  'assign-support-core.js',
  'assign-support.js',
  'cortex-route-sequence.js',
  'duty-hours-format.js',
  'duty-risk-dashboard.js',
  'ofk3-delivery-map.js',
  'rolling60h-core.js',
  'rolling60h-ui.js',
  'OFK3 メタリック.png',
  'b10eaee0-7936-4dd7-a922-6bdf3914c296.png',
  'logo-cityact.png',
  'logo-flex.png',
  'logo-gds.png',
  'ofk3-splash.mp4'
];

function basicAuthConfigured() {
  var user = process.env.DEMO_BASIC_AUTH_USER;
  var pass = process.env.DEMO_BASIC_AUTH_PASSWORD;
  if (typeof user !== 'string' || typeof pass !== 'string') return null;
  if (user.length === 0 || pass.length === 0) return null;
  return { user: user, pass: pass };
}

function sameSecret(actual, expected) {
  var left = crypto.createHash('sha256').update(String(actual), 'utf8').digest();
  var right = crypto.createHash('sha256').update(String(expected), 'utf8').digest();
  return crypto.timingSafeEqual(left, right);
}

// 静的配信より前。未設定のときは公開せず、認証後も許可リスト外は後段が拒否する。
function requireDemoBasicAuth(req, res, next) {
  var creds = basicAuthConfigured();
  res.setHeader('Cache-Control', 'no-store');
  if (!creds) {
    res.status(503).type('txt').send('Demo authentication is not configured');
    return;
  }
  var header = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  var matched = /^Basic ([A-Za-z0-9+/=]+)$/.exec(header);
  var user = '';
  var pass = '';
  if (matched) {
    var decoded = Buffer.from(matched[1], 'base64').toString('utf8');
    var splitAt = decoded.indexOf(':');
    if (splitAt >= 0) {
      user = decoded.slice(0, splitAt);
      pass = decoded.slice(splitAt + 1);
    }
  }
  var userOk = sameSecret(user, creds.user);
  var passOk = sameSecret(pass, creds.pass);
  if (!matched || !userOk || !passOk) {
    res.setHeader('WWW-Authenticate', 'Basic realm="OFK3 demo", charset="UTF-8"');
    res.status(401).type('txt').send('Authentication required');
    return;
  }
  next();
}

app.use(requireDemoBasicAuth);
app.use(Policy.createStaticPublicPolicy({ root: __dirname, files: demoFiles }));
app.use(Policy.createStaticPublicPolicy({ root: rootDir, files: sharedFiles }));

function sendDemoIndex(req, res) {
  var indexPath = path.join(__dirname, 'index.html');
  fs.readFile(indexPath, 'utf8', function(err, html) {
    if (err) {
      res.status(500).type('txt').send('Failed to load demo');
      return;
    }
    var fixTag = '<script src="/demo-fixes.js?v=20260808-3"></script>';
    var bodyCloseIndex = html.lastIndexOf('</body>');
    if (bodyCloseIndex >= 0) {
      html = html.slice(0, bodyCloseIndex) + fixTag + '\n' + html.slice(bodyCloseIndex);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(html);
  });
}

app.get('/', sendDemoIndex);
app.get('/index.html', sendDemoIndex);

app.use(function(req, res) {
  res.status(404).type('txt').send('Not found');
});

if (require.main === module) {
  app.listen(PORT, function() {
    console.log('OFK3 delivery demo listening on port ' + PORT);
  });
}

module.exports = app;
