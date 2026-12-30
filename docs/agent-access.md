# Agent access

The site is built to be read by AI agents (Muse, ChatGPT, Claude, Perplexity, crawlers) without JS or login.

## Surface
| What | Where |
|---|---|
| Discovery | `/robots.txt`, `/llms.txt`, `/openapi.json`, `/sitemap.xml` |
| JSON API | `GET /api/internships` (q, company, location, role, term, since, includeExpired, limit, cursor) |
| Bulk | `/llms-full.txt` (Markdown, all active listings) |
| HTML + JSON-LD | `/`, `/company/[slug]`, `/jobs/[id]` |

Everything reads through `my-app/lib/agentFeed.ts` (one cached snapshot, sanitised public shape). Set `NEXT_PUBLIC_SITE_URL` in Vercel so canonical URLs are right.

## Agents can / cannot
Can: search, filter, paginate, cite `/jobs/{id}`, follow `applyUrl` to the employer. Cannot: write anything, use favorites/resume/tailoring (Firebase-auth), read metrics, or get job-description text (not stored).

## Security rules
- Listing text is scraped from third-party repos = untrusted (prompt-injection risk). `agentFeed.ts` strips markup/control/bidi characters and caps lengths; responses and llms.txt carry a notice. Never loosen this.
- Only `http(s)` URLs are emitted (`safeHttpUrl`, and `normalizeAppUrl` at scrape time).
- Wildcard CORS is allowed ONLY on read-only public routes. Never add it to `/api/tailor*`.
- The public API filters an in-memory snapshot (60s) so query strings can't multiply DynamoDB reads. Add a Vercel WAF rate-limit rule on `/api/*` (dashboard setting, not in code).
- Public errors are generic; details go to logs.

## When you change the site, update the agent surface
- New/changed listing field → `PublicListing` + `toPublicListing` (agentFeed.ts), `LISTING_FIELDS` + schema (openapi.ts), llms-full.txt, pages' JSON-LD. `lib/__tests__/agentFeed.test.ts` fails if the spec and feed drift.
- New public page/route → add to `sitemap.ts` and `llms.txt`; new private route → add to `PRIVATE` in `robots.ts`.
- New query filter → `parseQuery`/`filterListings` + OpenAPI parameters.

## Known gaps
- No CSP header yet (needs a nonce plan for Next inline scripts and Firebase).
- Tailor SSRF guard (`lib/urlGuard.ts`) now covers more ranges but still does not pin the resolved IP or re-validate redirects.
- Firebase signup is open: consider App Check / email verification to protect Claude spend on tailoring.

## Term (Summer / Fall / Winter / Spring / Co-op / Other)
Every listing carries `terms` (canonical labels like `Summer 2027`, `Co-op`; empty = unknown) and `termSource` (`source` | `title` | `jd` | `inferred`). Detection lives in `my-app/lib/termDetect.ts`; see `docs/term-detection.md`.
