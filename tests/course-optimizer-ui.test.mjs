/**
 * course-optimizer-ui.js のテスト（依存パッケージなし・合成データのみ）
 * index.html のグローバル（assignmentData / driverDB / ...）を模した環境で run() まで通す。
 * 氏名はすべて架空。実際の配送データ・個人情報は使わない。
 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

let passed = 0;
function ok(cond, msg) {
  if (!cond) throw new Error('FAIL: ' + msg);
  passed++;
}
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('FAIL: ' + msg + '\n  actual:   ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b));
  passed++;
}

// ---- ブラウザ環境の最小スタブ（index.html のグローバルを模す） ----
const alerts = [];
const els = {};
function el(id) {
  return (els[id] = els[id] || { id, innerHTML: '', value: '5', classes: new Set(), classList: { add(c) { els[id].classes.add(c); }, remove(c) { els[id].classes.delete(c); } } });
}
globalThis.self = globalThis;
globalThis.document = { getElementById: el };
globalThis.alert = (m) => alerts.push(m);

const ASC = require('../assign-support-core.js');
globalThis.AssignSupportCore = ASC;

// 能力データ: 旧不具合の再現パターン（null / undefined / 欠損 / 0 / 文字列NaN / 姓名反転の重複キー）
globalThis.driverDB = {
  '架空 遅田': { driverId: 1, packagesPerHour: 20 },
  '架空 速川': { driverId: 2, packagesPerHour: 25 },
  '架空 能力null': { driverId: 3, packagesPerHour: null },
  '架空 能力なし': { driverId: 4 }, // packagesPerHour キー自体が無い → 旧実装で undefined個/h
  '架空 能力ゼロ': { driverId: 5, packagesPerHour: 0 },
  '架空 経験甲': { driverId: 6, packagesPerHour: 22 },
  '架空 経験乙': { driverId: 7, packagesPerHour: 22 },
  '甲乙 重複': { driverId: 8, packagesPerHour: 22 },
  '重複 甲乙': { driverId: 8, packagesPerHour: 22 }, // 同一人物の姓名反転キー（同一driverId）
};
globalThis.transportIDs = { '架空 経験甲': 'TK', '架空 経験乙': 'TO', '架空 遅田': 'TX9' /* 経験DBに無いID(ID不一致) */ };
globalThis.resolveDriverKey = (n) => n;
globalThis.findDriver = (n) => globalThis.driverDB[n] || null;
globalThis.calcTravelTimes = () => null;
globalThis.getRouteCenterCoord = () => null;
globalThis.distanceKm = () => 0;
globalThis.twParseTimeWindow = () => null;
globalThis.cycleDetailData = {};
const addr = (ku, machi, n) => Array.from({ length: n }, (_, i) => `${ku}${machi}${i + 1}丁目, 福岡市, 福岡`);
globalThis.cycleData = {
  DCX01: addr('西区', '姪浜', 10),
  DCX02: addr('西区', '愛宕', 10),
  DCX03: addr('西区', '姪浜', 5).concat(addr('西区', '愛宕', 5)),
  DCX04: addr('西区', '前原', 10),
  DCX05: addr('西区', '前原', 10),
  DCX06: addr('西区', '前原', 10),
};
const row = (code, name, pkgs) => ({
  routeCode: code,
  driverName: name,
  serviceType: 'Standard Parcel',
  totalDeliveries: pkgs,
  allDestinations: pkgs,
  routeDuration: 300,
  departure: '09:00',
  predictedEnd: '14:00',
});
globalThis.assignmentData = [
  row('DCX01', '架空 遅田', 100), // 能力20・TID不一致（経験DBに無い）
  row('DCX02', '架空 速川', 60),
  row('DCX03', '架空 能力null', 80),
  row('DCX04', '架空 能力なし', 80),
  row('DCX05', '架空 能力ゼロ', 80),
  row('DCX06', '架空 経験甲', 80),
];
const expAreas = (m) => Object.fromEntries(Object.entries(m).map(([a, d]) => [a, { area: a, experienceDays: d, packages: d * 40, lastVisitDate: '2026-11-01' }]));
globalThis.AssignSupport = {
  getExperienceDb: () => ({ byTransportId: { TK: { transportId: 'TK', areas: expAreas({ 前原: 12 }) }, TO: { transportId: 'TO', areas: expAreas({ 姪浜: 30 }) } } }),
};

