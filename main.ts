// Undervisited Radar: rank the Roblox games most likely to break out.
//
// Reads one snapshot per run from the input directory (/input/<id>.in, or
// $MAKEFUN_INPUT_DIR) and writes a ranked shortlist to the output directory
// (/output/<id>.out, or $MAKEFUN_OUTPUT_DIR): {"ranked": [ids]}, at most 10
// ids, every one a game with fewer than 25,000 total visits.
//
// Method (calibrated on the 12 public practice snapshots):
//  1. Week gate. The median log-slope of the established games (>= 25,000
//     visits) reveals the kind of week: about -0.024 in a week where nothing
//     breaks out, near 0 in a normal week, about +0.026 in a viral week.
//     Below -0.017 the answer is an empty list, which is the only answer
//     that scores in a no-breakout week.
//  2. Spike-proof series. Each game's daily series is cut at the first
//     one-day spike (a day jumping to more than 3x the day before and more
//     than 4x the median of the days before it): a spike and its decaying
//     tail say nothing about next month, and the tail must not inflate the
//     recent level or the trend.
//  3. Two-phase projection. The level is the median of the last 3 (cleaned)
//     days; the trend is a Theil-Sen log-slope blended with the recent
//     day-to-day growth. The level is projected 30 days forward growing at
//     that rate for D days and then holding flat, where D grows with the
//     game's staying power (favorites share and session length, z-scored
//     inside the snapshot): weak games stall early, sticky games keep
//     compounding. A game is picked when its projected total passes 90,000.
//  4. Young launches. A game at most 3 days old cannot show a trend, so a
//     young game with strong staying power (favorites share >= 0.045 and
//     sessions >= 8.5 minutes) is projected with a launch multiplier that
//     grows with the week's platform drift instead.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

const PICK_THRESHOLD = 90000;
const WEEK_GATE = -0.017;

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function mean(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function pstdev(xs: number[]): number {
  if (xs.length === 0) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length);
}

// Theil-Sen slope of a series already in log space: the median pairwise
// slope, robust to one or two wild days.
function theilSen(ys: number[]): number {
  if (ys.length < 3) return 0;
  const slopes: number[] = [];
  for (let i = 0; i < ys.length; i++) {
    for (let j = i + 1; j < ys.length; j++) {
      slopes.push((ys[j] - ys[i]) / (j - i));
    }
  }
  return median(slopes);
}

// Drop the pre-release zeros, then cut the series at the first spike jump.
function cleanSeries(daily: number[]): number[] {
  const seg: number[] = [];
  let started = false;
  for (const v of daily) {
    if (!started && v === 0) continue;
    started = true;
    seg.push(v);
  }
  for (let i = 1; i < seg.length; i++) {
    const prev = seg[i - 1];
    if (prev > 0 && seg[i] > 3 * prev && seg[i] > 4 * median(seg.slice(0, i))) {
      return seg.slice(0, i);
    }
  }
  return seg;
}

function logSeries(seg: number[]): number[] {
  return seg.map((x) => Math.log(Math.max(1, x)));
}

