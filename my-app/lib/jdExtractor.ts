import { rateLimitedFetch } from './rateLimiter';
import { fetchWithRetry } from './retryManager';

export type ExtractionMethod = 'jsonld' | 'api' | 'html';

export interface ExtractedJD {
  text: string;
  method: ExtractionMethod;
  confidence: 'high' | 'low';
  finalUrl?: string;
}

interface CachedJD {
  data: ExtractedJD;
  cachedAt: number;
}

// In-memory cache for JD extraction (6h TTL)
const jdCache = new Map<string, CachedJD>();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function passesQualityGate(text: string): boolean {
  // Require >400 chars after cleanup
  if (text.length < 400) return false;

  // Match requirement keywords
  const keywordPattern =
    /responsibilit|qualificat|requirement|experience with|you'll|you will|required skills|key qualifications/i;
  return keywordPattern.test(text);
}

function stripBoilerplate(text: string): string {
  // Remove common footer/header boilerplate
  const lines = text.split('\n');
  const filtered = lines
    .filter(
      (line) =>
        !line.match(
          /^(posted|copyright|all rights|follow us|share this|apply now|posted on|about us|contact|privacy|terms)/i
        )
    )
    .join('\n');

  return filtered.trim();
}

function stripHtmlTags(html: string): string {
  // Strip specific tags: script, style, nav, header, footer, aside
  let result = html;
  result = result.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  result = result.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
  result = result.replace(/<nav[^>]*>[\s\S]*?<\/nav>/gi, '');
  result = result.replace(/<header[^>]*>[\s\S]*?<\/header>/gi, '');
  result = result.replace(/<footer[^>]*>[\s\S]*?<\/footer>/gi, '');
  result = result.replace(/<aside[^>]*>[\s\S]*?<\/aside>/gi, '');
  // Strip all remaining tags
  result = result.replace(/<[^>]+>/g, ' ');
  result = result.replace(/\s+/g, ' ');
  return result.trim();
}

function getLargestTextBlock(html: string): string {
  // Find the largest block of text (likely the main content)
  const divPattern =
    /<(div|section|article|main|content)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let largest = '';

  let match;
  while ((match = divPattern.exec(html)) !== null) {
    const text = stripHtmlTags(match[2]);
    if (text.length > largest.length) {
      largest = text;
    }
  }

  return largest || stripHtmlTags(html);
}

function truncateAroundHeadings(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;

  // Find requirement-related headings
  const requirementPattern =
    /^(requirements|qualifications|responsibilities|responsibilities|required skills|about the role|job description)$/i;

  const lines = text.split('\n');
  let result = '';

  for (let i = 0; i < lines.length && result.length < maxChars; i++) {
    const line = lines[i];
    result += line + '\n';

    // If we found a requirement heading and we're past it, continue
    if (requirementPattern.test(line.trim())) {
      // Prioritize content after this heading
      for (let j = i + 1; j < lines.length && result.length < maxChars; j++) {
        result += lines[j] + '\n';
      }
      break;
    }
  }

  return result.substring(0, maxChars).trim();
}

async function extractFromJsonLD(html: string): Promise<string | null> {
  try {
    const jsonLdPattern =
      /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
    let match;

    while ((match = jsonLdPattern.exec(html)) !== null) {
      const jsonText = match[1];
      try {
        const json = JSON.parse(jsonText);

        // Check if it's a JobPosting schema
        if (
          json['@type'] === 'JobPosting' ||
          json.type === 'JobPosting'
        ) {
          const parts: string[] = [];

          if (json.description) parts.push(String(json.description));
          if (json.qualifications) parts.push(String(json.qualifications));
          if (json.responsibilities) parts.push(String(json.responsibilities));
          if (json.skills) {
            const skills = Array.isArray(json.skills)
              ? json.skills.join(', ')
              : String(json.skills);
            parts.push(skills);
          }

          if (parts.length > 0) {
            return parts.join('\n\n');
          }
        }
      } catch {
        // Skip malformed JSON
        continue;
      }
    }

    return null;
  } catch {
    return null;
  }
}

async function extractFromKnownAPIs(url: string, finalUrl: string): Promise<string | null> {
  try {
    const hostname = new URL(finalUrl).hostname;

    // Greenhouse
    if (hostname.includes('greenhouse.io')) {
      const jobId = finalUrl.match(/\/jobs\/(\d+)/)?.[1];
      if (jobId) {
        const apiUrl = `https://job-boards.greenhouse.io/api/v1/boards/${hostname.split('.')[0]}/jobs/${jobId}`;
        const res = await rateLimitedFetch(apiUrl, () =>
          fetchWithRetry(apiUrl, {
            timeoutMs: 8000,
            maxRetries: 2,
          })
        );
        const data = (await res.json()) as any;
        if (data.content) {
          return stripHtmlTags(data.content);
        }
      }
    }

    // Lever
    if (hostname.includes('lever.co')) {
      const match = finalUrl.match(/\/postings\/([^/]+)\/([^/]+)/);
      if (match) {
        const [, org, id] = match;
        const apiUrl = `https://api.lever.co/v0/postings/${org}/${id}`;
        const res = await rateLimitedFetch(apiUrl, () =>
          fetchWithRetry(apiUrl, {
            timeoutMs: 8000,
            maxRetries: 2,
          })
        );
        const data = (await res.json()) as any;
        if (data.data && data.data.content) {
          return stripHtmlTags(data.data.content);
        }
      }
    }

    // Ashby
    if (hostname.includes('ashby.com') || hostname.includes('jobs.ashby.com')) {
      // Ashby requires a different approach; skip for now
      return null;
    }

    return null;
  } catch {
    return null;
  }
}

