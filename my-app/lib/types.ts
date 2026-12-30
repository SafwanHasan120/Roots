export interface Internship {
  id: string; // = appUrl (dedup key)
  company: string;
  companyUrl?: string; // from [Company](url) markdown link
  role: string;
  location: string; // " | "-joined if multi-location; older rows are comma-joined
  appUrl: string;
  datePosted: string; // raw string for display
  dateMs: number; // parsed epoch ms for ranking (0 = unknown)
  prestigeScore: number; // 0 | 0.5 | 1.0
  source: string; // repo slug
  linkHealth?: 'healthy' | 'not-found' | 'server-error' | 'timeout' | 'unknown'; // URL validation status
  isExpired?: boolean; // true if listing is stale
  terms?: string[]; // canonical labels, e.g. "Summer 2027", "Co-op"; empty/absent = unknown
  termSource?: 'source' | 'title' | 'jd' | 'inferred'; // how terms were determined
  expirationReason?: 'over-6-months' | 'posted-last-year' | 'no-date' | 'fresh'; // why it's expired (or not)
}

export interface ResumeSettings {
  latex: string;
}
