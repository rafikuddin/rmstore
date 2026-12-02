/* SAM BOND Reports: the Mid day sales update on the website (a menu for admins and line managers; it shows what people sent in the SKU pop-up of the app).
 *
 * People send their SKU values in the 1:00 to 2:00 PM pop-up of the app. This page shows what was sent:
 * - an admin sees everybody ("Everyone") or the people below him or her ("My team"); a manager sees everybody below (all levels). The server decides who may see what;
 *   this page only asks (action webSku) and shows the answer.
 * - the period (today by default, a pay period or chosen dates), the number of people and entries, the total of each SKU, a table of people with the total of each SKU,
 *   a table of every entry, and for one day the people who have not sent yet.
 * - pressing a person or an entry opens the details: the time, the values, the address the phone gave and a Google Maps link.
 * - the Excel button asks the server for the same report as an .xlsx file (sheets "Summary" and "Entries").
 * - Manage SKUs (an admin only; the Admin panel must be open to the person, the server decides): add a SKU, remove a SKU and tick which SKUs each team leader gets, the same as
 *   Admin Panel > SKU in the app (actions adminSkuList, adminSkuAdd, adminSkuRemove, adminSkuAssign). Every change asks for the admin's OWN password through the same question
 *   the Admin panel uses (ctx.ask), so the password and the 15-minute marker are handled in one place; the server writes each change to the WebAdminLog sheet.
 * - What the server sends is put on the page as plain text only. No HTML is built from it and no style markup is written (the width of a bar is set through the element's
 *   style object, as for the bars on the report page, which the page's Content-Security-Policy allows). Nothing is stored on this device.
 */
