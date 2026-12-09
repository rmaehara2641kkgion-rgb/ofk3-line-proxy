/**
 * OFK3 コース割最適化 UI（既存の「コース割最適化提案」カードに追加表示する）
 *
 * - 既存の index.html グローバル（assignmentData / driverDB / transportIDs / cycleData / cycleDetailData ほか）を
 *   読み取り専用で参照し、course-optimizer-core.js に渡す。Amazon現行アサインや経験DBは変更しない。
 * - 外部通信・保存処理は持たない。結果は画面表示のみ（現場管理者の判断を支援するシミュレーション）。
 * - 描画関数は文字列を返す純粋関数。DOM に触れるのは run()/setMode() のみ。
 */
(function (root, factory) {
  var Core = root.CourseOptimizerCore || (typeof require === 'function' ? require('./course-optimizer-core.js') : null);
  var api = factory(Core, root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CourseOptimizerUI = api;
})(typeof self !== 'undefined' ? self : this, function (Core, root) {
  'use strict';

  var MODES = [
    { id: 'capability', label: '能力ベース最適化' },
    { id: 'area', label: 'エリア経験値ベース最適化' },
    { id: 'compare', label: '比較（現行 / 能力 / 経験値）' },
  ];
  var state = { mode: 'capability', result: null };

  // ===== 表示ユーティリティ（NaN / undefined / null を画面に出さない） =====

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function fmtMin(v) {
    return isNum(v) ? v + '分' : '算出不可';
  }
  function fmtDelta(v) {
    if (!isNum(v)) return '算出不可';
    // 符号による誤認を防ぐため、言葉で表示する（値は正=短縮・負=延長のまま内部で保持）
    return v > 0 ? v + '分短縮' : v < 0 ? Math.abs(v) + '分延長' : '変化なし';
  }
  function fmtPph(v) {
    return isNum(v) && v > 0 ? v.toFixed(1) + '個/h' : '能力データ不足';
  }
  function fmtTime(v) {
    return typeof v === 'string' && /^\d{1,2}:\d{2}$/.test(v) ? v : '算出不可';
  }
  function fmtDays(v) {
    return isNum(v) ? (Math.round(v * 10) / 10) + '日' : '—';
  }
  function fmtPct(v) {
    return isNum(v) ? (Math.round(v * 1000) / 10) + '%' : '算出不可';
  }
  function fmtPt(v) {
    return isNum(v) ? (v > 0 ? '+' : v < 0 ? '-' : '±') + Math.abs(Math.round(v * 1000) / 10) + 'pt' : '算出不可';
  }
  function fmtSigned(v, unit) {
    return isNum(v) ? (v > 0 ? '+' : v < 0 ? '-' : '±') + Math.abs(Math.round(v * 10) / 10) + unit : '算出不可';
  }
  function expLabel(e) {
    // e: summarizeExperience の結果。経験値データ未登録 と 経験0日 を区別して表示する
    if (!e || e.status === 'no_data') return '経験データ未登録';
    if (e.status === 'inexperienced') return '未経験（0日）';
    return fmtDays(e.weightedDays);
  }
  function areaLine(e) {
    if (!e || !e.perArea || !e.perArea.length) return '';
    return e.perArea
      .map(function (p) {
        return esc(p.label) + ' ' + (p.status === 'zero_days' ? '0日' : fmtDays(p.days));
      })
      .join(' / ');
  }
  function badge(text, style) {
    return '<span style="font-size:11px;padding:1px 6px;border-radius:4px;font-weight:500;' + style + '">' + esc(text) + '</span>';
  }

  /** 個人の終了時刻延長（最大）と上限。算出できない場合は「算出不可・要手動確認」（上限内とみなさない） */
  function extensionLine(c) {
    if (!c) return '';
    if (c.maxEndExtensionMinutes === null) {
      return '<p class="text-xs text-amber-600 mt-1">⚠️ 個人の終了時刻延長: 算出不可・要手動確認（上限 ' + esc(c.extensionLimitMinutes) + '分延長）</p>';
    }
    if (!isNum(c.maxEndExtensionMinutes)) return '';
    return '<p class="text-xs text-ink-lighter mt-1">個人の終了時刻延長（最大）: ' + esc(fmtDelta(-c.maxEndExtensionMinutes)) + '（上限 ' + esc(c.extensionLimitMinutes) + '分延長）</p>';
  }

  function constraintLine(c) {
    // 制約未確認の提案を「実行可能」と断定しない。確認済みの場合も「入力データ上の制約違反なし」に留める
    if (!c || c.constraintStatus === 'confirmed') {
      return '<p class="text-xs text-emerald-600 mt-1">制約確認: 入力データ上の違反なし（車両区分・Cycle・着車/出発時間。稼働上限・所属は別途確認）</p>';
    }
    var items = (c.unconfirmed || []).map(function (u) { return esc(u.label); }).join('、');
    return '<p class="text-xs text-amber-600 mt-1">⚠️ 制約未確認・要手動確認' + (items ? '：' + items : '') + '（実行可能とは断定できません）</p>';
  }

  // ===== 描画（文字列を返す） =====

  function renderModeTabs(mode) {
    return (
      '<div class="flex flex-wrap items-center gap-2 mb-3" id="opt-mode-tabs">' +
      MODES.map(function (m) {
        var on = m.id === mode;
        return (
          '<button type="button" data-opt-mode="' + m.id + '" class="text-xs px-3 py-1.5 rounded ' +
          (on ? 'btn-primary' : 'btn-secondary') + '" onclick="CourseOptimizerUI.setMode(\'' + m.id + '\')">' + esc(m.label) + '</button>'
        );
      }).join('') +
      '</div>'
    );
  }

  function renderSideRow(s) {
    var delta = s.endDeltaMinutes;
    var color = isNum(delta) && delta > 0 ? 'text-emerald-600' : isNum(delta) && delta < 0 ? 'text-amber-600' : 'text-ink-lighter';
    var routes = function (arr) {
      return esc((arr || []).join('+'));
    };
    var move = routes(s.fromRouteCodes) + (routes(s.fromRouteCodes) === routes(s.toRouteCodes) ? '' : ' → ' + routes(s.toRouteCodes));
    return (
      '<tr class="border-t border-border">' +
      '<td class="py-1 pr-3">' + esc(s.driverName) + '<span class="text-ink-lighter">（' + esc(fmtPph(s.capability)) + '）</span></td>' +
      '<td class="py-1 pr-3 font-mono">' + move + '</td>' +
      '<td class="py-1 pr-3 font-mono">' + esc(fmtTime(s.beforeEnd)) + ' → ' + esc(fmtTime(s.afterEnd)) + '</td>' +
      '<td class="py-1 pr-3 font-medium ' + color + '">' + esc(fmtDelta(delta)) + '</td>' +
      '<td class="py-1 font-mono">' + esc(fmtMin(s.beforeDeliveryMinutes)) + ' → ' + esc(fmtMin(s.afterDeliveryMinutes)) +
      (isNum(s.beforePackages) && isNum(s.afterPackages) && s.beforePackages !== s.afterPackages
        ? '<span class="text-ink-lighter">（' + s.beforePackages + '個→' + s.afterPackages + '個）</span>' : '') +
      '</td></tr>'
    );
  }

  function renderCandidate(c, i, opts) {
    var isFollow = c.type === 'follow';
    var tw = c.timeWindowRisk;
    var twLine = tw && tw.before
      ? '<p class="text-xs text-ink-lighter mt-1">時間指定: 遅延見込み ' + esc(tw.before.late) + '件 → ' +
        (tw.after && tw.after.evaluable ? esc(tw.after.late) + '件' : '算出不可') + '</p>'
      : '';
    return (
      '<div class="card p-4 fade-in mb-3">' +
      '<div class="flex items-center gap-2 mb-2 flex-wrap">' +
      '<span class="optimization-badge">' + esc(opts.prefix) + (i + 1) + '</span>' +
      (isFollow ? badge('フォロー（追加所要時間を含まない参考予測）', 'background:#D1FAE5;color:#065F46;') : badge('入替', 'background:#EDE9FE;color:#5B21B6;')) +
      '<span class="text-xs text-emerald-600 font-medium">合計配送時間 ' + esc(fmtDelta(c.totalImprovementMinutes)) + '</span>' +
      '<span class="text-xs text-emerald-600 font-medium">最終終了 ' + esc(fmtTime(c.finalFinishBefore)) + ' → ' + esc(fmtTime(c.finalFinishAfter)) +
      '（' + esc(fmtDelta(c.finalFinishImprovementMinutes)) + '）</span>' +
      (opts.showPlanFlag ? (c.inPlan ? badge('プランに採用', 'background:#DBEAFE;color:#1E40AF;') : badge('他の提案と重複', 'background:#F3F4F6;color:#4B5563;')) : '') +
      '</div>' +
      (isFollow ? '<p class="text-xs text-ink mb-1">' + esc(c.sides[1].driverName) + ' が ' + esc(c.sides[0].driverName) + ' のコースから ' + esc(c.packagesMoved) + '個を受け持つ</p>' : '') +
      '<table class="text-xs w-full"><thead><tr class="text-ink-lighter text-left"><th class="pr-3 font-normal">ドライバー（能力）</th><th class="pr-3 font-normal">コース</th><th class="pr-3 font-normal">終了予測（前→後）</th><th class="pr-3 font-normal">終了の変化</th><th class="font-normal">配送時間（前→後）</th></tr></thead><tbody>' +
      c.sides.map(renderSideRow).join('') +
      '</tbody></table>' +
      '<p class="text-xs text-ink-lighter mt-1">合計配送時間 ' + esc(fmtMin(c.totalDeliveryBeforeMinutes)) + ' → ' + esc(fmtMin(c.totalDeliveryAfterMinutes)) + '</p>' +
      twLine +
      constraintLine(c) +
      (c.worsenWarning ? '<p class="text-xs text-amber-600 mt-1">⚠️ ' + esc(c.worsenWarning) + '</p>' : '') +
      (c.note ? '<p class="text-xs mt-1 ' + (c.additionalTimeIncluded === false ? 'text-amber-600' : 'text-ink-lighter') + '">' + (c.additionalTimeIncluded === false ? '⚠️ ' : '') + esc(c.note) + '</p>' : '') +
      extensionLine(c) +
      '</div>'
    );
  }

  function renderExcluded(list, title) {
    if (!list || !list.length) return '';
    return (
      '<details class="mt-3 text-xs"><summary class="cursor-pointer text-ink-lighter">' + esc(title) + '（' + list.length + '名）</summary><ul class="mt-1 ml-4 list-disc">' +
      list
        .map(function (e) {
          return '<li>' + esc(e.driverName || '（ドライバー未特定）') + ' <span class="font-mono text-ink-lighter">' + esc((e.routeCodes || []).join('+')) + '</span> — ' + esc(e.reasonLabel) + '</li>';
        })
        .join('') +
      '</ul></details>'
    );
  }

  function renderCapability(res) {
    var s = res.summary;
    var cfg = res.config;
    var h = '<div class="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs mb-3">';
    h += '<p class="font-bold mb-1">能力ベース最適化（ドライバー配送能力 個/h に基づく）</p>';
    h += '<p>評価対象 <strong>' + esc(s.evaluableCount) + '</strong>名 / 能力データ不足で除外 <strong>' + esc(s.capabilityInsufficientCount) + '</strong>名 / 個別候補 <strong>' + esc(s.candidateCount) + '</strong>件 / 同時実行プラン <strong>' + esc(s.planActionCount) + '</strong>件（合計配送時間 ' + esc(fmtDelta(res.plan.totalImprovementMinutes)) + ' / 最終終了の最大短縮 ' + esc(fmtMin(res.plan.maxFinalFinishImprovementMinutes)) + '）</p>';
    h += '<p class="text-ink-lighter mt-1">採用条件: 合計配送時間が' + esc(cfg.MIN_IMPROVEMENT_MINUTES) + '分以上短縮・最終終了時刻が悪化しない・稼働上限を超えない・時間指定リスクが悪化しない。稼働上限・所属などデータが無い項目は「制約未確認・要手動確認」と表示します（要手動確認 候補 ' + esc(s.manualCheckCandidateCount) + '件 / プラン ' + esc(s.manualCheckPlanActionCount) + '件）。車両区分・Cycle・出発時刻差' + esc(cfg.TIME_SLOT_MINUTES) + '分以内を維持。入替・再配置・フォローのいずれも、対象者の誰か1人でも終了予測が' + esc(cfg.MAX_END_EXTENSION_MINUTES) + '分を超えて延びる提案は採用しません（算出できない場合は「算出不可・要手動確認」）。フォロー提案の時間は、荷物の受け渡し・追加移動の時間を含まない参考予測です。能力値が無い場合は補完せず除外します。</p></div>';
    var plan = res.plan.actions;
    if (!res.candidates.length) {
      h += '<div class="text-center py-10"><p class="text-sm text-ink-lighter">現在のアサインから、条件を満たす入替・フォロー提案はありません。</p></div>';
    } else {
      h += '<h4 class="text-sm font-bold mb-2">同時実行できる最適化プラン（ドライバー・コースの重複なし）</h4>';
      h += plan.map(function (c, i) { return renderCandidate(c, i, { prefix: 'プラン', showPlanFlag: false }); }).join('');
      var rest = res.candidates.filter(function (c) { return !c.inPlan; });
      if (rest.length) {
        h += '<details class="mt-2"><summary class="cursor-pointer text-xs font-bold">個別の入替候補（プランと重複するため同時には実行できません）（' + rest.length + '件）</summary><div class="mt-2">';
        h += rest.map(function (c, i) { return renderCandidate(c, i, { prefix: '候補', showPlanFlag: true }); }).join('');
        h += '</div></details>';
      }
    }
    var insufficient = res.excluded.filter(function (e) { return e.reason === 'capability_insufficient'; });
    var others = res.excluded.filter(function (e) { return e.reason !== 'capability_insufficient'; });
    h += renderExcluded(insufficient, '能力データ不足（能力ベース最適化の対象外）');
    h += renderExcluded(others, 'その他の対象外');
    return h;
  }

  function renderAreaMember(m) {
    var multi = m.areas && m.areas.length > 1;
    return (
      '<div class="py-2 border-t border-border text-xs">' +
      '<div class="flex flex-wrap gap-x-4 gap-y-1">' +
      '<span>コース：<strong class="font-mono">' + esc(m.routeCodes.join('+')) + '</strong></span>' +
      '<span>対象エリア：<strong>' + esc(m.primaryArea) + '</strong>' + (multi ? '<span class="text-ink-lighter">（他' + (m.areas.length - 1) + 'エリア）</span>' : '') + '</span>' +
      '</div>' +
      '<div class="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-1">' +
      '<div>現在の担当者：' + esc(m.currentDriver) + '<br><span class="text-ink-lighter">対象エリア経験：' + esc(expLabel(m.currentExperience)) + '</span>' +
      (multi ? '<br><span class="text-ink-lighter">' + areaLine(m.currentExperience) + '</span>' : '') + '</div>' +
      '<div>推奨担当者：<strong>' + esc(m.toDriver) + '</strong><br><span class="text-ink-lighter">対象エリア経験：' + esc(expLabel(m.toExperience)) + '</span>' +
      (multi ? '<br><span class="text-ink-lighter">' + areaLine(m.toExperience) + '</span>' : '') + '</div>' +
      '<div>経験値改善：<strong class="text-emerald-600">' + esc(fmtSigned(m.gainDays, '日')) + '</strong>' +
      (m.inexperiencedAfter ? '<br><span class="text-amber-600">⚠️ 変更後は未経験エリア</span>' : '') + '</div>' +
      '</div>' + renderMemberTime(m) + '</div>'
    );
  }

  function renderMemberTime(m) {
    var t = m.timeImpact;
    var extLine = extensionLine({ maxEndExtensionMinutes: m.driverEndExtensionMinutes === undefined ? undefined : m.driverEndExtensionMinutes, extensionLimitMinutes: m.extensionLimitMinutes }).replace('個人の終了時刻延長（最大）', '推奨担当者の終了時刻延長');
    var unk = m.unknownAreas && m.unknownAreas.length
      ? '<p class="text-amber-600 mt-1">データ不足エリア（未経験とは扱いません）: ' + esc(m.unknownAreas.join('、')) + '</p>' : '';
    if (!t || !t.evaluable) {
      return extLine + unk + '<p class="text-ink-lighter mt-1">終了予測（能力ベース・参考）: 算出不可（配送能力データなし）</p>';
    }
    var worse = t.afterEndMinutes > t.beforeEndMinutes;
    return extLine + unk + '<p class="mt-1 ' + (worse ? 'text-amber-600' : 'text-ink-lighter') + '">' + (worse ? '⚠️ ' : '') +
      '終了予測（能力ベース・参考）: ' + esc(fmtTime(t.beforeEnd)) + ' → ' + esc(fmtTime(t.afterEnd)) + '（' + esc(fmtDelta(t.endDeltaMinutes)) + '）' +
      (worse ? ' 経験値は改善しますが、能力ベースの終了予測は悪化します' : '') + '</p>';
  }

  function renderDriverTable(list) {
    if (!list || !list.length) return '';
    return '<details class="mt-3 text-xs"><summary class="cursor-pointer font-bold">ドライバー別 得意エリアと推奨コース（' + list.length + '名）</summary>' +
      '<table class="w-full mt-1"><thead><tr class="text-left text-ink-lighter"><th class="pr-3 font-normal">ドライバー</th><th class="pr-3 font-normal">得意エリア（経験日数上位）</th><th class="pr-3 font-normal">現在のコース</th><th class="font-normal">推奨コース</th></tr></thead><tbody>' +
      list.map(function (d) {
        var top = (d.topAreas || []).map(function (a) { return esc(a.label) + ' ' + esc(fmtDays(a.days)); }).join(' / ') || '経験データなし';
        return '<tr class="border-t border-border"><td class="py-1 pr-3">' + esc(d.driverName) + '</td><td class="py-1 pr-3">' + top + '</td>' +
          '<td class="py-1 pr-3 font-mono">' + esc((d.currentRoutes || []).join('+')) + '（' + esc(d.currentArea) + ' ' + esc(fmtDays(d.currentWeightedDays)) + '）</td>' +
          '<td class="py-1 font-mono">' + (d.changed ? esc((d.recommendedRoutes || []).join('+')) + '（' + esc(d.recommendedArea) + ' ' + esc(fmtDays(d.recommendedWeightedDays)) + '）' : '現状維持') + '</td></tr>';
      }).join('') + '</tbody></table></details>';
  }

  function renderArea(res) {
    var s = res.summary;
    var cfg = res.config;
    var cell = function (label, val) {
      return '<div class="p-2 rounded bg-white border border-border"><p class="text-ink-lighter" style="font-size:11px">' + esc(label) + '</p><p class="text-sm font-medium">' + val + '</p></div>';
    };
    var h = '<div class="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs mb-3">';
    h += '<p class="font-bold mb-2">エリア経験値ベース最適化（蓄積された配送経験日数に基づく全体最適）</p>';
    h += '<div class="grid grid-cols-2 sm:grid-cols-5 gap-2">';
    h += cell('対象コース数', esc(s.targetCourseCount));
    h += cell('対象ドライバー数', esc(s.targetDriverCount));
    h += cell('経験値データ保有率', esc(fmtPct(s.experienceDataCoverage)));
    h += cell('現在のエリア適合率', esc(fmtPct(s.areaFitRateBefore)));
    h += cell('最適化後のエリア適合率', esc(fmtPct(s.areaFitRateAfter)));
    h += cell('エリア適合率の改善幅', esc(fmtPt(s.areaFitRateDelta)));
    h += cell('経験値 合計', esc(fmtDays(s.experienceTotalBefore)) + ' → ' + esc(fmtDays(s.experienceTotalAfter)));
    h += cell('経験値 平均', esc(fmtDays(s.experienceAvgBefore)) + ' → ' + esc(fmtDays(s.experienceAvgAfter)));
    h += cell('担当変更人数', esc(s.changedDriverCount) + '名');
    h += cell('未経験エリアへの割当', esc(s.inexperiencedBefore) + '名 → ' + esc(s.inexperiencedAfter) + '名');
    h += '</div>';
    h += '<p class="mt-2">最適化対象外 <strong>' + esc(s.excludedDriverCount) + '</strong>名' +
      (s.excludedReasons.length ? '（' + s.excludedReasons.map(function (r) { return esc(r.label) + ' ' + esc(r.drivers) + '名'; }).join(' / ') + '）' : '') + '</p>';
    h += '<p class="text-ink-lighter mt-2">個人の終了時刻延長上限: ' + esc(cfg.MAX_END_EXTENSION_MINUTES) + '分（上限を超える組み合わせは候補から除外して最適化。能力データ不足で算出できない場合は「算出不可・要手動確認」）。</p>';
    h += '<p class="text-ink-lighter mt-2">' + esc(s.fitDefinition) + '（現在の基準日: ' + esc(s.fitMinDays) + '日以上）</p>';
    h += '<p class="text-ink-lighter mt-1">経験値データ未登録は「データなし」、登録済みで対象エリアの経験が無い場合は「未経験（0日）」として区別しています。車両区分・Cycle・出発時刻差' + esc(cfg.TIME_SLOT_MINUTES) + '分以内を維持し、現在経験のあるエリアから未経験エリアへの割当と、時間指定の遅延見込みが増える割当は行いません。配送時間はここでは算出せず、「比較」で参考予測として表示します。</p>';
    h += '</div>';
    if (!res.plans.length) {
      h += '<div class="text-center py-10"><p class="text-sm text-ink-lighter">経験値を改善できる実行可能な再配置はありません（現在の担当が最適、または制約を満たす入替がありません）。</p></div>';
    } else {
      h += res.plans.map(function (p) {
        return (
          '<div class="card p-4 fade-in mb-3">' +
          '<div class="flex items-center gap-2 mb-1 flex-wrap">' +
          '<span class="optimization-badge">プラン ' + esc(p.planId) + '</span>' +
          (p.kind === 'swap' ? badge('2名の入替', 'background:#EDE9FE;color:#5B21B6;') : badge(p.driverCount + '名の再配置（全コースで1プラン）', 'background:#FEF3C7;color:#92400E;')) +
          '<span class="text-xs text-emerald-600 font-medium">経験値合計 ' + esc(fmtSigned(p.totalGainDays, '日')) + '</span></div>' +
          p.members.map(renderAreaMember).join('') +
          (p.timeImpact && p.timeImpact.evaluable
            ? '<p class="text-xs mt-1 ' + (p.timeImpact.worsened ? 'text-amber-600' : 'text-ink-lighter') + '">プラン全体（能力ベース・参考）: 合計配送時間 ' + esc(fmtMin(p.timeImpact.totalDeliveryBeforeMinutes)) + ' → ' + esc(fmtMin(p.timeImpact.totalDeliveryAfterMinutes)) + ' / 最終終了 ' + esc(fmtTime(p.timeImpact.finalEndBefore)) + ' → ' + esc(fmtTime(p.timeImpact.finalEndAfter)) + (p.timeImpact.worsened ? ' ⚠️ 経験値は改善しますが、能力ベースの終了予測は悪化します' : '') + '</p>'
            : '<p class="text-xs text-ink-lighter mt-1">プラン全体の終了予測: 算出不可（配送能力データなし）</p>') +
          extensionLine(p) +
          constraintLine(p) +
          (p.members.some(function (m) { return isNum(m.gainDays) && m.gainDays < 0; })
            ? '<p class="text-xs text-amber-600 mt-1">⚠️ このプランには経験値が下がるコースが含まれます（全体では改善。再配置は一括で検討してください）</p>' : '') +
          '</div>'
        );
      }).join('');
    }
    h += renderDriverTable(res.driverTable);
    h += renderExcluded(res.excluded, '最適化対象外のドライバー');
    return h;
  }

  function twCell(t) {
    if (!t) return '算出不可';
    if (t.timeWindowUnknownCourses) return '一部算出不可（遅延見込み ' + esc(t.timeWindowLate) + '件 / 要注意 ' + esc(t.timeWindowCaution) + '件）';
    return '遅延見込み ' + esc(t.timeWindowLate) + '件 / 要注意 ' + esc(t.timeWindowCaution) + '件';
  }

  function renderCompare(cmp) {
    var sc = cmp.scenarios;
    var rows = [
      ['合計配送時間', function (s) { return s.time ? esc(fmtMin(s.time.totalDeliveryMinutes)) : '算出不可'; }],
      ['最終終了予測時刻', function (s) { return s.time ? esc(fmtTime(s.time.finalEnd)) : '算出不可'; }],
      ['エリア適合率', function (s) { return s.experience ? esc(fmtPct(s.experience.fitRate)) : '算出不可'; }],
      ['経験値合計', function (s) { return s.experience ? esc(fmtDays(s.experience.total)) : '算出不可'; }],
      ['未経験エリア担当人数', function (s) { return s.experience ? esc(s.experience.inexperienced) + '名' : '算出不可'; }],
      ['担当変更人数', function (s) { return esc(s.changedDriverCount) + '名'; }],
      ['時間指定リスク', function (s) { return twCell(s.time); }],
    ];
    var h = '<div class="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs mb-3">';
    h += '<p class="font-bold mb-1">配送時間・エリア経験の比較</p>';
    h += '<p class="text-ink-lighter">時間系は ' + esc(cmp.timeComparableCourseCount) + '/' + esc(cmp.totalCourseCount) + ' コース（全シナリオで担当者の能力が有効なコース）、経験値系は ' + esc(cmp.experienceComparableCourseCount) + '/' + esc(cmp.totalCourseCount) + ' コース（全シナリオで経験データがあるコース）の共通集合で算出しています。算出できない項目は「算出不可」と表示します。</p></div>';
    h += '<div class="overflow-x-auto"><table class="text-xs w-full"><thead><tr class="text-left text-ink-lighter"><th class="py-1 pr-3 font-normal">項目</th>' +
      sc.map(function (s) { return '<th class="py-1 pr-3 font-medium text-ink">' + esc(s.label) + '</th>'; }).join('') + '</tr></thead><tbody>';
    rows.forEach(function (r) {
      h += '<tr class="border-t border-border"><td class="py-1 pr-3 text-ink-lighter">' + esc(r[0]) + '</td>' +
        sc.map(function (s) {
          var ref = s.timeIsReference && (r[0] === '合計配送時間' || r[0] === '最終終了予測時刻' || r[0] === '時間指定リスク') && s.time
            ? ' <span class="text-amber-600">（参考予測）</span>' : '';
          return '<td class="py-1 pr-3 font-mono">' + r[1](s) + ref + '</td>';
        }).join('') + '</tr>';
    });
    h += '</tbody></table></div>';
    h += '<p class="text-xs text-ink-lighter mt-2">※ エリア経験値ベースの配送時間は、エリア別の実績配送能力・時間が無いため「参考予測」です（ドライバー全体の能力で算出。経験日数が多いことによる時間短縮は見込んでいません）。時間指定リスクは「stop順に比例した到着見込み」と締切の比較による参考値です。</p>';
    return h;
  }

  function renderBody(result, mode) {
    if (mode === 'area') {
      if (!result.hasExperience) {
        return '<div class="text-center py-10"><p class="text-sm text-ink-lighter">エリア経験データが未登録です。アサイン支援タブでエリア経験データを登録してください。</p></div>';
      }
      return renderArea(result.area);
    }
    if (mode === 'compare') return renderCompare(result.comparison);
    return renderCapability(result.capability);
  }

  function renderAll(result, mode) {
    return renderModeTabs(mode) + '<div id="opt-mode-body">' + renderBody(result, mode) + '</div>';
  }

  // ===== 入力の組み立て（既存グローバルの読み取りのみ） =====

  function canonicalDriverKey(rec, driverDBMap) {
    if (!rec || !driverDBMap) return '';
    var keys = Object.keys(driverDBMap);
    for (var i = 0; i < keys.length; i++) if (driverDBMap[keys[i]] === rec) return keys[i];
    return '';
  }

  /**
   * 当日の点呼スケジュール（Amazon Schedule）から、ドライバー別の実データを索引化する。
   * 取得できない項目は null のまま渡す（推測で補完しない → core が「制約未確認・要手動確認」にする）。
   */
  var KNOWN_TOKENS = ['maru', 'hachi', 'b1', 'b2', 'bike', 'c1', 'c3'];
  function vehicleFromSchedule(entry, token) {
    // 明示された車種ヒントを優先。無ければ、車種が確定できるシフト記号のみ（b1/b2 等は推測しない）
    if (entry.vehicleHint === 'bike') return 'Biker';
    if (entry.vehicleHint === 'standard') return 'Standard';
    if (token === 'bike') return 'Biker';
    if (['maru', 'hachi', 'c1', 'c3'].indexOf(token) >= 0) return 'Standard';
    return null;
  }
  function arrivalFromSchedule(entry, env) {
    if (typeof entry.arrivalMinutes === 'number' && isFinite(entry.arrivalMinutes)) return entry.arrivalMinutes;
    var m = String(entry.arrivalTime || '').match(/^(\d{1,2}):(\d{2})/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    var master = env.shiftMaster && entry.shiftCode ? env.shiftMaster[entry.shiftCode] : null; // シフトマスタ（着車時間）
    return master && typeof master.minutes === 'number' && isFinite(master.minutes) ? master.minutes : null;
  }
  function buildScheduleIndex(env) {
    var idx = { byKey: {}, byTid: {}, available: false };
    if (env.scheduleError || !env.tenkoSchedule || !env.tenkoSchedule.length) return idx;
    idx.available = true;
    var tidMap = env.transportIDs || {};
    env.tenkoSchedule.forEach(function (e) {
      var name = String((e && e.name) || '').trim();
      if (!name) return;
      var key = env.resolveDriverKey ? env.resolveDriverKey(name) : name;
      var token = env.normalizeShiftToken ? env.normalizeShiftToken(e.shiftCode || '') : '';
      var known = KNOWN_TOKENS.indexOf(token) >= 0;
      var info = {
        vehicleClass: vehicleFromSchedule(e, token),
        cycles: known && env.cyclesForToken ? env.cyclesForToken(token) : null,
        arrivalMinutes: arrivalFromSchedule(e, env),
      };
      idx.byKey[key] = info;
      var tid = e.transportId || tidMap[key] || '';
      if (tid) idx.byTid[String(tid).trim().toUpperCase()] = info;
    });
    return idx;
  }

  function buildDriverRef(rawName, env, sched) {
    var key = env.resolveDriverKey ? env.resolveDriverKey(rawName) : rawName;
    var rec = env.findDriver ? env.findDriver(key) : null;
    var canon = rec ? canonicalDriverKey(rec, env.driverDB) || key : key;
    var tidMap = env.transportIDs || {};
    var tid = tidMap[canon] || tidMap[key] || '';
    if (!tid && env.resolveTransportId) tid = env.resolveTransportId(canon, tidMap, env.resolveDriverKey) || '';
    var driverId = rec && rec.driverId !== undefined && rec.driverId !== null && rec.driverId !== '' ? rec.driverId : rec ? 'key:' + canon : null;
    var info = (sched && ((tid && sched.byTid[String(tid).trim().toUpperCase()]) || sched.byKey[canon] || sched.byKey[key])) || null;
    var dept = env.driverDepartments ? env.driverDepartments[canon] || env.driverDepartments[key] || '' : '';
    return {
      name: canon,
      displayName: Core.cleanDisplayName(canon),
      driverId: driverId,
      transportId: tid,
      // 補完しない: 取得できなければそのまま渡し、core 側で「能力データ不足」として扱う
      capability: rec ? rec.packagesPerHour : null,
      // 制約用の実データ（無ければ null/空 → 「制約未確認・要手動確認」）
      affiliation: dept ? String(dept).trim() : '',
      vehicleClass: info ? info.vehicleClass : null,
      cycles: info ? info.cycles : null,
      arrivalMinutes: info ? info.arrivalMinutes : null,
      dutyLimitEndMinutes: null, // 個別の稼働上限を持つデータが現行システムに無いため常に未確認
    };
  }

  function buildInput(env) {
    var routes = [];
    var sched = buildScheduleIndex(env);
    (env.assignmentData || []).forEach(function (row) {
      if (!row || !row.routeCode || !row.driverName) return;
      var addrs = env.cycleData && env.cycleData[row.routeCode];
      var areas = addrs && env.extractAreaLabels ? env.extractAreaLabels(addrs).map(function (a) { return { label: a.label, count: a.count }; }) : [];
      var details = (env.cycleDetailData && env.cycleDetailData[row.routeCode]) || [];
      var windows = [];
      details.forEach(function (d) {
        var p = env.parseTimeWindow ? env.parseTimeWindow(d.timeWindow) : null;
        if (!p) return;
        var stop = parseInt(d.stop, 10);
        windows.push({ stop: isFinite(stop) ? stop : null, endMin: p.endMin });
      });
      var travel = env.calcTravelTimes ? env.calcTravelTimes(row.routeCode) : null;
      routes.push({
        routeCode: row.routeCode,
        serviceType: row.serviceType,
        totalDeliveries: row.totalDeliveries,
        allDestinations: row.allDestinations,
        departure: row.departure,
        travelOutbound: travel ? travel.outbound : null,
        travelReturn: travel ? travel.returnTrip : null,
        stops: details.length || row.allDestinations,
        areas: areas,
        timeWindows: windows,
        driver: buildDriverRef(row.driverName, env, sched),
      });
    });
    return { routes: routes, experienceDb: env.experienceDb || null };
  }

  function readEnv() {
    // index.html のトップレベル宣言（let/function）は他のクラシックスクリプトから名前で参照できる。
    // 読み取りのみ（eval/Function は使わない）。未定義でも落ちないよう typeof で判定する。
    var ASC = root.AssignSupportCore;
    var AS = root.AssignSupport;
    var getCenter = typeof getRouteCenterCoord === 'function' ? getRouteCenterCoord : null;
    var dist = typeof distanceKm === 'function' ? distanceKm : null;
    return {
      assignmentData: typeof assignmentData !== 'undefined' ? assignmentData : undefined,
      driverDB: typeof driverDB !== 'undefined' ? driverDB : undefined,
      transportIDs: typeof transportIDs !== 'undefined' ? transportIDs : undefined,
      cycleData: typeof cycleData !== 'undefined' ? cycleData : undefined,
      cycleDetailData: typeof cycleDetailData !== 'undefined' ? cycleDetailData : undefined,
      resolveDriverKey: typeof resolveDriverKey === 'function' ? resolveDriverKey : null,
      findDriver: typeof findDriver === 'function' ? findDriver : null,
      calcTravelTimes: typeof calcTravelTimes === 'function' ? calcTravelTimes : null,
      parseTimeWindow: typeof twParseTimeWindow === 'function' ? twParseTimeWindow : null,
      tenkoSchedule: typeof tenkoSchedule !== 'undefined' ? tenkoSchedule : undefined,
      driverDepartments: typeof driverDepartments !== 'undefined' ? driverDepartments : undefined,
      shiftMaster: typeof SHIFT_MASTER !== 'undefined' ? SHIFT_MASTER : undefined,
      scheduleError: AS && AS.getState && AS.getState() ? AS.getState().scheduleLoadError || '' : '',
      normalizeShiftToken: ASC && ASC.normalizeAssignShiftToken,
      cyclesForToken: ASC && ASC.isShiftEligibleForCycle ? function (t) { return [1, 2, 3].filter(function (c) { return ASC.isShiftEligibleForCycle(t, c); }); } : null,
      resolveTransportId: ASC && ASC.resolveTransportIdForName,
      extractAreaLabels: ASC && ASC.extractAreaLabelsFromAddresses,
      experienceDb: AS && AS.getExperienceDb ? AS.getExperienceDb() : null,
      distanceKm: function (codeA, codeB) {
        if (!getCenter || !dist) return null;
        var a = getCenter(codeA);
        var b = getCenter(codeB);
        return a && b ? dist(a.lat, a.lng, b.lat, b.lng) : null;
      },
    };
  }

  function computeAll(env, config) {
    var input = buildInput(env);
    var options = { config: config || {}, distanceKm: env.distanceKm };
    var capability = Core.buildCapabilityPlan(input, options);
    var hasExperience = !!(input.experienceDb && input.experienceDb.byTransportId && Object.keys(input.experienceDb.byTransportId).length);
    var area = Core.buildAreaExperiencePlan(input, options);
    var comparison = Core.buildComparison(input, capability, area, options);
    return { input: input, capability: capability, area: area, comparison: comparison, hasExperience: hasExperience };
  }

  // ===== DOM 操作（run / setMode のみ） =====

  function readMinImprovement() {
    var el = root.document && root.document.getElementById('opt-min-improvement');
    var v = el ? parseFloat(el.value) : NaN;
    return isFinite(v) && v >= 0 ? v : Core.DEFAULT_CONFIG.MIN_IMPROVEMENT_MINUTES;
  }

  function readMaxEndExtension() {
    var el = root.document && root.document.getElementById('opt-max-end-extension');
    var v = el ? parseFloat(el.value) : NaN;
    return isFinite(v) && v >= 0 ? v : Core.DEFAULT_CONFIG.MAX_END_EXTENSION_MINUTES;
  }

  function paint() {
    var container = root.document.getElementById('optimization-results');
    var empty = root.document.getElementById('optimization-empty');
    if (!container || !state.result) return;
    if (empty) empty.classList.add('hidden');
    container.classList.remove('hidden');
    container.innerHTML = renderAll(state.result, state.mode);
  }

  function run() {
    if (!root.document) return;
    var env = readEnv();
    if (!env.assignmentData || !env.assignmentData.length) {
      root.alert('先にアサインデータをアップロードしてください');
      return;
    }
    if (!env.driverDB || Object.keys(env.driverDB).length === 0) {
      root.alert('先にドライバー実績データをアップロードしてください');
      return;
    }
    state.result = computeAll(env, { MIN_IMPROVEMENT_MINUTES: readMinImprovement(), MAX_END_EXTENSION_MINUTES: readMaxEndExtension() });
    paint();
  }

  function setMode(mode) {
    state.mode = mode;
    paint();
  }

  return {
    run: run,
    setMode: setMode,
    // テスト用
    _render: { renderCandidate: renderCandidate, renderAll: renderAll, renderCapability: renderCapability, renderArea: renderArea, renderCompare: renderCompare, renderBody: renderBody },
    _buildInput: buildInput,
    _computeAll: computeAll,
  };
});
