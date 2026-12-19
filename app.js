// Tripwire: live Hyperliquid reads (public info API) + client-side guards.
const API = 'https://api.hyperliquid.xyz/info';
const WATCH = ['BTC', 'ETH', 'SOL', 'HYPE'];
const DEPTH_BAND = 0.005;      // ±0.5% of mid
const SLIP_NOTIONAL = 100000;  // $100k

const $ = (s) => document.querySelector(s);
const fmtUsd = (v) => '$' + Number(v).toLocaleString('en-US', {maximumFractionDigits: 0});
const fmtPx = (v) => { const n = Number(v); return n >= 1000 ? n.toLocaleString('en-US', {maximumFractionDigits: 0}) : n.toLocaleString('en-US', {maximumFractionDigits: n < 1 ? 5 : 3}); };
const cell = (tr, text, cls) => { const td = tr.insertCell(); td.textContent = text; if (cls) td.className = cls; return td; };

async function info(body) {
  const r = await fetch(API, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (!r.ok) throw new Error('Hyperliquid API ' + r.status);
  return r.json();
}

// ---------- markets ----------
let ctxByCoin = {};
async function loadMeta() {
  const [meta, ctxs] = await info({type: 'metaAndAssetCtxs'});
  ctxByCoin = {};
  meta.universe.forEach((a, i) => { ctxByCoin[a.name] = ctxs[i]; });
  const sel = $('#g-coin');
  if (!sel.options.length) {
    Object.keys(ctxByCoin).sort().forEach((c) => sel.add(new Option(c, c)));
    sel.value = 'BTC';
  }
}

function bookStats(book) {
  const [bids, asks] = book.levels;
  if (!bids.length || !asks.length) return null;
  const mid = (Number(bids[0].px) + Number(asks[0].px)) / 2;
  const depth = (side, inBand) => side.reduce((t, l) => (inBand(Number(l.px)) ? t + Number(l.px) * Number(l.sz) : t), 0);
  const d = depth(bids, (p) => p >= mid * (1 - DEPTH_BAND)) + depth(asks, (p) => p <= mid * (1 + DEPTH_BAND));
  // walk asks for a market buy of SLIP_NOTIONAL
  let left = SLIP_NOTIONAL, qty = 0;
  for (const l of asks) {
    const px = Number(l.px), notional = px * Number(l.sz);
    const take = Math.min(left, notional);
    qty += take / px; left -= take;
    if (left <= 0) break;
  }
  const slipBps = left > 0 ? null : ((SLIP_NOTIONAL / qty) / mid - 1) * 1e4;
  return {mid, depth: d, slipBps};
}

async function loadMarkets() {
  try {
    await loadMeta();
    const books = await Promise.all(WATCH.map((c) => info({type: 'l2Book', coin: c}).catch(() => null)));
    const tb = $('#mkt-table tbody');
    tb.replaceChildren();
    WATCH.forEach((c, i) => {
      const ctx = ctxByCoin[c]; if (!ctx) return;
      const s = books[i] ? bookStats(books[i]) : null;
      const tr = tb.insertRow();
      cell(tr, c);
      cell(tr, fmtPx(ctx.markPx), 'num');
      cell(tr, fmtPx(ctx.oraclePx), 'num');
      cell(tr, (Number(ctx.funding) * 100).toFixed(4) + '%', 'num');
      cell(tr, s ? fmtUsd(s.depth) : '—', 'num');
      cell(tr, s && s.slipBps != null ? s.slipBps.toFixed(1) + ' bps' : 'Thin book', s && s.slipBps > 10 ? 'num warn' : 'num');
    });
    $('#mkt-time').textContent = 'Updated ' + new Date().toLocaleTimeString() + ' · refreshes every 15 seconds';
  } catch (e) {
    $('#mkt-time').textContent = 'Could not reach Hyperliquid right now. Retrying.';
  }
}

// ---------- guards (saved in this browser) ----------
const KEY = 'tripwire.guards.v1';
let guards = JSON.parse(localStorage.getItem(KEY) || '[]');
const saveGuards = () => localStorage.setItem(KEY, JSON.stringify(guards));
function renderGuards() {
  const ul = $('#guard-list');
  ul.replaceChildren();
  if (!guards.length) { const li = document.createElement('li'); li.className = 'muted'; li.textContent = 'No guards yet. Add one above.'; ul.append(li); return; }
  guards.forEach((g, i) => {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = `${g.coin}: ${g.action} when under ${g.pct}% from liquidation`;
    const b = document.createElement('button'); b.textContent = 'Remove';
    b.addEventListener('click', () => { guards.splice(i, 1); saveGuards(); renderGuards(); refreshPositions(); });
    li.append(span, b); ul.append(li);
  });
}
$('#guard-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const coin = $('#g-coin').value, pct = Number($('#g-pct').value), action = $('#g-action').value;
  if (!coin || !(pct > 0)) return;
  guards = guards.filter((g) => g.coin !== coin).concat({coin, pct, action});
  saveGuards(); renderGuards(); refreshPositions();
});

