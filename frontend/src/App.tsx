import { useEffect, useMemo, useRef, useState } from "react";
import type { BreakoutStatus, BundleStock, RefreshStatus, ScreenerCriteria, Stock, MarketIndex } from "./types";
import { fetchBundle } from "./api";
import { loadCachedBundle, saveCachedBundle } from "./cache";
import { screenLocal } from "./screen";
import { RangeFilterButton, type RangeField } from "./RangeFilter";
import { SelectFilterButton } from "./SelectFilter";
import { getJSONCookie, setJSONCookie } from "./cookies";
import { FIELD_INFO, COLUMN_GROUPS, FILTER_GROUPS, GROUP_ORDER, GROUP_LABELS, type Group } from "./definitions";
import "./App.css";

const CRORE = 1e7;

const MARKET_CAP_FIELDS: RangeField[] = [
  { criteriaKey: "min_market_cap", label: "Min", defaultValue: 1000, suffix: " Cr", toStored: (v) => v * CRORE, fromStored: (v) => v / CRORE },
  { criteriaKey: "max_market_cap", label: "Max", defaultValue: 50000, suffix: " Cr", toStored: (v) => v * CRORE, fromStored: (v) => v / CRORE },
];

const VOLUME_FIELDS: RangeField[] = [
  { criteriaKey: "min_volume", label: "Min", defaultValue: 100000 },
  { criteriaKey: "max_volume", label: "Max", defaultValue: 10000000 },
];

const PRICE_FIELDS: RangeField[] = [
  { criteriaKey: "min_price", label: "Min", defaultValue: 50, suffix: " ₹" },
  { criteriaKey: "max_price", label: "Max", defaultValue: 5000, suffix: " ₹" },
];

const PCT_FROM_HIGH_FIELDS: RangeField[] = [
  { criteriaKey: "pct_from_all_time_high_max", label: "Max % below ATH", defaultValue: 10, suffix: "%" },
  { criteriaKey: "pct_from_52_week_high_max", label: "Max % below 52W", defaultValue: 10, suffix: "%" },
];

const EXTENSION_FIELDS: RangeField[] = [
  { criteriaKey: "max_extension_pct", label: "Max Extension", defaultValue: 10, suffix: "%" },
];

const BREAKOUT_AGE_FIELDS: RangeField[] = [
  { criteriaKey: "max_breakout_age_weeks", label: "Max Age", defaultValue: 8, suffix: " wks" },
];

const LIQUIDITY_FIELDS: RangeField[] = [
  { criteriaKey: "min_avg_weekly_volume", label: "Min Avg Weekly Volume", defaultValue: 50000 },
  { criteriaKey: "min_breakout_volume_ratio", label: "Min Breakout Volume Ratio", defaultValue: 1.5, suffix: "x" },
];

const CONSOLIDATION_FIELDS: RangeField[] = [
  { criteriaKey: "min_consolidation_weeks", label: "Min Weeks", defaultValue: 5, suffix: " wks" },
  { criteriaKey: "max_consolidation_range_pct", label: "Max Range", defaultValue: 25, suffix: "%" },
];

const STOCK_AGE_FIELDS: RangeField[] = [
  { criteriaKey: "min_stock_age_days", label: "Min", defaultValue: 10, suffix: " wks", toStored: (v) => Math.round(v * 7), fromStored: (v) => v / 7 },
  { criteriaKey: "max_stock_age_days", label: "Max", defaultValue: 15, suffix: " yrs", toStored: (v) => Math.round(v * 365), fromStored: (v) => v / 365 },
];

const RESISTANCE_OPTIONS = [
  { value: "yes", label: "Resistance" },
  { value: "no", label: "No Resistance" },
];

const EXCHANGE_OPTIONS = [{ value: "NSE", label: "NSE" }];

const CAP_CATEGORY_OPTIONS = [
  { value: "Large", label: "Large" },
  { value: "Mid", label: "Mid" },
  { value: "Small", label: "Small" },
];

const fieldKeys = (fields: RangeField[]) => fields.map((f) => f.criteriaKey);

// Which criteria each filter button controls.
const FILTER_CRITERIA_KEYS: Record<string, (keyof ScreenerCriteria)[]> = {
  market_cap: fieldKeys(MARKET_CAP_FIELDS),
  resistance: ["resistance"],
  liquidity: fieldKeys(LIQUIDITY_FIELDS),
  consolidation: fieldKeys(CONSOLIDATION_FIELDS),
  extension: fieldKeys(EXTENSION_FIELDS),
  breakout_age: fieldKeys(BREAKOUT_AGE_FIELDS),
  pct_from_high: fieldKeys(PCT_FROM_HIGH_FIELDS),
  stock_age: fieldKeys(STOCK_AGE_FIELDS),
  volume: fieldKeys(VOLUME_FIELDS),
  price: fieldKeys(PRICE_FIELDS),
  exchange: ["exchange"],
  cap_category: ["cap_category"],
};

// Course presets, applied on first load: market cap floor/ceiling, breakout-volume liquidity
// threshold, and the IPO-base stock-age window.
const DEFAULT_CRITERIA: ScreenerCriteria = {
  basis: "ATH",
  new_all_time_high_this_week: true,
  min_market_cap: 1000 * CRORE,
  max_market_cap: 50000 * CRORE,
  min_avg_weekly_volume: 50000,
  min_breakout_volume_ratio: 1.5,
  min_stock_age_days: 70,
  max_stock_age_days: 5475,
  statuses: ["active"],  // course: only un-extended, un-ended breakouts are buyable
};

const fmtPrice = (v: number | null | undefined) =>
  v == null ? "" : v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtInt = (v: number | null | undefined) => (v == null ? "" : Math.round(v).toLocaleString("en-IN"));

const fmtCrore = (v: number | null | undefined) =>
  v == null ? "" : (v / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 0 }) + " Cr";

const fmtPct = (v: number | null | undefined) => (v == null ? "" : (v >= 0 ? "+" : "") + v.toFixed(2) + "%");

const fmtRatio = (v: number | null | undefined) => (v == null ? "" : v.toFixed(2) + "x");

const fmtDate = (v: string | null | undefined) => v ?? "";

const fmtBool = (v: boolean | null | undefined) => (v == null ? "" : v ? "Yes" : "No");

const fmtAge = (days: number | null | undefined) => {
  if (days == null) return "";
  if (days < 365) return `${Math.floor(days / 7)}w`;
  const years = Math.floor(days / 365);
  const months = Math.floor((days % 365) / 30);
  return months > 0 ? `${years}y ${months}mo` : `${years}y`;
};

type Column = {
  key: string;
  label: string;
  numeric: boolean;
  render: (s: Stock) => React.ReactNode;
  value: (s: Stock) => number | string | null;
  colorize?: boolean;
  colorClass?: (s: Stock) => string;
};

// Breakout lifecycle (docs/SPEC-breakout-lifecycle.md §8).
const STATUS_LABELS: Record<BreakoutStatus, string> = {
  active: "Active",
  extended: "Extended",
  basing: "Basing",
  ended: "Ended",
};
const STATUS_ORDER: BreakoutStatus[] = ["active", "basing", "extended", "ended"];
const STATUS_SORT_RANK: Record<BreakoutStatus, number> = { active: 4, basing: 3, extended: 2, ended: 1 };

const isPyramidBreak = (s: Stock) =>
  s.status === "active" && s.breakout_age_weeks === 0 && (s.consolidation_weeks ?? 0) >= 4;

function statusTooltip(s: Stock): string {
  switch (s.status) {
    case "active": {
      const base = `Buyable: broke out ${s.breakout_age_weeks ?? "?"}w ago, ${fmtPct(s.extension_pct) || "?"} above the level, no exit trigger yet.`;
      return isPyramidBreak(s)
        ? base + " Pyramid setup: this week broke a 4+ week box — course rule: add to your position if you hold it."
        : base;
    }
    case "extended":
      return `${fmtPct(s.extension_pct) || ">20%"} above the breakout level — course rule: let it go, don't chase. Becomes Active again if it pulls back to within 20% without hitting a stop.`;
    case "basing":
      return `No new high for a while; box ${fmtPrice(s.box_floor)}–${fmtPrice(s.box_high)} holding. A weekly close above ${fmtPrice(s.box_high)} is the pyramid/add-on trigger; a close below ${fmtPrice(s.box_floor)} dissolves the box.`;
    case "ended": {
      const [kind, date] = (s.status_reason ?? "").split(":");
      if (kind === "close_below_10w_ema") return `Closed below the 10-week EMA in the week of ${date} — the course's exit.`;
      if (kind === "hard_stop") return `Hit the 20% hard stoploss (week of ${date}).`;
      return "Breakout ended.";
    }
    default:
      return "No breakout event for this stock under the selected basis.";
  }
}

