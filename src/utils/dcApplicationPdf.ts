import type { Student, AcademicYear } from '../types';
import { isLateralEntry } from './wpStudent';
import {
  COURSE_NAMES,
  formatToday,
  academicYearRange,
  esc,
  loadFeeDues,
  buildFeeSection,
  withAutoPrint,
  type YearDueRow,
} from './tcApplicationPdf';

/** Department sections that sign the No-Dues table on the application. */
const NO_DUES_SECTIONS = ['Library', 'Laboratory / Workshop', 'Department (HOD)', 'Office (Fees)'];

/** Same rule as buildFeeSection: only rows with a known allotment and a positive balance. */
export function dueRowsOf(rows: YearDueRow[]): YearDueRow[] {
  return rows.filter((r) => !r.unavailable && r.allotted !== null && (r.allotted - r.paid) > 0);
}

export function buildDCApplicationHTML(
  student: Student,
  admittedYear: AcademicYear,
  studiedTillYear: AcademicYear,
  feeDues?: YearDueRow[],
): string {
  const name       = esc(student.studentNameSSLC.trim());
  const fatherName = esc(student.fatherName.trim());
  const regNo      = esc(student.regNumber.trim());
  const courseFull = esc(COURSE_NAMES[student.course] ?? student.course);
  const today      = formatToday();
  const admAY      = esc(admittedYear);
  const tillAY     = esc(studiedTillYear);
  const lateral    = isLateralEntry(student.admType);
  const entryYear  = lateral ? '2nd' : '1st';
  const salutation = student.gender === 'GIRL' ? 'Madam' : 'Sir';
  const relation   = student.gender === 'GIRL' ? 'D/o' : 'S/o';
  const address    = (student.address ?? '').trim();
  const mobile     = (student.studentMobile || student.fatherMobile || '').trim();

  const addressHTML = address
    ? `<div class="from-addr">${esc(address.replace(/\s*\r?\n\s*/g, ', '))}</div>`
    : '<div>Sagar.</div>';

  const feeSectionHTML = feeDues && feeDues.length > 0 ? buildFeeSection(feeDues) : '';

  const noDuesRows = NO_DUES_SECTIONS.map((s, i) => `
      <tr>
        <td class="nd-sl">${i + 1}</td>
        <td class="nd-sec">${s}</td>
        <td></td>
        <td></td>
      </tr>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Diploma Certificate Application &#8211; ${name}</title>
<style>
  @page { size: A4 portrait; margin: 16mm 20mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: 'Times New Roman', Times, serif;
    font-size: 13.5pt;
    color: #000;
    background: #fff;
  }
  @media screen {
    html { background: #94a3b8; min-height: 100%; padding: 24px 0; }
    body { max-width: 210mm; margin: 0 auto; background: #fff; box-shadow: 0 4px 24px rgba(0,0,0,0.22); border-radius: 4px; padding: 16mm 20mm; }
  }
  .page { display: flex; flex-direction: column; }

  .to-date-row { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 8pt; }
  .to-block { line-height: 1.4; }
  .date-cell { text-align: right; white-space: nowrap; }

  .from-block { line-height: 1.35; margin-bottom: 14pt; }
  .from-label { font-weight: bold; text-decoration: underline; margin-bottom: 3pt; }
  .from-addr { max-width: 62%; }

  .salutation { margin-bottom: 10pt; }
  .subject-row { margin-bottom: 14pt; margin-left: 72pt; line-height: 1.5; }
  .subject-label { font-weight: bold; }
  .subject-text { text-decoration: underline; }

  .para { line-height: 1.85; text-align: justify; text-indent: 36pt; margin-bottom: 6pt; }

  .closing { margin-top: 8pt; display: flex; justify-content: space-between; align-items: flex-start; line-height: 1.7; }
  .closing-right { text-align: right; }
  .sig-space { height: 28pt; }
  .sig-name { font-weight: bold; }

  /* ── Fee dues strip ── */
  .fd-wrap { margin-top: 12pt; border-top: 0.75pt solid #000; padding-top: 5pt; display: flex; align-items: baseline; flex-wrap: wrap; gap: 6pt; font-size: 9.5pt; }
  .fd-label { font-size: 9pt; font-weight: bold; text-transform: uppercase; letter-spacing: 0.4pt; white-space: nowrap; }
  .fd-item { white-space: nowrap; font-weight: bold; color: #900; }
  .fd-sep  { color: #aaa; }
  .fd-total { white-space: nowrap; font-weight: bold; color: #900; }
  .fd-nil  { color: #060; font-style: italic; }

  /* ── No-dues sign-off table ── */
  .nd-title { margin-top: 12pt; margin-bottom: 4pt; font-size: 10pt; font-weight: bold; text-transform: uppercase; letter-spacing: 0.5pt; }
  .nd-table { width: 100%; border-collapse: collapse; font-size: 11pt; }
  .nd-table th, .nd-table td { border: 0.75pt solid #000; padding: 0 6pt; height: 24pt; text-align: left; }
  .nd-table th { height: 18pt; font-size: 10pt; background: #f1f1f1; }
  .nd-sl { width: 28pt; text-align: center !important; }
  .nd-sec { width: 150pt; }
  .nd-sig { width: 120pt; }

  @media print {
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
<div class="page">

  <div class="to-date-row">
    <div class="to-block">
      <div><strong>To,</strong></div>
      <div>The Principal,</div>
      <div>Sanjay Memorial Polytechnic,</div>
      <div>Sagar.</div>
    </div>
    <div class="date-cell"><strong>Date:</strong> ${esc(today)}</div>
  </div>

  <div class="from-block">
    <div class="from-label">From,</div>
    <div>${name}</div>
    <div>Reg. No.: ${regNo}</div>
    <div>${relation} ${fatherName}</div>
    <div>Diploma in ${student.course} (${esc(academicYearRange(admittedYear, studiedTillYear))})</div>
    ${addressHTML}
    ${mobile ? `<div>Mob: ${esc(mobile)}</div>` : ''}
  </div>

  <div class="salutation">Respected ${salutation},</div>

  <div class="subject-row">
    <span class="subject-label">Sub: </span>
    <span class="subject-text">Request for issue of Diploma Certificate.</span>
  </div>

  <p class="para">
    I, <strong>${name}</strong>, bearing Register Number <strong>${regNo}</strong>,
    was admitted in the Academic Year <strong>${admAY}</strong> to the ${entryYear} Year
    Diploma in ${courseFull}${lateral ? ' (Lateral Entry)' : ''} at your esteemed institution and
    completed the course in the Academic Year <strong>${tillAY}</strong>.
    I have passed all the subjects of the Diploma programme.
  </p>

  <p class="para">
    I therefore respectfully request you to kindly issue me my original
    <strong>Diploma Certificate</strong> issued by the Board of Technical Examinations, Bengaluru.
  </p>

  <div class="closing">
    <div>Thanking You,</div>
    <div class="closing-right">
      <div>Yours Faithfully,</div>
      <div class="sig-space"></div>
      <div class="sig-name">${name}</div>
      <div>(Signature of the Student)</div>
    </div>
  </div>

  ${feeSectionHTML}

  <div class="nd-title">No Dues Certificate (For Office Use)</div>
  <table class="nd-table">
    <thead>
      <tr>
        <th class="nd-sl">Sl.</th>
        <th class="nd-sec">Section</th>
        <th>Remarks</th>
        <th class="nd-sig">Signature</th>
      </tr>
    </thead>
    <tbody>${noDuesRows}
    </tbody>
  </table>

</div>
</body>
</html>`;
}

export interface DCApplicationPrep {
  html: string;
  dueRows: YearDueRow[];
  totalDue: number;
}

/** Load enrollment history + fee dues and build the print-ready letter. */
export async function prepareDCApplication(student: Student): Promise<DCApplicationPrep> {
  const { getStudentEnrollmentHistory } = await import('../services/studentService');
  const { admittedYear, studiedTillYear, records } = await getStudentEnrollmentHistory(student);
  const feeDues  = await loadFeeDues(records);
  const dueRows  = dueRowsOf(feeDues);
  const totalDue = dueRows.reduce((s, r) => s + (r.allotted! - r.paid), 0);
  const html     = withAutoPrint(buildDCApplicationHTML(student, admittedYear, studiedTillYear, feeDues));
  return { html, dueRows, totalDue };
}
