/**
 * デモ専用。本番の AssignSupport / AssignSupportCore は変更しない。
 * 架空のエリア経験を既存の経験一覧とコース交換最適化に渡す。
 */
(function (root, factory) {
  var core = (typeof module === 'object' && module.exports && typeof require === 'function')
    ? require('../assign-support-core.js')
    : root.AssignSupportCore;
  var api = factory(core, root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.OFK3DemoOptimize = api;
})(typeof window !== 'undefined' ? window : globalThis, function (Core, root) {
  'use strict';

  function experienceRecord(tid, name, area, days, primaryCount, packages) {
    return {
      transportId: tid,
      driverName: name,
      area: area,
      experienceDays: days,
      lastVisitDate: '2026-11-18',
      stops: days * 16,
      packages: packages,
      primaryCount: primaryCount,
      splitCount: 0,
      rescueCount: 0,
      confidence: days >= 6 ? 'high' : ''
    };
  }

  var FLEET_AREAS = ['姪浜', '愛宕', '福重', '室見', '今宿', '周船寺'];

  function buildFleetExperienceRecords(drivers) {
    var list = drivers || [];
    var records = [];
    var i;
    var a;
    for (i = 0; i < list.length; i++) {
      var driver = list[i];
      if (!driver || !driver.tid) continue;
      var areaCount = 2 + (i % 4);
      var name = driver.name || driver.driverName || '';
      for (a = 0; a < areaCount; a++) {
        var area = FLEET_AREAS[(i + a) % FLEET_AREAS.length];
        var days = 1 + ((i * 17 + a * 13 + 5) % 60);
        var primary = Math.max(1, Math.round(days * 0.7));
        records.push(experienceRecord(driver.tid, name, area, days, primary, days * 20 + (i % 7) * 5));
      }
    }
    return records;
  }

  function experienceForDisplay(core, model, drivers) {
    var records = (model.records || []).concat(buildFleetExperienceRecords(drivers));
    var known = {};
    records.forEach(function (rec) { known[rec.transportId] = true; });
    var knownSet = typeof Set === 'function' ? new Set(Object.keys(known)) : { size: 0, has: function () { return false; } };
    return core.buildExperienceDbFromRecords(records, { knownTransportIds: knownSet });
  }

  function demoDrivers() {
    if (root && root.DEMO_DRIVERS) return root.DEMO_DRIVERS;
    if (typeof DEMO_DRIVERS !== 'undefined') return DEMO_DRIVERS;
    return [];
  }

  function buildDemoOptimizeModel(core) {
    core = core || Core;
    var people = [
      ['DEMO-EXP-01', '青葉 蓮', '姪浜', 12, 9, 620],
      ['DEMO-EXP-02', '黒田 凪', '百道', 11, 8, 540],
      ['DEMO-EXP-03', '白石 律', '今宿', 8, 6, 410],
      ['DEMO-EXP-04', '緑川 湊', '周船寺', 14, 10, 700],
      ['DEMO-EXP-05', '赤坂 碧', '愛宕', 15, 11, 760]
    ];
    var records = people.map(function (p) {
      return experienceRecord(p[0], p[1], p[2], p[3], p[4], p[5]);
    });
    records.push(experienceRecord('DEMO-EXP-05', '赤坂 碧', '今宿', 6, 4, 220));
    records.push(experienceRecord('DEMO-EXP-05', '赤坂 碧', '姪浜', 3, 2, 90));

    var known = {};
    people.forEach(function (p) { known[p[0]] = true; });
    var knownSet = typeof Set === 'function' ? new Set(Object.keys(known)) : null;
    var experience = core.buildExperienceDbFromRecords(records, { knownTransportIds: knownSet || { size: 0, has: function () { return false; } } });

    var specs = [
      ['DCX11', '百道', '青葉 蓮', 'DEMO-EXP-01', 110],
      ['DCX12', '姪浜', '黒田 凪', 'DEMO-EXP-02', 110],
      ['DCX21', '周船寺', '白石 律', 'DEMO-EXP-03', 100],
      ['DCX22', '今宿', '緑川 湊', 'DEMO-EXP-04', 100]
    ];
    var routes = specs.map(function (s) {
      return {
        routeCode: s[0],
        packages: s[4],
        stops: 36,
        areas: [{ label: s[1], role: 'primary', count: 36 }]
      };
    });
    var assignments = specs.map(function (s) {
      return {
        routeCode: s[0],
        driverName: s[2],
        transportId: s[3],
        serviceType: 'Standard',
        departure: '09:00',
        totalDeliveries: s[4],
        allDestinations: 36,
        capability: 22
      };
    });
    var workers = people.slice(0, 4).map(function (p) {
      return {
        name: p[1],
        driverName: p[1],
        transportId: p[0],
        shiftCode: '〇',
        assignRole: 'regular',
        arrivalTime: '08:30'
      };
    });
    var drivers = {};
    var transportIds = {};
    people.forEach(function (p) {
      drivers[p[1]] = { packagesPerHour: 22, driverId: p[0], workDays: p[3] };
      transportIds[p[1]] = p[0];
    });
    var schedule = people.slice(0, 4).map(function (p) {
      return {
        name: p[1],
        transportId: p[0],
        shiftCode: '〇',
        arrivalTime: '08:30',
        assignRole: 'regular'
      };
    });
    return {
      records: records,
      experience: experience,
      routes: routes,
      assignments: assignments,
      workers: workers,
      drivers: drivers,
      transportIds: transportIds,
      schedule: schedule,
      packagesPerHour: 22
    };
  }

  var bound = false;
  var assignLabelInstalled = false;
  var ASSIGN_LABEL_BOXES = {
    'as-suggest-results': true,
    'as-manifest-summary': true,
    'wh60-rolling-subpanel': true
  };
  var alertWrapped = false;

  function relabelDemoAssignText(value) {
    if (typeof value !== 'string' || value.indexOf('GDS') < 0) return value;
    var next = value
      .split('GDSアサイン').join('標準アサイン')
      .split('現在GDSにアサイン').join('現在標準アサイン')
      .split('GDS対象外').join('標準アサイン対象外');
    if (next.indexOf('GDS') >= 0) next = next.split('GDS').join('標準アサイン');
    return next;
  }

  function installAssignDisplayLabel() {
    if (assignLabelInstalled || typeof Element === 'undefined') return;
    var desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    if (!desc || typeof desc.set !== 'function') return;
    Object.defineProperty(Element.prototype, 'innerHTML', {
      configurable: true,
      enumerable: desc.enumerable,
      get: desc.get,
      set: function (value) {
        if (this && ASSIGN_LABEL_BOXES[this.id]) value = relabelDemoAssignText(value);
        desc.set.call(this, value);
      }
    });
    assignLabelInstalled = true;
    if (root && typeof root.alert === 'function' && !alertWrapped) {
      var origAlert = root.alert;
      root.alert = function (message) {
        var args = Array.prototype.slice.call(arguments);
        if (args.length) args[0] = relabelDemoAssignText(args[0]);
        return origAlert.apply(root, args);
      };
      alertWrapped = true;
    }
    if (typeof document !== 'undefined') {
      Object.keys(ASSIGN_LABEL_BOXES).forEach(function (id) {
        var node = document.getElementById(id);
        if (node && typeof node.innerHTML === 'string' && node.innerHTML.indexOf('GDS') >= 0) {
          node.innerHTML = node.innerHTML;
        }
      });
    }
  }

  function removeDemoAssignments() {
    if (typeof assignmentData === 'undefined') return;
    var i;
    for (i = assignmentData.length - 1; i >= 0; i--) {
      if (String(assignmentData[i].routeCode || '').indexOf('DCX') === 0) assignmentData.splice(i, 1);
    }
  }

  function install(options) {
    options = options || {};
    if (!Core || !root.AssignSupport || typeof assignmentData === 'undefined' || typeof driverDB === 'undefined') return;
    var model = buildDemoOptimizeModel(Core);
    removeDemoAssignments();
    if (options.assignments) {
      model.assignments.forEach(function (row) { assignmentData.push(row); });
    }
    Object.keys(model.drivers).forEach(function (name) {
      driverDB[name] = model.drivers[name];
      if (typeof transportIDs !== 'undefined') transportIDs[name] = model.transportIds[name];
    });
    if (typeof tenkoSchedule !== 'undefined') {
      model.schedule.forEach(function (row) {
        var exists = tenkoSchedule.some(function (item) { return item && item.transportId === row.transportId; });
        if (!exists) tenkoSchedule.push(row);
      });
    }
    if (typeof root.getTodayJst === 'function') {
      root.tenkoScheduleMeta = { targetDate: root.getTodayJst() };
    }
    var state = root.AssignSupport.getState();
    state.experience = experienceForDisplay(Core, model, demoDrivers());
    state.experienceUpdatedAt = '2026-11-18';
    state.experienceLoadError = '';
    state.manifestRoutes = model.routes;
    state.manifestCycleDetected = 1;
    state.manifestCycleManual = 0;
    state.manifestCycleAmbiguous = false;
    state.manifestFileNames = ['OFK3_CYCLE_1_DEMO.xlsx'];
    state.suggestionsGenerated = false;
    root.AssignSupport.renderAll();
  }

  function clearTransient() {
    removeDemoAssignments();
    if (!Core) return;
    var model = buildDemoOptimizeModel(Core);
    Object.keys(model.drivers).forEach(function (name) {
      if (typeof driverDB !== 'undefined') delete driverDB[name];
      if (typeof transportIDs !== 'undefined') delete transportIDs[name];
    });
    if (typeof tenkoSchedule !== 'undefined') {
      var i;
      for (i = tenkoSchedule.length - 1; i >= 0; i--) {
        if (tenkoSchedule[i] && String(tenkoSchedule[i].transportId || '').indexOf('DEMO-EXP-') === 0) {
          tenkoSchedule.splice(i, 1);
        }
      }
    }
  }

  function bindOptimizeClick() {
    if (bound || typeof document === 'undefined') return;
    var button = document.getElementById('as-generate-suggestions-btn');
    if (!button) return;
    button.addEventListener('click', function () { install({ assignments: true }); }, true);
    bound = true;
  }

  if (typeof document !== 'undefined') {
    installAssignDisplayLabel();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindOptimizeClick);
    else bindOptimizeClick();
  }

  return {
    buildDemoOptimizeModel: buildDemoOptimizeModel,
    buildFleetExperienceRecords: buildFleetExperienceRecords,
    experienceForDisplay: experienceForDisplay,
    relabelDemoAssignText: relabelDemoAssignText,
    install: install,
    clearTransient: clearTransient
  };
});
