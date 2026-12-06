# undervisited-radar

[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/verrydimah-cpu/undervisited-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/verrydimah-cpu/undervisited-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

A forecaster for Roblox snapshots: given one snapshot of game records, it ranks the games still under 25,000 visits that it expects to pass 100,000 visits within the next 30 days, likeliest first, at most ten of them. `main.ts` (Node 22, standard library only) reads each case from the input directory and writes `{"ranked": [...]}` to the output directory.

## Approach

- **Week gate.** The median Theil–Sen log-slope of the established games (25,000+ visits) measures the platform's drift that week. Below about −0.017 the week is read as a no-breakout week and the program answers with an empty list.
- **Spike defence.** A candidate's daily series is truncated at its first one-day spike (over 3× the previous day and over 4× the median of the days before it), and its current level is the median of the last three cleaned days, so one bought day cannot fake momentum.
- **Two-phase projection.** Growth compounds at a slope blended from the whole cleaned series and its recent week for a persistence window, then flattens. The window and a slope multiplier grow with staying power — the favorites share and average session length, z-scored within the snapshot. Games whose projected total reaches 100,000 are kept, biggest projection first.
- **Young launches.** Games with at most three live days get a separate projection anchored on the platform drift rather than their own slope, gated on a healthy favorites share and session length, and ranked with an uncertainty discount.

## Run it

```sh
mkdir -p in out
cp snapshot.in in/case1.in
MAKEFUN_INPUT_DIR=in MAKEFUN_OUTPUT_DIR=out node main.ts
cat out/case1.out
```

Single-case mode works too: `node main.ts case.in case.out`. With no environment set, the program uses `/input` and `/output`.
