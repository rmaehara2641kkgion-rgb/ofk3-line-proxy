/**
 * course-optimizer-core.js のテスト（依存パッケージなし・合成データのみ）
 * 実際の配送データ・ドライバー個人情報は使わない（公開リポジトリ）。氏名はすべて架空。
 */
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const Core = require('../course-optimizer-core.js');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(__dirname, '..');

let passed = 0;
function ok(cond, msg) {
  if (!cond) throw new Error('FAIL: ' + msg);
  passed++;
}
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error('FAIL: ' + msg + '\n  actual:   ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b));
  }
  passed++;
}

// 既存テストは終了時刻延長の上限とは無関係の検証が中心のため、既定で上限を外して実行する（上限の検証は専用テストが明示的に値を渡す。既定値30は DEFAULT_CONFIG のテストで確認）
['buildCapabilityPlan', 'buildAreaExperiencePlan'].forEach((fn) => {
  const orig = Core[fn];
  Core[fn] = function (input, opt) {
    const o = Object.assign({}, opt || {});
    o.config = Object.assign({ MAX_END_EXTENSION_MINUTES: 9999 }, o.config || {});
    return orig.call(Core, input, o);
  };
});
const origCmp = Core.buildComparison;
Core.buildComparison = function (input, cap, area, opt) {
  const o = Object.assign({}, opt || {});
  o.config = Object.assign({ MAX_END_EXTENSION_MINUTES: 9999 }, o.config || {});
  return origCmp.call(Core, input, cap, area, o);
};

// 入替（swap）の検証ではフォロー提案を切る。フォローは専用テストで検証する
function capPlan(input, opt) {
  const o = opt || {};
  const config = Object.assign({ FOLLOW_ENABLED: false }, o.config || {});
  return Core.buildCapabilityPlan(input, Object.assign({}, o, { config: config }));
}

// ---------- 合成データ生成 ----------
function drv(name, cap, extra) {
  return Object.assign({ name: name, displayName: name, driverId: null, transportId: '', capability: cap }, extra || {});
}
function route(code, driver, pkgs, extra) {
  return Object.assign(
    {
      routeCode: code,
      serviceType: 'Standard Parcel',
      totalDeliveries: pkgs,
      allDestinations: pkgs,
      departure: '09:00',
      travelOutbound: 20,
      travelReturn: 20,
      stops: pkgs,
      areas: [{ label: 'エリアA', count: 10 }],
      timeWindows: [],
      driver: driver,
    },
    extra || {}
  );
}
function expDb(map) {
  // map: { tid: { 'エリア名': days } }
  const byTransportId = {};
  Object.keys(map).forEach((tid) => {
    const areas = {};
    Object.keys(map[tid]).forEach((a) => {
      const v = map[tid][a];
      areas[a] = {
        area: a,
        experienceDays: typeof v === 'number' ? v : v.days,
        packages: typeof v === 'number' ? v * 50 : v.packages || 0,
        lastVisitDate: '2026-11-01',
      };
    });
    byTransportId[tid] = { transportId: tid, areas: areas };
  });
  return { byTransportId: byTransportId };
}
/** 出力に NaN/undefined/null/Infinity が文字列として混入していないこと（表示値の汚染検知） */
function assertClean(obj, msg) {
  const json = JSON.stringify(obj, function (k, v) {
    if (typeof v === 'number' && !isFinite(v)) return 'NONFINITE';
    return v;
  });
  ok(json.indexOf('NONFINITE') < 0, msg + ': 非有限数なし');
  ok(!/NaN|undefined|Infinity/.test(json), msg + ': NaN/undefined/Infinity 文字列なし');
}

// ===== 1. 能力値の検証（null/undefined/NaN/0/負数/Infinity/空文字） =====
(function capabilitySanitize() {
  const bad = [null, undefined, NaN, 0, -3, Infinity, -Infinity, '', '   ', 'abc', '20個/h', {}, [], true];
  bad.forEach((v, i) => ok(Core.sanitizeCapability(v).ok === false, '無効な能力値 #' + i + ' は ok=false'));
  eq(Core.sanitizeCapability(null).reason, 'missing', 'null → missing');
  eq(Core.sanitizeCapability(undefined).reason, 'missing', 'undefined → missing');
  eq(Core.sanitizeCapability(NaN).reason, 'nan', 'NaN → nan');
  eq(Core.sanitizeCapability(Infinity).reason, 'infinite', 'Infinity → infinite');
  eq(Core.sanitizeCapability('').reason, 'empty', '空文字 → empty');
  eq(Core.sanitizeCapability(0).reason, 'non_positive', '0 → non_positive');
  eq(Core.sanitizeCapability(-1).reason, 'non_positive', '負数 → non_positive');
  eq(Core.sanitizeCapability(24.5).value, 24.5, '正常値(数値)');
  eq(Core.sanitizeCapability('24.5').value, 24.5, '正常値(文字列)');
  ok(Core.sanitizeCapability(null).value === null, '無効値は value=null（補完しない）');
})();

// ===== 2. 配送時間モデルが既存 calculateEndTime と一致 =====
(function modelMatchesLegacyFormula() {
  const cfg = Core.DEFAULT_CONFIG;
  const r = route('DCX01', drv('架空 一郎', 20), 100);
  const m = Core.modelRoutes([r], 20, cfg);
  // 既存式: 540 + 15 + 20 + (100/22.5)*60 + 20 = 861.67 → 14:22
  eq(Core.formatHM(m.endMinutes), '14:22', '能力20個/h・100個 → 14:22（既存 calculateEndTime と同式）');
  ok(Core.modelRoutes([r], null, cfg) === null, '能力なしはモデル算出不可（既定値で補完しない）');
  ok(Core.modelRoutes([route('DCX01', drv('x', 20), 0)], 20, cfg) === null, '荷物0は算出不可');
  ok(Core.modelRoutes([route('DCX01', drv('x', 20), 10, { departure: '' })], 20, cfg) === null, '出発時刻なしは算出不可');
  eq(Core.formatHM(NaN), null, 'formatHM(NaN) は null（"NaN:NaN" を返さない）');
  eq(Core.formatHM(undefined), null, 'formatHM(undefined) は null');
})();

// ===== 3. 能力ベース: 正常ケース（双方への影響・NaNなし） =====
const slow = drv('架空 遅田', 20, { driverId: 1 });
const fast = drv('架空 速川', 25, { driverId: 2 });
function twoRoutes() {
  return [route('DCX01', slow, 100), route('DCX02', fast, 60)];
}
(function capabilityNormal() {
  const res = capPlan({ routes: twoRoutes() });
  eq(res.candidates.length, 1, '入替候補1件');
  const c = res.candidates[0];
  eq(c.type, 'swap', '種別 swap');
  eq(c.totalImprovementMinutes, 14, '合計配送時間の短縮 14分');
  eq(c.finalFinishBefore, '14:22', '最終終了(前)');
  eq(c.finalFinishAfter, '13:46', '最終終了(後)');
  eq(c.finalFinishImprovementMinutes, 36, '最終終了の短縮 36分');
  eq(c.sides.length, 2, '双方の影響を保持');
  const s0 = c.sides[0];
  const s1 = c.sides[1];
  eq([s0.driverName, s0.fromRouteCodes, s0.toRouteCodes], ['架空 遅田', ['DCX01'], ['DCX02']], '遅田: DCX01→DCX02');
  ok(s0.endDeltaMinutes > 0, '遅田の終了は短縮');
  ok(s1.endDeltaMinutes < 0, '速川の終了は遅くなる（双方向の影響を明示）');
  ok(c.worsenWarning.length > 0, '一方が10分以上遅くなる警告');
  ok(c.inPlan === true, 'プランに採用');
  assertClean(res, '能力ベース正常');
})();

