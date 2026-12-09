/**
 * OFK3 コース割最適化コア（純粋関数・DOM/ネットワーク/時計/乱数に非依存）
 *
 * 目的: 現場管理者の判断を支援するシミュレーション・提案。Amazonの現行アサインは変更しない。
 *
 * 2つの独立した最適化モード（評価処理を分離。将来ハイブリッドを追加できる）:
 *   1. 能力ベース  buildCapabilityPlan()   … ドライバー配送能力(個/h)に基づく入替・フォロー提案
 *   2. エリア経験値 buildAreaExperiencePlan() … エリア経験DBに基づく全体最適（割当問題 / ハンガリアン法）
 * 比較: buildComparison() … Amazon現行 / 能力ベース / エリア経験値ベース
 *
 * 方針:
 *  - 根拠のない補完をしない。能力値が null/undefined/NaN/Infinity/空文字/0以下 の場合は
 *    「能力データ不足」として能力ベースの対象から除外する（既定値の補完はしない）。
 *  - 個別の入替候補(candidates)と、同時実行可能なプラン(plan)を区別する。
 *    プランではドライバー・コースの重複を許さない。
 *  - 結果は決定的（同一入力→同一出力）。Math.random / Date は使わない。
 *  - NaN / undefined / null を表示値として返さない（算出不可は null と理由コードで返す）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CourseOptimizerCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_CONFIG = Object.freeze({
    /** 最低短縮時間（分）。設定可能。初期値5分 */
    MIN_IMPROVEMENT_MINUTES: 5,
    /** 片方のコースの終了予測がこの分数以上遅くなる場合は警告を表示する（拒否はしない。拒否は最終終了時刻の評価で行う） */
    WORSEN_WARNING_MINUTES: 10,
    /** 入替対象の出発時刻差の上限（分）。稼働時間・着車時間の代理 */
    TIME_SLOT_MINUTES: 30,
    LOADING_MINUTES: 15,
    DEFAULT_TRAVEL_OUTBOUND: 20,
    DEFAULT_TRAVEL_RETURN: 20,
    MAX_PLAN_ACTIONS: 10,
    /** Cycle（ルートコード接頭辞 DCX/DMX 等）を維持する */
    REQUIRE_SAME_CYCLE: true,
    FOLLOW_ENABLED: true,
    FOLLOW_MAX_DISTANCE_KM: 10,
    FOLLOW_MAX_SHARE: 0.4,
    FOLLOW_MIN_PACKAGES: 3,
    FOLLOW_HEAVY_OVER_AVG_MIN: 30,
    FOLLOW_LIGHT_UNDER_AVG_MIN: 15,
    FOLLOW_MIN_SPARE_MIN: 20,
    /** 個人の終了時刻延長上限（分）。入替・再配置・フォローのいずれでも、対象者の誰か1人でも自分の現在の終了予測より延びる分がこれを超える提案は採用しない。設定可能・初期値30分 */
    MAX_END_EXTENSION_MINUTES: 30,
    /** エリア適合の基準日数（この日数以上の経験があるエリアを「適合」とする） */
    AREA_FIT_MIN_DAYS: 3,
    /** 再配置1プランあたりの最低経験値改善（加重経験日数の合計） */
    AREA_MIN_GAIN_DAYS: 1,
    /** 現在経験のあるエリアから未経験(0日)エリアへの割当を禁止する */
    FORBID_NEW_INEXPERIENCE: true,
    /** 時間指定の到着見込みが締切のこの分数以内なら「要注意」 */
    TIME_WINDOW_CAUTION_MINUTES: 15,
  });

  var REASON_LABELS = Object.freeze({
    capability_insufficient: '能力データ不足',
    no_driver: 'ドライバー未特定',
    no_workload: '荷物数なし',
    no_departure: '出発時刻なし',
    class_unsupported: '車両区分が対象外（Nursery/その他）',
    class_mixed: '車両区分が混在',
    cycle_mixed: 'Cycleが混在',
    no_experience_data: '経験値データ未登録',
    no_area_info: 'エリア情報なし',
    single_unit_group: '同条件の入替相手なし',
    identity_conflict: 'ドライバー識別が不整合（ID / TransportID が食い違う）',
    area_data_insufficient: 'エリア経験データ不足（対象エリアが経験DBに存在しない）',
  });

  /** 制約の種別ラベル（要手動確認の表示に使う） */
  var CONSTRAINT_LABELS = Object.freeze({
    vehicle: '車両区分（Standard/Bike）',
    cycle: 'Cycle',
    arrival: '着車・出発時間',
    duty_limit: '稼働上限',
    affiliation: '配送パートナー所属',
    time_window: '時間指定リスク',
    end_extension: '個人の終了時刻延長（算出不可）',
  });

  // ===== 数値・時刻・氏名ユーティリティ =====

  /**
   * 配送能力(個/h)の検証。補完は行わない。
   * @returns {{ok:boolean, value:(number|null), reason:string}}
   */
  function sanitizeCapability(v) {
    if (v === null || v === undefined) return { ok: false, value: null, reason: 'missing' };
    var n;
    if (typeof v === 'number') {
      n = v;
    } else if (typeof v === 'string') {
      var s = v.trim();
      if (s === '') return { ok: false, value: null, reason: 'empty' };
      if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return { ok: false, value: null, reason: 'not_numeric' };
      n = Number(s);
    } else {
      return { ok: false, value: null, reason: 'not_numeric' };
    }
    if (n !== n) return { ok: false, value: null, reason: 'nan' };
    if (!isFinite(n)) return { ok: false, value: null, reason: 'infinite' };
    if (n <= 0) return { ok: false, value: null, reason: 'non_positive' };
    return { ok: true, value: n, reason: '' };
  }

  function finiteOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function parseHM(raw) {
    if (raw === null || raw === undefined) return null;
    var m = String(raw).match(/(\d{1,2}):(\d{2})/);
    if (!m) return null;
    var h = Number(m[1]);
    var mi = Number(m[2]);
    if (h > 47 || mi > 59) return null;
    return h * 60 + mi;
  }

  function formatHM(minutes) {
    if (minutes === null || minutes === undefined || !isFinite(minutes)) return null;
    var n = Math.round(minutes);
    if (n < 0) n = 0;
    var h = Math.floor(n / 60);
    var m = n % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  /** 氏名の表示用整形。空白の正規化と「姓名の丸ごと繰り返し」の除去（二重表示対策） */
  function cleanDisplayName(name) {
    var s = String(name === null || name === undefined ? '' : name)
      .replace(/[\s　]+/g, ' ')
      .trim();
    if (!s) return '';
    var tokens = s.split(' ');
    if (tokens.length >= 2 && tokens.length % 2 === 0) {
      var half = tokens.length / 2;
      if (tokens.slice(0, half).join(' ') === tokens.slice(half).join(' ')) return tokens.slice(0, half).join(' ');
    }
    if (tokens.length === 1 && s.length >= 4 && s.length % 2 === 0) {
      var h2 = s.length / 2;
      if (s.slice(0, h2) === s.slice(h2)) return s.slice(0, h2);
    }
    return s;
  }

  function normalizeNameKey(name) {
    var s = cleanDisplayName(name);
    if (typeof s.normalize === 'function') s = s.normalize('NFKC');
    s = s.toLowerCase();
    // 姓名反転（"和香 安田" と "安田 和香"）は別人の可能性があるため、氏名だけでは統合しない。
    // 同一人物の別表記はドライバーID / TransportID で結び付ける（呼び出し側が同一記録に同じIDを付与する）。
    return s.split(' ').filter(Boolean).join('');
  }

  /** 同一人物の識別。ドライバーID → TransportID → 正規化氏名 の優先順 */
  function driverIdentityKey(ref) {
    if (!ref) return '';
    var id = ref.driverId !== null && ref.driverId !== undefined ? String(ref.driverId).trim() : '';
    if (id) return 'id:' + id;
    var tid = ref.transportId !== null && ref.transportId !== undefined ? String(ref.transportId).trim() : '';
    if (tid) return 'tid:' + tid.toUpperCase();
    var nk = normalizeNameKey(ref.name || ref.displayName);
    return nk ? 'name:' + nk : '';
  }

  function vehicleClassOf(serviceType) {
    var s = String(serviceType || '');
    if (s.indexOf('Biker') >= 0 || s.indexOf('Bike') >= 0) return 'Biker';
    if (s.indexOf('Standard') >= 0) return 'Standard';
    if (s.indexOf('Nursery') >= 0) return 'Nursery';
    return 'other';
  }

  function cycleKeyOf(routeCode) {
    var m = String(routeCode || '').match(/^[A-Za-z]+/);
    return m ? m[0].toUpperCase() : '';
  }

  function mergeConfig(options) {
    var cfg = {};
    var k;
    for (k in DEFAULT_CONFIG) cfg[k] = DEFAULT_CONFIG[k];
    var o = (options && options.config) || {};
    for (k in o) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG, k) && o[k] !== undefined && o[k] !== null) cfg[k] = o[k];
    }
    var minImp = Number(cfg.MIN_IMPROVEMENT_MINUTES);
    cfg.MIN_IMPROVEMENT_MINUTES = isFinite(minImp) && minImp >= 0 ? minImp : DEFAULT_CONFIG.MIN_IMPROVEMENT_MINUTES;
    return cfg;
  }

  // ===== 配送時間モデル（能力ベース） =====

  /** index.html calculateEndTime と同じ能力補正（能力値が低いほど上乗せ） */
  function adjustCapability(cap) {
    if (cap >= 30) return cap;
    if (cap >= 25) return cap + 1;
    if (cap >= 20) return cap + 2.5;
    if (cap >= 15) return cap + 3;
    if (cap >= 10) return cap + 3.5;
    if (cap >= 5) return cap + 4;
    return cap;
  }

  /** 荷物数。ダッシュボードの終了予測(calculateEndTime)と同じく 全目的地 を優先する */
  function routeWorkload(route) {
    var all = finiteOrNull(route && route.allDestinations);
    if (all !== null && all > 0) return all;
    var tot = finiteOrNull(route && route.totalDeliveries);
    return tot !== null && tot > 0 ? tot : 0;
  }

  function routeParts(route, cfg) {
    var dep = parseHM(route && route.departure);
    var out = finiteOrNull(route && route.travelOutbound);
    var ret = finiteOrNull(route && route.travelReturn);
    return {
      dep: dep,
      out: out !== null ? out : cfg.DEFAULT_TRAVEL_OUTBOUND,
      ret: ret !== null ? ret : cfg.DEFAULT_TRAVEL_RETURN,
    };
  }

  /**
   * コース群を能力capで担当した場合の配送時間モデル。算出不可なら null。
   * 終了 = 出発 + 積込 + 往路 + 配送(荷物/補正後能力) + 復路
   * 複数コース(Biker)は 荷物数合計・往路復路は最大値・出発は最早。
   */
  function modelRoutes(routes, cap, cfg, packagesOverride) {
    var c = sanitizeCapability(cap);
    if (!c.ok || !routes || !routes.length) return null;
    var pkgs = 0;
    var dep = null;
    var out = 0;
    var ret = 0;
    for (var i = 0; i < routes.length; i++) {
      var p = routeParts(routes[i], cfg);
      if (p.dep === null) return null;
      dep = dep === null ? p.dep : Math.min(dep, p.dep);
      out = Math.max(out, p.out);
      ret = Math.max(ret, p.ret);
      pkgs += routeWorkload(routes[i]);
    }
    if (packagesOverride !== undefined && packagesOverride !== null) pkgs = packagesOverride;
    if (!(pkgs > 0)) return null;
    var adj = adjustCapability(c.value);
    if (!(adj > 0)) return null;
    var delivery = (pkgs / adj) * 60;
    if (!isFinite(delivery)) return null;
    return {
      packages: pkgs,
      deliveryMinutes: delivery,
      endMinutes: dep + cfg.LOADING_MINUTES + out + delivery + ret,
    };
  }

  // ===== 時間指定リスク =====

  /**
   * 時間指定荷物の到着見込みと締切の比較（参考）。到着 = 出発+積込+往路+配送*(stop/最大stop)
   * windows: [{stop:number|null, endMin:number}]
   * @returns {{evaluable:boolean, windows:number, late:number, caution:number, level:string}}
   */
  function timeWindowRisk(route, cap, cfg) {
    var wins = (route && route.timeWindows) || [];
    if (!wins.length) return { evaluable: true, windows: 0, late: 0, caution: 0, level: 'none' };
    var m = modelRoutes([route], cap, cfg);
    if (!m) return { evaluable: false, windows: wins.length, late: 0, caution: 0, level: 'unknown' };
    var maxStop = finiteOrNull(route.stops);
    var i;
    for (i = 0; i < wins.length; i++) {
      var s = finiteOrNull(wins[i].stop);
      if (s !== null && (maxStop === null || s > maxStop)) maxStop = s;
    }
    if (!(maxStop > 0)) return { evaluable: false, windows: wins.length, late: 0, caution: 0, level: 'unknown' };
    var p = routeParts(route, cfg);
    var late = 0;
    var caution = 0;
    for (i = 0; i < wins.length; i++) {
      var st = finiteOrNull(wins[i].stop);
      var end = finiteOrNull(wins[i].endMin);
      if (st === null || end === null) return { evaluable: false, windows: wins.length, late: 0, caution: 0, level: 'unknown' };
      var arrival = p.dep + cfg.LOADING_MINUTES + p.out + (st / maxStop) * m.deliveryMinutes;
      if (arrival > end) late++;
      else if (end - arrival < cfg.TIME_WINDOW_CAUTION_MINUTES) caution++;
    }
    return {
      evaluable: true,
      windows: wins.length,
      late: late,
      caution: caution,
      level: late > 0 ? 'high' : caution > 0 ? 'caution' : 'low',
    };
  }

  function unitTimeWindowRisk(routes, cap, cfg) {
    var agg = { evaluable: true, windows: 0, late: 0, caution: 0, level: 'none' };
    for (var i = 0; i < routes.length; i++) {
      var r = timeWindowRisk(routes[i], cap, cfg);
      agg.windows += r.windows;
      agg.late += r.late;
      agg.caution += r.caution;
      if (!r.evaluable) agg.evaluable = false;
    }
    if (!agg.windows) agg.level = 'none';
    else if (!agg.evaluable) agg.level = 'unknown';
    else agg.level = agg.late > 0 ? 'high' : agg.caution > 0 ? 'caution' : 'low';
    return agg;
  }

  // ===== ユニット化（ドライバー単位でコースをまとめる） =====

  /**
   * 同一TransportIDに複数の識別キー、または同一ドライバーIDに複数のTransportIDが対応する場合は、
   * 別人の誤統合・同一人物の分裂の可能性があるため、該当ドライバーを最適化から除外する（要確認）。
   */
  function detectIdentityConflicts(routes) {
    var tidToKeys = {};
    var idToTids = {};
    (routes || []).forEach(function (r) {
      if (!r || !r.driver) return;
      var key = driverIdentityKey(r.driver);
      var tid = r.driver.transportId ? String(r.driver.transportId).trim().toUpperCase() : '';
      var id = r.driver.driverId !== null && r.driver.driverId !== undefined ? String(r.driver.driverId).trim() : '';
      if (tid && key) {
        tidToKeys[tid] = tidToKeys[tid] || {};
        tidToKeys[tid][key] = true;
      }
      if (id && tid) {
        idToTids[id] = idToTids[id] || {};
        idToTids[id][tid] = true;
      }
    });
    var bad = {};
    Object.keys(tidToKeys).forEach(function (tid) {
      var keys = Object.keys(tidToKeys[tid]);
      if (keys.length > 1) keys.forEach(function (k) { bad[k] = true; });
    });
    Object.keys(idToTids).forEach(function (id) {
      if (Object.keys(idToTids[id]).length > 1) bad['id:' + id] = true;
    });
    return bad;
  }

  // ===== 制約チェック（実データがある項目のみ判定。無い項目は「未確認」として返す） =====

  function cycleNumberOf(cycleKey) {
    if (cycleKey === 'DCX') return 1;
    if (cycleKey === 'DMX') return 2;
    return null;
  }

  function hasNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  /**
   * ドライバーが対象ユニット（コース）を担当する場合の制約。
   * violations: データで違反が確定したもの（提案しない） / unknowns: 判定に必要なデータが無い（要手動確認）
   * newEndMinutes: 担当後の終了予測（稼働上限の判定用。算出不可は null）
   */
  function checkDriverMove(driver, target, newEndMinutes) {
    var v = [];
    var u = [];
    var d = driver || {};
    if (d.vehicleClass !== 'Biker' && d.vehicleClass !== 'Standard') u.push('vehicle');
    else if (d.vehicleClass !== target.vehicleClass) v.push('vehicle');
    var cn = cycleNumberOf(target.cycleKey);
    if (cn === null || !Array.isArray(d.cycles)) u.push('cycle');
    else if (d.cycles.indexOf(cn) < 0) v.push('cycle');
    if (!hasNum(d.arrivalMinutes) || target.departure === null) u.push('arrival');
    else if (d.arrivalMinutes > target.departure) v.push('arrival');
    if (!hasNum(d.dutyLimitEndMinutes)) u.push('duty_limit');
    else if (!hasNum(newEndMinutes)) u.push('duty_limit');
    else if (newEndMinutes > d.dutyLimitEndMinutes) v.push('duty_limit');
    return { violations: v, unknowns: u };
  }

  /** 入替・再配置に関わる全員の所属が判明し、かつ同一なら確認済み。それ以外は要手動確認（所属間ルールが未定義のため断定しない） */
  function checkAffiliation(drivers) {
    var set = {};
    var missing = false;
    drivers.forEach(function (d) {
      var a = d && d.affiliation ? String(d.affiliation).trim() : '';
      if (!a) missing = true;
      else set[a] = true;
    });
    return missing || Object.keys(set).length !== 1 ? ['affiliation'] : [];
  }

  function uniqueCodes(list) {
    var seen = {};
    return list.filter(function (c) {
      if (seen[c]) return false;
      seen[c] = true;
      return true;
    });
  }

  function toUnconfirmed(codes) {
    return uniqueCodes(codes).map(function (c) {
      return { code: c, label: CONSTRAINT_LABELS[c] || c };
    });
  }

  /**
   * 個人の終了時刻延長（分）: driverUnit が targetUnit のコースを担当した場合の終了予測 − 自分の現在の終了予測。
   * 算出できない場合は null（上限内とみなさない → 呼び出し側で「算出不可・要手動確認」）。
   */
  function endExtensionOf(driverUnit, targetUnit, cfg) {
    if (!driverUnit || !targetUnit || !driverUnit.cap || !driverUnit.cap.ok) return null;
    var cur = modelRoutes(driverUnit.routes, driverUnit.cap.value, cfg);
    var nxt = modelRoutes(targetUnit.routes, driverUnit.cap.value, cfg);
    if (!cur || !nxt) return null;
    return round(nxt.endMinutes) - round(cur.endMinutes);
  }

  function extensionLimit(cfg) {
    var v = Number(cfg.MAX_END_EXTENSION_MINUTES);
    return isFinite(v) && v >= 0 ? v : 30;
  }

  /** 時間指定リスクの悪化判定用スカラー（遅延見込みを要注意より重くする） */
  function twScore(r) {
    return r.late * 1000 + r.caution;
  }

  /**
   * routes[]: {routeCode, serviceType, totalDeliveries, allDestinations, departure, travelOutbound,
   *            travelReturn, stops, areas:[{label,count}], timeWindows, driver:{name,driverId,transportId,capability}}
   * 同一ドライバー(識別キー)のコースを1ユニットにまとめる。Biker は1人2コース等を維持する。
   */
  function buildUnits(routes, cfg) {
    var byKey = {};
    var order = [];
    var excluded = [];
    (routes || []).forEach(function (r) {
      if (!r || !r.routeCode) return;
      var key = driverIdentityKey(r.driver);
      if (!key) {
        excluded.push({ routeCodes: [r.routeCode], driverName: '', reason: 'no_driver' });
        return;
      }
      if (!byKey[key]) {
        byKey[key] = { key: key, driver: r.driver, routes: [] };
        order.push(key);
      }
      byKey[key].routes.push(r);
    });
    order.sort();
    var conflicts = detectIdentityConflicts(routes);
    var units = order.map(function (k) {
      var u = byKey[k];
      u.identityConflict = !!conflicts[k];
      u.routes.sort(function (a, b) {
        return String(a.routeCode).localeCompare(String(b.routeCode));
      });
      u.routeCodes = u.routes.map(function (r) {
        return r.routeCode;
      });
      u.driverName = cleanDisplayName(u.driver.displayName || u.driver.name);
      var classes = {};
      var cycles = {};
      var deps = [];
      u.routes.forEach(function (r) {
        classes[vehicleClassOf(r.serviceType)] = true;
        cycles[cycleKeyOf(r.routeCode)] = true;
        var d = parseHM(r.departure);
        if (d !== null) deps.push(d);
      });
      var cl = Object.keys(classes);
      u.vehicleClass = cl.length === 1 ? cl[0] : 'mixed';
      var cy = Object.keys(cycles).sort();
      u.cycleKey = cy.join('+');
      u.cycleMixed = cy.length > 1;
      u.departure = deps.length === u.routes.length ? Math.min.apply(null, deps) : null;
      u.packages = u.routes.reduce(function (s, r) {
        return s + routeWorkload(r);
      }, 0);
      u.cap = sanitizeCapability(u.driver.capability);
      return u;
    });
    return { units: units, excluded: excluded };
  }

  function excludedEntry(unit, reason) {
    return {
      driverName: unit.driverName,
      routeCodes: unit.routeCodes,
      reason: reason,
      reasonLabel: REASON_LABELS[reason] || reason,
    };
  }

  function pairCompatible(a, b, cfg) {
    if (a.vehicleClass !== b.vehicleClass) return false;
    if (cfg.REQUIRE_SAME_CYCLE && a.cycleKey !== b.cycleKey) return false;
    if (a.departure === null || b.departure === null) return false;
    return Math.abs(a.departure - b.departure) <= cfg.TIME_SLOT_MINUTES;
  }

  function sideBefore(unit, cfg) {
    var m = modelRoutes(unit.routes, unit.cap.value, cfg);
    return m;
  }

  function round(n) {
    return Math.round(n);
  }

  // ===== 能力ベース最適化 =====

  /**
   * @param {{routes:Array}} input
   * @param {{config:Object, distanceKm:function(string,string):(number|null)}} options
   */
  function buildCapabilityPlan(input, options) {
    options = options || {};
    var cfg = mergeConfig(options);
    var built = buildUnits((input && input.routes) || [], cfg);
    var units = built.units;
    var excluded = built.excluded.map(function (e) {
      e.reasonLabel = REASON_LABELS[e.reason];
      return e;
    });
    var eligible = [];

    units.forEach(function (u) {
      if (u.identityConflict) return excluded.push(excludedEntry(u, 'identity_conflict'));
      if (u.vehicleClass === 'mixed') return excluded.push(excludedEntry(u, 'class_mixed'));
      if (u.vehicleClass !== 'Biker' && u.vehicleClass !== 'Standard') return excluded.push(excludedEntry(u, 'class_unsupported'));
      if (u.cycleMixed && cfg.REQUIRE_SAME_CYCLE) return excluded.push(excludedEntry(u, 'cycle_mixed'));
      if (u.departure === null) return excluded.push(excludedEntry(u, 'no_departure'));
      if (!(u.packages > 0)) return excluded.push(excludedEntry(u, 'no_workload'));
      if (!u.cap.ok) {
        var e = excludedEntry(u, 'capability_insufficient');
        e.detail = u.cap.reason;
        return excluded.push(e);
      }
      u.before = sideBefore(u, cfg);
      if (!u.before) return excluded.push(excludedEntry(u, 'no_workload'));
      u.twBefore = unitTimeWindowRisk(u.routes, u.cap.value, cfg);
      eligible.push(u);
    });

    var rejected = { vehicle_or_slot: 0, below_threshold: 0, final_finish_worse: 0, time_window_worse: 0, constraint_violation: 0, extension_exceeded: 0 };
    var candidates = [];

    for (var i = 0; i < eligible.length; i++) {
      for (var j = i + 1; j < eligible.length; j++) {
        var A = eligible[i];
        var B = eligible[j];
        if (A.key === B.key) continue;
        if (!pairCompatible(A, B, cfg)) {
          rejected.vehicle_or_slot++;
          continue;
        }
        var aOnB = modelRoutes(B.routes, A.cap.value, cfg);
        var bOnA = modelRoutes(A.routes, B.cap.value, cfg);
        if (!aOnB || !bOnA) continue;
        // 個人の終了時刻延長上限: 2名のうち1名でも超えれば採用しない（上限ちょうどは可）
        var extA = round(aOnB.endMinutes) - round(A.before.endMinutes);
        var extB = round(bOnA.endMinutes) - round(B.before.endMinutes);
        if (extA > extensionLimit(cfg) || extB > extensionLimit(cfg)) {
          rejected.extension_exceeded++;
          continue;
        }
        var worsenA = aOnB.endMinutes - A.before.endMinutes;
        var worsenB = bOnA.endMinutes - B.before.endMinutes;
        // 合計配送時間の短縮（積込・往復移動はコース側属性のため入替で不変 → 終了時刻の合計短縮と一致）
        var total = round(A.before.deliveryMinutes + B.before.deliveryMinutes - aOnB.deliveryMinutes - bOnA.deliveryMinutes);
        var finalBefore = Math.max(A.before.endMinutes, B.before.endMinutes);
        var finalAfter = Math.max(aOnB.endMinutes, bOnA.endMinutes);
        var finalImp = round(finalBefore) - round(finalAfter);
        // 採否条件（原則）:
        //  1) 合計配送時間が設定値以上改善  2) 最終終了時刻が悪化しない
        //  3) 個別ドライバーの稼働上限を超えない  4) 時間指定リスクが悪化しない
        // 判定に必要なデータが無い項目は却下せず「要手動確認」として提案に付記する。
        if (total < cfg.MIN_IMPROVEMENT_MINUTES) {
          rejected.below_threshold++;
          continue;
        }
        if (finalImp < 0) {
          rejected.final_finish_worse++;
          continue;
        }
        var twA = unitTimeWindowRisk(B.routes, A.cap.value, cfg); // AがBのコースを担当
        var twB = unitTimeWindowRisk(A.routes, B.cap.value, cfg);
        var twEval = twA.evaluable && twB.evaluable && A.twBefore.evaluable && B.twBefore.evaluable;
        var lateBefore = A.twBefore.late + B.twBefore.late;
        var cautionBefore = A.twBefore.caution + B.twBefore.caution;
        if (twEval && twScore({ late: twA.late + twB.late, caution: twA.caution + twB.caution }) > twScore({ late: lateBefore, caution: cautionBefore })) {
          rejected.time_window_worse++;
          continue;
        }
        var chA = checkDriverMove(A.driver, B, aOnB.endMinutes);
        var chB = checkDriverMove(B.driver, A, bOnA.endMinutes);
        if (chA.violations.length || chB.violations.length) {
          rejected.constraint_violation++;
          continue;
        }
        var unknownCodes = chA.unknowns.concat(chB.unknowns, checkAffiliation([A.driver, B.driver]));
        if (!twEval && (A.twBefore.windows || B.twBefore.windows)) unknownCodes.push('time_window');
        candidates.push({
          type: 'swap',
          maxEndExtensionMinutes: Math.max(0, extA, extB),
          extensionLimitMinutes: extensionLimit(cfg),
          totalImprovementMinutes: total,
          finalFinishImprovementMinutes: finalImp,
          finalFinishBefore: formatHM(finalBefore),
          finalFinishAfter: formatHM(finalAfter),
          totalDeliveryBeforeMinutes: round(A.before.deliveryMinutes + B.before.deliveryMinutes),
          totalDeliveryAfterMinutes: round(aOnB.deliveryMinutes + bOnA.deliveryMinutes),
          sides: [
            makeSwapSide(A, B, aOnB),
            makeSwapSide(B, A, bOnA),
          ],
          timeWindowRisk: {
            before: { late: lateBefore, caution: cautionBefore },
            after: {
              evaluable: twEval,
              late: twA.late + twB.late,
              caution: twA.caution + twB.caution,
            },
          },
          unconfirmed: toUnconfirmed(unknownCodes),
          constraintStatus: unknownCodes.length ? 'manual_check' : 'confirmed',
          worsenWarning:
            Math.max(worsenA, worsenB) >= cfg.WORSEN_WARNING_MINUTES
              ? '一方のコースの終了予測が' + cfg.WORSEN_WARNING_MINUTES + '分以上遅くなります（最終終了時刻は短縮）'
              : '',
          driverKeys: [A.key, B.key],
          routeCodes: A.routeCodes.concat(B.routeCodes),
        });
      }
    }

    if (cfg.FOLLOW_ENABLED) {
      followCandidates(eligible, cfg, options, rejected).forEach(function (c) {
        candidates.push(c);
      });
    }

    candidates.sort(compareCandidates);
    candidates.forEach(function (c, idx) {
      c.id = 'C' + (idx + 1);
    });

    // 同時実行プラン: ドライバー・コースの重複を禁止（貪欲法・決定的）
    var usedDrivers = {};
    var usedRoutes = {};
    var plan = [];
    candidates.forEach(function (c) {
      c.inPlan = false;
      if (plan.length >= cfg.MAX_PLAN_ACTIONS) return;
      var clash = c.driverKeys.some(function (k) {
        return usedDrivers[k];
      }) || c.routeCodes.some(function (rc) {
        return usedRoutes[rc];
      });
      if (clash) return;
      c.driverKeys.forEach(function (k) {
        usedDrivers[k] = true;
      });
      c.routeCodes.forEach(function (rc) {
        usedRoutes[rc] = true;
      });
      c.inPlan = true;
      plan.push(c);
    });

    return {
      mode: 'capability',
      config: cfg,
      candidates: candidates,
      plan: {
        actions: plan,
        actionCount: plan.length,
        // 合計配送時間の短縮（プラン内の全アクションの合算）と、プラン内で最も大きい最終終了の短縮
        totalImprovementMinutes: plan.reduce(function (s, c) {
          return s + c.totalImprovementMinutes;
        }, 0),
        maxFinalFinishImprovementMinutes: plan.reduce(function (m, c) {
          return Math.max(m, c.finalFinishImprovementMinutes);
        }, 0),
      },
      excluded: excluded,
      rejectedCounts: rejected,
      summary: {
        unitCount: units.length,
        evaluableCount: eligible.length,
        capabilityInsufficientCount: excluded.filter(function (e) {
          return e.reason === 'capability_insufficient';
        }).length,
        excludedCount: excluded.length,
        candidateCount: candidates.length,
        planActionCount: plan.length,
        manualCheckCandidateCount: candidates.filter(function (c) {
          return c.constraintStatus === 'manual_check';
        }).length,
        manualCheckPlanActionCount: plan.filter(function (c) {
          return c.constraintStatus === 'manual_check';
        }).length,
      },
    };
  }

  function compareCandidates(a, b) {
    if (b.finalFinishImprovementMinutes !== a.finalFinishImprovementMinutes) {
      return b.finalFinishImprovementMinutes - a.finalFinishImprovementMinutes;
    }
    if (b.totalImprovementMinutes !== a.totalImprovementMinutes) return b.totalImprovementMinutes - a.totalImprovementMinutes;
    var ka = a.routeCodes.join('+');
    var kb = b.routeCodes.join('+');
    return ka < kb ? -1 : ka > kb ? 1 : a.type < b.type ? -1 : a.type > b.type ? 1 : 0;
  }

  function makeSwapSide(unit, partner, afterModel) {
    var before = unit.before;
    return {
      driverName: unit.driverName,
      driverKey: unit.key,
      capability: unit.cap.value,
      fromRouteCodes: unit.routeCodes,
      toRouteCodes: partner.routeCodes,
      beforeEnd: formatHM(before.endMinutes),
      afterEnd: formatHM(afterModel.endMinutes),
      endDeltaMinutes: round(before.endMinutes) - round(afterModel.endMinutes), // 正=短縮
      beforeDeliveryMinutes: round(before.deliveryMinutes),
      afterDeliveryMinutes: round(afterModel.deliveryMinutes),
      beforePackages: before.packages,
      afterPackages: afterModel.packages,
    };
  }

  function followCandidates(eligible, cfg, options, rejected) {
    var out = [];
    if (!eligible.length) return out;
    var avg =
      eligible.reduce(function (s, u) {
        return s + u.before.endMinutes;
      }, 0) / eligible.length;
    var heavies = eligible.filter(function (u) {
      return u.before.endMinutes > avg + cfg.FOLLOW_HEAVY_OVER_AVG_MIN;
    });
    var lights = eligible.filter(function (u) {
      return u.before.endMinutes < avg - cfg.FOLLOW_LIGHT_UNDER_AVG_MIN;
    });
    heavies.forEach(function (H) {
      lights.forEach(function (L) {
        if (H.key === L.key || !pairCompatible(H, L, cfg)) return;
        var spare = avg - L.before.endMinutes;
        if (spare < cfg.FOLLOW_MIN_SPARE_MIN) return;
        var take = Math.floor(adjustCapability(L.cap.value) * (spare / 60));
        take = Math.min(take, Math.floor(H.packages * cfg.FOLLOW_MAX_SHARE));
        if (take < cfg.FOLLOW_MIN_PACKAGES) return;
        var hAfter = modelRoutes(H.routes, H.cap.value, cfg, H.packages - take);
        var lAfter = modelRoutes(L.routes, L.cap.value, cfg, L.packages + take);
        if (!hAfter || !lAfter) return;
        // 近接性: 距離が取得でき、かつ遠い場合は提案しない
        if (typeof options.distanceKm === 'function') {
          var d = options.distanceKm(H.routeCodes[0], L.routeCodes[0]);
          if (typeof d === 'number' && isFinite(d) && d > cfg.FOLLOW_MAX_DISTANCE_KM) return;
        }
        var finalBefore = Math.max(H.before.endMinutes, L.before.endMinutes);
        var finalAfter = Math.max(hAfter.endMinutes, lAfter.endMinutes);
        var imp = round(finalBefore) - round(finalAfter);
        var totalDelta = round(H.before.deliveryMinutes + L.before.deliveryMinutes) - round(hAfter.deliveryMinutes + lAfter.deliveryMinutes);
        // 個人負担の上限: フォローする側の終了予測の延長が上限を超える提案は、全体の最終終了が改善しても採用しない
        var followerExtension = round(lAfter.endMinutes) - round(L.before.endMinutes);
        var heavyExtension = round(hAfter.endMinutes) - round(H.before.endMinutes);
        if (followerExtension > extensionLimit(cfg) || heavyExtension > extensionLimit(cfg)) {
          rejected.extension_exceeded++;
          return;
        }
        // スワップと同じ原則: 合計配送時間が設定値以上改善・最終終了が悪化しない・稼働上限・時間指定
        if (totalDelta < cfg.MIN_IMPROVEMENT_MINUTES) {
          rejected.below_threshold++;
          return;
        }
        if (imp < 0) {
          rejected.final_finish_worse++;
          return;
        }
        var chH = checkDriverMove(H.driver, H, hAfter.endMinutes);
        var chL = checkDriverMove(L.driver, L, lAfter.endMinutes);
        // 担当コースは変わらないため、車両区分・Cycle・着車の確認は不要（稼働上限のみ判定対象）
        if (chH.violations.indexOf('duty_limit') >= 0 || chL.violations.indexOf('duty_limit') >= 0) {
          rejected.constraint_violation++;
          return;
        }
        var followUnknown = chH.unknowns.concat(chL.unknowns).filter(function (c) {
          return c === 'duty_limit';
        });
        followUnknown = followUnknown.concat(checkAffiliation([H.driver, L.driver]));
        if (H.twBefore.windows || L.twBefore.windows) followUnknown.push('time_window'); // 荷物の一部移動後の時間指定は算出できない
        out.push({
          type: 'follow',
          totalImprovementMinutes: totalDelta,
          finalFinishImprovementMinutes: imp,
          unconfirmed: toUnconfirmed(followUnknown),
          constraintStatus: followUnknown.length ? 'manual_check' : 'confirmed',
          finalFinishBefore: formatHM(finalBefore),
          finalFinishAfter: formatHM(finalAfter),
          totalDeliveryBeforeMinutes: round(H.before.deliveryMinutes + L.before.deliveryMinutes),
          totalDeliveryAfterMinutes: round(hAfter.deliveryMinutes + lAfter.deliveryMinutes),
          packagesMoved: take,
          // 受け渡し時間・追加移動時間を算出できるデータ（受け渡し地点・所要時間）が現行システムに無いため、根拠のない値は設定しない
          additionalTimeIncluded: false,
          followerExtensionMinutes: followerExtension,
          maxEndExtensionMinutes: Math.max(0, followerExtension, heavyExtension),
          extensionLimitMinutes: extensionLimit(cfg),
          note: '追加所要時間（荷物の受け渡し・追加の移動）は含まれていない参考予測です。実際の終了はこれより遅くなる可能性があります',
          sides: [
            {
              driverName: H.driverName,
              driverKey: H.key,
              capability: H.cap.value,
              fromRouteCodes: H.routeCodes,
              toRouteCodes: H.routeCodes,
              role: 'heavy',
              beforeEnd: formatHM(H.before.endMinutes),
              afterEnd: formatHM(hAfter.endMinutes),
              endDeltaMinutes: round(H.before.endMinutes) - round(hAfter.endMinutes),
              beforeDeliveryMinutes: round(H.before.deliveryMinutes),
              afterDeliveryMinutes: round(hAfter.deliveryMinutes),
              beforePackages: H.packages,
              afterPackages: H.packages - take,
            },
            {
              driverName: L.driverName,
              driverKey: L.key,
              capability: L.cap.value,
              fromRouteCodes: L.routeCodes,
              toRouteCodes: L.routeCodes,
              role: 'light',
              beforeEnd: formatHM(L.before.endMinutes),
              afterEnd: formatHM(lAfter.endMinutes),
              endDeltaMinutes: round(L.before.endMinutes) - round(lAfter.endMinutes),
              beforeDeliveryMinutes: round(L.before.deliveryMinutes),
              afterDeliveryMinutes: round(lAfter.deliveryMinutes),
              beforePackages: L.packages,
              afterPackages: L.packages + take,
            },
          ],
          timeWindowRisk: null,
          worsenWarning: '',
          driverKeys: [H.key, L.key],
          routeCodes: H.routeCodes.concat(L.routeCodes),
        });
      });
    });
    return out;
  }

  // ===== エリア経験値 =====

  function normalizeAreaToken(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/福岡市/g, '')
      .replace(/[・\s　]/g, '')
      .trim();
  }

  /** 経験DB(byTransportId[tid].areas)から対象エリアの記録を探す。完全一致を優先、次に部分一致（既存仕様） */
  function findAreaRecord(entry, label) {
    if (!entry || !entry.areas) return null;
    var target = normalizeAreaToken(label);
    if (!target) return null;
    var keys = Object.keys(entry.areas).sort();
    var i;
    for (i = 0; i < keys.length; i++) {
      var rec = entry.areas[keys[i]];
      if (normalizeAreaToken(rec.area || keys[i]) === target) return rec;
    }
    for (i = 0; i < keys.length; i++) {
      var rec2 = entry.areas[keys[i]];
      var n = normalizeAreaToken(rec2.area || keys[i]);
      if (n && (n.indexOf(target) >= 0 || target.indexOf(n) >= 0)) return rec2;
    }
    return null;
  }

  function lookupEntry(expDb, driver) {
    var tid = driver && driver.transportId !== null && driver.transportId !== undefined ? String(driver.transportId).trim() : '';
    if (!tid || !expDb || !expDb.byTransportId) return null;
    return expDb.byTransportId[tid] || null;
  }

  function dateOrdinal(iso) {
    var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return 0;
    return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
  }

  /** ユニットの重み付きエリア構成（件数の実データ。合計1に正規化） */
  function unitAreas(unit) {
    var counts = {};
    var labels = {};
    unit.routes.forEach(function (r) {
      (r.areas || []).forEach(function (a) {
        var label = a && a.label;
        var c = finiteOrNull(a && a.count);
        var key = normalizeAreaToken(label);
        if (!key) return;
        if (!(c > 0)) c = 1;
        counts[key] = (counts[key] || 0) + c;
        if (!labels[key]) labels[key] = label;
      });
    });
    var keys = Object.keys(counts).sort();
    var total = keys.reduce(function (s, k) {
      return s + counts[k];
    }, 0);
    return {
      total: total,
      list: keys
        .map(function (k) {
          return { label: labels[k], key: k, count: counts[k], weight: counts[k] / total };
        })
        .sort(function (a, b) {
          return b.weight - a.weight || (a.key < b.key ? -1 : 1);
        }),
    };
  }

  /** 経験DB全体に存在するエリア名（正規化）の索引。DBに無いエリアは「経験データ不足」であり「未経験」ではない */
  function buildAreaIndex(expDb) {
    var names = {};
    var by = (expDb && expDb.byTransportId) || {};
    Object.keys(by).forEach(function (tid) {
      var areas = (by[tid] && by[tid].areas) || {};
      Object.keys(areas).forEach(function (k) {
        var n = normalizeAreaToken((areas[k] && areas[k].area) || k);
        if (n) names[n] = true;
      });
    });
    return Object.keys(names);
  }

  function areaKnownInDb(index, label) {
    var t = normalizeAreaToken(label);
    if (!t) return false;
    for (var i = 0; i < index.length; i++) {
      if (index[i] === t || index[i].indexOf(t) >= 0 || t.indexOf(index[i]) >= 0) return true;
    }
    return false;
  }

  /**
   * ユニットのエリア構成から、経験DBに存在しないエリアを除いて重みを再正規化する。
   * 経験DBで評価できるエリアの割合が50%未満なら、そのコースは評価しない（データ不足）。
   */
  function prepareUnitAreas(unit, areaIndex) {
    var all = unitAreas(unit);
    var known = all.list.filter(function (a) {
      return areaKnownInDb(areaIndex, a.label);
    });
    var unknown = all.list.filter(function (a) {
      return !areaKnownInDb(areaIndex, a.label);
    });
    var knownShare = known.reduce(function (s, a) { return s + a.weight; }, 0);
    if (!known.length || knownShare < 0.5) {
      return { insufficient: !!all.list.length, areas: { total: 0, list: [] }, unknownAreas: unknown.map(function (a) { return a.label; }) };
    }
    var total = known.reduce(function (s, a) { return s + a.count; }, 0);
    return {
      insufficient: false,
      areas: {
        total: total,
        list: known.map(function (a) {
          return { label: a.label, key: a.key, count: a.count, weight: a.count / total };
        }),
      },
      unknownAreas: unknown.map(function (a) { return a.label; }),
    };
  }

  /**
   * ドライバーがユニットのエリア構成を担当した場合の経験値。
   * status: no_data（経験DBに登録なし）/ inexperienced（登録あり・対象エリア0日）/ experienced
   */
  function evaluateExperience(driver, areas, expDb, cfg) {
    var entry = lookupEntry(expDb, driver);
    if (!entry) return { status: 'no_data', weightedDays: null, weightedPackages: null, coverage: null, perArea: [], lastVisitDate: '' };
    var wd = 0;
    var wp = 0;
    var cov = 0;
    var last = '';
    var per = areas.list.map(function (a) {
      var rec = findAreaRecord(entry, a.label);
      var days = rec ? Math.max(0, finiteOrNull(rec.experienceDays) || 0) : 0;
      var pk = rec ? Math.max(0, finiteOrNull(rec.packages) || 0) : 0;
      var lv = rec && rec.lastVisitDate ? String(rec.lastVisitDate) : '';
      wd += a.weight * days;
      wp += a.weight * pk;
      if (days >= cfg.AREA_FIT_MIN_DAYS) cov += a.weight;
      if (lv > last) last = lv;
      return {
        label: a.label,
        weight: a.weight,
        days: days,
        status: days > 0 ? 'known' : 'zero_days',
        packages: pk,
        lastVisitDate: lv,
      };
    });
    var any = per.some(function (p) {
      return p.days > 0;
    });
    return {
      status: any ? 'experienced' : 'inexperienced',
      weightedDays: wd,
      weightedPackages: wp,
      coverage: cov,
      perArea: per,
      lastVisitDate: last,
    };
  }

  function experienceScore(ev) {
    // 主指標は加重経験日数。件数・直近訪問は同点時の安定化用の微小項
    return ev.weightedDays + 0.001 * Math.log(1 + ev.weightedPackages) + dateOrdinal(ev.lastVisitDate) * 1e-9;
  }

  // ===== 割当問題（ハンガリアン法・最小コスト） =====

  function hungarian(cost) {
    var n = cost.length;
    var INF = 1e18;
    var u = new Array(n + 1).fill(0);
    var v = new Array(n + 1).fill(0);
    var p = new Array(n + 1).fill(0);
    var way = new Array(n + 1).fill(0);
    for (var i = 1; i <= n; i++) {
      p[0] = i;
      var j0 = 0;
      var minv = new Array(n + 1).fill(INF);
      var used = new Array(n + 1).fill(false);
      do {
        used[j0] = true;
        var i0 = p[j0];
        var delta = INF;
        var j1 = 0;
        for (var j = 1; j <= n; j++) {
          if (used[j]) continue;
          var cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < minv[j]) {
            minv[j] = cur;
            way[j] = j0;
          }
          if (minv[j] < delta) {
            delta = minv[j];
            j1 = j;
          }
        }
        for (var jj = 0; jj <= n; jj++) {
          if (used[jj]) {
            u[p[jj]] += delta;
            v[jj] -= delta;
          } else {
            minv[jj] -= delta;
          }
        }
        j0 = j1;
      } while (p[j0] !== 0);
      do {
        var j2 = way[j0];
        p[j0] = p[j2];
        j0 = j2;
      } while (j0);
    }
    var assign = new Array(n);
    for (var c = 1; c <= n; c++) assign[p[c] - 1] = c - 1;
    return assign; // assign[driverIndex] = unitIndex
  }

  // ===== エリア経験値ベース最適化 =====

  /**
   * @param {{routes:Array, experienceDb:Object}} input
   */
  function buildAreaExperiencePlan(input, options) {
    options = options || {};
    var cfg = mergeConfig(options);
    var expDb = input && input.experienceDb;
    var built = buildUnits((input && input.routes) || [], cfg);
    var units = built.units;
    var excluded = built.excluded.map(function (e) {
      e.reasonLabel = REASON_LABELS[e.reason];
      return e;
    });
    var eligible = [];
    var BIG = 1e7; // 禁止辺のコスト（実スコア合計より十分大きく、浮動小数の精度を保てる大きさ）

    var areaIndex = buildAreaIndex(expDb);
    units.forEach(function (u) {
      if (u.identityConflict) return excluded.push(excludedEntry(u, 'identity_conflict'));
      if (u.vehicleClass === 'mixed') return excluded.push(excludedEntry(u, 'class_mixed'));
      if (u.vehicleClass !== 'Biker' && u.vehicleClass !== 'Standard') return excluded.push(excludedEntry(u, 'class_unsupported'));
      if (u.cycleMixed && cfg.REQUIRE_SAME_CYCLE) return excluded.push(excludedEntry(u, 'cycle_mixed'));
      var prep = prepareUnitAreas(u, areaIndex);
      u.areas = prep.areas;
      u.unknownAreas = prep.unknownAreas;
      if (!unitAreas(u).list.length) return excluded.push(excludedEntry(u, 'no_area_info'));
      if (prep.insufficient) return excluded.push(excludedEntry(u, 'area_data_insufficient'));
      u.current = evaluateExperience(u.driver, u.areas, expDb, cfg);
      if (u.current.status === 'no_data') return excluded.push(excludedEntry(u, 'no_experience_data'));
      eligible.push(u);
    });

    // グループ = 車両区分 × Cycle（維持する制約）。グループ内でのみ入れ替える
    var groups = {};
    eligible.forEach(function (u) {
      var g = u.vehicleClass + '|' + (cfg.REQUIRE_SAME_CYCLE ? u.cycleKey : '');
      (groups[g] = groups[g] || []).push(u);
    });

    var plans = [];
    var changes = {}; // unitKey -> {driverUnit(from) , toDriver}
    Object.keys(groups)
      .sort()
      .forEach(function (g) {
        var members = groups[g];
        if (members.length < 2) {
          members.forEach(function (u) {
            // 相手がいない場合は変更なし（除外ではなく対象内で維持）
            u.noPartner = true;
          });
          return;
        }
        var n = members.length;
        var ev = []; // ev[d][u]
        var cost = [];
        for (var d = 0; d < n; d++) {
          ev.push([]);
          cost.push([]);
          for (var t = 0; t < n; t++) {
            var e = d === t ? members[d].current : evaluateExperience(members[d].driver, members[t].areas, expDb, cfg);
            ev[d].push(e);
            cost[d].push(BIG);
          }
        }
        for (var d2 = 0; d2 < n; d2++) {
          for (var t2 = 0; t2 < n; t2++) {
            var ok = d2 === t2 || edgeFeasible(members[d2], members[t2], ev[d2][t2], ev[d2][d2], cfg);
            if (ok) cost[d2][t2] = -experienceScore(ev[d2][t2]) - (d2 === t2 ? 1e-7 : 0);
          }
        }
        var assign = hungarian(cost);
        var usesForbidden = assign.some(function (ti, di) {
          return cost[di][ti] >= BIG;
        });
        if (usesForbidden) return; // 実行可能な全体割当が得られない場合は無理に提案しない
        // 置換を巡回に分解し、改善幅が閾値以上の巡回のみ採用
        var seen = new Array(n).fill(false);
        for (var s = 0; s < n; s++) {
          if (seen[s] || assign[s] === s) {
            seen[s] = true;
            continue;
          }
          var cycle = [];
          var cur = s;
          while (!seen[cur]) {
            seen[cur] = true;
            cycle.push(cur);
            cur = assign[cur];
          }
          var gain = 0;
          cycle.forEach(function (di) {
            gain += ev[di][assign[di]].weightedDays - ev[di][di].weightedDays;
          });
          if (gain < cfg.AREA_MIN_GAIN_DAYS) continue;
          plans.push(makeAreaPlan(cycle, assign, members, ev, gain, cfg));
        }
      });

    plans.sort(function (a, b) {
      if (b.totalGainDays !== a.totalGainDays) return b.totalGainDays - a.totalGainDays;
      var ka = a.routeCodes.join('+');
      var kb = b.routeCodes.join('+');
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    plans.forEach(function (p, idx) {
      p.planId = 'E' + (idx + 1);
    });

    // 採用プランの割当（unitKey -> 新ドライバーユニットのkey）
    var newDriverOfUnit = {};
    plans.forEach(function (p) {
      p.members.forEach(function (m) {
        newDriverOfUnit[m.unitKey] = m.toDriverKey;
      });
    });

    var summary = buildAreaSummary(units, eligible, excluded, plans, newDriverOfUnit, expDb, cfg);
    summary.manualCheckPlanCount = plans.filter(function (p) {
      return p.constraintStatus === 'manual_check';
    }).length;
    summary.timeWorsenedPlanCount = plans.filter(function (p) {
      return p.timeImpact.evaluable && p.timeImpact.worsened;
    }).length;
    summary.timeUnevaluablePlanCount = plans.filter(function (p) {
      return !p.timeImpact.evaluable;
    }).length;
    return {
      mode: 'area',
      config: cfg,
      plans: plans,
      excluded: excluded,
      assignment: newDriverOfUnit,
      driverTable: buildDriverTable(eligible, newDriverOfUnit, expDb, cfg),
      summary: summary,
    };
  }

  /**
   * ドライバーごとの得意エリア（経験日数の上位）と、現在 / 推奨のコース・経験値。
   * 推奨が現在と同じ場合は「現状維持」。
   */
  function buildDriverTable(eligible, newDriverOfUnit, expDb, cfg) {
    var courseOfDriver = {};
    Object.keys(newDriverOfUnit).forEach(function (courseKey) {
      courseOfDriver[newDriverOfUnit[courseKey]] = courseKey;
    });
    var byKey = {};
    eligible.forEach(function (u) {
      byKey[u.key] = u;
    });
    return eligible
      .map(function (u) {
        var entry = lookupEntry(expDb, u.driver);
        var top = Object.keys((entry && entry.areas) || {})
          .map(function (k) {
            var r = entry.areas[k];
            return { label: r.area || k, days: Math.max(0, finiteOrNull(r.experienceDays) || 0) };
          })
          .filter(function (a) {
            return a.days > 0;
          })
          .sort(function (a, b) {
            return b.days - a.days || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
          })
          .slice(0, 3);
        var recKey = courseOfDriver[u.key] || u.key;
        var rec = byKey[recKey];
        var evRec = recKey === u.key ? u.current : evaluateExperience(u.driver, rec.areas, expDb, cfg);
        return {
          driverName: u.driverName,
          driverKey: u.key,
          topAreas: top,
          currentRoutes: u.routeCodes,
          currentArea: u.areas.list[0].label,
          currentWeightedDays: round1(u.current.weightedDays),
          recommendedRoutes: rec.routeCodes,
          recommendedArea: rec.areas.list[0].label,
          recommendedWeightedDays: round1(evRec.weightedDays),
          changed: recKey !== u.key,
        };
      })
      .sort(function (a, b) {
        return a.currentRoutes[0] < b.currentRoutes[0] ? -1 : a.currentRoutes[0] > b.currentRoutes[0] ? 1 : 0;
      });
  }

  function edgeFeasible(driverUnit, targetUnit, evNew, evCur, cfg) {
    if (!pairCompatible(driverUnit, targetUnit, cfg)) return false;
    if (evNew.status === 'no_data') return false;
    if (cfg.FORBID_NEW_INEXPERIENCE && evCur.weightedDays > 0 && evNew.weightedDays === 0) return false;
    // 実データで違反が確定する制約（車両区分・Cycle・着車/出発・稼働上限）は禁止。データ不足は禁止せず後段で「要手動確認」とする
    var m = driverUnit.cap.ok ? modelRoutes(targetUnit.routes, driverUnit.cap.value, cfg) : null;
    if (checkDriverMove(driverUnit.driver, targetUnit, m ? m.endMinutes : null).violations.length) return false;
    // 個人の終了時刻延長上限: 超過が確定する組み合わせは候補から除外（制約内で最適な割当を探索）。算出不可は除外せず後段で要手動確認
    var ext = endExtensionOf(driverUnit, targetUnit, cfg);
    if (ext !== null && ext > extensionLimit(cfg)) return false;
    // 時間指定: 能力が両方取得でき評価可能なら、リスク（遅延見込み・要注意）が悪化する割当は禁止
    if (driverUnit.cap.ok && targetUnit.cap.ok) {
      var now = unitTimeWindowRisk(targetUnit.routes, targetUnit.cap.value, cfg);
      var nxt = unitTimeWindowRisk(targetUnit.routes, driverUnit.cap.value, cfg);
      if (now.evaluable && nxt.evaluable && twScore(nxt) > twScore(now)) return false;
    }
    return true;
  }

  function makeAreaPlan(cycle, assign, members, ev, gain, cfgRef) {
    // cycle: ドライバー(=現ユニット)インデックスの巡回。ドライバーdiはユニットassign[di]へ移る
    var rows = cycle.map(function (di) {
      var ti = assign[di];
      var target = members[ti];
      var from = ev[ti][ti]; // コースの現担当者の経験
      var to = ev[di][ti]; // 推奨担当者の経験
      var primary = target.areas.list[0];
      var fromP = from.perArea[0];
      var toP = to.perArea[0];
      return {
        unitKey: target.key,
        routeCodes: target.routeCodes,
        areas: target.areas.list.map(function (a) {
          return { label: a.label, weight: a.weight };
        }),
        primaryArea: primary.label,
        currentDriver: members[ti].driverName,
        currentDriverKey: members[ti].key,
        currentExperience: summarizeExperience(from),
        currentPrimaryDays: fromP ? fromP.days : 0,
        toDriver: members[di].driverName,
        toDriverKey: members[di].key,
        toExperience: summarizeExperience(to),
        toPrimaryDays: toP ? toP.days : 0,
        gainDays: round1(to.weightedDays - from.weightedDays),
        inexperiencedAfter: to.status === 'inexperienced',
        unknownAreas: target.unknownAreas || [],
        timeImpact: memberTimeImpact(target, members[ti], members[di], cfgRef),
        driverEndExtensionMinutes: endExtensionOf(members[di], target, cfgRef),
        extensionLimitMinutes: extensionLimit(cfgRef),
        unconfirmedCodes: checkDriverMove(
          members[di].driver,
          target,
          (function () {
            var mm = members[di].cap.ok ? modelRoutes(target.routes, members[di].cap.value, cfgRef) : null;
            return mm ? mm.endMinutes : null;
          })()
        ).unknowns.concat(endExtensionOf(members[di], target, cfgRef) === null ? ['end_extension'] : []),
      };
    });
    rows.sort(function (a, b) {
      return a.routeCodes[0] < b.routeCodes[0] ? -1 : a.routeCodes[0] > b.routeCodes[0] ? 1 : 0;
    });
    var routeCodes = [];
    rows.forEach(function (r) {
      routeCodes = routeCodes.concat(r.routeCodes);
    });
    var unknownCodes = checkAffiliation(
      cycle.map(function (di) {
        return members[di].driver;
      })
    );
    rows.forEach(function (r) {
      unknownCodes = unknownCodes.concat(r.unconfirmedCodes);
      if (r.timeImpact.windowsUnconfirmed) unknownCodes.push('time_window');
      delete r.unconfirmedCodes;
    });
    return {
      kind: cycle.length === 2 ? 'swap' : 'rotation',
      driverCount: cycle.length,
      members: rows,
      routeCodes: routeCodes,
      totalGainDays: round1(gain),
      timeImpact: planTimeImpact(rows),
      // 個人の終了時刻延長: 1名でも算出不可なら null（上限内とみなさない）
      maxEndExtensionMinutes: rows.some(function (r) {
        return r.driverEndExtensionMinutes === null;
      })
        ? null
        : Math.max.apply(
            null,
            [0].concat(
              rows.map(function (r) {
                return r.driverEndExtensionMinutes;
              })
            )
          ),
      extensionLimitMinutes: extensionLimit(cfgRef),
      unconfirmed: toUnconfirmed(unknownCodes),
      constraintStatus: unknownCodes.length ? 'manual_check' : 'confirmed',
    };
  }

  /**
   * 経験値の改善とは独立に、ドライバー全体の配送能力で見た終了予測の変化（参考）。
   * 経験日数による時間短縮は見込まない。能力が取れない場合は算出不可（evaluable=false）。
   */
  function memberTimeImpact(target, curUnit, newUnit, cfg) {
    var tw = target.routes.some(function (r) {
      return r.timeWindows && r.timeWindows.length;
    });
    if (!curUnit.cap.ok || !newUnit.cap.ok) return { evaluable: false, windowsUnconfirmed: false };
    var before = modelRoutes(target.routes, curUnit.cap.value, cfg);
    var after = modelRoutes(target.routes, newUnit.cap.value, cfg);
    if (!before || !after) return { evaluable: false, windowsUnconfirmed: false };
    var rb = unitTimeWindowRisk(target.routes, curUnit.cap.value, cfg);
    var ra = unitTimeWindowRisk(target.routes, newUnit.cap.value, cfg);
    return {
      evaluable: true,
      beforeEnd: formatHM(before.endMinutes),
      afterEnd: formatHM(after.endMinutes),
      beforeEndMinutes: round(before.endMinutes),
      afterEndMinutes: round(after.endMinutes),
      endDeltaMinutes: round(before.endMinutes) - round(after.endMinutes), // 正=短縮 / 負=悪化
      beforeDeliveryMinutes: round(before.deliveryMinutes),
      afterDeliveryMinutes: round(after.deliveryMinutes),
      windowsUnconfirmed: tw && !(rb.evaluable && ra.evaluable),
    };
  }

  function planTimeImpact(rows) {
    if (!rows.length || rows.some(function (r) { return !r.timeImpact.evaluable; })) {
      return { evaluable: false, worsened: null };
    }
    var db = 0;
    var da = 0;
    var fb = null;
    var fa = null;
    var anyLater = false;
    rows.forEach(function (r) {
      var t = r.timeImpact;
      db += t.beforeDeliveryMinutes;
      da += t.afterDeliveryMinutes;
      fb = fb === null ? t.beforeEndMinutes : Math.max(fb, t.beforeEndMinutes);
      fa = fa === null ? t.afterEndMinutes : Math.max(fa, t.afterEndMinutes);
      if (t.afterEndMinutes > t.beforeEndMinutes) anyLater = true;
    });
    return {
      evaluable: true,
      totalDeliveryBeforeMinutes: db,
      totalDeliveryAfterMinutes: da,
      totalDeliveryDeltaMinutes: db - da, // 正=短縮
      finalEndBefore: formatHM(fb),
      finalEndAfter: formatHM(fa),
      finalEndDeltaMinutes: fb - fa,
      anyCourseLater: anyLater,
      worsened: fa > fb || da > db || anyLater,
    };
  }

  function round1(n) {
    return Math.round(n * 10) / 10;
  }

  function summarizeExperience(ev) {
    return {
      status: ev.status,
      weightedDays: ev.weightedDays === null ? null : round1(ev.weightedDays),
      perArea: ev.perArea.map(function (p) {
        return { label: p.label, weight: round1(p.weight * 100) / 100, days: p.days, status: p.status, lastVisitDate: p.lastVisitDate };
      }),
      lastVisitDate: ev.lastVisitDate,
    };
  }

  /** エリア適合率の算出（画面にも同文を表示する） */
  var AREA_FIT_DEFINITION =
    'エリア適合率 = Σ（各コースの「経験日数が基準日以上のエリア」が占める配送先件数割合 × そのコースの配送先件数）÷ Σ（対象コースの配送先件数）。' +
    '基準日は設定値 AREA_FIT_MIN_DAYS（既定3日）。経験値データ未登録のドライバーのコースは分母・分子とも除外。';

  function buildAreaSummary(units, eligible, excluded, plans, newDriverOfUnit, expDb, cfg) {
    var unitByKey = {};
    units.forEach(function (u) {
      unitByKey[u.key] = u;
    });
    // 現在
    var before = scenarioExperience(eligible, function (u) {
      return u.key;
    }, unitByKey, expDb, cfg);
    var after = scenarioExperience(eligible, function (u) {
      return newDriverOfUnit[u.key] || u.key;
    }, unitByKey, expDb, cfg);
    var driverCount = units.length;
    var withData = units.filter(function (u) {
      return !!lookupEntry(expDb, u.driver);
    }).length;
    var reasons = {};
    excluded.forEach(function (e) {
      reasons[e.reason] = reasons[e.reason] || { reason: e.reason, label: e.reasonLabel, drivers: 0 };
      reasons[e.reason].drivers++;
    });
    var changed = Object.keys(newDriverOfUnit).length;
    return {
      targetCourseCount: eligible.reduce(function (s, u) {
        return s + u.routes.length;
      }, 0),
      targetDriverCount: eligible.length,
      totalDriverCount: driverCount,
      experienceDataCoverage: driverCount ? withData / driverCount : null,
      areaFitRateBefore: before.fitRate,
      areaFitRateAfter: after.fitRate,
      areaFitRateDelta: before.fitRate === null || after.fitRate === null ? null : after.fitRate - before.fitRate,
      experienceTotalBefore: before.total,
      experienceTotalAfter: after.total,
      experienceAvgBefore: before.avg,
      experienceAvgAfter: after.avg,
      changedDriverCount: changed,
      inexperiencedBefore: before.inexperienced,
      inexperiencedAfter: after.inexperienced,
      excludedDriverCount: excluded.length,
      excludedReasons: Object.keys(reasons)
        .sort()
        .map(function (k) {
          return reasons[k];
        }),
      planCount: plans.length,
      fitDefinition: AREA_FIT_DEFINITION,
      fitMinDays: cfg.AREA_FIT_MIN_DAYS,
    };
  }

  /** assignFn(unit) = その unit(コース) を担当するドライバーユニットの key */
  function scenarioExperience(eligible, assignFn, unitByKey, expDb, cfg) {
    var wTotal = 0;
    var wFit = 0;
    var total = 0;
    var inexp = 0;
    var n = 0;
    eligible.forEach(function (course) {
      var drvUnit = unitByKey[assignFn(course)];
      var areas = course.areas;
      var ev = evaluateExperience(drvUnit.driver, areas, expDb, cfg);
      if (ev.status === 'no_data') return;
      n++;
      total += ev.weightedDays;
      if (ev.status === 'inexperienced') inexp++;
      wTotal += areas.total;
      wFit += areas.total * ev.coverage;
    });
    return {
      count: n,
      total: round1(total),
      avg: n ? round1(total / n) : null,
      fitRate: wTotal > 0 ? wFit / wTotal : null,
      inexperienced: inexp,
    };
  }

  // ===== 比較（Amazon現行 / 能力ベース / エリア経験値ベース） =====

  /**
   * 3シナリオを同一の評価基準で比較する。
   * 時間系は「全シナリオで担当ドライバーの能力が有効なコース」の共通集合で算出する。
   * エリア経験値ベースの時間は、エリア別の実績時間が無いため常に「参考予測」（ドライバー全体能力で算出）。
   */
  function buildComparison(input, capabilityPlan, areaPlan, options) {
    options = options || {};
    var cfg = mergeConfig(options);
    var expDb = input && input.experienceDb;
    var built = buildUnits((input && input.routes) || [], cfg);
    var units = built.units.filter(function (u) {
      return (u.vehicleClass === 'Biker' || u.vehicleClass === 'Standard') && !u.cycleMixed && !u.identityConflict;
    });
    var areaIndex = buildAreaIndex(expDb);
    var unitByKey = {};
    units.forEach(function (u) {
      unitByKey[u.key] = u;
      u.areas = prepareUnitAreas(u, areaIndex).areas; // 経験DBに無いエリアは評価に含めない（未経験扱いしない）
    });

    function scenarioFromAssign(newDriverOfUnit, followMoves) {
      return { driverOf: newDriverOfUnit || {}, follow: followMoves || {} };
    }
    var capDriverOf = {};
    var capFollow = {};
    if (capabilityPlan && capabilityPlan.plan) {
      capabilityPlan.plan.actions.forEach(function (a) {
        if (a.type === 'swap') {
          capDriverOf[a.sides[0].driverKey] = a.sides[1].driverKey; // course(owner key) -> new driver
          capDriverOf[a.sides[1].driverKey] = a.sides[0].driverKey;
        } else if (a.type === 'follow') {
          capFollow[a.sides[0].driverKey] = -a.packagesMoved;
          capFollow[a.sides[1].driverKey] = a.packagesMoved;
        }
      });
    }
    var scenarios = [
      { id: 'amazon', label: 'Amazon現行アサイン', sc: scenarioFromAssign({}, {}), timeNote: '' },
      { id: 'capability', label: '能力ベース最適化', sc: scenarioFromAssign(capDriverOf, capFollow), timeNote: '' },
      {
        id: 'area',
        label: 'エリア経験値ベース最適化',
        sc: scenarioFromAssign((areaPlan && areaPlan.assignment) || {}, {}),
        timeNote: '参考予測（エリア別の実績配送時間は無いため、ドライバー全体の能力で算出）',
      },
    ];

    // 時間系の共通集合
    var timeUnits = units.filter(function (course) {
      if (!(course.packages > 0) || course.departure === null) return false;
      return scenarios.every(function (s) {
        var drv = unitByKey[s.sc.driverOf[course.key] || course.key];
        return drv && drv.cap.ok;
      });
    });
    var expUnits = units.filter(function (course) {
      if (!course.areas.list.length) return false;
      return scenarios.every(function (s) {
        var drv = unitByKey[s.sc.driverOf[course.key] || course.key];
        return !!lookupEntry(expDb, drv.driver);
      });
    });

    var rows = scenarios.map(function (s) {
      var timeRes = null;
      if (timeUnits.length) {
        var totalDelivery = 0;
        var finalEnd = null;
        var late = 0;
        var caution = 0;
        var twUnknown = 0;
        timeUnits.forEach(function (course) {
          var drv = unitByKey[s.sc.driverOf[course.key] || course.key];
          var pk = course.packages + (s.sc.follow[course.key] || 0);
          var m = modelRoutes(course.routes, drv.cap.value, cfg, pk);
          if (!m) return;
          totalDelivery += m.deliveryMinutes;
          if (finalEnd === null || m.endMinutes > finalEnd) finalEnd = m.endMinutes;
          var tw = unitTimeWindowRisk(course.routes, drv.cap.value, cfg);
          if (tw.windows && !tw.evaluable) twUnknown++;
          late += tw.late;
          caution += tw.caution;
        });
        timeRes = {
          totalDeliveryMinutes: round(totalDelivery),
          finalEnd: formatHM(finalEnd),
          timeWindowLate: late,
          timeWindowCaution: caution,
          timeWindowUnknownCourses: twUnknown,
        };
      }
      var expRes = null;
      var evaluable = expUnits.filter(function (c) {
        return !!c.areas.list.length;
      });
      if (evaluable.length) {
        var r = scenarioExperience(evaluable, function (c) {
          return s.sc.driverOf[c.key] || c.key;
        }, unitByKey, expDb, cfg);
        expRes = { total: r.total, avg: r.avg, fitRate: r.fitRate, inexperienced: r.inexperienced, courses: r.count };
      }
      var changed = Object.keys(s.sc.driverOf).filter(function (k) {
        return s.sc.driverOf[k] !== k;
      }).length;
      return {
        id: s.id,
        label: s.label,
        time: timeRes, // null = 算出不可
        timeNote: s.timeNote,
        timeIsReference: s.id === 'area',
        experience: expRes, // null = 算出不可
        changedDriverCount: changed,
      };
    });

    return {
      scenarios: rows,
      timeComparableCourseCount: timeUnits.reduce(function (s, u) {
        return s + u.routes.length;
      }, 0),
      experienceComparableCourseCount: expUnits.reduce(function (s, u) {
        return s + u.routes.length;
      }, 0),
      totalCourseCount: units.reduce(function (s, u) {
        return s + u.routes.length;
      }, 0),
    };
  }

  return {
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    REASON_LABELS: REASON_LABELS,
    AREA_FIT_DEFINITION: AREA_FIT_DEFINITION,
    sanitizeCapability: sanitizeCapability,
    cleanDisplayName: cleanDisplayName,
    normalizeNameKey: normalizeNameKey,
    driverIdentityKey: driverIdentityKey,
    parseHM: parseHM,
    formatHM: formatHM,
    vehicleClassOf: vehicleClassOf,
    cycleKeyOf: cycleKeyOf,
    adjustCapability: adjustCapability,
    modelRoutes: modelRoutes,
    timeWindowRisk: timeWindowRisk,
    buildUnits: buildUnits,
    checkDriverMove: checkDriverMove,
    checkAffiliation: checkAffiliation,
    CONSTRAINT_LABELS: CONSTRAINT_LABELS,
    buildCapabilityPlan: buildCapabilityPlan,
    findAreaRecord: findAreaRecord,
    evaluateExperience: evaluateExperience,
    buildAreaIndex: buildAreaIndex,
    prepareUnitAreas: prepareUnitAreas,
    hungarian: hungarian,
    buildAreaExperiencePlan: buildAreaExperiencePlan,
    buildComparison: buildComparison,
  };
});
