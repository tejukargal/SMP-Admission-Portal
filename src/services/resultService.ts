import {
  collection,
  doc,
  deleteDoc,
  getDocs,
  query,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../config/firebase';
import type { ExamResult, Course } from '../types';
import type { RawResult } from '../utils/resultPdfParser';
import { slugifySession, sittingOf, docSessionSlug, docSessionKey } from '../utils/resultStanding';

const RESULTS_COLLECTION = 'examResults';
const STUDENTS_COLLECTION = 'students';
const CHUNK_SIZE = 400;

export interface ImportResultsInput {
  format: 'A' | 'B';
  course: Course | null;
  collegeCode: string;
  examSession: string;
  results: RawResult[];
}

export interface ImportResultsSummary {
  success: number;
  failed: number;
  errors: Array<{ regNumber: string; message: string }>;
}

const VALID_COURSES: Course[] = ['CE', 'ME', 'EC', 'CS', 'EE'];

/** "308CE22016" → 'CE'. A combined all-courses ledger PDF has one header
 *  course, so each student's own Reg No is the reliable source. */
function courseFromReg(regNumber: string): Course | null {
  const m = regNumber.match(/^\d{3}([A-Z]{2})\d/);
  return m && VALID_COURSES.includes(m[1] as Course) ? (m[1] as Course) : null;
}

export type StudentLookup = Map<string, { id: string; academicYear: string; year: string; name: string }>;

/** regNumber → enrolled student, across all students (reg numbers are unique
 *  institution-wide, so no academicYear scoping is needed). Load once and
 *  pass to several importExamResults calls when importing many files. */
export async function loadStudentLookup(): Promise<StudentLookup> {
  const studentMap: StudentLookup = new Map();
  const snap = await getDocs(collection(db, STUDENTS_COLLECTION));
  for (const d of snap.docs) {
    const data = d.data();
    const reg = String(data.regNumber ?? '').trim().toUpperCase();
    if (reg) {
      studentMap.set(reg, {
        id: d.id,
        academicYear: String(data.academicYear ?? ''),
        year: String(data.year ?? ''),
        name: String(data.studentNameSSLC ?? '').trim().toUpperCase(),
      });
    }
  }
  return studentMap;
}

/**
 * Import parsed exam results, matching each by regNumber against the
 * students collection to attach studentId/academicYear/year for navigation.
 * Results are still saved even when no matching student is found.
 */
export async function importExamResults(
  input: ImportResultsInput,
  onProgress?: (current: number, total: number) => void,
  lookup?: StudentLookup,
): Promise<ImportResultsSummary> {
  const { format, course, collegeCode, examSession, results } = input;
  const studentMap = lookup ?? await loadStudentLookup();

  // Doc ids keep the printed-label slug so re-importing the same file still
  // overwrites its own docs; grouping uses the exam sitting (sittingOf).
  const idSlug = slugifySession(examSession);
  const sitting = sittingOf(examSession, new Date().toISOString());
  const now = new Date().toISOString();
  const errors: Array<{ regNumber: string; message: string }> = [];
  const records: Array<{ id: string; data: ExamResult }> = [];

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const regNumber = r.regNumber.trim().toUpperCase();

    if (!regNumber) {
      errors.push({ regNumber: '(blank)', message: 'Missing register number' });
      continue;
    }

    const student = studentMap.get(regNumber);

    // Format A prints a full multi-semester cumulative snapshot per exam
    // session, so one doc per (student, session) is correct. Format B prints
    // exactly one semester per PDF — a student can have separate Sem-1/Sem-2
    // ledgers from the *same* exam session title, so its id adds the
    // semester; it also keeps the session so a later re-attempt of that
    // semester sits beside the earlier sitting instead of overwriting it.
    // Re-importing the same file still overwrites just its own docs.
    const semester = r.semesterSummary[0]?.semester ?? r.subjects[0]?.sem ?? 0;
    const id = format === 'B' ? `${regNumber}__SEM${semester}__${idSlug}` : `${regNumber}__${idSlug}`;

    const record: ExamResult = {
      id,
      regNumber,
      // A withheld result prints a remark instead of the name.
      studentName: r.studentName || student?.name || '',
      parentName: r.parentName,
      admissionType: r.admissionType,
      institutionName: r.institutionName,
      course: courseFromReg(regNumber) ?? course ?? 'CE',
      collegeCode,
      examSession,
      sessionSlug: sitting.slug,
      sessionKey: sitting.key,
      // New imports start hidden from students until the session is published.
      published: false,
      ...(r.remark ? { remark: r.remark } : {}),
      subjects: r.subjects,
      semesterSummary: r.semesterSummary,
      creditsEarnedCumulative: r.creditsEarnedCumulative,
      cgpa: r.cgpa,
      cgpaStatus: r.cgpaStatus,
      percentageConversion: r.percentageConversion,
      overallResult: r.overallResult,
      studentId: student?.id ?? '',
      academicYear: student?.academicYear ?? '',
      year: student?.year ?? '',
      importedAt: now,
      updatedAt: now,
    };

    records.push({ id, data: record });
    onProgress?.(i + 1, results.length);
  }

  let success = 0;
  for (let i = 0; i < records.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    const chunk = records.slice(i, i + CHUNK_SIZE);
    for (const { id, data } of chunk) {
      batch.set(doc(db, RESULTS_COLLECTION, id), data);
    }
    await batch.commit();
    success += chunk.length;
  }

  return { success, failed: errors.length, errors };
}

