import { loadXlsx } from './lazyLibs';
import { splitMarks, type SessionRow, type StudentStanding, type BacklogRow, type ToppersGroup } from './resultStanding';

const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

async function writeSheets(fileName: string, sheets: { name: string; rows: (string | number | null)[][] }[]) {
  const XLSX = await loadXlsx();
  const wb = XLSX.utils.book_new();
  for (const s of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.rows), s.name.slice(0, 31));
  XLSX.writeFile(wb, fileName);
}

/** Exam Session sheet (one row per student) + one row per paper + toppers. */
export async function exportSessionResults(sessionLabel: string, rows: SessionRow[], tops: ToppersGroup[], filtersLine: string) {
  const preamble = [[`Exam Session: ${sessionLabel}`], [`Filters: ${filtersLine || 'None'}`], []];
  const summary = [
    ...preamble,
    ['#', 'Reg No', 'Student Name', 'Course', 'Sem written', 'Papers passed', 'Papers failed', 'New passed', 'New failed', 'Backlogs cleared', 'Backlogs still failed', 'Absent', 'SGPA (sem)', 'CGPA', '% Conversion', 'Credits earned (total)', 'Standing', 'Lateral', 'Remark'],
    ...rows.map((r, i) => [
      i + 1, r.regNumber, r.studentName, r.course, r.semsWritten.join(', '), r.passed, r.failed,
      r.newPassed, r.newFailed, r.backlogCleared, r.backlogFailed, r.absent,
      r.sgpa, r.cgpa, r.percent, r.creditsEarned, r.status, r.lateral ? 'Yes' : '', r.remark,
    ]),
  ];
  const papers = [
    ...preamble,
    ['Reg No', 'Student Name', 'Course', 'Sem', 'QP Code', 'Subject', 'IA', 'Theory', 'Practical', 'Result', 'Credit', 'Grade', 'Bridge'],
    ...rows.flatMap((r) => r.subjects.map((s) => {
      const m = splitMarks(s.iaTrPr);
      return [r.regNumber, r.studentName, r.course, s.sem, s.code, s.subject, m.ia, m.tr, m.pr, s.result, s.credit, s.grade, s.bridge ? 'Yes' : ''];
    })),
  ];
  const toppers = [
    ...preamble,
    ['Course', 'Sem', 'Rank', 'Reg No', 'Student Name', 'SGPA', 'CGPA'],
    ...tops.flatMap((g) => g.rows.map((r, i) => [g.course, g.sem, i + 1, r.regNumber, r.studentName, r.sgpa, r.cgpa])),
  ];
  await writeSheets(`Results_${fileSafe(sessionLabel)}.xlsx`, [
    { name: 'Session Results', rows: summary },
    { name: 'Papers', rows: papers },
    { name: 'Toppers', rows: toppers },
  ]);
}

/** Current standing, one row per student. */
export async function exportStandings(rows: StudentStanding[], filtersLine: string) {
  await writeSheets(`Results_Standing_${new Date().toISOString().slice(0, 10)}.xlsx`, [{
    name: 'Standing',
    rows: [
      [`Filters: ${filtersLine || 'None'}`], [],
      ['#', 'Reg No', 'Student Name', 'Course', 'Batch', 'Current Sem', 'Credits earned', 'Credits applied', 'CGPA', '% Conversion', 'Standing',
        'Papers written', 'Passed', 'Pending', 'Passed first try', 'Passed on retake', 'Passed (sitting not imported)', 'Total sittings',
        'Backlog papers', 'Latest exam', 'Lateral'],
      ...rows.map((s, i) => [
        i + 1, s.regNumber, s.studentName, s.course, s.batch, s.currentSem, s.credits.earned, s.credits.applied,
        s.cgpa, s.percent, s.status,
        s.tally.overall.papers, s.tally.overall.passed, s.tally.overall.pending, s.tally.overall.firstAttempt,
        s.tally.overall.onRetake, s.tally.overall.elsewhere, s.tally.overall.attempts,
        s.backlogs.filter((b) => !b.bridge).map((b) => b.code).join(', '),
        s.latestSessionLabel, s.lateral ? 'Yes' : '',
      ]),
    ],
  }]);
}

/** Backlog tracker, one row per pending paper. */
export async function exportBacklogs(rows: BacklogRow[], filtersLine: string) {
  await writeSheets(`Results_Backlogs_${new Date().toISOString().slice(0, 10)}.xlsx`, [{
    name: 'Backlogs',
    rows: [
      [`Filters: ${filtersLine || 'None'}`], [],
      ['#', 'Reg No', 'Student Name', 'Course', 'Batch', 'Sem', 'QP Code', 'Subject', 'Attempts (imported)', 'Last tried', 'Last IA', 'Last Theory', 'Last Practical', 'Absent last time', 'Bridge'],
      ...rows.map((b, i) => {
        const m = splitMarks(b.lastMarks);
        return [i + 1, b.regNumber, b.studentName, b.course, b.batch, b.sem, b.code, b.subject, b.attempts, b.lastSession, m.ia, m.tr, m.pr, b.lastAbsent ? 'Yes' : '', b.bridge ? 'Yes' : ''];
      }),
    ],
  }]);
}
