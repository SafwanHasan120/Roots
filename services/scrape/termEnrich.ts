/**
 * Selecting and enqueueing listings for job-description term enrichment.
 *
 * The scrape worker calls enqueueTermJobs after its upserts. It never fails the
 * scrape: enrichment is a bonus on top of the term the feed or title already
 * gave us.
 */

import { BatchGetCommand } from '@aws-sdk/lib-dynamodb';
import { SQSClient, SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import type { Internship } from '@app/types';
import { listingId, listingKey } from '@infra/keys';
import { doc, TABLE } from './ddb.js';

/** Newest unresolved listings considered per run. */
const CANDIDATE_LIMIT = Number(process.env.TERM_CANDIDATE_LIMIT ?? 300);
/** Jobs actually queued per run. Backfill of ~1,700 rows drains in a few days at 4 runs/day. */
const ENQUEUE_LIMIT = Number(process.env.TERM_ENQUEUE_LIMIT ?? 100);
/** A listing that yielded nothing is retried after this long (job pages change). */
export const RECHECK_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
/** A throttled lookup (HTTP 429) is retried after this, not after RECHECK_AFTER_MS. */
export const THROTTLE_RECHECK_MS = 24 * 60 * 60 * 1000;

export interface TermJob {
  id: string;
  appUrl: string;
}

/** Pure: should this stored item be sent for JD enrichment? */
export function needsTermCheck(
  item: { terms?: unknown; termCheckedAt?: unknown } | undefined,
  now: number,
): boolean {
  if (!item) return false; // not written yet; next run will see it
  if (Array.isArray(item.terms) && item.terms.length > 0) return false;
  if (typeof item.termCheckedAt !== 'number') return true;
  return now - item.termCheckedAt > RECHECK_AFTER_MS;
}

export async function selectTermJobs(listings: Internship[], now = Date.now()): Promise<TermJob[]> {
  const candidates = listings
    .filter((l) => l.appUrl && !l.terms?.length)
    .sort((a, b) => b.dateMs - a.dateMs)
    .slice(0, CANDIDATE_LIMIT)
    .map((l) => ({ id: listingId(l.appUrl), appUrl: l.appUrl }));

  const jobs: TermJob[] = [];
  for (let i = 0; i < candidates.length && jobs.length < ENQUEUE_LIMIT; i += 100) {
    const chunk = candidates.slice(i, i + 100);
    const res = await doc.send(
      new BatchGetCommand({
        RequestItems: {
          [TABLE]: {
            Keys: chunk.map((c) => listingKey(c.id)),
            ProjectionExpression: 'PK, terms, termCheckedAt',
          },
        },
      }),
    );
    const stored = new Map<string, Record<string, unknown>>();
    for (const row of (res.Responses?.[TABLE] ?? []) as Record<string, unknown>[]) {
      stored.set(String(row.PK), row);
    }
    for (const c of chunk) {
      if (jobs.length >= ENQUEUE_LIMIT) break;
      if (needsTermCheck(stored.get(listingKey(c.id).PK), now)) jobs.push(c);
    }
  }
  return jobs;
}

let sqs: SQSClient | undefined;

/** Returns the number queued. 0 when TERM_QUEUE_URL is unset or on any failure. */
export async function enqueueTermJobs(listings: Internship[]): Promise<number> {
  const queueUrl = process.env.TERM_QUEUE_URL;
  if (!queueUrl) return 0;

  try {
    const jobs = await selectTermJobs(listings);
    sqs ??= new SQSClient({ maxAttempts: 3 });
    for (let i = 0; i < jobs.length; i += 10) {
      await sqs.send(
        new SendMessageBatchCommand({
          QueueUrl: queueUrl,
          Entries: jobs.slice(i, i + 10).map((job, n) => ({
            Id: String(n),
            MessageBody: JSON.stringify(job),
          })),
        }),
      );
    }
    return jobs.length;
  } catch (err) {
    console.error(JSON.stringify({ msg: 'term enqueue failed', error: String(err) }));
    return 0;
  }
}