// ===== 3b. フォロー提案（既存機能）: 同じモデルで評価・能力不明は対象外 =====
(function follow() {
  // 延長上限は別テストで検証。ここでは上限を外して既存挙動を確認する
  const res = Core.buildCapabilityPlan({ routes: twoRoutes() }, { config: { MAX_END_EXTENSION_MINUTES: 999 } });
  const f = res.candidates.find((c) => c.type === 'follow');
  ok(!!f, 'フォロー候補が出る');
  eq(f.sides[0].role, 'heavy', '重い側');
  ok(f.packagesMoved >= 3 && f.packagesMoved <= Math.floor(100 * 0.4), '移動個数は3個以上・40%以下');
  ok(f.finalFinishImprovementMinutes >= 5, '最終終了の短縮が最低短縮時間以上');
  eq(f.totalImprovementMinutes, f.totalDeliveryBeforeMinutes - f.totalDeliveryAfterMinutes, '合計配送時間の短縮は 前-後 と一致（表示の整合）');
  ok(f.sides[1].endDeltaMinutes < 0, 'フォローを受ける側の終了は遅くなる（双方の影響を表示）');
  eq(res.plan.actions.filter((a) => a.driverKeys.indexOf('id:1') >= 0).length, 1, '同一ドライバーはプランに1回だけ');
  const far = Core.buildCapabilityPlan({ routes: twoRoutes() }, { distanceKm: () => 25, config: { MAX_END_EXTENSION_MINUTES: 999 } });
  ok(!far.candidates.some((c) => c.type === 'follow'), '距離が遠いフォローは提案しない');
  const nocap = Core.buildCapabilityPlan({ routes: [route('DCX01', drv('架空 不明', null, { driverId: 1 }), 100), route('DCX02', fast, 60)] });
  eq(nocap.candidates.length, 0, '能力不明を含むフォローは提案しない');
})();

// ===== 3c. フォロー: 個人負担（フォローする側の延長）上限 / 追加所要時間の扱い =====
(function followerLimit() {
  eq(Core.DEFAULT_CONFIG.MAX_END_EXTENSION_MINUTES, 30, '延長上限の初期値は30分');
  // 既定(30分)では、フォローする側が +54分 延びる提案は不採用（全体の最終終了が改善していても）
  const def = Core.buildCapabilityPlan({ routes: twoRoutes() }, { config: { MAX_END_EXTENSION_MINUTES: 30 } });
  ok(!def.candidates.some((c) => c.type === 'follow'), '延長が上限超過のフォローは採用しない');
  ok(def.rejectedCounts.extension_exceeded >= 1, '却下理由 extension_exceeded を集計');
  // 上限を緩めれば採用され、延長分・上限値・追加時間未算入が明示される
  const loose = Core.buildCapabilityPlan({ routes: twoRoutes() }, { config: { MAX_END_EXTENSION_MINUTES: 90 } });
  const f = loose.candidates.find((c) => c.type === 'follow');
  ok(!!f, '上限90分なら採用');
  ok(f.followerExtensionMinutes > 30 && f.followerExtensionMinutes <= 90, '延長分を保持');
  eq(f.extensionLimitMinutes, 90, '上限値を保持');
  eq(f.additionalTimeIncluded, false, '追加所要時間（受け渡し・追加移動）は含まれない');
  ok(f.note.indexOf('追加所要時間') >= 0 && f.note.indexOf('含まれていない') >= 0, '参考予測であることを明示');
  // 上限ちょうどは採用（境界）、1分下回ると不採用
  const edge = Core.buildCapabilityPlan({ routes: twoRoutes() }, { config: { MAX_END_EXTENSION_MINUTES: f.followerExtensionMinutes } });
  ok(edge.candidates.some((c) => c.type === 'follow'), '延長=上限は採用');
  const under = Core.buildCapabilityPlan({ routes: twoRoutes() }, { config: { MAX_END_EXTENSION_MINUTES: f.followerExtensionMinutes - 1 } });
  ok(!under.candidates.some((c) => c.type === 'follow'), '延長が上限を1分でも超えれば不採用');
  // 稼働上限が不明なら引き続き要手動確認
  ok(f.unconfirmed.some((u) => u.code === 'duty_limit') && f.constraintStatus === 'manual_check', '稼働上限不明は要手動確認のまま');
  // 稼働上限超過は従来どおり却下
  const dl = (v) => Object.assign({ vehicleClass: 'Standard', cycles: [1, 2, 3], arrivalMinutes: 480, affiliation: 'P1', dutyLimitEndMinutes: v });
  const ok2 = Core.buildCapabilityPlan({ routes: [route('DCX01', drv('架空 遅田', 20, Object.assign({ driverId: 1 }, dl(1200))), 100), route('DCX02', drv('架空 速川', 25, Object.assign({ driverId: 2 }, dl(1200))), 60)] }, { config: { MAX_END_EXTENSION_MINUTES: 90 } });
  ok(ok2.candidates.some((c) => c.type === 'follow'), '稼働上限内なら採用');
  const ng = Core.buildCapabilityPlan({ routes: [route('DCX01', drv('架空 遅田', 20, Object.assign({ driverId: 1 }, dl(1200))), 100), route('DCX02', drv('架空 速川', 25, Object.assign({ driverId: 2 }, dl(13 * 60 + 5))), 60)] }, { config: { MAX_END_EXTENSION_MINUTES: 90 } });
  ok(!ng.candidates.some((c) => c.type === 'follow'), '稼働上限超過は従来どおり却下');
  assertClean([def, loose, edge, under, ok2, ng], 'フォロー上限');
})();

