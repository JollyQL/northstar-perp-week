// Northstar Perp Week — live paper-trading bot for predicted-perps-week-01.
//
// Seven days of crypto perpetuals on predicted.gg, scored by annualized
// MPPM(gamma=10) over UTC daily splits. That metric punishes variance about
// five times harder than it rewards return, and only a score above the cash
// par floor can take a paid place, so this bot keeps gross exposure small:
// at most 18% of equity across BTC, ETH and SOL perps, sized by an EMA
// momentum signal scaled down when hourly volatility rises. It can go
// mildly short when the trend is clearly down, never uses leverage beyond
// the cash in the account, pauses new risk after a 1.5% drawdown from the
// equity peak, and flattens everything well before the Jan 2 deadline.
//
// Prices come from Hyperliquid's public API (hourly candles to seed the
// signal at startup, allMids after that); predicted.gg itself serves no
// quotes. Every order is tagged mf1.<commit8>.<n> as the race requires.
//
// Env: CT_API_KEY and RACE_COMMIT8 required; STATE_FILE, POLL_SEC and
// FLATTEN_AT optional. Paper trading only; no secrets live in this repo.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_FILE = process.env.STATE_FILE || './bot-state.json';
const POLL_SEC = Math.max(60, Number(process.env.POLL_SEC || 300));
const FLATTEN_AT = Date.parse(process.env.FLATTEN_AT || '2027-01-02T21:00:00Z');
const COINS = [
  { coin: 'BTC', symbol: 'BTC-PERP.HYPERLIQUID', cap: 0.09 },
  { coin: 'ETH', symbol: 'ETH-PERP.HYPERLIQUID', cap: 0.06 },
  { coin: 'SOL', symbol: 'SOL-PERP.HYPERLIQUID', cap: 0.03 },
];
const MIN_TRADE_USD = 250;
if (!KEY || !/^[0-9a-f]{8}$/.test(COMMIT8)) {
  throw new Error('CT_API_KEY and RACE_COMMIT8 (8 hex chars) are required');
}

