import { siteUrl, UNTRUSTED_NOTICE, MAX_LIMIT, DEFAULT_LIMIT } from './agentFeed';

/**
 * OpenAPI description of the public listing API. Keep in sync with
 * PublicListing / parseQuery in lib/agentFeed.ts (a test enforces the field list).
 */
export const LISTING_FIELDS = [
  'id',
  'company',
  'companySlug',
  'companyUrl',
  'role',
  'locations',
  'applyUrl',
  'datePosted',
  'terms',
  'termSource',
  'isExpired',
  'linkHealth',
  'url',
] as const;

export function buildOpenApi() {
  const param = (name: string, description: string, schema: object = { type: 'string' }) => ({
    name,
    in: 'query',
    required: false,
    description,
    schema,
  });

  return {
    openapi: '3.1.0',
    info: {
      title: 'Roots internships API',
      version: '1.0.0',
      description: `Public, read-only feed of internship listings. ${UNTRUSTED_NOTICE}`,
    },
    servers: [{ url: siteUrl() }],
    paths: {
      '/api/internships': {
        get: {
          operationId: 'listInternships',
          summary: 'List internships, newest first',
          parameters: [
            param('q', 'Free-text match on company, role and location'),
            param('company', 'Company name (aliases such as "Facebook" resolve to "Meta")'),
            param('location', 'Substring match on any location'),
            param('role', 'Substring match on the role title'),
            param('term', 'Internship term: "Summer 2027", "Summer" (any year), "Fall", "Winter", "Spring", "Co-op" or "Other"'),
            param('since', 'ISO 8601 date; only listings posted on/after it', { type: 'string', format: 'date-time' }),
            param('includeExpired', 'Include stale listings (default false)', { type: 'boolean' }),
            param('limit', `Page size, 1-${MAX_LIMIT} (default ${DEFAULT_LIMIT})`, {
              type: 'integer',
              minimum: 1,
              maximum: MAX_LIMIT,
            }),
            param('cursor', 'Opaque cursor from a previous response nextCursor'),
          ],
          responses: {
            '200': {
              description: 'A page of listings',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['total', 'count', 'nextCursor', 'listings', 'notice'],
                    properties: {
                      total: { type: 'integer' },
                      count: { type: 'integer' },
                      nextCursor: { type: ['string', 'null'] },
                      notice: { type: 'string' },
                      listings: { type: 'array', items: { $ref: '#/components/schemas/Listing' } },
                    },
                  },
                },
              },
            },
            '400': { description: 'Invalid query parameter' },
            '503': { description: 'Listing store temporarily unavailable' },
          },
        },
      },
    },
    components: {
      schemas: {
        Listing: {
          type: 'object',
          required: [...LISTING_FIELDS],
          properties: {
            id: { type: 'string', description: 'Stable listing id' },
            company: { type: 'string' },
            companySlug: { type: 'string' },
            companyUrl: { type: ['string', 'null'], format: 'uri' },
            role: { type: 'string' },
            locations: { type: 'array', items: { type: 'string' } },
            applyUrl: { type: ['string', 'null'], format: 'uri', description: "Employer's application page" },
            datePosted: { type: ['string', 'null'], format: 'date-time' },
            terms: {
              type: 'array',
              items: { type: 'string' },
              description: 'Canonical term labels, e.g. "Summer 2027", "Co-op". Empty when the term could not be determined.',
            },
            termSource: {
              type: ['string', 'null'],
              enum: ['source', 'title', 'jd', 'inferred', null],
              description: 'How terms were determined: the source feed, the role title, the job description, or inferred from start date and duration.',
            },
            isExpired: { type: 'boolean' },
            linkHealth: { enum: ['healthy', 'not-found', 'server-error', 'timeout', 'unknown'] },
            url: { type: 'string', format: 'uri', description: 'Canonical page for this listing on this site' },
          },
        },
      },
    },
  };
}
