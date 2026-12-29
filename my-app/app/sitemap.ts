import type { MetadataRoute } from 'next';
import { getAllListings, siteUrl } from '@/lib/agentFeed';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const entries: MetadataRoute.Sitemap = [{ url: base, changeFrequency: 'daily', priority: 1 }];

  try {
    const rows = (await getAllListings()).filter((l) => !l.isExpired);
    const companies = new Set(rows.map((l) => l.companySlug));
    for (const slug of companies) {
      entries.push({ url: `${base}/company/${slug}`, changeFrequency: 'daily', priority: 0.6 });
    }
    for (const l of rows) {
      entries.push({
        url: l.url,
        lastModified: l.datePosted ? new Date(l.datePosted) : undefined,
        priority: 0.5,
      });
    }
  } catch (err) {
    console.error('sitemap: listings unavailable, serving home only:', err);
  }
  return entries;
}