async function extractFromHTML(html: string): Promise<string | null> {
  try {
    const largest = getLargestTextBlock(html);
    return largest.length > 0 ? largest : null;
  } catch {
    return null;
  }
}

/**
 * The remote host (or the CDN in front of it) rate-limited us. Distinct from a
 * dead or unparseable page: callers should retry soon, not mark the URL bad.
 */
export class ThrottledError extends Error {
  constructor(message: string, readonly retryAfterMs?: number) {
    super(message);
    this.name = 'ThrottledError';
  }
}

function parseRetryAfterMs(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/** Called with every URL about to be fetched, including each redirect hop. Throws to refuse. */
export type UrlGuard = (url: string) => Promise<void>;

const MAX_REDIRECTS = 5;

/**
 * Unattended callers (the scrape pipeline's term worker) fetch URLs scraped from
 * third-party repos, so redirects are followed by hand and every hop is
 * validated — a public URL that 302s to an internal address is refused. The
 * default path (user-initiated tailoring) is unchanged.
 */
async function fetchGuarded(
  startUrl: string,
  guard: UrlGuard,
  headers?: Record<string, string>,
): Promise<{ html: string; finalUrl: string }> {
  let current = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await guard(current);
    const res = await rateLimitedFetch(current, () =>
      fetch(current, { redirect: 'manual', headers, signal: AbortSignal.timeout(10000) }),
    );
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new Error(`Redirect without Location from ${current}`);
      current = new URL(location, current).toString();
      continue;
    }
    if (res.status === 429) {
      throw new ThrottledError('HTTP 429', parseRetryAfterMs(res.headers.get('retry-after')));
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { html: await res.text(), finalUrl: current };
  }
  throw new Error('Too many redirects');
}

async function fetchWithFollowRedirects(
  url: string,
  guard?: UrlGuard,
): Promise<{ html: string; finalUrl: string }> {
  if (guard) return fetchGuarded(url, guard);
  return rateLimitedFetch(url, async () => {
    const res = await fetchWithRetry(url, {
      timeoutMs: 10000,
      maxRetries: 2,
    });
    const html = await res.text();
    return { html, finalUrl: res.url };
  });
}

/**
 * Workday career sites are JS shells and their HTML pages answer every
 * non-browser client with a Cloudflare 429, but each posting is also served as
 * JSON at /wday/cxs/{tenant}/{site}/job/... . Returns that URL for a Workday
 * posting URL, or null for anything else.
 */
export function workdayApiUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const m = host.match(/^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/);
  if (!m || u.protocol !== 'https:') return null;
  let parts = u.pathname.split('/').filter(Boolean);
  if (parts[0] && /^[a-z]{2}-[A-Za-z]{2}$/.test(parts[0])) parts = parts.slice(1); // locale
  if (parts.length < 3 || parts[1] !== 'job') return null;
  const [site, ...rest] = parts;
  return `https://${host}/wday/cxs/${m[1]}/${site}/${rest.join('/')}`;
}

/**
 * Cloudflare throttles Workday per client and tenant. Retry with backoff, and
 * once a tenant has answered 429 twice in a row stop asking it for a while:
 * hammering a throttled host only extends the penalty window. State is
 * per-process, which is the right scope for a warm Lambda instance.
 */
const WORKDAY_ATTEMPTS = 3;
const WORKDAY_BACKOFF_MS = 2000;
const WORKDAY_MAX_RETRY_AFTER_MS = 10_000;
const WORKDAY_BREAKER_THRESHOLD = 2;
const WORKDAY_BREAKER_COOLDOWN_MS = 60_000;

const workdayBreaker = new Map<string, { throttled: number; openUntil: number }>();

/** Test hook. */
export function resetWorkdayBreaker(): void {
  workdayBreaker.clear();
}

function isThrottle(err: unknown): err is Error {
  return err instanceof ThrottledError || (err instanceof Error && /HTTP 429/.test(err.message));
}

function throttleRetryAfter(err: Error): number | undefined {
  if (err instanceof ThrottledError) return err.retryAfterMs;
  return parseRetryAfterMs(err.message.match(/Retry-After:\s*(\S+)/i)?.[1]);
}