function rankGames(games: Game[]): string[] {
  const established = games.filter((g) => g.visits >= 25000);
  const eligible = games.filter((g) => g.visits < 25000);
  if (eligible.length === 0) return [];

  // The kind of week, from the established games' median trend.
  const weekSlope =
    established.length === 0
      ? 0
      : median(established.map((g) => theilSen(logSeries(cleanSeries(g.daily_visits)))));
  if (weekSlope < WEEK_GATE) return [];

  const favShares = eligible.map((g) => g.favorites / Math.max(1, g.visits));
  const sessions = eligible.map((g) => g.avg_session_min);
  const favMean = mean(favShares);
  const favSd = pstdev(favShares) || 0.03;
  const sessMean = mean(sessions);
  const sessSd = pstdev(sessions) || 7;

  const scored: { id: string; proj: number }[] = [];
  for (let gi = 0; gi < eligible.length; gi++) {
    const g = eligible[gi];
    const seg = cleanSeries(g.daily_visits);
    const n = seg.length;
    if (n === 0) continue;
    const base = median(seg.slice(-3));
    const ys = logSeries(seg);
    const fullSlope = theilSen(ys);
    const steps: number[] = [];
    for (let i = 0; i + 1 < ys.length; i++) steps.push(ys[i + 1] - ys[i]);
    const recentSlope = steps.length === 0 ? 0 : median(steps.slice(-6));
    let slope = n >= 4 ? 0.55 * fullSlope + 0.45 * recentSlope : 0.5 * fullSlope;
    if (n >= 5 && recentSlope < -0.05) slope = Math.min(slope, 0);
    const cap = n >= 10 ? 1.22 : n >= 6 ? 1.18 : n >= 4 ? 1.12 : 1.06;
    const rate = Math.max(0.96, Math.min(Math.exp(slope), cap));

    const fav = favShares[gi];
    const qz =
      ((fav - favMean) / favSd + (g.avg_session_min - sessMean) / sessSd) / 2;
    const quality = Math.max(0.55, Math.min(1.55, 1 + 0.25 * qz));

    // Grow at `rate` for D days (D rises with staying power), then hold.
    const days = Math.round(12 + 5 * Math.max(-1, Math.min(2, qz)));
    let level = 1;
    let sum = 0;
    for (let t = 1; t <= 30; t++) {
      if (t <= days) level *= rate;
      sum += level;
    }
    let proj = g.visits + base * sum * quality;

    // Young launch with real staying power: project the launch instead.
    // The age cap matters: an old game can also show only 3 non-zero days
    // (a relaunch burst or a dying spike), and that is not a launch.
    const youngSticky =
      n <= 3 && g.days_since_release <= 7 && fav >= 0.045 && g.avg_session_min >= 8.5;
    if (youngSticky) {
      const mult = weekSlope > 0.015 ? 180 : weekSlope > -0.005 ? 130 : 110;
      const youngProj =
        g.visits + base * mult * (0.75 + 0.25 * Math.max(0, qz));
      if (youngProj > proj) proj = youngProj;
    }
    scored.push({ id: g.id, proj });
  }

  scored.sort((a, b) => b.proj - a.proj || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return scored
    .filter((s) => s.proj >= PICK_THRESHOLD)
    .slice(0, 10)
    .map((s) => s.id);
}

function parseGames(text: string): Game[] {
  const data = JSON.parse(text) as { games?: unknown[] };
  const out: Game[] = [];
  for (const raw of data.games ?? []) {
    const g = raw as Record<string, unknown>;
    if (typeof g.id !== "string") continue;
    out.push({
      id: g.id,
      visits: Number(g.visits) || 0,
      favorites: Number(g.favorites) || 0,
      avg_session_min: Number(g.avg_session_min) || 0,
      days_since_release: Number(g.days_since_release) || 0,
      daily_visits: Array.isArray(g.daily_visits)
        ? g.daily_visits.map((x) => Number(x) || 0)
        : [],
    });
  }
  return out;
}

function main(): void {
  const argIn = process.argv[2];
  const argOut = process.argv[3];
  if (argIn && argOut) {
    const games = parseGames(readFileSync(argIn, "utf8"));
    writeFileSync(argOut, JSON.stringify({ ranked: rankGames(games) }) + "\n");
    return;
  }
  const inDir =
    process.env.MAKEFUN_INPUT_DIR ??
    (existsSync("/input") ? "/input" : "input");
  const outDir =
    process.env.MAKEFUN_OUTPUT_DIR ??
    (existsSync("/output") ? "/output" : "output");
  let names: string[] = [];
  try {
    names = readdirSync(inDir).filter((f) => f.endsWith(".in")).sort();
  } catch {
    names = [];
  }
  mkdirSync(outDir, { recursive: true });
  for (const name of names) {
    const games = parseGames(readFileSync(join(inDir, name), "utf8"));
    const outName = name.slice(0, -3) + ".out";
    writeFileSync(
      join(outDir, outName),
      JSON.stringify({ ranked: rankGames(games) }) + "\n",
    );
  }
}

main();