(function () {
  'use strict';

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var ROWS_FIRST = 100;
  var SKU_NAME_MAX = 40, SKU_PER_LEADER_MAX = 30;                // the same limits the server keeps
  var P = {
    box: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
    down: 'M12 4v11M7 11l5 5 5-5M5 20h14', find: 'M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM20 20l-4.2-4.2',
    back: 'M15 6l-6 6 6 6', go: 'M9 6l6 6-6 6',
    clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7.5V12l3 2', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
    plus: 'M12 5v14M5 12h14', x: 'M6 6l12 12M18 6L6 18'
  };
  var PW_ERR = /Admin Panel (on the website )?is (locked|switched off)|switched off\. Please use the app|^Only an admin can do this/i;
  var VIEW = { id: 'sku', label: 'Mid day sales update', title: 'Mid day sales update', sub: '', icon: P.box };

  window.SBSkuFactory = function (ctx) {
    var h = ctx.h, clear = ctx.clear, host = ctx.host;
    var K = fresh();
    var ui = null;                                            // the parts that change: { form, out, ... }
    var M = freshManage();                                    // Manage SKUs: { req, data, busy, q, draft, shown }

    function freshManage() { return { req: 0, data: null, busy: false, q: '', draft: '', shown: false }; }
    function fresh() {
      return { mode: 'report', req: 0, notice: '', active: false, data: null, scope: '', period: 'today', from: '', to: '', tab: 'people', q: '', sort: { key: 'name', dir: 1 }, showAll: false, more: ROWS_FIRST, busy: false, file: false };
    }

    /* ---------- small helpers ---------- */
    function num(n) { return Number(n) || 0; }
    function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
    function parts(iso) { return { y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)), d: Number(iso.slice(8, 10)) }; }
    function shortDay(iso) { var p = parts(iso); return p.d + ' ' + MONTHS[p.m - 1]; }
    function withDay(iso) { var p = parts(iso); return WEEK[new Date(Date.UTC(p.y, p.m - 1, p.d, 12)).getUTCDay()] + ' ' + shortDay(iso); }
    function dayText(iso) { return /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? withDay(iso) + ' ' + parts(iso).y : String(iso || ''); }
    function rangeText(from, to) {
      if (from === to) return dayText(from);
      var a = parts(from), b = parts(to);
      return shortDay(from) + (a.y !== b.y ? ' ' + a.y : '') + ' to ' + shortDay(to) + ' ' + b.y;
    }
    function fmt(n) { var v = Number(n); return isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '0'; }
    function say(text, isError) { ctx.msg(text, isError); }
    function same(a, b) { return String(a || '').toLowerCase() === String(b || '').toLowerCase(); }
    function leaderOf(x) { return x.leaderName || x.leader || ''; }
    function scopes() {                                       // who may be asked for, as the page knows it (the server decides again)
      var list = [];
      if (ctx.canAll()) list.push(['all', 'Everyone']);
      if (ctx.canTeam()) list.push(['team', 'My team']);
      return list;
    }
    function subFor(scope) { return scope === 'all' ? 'What everybody sent in the mid day sales update' : 'What your team sent in the mid day sales update'; }
    function itemsText(x) { return (x.items || []).map(function (it) { return it.sku + ' ' + fmt(it.value); }).join(' · '); }
    function valueOf(x, sku) { var v = ''; (x.items || []).forEach(function (it) { if (it.sku === sku) v = it.value; }); return v; }

    /* ---------- talking to the server ---------- */
    function call(body, ms) {
      return ctx.api(body, ms || 90000).then(function (r) {
        r = r || { ok: false, error: 'No answer from the server.' };
        if (r.auth) { ctx.ended(); return { ok: false, ended: true }; }
        if (r.ok === false) {
          var e = String(r.error || '');
          if (/^adminSku/.test(String(body.action)) && (r.locked === 'admin' || PW_ERR.test(e))) { ctx.adminLost(e || 'The Admin panel is not available for you.'); return { ok: false, lost: true, error: e }; }
          if (r.locked === 'reports' || /^The (Mid day sales update|SKU report) is for managers and admins/.test(e)) { ctx.lost(e || 'The Mid day sales update is not available for you.', r.locks, 'page'); return { ok: false, lost: true, error: e }; }
          if (body.who === 'all' && (/^Only an admin can see everybody/.test(e) || /Admin Panel is locked/.test(e))) { ctx.lost(e, r.locks, 'all'); return { ok: false, lost: true, error: e }; }
        }
        return r;
      });
    }

    function query(scope) {                            // what is asked for: the people, the dates
      var body = { action: 'webSku', who: scope };
      if (K.period === 'today') { var day = ctx.today(); body.from = day; body.to = day; }
      else if (K.period === 'custom') { body.from = K.from; body.to = K.to; }
      else body.period = K.period;
      return body;
    }

    function load(quiet) {
      if (!ui) return;
      if (K.period === 'custom' && (!K.from || !K.to)) { say('Choose a start date and an end date.', true); return; }
      var id = ++K.req;
      if (!quiet) { K.data = null; ui.range.textContent = ''; }  // a new question: the old answer is not shown (and not offered as a file) while the new one is on its way
      K.busy = true; sync();
      if (!K.data) { clear(ui.out); ui.out.appendChild(h('section', { class: 'glass card panel' }, [h('p', { class: 'note', text: 'Loading the mid day sales update… a big team can take up to a minute.' })])); }
      say('');
      call(query(K.scope), 90000).then(function (r) {
        if (id !== K.req || !K.active) return;
        K.busy = false; sync();
        if (r.ended || r.lost) return;
        if (!r.ok && K.period === 'today' && /has not started yet/.test(String(r.error || ''))) {      // this device's date is ahead of the office: show the pay period instead
          K.period = 'current'; ui.period.value = 'current'; K.notice = 'The date on this device is ahead of the office date, so this pay period is shown instead of Today.'; load(quiet); return;
        }
        if (!r.ok || !Array.isArray(r.people)) {
          if (!K.data) clear(ui.out);
          say(r.error || 'The mid day sales update could not be loaded.', true);
          return;
        }
        if (K.notice) { say(K.notice, false); K.notice = ''; } else say('');
        K.data = r; K.more = ROWS_FIRST; K.showAll = false;
        paint();
      });
    }

    /* ---------- the Excel file (the same report, as the server makes it) ---------- */
    function download() {
      var d = K.data;
      if (!d || K.file) return;
      K.file = true; sync();
      var body = { action: 'webSku', who: d.scope, from: d.from, to: d.to, file: true };
      call(body, 120000).then(function (r) {
        K.file = false; sync();
        if (r.ended || r.lost) return;
        if (!r.ok || !r.data) { say(r.error || 'The file could not be made.', true); return; }
        say('');
        if (ctx.saveXlsx(r)) ctx.toast('The mid day sales update is ready: ' + (r.name || 'mid_day_sales.xlsx') + '. Look in your Downloads.');
        else say('The file could not be saved on this device.', true);
      });
    }

    /* ---------- the page ---------- */
    function build() {
      var list = scopes();
      if (!K.scope || !list.some(function (s) { return s[0] === K.scope; })) K.scope = list.length ? list[0][0] : 'team';

      var seg = null;
      if (list.length > 1) {
        seg = h('div', { class: 'lvseg skseg', role: 'group', 'aria-label': 'Whose mid day sales update' });
        list.forEach(function (s) {
          var b = h('button', { type: 'button', 'data-scope': s[0], 'aria-pressed': s[0] === K.scope ? 'true' : 'false' }, [h('span', { text: s[1] })]);
          b.addEventListener('click', function () {
            if (K.scope === s[0]) return;
            K.scope = s[0]; K.q = '';
            Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
            ctx.head(VIEW.title, subFor(K.scope), VIEW.title);
            load(false);
          });
          seg.appendChild(b);
        });
      }
      var period = h('select', { 'aria-label': 'Period' }, [
        h('option', { value: 'today', text: 'Today' }), h('option', { value: 'current', text: 'This pay period' }),
        h('option', { value: 'previous', text: 'Last pay period' }), h('option', { value: 'custom', text: 'Choose dates…' })
      ]);
      period.value = K.period;
      var from = h('input', { type: 'date', 'aria-label': 'From date', value: K.from }), to = h('input', { type: 'date', 'aria-label': 'To date', value: K.to });
      var dates = h('span', { class: 'dates' }, [h('label', { class: 'fl' }, [h('span', { text: 'From' }), from]), h('label', { class: 'fl' }, [h('span', { text: 'To' }), to])]);
      dates.hidden = K.period !== 'custom';
      var go = h('button', { type: 'submit', class: 'frs', text: 'Show' });
      var xl = h('button', { type: 'button', class: 'btn alt skxl' }, [ctx.icon(P.down), h('span', { text: 'Excel' })]);
      xl.disabled = true;
      var range = h('p', { class: 'fsum', 'aria-live': 'polite' });
      var form = h('form', { class: 'fbar glass skform', novalidate: true }, [seg, h('label', { class: 'fl' }, [h('span', { text: 'Period' }), period]), dates, go, xl, range]);
      var out = h('div', { class: 'rep sk' });
      var wrap = h('div', { class: 'rep skrep' }, [form, out]);                 // the report: the choices and the answer
      var man = h('div', { class: 'rep skman', hidden: true });                 // Manage SKUs
      var modes = null;
      if (canManage()) {
        modes = h('div', { class: 'lvseg skmode', role: 'group', 'aria-label': 'What to do' });
        [['report', 'Report'], ['manage', 'Manage SKUs']].forEach(function (m) {
          var b = h('button', { type: 'button', 'data-mode': m[0], 'aria-pressed': m[0] === K.mode ? 'true' : 'false' }, [h('span', { text: m[1] })]);
          b.addEventListener('click', function () { setMode(m[0]); });
          modes.appendChild(b);
        });
        host.appendChild(modes);
      } else K.mode = 'report';
      host.appendChild(wrap); host.appendChild(man);
      wrap.hidden = K.mode !== 'report'; man.hidden = K.mode !== 'manage';
      ui = { form: form, out: out, wrap: wrap, man: man, modes: modes, seg: seg, period: period, from: from, to: to, dates: dates, go: go, xl: xl, range: range, search: null, listBody: null, listCard: null };

      period.addEventListener('change', function () {
        K.period = period.value; dates.hidden = K.period !== 'custom';
        if (K.period !== 'custom') { load(false); return; }
        var d = K.data, t = d && d.today ? d.today : ctx.today();
        from.max = t; to.max = t;
        if (!from.value) from.value = K.from = d ? d.from : t;
        if (!to.value) to.value = K.to = d ? d.to : t;
        try { from.focus(); } catch (e) { /* hidden */ }
      });
      from.addEventListener('change', function () { K.from = from.value; });
      to.addEventListener('change', function () { K.to = to.value; });
      form.addEventListener('submit', function (ev) { ev.preventDefault(); K.from = from.value; K.to = to.value; load(false); });
      xl.addEventListener('click', download);
    }
    function sync() {                                         // the buttons follow what is going on
      if (!ui) return;
      ui.go.disabled = K.busy; ui.xl.disabled = K.busy || K.file || !K.data;
      if (ui.xl.lastChild) ui.xl.lastChild.textContent = K.file ? 'Preparing…' : 'Excel';
    }

    function tile(label, value, sub, cls, svgPath) {
      return h('article', { class: 'glass card tile kpi ' + cls }, [
        h('h3', null, [h('i', { 'aria-hidden': 'true' }, [ctx.icon(svgPath)]), h('span', { text: label })]),
        h('div', { class: 'trow' }, [h('div', { class: 'tmain' }, [h('div', { class: 'val' }, [h('span', { class: 'n', text: value })]), h('div', { class: 'tsub', text: sub })])])
      ]);
    }

    function paint() {
      var d = K.data;
      if (!d || !ui) return;
      var single = d.from === d.to, c = d.counts || {};
      ui.range.textContent = rangeText(d.from, d.to) + ' · ' + (d.scope === 'all' ? 'Everyone' : 'My team');
      sync();
      clear(ui.out);
      if (K.mode === 'report') ctx.head(VIEW.title, subFor(d.scope), VIEW.title);

      // the numbers
      var tiles = h('div', { class: 'tiles auto sktiles' });
      tiles.appendChild(tile('People who sent', String(num(c.people)), c.expected !== null && c.expected !== undefined ? 'of ' + num(c.expected) + ' who were due' : 'in this period', 'k-in', P.box));
      if (single && c.expected !== null && c.expected !== undefined) tiles.appendChild(tile('Not sent yet', String(num(c.missing)), num(c.missing) ? 'marked attendance, no SKU values' : 'everybody who was due has sent', num(c.missing) ? 'k-late' : 'k-in', P.clock));
      else tiles.appendChild(tile('Entries', String(num(c.entries)), 'one for each person and day', 'k-gen', P.list));
      var cards = [tiles];

      if (!d.people.length && !(single && num(c.missing))) {
        cards.push(h('section', { class: 'glass card panel' }, [h('h2', { text: 'Nothing sent' }),
          h('p', { class: 'note', text: 'Nobody sent SKU values in this period. People send them in the pop-up from ' + (d.window || '1:00 PM to 2:00 PM') + ' on working days, after marking attendance.' })]));
        cards.forEach(function (n) { ui.out.appendChild(n); });
        ctx.rise(cards);
        return;
      }

      // the total of each SKU
      if (d.totals && d.totals.length) {
        var max = 0; d.totals.forEach(function (t) { max = Math.max(max, num(t.value)); });
        var ul = h('ul', { class: 'sklist' });
        d.totals.forEach(function (t) {
          var fill = h('i'); fill.style.width = (max > 0 ? Math.max(num(t.value) > 0 ? 2 : 0, Math.round(num(t.value) / max * 1000) / 10) : 0) + '%';
          ul.appendChild(h('li', null, [
            h('div', { class: 'skh' }, [h('span', { class: 'skn', text: t.sku }), h('b', { text: fmt(t.value) })]),
            h('div', { class: 'skbar', 'aria-hidden': 'true' }, [fill]),
            h('small', { text: plural(num(t.people), 'person', 'people') })
          ]));
        });
        cards.push(h('section', { class: 'glass card panel' }, [h('div', { class: 'ph' }, [h('h2', { text: 'Total of each SKU' }), h('small', { text: rangeText(d.from, d.to) })]), ul]));
      }

      // the list: people, entries, or the people who have not sent yet
      var tabs = single ? [['people', 'Sent', d.people.length]] : [['people', 'People', d.people.length], ['entries', 'Entries', num(c.entries)]];
      if (single && c.expected !== null && c.expected !== undefined) tabs.push(['missing', 'Not sent yet', num(c.missing)]);
      if (!tabs.some(function (t) { return t[0] === K.tab; })) K.tab = tabs[0][0];
      var seg = h('div', { class: 'lvseg', role: 'group', 'aria-label': 'Show' });
      tabs.forEach(function (t) {
        var b = h('button', { type: 'button', 'data-tab': t[0], 'aria-pressed': t[0] === K.tab ? 'true' : 'false', class: t[0] === 'missing' && t[2] > 0 && K.tab !== 'missing' ? 'hot' : '' }, [h('span', { text: t[1] }), h('b', { text: String(t[2]) })]);
        b.addEventListener('click', function () {
          if (K.tab === t[0]) return;
          K.tab = t[0]; K.more = ROWS_FIRST; K.showAll = false;
          Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); x.classList.remove('hot'); });
          paintList();
        });
        seg.appendChild(b);
      });
      var search = h('input', { type: 'search', placeholder: 'Search name, ID or team leader', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search the mid day sales update', value: K.q });
      search.addEventListener('input', function () { K.q = search.value; K.more = ROWS_FIRST; K.showAll = false; paintList(); });
      var tools = h('div', { class: 'atools' }, [h('label', { class: 'psearch' }, [h('span', { class: 'sr', text: 'Search the mid day sales update' }), ctx.icon(P.find), search])]);
      var body = h('div', { class: 'skbody' });
      var card = h('section', { class: 'glass card panel' }, [h('div', { class: 'ph' }, [h('h2', { text: 'Details' }), h('small', { text: 'Press a name to see the time, the values and the place' })]), seg, tools, body]);
      cards.push(card);
      ui.search = search; ui.listBody = body; ui.listCard = card;
      cards.forEach(function (n) { ui.out.appendChild(n); });
      paintList();
      ctx.rise(cards);
    }

    function matches(x, q) { return !q || [x.name, x.username, leaderOf(x)].join(' ').toLowerCase().indexOf(q) >= 0; }

    function paintList() {
      var d = K.data, body = ui && ui.listBody;
      if (!d || !body) return;
      var q = K.q.trim().toLowerCase();
      clear(body);
      if (K.tab === 'missing') { paintMissing(body, q); return; }
      if (K.tab === 'entries') paintEntries(body, q); else paintPeople(body, q);
    }

    function head(cols, onSort) {
      return h('thead', null, [h('tr', null, cols.map(function (c) {
        if (!onSort || !c.key) return h('th', { scope: 'col', text: c.label });
        var on = K.sort.key === c.key;
        return h('th', { scope: 'col', 'aria-sort': on ? (K.sort.dir > 0 ? 'ascending' : 'descending') : 'none' }, [
          h('button', { type: 'button', 'data-sort': c.key, onclick: function () { if (K.sort.key === c.key) K.sort.dir = -K.sort.dir; else K.sort = { key: c.key, dir: c.key === 'name' || c.key === 'leader' ? 1 : -1 }; paintList(); } },
            [c.label, on ? (K.sort.dir > 0 ? ' ▲' : ' ▼') : ''])]);
      }))]);
    }
    function nameCell(x, sub, fn) {
      var b = h('button', { type: 'button', class: 'person' }, [x.name, h('small', { text: sub })]);
      b.addEventListener('click', fn);
      return h('td', null, [b]);
    }
    function numCell(v) { return h('td', { class: v === '' || v === 0 ? 'zero' : '', text: v === '' ? '–' : fmt(v) }); }

    function paintPeople(body, q) {
      var d = K.data, single = d.from === d.to, skus = d.skus || [];
      var byUser = {};
      d.records.forEach(function (r) { var k = r.username.toLowerCase(); if (!byUser[k] || r.date > byUser[k].date) byUser[k] = r; });
      var rows = d.people.filter(function (p) { return matches(p, q); });
      var key = K.sort.key, dir = K.sort.dir;
      rows = rows.slice().sort(function (a, b) {
        var x, y;
        if (key === 'name' || key === 'leader') { x = key === 'name' ? a.name : leaderOf(a); y = key === 'name' ? b.name : leaderOf(b); return String(x).localeCompare(String(y), undefined, { sensitivity: 'base' }) * dir || String(a.name).localeCompare(String(b.name)); }
        if (key.indexOf('sku:') === 0) { var n = key.slice(4); x = num(a.sums[n]); y = num(b.sums[n]); } else { x = key === 'last' ? a.last : num(a[key]); y = key === 'last' ? b.last : num(b[key]); }
        return x === y ? String(a.name).localeCompare(String(b.name)) : (x < y ? -1 : 1) * dir;
      });
      var shown = K.showAll || rows.length <= ROWS_FIRST ? rows : rows.slice(0, ROWS_FIRST);
      var cols = [{ key: 'name', label: 'Person' }, { key: 'leader', label: 'Team leader' }];
      if (!single) cols.push({ key: 'days', label: 'Days' });
      skus.forEach(function (n) { cols.push({ key: 'sku:' + n, label: n }); });
      cols.push(single ? { label: 'Time' } : { key: 'last', label: 'Last sent' });
      var table = h('table', { class: 't skt' }), tb = h('tbody');
      table.appendChild(head(cols, true));
      shown.forEach(function (p) {
        var tds = [nameCell(p, p.username, function () { openPerson(p); }), h('td', { class: 'skl', text: leaderOf(p) })];
        if (!single) tds.push(numCell(num(p.days)));
        skus.forEach(function (n) { tds.push(numCell(p.sums[n] === undefined ? '' : p.sums[n])); });
        var rec = byUser[p.username.toLowerCase()];
        tds.push(h('td', { text: single ? (rec ? ctx.clock(rec.time) : '') : (p.last ? withDay(p.last) : '') }));
        tb.appendChild(h('tr', null, tds));
      });
      if (rows.length && !q) {
        var tot = [h('td', { text: 'Total' }), h('td')].concat(single ? [] : [h('td', { text: String(d.counts ? num(d.counts.entries) : '') })]);
        (d.totals || []).forEach(function (t) { tot.push(numCell(num(t.value))); });
        tot.push(h('td'));
        tb.appendChild(h('tr', { class: 'tot' }, tot));
      }
      table.appendChild(tb);
      if (!rows.length) { body.appendChild(h('p', { class: 'note', text: q ? 'Nobody matches.' : 'Nobody sent SKU values in this period.' })); return; }
      body.appendChild(h('div', { class: 'tw' }, [table]));
      body.appendChild(h('p', { class: 'note', text: plural(rows.length, 'person', 'people') + (q ? ' match' : '') + '. SKU columns are the total for the period.' }));
      body.appendChild(h('p', { class: 'note swipe', text: 'Swipe the table sideways to see more columns.' }));
      if (shown.length < rows.length) {
        var more = h('button', { type: 'button', class: 'btn alt', text: 'Show everybody' });
        more.addEventListener('click', function () { K.showAll = true; paintList(); });
        body.appendChild(more);
      }
    }

    function paintEntries(body, q) {
      var d = K.data, skus = d.skus || [];
      var rows = d.records.filter(function (r) { return matches(r, q); });
      var shown = rows.slice(0, K.more);
      if (!rows.length) { body.appendChild(h('p', { class: 'note', text: q ? 'Nobody matches.' : 'No entries in this period.' })); return; }
      var cols = [{ label: 'Person' }, { label: 'Team leader' }, { label: 'Date' }, { label: 'Time' }].concat(skus.map(function (n) { return { label: n }; }));
      var table = h('table', { class: 't skt' }), tb = h('tbody');
      table.appendChild(head(cols, false));
      shown.forEach(function (r) {
        var tds = [nameCell(r, r.username, function () { openEntry(r, null); }), h('td', { class: 'skl', text: leaderOf(r) }), h('td', { text: withDay(r.date) }), h('td', { text: ctx.clock(r.time) })];
        skus.forEach(function (n) { var v = valueOf(r, n); tds.push(numCell(v)); });
        tb.appendChild(h('tr', null, tds));
      });
      table.appendChild(tb);
      body.appendChild(h('div', { class: 'tw' }, [table]));
      body.appendChild(h('p', { class: 'note', text: 'Showing ' + shown.length + ' of ' + rows.length + ' entries, newest first.' +
        (d.truncated && !q ? ' Only the newest ' + d.records.length + ' are listed here; the totals and the Excel file include every entry.' : '') }));
      body.appendChild(h('p', { class: 'note swipe', text: 'Swipe the table sideways to see more columns.' }));
      if (shown.length < rows.length) {
        var more = h('button', { type: 'button', class: 'btn alt', text: 'Show ' + Math.min(ROWS_FIRST, rows.length - shown.length) + ' more' });
        more.addEventListener('click', function () { K.more += ROWS_FIRST; paintList(); });
        body.appendChild(more);
      }
    }

    function paintMissing(body, q) {
      var d = K.data, rows = (d.missing || []).filter(function (m) { return matches(m, q); });
      if (!rows.length) { body.appendChild(h('p', { class: 'note', text: q ? 'Nobody matches.' : 'Everybody who marked attendance and was due has sent their SKU values.' })); return; }
      var ul = h('ul', { class: 'dlist' });
      rows.forEach(function (m) {
        ul.appendChild(h('li', { class: 'drow static' }, [h('span', { class: 'av', 'aria-hidden': 'true', text: ctx.initials(m.name) }),
          h('span', { class: 'dn' }, [m.name, h('small', { text: [m.username, m.leaderName ? 'Team leader ' + m.leaderName : ''].filter(Boolean).join(' · ') })])]));
      });
      body.appendChild(ul);
      var total = num(d.counts && d.counts.missing);
      body.appendChild(h('p', { class: 'note', text: plural(rows.length, 'person', 'people') + ' marked attendance and have not sent SKU values yet' + (total > (d.missing || []).length && !q ? ' (the first ' + (d.missing || []).length + ' of ' + total + ' are listed)' : '') + '.' }));
    }

    /* ---------- the details windows ---------- */
    function backBtn(fn, label) { return h('button', { type: 'button', class: 'lnk dback', onclick: fn }, [ctx.icon(P.back), label]); }

    function openEntry(x, back) {
      var body = h('div');
      if (back) body.appendChild(backBtn(back.fn, back.label));
      body.appendChild(ctx.kv([['Date', dayText(x.date)], ['Time', ctx.clock(x.time)], ['Team leader', leaderOf(x)]]));
      var ul = h('ul', { class: 'dlist' });
      (x.items || []).forEach(function (it) { ul.appendChild(h('li', { class: 'drow static' }, [h('span', { class: 'dn', text: it.sku }), h('span', { class: 'dc' }, [h('b', { text: fmt(it.value) })])])); });
      body.appendChild(h('div', { class: 'asec' }, [h('h3', { text: 'Values sent' }), ul]));
      body.appendChild(h('div', { class: 'asec' }, [h('h3', { text: 'Where it was sent from' }), ctx.kv(ctx.placeRows(x))]));
      ctx.openDlg(x.name, ctx.initials(x.name), [x.username, dayText(x.date)].join(' · '), body);
    }

    function openPerson(p) {
      var d = K.data;
      var recs = d.records.filter(function (r) { return same(r.username, p.username); });
      if (d.from === d.to && recs.length === 1) { openEntry(recs[0], null); return; }       // one day: the entry itself
      var body = h('div');
      body.appendChild(ctx.kv([['Team leader', leaderOf(p)], ['Days sent', String(num(p.days))], ['Last sent', p.last ? dayText(p.last) : '']]));
      var tot = h('ul', { class: 'dlist' });
      (d.skus || []).forEach(function (n) {
        if (p.sums[n] === undefined) return;
        tot.appendChild(h('li', { class: 'drow static' }, [h('span', { class: 'dn', text: n }), h('span', { class: 'dc' }, [h('b', { text: fmt(p.sums[n]) })])]));
      });
      body.appendChild(h('div', { class: 'asec' }, [h('h3', { text: 'Total, ' + rangeText(d.from, d.to) }), tot]));
      var days = h('ul', { class: 'dlist' });
      recs.forEach(function (r) {
        var b = h('button', { type: 'button', class: 'drow' }, [
          h('span', { class: 'dn' }, [withDay(r.date), h('small', { text: ctx.clock(r.time) + ' · ' + itemsText(r) })]),
          h('span', { class: 'dc' }, [ctx.icon(P.go)])
        ]);
        b.addEventListener('click', function () { openEntry(r, { label: 'Back to ' + p.name, fn: function () { openPerson(p); } }); });
        days.appendChild(h('li', null, [b]));
      });
      var sec = h('div', { class: 'asec' }, [h('h3', { text: 'Days (newest first)' }), days]);
      if (num(p.days) > recs.length) sec.appendChild(h('p', { class: 'note', text: 'Older days are not listed here. They are in the Excel file.' }));
      body.appendChild(sec);
      ctx.openDlg(p.name, ctx.initials(p.name), [p.username, leaderOf(p) ? 'Team leader ' + leaderOf(p) : ''].filter(Boolean).join(' · '), body);
    }

    /* ---------- Manage SKUs (an admin) ---------- */
    function canManage() { return !!(ctx.canManage && ctx.canManage() && ctx.ask); }
    function errBox() { return h('p', { class: 'lgm aerr', role: 'alert', hidden: true }); }
    function fail(box, text) { box.textContent = text; box.hidden = false; }
    function panel(title, small, kids) {
      return h('section', { class: 'glass card panel' }, [h('div', { class: 'ph' }, [h('h2', { text: title }), small ? h('small', { text: small }) : null])].concat(kids || []));
    }
    function headFor() {
      if (K.mode === 'manage') ctx.head('Manage SKUs', 'Add, remove and give SKUs to team leaders', 'Manage SKUs');
      else ctx.head(VIEW.title, subFor(K.data ? K.data.scope : K.scope), VIEW.title);
    }
    function setMode(m) {
      if (!ui || !ui.modes || K.mode === m) return;
      if (m === 'manage' && !canManage()) return;
      K.mode = m; say('');
      Array.prototype.forEach.call(ui.modes.querySelectorAll('button'), function (x) { x.setAttribute('aria-pressed', x.getAttribute('data-mode') === m ? 'true' : 'false'); });
      ui.wrap.hidden = m !== 'report'; ui.man.hidden = m !== 'manage';
      try { ctx.el.dlg.open && ctx.el.dlg.close(); } catch (e) { /* not open */ }
      headFor();
      if (m === 'manage') loadManage(false);
      else if (!K.data && !K.busy) load(false);
    }
    function resetManage() { M.req++; M.data = null; M.busy = false; M.q = ''; M.draft = ''; M.shown = false; }

    function loadManage(quiet) {
      if (!ui) return;
      var id = ++M.req;
      if (!quiet || !M.data) { M.data = null; clear(ui.man); ui.man.appendChild(h('section', { class: 'glass card panel' }, [h('p', { class: 'note', text: 'Loading the SKUs…' })])); }
      say('');
      call({ action: 'adminSkuList' }, 60000).then(function (r) {
        if (id !== M.req || !K.active || K.mode !== 'manage' || !ui) return;
        if (r.ended || r.lost) return;
        if (!r.ok || !Array.isArray(r.skus) || !Array.isArray(r.leaders)) {
          if (!M.data) clear(ui.man);
          say(r.error || 'The SKUs could not be loaded.', true);
          return;
        }
        M.data = r; paintManage();
      });
    }

    // One change: ask for the password (or use the marker), then show the answer. box = where a refusal is shown; done(r) runs on success.
    function change(btn, box, body, opts, done) {
      if (M.busy) return;
      box.hidden = true; M.busy = true; btn.disabled = true;
      var asked = M.req;
      ctx.ask(body, opts).then(function (r) {
        M.busy = false; btn.disabled = false;
        if (!K.active || asked !== M.req) return;                 // the page was left meanwhile
        if (r.cancelled || r.ended || r.lost) return;
        if (!r.ok) {
          fail(box, r.error || 'That did not work. Please try again.');
          if (/Reload and try again/.test(String(r.error || ''))) loadManage(true);
          return;
        }
        done(r);
      });
    }

    function usedCounts(d) {
      var used = {};
      d.leaders.forEach(function (l) { (l.skuIds || []).forEach(function (id) { used[id] = (used[id] || 0) + 1; }); });
      return used;
    }
    function hourText(n) { return n === 24 ? '12:00 AM (midnight)' : (n % 12 === 0 ? 12 : n % 12) + ':00 ' + (n < 12 ? 'AM' : 'PM'); }
    function hourSelect(label, from, to, chosen) {              // a list of hours: 0 to 23 for the opening hour, 1 to 24 for the closing hour
      var sel = h('select', { 'aria-label': label });
      for (var n = from; n <= to; n++) sel.appendChild(h('option', { value: String(n), text: hourText(n), selected: n === chosen }));
      return sel;
    }
    function skuNames(d, ids) {
      var by = {}; d.skus.forEach(function (s) { by[s.id] = s.name; });
      return (ids || []).map(function (id) { return by[id] || id; });
    }

    function paintManage() {
      var d = M.data, man = ui && ui.man;
      if (!d || !man) return;
      clear(man);
      var used = usedCounts(d);

      // add a SKU
      var err = errBox();
      var input = h('input', { type: 'text', maxlength: String(SKU_NAME_MAX), autocomplete: 'off', spellcheck: 'false', placeholder: 'e.g. Milk 500g', 'aria-label': 'New SKU name', value: M.draft });
      var addBtn = h('button', { type: 'submit', class: 'btn' }, [ctx.icon(P.plus), h('span', { text: 'Add SKU' })]);
      var form = h('form', { class: 'skadd', novalidate: true }, [h('label', { class: 'af grow' }, [h('span', { text: 'New SKU name' }), input]), addBtn]);
      input.addEventListener('input', function () { M.draft = input.value; err.hidden = true; });
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var name = input.value.replace(/\s+/g, ' ').trim();
        if (name.length < 2 || name.length > SKU_NAME_MAX || !/^[A-Za-z0-9ঀ-৿]/.test(name)) { fail(err, 'Enter the SKU name: 2 to ' + SKU_NAME_MAX + ' characters, starting with a letter or a number.'); input.focus(); return; }
        if (/[<>]/.test(name)) { fail(err, 'The name cannot have < or > in it.'); input.focus(); return; }
        if (d.skus.some(function (s) { return same(s.name, name); })) { fail(err, name + ' is already in the list.'); input.focus(); return; }
        change(addBtn, err, { action: 'adminSkuAdd', name: name }, { title: 'Add a SKU', sub: name, verb: 'add this SKU', go: 'Add SKU' }, function (r) {
          M.draft = '';
          if (Array.isArray(r.skus)) d.skus = r.skus; else d.skus.push({ id: String(r.id || name), name: name });
          ctx.toast(name + ' was added to the list.');
          paintManage();
          try { ui.nameInput.focus(); } catch (e) { /* not ready */ }
        });
      });
      var sent = num(d.today && d.today.people);
      var intro = panel('Add a SKU', '', [
        h('p', { class: 'note', text: 'On a working day, in the submit time, everybody below a team leader gets a pop-up after marking attendance: one number box for each SKU of the team leader. ' +
          'It cannot be closed until the values are sent, and the phone\'s live location is saved with them. Every change here asks for your own password.' }),
        form, err,
        h('p', { class: 'note', text: 'Sent today: ' + plural(sent, 'person', 'people') + '. To see who sent what, open the Report.' })
      ]);
      ui.nameInput = input;

      // the submit time (the hours people may send it)
      var openNow = Number.isInteger(d.openHour) ? d.openHour : 13, closeNow = Number.isInteger(d.closeHour) ? d.closeHour : 14;
      var fromSel = hourSelect('People can send from', 0, 23, openNow), toSel = hourSelect('People can send until', 1, 24, closeNow);
      var tErr = errBox();
      var tBtn = h('button', { type: 'submit', class: 'btn' }, [h('span', { text: 'Save time' })]);
      var tForm = h('form', { class: 'sktime', novalidate: true }, [h('label', { class: 'af grow' }, [h('span', { text: 'From' }), fromSel]), h('label', { class: 'af grow' }, [h('span', { text: 'Until' }), toSel]), tBtn]);
      [fromSel, toSel].forEach(function (x) { x.addEventListener('change', function () { tErr.hidden = true; }); });
      tForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var o = Number(fromSel.value), c = Number(toSel.value);
        if (c <= o) { fail(tErr, 'The closing hour must be later than the opening hour (the same day).'); return; }
        if (o === openNow && c === closeNow) { ctx.toast('Nothing was changed.'); return; }
        change(tBtn, tErr, { action: 'adminSetSkuHours', open: o, close: c }, { title: 'Submit time', sub: hourText(o) + ' to ' + hourText(c), verb: 'save the submit time', go: 'Save time' }, function (r) {
          d.openHour = Number.isInteger(r.openHour) ? r.openHour : o; d.closeHour = Number.isInteger(r.closeHour) ? r.closeHour : c;
          d.window = r.label || (hourText(o) + ' to ' + hourText(c));
          K.data = null;                                          // the report is asked again (its hours changed)
          ctx.toast('Submit time saved: ' + d.window + '.');
          paintManage();
        });
      });
      var timeCard = panel('Submit time', d.window || '', [
        h('p', { class: 'note', text: 'People can send the mid day sales update only in these hours, on working days (not Friday, not a holiday), after marking attendance. The same day only. Phones know a new time the next time Home or Attendance opens.' }),
        tForm, tErr
      ]);

      // the SKUs
      var list = h('ul', { class: 'skrows' });
      d.skus.forEach(function (s) { list.appendChild(skuRow(s, used[s.id] || 0)); });
      var skuCard = panel('SKUs', plural(d.skus.length, 'SKU', 'SKUs'), [list]);
      if (!d.skus.length) list.parentNode.replaceChild(h('p', { class: 'note', text: 'No SKU yet. Add the first one above.' }), list);

      // the team leaders
      var search = h('input', { type: 'search', placeholder: 'Search a team leader', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search the team leaders', value: M.q });
      var body = h('div', { class: 'skbody' });
      search.addEventListener('input', function () { M.q = search.value; paintLeaders(); });
      var kids = [];
      if (d.leaders.length > 6) kids.push(h('div', { class: 'atools' }, [h('label', { class: 'psearch' }, [h('span', { class: 'sr', text: 'Search the team leaders' }), ctx.icon(P.find), search])]));
      kids.push(body);
      var leadCard = panel('Team leaders', 'Press a name to choose the SKUs', kids);
      ui.leadBody = body;
      var cards = [timeCard, intro, skuCard, leadCard];
      cards.forEach(function (n) { man.appendChild(n); });
      paintLeaders();
      if (!M.shown) { ctx.rise(cards); M.shown = true; }
    }

    function skuRow(s, n) {
      var li = h('li', { class: 'skrow' });
      var useText = n ? 'Given to ' + plural(n, 'team leader', 'team leaders') : 'Not given to any team leader yet';
      function normal(focus) {
        clear(li); li.classList.remove('ask');
        var rm = h('button', { type: 'button', class: 'btn alt small skrm', 'aria-label': 'Remove ' + s.name }, [ctx.icon(P.x), h('span', { text: 'Remove' })]);
        rm.addEventListener('click', confirm);
        li.appendChild(h('span', { class: 'skname' }, [h('span', { class: 'skn', text: s.name }), h('small', { text: useText })]));
        li.appendChild(rm);
        if (focus) { try { rm.focus(); } catch (e) { /* hidden */ } }
      }
      function confirm() {
        clear(li); li.classList.add('ask');
        var e = errBox();
        var yes = h('button', { type: 'button', class: 'btn danger small', text: 'Yes, remove' });
        var no = h('button', { type: 'button', class: 'btn alt small', text: 'Cancel' });
        li.appendChild(h('p', { class: 'note', text: 'Remove ' + s.name + '? ' + (n ? 'It is taken away from ' + plural(n, 'team leader', 'team leaders') + '.' : 'No team leader has it.') + ' What people already sent stays in the reports.' }));
        li.appendChild(e);
        li.appendChild(h('div', { class: 'arow tight' }, [yes, no]));
        no.addEventListener('click', function () { normal(true); });
        yes.addEventListener('click', function () {
          change(yes, e, { action: 'adminSkuRemove', id: s.id }, { title: 'Remove a SKU', sub: s.name, verb: 'remove this SKU', go: 'Remove SKU' }, function (r) {
            var d = M.data;
            d.skus = Array.isArray(r.skus) ? r.skus : d.skus.filter(function (x) { return x.id !== s.id; });
            d.leaders.forEach(function (l) { l.skuIds = (l.skuIds || []).filter(function (id) { return id !== s.id; }); });
            d.leaders = d.leaders.filter(function (l) { return num(l.team) > 0 || (l.skuIds || []).length; });     // the list holds team leaders and anybody who still has SKUs
            ctx.toast(s.name + ' was removed.');
            paintManage();
          });
        });
        try { no.focus(); } catch (x) { /* hidden */ }
      }
      normal(false);
      return li;
    }

    function paintLeaders() {
      var d = M.data, body = ui && ui.leadBody;
      if (!d || !body) return;
      clear(body);
      var q = M.q.trim().toLowerCase();
      var rows = d.leaders.filter(function (l) { return !q || (l.name + ' ' + l.username).toLowerCase().indexOf(q) >= 0; });
      if (!d.leaders.length) { body.appendChild(h('p', { class: 'note', text: 'Nobody has a team yet.' })); return; }
      if (!rows.length) { body.appendChild(h('p', { class: 'note', text: 'Nobody matches.' })); return; }
      var ul = h('ul', { class: 'dlist' });
      rows.forEach(function (l) {
        var ids = l.skuIds || [], names = skuNames(d, ids);
        var b = h('button', { type: 'button', class: 'drow', 'data-leader': l.username }, [
          h('span', { class: 'av', 'aria-hidden': 'true', text: ctx.initials(l.name) }),
          h('span', { class: 'dn' }, [l.name, h('small', { text: l.username + ' · ' + (num(l.team) > 0 ? plural(num(l.team), 'person', 'people') + ' directly below' : 'Nobody below yet') }),
            h('small', { class: ids.length ? 'sks' : '', text: ids.length ? names.join(' · ') : 'No SKUs' })]),
          h('span', { class: 'dc' }, [h('b', { text: String(ids.length) }), h('small', { text: ids.length === 1 ? 'SKU' : 'SKUs' })])
        ]);
        b.addEventListener('click', function () { openLeader(l); });
        ul.appendChild(h('li', null, [b]));
      });
      body.appendChild(ul);
      body.appendChild(h('p', { class: 'note', text: 'A team leader with no SKUs: nobody below is asked. One team leader can have up to ' + SKU_PER_LEADER_MAX + ' SKUs.' }));
    }

    // The tick list of SKUs for one team leader; saving replaces the list.
    function openLeader(l) {
      var d = M.data, body = h('div', { class: 'skpickbox' });
      var sub = [l.username, num(l.team) > 0 ? plural(num(l.team), 'person', 'people') + ' below' : 'Nobody below yet'].join(' · ');
      if (!d.skus.length) {
        body.appendChild(h('p', { class: 'note', text: 'There is no SKU yet. Add a SKU first, then come back to choose it for ' + l.name + '.' }));
        ctx.openDlg('SKUs of ' + l.name, ctx.initials(l.name), sub, body);
        return;
      }
      body.appendChild(h('p', { class: 'note', text: 'Everybody below ' + l.name + ' gets the ticked SKUs in the pop-up, ' + (d.window || '1:00 PM to 2:00 PM') + ' on working days. Tick as many as needed (up to ' + SKU_PER_LEADER_MAX + ').' }));
      var have = l.skuIds || [], checks = [];
      var count = h('span', { class: 'skcount', 'aria-live': 'polite' });
      function recount() { var n = checks.filter(function (c) { return c.checked; }).length; count.textContent = plural(n, 'SKU', 'SKUs') + ' ticked'; }
      var ul = h('ul', { class: 'skpick' });
      d.skus.forEach(function (s) {
        var cb = h('input', { type: 'checkbox', value: s.id, checked: have.indexOf(s.id) >= 0 });
        cb.addEventListener('change', recount);
        checks.push(cb);
        ul.appendChild(h('li', null, [h('label', { class: 'skck' }, [cb, h('span', { text: s.name })])]));
      });
      var clearAll = h('button', { type: 'button', class: 'lnk', text: 'Clear all' });
      clearAll.addEventListener('click', function () { checks.forEach(function (c) { c.checked = false; }); recount(); });
      var tools = [count];
      if (d.skus.length <= SKU_PER_LEADER_MAX) {
        var tickAll = h('button', { type: 'button', class: 'lnk', text: 'Tick all' });
        tickAll.addEventListener('click', function () { checks.forEach(function (c) { c.checked = true; }); recount(); });
        tools.push(tickAll);
      }
      tools.push(clearAll);
      var err = errBox();
      var save = h('button', { type: 'button', class: 'btn' }, [h('span', { text: 'Save SKUs' })]);
      var cancel = h('button', { type: 'button', class: 'btn alt', text: 'Cancel' });
      cancel.addEventListener('click', function () { try { ctx.el.dlg.close(); } catch (e) { /* closed */ } });
      save.addEventListener('click', function () {
        var ids = checks.filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
        if (ids.length > SKU_PER_LEADER_MAX) { fail(err, 'One team leader can have up to ' + SKU_PER_LEADER_MAX + ' SKUs.'); return; }
        if (ids.length === have.length && ids.every(function (id) { return have.indexOf(id) >= 0; })) { try { ctx.el.dlg.close(); } catch (e) { /* closed */ } ctx.toast('Nothing was changed.'); return; }
        change(save, err, { action: 'adminSkuAssign', leader: l.username, skuIds: ids }, { title: 'SKUs of ' + l.name, sub: l.username, verb: 'save these SKUs', go: 'Save SKUs' }, function (r) {
          l.skuIds = Array.isArray(r.skuIds) ? r.skuIds : ids;
          try { ctx.el.dlg.close(); } catch (e) { /* closed */ }
          ctx.toast(l.skuIds.length ? 'SKUs saved for ' + l.name + '.' : 'All SKUs were taken away from ' + l.name + '.');
          paintManage();
        });
      });
      body.appendChild(h('div', { class: 'skticks' }, tools));
      body.appendChild(ul);
      body.appendChild(err);
      body.appendChild(h('div', { class: 'arow' }, [cancel, save]));
      recount();
      ctx.openDlg('SKUs of ' + l.name, ctx.initials(l.name), sub, body);
    }

    /* ---------- the way in from the page ---------- */
    function show(notice) {
      K.active = true; K.notice = notice || ''; K.data = null; K.busy = false; K.file = false; K.mode = 'report';
      resetManage();
      clear(host); ui = null; say('');
      build();
      ctx.head(VIEW.title, subFor(K.scope), VIEW.title);
      load(false);
    }
    function refresh() { if (!K.active || !ui) return; if (K.mode === 'manage') loadManage(!!M.data); else load(!!K.data); }
    function leave() { K.active = false; K.req++; K.data = null; K.busy = false; K.file = false; K.mode = 'report'; resetManage(); ui = null; clear(host); }
    function reset() { leave(); K = fresh(); try { if (ctx.el.dlg.open) ctx.el.dlg.close(); } catch (e) { /* not open */ } }
    return { view: VIEW, show: show, refresh: refresh, leave: leave, reset: reset };
  };
})();