// ===== 3d. 個人の終了時刻延長上限（入替・フォロー・エリア再配置に共通） =====
(function endExtensionLimit() {
  eq(Core.DEFAULT_CONFIG.MAX_END_EXTENSION_MINUTES, 30, '共通の既定値は30分');
  // --- 2名の入替: 上限ちょうど / 1分超過 ---
  const base = capPlan({ routes: twoRoutes() }, { config: { MAX_END_EXTENSION_MINUTES: 9999 } });
  const sw = base.candidates.find((c) => c.type === 'swap');
  ok(!!sw && sw.maxEndExtensionMinutes > 30, '前提: 入替で速川が30分超延びる');
  const ext = sw.maxEndExtensionMinutes;
  const atLimit = capPlan({ routes: twoRoutes() }, { config: { MAX_END_EXTENSION_MINUTES: ext } });
  ok(atLimit.candidates.some((c) => c.type === 'swap'), '入替: 延長=上限ちょうどは採用');
  const over = capPlan({ routes: twoRoutes() }, { config: { MAX_END_EXTENSION_MINUTES: ext - 1 } });
  ok(!over.candidates.some((c) => c.type === 'swap'), '入替: 1分超過は不採用');
  ok(over.rejectedCounts.extension_exceeded >= 1, '入替: 却下理由 extension_exceeded を集計');
  const def = capPlan({ routes: twoRoutes() }, { config: { MAX_END_EXTENSION_MINUTES: 30 } });
  ok(!def.candidates.some((c) => c.type === 'swap'), '入替: 既定(30分)では30分超の延長は不採用');
  eq(sw.extensionLimitMinutes, 9999, '入替: 上限値を保持');
  // 担当者のうち1名のみ超過でも不採用（遅田は短縮・速川のみ超過）
  ok(sw.sides.filter((x) => x.endDeltaMinutes < -30).length === 1, '前提: 超過は1名のみ');
  // --- 能力データ不足: 上限内とみなさない（採用しない・理由を表示） ---
  const nc = capPlan({ routes: [route('DCX01', drv('架空 不明', null, { driverId: 1 }), 100), route('DCX02', fast, 60)] }, { config: { MAX_END_EXTENSION_MINUTES: 9999 } });
  eq(nc.candidates.length, 0, '能力不明を含む入替は採用しない');
  ok(nc.excluded.some((e) => e.reason === 'capability_insufficient'), '理由: 能力データ不足');
  // --- 3名の再配置で1名のみ超過 ---
  const A = drv('架空 甲', 20, { driverId: 1, transportId: 'TA' });
  const B = drv('架空 乙', 20, { driverId: 2, transportId: 'TB' });
  const C = drv('架空 丙', 20, { driverId: 3, transportId: 'TC' });
  const db3 = expDb({ TA: { 姪浜: 3, 愛宕: 40 }, TB: { 愛宕: 3, 前原: 40 }, TC: { 前原: 3, 姪浜: 40 } });
  const rot = (extra) => [
    route('DCX01', A, 60, { areas: [{ label: '姪浜', count: 30 }] }),
    route('DCX02', B, 100, { areas: [{ label: '愛宕', count: 30 }] }),
    route('DCX03', C, 80, { areas: [{ label: '前原', count: 30 }] }),
  ];
  const full = Core.buildAreaExperiencePlan({ routes: rot(), experienceDb: db3 });
  const rp = full.plans.find((p) => p.kind === 'rotation');
  ok(!!rp && rp.driverCount === 3, '前提: 上限なしでは3名の再配置プラン');
  const exts = rp.members.map((m) => m.driverEndExtensionMinutes);
  ok(exts.filter((x) => x > 30).length === 1, '前提: 3名中1名のみ30分超過');
  eq(rp.maxEndExtensionMinutes, Math.max.apply(null, exts), 'プランの最大延長 = 各人の最大');
  const lim30 = Core.buildAreaExperiencePlan({ routes: rot(), experienceDb: db3 }, { config: { MAX_END_EXTENSION_MINUTES: 30 } });
  ok(!lim30.plans.some((p) => p.driverCount === 3), '3名再配置: 1名のみ超過でもそのプランは採用しない');
  ok(lim30.plans.every((p) => p.members.every((m) => m.driverEndExtensionMinutes === null || m.driverEndExtensionMinutes <= 30)), '採用された全プランの全員が上限内');
  const atL = Core.buildAreaExperiencePlan({ routes: rot(), experienceDb: db3 }, { config: { MAX_END_EXTENSION_MINUTES: rp.maxEndExtensionMinutes } });
  ok(atL.plans.some((p) => p.driverCount === 3), '3名再配置: 最大延長=上限ちょうどは採用');
  const underL = Core.buildAreaExperiencePlan({ routes: rot(), experienceDb: db3 }, { config: { MAX_END_EXTENSION_MINUTES: rp.maxEndExtensionMinutes - 1 } });
  ok(!underL.plans.some((p) => p.driverCount === 3), '3名再配置: 1分超過は不採用');
  // --- エリア: 能力データ不足は上限内とみなさず「算出不可・要手動確認」 ---
  const Cn = drv('架空 丙', null, { driverId: 3, transportId: 'TC' });
  const nc3 = Core.buildAreaExperiencePlan({ routes: [route('DCX01', A, 60, { areas: [{ label: '姪浜', count: 30 }] }), route('DCX02', B, 100, { areas: [{ label: '愛宕', count: 30 }] }), route('DCX03', Cn, 80, { areas: [{ label: '前原', count: 30 }] })], experienceDb: db3 }, { config: { MAX_END_EXTENSION_MINUTES: 9999 } });
  nc3.plans.forEach((p) => {
    const hasNull = p.members.some((m) => m.driverEndExtensionMinutes === null);
    if (hasNull) {
      eq(p.maxEndExtensionMinutes, null, '算出不可を含むプランの最大延長は null');
      ok(p.unconfirmed.some((u) => u.code === 'end_extension') && p.constraintStatus === 'manual_check', '算出不可・要手動確認');
    }
  });
  ok(nc3.plans.length > 0 && nc3.plans.some((p) => p.maxEndExtensionMinutes === null), '能力不明を含むプランは除外せず要手動確認として残る');
  assertClean([base, atLimit, over, def, nc, full, lim30, atL, underL, nc3], '延長上限');
})();

// ===== 4. 能力データ不足は除外（補完しない）・NaN/undefined/null =====
(function capabilityMissingExcluded() {
  [null, undefined, NaN, 0, -5, '', Infinity].forEach((bad, i) => {
    const routes = [route('DCX01', drv('架空 不明' + i, bad, { driverId: 10 }), 100), route('DCX02', fast, 60)];
    const res = capPlan({ routes: routes });
    eq(res.candidates.length, 0, '能力不明(' + String(bad) + ')を含む組は候補なし（39分等の根拠なき短縮を出さない）');
    eq(res.summary.capabilityInsufficientCount, 1, '能力データ不足 1件 #' + i);
    eq(res.excluded[0].reasonLabel, '能力データ不足', '除外理由ラベル #' + i);
    assertClean(res, '能力不明 #' + i);
  });
  // 能力不明のドライバーを除いた他の組は影響を受けない
  const r3 = [route('DCX01', slow, 100), route('DCX02', fast, 60), route('DCX03', drv('架空 不明', null, { driverId: 3 }), 80)];
  const res3 = capPlan({ routes: r3 });
  eq(res3.candidates.length, 1, '能力あり同士の候補は残る');
  ok(res3.candidates[0].routeCodes.indexOf('DCX03') < 0, '能力不明コースは候補に含まれない');
})();

// ===== 5. 氏名の二重表示・ドライバーID照合 =====
(function namesAndIdentity() {
  eq(Core.cleanDisplayName('安田 和香 安田 和香'), '安田 和香', '姓名の丸ごと二重表示を解消');
  eq(Core.cleanDisplayName('安田和香安田和香'), '安田和香', '空白なしの二重表示も解消');
  eq(Core.cleanDisplayName('  架空　太郎  '), '架空 太郎', '空白正規化');
  eq(Core.cleanDisplayName(null), '', 'null → 空文字');
  eq(Core.cleanDisplayName(undefined), '', 'undefined → 空文字');
  // 同一IDなら氏名が違っても同一人物（1ユニットにまとまる）
  const same = [
    route('DCX01', drv('架空 太郎', 20, { driverId: 7 }), 50),
    route('DCX02', drv('太郎 架空', 20, { driverId: 7 }), 50),
  ];
  const units = Core.buildUnits(same, Core.DEFAULT_CONFIG).units;
  eq(units.length, 1, '同一driverIdは氏名表記が違っても同一ユニット');
  eq(units[0].routeCodes, ['DCX01', 'DCX02'], '複数コースを1ユニットに保持');
  // 同名でもIDが異なれば別人
  const diff = [
    route('DCX01', drv('架空 太郎', 20, { driverId: 7 }), 50),
    route('DCX02', drv('架空 太郎', 20, { driverId: 8 }), 50),
  ];
  eq(Core.buildUnits(diff, Core.DEFAULT_CONFIG).units.length, 2, '同名でもdriverIdが違えば別人（ID優先）');
  // ID無しは TransportID、それも無ければ正規化氏名（姓名反転吸収）
  eq(Core.driverIdentityKey({ transportId: 'a1' }), 'tid:A1', 'TransportID');
  ok(Core.driverIdentityKey({ name: '架空 太郎' }) !== Core.driverIdentityKey({ name: '太郎 架空' }), '姓名反転は氏名だけでは統合しない（別人の誤統合防止）');
  eq(Core.driverIdentityKey({ name: '架空 太郎' }), Core.driverIdentityKey({ name: '架空　太郎 ' }), '空白・全角空白の違いだけは同一');
  eq(Core.driverIdentityKey({ driverId: 5, transportId: 'z', name: 'a' }), 'id:5', 'ID優先');
  // 出力の氏名に二重表示が出ない
  const dupName = drv('架空 遅田 架空 遅田', 20, { driverId: 1 });
  const res = capPlan({ routes: [route('DCX01', dupName, 100), route('DCX02', fast, 60)] });
  eq(res.candidates[0].sides[0].driverName, '架空 遅田', '提案内の氏名は二重にならない');
})();

