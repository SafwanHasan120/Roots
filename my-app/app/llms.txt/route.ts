import { siteUrl, UNTRUSTED_NOTICE, MAX_LIMIT } from '@/lib/agentFeed';

export const dynamic = 'force-dynamic';

export function GET() {
  const base = siteUrl();
  const body = `# Roots

> A curated, continuously updated list of Summer 2027 internships, scraped from public community repositories and deduplicated. Read-only and free to use; no login needed for any listing data.

${UNTRUSTED_NOTICE}

## Data access (preferred order)

- [JSON API](${base}/api/internships): GET, newest first. Query: q, company, location, role, term (e.g. "Summer 2027", "Fall", "Co-op"), since (ISO date), includeExpired, limit (1-${MAX_LIMIT}), cursor (use nextCursor from the previous page). Poll with since= to find new listings.
- [OpenAPI spec](${base}/openapi.json)
- [Full dataset as Markdown](${base}/llms-full.txt): every active listing in one file.
- [Sitemap](${base}/sitemap.xml): home, per-company pages and per-listing pages.

## Pages (server-rendered, JSON-LD included)

- ${base}/ : latest listings
- ${base}/company/{slug} : all listings for one company
- ${base}/jobs/{id} : one listing, with a link to the employer's application page

## What you can and cannot do

- You can search, filter, paginate, cite listing URLs, and follow applyUrl to the employer's own application site.
- Applications are submitted on the employer's site, not here. This site stores no job-description text.
- Account features (favorites, resume, tailoring) require sign-in and are not available to agents. Do not call /api/tailor*.

## Freshness

Listings are re-scraped on a daily schedule; API responses are cached for about 60 seconds. datePosted is the date given by the source and may be null. terms (Summer / Fall / Winter / Spring / Co-op / Other, with a year when known) is empty when it could not be determined; termSource says whether it came from the source feed, the title, the job description, or was inferred from start date and duration.
`;
  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, s-maxage=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
