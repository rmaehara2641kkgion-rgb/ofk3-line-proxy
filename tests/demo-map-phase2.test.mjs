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

console.log('demo-map phase2: ok');
