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
    res.setHeader('Cache-Control', 'no-cache');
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