const UI = require('../course-optimizer-ui.js');
const Core = require('../course-optimizer-core.js');

function assertClean(html, msg) {
  ok(!/NaN|undefined|Infinity/.test(html), msg + ': 表示に NaN / undefined / Infinity が無い');
  ok(!/>\s*null\s*</.test(html) && !/null個|null分|-NaN/.test(html), msg + ': 表示に null が無い');
}

// 1. 入力組み立て: 能力不明は補完されず、重複キーは同一人物に集約される
const input = UI._buildInput({
  assignmentData: globalThis.assignmentData,
  driverDB: globalThis.driverDB,
  transportIDs: globalThis.transportIDs,
  cycleData: globalThis.cycleData,
  cycleDetailData: {},
  resolveDriverKey: globalThis.resolveDriverKey,
  findDriver: globalThis.findDriver,
  extractAreaLabels: ASC.extractAreaLabelsFromAddresses,
  resolveTransportId: ASC.resolveTransportIdForName,
  experienceDb: globalThis.AssignSupport.getExperienceDb(),
});
const byCode = Object.fromEntries(input.routes.map((r) => [r.routeCode, r]));
eq(byCode.DCX03.driver.capability, null, 'null能力はそのまま null（補完しない）');
ok(byCode.DCX04.driver.capability === undefined || byCode.DCX04.driver.capability === null, '能力キー欠損は未定義のまま（補完しない）');
eq(byCode.DCX01.areas[0], { label: '姪浜', count: 10 }, '住所からエリアと件数を取得（実データ）');
eq(byCode.DCX03.areas.length, 2, '複数エリアのコース');
eq(Core.driverIdentityKey({ driverId: 8 }), Core.driverIdentityKey({ driverId: 8, name: '別表記' }), '同一driverIdは同一人物');

// 2. run(): 実画面と同じ流れ
el('opt-max-end-extension').value = '9999'; // 既存の検証は延長上限と無関係（上限の既定値/動作は専用テストで確認）
UI.run();
const html = els['optimization-results'].innerHTML;
ok(html.length > 0 && !els['optimization-results'].classes.has('hidden'), '結果コンテナを表示');
ok(els['optimization-empty'].classes.has('hidden'), '空表示を隠す');
ok(html.indexOf('能力ベース最適化') >= 0 && html.indexOf('エリア経験値ベース最適化') >= 0 && html.indexOf('比較（現行') >= 0, '3つのモード切替');
assertClean(html, '能力ベース(初期表示)');
ok(html.indexOf('能力データ不足') >= 0, '能力データ不足を明示');
['架空 能力null', '架空 能力なし', '架空 能力ゼロ'].forEach((n) => ok(html.indexOf(n) >= 0, n + ' は能力データ不足の一覧に出る'));

// 3. 能力データ不足のドライバーを含む短縮提案が生成されない（旧: null能力で39分短縮）
const res = UI._computeAll(
  {
    assignmentData: globalThis.assignmentData, driverDB: globalThis.driverDB, transportIDs: globalThis.transportIDs, cycleData: globalThis.cycleData,
    cycleDetailData: {}, resolveDriverKey: globalThis.resolveDriverKey, findDriver: globalThis.findDriver,
    extractAreaLabels: ASC.extractAreaLabelsFromAddresses, resolveTransportId: ASC.resolveTransportIdForName,
    experienceDb: globalThis.AssignSupport.getExperienceDb(),
  },
  { MAX_END_EXTENSION_MINUTES: 9999 }
);
const badCodes = ['DCX03', 'DCX04', 'DCX05'];
ok(res.capability.candidates.every((c) => !c.routeCodes.some((rc) => badCodes.indexOf(rc) >= 0)), '能力不明コースは提案に含まれない');
ok(res.capability.candidates.length > 0, '能力が有効な 遅田⇔速川 などの提案は出る');