// ---------- positions ----------
let watched = localStorage.getItem('tripwire.addr') || '';
const notified = new Set();
function notify(msg) {
  if ('Notification' in window && Notification.permission === 'granted') new Notification('Tripwire', {body: msg});
}
async function refreshPositions() {
  if (!/^0x[0-9a-fA-F]{40}$/.test(watched)) return;
  try {
    const st = await info({type: 'clearinghouseState', user: watched});
    const rows = (st.assetPositions || []).map((p) => p.position).filter((p) => Number(p.szi) !== 0);
    $('#kpis').hidden = false; $('#pos-table').hidden = false;
    $('#k-value').textContent = fmtUsd(st.marginSummary?.accountValue || 0);
    $('#k-count').textContent = String(rows.length);
    const tb = $('#pos-table tbody'); tb.replaceChildren();
    let closest = null;
    rows.forEach((p) => {
      const mark = Number(ctxByCoin[p.coin]?.markPx || 0);
      const liq = p.liquidationPx == null ? null : Number(p.liquidationPx);
      const dist = liq && mark ? Math.abs(mark - liq) / mark * 100 : null;
      if (dist != null && (closest == null || dist < closest.dist)) closest = {coin: p.coin, dist};
      const g = guards.find((x) => x.coin === p.coin);
      const tripped = g && dist != null && dist < g.pct;
      const tr = tb.insertRow();
      cell(tr, p.coin);
      cell(tr, Number(p.szi) > 0 ? 'Long' : 'Short');
      cell(tr, fmtUsd(Math.abs(Number(p.positionValue))), 'num');
      cell(tr, fmtPx(p.entryPx), 'num');
      cell(tr, mark ? fmtPx(mark) : '—', 'num');
      cell(tr, liq ? fmtPx(liq) : 'None', 'num');
      cell(tr, dist != null ? dist.toFixed(1) + '%' : '—', dist != null && dist < 10 ? 'num warn' : 'num');
      cell(tr, g ? (tripped ? `Tripped: ${g.action}` : `Armed (${g.pct}%)`) : 'No guard', tripped ? 'bad' : g ? 'ok' : 'muted');
      const key = p.coin + ':' + (g ? g.pct : '');
      if (tripped && !notified.has(key)) { notified.add(key); notify(`${p.coin} is ${dist.toFixed(1)}% from liquidation. Guard says: ${g.action}.`); }
      if (!tripped) notified.delete(key);
    });
    if (!rows.length) { const tr = tb.insertRow(); cell(tr, 'No open perp positions on this address.', 'muted').colSpan = 8; }
    $('#k-closest').textContent = closest ? `${closest.coin} · ${closest.dist.toFixed(1)}%` : '—';
    $('#addr-msg').textContent = 'Watching ' + watched.slice(0, 6) + '…' + watched.slice(-4) + ' · refreshes every 15 seconds';
  } catch (e) {
    $('#addr-msg').textContent = 'Could not load that address from Hyperliquid right now.';
  }
}
$('#addr-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const a = $('#addr').value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) { $('#addr-msg').textContent = 'That doesn’t look like a 0x address with 40 hex characters.'; return; }
  watched = a; localStorage.setItem('tripwire.addr', a);
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  refreshPositions();
});

// ---------- start ----------
$('#addr').value = watched;
renderGuards();
loadMarkets().then(refreshPositions);
setInterval(() => loadMarkets().then(refreshPositions), 15000);
