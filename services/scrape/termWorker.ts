/**
 * Term worker. One SQS message = one listing ({ id, appUrl }).
 *
 * Fetches the job page, looks for an explicit term or a start date + duration
 * (my-app/lib/termDetect.ts), and writes the result back. The job-description
 * text is read and discarded — never stored.
 *
 * A failed or empty lookup still stamps `termCheckedAt`, so a dead page is not
 * retried every run (see needsTermCheck for the 14-day recheck). A throttled
 * lookup (HTTP 429) is different: the page is fine, so the stamp is backdated
 * to make the row eligible again after THROTTLE_RECHECK_MS instead.
 *
 * Terms are written only if the item has none, so a term the feed or title
 * supplied in the meantime is never overwritten. Not part of listingHash, same
 * as linkHealth.
 */

import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { extractJD, ThrottledError } from '@app/jdExtractor';
import { assertSafeUrl } from '@app/urlGuard';
import { termFromJd, type TermResult } from '@app/termDetect';
import { listingKey } from '@infra/keys';
import { doc, TABLE } from './ddb.js';
import { RECHECK_AFTER_MS, THROTTLE_RECHECK_MS } from './termEnrich.js';

interface TermMessage {
  id: string;
  appUrl: string;
}

export interface TermOutcome {
  id: string;
  status: 'skipped' | 'found' | 'none' | 'fetch-failed' | 'throttled';
  host?: string;
  source?: string;
}

/** Minimum gap between two requests to the same host within one batch. */
export const HOST_SPACING_MS = 2000;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/**
 * Records are processed one at a time, with HOST_SPACING_MS between requests to
 * the same host: the queue's maxConcurrency caps parallelism but cannot space
 * out requests, and the CDNs in front of ATS sites rate-limit per client.
 * A record that throws is reported as a batch failure so only it is retried.
 */
export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
  const lastHit = new Map<string, number>();
  const batchItemFailures: { itemIdentifier: string }[] = [];
  for (const record of event.Records) {
    try {
      const msg = JSON.parse(record.body) as TermMessage;
      const host = hostOf(msg.appUrl);
      const wait = (lastHit.get(host) ?? -Infinity) + HOST_SPACING_MS - Date.now();
      if (host && wait > 0) await new Promise((r) => setTimeout(r, wait));
      await processRecord(msg);
      lastHit.set(host, Date.now());
    } catch (err) {
      console.error(JSON.stringify({ msg: 'term record failed', messageId: record.messageId, error: String(err) }));
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
}

export async function processRecord(
  msg: TermMessage,
  now: number = Date.now(),
): Promise<TermOutcome> {
  const { id, appUrl } = msg;
  const key = listingKey(id);

  const existing = await doc.send(
    new GetCommand({
      TableName: TABLE,
      Key: key,
      ProjectionExpression: 'terms, appUrl',
    }),
  );
  const item = existing.Item;
  // Gone, or already resolved by the feed/title since it was queued.
  if (!item || (Array.isArray(item.terms) && item.terms.length > 0)) {
    return { id, status: 'skipped' };
  }
  // Trust the stored URL over the message body.
  const url = typeof item.appUrl === 'string' ? item.appUrl : appUrl;

  let result: TermResult = { terms: [] };
  let fetchFailed = false;
  let throttled = false;
  try {
    const jd = await extractJD(url, { guard: assertSafeUrl });
    result = termFromJd(jd.text);
  } catch (err) {
    if (err instanceof ThrottledError) throttled = true;
    else fetchFailed = true;
    console.warn(JSON.stringify({ msg: throttled ? 'term fetch throttled' : 'term fetch failed', id, error: String(err) }));
  }

  const found = result.terms.length > 0;
  try {
    await doc.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: key,
        UpdateExpression: found
          ? 'SET termCheckedAt = :now, terms = :terms, termSource = :src'
          : 'SET termCheckedAt = :now',
        // Never clobber terms that arrived by another route.
        ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(terms)',
        ExpressionAttributeValues: found
          ? { ':now': now, ':terms': result.terms, ':src': result.termSource }
          // Backdated so needsTermCheck re-selects it after THROTTLE_RECHECK_MS.
          : { ':now': throttled ? now - (RECHECK_AFTER_MS - THROTTLE_RECHECK_MS) : now },
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name === 'ConditionalCheckFailedException') {
      return { id, status: 'skipped' };
    }
    throw err;
  }

  const outcome: TermOutcome = {
    id,
    status: found ? 'found' : throttled ? 'throttled' : fetchFailed ? 'fetch-failed' : 'none',
    source: result.termSource,
    host: hostOf(url),
  };
  console.log(JSON.stringify(outcome));
  return outcome;
}