// 4. モード切替
UI.setMode('area');
const areaHtml = els['optimization-results'].innerHTML;
assertClean(areaHtml, 'エリア経験値');
['対象コース数', '対象ドライバー数', '経験値データ保有率', '現在のエリア適合率', '最適化後のエリア適合率', 'エリア適合率の改善幅', '経験値 合計', '経験値 平均', '担当変更人数', '未経験エリアへの割当', '最適化対象外', 'エリア適合率 ='].forEach((k) =>
  ok(areaHtml.indexOf(k) >= 0, 'サマリー項目「' + k + '」')
);
ok(areaHtml.indexOf('経験値データ未登録') >= 0, '経験データ未登録は区別して表示（遅田=ID不一致）');
UI.setMode('compare');
const cmpHtml = els['optimization-results'].innerHTML;
assertClean(cmpHtml, '比較');
['Amazon現行アサイン', '能力ベース最適化', 'エリア経験値ベース最適化', '合計配送時間', '最終終了予測時刻', 'エリア適合率', '経験値合計', '未経験エリア担当人数', '担当変更人数', '時間指定リスク'].forEach((k) =>
  ok(cmpHtml.indexOf(k) >= 0, '比較項目「' + k + '」')
);
ok(cmpHtml.indexOf('算出不可') >= 0, '算出できない項目は「算出不可」');
UI.setMode('capability');
ok(els['optimization-results'].innerHTML.indexOf('能力データ不足') >= 0, 'モード往復後も表示される');

// 5. 個別描画: 表示例どおりの項目（コース/対象エリア/現在の担当者/経験/推奨担当者/経験値改善）
const pairInput = {
  routes: [
    { routeCode: 'DCX08', serviceType: 'Standard', totalDeliveries: 50, allDestinations: 50, departure: '09:00', areas: [{ label: '姪浜', count: 20 }], timeWindows: [], driver: { name: '架空 A', displayName: '架空 A', driverId: 1, transportId: 'TA', capability: 20 } },
    { routeCode: 'DCX09', serviceType: 'Standard', totalDeliveries: 50, allDestinations: 50, departure: '09:00', areas: [{ label: '愛宕', count: 20 }], timeWindows: [], driver: { name: '架空 B', displayName: '架空 B', driverId: 2, transportId: 'TB', capability: 20 } },
  ],
  experienceDb: { byTransportId: { TA: { areas: expAreas({ 姪浜: 3, 愛宕: 48 }) }, TB: { areas: expAreas({ 姪浜: 48, 愛宕: 3 }) } } },
};
const ar = Core.buildAreaExperiencePlan(pairInput);
const ah = UI._render.renderArea(ar);
['DCX08', '姪浜', '現在の担当者：架空 A', '対象エリア経験：3日', '推奨担当者：', '架空 B', '対象エリア経験：48日', '+45日', '2名の入替'].forEach((k) => ok(ah.indexOf(k) >= 0, '個別提案に「' + k + '」'));
assertClean(ah, '個別提案');

// 6. XSS: 氏名等は必ずエスケープされる
const evil = Core.buildCapabilityPlan({
  routes: [
    { routeCode: 'DCX01', serviceType: 'Standard', totalDeliveries: 100, allDestinations: 100, departure: '09:00', areas: [], timeWindows: [], driver: { name: '<img src=x onerror=alert(1)>', driverId: 1, capability: 20 } },
    { routeCode: 'DCX02', serviceType: 'Standard', totalDeliveries: 60, allDestinations: 60, departure: '09:00', areas: [], timeWindows: [], driver: { name: '架空 B', driverId: 2, capability: 25 } },
  ],
});
ok(UI._render.renderCapability(evil).indexOf('<img') < 0, '氏名の HTML はエスケープされる');

// 6b. 制約未確認の表示（実データが無い項目は推測せず「制約未確認・要手動確認」。実行可能と断定しない）
(function constraintRendering() {
  const R = UI._render;
  const cand = { type: 'swap', totalImprovementMinutes: 10, finalFinishImprovementMinutes: 5, finalFinishBefore: '14:00', finalFinishAfter: '13:55', sides: [], inPlan: true, constraintStatus: 'manual_check', unconfirmed: [{ code: 'duty_limit', label: '稼働上限' }, { code: 'affiliation', label: '配送パートナー所属' }] };
  const h1 = R.renderCandidate(cand, 0, { prefix: 'プラン', showPlanFlag: false });
  ok(h1.indexOf('制約未確認・要手動確認') >= 0 && h1.indexOf('稼働上限') >= 0, '未確認項目を明示');
  ok(h1.indexOf('実行可能とは断定できません') >= 0, '実行可能と断定しない');
  const h2 = R.renderCandidate(Object.assign({}, cand, { constraintStatus: 'confirmed', unconfirmed: [] }), 0, { prefix: 'プラン', showPlanFlag: false });
  ok(h2.indexOf('制約未確認') < 0 && h2.indexOf('違反なし') >= 0, '確認済みは違反なしと表示');
  ok(!/NaN|undefined|null/.test(h1 + h2), '描画に NaN/undefined/null なし');
})();