type ScoreCriterion = { label: string; met: boolean | null };

function scoreCriteria(s: Stock): ScoreCriterion[] {
  const pct = (v: number | null) => (v == null ? "no data" : v.toFixed(1) + "%");
  return [
    {
      label: `Tight base — range ${pct(s.consolidation_range_pct)} (want <15%)`,
      met: s.consolidation_range_pct != null ? s.consolidation_range_pct < 15 : null,
    },
    {
      label: `Proper base length — ${s.consolidation_weeks ?? "?"} wks (want ≥5)`,
      met: s.consolidation_weeks != null ? s.consolidation_weeks >= 5 : null,
    },
    {
      label: `Fresh breakout — ${s.breakout_age_weeks ?? "?"} wks old (want ≤4)`,
      met: s.breakout_age_weeks != null ? s.breakout_age_weeks <= 4 : null,
    },
    {
      label: `Strong breakout volume — ${s.breakout_volume_ratio != null ? s.breakout_volume_ratio.toFixed(1) + "x" : "no data"} (want ≥2x)`,
      met: s.breakout_volume_ratio != null ? s.breakout_volume_ratio >= 2.0 : null,
    },
    {
      label: "Volume dry-up before breakout",
      met: s.volume_dry_up,
    },
    {
      label: `Not extended — ${pct(s.extension_pct)} past breakout (want ≤10%)`,
      met: s.extension_pct != null ? s.extension_pct <= 10 : null,
    },
    {
      label: "Above 200D EMA (long-term uptrend)",
      met: s.current_price != null && s.ema_200d != null ? s.current_price > s.ema_200d : null,
    },
    {
      label: "Above 10W EMA (stoploss line intact)",
      met: s.weekly_close != null && s.ema_10w != null ? s.weekly_close >= s.ema_10w : null,
    },
  ];
}

const SCORE_MAX = scoreCriteria({} as Stock).length;

function scoreStock(s: Stock): number {
  return scoreCriteria(s).filter((c) => c.met === true).length;
}

function scoreTooltip(s: Stock): string {
  return scoreCriteria(s)
    .map((c) => (c.met === true ? "✓ " : c.met === false ? "✗ " : "– ") + c.label)
    .join("\n");
}

const scoreTone = (score: number) => (score >= 6 ? "high" : score >= 4 ? "mid" : "low");

// One pip per criterion, so a score reads as a meter before it reads as a number.
function ScoreMeter({ stock }: { stock: Stock }) {
  const score = scoreStock(stock);
  return (
    <span className={`score-meter ${scoreTone(score)}`} title={scoreTooltip(stock)}>
      <span className="score-pips" aria-hidden="true">
        {Array.from({ length: SCORE_MAX }, (_, i) => (
          <i key={i} className={i < score ? "on" : ""} />
        ))}
      </span>
      {score}/{SCORE_MAX}
    </span>
  );
}

// Weekly move as a heat pill: the bigger the move, the stronger the fill (full at 10%).
function MovePill({ pct }: { pct: number | null }) {
  if (pct == null) return null;
  const fill = Math.round(8 + Math.min(Math.abs(pct) / 10, 1) * 30);
  const color = pct >= 0 ? "var(--green)" : "var(--red)";
  return (
    <span className="move-pill" style={{ color, background: `color-mix(in srgb, ${color} ${fill}%, transparent)` }}>
      {fmtPct(pct)}
    </span>
  );
}

// Tile hues avoid green, red and amber, which carry meaning elsewhere.
const TILE_COLORS = ["#9d7bff", "#ff7ad9", "#5cb8ff", "#c58bff", "#7c9bff", "#f59be8"];

function StockTile({ symbol }: { symbol: string }) {
  let hash = 0;
  for (const ch of symbol) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const color = TILE_COLORS[hash % TILE_COLORS.length];
  return (
    <span className="stock-tile" aria-hidden="true" style={{ color, background: `color-mix(in srgb, ${color} 18%, transparent)` }}>
      {symbol.slice(0, 2)}
    </span>
  );
}

const isFreshBreakout = (s: Stock) => s.status === "active" && s.breakout_age_weeks === 0;

const chartUrl = (symbol: string) =>
  `https://in.tradingview.com/chart/966eATtq/?symbol=NSE%3A${encodeURIComponent(symbol)}`;

