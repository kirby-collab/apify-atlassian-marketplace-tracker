import { Actor, log } from 'apify';
import { createHash } from 'node:crypto';
import { fetchMarketplace, setMinInterval } from './lib/http.js';
import { HOSTINGS, normalizeAppInput, keyFromHtml, nextLink, parseApp, parseReview, str } from './extractors/marketplace.js';

const APP_EVENT = 'app-snapshot';
const REVIEW_EVENT = 'review-scraped';
const STATE_STORE = 'atlassian-marketplace-tracker-state';

const stats = {
  appsRequested: 0,
  appsFound: 0,
  appsNotFound: 0,
  appsFailed: 0,
  appsFilteredOut: 0,
  reviewsScraped: 0,
  chargedAppSnapshots: 0,
  chargedReviews: 0,
  baseline: 0,
  changed: 0,
  unchanged: 0,
  newReviewsDetected: 0,
  discoveryPagesFetched: 0,
  discoveryErrors: [],
  partialErrors: 0,
  chargeLimitReached: false,
};

function clampInt(v, def, min, max) {
  if (v === null || v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.floor(n)));
}
function asList(v) {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : x?.url ?? x?.value ?? '')).map((s) => String(s).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split('\n').map((s) => s.trim()).filter(Boolean);
  return [];
}
const errText = (r) => r?.error || 'HTTP ' + (r?.status ?? 0);
const absent = (r) => r?.status === 404 || r?.status === 410;
const appPath = (key) => '/rest/2/addons/' + encodeURIComponent(key);
const query = (path, params) => path + '?' + new URLSearchParams(Object.entries(params).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString();

await Actor.init();

const input = (await Actor.getInput()) || {};
async function failInput(message) {
  await Actor.setValue('SUMMARY', { error: message });
  await Actor.fail(message);
  process.exit(1);
}

const appInputs = [...asList(input.appUrls), ...asList(input.apps)];
const searchQueries = [...new Set([...asList(input.searchQueries), ...asList(input.searchTerms)])];
const hosting = input.hosting || 'all';
if (!['all', ...HOSTINGS].includes(hosting)) await failInput('Invalid hosting. Use all, cloud, server, or datacenter.');
const hostings = hosting === 'all' ? HOSTINGS : [hosting];
const maxApps = clampInt(input.maxApps, 24, 1, 1000);
const includeReviews = input.includeReviews !== false;
const maxReviewsPerApp = clampInt(input.maxReviewsPerApp, 20, 0, 2000);
const includePricing = input.includePricing !== false;
const sortMap = { newest: 'recent', recent: 'recent', helpful: 'helpful', highest_rated: 'highest_rated', lowest_rated: 'lowest_rated' };
const reviewSort = input.reviewSort || 'newest';
if (!Object.hasOwn(sortMap, reviewSort)) await failInput('Invalid reviewSort.');
const trackChanges = input.trackChanges !== false;
const monitorName = String(input.monitorName || 'default').replace(/[^a-zA-Z0-9!\-_.'()]/g, '_').slice(0, 80) || 'default';
const changesOnly = input.outputChangesOnly === true;
const maxConcurrency = clampInt(input.maxConcurrency, 3, 1, 5);
const timeoutMs = clampInt(input.requestTimeoutSecs, 20, 5, 60) * 1000;
setMinInterval(clampInt(input.requestIntervalMs, 350, 100, 5000));
const get = (path, html = false) => fetchMarketplace(path, { timeoutMs, html });

if (!appInputs.length && !searchQueries.length) await failInput('No input. Provide at least one of appUrls or searchQueries.');

// ---- Billing ---------------------------------------------------------------
const charging = Actor.getChargingManager();
const isPpe = () => Boolean(charging.getPricingInfo()?.isPayPerEvent);
function remaining(eventName) {
  if (!isPpe()) return Infinity;
  return Math.max(0, charging.calculateMaxEventChargeCountWithinLimit(eventName));
}
async function chargeEvent(eventName, count = 1) {
  if (count <= 0 || !isPpe()) return 0;
  const result = await Actor.charge({ eventName, count });
  if (result?.eventChargeLimitReached) {
    stats.chargeLimitReached = true;
    log.warning('Charge limit reached while charging ' + eventName + '.');
  }
  return typeof result?.chargedCount === 'number' ? result.chargedCount : count;
}
// Serialize writes and charges so concurrent workers respect the user's spending limit.
let outputQueue = Promise.resolve();
function serialized(fn) {
  const p = outputQueue.then(fn, fn);
  outputQueue = p.catch(() => {});
  return p;
}

// ---- Discovery -------------------------------------------------------------
/** canonical key or unresolved reference -> { key, sources, listing, id, error } */
const targets = new Map();
const invalidInputs = [];
function addTarget(id, data, source) {
  if (!targets.has(id)) targets.set(id, { ...data, sources: [] });
  targets.get(id).sources.push(source);
}

async function resolveUrl(n) {
  if (n.slug) {
    const text = n.slug.replace(/[-_]+/g, ' ').trim();
    const r = await get(query('/rest/2/addons', { text, limit: 50 }));
    if (r.ok) {
      const match = (r.data._embedded?.addons || []).find((a) => String(a.id) === n.id && str(a.key));
      if (match) return { key: match.key, listing: match };
    }
  }
  const page = await get('/apps/' + n.id, true);
  if (page.ok) {
    const key = keyFromHtml(page.data, n.id);
    if (key) return { key, listing: null };
    return { error: 'Could not resolve Marketplace app URL', status: page.status };
  }
  return { error: absent(page) ? 'App listing not found (removed or wrong URL)' : errText(page), status: page.status };
}

const seenIds = new Map();
for (const raw of appInputs) {
  const n = normalizeAppInput(raw);
  if (!n) { invalidInputs.push(raw); continue; }
  const source = { type: 'input', value: raw, position: null };
  if (n.id && seenIds.has(n.id)) { addTarget(seenIds.get(n.id), {}, source); continue; }
  if (n.key && targets.has(n.key)) { addTarget(n.key, {}, source); continue; }
  if (targets.size >= maxApps) continue;
  if (n.key) {
    addTarget(n.key, { key: n.key, listing: null }, source);
    continue;
  }
  const resolved = await resolveUrl(n);
  if (resolved.key) {
    seenIds.set(n.id, resolved.key);
    addTarget(resolved.key, { key: resolved.key, listing: resolved.listing, id: n.id }, source);
  } else {
    addTarget(n.ref, { key: null, id: n.id, error: resolved.error, status: resolved.status }, source);
  }
}

for (const q of searchQueries) {
  let collected = 0;
  let position = 0;
  let offset = 0;
  const visited = new Set();
  while (targets.size < maxApps) {
    const limit = Math.min(50, Math.max(1, maxApps - targets.size));
    const path = query('/rest/2/addons', { text: q, hosting: hosting === 'all' ? null : hosting, limit, offset, withVersion: 'true' });
    if (visited.has(path)) break;
    visited.add(path);
    const r = await get(path);
    stats.discoveryPagesFetched++;
    if (!r.ok) {
      log.warning('Search "' + q + '": ' + errText(r));
      stats.discoveryErrors.push({ query: q, error: errText(r), httpStatus: r.status });
      break;
    }
    const batch = r.data._embedded?.addons;
    if (!Array.isArray(batch)) {
      stats.discoveryErrors.push({ query: q, error: 'Unexpected search response', httpStatus: r.status });
      break;
    }
    if (!batch.length) break;
    for (const a of batch) {
      position++;
      const key = str(a?.key);
      if (!key) continue;
      const existing = targets.get(key);
      const source = { type: 'search', value: q, position };
      if (existing) {
        if (!existing.listing) existing.listing = a;
        if (!existing.sources.some((s) => s.type === 'search' && s.value === q)) existing.sources.push(source);
        continue;
      }
      if (targets.size >= maxApps) break;
      addTarget(key, { key, listing: a, id: str(a.id) }, source);
      collected++;
    }
    offset += batch.length;
    if (!r.data._links?.next || (typeof r.data.count === 'number' && offset >= r.data.count)) break;
  }
  log.info('search "' + q + '": discovered ' + collected + ' new apps.');
}

stats.appsRequested = targets.size;
log.info('Tracking ' + targets.size + ' unique apps.');

// ---- State -----------------------------------------------------------------
const stateStore = trackChanges ? await Actor.openKeyValueStore(STATE_STORE) : null;
const stateKey = (key) => monitorName + '__' + hosting + '__' + key.replace(/[^a-zA-Z0-9!\-_.'()]/g, '_').slice(0, 100)
  + '__' + createHash('sha256').update(key).digest('hex').slice(0, 10);

// ---- Per-app processing ----------------------------------------------------
async function fetchReviews(key) {
  const reviews = [];
  const seen = new Set();
  const warnings = [];
  const want = includeReviews ? maxReviewsPerApp : 0;
  let summary = null;
  let complete = true;

  const base = appPath(key) + '/reviews';
  const filtered = hosting === 'all' ? null : hosting;

  // Public review aggregates live here. The single-app endpoint can report different,
  // including historical, review totals.
  let path = query(base, { limit: filtered ? 1 : (want ? Math.min(50, want) : 1), offset: 0, sort: sortMap[reviewSort] });
  const first = await get(path);
  if (first.ok) summary = first.data;
  else {
    warnings.push('Review summary: ' + errText(first));
    complete = false;
    return { reviews, summary, warnings, complete };
  }
  if (!want || summary.count === 0) return { reviews, summary, warnings, complete };

  let current = first;
  if (filtered) {
    path = query(base, { limit: Math.min(50, want), offset: 0, sort: sortMap[reviewSort], hosting: filtered });
    current = await get(path);
  }
  const visited = new Set([path]);
  for (let page = 0; page < 2200; page++) {
    if (!current.ok) {
      warnings.push('Reviews: ' + errText(current));
      complete = false;
      break;
    }
    const batch = current.data._embedded?.reviews;
    if (!Array.isArray(batch)) {
      if (current.data.count !== 0) {
        warnings.push('Reviews: unexpected response');
        complete = false;
      }
      break;
    }
    for (const r of batch) {
      if (reviews.length >= want) break;
      const id = r?.id != null ? String(r.id) : null;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (filtered && r.hosting && r.hosting !== filtered) continue;
      reviews.push(r);
    }
    if (reviews.length >= want || !batch.length) break;
    const next = nextLink(current.data);
    if (current.data._links?.next && !next) {
      warnings.push('Reviews: invalid next page link');
      complete = false;
      break;
    }
    if (!next) break;
    // Shrink the last page to avoid downloading reviews that will not be returned.
    const u = new URL(next);
    if (u.pathname !== new URL(base, 'https://marketplace.atlassian.com').pathname) {
      warnings.push('Reviews: unexpected next page link');
      complete = false;
      break;
    }
    const need = want - reviews.length;
    if (Number(u.searchParams.get('limit')) > need) u.searchParams.set('limit', String(Math.max(1, Math.min(50, need))));
    path = u.href;
    if (visited.has(path)) break;
    visited.add(path);
    current = await get(path);
  }
  return { reviews, summary, warnings, complete };
}

async function emitFailure(target, { status, appKey = target.key, httpStatus = null, error }) {
  if (status === 'not_found') stats.appsNotFound++; else stats.appsFailed++;
  await Actor.pushData({
    recordType: 'app',
    status,
    appKey: appKey || null,
    appId: target.id || null,
    appUrl: target.id ? 'https://marketplace.atlassian.com/apps/' + target.id : null,
    sources: target.sources,
    httpStatus,
    error,
    charged: false,
    scrapedAt: new Date().toISOString(),
  });
}

const processed = new Set();
async function processApp(target) {
  if (!target.key) {
    await emitFailure(target, {
      status: target.status === 404 || target.status === 410 ? 'not_found' : 'error',
      httpStatus: target.status || 0,
      error: target.error,
    });
    return;
  }
  if (processed.has(target.key)) return;
  processed.add(target.key);
  const scrapedAt = new Date().toISOString();
  const key = target.key;
  const res = await get(appPath(key));
  if (!res.ok) {
    await emitFailure(target, {
      status: absent(res) ? 'not_found' : res.status === 429 || res.status === 403 ? 'blocked' : 'error',
      httpStatus: res.status,
      error: absent(res) ? 'App listing not found (removed or wrong app key)' : errText(res),
    });
    return;
  }
  const detail = res.data;
  if (!str(detail.key) || !str(detail.name)) {
    await emitFailure(target, { status: 'parse_error', httpStatus: res.status, error: 'Could not parse app listing' });
    return;
  }
  const canonical = detail.key;
  if (canonical !== key) {
    if (processed.has(canonical) || targets.has(canonical)) return;
    processed.add(canonical);
  }

  const versions = {};
  for (const h of hostings) {
    const v = await get(query(appPath(canonical) + '/versions', { hosting: h, limit: 1 }));
    if (absent(v)) continue;
    if (!v.ok) {
      await emitFailure(target, { status: 'error', httpStatus: v.status, error: 'Could not fetch ' + h + ' version: ' + errText(v) });
      return;
    }
    const list = v.data._embedded?.versions;
    if (!Array.isArray(list) && v.data.count !== 0) {
      await emitFailure(target, { status: 'parse_error', httpStatus: v.status, error: 'Could not parse ' + h + ' version' });
      return;
    }
    if (list?.[0]) versions[h] = list[0];
  }
  if (hosting !== 'all' && !versions[hosting]) {
    stats.appsFilteredOut++;
    log.info(canonical + ': skipped, no ' + hosting + ' version.');
    return;
  }

  let pricing = null;
  if (includePricing) {
    pricing = {};
    for (const h of HOSTINGS.filter((x) => versions[x])) {
      const p = await get(appPath(canonical) + '/pricing/' + h + '/live');
      if (absent(p)) { pricing[h] = null; continue; }
      if (!p.ok) {
        await emitFailure(target, { status: 'error', httpStatus: p.status, error: 'Could not fetch ' + h + ' pricing: ' + errText(p) });
        return;
      }
      pricing[h] = p.data;
    }
  }

  const rv = await fetchReviews(canonical);
  const app = parseApp(detail, { listing: target.listing, versions, pricing, reviewSummary: rv.summary });
  if (!app) {
    await emitFailure(target, { status: 'parse_error', httpStatus: res.status, error: 'Could not parse app listing' });
    return;
  }
  const reviews = rv.reviews.map((r) => parseReview(r, app)).filter(Boolean);
  if (rv.warnings.length) {
    stats.partialErrors += rv.warnings.length;
    for (const w of rv.warnings) log.warning(canonical + ': ' + w);
  }

  await serialized(async () => {
    const skey = stateKey(canonical);
    const prev = stateStore ? await stateStore.getValue(skey) : null;
    const reviewsActive = includeReviews && maxReviewsPerApp > 0 && rv.complete;
    const prices = includePricing ? JSON.stringify(app.pricingPlans.map((p) => [p.hosting, p.name, p.priceUsd, p.renewalPriceUsd, p.interval, p.unitCount, p.priceType, p.licenseType])) : null;
    const cur = {
      rating: app.rating,
      reviewCount: app.reviewCount,
      pricingKey: includePricing ? prices : prev?.pricingKey ?? null,
      pricingSummary: includePricing ? app.pricingSummary : prev?.pricingSummary ?? null,
      name: app.name,
      developerName: app.developerName,
      versions: app.latestVersions.map((v) => v.hosting + ':' + (v.version || '')).join(' | '),
      reviewIds: reviewsActive ? reviews.map((r) => r.reviewId) : prev?.reviewIds ?? null,
      scrapedAt,
    };

    let changeStatus = 'not_tracked';
    const changes = [];
    let previousScrapedAt = null;
    let newReviewIds = [];
    if (stateStore) {
      if (!prev) changeStatus = 'baseline';
      else {
        previousScrapedAt = prev.scrapedAt || null;
        for (const [field, stateField] of [['rating', 'rating'], ['reviewCount', 'reviewCount'], ['pricing', 'pricingKey'], ['pricingSummary', 'pricingSummary'], ['name', 'name'], ['developerName', 'developerName'], ['versions', 'versions']]) {
          if (!includePricing && (field === 'pricing' || field === 'pricingSummary')) continue;
          if ((field === 'pricing' || field === 'pricingSummary') && prev[stateField] == null) continue;
          if ((field === 'rating' || field === 'reviewCount') && !rv.summary) continue;
          const before = prev[stateField] ?? null;
          const after = cur[stateField] ?? null;
          if (before !== after) changes.push({ field, before, after });
        }
        if (reviewsActive && Array.isArray(prev.reviewIds)) {
          const old = new Set(prev.reviewIds);
          newReviewIds = cur.reviewIds.filter((id) => !old.has(id));
          if (newReviewIds.length) changes.push({ field: 'newReviews', before: null, after: newReviewIds.length });
        }
        if (reviewsActive && Array.isArray(prev.reviewIds)) cur.reviewIds = [...new Set([...cur.reviewIds, ...prev.reviewIds])].slice(0, 2000);
        if (!rv.summary) { cur.rating = prev.rating ?? null; cur.reviewCount = prev.reviewCount ?? null; }
        changeStatus = changes.length ? 'changed' : 'unchanged';
      }
    }

    const emitApp = !stateStore || !changesOnly || changeStatus !== 'unchanged';
    if (emitApp && remaining(APP_EVENT) < 1) {
      stats.chargeLimitReached = true;
      return;
    }

    let reviewsToEmit = reviews;
    if (stateStore && changesOnly && changeStatus !== 'baseline') {
      const fresh = new Set(newReviewIds);
      reviewsToEmit = reviews.filter((r) => fresh.has(r.reviewId));
    }

    let charged = 0;
    if (emitApp) {
      // Charge first (serialized) to learn the actual billed amount, then persist the record.
      charged = await chargeEvent(APP_EVENT, 1);
      if (isPpe() && charged === 0) {
        stats.chargeLimitReached = true;
        return;
      }
      stats.chargedAppSnapshots += charged;

      const appRecord = {
        recordType: 'app',
        status: 'found',
        ...app,
        sources: target.sources,
        reviewsScraped: reviewsToEmit.length,
        changeStatus,
        changes,
        previousScrapedAt,
        newReviewIds,
        monitorName: stateStore ? monitorName : null,
        httpStatus: res.status,
        charged: charged > 0,
        warnings: rv.warnings,
        error: null,
        scrapedAt,
      };

      if (reviewsToEmit.length) {
        const available = remaining(REVIEW_EVENT);
        if (reviewsToEmit.length > available) {
          reviewsToEmit = reviewsToEmit.slice(0, available);
          appRecord.reviewsScraped = reviewsToEmit.length;
          stats.chargeLimitReached = true;
        }
      }
      await Actor.pushData(appRecord);
      stats.appsFound++;
    } else {
      stats.appsFound++;
      const available = remaining(REVIEW_EVENT);
      if (reviewsToEmit.length > available) reviewsToEmit = reviewsToEmit.slice(0, available);
    }

    if (reviewsToEmit.length) {
      const fresh = new Set(newReviewIds);
      let rows = reviewsToEmit.map((r) => ({
        ...r,
        isNewSinceLastRun: stateStore && changeStatus !== 'baseline' && Array.isArray(prev?.reviewIds) ? fresh.has(r.reviewId) : null,
        scrapedAt,
      }));
      const count = await chargeEvent(REVIEW_EVENT, rows.length);
      stats.chargedReviews += count;
      if (isPpe()) rows = rows.slice(0, count);
      // Save reviews in chunks to keep request sizes small.
      for (let i = 0; i < rows.length; i += 50) {
        await Actor.pushData(rows.slice(i, i + 50));
        stats.reviewsScraped += Math.min(50, rows.length - i);
      }
    }

    if (stateStore) {
      stats[changeStatus]++;
      stats.newReviewsDetected += newReviewIds.length;
      await stateStore.setValue(skey, cur);
    }
  });
}

const list = [...targets.values()];
let idx = 0;
await Promise.all(Array.from({ length: Math.min(maxConcurrency, list.length) }, async () => {
  while (idx < list.length) {
    const target = list[idx++];
    if (stats.chargeLimitReached) return;
    try {
      await processApp(target);
    } catch (err) {
      // A storage or billing failure must not create a second, possibly misleading record.
      stats.appsFailed++;
      log.error((target.key || target.id) + ': ' + (err?.message || err));
      stats.unexpectedErrors = (stats.unexpectedErrors || 0) + 1;
    }
  }
}));

for (const raw of invalidInputs) {
  await Actor.pushData({
    recordType: 'app',
    status: 'invalid_input',
    appKey: null,
    appId: null,
    appUrl: null,
    sources: [{ type: 'input', value: raw, position: null }],
    httpStatus: null,
    error: 'Not an Atlassian Marketplace app key or URL',
    charged: false,
    scrapedAt: new Date().toISOString(),
  });
}

const summary = {
  ...stats,
  invalidInputs: invalidInputs.length,
  uniqueAppsTargeted: targets.size,
  hosting,
  includePricing,
  trackChanges,
  monitorName: trackChanges ? monitorName : null,
  finishedAt: new Date().toISOString(),
};
await Actor.setValue('SUMMARY', summary);
log.info('Done. ' + JSON.stringify(summary));
if (stats.unexpectedErrors || (stats.appsFound === 0 && (stats.appsFailed > 0 || stats.discoveryErrors.length > 0))) {
  await Actor.fail('Run failed: no apps were scraped successfully or an unexpected error occurred. See SUMMARY for details.');
} else {
  await Actor.exit();
}
