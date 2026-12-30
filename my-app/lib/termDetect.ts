/**
 * Internship term detection.
 *
 * A term is a TYPE (Summer, Fall, Winter, Spring, Co-op, Other) plus an optional
 * year, stored as a canonical label: "Summer 2027", "Co-op", "Other".
 * "Unknown" is never stored — a listing with no detected term has `terms: []`
 * and the UI shows "—".
 *
 * Detection tiers, strongest first (recorded as `termSource`):
 *   source    the feed's own field (Simplify `terms`, vanshb03 `season`)
 *   title     season / co-op words in the role title
 *   jd        explicit term words in the job description
 *   inferred  start date + duration from the job description
 *
 * Pure functions only, so the scrape Lambda and the Next app share them.
 */

export const TERM_TYPES = ['Summer', 'Fall', 'Winter', 'Spring', 'Co-op', 'Other'] as const;
export type TermType = (typeof TERM_TYPES)[number];

export type TermSource = 'source' | 'title' | 'jd' | 'inferred';

export interface TermResult {
  terms: string[];
  termSource?: TermSource;
}

const SEASON_WORDS: Record<string, TermType> = {
  summer: 'Summer',
  fall: 'Fall',
  autumn: 'Fall',
  winter: 'Winter',
  spring: 'Spring',
};

const YEAR = /\b(20[2-3]\d)\b/;
const SEASON_RE = /\b(summer|fall|autumn|winter|spring)\b/gi;
const COOP_RE = /\bco[\s-]?op(?:erative)?s?\b/i;
const OTHER_RE =
  /\b(year[\s-]?round|off[\s-]?cycle|rolling|any\s+term|industrial\s+placement|placement\s+year|gap\s+year)\b/i;

export function makeLabel(type: TermType, year?: number | string | null): string {
  return year ? `${type} ${year}` : type;
}

export function parseTermLabel(label: string): { type: TermType; year?: number } | null {
  const text = label.trim();
  if (!text) return null;
  const year = text.match(YEAR)?.[1];
  const y = year ? Number(year) : undefined;
  if (COOP_RE.test(text)) return { type: 'Co-op', year: y };
  const season = text.match(/\b(summer|fall|autumn|winter|spring)\b/i);
  if (season) return { type: SEASON_WORDS[season[1].toLowerCase()], year: y };
  if (OTHER_RE.test(text) || /^other$/i.test(text)) return { type: 'Other', year: y };
  return null;
}

export function uniqueTerms(labels: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of labels) {
    if (!seen.has(l)) {
      seen.add(l);
      out.push(l);
    }
  }
  return out;
}

/** Order for display and filtering: by type, then year. */
export function compareTerms(a: string, b: string): number {
  const pa = parseTermLabel(a);
  const pb = parseTermLabel(b);
  if (!pa || !pb) return a.localeCompare(b);
  const ta = TERM_TYPES.indexOf(pa.type);
  const tb = TERM_TYPES.indexOf(pb.type);
  if (ta !== tb) return ta - tb;
  return (pa.year ?? 0) - (pb.year ?? 0);
}

// --- tier 1: the feed's own field -----------------------------------------

/**
 * `raw` is Simplify's `terms: string[]` or vanshb03's `season: string`.
 * "N/A" and anything unrecognised is dropped, not guessed.
 *
 * `yearHint` fills the year for a bare "Summer" (vanshb03 publishes no year).
 * It is applied to Summer only: a bare Winter/Spring/Fall could belong to
 * either side of the cycle, so those stay year-less rather than wrong.
 */
export function termsFromSource(raw: unknown, yearHint?: number): string[] {
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const labels: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const parsed = parseTermLabel(item);
    if (!parsed) continue;
    const year = parsed.year ?? (parsed.type === 'Summer' ? yearHint : undefined);
    labels.push(makeLabel(parsed.type, year));
  }
  return uniqueTerms(labels);
}

/** "Summer2027-Internships" -> 2027. */
export function yearFromSlug(slug: string): number | undefined {
  const m = slug.match(/(20[2-3]\d)/);
  return m ? Number(m[1]) : undefined;
}

// --- tier 2: the role title -------------------------------------------------

export function termsFromTitle(title: string): string[] {
  if (!title) return [];
  const year = title.match(YEAR)?.[1];

  // Co-op is a program type that can span seasons; it wins over a season word.
  if (COOP_RE.test(title)) return [makeLabel('Co-op', year)];

  const types: TermType[] = [];
  for (const m of title.matchAll(SEASON_RE)) {
    const t = SEASON_WORDS[m[1].toLowerCase()];
    if (!types.includes(t)) types.push(t);
  }
  if (types.length > 0) return types.map((t) => makeLabel(t, year));

  if (OTHER_RE.test(title)) return [makeLabel('Other', year)];
  return [];
}

// --- merge ------------------------------------------------------------------

/**
 * Combine the feed's terms with what the title says.
 *  - a Co-op title replaces season terms (it is the stronger fact)
 *  - a year-less source term borrows the year from the same type in the title
 *  - otherwise source terms stand; title terms fill in when the source has none
 */
