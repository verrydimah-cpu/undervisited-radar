# undervisited-radar

[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/verrydimah-cpu/undervisited-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/verrydimah-cpu/undervisited-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

## Undervisited Radar

An offline Node 22 program (`main.ts`) that reads one Roblox snapshot per run from `/input/<id>.in` (or `$MAKEFUN_INPUT_DIR`) and writes a ranked shortlist of at most 10 game ids to `/output/<id>.out` (or `$MAKEFUN_OUTPUT_DIR`): the games under 25,000 visits it expects to pass 100,000 visits within the next 30 days, likeliest first.

Approach, calibrated on the 12 public practice snapshots (11 of 13 public examples pass, including an empty list on every no-breakout week and the sponsor example exactly):

- **Week gate** — the median Theil–Sen log-slope of the established games reveals the kind of week (about −0.024 when nothing breaks out, ~0 normal, +0.026 viral); below −0.017 the program answers an empty list.
- **Spike-proofing** — each daily series is cut at the first one-day spike (a jump over 3× the previous day and 4× the prior median), so a spike and its decaying tail cannot fake momentum.
- **Two-phase projection** — a robust recent level (median of the last 3 cleaned days) is projected 30 days forward, growing at a blended Theil–Sen/recent trend for D days and then holding flat; D and a quality multiplier rise with staying power (favorites share and session length, z-scored per snapshot), so sticky games compound longer than weak ones. Games projected past 90,000 total visits are picked, strongest first.
- **Young launches** — games at most 3 days old with strong staying power get a launch projection whose multiplier grows with the week's platform drift.

## Run it

```sh
node main.ts            # reads /input/*.in, writes /output/*.out
node main.ts in.in out.out
```
