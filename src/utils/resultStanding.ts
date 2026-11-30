import type { ExamResult, ExamResultSubject, ExamResultSemesterSummary } from '../types';

// ─────────────────────────────────────────────────────────────────────────────
// How the Board announces a result (C-20 ledger), and how this file reads it:
//
// One ledger per course per exam session. For each student it prints
//   1. the papers written IN THAT SESSION only (current semester + retaken
//      backlogs, plus lateral-entry bridge papers),
//   2. a cumulative 6-semester grid (credits applied / earned, SGPA, attempts),
//   3. a cumulative standing — CGPA, % conversion and Result.
// "FAILS" means some credit is still pending in ANY semester (not "failed this
// exam"); CGPA is printed only when nothing is pending; the class follows
// % = CGPA×10 − 7.5 (Distinction ≥ 70, First 60–69.99, Second < 60).
//
// So the newest session's ledger IS the student's current standing, and older
// sessions only add attempt history. Everything here orders sessions by the
// exam month printed on the ledger — never by when a file was imported.
// ─────────────────────────────────────────────────────────────────────────────

export type ResultStatus =
  | 'Distinction'
  | 'First Class'
  | 'Second Class'
  | 'Pass'
  | 'Credits pending'
  | 'Withheld'
  | 'Bridge only'
  | 'Unknown';

/** Statuses that mean "no credit pending". */
export const CLEAR_STATUSES: ResultStatus[] = ['Distinction', 'First Class', 'Second Class', 'Pass'];
export const CLASS_STATUSES: ResultStatus[] = ['Distinction', 'First Class', 'Second Class'];

export function isClear(s: ResultStatus): boolean {
  return CLEAR_STATUSES.includes(s);
}

