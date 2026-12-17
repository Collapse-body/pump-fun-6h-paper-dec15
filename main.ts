// Pump.fun Dec15 momentum bot: state containers, snake_case market accessors, valuation helpers. // dec15
import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from "./vendor/makefun-bot.ts"; // dec15

type CurveRecord = { // dec15
  virtual_token_reserves: bigint; // dec15
  virtual_quote_reserves: bigint; // dec15
  real_quote_reserves: bigint; // dec15
  created_slot: number; // dec15
  complete: boolean; // dec15
};
type MarkRecord = { // dec15
  mint: Pubkey; // dec15
  virtual_token_reserves: string; // dec15
  virtual_quote_reserves: string; // dec15
  real_quote_reserves: string; // dec15
};
type PosRecord = { token_amount: bigint; cost_lamports: bigint }; // dec15
type TapeTrade = { slot: number; buy: boolean; sol: number; user: Pubkey; price: number }; // dec15
type TapeRecord = { created: number; trades: TapeTrade[]; entries: number; lastExit: number; lastTrade: number }; // dec15
type HeldRecord = { // dec15
  peak: number; entrySlot: number; invested: number; probe: boolean; // dec15
  scaled: boolean; exiting: boolean; lastValue: number; addLevel: number; // dec15
};
type Reserves = { vt: number; vq: number; rq: number }; // dec15

const LAMPORTS_PER_SOL = 1e9; // dec15
const tapes = new Map<Pubkey, any>(); // dec15
const held = new Map<Pubkey, HeldRecord>(); // dec15
const buyCoins = new Set<Pubkey>(); // dec15
const roundTrips = new Set<Pubkey>(); // dec15
const probeCoins = new Set<Pubkey>(); // dec15
let firstTime = 0; // dec15
let lastTime = 0; // dec15

function toPosNum(v: bigint | string | number | undefined): number { // dec15
  const n = Number(v); // dec15
  return Number.isFinite(n) && n > 0 ? n : 0; // dec15
}

function curveOf(state: BotState | undefined, mint: Pubkey): CurveRecord | undefined { // dec15
  const curves = (state as { curves?: Map<Pubkey, CurveRecord> | Record<string, CurveRecord> } | undefined)?.curves; // dec15
  if (!curves) return undefined; // dec15
  return curves instanceof Map ? curves.get(mint) : curves[mint]; // dec15
}

function tape(mint: Pubkey): TapeRecord { // dec15
  let t = tapes.get(mint) as TapeRecord | undefined; // dec15
  if (!t) { // dec15
    t = { created: 0, trades: [], entries: 0, lastExit: 0, lastTrade: 0 }; // dec15
    tapes.set(mint, t); // dec15
  }
  return t; // dec15
}

function flow(t: TapeRecord | undefined, slot: number, win: number): number { // dec15
  if (!t || !Array.isArray(t.trades) || t.trades.length === 0 || win < 0) return 0; // dec15
  const minSlot = slot - win; // dec15
  let net = 0; // dec15
  for (let i = t.trades.length - 1; i >= 0; i--) { // dec15
    const tr = t.trades[i]; // dec15
    if (tr.slot < minSlot || tr.slot > slot || !Number.isFinite(tr.sol)) continue; // dec15
    net += tr.buy ? tr.sol : -tr.sol; // dec15
  }
  return net; // dec15
}

function markOf(batch: Batch | undefined, mint: Pubkey): MarkRecord | undefined { // dec15
  const marks = (batch as { marks?: MarkRecord[] } | undefined)?.marks; // dec15
  return Array.isArray(marks) ? marks.find((m) => m.mint === mint) : undefined; // dec15
}

function reservesOf(state: BotState | undefined, mint: Pubkey, batch?: Batch): Reserves | undefined { // dec15
  const mark = markOf(batch, mint); // dec15
  if (mark) { // dec15
    const vt = toPosNum(mark.virtual_token_reserves); // dec15
    const vq = toPosNum(mark.virtual_quote_reserves); // dec15
    if (vt > 0 && vq > 0) return { vt, vq, rq: toPosNum(mark.real_quote_reserves) }; // dec15
  }
  const curve = curveOf(state, mint); // dec15
  if (!curve) return undefined; // dec15
  const vt = toPosNum(curve.virtual_token_reserves); // dec15
  const vq = toPosNum(curve.virtual_quote_reserves); // dec15
  return vt > 0 && vq > 0 ? { vt, vq, rq: toPosNum(curve.real_quote_reserves) } : undefined; // dec15
}

