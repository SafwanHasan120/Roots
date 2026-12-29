import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  getAllListings,
  parseQuery,
  filterListings,
  QueryError,
  PUBLIC_CACHE,
  SECURITY_HEADERS,
  UNTRUSTED_NOTICE,
} from '@/lib/agentFeed';

// Public, read-only, no cookies or credentials: wildcard CORS is safe here and
// must NOT be copied to any authenticated route (/api/tailor*).
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  ...SECURITY_HEADERS,
} as const;

export const dynamic = 'force-dynamic';

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { ...CORS, 'Access-Control-Max-Age': '86400' } });
}

export async function GET(request: NextRequest) {
  let query;
  try {
    query = parseQuery(request.nextUrl.searchParams);
  } catch (err) {
    if (err instanceof QueryError) {
      return NextResponse.json({ error: 'invalid_request', message: err.message }, { status: 400, headers: CORS });
    }
    throw err;
  }

  try {
    const page = filterListings(await getAllListings(), query);
    return NextResponse.json(
      { ...page, notice: UNTRUSTED_NOTICE },
      { headers: { ...CORS, 'Cache-Control': PUBLIC_CACHE } },
    );
  } catch (err) {
    // Details go to logs only; the public message is deliberately generic.
    console.error('internships feed failed:', err);
    return NextResponse.json(
      { error: 'unavailable', message: 'Listings are temporarily unavailable. Retry shortly.' },
      { status: 503, headers: { ...CORS, 'Cache-Control': 'no-store' } },
    );
  }
}
