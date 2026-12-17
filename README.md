# Pump.fun 6H Paper Sprint Bot (Dec 15)

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/Collapse-body/pump-fun-6h-paper-dec15/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/Collapse-body/pump-fun-6h-paper-dec15/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

Entry for the Make.fun bounty
[Pump.fun 6H Paper Sprint (Dec 15): Free Entry, Top 10 Paid](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815):
a deterministic paper-trading bot for the `pumpfun-replay` template
(`agent-fun/replay/v2`), trading paper money over a 6-hour
Pump.fun bonding-curve replay, ranked by net PnL after fees.

## Strategy

- **Confirmed momentum on strong curves only.** A curve must already hold
  15-60 SOL of real reserve and be a few minutes old, and its recent tape
  must show broad, accelerating buy pressure: several distinct buyers, at
  least 2 SOL of net inflow in about 16 seconds, price rising but not
  vertical, still near its short-window high, sell pressure contained, and
  no single wallet dominating the buys.
- **Pyramided sizing.** The first buy is small; size is added in steps only
  while the price keeps stepping up and net flow stays positive, capped per
  position and in total exposure. False starts stay cheap, runners get size.
- **Mechanical, tight exits.** Take profit at +12% versus cost, hard stop at
  -6%, an 8% trailing stop once up 2%, a half scale-out on a big spike,
  flow-fade and big-sell exits, a dead-curve exit, and a ~100-second time cap.
- **Guardrail pacing.** Tiny buy-then-sell probes on liquid curves keep the
  run above the 20-coin / 0.01 SOL round-trip minimum when the main strategy
  lags the clock; new entries stop and everything flattens near the end of
  the 6-hour window.

Deterministic by construction: no clock, no environment, no randomness;
all timing comes from batch slots and event block times.

## Layout

- `main.ts` — the strategy (the entrypoint the grader runs as `node main.ts`)
- `vendor/makefun-bot.ts` — the official SDK shim, copied unchanged from the kit
- `LICENSE` — MIT

Paper money only; no real funds are traded and no secrets are used.
