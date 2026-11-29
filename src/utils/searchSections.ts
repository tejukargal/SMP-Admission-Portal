import type { Student } from '../types';
import { isWPStudent } from './wpStudent';

// Dashboard search sections — each searched student (all their enrollments) lands in
// exactly one section, decided by their latest enrollment ("anchor").

export type SearchSection = 'CURRENT' | 'NOT_REENROLLED' | 'PASSED_OUT' | 'TRANSFERRED' | 'PENDING' | 'CANCELLED' | 'WP';

export const SECTION_ORDER: SearchSection[] = ['CURRENT', 'NOT_REENROLLED', 'PASSED_OUT', 'TRANSFERRED', 'PENDING', 'CANCELLED', 'WP'];

/** 'live' = studying now (current year); 'last' = last year they studied (past students). */
export type PulseTone = 'live' | 'last';

export interface GroupClass {
  section: SearchSection;
  /** Enrollment id whose timeline dot pulses, or null for none. */
  pulseId: string | null;
  pulseTone: PulseTone | null;
  /** Cancelled section only: the student was confirmed and later left (explicit flag). */
  discontinued: boolean;
}

const isCancelled = (s: Student) => s.admissionStatus?.trim() === 'CANCELLED';
// Same rule as the Dashboard's PENDING status filter: neither confirmed nor cancelled.
const isPending = (s: Student) => !['CONFIRMED', 'CANCELLED'].includes(s.admissionStatus?.trim() ?? '');

/** `records` must be sorted ascending by academicYear. */
export function classifyGroup(records: Student[], currentAY: string): GroupClass {
  const none: GroupClass = { section: 'NOT_REENROLLED', pulseId: null, pulseTone: null, discontinued: false };
  if (records.length === 0) return none;
  const tone = (s: Student): PulseTone => (currentAY && s.academicYear >= currentAY ? 'live' : 'last');

  if (records.every(isWPStudent)) {
    const live = [...records].reverse().find((r) => !isCancelled(r));
    return { section: 'WP', pulseId: live?.id ?? null, pulseTone: live ? tone(live) : null, discontinued: false };
  }

  // Latest enrollment; within the same academic year prefer a non-cancelled one.
  const latestAY = records[records.length - 1].academicYear;
  const sameYear = records.filter((r) => r.academicYear === latestAY);
  const anchor = sameYear.find((r) => !isCancelled(r)) ?? sameYear[sameYear.length - 1];

  if (isCancelled(anchor)) return { section: 'CANCELLED', pulseId: null, pulseTone: null, discontinued: anchor.discontinued === true };
  if (anchor.transferOut) return { section: 'TRANSFERRED', pulseId: null, pulseTone: null, discontinued: false };
  // Not yet confirmed (any year) — kept apart and calm: no pulse.
  if (isPending(anchor)) return { section: 'PENDING', pulseId: null, pulseTone: null, discontinued: false };
  if (currentAY && anchor.academicYear >= currentAY) return { section: 'CURRENT', pulseId: anchor.id, pulseTone: 'live', discontinued: false };
  if (anchor.year === '3RD YEAR') return { section: 'PASSED_OUT', pulseId: anchor.id, pulseTone: 'last', discontinued: false };
  return { section: 'NOT_REENROLLED', pulseId: anchor.id, pulseTone: 'last', discontinued: false };
}
