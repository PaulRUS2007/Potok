import crypto from 'node:crypto';
import { DEFAULT_RULE_LABEL, ruleTitle } from '../public/assets/routing.js';

export function generatePublicId() {
  return crypto.randomBytes(6).toString('base64url');
}

export function parseRules(row) {
  if (!row || !row.rules_json) return [];
  try {
    const parsed = JSON.parse(row.rules_json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function normalizeId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function serializeCampaign(row, baseUrl, { includeRules = true } = {}) {
  const rules = parseRules(row);
  const campaign = {
    id: Number(row.id),
    name: row.name,
    publicId: row.public_id,
    publicUrl: `${baseUrl}/c/${row.public_id}`,
    status: row.status,
    defaultUrl: row.default_url,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
  if (includeRules) campaign.rules = rules;
  else campaign.rulesCount = rules.length;
  return campaign;
}

export function resolveRuleLabel(ruleId, snapshot, rules) {
  if (ruleId === 'default') return DEFAULT_RULE_LABEL;
  if (Array.isArray(rules)) {
    const index = rules.findIndex((rule) => rule && rule.id === ruleId);
    if (index !== -1) return ruleTitle(rules[index], index);
  }
  return snapshot || 'Удалённое правило';
}

export function serializeClickRow(row, { rules = null } = {}) {
  return {
    id: Number(row.id),
    clickId: row.click_id,
    createdAt: Number(row.created_at),
    day: row.day,
    country: row.country || null,
    device: row.device,
    os: row.os,
    browser: row.browser,
    language: row.language || null,
    referrer: row.referrer || null,
    ruleId: row.rule_id,
    ruleLabel: resolveRuleLabel(row.rule_id, row.rule_title, rules),
    destinationUrl: row.destination_url,
    ...(row.campaign_name !== undefined
      ? { campaignId: Number(row.campaign_id), campaignName: row.campaign_name }
      : {}),
  };
}

export function getCampaignRowById(db, id) {
  return db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id) || null;
}

export function getCampaignRowByPublicId(db, publicId) {
  return db.prepare('SELECT * FROM campaigns WHERE public_id = ?').get(publicId) || null;
}

export function createCampaign(db, data) {
  const now = Date.now();
  let publicId = null;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = generatePublicId();
    const existing = db.prepare('SELECT 1 AS found FROM campaigns WHERE public_id = ?').get(candidate);
    if (!existing) {
      publicId = candidate;
      break;
    }
  }
  if (!publicId) throw new Error('Не удалось сгенерировать уникальный идентификатор кампании');

  const result = db
    .prepare(
      `INSERT INTO campaigns (public_id, name, status, default_url, rules_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(publicId, data.name, data.status, data.defaultUrl, JSON.stringify(data.rules || []), now, now);

  return getCampaignRowById(db, Number(result.lastInsertRowid));
}

export function updateCampaign(db, id, data) {
  const existing = getCampaignRowById(db, id);
  if (!existing) return null;
  const now = Date.now();
  db.prepare(
    `UPDATE campaigns
     SET name = ?, status = ?, default_url = ?, rules_json = ?, updated_at = ?
     WHERE id = ?`,
  ).run(data.name, data.status, data.defaultUrl, JSON.stringify(data.rules || []), now, id);
  return getCampaignRowById(db, id);
}

export function updateCampaignStatus(db, id, status) {
  const existing = getCampaignRowById(db, id);
  if (!existing) return null;
  const now = Date.now();
  db.prepare('UPDATE campaigns SET status = ?, updated_at = ? WHERE id = ?').run(status, now, id);
  return getCampaignRowById(db, id);
}

export function deleteCampaign(db, id) {
  const result = db.prepare('DELETE FROM campaigns WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}

export function listCampaignRows(db, today) {
  return db
    .prepare(
      `SELECT c.*,
        (SELECT COUNT(*) FROM clicks cl WHERE cl.campaign_id = c.id) AS clicks_total,
        (SELECT COUNT(DISTINCT cl.visitor_hash) FROM clicks cl WHERE cl.campaign_id = c.id) AS unique_total,
        (SELECT COUNT(*) FROM clicks cl WHERE cl.campaign_id = c.id AND cl.day = ?) AS clicks_today
       FROM campaigns c
       ORDER BY c.created_at DESC, c.id DESC`,
    )
    .all(today);
}

export function insertClick(db, click) {
  db.prepare(
    `INSERT INTO clicks
      (campaign_id, click_id, created_at, day, country, device, os, browser, language, referrer,
       rule_id, rule_title, destination_url, visitor_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    click.campaignId,
    click.clickId,
    click.createdAt,
    click.day,
    click.country,
    click.device,
    click.os,
    click.browser,
    click.language,
    click.referrer,
    click.ruleId,
    click.ruleTitle,
    click.destinationUrl,
    click.visitorHash,
  );
}
