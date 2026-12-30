import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import JsonLd from '@/components/JsonLd';
import { getListingByPublicId, siteUrl } from '@/lib/agentFeed';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const l = await getListingByPublicId(id).catch(() => null);
  if (!l) return { title: 'Listing not found', robots: { index: false } };
  return {
    title: `${l.role} at ${l.company}`,
    description: `${l.role} internship at ${l.company}${l.locations.length ? ` in ${l.locations.join(', ')}` : ''}.`,
    alternates: { canonical: l.url },
  };
}

export default async function JobPage({ params }: Props) {
  const { id } = await params;
  const l = await getListingByPublicId(id);
  if (!l) notFound();

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: l.role,
    description: `${l.role} internship at ${l.company}. Full description and application on the employer's site.`,
    employmentType: 'INTERN',
    ...(l.datePosted ? { datePosted: l.datePosted } : {}),
    hiringOrganization: { '@type': 'Organization', name: l.company, ...(l.companyUrl ? { sameAs: l.companyUrl } : {}) },
    jobLocation: l.locations.map((name) => ({
      '@type': 'Place',
      address: { '@type': 'PostalAddress', addressLocality: name },
    })),
    ...(l.applyUrl ? { url: l.url, directApply: false } : {}),
  };

  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <JsonLd data={jsonLd} />
      <p className="text-sm">
        <Link href="/">All internships</Link> · <Link href={`/company/${l.companySlug}`}>More at {l.company}</Link>
      </p>
      <h1 className="mt-4 text-3xl font-semibold">{l.role}</h1>
      <p className="mt-1 text-lg">{l.company}</p>
      <dl className="mt-6 space-y-2 text-sm">
        <div>
          <dt className="inline font-medium">Location: </dt>
          <dd className="inline">{l.locations.join(' | ') || 'Not specified'}</dd>
        </div>
        <div>
          <dt className="inline font-medium">Term: </dt>
          <dd className="inline">{l.terms.join(', ') || 'Not specified'}</dd>
        </div>
        <div>
          <dt className="inline font-medium">Posted: </dt>
          <dd className="inline">{l.datePosted ? l.datePosted.slice(0, 10) : 'Unknown'}</dd>
        </div>
        {l.isExpired && <p>This listing may be stale.</p>}
      </dl>
      {l.applyUrl && (
        <p className="mt-8">
          <a href={l.applyUrl} target="_blank" rel="noopener noreferrer nofollow" className="underline">
            Apply on the employer&apos;s site
          </a>
        </p>
      )}
      <p className="mt-10 text-xs opacity-60">
        Data: <a href={`${siteUrl()}/api/internships`}>/api/internships</a>
      </p>
    </main>
  );
}
