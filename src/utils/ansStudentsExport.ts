import { loadPdf, loadXlsx } from './lazyLibs';
import type { AnsSemester } from '../types';

/** One student × semester ANS tag, flattened for the Mark ANS list and its exports. */
export interface AnsMarkRow {
  key: string;
  studentId: string;
  studentName: string;
  fatherName: string;
  regNumber: string;
  course: string;
  year: string;
  academicYear: string;
  semester: AnsSemester;
  remark: string;
  markedAt: string; // ISO
  markedByName: string;
}

const COURSE_ORDER = ['CE', 'ME', 'EC', 'CS', 'EE'];
const HEAD: [number, number, number] = [30, 64, 175];
const WHITE: [number, number, number] = [255, 255, 255];
const GRID: [number, number, number] = [210, 215, 220];

const fmt = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const courseIdx = (c: string) => { const i = COURSE_ORDER.indexOf(c); return i === -1 ? 99 : i; };

/** Semester → course → name, the order the HOD / Principal list is read in. */
export function sortAnsRows(rows: AnsMarkRow[]): AnsMarkRow[] {
  return [...rows].sort((a, b) =>
    a.semester - b.semester || courseIdx(a.course) - courseIdx(b.course) || a.studentName.localeCompare(b.studentName));
}

export interface AnsExportFilters {
  academicYear: string;
  semesters: string;
  course: string;
  year: string;
  search: string;
}

function filterLine(f: AnsExportFilters, count: number): string {
  const chips: string[] = [];
  if (f.academicYear) chips.push(f.academicYear);
  if (f.semesters) chips.push(f.semesters);
  if (f.course) chips.push(f.course);
  if (f.year) chips.push(f.year);
  if (f.search) chips.push(`"${f.search}"`);
  chips.push(`${count} student-semester${count !== 1 ? 's' : ''}`);
  return chips.join('  ·  ');
}

function fileBase(f: AnsExportFilters): string {
  const parts = ['ans_students'];
  if (f.academicYear) parts.push(f.academicYear.replace(/[^0-9-]/g, ''));
  if (f.course) parts.push(f.course);
  return parts.join('_');
}

/** Landscape list grouped by semester, with per-semester / per-course counts and signature lines. */
export async function exportAnsStudentsPdf(rows: AnsMarkRow[], filters: AnsExportFilters): Promise<void> {
  const { jsPDF, autoTable } = await loadPdf();
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 12;
  const sorted = sortAnsRows(rows);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text('ANS Students — Not Qualified for Semester Examination', W / 2, 13, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text('Attendance Not Satisfactory', W / 2, 18, { align: 'center' });
  doc.text(filterLine(filters, rows.length), M, 24);
  doc.text(`Generated ${fmt(new Date().toISOString())}`, W - M, 24, { align: 'right' });
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.2);
  doc.line(M, 26.5, W - M, 26.5);

  let y = 30;
  const sems = [...new Set(sorted.map((r) => r.semester))];
  for (const sem of sems) {
    const group = sorted.filter((r) => r.semester === sem);
    const byCourse = COURSE_ORDER
      .map((c) => [c, group.filter((r) => r.course === c).length] as const)
      .filter(([, n]) => n > 0)
      .map(([c, n]) => `${c} ${n}`)
      .join('  ·  ');
    if (y > H - 40) { doc.addPage(); y = 16; }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(124, 45, 18);
    doc.text(`Semester ${sem}  —  ${group.length} student${group.length !== 1 ? 's' : ''}`, M, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(byCourse, W - M, y, { align: 'right' });

    autoTable(doc, {
      startY: y + 2,
      margin: { left: M, right: M },
      head: [['Sl', 'Student Name', 'Father Name', 'Reg No', 'Course', 'Year', 'Academic Yr', 'Remark', 'Marked On']],
      body: group.map((r, i) => [
        i + 1, r.studentName, r.fatherName || '—', r.regNumber || '—', r.course, r.year, r.academicYear,
        r.remark || '—', fmt(r.markedAt),
      ]),
      styles: { overflow: 'ellipsize' },
      headStyles: { fillColor: HEAD, textColor: WHITE, fontStyle: 'bold', fontSize: 9, cellPadding: 2.6 },
      bodyStyles: { fontSize: 9, cellPadding: 2.6, lineColor: GRID, lineWidth: 0.18, textColor: [20, 20, 20] },
      alternateRowStyles: { fillColor: [241, 245, 249] },
      columnStyles: {
        0: { cellWidth: 11, halign: 'center' },
        1: { cellWidth: 58 },
        2: { cellWidth: 50 },
        3: { cellWidth: 30 },
        4: { cellWidth: 16, halign: 'center' },
        5: { cellWidth: 24 },
        6: { cellWidth: 22 },
        7: { cellWidth: 37 },
        8: { cellWidth: 25 },
      },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  }

  // Signature lines
  if (y > H - 28) { doc.addPage(); y = 20; }
  y += 12;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(30, 30, 30);
  doc.text('HOD', M + 20, y, { align: 'center' });
  doc.text('Principal', W - M - 25, y, { align: 'center' });

  const pages = (doc as unknown as { internal: { getNumberOfPages(): number } }).internal.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(160, 160, 160);
    doc.text('ANS Students List', M, H - 5);
    doc.text(`Page ${p} of ${pages}`, W - M, H - 5, { align: 'right' });
  }

  doc.save(`${fileBase(filters)}.pdf`);
}

export async function exportAnsStudentsExcel(rows: AnsMarkRow[], filters: AnsExportFilters): Promise<void> {
  const XLSX = await loadXlsx();
  const headers = ['Sl', 'Semester', 'Student Name', 'Father Name', 'Reg No', 'Course', 'Year', 'Academic Year', 'Remark', 'Marked On', 'Marked By'];
  const body = sortAnsRows(rows).map((r, i) => [
    i + 1, `Sem ${r.semester}`, r.studentName, r.fatherName, r.regNumber, r.course, r.year, r.academicYear,
    r.remark, fmt(r.markedAt), r.markedByName,
  ]);
  const ws = XLSX.utils.aoa_to_sheet([[`Filters: ${filterLine(filters, rows.length)}`], [], headers, ...body]);
  ws['!cols'] = [6, 10, 32, 28, 16, 8, 11, 13, 26, 13, 26].map((wch) => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'ANS Students');
  XLSX.writeFile(wb, `${fileBase(filters)}.xlsx`);
}
