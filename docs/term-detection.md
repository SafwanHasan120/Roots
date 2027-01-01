# Term detection

Each listing gets `terms` (e.g. `["Summer 2027"]`, `["Co-op"]`) and `termSource`. Types: Summer, Fall, Winter, Spring, Co-op, Other (year-round / off-cycle / 9+ months). Unknown is never stored; the UI shows "—".

Tiers, strongest first (all in `my-app/lib/termDetect.ts`):
1. **source** – the feed's own field: Simplify `terms[]`, vanshb03 `season` (a bare Summer takes the year from the repo name; other bare seasons stay year-less). Read in `lib/scraper.ts`.
2. **title** – season / Co-op / year-round words in the role title. A Co-op title replaces season terms.
3. **jd** – explicit "Summer 2027 internship" wording in the job description.
4. **inferred** – JD start month + duration: 9+ mo Other, 5–9 mo Co-op, Nov–Jan ≤3 mo Winter, Jan–Mar Spring, Apr–Jul ≤4.5 mo Summer, Aug–Oct Fall; a May/June start with no duration is Summer.

Tiers 1–2 run at scrape time and are part of `listingHash` (so existing rows pick them up on the next run). Tiers 3–4 run in a separate path:
scrape worker -> `TermQueue` (listings with no term, newest first, max 100/run, skipping rows already checked) -> `termWorker` (`services/scrape/termWorker.ts`, max 2 concurrent) -> fetches the job page with every redirect hop SSRF-checked, writes `terms` only if none exist, always stamps `termCheckedAt` (rechecked after 14 days). JD text is never stored.

Tuning env vars on the scrape worker: `TERM_ENQUEUE_LIMIT`, `TERM_CANDIDATE_LIMIT`. Unresolved rows are mostly JS-rendered ATS pages (iCIMS, ADP, …) that a plain HTTP fetch cannot read. Workday is the exception: its HTML pages are always throttled, so `extractJD` reads the posting's JSON at `/wday/cxs/{tenant}/{site}/job/...` instead (`workdayApiUrl` in `my-app/lib/jdExtractor.ts`). Workday's `startDate` is the posting date, not the job start, and is ignored.

Limits: `urlGuard` still resolves DNS separately from the fetch (no IP pinning), so DNS rebinding is not fully closed.

## Throttling (HTTP 429)

Workday sits behind Cloudflare, which rate-limits per client IP and tenant.

- The adapter retries with backoff (honoring `Retry-After`, capped at 10s). After two consecutive 429s from one tenant it stops asking that tenant for 60s (per Lambda instance) and throws `ThrottledError`.
- The worker treats `ThrottledError` as "page is fine, try later": `termCheckedAt` is backdated so the row is re-selected after 1 day (`THROTTLE_RECHECK_MS`) instead of 14. Outcome status is `throttled`.
- The queue delivers batches of 5; the worker runs them sequentially with >= 2s between requests to the same host and reports per-record `batchItemFailures`.
- Measure it after deploy: Logs Insights over the term worker's outcome lines (`status` = found / none / fetch-failed / throttled, plus `host`). Lambda egress IPs may be throttled harder than a laptop.
- Do not work around the throttle with spoofed headers or proxies.
