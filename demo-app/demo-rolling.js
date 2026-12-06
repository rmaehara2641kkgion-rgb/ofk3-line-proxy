/**
 * デモ専用。本番の RollingUI / RollingCore / DutyRiskDashboard は変更しない。
 * 架空5名の月間シフトを既存のファイル読込へ渡し、同じ時間で残り時間・リスク一覧を描く。
 * 警戒ライン55時間はデモ開始時だけ既存入力へ入れる（本番の初期値60は変えない）。
 * 55時間以上60時間以下が既存UIの黄色（接近）、60時間超が赤（超過）になる。
 */
(function (root, factory) {
  var core = (typeof module === 'object' && module.exports && typeof require === 'function')
    ? require('../rolling60h-core.js')
    : root.RollingCore;
  var api = factory(core, root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.RollingDemo = api;
})(typeof window !== 'undefined' ? window : globalThis, function (RollingCore, root) {
  'use strict';

  var COMPANY = '架空ロジ';
  var FROM = -9;
  var TO = 4;
  var WARNING_HOURS = 55;

  var DRIVERS = [
    {
      id: 'DEMO-ROLL-01',
      name: '佐藤 葵',
      codeAt: function (off) { return off % 2 === 0 ? '○' : '休'; },
    },
    {
      id: 'DEMO-ROLL-02',
      name: '鈴木 碧',
      codeAt: function (off) {
        if (off === -6 || off === -5 || off === -3 || off === -2) return '○';
        if (off === -1) return 'bike';
        if (off === 0) return 'b2';
        return '休';
      },
    },
    {
      id: 'DEMO-ROLL-03',
      name: '高橋 湊',
      codeAt: function (off) {
        if (off === -6 || off === -5 || off === -3 || off === -2 || off === -1) return '○';
        if (off === 0) return 'bike';
        return '休';
      },
    },
    {
      id: 'DEMO-ROLL-04',
      name: '田中 律',
      codeAt: function (off) { return off >= -5 && off <= 0 ? '❽' : '休'; },
    },
    {
      id: 'DEMO-ROLL-05',
      name: '伊藤 凪',
      codeAt: function (off) { return off === -4 ? 'b1' : '休'; },
    },
  ];

  function todayYmd() {
    var parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    var y = '';
    var m = '';
    var d = '';
    parts.forEach(function (part) {
      if (part.type === 'year') y = part.value;
      if (part.type === 'month') m = part.value;
      if (part.type === 'day') d = part.value;
    });
    return y + '-' + m + '-' + d;
  }

  function hoursOf(code) {
    var normalized = RollingCore.normalizeRollingShiftCode(code);
    var block = RollingCore.getBlockHours(normalized);
    return block.defined && typeof block.hours === 'number' ? block.hours : 0;
  }

  function offsets() {
    var list = [];
    for (var off = FROM; off <= TO; off++) list.push(off);
    return list;
  }

  function buildDemoRollingModel(referenceDate) {
    var dates = offsets().map(function (off) { return RollingCore.addDays(referenceDate, off); });
    var header = ['社名', '名前', 'Transport ID'].concat(dates);
    var rosterRows = [header];
    DRIVERS.forEach(function (driver) {
      var codes = offsets().map(function (off) { return driver.codeAt(off); });
      rosterRows.push([COMPANY, driver.name, driver.id].concat(codes));
    });

    var start = RollingCore.addDays(referenceDate, -6);
    var predictions = [];
    var alerts = [];
    DRIVERS.forEach(function (driver) {
      var days = [];
      var past = 0;
      var todayHours = 0;
      for (var off = -6; off <= 0; off++) {
        var hours = hoursOf(driver.codeAt(off));
        if (off < 0) past += hours;
        else todayHours = hours;
        days.push({
          date: RollingCore.addDays(referenceDate, off),
          hours: hours,
          origin: 'roster-plan',
        });
      }
      var total = past + todayHours;
      predictions.push({
        subjectId: driver.id,
        start: start,
        end: referenceDate,
        predictedTotal: total,
        days: days,
      });
      alerts.push({
        name: driver.name,
        company: COMPANY,
        startDate: start,
        endDate: referenceDate,
        totalHours: total,
        overBy: total > 60 ? total - 60 : 0,
        actualHours: 0,
        rosterHours: total,
        preTodayHours: past,
        todayWindowHours: total,
        disposition: total > 60 ? 'exceed' : 'within',
        basis: 'forecast',
        windowLabel: start + ' 〜 ' + referenceDate,
      });
    });

    var checkedAt = referenceDate + 'T00:00:00.000Z';
    return {
      referenceDate: referenceDate,
      warningHours: WARNING_HOURS,
      rosterRows: rosterRows,
      snapshot: {
        checkedAt: checkedAt,
        basisCounts: { actualExceed: 0, planExceed: 1 },
        alerts: alerts,
      },
      history: {
        runs: [{
          predictedAt: checkedAt,
          referenceDate: referenceDate,
          predictions: predictions,
        }],
      },
    };
  }

  function evaluate(referenceDate) {
    var model = buildDemoRollingModel(referenceDate);
    var parsed = RollingCore.parseMonthlyRosterSheetRows(model.rosterRows);
    var grouped = RollingCore.groupRosterRecordsByDriver(parsed.records);
    var byName = {};
    Object.keys(grouped).forEach(function (key) {
      var group = grouped[key];
      var dateKeys = Object.keys(group.blocksByDate).sort();
      var series = RollingCore.buildContinuousDailySeries(group.blocksByDate, dateKeys[0], dateKeys[dateKeys.length - 1]);
      var windows = RollingCore.computeRollingRisk(series, series, { limitHours: 60, warningHours: WARNING_HOURS });
      var maxStreak = 0;
      var streak = 0;
      series.forEach(function (day) {
        streak = day.dailyTotalHours > 0 ? streak + 1 : 0;
        if (streak > maxStreak) maxStreak = streak;
      });
      var holidayCount = series.filter(function (day) {
        return day.blocks.length === 0 || day.blocks.every(function (block) { return block.code === 'KYU'; });
      }).length;
      byName[group.meta.name] = {
        id: group.meta.transportId,
        over: windows.some(function (window) { return window.over; }),
        warning: windows.some(function (window) { return window.warning; }),
        maxHours: windows.reduce(function (max, window) { return Math.max(max, window.totalHours); }, 0),
        maxStreak: maxStreak,
        holidayCount: holidayCount,
        todayWindow: windows.filter(function (window) { return window.endDate === referenceDate; })[0] || null,
      };
    });
    return { model: model, byName: byName, parseWarnings: parsed.warnings };
  }

  function ensureDemoButton() {
    var reset = document.getElementById('rolling-btn-roster-reset');
    if (!reset || document.getElementById('rolling-demo-start')) return;
    var button = document.createElement('button');
    button.id = 'rolling-demo-start';
    button.type = 'button';
    button.className = 'px-4 py-2 ml-2 bg-amber-500 text-white rounded-lg text-sm font-bold hover:bg-amber-600';
    button.textContent = 'クリックしてデモを開始';
    reset.insertAdjacentElement('afterend', button);
    var note = document.createElement('p');
    note.id = 'rolling-demo-note';
    note.className = 'text-xs text-amber-700 mt-2';
    note.textContent = '架空5名を表示します。佐藤 葵=通常、鈴木 碧=60時間接近、高橋 湊=超過、田中 律=6連勤、伊藤 凪=休日。';
    reset.parentNode.appendChild(note);
    button.addEventListener('click', startDemo);
  }

  function assignRosterFile(rows) {
    var book = XLSX.utils.book_new();
    var sheet = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(book, sheet, 'GDS');
    var buffer = XLSX.write(book, { type: 'array', bookType: 'xlsx' });
    var file = new File([buffer], 'demo-rolling-roster.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    var input = document.getElementById('rolling-file-roster');
    var transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function startDemo() {
    if (!root.RollingUI || !root.DutyRiskDashboard || typeof XLSX === 'undefined') return;
    var today = todayYmd();
    root.RollingUI.onShown();
    var reset = document.getElementById('rolling-btn-roster-reset');
    if (reset) reset.click();
    var ref = document.getElementById('rolling-reference-date');
    var warn = document.getElementById('rolling-warning-hours');
    var limit = document.getElementById('rolling-limit-hours');
    if (ref) ref.value = today;
    if (warn) warn.value = String(WARNING_HOURS);
    if (limit) limit.value = '60';
    var model = buildDemoRollingModel(today);
    assignRosterFile(model.rosterRows);
    showRiskList(model);
  }

  function buildDutyRiskFeed(model) {
    var run = model && model.history && model.history.runs && model.history.runs[0];
    return {
      ok: true,
      snapshot: model ? model.snapshot : null,
      historyRun: run || null,
    };
  }

  function jsonResponse(body) {
    return Promise.resolve(new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
  }

  function showRiskList(model) {
    var previous = root.fetch;
    if (previous && previous._demoDutyRisk) {
      previous._demoModel = model;
    } else {
      var wrapped = function (url) {
        var urlStr = typeof url === 'string' ? url : (url && url.url ? url.url : '');
        var current = wrapped._demoModel;
        if (current && urlStr.indexOf('/duty-risk-feed') >= 0) {
          return jsonResponse(buildDutyRiskFeed(current));
        }
        if (current && urlStr.indexOf('/local/inoichi-rolling-snapshot.json') >= 0) {
          return jsonResponse(current.snapshot);
        }
        if (current && urlStr.indexOf('/local/rolling60h-history.json') >= 0) {
          return jsonResponse(current.history);
        }
        return previous.apply(root, arguments);
      };
      wrapped._demoDutyRisk = true;
      wrapped._demoModel = model;
      root.fetch = wrapped;
    }
    var riskRoot = document.getElementById('duty-risk-root');
    root.DutyRiskDashboard.mount(riskRoot);
  }

  function onTabShown() {
    if (!root.RollingUI) return;
    root.RollingUI.onShown();
    ensureDemoButton();
  }

  return {
    WARNING_HOURS: WARNING_HOURS,
    todayYmd: todayYmd,
    buildDemoRollingModel: buildDemoRollingModel,
    buildDutyRiskFeed: buildDutyRiskFeed,
    evaluate: evaluate,
    onTabShown: onTabShown,
    startDemo: startDemo,
  };
});
