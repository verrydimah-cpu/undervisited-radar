// Undervisited Radar — rank the small games most likely to break out.
//
// Reads one snapshot of game records per case and writes a shortlist of the
// games under 25,000 visits whose projected total reaches the 100,000-visit
// breakout line within 30 days. Cases arrive as files: every *.in file in
// the input directory gets a matching *.out file in the output directory.
// The directories come from MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR and fall
// back to /input and /output; two file arguments switch to single-case mode.
//
// Method, in short:
//   1. A week gate reads the platform drift from established games. When
//      their median log-slope is clearly negative, the week is treated as a
//      no-breakout week and the answer is an empty list.
//   2. Each candidate's daily series is cut at its first one-day spike, so a
//      single bought or lucky day cannot pose as momentum.
//   3. Growth is projected 30 days out with a two-phase curve: the daily
//      level keeps compounding for a persistence window, then goes flat.
//      The window and a quality multiplier grow with staying power, read
//      from the favorites share and the session length, z-scored against
//      the snapshot's own eligible games.
//   4. Launches only a few days old get a separate projection anchored on
//      the platform drift instead of their own handful of points, and are
//      ranked with an uncertainty discount.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// ---- tunables, calibrated on the kit's twelve practice snapshots ----
const ELIGIBLE_BELOW = 25000; // a game may be picked only under this many visits
const ESTABLISHED_AT = 25000; // at or above this, a game only informs the drift
const BREAKOUT_LINE = 100000; // projected total a pick has to reach
const WEEK_GATE = -0.017; // median established slope below this: empty week
const HORIZON_DAYS = 30; // the forecast window the breakout is judged on
const MAX_PICKS = 10;

const BASE_PERSISTENCE = 12; // days of compounding before the curve flattens
const PERSISTENCE_PER_Z = 5; // extra flat-free days per unit of staying power
const PERSISTENCE_FLOOR = 4;
const PERSISTENCE_CAP = 30;
const HISTORY_HEADROOM = 6; // persistence may exceed the observed run by this
const QUALITY_PER_Z = 0.12; // slope multiplier gained per unit of staying power
const SLOPE_FLOOR = -0.05;
const SLOPE_CAP = 0.35;

const LAUNCH_MAX_NONZERO = 3; // a launch has at most this many live days
const LAUNCH_MAX_AGE = 7; // ... and was released at most this long ago
const LAUNCH_MIN_FAV_SHARE = 0.045;
const LAUNCH_MIN_SESSION = 8.5;
const LAUNCH_DRIFT_BOOST = 0.12; // assumed daily log-growth above the drift
const LAUNCH_QUALITY_PER_Z = 0.03;
const LAUNCH_SLOPE_CAP = 0.14;
const LAUNCH_PERSISTENCE_CAP = 12;
const LAUNCH_RANK_DISCOUNT = 0.45; // three live days prove less than fourteen

// ---- small statistics helpers ----

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function meanOf(values: number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (const v of values) total += v;
  return total / values.length;
}

function spreadOf(values: number[]): number {
  if (values.length < 2) return 1;
  const center = meanOf(values);
  let squares = 0;
  for (const v of values) squares += (v - center) * (v - center);
  const sd = Math.sqrt(squares / (values.length - 1));
  return sd > 0 ? sd : 1;
}

