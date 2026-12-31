// Polite HTTP client: timeouts, retries with backoff, global pacing. No proxy or auth needed.
export const BASE = 'https://marketplace.atlassian.com';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let minIntervalMs = 350;
let nextSlot = 0;
let cooldownUntil = 0;
export function setMinInterval(ms) { if (Number.isFinite(ms) && ms >= 0) minIntervalMs = ms; }
async function pace() {
  const now = Date.now();
  const slot = Math.max(now, nextSlot, cooldownUntil);
  nextSlot = slot + minIntervalMs;
  if (slot > now) await sleep(slot - now);
}
function startCooldown(ms) { cooldownUntil = Math.max(cooldownUntil, Date.now() + ms); }

/** Only follow links on the official Atlassian Marketplace. */
export function marketplaceUrl(path) {
  try {
    const u = new URL(path, BASE);
    return u.origin === BASE ? u.href : null;
  } catch {
    return null;
  }
}

export async function fetchMarketplace(path, { timeoutMs = 20000, retries = 4, html = false } = {}) {
  const url = marketplaceUrl(path);
  if (!url) return { ok: false, status: 0, data: null, error: 'Invalid Atlassian Marketplace URL' };
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let wait = 800 * 2 ** attempt;
    try {
      await pace();
      let current = url;
      let res;
      for (let hop = 0; ; hop++) {
        res = await fetch(current, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'user-agent': 'Apify-Atlassian-Marketplace-Tracker/0.1',
            accept: html ? 'text/html' : 'application/json',
            'accept-language': 'en-US,en;q=0.9',
          },
        });
        if (res.status < 300 || res.status >= 400) break;
        const location = res.headers.get('location');
        await res.body?.cancel();
        const next = location ? marketplaceUrl(new URL(location, current).href) : null;
        if (!next || hop >= 3) return { ok: false, status: res.status, data: null, error: 'Unexpected redirect' };
        await pace();
        current = next;
      }
      const body = await res.text();
      if (res.ok) {
        if (body.length > 12_000_000) return { ok: false, status: res.status, data: null, error: 'Response too large' };
        if (html) return { ok: true, status: res.status, data: body, error: null };
        try {
          const data = JSON.parse(body);
          if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Unexpected JSON');
          return { ok: true, status: res.status, data, error: null };
        } catch {
          last = { ok: false, status: res.status, data: null, error: 'Invalid JSON response' };
        }
      } else {
        last = { ok: false, status: res.status, data: null, error: 'HTTP ' + res.status };
        if (res.status !== 408 && res.status !== 429 && res.status < 500) return last;
        const header = res.headers.get('retry-after');
        if (header) {
          const secs = Number(header);
          const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(header) - Date.now();
          if (Number.isFinite(ms) && ms > 0) wait = Math.min(ms, 30000);
        } else if (res.status === 429 || res.status === 503 || res.status === 502) {
          wait = Math.min(3000 * 2 ** attempt, 24000);
        }
        if (res.status === 429) startCooldown(wait);
      }
    } catch (err) {
      last = {
        ok: false,
        status: 0,
        data: null,
        error: err?.name === 'AbortError' ? 'timeout after ' + timeoutMs + 'ms' : String(err?.cause?.code || err?.message || err),
      };
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries) await sleep(wait);
  }
  return last;
}
