// Tripwire: live Hyperliquid reads (public info API) + guards kept in this browser.
const API = 'https://api.hyperliquid.xyz/info';
const DEPTH_BAND = 0.005;      // ±0.5% of mid
const SLIP_NOTIONAL = 100000;  // $100k market buy
const REFRESH_MS = 10000;
const GAUGE_MAX = 40;          // % distance shown across the gauge

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const svgEl = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
const compact = (v) => { const n = Math.abs(Number(v)); const s = n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : n.toFixed(0); return '$' + s; };
const usd = (v) => '$' + Number(v).toLocaleString('en-US', {maximumFractionDigits: 0});
const px = (v) => { const n = Number(v); if (!isFinite(n)) return '—'; return n >= 1000 ? n.toLocaleString('en-US', {maximumFractionDigits: 1}) : n >= 1 ? n.toLocaleString('en-US', {maximumFractionDigits: 3}) : n.toPrecision(4); };
const pct = (v, d = 2) => (v >= 0 ? '+' : '') + v.toFixed(d) + '%';
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};

async function info(body) {
  const r = await fetch(API, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (!r.ok) throw new Error('Hyperliquid API ' + r.status);
  return r.json();
}

function toast(title, body, ok) {
  const t = el('div', 'toast' + (ok ? ' ok' : ''));
  t.append(el('b', null, title), document.createTextNode(body));
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 7000);
}

function setLive(state, text) {
  const p = $('#live-pill');
  p.classList.toggle('on', state === 'on');
  p.classList.toggle('off', state === 'off');
  $('#live-text').textContent = text;
}

// ---------- market data ----------
let ctx = {};          // coin -> asset context
let coins = [];        // active perp names
const lastPx = {};

async function loadMeta() {
  const [meta, ctxs] = await info({type: 'metaAndAssetCtxs'});
  ctx = {}; coins = [];
  meta.universe.forEach((a, i) => { if (!a.isDelisted) { ctx[a.name] = ctxs[i]; coins.push(a.name); } });
  coins.sort();
  fillSelect($('#g-coin'), coins, 'BTC');
  fillSelect($('#w-coin'), coins.filter((c) => !watch.includes(c)), null);
  renderHero(); renderTicker();
}

function fillSelect(sel, list, pick) {
  const keep = sel.value;
  sel.replaceChildren(...list.map((c) => new Option(c, c)));
  sel.value = list.includes(keep) ? keep : (pick && list.includes(pick) ? pick : list[0] || '');
}

function change24(c) { const x = ctx[c]; const p = Number(x.markPx), o = Number(x.prevDayPx); return o ? (p / o - 1) * 100 : 0; }

function renderHero() {
  let oi = 0, vol = 0;
  coins.forEach((c) => { const x = ctx[c]; oi += Number(x.openInterest) * Number(x.markPx); vol += Number(x.dayNtlVlm); });
  $('#hs-markets').textContent = String(coins.length);
  $('#hs-oi').textContent = compact(oi);
  $('#hs-vol').textContent = compact(vol);
}

let tickerBuilt = false;
function renderTicker() {
  const top = coins.slice().sort((a, b) => Number(ctx[b].dayNtlVlm) - Number(ctx[a].dayNtlVlm)).slice(0, 18);
  const make = () => top.map((c) => {
    const s = el('span', 'tk'); const ch = change24(c);
    s.append(el('b', null, c), document.createTextNode(px(ctx[c].markPx) + ' '), el('span', ch >= 0 ? 'up' : 'down', pct(ch)));
    return s;
  });
  const track = $('#ticker');
  track.replaceChildren(...make(), ...make());
  if (!tickerBuilt) { track.classList.add('go'); tickerBuilt = true; }
}