const COLUMNS: Column[] = [
  {
    key: "symbol",
    label: "Symbol",
    numeric: false,
    render: (s) => (
      <span className="symbol-cell">
        <StockTile symbol={s.symbol} />
        {s.symbol}
        {isFreshBreakout(s) && <span className="new-tag" title="Broke out this week">New</span>}
        {s.circuit_trap && (
          <span
            className="flag-badge flag-trap"
            title={`Circuit-stock trap: ${s.circuit_trap_weeks ?? "several"} straight weeks of ~5% gains on negligible volume. Course rule: do not buy.`}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
              <path
                d="M8 2.2L14.6 13.2H1.4L8 2.2Z M8 6.4V9.6 M8 11.4V11.9"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
        )}
        <a
          className="chart-link"
          href={chartUrl(s.symbol)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          aria-label={`Open ${s.symbol} chart on TradingView`}
          title="Open chart on TradingView"
        >
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <path
              d="M2 13.5V8.5M6 13.5V5M10 13.5V9.5M14 13.5V3.5M2 8.5L6 5L10 9.5L14 3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </a>
      </span>
    ),
    value: (s) => s.symbol,
  },
  { key: "exchange", label: "Exchange", numeric: false, render: (s) => s.exchange, value: (s) => s.exchange },
  { key: "name", label: "Name", numeric: false, render: (s) => <span className="name-cell" title={s.name}>{s.name}</span>, value: (s) => s.name },
  { key: "current_price", label: "Price", numeric: true, render: (s) => fmtPrice(s.current_price), value: (s) => s.current_price },
  { key: "current_volume", label: "Volume", numeric: true, render: (s) => fmtInt(s.current_volume), value: (s) => s.current_volume },
  { key: "market_cap", label: "Market Cap", numeric: true, render: (s) => fmtCrore(s.market_cap), value: (s) => s.market_cap },
  { key: "all_time_high", label: "All-Time High", numeric: true, render: (s) => fmtPrice(s.all_time_high), value: (s) => s.all_time_high },
  { key: "week_52_high", label: "52-Week High", numeric: true, render: (s) => fmtPrice(s.week_52_high), value: (s) => s.week_52_high },
  { key: "weekly_close", label: "Weekly Close", numeric: true, render: (s) => fmtPrice(s.weekly_close), value: (s) => s.weekly_close },
  { key: "weekly_volume", label: "Weekly Volume", numeric: true, render: (s) => fmtInt(s.weekly_volume), value: (s) => s.weekly_volume },
  { key: "weekly_pct_change", label: "Weekly % Chg", numeric: true, render: (s) => <MovePill pct={s.weekly_pct_change} />, value: (s) => s.weekly_pct_change },
  { key: "ema_21d", label: "21D EMA", numeric: true, render: (s) => fmtPrice(s.ema_21d), value: (s) => s.ema_21d },
  { key: "ema_50d", label: "50D EMA", numeric: true, render: (s) => fmtPrice(s.ema_50d), value: (s) => s.ema_50d },
  { key: "ema_200d", label: "200D EMA", numeric: true, render: (s) => fmtPrice(s.ema_200d), value: (s) => s.ema_200d },
  {
    key: "ema_10w",
    label: "10W EMA",
    numeric: true,
    render: (s) => fmtPrice(s.ema_10w),
    value: (s) => s.ema_10w,
    colorClass: (s) =>
      s.weekly_close != null && s.ema_10w != null ? (s.weekly_close >= s.ema_10w ? "" : "negative") : "",
  },
  { key: "breakout_count", label: "Breakout #", numeric: true, render: (s) => fmtInt(s.breakout_count), value: (s) => s.breakout_count },
  { key: "breakout_week", label: "Breakout Week", numeric: true, render: (s) => fmtDate(s.breakout_week), value: (s) => s.breakout_week },
  { key: "breakout_level", label: "Breakout Level", numeric: true, render: (s) => fmtPrice(s.breakout_level), value: (s) => s.breakout_level },
  { key: "consolidation_weeks", label: "Cons. Weeks", numeric: true, render: (s) => fmtInt(s.consolidation_weeks), value: (s) => s.consolidation_weeks },
  { key: "consolidation_range_pct", label: "Cons. Range %", numeric: true, render: (s) => fmtPct(s.consolidation_range_pct), value: (s) => s.consolidation_range_pct },
  { key: "extension_pct", label: "Extension %", numeric: true, render: (s) => fmtPct(s.extension_pct), value: (s) => s.extension_pct,
    // Further past the level is riskier, not better: amber once it fails the score's <=10% test.
    colorClass: (s) => (s.extension_pct == null ? "" : s.extension_pct < 0 ? "negative" : s.extension_pct > 10 ? "warning" : "") },
  { key: "breakout_age_weeks", label: "Breakout Age", numeric: true, render: (s) => (s.breakout_age_weeks == null ? "" : s.breakout_age_weeks === 0 ? "This wk" : `${s.breakout_age_weeks}w`), value: (s) => s.breakout_age_weeks },
  { key: "avg_weekly_volume", label: "Avg Weekly Vol", numeric: true, render: (s) => fmtInt(s.avg_weekly_volume), value: (s) => s.avg_weekly_volume },
  {
    key: "breakout_volume_ratio",
    label: "Vol Ratio",
    numeric: true,
    render: (s) => fmtRatio(s.breakout_volume_ratio),
    value: (s) => s.breakout_volume_ratio,
    colorClass: (s) => {
      if (s.breakout_volume_ratio == null) return "";
      return s.breakout_volume_ratio >= 2.0 ? "positive" : s.breakout_volume_ratio < 1.5 ? "negative" : "";
    },
  },
  {
    key: "volume_dry_up",
    label: "Vol Dry-Up",
    numeric: false,
    render: (s) => fmtBool(s.volume_dry_up),
    value: (s) => fmtBool(s.volume_dry_up),
    colorClass: (s) => (s.volume_dry_up === true ? "positive" : ""),
  },
  {
    key: "ema_trend",
    label: "Trend",
    numeric: true,
    render: (s) => {
      const dot = (above: boolean | null) => (
        <span style={{ color: above ? "var(--green)" : "var(--text-dim)" }}>●</span>
      );
      const a21 = s.current_price != null && s.ema_21d != null ? s.current_price >= s.ema_21d : null;
      const a50 = s.current_price != null && s.ema_50d != null ? s.current_price >= s.ema_50d : null;
      const a200 = s.current_price != null && s.ema_200d != null ? s.current_price >= s.ema_200d : null;
      return <span style={{ letterSpacing: "3px" }}>{dot(a21)}{dot(a50)}{dot(a200)}</span>;
    },
    value: (s) => {
      let n = 0;
      if (s.current_price != null && s.ema_21d != null && s.current_price >= s.ema_21d) n++;
      if (s.current_price != null && s.ema_50d != null && s.current_price >= s.ema_50d) n++;
      if (s.current_price != null && s.ema_200d != null && s.current_price >= s.ema_200d) n++;
      return n;
    },
  },
  {
    key: "score",
    label: "Score",
    numeric: true,
    render: (s) => <ScoreMeter stock={s} />,
    value: (s) => scoreStock(s),
  },
  {
    key: "status",
    label: "Status",
    numeric: false,
    render: (s) =>
      s.status ? (
        <span className={`status-chip status-${s.status}`} title={statusTooltip(s)}>
          {STATUS_LABELS[s.status]}
          {isPyramidBreak(s) ? " ▲" : ""}
        </span>
      ) : (
        ""
      ),
    value: (s) => (s.status ? STATUS_SORT_RANK[s.status] : null),
  },
  {
    key: "stop_dist",
    label: "Stop Dist %",
    numeric: true,
    render: (s) =>
      s.current_price != null && s.ema_10w ? fmtPct(((s.current_price - s.ema_10w) / s.ema_10w) * 100) : "",
    value: (s) =>
      s.current_price != null && s.ema_10w ? ((s.current_price - s.ema_10w) / s.ema_10w) * 100 : null,
    colorClass: (s) =>
      s.current_price != null && s.ema_10w ? (s.current_price >= s.ema_10w ? "" : "negative") : "",
  },
  { key: "ema_13w", label: "13W EMA", numeric: true, render: (s) => fmtPrice(s.ema_13w), value: (s) => s.ema_13w },
  { key: "stock_age", label: "Stock Age", numeric: true, render: (s) => fmtAge(s.stock_age_days), value: (s) => s.stock_age_days },
  { key: "cap_category", label: "Cap", numeric: false, render: (s) => s.cap_category, value: (s) => s.cap_category },
  { key: "weeks_of_history", label: "Weeks of Data", numeric: true, render: (s) => fmtInt(s.weeks_of_history), value: (s) => s.weeks_of_history },
  { key: "sector", label: "Sector", numeric: false, render: (s) => s.sector ?? "", value: (s) => s.sector },
  { key: "industry", label: "Industry", numeric: false, render: (s) => s.industry ?? "", value: (s) => s.industry },
  { key: "revenue_growth", label: "Rev Growth", numeric: true, colorize: true, render: (s) => fmtPct(s.revenue_growth), value: (s) => s.revenue_growth },
  { key: "earnings_growth", label: "EPS Growth", numeric: true, colorize: true, render: (s) => fmtPct(s.earnings_growth), value: (s) => s.earnings_growth },
];

// Symbol is pinned: always the leftmost column, never draggable, never hideable.
const PINNED_COLUMN_KEY = "symbol";

const DEFAULT_VISIBLE = [
  "status", "score", "name", "current_price", "market_cap", "weekly_pct_change",
  "breakout_age_weeks", "extension_pct", "breakout_volume_ratio", "ema_trend", "stop_dist",
];

// What moved and how good the setup is come first; supporting metrics follow.
const LEADING_COLUMNS = [
  "name", "current_price", "weekly_pct_change", "score", "status",
  "extension_pct", "stop_dist", "breakout_age_weeks", "breakout_volume_ratio", "ema_trend", "market_cap",
];

const DEFAULT_COLUMN_ORDER = [
  ...LEADING_COLUMNS,
  ...GROUP_ORDER.flatMap((g) =>
    COLUMNS.filter((c) => c.key !== PINNED_COLUMN_KEY && !LEADING_COLUMNS.includes(c.key) && COLUMN_GROUPS[c.key] === g).map((c) => c.key)
  ),
];

const COLUMN_ORDER_COOKIE = "iss_column_order_v2";  // v2: price/move/score lead
const COLUMN_VISIBLE_COOKIE = "iss_column_visible_v3";  // v3: flags -> status/stop_dist
const WATCHLIST_COOKIE = "iss_watchlist";

function sortRows(rows: Stock[], sort: { key: string; dir: 1 | -1 }): Stock[] {
  const col = COLUMNS.find((c) => c.key === sort.key);
  if (!col) return rows;
  return [...rows].sort((a, b) => {
    const av = col.value(a);
    const bv = col.value(b);
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === "string" || typeof bv === "string") {
      return String(av).localeCompare(String(bv)) * sort.dir;
    }
    return (av - bv) * sort.dir;
  });
}

function reorderColumns(prev: string[], fromKey: string, toKey: string): string[] {
  const fromIdx = prev.indexOf(fromKey);
  const toIdx = prev.indexOf(toKey);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return prev;
  const next = [...prev];
  next.splice(fromIdx, 1);
  next.splice(toIdx, 0, fromKey);
  return next;
}

const TOUR_DONE_COOKIE = "iss_tour_done";

