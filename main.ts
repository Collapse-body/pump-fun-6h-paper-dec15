// Pump.fun Dec15 momentum bot: state containers, snake_case market accessors, valuation helpers.
import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from "./vendor/makefun-bot.ts";

type CurveRecord = {
  virtual_token_reserves: bigint;
  virtual_quote_reserves: bigint;
  real_quote_reserves: bigint;
  created_slot: number;
  complete: boolean;
};
type MarkRecord = {
  mint: Pubkey;
  virtual_token_reserves: string;
  virtual_quote_reserves: string;
  real_quote_reserves: string;
};
type PosRecord = { token_amount: bigint; cost_lamports: bigint };
type TapeTrade = { slot: number; buy: boolean; sol: number; user: Pubkey; price: number };
type TapeRecord = { created: number; trades: TapeTrade[]; entries: number; lastExit: number; lastTrade: number };
type HeldRecord = {
  peak: number; entrySlot: number; invested: number; probe: boolean;
  scaled: boolean; exiting: boolean; lastValue: number; addLevel: number;
};
type Reserves = { vt: number; vq: number; rq: number };

const LAMPORTS_PER_SOL = 1e9;
const tapes = new Map<Pubkey, any>();
const held = new Map<Pubkey, HeldRecord>();
const buyCoins = new Set<Pubkey>();
const roundTrips = new Set<Pubkey>();
const probeCoins = new Set<Pubkey>();
let firstTime = 0;
let lastTime = 0;