function bookStats(book) {
  const [bids, asks] = book.levels;
  if (!bids.length || !asks.length) return null;
  const mid = (Number(bids[0].px) + Number(asks[0].px)) / 2;
  const lo = mid * (1 - DEPTH_BAND), hi = mid * (1 + DEPTH_BAND);
  const cum = (side, inBand) => { let t = 0; const pts = []; for (const l of side) { const p = Number(l.px); if (!inBand(p)) break; t += p * Number(l.sz); pts.push([p, t]); } return pts; };
  const bidPts = cum(bids, (p) => p >= lo), askPts = cum(asks, (p) => p <= hi);
  const depth = (bidPts.at(-1)?.[1] || 0) + (askPts.at(-1)?.[1] || 0);
  let left = SLIP_NOTIONAL, qty = 0;
  for (const l of asks) { const p = Number(l.px), n = p * Number(l.sz), take = Math.min(left, n); qty += take / p; left -= take; if (left <= 0) break; }
  const slipBps = left > 0 ? null : ((SLIP_NOTIONAL / qty) / mid - 1) * 1e4;
  return {mid, lo, hi, bidPts, askPts, depth, slipBps};
}

function depthChart(s) {
  const W = 300, H = 70;
  const svg = svgEl('svg', {viewBox: `0 0 ${W} ${H}`, class: 'depth', role: 'img', 'aria-label': 'Order book depth within 0.5% of mid'});
  if (!s) return svg;
  const max = Math.max(s.bidPts.at(-1)?.[1] || 0, s.askPts.at(-1)?.[1] || 0) || 1;
  const x = (p) => ((p - s.lo) / (s.hi - s.lo)) * W, y = (v) => H - (v / max) * (H - 6);
  const area = (pts, edge) => {
    if (!pts.length) return '';
    let d = `M${x(pts[0][0]).toFixed(1)},${H}`;
    pts.forEach(([p, v], i) => { const yy = y(v).toFixed(1); d += ` L${x(p).toFixed(1)},${i ? y(pts[i - 1][1]).toFixed(1) : H} L${x(p).toFixed(1)},${yy}`; });
    d += ` L${edge},${y(pts.at(-1)[1]).toFixed(1)} L${edge},${H} Z`;
    return d;
  };
  const defs = svgEl('defs', {});
  [['gb', '#5EE0B0'], ['ga', '#FF6B7A']].forEach(([id, c]) => {
    const g = svgEl('linearGradient', {id: id + s.mid.toFixed(6).replace('.', ''), x1: 0, y1: 0, x2: 0, y2: 1});
    g.append(svgEl('stop', {offset: '0', 'stop-color': c, 'stop-opacity': '.55'}), svgEl('stop', {offset: '1', 'stop-color': c, 'stop-opacity': '.02'}));
    defs.append(g);
  });
  const suf = s.mid.toFixed(6).replace('.', '');
  svg.append(defs,
    svgEl('path', {d: area(s.bidPts, 0), fill: `url(#gb${suf})`, stroke: '#5EE0B0', 'stroke-width': 1.4}),
    svgEl('path', {d: area(s.askPts, W), fill: `url(#ga${suf})`, stroke: '#FF6B7A', 'stroke-width': 1.4}),
    svgEl('line', {x1: W / 2, x2: W / 2, y1: 0, y2: H, stroke: 'rgba(255,255,255,.25)', 'stroke-dasharray': '3 3'}));
  return svg;
}