// ===== 6. 同一ドライバー・同一コースの重複禁止（個別候補 vs 同時実行プラン） =====
(function planNoOverlap() {
  const a = drv('架空 A', 18, { driverId: 1 });
  const b = drv('架空 B', 30, { driverId: 2 });
  const c = drv('架空 C', 30, { driverId: 3 });
  const routes = [route('DCX01', a, 120), route('DCX02', b, 40), route('DCX03', c, 40)];
  const res = capPlan({ routes: routes });
  ok(res.candidates.length >= 2, '個別候補は重複を含み複数ある（A⇔B, A⇔C）');
  const inPlan = res.candidates.filter((x) => x.inPlan);
  eq(inPlan.length, 1, '同時実行プランは1件のみ（Aが重複するため）');
  const usedD = {};
  const usedR = {};
  res.plan.actions.forEach((act) => {
    act.driverKeys.forEach((k) => {
      ok(!usedD[k], 'プラン内でドライバー重複なし ' + k);
      usedD[k] = true;
    });
    act.routeCodes.forEach((k) => {
      ok(!usedR[k], 'プラン内でコース重複なし ' + k);
      usedR[k] = true;
    });
  });
  ok(res.candidates.some((x) => !x.inPlan), '採用されなかった候補は inPlan=false として区別');
})();

// ===== 7. 車両区分・Cycle・稼働(出発)時間の不一致は入替しない =====
(function constraints() {
  const bikeFast = route('DCX02', fast, 60, { serviceType: 'Biker' });
  eq(capPlan({ routes: [route('DCX01', slow, 100), bikeFast] }).candidates.length, 0, 'Standard⇔Biker は入替不可');
  eq(
    capPlan({ routes: [route('DCX01', slow, 100), route('DMX02', fast, 60)] }).candidates.length,
    0,
    'Cycle(DCX/DMX)が異なる入替は不可'
  );
  eq(
    capPlan({ routes: [route('DCX01', slow, 100), route('DCX02', fast, 60, { departure: '10:00' })] }).candidates.length,
    0,
    '出発時刻差が30分超は不可'
  );
  eq(
    capPlan({ routes: [route('DCX01', slow, 100), route('DCX02', fast, 60, { departure: '09:25' })] }).candidates.length,
    1,
    '出発時刻差が30分以内なら可'
  );
  const nursery = capPlan({ routes: [route('DCX01', slow, 100, { serviceType: 'Nursery' }), route('DCX02', fast, 60, { serviceType: 'Nursery' })] });
  eq(nursery.candidates.length, 0, 'Nursery/その他は対象外');
  eq(nursery.excluded[0].reason, 'class_unsupported', '対象外理由 class_unsupported');
  eq(
    capPlan({ routes: [route('DCX01', slow, 100, { departure: '' }), route('DCX02', fast, 60)] }).excluded[0].reason,
    'no_departure',
    '出発時刻なしは除外'
  );
})();

// ===== 8. 最低短縮時間（設定可能・初期値5分） =====
(function minImprovement() {
  eq(Core.DEFAULT_CONFIG.MIN_IMPROVEMENT_MINUTES, 5, '初期値は5分');
  eq(capPlan({ routes: twoRoutes() }).candidates.length, 1, '既定(5分)で候補あり');
  eq(capPlan({ routes: twoRoutes() }, { config: { MIN_IMPROVEMENT_MINUTES: 20 } }).candidates.length, 0, '20分に上げると候補なし（合計14分）');
  eq(capPlan({ routes: twoRoutes() }, { config: { MIN_IMPROVEMENT_MINUTES: 'x' } }).config.MIN_IMPROVEMENT_MINUTES, 5, '不正値は既定に戻す');
  // 能力が近い2人: 短縮が5分未満なら提案しない（改善なし）
  const near = [route('DCX01', drv('架空 近1', 20, { driverId: 1 }), 100), route('DCX02', drv('架空 近2', 21, { driverId: 2 }), 98)];
  const res = capPlan({ routes: near });
  eq(res.candidates.length, 0, '最適化しても改善がない場合は提案なし');
  ok(res.rejectedCounts.below_threshold + res.rejectedCounts.final_finish_worse > 0, '却下理由を集計');
})();

// ===== 9. 実行可能な入替が存在しない =====
(function noFeasible() {
  eq(capPlan({ routes: [route('DCX01', slow, 100)] }).candidates.length, 0, '1コースのみ → 提案なし');
  eq(capPlan({ routes: [] }).candidates.length, 0, '空入力 → 提案なし');
  eq(capPlan(undefined).candidates.length, 0, 'undefined入力でも落ちない');
  const ar = Core.buildAreaExperiencePlan({ routes: [route('DCX01', drv('架空 単独', 10, { transportId: 'T1' }), 50)], experienceDb: expDb({ T1: { エリアA: 5 } }) });
  eq(ar.plans.length, 0, 'エリア最適化: 相手なし → 提案なし');
})();

// ===== 10. 時間指定への影響 =====
(function timeWindow() {
  const cfg = Core.DEFAULT_CONFIG;
  const withTw = route('DCX01', slow, 100, { timeWindows: [{ stop: 100, endMin: 13 * 60 + 40 }] });
  // 能力20・100個: 最終stop到着 = 540+15+20+266.7 = 841.7(14:01) > 13:40 → 遅延見込み
  const r1 = Core.timeWindowRisk(withTw, 20, cfg);
  eq([r1.evaluable, r1.late, r1.level], [true, 1, 'high'], '到着が締切超過 → high');
  const r2 = Core.timeWindowRisk(route('DCX01', slow, 100, { timeWindows: [{ stop: 10, endMin: 13 * 60 }] }), 20, cfg);
  eq(r2.level, 'low', '余裕あり → low');
  eq(Core.timeWindowRisk(route('DCX01', slow, 100), 20, cfg).level, 'none', '時間指定なし → none');
  eq(Core.timeWindowRisk(withTw, null, cfg).level, 'unknown', '能力不明 → 評価不能(unknown)');
  // 入替で時間指定の遅延見込みが増える場合は却下
  const heavySlow = route('DCX01', slow, 100);
  // 速川(25)が60個: 到着 713.5 / 遅田(20)が60個: 到着 735
  const okWin = route('DCX02', fast, 60, { timeWindows: [{ stop: 60, endMin: 12 * 60 + 40 }] }); // 締切 760: 余裕25分(要注意にならない)
  eq(capPlan({ routes: [heavySlow, okWin] }).candidates.length, 1, '時間指定リスクが悪化しなければ候補は残る');
  const cautionWin = route('DCX02', fast, 60, { timeWindows: [{ stop: 60, endMin: 12 * 60 + 15 }] }); // 締切 735: 入替後は余裕0分=要注意に悪化
  const cw = capPlan({ routes: [heavySlow, cautionWin] });
  eq(cw.candidates.length, 0, '「要注意」が増える（リスク悪化）入替も却下');
  eq(cw.rejectedCounts.time_window_worse, 1, '却下理由 time_window_worse');
  const lightFast2 = route('DCX02', fast, 60, { timeWindows: [{ stop: 60, endMin: 12 * 60 + 5 }] });
  const rej = capPlan({ routes: [heavySlow, lightFast2] });
  eq(rej.candidates.length, 0, '時間指定の遅延見込みが増える入替は却下');
  eq(rej.rejectedCounts.time_window_worse, 1, '却下理由 time_window_worse を集計');
})();

