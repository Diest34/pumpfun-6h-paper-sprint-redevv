// Unit tests for strategy.ts (confirmed-momentum breakout bot).
// Run: node --test tests/strategy.test.ts  (from the repo root)

import test from 'node:test';
import assert from 'node:assert/strict';
import { BotState, type Batch, type Hello } from '../vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS, sellValueSol } from '../strategy.ts';

const LAMPORTS = 1_000_000_000n;

function hello(): Hello {
  return {
    type: 'hello',
    protocol: 'agent-fun/replay/v2',
    seed: '1',
    universe: {
      program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
      quote: 'SOL',
      mayhem: 'excluded',
      exclude_cashback: true,
      sample: { hash: 'sha256', modulus: 1, residue: 0 },
    },
    capital: { lamports: '10000000000' },
    caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
    latency_slots: 2,
    fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
  };
}

const MINT = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZAYoA0kB';
const CREATOR = '9WzDXwBbmkg8ZTbNMqUzvQRAyrZzDsYhuANsJ6jLkJ';

function createBatch(slot: number, mint: string): any {
  return {
    event: 'CreateEvent',
    slot,
    signature: `sig-create-${slot}`,
    block_time: 1_700_000_000 + slot,
    chain_seq: 0,
    name: 'Test',
    symbol: 'TST',
    uri: 'https://example.invalid/t.json',
    mint,
    bonding_curve: '8xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZAYoA0kC',
    user: CREATOR,
    creator: CREATOR,
    timestamp: '1700000000',
    virtual_token_reserves: '1073000000000000',
    virtual_sol_reserves: '30000000000',
    real_token_reserves: '793100000000000',
    token_total_supply: '1000000000000000',
    token_program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    is_mayhem_mode: false,
    is_cashback_enabled: false,
    quote_mint: 'So11111111111111111111111111111111111111112',
    virtual_quote_reserves: '30000000000',
    creator_fee_bps: 0,
    is_holder_reward: false,
    depth: 0,
  };
}

/** A buy trade on the curve. Reserves are POST-trade. */
function tradeBatch(slot: number, mint: string, user: string, isBuy: boolean, sol: number, vq: number, vt: number, rq: number): any {
  return {
    event: 'TradeEvent',
    slot,
    signature: `sig-trade-${slot}-${user.slice(0, 4)}`,
    block_time: 1_700_000_000 + slot,
    chain_seq: 1,
    mint,
    sol_amount: String(Math.round(sol * 1e9)),
    token_amount: '1000000000',
    is_buy: isBuy,
    user,
    timestamp: '1700000000',
    virtual_sol_reserves: String(vq),
    virtual_token_reserves: String(vt),
    real_sol_reserves: String(rq),
    real_token_reserves: '793100000000000',
    fee_recipient: CREATOR,
    fee_basis_points: '95',
    fee: '0',
    creator: CREATOR,
    creator_fee_basis_points: '30',
    creator_fee: '0',
    track_volume: true,
    total_unclaimed_tokens: '0',
    total_claimed_tokens: '0',
    current_sol_volume: '0',
    last_update_timestamp: '1700000000',
    ix_name: 'trade',
    mayhem_mode: false,
    cashback_fee_basis_points: '0',
    cashback: '0',
    buyback_fee_basis_points: '0',
    buyback: '0',
    shareholders: [],
    quote_mint: 'So11111111111111111111111111111111111111112',
    quote_amount: String(Math.round(sol * 1e9)),
    virtual_quote_reserves: String(vq),
    real_quote_reserves: String(rq),
    holder_rewards_bps: '0',
    holder_rewards: '0',
    creator_fee_unclaimed: '0',
  };
}

function batch(seq: number, slot: number, events: any[]): Batch {
  return { type: 'batch', seq, slot, events, marks: [], fills: [], account: { cash_lamports: '10000000000', positions: [] } };
}

