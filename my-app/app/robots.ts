import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/agentFeed';

// Private/operational paths are blocked for everyone. Everything else is open,
// including AI crawlers and agents (listed explicitly so intent is unambiguous).
const PRIVATE = ['/api/tailor', '/api/metrics', '/login', '/register'];

const AI_AGENTS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-User',
  'Claude-SearchBot',
  'anthropic-ai',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'Applebot-Extended',
  'CCBot',
  'Muse',
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: '*', allow: '/', disallow: PRIVATE },
      { userAgent: AI_AGENTS, allow: '/', disallow: PRIVATE },
    ],
    sitemap: `${siteUrl()}/sitemap.xml`,
    host: siteUrl(),
  };
}
