/**
 * 丹匠グループ 請求書台帳（中継GAS）
 *
 * 役目
 *  1. 各アプリの請求書を集めて、Notionの「🧾 請求書台帳」に1行ずつ入れる
 *     - 栗（order-ship）・牧草（makusa-app）・堆肥（tamba_admin）… 台帳が毎朝読みに行く（アプリは直さない）
 *     - 活性誘導水（kassei-suido）・食品（tanba-hatchu）… アプリの「確定して台帳に登録」ボタンから届く
 *  2. 入金済を自動でつける
 *     - 栗 … 智史くんの仕組みで栗アプリが入金済になったら、それを写す
 *     - 堆肥 … 管理画面で入金済になったら、それを写す
 *     - 全部 … 通帳の明細（資金繰り表）と、金額・振込名義・日付で照合し、1件だけ当てはまれば入金済にする
 *  3. 重複・差し替えを防ぐ（同じ宛先・同じ月の請求書が2枚あれば「要確認」にする）
 *
 * NATURE KOBE は別会社なので扱わない。
 *
 * 設定（スクリプトプロパティ）… README.md の手順どおりに入れる
 *  NOTION_TOKEN        Notionのインテグレーションのトークン（秘密。コードに書かない）
 *  NOTION_DB_ID        請求書台帳のデータベースID（台帳のURLの最後の32文字）
 *  LEDGER_KEY          活性誘導水・食品のアプリから登録するときの合言葉（秘密）
 *  KURI_API_URL        栗アプリ（order-ship）のGASのURL
 *  KURI_KEY            栗アプリの暗証番号（秘密）
 *  MAKUSA_API_URL      牧草アプリのGASのURL
 *  COMPOST_API_URL     堆肥の管理画面のGASのURL
 *  COMPOST_PW          堆肥の管理画面のパスワード（秘密）
 *  BANK_SOURCES        通帳の明細の読み先（JSON。README参照。空なら照合しない）
 */

var NOTION_VERSION = '2022-06-28';

// 事業 → 会社・番号の頭文字（会社は請求書の発行元）
var BUSINESS = {
  '栗':        { company: '丹波農商', prefix: 'KR', app: 'order-ship' },
  '牧草':      { company: '丹波土匠', prefix: 'BK', app: 'makusa-app' },
  '堆肥':      { company: '丹波農商', prefix: 'TH', app: 'tamba_admin' },
  '活性誘導水': { company: '丹波土匠', prefix: 'KS', app: 'kassei-suido' },
  '食品':      { company: '',         prefix: 'SH', app: 'tanba-hatchu' } // 丹波農商 / 丹農食品 をアプリが指定
};
var COMPANIES = ['丹波農商', '丹波土匠', '丹農食品'];
var OPEN_STATES = ['確定', '送付済', '要確認'];   // まだ入金されていない
var DEAD_STATES = ['取消', '差し替え済'];

// ══════════════════════════════════════
// 入口（ウェブアプリ）
// ══════════════════════════════════════
function doPost(e) {
  var d = {};
  try { d = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return json_({ error: 'JSONが読めません' }); }
  if (!checkKey_(d.key)) return json_({ error: 'unauthorized' });
  try {
    switch (d.action) {
      case 'register': return json_(withLock_(function () { return register_(d); }));
      case 'issueNo':  return json_(withLock_(function () { return { number: issueNo_(d.business, d.issueDate) }; }));
      case 'status':   return json_(withLock_(function () { return setStatus_(d); }));
      case 'paid':     return json_(withLock_(function () { return markPaid_(d.business, d.number, d.paidDate, d.amount, d.memo || '手入力'); }));
      // ↓ 請求書台帳アプリ（tansho/ledger.html）から使う
      case 'list':     return json_({ rows: queryAll_(null), today: today_() });
      case 'setKana':  return json_(withLock_(function () { return setKana_(d); }));
      case 'sync':     return json_({ log: dailyJob() });
      default:         return json_({ error: '不明な操作: ' + d.action });
    }
  } catch (err) {
    return json_({ error: String(err && err.message || err) });
  }
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'ping') return json_({ ok: true });
  if (!checkKey_(p.key)) return json_({ error: 'unauthorized' });
  if (p.action === 'find') return json_({ rows: findRows_({ business: p.business, to: p.to, period: p.period }) });
  return json_({ ok: true });
}