function priceOf(state: BotState | undefined, mint: Pubkey, batch?: Batch): number { // dec15
  const r = reservesOf(state, mint, batch); // dec15
  return r ? r.vq / r.vt : 0; // dec15
}

function valueOf( // dec15
  state: BotState | undefined, // dec15
  mint: Pubkey, // dec15
  pos: PosRecord | undefined, // dec15
  batch?: Batch, // dec15
  feeRate = 0, // dec15
  txSol = 0, // dec15
): number { // dec15
  if (!pos || pos.token_amount <= 0n) return 0; // dec15
  const r = reservesOf(state, mint, batch); // dec15
  if (!r) return 0; // dec15
  const amt = Number(pos.token_amount); // dec15
  if (!Number.isFinite(amt) || amt <= 0) return 0; // dec15
  const grossSol = ((amt * r.vq) / (r.vt + amt)) / LAMPORTS_PER_SOL; // dec15
  const fee = Number.isFinite(feeRate) ? Math.min(Math.max(feeRate, 0), 1) : 0; // dec15
  const tx = Number.isFinite(txSol) && txSol > 0 ? txSol : 0; // dec15
  const net = grossSol * (1 - fee) - tx; // dec15
  return Number.isFinite(net) && net > 0 ? net : 0; // dec15
}

function realSol(state: BotState | undefined, mint: Pubkey): number { // dec15
  const curve = curveOf(state, mint); // dec15
  return curve ? toPosNum(curve.real_quote_reserves) / LAMPORTS_PER_SOL : 0; // dec15
}

const entryPrices = new Map<string, number>(); // dec15
const posCost = (p: any): number => Number(p.cost_lamports ?? p.cost_basis_lamports ?? 0n) / 1e9; // dec15

