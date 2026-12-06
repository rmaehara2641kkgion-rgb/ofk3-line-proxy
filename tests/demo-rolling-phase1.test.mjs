import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const RollingDemo = require('../demo-app/demo-rolling.js');
const DutyRisk = require('../duty-risk-dashboard.js');

function assert(condition, message) {
  if (!condition) throw new Error('FAIL: ' + message);
}

function assertClose(actual, expected, message) {
  if (Math.abs(actual - expected) > 1e-9) {
    throw new Error('FAIL: ' + message + ' (got ' + actual + ', expected ' + expected + ')');
  }
}

var referenceDate = '2026-12-06';
var result = RollingDemo.evaluate(referenceDate);
var names = result.byName;

assert(Object.keys(names).length === 5, '架空ドライバーは5名');
assert(!names['佐藤 葵'].over && !names['佐藤 葵'].warning, '佐藤 葵は通常（超過も接近もない）');
assertClose(names['佐藤 葵'].maxHours, 44, '佐藤 葵の最大ローリングは44時間');
assert(names['佐藤 葵'].holidayCount > 0, '佐藤 葵は休日を含む');

assert(!names['鈴木 碧'].over && names['鈴木 碧'].warning, '鈴木 碧は60時間接近（警戒のみ）');
assertClose(names['鈴木 碧'].todayWindow.totalHours, 59, '鈴木 碧の当日窓は59時間');
assert(names['鈴木 碧'].todayWindow.riskType === null, '59時間は超過区分にしない');

assert(names['高橋 湊'].over, '高橋 湊は60時間超過');
assertClose(names['高橋 湊'].todayWindow.totalHours, 65, '高橋 湊の当日窓は65時間');
assert(names['高橋 湊'].todayWindow.riskType === 'roster_only', '超過はシフト予定由来');

assert(names['田中 律'].maxStreak === 6, '田中 律は6連勤');
assert(!names['田中 律'].over && !names['田中 律'].warning, '田中 律の6連勤は60時間判定では通常');
assertClose(names['田中 律'].todayWindow.totalHours, 48, '田中 律の当日窓は48時間');

assert(names['伊藤 凪'].holidayCount >= 10, '伊藤 凪は休日が多い');
assert(!names['伊藤 凪'].over && !names['伊藤 凪'].warning, '伊藤 凪は超過も接近もない');
assertClose(names['伊藤 凪'].todayWindow.totalHours, 5, '伊藤 凪の当日窓は5時間');

var view = DutyRisk.buildView(result.model.snapshot, result.model.history);
assert(view.ok === true, 'リスク一覧を既存buildViewで作れる');
assert(view.referenceDate === referenceDate, 'リスク一覧の基準日はシフト表と同じ');

function rowOf(name) {
  return view.ranking.filter(function (row) { return row.name === name; })[0];
}

var sato = rowOf('佐藤 葵');
var suzuki = rowOf('鈴木 碧');
var takahashi = rowOf('高橋 湊');
var tanaka = rowOf('田中 律');
var ito = rowOf('伊藤 凪');

assert(sato && DutyRisk.statusOf(sato).label === '余裕あり', '佐藤 葵の一覧は余裕あり');
assertClose(sato.forecast, 44, '一覧の佐藤 葵はシフト表と同じ44時間');
assert(suzuki && suzuki.adminLabel === '本日監視', '鈴木 碧は本日監視');
assert(DutyRisk.statusOf(suzuki).label === '本日監視', '鈴木 碧の表示は本日監視');
assertClose(suzuki.forecast, 59, '一覧の鈴木 碧は59時間');
assert(takahashi && takahashi.forecastOver === true, '高橋 湊は超過見込み');
assert(DutyRisk.statusOf(takahashi).label === '超過見込み', '高橋 湊の表示は超過見込み');
assertClose(takahashi.forecast, 65, '一覧の高橋 湊は65時間');
assert(tanaka && DutyRisk.statusOf(tanaka).label === '余裕あり', '田中 律の一覧は時間合計どおり余裕あり');
assertClose(tanaka.forecast, 48, '一覧の田中 律は48時間');
assert(ito && DutyRisk.statusOf(ito).label === '余裕あり', '伊藤 凪の一覧は余裕あり');
assertClose(ito.forecast, 5, '一覧の伊藤 凪は5時間');
assert(view.future.length === 0, '当日窓以外の未来超過は作らない');

var feed = RollingDemo.buildDutyRiskFeed(result.model);
assert(feed.ok === true && feed.snapshot && feed.historyRun, '架空の duty-risk-feed を返す');
assert(feed.historyRun.predictedAt === feed.snapshot.checkedAt, 'フィードの履歴はスナップショットと同時刻');
var fedView = DutyRisk.buildView(feed.snapshot, { runs: [feed.historyRun] });
assert(fedView.ok === true && fedView.referenceDate === referenceDate, 'フィード応答から既存の一覧を作れる');

var html = DutyRisk.printHtml(fedView, '');
assert(html.indexOf('佐藤 葵') >= 0 && html.indexOf('高橋 湊') >= 0, '既存の printHtml に架空名が出る');
assert(html.indexOf('本日監視') >= 0 && html.indexOf('超過見込み') >= 0, '既存の警告文言が出る');

console.log('demo-rolling phase1: ok');