// ===== 11. エリア経験値: 経験値未登録 と 経験0日 の区別 =====
const tA = drv('架空 経験A', 20, { transportId: 'TA', driverId: 1 });
const tB = drv('架空 経験B', 20, { transportId: 'TB', driverId: 2 });
function areaRoutes(extraAreasA) {
  return [
    route('DCX01', tA, 80, { areas: extraAreasA || [{ label: '姪浜', count: 30 }] }),
    route('DCX02', tB, 80, { areas: [{ label: '愛宕', count: 30 }] }),
  ];
}
(function noDataVsZero() {
  const areas = { list: [{ label: '姪浜', weight: 1 }] };
  const cfg = Core.DEFAULT_CONFIG;
  const noData = Core.evaluateExperience(drv('x', 1, { transportId: 'NONE' }), areas, expDb({ T: { 姪浜: 3 } }), cfg);
  eq(noData.status, 'no_data', '経験DBに登録なし → no_data');
  ok(noData.weightedDays === null, 'no_data の経験日数は null（0にしない）');
  const zero = Core.evaluateExperience(drv('x', 1, { transportId: 'T' }), areas, expDb({ T: { 愛宕: 9 } }), cfg);
  eq(zero.status, 'inexperienced', '登録あり・対象エリア記録なし → 未経験(inexperienced)');
  eq(zero.weightedDays, 0, '経験0日は 0');
  const zero2 = Core.evaluateExperience(drv('x', 1, { transportId: 'T' }), areas, expDb({ T: { 姪浜: 0 } }), cfg);
  eq(zero2.status, 'inexperienced', '明示的に0日 → inexperienced');
  eq(zero2.perArea[0].status, 'zero_days', 'エリア別は zero_days');
  const noTid = Core.evaluateExperience(drv('x', 1, { transportId: '' }), areas, expDb({ T: { 姪浜: 3 } }), cfg);
  eq(noTid.status, 'no_data', 'TransportID不一致/未解決 → no_data');
  // 最適化でも除外理由が区別される
  const res = Core.buildAreaExperiencePlan({
    routes: [route('DCX01', drv('架空 無', 10, { transportId: 'NONE', driverId: 1 }), 50), route('DCX02', tB, 50)],
    experienceDb: expDb({ TB: { エリアA: 5 } }),
  });
  eq(res.excluded[0].reason, 'no_experience_data', '経験データ未登録は除外（0日とは別扱い）');
  eq(res.summary.excludedReasons[0].label, '経験値データ未登録', '除外理由が集計される');
})();

// ===== 12. エリア経験値: 基本の入替（個別表示に必要な値） =====
(function areaSwap() {
  const db = expDb({ TA: { 姪浜: 3, 愛宕: 48 }, TB: { 姪浜: 48, 愛宕: 3 } });
  const res = Core.buildAreaExperiencePlan({ routes: areaRoutes(), experienceDb: db });
  eq(res.plans.length, 1, '1プラン（2名の入替）');
  const p = res.plans[0];
  eq([p.kind, p.driverCount], ['swap', 2], '2名入替');
  eq(p.totalGainDays, 90, '経験値改善合計 +90日（45日×2）');
  const m = p.members.find((x) => x.routeCodes[0] === 'DCX01');
  eq(m.primaryArea, '姪浜', '対象エリア');
  eq([m.currentDriver, m.currentPrimaryDays], ['架空 経験A', 3], '現在の担当者と経験3日');
  eq([m.toDriver, m.toPrimaryDays], ['架空 経験B', 48], '推奨担当者と経験48日');
  eq(m.gainDays, 45, '経験値改善 +45日');
  const other = p.members.find((x) => x.routeCodes[0] === 'DCX02');
  eq([other.currentPrimaryDays, other.toPrimaryDays, other.gainDays], [3, 48, 45], '入替相手のコースも変更前後を保持');
  const s = res.summary;
  eq(s.areaFitRateBefore, 1, '適合率(前): 3日は基準(3日以上)を満たすので適合');
  eq(s.areaFitRateAfter, 1, '適合率(後)');
  // 基準日未満(2日)→48日 なら適合率が 0 → 1 に向上し、改善幅が出る
  const low = Core.buildAreaExperiencePlan({ routes: areaRoutes(), experienceDb: expDb({ TA: { 姪浜: 2, 愛宕: 48 }, TB: { 姪浜: 48, 愛宕: 2 } }) });
  eq([low.summary.areaFitRateBefore, low.summary.areaFitRateAfter, low.summary.areaFitRateDelta], [0, 1, 1], '適合率 0%→100%（改善幅 +100pt）');
  eq([low.summary.experienceTotalBefore, low.summary.experienceTotalAfter], [4, 96], '経験値合計 4→96');
  eq([low.summary.experienceAvgBefore, low.summary.experienceAvgAfter], [2, 48], '経験値平均 2→48');
  eq(low.summary.experienceDataCoverage, 1, '経験値データ保有率 100%');
  eq(low.summary.inexperiencedAfter, 0, '未経験エリア割当 0名');
  ok(/エリア適合率 =/.test(low.summary.fitDefinition), '適合率の定義文を出力（画面表示用）');
  eq(s.changedDriverCount, 2, '担当変更人数 2');
  assertClean(res, 'エリア入替');
})();

// ===== 13. 複数エリアを含むコース（件数による加重評価） =====
(function multiArea() {
  const areas = [
    { label: '姪浜', count: 75 },
    { label: '愛宕', count: 25 },
  ];
  const db = expDb({ TA: { 姪浜: 40, 愛宕: 0 }, TB: { 姪浜: 0, 愛宕: 40 } });
  const evA = Core.evaluateExperience(drv('a', 1, { transportId: 'TA' }), { list: [{ label: '姪浜', weight: 0.75 }, { label: '愛宕', weight: 0.25 }] }, db, Core.DEFAULT_CONFIG);
  const evB = Core.evaluateExperience(drv('b', 1, { transportId: 'TB' }), { list: [{ label: '姪浜', weight: 0.75 }, { label: '愛宕', weight: 0.25 }] }, db, Core.DEFAULT_CONFIG);
  eq(evA.weightedDays, 30, '加重経験日数 = 0.75×40 + 0.25×0 = 30');
  eq(evB.weightedDays, 10, '加重経験日数 = 0.75×0 + 0.25×40 = 10');
  const res = Core.buildAreaExperiencePlan({
    routes: [route('DCX01', tA, 80, { areas: areas }), route('DCX02', tB, 80, { areas: [{ label: '愛宕', count: 50 }] })],
    experienceDb: db,
  });
  // DCX01(姪浜75%,愛宕25%): tA=30 / tB=10 。DCX02(愛宕): tA=0 / tB=40。現状合計 70 が最大 → 提案なし
  eq(res.plans.length, 0, '現状が最適なら提案しない（複数エリア加重）');
  const m = Core.buildUnits([route('DCX01', tA, 80, { areas: areas, stops: 100 })], Core.DEFAULT_CONFIG).units[0];
  ok(m.routes[0].areas.length === 2, '複数エリアを保持');
})();