function checkKey_(k) {
  var key = prop_('LEDGER_KEY');
  return !!key && String(k || '') === key;
}

// ══════════════════════════════════════
// 登録（重複・差し替えの防止つき）
// d: {business, company?, number?, issueDate, to, total, period(YYYY-MM), dueDate?, sentDate?,
//     status?, pdfUrl?, source?, replace?(trueなら同じ宛先・月の前の請求書を差し替え)}
// ══════════════════════════════════════
function register_(d) {
  var b = BUSINESS[d.business];
  if (!b) throw new Error('事業が不明です: ' + d.business);
  var company = d.company || b.company;
  if (COMPANIES.indexOf(company) < 0) throw new Error('会社が不明です: ' + company);
  if (!d.to) throw new Error('宛先がありません');
  var total = Number(d.total);
  if (!(total >= 0)) throw new Error('合計が数字ではありません');
  var issueDate = ymd_(d.issueDate) || today_();
  var period = String(d.period || issueDate.slice(0, 7)).slice(0, 7);

  // 番号を持たないアプリ（活性誘導水・食品）：同じ宛先・同じ月がもう台帳にあれば、新しい番号は出さない
  if (!String(d.number || '').trim() && !d.replace) {
    var prev0 = findRows_({ business: d.business, company: company, to: d.to, period: period })
      .filter(function (r) { return DEAD_STATES.indexOf(r.status) < 0; });
    if (prev0.length) {
      var p0 = prev0[0];
      if (p0.total === total) return { ok: true, number: p0.number, status: p0.status, existed: true };
      return { ok: false, needReplace: true, number: p0.number, total: p0.total, status: p0.status };
    }
  }
  var number = String(d.number || '').trim() || issueNo_(d.business, issueDate);

  var props = {
    '番号': title_(number),
    '会社': sel_(company),
    '事業': sel_(d.business),
    '発行日': date_(issueDate),
    '宛先': text_(d.to),
    '合計': { number: total },
    '支払期限': date_(ymd_(d.dueDate) || dueOf_(period)),
    '対象月': text_(period),
    '元アプリ': sel_(d.source || b.app)
  };
  if (d.sentDate) props['送付日'] = date_(ymd_(d.sentDate));
  if (d.pdfUrl) props['請求書PDF'] = { url: String(d.pdfUrl) };

  // 1) 同じ事業・同じ番号がすでにある → 中身を更新（何度送られても1行のまま）
  var same = findRows_({ business: d.business, number: number });
  if (same.length) {
    var cur = same[0];
    if (cur.status === '入金済' || DEAD_STATES.indexOf(cur.status) >= 0) return { ok: true, number: number, note: cur.status + 'のため変更しません' };
    var toSent = d.status === '送付済' && cur.status === '確定';
    if (cur.total === total && cur.to === String(d.to) && !toSent) return { ok: true, number: number, unchanged: true };
    if (toSent) props['状態'] = sel_('送付済');
    notionUpdate_(cur.id, props);
    return { ok: true, number: number, updated: true };
  }

  // 2) 同じ事業・宛先・月に、別の番号の生きている請求書がある → 差し替え or 要確認
  var memo = '';
  var others = findRows_({ business: d.business, company: company, to: d.to, period: period })
    .filter(function (r) { return DEAD_STATES.indexOf(r.status) < 0; });
  var status = d.status || '確定';
  if (others.length) {
    if (d.replace) {
      var paid = others.filter(function (r) { return r.status === '入金済'; });
      if (paid.length) throw new Error('入金済の請求書（' + paid[0].number + '）は差し替えできません');
      var prev = others[0];
      others.forEach(function (r) { notionUpdate_(r.id, { '状態': sel_('差し替え済') }); });
      props['版'] = { number: (prev.version || 1) + 1 };
      props['差し替え元'] = text_(others.map(function (r) { return r.number; }).join(', '));
    } else {
      status = '要確認';
      memo = '同じ宛先・同じ月の請求書があります：' + others.map(function (r) { return r.number; }).join(', ') +
             '（二重請求でなければ状態を「確定」に戻してください）';
    }
  }
  if (!props['版']) props['版'] = { number: 1 };
  props['状態'] = sel_(status);
  if (memo) props['照合メモ'] = text_(memo);

  // 振込名義：同じ宛先の前の請求書から引き継ぐ
  var kana = kanaOf_(d.to);
  if (kana) props['振込名義'] = text_(kana);

  notionCreate_(props);
  return { ok: true, number: number, status: status, memo: memo };
}

