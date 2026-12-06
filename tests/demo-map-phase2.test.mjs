import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const DemoMap = require('../demo-app/demo-map.js');

function assert(condition, message) {
  if (!condition) throw new Error('FAIL: ' + message);
}

var cycle = {
  C001: ['架空住所1', '架空住所2', '架空住所3', '架空住所4'],
  C002: ['架空住所5', '架空住所6']
};
var master = {
  '架空住所1': { lat: 33.581, lng: 130.341 },
  '架空住所2': { lat: 33.582, lng: 130.342 },
  '架空住所3': { lat: 33.583, lng: 130.343 },
  '架空住所4': { lat: 33.584, lng: 130.344 },
  '架空住所5': { lat: 33.590, lng: 130.350 },
  '架空住所6': { lat: 33.591, lng: 130.351 }
};
var assignment = [
  { routeCode: 'C001', driverName: 'Yamada Taro' },
  { routeCode: 'C002', driverName: 'Sato Hanako' }
];

var model = DemoMap.buildDemoMapModel(cycle, master, assignment);
assert(model.routeStops.length === 6, '架空停留所は6件');
assert(model.sequence && model.sequence.complete, '既存の巡回順モデルが組める');
assert(model.sequence.stopCount === 6, '巡回順の件数は停留所数と一致');

var c001 = model.sequence.pins.filter(function (pin) { return pin.routeCode === 'C001'; });
assert(c001.map(function (pin) { return pin.sequenceNumber; }).join(',') === '1,2,3,4', 'C001の配送順番号');
assert(c001[0].isPriority1300 === true && c001[1].isPriority1300 === true, '先頭2件は13:00必達の赤枠対象');
assert(c001[2].isPriority1300 === false && c001[3].isPriority1300 === false, '3件目以降は通常の番号マーカー');
assert(c001[0].driverName === 'Yamada Taro', '架空ドライバー名を維持');

var marked = model.timeWindows.filter(function (item) { return item.routeCode === 'C001'; });
assert(marked.length === 3, 'C001の時間指定は必達2件と午後1件');
assert(marked[0].timeWindow === '08:00-13:00' && marked[0].seqNo === '1', '時間指定マークに順番と時間帯がある');
assert(marked[2].timeWindow === '14:00-16:00' && marked[2].seqNo === '4', '午後枠も番号付き');
assert(model.timeWindows.every(function (item) { return item.latitude && item.longitude; }), '時間指定は座標付きで本番ジオコードを呼ばない');

var priorityIcon = '<div style="opacity:1;background:#ef4444;color:#fff;min-width:28px;height:24px;padding:0 5px;border-radius:12px;border:3px solid #b91c1c;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;box-shadow:0 0 0 2px #fecaca, 0 1px 3px rgba(0,0,0,.35);white-space:nowrap;">1</div>';
var clocked = DemoMap.applyDemoClockBadge(priorityIcon);
assert(clocked.indexOf('3px solid #b91c1c') < 0, '時間指定の追加赤枠を外す');
assert(clocked.indexOf('border:2px solid #fff') >= 0, '枠は通常マーカーと同じ');
assert(clocked.indexOf('background:#ef4444') >= 0, '番号の色は維持');
assert(clocked.indexOf('top:-18px;right:-18px') >= 0 && clocked.indexOf('⏰') >= 0, '既存の時計マークを番号の外側に置く');
var normalIcon = priorityIcon.replace('border:3px solid #b91c1c', 'border:2px solid #fff').replace('box-shadow:0 0 0 2px #fecaca, 0 1px 3px rgba(0,0,0,.35)', 'box-shadow:0 1px 3px rgba(0,0,0,.35)');
assert(DemoMap.applyDemoClockBadge(normalIcon).indexOf('⏰') < 0, '通常マーカーには時計を足さない');

console.log('demo-map phase2: ok');
