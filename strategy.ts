// Confirmed-momentum breakout bot with a fast cycle, for agent-fun/replay/v2
// (make.fun pump.fun 6h paper sprint, free entry).
//
// Idea: fresh pump.fun curves mostly bleed, and the first slot or two is
// noise — a creator buy, one sniper, a wash trade. This bot waits one slot
// and only buys a launch that has *already* shown organic momentum: the
// price is up a few percent from create, at least two distinct non-creator
// wallets have bought, several trades have printed, and the last few slots
// show net SOL inflow. It takes one fixed stake per coin and cycles fast:
// a modest take-profit, a tight stop-loss, a short base hold that only
// extends while the position is up, a trailing stop once it runs, and an
// instant exit when the creator sells.
//
// Fees dominate this game (each order pays a flat tx fee plus ~1.25% curve
// fees), so the bot trades fewer, slightly larger stakes than a raw sniper
// and never churns a coin: one entry per curve, a cooldown after any exit,
// and no re-entry into a coin that already failed its filter.
//
// Guardrail pacing: the run must end with a round trip of at least 0.01 SOL
// on at least 20 coins. The bot projects its coin count to the end of the
// window from its own fill rate; when the projection falls short it opens
// tiny probe round trips (buy 0.01 SOL, sell it all once the buy lands) on
// liquid curves until the projection is back above the bar.
//
// Deterministic by construction: no clock, no randomness, no I/O; every
// decision is a pure function of the hello and the batches received, and
// iteration is only over insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since CreateEvent) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to aim for per coin (each buy is still capped at 1% of real SOL). */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Slippage allowed on buys, in bps (sells always go out at 10000). */
  buySlipBps: number;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this many SOL. */
  maxDevBuySol: number;
  /** Trades seen before entry, at least. */
  minTrades: number;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Price now over the create price, as bps of the ratio (10000 = unchanged:
   *  10300 is +3%, 16000 is +60%). */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show (SOL). */
  flowWindow: number;
  minFlowSol: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least this much (bps), exit on a fall of
   *  trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots, unless the position is up at
   *  least holdUpBps (then holdUpSlots applies). */
  maxHold: number;
  maxHoldUp: number;
  holdUpBps: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Guardrail pacing: projected coins at window end, at least this many. */
  targetCoins: number;
  /** Window length in block-time seconds, for the projection. */
  paceSecs: number;
  /** Probe stake (SOL) and max probes in flight. */
  probeSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 1,
  maxAge: 8,
  stakeSol: 0.03,
  minBuySol: 0.01,
  buySlipBps: 10_000,
  minRealSol: 3,
  maxRealSol: 40,
  maxDevBuySol: 1.0,
  minTrades: 7,
  minBuyers: 4,
  maxSellRatioBps: 2500,
  minRunupBps: 10100,
  maxRunupBps: 13000,
  flowWindow: 8,
  minFlowSol: 0.02,
  skipDevSold: true,
  tpBps: 1200,
  slBps: 1000,
  trailArmBps: 2500,
  trailBps: 1500,
  maxHold: 5,
  maxHoldUp: 45,
  holdUpBps: 800,
  exitOnDevSell: true,
  cooldown: 120,
  maxEntries: 1,
  targetCoins: 25,
  paceSecs: 21_600,
  probeSol: 0.01,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
/** Curve fee on a sale (protocol 95 bps + creator 30 bps). */
const CURVE_FEE = 0.0125;
const BPS = 10_000;

interface FlowTick {
  slot: number;
  /** Signed SOL: +buy, -sell. */
  sol: number;
}

interface Seen {
  mint: Pubkey;
  created: number;
  creator: string;
  /** Create-time price as vq/vt (quote per token), kept as a ratio. */
  vq0: number;
  vt0: number;
  devBuy: number;
  devSold: boolean;
  trades: number;
  buyers: Set<string>;
  bought: number;
  soldByOthers: number;
  /** Recent signed flow, newest last. */
  flow: FlowTick[];
  entries: number;
  lastExit: number;
  done: boolean;
}