// 番号：KS-202612-001 のように 事業の頭文字-発行年月-連番
function issueNo_(business, issueDate) {
  var b = BUSINESS[business];
  if (!b) throw new Error('事業が不明です: ' + business);
  var ym = String(ymd_(issueDate) || today_()).replace(/-/g, '').slice(0, 6);
  var key = 'seq_' + b.prefix + '_' + ym;
  var p = PropertiesService.getScriptProperties();
  var n = parseInt(p.getProperty(key) || '0', 10) + 1;
  p.setProperty(key, String(n));
  return b.prefix + '-' + ym + '-' + ('00' + n).slice(-3);
}

// d: {business, number, status('送付済'|'取消'|'確定'), sentDate?}
function setStatus_(d) {
  var rows = findRows_({ business: d.business, number: d.number });
  if (!rows.length) throw new Error('台帳に見つかりません: ' + d.number);
  var r = rows[0];
  if (r.status === '入金済' && d.status !== '入金済') throw new Error('入金済の請求書は変更できません');
  var props = { '状態': sel_(d.status) };
  if (d.status === '送付済') props['送付日'] = date_(ymd_(d.sentDate) || today_());
  notionUpdate_(r.id, props);
  return { ok: true };
}

// 振込名義（カナ）を入れる。同じ宛先の未入金の請求書にもまとめて入れる
function setKana_(d) {
  var rows = findRows_({ business: d.business, number: d.number });
  if (!rows.length) throw new Error('台帳に見つかりません: ' + d.number);
  var to = rows[0].to, n = 0;
  queryAll_({ property: '宛先', rich_text: { equals: to } }).forEach(function (r) {
    if (r.id === rows[0].id || OPEN_STATES.indexOf(r.status) >= 0) { notionUpdate_(r.id, { '振込名義': text_(d.kana || '') }); n++; }
  });
  return { ok: true, updated: n };
}

function markPaid_(business, number, paidDate, amount, memo) {
  var rows = findRows_({ business: business, number: number });
  if (!rows.length) return { ok: false, error: '台帳に見つかりません: ' + number };
  var r = rows[0];
  if (r.status === '入金済') return { ok: true, already: true };
  var props = { '状態': sel_('入金済'), '入金日': date_(ymd_(paidDate) || today_()) };
  if (amount != null && amount !== '') props['入金額'] = { number: Number(amount) };
  if (memo) props['照合メモ'] = text_(memo);
  notionUpdate_(r.id, props);
  return { ok: true };
}

// ══════════════════════════════════════
// 毎朝の処理（トリガーで dailyJob を1日1回）
// ══════════════════════════════════════
function dailyJob() {
  var log = [];
  [syncKuri_, syncMakusa_, syncCompost_, reconcileBank_].forEach(function (fn) {
    try { log.push(fn()); } catch (err) { log.push(fn.name + ' エラー: ' + err); }
  });
  console.log(log.join('\n'));
  return log;
}

