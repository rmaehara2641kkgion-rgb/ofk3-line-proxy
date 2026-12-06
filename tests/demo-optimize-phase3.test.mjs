import { createRequire } from 'module';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const require = createRequire(import.meta.url);
const Core = require('../assign-support-core.js');
const DemoOptimize = require('../demo-app/demo-optimize.js');

function assert(condition, message) {
  if (!condition) throw new Error('FAIL: ' + message);
}

var model = DemoOptimize.buildDemoOptimizeModel(Core);
assert(model.experience.ok, '架空の経験DBが組める');
assert(model.experience.stats.drivers === 5, 'ドライバーは5名');
assert(model.experience.stats.areas === 5, 'エリアは5つ');

var akasaka = model.experience.byTransportId['DEMO-EXP-05'];
var summary = Core.formatAreaSummary(akasaka, 3);
assert(summary === '愛宕 15日 / 今宿 6日 / 姪浜 3日', 'ドライバー別・エリア別の累計は ' + summary);
assert(akasaka.areas['愛宕'].stops === 15 * 16, 'エリアごとの累計停留所数を持つ');

var plan = Core.buildAssignPlan(model.routes, model.workers, model.experience, {
  cycle: 1,
  amazonAssignments: model.assignments,
  loadingTime: 15,
  getPackagesPerHour: function () { return model.packagesPerHour; }
});
assert(plan.mode === 'evaluate', 'Cycle 1 は既存のコース交換');
assert(plan.swaps.length === 2, '組み替えは2組');

plan.swaps.forEach(function (swap) {
  [swap.driverA, swap.driverB].forEach(function (side) {
    assert(side.improvementMinutes >= 10 && side.improvementMinutes <= 40, side.driverName + ' の短縮は ' + side.improvementMinutes + '分');
    assert(side.toExperienceDays > side.fromExperienceDays, side.driverName + ' は経験のあるエリアへ移る');
  });
  assert(swap.reason.indexOf('エリア経験') >= 0, '理由はエリア経験');
});

var minutes = plan.swaps.map(function (swap) {
  return swap.driverA.improvementMinutes + '/' + swap.driverB.improvementMinutes;
});
assert(minutes.join(',') === '24/24,22/22', '短縮見込みは ' + minutes.join(','));

var demoData = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../demo-app/demo-data.js'), 'utf8');
var driverBlock = demoData.slice(demoData.indexOf('var DEMO_DRIVERS'), demoData.indexOf('var DEMO_FTDS'));
var fleetDrivers = [];
driverBlock.split('\n').forEach(function (line) {
  var name = line.match(/name:'([^']+)'/);
  var tid = line.match(/tid:'(A\d+)'/);
  var pph = line.match(/pph:([0-9.]+)/);
  if (name && tid) fleetDrivers.push({ name: name[1], tid: tid[1], pph: pph ? Number(pph[1]) : 0 });
});
assert(fleetDrivers.length === 40, '既存デモドライバーは40名');
var fleet = DemoOptimize.buildFleetExperienceRecords(fleetDrivers);
var byTid = {};
fleet.forEach(function (rec) {
  if (!byTid[rec.transportId]) byTid[rec.transportId] = [];
  byTid[rec.transportId].push(rec);
});
assert(Object.keys(byTid).length === 40, '経験値は既存ID全員に紐づく');
fleetDrivers.forEach(function (driver) {
  var rows = byTid[driver.tid] || [];
  assert(rows.length >= 2 && rows.length <= 5, driver.tid + ' のエリア数は ' + rows.length);
  var areas = {};
  rows.forEach(function (rec) {
    assert(rec.driverName === driver.name, driver.tid + ' の氏名が一致');
    assert(rec.experienceDays >= 1 && rec.experienceDays <= 60, driver.tid + ' の経験日数');
    assert(!areas[rec.area], driver.tid + ' のエリアが重複');
    areas[rec.area] = true;
  });
});
var shown = DemoOptimize.experienceForDisplay(Core, model, fleetDrivers);
assert(shown.byTransportId['DEMO-EXP-01'].areas['姪浜'].experienceDays === 12, '組み替え用の経験日数を維持');
assert(shown.byTransportId['A000000001'].areaCount >= 2, '既存ドライバーの経験が最適化DBでも参照できる');
var merged = Core.buildAssignPlan(model.routes, model.workers, shown, {
  cycle: 1,
  amazonAssignments: model.assignments,
  loadingTime: 15,
  getPackagesPerHour: function () { return model.packagesPerHour; }
});
var mergedMinutes = merged.swaps.map(function (swap) {
  return swap.driverA.improvementMinutes + '/' + swap.driverB.improvementMinutes;
});
assert(mergedMinutes.join(',') === '24/24,22/22', '全ドライバーの経験を足しても短縮見込みは ' + mergedMinutes.join(','));
assert(model.drivers['青葉 蓮'].packagesPerHour === 22, '組み替えデモの速度を維持');
assert(fleetDrivers[0].pph === 28.5, '既存ドライバーの配送速度データは変更しない');

