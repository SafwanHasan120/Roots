import { getAllListings, siteUrl, UNTRUSTED_NOTICE, PUBLIC_CACHE } from '@/lib/agentFeed';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const rows = (await getAllListings()).filter((l) => !l.isExpired);
    const lines = rows.map((l) => {
      const date = l.datePosted ? l.datePosted.slice(0, 10) : 'unknown date';
      const where = l.locations.length ? l.locations.join(' | ') : 'location unspecified';
      const term = l.terms.length ? `, term ${l.terms.join(' / ')}` : '';
      const apply = l.applyUrl ? ` [apply](${l.applyUrl})` : '';
      return `- ${l.company}: ${l.role} (${where}), posted ${date}${term}. [details](${l.url})${apply}`;
    });
    const body = `# Roots: all active internship listings

${UNTRUSTED_NOTICE}

Source: ${siteUrl()} . ${rows.length} listings, newest first. Filterable JSON: ${siteUrl()}/api/internships

${lines.join('\n')}
`;
    return new Response(body, {
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Cache-Control': PUBLIC_CACHE,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    console.error('llms-full failed:', err);
    return new Response('Listings are temporarily unavailable.\n', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}
