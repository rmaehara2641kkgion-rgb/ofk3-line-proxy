/**
 * デモ専用。本番の OFK3DeliveryMap / OFK3RouteSequence は変更しない。
 * 架空の停留所を既存の getRouteStops / twExtractedData に渡し、番号付き巡回順と時間指定マークを出す。
 */
(function (root, factory) {
  var sequence = (typeof module === 'object' && module.exports && typeof require === 'function')
    ? require('../cortex-route-sequence.js')
    : root.OFK3RouteSequence;
  var api = factory(sequence, root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.OFK3DemoMap = api;
})(typeof window !== 'undefined' ? window : globalThis, function (RouteSequence, root) {
  'use strict';

  function hasCoord(lat, lng) {
    var a = Number(lat);
    var b = Number(lng);
    return isFinite(a) && isFinite(b) && !(a === 0 && b === 0);
  }

  function buildDemoMapModel(cycleData, addrMaster, assignmentData) {
    var routes = Object.keys(cycleData || {});
    var drivers = {};
    (assignmentData || []).forEach(function (row) {
      if (row && row.routeCode) drivers[row.routeCode] = row.driverName || '';
    });
    var routeStops = [];
    var priorityStops = [];
    var packages = [];
    var timeWindows = [];
    routes.forEach(function (code) {
      var addresses = cycleData[code] || [];
      addresses.forEach(function (address, index) {
        var geo = addrMaster && (addrMaster[address] || null);
        if (!geo || !hasCoord(geo.lat, geo.lng)) return;
        var seq = index + 1;
        var priority = seq <= 2;
        var stop = {
          routeCode: code,
          driverName: drivers[code] || '',
          sequenceNumber: seq,
          stop: seq,
          address: address,
          latitude: Number(geo.lat),
          longitude: Number(geo.lng),
          plannedEndClock: priority ? '12:30' : '15:30',
          packageCount: 1
        };
        routeStops.push(stop);
        if (priority) {
          priorityStops.push(stop);
          packages.push({
            routeCode: code,
            stop: seq,
            trackingId: 'DEMO-' + code + '-' + seq
          });
        }
        if (priority || seq === 4) {
          timeWindows.push({
            routeCode: code,
            stop: seq,
            seqNo: String(seq),
            timeWindow: priority ? '08:00-13:00' : '14:00-16:00',
            address: address,
            trackingId: 'DEMO-' + code + '-' + seq,
            driverName: drivers[code] || '',
            latitude: Number(geo.lat),
            longitude: Number(geo.lng)
          });
        }
      });
    });
    return {
      routeStops: routeStops,
      priorityStops: priorityStops,
      entry: {
        stopCount: priorityStops.length,
        packageCount: packages.length,
        packages: packages
      },
      timeWindows: timeWindows,
      sequence: RouteSequence && RouteSequence.buildRouteSequenceModel
        ? RouteSequence.buildRouteSequenceModel(routeStops, packages)
        : null
    };
  }

  var installed = false;

  var sourcesTimeWindows = null;

  function install(model, timeWindows) {
    sourcesTimeWindows = timeWindows;
    var holder = {
      routeStops: model.routeStops,
      priorityStops: model.priorityStops,
      entry: model.entry
    };
    root.OFK3Cortex13 = {
      __demo: true,
      getRouteStops: function () { return holder.routeStops; },
      getStops: function () { return holder.priorityStops; },
      getEntry: function () { return holder.entry; },
      getPackages: function () { return holder.entry.packages || []; }
    };
    installed = true;
    var extracted = sourcesTimeWindows;
    if (!Array.isArray(extracted)) extracted = [];
    if (extracted.length === 0) {
      model.timeWindows.forEach(function (item) { extracted.push(item); });
      if (root.twExtractedData !== extracted) root.twExtractedData = extracted;
      return;
    }
    extracted.forEach(function (item, index) {
      if (!item || hasCoord(item.latitude, item.longitude)) return;
      var sample = model.timeWindows[index % model.timeWindows.length];
      if (!sample) return;
      item.latitude = sample.latitude;
      item.longitude = sample.longitude;
      if (!item.seqNo) item.seqNo = sample.seqNo;
    });
  }

  function currentModel(sources) {
    sources = sources || {};
    return buildDemoMapModel(
      sources.cycleData || {},
      sources.addrMaster || {},
      sources.assignmentData || []
    );
  }

  function focusRoute(routeCode) {
    if (!routeCode || typeof document === 'undefined') return;
    var button = document.querySelector('[data-dmap-route="' + routeCode + '"]');
    if (button) button.click();
  }

  function open(routeCode, sources) {
    if (!root.OFK3DeliveryMap || typeof root.OFK3DeliveryMap.open !== 'function') return;
    var model = currentModel(sources);
    install(model, sources && sources.timeWindows);
    root.OFK3DeliveryMap.open('routeSequence');
    focusRoute(routeCode);
  }

  function openTimeWindow(sources) {
    if (!root.OFK3DeliveryMap || typeof root.OFK3DeliveryMap.open !== 'function') return;
    var model = currentModel(sources);
    install(model, sources && sources.timeWindows);
    root.OFK3DeliveryMap.open('tw-extract');
  }

  return {
    buildDemoMapModel: buildDemoMapModel,
    open: open,
    openTimeWindow: openTimeWindow,
    installed: function () { return installed; }
  };
});