interface Open {
  opened: number;
  best: number;
  devSoldAtOpen: boolean;
}

/** What selling `tokens` against (vq, vt) would pay, after curve fees. */
export function sellValueSol(tokens: bigint, vq: bigint, vt: bigint): number {
  if (tokens <= 0n || vt <= 0n) return 0;
  const q = Number((tokens * vq) / (vt + tokens)) / LAMPORTS;
  return q * (1 - CURVE_FEE);
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const seen = new Map<Pubkey, Seen>();
  const open = new Map<Pubkey, Open>();
  /** Probe round trips in flight, by mint. */
  const probes = new Set<Pubkey>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const record = (mint: Pubkey, slot: number, creator: string, vq0: bigint, vt0: bigint): Seen => {
    let s = seen.get(mint);
    if (s === undefined) {
      s = {
        mint, created: slot, creator, vq0: Number(vq0), vt0: Number(vt0),
        devBuy: 0, devSold: false, trades: 0, buyers: new Set(),
        bought: 0, soldByOthers: 0, flow: [],
        entries: 0, lastExit: -1e12, done: false,
      };
      seen.set(mint, s);
    }
    return s;
  };

  /** Net SOL bought minus sold over the last flowWindow slots. */
  const netFlow = (s: Seen, now: number): number => {
    let net = 0;
    for (let i = s.flow.length - 1; i >= 0; i--) {
      const t = s.flow[i]!;
      if (t.slot <= now - p.flowWindow) break;
      net += t.sol;
    }
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (e.block_time > (lastTime ?? -Infinity)) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          record(e.mint, e.slot, e.creator, BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        } else if (e.event === 'TradeEvent') {
          const s = seen.get(e.mint);
          if (s === undefined) continue;
          const sol = Number(e.sol_amount) / LAMPORTS;
          s.trades++;
          s.flow.push({ slot: e.slot, sol: e.is_buy ? sol : -sol });
          const isDev = e.user === s.creator;
          if (e.is_buy) {
            s.bought += sol;
            if (isDev && e.slot === s.created) s.devBuy += sol;
            else if (!isDev) s.buyers.add(e.user);
          } else if (isDev) {
            s.devSold = true;
          } else {
            s.soldByOthers += sol;
          }
        } else {
          const s = seen.get(e.mint);
          if (s !== undefined) s.done = true;
        }
      }
      // Trim flow tapes older than the window (keeps memory bounded).
      for (const s of seen.values()) {
        let cut = 0;
        while (cut < s.flow.length && s.flow[cut]!.slot <= now - p.flowWindow) cut++;
        if (cut > 0) s.flow.splice(0, cut);
      }
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
        if (f.client_id.startsWith('_')) {
          open.delete(f.mint);
          probes.delete(f.mint);
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingSell = new Set<Pubkey>();
      const pendingBuy = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
        else pendingBuy.add(po.order.mint);
      }

      // --- Exits: stop-loss, take-profit, trailing stop, hold limit, dev sell.
      // A set of mints sold in this batch, so the probe loop below never
      // issues a second sell for the same tokens (it would be rejected).
      const soldThisBatch = new Set<Pubkey>();
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (pendingSell.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const s = seen.get(mint);
        let o = open.get(mint);
        if (o === undefined) {
          o = { opened: now, best: 0, devSoldAtOpen: s?.devSold ?? false };
          open.set(mint, o);
        }
        const mk = marks.get(mint);
        const vq = mk ? BigInt(mk.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const vt = mk ? BigInt(mk.virtual_token_reserves) : curve.virtual_token_reserves;
        const value = sellValueSol(pos.token_amount, vq, vt) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > o.best) o.best = value;
        let exit = false;
        if (cost > 0) {
          if (value >= cost * (1 + p.tpBps / BPS)) exit = true;
          if (value <= cost * (1 - p.slBps / BPS)) exit = true;
          if (o.best >= cost * (1 + p.trailArmBps / BPS) && value <= o.best * (1 - p.trailBps / BPS)) exit = true;
        }
        const heldSlots = now - o.opened;
        const limit = value >= cost * (1 + p.holdUpBps / BPS) ? p.maxHoldUp : p.maxHold;
        if (heldSlots >= limit) exit = true;
        if (s !== undefined && p.exitOnDevSell && s.devSold && !o.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        soldThisBatch.add(mint);
        if (s !== undefined) {
          s.done = true;
          s.lastExit = now;
        }
        probes.delete(mint);
        open.delete(mint);
      }
      // Drop open entries whose position is gone (sold, flattened, completed).
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint) && !pendingBuy.has(mint)) open.delete(mint);
      }

      // --- Probe round trips: sell the whole probe as soon as its buy has
      // landed, unless the exit loop above already sold it this batch.
      // A probe is flipped fast on purpose: it exists only to bank the
      // guardrail round trip, not to ride the curve.
      for (const mint of [...probes]) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingBuy.has(mint)) probes.delete(mint);
          continue;
        }
        if (soldThisBatch.has(mint)) {
          probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingSell.has(mint) || pendingBuy.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        probes.delete(mint);
        const s = seen.get(mint);
        if (s !== undefined) s.lastExit = now;
      }

      // --- Entries: confirmed momentum only.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let committed = state.committedPositionCount();
      for (const [mint, s] of seen) {
        if (orders.length >= cap) break;
        if (s.done) continue;
        const age = now - s.created;
        if (age < p.minAge || age > p.maxAge) {
          if (age > p.maxAge) s.done = true;
          continue;
        }
        if (s.entries >= p.maxEntries || now - s.lastExit < p.cooldown) continue;
        if (committed >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingBuy.has(mint) || pendingSell.has(mint) || probes.has(mint)) continue;
        if (open.has(mint)) continue;
        // Momentum + organic-launch filter.
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rq < p.minRealSol || rq > p.maxRealSol) continue;
        if (s.devBuy > p.maxDevBuySol) continue;
        if (s.devSold && p.skipDevSold) {
          s.done = true;
          continue;
        }
        if (s.trades < p.minTrades || s.buyers.size < p.minBuyers) continue;
        if (s.bought > 0 && (s.soldByOthers / s.bought) * BPS > p.maxSellRatioBps) continue;
        const vq = Number(curve.virtual_quote_reserves);
        const vt = Number(curve.virtual_token_reserves);
        if (s.vt0 > 0 && s.vq0 > 0) {
          const runup = ((vq * s.vt0) / (vt * s.vq0)) * BPS;
          if (runup < p.minRunupBps || runup > p.maxRunupBps) continue;
        }
        if (netFlow(s, now) < p.minFlowSol) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        orders.push({
          side: 'buy', mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= amount + tx;
        s.entries++;
        committed += 1;
      }

      // --- Guardrail pacing: project coins to the end of the window from the
      // observed fill rate; open a probe when the projection falls short.
      if (probes.size < p.maxProbes && committed < state.hello.caps.max_open_positions
        && firstTime !== null && lastTime !== null && lastTime > firstTime) {
        const elapsed = lastTime - firstTime;
        const rate = myCoins.size / Math.max(1, elapsed); // coins per second
        const projected = myCoins.size + rate * Math.max(0, p.paceSecs - elapsed);
        if (projected < p.targetCoins) {
          const minRq = (p.probeSol * BPS) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const [mint, s] of seen) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (s.done || open.has(mint) || probes.has(mint)) continue;
            if (pendingBuy.has(mint) || pendingSell.has(mint)) continue;
            if (myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({
              side: 'buy', mint,
              quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)),
              max_slippage_bps: p.buySlipBps,
            });
            probes.add(mint);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