// 栗：請求書の控えを台帳へ。注文が全部「入金済」なら台帳も入金済
function syncKuri_() {
  var url = prop_('KURI_API_URL'), key = prop_('KURI_KEY');
  if (!url || !key) return '栗：未設定のためスキップ';
  var inv = fetchJson_(url + '?action=invoices&key=' + encodeURIComponent(key)).invoices || [];
  var orders = fetchJson_(url + '?action=list&key=' + encodeURIComponent(key)).orders || [];
  var byNo = {};
  orders.forEach(function (o) { if (o.invoiceNo && !o.deleted) (byNo[o.invoiceNo] = byNo[o.invoiceNo] || []).push(o); });
  var n = 0, paid = 0;
  inv.forEach(function (v) {
    if (!v.no) return;
    var issue = ymd_(v.date);
    var os = byNo[v.no] || [];
    // 対象月＝その請求書に入っている注文の発送日のうち一番遅い月（無ければ発行日の前月）
    var ship = os.map(function (o) { return ymd_(o.shipDate || o.due); }).filter(String).sort();
    register_({ business: '栗', number: v.no, issueDate: issue, to: v.customer, total: v.total,
                period: ship.length ? ship[ship.length - 1].slice(0, 7) : prevMonth_(issue),
                sentDate: v.sentAt ? ymd_(v.sentAt) : '', pdfUrl: v.url,
                status: v.sentAt ? '送付済' : undefined });
    n++;
    if (os.length && os.every(function (o) { return o.status === '入金済'; })) {
      var r = markPaid_('栗', v.no, paidDateOf_(os), '', '栗アプリで入金済');
      if (r.ok && !r.already) paid++;
    }
  });
  return '栗：' + n + '件確認・入金済' + paid + '件';
}

// 牧草：請求書を台帳へ（牧草アプリには入金の管理がないので、入金は通帳の照合で）
function syncMakusa_() {
  var url = prop_('MAKUSA_API_URL');
  if (!url) return '牧草：未設定のためスキップ';
  var inv = fetchJson_(url + '?action=getAll').invoices || [];
  inv.forEach(function (v) {
    var issue = ymd_(v.date);
    register_({ business: '牧草', number: v.invoiceNo, issueDate: issue, to: v.customerName, total: v.total,
                period: String(ymd_(v.to) || issue).slice(0, 7) });
  });
  return '牧草：' + inv.length + '件確認';
}

// 堆肥：「栗原OK」以降の請求書を台帳へ（下書きは載せない）
function syncCompost_() {
  var url = prop_('COMPOST_API_URL'), pw = prop_('COMPOST_PW');
  if (!url || !pw) return '堆肥：未設定のためスキップ';
  var inv = fetchJson_(url + '?action=getAll&pw=' + encodeURIComponent(pw)).invoices || [];
  var n = 0, paid = 0;
  inv.forEach(function (v) {
    var st = v['状態'];
    if (st === '下書き' || !v['請求書番号']) return;
    register_({ business: '堆肥', number: v['請求書番号'], issueDate: ymd_(v['発行日']), to: v['取引先'],
                total: v['合計(税込)'], period: String(v['対象期間'] || '').slice(0, 7) || undefined,
                dueDate: ymd_(v['支払期限']), status: st === '送付済' ? '送付済' : undefined });
    n++;
    if (st === '入金済') { var r = markPaid_('堆肥', v['請求書番号'], '', '', '堆肥の管理画面で入金済'); if (r.ok && !r.already) paid++; }
  });
  return '堆肥：' + n + '件確認・入金済' + paid + '件';
}