async function extractFromWorkday(apiUrl: string, guard?: UrlGuard): Promise<string | null> {
  const headers = { Accept: 'application/json' };
  const host = new URL(apiUrl).hostname;
  const state = workdayBreaker.get(host) ?? { throttled: 0, openUntil: 0 };
  workdayBreaker.set(host, state);

  for (let attempt = 1; attempt <= WORKDAY_ATTEMPTS; attempt++) {
    if (Date.now() < state.openUntil) {
      throw new ThrottledError(`HTTP 429 (breaker open for ${host})`);
    }
    try {
      let body: string;
      if (guard) {
        body = (await fetchGuarded(apiUrl, guard, headers)).html;
      } else {
        body = await rateLimitedFetch(apiUrl, async () =>
          (await fetchWithRetry(apiUrl, { timeoutMs: 10000, maxRetries: 2, headers })).text(),
        );
      }
      state.throttled = 0;
      const info = (JSON.parse(body) as any)?.jobPostingInfo;
      // Deliberately ignores info.startDate: that is when the posting went live,
      // not when the job starts, so it must not feed start-date inference.
      return typeof info?.jobDescription === 'string' ? stripHtmlTags(info.jobDescription) : null;
    } catch (err) {
      if (!isThrottle(err)) throw err;
      const retryAfterMs = throttleRetryAfter(err);
      state.throttled += 1;
      if (state.throttled >= WORKDAY_BREAKER_THRESHOLD) {
        state.openUntil = Date.now() + WORKDAY_BREAKER_COOLDOWN_MS;
        state.throttled = 0;
        throw new ThrottledError(`HTTP 429 (${host})`, retryAfterMs);
      }
      if (attempt === WORKDAY_ATTEMPTS) throw new ThrottledError(`HTTP 429 (${host})`, retryAfterMs);
      const wait = retryAfterMs !== undefined
        ? Math.min(retryAfterMs, WORKDAY_MAX_RETRY_AFTER_MS)
        : WORKDAY_BACKOFF_MS * attempt + Math.random() * 500;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  return null;
}

export async function extractJD(url: string, options?: { guard?: UrlGuard }): Promise<ExtractedJD> {
  // Check cache first
  const cached = jdCache.get(url);
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  try {
    // Workday's HTML is always throttled, so go straight to its JSON endpoint.
    const workdayApi = workdayApiUrl(url);
    if (workdayApi) {
      const wdText = await extractFromWorkday(workdayApi, options?.guard);
      const cleaned = wdText ? stripBoilerplate(wdText) : '';
      const result: ExtractedJD = {
        text: cleaned ? truncateAroundHeadings(cleaned, 8000) : '',
        method: 'api',
        confidence: cleaned && passesQualityGate(cleaned) ? 'high' : 'low',
        finalUrl: url,
      };
      jdCache.set(url, { data: result, cachedAt: Date.now() });
      return result;
    }

    const { html, finalUrl } = await fetchWithFollowRedirects(url, options?.guard);

    // Strategy 1: JSON-LD (before any script stripping)
    let text = await extractFromJsonLD(html);
    if (text && passesQualityGate(stripBoilerplate(text))) {
      const result: ExtractedJD = {
        text: stripBoilerplate(text),
        method: 'jsonld',
        confidence: 'high',
        finalUrl,
      };
      jdCache.set(url, { data: result, cachedAt: Date.now() });
      return result;
    }

    // Strategy 2: Known-host APIs
    text = await extractFromKnownAPIs(url, finalUrl);
    if (text && passesQualityGate(stripBoilerplate(text))) {
      const result: ExtractedJD = {
        text: stripBoilerplate(text),
        method: 'api',
        confidence: 'high',
        finalUrl,
      };
      jdCache.set(url, { data: result, cachedAt: Date.now() });
      return result;
    }

    // Strategy 3: Generic HTML
    text = await extractFromHTML(html);
    if (text) {
      text = stripBoilerplate(text);
      const confidence = passesQualityGate(text) ? 'high' : 'low';

      // Truncate to 8000 chars, slicing around requirement headings
      const truncated = truncateAroundHeadings(text, 8000);

      const result: ExtractedJD = {
        text: truncated,
        method: 'html',
        confidence,
        finalUrl,
      };
      jdCache.set(url, { data: result, cachedAt: Date.now() });
      return result;
    }

    // Fallback: could not extract anything meaningful
    const result: ExtractedJD = {
      text: '',
      method: 'html',
      confidence: 'low',
      finalUrl,
    };
    jdCache.set(url, { data: result, cachedAt: Date.now() });
    return result;
  } catch (error) {
    if (error instanceof ThrottledError) throw error;
    console.error('JD extraction failed:', error);
    throw new Error(`Failed to extract job description from ${url}`);
  }
}

export function clearJDCache(): void {
  jdCache.clear();
}

export function getJDCacheStats() {
  return {
    cachedUrls: jdCache.size,
    entries: Array.from(jdCache.entries()).map(([url, cached]) => ({
      url,
      method: cached.data.method,
      confidence: cached.data.confidence,
      age: Date.now() - cached.cachedAt,
    })),
  };
}
