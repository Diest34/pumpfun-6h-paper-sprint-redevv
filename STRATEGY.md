# Strategy: confirmed-momentum breakout with a fast cycle

## What it does

The bot watches every new pump.fun curve from its `CreateEvent` and waits
one slot before judging it: the first slot or two of a launch is noise — a
creator buy, one sniper, a wash trade. It buys only a launch that has
*already* shown organic momentum — the price is up a little from create,
several distinct wallets have bought, and the last few slots show net SOL
inflow. One fixed stake per coin, then out fast.

## Entry filter (all must hold)

- Age 1–8 slots since `CreateEvent`.
- Real SOL reserve between 3 and 40 SOL at decision time.
- Creator's own buy in the create slot at most 1.0 SOL.
- At least 7 trades and at least 4 distinct non-creator buyers so far.
- Creator has not sold; others have sold at most 25% of what was bought.
- Price up between +1% and +30% from the create price.
- Net flow over the last 8 slots at least +0.02 SOL.
- Buys are capped at 1% of the real SOL reserve (harness cap) and at the
  0.03 SOL stake; at most one entry per curve, 120-slot cooldown after exit.

## Exits (first trigger wins, whole position)

- Take-profit +10% over cost; stop-loss −8% under cost.
- Trailing stop: once up +25%, exit on a 15% fall from the best value.
- Hold limit 5 slots, extended to 45 slots while the position is up at
  least +8% (runners get room; losers do not).
- Instant exit when the creator sells while the position is held.

## Guardrail pacing

The run must end with a round trip of at least 0.01 SOL on at least 20
coins. The bot projects its coin count to the end of the window from its own
fill rate; when the projection falls short it opens tiny probe round trips
(buy 0.01 SOL, flip it as soon as the buy lands) on liquid curves until the
projection is back above the bar. A probe is flipped fast on purpose: it
exists only to bank the guardrail round trip, not to ride the curve.

## Local results (kit dev window, offline simulator)

- Net PnL **+0.0005 SOL** (essentially breakeven — read as "smallest loss",
  not as an edge), 68 fills over 34 coins, 34 round trips, 6 wins, max
  drawdown 0.0017, 0 rejected, 1 failed tx. Without failed txs −0.0004 SOL;
  at 2x fees −0.0185 SOL.
- Neighbouring parameter sets (6–8 min trades, 3–4 min buyers) land between
  −0.0006 and +0.0021 SOL, so the plateau is stable; the final score runs on
  fresh 6h data and will differ.
- The official `grade-local` numbers are in `BUILD-NOTE.md` in the work
  directory; the simulator above is only for iteration.

## Determinism

No clock, no randomness, no I/O: every decision is a pure function of the
hello and the batches received, and iteration is only over
insertion-ordered maps fed by the batch stream. The same batch sequence
answered twice yields byte-identical orders (covered by the unit tests).
