import { BASE, marketplaceUrl } from '../lib/http.js';

export const HOSTINGS = ['cloud', 'server', 'datacenter'];
const arr = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const unique = (v) => [...new Set(v.filter((x) => x !== null && x !== undefined && x !== ''))];

export function str(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s || null;
}
export function num(v) { return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null; }
export function int(v) { const n = num(v); return n !== null && Number.isInteger(n) ? n : null; }
const bool = (v) => (typeof v === 'boolean' ? v : null);
function date(v) {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
function url(v) {
  if (typeof v !== 'string' || !v.trim()) return null;
  try {
    const u = new URL(v.trim(), BASE);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}
const href = (l) => (Array.isArray(l) ? l[0]?.href : obj(l).href);
const idFrom = (v) => {
  const s = str(v);
  return s ? s.split('/').filter(Boolean).pop() || null : null;
};

export function plainText(v) {
  if (typeof v !== 'string') return null;
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  const s = v
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
      if (e[0] !== '#') return entities[e.toLowerCase()] ?? m;
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    });
  return str(s.replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n'));
}

const validKey = (k) => typeof k === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}$/.test(k) && k !== '.' && k !== '..';

/** Accepts an app key, a Marketplace listing URL, or a Marketplace REST URL. */
export function normalizeAppInput(raw) {
  let s = String(raw || '').trim();
  if (!s) return null;
  if (/^(marketplace\.)?atlassian\.com\//i.test(s)) s = 'https://' + s;
  if (/^atlassian\.com\//i.test(s)) s = 'https://' + s;
  if (!/^https?:\/\//i.test(s)) {
    if (validKey(s)) return { ref: 'key:' + s, key: s, id: null, slug: null };
    return null;
  }
  try {
    const u = new URL(s);
    if (u.username || u.password) return null;
    let parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (u.hostname === 'www.atlassian.com' || u.hostname === 'atlassian.com') {
      if (parts[0] !== 'marketplace') return null;
      parts = parts.slice(1);
    } else if (u.hostname !== 'marketplace.atlassian.com') return null;

    if (parts[0] === 'apps' && /^\d+$/.test(parts[1] || '')) {
      return { ref: 'id:' + parts[1], key: null, id: parts[1], slug: parts[2] || null };
    }
    const key = parts[0] === 'plugins' ? parts[1]
      : parts[0] === 'rest' && parts[1] === '2' && parts[2] === 'addons' ? parts[3] : null;
    return validKey(key) ? { ref: 'key:' + key, key, id: null, slug: null } : null;
  } catch {
    return null;
  }
}

/** Extract the app key that belongs to a numeric listing ID from the public page. */
export function keyFromHtml(html, id) {
  if (typeof html !== 'string') return null;
  const text = html.replace(/\\+"/g, '"');
  const a = /"appKey":"([A-Za-z0-9_.-]+)"[^{}]{0,300}?"appId":"(\d+)"/g;
  const b = /"appId":"(\d+)"[^{}]{0,300}?"appKey":"([A-Za-z0-9_.-]+)"/g;
  for (const m of text.matchAll(a)) if (m[2] === id && validKey(m[1])) return m[1];
  for (const m of text.matchAll(b)) if (m[1] === id && validKey(m[2])) return m[2];
  return null;
}

export function nextLink(data) {
  const links = data?._links?.next;
  if (!links) return null;
  const list = Array.isArray(links) ? links : [links];
  for (const l of list) {
    if (l?.type && l.type !== 'application/json') continue;
    const u = typeof l?.href === 'string' ? marketplaceUrl(l.href) : null;
    if (u && new URL(u).pathname.startsWith('/rest/2/')) return u;
  }
  return null;
}

const money = (n) => '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** pricing: hosting -> pricing response or null; versions: hosting -> latest version. */
export function parsePricing(pricing, versions) {
  const pricingPlans = [];
  const parents = [];
  for (const hosting of HOSTINGS) {
    const p = pricing?.[hosting];
    if (!p) continue;
    if (str(p.parent)) parents.push(p.parent);
    for (const [list, type] of [[p.items, 'fixed'], [p.perUnitItems, 'per_user']]) {
      for (const item of arr(list)) {
        const amount = num(item?.amount);
        if (amount === null) continue;
        const months = int(item.monthsValid);
        const interval = months === 1 ? 'month' : months === 12 ? 'year' : months ? months + ' months' : null;
        pricingPlans.push({
          hosting,
          name: str(item.editionDescription) || str(item.description) || 'Price tier',
          priceLabel: (amount === 0 ? 'Free' : money(amount)) + (amount > 0 && type === 'per_user' ? '/user' : '') + (amount > 0 && interval ? '/' + interval : ''),
          priceUsd: amount,
          renewalPriceUsd: num(item.renewalAmount),
          interval,
          monthsValid: months,
          unitCount: int(item.unitCount),
          priceType: type,
          editionType: str(item.editionType),
          licenseType: str(item.licenseType),
        });
      }
    }
  }
  return { pricingPlans, parents };
}

export function parseApp(detail, { listing = null, versions = {}, pricing = null, reviewSummary = null } = {}) {
  const d = obj(detail);
  const e = obj(d._embedded);
  const key = str(d.key);
  const name = str(d.name);
  if (!key || !name) return null;
  const alternate = url(href(d._links?.alternate));
  const appId = str(d.id) || str(listing?.id) || alternate?.match(/\/apps\/(\d+)/)?.[1] || null;
  const appUrl = alternate || url(href(listing?._links?.alternate)) || (appId ? BASE + '/apps/' + appId : null);
  const vendor = obj(e.vendor);
  const vendorKey = url(href(vendor._links?.self));
  const dist = obj(e.distribution || listing?._embedded?.distribution);
  const rr = reviewSummary || obj(listing?._embedded?.reviews || e.reviews);
  const reviewCount = int(rr.count);
  const rawRating = num(rr.averageStars);
  const rating = reviewCount === 0 || rawRating === null ? null : Math.round(rawRating * 100) / 100;
  const counts = rr.countPerRating && typeof rr.countPerRating === 'object' ? rr.countPerRating : null;

  const hosting = HOSTINGS.filter((h) => versions[h]);
  const latestVersions = hosting.map((h) => {
    const v = versions[h];
    return {
      hosting: h,
      version: str(v.name),
      releaseDate: str(v.release?.date),
      paymentModel: str(v.paymentModel),
      deployment: h === 'cloud'
        ? (v.deployment?.connect === true ? 'connect' : arr(v.cloud?.appScopes).length || v.cloud?.appId ? 'forge' : 'cloud')
        : h,
    };
  });
  const applications = unique([
    ...arr(listing?._embedded?.applications || e.applications).map((a) => str(a?.key)),
    ...hosting.flatMap((h) => arr(versions[h].compatibilities).map((c) => str(c?.application))),
  ]);
  const paymentModels = unique(hosting.map((h) => str(versions[h].paymentModel)));
  const links = { ...obj(hosting.length ? versions[hosting[0]].vendorLinks : null), ...obj(d.vendorLinks) };

  let pricingPlans = [];
  let pricingSummary = null;
  let hasFreePlan = null;
  let isFree = null;
  let lowestPaidMonthlyPriceUsd = null;
  let pricingLastModified = null;
  if (pricing) {
    pricingPlans = parsePricing(pricing, versions).pricingPlans;
    const commercial = pricingPlans.filter((p) => !p.licenseType || p.licenseType === 'COMMERCIAL');
    const paid = commercial.filter((p) => p.priceUsd > 0);
    const freeVersions = paymentModels.length > 0 && paymentModels.every((m) => m === 'free');
    hasFreePlan = freeVersions || commercial.some((p) => p.priceUsd === 0) ? true : commercial.length ? false : null;
    if (freeVersions) isFree = true;
    else if (commercial.length) isFree = paid.length === 0;
    else if (paymentModels.includes('free')) isFree = false;
    const monthly = paid.filter((p) => p.interval === 'month' && p.priceType === 'fixed').sort((a, b) => a.priceUsd - b.priceUsd)[0];
    const annual = paid.filter((p) => p.interval === 'year' && p.priceType === 'fixed').sort((a, b) => a.priceUsd - b.priceUsd)[0];
    lowestPaidMonthlyPriceUsd = monthly?.priceUsd ?? null;
    const parts = [];
    if (isFree) parts.push('Free');
    else if (hasFreePlan) parts.push('Free plan available');
    if (monthly) parts.push('From ' + monthly.priceLabel + ' (' + monthly.hosting + ', ' + monthly.name + ')');
    else if (annual) parts.push('From ' + annual.priceLabel + ' (' + annual.hosting + ', ' + annual.name + ')');
    else if (paid.length) {
      const p = [...paid].sort((a, b) => a.priceUsd - b.priceUsd)[0];
      parts.push('From ' + p.priceLabel + ' (' + p.hosting + ')');
    }
    pricingSummary = parts.join('. ') || (paymentModels.includes('atlassian') ? 'Paid; no published prices' : 'No published prices');
    const mods = Object.values(pricing).map((p) => date(p?.lastModified)).filter(Boolean).sort();
    pricingLastModified = mods.length ? mods[mods.length - 1] : null;
  }

  const logo = href(listing?._embedded?.logo?._links?.highRes)
    || href(listing?._embedded?.logo?._links?.image)
    || href(e.logo?._links?.highRes)
    || href(e.logo?._links?.image);

  return {
    appKey: key,
    appId,
    appUrl,
    name,
    tagline: str(d.tagLine),
    appDescription: plainText(d.summary),
    listingStatus: str(d.status),
    iconUrl: url(logo),
    rating,
    reviewCount,
    ratingDistribution: counts ? {
      star5: int(counts['5']) ?? 0,
      star4: int(counts['4']) ?? 0,
      star3: int(counts['3']) ?? 0,
      star2: int(counts['2']) ?? 0,
      star1: int(counts['1']) ?? 0,
    } : null,
    totalInstalls: int(dist.totalInstalls),
    totalUsers: int(dist.totalUsers),
    downloads: int(dist.downloads),
    hosting,
    latestVersions,
    worksWith: applications,
    categories: unique(arr(e.categories || listing?._embedded?.categories).map((c) => str(c?.name))),
    keywords: unique(arr(d.tags?.keywords).map((k) => str(k?.name))),
    paymentModels,
    pricingSummary,
    pricingPlans,
    hasFreePlan,
    isFree,
    lowestPaidMonthlyPriceUsd,
    pricingLastModified,
    developerName: str(vendor.name),
    developerId: idFrom(vendorKey),
    developerUrl: url(href(vendor._links?.alternate)),
    developerSupportUrl: url(links.supportTicketSystem || links.support || href(d._links?.support)),
    developerDocumentationUrl: url(links.documentation),
    developerPrivacyUrl: url(links.privacy),
    developerStatusUrl: url(links.appStatusPage),
    cloudFortified: d.programs?.cloudFortified?.status ? d.programs.cloudFortified.status === 'approved' : null,
    storesPersonalData: bool(d.storesPersonalData),
    lastModified: date(d.lastModified),
  };
}

export function parseReview(r, app) {
  const reviewId = typeof r?.id === 'string' || typeof r?.id === 'number' ? String(r.id) : null;
  if (!reviewId) return null;
  return {
    recordType: 'review',
    appKey: app.appKey,
    appId: app.appId,
    appName: app.name,
    reviewId,
    reviewUrl: url(href(r._links?.alternate)) || (app.appUrl ? app.appUrl.split('?')[0] + '?reviewId=' + encodeURIComponent(reviewId) : null),
    rating: num(r.stars),
    reviewDate: date(r.date),
    body: plainText(r.review),
    hosting: str(r.hosting),
    totalVotes: int(r.totalVotes),
    helpfulVotes: int(r.helpfulVotes),
    developerReply: plainText(r._embedded?.response?.text),
  };
}
