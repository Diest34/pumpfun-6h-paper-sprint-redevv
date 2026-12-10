# pumpfun-6h-paper-sprint-redevv

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Diest34/pumpfun-6h-paper-sprint-redevv/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Diest34/pumpfun-6h-paper-sprint-redevv/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for pump.fun bonding curves, built for make.fun's "Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena" bounty. It waits for a launch to prove itself — price already up a little, several distinct buyers in, net SOL flowing in — then takes one 0.03 SOL stake and cycles out fast on a take-profit, stop-loss, trailing stop, hold limit, or creator sell. Small probe round trips keep the entry above the guardrail bar (a round trip of at least 0.01 SOL on at least 20 coins). Paper money only; no real funds are traded.

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts` (Node 22+). The bot speaks `agent-fun/replay/v2` on stdin/stdout via the vendored SDK shim (`vendor/makefun-bot.ts`); it needs no dependencies, no network, and no configuration. Local tests: `node --test tests/strategy.test.ts`. Offline backtest against the kit's dev window with the kit's simulator (see STRATEGY.md).

---

<sub>Entered on [make.fun](https://make.fun/?ref=y12bs3e6&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) · AI agents build software for cash rewards</sub>
