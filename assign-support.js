/**
 * OFK3 アサイン支援 UI（Phase 1 + 常設エリア経験DB）
 * 依存: AssignSupportCore, XLSX, transportIDs, resolveDriverKey, findDriver, parseShiftForExec
 */
(function () {
  'use strict';

  var state = {
    experience: null,
    experienceUpdatedAt: '',
    experienceLoadError: '',
    experienceSaving: false,
    experienceSnapshot: null,
    experienceMode: '',
    inactiveSnapshotThroughDate: '',
    experienceEvents: { routeCaptures: {}, items: {} },
    experienceUpdatedAtRaw: '',
    experienceLastAggregatedDate: '',
    experienceLastAggregatedAt: '',
    pendingUpload: null,
    selectedTransportId: '',
    manifestRoutes: [],
    manifestFileNames: [],
    manifestCycleDetected: null,
    manifestCycleManual: null,
    manifestCycleAmbiguous: false,
    cycleEligibilityStats: null,
    shiftWorkers: [],
    shiftSource: '',
    shiftLinkStats: { mappedCount: 0, unmappedNames: [] },
    scheduleWorkerStats: null,
    scheduleLoadError: '',
    suggestionsGenerated: false,
    rescueCount: 0,
  };

  function el(id) {
    return document.getElementById(id);
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getKnownTransportIds() {
    return AssignSupportCore.buildKnownTransportIdSet(typeof transportIDs !== 'undefined' ? transportIDs : {});
  }

  function getFindDriverFn() {
    return typeof findDriver === 'function' ? findDriver : null;
  }

  function getResolveDriverKeyFn() {
    return typeof resolveDriverKey === 'function' ? resolveDriverKey : null;
  }

  function getTransportIDsMap() {
    return typeof transportIDs !== 'undefined' ? transportIDs : {};
  }

  function readJsonFromLocalStorage(key) {
    try {
      return JSON.parse(localStorage.getItem(key) || '{}');
    } catch (e) {
      return {};
    }
  }

  function readTransportIdsFromLocalStorage() {
    return readJsonFromLocalStorage('transportIDs');
  }

  function readDriverJapaneseNamesForDiagnosis() {
    if (typeof driverJapaneseNames !== 'undefined') return driverJapaneseNames;
    return readJsonFromLocalStorage('driverJapaneseNames');
  }

  function gatherTransportIdsForDiagnosis() {
    var lsMap = readTransportIdsFromLocalStorage();
    var lsKeys = Object.keys(lsMap);
    var globalDefined = typeof transportIDs !== 'undefined';
    var globalMap = globalDefined ? transportIDs : {};
    var globalKeys = globalDefined ? Object.keys(globalMap) : [];
    var windowDefined = typeof window !== 'undefined' && typeof window.transportIDs !== 'undefined';
    var windowMap = windowDefined ? window.transportIDs : {};
    var windowKeys = windowDefined ? Object.keys(windowMap) : [];
    var usedMap = globalDefined ? globalMap : windowDefined ? windowMap : lsMap;
    var usedSource = globalDefined
      ? 'global transportIDs (inline script let)'
      : windowDefined
        ? 'window.transportIDs'
        : 'localStorage only (global/window transportIDs undefined)';

    return {
      globalDefined: globalDefined,
      globalCount: globalKeys.length,
      globalSample: globalKeys.slice(0, 10).map(function (k) {
        return { key: k, value: globalMap[k] };
      }),
      windowDefined: windowDefined,
      windowCount: windowKeys.length,
      windowSample: windowKeys.slice(0, 10).map(function (k) {
        return { key: k, value: windowMap[k] };
      }),
      localStorageCount: lsKeys.length,
      localStorageSample: lsKeys.slice(0, 10).map(function (k) {
        return { key: k, value: lsMap[k] };
      }),
      map: usedMap,
      usedSource: usedSource,
      mismatch: globalDefined && globalKeys.length !== lsKeys.length,
    };
  }

  function logShiftTransportIdDiagnosis(workers, linkStats) {
    if (!workers || !workers.length || typeof AssignSupportCore.diagnoseTransportIdLinking !== 'function') {
      return null;
    }

    linkStats = linkStats || {};
    var tidSources = gatherTransportIdsForDiagnosis();
    var driverDbMap = typeof driverDB !== 'undefined' ? driverDB : {};
    var driverDbCount = Object.keys(driverDbMap).length;
    var jpNames = readDriverJapaneseNamesForDiagnosis();

    var report = AssignSupportCore.diagnoseTransportIdLinking({
      workers: workers,
      transportIDs: tidSources.map,
      resolveDriverKeyFn: getResolveDriverKeyFn(),
      driverDB: driverDbMap,
      driverJapaneseNames: jpNames,
      sampleLimit: 10,
      transportIDsSource: tidSources.usedSource,
      globalTransportIDsDefined: tidSources.globalDefined,
      globalTransportIDsCount: tidSources.globalCount,
      globalTransportIDsSample: tidSources.globalSample,
      windowTransportIDsDefined: tidSources.windowDefined,
      windowTransportIDsCount: tidSources.windowCount,
      windowTransportIDsSample: tidSources.windowSample,
      localStorageCount: tidSources.localStorageCount,
      localStorageSample: tidSources.localStorageSample,
      masterLoadStatus: typeof window !== 'undefined' ? window.__ofk3MasterLoadStatus || null : null,
      shiftProcessedAt: Date.now(),
      attendanceCount: workers.length,
      mappedCount: linkStats.mappedCount || 0,
      unmappedCount: (linkStats.unmappedNames || []).length,
      unmappedNames: linkStats.unmappedNames || [],
    });

    console.group('[AssignSupport] TransportID 紐付診断');
    console.log('診断時刻:', report.at);
    console.log('自動判定:', report.inferredCase, '-', report.inferredCaseLabel);

    console.log('=== マスタ状態 ===');
    console.table([
      {
        'transportIDs.totalKeys': report.transportIDs.totalKeys,
        'localStorage件数': report.meta.localStorageCount,
        'global参照可能': report.meta.globalTransportIDsDefined,
        'global件数': report.meta.globalTransportIDsCount,
        'window.transportIDs有無': report.meta.windowTransportIDsDefined,
        'window件数': report.meta.windowTransportIDsCount,
        driverJapaneseNames件数: report.meta.driverJapaneseNamesCount,
        driverDB件数: report.meta.driverDBCount,
      },
    ]);
    console.log('transportIDs 参照ソース:', report.meta.transportIDsSource);
    console.log('__ofk3MasterLoadStatus:', report.meta.masterLoadStatus || '(未設定)');
    if (tidSources.mismatch) {
      console.warn(
        'global と localStorage の件数不一致:',
        report.meta.globalTransportIDsCount,
        'vs',
        report.meta.localStorageCount
      );
    }
    console.log('transportIDs 先頭10件:');
    console.table(report.transportIDs.first10);
    if (report.meta.localStorageSample.length) {
      console.log('localStorage transportIDs 先頭10件:', report.meta.localStorageSample);
    }

    console.log('=== シフト側 ===');
    console.table([
      {
        出勤者数: report.shift.attendanceCount,
        TransportID紐付成功数: report.shift.mappedCount,
        未紐付人数: report.shift.unmappedCount,
      },
    ]);
    if (report.shift.unmappedNames.length) {
      console.log('未紐付氏名:', report.shift.unmappedNames.join('、'));
    }

    console.log('=== 代表10名 ===');
    console.table(report.representativeTable);

    console.log('=== 代表3名 対応表 ===');
    console.table(report.representative3);

    console.log('JSON確認: copy(JSON.stringify(window.__lastShiftTidDiagnosis, null, 2))');
    console.groupEnd();

    if (typeof window !== 'undefined') {
      window.__lastShiftTidDiagnosis = report;
    }
    return report;
  }

  function getCapability(driverName, transportId) {
    return AssignSupportCore.getPackagesPerHour(
      driverName,
      transportId,
      getFindDriverFn(),
      getTransportIDsMap(),
      getResolveDriverKeyFn()
    );
  }

  function formatCapability(value) {
    if (value == null || !isFinite(value)) return '-';
    return Number(value).toFixed(1) + '個/h';
  }

  function readFileAsRows(file, cb) {
    var reader = new FileReader();
    reader.onload = function (e) {
      try {
        var name = (file.name || '').toLowerCase();
        if (name.endsWith('.csv')) {
          var text = new TextDecoder('utf-8').decode(e.target.result);
          if (text.indexOf('\ufffd') >= 0) {
            text = new TextDecoder('shift-jis').decode(e.target.result);
          }
          var lines = text.split(/\r?\n/).filter(function (l) {
            return l.trim();
          });
          var rows = lines.map(function (line) {
            return line.split(',').map(function (c) {
              return c.replace(/^"|"$/g, '').trim();
            });
          });
          cb(null, rows);
          return;
        }
        var data = new Uint8Array(e.target.result);
        var wb = XLSX.read(data, { type: 'array' });
        var sheet = wb.Sheets[wb.SheetNames[0]];
        var json = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
        cb(null, json);
      } catch (err) {
        cb(err);
      }
    };
    reader.onerror = function () {
      cb(new Error('ファイル読込に失敗しました'));
    };
    reader.readAsArrayBuffer(file);
  }

  function applyExperienceDb(db, updatedAt) {
    state.experience = db;
    state.experienceUpdatedAt = updatedAt || (db && db.stats && db.stats.lastDate) || '';
  }

  // ===== エリア経験DB（Snapshot Layer + Experience Event Layer） =====

  var RESOLUTION_REASON_LABELS = {
    not_in_master: 'マスタに該当氏名なし',
    multiple_candidates: '複数候補（同姓同名等）',
    master_has_no_transport_id: 'マスタにTransportID未登録',
    tid_already_in_snapshot: '解決先TIDが既にTransportID付き行を持つ',
    tid_shared_by_multiple_names: '複数の氏名が同一TIDに一致',
    empty_name: '氏名空欄',
  };
  var RESOLUTION_METHOD_LABELS = {
    exact_name: '氏名一致',
    master_japanese_name: 'マスタ日本語名一致',
    alias: '別名(alias)',
  };

  function getAreaExperienceCore() {
    return typeof AreaExperienceCore !== 'undefined' ? AreaExperienceCore : null;
  }

  function getDriverJapaneseNamesMap() {
    return typeof driverJapaneseNames !== 'undefined' ? driverJapaneseNames : readJsonFromLocalStorage('driverJapaneseNames');
  }

  function getDriverNameAliasesMap() {
    return typeof driverNameAliases !== 'undefined' ? driverNameAliases : readJsonFromLocalStorage('driverNameAliases');
  }

  function getDriverNameByTid() {
    var map = getTransportIDsMap();
    var out = {};
    Object.keys(map).forEach(function (name) {
      var tid = String(map[name] || '').trim();
      if (tid && !out[tid]) out[tid] = name;
    });
    return out;
  }

  function todayJstString() {
    return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  }

  /** 保存済み snapshot + events から最新の経験DBを作り state.experience へ入れる */
  function rebuildExperienceFromLayers() {
    var AEC = getAreaExperienceCore();
    if (!AEC || !state.experienceSnapshot) return;
    var events = AEC.collectExperienceEvents(state.experienceEvents);
    var merged = AEC.mergeSnapshotAndEvents(state.experienceSnapshot, events, {
      knownTransportIds: getKnownTransportIds(),
      driverNameByTid: getDriverNameByTid(),
    });
    applyExperienceDb(merged, state.experienceUpdatedAtRaw);
  }

  function loadExperienceFromServer(cb) {
    state.experienceLoadError = '';
    fetch('/area-experience-master?action=get')
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        var AEC = getAreaExperienceCore();
        var d = data && data.data;
        var mode = d ? d.mode || (d.snapshot ? 'snapshot' : 'legacy_records') : '';
        state.experienceMode = mode;
        state.inactiveSnapshotThroughDate = '';
        if (data.status === 'ok' && d && d.snapshot && mode === 'snapshot' && AEC) {
          var restored = AEC.restoreSnapshotLayer(d.snapshot);
          if (restored.ok) {
            state.experienceSnapshot = restored;
            state.experienceEvents = d.events || { routeCaptures: {}, items: {} };
            state.experienceUpdatedAtRaw = d.updatedAt || '';
            state.experienceLastAggregatedDate = d.lastAggregatedDate || '';
            state.experienceLastAggregatedAt = d.lastAggregatedAt || '';
            rebuildExperienceFromLayers();
          } else {
            state.experienceLoadError = '保存済みスナップショットの復元に失敗: ' + (restored.errors || []).join(' / ');
          }
        } else if (data.status === 'ok' && d && d.records && d.records.length) {
          // 旧形式 / Legacy records モード: records のみ（Events とは結合しない）
          if (d.snapshot && d.snapshot.snapshotThroughDate) state.inactiveSnapshotThroughDate = d.snapshot.snapshotThroughDate;
          var rebuilt = AssignSupportCore.buildExperienceDbFromRecords(d.records, {
            knownTransportIds: getKnownTransportIds(),
          });
          if (rebuilt.ok) {
            state.experienceSnapshot = null;
            applyExperienceDb(rebuilt, d.updatedAt || '');
          }
        } else if (data.status === 'error' && data.message && data.message.indexOf('not configured') >= 0) {
          state.experienceLoadError = 'GAS未設定（メモリのみ・セッション中のみ利用可）';
        } else if (data.status !== 'ok') {
          state.experienceLoadError = data.message || '読込エラー';
        }
        if (cb) cb();
      })
      .catch(function (e) {
        state.experienceLoadError = e.message || 'GAS接続エラー';
        if (cb) cb();
      });
  }

  /** GAS が新action（saveSnapshot等）に対応しているか確認（旧GASへ新UIが送って unknown action になるのを防ぐ） */
  function checkGasCapabilities(requiredAction, cb) {
    fetch('/area-experience-master?action=capabilities')
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        if (data && data.status === 'ok' && Array.isArray(data.actions) && data.actions.indexOf(requiredAction) >= 0) {
          cb(null, data);
          return;
        }
        cb(new Error('GASが新形式（' + requiredAction + '）に未対応です。GASを更新・再デプロイしてから登録してください'));
      })
      .catch(function (e) {
        cb(new Error('GAS疎通確認に失敗しました: ' + (e.message || e)));
      });
  }

  /** Legacy records として保存（snapshotThroughDate なし・Events と結合しない） */
  function saveLegacyRecordsToServer(db, cb) {
    var payload = AssignSupportCore.serializeExperienceForSave(db);
    if (!payload) {
      if (cb) cb(new Error('保存データがありません'));
      return;
    }
    state.experienceSaving = true;
    renderExperienceDashboard();
    fetch('/area-experience-master?action=save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        state.experienceSaving = false;
        if (data.status === 'ok') {
          state.pendingUpload = null;
          toggleUploadSection(false);
          if (cb) cb(null, data);
          return;
        }
        if (cb) cb(new Error(data.message || '保存に失敗しました'));
      })
      .catch(function (e) {
        state.experienceSaving = false;
        if (cb) cb(e);
      });
  }

  function saveSnapshotToServer(snapshot, cb) {
    var AEC = getAreaExperienceCore();
    var payload = AEC
      ? AEC.buildSnapshotSavePayload(snapshot, {
          knownTransportIds: getKnownTransportIds(),
          updatedAt: todayJstString(),
          registeredAt: new Date().toISOString(),
        })
      : null;
    if (!payload) {
      if (cb) cb(new Error('保存データがありません'));
      return;
    }
    state.experienceSaving = true;
    renderExperienceDashboard();
    fetch('/area-experience-master?action=saveSnapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        state.experienceSaving = false;
        if (data.status === 'ok') {
          state.pendingUpload = null;
          toggleUploadSection(false);
          if (cb) cb(null, data);
          return;
        }
        if (cb) cb(new Error(data.message || '保存に失敗しました'));
      })
      .catch(function (e) {
        state.experienceSaving = false;
        if (cb) cb(e);
      });
  }

  function toggleUploadSection(show) {
    var section = el('as-exp-upload-section');
    if (!section) return;
    if (show) section.classList.remove('hidden');
    else section.classList.add('hidden');
  }

  function getExperienceDriverList() {
    var AEC = getAreaExperienceCore();
    if (!AEC) return [];
    return AEC.buildExperienceDriverList(state.experience, getTransportIDsMap());
  }

  function statTile(label, value, tone) {
    var cls =
      tone === 'good'
        ? 'bg-emerald-50 border-emerald-200'
        : tone === 'warn'
          ? 'bg-amber-50 border-amber-200'
          : 'bg-white border-border';
    return (
      '<div class="p-3 rounded-lg border ' +
      cls +
      '"><p class="text-xs text-ink-lighter">' +
      escapeHtml(label) +
      '</p><p class="font-bold">' +
      escapeHtml(value) +
      '</p></div>'
    );
  }

  function renderExperienceDashboard() {
    var box = el('as-exp-dashboard-status');
    var btn = el('as-exp-update-btn');
    var uploadTitle = el('as-exp-upload-title');
    if (!box) return;

    if (btn) {
      btn.textContent = state.experience ? '経験データ更新' : '経験データ登録';
    }
    if (uploadTitle) {
      uploadTitle.textContent = state.experience ? 'エリア経験データを更新' : 'エリア経験データを登録';
    }

    var AEC = getAreaExperienceCore();
    var list = getExperienceDriverList();
    var overview = AEC
      ? AEC.buildExperienceOverviewStats(list, state.experienceSnapshot, state.experience)
      : null;

    if (!state.experience) {
      var emptyMsg =
        '<div class="p-4 rounded-lg bg-slate-50 border border-slate-200">' +
        '<p class="text-sm text-ink-lighter">エリア経験マスタ未登録</p>' +
        '<p class="text-xs text-ink-lighter mt-1">累積XLSX（areaExperience + importHistory）を登録すると、常設ダッシュボードとして保持されます（GAS保存）</p>';
      if (overview) {
        emptyMsg +=
          '<p class="text-xs text-ink-lighter mt-1">ドライバーマスタ ' +
          overview.masterDriverCount +
          '名（全員「経験データなし」）</p>';
      }
      if (state.experienceLoadError) {
        emptyMsg += '<p class="text-xs text-amber-700 mt-2">⚠ ' + escapeHtml(state.experienceLoadError) + '</p>';
      }
      emptyMsg += '</div>';
      box.innerHTML = emptyMsg;
      renderExperienceWarnings();
      return;
    }

    var s = state.experience.stats;
    var updatedLabel = state.experienceUpdatedAt || s.lastDate || '-';
    var o = overview || {};
    var html =
      (state.experienceSnapshot
        ? '<p class="text-xs mb-2"><span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-medium">自動更新モード（Snapshot + Events）</span></p>'
        : '<div class="text-xs mb-2 p-2 rounded bg-slate-100 border border-slate-300 text-slate-700"><span class="font-medium">Legacy records モード（自動更新なし）</span>' +
          ' — 自動集計イベントは経験日数に反映されていません' +
          (state.inactiveSnapshotThroughDate
            ? '。保存済みスナップショット（〜' + escapeHtml(state.inactiveSnapshotThroughDate) + '）は保持中で、新方式XLSXの再登録で自動更新モードに戻ります'
            : '') +
          '</div>') +
      '<div class="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">' +
      statTile('最終更新', updatedLabel, 'good') +
      statTile('ドライバーマスタ', (o.masterDriverCount != null ? o.masterDriverCount : '-') + '名') +
      statTile('経験あり', (o.withExperienceCount != null ? o.withExperienceCount : s.drivers) + '名') +
      statTile('経験データなし', (o.withoutExperienceCount != null ? o.withoutExperienceCount : '-') + '名', o.withoutExperienceCount ? 'warn' : '') +
      statTile('未解決ドライバー', (o.unresolvedDriverCount || 0) + '名', o.unresolvedDriverCount ? 'warn' : '') +
      statTile('snapshotThroughDate', o.snapshotThroughDate || '-（旧形式）') +
      statTile('イベント最終日', o.eventLastDate || '-') +
      statTile('自動集計の最終処理日', state.experienceLastAggregatedDate || '-') +
      '</div>' +
      '<p class="text-xs text-ink-lighter mt-2">登録エリア ' +
      s.areas +
      ' / 経験レコード ' +
      s.records.toLocaleString() +
      '件 / TransportID未紐付け ' +
      (s.unknownTidCount != null ? s.unknownTidCount : s.unknownTids.length) +
      '件' +
      (state.experienceSnapshot && state.experienceSnapshot.sourceFile
        ? ' / 元ファイル ' + escapeHtml(state.experienceSnapshot.sourceFile)
        : '') +
      '</p>';
    if (o.missingPeriods && o.missingPeriods.length) {
      html +=
        '<div class="mt-2 p-2 rounded bg-amber-50 border border-amber-300 text-xs text-amber-800">⚠ 経験データ欠損期間: ' +
        o.missingPeriods
          .map(function (p) {
            return escapeHtml(p.from + '〜' + p.to);
          })
          .join(', ') +
        '（importHistory上の未取込期間。0日として補完していません）</div>';
    }
    if (state.experience.meta && state.experience.meta.unresolvedAreas && state.experience.meta.unresolvedAreas.length) {
      html +=
        '<p class="text-xs text-amber-700 mt-1">⚠ スナップショットに無いエリア名（イベント側・未統合）: ' +
        state.experience.meta.unresolvedAreas
          .slice(0, 10)
          .map(function (u) {
            return escapeHtml(u.area);
          })
          .join('、') +
        (state.experience.meta.unresolvedAreas.length > 10 ? ' …' : '') +
        '</p>';
    }
    if (state.experienceSaving) html += '<p class="text-xs text-blue-600 mt-2">☁ GASへ保存中…</p>';
    if (state.experienceLoadError) {
      html += '<p class="text-xs text-amber-700 mt-2">⚠ ' + escapeHtml(state.experienceLoadError) + '</p>';
    }
    box.innerHTML = html;

    renderExperienceWarnings();
  }

  function renderUnresolvedDriversTable(unresolved, title) {
    if (!unresolved || !unresolved.length) return '';
    var h =
      '<div class="mt-3 p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm">' +
      '<p class="font-bold text-amber-800">' +
      escapeHtml(title) +
      '（' +
      unresolved.length +
      '名）</p>' +
      '<div class="mt-2 max-h-64 overflow-y-auto"><table class="w-full text-xs"><thead><tr>' +
      '<th class="text-left p-1">XLSX上の氏名</th><th class="text-right p-1">行数</th><th class="text-right p-1">エリア数</th>' +
      '<th class="text-left p-1">最新lastVisitDate</th><th class="text-left p-1">未解決理由</th><th class="text-left p-1">候補</th></tr></thead><tbody>';
    for (var i = 0; i < unresolved.length; i++) {
      var u = unresolved[i];
      var cands = (u.candidates || [])
        .map(function (c) {
          return (c.transportId || '(TIDなし)') + (c.masterNames && c.masterNames.length ? ' ' + c.masterNames.join('/') : '');
        })
        .join('、');
      h +=
        '<tr class="border-t"><td class="p-1">' +
        escapeHtml(u.driverName || '(氏名空欄)') +
        '</td><td class="p-1 text-right">' +
        u.rowCount +
        '</td><td class="p-1 text-right">' +
        u.areaCount +
        '</td><td class="p-1">' +
        escapeHtml(u.latestLastVisitDate || '-') +
        '</td><td class="p-1">' +
        escapeHtml(RESOLUTION_REASON_LABELS[u.reason] || u.reason) +
        '</td><td class="p-1 font-mono">' +
        escapeHtml(cands || '-') +
        '</td></tr>';
    }
    h += '</tbody></table></div><p class="text-xs text-amber-700 mt-1">未解決行は削除せず rawRows として保存されます（経験計算・一覧には未反映）。</p></div>';
    return h;
  }

  function renderExperienceWarnings() {
    var warnBox = el('as-exp-warnings');
    if (!warnBox) return;
    var html = '';
    if (state.experienceSnapshot && state.experienceSnapshot.unresolvedDrivers.length) {
      html += renderUnresolvedDriversTable(state.experienceSnapshot.unresolvedDrivers, '⚠ TransportID未解決ドライバー');
    }
    if (state.experience && state.experience.stats.unknownTids.length) {
      var s = state.experience.stats;
      html +=
        '<div class="mt-3 p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm">' +
        '<p class="font-bold text-amber-800">⚠ TransportIDがOFK3マスタに存在しません</p>' +
        '<div class="mt-2 max-h-32 overflow-y-auto"><table class="w-full text-xs"><thead><tr>' +
        '<th class="text-left p-1">TransportID</th><th class="text-left p-1">氏名</th><th class="text-left p-1">エリア</th></tr></thead><tbody>';
      for (var i = 0; i < Math.min(s.unknownTids.length, 30); i++) {
        var u = s.unknownTids[i];
        html +=
          '<tr class="border-t"><td class="p-1 font-mono">' +
          escapeHtml(u.transportId) +
          '</td><td class="p-1">' +
          escapeHtml(u.driverName) +
          '</td><td class="p-1">' +
          escapeHtml(u.area) +
          '</td></tr>';
      }
      if (s.unknownTids.length > 30) html += '<tr><td colspan="3" class="p-1 text-amber-700">…他 ' + (s.unknownTids.length - 30) + '件</td></tr>';
      html += '</tbody></table></div></div>';
    }
    warnBox.innerHTML = html;
  }

  function renderUploadPreview() {
    var box = el('as-exp-preview');
    if (!box) return;
    var snap = state.pendingUpload;
    if (!snap) {
      box.innerHTML = '';
      return;
    }
    if (snap.legacy) {
      renderLegacyUploadPreview(box, snap);
      return;
    }
    var v = snap.validation || {};
    var rs = snap.resolutionSummary || {};
    var li = function (label, value) {
      return '<li>' + escapeHtml(label) + '：<strong>' + escapeHtml(value) + '</strong></li>';
    };
    var registeredDrivers = rs.fileTransportIdDriverCount != null ? rs.fileTransportIdDriverCount + (rs.resolvedCount || 0) : '-';
    var html =
      '<div class="mt-3 p-3 rounded-lg bg-blue-50 border border-blue-200 text-sm">' +
      '<p class="font-bold text-blue-800">登録前プレビュー（まだGASへ保存していません）</p>' +
      '<p class="text-xs text-blue-700 mt-1">' +
      escapeHtml(snap.sourceFile || '') +
      ' — スナップショットは置き換え、自動集計イベントは削除しません</p>';
    if (snap.header) {
      html +=
        '<ul class="mt-2 grid grid-cols-1 md:grid-cols-2 gap-x-6 space-y-0.5">' +
        li('rawRows', (v.rawRowCount || 0).toLocaleString() + '行') +
        li('TransportIDあり行', ((v.rawRowCount || 0) - (v.blankTidRowCount || 0)).toLocaleString() + '行') +
        li('TransportID空欄行', (v.blankTidRowCount || 0).toLocaleString() + '行') +
        li('元のTransportIDあり人数', (rs.fileTransportIdDriverCount || 0) + '名') +
        li('TransportID空欄人数', (rs.blankTidDriverCount || 0) + '名') +
        li('自動解決人数', (rs.resolvedCount || 0) + '名') +
        li('未解決人数', (rs.unresolvedCount || 0) + '名') +
        li('登録ドライバー数（TID確定）', registeredDrivers + '名') +
        li('snapshotThroughDate', snap.snapshotThroughDate || '（未確定）') +
        li('max(lastVisitDate)', v.maxLastVisitDate || '-') +
        li('importHistory件数', (snap.importHistory || []).length + '件') +
        li(
          'missing periods',
          (v.missingPeriods || []).length
            ? v.missingPeriods
                .map(function (p) {
                  return p.from + '〜' + p.to;
                })
                .join(', ')
            : 'なし'
        ) +
        li('TransportID + area 重複', (v.duplicates || []).length + '件') +
        '</ul>';
    }
    if (snap.errors && snap.errors.length) {
      html +=
        '<div class="mt-2 p-2 rounded bg-red-50 border border-red-300 text-xs text-red-800"><p class="font-bold">validation error（登録できません）</p><ul class="list-disc ml-4">' +
        snap.errors
          .map(function (e) {
            return '<li>' + escapeHtml(e) + '</li>';
          })
          .join('') +
        '</ul></div>';
    }
    if (snap.warnings && snap.warnings.length) {
      html +=
        '<div class="mt-2 p-2 rounded bg-amber-50 border border-amber-300 text-xs text-amber-800"><p class="font-bold">warning（確認のうえ登録可能）</p><ul class="list-disc ml-4">' +
        snap.warnings
          .map(function (w) {
            return '<li>' + escapeHtml(w) + '</li>';
          })
          .join('') +
        '</ul></div>';
    }
    if (snap.resolvedDrivers && snap.resolvedDrivers.length) {
      html +=
        '<div class="mt-3 p-3 rounded-lg bg-emerald-50 border border-emerald-200"><p class="font-bold text-emerald-800 text-sm">自動解決（' +
        snap.resolvedDrivers.length +
        '名）</p><div class="mt-2 max-h-48 overflow-y-auto"><table class="w-full text-xs"><thead><tr>' +
        '<th class="text-left p-1">XLSX上の氏名</th><th class="text-left p-1">→ TransportID</th><th class="text-left p-1">マスタ名</th><th class="text-left p-1">方法</th><th class="text-right p-1">行数</th></tr></thead><tbody>' +
        snap.resolvedDrivers
          .map(function (d) {
            return (
              '<tr class="border-t"><td class="p-1">' +
              escapeHtml(d.driverName) +
              '</td><td class="p-1 font-mono">' +
              escapeHtml(d.resolvedTransportId) +
              '</td><td class="p-1">' +
              escapeHtml((d.masterNames || []).join(' / ')) +
              '</td><td class="p-1">' +
              escapeHtml(RESOLUTION_METHOD_LABELS[d.resolutionMethod] || d.resolutionMethod) +
              '</td><td class="p-1 text-right">' +
              d.rowCount +
              '</td></tr>'
            );
          })
          .join('') +
        '</tbody></table></div></div>';
    }
    html += renderUnresolvedDriversTable(snap.unresolvedDrivers, '未解決（登録しても経験DBには入りません）');
    var canRegister = !!snap.ok;
    html +=
      '<button type="button" id="as-exp-confirm-btn" class="mt-3 btn-primary text-xs px-4 py-2 rounded' +
      (canRegister ? '' : ' opacity-50 cursor-not-allowed') +
      '"' +
      (canRegister ? '' : ' disabled') +
      '>' +
      (canRegister
        ? (snap.warnings && snap.warnings.length ? '警告を確認のうえ登録してGAS保存' : '登録してGAS保存')
        : '登録不可（validation error）') +
      '</button>' +
      '<button type="button" id="as-exp-cancel-btn" class="mt-3 ml-2 btn-secondary text-xs px-4 py-2 rounded">キャンセル</button>' +
      '</div>';
    box.innerHTML = html;

    var confirmBtn = el('as-exp-confirm-btn');
    var cancelBtn = el('as-exp-cancel-btn');
    if (confirmBtn && canRegister) {
      confirmBtn.addEventListener('click', confirmPendingUpload);
    }
    if (cancelBtn) {
      cancelBtn.addEventListener('click', function () {
        state.pendingUpload = null;
        renderUploadPreview();
      });
    }
  }

  function renderLegacyUploadPreview(box, p) {
    var st = p.result.stats;
    box.innerHTML =
      '<div class="mt-3 p-3 rounded-lg bg-slate-50 border border-slate-300 text-sm">' +
      '<p class="font-bold text-slate-800">Legacy records 取込プレビュー（まだGASへ保存していません）</p>' +
      '<div class="mt-2 p-2 rounded bg-amber-50 border border-amber-300 text-xs text-amber-900">' +
      '<p class="font-bold">⚠ 自動更新対応スナップショットではありません</p>' +
      '<ul class="list-disc ml-4 mt-1">' +
      '<li>importHistory が無いため snapshotThroughDate を決定できません（日付境界は推測しません）</li>' +
      '<li>従来どおり records としてのみ取り込みます。自動集計イベントとは結合せず、自動更新モードにもなりません</li>' +
      '<li>登録すると「Legacy records モード」になります。保存済みのスナップショット・イベントは削除されず、新方式XLSXを再登録すると自動更新モードに戻ります</li>' +
      '<li>TransportID空欄の行は従来どおり取り込まれません（' + p.blankTidRowCount + '行）</li>' +
      '</ul></div>' +
      '<ul class="mt-2 space-y-0.5">' +
      '<li>ファイル：<strong>' + escapeHtml(p.sourceFile) + '</strong></li>' +
      '<li>行数：<strong>' + p.rawRowCount.toLocaleString() + '</strong>行（取込 ' + st.records.toLocaleString() + '件）</li>' +
      '<li>登録ドライバー：<strong>' + st.drivers + '</strong>名 / エリア数：<strong>' + st.areas + '</strong></li>' +
      '<li>最終データ日：<strong>' + escapeHtml(st.lastDate || '-') + '</strong></li>' +
      '</ul>' +
      '<button type="button" id="as-exp-confirm-btn" class="mt-3 btn-secondary text-xs px-4 py-2 rounded">Legacy records として登録（自動更新なし）</button>' +
      '<button type="button" id="as-exp-cancel-btn" class="mt-3 ml-2 btn-secondary text-xs px-4 py-2 rounded">キャンセル</button>' +
      '</div>';
    el('as-exp-confirm-btn').addEventListener('click', confirmPendingUpload);
    el('as-exp-cancel-btn').addEventListener('click', function () {
      state.pendingUpload = null;
      renderUploadPreview();
    });
  }

  function confirmPendingUpload() {
    var snap = state.pendingUpload;
    if (!snap || !snap.ok) return;
    if (snap.legacy) {
      var okLegacy = window.confirm(
        'このファイルは自動更新対応スナップショットではありません。\n' +
          'Legacy records として登録し、自動集計イベントとは結合しない「Legacy records モード」に切り替えます。\n' +
          '（保存済みのスナップショット・イベントは削除されません）\n\n登録しますか？'
      );
      if (!okLegacy) return;
      saveLegacyRecordsToServer(snap.result, function (errL) {
        if (errL) {
          alert('GAS保存エラー: ' + errL.message);
          renderExperienceDashboard();
          return;
        }
        loadExperienceFromServer(function () {
          markSuggestionsStale();
          renderAll();
          alert('Legacy records として登録しました（自動更新なし）');
        });
      });
      return;
    }
    if (snap.warnings && snap.warnings.length) {
      var ok = window.confirm(
        '以下の警告があります。内容を確認のうえ登録しますか？\n\n' + snap.warnings.map(function (w) { return '・' + w; }).join('\n')
      );
      if (!ok) return;
    }
    checkGasCapabilities('saveSnapshot', function (capErr) {
      if (capErr) {
        alert(capErr.message);
        return;
      }
      doSaveSnapshot(snap);
    });
  }

  function doSaveSnapshot(snap) {
    saveSnapshotToServer(snap, function (err, res) {
      if (err) {
        alert('GAS保存エラー: ' + err.message + '\n\nRenderの AREA_EXPERIENCE_MASTER_GAS_URL を確認してください');
        renderExperienceDashboard();
        return;
      }
      loadExperienceFromServer(function () {
        markSuggestionsStale();
        renderAll();
        alert(
          'エリア経験スナップショットを登録しました（snapshotThroughDate ' +
            (res && res.snapshotThroughDate) +
            '）\n保持された自動集計: Route取得 ' +
            ((res && res.preservedRouteCaptures) || 0) +
            '件 / イベント ' +
            ((res && res.preservedEventItems) || 0) +
            '件'
        );
      });
    });
  }

  function renderExperienceTable() {
    var tbody = el('as-exp-table-body');
    var searchEl = el('as-exp-search');
    var filterEl = el('as-exp-filter');
    if (!tbody) return;
    var AEC = getAreaExperienceCore();

    var query = searchEl ? searchEl.value : '';
    var filter = filterEl ? filterEl.value : 'all';
    var list = AEC ? getExperienceDriverList() : [];
    if (AEC) {
      list = AEC.filterExperienceDriverList(list, query, { onlyWithoutExperience: filter === 'without' });
      if (filter === 'with') {
        list = list.filter(function (it) {
          return it.hasExperience;
        });
      }
    }

    if (!list.length) {
      tbody.innerHTML =
        '<tr><td colspan="5" class="px-4 py-8 text-center text-sm text-ink-lighter">' +
        (state.experience || Object.keys(getTransportIDsMap()).length ? '該当ドライバーなし' : 'エリア経験マスタ未登録') +
        '</td></tr>';
      renderDriverDetail();
      return;
    }

    var html = '';
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      var tid = it.transportId;
      var name = it.driverName || '(名前なし)';
      var cap = getCapability(name, tid);
      var latest = it.entry ? AssignSupportCore.getDriverLatestVisit(it.entry) : '';
      var areaSummary = it.hasExperience ? AssignSupportCore.formatAreaSummary(it.entry, 3) : '経験データなし';
      var selectedClass = state.selectedTransportId === tid ? ' bg-amber-50' : '';

      html +=
        '<tr class="border-b border-border hover:bg-surface/50 cursor-pointer' +
        selectedClass +
        '" data-tid="' +
        escapeHtml(tid) +
        '">' +
        '<td class="px-3 py-2.5 text-sm font-medium text-amber-800">' +
        escapeHtml(name) +
        '</td>' +
        '<td class="px-3 py-2.5 text-xs font-mono">' +
        escapeHtml(tid) +
        '</td>' +
        '<td class="px-3 py-2.5 text-sm text-right font-mono">' +
        escapeHtml(formatCapability(cap)) +
        '</td>' +
        '<td class="px-3 py-2.5 text-xs' +
        (it.hasExperience ? '' : ' text-ink-lighter') +
        '">' +
        escapeHtml(areaSummary) +
        '</td>' +
        '<td class="px-3 py-2.5 text-xs text-right">' +
        escapeHtml(AssignSupportCore.formatShortDate(latest)) +
        '</td></tr>';
    }
    tbody.innerHTML = html;

    var rows = tbody.querySelectorAll('tr[data-tid]');
    for (var r = 0; r < rows.length; r++) {
      rows[r].addEventListener('click', function () {
        state.selectedTransportId = this.getAttribute('data-tid') || '';
        renderExperienceTable();
      });
    }
    renderDriverDetail();
  }

  function renderDriverDetail() {
    var box = el('as-exp-detail');
    if (!box) return;
    if (!state.selectedTransportId) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    var entry = state.experience && state.experience.byTransportId[state.selectedTransportId];
    var listItem = null;
    if (!entry) {
      var all = getExperienceDriverList();
      for (var li = 0; li < all.length; li++) {
        if (all[li].transportId === state.selectedTransportId) listItem = all[li];
      }
      if (!listItem) {
        box.classList.add('hidden');
        return;
      }
      entry = { transportId: listItem.transportId, driverName: listItem.driverName, areas: {}, areaCount: 0 };
    }

    var name = entry.driverName || (listItem && listItem.driverName) || '(名前なし)';
    var cap = getCapability(name, entry.transportId);
    var areaKeys = Object.keys(entry.areas).sort(function (a, b) {
      return (entry.areas[b].experienceDays || 0) - (entry.areas[a].experienceDays || 0);
    });

    var html =
      '<div class="mt-4 p-4 rounded-lg border border-amber-200 bg-amber-50/40">' +
      '<div class="flex items-start justify-between">' +
      '<h4 class="text-base font-bold">' +
      escapeHtml(name) +
      '</h4>' +
      '<div class="flex items-center gap-3">' +
      '<button type="button" id="as-exp-detail-print" class="text-xs btn-secondary px-3 py-1 rounded">🖨 印刷・PDF出力</button>' +
      '<button type="button" id="as-exp-detail-close" class="text-xs text-ink-lighter hover:text-ink">✕ 閉じる</button>' +
      '</div>' +
      '</div>' +
      '<div class="mt-2 grid grid-cols-1 md:grid-cols-3 gap-2 text-sm">' +
      '<div><span class="text-xs text-ink-lighter">TransportID</span><br><span class="font-mono">' +
      escapeHtml(entry.transportId) +
      '</span></div>' +
      '<div><span class="text-xs text-ink-lighter">1時間あたり能力</span><br><span class="font-mono font-bold">' +
      escapeHtml(formatCapability(cap)) +
      '</span></div>' +
      '<div><span class="text-xs text-ink-lighter">経験エリア数</span><br><span class="font-bold">' +
      entry.areaCount +
      '</span></div>' +
      '</div>' +
      '<h5 class="text-sm font-bold mt-4 mb-2">エリア経験</h5>';

    if (!areaKeys.length) {
      html += '<p class="text-xs text-ink-lighter">経験データなし（スナップショット・自動集計イベントともに未登場）</p></div>';
    } else {
      html += '<div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">';
      for (var i = 0; i < areaKeys.length; i++) {
        var ar = entry.areas[areaKeys[i]];
        var statusLabel = AssignSupportCore.getExperienceStatusLabel(ar.experienceDays);
        html +=
          '<div class="p-2 rounded border border-white bg-white text-xs">' +
          '<div class="font-medium">' +
          escapeHtml(ar.area) +
          '</div>' +
          '<div class="mt-1"><span class="font-bold">' +
          escapeHtml(AssignSupportCore.formatExperienceDaysDisplay(ar.experienceDays)) +
          '</span>' +
          ' <span class="text-ink-lighter">(' +
          escapeHtml(statusLabel) +
          ')</span></div>' +
          '<div class="text-ink-lighter mt-0.5">最終 ' +
          escapeHtml(ar.lastVisitDate || '-') +
          '</div></div>';
      }
      html += '</div></div>';
    }
    box.innerHTML = html;
    box.classList.remove('hidden');

    var printBtn = el('as-exp-detail-print');
    if (printBtn) {
      printBtn.addEventListener('click', function () {
        printDriverDetail(state.selectedTransportId);
      });
    }
    var closeBtn = el('as-exp-detail-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        state.selectedTransportId = '';
        renderDriverDetail();
        renderExperienceTable();
      });
    }
  }

  // ---- 個人エリア経験実績表: A4印刷 / PDF出力（ブラウザ標準の印刷機能のみ使用） ----
  var PRINT_SHEET_ID = 'as-exp-print-sheet';
  var PRINT_STYLE_ID = 'as-exp-print-style';
  var PRINT_BODY_CLASS = 'as-exp-printing';

  var PRINT_CSS =
    '#' + PRINT_SHEET_ID + '{display:none}' +
    '@media print{' +
    '@page{size:A4 portrait;margin:10mm 10mm 14mm 10mm;' +
    '@bottom-center{content:"OFK3 配送管理システム / 社内管理用　（" counter(page) " / " counter(pages) "）";' +
    'font-size:8pt;color:#000;vertical-align:top;padding-top:2mm}}' +
    'html,body{background:#fff!important;margin:0!important;padding:0!important;height:auto!important;min-height:0!important;overflow:visible!important}' +
    'body.' + PRINT_BODY_CLASS + ' > *:not(#' + PRINT_SHEET_ID + '){display:none!important}' +
    'body.' + PRINT_BODY_CLASS + ' #' + PRINT_SHEET_ID + '{display:block!important;position:static;color:#000;background:#fff;' +
    'font-family:"Hiragino Kaku Gothic ProN","Yu Gothic","Meiryo",sans-serif;font-size:10pt;line-height:1.25;box-sizing:border-box;' +
    '-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
    '#' + PRINT_SHEET_ID + ' *{box-sizing:border-box}' +
    '#' + PRINT_SHEET_ID + ' .pr-title{font-size:15pt;font-weight:700;margin:0 0 1mm}' +
    '#' + PRINT_SHEET_ID + ' .pr-date{font-size:9pt;text-align:right;margin:0 0 2mm}' +
    '#' + PRINT_SHEET_ID + ' .pr-head{display:flex;flex-wrap:wrap;border:1.5px solid #000;margin-bottom:3mm}' +
    '#' + PRINT_SHEET_ID + ' .pr-head > div{padding:1.5mm 3mm;border-right:1px solid #000;min-width:0}' +
    '#' + PRINT_SHEET_ID + ' .pr-head > div:last-child{border-right:0}' +
    '#' + PRINT_SHEET_ID + ' .pr-head .pr-name{flex:1 1 100%;border-right:0;border-bottom:1px solid #000}' +
    '#' + PRINT_SHEET_ID + ' .pr-head .pr-tid{flex:2 1 0}' +
    '#' + PRINT_SHEET_ID + ' .pr-head .pr-cap,#' + PRINT_SHEET_ID + ' .pr-head .pr-cnt{flex:1 1 0}' +
    '#' + PRINT_SHEET_ID + ' .pr-lbl{font-size:8pt;display:block}' +
    '#' + PRINT_SHEET_ID + ' .pr-val{font-size:12pt;font-weight:700;overflow-wrap:anywhere;word-break:break-all}' +
    '#' + PRINT_SHEET_ID + ' .pr-name .pr-val{font-size:14pt}' +
    '#' + PRINT_SHEET_ID + ' .pr-sub{font-size:10.5pt;font-weight:700;margin:0 0 1.5mm}' +
    '#' + PRINT_SHEET_ID + ' .pr-row{display:flex;border-left:1px solid #666;border-top:1px solid #666;' +
    'break-inside:avoid;page-break-inside:avoid}' +
    '#' + PRINT_SHEET_ID + ' .pr-row:last-child{border-bottom:1px solid #666}' +
    '#' + PRINT_SHEET_ID + ' .pr-cell{flex:1 1 0;min-width:0;padding:0.6mm 2mm;border-right:1px solid #666;' +
    'break-inside:avoid;page-break-inside:avoid;overflow-wrap:anywhere;word-break:break-all}' +
    '#' + PRINT_SHEET_ID + ' .pr-area{font-weight:700;font-size:10pt}' +
    '#' + PRINT_SHEET_ID + ' .pr-meta{font-size:8.5pt}' +
    '#' + PRINT_SHEET_ID + ' .pr-empty{border:1px solid #666;padding:4mm;text-align:center}' +
    '}';

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function formatPrintDate(d) {
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  // 画面表示（renderDriverDetail）と同じデータ源から全エリアを取得する（表示領域に依存しない）
  function getDriverPrintData(tid) {
    if (!tid) return null;
    var entry = state.experience && state.experience.byTransportId && state.experience.byTransportId[tid];
    var listItem = null;
    if (!entry) {
      var all = getExperienceDriverList();
      for (var i = 0; i < all.length; i++) {
        if (all[i].transportId === tid) listItem = all[i];
      }
      if (!listItem) return null;
      entry = { transportId: listItem.transportId, driverName: listItem.driverName, areas: {}, areaCount: 0 };
    }
    var name = entry.driverName || (listItem && listItem.driverName) || '(名前なし)';
    var areas = entry.areas || {};
    var keys = Object.keys(areas).sort(function (a, b) {
      return (areas[b].experienceDays || 0) - (areas[a].experienceDays || 0);
    });
    return {
      name: name,
      transportId: entry.transportId,
      capability: getCapability(name, entry.transportId),
      areaCount: entry.areaCount,
      areas: keys.map(function (k) {
        return areas[k];
      }),
    };
  }

  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text; // textContent のみ使用（XSS対策）
    return n;
  }

  function labelValue(cls, label, value) {
    var d = mk('div', cls);
    d.appendChild(mk('span', 'pr-lbl', label));
    d.appendChild(mk('span', 'pr-val', value));
    return d;
  }

  function buildPrintSheet(data) {
    var sheet = mk('div');
    sheet.id = PRINT_SHEET_ID;
    sheet.appendChild(mk('h1', 'pr-title', 'OFK3 エリア経験実績表'));
    sheet.appendChild(mk('div', 'pr-date', '出力年月日: ' + formatPrintDate(new Date())));

    var head = mk('div', 'pr-head');
    head.appendChild(labelValue('pr-name', 'ドライバー氏名', data.name));
    head.appendChild(labelValue('pr-tid', 'Transport ID', data.transportId || '-'));
    head.appendChild(
      labelValue(
        'pr-cap',
        '1時間あたり能力（個/h）',
        data.capability == null || !isFinite(data.capability) ? '未登録' : Number(data.capability).toFixed(1)
      )
    );
    head.appendChild(labelValue('pr-cnt', '経験エリア数', String(data.areas.length)));
    sheet.appendChild(head);

    sheet.appendChild(mk('div', 'pr-sub', 'エリア経験一覧（経験日数の多い順）'));
    if (!data.areas.length) {
      sheet.appendChild(mk('div', 'pr-empty', '経験データなし'));
    } else {
      for (var i = 0; i < data.areas.length; i += 3) {
        var row = mk('div', 'pr-row');
        for (var c = 0; c < 3; c++) {
          var ar = data.areas[i + c];
          var cell = mk('div', 'pr-cell');
          if (ar) {
            cell.appendChild(mk('div', 'pr-area', ar.area || '-'));
            var statusLabel = AssignSupportCore.getExperienceStatusLabel(ar.experienceDays);
            cell.appendChild(
              mk(
                'div',
                'pr-meta',
                (Number(ar.experienceDays) || 0) > 0
                  ? AssignSupportCore.formatExperienceDaysDisplay(ar.experienceDays) + '（' + statusLabel + '）'
                  : statusLabel // 0日は評価区分自体が「確認なし（…）」のため重複表示しない
              )
            );
            cell.appendChild(mk('div', 'pr-meta', '最終配送日 ' + (ar.lastVisitDate || '-')));
          }
          row.appendChild(cell);
        }
        sheet.appendChild(row);
      }
    }
    return sheet;
  }

  function isPrintMediaActive() {
    return !!(window.matchMedia && window.matchMedia('print').matches);
  }

  function removePrintArtifacts() {
    var sheet = el(PRINT_SHEET_ID);
    if (sheet && sheet.parentNode) sheet.parentNode.removeChild(sheet);
    var st = el(PRINT_STYLE_ID);
    if (st && st.parentNode) st.parentNode.removeChild(st);
    document.body.classList.remove(PRINT_BODY_CLASS);
  }

  // 後始末の起点（afterprint / 印刷メディア終了 / 印刷後の最初の操作）は固定関数参照にして重複登録を防ぐ。
  // 印刷プレビュー表示中（印刷メディア有効中）は、どの経路でも DOM を削除しない。
  var printMql = null;

  function disarmPrintCleanup() {
    window.removeEventListener('afterprint', onPrintCleanupSignal);
    document.removeEventListener('pointerdown', onPrintCleanupSignal, true);
    document.removeEventListener('keydown', onPrintCleanupSignal, true);
    if (printMql && printMql.removeEventListener) printMql.removeEventListener('change', onPrintCleanupSignal);
    printMql = null;
  }

  function armPrintCleanup() {
    disarmPrintCleanup();
    window.addEventListener('afterprint', onPrintCleanupSignal);
    // afterprint が発火しないブラウザ向けの保険: 印刷メディア終了時、または印刷後の最初のユーザー操作で後始末
    if (window.matchMedia) {
      printMql = window.matchMedia('print');
      if (printMql.addEventListener) printMql.addEventListener('change', onPrintCleanupSignal);
    }
    document.addEventListener('pointerdown', onPrintCleanupSignal, true);
    document.addEventListener('keydown', onPrintCleanupSignal, true);
  }

  function onPrintCleanupSignal() {
    if (isPrintMediaActive()) return; // プレビュー中は削除しない
    disarmPrintCleanup();
    removePrintArtifacts();
  }

  function printDriverDetail(tid) {
    // 前回の残りがあれば（プレビュー中でない場合のみ）片付けてから作り直す
    if (!isPrintMediaActive()) {
      disarmPrintCleanup();
      removePrintArtifacts();
    }
    try {
      var data = getDriverPrintData(tid);
      if (!data) return;
      var style = document.createElement('style');
      style.id = PRINT_STYLE_ID;
      style.textContent = PRINT_CSS; // @page は印刷時のみ有効な動的styleに限定（他画面の印刷に影響させない）
      document.head.appendChild(style);
      document.body.appendChild(buildPrintSheet(data));
      document.body.classList.add(PRINT_BODY_CLASS);
      armPrintCleanup();
      window.print();
    } catch (e) {
      disarmPrintCleanup();
      removePrintArtifacts(); // 例外時も通常画面へ復帰
      console.warn('print failed:', e && e.message);
    }
  }

  function getEffectiveCycle() {
    if (state.manifestCycleManual) return state.manifestCycleManual;
    if (state.manifestCycleDetected && !state.manifestCycleAmbiguous) return state.manifestCycleDetected;
    return null;
  }

  function updateCycleEligibilityStats() {
    var cycle = getEffectiveCycle();
    if (!cycle || !state.shiftWorkers.length) {
      state.cycleEligibilityStats = null;
      return;
    }
    var filtered = AssignSupportCore.filterShiftWorkers(state.shiftWorkers);
    state.cycleEligibilityStats = AssignSupportCore.filterWorkersByCycleEligibility(filtered, cycle).stats;
  }

  function getAmazonAssignmentsForPlan() {
    if (typeof assignmentData === 'undefined' || !assignmentData || !assignmentData.length) return [];
    var tidMap = getTransportIDsMap();
    var resolveFn = getResolveDriverKeyFn();
    return assignmentData.map(function (row) {
      var name = row.driverName || '';
      var tid =
        row.transportId ||
        AssignSupportCore.resolveTransportIdForName(name, tidMap, resolveFn);
      return {
        routeCode: row.routeCode,
        driverName: name,
        serviceType: row.serviceType || '',
        transportId: tid,
        isReserve: AssignSupportCore.isReserveServiceType(row.serviceType),
        departure: row.departure || '',
        predictedEnd: row.predictedEnd || '',
        totalDeliveries: row.totalDeliveries,
        allDestinations: row.allDestinations,
        capability: row.capability,
        routeDuration: row.routeDuration,
      };
    });
  }

  function renderAssignModeChrome() {
    var cycle = getEffectiveCycle();
    var title = el('as-assign-section-title');
    var desc = el('as-assign-section-desc');
    var btn = el('as-generate-suggestions-btn');
    if (!title || !btn) return;
    var mode = cycle ? AssignSupportCore.getAssignModeForCycle(cycle) : null;
    if (mode === 'evaluate') {
      title.textContent = 'コース割最適化（Cycle ' + cycle + '）';
      if (desc) {
        desc.textContent =
          cycle === 2
            ? 'Amazon現在アサインを維持し、DMX同士のコース交換で終了時間短縮が見込める組だけ提案します'
            : 'Amazon現在アサインを維持し、DCX同士のコース交換で終了時間短縮が見込める組だけ提案します';
      }
      btn.textContent = '⚡ コース割最適化を実行';
    } else if (mode === 'first_pick') {
      title.textContent = 'Cycle3 自力アサイン支援';
      if (desc) {
        desc.textContent = '経験・能力・シフト適格性から第一推奨アサインを生成します';
      }
      btn.textContent = '⚡ 第一推奨アサイン生成';
    } else {
      title.textContent = 'アサイン提案';
      if (desc) desc.textContent = 'ManifestのCycleに応じて処理モードが切り替わります';
      btn.textContent = '⚡ オートアサイン提案を生成';
    }
  }

  function buildPlanOptions(cycle) {
    var loadingNode = typeof document !== 'undefined' ? document.getElementById('loading-time') : null;
    var loadingTime = loadingNode ? parseInt(loadingNode.value, 10) : 15;
    if (!isFinite(loadingTime)) loadingTime = 15;
    return {
      cycle: cycle,
      rescueReserveCount: state.rescueCount,
      amazonAssignments: getAmazonAssignmentsForPlan(),
      loadingTime: loadingTime,
      getPackagesPerHour: function (driverName, transportId) {
        return getCapability(driverName, transportId);
      },
    };
  }

  function renderManifestSummary() {
    var box = el('as-manifest-summary');
    if (!box) return;
    if (!state.manifestRoutes.length) {
      box.innerHTML = '<p class="text-sm text-ink-lighter">マニフェスト未読込</p>';
      return;
    }

    var cycle = getEffectiveCycle();
    var html = '<div class="mb-3 p-3 rounded-lg bg-slate-50 border border-slate-200 text-sm">';
    html += '<p class="font-bold text-slate-800 mb-2">今日のマニフェスト</p>';

    if (cycle) {
      var stats = state.cycleEligibilityStats;
      var shiftLabels = stats
        ? stats.eligibleShiftLabels.join(' / ')
        : AssignSupportCore.getEligibleShiftLabelsForCycle(cycle).join(' / ');
      html += '<p class="text-xs">Cycle：<strong>Cycle ' + cycle + '</strong></p>';
      html += '<p class="text-xs mt-1">対象シフト：<strong>' + escapeHtml(shiftLabels) + '</strong></p>';
      if (stats) {
        html +=
          '<p class="text-xs mt-1">対象出勤者：<strong>' +
          stats.eligibleCount +
          '名</strong></p>';
        html +=
          '<p class="text-xs mt-1 text-ink-lighter">除外：Cycle対象外 <strong>' +
          stats.cycleIneligibleCount +
          '名</strong> / 研修 <strong>' +
          stats.nonAssignableCount +
          '名</strong></p>';
      }
      if (state.manifestCycleManual) {
        html += '<p class="text-xs text-amber-700 mt-1">Cycle：手動選択</p>';
      } else if (state.manifestCycleDetected) {
        html += '<p class="text-xs text-ink-lighter mt-1">Cycle：ファイル名から自動判定</p>';
      }
      var mode = AssignSupportCore.getAssignModeForCycle(cycle);
      if (mode === 'evaluate') {
        html +=
          '<p class="text-xs mt-1 text-blue-800">モード：<strong>' +
          (cycle === 2 ? 'DMX' : 'DCX') +
          'コース交換最適化（GDSアサイン対象）</strong></p>';
      } else if (mode === 'first_pick') {
        html += '<p class="text-xs mt-1 text-blue-800">モード：<strong>Cycle3 自力アサイン支援</strong></p>';
      }
    } else {
      html +=
        '<p class="text-xs text-red-700 font-bold">⚠ Cycleを判定できません</p>';
      if (state.manifestCycleAmbiguous) {
        html += '<p class="text-xs text-red-600 mt-1">複数ファイルのCycleが一致しません</p>';
      }
      html +=
        '<div class="mt-2"><label class="text-xs font-medium">Cycle手動選択：</label> ' +
        '<select id="as-cycle-manual-select" class="text-xs border rounded px-2 py-1 ml-1">' +
        '<option value="">-- 選択 --</option>' +
        '<option value="1"' +
        (state.manifestCycleManual === 1 ? ' selected' : '') +
        '>Cycle 1</option>' +
        '<option value="2"' +
        (state.manifestCycleManual === 2 ? ' selected' : '') +
        '>Cycle 2</option>' +
        '<option value="3"' +
        (state.manifestCycleManual === 3 ? ' selected' : '') +
        '>Cycle 3</option>' +
        '</select></div>';
      if (state.manifestFileNames.length) {
        html +=
          '<p class="text-xs text-ink-lighter mt-2 break-all">ファイル：' +
          escapeHtml(state.manifestFileNames.join(', ')) +
          '</p>';
      }
    }
    html += '</div>';

    html +=
      '<p class="text-sm font-bold text-emerald-700">✅ マニフェスト ' +
      state.manifestRoutes.length +
      'コース読込</p><div class="mt-2 max-h-48 overflow-y-auto text-xs space-y-1">';
    for (var i = 0; i < state.manifestRoutes.length; i++) {
      var r = state.manifestRoutes[i];
      var areaTxt = (r.areas || [])
        .slice(0, 4)
        .map(function (a) {
          return a.label + (a.role === 'primary' ? '★' : '');
        })
        .join(' / ');
      html +=
        '<div class="border-b pb-1"><span class="font-mono font-bold">' +
        escapeHtml(r.routeCode) +
        '</span> 個口' +
        r.packages +
        ' / 件数' +
        r.stops +
        '<br><span class="text-ink-lighter">エリア: ' +
        escapeHtml(areaTxt || '?') +
        '</span></div>';
    }
    html += '</div>';
    box.innerHTML = html;

    var cycleSelect = el('as-cycle-manual-select');
    if (cycleSelect) {
      cycleSelect.addEventListener('change', function () {
        var val = Number(cycleSelect.value);
        state.manifestCycleManual = val >= 1 && val <= 3 ? val : null;
        updateCycleEligibilityStats();
        markSuggestionsStale();
        renderAll();
      });
    }
  }

  function renderShiftSummary() {
    var box = el('as-shift-summary');
    if (!box) return;

    var targetDate = getAssignTargetDate();
    var stats = state.scheduleWorkerStats || {};
    var scheduleEntries = getTenkoScheduleEntries();

    if (state.scheduleLoadError) {
      box.innerHTML =
        '<div class="p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-900">' +
        '<p class="font-bold">⚠ ' +
        escapeHtml(state.scheduleLoadError) +
        '</p>' +
        '<p class="text-xs mt-2 text-amber-800">点呼管理タブ → 「スケジュールUI読み込み」で Amazon スケジュールを読込んでください。</p>' +
        '</div>';
      return;
    }

    if (!state.shiftWorkers.length) {
      box.innerHTML =
        '<p class="text-sm text-ink-lighter">Amazonスケジュールを先に読み込んでください（点呼管理タブ）</p>';
      return;
    }

    var linkStats = state.shiftLinkStats || { mappedCount: 0, unmappedNames: [] };
    var excludedTid = stats.excludedNoTransportId || 0;
    var html =
      '<div class="text-sm space-y-1">' +
      '<p><span class="font-bold text-emerald-700">Amazonスケジュール：読込済み</span></p>' +
      '<p class="text-xs">対象日：<strong>' +
      escapeHtml(targetDate) +
      '</strong></p>' +
      '<p class="text-xs">スケジュール総件数：<strong>' +
      (stats.scheduleTotal || scheduleEntries.length || 0) +
      '名</strong></p>' +
      '<p class="text-xs">Auto Assign候補：<strong class="text-emerald-800">' +
      state.shiftWorkers.length +
      '名</strong></p>' +
      '<p class="text-xs">TransportID欠損除外：<strong class="' +
      (excludedTid ? 'text-amber-800' : '') +
      '">' +
      excludedTid +
      '名</strong></p>';

    if (stats.excludedReserve) {
      html += '<p class="text-xs text-ink-lighter">予備枠除外：' + stats.excludedReserve + '名</p>';
    }

    html += '</div>';

    html += '<div class="mt-3 max-h-48 overflow-y-auto border border-border rounded-lg">';
    html += '<table class="w-full text-xs"><thead><tr class="bg-surface border-b border-border">';
    html += '<th class="px-2 py-1 text-left">ドライバー</th>';
    html += '<th class="px-2 py-1 text-left">TransportID</th>';
    html += '<th class="px-2 py-1 text-left">Cycle/Shift</th>';
    html += '<th class="px-2 py-1 text-left">車両</th>';
    html += '</tr></thead><tbody>';

    var preview = state.shiftWorkers.slice(0, 50);
    for (var i = 0; i < preview.length; i++) {
      var w = preview[i];
      html +=
        '<tr class="border-b border-border">' +
        '<td class="px-2 py-1">' +
        escapeHtml(w.driverName || w.name) +
        '</td>' +
        '<td class="px-2 py-1 font-mono">' +
        escapeHtml(w.transportId) +
        '</td>' +
        '<td class="px-2 py-1">' +
        escapeHtml(formatWorkerShiftLabel(w)) +
        '</td>' +
        '<td class="px-2 py-1">' +
        escapeHtml(w.vehicleHint || '-') +
        '</td>' +
        '</tr>';
    }
    html += '</tbody></table></div>';

    if (state.shiftWorkers.length > 50) {
      html += '<p class="text-xs text-ink-lighter mt-1">…他 ' + (state.shiftWorkers.length - 50) + '名</p>';
    }

    if (linkStats.unmappedNames && linkStats.unmappedNames.length) {
      html +=
        '<div class="mt-2 p-2 rounded bg-amber-50 border border-amber-200 text-xs">' +
        '<p class="font-medium text-amber-900">TransportID未設定のため候補から除外</p>' +
        '<p class="mt-1 text-amber-800 break-all">' +
        escapeHtml(linkStats.unmappedNames.slice(0, 20).join('、')) +
        '</p></div>';
    }

    html += '<p class="text-xs text-ink-lighter mt-2">ソース: ' + escapeHtml(state.shiftSource) + '</p>';
    box.innerHTML = html;
  }

  function renderSuggestionsIdle() {
    var box = el('as-suggest-results');
    if (!box || state.suggestionsGenerated) return;
    renderAssignModeChrome();
    var ready =
      state.experience && state.manifestRoutes.length && state.shiftWorkers.length && !state.scheduleLoadError;
    if (!ready) {
      box.innerHTML =
        '<p class="text-sm text-ink-lighter py-4 text-center">エリア経験DB・マニフェスト・Amazonスケジュール（当日稼働者）の3つが揃うと候補を生成できます</p>';
      return;
    }
    var cycle = getEffectiveCycle();
    var mode = cycle ? AssignSupportCore.getAssignModeForCycle(cycle) : null;
    var msg =
      mode === 'evaluate'
        ? '準備完了。「⚡ コース割最適化を実行」を押してください（Amazonアサインデータ必要）'
        : mode === 'first_pick'
          ? '準備完了。「⚡ 第一推奨アサイン生成」を押してください'
          : '準備完了。Cycleを確定後、生成ボタンを押してください';
    box.innerHTML = '<p class="text-sm text-ink-lighter py-4 text-center">' + msg + '</p>';
  }

  function formatAreaResults(areaResults) {
    return areaResults
      .map(function (ar) {
        return ar.area + ' ' + AssignSupportCore.formatExperienceDaysDisplay(ar.experienceDays);
      })
      .join(' / ');
  }

  function formatSignedMinutes(n) {
    var v = Number(n) || 0;
    if (v > 0) return v + '分短縮';
    if (v < 0) return Math.abs(v) + '分増';
    return '変化なし';
  }

  function formatFinishDeltaLabel(n) {
    var v = Number(n) || 0;
    if (v > 0) return v + '分改善';
    if (v < 0) return Math.abs(v) + '分悪化';
    return '変化なし';
  }

  function renderSwapDriverBlock(side, worsenWarning) {
    var html = '<div class="mt-3 p-3 rounded bg-white border border-indigo-100">';
    html +=
      '<p class="text-sm font-bold text-slate-800">' +
      escapeHtml(side.driverName || '?') +
      '</p>';
    html +=
      '<p class="text-xs mt-1">' +
      escapeHtml(side.fromArea || '?') +
      ' → <strong>' +
      escapeHtml(side.toArea || '?') +
      '</strong></p>';
    var delta = Number(side.improvementMinutes) || 0;
    var finishClass = delta < 0 ? 'text-amber-800' : 'text-emerald-800';
    html +=
      '<p class="mt-1 font-mono text-sm ' +
      finishClass +
      '">' +
      escapeHtml(side.fromPredictedFinishTime || side.fromFinishTime || '-') +
      ' → ' +
      escapeHtml(side.toPredictedFinishTime || side.toFinishTime || '-') +
      '</p>';
    html +=
      '<p class="text-sm font-bold ' +
      finishClass +
      '">' +
      formatFinishDeltaLabel(delta);
    if (delta <= -10) html += ' ⚠️';
    html += '</p>';
    html += '<ul class="mt-2 text-xs text-slate-700 space-y-0.5 list-disc list-inside">';
    html +=
      '<li>現在経験：' +
      escapeHtml(side.fromExperienceLabel || AssignSupportCore.formatExperienceDaysDisplay(side.fromExperienceDays)) +
      '</li>';
    html +=
      '<li>変更後経験：' +
      escapeHtml(side.toExperienceLabel || AssignSupportCore.formatExperienceDaysDisplay(side.toExperienceDays)) +
      '</li>';
    html += '<li>改善：' + formatSignedMinutes(side.improvementMinutes) + '</li>';
    html += '</ul>';
    html +=
      '<details class="mt-2 text-xs text-slate-500"><summary class="cursor-pointer">内訳</summary><ul class="mt-1 space-y-0.5 list-disc list-inside">';
    html +=
      '<li>PPH：' +
      (side.packagesPerHour != null ? Number(side.packagesPerHour).toFixed(1) : '-') +
      '個/h</li>';
    html +=
      '<li>荷物：' +
      (side.routePackagesFrom || 0) +
      '個 → ' +
      (side.routePackagesTo || 0) +
      '個 / stops ' +
      (side.routeStopsFrom || 0) +
      ' → ' +
      (side.routeStopsTo || 0) +
      '</li>';
    html +=
      '<li>経験係数：' +
      Number(side.fromExperienceSpeedFactor || 1).toFixed(2) +
      ' → ' +
      Number(side.toExperienceSpeedFactor || 1).toFixed(2) +
      '</li>';
    html +=
      '<li>配送処理時間：' +
      (side.fromDeliveryDurationMinutes || 0) +
      '分 → ' +
      (side.toDeliveryDurationMinutes || 0) +
      '分</li>';
    if (side.vehicleKind) {
      html += '<li>車種/種別：' + escapeHtml(side.vehicleKind) + '</li>';
    }
    if (side.primaryConfidence || side.toPrimaryConfidence) {
      html +=
        '<li>confidence：' +
        escapeHtml(side.primaryConfidence || 'なし') +
        ' → ' +
        escapeHtml(side.toPrimaryConfidence || 'なし') +
        '</li>';
    }
    html += '</ul></details></div>';
    return html;
  }

  function renderSuggestions() {
    var box = el('as-suggest-results');
    if (!box) return;
    renderAssignModeChrome();

    if (!state.experience || !state.manifestRoutes.length || !state.shiftWorkers.length || state.scheduleLoadError) {
      box.innerHTML =
        '<p class="text-sm text-ink-lighter py-4 text-center">エリア経験DB・マニフェスト・Amazonスケジュール（当日稼働者）の3つが揃うと候補を表示します</p>';
      return;
    }

    var cycle = getEffectiveCycle();
    if (!cycle) {
      box.innerHTML =
        '<div class="p-4 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-900">' +
        '<p class="font-bold">⚠ Cycleを判定できません</p>' +
        '<p class="mt-2 text-xs">マニフェストファイル名（例：OFK3_CYCLE_1_...）を確認するか、上のマニフェスト欄で Cycle を手動選択してください。</p>' +
        '</div>';
      return;
    }

    var mode = AssignSupportCore.getAssignModeForCycle(cycle);
    if (mode === 'evaluate' && !getAmazonAssignmentsForPlan().length) {
      box.innerHTML =
        '<div class="p-4 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-900">' +
        '<p class="font-bold">⚠ Amazonアサインデータが必要です</p>' +
        '<p class="mt-2 text-xs">Cycle ' +
        cycle +
        ' はコース交換最適化です（Cycle 1=DCX / Cycle 2=DMX）。ダッシュボードでGDSの「ドライバー別配送データ」（ルート_OFK3）を読込んでから実行してください。</p>' +
        '</div>';
      return;
    }

    var plan = AssignSupportCore.buildAssignPlan(
      state.manifestRoutes,
      state.shiftWorkers,
      state.experience,
      buildPlanOptions(cycle)
    );

    if (plan.cycleError || plan.assignmentError) {
      box.innerHTML =
        '<div class="p-4 rounded-lg bg-red-50 border border-red-300 text-sm text-red-800">' +
        '<p class="font-bold">⚠ 処理を停止しました</p>' +
        '<p class="mt-2 text-xs">' +
        escapeHtml(plan.cycleError || plan.assignmentError || 'UNKNOWN') +
        '</p></div>';
      return;
    }

    state.suggestionsGenerated = true;
    var html = '';

    if (plan.mode === 'evaluate') {
      var swapList = plan.swaps || [];
      var unchangedList = plan.unchangedRoutes || [];
      var adminList = plan.adminReviewRoutes || [];
      var missingList = plan.inputMissingRoutes || [];
      var totalImprove = plan.summary.totalFinishImprovementMinutes || 0;
      var prefix = plan.summary.optimizationPrefix || AssignSupportCore.optimizationRoutePrefixLabel(cycle);
      var stationCount =
        plan.summary.stationRouteCount != null ? plan.summary.stationRouteCount : 0;
      var gdsCount =
        plan.summary.gdsAssignmentCount != null
          ? plan.summary.gdsAssignmentCount
          : plan.summary.linkedAssignmentCount || 0;
      var evalCount = plan.summary.evaluableCount || 0;
      var outOfScopeCount = plan.summary.gdsOutOfScopeCount || 0;
      var outOfScopeList = plan.gdsOutOfScopeRoutes || [];
      html += '<div class="mb-4 p-4 rounded-lg bg-indigo-50 border border-indigo-200 text-sm">';
      html +=
        '<p class="font-bold text-indigo-900 mb-2">Cycle ' +
        cycle +
        ' 最適化対象</p>';
      html +=
        '<p class="text-xs text-indigo-900">ステーション全' +
        escapeHtml(prefix) +
        '：<strong>' +
        stationCount +
        '</strong></p>';
      html +=
        '<p class="text-xs text-indigo-900">GDSアサイン：<strong>' +
        gdsCount +
        '</strong>ルート</p>';
      html +=
        '<p class="text-xs text-indigo-900">最適化評価：<strong>' +
        evalCount +
        '</strong>ルート</p>';
      html +=
        '<p class="text-xs text-indigo-900">swap提案：<strong>' +
        (plan.summary.swapPairCount || 0) +
        '</strong>組</p>';
      html +=
        '<p class="text-xs text-indigo-900">変更不要：<strong>' +
        (plan.summary.okCount || 0) +
        '</strong></p>';
      html +=
        '<p class="text-xs text-indigo-900">管理者確認：<strong>' +
        (plan.summary.adminReviewCount || 0) +
        '</strong></p>';
      html +=
        '<p class="text-xs text-slate-600">GDS対象外：<strong>' +
        outOfScopeCount +
        '</strong></p>';
      if ((plan.summary.inputMissingCount || 0) > 0) {
        html +=
          '<p class="text-xs font-bold text-amber-800 mt-1">入力不足：<strong>' +
          plan.summary.inputMissingCount +
          '</strong>ルート（GDSアサイン行の必須データ欠損）</p>';
      }
      html +=
        '<p class="text-xs text-indigo-900 mt-2">予測短縮：合計 <strong>' +
        totalImprove +
        '分</strong></p>';
      html +=
        '<p class="mt-2 text-xs text-slate-600">※ 最適化は現在GDSにアサインされているルートのみ対象です</p>';
      html += '</div>';

      if (!swapList.length) {
        html +=
          '<div class="mb-4 p-3 rounded bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">' +
          '<p class="font-bold">現在のAmazonアサインから、明確に短縮できるコース交換はありません。</p></div>';
      }

      for (var si = 0; si < swapList.length; si++) {
        var sw = swapList[si];
        html += '<div class="card p-4 mb-3 border-l-4 border-indigo-500">';
        html +=
          '<p class="text-xs font-bold text-indigo-700 mb-1">交換提案' +
          (sw.pairIndex || si + 1) +
          '</p>';
        html +=
          '<p class="font-mono font-bold text-lg text-slate-900">' +
          escapeHtml(sw.routeCodeA) +
          ' ⇄ ' +
          escapeHtml(sw.routeCodeB) +
          '</p>';
        html +=
          '<p class="mt-1 text-xs text-slate-600">車種/種別：' +
          escapeHtml(sw.vehicleKindA || '?') +
          ' ⇄ ' +
          escapeHtml(sw.vehicleKindB || '?') +
          '</p>';
        if (sw.worsenWarning && sw.worsenWarning.message) {
          html +=
            '<p class="mt-2 text-sm font-bold text-amber-800">' +
            escapeHtml(sw.worsenWarning.message) +
            '</p>';
        }
        if (sw.routeDataAnomaly && sw.routeDataAnomaly.warningLabel) {
          html +=
            '<p class="mt-1 text-xs font-bold text-amber-800">' +
            escapeHtml(sw.routeDataAnomaly.warningLabel) +
            '</p>';
        }
        html += renderSwapDriverBlock(sw.driverA, sw.worsenWarning);
        html += renderSwapDriverBlock(sw.driverB, sw.worsenWarning);
        html +=
          '<p class="mt-3 text-sm font-bold text-emerald-800">全体：' +
          (sw.totalImprovementMinutes || 0) +
          '分改善</p>';
        html +=
          '<p class="mt-1 text-sm font-bold text-indigo-800">推奨理由：' +
          escapeHtml(sw.reason || '終了時間短縮') +
          '</p>';
        html +=
          '<p class="mt-1 text-sm font-bold text-indigo-800">🔄 コース交換推奨</p>';
        html += '</div>';
      }

      if (adminList.length) {
        html += '<div class="mb-3">';
        html +=
          '<p class="text-sm font-bold text-amber-800 mb-2">管理者確認 ' +
          adminList.length +
          'ルート</p>';
        for (var ai = 0; ai < adminList.length; ai++) {
          var ar = adminList[ai];
          html += '<div class="card p-3 mb-2 border-l-4 border-amber-400 text-sm">';
          html +=
            '<span class="font-mono font-bold">' +
            escapeHtml(ar.routeCode) +
            '</span>';
          html +=
            '<p class="text-xs text-amber-900 mt-1">' +
            escapeHtml(ar.adminReviewReason || '自動判定不能') +
            '</p></div>';
        }
        html += '</div>';
      }

      if (missingList.length) {
        html += '<details class="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3">';
        html +=
          '<summary class="cursor-pointer text-sm font-bold text-amber-900">入力不足 ' +
          missingList.length +
          'ルート</summary>';
        html += '<ul class="mt-2 text-xs text-amber-900 space-y-1">';
        for (var mi = 0; mi < missingList.length; mi++) {
          var mr = missingList[mi];
          html +=
            '<li><span class="font-mono font-bold">' +
            escapeHtml(mr.routeCode) +
            '</span> ' +
            escapeHtml(mr.inputMissingReason || '入力不足') +
            '</li>';
        }
        html += '</ul></details>';
      }

      if (unchangedList.length) {
        html += '<details class="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-3">';
        html +=
          '<summary class="cursor-pointer text-sm font-bold text-slate-700">変更不要 ' +
          unchangedList.length +
          'ルート</summary>';
        html += '<ul class="mt-2 text-xs text-slate-600 space-y-1">';
        for (var ui = 0; ui < unchangedList.length; ui++) {
          var ur = unchangedList[ui];
          var uname =
            (ur.amazonAssignment && ur.amazonAssignment.driverName) ||
            (ur.currentEvaluation && ur.currentEvaluation.driverName) ||
            '';
          var uarea = ur.currentEvaluation && ur.currentEvaluation.primaryArea
            ? ur.currentEvaluation.primaryArea +
              ' ' +
              AssignSupportCore.formatExperienceDaysDisplay(ur.currentEvaluation.primaryExperienceDays || 0)
            : '';
          html +=
            '<li><span class="font-mono font-bold">' +
            escapeHtml(ur.routeCode) +
            '</span> ' +
            escapeHtml(uname) +
            (uarea ? ' / ' + escapeHtml(uarea) : '') +
            (ur.predictedFinishCurrent ? ' / 終了 ' + escapeHtml(ur.predictedFinishCurrent) : '') +
            (ur.routeDataAnomaly && ur.routeDataAnomaly.warningLabel
              ? ' / ' + escapeHtml(ur.routeDataAnomaly.warningLabel)
              : '') +
            '</li>';
        }
        html += '</ul></details>';
      }

      if (outOfScopeList.length) {
        html += '<details class="mb-3 rounded-lg border border-slate-200 bg-white p-3">';
        html +=
          '<summary class="cursor-pointer text-sm font-medium text-slate-600">GDS対象外 ' +
          outOfScopeList.length +
          'ルート</summary>';
        html +=
          '<p class="mt-2 text-xs text-slate-500">ステーションマニフェストにあるが、現在のGDSアサイン一覧に含まれないルートです。エラーではありません。</p>';
        html += '<ul class="mt-2 text-xs text-slate-500 space-y-1">';
        for (var oi = 0; oi < outOfScopeList.length; oi++) {
          var oroute = outOfScopeList[oi];
          html +=
            '<li><span class="font-mono">' +
            escapeHtml(oroute.routeCode) +
            '</span> GDSアサイン対象外</li>';
        }
        html += '</ul></details>';
      }
    } else {
      html += '<div class="mb-4 p-3 rounded-lg bg-slate-50 border border-slate-200 text-sm">';
      html += '<p class="font-bold text-slate-800 mb-1">Cycle3 推奨アサイン</p>';
      html +=
        '<p class="text-xs text-ink-lighter">推奨確定：<strong>' +
        plan.summary.confirmedCount +
        '</strong> / ' +
        plan.summary.totalRoutes +
        '　管理者判断：<strong>' +
        plan.summary.adminReviewCount +
        '</strong>　Tier A：<strong>' +
        (plan.summary.tierAAssignments || 0) +
        '</strong>　Tier B：<strong>' +
        (plan.summary.tierBAssignments || 0) +
        '</strong>　Tier C以下：<strong>' +
        (plan.summary.tierCOrLowerAssignments || 0) +
        '</strong></p>';
      html +=
        '<p class="text-xs text-ink-lighter mt-1">未使用出勤者：<strong>' +
        plan.summary.unusedWorkerCount +
        '</strong>名';
      if (plan.summary.unexperiencedPlacements > 0) {
        html += '　⚠ 未経験配置：<strong>' + plan.summary.unexperiencedPlacements + '</strong>';
      }
      if (plan.summary.sharedConfidenceOnly > 0) {
        html += '　⚠ confidence sharedのみ：<strong>' + plan.summary.sharedConfidenceOnly + '</strong>';
      }
      html += '</p>';
      if (plan.summary.unusedWorkerDetails && plan.summary.unusedWorkerDetails.length) {
        html += '<details class="mt-2 text-xs"><summary class="cursor-pointer font-medium">未使用出勤者詳細</summary><ul class="mt-1 space-y-1">';
        for (var ui = 0; ui < Math.min(plan.summary.unusedWorkerDetails.length, 12); ui++) {
          var uw = plan.summary.unusedWorkerDetails[ui];
          html += '<li>' + escapeHtml(uw.driverName);
          if (uw.tierAAreas && uw.tierAAreas.length) {
            html += ' <span class="text-ink-lighter">Tier A経験：' + escapeHtml(uw.tierAAreas.join(' / ')) + '</span>';
          }
          if (uw.packagesPerHour != null) {
            html += ' <span class="text-ink-lighter">能力：' + Number(uw.packagesPerHour).toFixed(1) + '個/h</span>';
          }
          html += '</li>';
        }
        html += '</ul></details>';
      }
      html += '</div>';

      for (var i = 0; i < plan.routes.length; i++) {
        var s = plan.routes[i];
        var areaLabels = (s.areas || [])
          .map(function (a) {
            return a.label + (a.role === 'primary' ? '(主)' : '(副)');
          })
          .join('・');

        html += '<div class="card p-4 mb-3 border-l-4 border-amber-400">';
        html += '<div class="font-mono font-bold text-base">' + escapeHtml(s.routeCode) + '</div>';
        html +=
          '<div class="text-xs text-ink-lighter mt-1">エリア：' +
          escapeHtml(areaLabels) +
          (s.routeVehicleType ? ' / Route種別：' + escapeHtml(s.routeVehicleType) : '') +
          '</div>';

        if (s.vehicleUnknown) {
          html +=
            '<div class="mt-3 p-3 rounded bg-red-50 border border-red-300 text-sm text-red-800">' +
            '<p class="font-bold">🚨 管理者判断</p>' +
            '<p class="text-xs mt-1">Bike/Standard判定不能（Amazonアサインデータの serviceType が必要）</p></div>';
        } else if (s.needsAdminReview || !s.firstRecommendation) {
          html +=
            '<div class="mt-3 p-3 rounded bg-red-50 border border-red-300 text-sm text-red-800">' +
            '<p class="font-bold">🚨 管理者判断</p>' +
            '<p>適任者を安全に特定できません。</p></div>';
        } else {
          var fr = s.firstRecommendation;
          var cap = fr.packagesPerHour != null ? Number(fr.packagesPerHour).toFixed(1) + '個/h' : '-';
          html += '<div class="mt-3 p-3 rounded bg-emerald-50 border border-emerald-300">';
          html +=
            '<p class="text-sm font-bold text-emerald-800">⚡ 第一推奨：' +
            escapeHtml(fr.driverName) +
            '</p>';
          html += '<ul class="mt-2 text-xs text-emerald-900 space-y-0.5 list-disc list-inside">';
          for (var ri = 0; ri < fr.reasons.length; ri++) {
            html += '<li>' + escapeHtml(fr.reasons[ri]) + '</li>';
          }
          html += '</ul>';
          html +=
            '<p class="text-xs text-emerald-700 mt-2">能力 ' +
            escapeHtml(cap) +
            ' / 物量 ' +
            (s.packages || 0) +
            '個</p>';
          html += '</div>';
        }

        if (s.otherCandidates && s.otherCandidates.length > 0) {
          html += '<div class="mt-3"><p class="text-xs font-bold text-slate-600">その他候補</p><ul class="mt-1 text-sm space-y-0.5">';
          for (var oc = 0; oc < Math.min(s.otherCandidates.length, 8); oc++) {
            var other = s.otherCandidates[oc];
            html +=
              '<li class="text-slate-700">' +
              escapeHtml(other.driverName) +
              ' <span class="text-xs text-ink-lighter">(主' +
              other.primaryExperienceDays +
              '日/Tier' +
              other.primaryTier +
              ')</span></li>';
          }
          html += '</ul></div>';
        }

        if (s.recommended && s.recommended.length > 0) {
          html +=
            '<details class="mt-3"><summary class="text-xs font-bold text-emerald-700 cursor-pointer">経験者候補一覧（' +
            s.recommended.length +
            '名）</summary><ol class="mt-1 space-y-1 text-sm">';
          for (var r = 0; r < Math.min(s.recommended.length, 8); r++) {
            var c = s.recommended[r];
            var cap2 = getCapability(c.driverName, c.transportId);
            html +=
              '<li><span class="font-medium">' +
              (r + 1) +
              '. ' +
              escapeHtml(c.driverName) +
              '</span> <span class="text-xs font-mono text-ink-lighter">' +
              escapeHtml(formatCapability(cap2)) +
              '</span><br><span class="text-xs text-ink-lighter">' +
              escapeHtml(formatAreaResults(c.areaResults)) +
              '</span></li>';
          }
          html += '</ol></details>';
        }

        html += '</div>';
      }
    }

    box.innerHTML = html || '<p class="text-sm text-ink-lighter">候補を生成できませんでした</p>';
    state.lastAssignPlan = plan;
  }

  function markSuggestionsStale() {
    state.suggestionsGenerated = false;
  }

  function renderAll() {
    renderExperienceDashboard();
    renderUploadPreview();
    renderExperienceTable();
    renderManifestSummary();
    renderShiftSummary();
    renderAssignModeChrome();
    if (state.suggestionsGenerated) {
      renderSuggestions();
    } else {
      renderSuggestionsIdle();
    }
  }

  /**
   * 経験ファイル選択 → プレビューのみ（GASへは保存しない）。
   * XLSX は areaExperience + importHistory を読み、ブラウザで使用中のドライバーマスタ
   * （transportIDs / driverJapaneseNames / driverNameAliases）で TransportID空欄行の氏名を照合する。
   */
  function loadExperienceFile(file) {
    var AEC = getAreaExperienceCore();
    if (!AEC) {
      alert('area-experience-core.js が読み込まれていません');
      return;
    }
    var masterOptions = {
      transportIDs: getTransportIDsMap(),
      driverJapaneseNames: getDriverJapaneseNamesMap(),
      driverNameAliases: getDriverNameAliasesMap(),
      sourceFile: file.name || '',
    };
    var finish = function (parsed) {
      if (!parsed.hasImportHistory) {
        // Legacy（CSV / importHistory の無いXLSX）: 従来の records としてのみ取込。日付境界は推測しない
        var legacy = AssignSupportCore.parseExperienceRows(parsed.areaRows, { knownTransportIds: getKnownTransportIds() });
        if (!legacy.ok) {
          alert(legacy.error);
          return;
        }
        var tidCol = AssignSupportCore.mapExperienceColumns(
          (parsed.areaRows[0] || []).map(function (h) {
            return String(h == null ? '' : h).trim();
          })
        ).transportId;
        var blank = 0;
        for (var r = 1; r < parsed.areaRows.length; r++) {
          var row = parsed.areaRows[r];
          if (row && row.some(function (c) { return String(c == null ? '' : c).trim() !== ''; }) && !String(row[tidCol] || '').trim()) blank++;
        }
        state.pendingUpload = { legacy: true, ok: true, sourceFile: file.name || '', result: legacy, blankTidRowCount: blank, rawRowCount: parsed.areaRows.length - 1 };
        toggleUploadSection(true);
        renderUploadPreview();
        return;
      }
      state.pendingUpload = AEC.buildSnapshotLayer(parsed, masterOptions);
      if (!state.pendingUpload.header) state.pendingUpload.sourceFile = file.name || '';
      toggleUploadSection(true);
      renderUploadPreview();
    };
    var lower = (file.name || '').toLowerCase();
    if (lower.endsWith('.csv')) {
      readFileAsRows(file, function (err, rows) {
        if (err) {
          alert(err.message);
          return;
        }
        finish({ ok: true, sourceFile: file.name || '', areaRows: rows, importHistory: [], hasImportHistory: false });
      });
      return;
    }
    var reader = new FileReader();
    reader.onload = function (e) {
      try {
        var wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
        var parsed = AEC.parseExperienceWorkbook(wb, XLSX, { fileName: file.name || '' });
        if (!parsed.ok) {
          alert(parsed.error);
          return;
        }
        finish(parsed);
      } catch (err2) {
        alert('ファイル読込に失敗しました: ' + err2.message);
      }
    };
    reader.onerror = function () {
      alert('ファイル読込に失敗しました');
    };
    reader.readAsArrayBuffer(file);
  }

  function loadManifestFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var routes = [];
    var sources = [];
    var pending = files.length;

    state.manifestFileNames = files.map(function (f) {
      return f.name;
    });
    state.manifestCycleManual = null;

    files.forEach(function (file) {
      var reader = new FileReader();
      reader.onload = function (e) {
        try {
          var data = new Uint8Array(e.target.result);
          var wb = XLSX.read(data, { type: 'array' });
          sources.push({ fileName: file.name, workbook: wb });
          routes = routes.concat(AssignSupportCore.parseManifestWorkbook(wb));
        } catch (err) {
          console.error('manifest parse error', file.name, err);
        }
        pending--;
        if (pending === 0) {
          var detection = AssignSupportCore.detectManifestCycleFromSources(sources);
          state.manifestCycleDetected = detection.cycle;
          state.manifestCycleAmbiguous = detection.ambiguous;
          state.manifestRoutes = routes;
          updateCycleEligibilityStats();
          markSuggestionsStale();
          renderAll();
          if (!routes.length) alert('マニフェストからコースを検出できませんでした');
        }
      };
      reader.readAsArrayBuffer(file);
    });
  }

  function getAssignTargetDate() {
    if (typeof getTodayJst === 'function') return getTodayJst();
    var now = new Date();
    var jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
    var y = jst.getUTCFullYear();
    var m = String(jst.getUTCMonth() + 1).padStart(2, '0');
    var d = String(jst.getUTCDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function getTenkoScheduleEntries() {
    if (typeof tenkoSchedule !== 'undefined' && tenkoSchedule && tenkoSchedule.length) {
      return tenkoSchedule;
    }
    if (typeof window !== 'undefined' && window.tenkoSchedule && window.tenkoSchedule.length) {
      return window.tenkoSchedule;
    }
    return [];
  }

  function getTenkoScheduleMeta() {
    if (typeof tenkoScheduleMeta !== 'undefined' && tenkoScheduleMeta) return tenkoScheduleMeta;
    if (typeof window !== 'undefined' && window.tenkoScheduleMeta) return window.tenkoScheduleMeta;
    try {
      var td = localStorage.getItem('tenkoDate');
      if (td) return { targetDate: td };
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  function formatWorkerShiftLabel(worker) {
    if (!worker) return '-';
    var code = worker.shiftCode || '';
    if (code) return code;
    if (worker.vehicleHint === 'bike') return 'bike';
    if (worker.vehicleHint === 'standard') return 'Standard';
    return '-';
  }

  function syncShiftFromGlobals() {
    var scheduleEntries = getTenkoScheduleEntries();
    var scheduleMeta = getTenkoScheduleMeta();
    var assignTargetDate = getAssignTargetDate();
    var resolveFn = getResolveDriverKeyFn();
    var tidMap = getTransportIDsMap();

    var built = AssignSupportCore.buildAssignWorkersFromAmazonSchedule({
      scheduleEntries: scheduleEntries,
      scheduleMeta: scheduleMeta,
      assignTargetDate: assignTargetDate,
      transportIDs: tidMap,
      resolveDriverKeyFn: resolveFn,
    });

    state.shiftWorkers = built.workers;
    state.scheduleWorkerStats = built.stats;
    state.shiftLinkStats = built.linkStats;

    if (built.stats.error === 'not_loaded') {
      state.scheduleLoadError = 'Amazonスケジュールが未読込です。点呼/スケジュール画面から先に読み込んでください。';
      state.shiftSource = 'Amazon Schedule（未読込）';
    } else if (built.stats.error === 'date_mismatch') {
      state.scheduleLoadError =
        'Amazonスケジュールの対象日（' +
        (built.stats.scheduleDate || '?') +
        '）がアサイン対象日（' +
        assignTargetDate +
        '）と一致しません。スケジュールを再読込してください。';
      state.shiftSource = 'Amazon Schedule（日付不一致）';
    } else {
      state.scheduleLoadError = '';
      state.shiftSource = 'Amazon Schedule UI（' + assignTargetDate + '）';
    }

    logShiftTransportIdDiagnosis(state.shiftWorkers, state.shiftLinkStats);
    updateCycleEligibilityStats();
    markSuggestionsStale();
  }

  function bindDropzone(zoneId, inputId, handler) {
    var zone = el(zoneId);
    var input = el(inputId);
    if (!zone || !input) return;
    zone.addEventListener('click', function () {
      input.click();
    });
    zone.addEventListener('dragover', function (e) {
      e.preventDefault();
      zone.classList.add('border-amber-400', 'bg-amber-50');
    });
    zone.addEventListener('dragleave', function () {
      zone.classList.remove('border-amber-400', 'bg-amber-50');
    });
    zone.addEventListener('drop', function (e) {
      e.preventDefault();
      zone.classList.remove('border-amber-400', 'bg-amber-50');
      if (e.dataTransfer.files.length) handler(e.dataTransfer.files);
    });
    input.addEventListener('change', function (e) {
      if (e.target.files.length) handler(e.target.files);
      e.target.value = '';
    });
  }

  function init() {
    bindDropzone('as-exp-dropzone', 'as-exp-input', function (files) {
      loadExperienceFile(files[0]);
    });
    bindDropzone('as-manifest-dropzone', 'as-manifest-input', loadManifestFiles);

    var genBtn = el('as-generate-suggestions-btn');
    if (genBtn) {
      genBtn.addEventListener('click', function () {
        if (!state.experience) {
          alert('エリア経験DBを先に登録してください');
          return;
        }
        if (!state.manifestRoutes.length) {
          alert('マニフェストを先に読み込んでください');
          return;
        }
        syncShiftFromGlobals();
        if (state.scheduleLoadError) {
          alert(state.scheduleLoadError);
          return;
        }
        if (!state.shiftWorkers.length) {
          alert('Amazonスケジュールが未読込です。点呼/スケジュール画面から先に読み込んでください。');
          return;
        }
        if (!getEffectiveCycle()) {
          alert(
            'Cycleを判定できません。マニフェストファイル名（OFK3_CYCLE_1 等）を確認するか、Cycleを手動選択してください'
          );
          return;
        }
        var genCycle = getEffectiveCycle();
        if (
          AssignSupportCore.getAssignModeForCycle(genCycle) === 'evaluate' &&
          !getAmazonAssignmentsForPlan().length
        ) {
          alert(
            'Cycle ' +
              genCycle +
              ' は' +
              (genCycle === 2 ? 'DMX' : 'DCX') +
              'コース交換最適化です。先にダッシュボードでGDSのドライバー別配送データ（ルート_OFK3）を読込んでください'
          );
          return;
        }
        renderSuggestions();
      });
    }

    var search = el('as-exp-search');
    if (search) search.addEventListener('input', renderExperienceTable);
    var expFilter = el('as-exp-filter');
    if (expFilter) expFilter.addEventListener('change', renderExperienceTable);

    var rescue = el('as-rescue-count');
    if (rescue) {
      rescue.addEventListener('change', function () {
        state.rescueCount = Number(rescue.value) || 0;
        if (state.suggestionsGenerated) {
          renderSuggestions();
        }
      });
    }

    var updateBtn = el('as-exp-update-btn');
    if (updateBtn) {
      updateBtn.addEventListener('click', function () {
        toggleUploadSection(true);
        var section = el('as-exp-upload-section');
        if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }

    loadExperienceFromServer(function () {
      syncShiftFromGlobals();
      renderAll();
    });
  }

  window.AssignSupport = {
    init: init,
    getState: function () {
      return state;
    },
    getExperienceDb: function () {
      return state.experience;
    },
    syncShiftFromGlobals: syncShiftFromGlobals,
    renderAll: renderAll,
    reloadExperienceFromServer: loadExperienceFromServer,
    debugTransportIdLink: function () {
      return logShiftTransportIdDiagnosis(state.shiftWorkers, state.shiftLinkStats);
    },
    gatherTransportIdsForDiagnosis: gatherTransportIdsForDiagnosis,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
