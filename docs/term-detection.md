# Term detection

Each listing gets `terms` (e.g. `["Summer 2027"]`, `["Co-op"]`) and `termSource`. Types: Summer, Fall, Winter, Spring, Co-op, Other (year-round / off-cycle / 9+ months). Unknown is never stored; the UI shows "—".

Tiers, strongest first (all in `my-app/lib/termDetect.ts`):
1. **source** – the feed's own field: Simplify `terms[]`, vanshb03 `season` (a bare Summer takes the year from the repo name; other bare seasons stay year-less). Read in `lib/scraper.ts`.
2. **title** – season / Co-op / year-round words in the role title. A Co-op title replaces season terms.
3. **jd** – explicit "Summer 2027 internship" wording in the job description.
4. **inferred** – JD start month + duration: 9+ mo Other, 5–9 mo Co-op, Nov–Jan ≤3 mo Winter, Jan–Mar Spring, Apr–Jul ≤4.5 mo Summer, Aug–Oct Fall; a May/June start with no duration is Summer.

Tiers 1–2 run at scrape time and are part of `listingHash` (so existing rows pick them up on the next run). Tiers 3–4 run in a separate path:
scrape worker -> `TermQueue` (listings with no term, newest first, max 100/run, skipping rows already checked) -> `termWorker` (`services/scrape/termWorker.ts`, max 2 concurrent) -> fetches the job page with every redirect hop SSRF-checked, writes `terms` only if none exist, always stamps `termCheckedAt` (rechecked after 14 days). JD text is never stored.

Tuning env vars on the scrape worker: `TERM_ENQUEUE_LIMIT`, `TERM_CANDIDATE_LIMIT`. Unresolved rows are mostly JS-rendered ATS pages (Workday, iCIMS) that a plain HTTP fetch cannot read.

Limits: `urlGuard` still resolves DNS separately from the fetch (no IP pinning), so DNS rebinding is not fully closed.