function toPosNum(v: bigint | string | number | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function curveOf(state: BotState | undefined, mint: Pubkey): CurveRecord | undefined {
  const curves = (state as { curves?: Map<Pubkey, CurveRecord> | Record<string, CurveRecord> } | undefined)?.curves;
  if (!curves) return undefined;
  return curves instanceof Map ? curves.get(mint) : curves[mint];
}

function tape(mint: Pubkey): TapeRecord {
  let t = tapes.get(mint) as TapeRecord | undefined;
  if (!t) {
    t = { created: 0, trades: [], entries: 0, lastExit: 0, lastTrade: 0 };
    tapes.set(mint, t);
  }
  return t;
}

function flow(t: TapeRecord | undefined, slot: number, win: number): number {
  if (!t || !Array.isArray(t.trades) || t.trades.length === 0 || win < 0) return 0;
  const minSlot = slot - win;
  let net = 0;
  for (let i = t.trades.length - 1; i >= 0; i--) {
    const tr = t.trades[i];
    if (tr.slot < minSlot || tr.slot > slot || !Number.isFinite(tr.sol)) continue;
    net += tr.buy ? tr.sol : -tr.sol;
  }
  return net;
}

function markOf(batch: Batch | undefined, mint: Pubkey): MarkRecord | undefined {
  const marks = (batch as { marks?: MarkRecord[] } | undefined)?.marks;
  return Array.isArray(marks) ? marks.find((m) => m.mint === mint) : undefined;
}

function reservesOf(state: BotState | undefined, mint: Pubkey, batch?: Batch): Reserves | undefined {
  const mark = markOf(batch, mint);
  if (mark) {
    const vt = toPosNum(mark.virtual_token_reserves);
    const vq = toPosNum(mark.virtual_quote_reserves);
    if (vt > 0 && vq > 0) return { vt, vq, rq: toPosNum(mark.real_quote_reserves) };
  }
  const curve = curveOf(state, mint);
  if (!curve) return undefined;
  const vt = toPosNum(curve.virtual_token_reserves);
  const vq = toPosNum(curve.virtual_quote_reserves);
  return vt > 0 && vq > 0 ? { vt, vq, rq: toPosNum(curve.real_quote_reserves) } : undefined;
}

function priceOf(state: BotState | undefined, mint: Pubkey, batch?: Batch): number {
  const r = reservesOf(state, mint, batch);
  return r ? r.vq / r.vt : 0;
}

function valueOf(
  state: BotState | undefined,
  mint: Pubkey,
  pos: PosRecord | undefined,
  batch?: Batch,
  feeRate = 0,
  txSol = 0,
): number {
  if (!pos || pos.token_amount <= 0n) return 0;
  const r = reservesOf(state, mint, batch);
  if (!r) return 0;
  const amt = Number(pos.token_amount);
  if (!Number.isFinite(amt) || amt <= 0) return 0;
  const grossSol = ((amt * r.vq) / (r.vt + amt)) / LAMPORTS_PER_SOL;
  const fee = Number.isFinite(feeRate) ? Math.min(Math.max(feeRate, 0), 1) : 0;
  const tx = Number.isFinite(txSol) && txSol > 0 ? txSol : 0;
  const net = grossSol * (1 - fee) - tx;
  return Number.isFinite(net) && net > 0 ? net : 0;
}

function realSol(state: BotState | undefined, mint: Pubkey): number {
  const curve = curveOf(state, mint);
  return curve ? toPosNum(curve.real_quote_reserves) / LAMPORTS_PER_SOL : 0;
}

const entryPrices = new Map<string, number>();
const posCost = (p: any): number => Number(p.cost_lamports ?? p.cost_basis_lamports ?? 0n) / 1e9;

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  const traded = new Set<string>();
  const bigSells = new Set<string>();
  for (const e of batch.events) {
    const bt = 'block_time' in e && typeof e.block_time === 'number' ? e.block_time : 0;
    if (bt > 0) {
      if (!firstTime || bt < firstTime) firstTime = bt;
      if (bt > lastTime) lastTime = bt;
    }
    if (e.event === 'CreateEvent') {
      const t = tape(e.mint);
      if (!t.created) t.created = e.slot || slot;
    } else if (e.event === 'TradeEvent') {
      const t = tape(e.mint);
      const sol = Number(e.sol_amount) / 1e9;
      const vt = Number(e.virtual_token_reserves);
      const price = vt > 0 ? Number(e.virtual_quote_reserves) / vt : 0;
      const trSlot = e.slot || slot;
      if (!t.created) t.created = state.curves.get(e.mint)?.created_slot || trSlot;
      t.trades.push({ slot: trSlot, buy: e.is_buy, sol, user: e.user, price });
      t.lastTrade = trSlot;
      while (t.trades.length && t.trades[0].slot < slot - 60) t.trades.shift();
      traded.add(e.mint);
      if (!e.is_buy && sol >= 2) bigSells.add(e.mint);
    }
  }
  const elapsed = firstTime > 0 ? Math.max(0, lastTime - firstTime) : 0;
  for (const f of batch.fills) {
    if (f.client_id?.startsWith('_') || f.status !== 'filled') continue;
    if (f.side === 'buy' && Number(f.quote_lamports) >= 1e7) buyCoins.add(f.mint);
    else if (f.side === 'sell' && buyCoins.has(f.mint)) roundTrips.add(f.mint);
  }
  for (const [mint, pos] of state.positions) {
    if (!held.has(mint)) {
      const cost = posCost(pos);
      const probe = probeCoins.has(mint);
      held.set(mint, { peak: cost, entrySlot: slot, invested: cost, probe, scaled: false, exiting: false, lastValue: cost, addLevel: 0 });
      const ep = priceOf(state, mint, batch);
      if (ep > 0) entryPrices.set(mint, ep);
      if (!probe) tape(mint).entries++;
    }
  }
  for (const mint of [...held.keys()]) {
    if (!state.positions.has(mint)) {
      held.delete(mint);
      entryPrices.delete(mint);
      tape(mint).lastExit = slot;
    }
  }
  const feeRate = (state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback) / 1e4;
  const txSol = Number(state.txFeeLamports()) / 1e9;
  const maxOrders = state.hello.caps.max_orders_per_batch;
  const pendBuy = new Set<string>(), pendSell = new Set<string>();
  for (const p of state.pending.values()) {
    if (p.order.side === 'buy') pendBuy.add(p.order.mint);
    else pendSell.add(p.order.mint);
  }
  const orders: OrderInput[] = [];
  const canOrder = () => orders.length < maxOrders;
  let freeCash = state.freeCashLamports();
  let mainCount = 0, probeCount = 0, totalExp = 0;
  for (const [mint, h] of held) {
    if (h.probe) probeCount++;
    else mainCount++;
    totalExp += h.invested;
  }
  for (const m of pendBuy) {
    if (!held.has(m)) {
      if (probeCoins.has(m)) probeCount++;
      else mainCount++;
    }
  }
  let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
  const capBuy = (mint: string, sol: number, useExp: boolean): bigint => {
    let cap = BigInt(Math.floor(sol * 1e9));
    if (useExp) {
      const rem = BigInt(Math.floor(Math.max(0, 5 - totalExp) * 1e9));
      if (rem < cap) cap = rem;
    }
    const mb = state.maxBuyLamports(mint);
    if (mb < cap) cap = mb;
    if (freeCash < cap) cap = freeCash;
    return cap;
  };
  for (const [mint, pos] of state.positions) {
    const h = held.get(mint);
    if (!h) continue;
    const cost = posCost(pos);
    const val = valueOf(state, mint, pos, batch, feeRate, txSol);
    h.lastValue = val;
    if (val > h.peak) h.peak = val;
    if (!canOrder() || pendSell.has(mint) || pos.token_amount <= 0n) continue;
    const t = tape(mint);
    const age = slot - h.entrySlot;
    const idle = slot - (t.lastTrade || h.entrySlot);
    const forceFull = h.exiting || h.probe || elapsed >= 20880;
    if (!forceFull && !h.scaled && val >= 1.7 * cost) {
      const half = pos.token_amount / 2n;
      if (half > 0n) {
        orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10000 });
        h.scaled = true;
        pendSell.add(mint);
        continue;
      }
    }
    const shouldExit = forceFull || val < 0.94 * cost || val >= 1.12 * cost ||
      (h.peak >= 1.02 * cost && val < 0.92 * h.peak) ||
      (flow(t, slot, 12) < -0.5 && val < 1.05 * cost) ||
      (bigSells.has(mint) && val < 1.1 * cost) ||
      (idle >= 300 && val < cost) || (age > 250 && val < 1.25 * cost) || age > 3000;
    if (shouldExit) {
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
      h.exiting = true;
      pendSell.add(mint);
    }
  }
  if (elapsed < 19800) {
    for (const [mint, pos] of state.positions) {
      if (!canOrder() || totalExp >= 5) break;
      const h = held.get(mint);
      if (!h || h.probe || h.exiting || h.invested >= 2 || pendBuy.has(mint) || pendSell.has(mint)) continue;
      const cost = posCost(pos);
      const p = priceOf(state, mint, batch), ep = entryPrices.get(mint) || 0;
      const mult = 1.08 ** (h.addLevel + 1);
      const hit = ep > 0 && p > 0 ? p >= ep * mult : (cost > 0 && h.lastValue >= cost * mult);
      if (!hit || flow(tape(mint), slot, 40) <= 0.3 || h.lastValue < 0.98 * cost) continue;
      const amt = capBuy(mint, Math.min(0.4, 2 - h.invested), true);
      if (amt < 12_000_000n) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: 1200 });
      h.addLevel++;
      h.invested += Number(amt) / 1e9;
      totalExp += Number(amt) / 1e9;
      freeCash -= amt;
      pendBuy.add(mint);
    }
  }
  if (elapsed < 19800 && mainCount < 4 && slotsLeft > 0 && canOrder() && totalExp < 5) {
    const cands: { mint: string; score: number }[] = [];
    for (const mint of traded) {
      if (held.has(mint) || pendBuy.has(mint) || pendSell.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const real = realSol(state, mint);
      if (real < 15 || real > 60) continue;
      const t = tape(mint);
      const created = curve.created_slot || t.created || slot;
      if (slot - created < 900 || t.entries >= 2 || (t.lastExit && slot - t.lastExit < 200)) continue;
      let buys = 0, buySol = 0, sellSol = 0, firstNet = 0, secondNet = 0, firstP = 0, lastP = 0, highP = 0;
      const buyers = new Map<string, number>();
      for (const tr of t.trades) {
        if (tr.slot < slot - 40) continue;
        if (tr.price > 0) {
          if (!firstP) firstP = tr.price;
          lastP = tr.price;
          if (tr.price > highP) highP = tr.price;
        }
        if (tr.buy) {
          buys++;
          buySol += tr.sol;
          buyers.set(tr.user, (buyers.get(tr.user) ?? 0) + tr.sol);
          if (tr.slot < slot - 20) firstNet += tr.sol; else secondNet += tr.sol;
        } else {
          sellSol += tr.sol;
          if (tr.slot < slot - 20) firstNet -= tr.sol; else secondNet -= tr.sol;
        }
      }
      const net = buySol - sellSol;
      if (buys < 6 || buyers.size < 6 || net < 2 || sellSol > 0.5 * buySol || firstP <= 0 || highP <= 0) continue;
      const gain = (lastP - firstP) / firstP;
      if (gain < 0.04 || gain > 0.6 || lastP < 0.98 * highP || secondNet <= 0 || secondNet < firstNet) continue;
      let maxB = 0;
      for (const v of buyers.values()) if (v > maxB) maxB = v;
      if (buySol <= 0 || maxB > 0.6 * buySol) continue;
      cands.push({ mint, score: net + buyers.size * 0.3 + secondNet * 0.5 });
    }
    cands.sort((a, b) => b.score - a.score);
    for (const c of cands) {
      if (!canOrder() || mainCount >= 4 || slotsLeft <= 0 || totalExp >= 5) break;
      const amt = capBuy(c.mint, 0.12, true);
      if (amt < 12_000_000n) continue;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: amt, max_slippage_bps: 1200 });
      freeCash -= amt;
      totalExp += Number(amt) / 1e9;
      mainCount++;
      slotsLeft--;
      pendBuy.add(c.mint);
    }
  }
  const need = 26 * Math.min(1, elapsed / 16200);
  const have = roundTrips.size + probeCount + mainCount;
  if ((have < need || (elapsed > 18000 && roundTrips.size < 22)) && elapsed > 600 && elapsed < 20880 && probeCount < 1 && slotsLeft > 0 && canOrder()) {
    for (const mint of traded) {
      if (held.has(mint) || pendBuy.has(mint) || pendSell.has(mint) || probeCoins.has(mint) || roundTrips.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || realSol(state, mint) < 2) continue;
      const amt = capBuy(mint, 0.012, false);
      if (amt < 12_000_000n) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: 1200 });
      probeCoins.add(mint);
      break;
    }
  }
  return orders.slice(0, maxOrders);
}

// Entry point.
await runBot({ onBatch });
