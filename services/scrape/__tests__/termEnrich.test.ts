import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent } from 'aws-lambda';

const send = vi.fn();
vi.mock('../ddb.js', () => ({ doc: { send: (...a: unknown[]) => send(...a) }, TABLE: 'tbl' }));

const extractJD = vi.fn();
vi.mock('@app/jdExtractor', () => ({ extractJD: (...a: unknown[]) => extractJD(...a) }));
vi.mock('@app/urlGuard', () => ({ assertSafeUrl: vi.fn() }));

const { needsTermCheck, RECHECK_AFTER_MS } = await import('../termEnrich.js');
const { processRecord, handler } = await import('../termWorker.js');

const NOW = Date.UTC(2026, 11, 1);

describe('needsTermCheck', () => {
  it('skips rows that have terms, are absent, or were checked recently', () => {
    expect(needsTermCheck({ terms: ['Summer 2027'] }, NOW)).toBe(false);
    expect(needsTermCheck(undefined, NOW)).toBe(false);
    expect(needsTermCheck({ termCheckedAt: NOW - 1000 }, NOW)).toBe(false);
  });
  it('selects never-checked rows and rows whose check is stale', () => {
    expect(needsTermCheck({}, NOW)).toBe(true);
    expect(needsTermCheck({ terms: [] }, NOW)).toBe(true);
    expect(needsTermCheck({ termCheckedAt: NOW - RECHECK_AFTER_MS - 1 }, NOW)).toBe(true);
  });
});

describe('termWorker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    send.mockResolvedValue({});
  });
  const msg = { id: 'abc', appUrl: 'https://jobs.example.com/1' };

  it('writes JD-derived terms and stamps termCheckedAt', async () => {
    send.mockResolvedValueOnce({ Item: { appUrl: msg.appUrl } }).mockResolvedValueOnce({});
    extractJD.mockResolvedValue({ text: 'Start date: June 1, 2027. A 12-week program.' });

    const out = await processRecord(msg, NOW);
    expect(out).toMatchObject({ status: 'found', source: 'inferred' });

    const update = send.mock.calls[1][0].input;
    expect(update.ExpressionAttributeValues).toEqual({ ':now': NOW, ':terms': ['Summer 2027'], ':src': 'inferred' });
    expect(update.ConditionExpression).toContain('attribute_not_exists(terms)');
  });

  it('passes the SSRF guard to the extractor', async () => {
    send.mockResolvedValueOnce({ Item: { appUrl: msg.appUrl } }).mockResolvedValueOnce({});
    extractJD.mockResolvedValue({ text: '' });
    await processRecord(msg, NOW);
    expect(extractJD.mock.calls[0][1]).toHaveProperty('guard');
  });

  it('records a failed fetch without terms so it is not retried every run', async () => {
    send.mockResolvedValueOnce({ Item: { appUrl: msg.appUrl } }).mockResolvedValueOnce({});
    extractJD.mockRejectedValue(new Error('boom'));
    const out = await processRecord(msg, NOW);
    expect(out.status).toBe('fetch-failed');
    expect(send.mock.calls[1][0].input.UpdateExpression).toBe('SET termCheckedAt = :now');
  });

  it('skips when the row already has terms or is gone', async () => {
    send.mockResolvedValueOnce({ Item: { terms: ['Fall 2027'] } });
    expect((await processRecord(msg, NOW)).status).toBe('skipped');
    send.mockResolvedValueOnce({});
    expect((await processRecord(msg, NOW)).status).toBe('skipped');
    expect(extractJD).not.toHaveBeenCalled();
  });

  it('treats a lost race on the condition as skipped, not an error', async () => {
    send
      .mockResolvedValueOnce({ Item: { appUrl: msg.appUrl } })
      .mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }));
    extractJD.mockResolvedValue({ text: 'Summer 2027 internship program' });
    expect((await processRecord(msg, NOW)).status).toBe('skipped');
  });

  it('handler processes each record', async () => {
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({});
    await handler({ Records: [{ body: JSON.stringify(msg) }] } as SQSEvent);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
