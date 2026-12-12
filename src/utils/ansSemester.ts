import type { AnsMark, AnsSemester, Student, Year } from '../types';

/** Pass code required to mark or clear an ANS semester (admin and staff alike). */
export const ANS_PASSCODE = 'annismp';

/** Shared accent for every ANS tag in the app. */
export const ANS_HEX = '#C2410C';

export const ALL_ANS_SEMESTERS: AnsSemester[] = [1, 2, 3, 4, 5, 6];

/** The two semesters a study year covers: 1st → 1/2, 2nd → 3/4, 3rd → 5/6. */
export function semestersForYear(year: Year | string | undefined): [AnsSemester, AnsSemester] | null {
  if (year === '1ST YEAR') return [1, 2];
  if (year === '2ND YEAR') return [3, 4];
  if (year === '3RD YEAR') return [5, 6];
  return null;
}

export const semLabel = (n: AnsSemester): string => `Sem ${n}`;

/** Marks on this enrollment doc, semester order. */
export function ansMarksOf(s: Pick<Student, 'ansMarks'>): AnsMark[] {
  return [...(s.ansMarks ?? [])].sort((a, b) => a.semester - b.semester);
}

export function ansSemesters(s: Pick<Student, 'ansMarks'>): AnsSemester[] {
  return ansMarksOf(s).map((m) => m.semester);
}

export function hasAns(s: Pick<Student, 'ansMarks'>, sem?: AnsSemester): boolean {
  const marks = s.ansMarks ?? [];
  return sem === undefined ? marks.length > 0 : marks.some((m) => m.semester === sem);
}

/** Compact pill text: "ANS · S1, S2". */
export function ansShortLabel(s: Pick<Student, 'ansMarks'>): string {
  return `ANS · ${ansSemesters(s).map((n) => `S${n}`).join(', ')}`;
}

function fmtDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Multi-line tooltip: one line per semester with date and remark. */
export function ansTooltip(s: Pick<Student, 'ansMarks'>): string {
  return [
    'ANS — not qualified for the semester exam (attendance not satisfactory)',
    ...ansMarksOf(s).map((m) =>
      `${semLabel(m.semester)} · marked ${fmtDay(m.markedAt)}${m.remark ? ` · ${m.remark}` : ''}`),
  ].join('\n');
}

export { fmtDay as formatAnsDate };