function onBatch(state: BotState, batch: Batch): OrderInput[] { // dec15
  const slot = batch.slot; // dec15
  const traded = new Set<string>(); // dec15
  const bigSells = new Set<string>(); // dec15
  for (const e of batch.events) { // dec15
    const bt = 'block_time' in e && typeof e.block_time === 'number' ? e.block_time : 0; // dec15
    if (bt > 0) { // dec15
      if (!firstTime || bt < firstTime) firstTime = bt; // dec15
      if (bt > lastTime) lastTime = bt; // dec15
    }
    if (e.event === 'CreateEvent') { // dec15
      const t = tape(e.mint); // dec15
      if (!t.created) t.created = e.slot || slot; // dec15
    } else if (e.event === 'TradeEvent') { // dec15
      const t = tape(e.mint); // dec15
      const sol = Number(e.sol_amount) / 1e9; // dec15
      const vt = Number(e.virtual_token_reserves); // dec15
      const price = vt > 0 ? Number(e.virtual_quote_reserves) / vt : 0; // dec15
      const trSlot = e.slot || slot; // dec15
      if (!t.created) t.created = state.curves.get(e.mint)?.created_slot || trSlot; // dec15
      t.trades.push({ slot: trSlot, buy: e.is_buy, sol, user: e.user, price }); // dec15
      t.lastTrade = trSlot; // dec15
      while (t.trades.length && t.trades[0].slot < slot - 60) t.trades.shift(); // dec15
      traded.add(e.mint); // dec15
      if (!e.is_buy && sol >= 2) bigSells.add(e.mint); // dec15
    }
  }
  const elapsed = firstTime > 0 ? Math.max(0, lastTime - firstTime) : 0; // dec15
  for (const f of batch.fills) { // dec15
    if (f.client_id?.startsWith('_') || f.status !== 'filled') continue; // dec15
    if (f.side === 'buy' && Number(f.quote_lamports) >= 1e7) buyCoins.add(f.mint); // dec15
    else if (f.side === 'sell' && buyCoins.has(f.mint)) roundTrips.add(f.mint); // dec15
  }
  for (const [mint, pos] of state.positions) { // dec15
    if (!held.has(mint)) { // dec15
      const cost = posCost(pos); // dec15
      const probe = probeCoins.has(mint); // dec15
      held.set(mint, { peak: cost, entrySlot: slot, invested: cost, probe, scaled: false, exiting: false, lastValue: cost, addLevel: 0 }); // dec15
      const ep = priceOf(state, mint, batch); // dec15
      if (ep > 0) entryPrices.set(mint, ep); // dec15
      if (!probe) tape(mint).entries++; // dec15
    }
  }
  for (const mint of [...held.keys()]) { // dec15
    if (!state.positions.has(mint)) { // dec15
      held.delete(mint); // dec15
      entryPrices.delete(mint); // dec15
      tape(mint).lastExit = slot; // dec15
    }
  }
  const feeRate = (state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback) / 1e4; // dec15
  const txSol = Number(state.txFeeLamports()) / 1e9; // dec15
  const maxOrders = state.hello.caps.max_orders_per_batch; // dec15
  const pendBuy = new Set<string>(), pendSell = new Set<string>(); // dec15
  for (const p of state.pending.values()) { // dec15
    if (p.order.side === 'buy') pendBuy.add(p.order.mint); // dec15
    else pendSell.add(p.order.mint); // dec15
  }
  const orders: OrderInput[] = []; // dec15
  const canOrder = () => orders.length < maxOrders; // dec15
  let freeCash = state.freeCashLamports(); // dec15
  let mainCount = 0, probeCount = 0, totalExp = 0; // dec15
  for (const [mint, h] of held) { // dec15
    if (h.probe) probeCount++; // dec15
    else mainCount++; // dec15
    totalExp += h.invested; // dec15
  }
  for (const m of pendBuy) { // dec15
    if (!held.has(m)) { // dec15
      if (probeCoins.has(m)) probeCount++; // dec15
      else mainCount++; // dec15
    }
  }
  let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount(); // dec15
  const capBuy = (mint: string, sol: number, useExp: boolean): bigint => { // dec15
    let cap = BigInt(Math.floor(sol * 1e9)); // dec15
    if (useExp) { // dec15
      const rem = BigInt(Math.floor(Math.max(0, 5 - totalExp) * 1e9)); // dec15
      if (rem < cap) cap = rem; // dec15
    }
    const mb = state.maxBuyLamports(mint); // dec15
    if (mb < cap) cap = mb; // dec15
    if (freeCash < cap) cap = freeCash; // dec15
    return cap; // dec15
  }; // dec15
  for (const [mint, pos] of state.positions) { // dec15
    const h = held.get(mint); // dec15
    if (!h) continue; // dec15
    const cost = posCost(pos); // dec15
    const val = valueOf(state, mint, pos, batch, feeRate, txSol); // dec15
    h.lastValue = val; // dec15
    if (val > h.peak) h.peak = val; // dec15
    if (!canOrder() || pendSell.has(mint) || pos.token_amount <= 0n) continue; // dec15
    const t = tape(mint); // dec15
    const age = slot - h.entrySlot; // dec15
    const idle = slot - (t.lastTrade || h.entrySlot); // dec15
    const forceFull = h.exiting || h.probe || elapsed >= 20880; // dec15
    if (!forceFull && !h.scaled && val >= 1.7 * cost) { // dec15
      const half = pos.token_amount / 2n; // dec15
      if (half > 0n) { // dec15
        orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10000 }); // dec15
        h.scaled = true; // dec15
        pendSell.add(mint); // dec15
        continue; // dec15
      }
    }
    const shouldExit = forceFull || val < 0.94 * cost || val >= 1.12 * cost || // dec15
      (h.peak >= 1.02 * cost && val < 0.92 * h.peak) || // dec15
      (flow(t, slot, 12) < -0.5 && val < 1.05 * cost) || // dec15
      (bigSells.has(mint) && val < 1.1 * cost) || // dec15
      (idle >= 300 && val < cost) || (age > 250 && val < 1.25 * cost) || age > 3000; // dec15
    if (shouldExit) { // dec15
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 }); // dec15
      h.exiting = true; // dec15
      pendSell.add(mint); // dec15
    }
  }
  if (elapsed < 19800) { // dec15
    for (const [mint, pos] of state.positions) { // dec15
      if (!canOrder() || totalExp >= 5) break; // dec15
      const h = held.get(mint); // dec15
      if (!h || h.probe || h.exiting || h.invested >= 2 || pendBuy.has(mint) || pendSell.has(mint)) continue; // dec15
      const cost = posCost(pos); // dec15
      const p = priceOf(state, mint, batch), ep = entryPrices.get(mint) || 0; // dec15
      const mult = 1.08 ** (h.addLevel + 1); // dec15
      const hit = ep > 0 && p > 0 ? p >= ep * mult : (cost > 0 && h.lastValue >= cost * mult); // dec15
      if (!hit || flow(tape(mint), slot, 40) <= 0.3 || h.lastValue < 0.98 * cost) continue; // dec15
      const amt = capBuy(mint, Math.min(0.4, 2 - h.invested), true); // dec15
      if (amt < 12_000_000n) continue; // dec15
      orders.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: 1200 }); // dec15
      h.addLevel++; // dec15
      h.invested += Number(amt) / 1e9; // dec15
      totalExp += Number(amt) / 1e9; // dec15
      freeCash -= amt; // dec15
      pendBuy.add(mint); // dec15
    }
  }
  if (elapsed < 19800 && mainCount < 4 && slotsLeft > 0 && canOrder() && totalExp < 5) { // dec15
    const cands: { mint: string; score: number }[] = []; // dec15
    for (const mint of traded) { // dec15
      if (held.has(mint) || pendBuy.has(mint) || pendSell.has(mint)) continue; // dec15
      const curve = state.curves.get(mint); // dec15
      if (!curve || curve.complete) continue; // dec15
      const real = realSol(state, mint); // dec15
      if (real < 15 || real > 60) continue; // dec15
      const t = tape(mint); // dec15
      const created = curve.created_slot || t.created || slot; // dec15
      if (slot - created < 900 || t.entries >= 2 || (t.lastExit && slot - t.lastExit < 200)) continue; // dec15
      let buys = 0, buySol = 0, sellSol = 0, firstNet = 0, secondNet = 0, firstP = 0, lastP = 0, highP = 0; // dec15
      const buyers = new Map<string, number>(); // dec15
      for (const tr of t.trades) { // dec15
        if (tr.slot < slot - 40) continue; // dec15
        if (tr.price > 0) { // dec15
          if (!firstP) firstP = tr.price; // dec15
          lastP = tr.price; // dec15
          if (tr.price > highP) highP = tr.price; // dec15
        }
        if (tr.buy) { // dec15
          buys++; // dec15
          buySol += tr.sol; // dec15
          buyers.set(tr.user, (buyers.get(tr.user) ?? 0) + tr.sol); // dec15
          if (tr.slot < slot - 20) firstNet += tr.sol; else secondNet += tr.sol; // dec15
        } else { // dec15
          sellSol += tr.sol; // dec15
          if (tr.slot < slot - 20) firstNet -= tr.sol; else secondNet -= tr.sol; // dec15
        }
      }
      const net = buySol - sellSol; // dec15
      if (buys < 6 || buyers.size < 6 || net < 2 || sellSol > 0.5 * buySol || firstP <= 0 || highP <= 0) continue; // dec15
      const gain = (lastP - firstP) / firstP; // dec15
      if (gain < 0.04 || gain > 0.6 || lastP < 0.98 * highP || secondNet <= 0 || secondNet < firstNet) continue; // dec15
      let maxB = 0; // dec15
      for (const v of buyers.values()) if (v > maxB) maxB = v; // dec15
      if (buySol <= 0 || maxB > 0.6 * buySol) continue; // dec15
      cands.push({ mint, score: net + buyers.size * 0.3 + secondNet * 0.5 }); // dec15
    }
    cands.sort((a, b) => b.score - a.score); // dec15
    for (const c of cands) { // dec15
      if (!canOrder() || mainCount >= 4 || slotsLeft <= 0 || totalExp >= 5) break; // dec15
      const amt = capBuy(c.mint, 0.12, true); // dec15
      if (amt < 12_000_000n) continue; // dec15
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: amt, max_slippage_bps: 1200 }); // dec15
      freeCash -= amt; // dec15
      totalExp += Number(amt) / 1e9; // dec15
      mainCount++; // dec15
      slotsLeft--; // dec15
      pendBuy.add(c.mint); // dec15
    }
  }
  const need = 26 * Math.min(1, elapsed / 16200); // dec15
  const have = roundTrips.size + probeCount + mainCount; // dec15
  if ((have < need || (elapsed > 18000 && roundTrips.size < 22)) && elapsed > 600 && elapsed < 20880 && probeCount < 1 && slotsLeft > 0 && canOrder()) { // dec15
    for (const mint of traded) { // dec15
      if (held.has(mint) || pendBuy.has(mint) || pendSell.has(mint) || probeCoins.has(mint) || roundTrips.has(mint)) continue; // dec15
      const curve = state.curves.get(mint); // dec15
      if (!curve || curve.complete || realSol(state, mint) < 2) continue; // dec15
      const amt = capBuy(mint, 0.012, false); // dec15
      if (amt < 12_000_000n) continue; // dec15
      orders.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: 1200 }); // dec15
      probeCoins.add(mint); // dec15
      break; // dec15
    }
  }
  return orders.slice(0, maxOrders); // dec15
}

// Entry point. // dec15
await runBot({ onBatch }); // dec15