// ══════════════════════════════════════
// 通帳の明細と照合して入金済にする
// BANK_SOURCES 例：
// 智史くんの資金繰り表「丹波 仕分け」タブ（3社・JA/楽天の入出金。C日付 D会社 F摘要 G入出 H金額）：
// [{"sheetId":"（資金繰り表のID）","sheet":"丹波 仕分け","header":1,
//   "date":"C","companyCol":"D","desc":"F","inout":"G","inValue":"入","amount":"H"}]
//   会社が列に無いシートは "company":"丹波土匠" のように固定で書く
// ══════════════════════════════════════
function reconcileBank_() {
  var srcs = [];
  try { srcs = JSON.parse(prop_('BANK_SOURCES') || '[]'); } catch (e) { return '通帳：BANK_SOURCES が読めません'; }
  if (!srcs.length) return '通帳：未設定のためスキップ';

  var used = usedDeposits_();
  var deposits = [];
  srcs.forEach(function (s) {
    var sh = SpreadsheetApp.openById(s.sheetId).getSheetByName(s.sheet);
    if (!sh) throw new Error('通帳のシートが見つかりません：' + s.sheet + '（資金繰り表の形が変わった可能性）');
    var vals = sh.getDataRange().getValues().slice(s.header || 1);
    vals.forEach(function (row) {
      if (s.inout && String(row[col_(s.inout)]).trim() !== (s.inValue || '入')) return;   // 入金の行だけ
      var amt = Number(String(row[col_(s.amount)]).replace(/[,¥￥円\s]/g, ''));
      var dt = ymd_(row[col_(s.date)]);
      if (!dt || !(amt > 0)) return;
      var company = s.companyCol ? String(row[col_(s.companyCol)]).trim() : s.company;
      if (COMPANIES.indexOf(company) < 0) return;
      var desc = String(row[col_(s.desc)] || '');
      var id = company + '|' + dt + '|' + amt + '|' + desc;
      if (used[id]) return;
      deposits.push({ id: id, company: company, date: dt, amount: amt, desc: normKana_(desc) });
    });
  });

  var open = queryAll_({ or: OPEN_STATES.map(function (s) { return { property: '状態', select: { equals: s } }; }) });
  var done = 0, check = 0;
  open.forEach(function (r) {
    var cands = deposits.filter(function (dp) {
      return dp.company === r.company && dp.amount === r.total && dp.date >= r.issueDate && !dp.taken &&
             (!r.kana || dp.desc.indexOf(normKana_(r.kana)) >= 0);
    });
    if (cands.length === 1 && r.kana) {
      cands[0].taken = true;
      markPaid_(r.business, r.number, cands[0].date, cands[0].amount, '通帳と自動照合：' + cands[0].id);
      used[cands[0].id] = true; done++;
    } else if (cands.length >= 1) {
      // 名義が未登録、または候補が複数 → 人が決める
      var memo = '入金の候補あり：' + cands.map(function (c) { return c.date + ' ' + c.desc; }).join(' / ') +
                 (r.kana ? '' : '（振込名義を入れると次から自動になります）');
      if (memo !== r.memo) { notionUpdate_(r.id, { '照合メモ': text_(memo) }); check++; }
    }
  });
  saveUsed_(used);
  return '通帳：自動で入金済' + done + '件・要確認' + check + '件';
}

function usedDeposits_() { try { return JSON.parse(prop_('USED_DEPOSITS') || '{}'); } catch (e) { return {}; } }
function saveUsed_(u) {
  // 古いもの（1年以上前）は消して容量を抑える
  var limit = Utilities.formatDate(new Date(Date.now() - 400 * 864e5), 'Asia/Tokyo', 'yyyy-MM-dd');
  Object.keys(u).forEach(function (k) { if (k.split('|')[1] < limit) delete u[k]; });
  PropertiesService.getScriptProperties().setProperty('USED_DEPOSITS', JSON.stringify(u));
}

// ══════════════════════════════════════
// Notion
// ══════════════════════════════════════
function notion_(method, path, body) {
  var res = UrlFetchApp.fetch('https://api.notion.com/v1/' + path, {
    method: method, contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'Authorization': 'Bearer ' + prop_('NOTION_TOKEN'), 'Notion-Version': NOTION_VERSION },
    payload: body ? JSON.stringify(body) : undefined
  });
  var code = res.getResponseCode();
  var j = JSON.parse(res.getContentText() || '{}');
  if (code >= 300) throw new Error('Notion ' + code + ': ' + (j.message || res.getContentText()));
  return j;
}
function notionCreate_(props) { return notion_('post', 'pages', { parent: { database_id: prop_('NOTION_DB_ID') }, properties: props }); }
function notionUpdate_(id, props) { return notion_('patch', 'pages/' + id, { properties: props }); }

function queryAll_(filter) {
  var out = [], cursor;
  do {
    var body = { page_size: 100 };
    if (filter) body.filter = filter;
    if (cursor) body.start_cursor = cursor;
    var j = notion_('post', 'databases/' + prop_('NOTION_DB_ID') + '/query', body);
    (j.results || []).forEach(function (p) { out.push(row_(p)); });
    cursor = j.has_more ? j.next_cursor : null;
  } while (cursor);
  return out;
}

// q: {business, company?, number?, to?, period?}
function findRows_(q) {
  var and = [];
  if (q.business) and.push({ property: '事業', select: { equals: q.business } });
  if (q.company) and.push({ property: '会社', select: { equals: q.company } });
  if (q.number) and.push({ property: '番号', title: { equals: String(q.number) } });
  if (q.to) and.push({ property: '宛先', rich_text: { equals: String(q.to) } });
  if (q.period) and.push({ property: '対象月', rich_text: { equals: String(q.period) } });
  return queryAll_(and.length ? { and: and } : null);
}