export function resolveTerms(sourceTerms: string[], title: string): TermResult {
  const fromTitle = termsFromTitle(title);
  const titleCoop = fromTitle.find((t) => parseTermLabel(t)?.type === 'Co-op');

  if (titleCoop) {
    const sourceYears = new Set(sourceTerms.map((t) => parseTermLabel(t)?.year).filter(Boolean));
    const label =
      parseTermLabel(titleCoop)?.year || sourceYears.size !== 1
        ? titleCoop
        : makeLabel('Co-op', [...sourceYears][0] as number);
    return { terms: [label], termSource: sourceTerms.length ? 'source' : 'title' };
  }

  if (sourceTerms.length > 0) {
    const titleByType = new Map(fromTitle.map((t) => [parseTermLabel(t)?.type, t]));
    const refined = sourceTerms.map((t) => {
      const p = parseTermLabel(t);
      if (p && !p.year) {
        const better = titleByType.get(p.type);
        if (better && parseTermLabel(better)?.year) return better;
      }
      return t;
    });
    return { terms: uniqueTerms(refined), termSource: 'source' };
  }

  if (fromTitle.length > 0) return { terms: fromTitle, termSource: 'title' };
  return { terms: [] };
}

// --- tiers 3 & 4: job description -------------------------------------------

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const MONTH_ABBR = MONTHS.map((m) => m.slice(0, 3));

function monthIndex(word: string): number | null {
  const w = word.toLowerCase().replace(/\.$/, '');
  const i = MONTHS.indexOf(w);
  if (i >= 0) return i + 1;
  const j = MONTH_ABBR.indexOf(w.slice(0, 3));
  return j >= 0 && w.length <= 4 ? j + 1 : null;
}

/**
 * Start month (+ duration in months) -> term. Returns null rather than guess.
 *
 *   dur >= 9           -> Other (year-round / long placement)
 *   5 <= dur < 9       -> Co-op
 *   Nov-Jan, <= 3 mo   -> Winter
 *   Jan-Mar, < 5 mo    -> Spring
 *   Apr-Jul, <= 4.5 mo -> Summer
 *   Aug-Oct, < 5 mo    -> Fall
 *   no duration        -> Summer for a May/June start only
 */
export function inferTerm(
  startMonth: number,
  durationMonths: number | undefined,
  year?: number,
): string | null {
  if (startMonth < 1 || startMonth > 12) return null;
  const d = durationMonths;
  if (d === undefined || !Number.isFinite(d)) {
    return startMonth === 5 || startMonth === 6 ? makeLabel('Summer', year) : null;
  }
  if (d >= 9) return makeLabel('Other', year);
  if (d >= 5) return makeLabel('Co-op', year);
  if ([11, 12, 1].includes(startMonth) && d <= 3) return makeLabel('Winter', year);
  if (startMonth >= 1 && startMonth <= 3) return makeLabel('Spring', year);
  if (startMonth >= 4 && startMonth <= 7 && d <= 4.5) return makeLabel('Summer', year);
  if (startMonth >= 8 && startMonth <= 10) return makeLabel('Fall', year);
  return null;
}

function findDurationMonths(text: string): number | undefined {
  const m = text.match(
    /(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*[-\s]?(weeks?|wks?|months?|mos?)\b(?!\s+(?:of\s+)?(?:experience|prior|relevant))/i,
  );
  if (!m) return undefined;
  const n = m[2] ? (Number(m[1]) + Number(m[2])) / 2 : Number(m[1]);
  const unit = m[3].toLowerCase();
  const months = unit.startsWith('w') ? n / 4.345 : n;
  return months > 0 && months <= 24 ? months : undefined;
}

function findStart(text: string): { month: number; year?: number } | null {
  const m = text.match(
    /\b(?:start(?:s|ing)?(?:\s+date)?|begin(?:s|ning)?|commenc\w+)\b[^.\n]{0,40}?\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?(?:\s+\d{1,2}(?!\d)(?:st|nd|rd|th)?)?,?\s*(20[2-3]\d)?/i,
  );
  if (!m) return null;
  const month = monthIndex(m[1]);
  return month ? { month, year: m[2] ? Number(m[2]) : undefined } : null;
}

/**
 * Term from job-description text.
 *  1. explicit "Summer 2027 internship" / "Co-op" wording        -> jd
 *  2. start month + duration ("starts June 2027 ... 12 weeks")   -> inferred
 * Only the first ~6,000 characters are read: the requirements boilerplate that
 * follows is where unrelated season words ("our fall release") live.
 */
export function termFromJd(text: string): TermResult {
  if (!text) return { terms: [] };
  const body = text.slice(0, 6000);

  const explicit: string[] = [];
  const re =
    /\b(summer|fall|autumn|winter|spring)\s*(20[2-3]\d)?\s*(?:[-–]\s*)?(?:internship|intern\b|co-?op|program|term|class|cohort|session)/gi;
  for (const m of body.matchAll(re)) {
    explicit.push(makeLabel(SEASON_WORDS[m[1].toLowerCase()], m[2]));
  }
  const coop = body.match(COOP_RE);
  if (coop && explicit.length === 0) {
    explicit.push(makeLabel('Co-op', body.match(YEAR)?.[1]));
  }
  if (explicit.length > 0) return { terms: uniqueTerms(explicit).slice(0, 4), termSource: 'jd' };

  const start = findStart(body);
  if (start) {
    const label = inferTerm(start.month, findDurationMonths(body), start.year);
    if (label) return { terms: [label], termSource: 'inferred' };
  }
  return { terms: [] };
}
