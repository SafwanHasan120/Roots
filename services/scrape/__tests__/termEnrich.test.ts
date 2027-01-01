import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent } from 'aws-lambda';

const send = vi.fn();
vi.mock('../ddb.js', () => ({ doc: { send: (...a: unknown[]) => send(...a) }, TABLE: 'tbl' }));

const extractJD = vi.fn();
vi.mock('@app/jdExtractor', async () => {
  const actual = await vi.importActual<typeof import('@app/jdExtractor')>('@app/jdExtractor');
  return { ThrottledError: actual.ThrottledError, extractJD: (...a: unknown[]) => extractJD(...a) };
});
vi.mock('@app/urlGuard', () => ({ assertSafeUrl: vi.fn() }));

const { needsTermCheck, RECHECK_AFTER_MS, THROTTLE_RECHECK_MS } = await import('../termEnrich.js');
const { ThrottledError } = await import('@app/jdExtractor');
const { processRecord, handler, HOST_SPACING_MS } = await import('../termWorker.js');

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

  it('treats a throttled fetch as retryable soon, not as a dead page', async () => {
    send.mockResolvedValueOnce({ Item: { appUrl: msg.appUrl } }).mockResolvedValueOnce({});
    extractJD.mockRejectedValue(new ThrottledError('HTTP 429'));
    const out = await processRecord(msg, NOW);
    expect(out).toMatchObject({ status: 'throttled', host: 'jobs.example.com' });

    const stamped = send.mock.calls[1][0].input.ExpressionAttributeValues[':now'];
    // needsTermCheck re-selects it once THROTTLE_RECHECK_MS has passed, not 14 days.
    const item = { termCheckedAt: stamped };
    expect(needsTermCheck(item, NOW + THROTTLE_RECHECK_MS - 1000)).toBe(false);
    expect(needsTermCheck(item, NOW + THROTTLE_RECHECK_MS + 1000)).toBe(true);
    expect(THROTTLE_RECHECK_MS).toBeLessThan(RECHECK_AFTER_MS);
  });

  it('spaces requests to the same host within a batch', async () => {
    vi.useFakeTimers();
    send.mockResolvedValue({}); // rows gone -> skipped, still counts as a hit
    const rec = (n: number, url: string) => ({ messageId: `m${n}`, body: JSON.stringify({ id: `i${n}`, appUrl: url }) });
    const p = handler({ Records: [rec(1, 'https://a.example.com/1'), rec(2, 'https://a.example.com/2'), rec(3, 'https://b.example.com/1')] } as SQSEvent);
    await vi.advanceTimersByTimeAsync(HOST_SPACING_MS - 500);
    expect(send).toHaveBeenCalledTimes(1); // second a.example.com record still waiting
    await vi.advanceTimersByTimeAsync(1000);
    await p;
    expect(send).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('reports only the failing record as a batch failure', async () => {
    send.mockRejectedValueOnce(new Error('ddb down')).mockResolvedValue({});
    const rec = (n: number, url: string) => ({ messageId: `m${n}`, body: JSON.stringify({ id: `i${n}`, appUrl: url }) });
    const res = await handler({ Records: [rec(1, 'https://a.example.com/1'), rec(2, 'https://b.example.com/1')] } as SQSEvent);
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: 'm1' }]);
  });

  it('handler processes each record', async () => {
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({});
    const res = await handler({ Records: [{ messageId: 'm', body: JSON.stringify(msg) }] } as SQSEvent);
    expect(send).toHaveBeenCalledTimes(1);
    expect(res.batchItemFailures).toEqual([]);
  });
});
