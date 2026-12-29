import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import JsonLd from '@/components/JsonLd';
import { getCompanyListings, siteUrl } from '@/lib/agentFeed';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const rows = await getCompanyListings(slug).catch(() => []);
  if (!rows.length) return { title: 'Company not found', robots: { index: false } };
  return {
    title: `${rows[0].company} internships`,
    description: `${rows.length} internship listing${rows.length === 1 ? '' : 's'} at ${rows[0].company}.`,
    alternates: { canonical: `${siteUrl()}/company/${slug}` },
  };
}

export default async function CompanyPage({ params }: Props) {
  const { slug } = await params;
  if (!/^[a-z0-9-]{1,100}$/.test(slug)) notFound();
  const rows = await getCompanyListings(slug);
  if (!rows.length) notFound();
  const name = rows[0].company;

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          name: `${name} internships`,
          itemListElement: rows.map((l, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            url: l.url,
            name: l.role,
          })),
        }}
      />
      <p className="text-sm">
        <Link href="/">All internships</Link>
      </p>
      <h1 className="mt-4 text-3xl font-semibold">{name} internships</h1>
      <ul className="mt-6 space-y-3">
        {rows.map((l) => (
          <li key={l.id}>
            <Link href={`/jobs/${l.id}`} className="underline">
              {l.role}
            </Link>
            <span className="text-sm opacity-70">
              {' '}
              · {l.locations.join(' | ') || 'Location unspecified'} · {l.datePosted ? l.datePosted.slice(0, 10) : 'date unknown'}
              {l.isExpired ? ' · may be stale' : ''}
            </span>
          </li>
        ))}
      </ul>
    </main>
  );
}