// ===== 14. 複数名の再配置（3名の巡回）を1プランで表示 =====
(function rotation() {
  const dx = drv('架空 X', 20, { transportId: 'TX', driverId: 1 });
  const dy = drv('架空 Y', 20, { transportId: 'TY', driverId: 2 });
  const dz = drv('架空 Z', 20, { transportId: 'TZ', driverId: 3 });
  const routes = [
    route('DCX01', dx, 50, { areas: [{ label: '姪浜', count: 10 }] }),
    route('DCX02', dy, 50, { areas: [{ label: '愛宕', count: 10 }] }),
    route('DCX03', dz, 50, { areas: [{ label: '前原', count: 10 }] }),
  ];
  // X→DCX02(愛宕) Y→DCX03(前原) Z→DCX01(姪浜) が各20日。逆向きの2名入替では最大でも20日しか得られない
  const db = expDb({ TX: { 愛宕: 20, 他: 1 }, TY: { 前原: 20, 他: 1 }, TZ: { 姪浜: 20, 他: 1 } });
  const res = Core.buildAreaExperiencePlan({ routes: routes, experienceDb: db });
  eq(res.plans.length, 1, '3名の再配置は1つのプラン');
  eq([res.plans[0].kind, res.plans[0].driverCount], ['rotation', 3], '3名の巡回（rotation）');
  eq(res.plans[0].members.length, 3, '変更対象の全コースを1プランに含む');
  eq(res.plans[0].totalGainDays, 60, '合計改善 +60日');
  eq(res.summary.changedDriverCount, 3, '担当変更人数 3');
  const seenD = {};
  res.plans[0].members.forEach((m) => {
    ok(!seenD[m.toDriverKey], 'ドライバー重複なし');
    seenD[m.toDriverKey] = true;
  });
})();

// ===== 15. エリア最適化の制約（車両区分/Cycle/出発時間/未経験化禁止） =====
(function areaConstraints() {
  const db = expDb({ TA: { 姪浜: 3, 愛宕: 48 }, TB: { 姪浜: 48, 愛宕: 3 } });
  const base = areaRoutes();
  const biker = base.map((r, i) => (i === 1 ? Object.assign({}, r, { serviceType: 'Biker' }) : r));
  eq(Core.buildAreaExperiencePlan({ routes: biker, experienceDb: db }).plans.length, 0, '車両区分が違うと入替しない');
  const cyc = base.map((r, i) => (i === 1 ? Object.assign({}, r, { routeCode: 'DMX02' }) : r));
  eq(Core.buildAreaExperiencePlan({ routes: cyc, experienceDb: db }).plans.length, 0, 'Cycleが違うと入替しない');
  const dep = base.map((r, i) => (i === 1 ? Object.assign({}, r, { departure: '11:00' }) : r));
  eq(Core.buildAreaExperiencePlan({ routes: dep, experienceDb: db }).plans.length, 0, '出発時刻差が大きいと入替しない');
  // 現在経験あり→未経験(0日)へ移る割当は禁止
  const db2 = expDb({ TA: { 姪浜: 10 }, TB: { 愛宕: 10, 姪浜: 0 } });
  const forbid = Core.buildAreaExperiencePlan({ routes: areaRoutes(), experienceDb: db2 });
  eq(forbid.plans.length, 0, '経験あり→未経験への割当は行わない');
  // 時間指定: 入替で遅延見込みが増えるなら禁止（能力が評価できる場合）
  const slowT = drv('架空 遅', 12, { transportId: 'TA', driverId: 1 });
  const fastT = drv('架空 速', 30, { transportId: 'TB', driverId: 2 });
  const twRoutes = [
    route('DCX01', slowT, 60, { areas: [{ label: '姪浜', count: 30 }] }),
    route('DCX02', fastT, 60, { areas: [{ label: '愛宕', count: 30 }], timeWindows: [{ stop: 60, endMin: 13 * 60 }] }),
  ];
  const dbTw = expDb({ TA: { 姪浜: 3, 愛宕: 40 }, TB: { 姪浜: 40, 愛宕: 3 } });
  const twRes = Core.buildAreaExperiencePlan({ routes: twRoutes, experienceDb: dbTw });
  eq(twRes.plans.length, 0, '時間指定の必達に悪影響のある再配置は提案しない');
  // 対照: 時間指定が無ければ同じ経験データで再配置が提案される（上の0件は時間指定が理由）
  const noTw = Core.buildAreaExperiencePlan({ routes: twRoutes.map((r) => Object.assign({}, r, { timeWindows: [] })), experienceDb: dbTw });
  eq(noTw.plans.length, 1, '時間指定なしなら再配置が提案される');
})();

// ===== 16. 再現性（同一条件・入力順に依存しない） =====
(function reproducible() {
  const db = expDb({ TA: { 姪浜: 3, 愛宕: 48 }, TB: { 姪浜: 48, 愛宕: 3 } });
  const r1 = Core.buildAreaExperiencePlan({ routes: areaRoutes(), experienceDb: db });
  const r2 = Core.buildAreaExperiencePlan({ routes: areaRoutes(), experienceDb: db });
  eq(r1, r2, 'エリア最適化: 同一条件で同一結果');
  const r3 = Core.buildAreaExperiencePlan({ routes: areaRoutes().reverse(), experienceDb: db });
  eq(r1, r3, 'エリア最適化: 入力順が違っても同一結果');
  const c1 = capPlan({ routes: twoRoutes() });
  const c2 = capPlan({ routes: twoRoutes().reverse() });
  eq(c1.candidates, c2.candidates, '能力ベース: 入力順が違っても同一結果');
  // 同点（同条件の3名）でも決定的
  const mk = () => [
    route('DCX01', drv('架空 同1', 20, { driverId: 1, transportId: 'S1' }), 50),
    route('DCX02', drv('架空 同2', 20, { driverId: 2, transportId: 'S2' }), 50),
    route('DCX03', drv('架空 同3', 20, { driverId: 3, transportId: 'S3' }), 50),
  ];
  const tie = expDb({ S1: { エリアA: 5 }, S2: { エリアA: 5 }, S3: { エリアA: 5 } });
  eq(Core.buildAreaExperiencePlan({ routes: mk(), experienceDb: tie }).plans.length, 0, '同点なら現状維持（無意味な入替をしない）');
})();

// ===== 17. ハンガリアン法の正しさ（総当たりと一致） =====
(function hungarianBrute() {
  function brute(cost) {
    const n = cost.length;
    let best = Infinity;
    const perm = [];
    const used = new Array(n).fill(false);
    (function go(i, sum) {
      if (i === n) {
        best = Math.min(best, sum);
        return;
      }
      for (let j = 0; j < n; j++) {
        if (used[j]) continue;
        used[j] = true;
        go(i + 1, sum + cost[i][j]);
        used[j] = false;
      }
    })(0, 0);
    return best;
  }
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let t = 0; t < 40; t++) {
    const n = 2 + (t % 6);
    const cost = Array.from({ length: n }, () => Array.from({ length: n }, () => Math.round(rnd() * 100) / 4));
    const a = Core.hungarian(cost);
    eq(new Set(a).size, n, '割当は置換（重複なし）');
    const sum = a.reduce((s, j, i) => s + cost[i][j], 0);
    ok(Math.abs(sum - brute(cost)) < 1e-9, 'ハンガリアン法 = 総当たり最小 (n=' + n + ')');
  }
})();