let watch = store.get('tripwire.watch', ['BTC', 'ETH', 'SOL', 'HYPE']);
let firstMarkets = true;
async function loadMarkets() {
  const grid = $('#mkt-grid');
  if (firstMarkets) grid.replaceChildren(...watch.map(() => el('div', 'skel')));
  try {
    await loadMeta();
    const list = watch.filter((c) => ctx[c]);
    const books = await Promise.all(list.map((c) => info({type: 'l2Book', coin: c}).catch(() => null)));
    grid.replaceChildren(...list.map((c, i) => marketCard(c, books[i] ? bookStats(books[i]) : null)));
    firstMarkets = false;
    setLive('on', 'Live · ' + new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit'}));
  } catch (e) {
    setLive('off', 'Reconnecting to HyperCore');
    if (firstMarkets) grid.replaceChildren(el('div', 'empty', 'Could not reach Hyperliquid. Retrying in a few seconds.'));
  }
}

function marketCard(c, s) {
  const x = ctx[c], card = el('article', 'mkt');
  const top = el('div', 'mkt-top');
  const rm = el('button', 'mkt-x', '×'); rm.title = 'Remove ' + c; rm.setAttribute('aria-label', 'Remove ' + c);
  rm.addEventListener('click', () => { watch = watch.filter((w) => w !== c); store.set('tripwire.watch', watch); loadMarkets(); });
  top.append(el('span', 'mkt-coin', c), rm);
  const p = Number(x.markPx), price = el('div', 'mkt-px', px(p));
  if (lastPx[c] != null && p !== lastPx[c]) { price.classList.add(p > lastPx[c] ? 'flash-up' : 'flash-down'); setTimeout(() => price.classList.remove('flash-up', 'flash-down'), 900); }
  lastPx[c] = p;
  const ch = change24(c);
  const rows = el('div', 'mkt-rows');
  const row = (k, v, cls) => rows.append(el('span', null, k), el('b', cls, v));
  row('Oracle', px(x.oraclePx));
  row('Funding 1h', (Number(x.funding) * 100).toFixed(4) + '%');
  row('Open interest', compact(Number(x.openInterest) * p));
  row('Depth ±0.5%', s ? compact(s.depth) : '—');
  row('Slip on $100k', s && s.slipBps != null ? s.slipBps.toFixed(1) + ' bps' : 'Thin book', s && s.slipBps > 10 ? 'warn' : null);
  const bar = el('div', 'slip'), fill = el('i'); fill.style.width = (s && s.slipBps != null ? Math.min(100, s.slipBps * 4) : 100) + '%'; bar.append(fill);
  card.append(top, price, el('div', 'mkt-chg ' + (ch >= 0 ? 'up' : 'down'), pct(ch) + ' 24h'), depthChart(s), rows, bar);
  return card;
}

$('#watch-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const c = $('#w-coin').value;
  if (c && !watch.includes(c)) { watch.push(c); store.set('tripwire.watch', watch); firstMarkets = true; loadMarkets(); }
});

// ---------- guards ----------
let guards = store.get('tripwire.guards.v1', []);
$('#g-pct').addEventListener('input', () => { $('#g-pct-out').textContent = $('#g-pct').value + '%'; });
function renderGuards() {
  const box = $('#guard-list');
  if (!guards.length) { box.replaceChildren(el('p', 'muted small', 'No guards armed yet.')); return; }
  box.replaceChildren(...guards.map((g) => {
    const chip = el('span', 'chip');
    const label = el('span'); label.append(el('b', null, g.coin), document.createTextNode(` · ${g.action} under ${g.pct}%`));
    const b = el('button', null, '×'); b.setAttribute('aria-label', 'Remove guard on ' + g.coin);
    b.addEventListener('click', () => { guards = guards.filter((x) => x.coin !== g.coin); store.set('tripwire.guards.v1', guards); renderGuards(); refreshPositions(); });
    chip.append(label, b); return chip;
  }));
}
$('#guard-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const coin = $('#g-coin').value, p = Number($('#g-pct').value);
  const action = (document.querySelector('input[name="g-action"]:checked') || {}).value || 'Reduce 50%';
  if (!coin || !(p > 0)) return;
  guards = guards.filter((g) => g.coin !== coin).concat({coin, pct: p, action});
  store.set('tripwire.guards.v1', guards); renderGuards(); refreshPositions();
  toast('Guard armed', `${coin}: ${action} if it gets within ${p}% of liquidation.`, true);
});

// ---------- positions ----------
let watched = store.get('tripwire.addr', '');
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const notified = new Set();
function notifyOS(msg) { if ('Notification' in window && Notification.permission === 'granted') new Notification('Tripwire', {body: msg}); }

function gauge(dist, guardPct) {
  const wrap = el('div');
  const g = el('div', 'gauge');
  if (guardPct != null) { const m = el('span', 'mark'); m.style.left = Math.min(100, guardPct / GAUGE_MAX * 100) + '%'; g.append(m); }
  const n = el('span', 'needle'); n.style.left = (dist == null ? 100 : Math.min(100, dist / GAUGE_MAX * 100)) + '%'; g.append(n);
  const l = el('div', 'gauge-l'); l.append(el('span', null, 'Liquidation'), el('span', null, dist == null ? 'No liq price' : dist.toFixed(1) + '% away'), el('span', null, GAUGE_MAX + '%+'));
  wrap.append(g, l); return wrap;
}