// 6c. 時間表示は符号でなく言葉（短縮 / 延長 / 変化なし）。内部値は変更しない
(function timeWording() {
  const R = UI._render;
  const mk = (total, fin, endDelta) => ({ type: 'follow', totalImprovementMinutes: total, finalFinishImprovementMinutes: fin, finalFinishBefore: '14:00', finalFinishAfter: '13:50', packagesMoved: 5, additionalTimeIncluded: false, followerExtensionMinutes: 12, maxEndExtensionMinutes: 12, extensionLimitMinutes: 30, note: '追加所要時間（荷物の受け渡し・追加の移動）は含まれていない参考予測です。実際の終了はこれより遅くなる可能性があります', constraintStatus: 'manual_check', unconfirmed: [{ code: 'duty_limit', label: '稼働上限' }], sides: [{ driverName: '架空 甲', capability: 20, fromRouteCodes: ['DCX01'], toRouteCodes: ['DCX01'], beforeEnd: '14:00', afterEnd: '13:50', endDeltaMinutes: endDelta, beforeDeliveryMinutes: 100, afterDeliveryMinutes: 90 }, { driverName: '架空 乙', capability: 25, fromRouteCodes: ['DCX02'], toRouteCodes: ['DCX02'], beforeEnd: '12:00', afterEnd: '12:12', endDeltaMinutes: -12, beforeDeliveryMinutes: 60, afterDeliveryMinutes: 72 }], inPlan: true });
  const h = R.renderCandidate(mk(10, 10, 10), 0, { prefix: 'プラン', showPlanFlag: false });
  ok(h.indexOf('10分短縮') >= 0, '10分短縮');
  ok(h.indexOf('12分延長') >= 0, '延長は「12分延長」');
  ok(!/[+\-]\d+分/.test(h.replace(/<[^>]*>/g, '')), '符号付き分表記（-10分/+63分）を使わない');
  const hz = R.renderCandidate(mk(0, 0, 0), 0, { prefix: 'プラン', showPlanFlag: false });
  ok(hz.indexOf('変化なし') >= 0, '0分は変化なし');
  ok(h.indexOf('追加所要時間') >= 0 && h.indexOf('含まれていない参考予測') >= 0, 'フォローは追加所要時間を含まない参考予測と明示');
  ok(h.indexOf('上限 30分延長') >= 0, '延長上限を表示');
  ok(!/NaN|undefined|null/.test(h + hz), 'NaN/undefined/null なし');
})();

// 6d. 個人の終了時刻延長: 算出不可は上限内とみなさず「算出不可・要手動確認」
(function extensionRendering() {
  const R = UI._render;
  const base = { type: 'swap', totalImprovementMinutes: 10, finalFinishImprovementMinutes: 5, finalFinishBefore: '14:00', finalFinishAfter: '13:55', sides: [], inPlan: true, constraintStatus: 'confirmed', unconfirmed: [], extensionLimitMinutes: 30 };
  const ng = R.renderCandidate(Object.assign({}, base, { maxEndExtensionMinutes: null }), 0, { prefix: 'プラン', showPlanFlag: false });
  ok(ng.indexOf('算出不可・要手動確認') >= 0, '延長が算出不可なら「算出不可・要手動確認」');
  const g = R.renderCandidate(Object.assign({}, base, { maxEndExtensionMinutes: 30 }), 0, { prefix: 'プラン', showPlanFlag: false });
  ok(g.indexOf('30分延長') >= 0 && g.indexOf('上限 30分延長') >= 0, '延長(最大)と上限を表示');
  ok(!/NaN|undefined|null/.test(ng + g), 'NaN/undefined/null なし');
  // 画面の既定値は30分
  const input = UI._computeAll({ assignmentData: [], driverDB: {} }, {});
  ok(input.capability.config.MAX_END_EXTENSION_MINUTES === 30, '既定の個人の終了時刻延長上限は30分');
})();

// 7. 事前条件: アサイン未取込ならアラートして終了（既存挙動の維持）
globalThis.assignmentData = [];
UI.run();
ok(alerts.some((m) => m.indexOf('アサインデータ') >= 0), '未アップロード時は既存どおりアラート');

console.log('course-optimizer-ui.test.mjs: all tests passed (' + passed + ' assertions)');
