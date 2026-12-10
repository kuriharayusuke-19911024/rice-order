/**
 * 車両・機械の整備台帳 — Google Apps Script API
 * スプレッドシート「車両整備台帳」に紐づけて使う（拡張機能 > Apps Script に全部貼る）
 *
 * デプロイ：デプロイ > 新しいデプロイ > 種類「ウェブアプリ」
 *           次のユーザーとして実行「自分」／アクセスできるユーザー「全員」
 * 初回だけエディタで setup を実行すると、シート2枚と13台が入る。
 *
 * API（応答は {ok:true,data} / {ok:false,error}）
 *   GET  ?action=getAll                     -> {vehicles:[...], logs:[...]}
 *   POST {action:'saveVehicle', vehicle:{id?,...}}   id無しは新規
 *   POST {action:'deleteVehicle', id}               その車両の記録も消す
 *   POST {action:'addLog', log:{vid,type,date,...}, vehicleUpdate:{...}}
 *   POST {action:'deleteLog', id}
 */

var SPREADSHEET_ID = '';   // 空ならこのスクリプトが付いているスプレッドシート
var V_SHEET = '車両';
var L_SHEET = '整備記録';

var V_COLS = [
  ['id', 'ID'], ['name', '呼び名'], ['kind', '種類'], ['plate', 'ナンバー'], ['model', 'メーカー・型式'],
  ['company', '所有会社'], ['unit', 'メーター単位'], ['meter', '今のメーター'], ['meterDate', 'メーター記録日'],
  ['oilEvery', 'オイル交換間隔(km/h)'], ['oilMo', 'オイル交換間隔(月)'], ['lastOilDate', '前回オイル交換日'],
  ['lastOilMeter', '前回オイル交換時メーター'], ['shaken', '車検満了'], ['jibai', '自賠責満了'],
  ['nini', '任意保険満了'], ['jishu', '特定自主検査'], ['tax', '自動車税等'], ['tire', 'タイヤ・バッテリー'],
  ['memo', 'メモ'], ['order', '並び順'], ['updatedAt', '更新日時']
];
var L_COLS = [
  ['id', 'ID'], ['vid', '車両ID'], ['vname', '車両名'], ['date', '日付'], ['type', '内容'], ['meter', 'メーター'],
  ['cost', '費用(円)'], ['shop', 'お店・作業した人'], ['by', '記録した人'], ['memo', 'メモ'], ['at', '記録日時']
];

// 2026-12-10 栗原さんから聞いた13台（ナンバー・期限は未入力）
var SEED = [
  ['5.5tトラック（黒）', 'トラック', '', 'km', 10000, 6],
  ['2t積載車', 'トラック', '', 'km', 10000, 6],
  ['軽トラ 1号', '軽トラ', '', 'km', 5000, 6],
  ['軽トラ 2号', '軽トラ', '', 'km', 5000, 6],
  ['キャラバン', 'キャラバン', '', 'km', 10000, 6],
  ['クボタ SL600', 'トラクター', 'クボタ SL600', 'h', 200, 12],
  ['クボタ FZ75', 'トラクター', 'クボタ FZ75', 'h', 200, 12],
  ['ニューホーランド 100馬力', 'トラクター', 'ニューホーランド（型式は要確認）', 'h', 200, 12],
  ['TM125', 'トラクター', 'TM125', 'h', 200, 12],
  ['ボブキャット（堆肥）', 'ボブキャット', '', 'h', 250, 12],
  ['フォークリフト 2t', 'フォークリフト', '', 'h', 250, 12],
  ['フォークリフト 1.5t', 'フォークリフト', '', 'h', 250, 12],
  ['フォークリフト（ベールクランプ）', 'フォークリフト', '', 'h', 250, 12]
];

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) || 'getAll';
    if (action === 'getAll') return json({ ok: true, data: getAll() });
    return json({ ok: false, error: 'unknown action: ' + action });
  } catch (err) { return json({ ok: false, error: String(err && err.message || err) }); }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    var b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (b.action === 'saveVehicle') return json({ ok: true, data: saveVehicle(b.vehicle || {}) });
    if (b.action === 'deleteVehicle') return json({ ok: true, data: deleteVehicle(b.id) });
    if (b.action === 'addLog') return json({ ok: true, data: addLog(b.log || {}, b.vehicleUpdate || null) });
    if (b.action === 'deleteLog') return json({ ok: true, data: deleteRow_(sheet_(L_SHEET, L_COLS), b.id) });
    if (b.action === 'getAll') return json({ ok: true, data: getAll() });
    return json({ ok: false, error: 'unknown action: ' + b.action });
  } catch (err) {
    return json({ ok: false, error: String(err && err.message || err) });
  } finally { try { lock.releaseLock(); } catch (e2) {} }
}