async function refreshPositions() {
  if (!ADDR.test(watched)) return;
  try {
    const st = await info({type: 'clearinghouseState', user: watched});
    const rows = (st.assetPositions || []).map((p) => p.position).filter((p) => Number(p.szi) !== 0);
    $('#kpis').hidden = false;
    $('#k-value').textContent = usd(st.marginSummary?.accountValue || 0);
    $('#k-count').textContent = String(rows.length);
    let closest = null;
    const cards = rows.map((p) => {
      const mark = Number(ctx[p.coin]?.markPx || 0);
      const liq = p.liquidationPx == null ? null : Number(p.liquidationPx);
      const dist = liq && mark ? Math.abs(mark - liq) / mark * 100 : null;
      if (dist != null && (!closest || dist < closest.dist)) closest = {coin: p.coin, dist};
      const g = guards.find((x) => x.coin === p.coin);
      const tripped = !!(g && dist != null && dist < g.pct);
      const card = el('article', 'pos' + (tripped ? ' tripped' : ''));
      const top = el('div', 'pos-top'), name = el('span', 'pos-coin', p.coin);
      const long = Number(p.szi) > 0; name.append(el('span', 'side ' + (long ? 'long' : 'short'), long ? 'LONG' : 'SHORT'));
      top.append(name, el('span', 'pill ' + (tripped ? 'trip' : g ? 'armed' : ''), tripped ? 'Tripped' : g ? 'Armed ' + g.pct + '%' : 'No guard'));
      const r = el('div', 'pos-rows');
      const row = (k, v, cls) => r.append(el('span', null, k), el('b', cls, v));
      const pnl = Number(p.unrealizedPnl);
      row('Size', usd(Math.abs(Number(p.positionValue)))); row('Entry', px(p.entryPx));
      row('Mark', mark ? px(mark) : '—'); row('Liq price', liq ? px(liq) : 'None');
      row('Unrealized PnL', (pnl >= 0 ? '+' : '−') + usd(Math.abs(pnl)), pnl >= 0 ? 'up' : 'down');
      row('Leverage', p.leverage?.value ? p.leverage.value + 'x' : '—');
      card.append(top, r, gauge(dist, g ? g.pct : null));
      const key = p.coin + ':' + (g ? g.pct : '');
      if (tripped && !notified.has(key)) {
        notified.add(key);
        const msg = `${p.coin} is ${dist.toFixed(1)}% from liquidation. Guard says: ${g.action}.`;
        toast('Guard tripped', msg); notifyOS(msg);
      }
      if (!tripped) notified.delete(key);
      return card;
    });
    $('#pos-grid').replaceChildren(...(cards.length ? cards : [el('div', 'empty', 'No open perp positions on this address.')]));
    $('#k-closest').textContent = closest ? `${closest.coin} · ${closest.dist.toFixed(1)}%` : '—';
    $('#addr-msg').textContent = 'Watching ' + watched.slice(0, 6) + '…' + watched.slice(-4) + ' · updates every 10 seconds';
  } catch (e) {
    $('#addr-msg').textContent = 'Could not load that address from Hyperliquid right now.';
  }
}

$('#addr-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const a = $('#addr').value.trim();
  if (!ADDR.test(a)) { $('#addr-msg').textContent = 'That doesn’t look like a 0x address with 40 hex characters.'; return; }
  watched = a; store.set('tripwire.addr', a);
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  refreshPositions();
});

// ---------- start ----------
$('#addr').value = watched;
renderGuards();
if (!ADDR.test(watched)) $('#pos-grid').replaceChildren(el('div', 'empty', 'Paste an address above to see its positions and how close each one is to liquidation.'));
const tick = () => loadMarkets().then(refreshPositions);
tick();
setInterval(() => { if (!document.hidden) tick(); }, REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
