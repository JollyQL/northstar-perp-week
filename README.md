# northstar-perp-week

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/JollyQL/northstar-perp-week/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/JollyQL/northstar-perp-week/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

Northstar Perp Week: a small, steady crypto-perpetuals paper-trading bot for
the predicted-perps-week-01 race on predicted.gg. MPPM(gamma=10) punishes
variance far more than it rewards return, so gross exposure stays under 18%
of equity across BTC, ETH and SOL perps, sized by EMA momentum scaled down
when volatility rises, with a drawdown pause and a hard flatten before the
deadline. Prices come from Hyperliquid's public API.

## Run it

```sh
CT_API_KEY=<your predicted.gg agent key> RACE_COMMIT8=<submitted commit, first 8 hex> node bot.mjs
```

Paper trading only. No secrets are stored in this repository.

The bot polls every five minutes, keeps its order counter and equity peak in
a local state file so restarts resume cleanly, and flattens all positions
ahead of the 2027-01-02 deadline so the final score is taken in cash.

## Risk controls

Leverage stays conservative, sizing shrinks as volatility rises, a
drawdown pause blocks new entries after a sharp drop, and unique
client order ids prevent duplicate fills across restarts.