/** Maps the ledger's printed Result to one vocabulary across both formats. */
export function normalizeStatus(r: Pick<ExamResult, 'overallResult' | 'subjects'>): ResultStatus {
  const raw = (r.overallResult ?? '').replace(/^#\s*/, '').trim().toUpperCase();
  if (raw === 'WITHHELD') return 'Withheld';
  if (raw === 'DISTINCTION') return 'Distinction';
  if (raw === 'FIRST CLASS') return 'First Class';
  if (raw === 'SECOND CLASS') return 'Second Class';
  if (raw === 'PASS') return 'Pass';
  if (raw === 'FAILS' || raw === 'FAIL' || raw === 'AB') return 'Credits pending';
  if (!raw && r.subjects.length > 0 && r.subjects.every((s) => s.bridge)) return 'Bridge only';
  return 'Unknown';
}

// ── Sessions ────────────────────────────────────────────────────────────────

export function slugifySession(session: string): string {
  return session.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

const MONTHS: Record<string, string> = {
  JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
  JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
};

export interface Sitting {
  slug: string;   // "2026-APR-MAY" — grouping key
  key: string;    // "2026-04" — sort key
  label: string;  // "Apr/May 2026" — display
}

const sittingCache = new Map<string, Sitting>();

/**
 * The exam sitting a printed session label belongs to. The Board holds two
 * sittings a year — Apr/May and Nov/Dec — and different ledgers print the
 * same sitting differently ("Apr/May-2026(26A)", "Apr/May - 2026 (26A)",
 * "May 2026"), so results are grouped by sitting, not by the exact text.
 *   1. a "(26A)" / "(24S)" code wins (A = Apr/May, S = Nov/Dec);
 *   2. else the first month + year: Mar–Aug → Apr/May, Sep–Dec → Nov/Dec,
 *      Jan/Feb → the previous year's Nov/Dec (a delayed odd-sem exam);
 *   3. else the printed text itself (sorted by import month).
 */
export function sittingOf(printed: string, fallbackIso = ''): Sitting {
  const cacheKey = `${printed}|${fallbackIso.slice(0, 7)}`;
  const hit = sittingCache.get(cacheKey);
  if (hit) return hit;

  const u = (printed || '').toUpperCase();
  let year: number | null = null;
  let half: 'A' | 'S' | null = null;
  const codeM = u.match(/\((\d{2})\s*([AS])\)/);
  if (codeM) {
    year = 2000 + parseInt(codeM[1], 10);
    half = codeM[2] as 'A' | 'S';
  } else {
    const yearM = u.match(/(20\d{2})/);
    const monthM = u.match(/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)/);
    if (yearM && monthM) {
      const m = parseInt(MONTHS[monthM[1]], 10);
      year = parseInt(yearM[1], 10);
      if (m <= 2) { year -= 1; half = 'S'; } else half = m <= 8 ? 'A' : 'S';
    }
  }

  const out: Sitting = year && half
    ? {
        slug: `${year}-${half === 'A' ? 'APR-MAY' : 'NOV-DEC'}`,
        key: `${year}-${half === 'A' ? '04' : '11'}`,
        label: `${half === 'A' ? 'Apr/May' : 'Nov/Dec'} ${year}`,
      }
    : { slug: slugifySession(printed) || 'UNKNOWN', key: fallbackIso.slice(0, 7), label: printed || 'Unknown session' };
  sittingCache.set(cacheKey, out);
  return out;
}

/** Sort key ("YYYY-MM") of the sitting a printed label belongs to. */
export function sessionKeyOf(label: string, fallbackIso: string): string {
  return sittingOf(label, fallbackIso).key;
}

// Grouping always follows the printed label (not any stored sessionSlug), so
// docs imported before sittings were merged regroup without re-importing.
export function docSessionSlug(r: ExamResult): string {
  return sittingOf(r.examSession, r.importedAt).slug;
}

export function docSessionKey(r: ExamResult): string {
  return sittingOf(r.examSession, r.importedAt).key;
}

export function docSessionLabel(r: ExamResult): string {
  return sittingOf(r.examSession, r.importedAt).label;
}

/**
 * Drops superseded copies of the same sheet, keeping the most recently
 * written one:
 *  - Format B docs used to be keyed `REG__SEM{n}` (no session); re-importing
 *    now writes `REG__SEM{n}__{session}`, so both can exist for one
 *    (student, sitting, semester);
 *  - a Format A ledger is cumulative, so one per (student, sitting) — two
 *    printings of the same sitting under different labels (e.g. before /
 *    after revaluation) must not double-count papers.
 */
export function dedupeResults(docs: ExamResult[]): ExamResult[] {
  const best = new Map<string, ExamResult>();
  for (const d of docs) {
    const isB = /__SEM\d+(__|$)/.test(d.id);
    const sem = d.semesterSummary[0]?.semester ?? d.subjects[0]?.sem ?? 0;
    const k = isB ? `${d.regNumber}__${docSessionSlug(d)}__B${sem}` : `${d.regNumber}__${docSessionSlug(d)}__A`;
    const cur = best.get(k);
    if (!cur || (d.updatedAt || d.importedAt) > (cur.updatedAt || cur.importedAt)) best.set(k, d);
  }
  return best.size === docs.length ? docs : Array.from(best.values());
}

export interface SessionInfo {
  slug: string;
  label: string;
  key: string;
  docCount: number;
  studentCount: number;
  publishedCount: number;   // docs with published === true
  printedLabels: string[];  // session texts as printed on the ledgers grouped here
}

/** All exam sessions present, newest exam first. */
export function listSessions(docs: ExamResult[]): SessionInfo[] {
  const map = new Map<string, SessionInfo & { regs: Set<string>; printed: Set<string> }>();
  for (const d of docs) {
    const sit = sittingOf(d.examSession, d.importedAt);
    let s = map.get(sit.slug);
    if (!s) {
      s = {
        slug: sit.slug, label: sit.label, key: sit.key, docCount: 0, studentCount: 0, publishedCount: 0,
        printedLabels: [], regs: new Set(), printed: new Set(),
      };
      map.set(sit.slug, s);
    }
    s.docCount++;
    if (d.published) s.publishedCount++;
    s.regs.add(d.regNumber);
    s.printed.add(d.examSession);
  }
  return Array.from(map.values())
    .map(({ regs, printed, ...s }) => ({ ...s, studentCount: regs.size, printedLabels: Array.from(printed).sort() }))
    .sort((a, b) => b.key.localeCompare(a.key) || b.label.localeCompare(a.label));
}

// ── Small helpers ───────────────────────────────────────────────────────────

/** Admission batch from the Reg No: "308CE22016" → 2022. */
export function batchOf(regNumber: string): number | null {
  const m = regNumber.match(/^\d{3}[A-Z]{2}(\d{2})/);
  return m ? 2000 + parseInt(m[1], 10) : null;
}

/** "185/08/65" → { ia: '185', tr: '08', pr: '65' }. */
export function splitMarks(iaTrPr: string): { ia: string; tr: string; pr: string } {
  const [ia = '', tr = '', pr = ''] = (iaTrPr || '').split('/').map((x) => x.trim());
  return { ia, tr, pr };
}

/** Absent in at least one component ("AB" marks or the "F*" grade). */
export function isAbsent(s: ExamResultSubject): boolean {
  return s.grade === 'F*' || /(^|\/)\s*AB\s*($|\/)/i.test(s.iaTrPr || '');
}

/** Not eligible to write ("NE" in a mark component). */
export function isNotEligible(s: ExamResultSubject): boolean {
  return /(^|\/)\s*NE\s*($|\/)/i.test(s.iaTrPr || '');
}

function newestFirst(a: ExamResult, b: ExamResult): number {
  return docSessionKey(b).localeCompare(docSessionKey(a))
    || (b.updatedAt || b.importedAt).localeCompare(a.updatedAt || a.importedAt);
}

/** Per-semester grid built from several docs: each semester comes from the
 *  newest session that printed it (Format A docs are cumulative, Format B
 *  docs carry one semester each — both fold the same way). */
function mergeGrid(docsNewestFirst: ExamResult[]): ExamResultSemesterSummary[] {
  const bySem = new Map<number, ExamResultSemesterSummary>();
  for (const d of docsNewestFirst) {
    for (const s of d.semesterSummary) {
      if (!bySem.has(s.semester)) bySem.set(s.semester, s);
    }
  }
  return Array.from(bySem.values()).sort((a, b) => a.semester - b.semester);
}

function firstNonEmpty<T>(values: T[], pick: (v: T) => string | undefined): string {
  for (const v of values) {
    const s = pick(v);
    if (s) return s;
  }
  return '';
}

/** Status for a group of docs from one session (several Format B semesters
 *  can share a session): any pending wins, else the highest semester's. */
function groupStatus(docs: ExamResult[]): ResultStatus {
  const statuses = docs.map(normalizeStatus);
  if (statuses.includes('Withheld')) return 'Withheld';
  if (statuses.includes('Credits pending')) return 'Credits pending';
  const known = statuses.filter((s) => s !== 'Unknown');
  if (known.length === 0) return 'Unknown';
  const top = docs.slice().sort((a, b) => maxSem(b) - maxSem(a))[0];
  const st = normalizeStatus(top);
  return st === 'Unknown' ? known[0] : st;
}

function maxSem(r: ExamResult): number {
  const fromGrid = r.semesterSummary.reduce((m, s) => (s.creditsApplied !== null ? Math.max(m, s.semester) : m), 0);
  if (fromGrid) return fromGrid;
  return r.subjects.filter((s) => !s.bridge).reduce((m, s) => Math.max(m, s.sem), 0);
}

function primaryOf(docs: ExamResult[]): ExamResult {
  return docs.slice().sort((a, b) => maxSem(b) - maxSem(a)
    || (b.updatedAt || b.importedAt).localeCompare(a.updatedAt || a.importedAt))[0];
}

// ── Exam Session view ───────────────────────────────────────────────────────

export interface SessionRow {
  key: string;                // regNumber
  regNumber: string;
  studentName: string;
  parentName: string;
  course: string;
  docs: ExamResult[];         // this student's docs from this session
  subjects: ExamResultSubject[];   // papers written this session (main + bridge)
  currentSem: number;         // highest semester written (main papers) this session
  semsWritten: number[];      // distinct semesters written, high → low
  passed: number;             // main papers passed this session
  failed: number;             // main papers failed this session
  absent: number;             // papers absent this session
  // Split of the main papers written this session: "new" = current-semester
  // papers written for the first time; "backlog" = retakes of earlier papers.
  newPassed: number;
  newFailed: number;
  backlogCleared: number;
  backlogFailed: number;
  sgpa: number | null;        // SGPA of currentSem as printed this session
  cgpa: number | null;        // cumulative, as printed this session
  percent: number | null;
  creditsEarned: number | null;  // cumulative total printed this session
  status: ResultStatus;       // cumulative standing as printed this session
  lateral: boolean;
  remark: string;
  published: boolean;         // every doc of this row is published
}

/** One row per student who wrote the given session. */
export function buildSessionRows(allDocs: ExamResult[], slug: string): SessionRow[] {
  const groups = new Map<string, ExamResult[]>();
  for (const d of allDocs) {
    if (docSessionSlug(d) !== slug) continue;
    const g = groups.get(d.regNumber);
    if (g) g.push(d);
    else groups.set(d.regNumber, [d]);
  }

  // Papers each student wrote in EARLIER sessions: a paper seen before is a
  // retake even when it belongs to the session's current semester.
  let thisKey = '';
  for (const docs of groups.values()) { thisKey = docSessionKey(docs[0]); break; }
  const earlier = new Set<string>();
  for (const d of allDocs) {
    if (!groups.has(d.regNumber) || docSessionSlug(d) === slug || docSessionKey(d) >= thisKey) continue;
    for (const sub of d.subjects) if (!sub.bridge) earlier.add(`${d.regNumber}__${sub.code}`);
  }

  const rows: SessionRow[] = [];
  for (const [reg, docs] of groups) {
    const primary = primaryOf(docs);
    const subjects = docs.flatMap((d) => d.subjects);
    const main = subjects.filter((s) => !s.bridge);
    const semsWritten = Array.from(new Set(main.map((s) => s.sem))).sort((a, b) => b - a);
    const currentSem = semsWritten[0] ?? maxSem(primary);
    const isNew = (x: ExamResultSubject) => x.sem === currentSem && !earlier.has(`${reg}__${x.code}`);
    const fresh = main.filter(isNew);
    const retakes = main.filter((x) => !isNew(x));
    const grid = mergeGrid(docs.slice().sort((a, b) => maxSem(b) - maxSem(a)));
    rows.push({
      key: reg,
      regNumber: reg,
      studentName: firstNonEmpty(docs, (d) => d.studentName),
      parentName: firstNonEmpty(docs, (d) => d.parentName),
      course: primary.course,
      docs,
      subjects,
      currentSem,
      semsWritten,
      passed: main.filter((s) => s.result === 'P').length,
      failed: main.filter((s) => s.result !== 'P').length,
      absent: subjects.filter(isAbsent).length,
      newPassed: fresh.filter((x) => x.result === 'P').length,
      newFailed: fresh.filter((x) => x.result !== 'P').length,
      backlogCleared: retakes.filter((x) => x.result === 'P').length,
      backlogFailed: retakes.filter((x) => x.result !== 'P').length,
      sgpa: grid.find((g) => g.semester === currentSem)?.sgpa ?? null,
      cgpa: primary.cgpa,
      percent: primary.percentageConversion,
      creditsEarned: primary.creditsEarnedCumulative,
      status: groupStatus(docs),
      lateral: docs.some((d) => d.admissionType === 'Lateral'),
      remark: firstNonEmpty(docs, (d) => d.remark),
      published: docs.every((d) => d.published === true),
    });
  }
  return rows.sort((a, b) => a.course.localeCompare(b.course) || b.currentSem - a.currentSem || a.studentName.localeCompare(b.studentName));
}

export interface SessionStats {
  appeared: number;
  clearedThisSession: number;  // passed every main paper written this session
  allClear: number;            // no credit pending at all (Board's pass)
  pending: number;
  withheld: number;
  byStatus: Record<string, number>;
  passPercent: number | null;  // allClear / appeared (excl. withheld & bridge-only)
}

export function sessionStats(rows: SessionRow[]): SessionStats {
  const byStatus: Record<string, number> = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const withheld = byStatus['Withheld'] ?? 0;
  const counted = rows.filter((r) => r.status !== 'Withheld' && r.status !== 'Bridge only');
  const allClear = counted.filter((r) => isClear(r.status)).length;
  return {
    appeared: rows.length,
    clearedThisSession: rows.filter((r) => r.failed === 0 && r.passed > 0).length,
    allClear,
    pending: byStatus['Credits pending'] ?? 0,
    withheld,
    byStatus,
    passPercent: counted.length ? Math.round((allClear / counted.length) * 1000) / 10 : null,
  };
}

export interface ToppersGroup {
  course: string;
  sem: number;
  rows: SessionRow[];
}

/** Top `n` per course × semester written this session, among students who
 *  passed every paper this session; ranked by that semester's SGPA, then CGPA. */
export function toppers(rows: SessionRow[], n = 3): ToppersGroup[] {
  const groups = new Map<string, ToppersGroup>();
  for (const r of rows) {
    if (r.failed > 0 || r.passed === 0 || r.sgpa === null || r.status === 'Withheld') continue;
    const k = `${r.course}__${r.currentSem}`;
    let g = groups.get(k);
    if (!g) { g = { course: r.course, sem: r.currentSem, rows: [] }; groups.set(k, g); }
    g.rows.push(r);
  }
  for (const g of groups.values()) {
    g.rows.sort((a, b) => (b.sgpa ?? 0) - (a.sgpa ?? 0) || (b.cgpa ?? 0) - (a.cgpa ?? 0) || a.studentName.localeCompare(b.studentName));
    g.rows = g.rows.slice(0, n);
  }
  return Array.from(groups.values()).sort((a, b) => a.course.localeCompare(b.course) || a.sem - b.sem);
}

// ── Student standing view ───────────────────────────────────────────────────

export interface Attempt {
  sessionSlug: string;
  sessionLabel: string;
  sessionKey: string;
  sem: number;
  iaTrPr: string;
  result: ExamResultSubject['result'];
  grade: string;
  credit: number;
}

export interface PaperHistory {
  code: string;
  subject: string;
  sem: number;
  bridge: boolean;
  attempts: Attempt[];        // oldest → newest
  cleared: boolean;
  /** Never passed in the imported ledgers, but the newest grid shows its
   *  semester fully earned — it was cleared in a sitting not imported. */
  clearedElsewhere: boolean;
}

export interface Backlog {
  code: string;
  subject: string;
  sem: number;
  bridge: boolean;
  attempts: number;           // sittings seen in the imported ledgers
  lastSession: string;
  lastMarks: string;
  lastAbsent: boolean;
}

/** Paper counts across every imported session (main papers; bridge apart). */
export interface PaperTally {
  overall: {
    papers: number;         // distinct papers written so far
    passed: number;         // cleared (incl. clearedElsewhere)
    pending: number;        // still to clear (= main backlogs)
    firstAttempt: number;   // cleared at the first imported sitting
    onRetake: number;       // cleared at a later imported sitting
    elsewhere: number;      // cleared in a sitting not imported (grid shows sem earned)
    attempts: number;       // total paper-sittings
    bridge: { papers: number; passed: number; pending: number };
  };
  bySem: {
    sem: number;
    papers: number;
    passed: number;
    pending: number;
    firstAttempt: number;
    onRetake: number;
    elsewhere: number;
    creditsEarned: number | null;
    creditsApplied: number | null;
  }[];
  /** Oldest → newest: what happened at each sitting. */
  bySession: {
    slug: string;
    label: string;
    currentSem: number;
    written: number;
    passed: number;
    failed: number;
    absent: number;
    newWritten: number;
    newPassed: number;
    newFailed: number;
    backlogWritten: number;
    backlogCleared: number;
    backlogFailed: number;
    pendingAfter: number;   // papers still pending after this sitting (imported history only)
  }[];
}

export interface StudentSessionGroup {
  slug: string;
  label: string;
  key: string;
  docs: ExamResult[];
  status: ResultStatus;
  published: boolean;
}

export interface StudentStanding {
  key: string;                // regNumber
  regNumber: string;
  studentName: string;
  parentName: string;
  course: string;
  studentId: string;
  batch: number | null;
  lateral: boolean;
  latest: ExamResult;         // primary doc of the newest session
  latestSessionLabel: string;
  latestSessionSlug: string;
  grid: ExamResultSemesterSummary[];
  cgpa: number | null;
  percent: number | null;
  status: ResultStatus;
  currentSem: number;
  credits: { earned: number; applied: number };
  papers: PaperHistory[];
  backlogs: Backlog[];
  /** Semesters with earned < applied where no failed paper is in the
   *  imported ledgers (the failing sitting wasn't imported). */
  pendingSems: number[];
  sessions: StudentSessionGroup[];   // newest first
  tally: PaperTally;
  docs: ExamResult[];
}

/**
 * Consolidated paper counts for one student: overall, per semester and per
 * sitting. A paper written in a sitting is "new" when it belongs to that
 * sitting's current semester and has no earlier imported attempt; otherwise
 * it is a backlog retake.
 */
export function buildPaperTally(
  papers: PaperHistory[],
  sessionsNewestFirst: StudentSessionGroup[],
  grid: ExamResultSemesterSummary[],
): PaperTally {
  const main = papers.filter((p) => !p.bridge);
  const bridge = papers.filter((p) => p.bridge);
  // A sitting's current semester = highest main semester written in it. The
  // first imported attempt only counts as a first try when it was written as
  // a current-semester paper; if that sitting wasn't imported, the first
  // attempt we see is already a retake.
  const sittingSem = new Map<string, number>();
  for (const s of sessionsNewestFirst) {
    sittingSem.set(s.slug, s.docs.flatMap((d) => d.subjects).filter((x) => !x.bridge).reduce((m, x) => Math.max(m, x.sem), 0));
  }
  const firstTry = (p: PaperHistory) => {
    const a = p.attempts[0];
    return !!a && a.result === 'P' && a.sem === sittingSem.get(a.sessionSlug);
  };
  const clearedOnRetake = (p: PaperHistory) => p.cleared && !p.clearedElsewhere && !firstTry(p);

  const overall: PaperTally['overall'] = {
    papers: main.length,
    passed: main.filter((p) => p.cleared).length,
    pending: main.filter((p) => !p.cleared).length,
    firstAttempt: main.filter(firstTry).length,
    onRetake: main.filter(clearedOnRetake).length,
    elsewhere: main.filter((p) => p.clearedElsewhere).length,
    attempts: main.reduce((n, p) => n + p.attempts.length, 0),
    bridge: {
      papers: bridge.length,
      passed: bridge.filter((p) => p.cleared).length,
      pending: bridge.filter((p) => !p.cleared).length,
    },
  };

  const sems = new Set<number>(main.map((p) => p.sem));
  for (const g of grid) if (g.creditsApplied !== null) sems.add(g.semester);
  const bySem = Array.from(sems).sort((a, b) => a - b).map((sem) => {
    const ps = main.filter((p) => p.sem === sem);
    const g = grid.find((x) => x.semester === sem);
    return {
      sem,
      papers: ps.length,
      passed: ps.filter((p) => p.cleared).length,
      pending: ps.filter((p) => !p.cleared).length,
      firstAttempt: ps.filter(firstTry).length,
      onRetake: ps.filter(clearedOnRetake).length,
      elsewhere: ps.filter((p) => p.clearedElsewhere).length,
      creditsEarned: g?.creditsEarned ?? null,
      creditsApplied: g?.creditsApplied ?? null,
    };
  });

  // Replay the sittings oldest -> newest.
  const seen = new Set<string>();
  const clearedSoFar = new Set<string>();
  const bySession: PaperTally['bySession'] = [];
  for (const s of sessionsNewestFirst.slice().reverse()) {
    const subs = s.docs.flatMap((d) => d.subjects).filter((x) => !x.bridge);
    const currentSem = subs.reduce((m, x) => Math.max(m, x.sem), 0);
    const isNew = (x: ExamResultSubject) => x.sem === currentSem && !seen.has(x.code);
    const fresh = subs.filter(isNew);
    const retakes = subs.filter((x) => !isNew(x));
    for (const x of subs) {
      seen.add(x.code);
      if (x.result === 'P') clearedSoFar.add(x.code);
    }
    bySession.push({
      slug: s.slug,
      label: s.label,
      currentSem,
      written: subs.length,
      passed: subs.filter((x) => x.result === 'P').length,
      failed: subs.filter((x) => x.result !== 'P').length,
      absent: subs.filter((x) => x.result !== 'P' && isAbsent(x)).length,
      newWritten: fresh.length,
      newPassed: fresh.filter((x) => x.result === 'P').length,
      newFailed: fresh.filter((x) => x.result !== 'P').length,
      backlogWritten: retakes.length,
      backlogCleared: retakes.filter((x) => x.result === 'P').length,
      backlogFailed: retakes.filter((x) => x.result !== 'P').length,
      pendingAfter: Array.from(seen).filter((c) => !clearedSoFar.has(c)).length,
    });
  }

  return { overall, bySem, bySession };
}

export function buildStanding(docs: ExamResult[]): StudentStanding {
  const sorted = dedupeResults(docs).slice().sort(newestFirst);

  // Sessions, newest first.
  const sessMap = new Map<string, StudentSessionGroup>();
  for (const d of sorted) {
    const slug = docSessionSlug(d);
    let s = sessMap.get(slug);
    if (!s) {
      s = { slug, label: docSessionLabel(d), key: docSessionKey(d), docs: [], status: 'Unknown', published: true };
      sessMap.set(slug, s);
    }
    s.docs.push(d);
  }
  const sessions = Array.from(sessMap.values());
  for (const s of sessions) {
    s.status = groupStatus(s.docs);
    s.published = s.docs.every((d) => d.published === true);
  }

  const newest = sessions[0];
  const latest = primaryOf(newest.docs);
  const grid = mergeGrid(sorted);

  // Attempt history per paper, oldest → newest.
  const paperMap = new Map<string, PaperHistory>();
  for (const s of sessions.slice().reverse()) {
    for (const d of s.docs) {
      for (const sub of d.subjects) {
        const k = `${sub.bridge ? 'B' : 'M'}__${sub.code}`;
        let p = paperMap.get(k);
        if (!p) {
          p = { code: sub.code, subject: sub.subject, sem: sub.sem, bridge: !!sub.bridge, attempts: [], cleared: false, clearedElsewhere: false };
          paperMap.set(k, p);
        }
        p.attempts.push({
          sessionSlug: s.slug, sessionLabel: s.label, sessionKey: s.key,
          sem: sub.sem, iaTrPr: sub.iaTrPr, result: sub.result, grade: sub.grade, credit: sub.credit,
        });
        if (sub.result === 'P') p.cleared = true;
        if (sub.subject.length > p.subject.length) p.subject = sub.subject;
      }
    }
  }
  const papers = Array.from(paperMap.values()).sort((a, b) => a.sem - b.sem || a.code.localeCompare(b.code));

  // The newest grid is the authority: a main paper whose semester now shows
  // every credit earned was cleared, even if that sitting wasn't imported.
  const semFull = (sem: number) => {
    const g = grid.find((x) => x.semester === sem);
    return !!g && g.creditsApplied !== null && g.creditsEarned !== null && g.creditsEarned >= g.creditsApplied;
  };
  for (const p of papers) {
    if (!p.cleared && !p.bridge && semFull(p.sem)) {
      p.cleared = true;
      p.clearedElsewhere = true;
    }
  }

  const backlogs: Backlog[] = papers
    .filter((p) => !p.cleared)
    .map((p) => {
      const last = p.attempts[p.attempts.length - 1];
      return {
        code: p.code, subject: p.subject, sem: p.sem, bridge: p.bridge,
        attempts: p.attempts.length,
        lastSession: last.sessionLabel,
        lastMarks: last.iaTrPr,
        lastAbsent: last.grade === 'F*' || /(^|\/)\s*AB\s*($|\/)/i.test(last.iaTrPr),
      };
    });

  const backlogSems = new Set(backlogs.filter((b) => !b.bridge).map((b) => b.sem));
  const pendingSems = grid
    .filter((g) => g.creditsApplied !== null && g.creditsEarned !== null && g.creditsEarned < g.creditsApplied)
    .map((g) => g.semester)
    .filter((sem) => !backlogSems.has(sem));

  const credits = grid.reduce(
    (acc, g) => ({ earned: acc.earned + (g.creditsEarned ?? 0), applied: acc.applied + (g.creditsApplied ?? 0) }),
    { earned: 0, applied: 0 },
  );

  let status = newest.status;
  // Format B prints PASS per semester sheet; a backlog elsewhere still means
  // credits are pending overall.
  if (status === 'Pass' && (backlogs.some((b) => !b.bridge) || pendingSems.length > 0)) status = 'Credits pending';

  const currentSem = Math.max(
    grid.reduce((m, g) => (g.creditsApplied !== null ? Math.max(m, g.semester) : m), 0),
    papers.filter((p) => !p.bridge).reduce((m, p) => Math.max(m, p.sem), 0),
  );

  return {
    key: latest.regNumber,
    regNumber: latest.regNumber,
    studentName: firstNonEmpty(sorted, (d) => d.studentName),
    parentName: firstNonEmpty(sorted, (d) => d.parentName),
    course: latest.course,
    studentId: firstNonEmpty(sorted, (d) => d.studentId),
    batch: batchOf(latest.regNumber),
    lateral: sorted.some((d) => d.admissionType === 'Lateral'),
    latest,
    latestSessionLabel: newest.label,
    latestSessionSlug: newest.slug,
    grid,
    cgpa: latest.cgpa,
    percent: latest.percentageConversion,
    status,
    currentSem,
    credits,
    papers,
    backlogs,
    pendingSems,
    sessions,
    tally: buildPaperTally(papers, sessions, grid),
    docs: sorted,
  };
}

/** One standing per student (grouped by Reg No). */
export function buildStandings(docs: ExamResult[]): StudentStanding[] {
  const groups = new Map<string, ExamResult[]>();
  for (const d of docs) {
    const k = d.regNumber || d.id;
    const g = groups.get(k);
    if (g) g.push(d);
    else groups.set(k, [d]);
  }
  return Array.from(groups.values())
    .map(buildStanding)
    .sort((a, b) => a.course.localeCompare(b.course) || (b.batch ?? 0) - (a.batch ?? 0) || a.studentName.localeCompare(b.studentName));
}

export interface BacklogRow extends Backlog {
  key: string;
  regNumber: string;
  studentName: string;
  course: string;
  batch: number | null;
  standing: StudentStanding;
}

/** Flattened backlog list across students (one row per pending paper). */
export function backlogRows(standings: StudentStanding[]): BacklogRow[] {
  const out: BacklogRow[] = [];
  for (const st of standings) {
    for (const b of st.backlogs) {
      out.push({
        ...b,
        key: `${st.regNumber}__${b.bridge ? 'B' : 'M'}__${b.code}`,
        regNumber: st.regNumber,
        studentName: st.studentName,
        course: st.course,
        batch: st.batch,
        standing: st,
      });
    }
  }
  return out.sort((a, b) => a.course.localeCompare(b.course) || a.sem - b.sem || a.code.localeCompare(b.code) || a.studentName.localeCompare(b.studentName));
}
