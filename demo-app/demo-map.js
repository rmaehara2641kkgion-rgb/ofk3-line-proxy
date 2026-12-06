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

  var demoMap = null;
  var programmaticClick = false;
  var mapHooksReady = false;

  var CLOCK_BADGE = '<span style="position:absolute;top:-18px;right:-18px;font-size:12px;line-height:1;background:#fff;border-radius:50%;padding:1px;pointer-events:none;">⏰</span>';

  function applyDemoClockBadge(html) {
    if (!html || html.indexOf('3px solid #b91c1c') < 0) return html;
    var next = html
      .replace('border:3px solid #b91c1c', 'border:2px solid #fff')
      .replace('box-shadow:0 0 0 2px #fecaca, 0 1px 3px rgba(0,0,0,.35)', 'box-shadow:0 1px 3px rgba(0,0,0,.35)');
    if (next.indexOf('position:relative') < 0) next = next.replace('style="', 'style="position:relative;');
    if (next.indexOf('⏰') < 0) next = next.replace('</div>', CLOCK_BADGE + '</div>');
    return next;
  }

  function markerHtml(options) {
    return (options && options.icon && options.icon.options && options.icon.options.html) || '';
  }

  function collectVisible(map) {
    var points = [];
    if (!map || typeof map.eachLayer !== 'function') return points;
    map.eachLayer(function (layer) {
      if (!layer || typeof layer.eachLayer !== 'function') return;
      layer.eachLayer(function (marker) {
        if (!marker || marker.__demoFaded || typeof marker.getLatLng !== 'function') return;
        points.push(marker.getLatLng());
      });
    });
    return points;
  }

  function installMapHooks() {
    if (mapHooksReady || !root.L || typeof root.L.marker !== 'function' || typeof root.L.map !== 'function') return;
    mapHooksReady = true;
    var origMarker = root.L.marker;
    root.L.marker = function (latlng, options) {
      if (options && options.icon && options.icon.options) {
        options.icon.options.html = applyDemoClockBadge(options.icon.options.html || '');
      }
      var marker = origMarker(latlng, options);
      marker.__demoFaded = /opacity:\s*0\.(28|35)/.test(markerHtml(options));
      var origOnAdd = marker.onAdd;
      marker.onAdd = function () {
        var result = origOnAdd.apply(this, arguments);
        if (this.__demoFaded && this._icon) this._icon.style.display = 'none';
        return result;
      };
      return marker;
    };
    var origMap = root.L.map;
    root.L.map = function (el, opts) {
      var map = origMap(el, opts);
      var container = map.getContainer && map.getContainer();
      if (container && container.id === 'ofk3-dmap-canvas') {
        demoMap = map;
        var origFit = map.fitBounds;
        map.fitBounds = function (bounds, options) {
          var visible = collectVisible(map);
          if (!visible.length || !root.L.latLngBounds) return origFit.apply(map, arguments);
          return origFit.call(map, root.L.latLngBounds(visible), options || { padding: [28, 28] });
        };
        map.on('popupopen', function () {
          root.__demoMarkerHintDone = true;
          syncHints();
        });
      }
      return map;
    };
  }

  function selectedRouteCode() {
    if (typeof document === 'undefined') return '';
    var buttons = document.querySelectorAll('#ofk3-dmap-legend [data-dmap-route]');
    var solid = [];
    var dim = false;
    var i;
    for (i = 0; i < buttons.length; i++) {
      var opacity = buttons[i].style.opacity;
      if (opacity === '.55' || opacity === '0.55') dim = true;
      else solid.push(buttons[i].getAttribute('data-dmap-route') || '');
    }
    if (dim && solid.length === 1) return solid[0];
    return '';
  }

  function routeButton(code) {
    var buttons = document.querySelectorAll('#ofk3-dmap-legend [data-dmap-route]');
    var i;
    for (i = 0; i < buttons.length; i++) {
      if (buttons[i].getAttribute('data-dmap-route') === code) return buttons[i];
    }
    return null;
  }

  function fitDemoMap() {
    if (!demoMap) return;
    var visible = collectVisible(demoMap);
    if (visible.length && root.L && root.L.latLngBounds) {
      demoMap.fitBounds(root.L.latLngBounds(visible), { padding: [28, 28] });
    }
  }

  function syncHints() {
    if (typeof document === 'undefined') return;
    var course = document.getElementById('demo-dmap-course-hint');
    var marker = document.getElementById('demo-dmap-marker-hint');
    if (course) course.style.display = root.__demoCourseHintDone ? 'none' : 'block';
    if (marker) marker.style.display = root.__demoMarkerHintDone ? 'none' : 'block';
  }

  function finishDashboardHint() {
    root.__demoMapHintDone = true;
    var hint = document.getElementById('demo-map-open-hint');
    if (hint && hint.parentNode) hint.parentNode.removeChild(hint);
  }

  function focusRoute(routeCode) {
    if (!routeCode || typeof document === 'undefined') return;
    var button = routeButton(routeCode) || document.querySelector('[data-dmap-route="' + routeCode + '"]');
    if (!button) return;
    programmaticClick = true;
    button.click();
    programmaticClick = false;
  }

  function showAllRoutes() {
    var code = selectedRouteCode();
    var button = code ? routeButton(code) : null;
    if (button) {
      programmaticClick = true;
      button.click();
      programmaticClick = false;
    }
    root.__demoCourseHintDone = true;
    syncHints();
    fitDemoMap();
  }

  function bindMapChrome() {
    if (typeof document === 'undefined' || bindMapChrome.done) return;
    var overlay = document.getElementById('ofk3-delivery-map-overlay');
    if (!overlay) return;
    bindMapChrome.done = true;
    var showAll = document.getElementById('demo-dmap-show-all');
    if (showAll) {
      showAll.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        showAllRoutes();
      });
    }
    overlay.addEventListener('click', function (ev) {
      var target = ev.target;
      if (!target || !target.closest) return;
      if (target.closest('#demo-dmap-show-all')) return;
      var modeButton = target.closest('[data-dmap-mode]');
      if (modeButton) {
        var keep = selectedRouteCode();
        setTimeout(function () {
          if (keep && selectedRouteCode() !== keep) {
            var button = routeButton(keep);
            if (button) {
              programmaticClick = true;
              button.click();
              programmaticClick = false;
            }
          }
          syncHints();
          fitDemoMap();
        }, 0);
        return;
      }
      if (target.closest('[data-dmap-route]')) {
        if (!programmaticClick) root.__demoCourseHintDone = true;
        setTimeout(function () {
          syncHints();
          fitDemoMap();
        }, 0);
      }
    }, true);
  }

  function open(routeCode, sources) {
    if (!root.OFK3DeliveryMap || typeof root.OFK3DeliveryMap.open !== 'function') return;
    installMapHooks();
    bindMapChrome();
    var model = currentModel(sources);
    install(model, sources && sources.timeWindows);
    root.OFK3DeliveryMap.open('routeSequence');
    focusRoute(routeCode);
    finishDashboardHint();
    syncHints();
    fitDemoMap();
  }

  function openTimeWindow(sources) {
    if (!root.OFK3DeliveryMap || typeof root.OFK3DeliveryMap.open !== 'function') return;
    installMapHooks();
    bindMapChrome();
    var model = currentModel(sources);
    install(model, sources && sources.timeWindows);
    root.OFK3DeliveryMap.open('tw-extract');
    finishDashboardHint();
    syncHints();
    fitDemoMap();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindMapChrome);
    else bindMapChrome();
  }

  return {
    buildDemoMapModel: buildDemoMapModel,
    applyDemoClockBadge: applyDemoClockBadge,
    open: open,
    openTimeWindow: openTimeWindow,
    installed: function () { return installed; }
  };
});
