// 個人エリア経験詳細の A4 印刷・PDF出力: 静的ガード（実描画の確認は Chrome/Edge の印刷プレビューで行う）
import fs from 'fs';
function assert(c, m) { if (!c) throw new Error(m); }
const src = fs.readFileSync(new URL('../assign-support.js', import.meta.url), 'utf8');
const idx = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

assert(src.includes('id="as-exp-detail-print"') && src.includes('印刷・PDF出力'), 'print button exists');
assert(src.indexOf('as-exp-detail-print') < src.indexOf('as-exp-detail-close'), 'print button sits before close button');
assert(src.includes('size:A4 portrait') && src.includes('margin:10mm'), 'A4 portrait + 10mm margin');
assert(src.includes('break-inside:avoid'), 'rows are not split across pages');
assert(src.includes('OFK3 エリア経験実績表') && src.includes('OFK3 配送管理システム / 社内管理用'), 'title and footer text');
assert(src.includes("'afterprint'"), 'cleanup on afterprint (also fires on cancel)');
assert(src.includes("matchMedia('print')") && src.includes('isPrintMediaActive()'), 'fallback cleanup never deletes while print media is active (preview open)');
assert(src.includes('function onPrintCleanupSignal') && !/addEventListener\('afterprint', function/.test(src), 'cleanup handlers use fixed references (no duplicate listeners)');
assert(src.includes('min-height:0!important'), 'body min-height reset to avoid blank trailing page');
// XSS: print sheet is built with textContent, never innerHTML
const m = src.match(/function buildPrintSheet[\s\S]*?\n  function isPrintMediaActive/);
assert(m && !/innerHTML/.test(m[0]), 'buildPrintSheet must not use innerHTML');
// @page は印刷時のみ挿入する動的 style に限定（既存画面の印刷に影響させない）
assert(!/@page/.test(idx.replace(/<script[\s\S]*?<\/script>/g, (s) => (s.includes('assign-support') ? '' : s)).split('A4 landscape')[0].split('@media print')[0]), 'no global @page added to index.html head css');
assert(/assign-support\.js\?v=20261209-print1/.test(idx), 'cache-busting version bumped');
console.log('area-experience-print tests passed');
