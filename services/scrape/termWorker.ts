/**
 * Term worker. One SQS message = one listing ({ id, appUrl }).
 *
 * Fetches the job page, looks for an explicit term or a start date + duration
 * (my-app/lib/termDetect.ts), and writes the result back. The job-description
 * text is read and discarded — never stored.
 *
 * A failed or empty lookup still stamps `termCheckedAt`, so a dead page is not
 * retried every run (see needsTermCheck for the 14-day recheck).
 *
 * Terms are written only if the item has none, so a term the feed or title
 * supplied in the meantime is never overwritten. Not part of listingHash, same
 * as linkHealth.
 */

import type { SQSEvent } from 'aws-lambda';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { extractJD } from '@app/jdExtractor';
import { assertSafeUrl } from '@app/urlGuard';
import { termFromJd, type TermResult } from '@app/termDetect';
import { listingKey } from '@infra/keys';
import { doc, TABLE } from './ddb.js';

interface TermMessage {
  id: string;
  appUrl: string;
}

export interface TermOutcome {
  id: string;
  status: 'skipped' | 'found' | 'none' | 'fetch-failed';
  source?: string;
}

export async function handler(event: SQSEvent): Promise<void> {
  for (const record of event.Records) {
    await processRecord(JSON.parse(record.body) as TermMessage);
  }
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
  try {
    const jd = await extractJD(url, { guard: assertSafeUrl });
    result = termFromJd(jd.text);
  } catch (err) {
    fetchFailed = true;
    console.warn(JSON.stringify({ msg: 'term fetch failed', id, error: String(err) }));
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
          : { ':now': now },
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
    status: found ? 'found' : fetchFailed ? 'fetch-failed' : 'none',
    source: result.termSource,
  };
  console.log(JSON.stringify(outcome));
  return outcome;
}
