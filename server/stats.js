import { addDays, eachDay } from './time.js';
import {
  parseRules,
  resolveRuleLabel,
  serializeCampaign,
  serializeClickRow,
} from './campaigns.js';

const PERIOD_OPTIONS = [7, 14, 30, 90];
export const DEFAULT_OVERVIEW_DAYS = 14;
export const DEFAULT_CAMPAIGN_DAYS = 30;
const CLICKS_PAGE_SIZE = 20;

export function normalizePeriodDays(value, fallback) {
  const num = Number(value);
  return PERIOD_OPTIONS.includes(num) ? num : fallback;
}

export function makePeriod(dayKey, days, nowMs = Date.now()) {
  const today = dayKey(nowMs);
  const from = addDays(today, -(days - 1));
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(days - 1));
  return { days, from, to: today, today, prevFrom, prevTo };
}

function fillSeries(from, to, rows) {
  const map = new Map();
  for (const row of rows) {
    map.set(row.day, {
      clicks: Number(row.clicks) || 0,
      unique: Number(row.unique_visitors) || 0,
    });
  }
  return eachDay(from, to).map((day) => ({
    day,
    clicks: map.get(day) ? map.get(day).clicks : 0,
    unique: map.get(day) ? map.get(day).unique : 0,
  }));
}

export function getOverview(db, { dayKey, days = DEFAULT_OVERVIEW_DAYS, nowMs = Date.now(), baseUrl }) {
  const period = makePeriod(dayKey, days, nowMs);

  const periodTotals = db
    .prepare(
      `SELECT COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE day >= ? AND day <= ?`,
    )
    .get(period.from, period.to);

  const previousTotals = db
    .prepare(
      `SELECT COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE day >= ? AND day <= ?`,
    )
    .get(period.prevFrom, period.prevTo);

  const todayRow = db.prepare('SELECT COUNT(*) AS clicks FROM clicks WHERE day = ?').get(period.today);

  const campaignsCount = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active
       FROM campaigns`,
    )
    .get();

  const seriesRows = db
    .prepare(
      `SELECT day, COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE day >= ? AND day <= ? GROUP BY day ORDER BY day`,
    )
    .all(period.from, period.to);

  const countryRows = db
    .prepare(
      `SELECT country, COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE day >= ? AND day <= ?
       GROUP BY country ORDER BY clicks DESC, country ASC LIMIT 8`,
    )
    .all(period.from, period.to);

  const deviceRows = db
    .prepare(
      `SELECT device, COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE day >= ? AND day <= ?
       GROUP BY device ORDER BY clicks DESC, device ASC`,
    )
    .all(period.from, period.to);

  const campaignRows = db
    .prepare(
      `SELECT c.id, c.name, c.status,
              COUNT(cl.id) AS clicks,
              COUNT(DISTINCT cl.visitor_hash) AS unique_visitors
       FROM campaigns c
       LEFT JOIN clicks cl ON cl.campaign_id = c.id AND cl.day >= ? AND cl.day <= ?
       GROUP BY c.id
       ORDER BY clicks DESC, c.created_at DESC, c.id DESC
       LIMIT 6`,
    )
    .all(period.from, period.to);

  const recentRows = db
    .prepare(
      `SELECT cl.id, cl.campaign_id, cl.click_id, cl.created_at, cl.day, cl.country, cl.device,
              cl.os, cl.browser, cl.language, cl.referrer, cl.rule_id, cl.rule_title,
              cl.destination_url, c.name AS campaign_name
       FROM clicks cl
       JOIN campaigns c ON c.id = cl.campaign_id
       WHERE cl.day >= ? AND cl.day <= ?
       ORDER BY cl.id DESC LIMIT 8`,
    )
    .all(period.from, period.to);

  // baseUrl is accepted for symmetry with campaign responses; recent clicks
  // do not expose campaign links.
  void baseUrl;

  return {
    period,
    totals: {
      clicks: Number(periodTotals.clicks) || 0,
      unique: Number(periodTotals.unique_visitors) || 0,
      todayClicks: Number(todayRow.clicks) || 0,
      activeCampaigns: Number(campaignsCount.active) || 0,
      totalCampaigns: Number(campaignsCount.total) || 0,
    },
    previous: {
      clicks: Number(previousTotals.clicks) || 0,
      unique: Number(previousTotals.unique_visitors) || 0,
    },
    series: fillSeries(period.from, period.to, seriesRows),
    countries: countryRows.map((row) => ({
      country: row.country || null,
      clicks: Number(row.clicks) || 0,
      unique: Number(row.unique_visitors) || 0,
    })),
    devices: deviceRows.map((row) => ({
      device: row.device,
      clicks: Number(row.clicks) || 0,
    })),
    campaigns: campaignRows.map((row) => ({
      id: Number(row.id),
      name: row.name,
      status: row.status,
      clicks: Number(row.clicks) || 0,
      unique: Number(row.unique_visitors) || 0,
    })),
    recent: recentRows.map((row) => serializeClickRow(row)),
  };
}

export function getCampaignClicks(db, campaignRow, { from, to, page = 1, limit = CLICKS_PAGE_SIZE }) {
  const rules = parseRules(campaignRow);
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(Number(limit) || CLICKS_PAGE_SIZE)));
  const safePage = Math.max(1, Math.trunc(Number(page) || 1));
  const offset = (safePage - 1) * safeLimit;

  const totalRow = db
    .prepare('SELECT COUNT(*) AS total FROM clicks WHERE campaign_id = ? AND day >= ? AND day <= ?')
    .get(campaignRow.id, from, to);

  const rows = db
    .prepare(
      `SELECT id, campaign_id, click_id, created_at, day, country, device, os, browser, language,
              referrer, rule_id, rule_title, destination_url
       FROM clicks
       WHERE campaign_id = ? AND day >= ? AND day <= ?
       ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .all(campaignRow.id, from, to, safeLimit, offset);

  return {
    items: rows.map((row) => serializeClickRow(row, { rules })),
    total: Number(totalRow.total) || 0,
    page: safePage,
    limit: safeLimit,
  };
}