function kanaOf_(to) {
  var rows = queryAll_({ and: [{ property: '宛先', rich_text: { equals: String(to) } },
                               { property: '振込名義', rich_text: { is_not_empty: true } }] });
  return rows.length ? rows[0].kana : '';
}

function row_(p) {
  var pr = p.properties;
  var t = function (k) { var a = (pr[k] && (pr[k].title || pr[k].rich_text)) || []; return a.map(function (x) { return x.plain_text; }).join(''); };
  var s = function (k) { return pr[k] && pr[k].select ? pr[k].select.name : ''; };
  var dt = function (k) { return pr[k] && pr[k].date ? pr[k].date.start : ''; };
  return { id: p.id, number: t('番号'), business: s('事業'), company: s('会社'), to: t('宛先'),
           total: pr['合計'] ? pr['合計'].number : null, status: s('状態'), period: t('対象月'),
           issueDate: dt('発行日'), dueDate: dt('支払期限'), kana: t('振込名義'), memo: t('照合メモ'),
           version: pr['版'] ? pr['版'].number : 1, sentDate: dt('送付日'), paidDate: dt('入金日'),
           paidAmount: pr['入金額'] ? pr['入金額'].number : null, pdf: pr['請求書PDF'] ? pr['請求書PDF'].url : '',
           source: s('元アプリ'), replacedFrom: t('差し替え元'), url: p.url };
}

function title_(s) { return { title: [{ text: { content: String(s) } }] }; }
function text_(s) { return { rich_text: [{ text: { content: String(s).slice(0, 1900) } }] }; }
function sel_(s) { return { select: { name: String(s) } }; }
function date_(s) { return s ? { date: { start: s } } : { date: null }; }

// ══════════════════════════════════════
// 小物
// ══════════════════════════════════════
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function withLock_(fn) { var l = LockService.getScriptLock(); l.waitLock(30000); try { return fn(); } finally { l.releaseLock(); } }
function fetchJson_(url) {
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  var j = JSON.parse(res.getContentText());
  if (j.error || j.result === 'error') throw new Error(j.error || j.message);
  return j;
}
function today_() { return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'); }
function ymd_(v) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM-dd');
  var m = String(v).match(/(\d{4})[\/\-年.](\d{1,2})[\/\-月.](\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  var d = new Date(v);
  return isNaN(d) ? '' : Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy-MM-dd');
}
// 月末締め・翌月末払い：対象月の翌月の末日
function dueOf_(period) {
  var y = +period.slice(0, 4), m = +period.slice(5, 7);
  return Utilities.formatDate(new Date(y, m + 1, 0), 'Asia/Tokyo', 'yyyy-MM-dd');
}
function prevMonth_(ymd) {
  var y = +ymd.slice(0, 4), m = +ymd.slice(5, 7);
  return Utilities.formatDate(new Date(y, m - 2, 1), 'Asia/Tokyo', 'yyyy-MM');
}
function paidDateOf_(orders) {
  var ds = [];
  orders.forEach(function (o) { (o.history || []).forEach(function (h) { if (h.to === '入金済') ds.push(ymd_(h.at)); }); });
  ds.sort();
  return ds.length ? ds[ds.length - 1] : today_();
}
function col_(letter) { var n = 0; String(letter).toUpperCase().split('').forEach(function (c) { n = n * 26 + c.charCodeAt(0) - 64; }); return n - 1; }
// 全角/半角・ひらがな/カタカナ・空白・記号の違いを吸収して比べる
function normKana_(s) {
  // 楽天銀行は濁点が別の文字（カ゛）なので、くっつけてから比べる
  s = String(s || '').replace(/\u309B/g, '\u3099').replace(/\u309C/g, '\u309A').normalize('NFKC').replace(/[\s　()（）・.,、。\-ー]/g, '');
  return s.replace(/[ぁ-ゖ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 0x60); }).toUpperCase();
}

// 初回だけ手で実行：毎朝7時台に dailyJob を動かすトリガーを作る
function setupTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'dailyJob') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailyJob').timeBased().everyDays(1).atHour(7).create();
}