test('sellValueSol: selling half the virtual supply returns about half the quote, minus fees', () => {
  const vq = 30_000_000_000n;
  const vt = 1_073_000_000_000_000n;
  const half = vt / 2n;
  const v = sellValueSol(half, vq, vt);
  // q = tokens*vq/(vt+tokens) = 10 SOL gross, minus 1.25% fee = 9.875
  assert.ok(Math.abs(v - 9.875) < 1e-9, `got ${v}`);
  assert.equal(sellValueSol(0n, vq, vt), 0);
});

/** Params with guardrail pacing disabled, so tests exercise the entry filter alone. */
const NO_PROBE = { ...DEFAULT_PARAMS, targetCoins: 0 };

test('no buy before the momentum filter is satisfied (too young / too few buyers)', () => {
  const bot = createStrategy(NO_PROBE);
  const s = new BotState(hello());
  const b0 = batch(0, 100, [createBatch(100, MINT)]);
  s.applyBatch(b0);
  const o0 = bot.onBatch(s, b0);
  assert.equal(o0.length, 0, 'nothing to buy at age 0');
  // One buyer only, age 1: still no buy (needs 4 buyers, 7 trades).
  const b1 = batch(1, 101, [tradeBatch(101, MINT, 'Buyer11111111111111111111111111111111', true, 0.5, 31_000_000_000, 1_040_000_000_000_000, 5_000_000_000)]);
  s.applyBatch(b1);
  const o1 = bot.onBatch(s, b1);
  assert.equal(o1.length, 0, 'one buyer is not enough');
});

test('buy fires once the momentum filter is satisfied', () => {
  const bot = createStrategy(NO_PROBE);
  const s = new BotState(hello());
  const b0 = batch(0, 100, [createBatch(100, MINT)]);
  s.applyBatch(b0);
  bot.onBatch(s, b0);
  // Seven distinct buyers, price up ~10% (vq 30 -> 33 SOL), real reserve 10 SOL.
  const buyers = ['B1111111111111111111111111111111111111', 'B2222222222222222222222222222222222222', 'B3333333333333333333333333333333333333', 'B4444444444444444444444444444444444444', 'B5555555555555555555555555555555555555', 'B6666666666666666666666666666666666666', 'B7777777777777777777777777777777777777'];
  const events = buyers.map((u, i) => tradeBatch(101 + i, MINT, u, true, 1.0, 33_000_000_000, 970_000_000_000_000, 10_000_000_000));
  const b1 = batch(1, 108, events);
  s.applyBatch(b1);
  const o1 = bot.onBatch(s, b1);
  assert.equal(o1.length, 1, `expected one buy, got ${o1.length}`);
  assert.equal(o1[0]?.side, 'buy');
  assert.equal(o1[0]?.mint, MINT);
  // Stake is 0.03 SOL but capped at 1% of the 10 SOL real reserve = 0.1 SOL, so 0.03 SOL.
  assert.equal((o1[0] as any).quote_lamports, 30_000_000n);
});

test('determinism: the same batch sequence yields byte-identical orders twice', () => {
  const run = () => {
    const bot = createStrategy(DEFAULT_PARAMS);
    const s = new BotState(hello());
    const b0 = batch(0, 100, [createBatch(100, MINT)]);
    s.applyBatch(b0);
    bot.onBatch(s, b0);
    const buyers = ['B1111111111111111111111111111111111111', 'B2222222222222222222222222222222222222', 'B3333333333333333333333333333333333333', 'B4444444444444444444444444444444444444', 'B5555555555555555555555555555555555555', 'B6666666666666666666666666666666666666', 'B7777777777777777777777777777777777777'];
    const events = buyers.map((u, i) => tradeBatch(101 + i, MINT, u, true, 1.0, 33_000_000_000, 970_000_000_000_000, 10_000_000_000));
    const b1 = batch(1, 108, events);
    s.applyBatch(b1);
    return bot.onBatch(s, b1);
  };
  const a = run();
  const b = run();
  const ser = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));
  assert.equal(ser(a), ser(b));
});

test('never more orders than the hello batch cap', () => {
  const bot = createStrategy(DEFAULT_PARAMS);
  const s = new BotState(hello());
  const b0 = batch(0, 100, [createBatch(100, MINT)]);
  s.applyBatch(b0);
  const o = bot.onBatch(s, b0);
  assert.ok(o.length <= 16);
});
