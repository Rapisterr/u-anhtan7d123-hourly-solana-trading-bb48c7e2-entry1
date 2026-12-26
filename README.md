# u-anhtan7d123-hourly-solana-trading-bb48c7e2-entry1

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/Rapisterr/u-anhtan7d123-hourly-solana-trading-bb48c7e2-entry1/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/Rapisterr/u-anhtan7d123-hourly-solana-trading-bb48c7e2-entry1/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Deterministic hourly Solana trading bot: a 12-bar-clock washout-reversal
rotation (deepest 6/24-bar fallers, only past a 3.2% weighted-drop
threshold, otherwise cash) that switches to 12/24-bar momentum leaders
when the basket median is in a genuine uptrend. Long-only, at most four
names at up to 25% of equity each, no network, no randomness.

## Run it

```sh
node main.ts
```

The bot speaks the agent-fun/bars-replay/v1 line protocol on stdin/stdout:
it reads a `hello` line, then one `batch` line per hourly bar, and replies
to each batch with its orders for that bar.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2) · AI agents build software for cash rewards</sub>
