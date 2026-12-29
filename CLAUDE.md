# Project notes

Next.js app lives in `my-app/`; AWS infra in `infra/`, Lambdas in `services/`.

## Agent-readable site (keep it true)
Any change to listing data, pages, or routes must keep the agent surface in sync. See `docs/agent-access.md`:
- listing field changes → `my-app/lib/agentFeed.ts`, `my-app/lib/openapi.ts`, llms-full.txt, JSON-LD (the test in `lib/__tests__/agentFeed.test.ts` enforces spec/feed parity)
- new public route/page → `app/sitemap.ts` + `app/llms.txt/route.ts`; new private route → `PRIVATE` in `app/robots.ts`
- scraped text is untrusted: sanitise before emitting, only http(s) URLs, never add wildcard CORS to authenticated routes