var demoHtml = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../demo-app/index.html'), 'utf8');
var areaAt = demoHtml.indexOf('/area-experience-core.js');
var assignAt = demoHtml.indexOf('/assign-support.js');
assert(areaAt >= 0 && assignAt > areaAt, '経験一覧の前に area-experience-core.js を読む');

assert(DemoOptimize.relabelDemoAssignText('GDSアサイン：4') === '標準アサイン：4', '表示名を標準アサインにする');
assert(DemoOptimize.relabelDemoAssignText('コース交換最適化（GDSアサイン対象）') === 'コース交換最適化（標準アサイン対象）', '対象の表示名も替える');
assert(DemoOptimize.relabelDemoAssignText('GDS対象外：0') === '標準アサイン対象外：0', '対象外も標準アサインに揃える');
assert(DemoOptimize.relabelDemoAssignText('※ 最適化は現在GDSにアサインされているルートのみ対象です') === '※ 最適化は現在標準アサインされているルートのみ対象です', '注記も標準アサインに揃える');
assert(DemoOptimize.relabelDemoAssignText('ダッシュボードでGDSの「ドライバー別配送データ」') === 'ダッシュボードで標準アサインの「ドライバー別配送データ」', '読込案内も標準アサインに揃える');
assert(DemoOptimize.relabelDemoAssignText('DSP別シート（GDS等）') === 'DSP別シート（標準アサイン等）', 'シフト案内も標準アサインに揃える');
assert(DemoOptimize.relabelDemoAssignText('GDS Service Details Reportの形式ではありません') === '標準アサイン Service Details Reportの形式ではありません', '形式エラーも標準アサインに揃える');
assert(DemoOptimize.relabelDemoAssignText('gdsAssignmentCount') === 'gdsAssignmentCount', '内部識別子は維持');
var assignSource = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../assign-support.js'), 'utf8');
assert(assignSource.indexOf('GDSアサイン') >= 0 && assignSource.indexOf('GDS対象外') >= 0, '本番の表示文字列は変更しない');

var partnerNames = ['GDSダイレクト', 'GDS管理', 'GDSパート', 'ファンタジスタ', 'LINGｓ', 'AE物流', 'OFK6', 'シティーアクト', 'AGENTLINE', 'JHS'];
var delivered = [
  '../demo-app/index.html',
  '../demo-app/demo-data.js',
  '../demo-app/demo-fixes.js',
  '../demo-app/demo-map.js',
  '../demo-app/demo-optimize.js',
  '../demo-app/demo-rolling.js'
];
delivered.forEach(function (rel) {
  var text = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), rel), 'utf8');
  partnerNames.forEach(function (name) {
    assert(text.indexOf(name) < 0, rel + ' に ' + name + ' が残っている');
  });
});

console.log('demo-optimize phase3: ok');
