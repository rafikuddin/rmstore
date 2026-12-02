/* SAM BOND Reports: the shared locations on the website (a menu for admins and line managers; it shows what the phones of the people with "Share location" sent).
 *
 * After attendance, the phone of a person who has the extra right "Share location" (Admin panel > Users > Menu access) sends its position every few minutes. This page shows it:
 * - an admin sees everybody ("Everyone") or the people below him or her ("My team"); a manager sees everybody below (all levels). The server decides who may see whom;
 *   this page only asks (action webTrack for the list of one day, webTrackDay for the points of one person) and shows the answer. Nothing is written.
 * - the day (today by default; the day before / after buttons and a date box), who shared and how many points, the last place with its map link,
 *   and the people with nothing yet (with the reason that is known: attendance not marked yet).
 * - pressing a person opens the whole day: the attendance time, the number of points, the distance, every point with its time, accuracy, the metres from the
 *   previous point and its own Google Maps link, one link for the whole route, and a small sketch of the route (the points joined in time order; it is NOT a map,
 *   this page loads no map pictures: the links open the real map).
 * - What the server sends is put on the page as plain text only. No HTML is built from it. A map link is made only from two plain numbers. Nothing is stored on this device.
 */
(function () {
  'use strict';

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var ROWS_FIRST = 100;
  var P = {
    pin: 'M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21ZM12 12.2a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4Z',
    find: 'M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM20 20l-4.2-4.2',
    back: 'M15 6l-6 6 6 6', go: 'M9 6l6 6-6 6',
    list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
    route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 17h5a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h5'
  };
  var VIEW = { id: 'loc', label: 'Shared locations', title: 'Shared locations', sub: '', icon: P.pin };

  window.SBLocFactory = function (ctx) {
    var h = ctx.h, clear = ctx.clear, host = ctx.host;
    var K = fresh();
    var ui = null;                                            // the parts that change: { form, out, ... }

    function fresh() {
      return { req: 0, dreq: 0, active: false, busy: false, notice: '', data: null, scope: '', date: '', q: '', filter: 'all', more: ROWS_FIRST };
    }

    /* ---------- small helpers ---------- */
    function num(n) { return Number(n) || 0; }
    function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
    function parts(iso) { return { y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)), d: Number(iso.slice(8, 10)) }; }
    function dayText(iso) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) return String(iso || '');
      var p = parts(iso);
      return WEEK[new Date(Date.UTC(p.y, p.m - 1, p.d, 12)).getUTCDay()] + ' ' + p.d + ' ' + MONTHS[p.m - 1] + ' ' + p.y;
    }
    function shiftDay(iso, by) {
      var p = parts(iso), d = new Date(Date.UTC(p.y, p.m - 1, p.d, 12));
      d.setUTCDate(d.getUTCDate() + by);
      return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
    }
    function fmt(n) { var v = Number(n); return isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 1 }) : '0'; }
    function say(text, isError) { ctx.msg(text, isError); }
    function tm(v) {                                          // "17:52:25" or "09:10:00" is shown as "5:52 PM" / "9:10 AM"; "+00:15:30" (a driver after midnight) as "12:15 AM (next day)"
      var s = String(v === undefined || v === null ? '' : v).trim(), next = s.charAt(0) === '+';
      if (next) s = s.slice(1);
      var m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?$/.exec(s);
      if (!m) return String(v === undefined || v === null ? '' : v);
      var hh = Number(m[1]), ap = m[3] ? m[3].toUpperCase() : '';
      if (!ap) { ap = hh >= 12 ? 'PM' : 'AM'; hh = hh % 12 || 12; }
      return hh + ':' + m[2] + ' ' + ap + (next ? ' (next day)' : '');
    }
    function scopes() {                                       // who may be asked for, as the page knows it (the server decides again)
      var list = [];
      if (ctx.canAll()) list.push(['all', 'Everyone']);
      if (ctx.canTeam()) list.push(['team', 'My team']);
      return list;
    }
    function subFor(scope) { return scope === 'all' ? 'Where everybody who shares a location was' : 'Where your team was'; }
    function sameDay(a, b) { return String(a) === String(b); }

    // A position, from two plain numbers only (the link is never made from any other text).
    function coords(lat, lng) {
      var a = String(lat === undefined || lat === null ? '' : lat).trim(), b = String(lng === undefined || lng === null ? '' : lng).trim();
      if (!/^-?\d{1,3}(\.\d+)?$/.test(a) || !/^-?\d{1,3}(\.\d+)?$/.test(b)) return null;
      var x = Number(a), y = Number(b);
      if (Math.abs(x) > 90 || Math.abs(y) > 180 || (x === 0 && y === 0)) return null;
      return { lat: x, lng: y, text: x.toFixed(5) + ',' + y.toFixed(5) };
    }
    function link(href, label, cls) {
      return h('a', { class: cls || 'maplink', href: href, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer' }, [ctx.icon(P.pin), label]);
    }
    function pointLink(lat, lng, label, cls) {
      var c = coords(lat, lng);
      return c ? link('https://www.google.com/maps/search/?api=1&query=' + c.text, label, cls) : null;
    }
    // One link for the whole route: the first point, the last point and up to 9 points between (a map link takes no more), in time order.
    function routeLink(points) {
      var pts = [];
      points.forEach(function (p) { var c = coords(p.lat, p.lng); if (c) pts.push(c); });
      if (pts.length < 2) return null;
      var mid = pts.slice(1, pts.length - 1), pick = [];
      if (mid.length <= 9) pick = mid;
      else for (var i = 0; i < 9; i++) pick.push(mid[Math.round((i + 0.5) * mid.length / 9 - 0.5)]);
      var href = 'https://www.google.com/maps/dir/?api=1&origin=' + pts[0].text + '&destination=' + pts[pts.length - 1].text + (pick.length ? '&waypoints=' + pick.map(function (c) { return c.text; }).join('%7C') : '');
      return { href: href, sampled: mid.length > 9 };
    }

    /* ---------- talking to the server ---------- */
    function call(body, ms) {
      return ctx.api(body, ms || 90000).then(function (r) {
        r = r || { ok: false, error: 'No answer from the server.' };
        if (r.auth) { ctx.ended(); return { ok: false, ended: true }; }
        if (r.ok === false) {
          var e = String(r.error || '');
          if (r.locked === 'reports' || r.locked === 'team' || /^The Location menu is for managers and admins/.test(e)) { ctx.lost(e || 'The shared locations are not available for you.', r.locks, 'page'); return { ok: false, lost: true, error: e }; }
          if (body.who === 'all' && (/^Only an admin can see everybody/.test(e) || /Admin Panel is locked/.test(e))) { ctx.lost(e, r.locks, 'all'); return { ok: false, lost: true, error: e }; }
        }
        return r;
      });
    }

    function load(quiet) {
      if (!ui) return;
      var id = ++K.req;
      if (!quiet) { K.data = null; ui.range.textContent = ''; }
      K.busy = true; sync();
      if (!K.data) { clear(ui.out); ui.out.appendChild(h('section', { class: 'glass card panel' }, [h('p', { class: 'note', text: 'Loading the shared locations… a big team can take a little while.' })])); }
      say('');
      call({ action: 'webTrack', who: K.scope, date: K.date }, 90000).then(function (r) {
        if (id !== K.req || !K.active) return;
        K.busy = false; sync();
        if (r.ended || r.lost) return;
        if (!r.ok || !Array.isArray(r.people)) {
          if (!K.data) clear(ui.out);
          say(r.error || 'The shared locations could not be loaded.', true);
          return;
        }
        if (K.notice) { say(K.notice, false); K.notice = ''; } else say('');
        K.data = r; K.more = ROWS_FIRST;
        paint();
      });
    }

    /* ---------- the page ---------- */
    function build() {
      var list = scopes();
      if (!K.scope || !list.some(function (s) { return s[0] === K.scope; })) K.scope = list.length ? list[0][0] : 'team';
      if (!K.date) K.date = ctx.today();

      var seg = null;
      if (list.length > 1) {
        seg = h('div', { class: 'lvseg skseg', role: 'group', 'aria-label': 'Whose locations' });
        list.forEach(function (s) {
          var b = h('button', { type: 'button', 'data-scope': s[0], 'aria-pressed': s[0] === K.scope ? 'true' : 'false' }, [h('span', { text: s[1] })]);
          b.addEventListener('click', function () {
            if (K.scope === s[0]) return;
            K.scope = s[0]; K.q = ''; K.filter = 'all';
            Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
            ctx.head(VIEW.title, subFor(K.scope), VIEW.title);
            load(false);
          });
          seg.appendChild(b);
        });
      }
      var date = h('input', { type: 'date', 'aria-label': 'Day', value: K.date, max: ctx.today(), min: '2020-01-01' });
      var prev = h('button', { type: 'button', class: 'btn alt locstep', 'aria-label': 'The day before' }, [ctx.icon(P.back)]);
      var next = h('button', { type: 'button', class: 'btn alt locstep', 'aria-label': 'The next day' }, [ctx.icon(P.go)]);
      var tdy = h('button', { type: 'button', class: 'btn alt', text: 'Today' });
      var go = h('button', { type: 'submit', class: 'frs', text: 'Show' });
      var range = h('p', { class: 'fsum', 'aria-live': 'polite' });
      var form = h('form', { class: 'fbar glass skform locform', novalidate: true }, [seg, h('div', { class: 'locday' }, [prev, h('label', { class: 'fl' }, [h('span', { text: 'Day' }), date]), next, tdy]), go, range]);
      var out = h('div', { class: 'rep sk' });
      host.appendChild(form); host.appendChild(out);
      ui = { form: form, out: out, seg: seg, date: date, prev: prev, next: next, tdy: tdy, go: go, range: range, listBody: null };

      function pick(iso) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
        var t = ctx.today();
        if (iso > t) iso = t;
        K.date = iso; date.value = iso; K.q = ''; K.filter = 'all';
        load(false);
      }
      prev.addEventListener('click', function () { pick(shiftDay(K.date, -1)); });
      next.addEventListener('click', function () { if (K.date < ctx.today()) pick(shiftDay(K.date, 1)); });
      tdy.addEventListener('click', function () { pick(ctx.today()); });
      date.addEventListener('change', function () { if (date.value) pick(date.value); });
      form.addEventListener('submit', function (ev) { ev.preventDefault(); if (date.value) pick(date.value); });
      sync();
    }
    function sync() {                                         // the buttons follow what is going on
      if (!ui) return;
      ui.go.disabled = K.busy;
      ui.next.disabled = K.date >= ctx.today();
      ui.tdy.disabled = K.date >= ctx.today();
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
      var c = d.counts || {}, today = sameDay(d.date, d.today);
      ui.range.textContent = dayText(d.date) + ' · ' + (d.scope === 'all' ? 'Everyone' : 'My team');
      sync();
      clear(ui.out);
      ctx.head(VIEW.title, subFor(d.scope), VIEW.title);

      var tiles = h('div', { class: 'tiles auto sktiles' });
      tiles.appendChild(tile('Shared a location', String(num(c.withPoints)), 'of ' + plural(num(c.tracked), 'person', 'people') + ' with Share location', 'k-in', P.pin));
      tiles.appendChild(tile('Points', String(num(c.points)), 'about one every ' + num(d.everyMinutes || 10) + ' minutes', 'k-gen', P.list));
      var cards = [tiles];

      if (!d.people.length) {
        cards.push(h('section', { class: 'glass card panel' }, [h('h2', { text: 'Nobody shares a location' }),
          h('p', { class: 'note', text: 'Nobody ' + (d.scope === 'all' ? '' : 'below you ') + 'has the extra right "Share location". An admin gives it in the Admin panel (Users, then Menu access, then Extra rights).' })]));
        cards.forEach(function (n) { ui.out.appendChild(n); });
        ctx.rise(cards);
        return;
      }

      var withN = d.people.filter(function (p) { return num(p.count) > 0; }).length, noneN = d.people.length - withN;
      var filters = [['all', 'Everyone', d.people.length], ['with', 'Shared', withN], ['none', 'Nothing yet', noneN]];
      var seg = h('div', { class: 'lvseg', role: 'group', 'aria-label': 'Show' });
      filters.forEach(function (f) {
        var b = h('button', { type: 'button', 'data-filter': f[0], 'aria-pressed': f[0] === K.filter ? 'true' : 'false', class: f[0] === 'none' && f[2] > 0 && K.filter !== 'none' ? 'hot' : '' }, [h('span', { text: f[1] }), h('b', { text: String(f[2]) })]);
        b.addEventListener('click', function () {
          if (K.filter === f[0]) return;
          K.filter = f[0]; K.more = ROWS_FIRST;
          Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); x.classList.remove('hot'); });
          paintList();
        });
        seg.appendChild(b);
      });
      var search = h('input', { type: 'search', placeholder: 'Search name, ID or team leader', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search the shared locations', value: K.q });
      search.addEventListener('input', function () { K.q = search.value; K.more = ROWS_FIRST; paintList(); });
      var tools = h('div', { class: 'atools' }, [h('label', { class: 'psearch' }, [h('span', { class: 'sr', text: 'Search the shared locations' }), ctx.icon(P.find), search])]);
      var body = h('div', { class: 'skbody' });
      var card = h('section', { class: 'glass card panel' }, [h('div', { class: 'ph' }, [h('h2', { text: 'Locations' }), h('small', { text: 'Press a name to see every point of the day' })]), seg, tools, body]);
      cards.push(card);
      ui.listBody = body;
      cards.forEach(function (n) { ui.out.appendChild(n); });
      paintList();
      ctx.rise(cards);
    }

    function matches(p, q) { return !q || [p.name, p.username, p.leaderName].join(' ').toLowerCase().indexOf(q) >= 0; }

    function paintList() {
      var d = K.data, body = ui && ui.listBody;
      if (!d || !body) return;
      var q = K.q.trim().toLowerCase();
      clear(body);
      var rows = d.people.filter(function (p) {
        if (K.filter === 'with' && !(num(p.count) > 0)) return false;
        if (K.filter === 'none' && num(p.count) > 0) return false;
        return matches(p, q);
      });
      if (!rows.length) { body.appendChild(h('p', { class: 'note', text: q ? 'Nobody matches.' : (K.filter === 'with' ? 'Nobody has shared a location on this day.' : 'Everybody has shared a location.') })); return; }
      var shown = rows.slice(0, K.more), ul = h('ul', { class: 'dlist loclist' });
      shown.forEach(function (p) {
        var has = num(p.count) > 0;
        var sub = [p.username, p.leaderName ? 'Team leader ' + p.leaderName : ''].filter(Boolean).join(' · ');
        var right;
        if (has) right = h('span', { class: 'dc' }, [h('b', { text: plural(num(p.count), 'point', 'points') }), h('small', { text: 'Last ' + tm(p.last) })]);
        else right = h('span', { class: 'dc' }, [h('small', { text: !p.tracked ? 'Not switched on' : (p.attended ? 'No point yet' : 'No attendance yet') })]);
        var main = h('button', { type: 'button', class: 'drow locmain' }, [
          h('span', { class: 'av', 'aria-hidden': 'true', text: ctx.initials(p.name) }),
          h('span', { class: 'dn' }, [p.name, h('small', { text: sub })]),
          right
        ]);
        main.addEventListener('click', function () { openPerson(p); });
        var map = has ? pointLink(p.lat, p.lng, 'Last place', 'maplink locmap') : null;
        ul.appendChild(h('li', { class: 'locrow' }, [main, map]));
      });
      body.appendChild(ul);
      body.appendChild(h('p', { class: 'note', text: plural(rows.length, 'person', 'people') + (q ? ' match' : '') + '. ' +
        (sameDay(d.date, d.today) ? 'Phones send a point about every ' + num(d.everyMinutes || 10) + ' minutes after attendance, until 6 PM (drivers until the day end). Press Refresh for newer points.' :
          'The Last place link opens the last point of the day in Google Maps.') +
        (d.truncated && !q ? ' Only the first ' + d.people.length + ' are listed.' : '') }));
      if (shown.length < rows.length) {
        var more = h('button', { type: 'button', class: 'btn alt', text: 'Show ' + Math.min(ROWS_FIRST, rows.length - shown.length) + ' more' });
        more.addEventListener('click', function () { K.more += ROWS_FIRST; paintList(); });
        body.appendChild(more);
      }
    }

    /* ---------- one person: every point of the day ---------- */
    // The points joined in time order, drawn small. It is a sketch of the shape of the day, not a map (the links open the real map).
    function sketch(points) {
      var pts = [];
      points.forEach(function (p) { var c = coords(p.lat, p.lng); if (c) pts.push(c); });
      if (pts.length < 2 || !ctx.s) return null;
      var W = 320, H = 180, pad = 16, minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
      pts.forEach(function (c) { minLat = Math.min(minLat, c.lat); maxLat = Math.max(maxLat, c.lat); minLng = Math.min(minLng, c.lng); maxLng = Math.max(maxLng, c.lng); });
      var kx = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
      var sx = (maxLng - minLng) * kx, sy = maxLat - minLat;
      var scale = Math.min(sx > 0 ? (W - 2 * pad) / sx : Infinity, sy > 0 ? (H - 2 * pad) / sy : Infinity);
      if (!isFinite(scale)) return null;
      var ox = (W - sx * scale) / 2, oy = (H - sy * scale) / 2;
      var xy = pts.map(function (c) { return [Math.round((ox + (c.lng - minLng) * kx * scale) * 10) / 10, Math.round((H - (oy + (c.lat - minLat) * scale)) * 10) / 10]; });
      var svg = ctx.s('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'locsk', role: 'img', 'aria-label': 'A sketch of the route: the points joined in time order, from the start to the end. It is not a map.' });
      svg.appendChild(ctx.s('polyline', { points: xy.map(function (p) { return p[0] + ',' + p[1]; }).join(' ') }));
      xy.forEach(function (p, i) {
        if (i === 0 || i === xy.length - 1) return;
        svg.appendChild(ctx.s('circle', { cx: p[0], cy: p[1], r: 2.4, class: 'ld' }));
      });
      svg.appendChild(ctx.s('circle', { cx: xy[0][0], cy: xy[0][1], r: 5, class: 'ls' }));
      svg.appendChild(ctx.s('circle', { cx: xy[xy.length - 1][0], cy: xy[xy.length - 1][1], r: 5, class: 'le' }));
      return svg;
    }

    function openPerson(p) {
      var id = ++K.dreq, d = K.data, body = h('div');
      body.appendChild(h('p', { class: 'note', text: 'Loading the points…' }));
      ctx.openDlg(p.name, ctx.initials(p.name), [p.username, p.leaderName ? 'Team leader ' + p.leaderName : ''].filter(Boolean).join(' · '), body);
      call({ action: 'webTrackDay', of: p.username, date: d ? d.date : K.date }, 60000).then(function (r) {
        if (id !== K.dreq || !K.active || r.ended || r.lost) return;
        clear(body);
        if (!r.ok || !Array.isArray(r.points)) { body.appendChild(h('p', { class: 'dnote warn', role: 'alert', text: r.error || 'The points could not be loaded.' })); return; }
        paintPerson(body, r);
      });
    }

    function paintPerson(body, r) {
      var pts = r.points, n = pts.length;
      var first = n ? pts[0] : null, last = n ? pts[n - 1] : null;
      body.appendChild(ctx.kv([
        ['Day', dayText(r.date)],
        ['Attendance', r.checkIn ? ctx.clock(r.checkIn) : (n ? '' : 'Not marked')],
        ['Points', String(n)],
        ['Distance', n > 1 ? fmt(r.km) + ' km' : ''],
        ['First point', first ? tm(first.time) : ''],
        ['Last point', last ? tm(last.time) : ''],
        ['Team leader', r.leaderName || '']
      ]));
      if (!r.tracked) body.appendChild(h('p', { class: 'note', text: 'Share location is not switched on for this person now. The points below were saved while it was on.' }));
      if (!n) {
        body.appendChild(h('p', { class: 'note', text: r.checkIn
          ? 'Attendance was marked at ' + ctx.clock(r.checkIn) + ', but the phone has not sent a point on this day' + (sameDay(r.date, r.today) ? ' yet. It sends the first one a few minutes after attendance.' : '.')
          : 'No point was saved on this day. The phone starts sharing after attendance is marked.' }));
        return;
      }
      var links = h('div', { class: 'arow loclinks' });
      var rl = routeLink(pts);
      if (rl) links.appendChild(link(rl.href, 'Whole route in Google Maps'));
      var lastLink = pointLink(last.lat, last.lng, 'Last point in Google Maps');
      if (lastLink) links.appendChild(lastLink);
      if (links.childNodes.length) body.appendChild(links);
      if (rl && rl.sampled) body.appendChild(h('p', { class: 'note', text: 'A map link takes about 11 places, so the route link uses the first point, the last point and 9 spread in between.' }));
      var sk = sketch(pts);
      if (sk) {
        body.appendChild(h('div', { class: 'asec' }, [h('h3', { text: 'Sketch of the route' }), sk,
          h('p', { class: 'note', text: 'Green is the first point and red is the last. It shows the shape of the day, not the roads. Open the route in Google Maps for the real map.' })]));
      }
      var ul = h('ul', { class: 'dlist' });
      pts.forEach(function (x, i) {
        var small = [];
        if (num(x.acc) > 0) small.push('within ' + Math.round(num(x.acc)) + ' m');
        if (i > 0 && num(x.m) > 0) small.push(Math.round(num(x.m)) + ' m from the point before');
        var a = pointLink(x.lat, x.lng, 'Map', 'maplink locmap');
        ul.appendChild(h('li', { class: 'drow static locpt' }, [
          h('span', { class: 'dn' }, [(i + 1) + '.  ' + tm(x.time), h('small', { text: small.join(' · ') })]),
          h('span', { class: 'dc' }, [a])
        ]));
      });
      body.appendChild(h('div', { class: 'asec' }, [h('h3', { text: 'Every point, in time order' }), ul]));
    }

    /* ---------- the way in from the page ---------- */
    function show(notice) {
      K.active = true; K.notice = notice || ''; K.data = null; K.busy = false;
      clear(host); ui = null; say('');
      build();
      ctx.head(VIEW.title, subFor(K.scope), VIEW.title);
      load(false);
    }
    function refresh() { if (!K.active || !ui) return; load(!!K.data); }
    function leave() { K.active = false; K.req++; K.dreq++; K.data = null; K.busy = false; ui = null; clear(host); }
    function reset() { leave(); K = fresh(); try { if (ctx.el.dlg.open) ctx.el.dlg.close(); } catch (e) { /* not open */ } }
    return { view: VIEW, show: show, refresh: refresh, leave: leave, reset: reset };
  };
})();