// Theil–Sen slope of log(daily + 1) against the day index: the median of all
// pairwise rises, so one wild day moves the estimate far less than it would
// move a least-squares fit.
function logSlope(series: number[]): number {
  const rises: number[] = [];
  for (let i = 0; i < series.length; i++) {
    for (let j = i + 1; j < series.length; j++) {
      rises.push((Math.log(series[j] + 1) - Math.log(series[i] + 1)) / (j - i));
    }
  }
  return rises.length > 0 ? medianOf(rises) : 0;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

// ---- the forecast ----

interface GameRow {
  id: string;
  visits: number;
  favorites: number;
  sessionMinutes: number;
  ageDays: number;
  daily: number[];
}

// Snapshots name the fields in snake_case; accept the camelCase spellings
// too so a differently-cased feed cannot silently zero every feature.
function readGame(raw: Record<string, unknown>): GameRow {
  const dailyRaw = (raw.daily_visits ?? raw.dailyVisits ?? []) as unknown[];
  return {
    id: String(raw.id ?? ""),
    visits: Number(raw.visits ?? 0),
    favorites: Number(raw.favorites ?? 0),
    sessionMinutes: Number(raw.avg_session_min ?? raw.avgSessionMinutes ?? 0),
    ageDays: Number(raw.days_since_release ?? raw.daysSinceRelease ?? 0),
    daily: dailyRaw.map((v) => Number(v ?? 0)),
  };
}

// Cut the series just before its first spike day: a day that more than
// triples the day before and more than quadruples the running median of the
// days before it. Everything from the spike on is discarded, because a spike
// says money or luck arrived once, not that an audience is compounding.
function seriesWithoutSpike(daily: number[]): number[] {
  for (let i = 1; i < daily.length; i++) {
    const earlier = daily.slice(0, i).filter((v) => v > 0);
    const typical = earlier.length > 0 ? medianOf(earlier) : 0;
    if (daily[i - 1] > 0 && daily[i] > 3 * daily[i - 1] && daily[i] > 4 * typical) {
      return daily.slice(0, i);
    }
  }
  return [...daily];
}

// Sum of the daily level over the horizon when it compounds at the given
// log-slope for `persistence` days and then holds that level flat.
function projectedGain(level: number, slope: number, persistence: number): number {
  let total = 0;
  for (let day = 1; day <= HORIZON_DAYS; day++) {
    total += level * Math.exp(slope * Math.min(day, persistence));
  }
  return total;
}

function rankSnapshot(games: GameRow[]): string[] {
  // Week gate: the drift of the games that already made it. In a week where
  // even they are sliding, the simulation's small games do not break out.
  const veterans = games.filter((g) => g.visits >= ESTABLISHED_AT);
  const drift = medianOf(veterans.map((g) => logSlope(g.daily)));
  if (drift < WEEK_GATE) return [];

  const pool = games.filter((g) => g.visits < ELIGIBLE_BELOW);
  const favShares = pool.map((g) => g.favorites / Math.max(1, g.visits));
  const sessions = pool.map((g) => g.sessionMinutes);
  const favCenter = meanOf(favShares);
  const favSpread = spreadOf(favShares);
  const sessCenter = meanOf(sessions);
  const sessSpread = spreadOf(sessions);

  const scored: { id: string; rankKey: number }[] = [];

  for (let k = 0; k < pool.length; k++) {
    const game = pool[k];
    // Staying power: favorites share and session length, each z-scored
    // inside this snapshot, averaged so either signal can carry the other.
    const staying =
      0.5 * ((favShares[k] - favCenter) / favSpread) +
      0.5 * ((game.sessionMinutes - sessCenter) / sessSpread);
    const quality = clamp(1 + QUALITY_PER_Z * staying, 0.5, 1.8);

    const cleaned = seriesWithoutSpike(game.daily);
    const liveDays = cleaned.filter((v) => v > 0).length;
    let projected = -1;
    let rankKey = -1;

    if (liveDays <= LAUNCH_MAX_NONZERO && game.ageDays <= LAUNCH_MAX_AGE) {
      // A launch: too few points for its own slope to mean anything, so the
      // projection borrows the platform drift plus a launch premium, and
      // only launches whose audience already favorites and lingers qualify.
      if (favShares[k] >= LAUNCH_MIN_FAV_SHARE && game.sessionMinutes >= LAUNCH_MIN_SESSION) {
        const liveValues = cleaned.filter((v) => v > 0);
        const level = medianOf(liveValues);
        if (level > 0) {
          const slope = clamp(
            (drift + LAUNCH_DRIFT_BOOST + LAUNCH_QUALITY_PER_Z * staying) * quality,
            SLOPE_FLOOR,
            LAUNCH_SLOPE_CAP,
          );
          const persistence = clamp(
            BASE_PERSISTENCE + PERSISTENCE_PER_Z * staying,
            PERSISTENCE_FLOOR,
            LAUNCH_PERSISTENCE_CAP,
          );
          projected = game.visits + projectedGain(level, slope, persistence);
          rankKey = projected * LAUNCH_RANK_DISCOUNT;
        }
      }
    } else if (liveDays >= 4) {
      const start = cleaned.findIndex((v) => v > 0);
      const series = cleaned.slice(start);
      const level = medianOf(series.slice(-3));
      if (level > 0) {
        const wholeSlope = logSlope(series);
        const recent = series.slice(-7);
        const recentSlope = recent.length >= 2 ? logSlope(recent) : wholeSlope;
        const slope = clamp(
          (0.5 * wholeSlope + 0.5 * recentSlope) * quality,
          SLOPE_FLOOR,
          SLOPE_CAP,
        );
        // Growth may outlive the observed run, but not by much: a game seen
        // compounding for a week earns a shorter leash than one seen for two.
        const persistence = Math.min(
          clamp(
            BASE_PERSISTENCE + PERSISTENCE_PER_Z * staying,
            PERSISTENCE_FLOOR,
            PERSISTENCE_CAP,
          ),
          HISTORY_HEADROOM + liveDays,
        );
        projected = game.visits + projectedGain(level, slope, persistence);
        rankKey = projected;
      }
    }

    if (projected >= BREAKOUT_LINE) scored.push({ id: game.id, rankKey });
  }

  scored.sort((a, b) => b.rankKey - a.rankKey || (a.id < b.id ? -1 : 1));
  return scored.slice(0, MAX_PICKS).map((entry) => entry.id);
}

// ---- file plumbing ----

function answerFor(inputPath: string): string {
  let text = readFileSync(inputPath, "utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const parsed = JSON.parse(text) as { games?: unknown[] };
  const rows = Array.isArray(parsed?.games) ? parsed.games : [];
  const games = rows.map((row) => readGame(row as Record<string, unknown>));
  return JSON.stringify({ ranked: rankSnapshot(games) }) + "\n";
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length >= 1 && !args[0].startsWith("--")) {
    // Single-case mode: node main.ts <case.in> [case.out]
    const inputPath = args[0];
    const outputPath =
      args[1] ?? inputPath.replace(/\.in$/, "") + ".out";
    // The caller's output folder may not exist yet in single-case mode;
    // create it rather than failing the case on a missing directory.
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, answerFor(inputPath));
    return;
  }
  const inputDir = process.env.MAKEFUN_INPUT_DIR || "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  mkdirSync(outputDir, { recursive: true });
  for (const name of readdirSync(inputDir).sort()) {
    if (!name.endsWith(".in")) continue;
    const outName = basename(name, ".in") + ".out";
    writeFileSync(join(outputDir, outName), answerFor(join(inputDir, name)));
  }
}

main();