const TOUR_STEPS: { title: string; body: string }[] = [
  {
    title: "Welcome to Momentum Stock Screener",
    body: "This app screens NSE stocks for momentum breakout setups using price action and volume — stocks making new highs after consolidating, on strong volume. No fundamental noise, just the setups.",
  },
  {
    title: "Check the market first",
    body: "The banner at the top shows the market regime: green \"Buy zone\" means NIFTY 50 is above its 40-week average and new buys are OK; red \"No-buy zone\" means step back and wait. Click it for the detailed index picture.",
  },
  {
    title: "Pick your breakout basis",
    body: "All-Time High mode finds stocks breaking out to fresh all-time highs (the strongest signal). 52-Week High mode is looser — stocks at yearly highs, where the \"Resistance\" filter tells you if an old higher high still looms overhead.",
  },
  {
    title: "Filters & presets",
    body: "Start from a one-click preset: \"Fresh breakout\" for recent moves, \"Tight base\" for coiled consolidations. The filters beside them come preloaded with course defaults (min ₹1,000 Cr market cap, 1.5x breakout volume, and more) — click any one to adjust it. Results update instantly.",
  },
  {
    title: "Read the results",
    body: "Status shows where each breakout is in its life: Active = buyable, Extended = ran >20% past the level (let it go), Basing = a 4+ week box is forming (pyramid watch — ▲ marks a fresh box break), Ended = hit the course's exit. Score (0–8) rates setup quality — hover it for the criteria. Stop Dist % is your distance to the 10-week EMA stoploss. A red triangle next to a symbol = circuit-stock trap (avoid). Hover any header or chip for an explanation.",
  },
  {
    title: "Build your watchlist",
    body: "Click the star next to any symbol to pin it to your watchlist — it stays visible at the top regardless of filters, so you can track your holdings and candidates. The chart icon opens the stock on TradingView.",
  },
  {
    title: "Data freshness",
    body: "Price data refreshes automatically on weekdays; \"Data as of\" in the top bar shows the current state. That's it — happy screening!",
  },
];

const PRESETS: { label: string; criteria: ScreenerCriteria; tooltip?: string }[] = [
  { label: "Course defaults", criteria: DEFAULT_CRITERIA },
  { label: "Fresh breakout", criteria: { ...DEFAULT_CRITERIA, max_breakout_age_weeks: 4, min_breakout_volume_ratio: 2.0 } },
  { label: "Tight base", criteria: { ...DEFAULT_CRITERIA, min_consolidation_weeks: 6, max_consolidation_range_pct: 15 } },
  {
    label: "Pyramid watch",
    // Basing stocks are below their post-breakout high by definition, so the
    // new-ATH-this-week gate must come off.
    criteria: { ...DEFAULT_CRITERIA, statuses: ["basing"], new_all_time_high_this_week: undefined },
    tooltip: "Stocks basing in a 4+ week box under their breakout high — candidates for the course's add-on rule when the box breaks.",
  },
];

// Presets compare equal to the live criteria regardless of cleared (undefined/false) keys.
const criteriaKeyOf = (c: ScreenerCriteria) =>
  JSON.stringify(Object.entries(c).filter(([, v]) => v != null && v !== false).sort(([a], [b]) => a.localeCompare(b)));

// An index whose feed stopped updating: its EMAs decay to the last price and would
// otherwise read as a healthy uptrend.
const INDEX_STALE_DAYS = 10;
const isIndexStale = (idx: MarketIndex, dataAsOf: string | null | undefined) =>
  idx.last_updated != null &&
  dataAsOf != null &&
  (Date.parse(dataAsOf) - Date.parse(idx.last_updated)) / 86_400_000 > INDEX_STALE_DAYS;

type BootPhase = "booting" | "fetching" | "ready" | "done";
const BOOT_ORDER: BootPhase[] = ["booting", "fetching", "ready", "done"];
const BOOT_STEP_HOLD_MS = 500; // minimum time each boot step stays on screen

const PHONE_QUERY = "(max-width: 720px)";