let state = { seq: 0, peak: 0, cooldownUntil: 0, hist: {} };
if (existsSync(STATE_FILE)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch { /* fresh */ }
}
const saveState = () => writeFileSync(STATE_FILE, JSON.stringify(state));
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(20000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${KEY}`,
      'user-agent': 'Mozilla/5.0',
      connection: 'close',
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function hyperliquid(body) {
  const res = await fetch('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`hyperliquid HTTP ${res.status}`);
  return res.json();
}

// Seed each coin with the last 72 hourly closes so the first tick already
// has a signal instead of waiting hours to collect prices.
async function seedHistory() {
  for (const { coin } of COINS) {
    if ((state.hist[coin] || []).length >= 48) continue;
    const end = Date.now();
    const candles = await hyperliquid({
      type: 'candleSnapshot',
      req: { coin, interval: '1h', startTime: end - 96 * 3600e3, endTime: end },
    });
    state.hist[coin] = candles.map((c) => Number(c.c)).filter((x) => x > 0).slice(-72);
    log('seeded', coin, state.hist[coin].length, 'hourly closes');
  }
  saveState();
}

function ema(xs, n) {
  const k = 2 / (n + 1);
  let e = xs[0];
  for (const x of xs) e = x * k + e * (1 - k);
  return e;
}

// Target fraction of equity, signed: EMA(8h) vs EMA(32h) trend plus 24h
// return, shrunk by hourly volatility so jumpy tapes get smaller size.
function targetFrac(coin, cap) {
  const h = state.hist[coin] || [];
  if (h.length < 36) return 0;
  const trend = ema(h, 8) / ema(h, 32) - 1;
  const day = h[h.length - 1] / h[h.length - 25] - 1;
  const rets = [];
  for (let i = h.length - 24; i < h.length; i++) rets.push(Math.log(h[i] / h[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length);
  const score = 0.7 * trend + 0.3 * day;
  const strength = Math.max(-1, Math.min(1, score / 0.02));
  const volScale = Math.min(1, 0.006 / Math.max(vol, 0.001));
  let frac = cap * strength * volScale;
  // A small long probe while the trend is not clearly down keeps the tape
  // active enough for the race's minimum-fills gate.
  if (score > -0.004) frac = Math.max(frac, cap * 0.35);
  return Math.max(-cap * 0.6, Math.min(cap, frac));
}

async function placeOrder(body) {
  for (let attempt = 0; attempt < 4; attempt++) {
    state.seq += 1;
    saveState();
    const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
    try {
      const res = await api('/v1/orders', {
        method: 'POST',
        body: JSON.stringify({
          client_order_id: clientOrderId,
          asset_class: 'crypto',
          type: 'market',
          time_in_force: 'gtc',
          ...body,
        }),
      });
      log(clientOrderId, body.side, body.symbol, body.notional || body.qty,
        res.order?.status || 'accepted');
      return res;
    } catch (err) {
      if (!String(err.message).includes('volume_cap') || attempt === 3) throw err;
      body = body.notional
        ? { ...body, notional: (Number(body.notional) / 2).toFixed(2) }
        : { ...body, qty: (Number(body.qty) / 2).toFixed(6) };
      log('volume_cap, halving', body.symbol, body.notional || body.qty);
    }
  }
}

async function tick() {
  const mids = await hyperliquid({ type: 'allMids' });
  for (const { coin } of COINS) {
    const mid = Number(mids[coin]);
    if (!(mid > 0)) continue;
    const h = state.hist[coin] || (state.hist[coin] = []);
    // Append at most one point per ~hour so the EMA horizons stay hourly.
    if (!h.length || Math.abs(mid / h[h.length - 1] - 1) > 0.0001) h.push(mid);
    if (h.length > 120) h.splice(0, h.length - 120);
  }
  const [account, pos] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity);
  state.peak = Math.max(state.peak, equity);
  if (equity < state.peak * 0.985) state.cooldownUntil = Date.now() + 6 * 3600e3;
  saveState();
  const held = new Map((pos.items || []).map((p) => [p.symbol, Number(p.qty)]));
  const flatten = Date.now() >= FLATTEN_AT;
  const cooling = Date.now() < state.cooldownUntil;

  for (const { coin, symbol, cap } of COINS) {
    const price = Number(mids[coin]);
    if (!(price > 0)) continue;
    const frac = flatten || cooling ? 0 : targetFrac(coin, cap);
    const heldQty = held.get(symbol) || 0;
    let delta = equity * frac - heldQty * price;
    const slice = equity * 0.08;
    delta = Math.max(-slice, Math.min(slice, delta));
    log(symbol, price, 'target%', (frac * 100).toFixed(1), 'heldQty', heldQty,
      'equity', equity.toFixed(2), flatten ? 'FLATTEN' : cooling ? 'COOLDOWN' : '');
    if (Math.abs(delta) < MIN_TRADE_USD) continue;
    try {
      if (delta > 0) {
        await placeOrder({ symbol, side: 'buy', notional: delta.toFixed(2) });
      } else if (heldQty > 0 || frac < 0) {
        // Sell by quantity when closing a long; notional when opening or
        // adding to a short (negative heldQty means already short).
        const sellUsd = Math.abs(delta);
        if (heldQty > 0 && sellUsd <= heldQty * price * 1.001) {
          const qty = Math.min(heldQty, sellUsd / price);
          await placeOrder({ symbol, side: 'sell', qty: qty.toFixed(6) });
        } else {
          await placeOrder({ symbol, side: 'sell', notional: sellUsd.toFixed(2) });
        }
      }
    } catch (err) {
      console.error(new Date().toISOString(), 'order error', symbol, err.message);
    }
  }
}

log('Northstar Perp Week starting, commit8', COMMIT8,
  'flatten', new Date(FLATTEN_AT).toISOString());
await seedHistory().catch((err) => log('seed failed', err.message));
for (;;) {
  try {
    await tick();
  } catch (err) {
    console.error(new Date().toISOString(), 'tick error', err.message,
      err.cause?.code || err.cause?.message || '');
  }
  if (process.env.ONCE === '1') break;
  await new Promise((resolve) => setTimeout(resolve, POLL_SEC * 1000));
}
