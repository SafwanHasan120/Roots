import { describe, it, expect } from 'vitest';
import {
  termsFromSource,
  termsFromTitle,
  resolveTerms,
  inferTerm,
  termFromJd,
  parseTermLabel,
  compareTerms,
  yearFromSlug,
} from '../termDetect';

describe('termsFromSource', () => {
  it('keeps real terms and drops N/A', () => {
    expect(termsFromSource(['Summer 2027', 'Fall 2027'])).toEqual(['Summer 2027', 'Fall 2027']);
    expect(termsFromSource(['N/A'])).toEqual([]);
    expect(termsFromSource(undefined)).toEqual([]);
  });
  it('fills the year for a bare Summer only', () => {
    expect(termsFromSource('Summer', 2027)).toEqual(['Summer 2027']);
    expect(termsFromSource('Winter', 2027)).toEqual(['Winter']);
  });
  it('dedupes and normalises autumn/co-op wording', () => {
    expect(termsFromSource(['Autumn 2026', 'Fall 2026'])).toEqual(['Fall 2026']);
    expect(termsFromSource(['Co-Op 2027'])).toEqual(['Co-op 2027']);
  });
});

describe('termsFromTitle', () => {
  it('reads season and year', () => {
    expect(termsFromTitle('Software Engineering Intern, BS (Summer 2027)')).toEqual(['Summer 2027']);
    expect(termsFromTitle('Summer/Fall 2027 Analyst Intern')).toEqual(['Summer 2027', 'Fall 2027']);
  });
  it('Co-op wins over a season word', () => {
    expect(termsFromTitle('Fall 2027 Software Co-op')).toEqual(['Co-op 2027']);
    expect(termsFromTitle('Engineering Cooperative Education')).toEqual(['Co-op']);
  });
  it('detects year-round / off-cycle as Other', () => {
    expect(termsFromTitle('Off-Cycle Data Intern')).toEqual(['Other']);
  });
  it('returns nothing when the title has no term', () => {
    expect(termsFromTitle('Software Engineer Intern')).toEqual([]);
  });
});

describe('resolveTerms', () => {
  it('prefers the source and borrows a missing year from the title', () => {
    expect(resolveTerms(['Fall'], 'SWE Intern (Fall 2026)')).toEqual({ terms: ['Fall 2026'], termSource: 'source' });
  });
  it('a Co-op title replaces the source season', () => {
    expect(resolveTerms(['Summer 2027'], 'Software Co-op')).toEqual({ terms: ['Co-op 2027'], termSource: 'source' });
  });
  it('falls back to the title, then to nothing', () => {
    expect(resolveTerms([], 'Intern (Winter 2027)')).toEqual({ terms: ['Winter 2027'], termSource: 'title' });
    expect(resolveTerms([], 'Software Engineer Intern')).toEqual({ terms: [] });
  });
});

describe('inferTerm (start month + duration)', () => {
  it.each([
    [6, 12 / 4.345, 'Summer'],
    [5, 3, 'Summer'],
    [9, 4, 'Fall'],
    [1, 4, 'Spring'],
    [12, 1.5, 'Winter'],
    [1, 2, 'Winter'],
    [1, 6, 'Co-op'],
    [7, 8, 'Co-op'],
    [6, 12, 'Other'],
  ])('start %i, %d months -> %s', (m, d, want) => {
    expect(inferTerm(m, d)).toBe(want);
  });
  it('uses month alone only for May/June', () => {
    expect(inferTerm(6, undefined)).toBe('Summer');
    expect(inferTerm(9, undefined)).toBeNull();
  });
  it('keeps the year when given', () => {
    expect(inferTerm(6, 3, 2027)).toBe('Summer 2027');
  });
});

describe('termFromJd', () => {
  it('uses explicit wording first', () => {
    expect(termFromJd('Join our Summer 2027 internship program in NYC.')).toEqual({
      terms: ['Summer 2027'],
      termSource: 'jd',
    });
  });
  it('infers from start date and duration', () => {
    expect(termFromJd('Start date: June 1, 2027. This is a 12-week program.')).toEqual({
      terms: ['Summer 2027'],
      termSource: 'inferred',
    });
    expect(termFromJd('Internship begins in January 2027 and lasts 6 months.')).toEqual({
      terms: ['Co-op 2027'],
      termSource: 'inferred',
    });
  });
  it('ignores "years of experience" style durations and empty text', () => {
    expect(termFromJd('Requires 2 years of experience. Starts in September.').terms).toEqual([]);
    expect(termFromJd('').terms).toEqual([]);
  });
});

describe('helpers', () => {
  it('parses and orders labels', () => {
    expect(parseTermLabel('Summer 2027')).toEqual({ type: 'Summer', year: 2027 });
    expect(parseTermLabel('whatever')).toBeNull();
    expect(['Co-op', 'Fall 2027', 'Summer 2027', 'Summer 2026'].sort(compareTerms)).toEqual([
      'Summer 2026',
      'Summer 2027',
      'Fall 2027',
      'Co-op',
    ]);
    expect(yearFromSlug('vanshb03/Summer2027-Internships')).toBe(2027);
  });
});