export function getCampaignDetail(
  db,
  campaignRow,
  { dayKey, days = DEFAULT_CAMPAIGN_DAYS, nowMs = Date.now(), baseUrl, page = 1 },
) {
  const period = makePeriod(dayKey, days, nowMs);
  const campaign = serializeCampaign(campaignRow, baseUrl, { includeRules: true });
  const rules = campaign.rules;
  const id = Number(campaignRow.id);

  const allTime = db
    .prepare(
      `SELECT COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE campaign_id = ?`,
    )
    .get(id);

  const periodAgg = db
    .prepare(
      `SELECT COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE campaign_id = ? AND day >= ? AND day <= ?`,
    )
    .get(id, period.from, period.to);

  const previousAgg = db
    .prepare(
      `SELECT COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE campaign_id = ? AND day >= ? AND day <= ?`,
    )
    .get(id, period.prevFrom, period.prevTo);

  const todayRow = db
    .prepare('SELECT COUNT(*) AS clicks FROM clicks WHERE campaign_id = ? AND day = ?')
    .get(id, period.today);

  const seriesRows = db
    .prepare(
      `SELECT day, COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE campaign_id = ? AND day >= ? AND day <= ?
       GROUP BY day ORDER BY day`,
    )
    .all(id, period.from, period.to);

  const countryRows = db
    .prepare(
      `SELECT country, COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE campaign_id = ? AND day >= ? AND day <= ?
       GROUP BY country ORDER BY clicks DESC, country ASC LIMIT 8`,
    )
    .all(id, period.from, period.to);

  const deviceRows = db
    .prepare(
      `SELECT device, COUNT(*) AS clicks, COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE campaign_id = ? AND day >= ? AND day <= ?
       GROUP BY device ORDER BY clicks DESC, device ASC`,
    )
    .all(id, period.from, period.to);

  const browserRows = db
    .prepare(
      `SELECT browser, COUNT(*) AS clicks
       FROM clicks WHERE campaign_id = ? AND day >= ? AND day <= ?
       GROUP BY browser ORDER BY clicks DESC, browser ASC LIMIT 6`,
    )
    .all(id, period.from, period.to);

  const osRows = db
    .prepare(
      `SELECT os, COUNT(*) AS clicks
       FROM clicks WHERE campaign_id = ? AND day >= ? AND day <= ?
       GROUP BY os ORDER BY clicks DESC, os ASC LIMIT 6`,
    )
    .all(id, period.from, period.to);

  const ruleRows = db
    .prepare(
      `SELECT rule_id, MAX(rule_title) AS rule_title, COUNT(*) AS clicks,
              COUNT(DISTINCT visitor_hash) AS unique_visitors
       FROM clicks WHERE campaign_id = ? AND day >= ? AND day <= ?
       GROUP BY rule_id ORDER BY clicks DESC, rule_id ASC`,
    )
    .all(id, period.from, period.to);

  const clicks = getCampaignClicks(db, campaignRow, {
    from: period.from,
    to: period.to,
    page,
    limit: CLICKS_PAGE_SIZE,
  });

  return {
    campaign,
    stats: {
      period,
      clicks: Number(periodAgg.clicks) || 0,
      unique: Number(periodAgg.unique_visitors) || 0,
      previous: {
        clicks: Number(previousAgg.clicks) || 0,
        unique: Number(previousAgg.unique_visitors) || 0,
      },
      allTimeClicks: Number(allTime.clicks) || 0,
      allTimeUnique: Number(allTime.unique_visitors) || 0,
      todayClicks: Number(todayRow.clicks) || 0,
      series: fillSeries(period.from, period.to, seriesRows),
      countries: countryRows.map((row) => ({
        country: row.country || null,
        clicks: Number(row.clicks) || 0,
        unique: Number(row.unique_visitors) || 0,
      })),
      devices: deviceRows.map((row) => ({
        device: row.device,
        clicks: Number(row.clicks) || 0,
      })),
      browsers: browserRows.map((row) => ({ browser: row.browser, clicks: Number(row.clicks) || 0 })),
      os: osRows.map((row) => ({ os: row.os, clicks: Number(row.clicks) || 0 })),
      rules: ruleRows.map((row) => ({
        ruleId: row.rule_id,
        label: resolveRuleLabel(row.rule_id, row.rule_title, rules),
        clicks: Number(row.clicks) || 0,
        unique: Number(row.unique_visitors) || 0,
      })),
    },
    clicks,
  };
}