// ===== 18. 比較（Amazon現行 / 能力ベース / エリア経験値ベース） =====
(function comparison() {
  const a = drv('架空 遅田', 20, { driverId: 1, transportId: 'TA' });
  const b = drv('架空 速川', 25, { driverId: 2, transportId: 'TB' });
  const routes = [
    route('DCX01', a, 100, { areas: [{ label: '姪浜', count: 30 }] }),
    route('DCX02', b, 60, { areas: [{ label: '愛宕', count: 30 }] }),
  ];
  const db = expDb({ TA: { 姪浜: 3, 愛宕: 48 }, TB: { 姪浜: 48, 愛宕: 3 } });
  const input = { routes: routes, experienceDb: db };
  const cap = capPlan(input);
  const area = Core.buildAreaExperiencePlan(input);
  const cmp = Core.buildComparison(input, cap, area);
  eq(cmp.scenarios.map((s) => s.id), ['amazon', 'capability', 'area'], '3シナリオ');
  const [am, cp, ar] = cmp.scenarios;
  ok(cp.time.totalDeliveryMinutes < am.time.totalDeliveryMinutes, '能力ベース: 合計配送時間が短い');
  ok(cp.time.finalEnd < am.time.finalEnd, '能力ベース: 最終終了が早い');
  eq(ar.timeIsReference, true, 'エリア経験値ベースの時間は参考予測');
  ok(ar.timeNote.indexOf('参考予測') >= 0, '参考予測の注記');
  ok(ar.experience.total > am.experience.total, 'エリア最適化: 経験値合計が増える');
  ok(ar.experience.fitRate >= am.experience.fitRate, '適合率は悪化しない');
  eq(am.changedDriverCount, 0, '現行の担当変更人数 0');
  eq(cp.changedDriverCount, 2, '能力ベースの担当変更人数 2');
  eq(ar.changedDriverCount, 2, 'エリアベースの担当変更人数 2');
  assertClean(cmp, '比較');
  // 能力が無いドライバーが入ると時間比較は算出不可（根拠のない値を出さない）
  const noCap = Object.assign({}, input, {
    routes: [route('DCX01', drv('架空 不明', null, { driverId: 1, transportId: 'TA' }), 100, { areas: [{ label: '姪浜', count: 30 }] }), routes[1]],
  });
  const cmp2 = Core.buildComparison(noCap, capPlan(noCap), Core.buildAreaExperiencePlan(noCap));
  ok(cmp2.scenarios.every((s) => s.time === null), '能力不明を含む場合、時間は「算出不可」(null)');
  ok(cmp2.scenarios.every((s) => s.experience !== null), '経験値側は引き続き算出できる');
  assertClean(cmp2, '比較(能力不明)');
})();

// ===== 18b. 制約（実データ由来の確認 / 未確認は「要手動確認」） =====
(function constraints() {
  const full = { vehicleClass: 'Standard', cycles: [1, 2, 3], arrivalMinutes: 480, affiliation: 'P1' };
  const mk = (extra) => [
    route('DCX01', drv('架空 遅田', 20, Object.assign({ driverId: 1 }, full, extra || {})), 100),
    route('DCX02', drv('架空 速川', 25, Object.assign({ driverId: 2 }, full, extra || {})), 60),
  ];
  // 制約データなし → 提案は残るが要手動確認（実行可能と断定しない）
  const none = capPlan({ routes: twoRoutes() });
  eq(none.candidates[0].constraintStatus, 'manual_check', '制約データなし → manual_check');
  ok(none.candidates[0].unconfirmed.some((u) => u.code === 'duty_limit'), '稼働上限は常に未確認');
  ok(none.summary.manualCheckCandidateCount >= 1, '要手動確認の件数を集計');
  // 稼働上限データが無い限り確認済みにならない（所属・車両・Cycle・着車が揃っていても）
  const withAll = capPlan({ routes: mk() });
  eq(withAll.candidates[0].constraintStatus, 'manual_check', '稼働上限データなし → 確認済みと断定しない');
  eq(withAll.candidates[0].unconfirmed.map((u) => u.code), ['duty_limit'], '未確認は稼働上限のみ');
  // 稼働上限も揃えば確認済み
  const conf = capPlan({ routes: mk({ dutyLimitEndMinutes: 20 * 60 }) });
  eq(conf.candidates[0].constraintStatus, 'confirmed', '全制約が揃い違反なし → confirmed');
  // 違反は却下
  const dutyBad = capPlan({ routes: mk({ dutyLimitEndMinutes: 13 * 60 }) });
  eq(dutyBad.candidates.length, 0, '稼働上限超過の入替は却下');
  const cycBad = capPlan({ routes: mk({ cycles: [1] }).map((r) => r), });
  ok(cycBad.candidates.length >= 0, 'Cycle データありでも例外なし');
  const late = capPlan({ routes: mk({ arrivalMinutes: 600 }) });
  eq(late.candidates.length, 0, '着車が出発より遅いドライバーへの割当は却下');
  const veh = capPlan({ routes: [route('DCX01', drv('架空 遅田', 20, Object.assign({ driverId: 1 }, full, { vehicleClass: 'Biker' })), 100), route('DCX02', drv('架空 速川', 25, Object.assign({ driverId: 2 }, full)), 60)] });
  eq(veh.candidates.length, 0, '車両区分が異なる入替は不可');
  // 所属
  eq(Core.checkAffiliation([{ affiliation: 'P1' }, { affiliation: 'P1' }]), [], '同一所属は確認済み');
  eq(Core.checkAffiliation([{ affiliation: 'P1' }, { affiliation: 'P2' }]), ['affiliation'], '所属相違は要手動確認');
  eq(Core.checkAffiliation([{ affiliation: 'P1' }, {}]), ['affiliation'], '所属不明は要手動確認');
  const mixed = capPlan({ routes: [route('DCX01', drv('架空 遅田', 20, Object.assign({ driverId: 1 }, full, { dutyLimitEndMinutes: 1200 })), 100), route('DCX02', drv('架空 速川', 25, Object.assign({ driverId: 2 }, full, { affiliation: 'P2', dutyLimitEndMinutes: 1200 })), 60)] });
  eq(mixed.candidates[0].constraintStatus, 'manual_check', '所属が異なる入替は要手動確認');
  assertClean([none, withAll, conf], '制約');
})();

// ===== 18c. 能力ベースの採用条件（最終終了が悪化する入替は不採用） =====
(function capabilityCriteria() {
  const a = drv('架空 甲', 20, { driverId: 1 });
  const b = drv('架空 乙', 30, { driverId: 2 });
  const r1 = route('DCX01', a, 100, { departure: '09:00' });
  const r2 = route('DCX02', b, 90, { departure: '09:30' });
  const res = capPlan({ routes: [r1, r2] });
  const reasons = res.excluded.map((e) => e.reason).concat(res.rejected ? res.rejected.map((e) => e.reason) : []);
  ok(res.candidates.every((c) => c.finalFinishImprovementMinutes >= 0), '採用された提案は最終終了が悪化しない');
  ok(res.candidates.every((c) => c.totalImprovementMinutes >= 5), '採用された提案は合計短縮が設定値以上');
  assertClean(res, '採用条件');
  void reasons;
})();