export async function getAllExamResults(): Promise<ExamResult[]> {
  const snap = await getDocs(collection(db, RESULTS_COLLECTION));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as ExamResult));
}

export async function getExamResultsByCourse(course: Course): Promise<ExamResult[]> {
  const q = query(collection(db, RESULTS_COLLECTION), where('course', '==', course));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as ExamResult));
}

export async function getExamResultsByRegNumber(regNumber: string): Promise<ExamResult[]> {
  const reg = regNumber.trim().toUpperCase();
  const q = query(collection(db, RESULTS_COLLECTION), where('regNumber', '==', reg));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as ExamResult));
}

export async function deleteExamResult(id: string): Promise<void> {
  await deleteDoc(doc(db, RESULTS_COLLECTION, id));
}

/** Writes `fields` onto many result docs, chunked to stay under the batch limit. */
async function updateResultDocs(ids: string[], fields: (id: string) => Partial<ExamResult>): Promise<void> {
  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    for (const id of ids.slice(i, i + CHUNK_SIZE)) {
      batch.set(doc(db, RESULTS_COLLECTION, id), fields(id), { merge: true });
    }
    await batch.commit();
  }
}

/**
 * Shows or hides one exam session's results to students by flipping the
 * `published` flag on every doc of that session (the flag lives on each doc
 * so the Firestore rule and a student's `published == true` query agree).
 */
export async function setSessionPublished(docs: ExamResult[], published: boolean): Promise<void> {
  const now = new Date().toISOString();
  await updateResultDocs(docs.map((d) => d.id), () => ({
    published,
    ...(published ? { publishedAt: now } : {}),
  }));
}

/**
 * One-off upgrade for docs imported before sessions were tracked: stores
 * `sessionSlug`, `sessionKey` and `published: false` so ordering, the
 * publish switch and the student read rule all work. Returns how many docs
 * were updated (0 once everything is current).
 */
export async function backfillSessionFields(docs: ExamResult[]): Promise<number> {
  const stale = docs.filter((d) => d.sessionSlug !== docSessionSlug(d) || d.sessionKey !== docSessionKey(d) || d.published === undefined);
  if (stale.length === 0) return 0;
  const byId = new Map(stale.map((d) => [d.id, d]));
  await updateResultDocs(stale.map((d) => d.id), (id) => {
    const d = byId.get(id)!;
    return {
      sessionSlug: docSessionSlug(d),
      sessionKey: docSessionKey(d),
      ...(d.published === undefined ? { published: false } : {}),
    };
  });
  return stale.length;
}