function useIsPhone(): boolean {
  const [isPhone, setIsPhone] = useState(() => window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY);
    const onChange = () => setIsPhone(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return isPhone;
}

const COLUMN_BY_KEY = new Map(COLUMNS.map((c) => [c.key, c]));
const CARD_METRICS = ["extension_pct", "stop_dist", "breakout_volume_ratio", "breakout_age_weeks"];
const CARD_METRIC_LABELS: Record<string, string> = {
  extension_pct: "Extension",
  stop_dist: "Stop dist",
  breakout_volume_ratio: "Volume",
  breakout_age_weeks: "Age",
};
const PHONE_SORTS = ["weekly_pct_change", "score", "extension_pct", "stop_dist", "breakout_age_weeks", "market_cap", "symbol"];

// Phone counterpart of a table row: everything needed to judge a setup without sideways scrolling.
function StockCard({ stock: s, watched, onToggleWatch }: { stock: Stock; watched: boolean; onToggleWatch: (symbol: string) => void }) {
  return (
    <li className={"stock-card" + (s.status === "ended" ? " ended" : isFreshBreakout(s) ? " fresh" : "")}>
      <div className="stock-card-top">
        <button
          type="button"
          className={"watch-button" + (watched ? " watched" : "")}
          aria-label={watched ? `Remove ${s.symbol} from watchlist` : `Add ${s.symbol} to watchlist`}
          onClick={() => onToggleWatch(s.symbol)}
        >
          {watched ? "★" : "☆"}
        </button>
        <div className="stock-card-id">
          <div className="symbol">{COLUMN_BY_KEY.get(PINNED_COLUMN_KEY)!.render(s)}</div>
          <span className="name-cell">{s.name}</span>
        </div>
        <div className="stock-card-price">
          <strong>{fmtPrice(s.current_price)}</strong>
          <MovePill pct={s.weekly_pct_change} />
        </div>
      </div>
      <div className="stock-card-mid">
        <ScoreMeter stock={s} />
        {COLUMN_BY_KEY.get("status")!.render(s)}
      </div>
      <dl>
        {CARD_METRICS.map((k) => {
          const c = COLUMN_BY_KEY.get(k)!;
          return (
            <div key={k}>
              <dt>{CARD_METRIC_LABELS[k]}</dt>
              <dd className={c.colorClass?.(s) ?? ""}>{c.render(s) || "—"}</dd>
            </div>
          );
        })}
      </dl>
    </li>
  );
}

function App() {
  const isPhone = useIsPhone();
  const [criteria, setCriteria] = useState<ScreenerCriteria>(DEFAULT_CRITERIA);
  const [results, setResults] = useState<Stock[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<RefreshStatus | null>(null);
  const [indexes, setIndexes] = useState<MarketIndex[]>([]);

  // The whole universe, fetched once per session from /stocks/bundle. Every
  // filter change afterwards screens this in memory -- no further requests.
  const [universe, setUniverse] = useState<BundleStock[] | null>(null);
  const [bootPhase, setBootPhase] = useState<BootPhase>("booting");
  const [bootProgress, setBootProgress] = useState(0);
  const [bootAttempt, setBootAttempt] = useState(1);
  const loading = universe === null;

  // What the boot screen displays. The real phase advances as fast as the fetch
  // allows; the shown phase trails it one step at a time, holding each step at
  // least 500ms so the user can read the sequence. On a retry (phase regresses)
  // it snaps back immediately.
  const [shownPhase, setShownPhase] = useState<BootPhase>("booting");
  // Don't paint the boot screen until the cache lookup resolves -- a cached
  // refresh should show the app immediately, not a one-frame overlay flash.
  const [cacheChecked, setCacheChecked] = useState(false);
  const lastStepShownAt = useRef(Date.now());
  useEffect(() => {
    const actual = BOOT_ORDER.indexOf(bootPhase);
    const shown = BOOT_ORDER.indexOf(shownPhase);
    if (actual < shown) {
      lastStepShownAt.current = Date.now();
      setShownPhase(bootPhase);
      return;
    }
    if (actual === shown) return;
    const wait = Math.max(0, BOOT_STEP_HOLD_MS - (Date.now() - lastStepShownAt.current));
    const timer = window.setTimeout(() => {
      lastStepShownAt.current = Date.now();
      setShownPhase(BOOT_ORDER[shown + 1]);
    }, wait);
    return () => clearTimeout(timer);
  }, [bootPhase, shownPhase]);
  const [indexPanelOpen, setIndexPanelOpen] = useState(false);
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(false);

  const [columnOrder, setColumnOrder] = useState<string[]>(() => {
    const stored = getJSONCookie<string[]>(COLUMN_ORDER_COOKIE, DEFAULT_COLUMN_ORDER);
    const missing = DEFAULT_COLUMN_ORDER.filter((k) => !stored.includes(k));
    return missing.length ? [...stored, ...missing] : stored;
  });
  const [visibleColumns, setVisibleColumns] = useState<Set<string>>(() => {
    const stored = new Set(getJSONCookie<string[]>(COLUMN_VISIBLE_COOKIE, DEFAULT_VISIBLE));
    // Newly-shipped default columns (absent from the saved order cookie, so the user
    // never chose to hide them) start visible.
    const knownKeys = new Set(getJSONCookie<string[]>(COLUMN_ORDER_COOKIE, DEFAULT_COLUMN_ORDER));
    for (const k of DEFAULT_VISIBLE) {
      if (!knownKeys.has(k)) stored.add(k);
    }
    return stored;
  });
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: "weekly_pct_change", dir: -1 });
  const [tourStep, setTourStep] = useState<number | null>(() =>
    getJSONCookie<boolean>(TOUR_DONE_COOKIE, false) ? null : 0
  );

  const closeTour = () => {
    setJSONCookie(TOUR_DONE_COOKIE, true);
    setTourStep(null);
  };

  const [watchlist, setWatchlist] = useState<string[]>(() => getJSONCookie(WATCHLIST_COOKIE, []));
  const [watchlistRows, setWatchlistRows] = useState<Stock[]>([]);
  const [watchlistOpen, setWatchlistOpen] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [dragKey, setDragKey] = useState<string | null>(null);
  const columnMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => setJSONCookie(COLUMN_ORDER_COOKIE, columnOrder), [columnOrder]);
  useEffect(() => setJSONCookie(COLUMN_VISIBLE_COOKIE, Array.from(visibleColumns)), [visibleColumns]);
  useEffect(() => setJSONCookie(WATCHLIST_COOKIE, watchlist), [watchlist]);

  // Watchlist rows bypass all filters: selected by explicit symbol list, only the
  // basis follows the main screen so breakout columns stay comparable.
  useEffect(() => {
    if (watchlist.length === 0 || !universe) {
      setWatchlistRows([]);
      return;
    }
    setWatchlistRows(screenLocal(universe, { basis: criteria.basis, symbols: watchlist }));
  }, [watchlist, criteria.basis, universe]);

  const toggleWatch = (symbol: string) => {
    setWatchlist((prev) =>
      prev.includes(symbol) ? prev.filter((s) => s !== symbol) : [...prev, symbol]
    );
  };

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (columnMenuRef.current && !columnMenuRef.current.contains(e.target as Node)) {
        setColumnMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  const toggleColumn = (key: string) => {
    if (key === PINNED_COLUMN_KEY) return;
    setVisibleColumns((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // One-shot boot. Refreshes hydrate instantly from the IndexedDB cache (no boot
  // screen), then the network copy revalidates in the background and swaps in
  // silently if the data is newer. First-ever visits fetch with the boot screen
  // (retrying through the free-tier cold start). Either way the session never
  // talks to the network again after one successful bundle load.
  useEffect(() => {
    let cancelled = false;
    let cachedAsOf: string | null | undefined;

    const applyBundle = (bundle: Awaited<ReturnType<typeof fetchBundle>>) => {
      setStatus({ refreshing: bundle.refreshing, data_as_of: bundle.data_as_of });
      setIndexes(bundle.indexes);
      setUniverse(bundle.stocks);
    };

    const load = (attempt: number) => {
      setBootAttempt(attempt);
      fetchBundle((pct) => {
        if (cancelled || cachedAsOf !== undefined) return;
        setBootPhase("fetching");
        setBootProgress(pct);
      })
        .then((bundle) => {
          if (cancelled) return;
          // Don't clobber an already-hydrated cache with identical data.
          if (cachedAsOf === undefined || bundle.data_as_of !== cachedAsOf) applyBundle(bundle);
          setError(null);
          setBootPhase("done"); // shown phase walks any remaining steps at its own pace
          void saveCachedBundle(bundle);
        })
        .catch(() => {
          // A network error usually means the free-tier backend is cold-starting;
          // an HTTP error is worth retrying too. Keep the boot screen honest.
          if (cancelled) return;
          if (cachedAsOf === undefined) setBootPhase("booting");
          window.setTimeout(() => {
            if (!cancelled) load(attempt + 1);
          }, 8000);
        });
    };

    loadCachedBundle().then((cached) => {
      if (cancelled) return;
      if (cached) {
        cachedAsOf = cached.data_as_of;
        applyBundle(cached);
        setBootPhase("done");
        setShownPhase("done"); // skip the boot screen entirely on a cache hit
      }
      setCacheChecked(true);
      load(1);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const runScreen = (c: ScreenerCriteria, rows: BundleStock[] | null = universe) => {
    if (rows) setResults(screenLocal(rows, c));
  };

  // First screen as soon as the universe lands.
  useEffect(() => {
    if (universe) runScreen(criteria, universe);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [universe]);

  const applyFilter = (patch: Partial<ScreenerCriteria>) => {
    const next = { ...criteria, ...patch };
    setCriteria(next);
    runScreen(next);
  };

  const applyPreset = (preset: ScreenerCriteria) => {
    setCriteria(preset);
    runScreen(preset);
  };

  const handleBasisChange = (basis: "ATH" | "52W") => {
    const next = {
      ...criteria,
      basis,
      new_all_time_high_this_week: basis === "ATH" ? true : undefined,
      new_52_week_high_this_week: basis === "52W" ? true : undefined,
    };
    setCriteria(next);
    runScreen(next);
  };

  const handleSort = (key: string) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 1 ? -1 : 1 } : { key, dir: -1 }));
  };

  const pinnedColumn = COLUMNS.find((c) => c.key === PINNED_COLUMN_KEY)!;

  const orderedVisibleColumns = useMemo(
    () =>
      columnOrder
        .filter((k) => k !== PINNED_COLUMN_KEY && visibleColumns.has(k))
        .map((k) => COLUMNS.find((c) => c.key === k)!)
        .filter(Boolean),
    [columnOrder, visibleColumns]
  );

  const sortedResults = useMemo(() => sortRows(results, sort), [results, sort]);
  const sortedWatchlist = useMemo(() => sortRows(watchlistRows, sort), [watchlistRows, sort]);

  // Full universe flattened for the current basis, so search can also surface
  // stocks that the current filters exclude. Derived from the bundle in memory.
  const allStocks = useMemo(
    () => (universe ? { basis: criteria.basis ?? "ATH", rows: screenLocal(universe, { basis: criteria.basis }) } : null),
    [universe, criteria.basis]
  );

  const isAth = criteria.basis !== "52W";

  // Per-status counts under the OTHER active filters (spec §8.2), so a chip's
  // number always matches what clicking it will show.
  const statusCounts = useMemo(() => {
    if (!universe) return null;
    const rows = screenLocal(universe, { ...criteria, statuses: undefined });
    const counts: Record<BreakoutStatus, number> = { active: 0, extended: 0, basing: 0, ended: 0 };
    for (const r of rows) if (r.status) counts[r.status]++;
    return counts;
  }, [universe, criteria]);

  // Course market-regime rule: stop buying while NIFTY closes below its 40-week EMA
  // (~200 trading days, so the daily 200D EMA stands in for it).
  const nifty = indexes.find((i) => i.code === "NIFTY50");
  const marketRegime: "buy" | "nobuy" | null =
    nifty && nifty.current_price != null && nifty.ema_200d != null
      ? nifty.current_price >= nifty.ema_200d
        ? "buy"
        : "nobuy"
      : null;

  const matchesQuery = (s: Stock, q: string) =>
    s.symbol.toLowerCase().includes(q) || (s.name ?? "").toLowerCase().includes(q);

  const displayedResults = useMemo(() => {
    if (!searchQuery.trim()) return sortedResults;
    const q = searchQuery.trim().toLowerCase();
    return sortedResults.filter((s) => matchesQuery(s, q));
  }, [sortedResults, searchQuery]);

  // Search hits outside the current filter set, shown in their own section.
  const outsideMatches = useMemo(() => {
    if (!searchQuery.trim() || !allStocks) return [];
    const q = searchQuery.trim().toLowerCase();
    const screenedIds = new Set(results.map((s) => s.id));
    return sortRows(
      allStocks.rows.filter((s) => !screenedIds.has(s.id) && matchesQuery(s, q)),
      sort
    );
  }, [searchQuery, allStocks, results, sort]);

  const activePresetKey = criteriaKeyOf(criteria);

  type FilterBlock = { key: string; group: Group; node: React.ReactNode };

  const filterBlocks: FilterBlock[] = [
    {
      key: "market_cap",
      group: FILTER_GROUPS.market_cap,
      node: (
        <RangeFilterButton
          label="Market Cap"
          fields={MARKET_CAP_FIELDS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.market_cap_filter}
        />
      ),
    },
    ...(isAth
      ? []
      : [
          {
            key: "resistance",
            group: FILTER_GROUPS.resistance,
            node: (
              <SelectFilterButton
                label="Resistance"
                criteriaKey="resistance"
                options={RESISTANCE_OPTIONS}
                criteria={criteria}
                onApply={applyFilter}
                tooltip={FIELD_INFO.resistance}
              />
            ),
          },
        ]),
    {
      key: "liquidity",
      group: FILTER_GROUPS.liquidity,
      node: (
        <RangeFilterButton
          label="Liquidity"
          fields={LIQUIDITY_FIELDS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.liquidity_filter}
        />
      ),
    },
    {
      key: "consolidation",
      group: FILTER_GROUPS.consolidation,
      node: (
        <RangeFilterButton
          label="Consolidation"
          fields={CONSOLIDATION_FIELDS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.consolidation_filter}
        />
      ),
    },
    {
      key: "extension",
      group: FILTER_GROUPS.extension,
      node: (
        <RangeFilterButton
          label="Extension"
          fields={EXTENSION_FIELDS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.extension_filter}
        />
      ),
    },
    {
      key: "breakout_age",
      group: FILTER_GROUPS.breakout_age,
      node: (
        <RangeFilterButton
          label="Breakout Age"
          fields={BREAKOUT_AGE_FIELDS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.breakout_age_filter}
        />
      ),
    },
    {
      key: "pct_from_high",
      group: FILTER_GROUPS.pct_from_high,
      node: (
        <RangeFilterButton
          label="% From High"
          fields={PCT_FROM_HIGH_FIELDS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.pct_from_high_filter}
        />
      ),
    },
    {
      key: "stock_age",
      group: FILTER_GROUPS.stock_age,
      node: (
        <RangeFilterButton
          label="Stock Age"
          fields={STOCK_AGE_FIELDS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.stock_age_filter}
        />
      ),
    },
    {
      key: "volume",
      group: FILTER_GROUPS.volume,
      node: (
        <RangeFilterButton
          label="Volume"
          fields={VOLUME_FIELDS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.volume_filter}
        />
      ),
    },
    {
      key: "price",
      group: FILTER_GROUPS.price,
      node: (
        <RangeFilterButton
          label="Price"
          fields={PRICE_FIELDS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.price_filter}
        />
      ),
    },
    {
      key: "exchange",
      group: FILTER_GROUPS.exchange,
      node: (
        <SelectFilterButton
          label="Exchange"
          criteriaKey="exchange"
          options={EXCHANGE_OPTIONS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.exchange_filter}
        />
      ),
    },
    {
      key: "cap_category",
      group: FILTER_GROUPS.cap_category,
      node: (
        <SelectFilterButton
          label="Cap Category"
          criteriaKey="cap_category"
          options={CAP_CATEGORY_OPTIONS}
          criteria={criteria}
          onApply={applyFilter}
          tooltip={FIELD_INFO.cap_category_filter}
        />
      ),
    },
  ];

  const orderedFilterBlocks = GROUP_ORDER.flatMap((g) => filterBlocks.filter((f) => f.group === g));
  // A filter that is switched on always stays in the main row, so a preset can never
  // narrow the results through a control the user can't see.
  const primaryFilterKeys = new Set(["market_cap", "liquidity", "stock_age"]);
  const isShownInRow = (f: FilterBlock) =>
    primaryFilterKeys.has(f.key) || FILTER_CRITERIA_KEYS[f.key].some((k) => criteria[k] != null);
  const primaryFilterBlocks = orderedFilterBlocks.filter(isShownInRow);
  const advancedFilterBlocks = orderedFilterBlocks.filter((f) => !isShownInRow(f));

  // Header + row markup shared by the watchlist table and the main results table,
  // so sorting, column order, and visibility stay in lockstep between them.
  const headerRow = (
    <tr>
      <th
        key={pinnedColumn.key}
        className={"pinned-column " + (pinnedColumn.numeric ? "" : "col-text ") + (sort.key === pinnedColumn.key ? "sorted" : "")}
        onClick={() => handleSort(pinnedColumn.key)}
        title={FIELD_INFO[pinnedColumn.key]}
      >
        {pinnedColumn.label}{sort.key === pinnedColumn.key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
      </th>
      {orderedVisibleColumns.map((c) => (
        <th
          key={c.key}
          className={
            (c.numeric ? "" : "col-text ") +
            (sort.key === c.key ? "sorted " : "") +
            (dragKey === c.key ? "dragging" : "")
          }
          onClick={() => handleSort(c.key)}
          title={FIELD_INFO[c.key]}
          draggable
          onDragStart={(e) => {
            e.stopPropagation();
            setDragKey(c.key);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (dragKey && dragKey !== c.key) {
              setColumnOrder((prev) => reorderColumns(prev, dragKey, c.key));
            }
            setDragKey(null);
          }}
          onDragEnd={() => setDragKey(null)}
        >
          {c.label}{sort.key === c.key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
        </th>
      ))}
    </tr>
  );

  const renderCard = (s: Stock) => (
    <StockCard key={s.id} stock={s} watched={watchlist.includes(s.symbol)} onToggleWatch={toggleWatch} />
  );
  const searching = searchQuery.trim() !== "";
  const activeFilterCount = filterBlocks.filter((f) => FILTER_CRITERIA_KEYS[f.key].some((k) => criteria[k] != null)).length
    + (criteria.new_all_time_high_this_week || criteria.new_52_week_high_this_week ? 1 : 0);

  const topScores = useMemo(
    () =>
      [...results]
        .sort((a, b) => scoreStock(b) - scoreStock(a) || (b.weekly_pct_change ?? 0) - (a.weekly_pct_change ?? 0))
        .slice(0, 3),
    [results]
  );

  const renderRow = (s: Stock) => {
    const watched = watchlist.includes(s.symbol);
    return (
      <tr key={s.id} className={s.status === "ended" ? "row-ended" : isFreshBreakout(s) ? "row-fresh" : ""}>
        <td className="pinned-column col-text symbol">
          <span className="symbol-cell">
            <button
              type="button"
              className={"watch-button" + (watched ? " watched" : "")}
              title={watched ? "Remove from watchlist" : "Add to watchlist"}
              aria-label={watched ? `Remove ${s.symbol} from watchlist` : `Add ${s.symbol} to watchlist`}
              onClick={() => toggleWatch(s.symbol)}
            >
              {watched ? "★" : "☆"}
            </button>
            {pinnedColumn.render(s)}
          </span>
        </td>
        {orderedVisibleColumns.map((c) => {
          const v = c.value(s);
          const colorClass = c.colorClass
            ? c.colorClass(s)
            : c.colorize && typeof v === "number"
            ? v >= 0 ? "positive" : "negative"
            : "";
          return (
            <td key={c.key} className={(c.numeric ? "" : "col-text ") + colorClass}>
              {c.render(s)}
            </td>
          );
        })}
      </tr>
    );
  };

  const bootSteps: { label: string; state: "done" | "active" | "pending" }[] = [
    {
      label: bootAttempt > 1
        ? `Waiting on the backend to boot (attempt ${bootAttempt}) — free hosting spins down when idle`
        : "Waiting on the backend to boot",
      state: shownPhase === "booting" ? "active" : "done",
    },
    {
      label: shownPhase === "fetching" ? `Fetching stock universe — ${bootProgress}%` : "Fetching stock universe",
      state: shownPhase === "booting" ? "pending" : shownPhase === "fetching" ? "active" : "done",
    },
    {
      label: "Ready!",
      state: shownPhase === "ready" || shownPhase === "done" ? "done" : "pending",
    },
  ];

  return (
    <div className="screener">
      {cacheChecked && shownPhase !== "done" && (
        <div className="boot-overlay">
          <div className="boot-card">
            <h1>Momentum Stock Screener</h1>
            <ul className="boot-steps">
              {bootSteps.map((s, i) => (
                <li key={i} className={`boot-step ${s.state}`}>
                  <span className="boot-step-marker">
                    {s.state === "done" ? "✓" : s.state === "active" ? "●" : "○"}
                  </span>
                  {s.label}
                </li>
              ))}
            </ul>
            <div className="boot-progress-track">
              <div
                className="boot-progress-fill"
                style={{ width: `${shownPhase === "booting" ? 0 : shownPhase === "fetching" ? bootProgress : 100}%` }}
              />
            </div>
          </div>
        </div>
      )}
      <div className="topbar">
        <h1 className="brand">
          <svg viewBox="0 0 28 28" width="28" height="28" aria-hidden="true">
            <rect width="28" height="28" rx="8" fill="var(--accent)" />
            <path d="M6 19.5L11.5 13L15 16.5L21.5 8.5M16.5 8.5H21.5V13.5" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Momentum
        </h1>
        <div className="basis-toggle">
          <button className={criteria.basis !== "52W" ? "active" : ""} onClick={() => handleBasisChange("ATH")}>
            All-Time High
          </button>
          <button className={criteria.basis === "52W" ? "active" : ""} onClick={() => handleBasisChange("52W")}>
            52-Week High
          </button>
        </div>
        <button
          type="button"
          className={"market-toggle" + (marketRegime ? ` ${marketRegime}` : "")}
          aria-expanded={indexPanelOpen}
          title={
            marketRegime === "buy"
              ? "NIFTY 50 is above its 40-week EMA — the course green-lights new buys. Click for index details."
              : marketRegime === "nobuy"
              ? "NIFTY 50 closed below its 40-week EMA — course rule: stop buying until it reclaims the line. Click for index details."
              : "Index details"
          }
          onClick={() => setIndexPanelOpen((v) => !v)}
        >
          {marketRegime === "buy" ? "● Market: Buy zone" : marketRegime === "nobuy" ? "● Market: No-buy zone" : "Market"}{" "}
          {indexPanelOpen ? "▴" : "▾"}
        </button>
        {status && (
          <span className={"data-status" + (status.refreshing ? " refreshing" : "")}>
            Data as of {status.data_as_of ?? "never"}
            {status.refreshing && " — refreshing..."}
          </span>
        )}
        <button
          type="button"
          className="tour-button"
          title="Replay the intro tour"
          aria-label="Replay the intro tour"
          onClick={() => setTourStep(0)}
        >
          ?
        </button>
      </div>

      {indexPanelOpen && (
        <div className="index-panel">
          <table className="index-panel-table">
            <thead>
              <tr>
                <th className="col-text">Index</th>
                <th>Price</th>
                <th title="21-day EMA (~3 weeks)">21D (3W)</th>
                <th title="50-day EMA (~7 weeks)">50D (7W)</th>
                <th title="200-day EMA (~28 weeks)">200D (28W)</th>
                <th title="300-day EMA (~42 weeks)">300D (42W)</th>
              </tr>
            </thead>
            <tbody>
              {indexes.map((idx) => {
                const stale = isIndexStale(idx, status?.data_as_of);
                const fmtEma = (ema: number | null | undefined) => (stale ? "—" : fmtPrice(ema));
                const emaClass = (ema: number | null | undefined) =>
                  stale || idx.current_price == null || ema == null ? "" : idx.current_price >= ema ? "positive" : "negative";
                return (
                  <tr key={idx.id} className={stale ? "index-stale" : ""}>
                    <td className="col-text">
                      {idx.name}
                      {stale && (
                        <span className="stale-badge" title="This index's data feed has stopped updating, so its averages can't be trusted.">
                          Stale since {idx.last_updated}
                        </span>
                      )}
                    </td>
                    <td>{fmtPrice(idx.current_price)}</td>
                    <td className={emaClass(idx.ema_21d)}>{fmtEma(idx.ema_21d)}</td>
                    <td className={emaClass(idx.ema_50d)}>{fmtEma(idx.ema_50d)}</td>
                    <td className={emaClass(idx.ema_200d)}>{fmtEma(idx.ema_200d)}</td>
                    <td className={emaClass(idx.ema_300d)}>{fmtEma(idx.ema_300d)}</td>
                  </tr>
                );
              })}
              {indexes.length === 0 && (
                <tr>
                  <td colSpan={6} className="col-text index-panel-empty">Loading index data...</td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="index-panel-note">
            NIFTY Smallcap 100 isn't shown — no reliable historical data source yet for it.
          </p>
        </div>
      )}

      <div className={"filter-bar" + (advancedFiltersOpen ? " open" : "")}>
        <div className="preset-group" role="group" aria-label="Presets">
          {PRESETS.map((p) => {
            const active = criteriaKeyOf(p.criteria) === activePresetKey;
            return (
              <button
                key={p.label}
                type="button"
                className={"preset-button" + (active ? " active" : "")}
                aria-pressed={active}
                title={p.tooltip}
                onClick={() => applyPreset(p.criteria)}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="phone-filter-toggle"
          aria-expanded={advancedFiltersOpen}
          onClick={() => setAdvancedFiltersOpen((open) => !open)}
        >
          Filters · {activeFilterCount} on {advancedFiltersOpen ? "▴" : "▾"}
        </button>
        <span className="filter-separator" />
        {primaryFilterBlocks.map((f) => <div key={f.key}>{f.node}</div>)}
        {(() => {
          const key = isAth ? "new_all_time_high_this_week" : "new_52_week_high_this_week";
          const active = isAth ? (criteria.new_all_time_high_this_week ?? false) : (criteria.new_52_week_high_this_week ?? false);
          return (
            <button
              type="button"
              className={"range-filter-button" + (active ? " active" : "")}
              aria-pressed={active}
              title={FIELD_INFO.new_high_toggle}
              onClick={() => applyFilter({ [key]: !active } as Partial<ScreenerCriteria>)}
            >
              {isAth ? "New ATH this week" : "New 52W high this week"}
            </button>
          );
        })()}
        <button
          type="button"
          className="advanced-filter-toggle"
          aria-expanded={advancedFiltersOpen}
          onClick={() => setAdvancedFiltersOpen((open) => !open)}
        >
          {advancedFiltersOpen ? "Hide filters" : `+ ${advancedFilterBlocks.length} more filters`}
        </button>
      </div>

      {advancedFiltersOpen && (
        <div className="advanced-filter-bar">
          {advancedFilterBlocks.map((f) => <div key={f.key}>{f.node}</div>)}
        </div>
      )}

      {error && <p className="error">{error}</p>}

      {!isPhone && topScores.length === 3 && results.length > 3 && !searchQuery.trim() && (
        <section className="spotlight" aria-label="Highest scores in this screen">
          <h2>Highest scores</h2>
          {topScores.map((s) => (
            <a
              key={s.id}
              className="spotlight-card"
              href={chartUrl(s.symbol)}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open ${s.symbol} chart on TradingView`}
            >
              <StockTile symbol={s.symbol} />
              <span className="spotlight-id">
                <strong>{s.symbol}</strong>
                <span>{s.name}</span>
              </span>
              <span className="spotlight-stats">
                <MovePill pct={s.weekly_pct_change} />
                <ScoreMeter stock={s} />
              </span>
            </a>
          ))}
        </section>
      )}

      <div className="table-toolbar">
        <span className="status-filter-group" title={FIELD_INFO.status_filter}>
          {STATUS_ORDER.map((st) => {
            const selected = (criteria.statuses ?? []).includes(st);
            return (
              <button
                key={st}
                type="button"
                className={`status-filter-chip status-${st}` + (selected ? " active" : "")}
                aria-pressed={selected}
                title={`Show only stocks whose latest breakout is ${STATUS_LABELS[st]}. Counts reflect your other active filters.`}
                onClick={() => {
                  const current = criteria.statuses ?? [];
                  const next = selected ? current.filter((x) => x !== st) : [...current, st];
                  applyFilter({ statuses: next.length ? next : undefined });
                }}
              >
                {STATUS_LABELS[st]}{statusCounts ? ` · ${statusCounts[st]}` : ""}
              </button>
            );
          })}
        </span>
        <span className="result-count">
          {loading
            ? "Updating results…"
            : searchQuery.trim()
            ? `${displayedResults.length} in filters + ${allStocks ? outsideMatches.length : "…"} outside`
            : `${displayedResults.length} results`}
        </span>
        <input
          className="search-input"
          type="search"
          placeholder={isPhone ? "Search" : "Search symbol or name…"}
          aria-label="Search symbol or name"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        {isPhone && (
          <span className="phone-sort">
            <select
              aria-label="Sort by"
              value={sort.key}
              onChange={(e) => setSort({ key: e.target.value, dir: e.target.value === "symbol" ? 1 : -1 })}
            >
              {(PHONE_SORTS.includes(sort.key) ? PHONE_SORTS : [sort.key, ...PHONE_SORTS]).map((k) => (
                <option key={k} value={k}>{COLUMN_BY_KEY.get(k)?.label ?? k}</option>
              ))}
            </select>
            <button
              type="button"
              aria-label={sort.dir === 1 ? "Ascending, switch to descending" : "Descending, switch to ascending"}
              onClick={() => setSort((prev) => ({ key: prev.key, dir: prev.dir === 1 ? -1 : 1 }))}
            >
              {sort.dir === 1 ? "▲" : "▼"}
            </button>
          </span>
        )}
        <div className="column-picker" ref={columnMenuRef}>
          <button type="button" className="column-picker-button" onClick={() => setColumnMenuOpen((v) => !v)}>
            Columns ▾
          </button>
          {columnMenuOpen && (
            <div className="column-picker-menu">
              <div className="column-picker-group">
                <div className="column-picker-group-label">Pinned</div>
                <div className="column-picker-row" title="Symbol is always shown leftmost and can't be hidden.">
                  <label className="column-picker-row-pinned">
                    <input type="checkbox" checked disabled />
                    {pinnedColumn.label}
                  </label>
                </div>
              </div>
              {GROUP_ORDER.map((g) => (
                <div key={g} className="column-picker-group">
                  <div className="column-picker-group-label">{GROUP_LABELS[g]}</div>
                  {columnOrder
                    .filter((k) => COLUMN_GROUPS[k] === g)
                    .map((k) => {
                      const c = COLUMNS.find((col) => col.key === k);
                      if (!c) return null;
                      return (
                        <div key={k} className="column-picker-row" title={FIELD_INFO[k]}>
                          <label>
                            <input type="checkbox" checked={visibleColumns.has(k)} onChange={() => toggleColumn(k)} />
                            {c.label}
                          </label>
                        </div>
                      );
                    })}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {!loading && !error && sortedResults.length === 0 && !searchQuery.trim() && (
        <div className="empty-state">
          <strong>No stocks match this screen.</strong>
          {(criteria.new_all_time_high_this_week || criteria.new_52_week_high_this_week) &&
            <span> New highs reset every Monday, so early-week results can be sparse.</span>}
          <div className="empty-state-actions">
            {(criteria.new_all_time_high_this_week || criteria.new_52_week_high_this_week) && (
              <button
                type="button"
                onClick={() => applyFilter({
                  [isAth ? "new_all_time_high_this_week" : "new_52_week_high_this_week"]: false,
                } as Partial<ScreenerCriteria>)}
              >
                Show broader candidates
              </button>
            )}
            <button type="button" onClick={() => applyPreset(DEFAULT_CRITERIA)}>Reset course defaults</button>
          </div>
        </div>
      )}

      {isPhone ? (
        <div className="card-list">
          {!searching && sortedWatchlist.length > 0 && (
            <>
              <button
                type="button"
                className="card-list-heading"
                aria-expanded={watchlistOpen}
                onClick={() => setWatchlistOpen((v) => !v)}
              >
                ★ Watchlist ({sortedWatchlist.length}) {watchlistOpen ? "▴" : "▾"}
              </button>
              {watchlistOpen && <ul>{sortedWatchlist.map(renderCard)}</ul>}
            </>
          )}
          {(searching || sortedWatchlist.length > 0) && (
            <h2 className="card-list-heading">
              {searching ? "Matching current filters" : "Screen results"} ({displayedResults.length})
            </h2>
          )}
          <ul>{displayedResults.map(renderCard)}</ul>
          {searching && (
            <>
              <h2 className="card-list-heading">Outside current filters ({outsideMatches.length})</h2>
              <ul>{outsideMatches.map(renderCard)}</ul>
            </>
          )}
        </div>
      ) : (
      <div className="table-wrap">
        <table>
          <thead>{headerRow}</thead>
          {sortedWatchlist.length > 0 && !searchQuery.trim() && (
            <tbody className="watchlist-body">
              <tr className="section-row">
                <td colSpan={orderedVisibleColumns.length + 1}>
                  <button type="button" aria-expanded={watchlistOpen} onClick={() => setWatchlistOpen((v) => !v)}>
                    ★ Watchlist ({sortedWatchlist.length}) {watchlistOpen ? "▴" : "▾"}
                  </button>
                </td>
              </tr>
              {watchlistOpen && sortedWatchlist.map(renderRow)}
              <tr className="section-row section-row-outside">
                <td colSpan={orderedVisibleColumns.length + 1}>Screen results ({displayedResults.length})</td>
              </tr>
            </tbody>
          )}
          <tbody>
            {searchQuery.trim() ? (
              <>
                <tr className="section-row">
                  <td colSpan={orderedVisibleColumns.length + 1}>
                    Matching current filters ({displayedResults.length})
                  </td>
                </tr>
                {displayedResults.map(renderRow)}
                {displayedResults.length === 0 && (
                  <tr className="section-empty-row">
                    <td colSpan={orderedVisibleColumns.length + 1}>No matches in the filtered results.</td>
                  </tr>
                )}
                <tr className="section-row section-row-outside">
                  <td colSpan={orderedVisibleColumns.length + 1}>
                    Other stocks — outside current filters ({allStocks ? outsideMatches.length : "…"})
                  </td>
                </tr>
                {!allStocks && (
                  <tr className="section-empty-row">
                    <td colSpan={orderedVisibleColumns.length + 1}>Loading all stocks…</td>
                  </tr>
                )}
                {allStocks && outsideMatches.length === 0 && (
                  <tr className="section-empty-row">
                    <td colSpan={orderedVisibleColumns.length + 1}>No other matches.</td>
                  </tr>
                )}
                {outsideMatches.map(renderRow)}
              </>
            ) : (
              displayedResults.map(renderRow)
            )}
          </tbody>
        </table>
      </div>
      )}

      {tourStep !== null && (
        <div className="tour-overlay" onClick={closeTour}>
          <div className="tour-card" onClick={(e) => e.stopPropagation()}>
            <div className="tour-progress">
              {tourStep + 1} / {TOUR_STEPS.length}
            </div>
            <h2>{TOUR_STEPS[tourStep].title}</h2>
            <p>{TOUR_STEPS[tourStep].body}</p>
            <div className="tour-actions">
              <button type="button" className="tour-skip" onClick={closeTour}>
                Skip
              </button>
              <div className="tour-nav">
                {tourStep > 0 && (
                  <button type="button" className="tour-back" onClick={() => setTourStep(tourStep - 1)}>
                    Back
                  </button>
                )}
                {tourStep < TOUR_STEPS.length - 1 ? (
                  <button type="button" className="tour-next" onClick={() => setTourStep(tourStep + 1)}>
                    Next
                  </button>
                ) : (
                  <button type="button" className="tour-next" onClick={closeTour}>
                    Done
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