/** 初回だけエディタから実行：シートを作り、車両が空なら13台を入れる */
function setup() {
  var sh = sheet_(V_SHEET, V_COLS);
  sheet_(L_SHEET, L_COLS);
  if (sh.getLastRow() <= 1) {
    SEED.forEach(function (s, i) {
      saveVehicle({ name: s[0], kind: s[1], model: s[2], unit: s[3], oilEvery: s[4], oilMo: s[5], order: i + 1 });
    });
  }
  return 'OK: ' + ss_().getName() + ' / 車両 ' + (sh.getLastRow() - 1) + '台';
}

function getAll() {
  return { vehicles: readAll_(sheet_(V_SHEET, V_COLS), V_COLS), logs: readAll_(sheet_(L_SHEET, L_COLS), L_COLS) };
}

function saveVehicle(v) {
  var sh = sheet_(V_SHEET, V_COLS);
  v.updatedAt = stamp_();
  if (!v.id) {
    v.id = 'v' + Utilities.getUuid().slice(0, 8);
    if (!v.order) v.order = sh.getLastRow();
    sh.appendRow(V_COLS.map(function (c) { return val_(v[c[0]]); }));
    return v;
  }
  var row = findRow_(sh, v.id);
  if (!row) throw new Error('車両が見つかりません: ' + v.id);
  var cur = rowObj_(sh, row, V_COLS);
  Object.keys(v).forEach(function (k) { cur[k] = v[k]; });
  sh.getRange(row, 1, 1, V_COLS.length).setValues([V_COLS.map(function (c) { return val_(cur[c[0]]); })]);
  return cur;
}

function deleteVehicle(id) {
  var ls = sheet_(L_SHEET, L_COLS), data = ls.getDataRange().getValues();
  for (var r = data.length - 1; r >= 1; r--) if (String(data[r][1]) === String(id)) ls.deleteRow(r + 1);
  return deleteRow_(sheet_(V_SHEET, V_COLS), id);
}

function addLog(l, vu) {
  var sh = sheet_(L_SHEET, L_COLS);
  l.id = 'l' + Utilities.getUuid().slice(0, 8);
  l.at = stamp_();
  sh.appendRow(L_COLS.map(function (c) { return val_(l[c[0]]); }));
  var v = null;
  if (vu && l.vid) { vu.id = l.vid; v = saveVehicle(vu); }
  return { log: l, vehicle: v };
}

/* ---------- 共通 ---------- */
function ss_() { return SPREADSHEET_ID ? SpreadsheetApp.openById(SPREADSHEET_ID) : SpreadsheetApp.getActiveSpreadsheet(); }
function sheet_(name, cols) {
  var ss = ss_(), sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setValues([cols.map(function (c) { return c[1]; })]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:Z').setNumberFormat('@');   // 日付を勝手に変換させない
  }
  return sh;
}
function readAll_(sh, cols) {
  var n = sh.getLastRow();
  if (n <= 1) return [];
  return sh.getRange(2, 1, n - 1, cols.length).getValues().map(function (r) {
    var o = {}; cols.forEach(function (c, i) { o[c[0]] = r[i] === null ? '' : String(r[i]); }); return o;
  }).filter(function (o) { return o.id; });
}
function rowObj_(sh, row, cols) {
  var r = sh.getRange(row, 1, 1, cols.length).getValues()[0], o = {};
  cols.forEach(function (c, i) { o[c[0]] = String(r[i]); }); return o;
}
function findRow_(sh, id) {
  var ids = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues();
  for (var i = 1; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 1;
  return 0;
}
function deleteRow_(sh, id) { var r = findRow_(sh, id); if (r) sh.deleteRow(r); return { deleted: !!r }; }
function val_(x) { return x === undefined || x === null ? '' : String(x); }
function stamp_() { return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm'); }
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