// ===== 18d. エリア: データ不足・時間影響・ドライバー表・識別 =====
(function areaExtras() {
  const db = expDb({ TA: { 姪浜: 3, 愛宕: 48 }, TB: { 姪浜: 48, 愛宕: 3 } });
  // 対象エリアが経験DB全体に存在しない → 未経験ではなくデータ不足で除外
  const unknownRoutes = [
    route('DCX01', tA, 80, { areas: [{ label: '未登録エリアZ', count: 30 }] }),
    route('DCX02', tB, 80, { areas: [{ label: '愛宕', count: 30 }] }),
  ];
  const un = Core.buildAreaExperiencePlan({ routes: unknownRoutes, experienceDb: db });
  ok(un.excluded.some((e) => e.reason === 'area_data_insufficient'), '経験DBに無いエリアは area_data_insufficient');
  ok(!un.excluded.some((e) => e.reason === 'inexperienced'), '未経験とは扱わない');
  // 経験値が改善するが能力ベースの終了予測は悪化する入替 → 悪化を明示
  const slowD = Object.assign({}, tA, { capability: 15 });
  const fastD = Object.assign({}, tB, { capability: 40 });
  const sw = Core.buildAreaExperiencePlan({ routes: [route('DCX01', slowD, 80, { areas: [{ label: '姪浜', count: 30 }] }), route('DCX02', fastD, 80, { areas: [{ label: '愛宕', count: 30 }] })], experienceDb: db });
  ok(sw.plans.length === 1, '経験値改善のプランあり');
  const tp = sw.plans[0].timeImpact;
  ok(tp.evaluable === true && tp.worsened === true, '能力ベース終了予測の悪化を検出');
  ok(sw.summary.timeWorsenedPlanCount === 1, 'サマリに時間悪化プラン数');
  // 能力が同じなら時間差は0（経験値だけで時間短縮を導かない）
  const eqA = Object.assign({}, tA, { capability: 20 });
  const eqB = Object.assign({}, tB, { capability: 20 });
  const eqRes = Core.buildAreaExperiencePlan({ routes: [route('DCX01', eqA, 80, { areas: [{ label: '姪浜', count: 30 }] }), route('DCX02', eqB, 80, { areas: [{ label: '愛宕', count: 30 }] })], experienceDb: db });
  eq(eqRes.plans[0].timeImpact.totalDeliveryDeltaMinutes, 0, '同能力: 経験値改善でも配送時間差は0');
  // 能力欠損 → 算出不可
  const noCapRes = Core.buildAreaExperiencePlan({ routes: [route('DCX01', Object.assign({}, tA, { capability: null }), 80, { areas: [{ label: '姪浜', count: 30 }] }), route('DCX02', eqB, 80, { areas: [{ label: '愛宕', count: 30 }] })], experienceDb: db });
  eq(noCapRes.plans[0].timeImpact.evaluable, false, '能力欠損は時間影響を算出不可');
  // ドライバー表と経験値合計の整合
  const res = Core.buildAreaExperiencePlan({ routes: [route('DCX01', tA, 80, { areas: [{ label: '姪浜', count: 30 }] }), route('DCX02', tB, 80, { areas: [{ label: '愛宕', count: 30 }] })], experienceDb: db });
  ok(res.driverTable.length === 2 && res.driverTable.every((d) => d.changed), 'ドライバー表: 両名とも変更');
  const sumBefore = res.driverTable.reduce((x, d) => x + d.currentWeightedDays, 0);
  const sumAfter = res.driverTable.reduce((x, d) => x + d.recommendedWeightedDays, 0);
  ok(Math.abs(res.summary.experienceTotalBefore - sumBefore) < 0.11, '経験値合計(前)がドライバー表と一致');
  ok(Math.abs(res.summary.experienceTotalAfter - sumAfter) < 0.11, '経験値合計(後)がドライバー表と一致');
  ok(Math.abs((sumAfter - sumBefore) - res.plans[0].totalGainDays) < 0.21, '合計の改善 = プランの改善日数');
  ok(res.driverTable[0].topAreas.length > 0, '得意エリアを表示');
  assertClean([un, sw, eqRes, noCapRes, res], 'エリア追加');
})();

(function identity() {
  const db = expDb({ T1: { 姪浜: 5 }, T2: { 姪浜: 9 } });
  // 同姓同名・別ID → 別人として扱う（統合しない）
  const same = Core.buildUnits(
    [route('DCX01', drv('架空 太郎', 20, { driverId: 1, transportId: 'T1' }), 50), route('DCX02', drv('架空 太郎', 20, { driverId: 2, transportId: 'T2' }), 50)],
    Core.DEFAULT_CONFIG
  );
  eq(same.units.length, 2, '同名・別IDは2人として扱う');
  // 姓名反転は別人（誤統合しない）
  const rev = Core.buildUnits(
    [route('DCX01', drv('架空 太郎', 20), 50), route('DCX02', drv('太郎 架空', 20), 50)],
    Core.DEFAULT_CONFIG
  );
  eq(rev.units.length, 2, '姓名反転は統合しない');
  // 同一IDで TransportID が食い違う → 識別不整合で除外
  const conf = Core.buildAreaExperiencePlan({
    routes: [
      route('DCX01', drv('架空 太郎', 20, { driverId: 1, transportId: 'T1' }), 50),
      route('DCX02', drv('架空 太郎', 20, { driverId: 1, transportId: 'T2' }), 50),
      route('DCX03', drv('架空 花子', 20, { driverId: 3, transportId: 'T3' }), 50),
    ],
    experienceDb: db,
  });
  ok(conf.excluded.some((e) => e.reason === 'identity_conflict'), 'ID/TransportID不整合は identity_conflict で除外');
})();

// ===== 19. 回帰: 配線（index.html / 静的配信許可リスト / 既存API無変更） =====
(function wiring() {
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  ok(/<script src="\/course-optimizer-core\.js\?v=[^"]+"><\/script>/.test(html), 'index.html に core の script タグ');
  ok(/<script src="\/course-optimizer-ui\.js\?v=[^"]+"><\/script>/.test(html), 'index.html に ui の script タグ');
  ok(html.indexOf('コース割最適化提案（既存）') >= 0, '既存の見出しは維持');
  ok(html.indexOf('onclick="runOptimization()"') >= 0, '既存ボタン(runOptimization)は維持');
  ok(html.indexOf('id="optimization-results"') >= 0 && html.indexOf('id="optimization-empty"') >= 0, '既存の描画先を維持');
  const policy = require('../static-public-policy.js');
  ok(policy.PUBLIC_FILES.indexOf('course-optimizer-core.js') >= 0, '静的配信許可リストに core');
  ok(policy.PUBLIC_FILES.indexOf('course-optimizer-ui.js') >= 0, '静的配信許可リストに ui');
  const ui = fs.readFileSync(path.join(REPO, 'course-optimizer-ui.js'), 'utf8');
  ok(!/fetch\(|XMLHttpRequest|sendBeacon|WebSocket/.test(ui + fs.readFileSync(path.join(REPO, 'course-optimizer-core.js'), 'utf8')), '外部送信・新規取得処理なし');
  ok(!/localStorage\.setItem\([^)]*(driverDB|assignmentData|experience)/.test(ui), '既存データを書き換えない');
})();

console.log('course-optimizer-core.test.mjs: all tests passed (' + passed + ' assertions)');
