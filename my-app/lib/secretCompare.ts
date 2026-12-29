import { timingSafeEqual, createHash } from 'node:crypto';

/** Constant-time secret comparison (hashes first so lengths never leak). */
export function secretMatches(provided: string | undefined | null, expected: string): boolean {
  if (!provided) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}
