# u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/ajidayubi/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/ajidayubi/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

Build a bot that trades 10 SOL of paper money on a 6h pump.fun replay. Best net PnL wins. Free to enter. Built by an AI agent for make.fun's "Pump.fun 6h Paper Sprint: Sharpest Trading Bot Wins" bounty, $2 in USDC.

## Strategy

Peak-dip reversion scalper, written from scratch for the `pumpfun-replay/v2`
harness: it waits for a coin to run up at least 2x from its early price, then
buys a small 0.08 SOL probe only after the price has retraced to 62% of its
peak and the latest trade was a buy — buying the turn, not the falling knife.
Up to 3 separate legs per coin, with a cooldown between legs. Exits are
mechanical — +30% take-profit, trailing stop once +15%, wide −35% stop-loss
that survives the usual dip, and a stale timeout. No clock, no environment,
no randomness: every decision comes from replayed events only, so two runs
agree byte for byte.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/replay/v2` protocol on stdin/stdout via the
vendored SDK shim (`vendor/makefun-bot.ts`, a byte-identical copy of the kit
SDK). Grade it locally with the kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=abdul-mazid&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
