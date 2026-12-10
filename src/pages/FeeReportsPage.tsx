import { useState, useMemo, useEffect, useCallback, Fragment, type ReactNode } from 'react';
import { useSettings } from '../hooks/useSettings';
import { useStudents } from '../hooks/useStudents';
import { useFeeRecords } from '../hooks/useFeeRecords';
import { useFeeOverrides } from '../hooks/useFeeOverrides';
import { useRefundRecords } from '../hooks/useRefundRecords';
import { getFeeStructuresByAcademicYear, peekFeeStructures } from '../services/feeStructureService';
import { FeeStructureView } from './FeeStructureView';
import { fs, THEAD, THEAD_DARK, TFOOT, BTN_GRAY, BTN_PRIMARY, ReportCard, TEAL_INK, HAIRLINE, Chip, ExportBar, ClearButton, StatChipRow, SegmentedToggle, SearchBox, FilterPanel } from '../components/feeReports/feeReportUi';
import { FilterDropdown } from '../components/common/FilterDropdown';
import { MultiSelectFilterDropdown } from '../components/common/MultiSelectFilterDropdown';
import { PageSpinner } from '../components/common/PageSpinner';
import type { jsPDF as JsPDFDoc } from 'jspdf';
import { loadXlsx, loadPdf } from '../utils/lazyLibs';
import { buildDatewiseHeadwise } from '../utils/feeReportData';
import { buildStudentFeeRows } from '../utils/studentFeeRows';
import type { StudentFeeRow, DatewiseHeadwiseEntry } from '../utils/feeReportData';
import { isConfirmedActive } from '../utils/studentStatus';
import { isWPStudent } from '../utils/wpStudent';
import {
  STUDENT_GROUPS, STUDENT_GROUP_LABEL, aidedSubtotals, buildPriorDues, computeFeeStats, courseYearBreakdown, emptyFeeStats,
  missingStructureKeys, pctLabel, statsByGroup, studentGroup,
  discontinuedByCourseYear, discontinuedTotals,
  type BreakdownLine, type DiscontinuedEntry, type DiscontinuedTotals, type FeeStats, type PriorDueGroup, type PriorDuesSummary, type StudentGroup,
} from '../utils/feeStatistics';
import type { Course, Year, AdmType, AdmCat, AcademicYear, FeeStructure, FeeRecord, Student, SMPFeeHead, RemittancePayee, RemittanceMode, RemittanceScope, GovHeadAmounts, GovHeadRefs, FeeRemittance, BudgetHeadEntry, BudgetHeadKey, BudgetExpenseItem, WPStudentCounts, WPCourseYearCounts, StudentFeeOverride, FeeAdditionalHead } from '../types';
import { SMP_FEE_HEADS } from '../types';
import { addFeeRemittance, updateFeeRemittance, deleteFeeRemittance, remittanceYear } from '../services/feeRemittanceService';
import { previousAcademicYear } from '../utils/summaryReport';
import { formatDmy } from '../utils/formatDates';
import { useFeeRemittances } from '../hooks/useFeeRemittances';
import { denominationAbstractId, getDenominationAbstract, saveDenominationAbstract } from '../services/denominationAbstractService';
import { getSMPBudget, saveSMPBudget } from '../services/smpBudgetService';
import { getWPFeeDistribution, saveWPFeeDistribution } from '../services/wpFeeDistributionService';
import { useAuth } from '../contexts/AuthContext';
import { generateAdditionalFeeReceiptsBulk } from '../utils/additionalFeeBulkReceipts';
import type { AdditionalReceiptSource } from '../utils/additionalFeeBulkReceipts';
import { collectAdditionalFeesBulk, BulkCollectError } from '../services/feeRecordService';
import { createStudentNotification } from '../services/studentNotificationService';
import { formatDate } from '../utils/feeReceipts';

type TabId = 'statistics' | 'fee-list' | 'dues' | 'course-year' | 'consolidated' | 'blue-register' | 'daily-collections' | 'day-summary' | 'datewise-headwise' | 'additional-fee-receipts' | 'bank-remittance' | 'fee-distribution' | 'wp-fee-distribution' | 'budget' | 'fee-reg-1' | 'fee-structure';
// Fee-status filter values; an empty selection means "All".
type FeeStatus = 'PAID' | 'NOT_PAID' | 'FEE_DUES' | 'NO_FEE_DUES';
const FEE_STATUS_LABEL: Record<FeeStatus, string> = {
  PAID: 'Paid', NOT_PAID: 'Not Paid', FEE_DUES: 'Fee Dues', NO_FEE_DUES: 'No Fee Dues',
};
function matchesFeeStatus(r: StudentFeeRow, st: FeeStatus): boolean {
  switch (st) {
    case 'PAID':        return r.paid > 0;
    case 'NOT_PAID':    return r.paid === 0;
    case 'FEE_DUES':    return r.balance !== null && r.balance > 0;
    case 'NO_FEE_DUES': return r.balance !== null && r.balance <= 0;
  }
}

// Export libraries (~850 KB) are fetched on the first export click, not with the
// page — the report hub renders without waiting on them.
let XLSX: typeof import('xlsx');
let jsPDF: typeof import('jspdf').jsPDF;
let autoTable: typeof import('jspdf-autotable').autoTable;
async function needXlsx(): Promise<void> { XLSX ??= await loadXlsx(); }
async function needPdf(): Promise<void> { if (!jsPDF) ({ jsPDF, autoTable } = await loadPdf()); }
const reportPdf   = () => import('../utils/feeReportPdf');
const reportExcel = () => import('../utils/feeReportExcel');

const COURSES: Course[]         = ['CE', 'ME', 'EC', 'CS', 'EE'];
const AIDED_COURSES: Course[]   = ['CE', 'ME', 'EC', 'CS'];
const UNAIDED_COURSES: Course[] = ['EE'];
const YEARS:   Year[]   = ['1ST YEAR', '2ND YEAR', '3RD YEAR'];
const YEAR_ORDER: Record<string, number> = { '1ST YEAR': 1, '2ND YEAR': 2, '3RD YEAR': 3 };
const ADM_TYPES: AdmType[] = ['REGULAR', 'REPEATER', 'LATERAL', 'EXTERNAL'];
const ADM_CATS:  AdmCat[]  = ['GM', 'SNQ', 'OTHERS'];

// Per-course left-border accent, matching Fee Register's row styling.
const COURSE_COLORS: Record<Course, string> = {
  CE: 'border-l-blue-400',
  ME: 'border-l-orange-400',
  EC: 'border-l-green-500',
  CS: 'border-l-purple-400',
  EE: 'border-l-rose-400',
};

// ── Design tokens ───────────────────────────────────────────────────────────
// Teal student-portal look; shared helpers live in components/feeReports/feeReportUi.tsx.
const ACCENT      = THEAD;
const ACCENT_DARK = THEAD_DARK;

const GOV_HEADS: { key: keyof GovHeadAmounts; label: string }[] = [
  { key: 'tuition',  label: 'Tuition'  },
  { key: 'dvp',      label: 'DVP'      },
  { key: 'adm',      label: 'Adm'      },
  { key: 'lab',      label: 'Lab'      },
  { key: 'rr',       label: 'R R'      },
  { key: 'magazine', label: 'Magazine' },
  { key: 'idCard',   label: 'ID Card'  },
  { key: 'fine',     label: 'Fine'     },
];

const EMPTY_GOV_HEADS: GovHeadAmounts = { tuition: 0, dvp: 0, adm: 0, lab: 0, rr: 0, magazine: 0, idCard: 0, fine: 0 };
const EMPTY_GOV_HEAD_REFS: GovHeadRefs = { tuition: '', dvp: '', adm: '', lab: '', rr: '', magazine: '', idCard: '', fine: '' };

function ordinal(n: number) {
  return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`;
}

// ── Report hub metadata (single source of truth for the dashboard cards) ─────
type ReportGroup = 'Overview' | 'Student Reports' | 'Collections' | 'Remittance & Structure';

interface TabMeta { id: TabId; label: string; group: ReportGroup; icon: ReactNode }

const ICON_PROPS = { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const TAB_ICONS: Record<TabId, ReactNode> = {
  statistics: (
    <svg {...ICON_PROPS}><path d="M3 3v18h18" /><rect x="7" y="12" width="3" height="6" /><rect x="12" y="8" width="3" height="10" /><rect x="17" y="5" width="3" height="13" /></svg>
  ),
  'fee-list': (
    <svg {...ICON_PROPS}><line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" /></svg>
  ),
  dues: (
    <svg {...ICON_PROPS}><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>
  ),
  'course-year': (
    <svg {...ICON_PROPS}><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /></svg>
  ),
  consolidated: (
    <svg {...ICON_PROPS}><path d="M12 2 2 7l10 5 10-5-10-5z" /><path d="M2 17l10 5 10-5" /><path d="M2 12l10 5 10-5" /></svg>
  ),
  'daily-collections': (
    <svg {...ICON_PROPS}><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></svg>
  ),
  'day-summary': (
    <svg {...ICON_PROPS}><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /><path d="M9 16l2 2 4-4" /></svg>
  ),
  'datewise-headwise': (
    <svg {...ICON_PROPS}><rect x="3" y="3" width="18" height="18" rx="2" /><line x1="3" y1="9" x2="21" y2="9" /><line x1="3" y1="15" x2="21" y2="15" /><line x1="9" y1="3" x2="9" y2="21" /></svg>
  ),
  'additional-fee-receipts': (
    <svg {...ICON_PROPS}><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="8" y1="13" x2="16" y2="13" /><line x1="8" y1="17" x2="13" y2="17" /></svg>
  ),
  'bank-remittance': (
    <svg {...ICON_PROPS}><path d="M3 21h18" /><path d="M4 21V9l8-5 8 5v12" /><path d="M9 21V13h6v8" /></svg>
  ),
  'fee-distribution': (
    <svg {...ICON_PROPS}><path d="M21.21 15.89A10 10 0 118 2.83" /><path d="M22 12A10 10 0 0012 2v10z" /></svg>
  ),
  'wp-fee-distribution': (
    <svg {...ICON_PROPS}><rect x="2" y="7" width="20" height="14" rx="2" /><path d="M16 21V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v16" /></svg>
  ),
  'fee-reg-1': (
    <svg {...ICON_PROPS}><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="9" y1="13" x2="15" y2="13" /><line x1="9" y1="17" x2="15" y2="17" /></svg>
  ),
  'blue-register': (
    <svg {...ICON_PROPS}><path d="M4 19.5A2.5 2.5 0 016.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z" /><line x1="9" y1="7" x2="15" y2="7" /><line x1="9" y1="11" x2="15" y2="11" /></svg>
  ),
  'fee-structure': (
    <svg {...ICON_PROPS}><line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" /><line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" /><line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" /><line x1="1" y1="14" x2="7" y2="14" /><line x1="9" y1="8" x2="15" y2="8" /><line x1="17" y1="16" x2="23" y2="16" /></svg>
  ),
  budget: (
    <svg {...ICON_PROPS}><rect x="2" y="6" width="20" height="14" rx="2" /><path d="M2 10h20" /><path d="M6 15h4" /></svg>
  ),
};

const TAB_META: TabMeta[] = [
  { id: 'statistics',         label: 'Statistics',          group: 'Overview',                icon: TAB_ICONS.statistics },
  { id: 'fee-list',           label: 'Fee List',             group: 'Student Reports',         icon: TAB_ICONS['fee-list'] },
  { id: 'dues',               label: 'Dues Report',          group: 'Student Reports',         icon: TAB_ICONS.dues },
  { id: 'course-year',        label: 'Course & Year Wise',   group: 'Student Reports',         icon: TAB_ICONS['course-year'] },
  { id: 'consolidated',       label: 'Consolidated',         group: 'Student Reports',         icon: TAB_ICONS.consolidated },
  { id: 'blue-register',      label: 'Blue Register',        group: 'Student Reports',         icon: TAB_ICONS['blue-register'] },
  { id: 'daily-collections',  label: 'Daily Collections',    group: 'Collections',             icon: TAB_ICONS['daily-collections'] },
  { id: 'day-summary',        label: 'Day Summary',          group: 'Collections',             icon: TAB_ICONS['day-summary'] },
  { id: 'datewise-headwise',  label: 'Datewise Headwise',    group: 'Collections',             icon: TAB_ICONS['datewise-headwise'] },
  { id: 'additional-fee-receipts', label: 'Additional Fee Receipts', group: 'Collections',      icon: TAB_ICONS['additional-fee-receipts'] },
  { id: 'bank-remittance',    label: 'Bank Remittance',      group: 'Remittance & Structure',  icon: TAB_ICONS['bank-remittance'] },
  { id: 'fee-distribution',   label: 'Fee Distribution',     group: 'Remittance & Structure',  icon: TAB_ICONS['fee-distribution'] },
  { id: 'wp-fee-distribution', label: 'WP Fee Distribution', group: 'Remittance & Structure',  icon: TAB_ICONS['wp-fee-distribution'] },
  { id: 'budget',             label: 'Budget',                group: 'Remittance & Structure',  icon: TAB_ICONS.budget },
  { id: 'fee-reg-1',          label: 'Fee Reg_1',            group: 'Remittance & Structure',  icon: TAB_ICONS['fee-reg-1'] },
  { id: 'fee-structure',      label: 'Fee Structure',        group: 'Remittance & Structure',  icon: TAB_ICONS['fee-structure'] },
];

const REPORT_GROUPS: ReportGroup[] = ['Overview', 'Student Reports', 'Collections', 'Remittance & Structure'];

// ── Report hub — dashboard landing screen with grouped cards ─────────────────
// Overall display order (0..11) per tab, used to stagger each card's entrance —
// same technique as Students.tsx's row-by-row `content-enter` delay.
const TAB_ORDER_INDEX: Partial<Record<TabId, number>> = Object.fromEntries(
  TAB_META.map((t, i) => [t.id, i]),
);

interface HubStat { label: string; value: string }
// Row-header x column-header matrix with a totals row — same table idiom as Dashboard's
// "Admission Type-wise" modal (Year rows x Regular/Lateral/SNQ/Repeater/Total columns).
interface HubMatrix { columns: string[]; rowLabels: string[]; data: string[][]; totalRow: string[] }
// One shared header row (stat labels) above one data row (values) — same column-headed
// table idiom, used for cards whose stats don't decompose into a row x column matrix.
interface HubCardContent { headline: string; rows?: HubStat[]; matrix?: HubMatrix }

function ReportHub({ onSelect, content }: { onSelect: (id: TabId) => void; content: Partial<Record<TabId, HubCardContent>> }) {
  return (
    <div className="flex flex-col gap-5" style={{ animation: 'content-enter 0.22s ease-out' }}>
      {REPORT_GROUPS.map((group) => (
        <div key={group}>
          <div className="flex items-center gap-2.5 mb-1.5">
            <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#0F8B8D]" />
            <h2 className="text-[10px] font-medium uppercase tracking-[1px] text-[#8A93A3]">{group}</h2>
            <span className="flex-1 h-px" style={{ background: HAIRLINE }} />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {TAB_META.filter((t) => t.group === group).map((tab) => { const c = content[tab.id]; return (
              <button
                key={tab.id}
                onClick={() => onSelect(tab.id)}
                className="group flex flex-col rounded-2xl border border-[#CDE7E7] bg-white px-3.5 py-3 text-left cursor-pointer hover:border-[#0F8B8D]/50 hover:shadow-[0_4px_16px_rgba(11,101,103,0.08)] hover:-translate-y-px transition-all"
                style={{ animation: `content-enter 0.25s ease-out ${Math.min((TAB_ORDER_INDEX[tab.id] ?? 0) * 0.03, 0.3)}s both` }}
              >
                <span className="flex items-center gap-2">
                  <span className="flex items-center justify-center w-7 h-7 shrink-0 rounded-full bg-[#0F8B8D]/10 text-[#0B6567]">
                    {tab.icon}
                  </span>
                  <span className="flex-1 min-w-0 text-[12.5px] font-medium text-[#262B35] truncate">{tab.label}</span>
                  <svg className="shrink-0 text-gray-300 group-hover:text-[#0B6567] transition-colors" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
                </span>

                {c && (
                  <>
                    <span className="text-[15px] font-semibold text-[#0B6567] mt-2 truncate tabular-nums">{c.headline}</span>
                    {c.matrix ? (
                      <table className="mt-1.5 w-full border-collapse table-fixed">
                        <thead>
                          <tr className="border-b border-[#E3F1F1]">
                            <th className="pb-1 w-[20%]" />
                            {c.matrix.columns.map((col) => (
                              <th key={col} className="pb-1 pl-1 w-[20%] text-[9px] font-medium uppercase tracking-wide text-[#8A93A3] text-right truncate">{col}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {c.matrix.rowLabels.map((label, r) => (
                            <tr key={label}>
                              <td className="py-0.5 pr-1 text-[10px] font-medium text-[#5B6371] truncate">{label}</td>
                              {c.matrix!.data[r].map((v, ci) => (
                                <td key={ci} className="py-0.5 pl-1 text-[10px] font-semibold text-[#262B35] tabular-nums text-right truncate">{v}</td>
                              ))}
                            </tr>
                          ))}
                          <tr className="border-t border-[#0F8B8D]/30">
                            <td className="pt-1 pr-1 text-[9px] font-medium uppercase text-[#0B6567] truncate">Total</td>
                            {c.matrix.totalRow.map((v, ci) => (
                              <td key={ci} className="pt-1 pl-1 text-[10px] font-semibold text-[#0B6567] tabular-nums text-right truncate">{v}</td>
                            ))}
                          </tr>
                        </tbody>
                      </table>
                    ) : c.rows && (
                      <table className="mt-1.5 w-full border-collapse table-fixed">
                        <thead>
                          <tr className="border-b border-[#E3F1F1]">
                            {c.rows.map((stat, i) => {
                              const isTotal = i === c.rows!.length - 1 && (stat.label === 'Total' || stat.label === 'Balance');
                              return (
                                <th key={i} className={`pb-1 text-[9.5px] font-medium uppercase tracking-wide text-left truncate ${isTotal ? 'pl-1.5 border-l border-[#CDE7E7] text-[#0B6567]/70' : 'text-[#8A93A3]'}`}>
                                  {stat.label}
                                </th>
                              );
                            })}
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            {c.rows.map((stat, i) => {
                              const isTotal = i === c.rows!.length - 1 && (stat.label === 'Total' || stat.label === 'Balance');
                              return (
                                <td key={i} className={`pt-1 text-[11.5px] font-semibold tabular-nums truncate ${isTotal ? 'pl-1.5 border-l border-[#CDE7E7] text-[#0B6567]' : 'text-[#262B35]'}`}>
                                  {stat.value}
                                </td>
                              );
                            })}
                          </tr>
                        </tbody>
                      </table>
                    )}
                  </>
                )}
              </button>
            );})}
          </div>
        </div>
      ))}
    </div>
  );
}

function fmt(n: number): string {
  return `\u20B9${n.toLocaleString('en-IN')}`;
}

// Lakh-shorthand currency, for narrow matrix-table cells where the full comma-grouped
// figure (e.g. \u20B936,40,069) would overflow/truncate. Amounts under 1L are short enough
// to show in full already.
function fmtCompact(n: number): string {
  if (Math.abs(n) >= 100000) {
    return `\u20B9${(n / 100000).toFixed(1).replace(/\.0$/, '')}L`;
  }
  return fmt(n);
}

// Force-download a cross-origin file (Storage download URLs don't honor the `download` attribute cross-origin).
async function downloadFile(url: string, filename: string): Promise<void> {
  try {
    const res = await fetch(url);
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objUrl);
  } catch {
    window.open(url, '_blank');
  }
}

// Pure-ASCII Indian number formatter for jsPDF cells (avoids WinAnsi garbling from toLocaleString).
function numPdf(n: number): string {
  const sign = n < 0 ? '-' : '';
  const s = Math.abs(Math.round(n)).toString();
  if (s.length <= 3) return sign + s;
  const last3 = s.slice(-3);
  const rest  = s.slice(0, -3);
  const grouped = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return sign + grouped + ',' + last3;
}

// ── Shared: grouped 2-row header for fee detail tables ─────────────────────────
function FeeTableHead({ headerColor }: { headerColor: string }) {
  return (
    <thead className={`sticky top-0 z-10 ${headerColor} text-[11px]`}>
      <tr>
        <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Sl</th>
        <th className="px-2 py-1.5 font-semibold" rowSpan={2}>Name</th>
        <th className="px-2 py-1.5 font-semibold" rowSpan={2}>Reg No</th>
        <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Course</th>
        <th className="px-2 py-1.5 font-semibold" rowSpan={2}>Year</th>
        <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={4}>Allotted</th>
        <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={4}>Paid</th>
        <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={4}>Balance</th>
      </tr>
      <tr>
        {(['SMP', 'SVK Base', 'Additional', 'Total', 'SMP', 'SVK Base', 'Additional', 'Total', 'SMP', 'SVK Base', 'Additional', 'Total'] as const).map((h, i) => (
          <th key={i} className={`px-2 py-1 text-right font-semibold ${i % 4 === 0 ? 'border-l border-[#CDE7E7]' : ''} ${i % 4 === 3 ? ACCENT_DARK : ''}`}>{h}</th>
        ))}
      </tr>
    </thead>
  );
}

// ── Shared: fee detail row cells ───────────────────────────────────────────────
function FeeDetailRow({ r, i, stripe }: { r: StudentFeeRow; i: number; stripe: boolean }) {
  return (
    <tr className={`border-l-2 ${COURSE_COLORS[r.student.course]} hover:bg-[#0F8B8D]/10 transition-colors ${stripe ? 'bg-gray-50' : 'bg-white'}`}>
      <td className="px-2 py-1.5 text-center text-gray-400 text-[11px]">{i + 1}</td>
      <td className="px-2 py-1.5 font-medium text-[11px] max-w-[140px] truncate">{r.student.studentNameSSLC}</td>
      <td className="px-2 py-1.5 text-gray-500 text-[11px]">{r.student.regNumber || '—'}</td>
      <td className="px-2 py-1.5 text-center font-semibold text-[11px]">{r.student.course}</td>
      <td className="px-2 py-1.5 text-[11px]">{r.student.year}</td>
      {/* Allotted */}
      <td className="px-2 py-1.5 text-right text-[11px] border-l border-[#E3F1F1]">{r.smpAllotted !== null ? fmt(r.smpAllotted) : '—'}</td>
      <td className="px-2 py-1.5 text-right text-[11px]">{r.svkBaseAllotted !== null ? fmt(r.svkBaseAllotted) : '—'}</td>
      <td className="px-2 py-1.5 text-right text-[11px]">{r.additionalAllotted !== null ? fmt(r.additionalAllotted) : '—'}</td>
      <td className="px-2 py-1.5 text-right text-[11px] font-semibold">{r.allotted !== null ? fmt(r.allotted) : '—'}</td>
      {/* Paid */}
      <td className="px-2 py-1.5 text-right text-[11px] text-green-700 border-l border-[#E3F1F1]">{r.smpPaid > 0 ? fmt(r.smpPaid) : '—'}</td>
      <td className="px-2 py-1.5 text-right text-[11px] text-green-700">{r.svkBasePaid > 0 ? fmt(r.svkBasePaid) : '—'}</td>
      <td className="px-2 py-1.5 text-right text-[11px] text-green-700">{r.additionalPaid > 0 ? fmt(r.additionalPaid) : '—'}</td>
      <td className="px-2 py-1.5 text-right text-[11px] text-green-700 font-semibold">{r.paid > 0 ? fmt(r.paid) : '—'}</td>
      {/* Balance */}
      <td className={`px-2 py-1.5 text-right text-[11px] border-l border-[#E3F1F1] ${r.smpBalance !== null && r.smpBalance > 0 ? 'text-red-600' : 'text-gray-400'}`}>{r.smpBalance !== null ? fmt(r.smpBalance) : '—'}</td>
      <td className={`px-2 py-1.5 text-right text-[11px] ${r.svkBaseBalance !== null && r.svkBaseBalance > 0 ? 'text-red-600' : 'text-gray-400'}`}>{r.svkBaseBalance !== null ? fmt(r.svkBaseBalance) : '—'}</td>
      <td className={`px-2 py-1.5 text-right text-[11px] ${r.additionalBalance !== null && r.additionalBalance > 0 ? 'text-red-600' : 'text-gray-400'}`}>{r.additionalBalance !== null ? fmt(r.additionalBalance) : '—'}</td>
      <td className={`px-2 py-1.5 text-right text-[11px] font-semibold ${r.balance !== null && r.balance > 0 ? 'text-red-600' : 'text-gray-400'}`}>{r.balance !== null ? fmt(r.balance) : '—'}</td>
    </tr>
  );
}

// ── Shared: local text-search over student fee rows (name / reg no) ──────────
function searchStudentRows(rows: StudentFeeRow[], query: string): StudentFeeRow[] {
  if (!query) return rows;
  const q = query.trim().toUpperCase();
  return rows.filter((r) => {
    const s = r.student;
    return s.studentNameSSLC.toUpperCase().includes(q) || (s.regNumber ?? '').toUpperCase().includes(q);
  });
}

// ── Shared: course/year summary table ─────────────────────────────────────────
// Balance columns are the sum of each student's own dues (clamped at 0), so they match
// the Dues report — one student's excess payment never offsets another student's due.
function GroupTable({ lines, subtotals = [], total }: {
  lines: BreakdownLine[];
  subtotals?: { label: string; stats: FeeStats }[];
  total: FeeStats;
}) {
  const amountCells = (t: FeeStats, edge: string) => (
    <>
      <td className={`px-2 py-1.5 text-right border-l ${edge}`}>{fmt(t.smpAllt)}</td>
      <td className="px-2 py-1.5 text-right">{fmt(t.svkBaseAllt)}</td>
      <td className="px-2 py-1.5 text-right">{fmt(t.addAllt)}</td>
      <td className="px-2 py-1.5 text-right font-semibold">{fmt(t.allotted)}</td>
      <td className={`px-2 py-1.5 text-right text-green-700 border-l ${edge}`}>{fmt(t.smpColl)}</td>
      <td className="px-2 py-1.5 text-right text-green-700">{fmt(t.svkBaseColl)}</td>
      <td className="px-2 py-1.5 text-right text-green-700">{fmt(t.addColl)}</td>
      <td className="px-2 py-1.5 text-right text-green-700 font-semibold">{fmt(t.collected)}</td>
      <td className={`px-2 py-1.5 text-right text-red-600 border-l ${edge}`}>{fmt(t.smpBal)}</td>
      <td className="px-2 py-1.5 text-right text-red-600">{fmt(t.svkBaseBal)}</td>
      <td className="px-2 py-1.5 text-right text-red-600">{fmt(t.addBal)}</td>
      <td className="px-2 py-1.5 text-right text-red-600 font-semibold">{fmt(t.balance)}</td>
      <td className={`px-2 py-1.5 text-right border-l ${edge}`}>{pctLabel(t)}</td>
    </>
  );
  return (
    <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee">
      <table className="w-full text-[11px]">
        <thead className={`${ACCENT}`}>
          <tr>
            <th className="px-2 py-1.5 text-center font-semibold" colSpan={2}>Course / Year</th>
            <th className="px-2 py-1.5 text-center font-semibold">Students</th>
            <th className="px-2 py-1.5 text-center font-semibold" title="Students who paid any amount">Paid</th>
            <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={4}>Allotted</th>
            <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={4}>Collected</th>
            <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={4}>Balance (dues)</th>
            <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" rowSpan={2} title="Share of the allotted fee already settled">Coll. %</th>
          </tr>
          <tr>
            <th className="px-2 py-1 font-semibold" colSpan={2}></th>
            <th className="px-2 py-1 font-semibold"></th>
            <th className="px-2 py-1 font-semibold"></th>
            {(['SMP', 'SVK Base', 'Additional', 'Total', 'SMP', 'SVK Base', 'Additional', 'Total', 'SMP', 'SVK Base', 'Additional', 'Total'] as const).map((h, i) => (
              <th key={i} className={`px-2 py-1 text-right font-semibold ${i % 4 === 0 ? 'border-l border-[#CDE7E7]' : ''} ${i % 4 === 3 ? ACCENT_DARK : ''}`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((b, i) => (
            <tr key={`${b.course}-${b.year}`} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
              <td className="px-2 py-1.5 font-semibold">{b.course}</td>
              <td className="px-2 py-1.5">{b.year}</td>
              <td className="px-2 py-1.5 text-center">{b.stats.students}</td>
              <td className="px-2 py-1.5 text-center text-green-700">{b.stats.students - b.stats.notPaid}</td>
              {amountCells(b.stats, 'border-[#E3F1F1]')}
            </tr>
          ))}
          {subtotals.map((s) => (
            <tr key={s.label} className="bg-[#F2FAFA] font-medium text-[#0B6567] border-t border-[#CDE7E7]">
              <td className="px-2 py-1.5" colSpan={2}>{s.label}</td>
              <td className="px-2 py-1.5 text-center">{s.stats.students}</td>
              <td className="px-2 py-1.5 text-center text-green-700">{s.stats.students - s.stats.notPaid}</td>
              {amountCells(s.stats, 'border-[#CDE7E7]')}
            </tr>
          ))}
        </tbody>
        <tfoot className="bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[#0B6567] text-[11px]">
          <tr>
            <td className="px-2 py-2" colSpan={2}>Total</td>
            <td className="px-2 py-2 text-center">{total.students}</td>
            <td className="px-2 py-2 text-center text-green-700">{total.students - total.notPaid}</td>
            {amountCells(total, 'border-[#CDE7E7]')}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

// ── Tab: Statistics ──────────────────────────────────────────────────────────────
// Segments: the three student groups of the current year, previous-year dues collected
// this financial year (the Fee Register's "Due Fee" rows from earlier years), and all.
type StatsSegment = StudentGroup | 'PRIOR' | 'DISCONTINUED' | 'ALL';
const SEGMENT_SHORT: Record<StudentGroup, string> = { REGULAR: 'Regular', WP: 'WP', TRANSFERRED: 'Transferred' };

function segmentHint(segment: StatsSegment, academicYear: string): string {
  const start = Number(academicYear.slice(0, 4));
  switch (segment) {
    case 'REGULAR':     return 'Confirmed day-college students on roll — excludes WP and transferred-out students.';
    case 'WP':          return 'Working Professional students (Adm Type EXTERNAL). WP fee is mainly tracked in WP Fee Distribution; figures here come from fee receipts only.';
    case 'TRANSFERRED': return 'Confirmed students who later transferred out to another polytechnic.';
    case 'PRIOR':       return `Dues of earlier academic years collected from 01-04-${start} to 31-03-${start + 1} — the "Due Fee" rows from earlier years in the Fee Register.`;
    case 'DISCONTINUED': return `Students of ${academicYear} who were confirmed and later left (marked Discontinued, or cancelled after paying fees). Seats cancelled before joining are not included. They owe nothing further — Uncollected is for information only and never counted as dues.`;
    case 'ALL':         return `Every confirmed student of ${academicYear}: Regular + WP + Transferred (Discontinued students are not included).`;
  }
}

function StatisticsTab({ rows, academicYear, fp, priorRecords, priorLoading, discontinued }: {
  rows: StudentFeeRow[];
  academicYear: string;
  fp: CommonFilterProps;
  priorRecords: FeeRecord[];
  priorLoading: boolean;
  discontinued: DiscontinuedEntry[];
}) {
  const [segment, setSegment] = useState<StatsSegment>('REGULAR');
  const byGroup = useMemo(() => statsByGroup(rows), [rows]);
  const prior   = useMemo(() => buildPriorDues(priorRecords, academicYear), [priorRecords, academicYear]);
  const segRows = useMemo(
    () => (segment === 'ALL' || segment === 'PRIOR' || segment === 'DISCONTINUED' ? rows : rows.filter((r) => studentGroup(r.student) === segment)),
    [rows, segment],
  );
  const segLabel = segment === 'ALL' ? 'All students' : segment === 'PRIOR' ? 'Previous-year dues collected'
    : segment === 'DISCONTINUED' ? 'Discontinued students' : `${STUDENT_GROUP_LABEL[segment]} students`;
  const groups = segment === 'ALL' ? STUDENT_GROUPS.map((g) => ({ label: STUDENT_GROUP_LABEL[g], stats: byGroup[g] })) : undefined;

  const options = [
    ...STUDENT_GROUPS.map((g) => ({ value: g, label: `${SEGMENT_SHORT[g]} (${byGroup[g].students})` })),
    { value: 'PRIOR', label: `Previous Year (${priorLoading && !prior.receipts.length ? '…' : prior.totals.students})` },
    { value: 'DISCONTINUED', label: `Discontinued (${discontinued.length})` },
    { value: 'ALL', label: `Show All (${rows.length})` },
  ];

  const onPdf = () => void reportPdf().then((m) => (segment === 'PRIOR'
    ? m.exportPriorDuesPdf(prior, academicYear)
    : segment === 'DISCONTINUED' ? m.exportDiscontinuedPdf(discontinued, academicYear)
    : m.exportStatsPdf({ rows: segRows, academicYear, segmentLabel: segLabel, groups })));
  const onExcel = () => void reportExcel().then((m) => (segment === 'PRIOR'
    ? m.exportPriorDuesExcel(prior, academicYear)
    : segment === 'DISCONTINUED' ? m.exportDiscontinuedExcel(discontinued, academicYear)
    : m.exportStatsExcel({ rows: segRows, academicYear, segmentLabel: segLabel, groups })));

  return (
    <div className="space-y-2">
      <CommonFilters collapsible={false} fp={fp} extra={<ExportBar onPdf={onPdf} onExcel={onExcel} />} />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="max-w-full overflow-x-auto no-scrollbar">
          <SegmentedToggle options={options} value={segment} onChange={(v) => setSegment(v as StatsSegment)} />
        </div>
        <p className="text-[11.5px] text-[#5B6371] min-w-0">{segmentHint(segment, academicYear)}</p>
      </div>

      {segment === 'PRIOR'
        ? <PriorDuesView summary={prior} loading={priorLoading} statusFilterActive={fp.feeStatusFilter.length > 0} />
        : segment === 'DISCONTINUED'
        ? <DiscontinuedView entries={discontinued} statusFilterActive={fp.feeStatusFilter.length > 0} />
        : <StudentStatsView rows={segRows} segment={segment} byGroup={byGroup} />}
    </div>
  );
}

function StudentStatsView({ rows, segment, byGroup }: {
  rows: StudentFeeRow[];
  segment: StudentGroup | 'ALL';
  byGroup: Record<StudentGroup, FeeStats>;
}) {
  const t         = useMemo(() => computeFeeStats(rows), [rows]);
  const lines     = useMemo(() => courseYearBreakdown(rows), [rows]);
  const subtotals = useMemo(() => aidedSubtotals(rows), [rows]);
  const missing   = useMemo(() => missingStructureKeys(rows), [rows]);

  if (rows.length === 0) {
    return <p className="rounded-2xl border border-[#CDE7E7] bg-white px-4 py-8 text-center text-[12.5px] text-[#8A93A3]">No students in this group for the selected filters.</p>;
  }

  return (
    <>
      <StatChipRow entries={[
        { label: 'Students',   value: t.students,  color: 'text-[#0B6567]',    bg: 'bg-[#DDF0F0]/40', border: 'border-[#0F8B8D]/25' },
        { label: 'Fully Paid', value: t.fullyPaid, color: 'text-green-700',    bg: 'bg-green-50',     border: 'border-green-200', title: 'Paid and owe nothing' },
        { label: 'Part Paid',  value: t.partPaid,  color: 'text-amber-700',    bg: 'bg-amber-50',     border: 'border-amber-200', title: 'Paid something, still owe a balance' },
        { label: 'Not Paid',   value: t.notPaid,   color: 'text-red-700',      bg: 'bg-red-50',       border: 'border-red-200' },
        { label: 'Fee Dues',   value: t.withDues,  color: 'text-amber-700',    bg: 'bg-amber-50',     border: 'border-amber-200', title: 'Students with a balance (part paid + not paid)' },
        { label: 'No Dues',    value: t.noDues,    color: 'text-emerald-700',  bg: 'bg-emerald-50',   border: 'border-emerald-200' },
        ...(t.noStructure > 0 ? [{ label: 'No Fee Structure', value: t.noStructure, color: 'text-slate-700', bg: 'bg-slate-50', border: 'border-slate-300', title: missing.join('\n') }] : []),
        { label: 'Collected',  value: pctLabel(t), color: 'text-[#0B6567]',   bg: 'bg-white',        border: 'border-[#CDE7E7]', title: 'Share of the allotted fee already settled' },
      ]} />

      {t.noStructure > 0 && (
        <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11.5px] text-slate-700">
          <b>{t.noStructure} student{t.noStructure === 1 ? '' : 's'}</b> have no fee structure, so their dues can't be worked out and aren't in the Balance figures — add a structure in Fee Structure for: {missing.join('; ')}.
        </p>
      )}

      {segment === 'ALL' && <GroupSummaryTable byGroup={byGroup} />}

      {/* SMP / SVK Base / Additional / Total amount table */}
      <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee">
        <table className="w-full text-sm">
          <thead className={`${ACCENT}`}>
            <tr>
              <th className="px-3 py-2 text-left font-semibold">Metric</th>
              <th className="px-3 py-2 text-right font-semibold">SMP</th>
              <th className="px-3 py-2 text-right font-semibold">SVK Base</th>
              <th className="px-3 py-2 text-right font-semibold">Additional</th>
              <th className="px-3 py-2 text-right font-semibold">Total</th>
            </tr>
          </thead>
          <tbody>
            {[
              { label: 'Allotted',        smp: t.smpAllt, svkBase: t.svkBaseAllt, add: t.addAllt, total: t.allotted,  cls: '' },
              { label: 'Collected',       smp: t.smpColl, svkBase: t.svkBaseColl, add: t.addColl, total: t.collected, cls: 'text-green-700' },
              { label: 'Balance (dues)',  smp: t.smpBal,  svkBase: t.svkBaseBal,  add: t.addBal,  total: t.balance,   cls: 'text-red-600' },
            ].map((row, i) => (
              <tr key={row.label} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                <td className="px-3 py-2 font-semibold">{row.label}</td>
                <td className={`px-3 py-2 text-right ${row.cls}`}>{fmt(row.smp)}</td>
                <td className={`px-3 py-2 text-right ${row.cls}`}>{fmt(row.svkBase)}</td>
                <td className={`px-3 py-2 text-right ${row.cls}`}>{fmt(row.add)}</td>
                <td className={`px-3 py-2 text-right font-bold ${row.cls}`}>{fmt(row.total)}</td>
              </tr>
            ))}
            {t.excess > 0 && (
              <tr className="bg-white border-t border-[#EEF1F5]">
                <td className="px-3 py-2 text-[12px] text-[#5B6371]" colSpan={4}>Excess paid (students who paid more than allotted — e.g. concession not yet refunded)</td>
                <td className="px-3 py-2 text-right text-[12px] font-semibold text-[#5B6371]">{fmt(t.excess)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <GroupTable lines={lines} subtotals={subtotals} total={t} />

      {segment === 'TRANSFERRED' && <TransferredList rows={rows} />}
    </>
  );
}

function GroupSummaryTable({ byGroup }: { byGroup: Record<StudentGroup, FeeStats> }) {
  const all = emptyFeeStats();
  for (const g of STUDENT_GROUPS) {
    for (const k of Object.keys(all) as (keyof FeeStats)[]) all[k] += byGroup[g][k];
  }
  const line = (label: string, t: FeeStats, foot = false) => (
    <tr key={label} className={foot ? '' : 'border-t border-[#EEF4F4]'}>
      <td className="px-3 py-2 font-semibold whitespace-nowrap">{label}</td>
      <td className="px-3 py-2 text-center">{t.students}</td>
      <td className="px-3 py-2 text-center text-green-700">{t.fullyPaid}</td>
      <td className="px-3 py-2 text-center text-amber-700">{t.partPaid}</td>
      <td className="px-3 py-2 text-center text-red-600">{t.notPaid}</td>
      <td className="px-3 py-2 text-right">{fmt(t.allotted)}</td>
      <td className="px-3 py-2 text-right text-green-700">{fmt(t.collected)}</td>
      <td className="px-3 py-2 text-right text-red-600">{fmt(t.balance)}</td>
      <td className="px-3 py-2 text-right">{pctLabel(t)}</td>
    </tr>
  );
  return (
    <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee">
      <table className="w-full text-[12px]">
        <thead className={ACCENT}>
          <tr>
            <th className="px-3 py-2 text-left font-semibold">By student group</th>
            <th className="px-3 py-2 text-center font-semibold">Students</th>
            <th className="px-3 py-2 text-center font-semibold">Fully paid</th>
            <th className="px-3 py-2 text-center font-semibold">Part paid</th>
            <th className="px-3 py-2 text-center font-semibold">Not paid</th>
            <th className="px-3 py-2 text-right font-semibold">Allotted</th>
            <th className="px-3 py-2 text-right font-semibold">Collected</th>
            <th className="px-3 py-2 text-right font-semibold">Balance (dues)</th>
            <th className="px-3 py-2 text-right font-semibold">Coll. %</th>
          </tr>
        </thead>
        <tbody>{STUDENT_GROUPS.map((g) => line(STUDENT_GROUP_LABEL[g], byGroup[g]))}</tbody>
        <tfoot className="bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[#0B6567]">{line('Total', all, true)}</tfoot>
      </table>
    </div>
  );
}

function TransferredList({ rows }: { rows: StudentFeeRow[] }) {
  return (
    <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee">
      <table className="w-full text-[12px]">
        <thead className={ACCENT}>
          <tr>
            <th className="px-3 py-2 text-left font-semibold">Student</th>
            <th className="px-3 py-2 text-left font-semibold">Reg No</th>
            <th className="px-3 py-2 text-left font-semibold">Course / Year</th>
            <th className="px-3 py-2 text-left font-semibold">Transferred to</th>
            <th className="px-3 py-2 text-left font-semibold">On</th>
            <th className="px-3 py-2 text-right font-semibold">Allotted</th>
            <th className="px-3 py-2 text-right font-semibold">Paid</th>
            <th className="px-3 py-2 text-right font-semibold">Balance</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.student.id} className="border-t border-[#EEF4F4]">
              <td className="px-3 py-2 font-medium">{r.student.studentNameSSLC}</td>
              <td className="px-3 py-2 text-gray-500">{r.student.regNumber || '—'}</td>
              <td className="px-3 py-2">{r.student.course} / {r.student.year}</td>
              <td className="px-3 py-2">{r.student.transferOutPolytechnic || '—'}</td>
              <td className="px-3 py-2 whitespace-nowrap">{r.student.transferOutDate ? formatDate(r.student.transferOutDate) : '—'}</td>
              <td className="px-3 py-2 text-right">{r.allotted !== null ? fmt(r.allotted) : '—'}</td>
              <td className="px-3 py-2 text-right text-green-700">{r.paid > 0 ? fmt(r.paid) : '—'}</td>
              <td className={`px-3 py-2 text-right ${(r.balance ?? 0) > 0 ? 'text-red-600' : 'text-gray-400'}`}>{r.balance !== null ? fmt(r.balance) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DiscontinuedView({ entries, statusFilterActive }: { entries: DiscontinuedEntry[]; statusFilterActive: boolean }) {
  const t     = useMemo(() => discontinuedTotals(entries), [entries]);
  const lines = useMemo(() => discontinuedByCourseYear(entries), [entries]);
  const row = (g: DiscontinuedTotals, foot = false) => (
    <tr key={g.label} className={foot ? '' : 'border-t border-[#EEF4F4]'}>
      <td className="px-3 py-2 font-semibold whitespace-nowrap">{g.label}</td>
      <td className="px-3 py-2 text-center">{g.students}</td>
      <td className="px-3 py-2 text-center">{g.paidStudents}</td>
      <td className="px-3 py-2 text-right">{fmt(g.smpColl)}</td>
      <td className="px-3 py-2 text-right">{fmt(g.svkBaseColl)}</td>
      <td className="px-3 py-2 text-right">{fmt(g.addColl)}</td>
      <td className="px-3 py-2 text-right font-semibold text-green-700">{fmt(g.collected)}</td>
      <td className="px-3 py-2 text-right text-[#A5173A]">{fmt(g.refunded)}</td>
      <td className="px-3 py-2 text-right font-semibold">{fmt(g.retained)}</td>
      <td className="px-3 py-2 text-right text-gray-500">{fmt(g.uncollected)}</td>
    </tr>
  );

  if (entries.length === 0) {
    return <p className="rounded-2xl border border-[#CDE7E7] bg-white px-4 py-8 text-center text-[12.5px] text-[#8A93A3]">No discontinued students for the selected filters.</p>;
  }

  return (
    <>
      <StatChipRow entries={[
        { label: 'Discontinued', value: t.students,          color: 'text-[#A5173A]', bg: 'bg-[#FFF1F3]',     border: 'border-[#E11D48]/25' },
        { label: 'Had Paid',  value: t.paidStudents,      color: 'text-[#0B6567]', bg: 'bg-[#DDF0F0]/40', border: 'border-[#0F8B8D]/25', title: 'Paid some fee before leaving' },
        { label: 'Never Paid', value: t.students - t.paidStudents, color: 'text-slate-700', bg: 'bg-slate-50', border: 'border-slate-300', title: 'Marked Discontinued before paying any fee' },
        { label: 'Refunded To', value: t.refundedStudents, color: 'text-[#A5173A]', bg: 'bg-white',        border: 'border-[#CDE7E7]', title: 'Students with a seat-cancellation (or other fee) refund recorded' },
        { label: 'Collected', value: fmt(t.collected),    color: 'text-green-700', bg: 'bg-green-50',     border: 'border-green-200' },
        { label: 'Refunded',  value: fmt(t.refunded),     color: 'text-[#A5173A]', bg: 'bg-[#FFF1F3]',     border: 'border-[#E11D48]/25' },
        { label: 'Retained',  value: fmt(t.retained),     color: 'text-[#0B6567]', bg: 'bg-white',        border: 'border-[#CDE7E7]', title: 'Collected − refunded: what the institution keeps' },
        { label: 'Uncollected', value: fmt(t.uncollected), color: 'text-slate-700', bg: 'bg-slate-50',     border: 'border-slate-300', title: 'Balance left when the student left — not recoverable, not counted as dues' },
      ]} />
      {statusFilterActive && (
        <p className="text-[11.5px] text-[#9A5B00]">The fee-status filter applies to current students only and is ignored here.</p>
      )}

      <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee">
        <table className="w-full text-[12px]">
          <thead className={ACCENT}>
            <tr>
              <th className="px-3 py-2 text-left font-semibold">Course / Year</th>
              <th className="px-3 py-2 text-center font-semibold">Students</th>
              <th className="px-3 py-2 text-center font-semibold">Had paid</th>
              <th className="px-3 py-2 text-right font-semibold">SMP</th>
              <th className="px-3 py-2 text-right font-semibold">SVK Base</th>
              <th className="px-3 py-2 text-right font-semibold">Additional</th>
              <th className="px-3 py-2 text-right font-semibold">Collected</th>
              <th className="px-3 py-2 text-right font-semibold">Refunded</th>
              <th className="px-3 py-2 text-right font-semibold">Retained</th>
              <th className="px-3 py-2 text-right font-semibold" title="Not recoverable — not counted as dues">Uncollected</th>
            </tr>
          </thead>
          <tbody>{lines.map((g) => row(g))}</tbody>
          <tfoot className="bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[#0B6567]">{row(t, true)}</tfoot>
        </table>
      </div>

      <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee max-h-[480px]">
        <table className="w-full text-[11.5px]">
          <thead className={`${ACCENT} sticky top-0 z-10`}>
            <tr>
              <th className="px-2 py-1.5 text-center font-semibold">Sl</th>
              <th className="px-2 py-1.5 text-left font-semibold">Student</th>
              <th className="px-2 py-1.5 text-left font-semibold">Reg No</th>
              <th className="px-2 py-1.5 text-left font-semibold">Course / Year</th>
              <th className="px-2 py-1.5 text-left font-semibold">Adm Type / Cat</th>
              <th className="px-2 py-1.5 text-left font-semibold">Left on</th>
              <th className="px-2 py-1.5 text-left font-semibold">Reason</th>
              <th className="px-2 py-1.5 text-right font-semibold">Allotted</th>
              <th className="px-2 py-1.5 text-right font-semibold">Collected</th>
              <th className="px-2 py-1.5 text-right font-semibold">Refunded</th>
              <th className="px-2 py-1.5 text-right font-semibold">Retained</th>
              <th className="px-2 py-1.5 text-right font-semibold">Uncollected</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e, i) => {
              const r = e.row;
              return (
                <tr key={r.student.id} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                  <td className="px-2 py-1.5 text-center text-gray-400">{i + 1}</td>
                  <td className="px-2 py-1.5 font-medium">{r.student.studentNameSSLC}</td>
                  <td className="px-2 py-1.5 text-gray-500">{r.student.regNumber || '—'}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{r.student.course} / {r.student.year}</td>
                  <td className="px-2 py-1.5 text-gray-600">{r.student.admType} / {r.student.admCat}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{r.student.discontinuedDate ? formatDate(r.student.discontinuedDate) : '—'}</td>
                  <td className="px-2 py-1.5 text-gray-600">{r.student.discontinuedReason || '—'}</td>
                  <td className="px-2 py-1.5 text-right">{r.allotted !== null ? fmt(r.allotted) : '—'}</td>
                  <td className="px-2 py-1.5 text-right text-green-700">{r.paid > 0 ? fmt(r.paid) : '—'}</td>
                  <td className="px-2 py-1.5 text-right text-[#A5173A]">{e.refunded > 0 ? fmt(e.refunded) : '—'}</td>
                  <td className="px-2 py-1.5 text-right font-semibold">{r.paid > 0 ? fmt(r.paid - e.refunded) : '—'}</td>
                  <td className="px-2 py-1.5 text-right text-gray-500">{r.balance ? fmt(r.balance) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function PriorDuesView({ summary, loading, statusFilterActive }: { summary: PriorDuesSummary; loading: boolean; statusFilterActive: boolean }) {
  const t = summary.totals;
  if (loading && summary.receipts.length === 0) {
    return <p className="rounded-2xl border border-[#CDE7E7] bg-white px-4 py-8 text-center text-[12.5px] text-[#8A93A3]">Loading this financial year's collections…</p>;
  }
  const groupHead = (first: string) => (
    <thead className={ACCENT}>
      <tr>
        <th className="px-3 py-2 text-left font-semibold">{first}</th>
        <th className="px-3 py-2 text-center font-semibold">Students</th>
        <th className="px-3 py-2 text-center font-semibold">Receipts</th>
        <th className="px-3 py-2 text-right font-semibold">SMP</th>
        <th className="px-3 py-2 text-right font-semibold">SVK Base</th>
        <th className="px-3 py-2 text-right font-semibold">Additional</th>
        <th className="px-3 py-2 text-right font-semibold">Total</th>
        <th className="px-3 py-2 text-right font-semibold">Cash</th>
        <th className="px-3 py-2 text-right font-semibold">UPI</th>
      </tr>
    </thead>
  );
  const groupRow = (g: PriorDueGroup, foot = false) => (
    <tr key={g.label} className={foot ? '' : 'border-t border-[#EEF4F4]'}>
      <td className="px-3 py-2 font-semibold whitespace-nowrap">{g.label}</td>
      <td className="px-3 py-2 text-center">{g.students}</td>
      <td className="px-3 py-2 text-center">{g.receipts}</td>
      <td className="px-3 py-2 text-right">{fmt(g.smp)}</td>
      <td className="px-3 py-2 text-right">{fmt(g.svk)}</td>
      <td className="px-3 py-2 text-right">{fmt(g.add)}</td>
      <td className="px-3 py-2 text-right font-semibold text-green-700">{fmt(g.total)}</td>
      <td className="px-3 py-2 text-right">{fmt(g.cash)}</td>
      <td className="px-3 py-2 text-right text-[#1D4ED8]">{fmt(g.upi)}</td>
    </tr>
  );

  return (
    <>
      <StatChipRow entries={[
        { label: 'Students',  value: t.students,      color: 'text-[#0B6567]', bg: 'bg-[#DDF0F0]/40', border: 'border-[#0F8B8D]/25' },
        { label: 'Receipts',  value: t.receipts,      color: 'text-[#0B6567]', bg: 'bg-white',        border: 'border-[#CDE7E7]' },
        { label: 'Collected', value: fmt(t.total),    color: 'text-green-700', bg: 'bg-green-50',     border: 'border-green-200' },
        { label: 'Cash',      value: fmt(t.cash),     color: 'text-[#9A5B00]', bg: 'bg-amber-50',     border: 'border-amber-200' },
        { label: 'UPI',       value: fmt(t.upi),      color: 'text-[#1D4ED8]', bg: 'bg-blue-50',      border: 'border-blue-200' },
      ]} />
      {statusFilterActive && (
        <p className="text-[11.5px] text-[#9A5B00]">The fee-status filter applies to current-year students only and is ignored here.</p>
      )}

      {summary.receipts.length === 0 ? (
        <p className="rounded-2xl border border-[#CDE7E7] bg-white px-4 py-8 text-center text-[12.5px] text-[#8A93A3]">No previous-year dues collected in this financial year for the selected filters.</p>
      ) : (
        <>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-2">
            <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee">
              <table className="w-full text-[12px]">
                {groupHead('Dues of academic year')}
                <tbody>{summary.byYear.map((g) => groupRow(g))}</tbody>
                <tfoot className="bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[#0B6567]">{groupRow(t, true)}</tfoot>
              </table>
            </div>
            <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee">
              <table className="w-full text-[12px]">
                {groupHead('Course / Year (then)')}
                <tbody>{summary.byCourseYear.map((g) => groupRow(g))}</tbody>
                <tfoot className="bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[#0B6567]">{groupRow(t, true)}</tfoot>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee max-h-[480px]">
            <table className="w-full text-[11.5px]">
              <thead className={`${ACCENT} sticky top-0 z-10`}>
                <tr>
                  <th className="px-2 py-1.5 text-center font-semibold">Sl</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Date</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Receipt No(s)</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Student</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Reg No</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Acad. Year</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Course / Year</th>
                  <th className="px-2 py-1.5 text-right font-semibold">SMP</th>
                  <th className="px-2 py-1.5 text-right font-semibold">SVK Base</th>
                  <th className="px-2 py-1.5 text-right font-semibold">Additional</th>
                  <th className="px-2 py-1.5 text-right font-semibold">Total</th>
                </tr>
              </thead>
              <tbody>
                {summary.receipts.map((x, i) => (
                  <tr key={x.record.id} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                    <td className="px-2 py-1.5 text-center text-gray-400">{i + 1}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{formatDate(x.record.date)}</td>
                    <td className="px-2 py-1.5 text-gray-600">{x.receiptNos || '—'}</td>
                    <td className="px-2 py-1.5 font-medium">{x.record.studentName}</td>
                    <td className="px-2 py-1.5 text-gray-500">{x.record.regNumber || '—'}</td>
                    <td className="px-2 py-1.5">{x.record.academicYear}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{x.record.course} / {x.record.year}</td>
                    <td className="px-2 py-1.5 text-right">{x.smp ? fmt(x.smp) : '—'}</td>
                    <td className="px-2 py-1.5 text-right">{x.svk ? fmt(x.svk) : '—'}</td>
                    <td className="px-2 py-1.5 text-right">{x.add ? fmt(x.add) : '—'}</td>
                    <td className="px-2 py-1.5 text-right font-semibold text-green-700">{fmt(x.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

// ── Tab: Fee List ─────────────────────────────────────────────────────────────
function FeeListTab({ rows: allRows, academicYear, fp }: { rows: StudentFeeRow[]; academicYear: string; fp: CommonFilterProps }) {
  const [searchTerm,      setSearchTerm]      = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const rows = useMemo(() => searchStudentRows(allRows, debouncedSearch), [allRows, debouncedSearch]);

  const totals = useMemo(() => ({
    smpAllt: rows.reduce((s, r) => s + (r.smpAllotted ?? 0), 0),
    svkAllt: rows.reduce((s, r) => s + (r.svkAllotted ?? 0), 0),
    smpPaid: rows.reduce((s, r) => s + r.smpPaid, 0),
    svkPaid: rows.reduce((s, r) => s + r.svkPaid, 0),
    svkBaseAllt: rows.reduce((s, r) => s + (r.svkBaseAllotted ?? 0), 0),
    addAllt:     rows.reduce((s, r) => s + (r.additionalAllotted ?? 0), 0),
    svkBasePaid: rows.reduce((s, r) => s + r.svkBasePaid, 0),
    addPaid:     rows.reduce((s, r) => s + r.additionalPaid, 0),
  }), [rows]);

  const fpWithSearch: CommonFilterProps = {
    ...fp,
    hasActiveFilters: fp.hasActiveFilters || !!searchTerm,
    clearFilters: () => { fp.clearFilters(); setSearchTerm(''); },
  };

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      <div className="shrink-0">
        <CommonFilters
          fp={fpWithSearch}
          search={<SearchBox value={searchTerm} onChange={setSearchTerm} placeholder="Search name / reg no…" />}
          extra={
            <>
              <span className="text-xs text-gray-500 whitespace-nowrap">{rows.length} student{rows.length !== 1 ? 's' : ''}</span>
              <ExportBar onPdf={() => void reportPdf().then((m) => m.exportFeeListPdf(rows, academicYear))} onExcel={() => void reportExcel().then((m) => m.exportFeeListExcel(rows, academicYear))} />
            </>
          }
        />
      </div>
      <div className="flex-1 min-h-0 bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee scroll-fee-h2">
        <table className="w-full bg-white">
          <FeeTableHead headerColor={ACCENT} />
          <tbody>
            {rows.map((r, i) => <FeeDetailRow key={r.student.id} r={r} i={i} stripe={i % 2 !== 0} />)}
            {rows.length === 0 && (
              <tr><td colSpan={17} className="px-3 py-6 text-center text-xs text-gray-400">No students match the current filters.</td></tr>
            )}
          </tbody>
          {rows.length > 0 && (
            <tfoot className={TFOOT}>
              <tr>
                <td className="px-2 py-2 text-center text-gray-400">—</td>
                <td className="px-2 py-2" colSpan={4}>Total — {rows.length} student{rows.length !== 1 ? 's' : ''}</td>
                <td className="px-2 py-2 text-right border-l border-[#CDE7E7]">{fmt(totals.smpAllt)}</td>
                <td className="px-2 py-2 text-right">{fmt(totals.svkBaseAllt)}</td>
                <td className="px-2 py-2 text-right">{fmt(totals.addAllt)}</td>
                <td className="px-2 py-2 text-right">{fmt(totals.smpAllt + totals.svkAllt)}</td>
                <td className="px-2 py-2 text-right text-green-700 border-l border-[#CDE7E7]">{fmt(totals.smpPaid)}</td>
                <td className="px-2 py-2 text-right text-green-700">{fmt(totals.svkBasePaid)}</td>
                <td className="px-2 py-2 text-right text-green-700">{fmt(totals.addPaid)}</td>
                <td className="px-2 py-2 text-right text-green-700">{fmt(totals.smpPaid + totals.svkPaid)}</td>
                <td className="px-2 py-2 text-right text-red-600 border-l border-[#CDE7E7]">{fmt(totals.smpAllt - totals.smpPaid)}</td>
                <td className="px-2 py-2 text-right text-red-600">{fmt(totals.svkBaseAllt - totals.svkBasePaid)}</td>
                <td className="px-2 py-2 text-right text-red-600">{fmt(totals.addAllt - totals.addPaid)}</td>
                <td className="px-2 py-2 text-right text-red-600">{fmt((totals.smpAllt + totals.svkAllt) - (totals.smpPaid + totals.svkPaid))}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

// ── Tab: Dues Report ──────────────────────────────────────────────────────────
function DuesTab({ rows: allRows, academicYear, fp }: { rows: StudentFeeRow[]; academicYear: string; fp: CommonFilterProps }) {
  const [searchTerm,      setSearchTerm]      = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const rows = useMemo(() => searchStudentRows(allRows, debouncedSearch), [allRows, debouncedSearch]);
  const dueRows = useMemo(() => rows.filter((r) => r.balance !== null && r.balance > 0), [rows]);
  const totals = useMemo(() => ({
    smpAllt: dueRows.reduce((s, r) => s + (r.smpAllotted ?? 0), 0),
    svkAllt: dueRows.reduce((s, r) => s + (r.svkAllotted ?? 0), 0),
    smpPaid: dueRows.reduce((s, r) => s + r.smpPaid, 0),
    svkPaid: dueRows.reduce((s, r) => s + r.svkPaid, 0),
    svkBaseAllt: dueRows.reduce((s, r) => s + (r.svkBaseAllotted ?? 0), 0),
    addAllt:     dueRows.reduce((s, r) => s + (r.additionalAllotted ?? 0), 0),
    svkBasePaid: dueRows.reduce((s, r) => s + r.svkBasePaid, 0),
    addPaid:     dueRows.reduce((s, r) => s + r.additionalPaid, 0),
  }), [dueRows]);

  const fpWithSearch: CommonFilterProps = {
    ...fp,
    hasActiveFilters: fp.hasActiveFilters || !!searchTerm,
    clearFilters: () => { fp.clearFilters(); setSearchTerm(''); },
  };

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      <div className="shrink-0">
        <CommonFilters
          fp={fpWithSearch}
          search={<SearchBox value={searchTerm} onChange={setSearchTerm} placeholder="Search name / reg no…" />}
          extra={
            <>
              <span className="text-xs text-gray-500 whitespace-nowrap">{dueRows.length} student{dueRows.length !== 1 ? 's' : ''} with dues</span>
              <ExportBar onPdf={() => void reportPdf().then((m) => m.exportDuesPdf(rows, academicYear, filterSummary(fp, debouncedSearch)))} onExcel={() => void reportExcel().then((m) => m.exportDuesExcel(rows, academicYear, filterSummary(fp, debouncedSearch)))} />
            </>
          }
        />
      </div>
      <div className="flex-1 min-h-0 bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee scroll-fee-h2">
        <table className="w-full">
          <FeeTableHead headerColor={ACCENT} />
          <tbody>
            {dueRows.map((r, i) => <FeeDetailRow key={r.student.id} r={r} i={i} stripe={i % 2 !== 0} />)}
            {dueRows.length === 0 && (
              <tr><td colSpan={17} className="px-3 py-6 text-center text-xs text-gray-400">No students with outstanding balance.</td></tr>
            )}
          </tbody>
          {dueRows.length > 0 && (
            <tfoot className="sticky bottom-0 z-10 bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[11px] text-[#0B6567]">
              <tr>
                <td className="px-2 py-2 text-center text-gray-400">—</td>
                <td className="px-2 py-2" colSpan={4}>Total — {dueRows.length} student{dueRows.length !== 1 ? 's' : ''}</td>
                <td className="px-2 py-2 text-right border-l border-[#0F8B8D]/20">{fmt(totals.smpAllt)}</td>
                <td className="px-2 py-2 text-right">{fmt(totals.svkBaseAllt)}</td>
                <td className="px-2 py-2 text-right">{fmt(totals.addAllt)}</td>
                <td className="px-2 py-2 text-right">{fmt(totals.smpAllt + totals.svkAllt)}</td>
                <td className="px-2 py-2 text-right text-green-700 border-l border-[#0F8B8D]/20">{fmt(totals.smpPaid)}</td>
                <td className="px-2 py-2 text-right text-green-700">{fmt(totals.svkBasePaid)}</td>
                <td className="px-2 py-2 text-right text-green-700">{fmt(totals.addPaid)}</td>
                <td className="px-2 py-2 text-right text-green-700">{fmt(totals.smpPaid + totals.svkPaid)}</td>
                <td className="px-2 py-2 text-right text-red-600 border-l border-[#0F8B8D]/20">{fmt(totals.smpAllt - totals.smpPaid)}</td>
                <td className="px-2 py-2 text-right text-red-600">{fmt(totals.svkBaseAllt - totals.svkBasePaid)}</td>
                <td className="px-2 py-2 text-right text-red-600">{fmt(totals.addAllt - totals.addPaid)}</td>
                <td className="px-2 py-2 text-right text-red-600">{fmt((totals.smpAllt + totals.svkAllt) - (totals.smpPaid + totals.svkPaid))}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

// ── Tab: Course & Year Wise ───────────────────────────────────────────────────
function CourseYearTab({ rows, academicYear, fp }: { rows: StudentFeeRow[]; academicYear: string; fp: CommonFilterProps }) {
  const lines = useMemo(() => courseYearBreakdown(rows), [rows]);
  const total = useMemo(() => computeFeeStats(rows), [rows]);

  return (
    <div className="space-y-3">
      <CommonFilters collapsible={false} fp={fp} extra={
        <ExportBar onPdf={() => void reportPdf().then((m) => m.exportCourseYearPdf(rows, academicYear))} onExcel={() => void reportExcel().then((m) => m.exportCourseYearExcel(rows, academicYear))} />
      } />
      <GroupTable lines={lines} total={total} />
    </div>
  );
}

// ── Tab: Consolidated ──────────────────────────────────────────────────────────
function ConsolidatedTab({ feeRecords, academicYear, fp }: { feeRecords: FeeRecord[]; academicYear: string; fp: CommonFilterProps }) {
  const { smpTotals, smpGrandTotal, svkTotal, additionalTotal } = useMemo(() => {
    const totals = {} as Record<string, number>;
    for (const { key } of SMP_FEE_HEADS) totals[key] = 0;
    let svk = 0, add = 0;
    for (const r of feeRecords) {
      for (const { key } of SMP_FEE_HEADS) totals[key] += r.smp[key];
      svk += r.svk;
      add += r.additionalPaid.reduce((s, h) => s + h.amount, 0);
    }
    const smpTotal = SMP_FEE_HEADS.reduce((s, { key }) => s + totals[key], 0);
    return { smpTotals: totals, smpGrandTotal: smpTotal, svkTotal: svk, additionalTotal: add };
  }, [feeRecords]);

  const svkFullTotal = svkTotal + additionalTotal;
  const grandTotal   = smpGrandTotal + svkFullTotal;

  return (
    <div className="space-y-3">
      <CommonFilters collapsible={false} fp={fp} extra={
        <>
          <span className="text-xs text-gray-500">{feeRecords.length} payment record{feeRecords.length !== 1 ? 's' : ''}</span>
          <ExportBar onPdf={() => void reportPdf().then((m) => m.exportConsolidatedPdf(feeRecords, academicYear))} onExcel={() => void reportExcel().then((m) => m.exportConsolidatedExcel(feeRecords, academicYear))} />
        </>
      } />

      {/* SMP vs SVK summary */}
      <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto max-w-xs scroll-fee">
        <table className="w-full text-sm">
          <thead className={`${ACCENT}`}>
            <tr>
              <th className="px-3 py-2 text-left font-semibold">Category</th>
              <th className="px-3 py-2 text-right font-semibold">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr className="bg-[#DDF0F0]/40">
              <td className="px-3 py-1.5 font-semibold">SMP Total</td>
              <td className="px-3 py-1.5 text-right font-semibold">{fmt(smpGrandTotal)}</td>
            </tr>
            <tr>
              <td className="px-3 py-1.5 pl-5 text-gray-500">SVK (Base)</td>
              <td className="px-3 py-1.5 text-right">{fmt(svkTotal)}</td>
            </tr>
            <tr className="bg-gray-50">
              <td className="px-3 py-1.5 pl-5 text-gray-500">SVK (Add-ons)</td>
              <td className="px-3 py-1.5 text-right">{fmt(additionalTotal)}</td>
            </tr>
            <tr className="bg-[#DDF0F0]/40">
              <td className="px-3 py-1.5 font-semibold">SVK Total</td>
              <td className="px-3 py-1.5 text-right font-semibold">{fmt(svkFullTotal)}</td>
            </tr>
          </tbody>
          <tfoot className="border-t border-[#CDE7E7]">
            <tr className={`${ACCENT} font-bold`}>
              <td className="px-3 py-2">Grand Total</td>
              <td className="px-3 py-2 text-right">{fmt(grandTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* SMP head-wise breakdown */}
      <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto max-w-xs scroll-fee">
        <table className="w-full text-sm">
          <thead className={THEAD}>
            <tr>
              <th className="px-3 py-2 text-left font-semibold">SMP Fee Head</th>
              <th className="px-3 py-2 text-right font-semibold">Amount</th>
            </tr>
          </thead>
          <tbody>
            {SMP_FEE_HEADS.map(({ label, key }, i) => (
              <tr key={key} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                <td className="px-3 py-1.5">{label}</td>
                <td className="px-3 py-1.5 text-right">{fmt(smpTotals[key])}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-[#CDE7E7]">
            <tr className="bg-[#DDF0F0]/40 font-bold">
              <td className="px-3 py-2">SMP Total</td>
              <td className="px-3 py-2 text-right">{fmt(smpGrandTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

// ── Tab: Daily Collections ────────────────────────────────────────────────────
interface DayEntry {
  dateKey: string;
  dateLabel: string;
  receiptCount: number;
  studentCount: number;
  smpCash: number; svkCash: number; addCash: number; cashTotal: number;
  smpUpi: number;  svkUpi: number;  addUpi: number;  upiTotal: number;
  dayTotal: number;
}

function formatDayLabel(dateKey: string): string {
  const [y, m, d] = dateKey.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d} ${months[parseInt(m, 10) - 1]} ${y}`;
}

// Date line for report PDFs that share the day-pill + From/To filter pattern:
// an explicit range wins over the day pill; an empty pill means "All Dates".
function reportDateLabel(selectedDate: string, dateFrom: string, dateTo: string): string {
  if (dateFrom && dateTo) return `${formatDayLabel(dateFrom)} – ${formatDayLabel(dateTo)}`;
  if (dateFrom) return `From ${formatDayLabel(dateFrom)}`;
  if (dateTo)   return `Up to ${formatDayLabel(dateTo)}`;
  return selectedDate ? formatDayLabel(selectedDate) : 'All Dates';
}

function buildDailyCollections(records: FeeRecord[]): DayEntry[] {
  const map = new Map<string, DayEntry>();
  const studentSets = new Map<string, Set<string>>();
  for (const r of records) {
    const dateKey = r.date.slice(0, 10);
    if (!map.has(dateKey)) {
      map.set(dateKey, {
        dateKey,
        dateLabel: formatDayLabel(dateKey),
        receiptCount: 0,
        studentCount: 0,
        smpCash: 0, svkCash: 0, addCash: 0, cashTotal: 0,
        smpUpi: 0,  svkUpi: 0,  addUpi: 0,  upiTotal: 0,
        dayTotal: 0,
      });
      studentSets.set(dateKey, new Set());
    }
    const e = map.get(dateKey)!;
    e.receiptCount++;
    studentSets.get(dateKey)!.add(r.studentId);

    const smpAmt = SMP_FEE_HEADS.reduce((s, { key }) => s + r.smp[key], 0);
    const svkAmt = r.svk;
    const addAmt = r.additionalPaid.reduce((s, h) => s + h.amount, 0);

    const smpMode = r.smpPaymentMode ?? r.paymentMode;
    const svkMode = r.svkPaymentMode ?? r.paymentMode;
    const addMode = r.additionalPaymentMode ?? r.paymentMode;

    if (smpMode === 'CASH')  { e.smpCash += smpAmt; }
    else if (smpMode === 'SPLIT') { e.smpCash += r.smpSplit?.cash ?? 0; e.smpUpi += r.smpSplit?.upi ?? 0; }
    else                     { e.smpUpi  += smpAmt; }

    if (svkMode === 'CASH')  { e.svkCash += svkAmt; }
    else if (svkMode === 'SPLIT') { e.svkCash += r.svkSplit?.cash ?? 0; e.svkUpi += r.svkSplit?.upi ?? 0; }
    else                     { e.svkUpi  += svkAmt; }

    if (addMode === 'CASH')  { e.addCash += addAmt; }
    else if (addMode === 'SPLIT') { e.addCash += r.additionalSplit?.cash ?? 0; e.addUpi += r.additionalSplit?.upi ?? 0; }
    else                     { e.addUpi  += addAmt; }

    e.cashTotal = e.smpCash + e.svkCash + e.addCash;
    e.upiTotal  = e.smpUpi  + e.svkUpi  + e.addUpi;
    e.dayTotal  = e.cashTotal + e.upiTotal;
  }
  for (const [dateKey, e] of map) {
    e.studentCount = studentSets.get(dateKey)!.size;
  }
  return Array.from(map.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
}

async function exportDailyCollectionsExcel(entries: DayEntry[], academicYear: string): Promise<void> {
  await needXlsx();
  const header = [
    'Date', 'Receipts', 'Students',
    'SMP (Cash)', 'SVK (Cash)', 'Additional (Cash)', 'Total Cash',
    'SMP (UPI)',  'SVK (UPI)',  'Additional (UPI)',  'Total UPI',
    'Day Total',
  ];
  const dataRows = entries.map((e) => [
    e.dateLabel, e.receiptCount, e.studentCount,
    e.smpCash || null, e.svkCash || null, e.addCash || null, e.cashTotal || null,
    e.smpUpi  || null, e.svkUpi  || null, e.addUpi  || null, e.upiTotal  || null,
    e.dayTotal,
  ]);
  const tot = entries.reduce(
    (a, e) => ({
      receiptCount: a.receiptCount + e.receiptCount,
      smpCash: a.smpCash + e.smpCash, svkCash: a.svkCash + e.svkCash, addCash: a.addCash + e.addCash,
      cashTotal: a.cashTotal + e.cashTotal,
      smpUpi: a.smpUpi + e.smpUpi,   svkUpi: a.svkUpi + e.svkUpi,   addUpi: a.addUpi + e.addUpi,
      upiTotal: a.upiTotal + e.upiTotal,
      dayTotal: a.dayTotal + e.dayTotal,
    }),
    { receiptCount: 0, smpCash: 0, svkCash: 0, addCash: 0, cashTotal: 0, smpUpi: 0, svkUpi: 0, addUpi: 0, upiTotal: 0, dayTotal: 0 },
  );
  const totRow = [
    'TOTAL', tot.receiptCount, '',
    tot.smpCash || null, tot.svkCash || null, tot.addCash || null, tot.cashTotal,
    tot.smpUpi  || null, tot.svkUpi  || null, tot.addUpi  || null, tot.upiTotal,
    tot.dayTotal,
  ];
  const ws = XLSX.utils.aoa_to_sheet([header, ...dataRows, totRow]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Daily Collections');
  XLSX.writeFile(wb, `Daily_Collections_${academicYear}.xlsx`);
}

// ── Day Breakdown Excel export ────────────────────────────────────────────────
async function exportDayBreakdownExcel(day: DayEntry, cashRecs: FeeRecord[], upiRecs: FeeRecord[]): Promise<void> {
  await needXlsx();
  const header = ['Sl', 'Student Name', 'Reg No', 'Course', 'Year', 'SMP Rpt', 'SVK Rpt', 'Add Rpt', 'SMP', 'SVK', 'Additional', 'Total'];

  const makeRows = (recs: FeeRecord[], isCash: boolean) =>
    recs.map((r, i) => {
      const s      = getRecordSplit(r);
      const smpAmt = isCash ? s.smpCash : s.smpUpi;
      const svkAmt = isCash ? s.svkCash : s.svkUpi;
      const addAmt = isCash ? s.addCash : s.addUpi;
      return [i + 1, r.studentName, r.regNumber || '', r.course, r.year,
        r.receiptNumber || '', r.svkReceiptNumber || '', r.additionalReceiptNumber || '',
        smpAmt || null, svkAmt || null, addAmt || null, smpAmt + svkAmt + addAmt];
    });

  const makeTotRow = (recs: FeeRecord[], isCash: boolean) => {
    const t = recs.reduce((a, r) => {
      const s = getRecordSplit(r);
      return { smp: a.smp + (isCash ? s.smpCash : s.smpUpi), svk: a.svk + (isCash ? s.svkCash : s.svkUpi), add: a.add + (isCash ? s.addCash : s.addUpi) };
    }, { smp: 0, svk: 0, add: 0 });
    return ['TOTAL', '', '', '', '', '', '', '', t.smp || null, t.svk || null, t.add || null, t.smp + t.svk + t.add];
  };

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([header, ...makeRows(cashRecs, true),  makeTotRow(cashRecs, true)]),  'Cash Payments');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([header, ...makeRows(upiRecs,  false), makeTotRow(upiRecs,  false)]), 'UPI Payments');
  XLSX.writeFile(wb, `Collections_${day.dateKey}_${day.dateLabel.replace(/ /g, '_')}.xlsx`);
}

// ── Day Breakdown Modal ────────────────────────────────────────────────────────
function getRecordSplit(r: FeeRecord) {
  const smpAmt = SMP_FEE_HEADS.reduce((s, { key }) => s + r.smp[key], 0);
  const svkAmt = r.svk;
  const addAmt = r.additionalPaid.reduce((s, h) => s + h.amount, 0);
  const smpMode = r.smpPaymentMode ?? r.paymentMode;
  const svkMode = r.svkPaymentMode ?? r.paymentMode;
  const addMode = r.additionalPaymentMode ?? r.paymentMode;
  return {
    smpCash: smpMode === 'CASH' ? smpAmt : smpMode === 'SPLIT' ? (r.smpSplit?.cash ?? 0) : 0,
    smpUpi:  smpMode === 'UPI'  ? smpAmt : smpMode === 'SPLIT' ? (r.smpSplit?.upi  ?? 0) : 0,
    svkCash: svkMode === 'CASH' ? svkAmt : svkMode === 'SPLIT' ? (r.svkSplit?.cash ?? 0) : 0,
    svkUpi:  svkMode === 'UPI'  ? svkAmt : svkMode === 'SPLIT' ? (r.svkSplit?.upi  ?? 0) : 0,
    addCash: addMode === 'CASH' ? addAmt : addMode === 'SPLIT' ? (r.additionalSplit?.cash ?? 0) : 0,
    addUpi:  addMode === 'UPI'  ? addAmt : addMode === 'SPLIT' ? (r.additionalSplit?.upi  ?? 0) : 0,
  };
}

function DayBreakdownModal({ day, records, onClose }: { day: DayEntry; records: FeeRecord[]; onClose: () => void }) {
  const dayRecords = useMemo(
    () =>
      records
        .filter((r) => r.date.slice(0, 10) === day.dateKey)
        .sort((a, b) => (parseInt(a.receiptNumber, 10) || 0) - (parseInt(b.receiptNumber, 10) || 0)),
    [records, day.dateKey],
  );

  const cashRecords = useMemo(
    () => dayRecords.filter((r) => { const s = getRecordSplit(r); return (s.smpCash + s.svkCash + s.addCash) > 0; }),
    [dayRecords],
  );
  const upiRecords = useMemo(
    () => dayRecords.filter((r) => { const s = getRecordSplit(r); return (s.smpUpi + s.svkUpi + s.addUpi) > 0; }),
    [dayRecords],
  );

  const cashTot = useMemo(() => cashRecords.reduce(
    (a, r) => { const s = getRecordSplit(r); return { smp: a.smp + s.smpCash, svk: a.svk + s.svkCash, add: a.add + s.addCash }; },
    { smp: 0, svk: 0, add: 0 },
  ), [cashRecords]);

  const upiTot = useMemo(() => upiRecords.reduce(
    (a, r) => { const s = getRecordSplit(r); return { smp: a.smp + s.smpUpi, svk: a.svk + s.svkUpi, add: a.add + s.addUpi }; },
    { smp: 0, svk: 0, add: 0 },
  ), [upiRecords]);

  useEffect(() => {
    function onKey(ev: KeyboardEvent) { if (ev.key === 'Escape') onClose(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function PaymentSection({
    sectionRecords,
    mode,
    totals,
  }: {
    sectionRecords: FeeRecord[];
    mode: 'CASH' | 'UPI';
    totals: { smp: number; svk: number; add: number };
  }) {
    const isCash  = mode === 'CASH';
    const hdrCls  = isCash ? 'bg-[#E3F6EC] text-[#0A7A4B]' : 'bg-[#E4F0FB] text-[#0B5E99]';
    const totBg   = isCash ? 'bg-emerald-100' : 'bg-blue-100';
    const totClr  = isCash ? 'text-green-700' : 'text-blue-700';
    const grand   = totals.smp + totals.svk + totals.add;
    const cell    = 'px-2 py-1.5 text-right text-[11px]';
    const hCell   = 'px-2 py-1.5 text-right font-semibold';

    if (sectionRecords.length === 0) {
      return (
        <div className={`rounded border px-4 py-3 text-xs text-gray-400 ${isCash ? 'border-emerald-200 bg-emerald-50/30' : 'border-blue-200 bg-blue-50/30'}`}>
          No {mode} payments on this day.
        </div>
      );
    }

    return (
      <div className="overflow-auto max-h-[186px] rounded-xl border border-[#CDE7E7] scroll-fee scroll-fee-h1">
        <table className="w-full text-[11px]">
          <thead className={`sticky top-0 z-10 ${hdrCls}`}>
            <tr>
              <th className="px-2 py-1.5 text-center font-semibold">Sl</th>
              <th className="px-2 py-1.5 text-left font-semibold min-w-[130px]">Student Name</th>
              <th className="px-2 py-1.5 text-left font-semibold">Reg No</th>
              <th className="px-2 py-1.5 text-center font-semibold">Yr / Course</th>
              <th className="px-2 py-1.5 text-left font-semibold border-l border-[#CDE7E7]">SMP Rpt</th>
              <th className="px-2 py-1.5 text-left font-semibold">SVK Rpt</th>
              <th className="px-2 py-1.5 text-left font-semibold">Add Rpt</th>
              <th className={`${hCell} border-l border-[#CDE7E7]`}>SMP</th>
              <th className={hCell}>SVK</th>
              <th className={hCell}>Add</th>
              <th className={`${hCell} border-l border-[#CDE7E7]`}>{isCash ? 'Cash Total' : 'UPI Total'}</th>
            </tr>
          </thead>
          <tbody>
            {sectionRecords.map((r, i) => {
              const s       = getRecordSplit(r);
              const smpAmt  = isCash ? s.smpCash : s.smpUpi;
              const svkAmt  = isCash ? s.svkCash : s.svkUpi;
              const addAmt  = isCash ? s.addCash : s.addUpi;
              const rowTot  = smpAmt + svkAmt + addAmt;
              const yShort  = r.year.split(' ')[0];
              return (
                <tr key={r.id} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                  <td className="px-2 py-1.5 text-center text-gray-400">{i + 1}</td>
                  <td className="px-2 py-1.5 font-medium truncate max-w-[160px]">{r.studentName}</td>
                  <td className="px-2 py-1.5 text-gray-500">{r.regNumber || '—'}</td>
                  <td className="px-2 py-1.5 text-center text-gray-500">{yShort} / {r.course}</td>
                  <td className="px-2 py-1.5 border-l border-[#E3F1F1] font-mono">{r.receiptNumber || '—'}</td>
                  <td className="px-2 py-1.5 text-gray-500 font-mono">{r.svkReceiptNumber || '—'}</td>
                  <td className="px-2 py-1.5 text-gray-500 font-mono">{r.additionalReceiptNumber || '—'}</td>
                  <td className={`${cell} border-l border-[#E3F1F1]`}>{smpAmt > 0 ? fmt(smpAmt) : '—'}</td>
                  <td className={cell}>{svkAmt > 0 ? fmt(svkAmt) : '—'}</td>
                  <td className={cell}>{addAmt > 0 ? fmt(addAmt) : '—'}</td>
                  <td className={`${cell} font-bold border-l border-[#E3F1F1]`}>{fmt(rowTot)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className={`sticky bottom-0 z-10 ${totBg} font-semibold border-t border-[#CDE7E7] text-[11px]`}>
            <tr>
              <td className="px-2 py-2 text-center text-gray-400">—</td>
              <td className="px-2 py-2" colSpan={6}>
                {sectionRecords.length} payment{sectionRecords.length !== 1 ? 's' : ''}
              </td>
              <td className={`px-2 py-2 text-right ${totClr} border-l border-[#CDE7E7]`}>{fmt(totals.smp)}</td>
              <td className={`px-2 py-2 text-right ${totClr}`}>{fmt(totals.svk)}</td>
              <td className={`px-2 py-2 text-right ${totClr}`}>{fmt(totals.add)}</td>
              <td className={`px-2 py-2 text-right ${totClr} border-l border-[#CDE7E7]`}>{fmt(grand)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[#0B2E30]/45" onClick={onClose} aria-hidden="true" />
      <div className="font-wp relative bg-white rounded-2xl border border-[#CDE7E7] shadow-2xl w-full max-w-5xl">
        {/* Header */}
        <div className="flex items-start justify-between px-5 py-4 border-b border-[#CDE7E7] bg-[#F2FAFA] rounded-t-2xl">
          <div>
            <h2 className="text-sm font-semibold text-[#0B6567]">Daily Collections — {day.dateLabel}</h2>
            <p className="text-[11px] text-gray-400 mt-0.5 flex flex-wrap gap-x-3">
              <span>{day.receiptCount} receipt{day.receiptCount !== 1 ? 's' : ''}</span>
              <span>·</span>
              <span>{day.studentCount} student{day.studentCount !== 1 ? 's' : ''}</span>
              <span>·</span>
              <span className="text-green-700 font-semibold">Cash: {fmt(day.cashTotal)}</span>
              <span>·</span>
              <span className="text-blue-700 font-semibold">UPI: {fmt(day.upiTotal)}</span>
              <span>·</span>
              <span className="font-semibold">Total: {fmt(day.dayTotal)}</span>
            </p>
          </div>
          <div className="ml-4 flex items-center gap-2 flex-shrink-0">
            <button
              onClick={() => exportDayBreakdownExcel(day, cashRecords, upiRecords)}
              className="px-3 py-1.5 rounded border border-gray-300 bg-white text-xs font-medium text-gray-600 hover:bg-gray-50 hover:border-gray-400 transition-colors"
            >
              Excel
            </button>
            <button
              onClick={onClose}
              className="text-gray-400 hover:text-gray-700 text-base font-bold leading-none transition-colors"
              aria-label="Close"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 uppercase tracking-wider">
                <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                Cash Payments
              </span>
              <span className="text-[10px] text-gray-400">
                {cashRecords.length} receipt{cashRecords.length !== 1 ? 's' : ''} &nbsp;·&nbsp;
                {fmt(cashTot.smp + cashTot.svk + cashTot.add)} total
              </span>
            </div>
            <PaymentSection sectionRecords={cashRecords} mode="CASH" totals={cashTot} />
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-700 uppercase tracking-wider">
                <span className="w-2 h-2 rounded-full bg-blue-500 inline-block" />
                UPI Payments
              </span>
              <span className="text-[10px] text-gray-400">
                {upiRecords.length} receipt{upiRecords.length !== 1 ? 's' : ''} &nbsp;·&nbsp;
                {fmt(upiTot.smp + upiTot.svk + upiTot.add)} total
              </span>
            </div>
            <PaymentSection sectionRecords={upiRecords} mode="UPI" totals={upiTot} />
          </div>
        </div>
      </div>
    </div>
  );
}

function DailyCollectionsTab({ feeRecords, academicYear, showAllYears }: { feeRecords: FeeRecord[]; academicYear: string; showAllYears: boolean }) {
  const [dateFrom,    setDateFrom]    = useState('');
  const [dateTo,      setDateTo]      = useState('');
  const [modeFilter,  setModeFilter]  = useState<'ALL' | 'CASH' | 'UPI'>('ALL');
  const [selectedDay, setSelectedDay] = useState<DayEntry | null>(null);

  const allDays = useMemo(() => buildDailyCollections(feeRecords), [feeRecords]);

  const filteredDays = useMemo(() => {
    let days = allDays;
    if (dateFrom)              days = days.filter((e) => e.dateKey >= dateFrom);
    if (dateTo)                days = days.filter((e) => e.dateKey <= dateTo);
    if (modeFilter === 'CASH') days = days.filter((e) => e.cashTotal > 0);
    if (modeFilter === 'UPI')  days = days.filter((e) => e.upiTotal  > 0);
    return days;
  }, [allDays, dateFrom, dateTo, modeFilter]);

  const totals = useMemo(
    () =>
      filteredDays.reduce(
        (a, e) => ({
          receiptCount: a.receiptCount + e.receiptCount,
          studentCount: a.studentCount + e.studentCount,
          smpCash:      a.smpCash      + e.smpCash,
          svkCash:      a.svkCash      + e.svkCash,
          addCash:      a.addCash      + e.addCash,
          cashTotal:    a.cashTotal    + e.cashTotal,
          smpUpi:       a.smpUpi       + e.smpUpi,
          svkUpi:       a.svkUpi       + e.svkUpi,
          addUpi:       a.addUpi       + e.addUpi,
          upiTotal:     a.upiTotal     + e.upiTotal,
          dayTotal:     a.dayTotal     + e.dayTotal,
        }),
        { receiptCount: 0, studentCount: 0, smpCash: 0, svkCash: 0, addCash: 0, cashTotal: 0, smpUpi: 0, svkUpi: 0, addUpi: 0, upiTotal: 0, dayTotal: 0 },
      ),
    [filteredDays],
  );

  const hasFilter = !!dateFrom || !!dateTo || modeFilter !== 'ALL';

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      {selectedDay && (
        <DayBreakdownModal
          day={selectedDay}
          records={feeRecords}
          onClose={() => setSelectedDay(null)}
        />
      )}

      {/* Summary strip + export */}
      <div className="shrink-0 flex flex-wrap items-center gap-2">
        <StatChipRow entries={[
          { label: 'Cash',     value: fmt(totals.cashTotal), color: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200' },
          { label: 'UPI',      value: fmt(totals.upiTotal),  color: 'text-blue-700',    bg: 'bg-blue-50',    border: 'border-blue-200'    },
          { label: 'Total',    value: fmt(totals.dayTotal),  color: 'text-gray-900',    bg: 'bg-gray-50',    border: 'border-[#CDE7E7]'    },
          { label: 'Receipts', value: totals.receiptCount,   color: 'text-purple-700',  bg: 'bg-purple-50',  border: 'border-purple-200'  },
        ]} />
        {showAllYears && (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-400 bg-amber-50 text-[10px] font-semibold text-amber-700">
            Incl. Prior Year Dues
          </span>
        )}
        <div className="ml-auto">
          <ExportBar onExcel={() => exportDailyCollectionsExcel(filteredDays, academicYear)} />
        </div>
      </div>

      {/* Filters */}
      <FilterPanel collapsible={false} hasActiveFilters={hasFilter} onClear={() => { setDateFrom(''); setDateTo(''); setModeFilter('ALL'); }}>
        <span className="text-xs text-gray-500 font-medium">From</span>
        <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={fs} />
        <span className="text-xs text-gray-500 font-medium">To</span>
        <input type="date" value={dateTo}   onChange={(e) => setDateTo(e.target.value)}   className={fs} />
        <select value={modeFilter} onChange={(e) => setModeFilter(e.target.value as 'ALL' | 'CASH' | 'UPI')} className={fs}>
          <option value="ALL">All Modes</option>
          <option value="CASH">Cash Only</option>
          <option value="UPI">UPI Only</option>
        </select>
      </FilterPanel>

      {/* Day-wise summary table — 13 columns */}
      <div className="flex-1 min-h-0 bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee scroll-fee-h2">
        <table className="w-full text-[11px]">
          <thead className={`sticky top-0 z-10 ${ACCENT}`}>
            <tr>
              <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Sl</th>
              <th className="px-2 py-1.5 font-semibold" rowSpan={2}>Date</th>
              <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Receipts</th>
              <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Students</th>
              <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={4}>Cash</th>
              <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={4}>UPI</th>
              <th className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7]" rowSpan={2}>Day Total</th>
            </tr>
            <tr>
              <th className="px-2 py-1 text-right font-semibold border-l border-[#CDE7E7]">SMP</th>
              <th className="px-2 py-1 text-right font-semibold">SVK</th>
              <th className="px-2 py-1 text-right font-semibold">Add</th>
              <th className="px-2 py-1 text-right font-semibold bg-[#E3F6EC] text-[#0A7A4B]">Total</th>
              <th className="px-2 py-1 text-right font-semibold border-l border-[#CDE7E7]">SMP</th>
              <th className="px-2 py-1 text-right font-semibold">SVK</th>
              <th className="px-2 py-1 text-right font-semibold">Add</th>
              <th className="px-2 py-1 text-right font-semibold bg-[#E4F0FB] text-[#0B5E99]">Total</th>
            </tr>
          </thead>
          <tbody>
            {filteredDays.map((e, i) => (
              <tr
                key={e.dateKey}
                onClick={() => setSelectedDay(e)}
                className={`cursor-pointer transition-colors hover:bg-emerald-50 ${i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}`}
              >
                <td className="px-2 py-1.5 text-center text-gray-400">{i + 1}</td>
                <td className="px-2 py-1.5 font-medium text-emerald-700 underline-offset-2 hover:underline">{e.dateLabel}</td>
                <td className="px-2 py-1.5 text-center text-gray-600">{e.receiptCount}</td>
                <td className="px-2 py-1.5 text-center text-gray-600">{e.studentCount}</td>
                <td className="px-2 py-1.5 text-right border-l border-[#E3F1F1] text-green-800">{e.smpCash > 0 ? fmt(e.smpCash) : '—'}</td>
                <td className="px-2 py-1.5 text-right text-green-800">{e.svkCash > 0 ? fmt(e.svkCash) : '—'}</td>
                <td className="px-2 py-1.5 text-right text-green-800">{e.addCash > 0 ? fmt(e.addCash) : '—'}</td>
                <td className="px-2 py-1.5 text-right font-semibold text-green-700 bg-green-50">{e.cashTotal > 0 ? fmt(e.cashTotal) : '—'}</td>
                <td className="px-2 py-1.5 text-right border-l border-[#E3F1F1] text-blue-800">{e.smpUpi > 0 ? fmt(e.smpUpi) : '—'}</td>
                <td className="px-2 py-1.5 text-right text-blue-800">{e.svkUpi > 0 ? fmt(e.svkUpi) : '—'}</td>
                <td className="px-2 py-1.5 text-right text-blue-800">{e.addUpi > 0 ? fmt(e.addUpi) : '—'}</td>
                <td className="px-2 py-1.5 text-right font-semibold text-blue-700 bg-blue-50">{e.upiTotal > 0 ? fmt(e.upiTotal) : '—'}</td>
                <td className="px-2 py-1.5 text-right font-bold border-l border-[#E3F1F1]">{fmt(e.dayTotal)}</td>
              </tr>
            ))}
            {filteredDays.length === 0 && (
              <tr>
                <td colSpan={13} className="px-3 py-6 text-center text-xs text-gray-400">
                  No collections found for the selected filters.
                </td>
              </tr>
            )}
          </tbody>
          {filteredDays.length > 0 && (
            <tfoot className={TFOOT}>
              <tr>
                <td className="px-2 py-2 text-center text-gray-400">—</td>
                <td className="px-2 py-2">Total — {filteredDays.length} day{filteredDays.length !== 1 ? 's' : ''}</td>
                <td className="px-2 py-2 text-center">{totals.receiptCount}</td>
                <td className="px-2 py-2 text-center">{totals.studentCount}</td>
                <td className="px-2 py-2 text-right border-l border-[#CDE7E7] text-green-800">{totals.smpCash > 0 ? fmt(totals.smpCash) : '—'}</td>
                <td className="px-2 py-2 text-right text-green-800">{totals.svkCash > 0 ? fmt(totals.svkCash) : '—'}</td>
                <td className="px-2 py-2 text-right text-green-800">{totals.addCash > 0 ? fmt(totals.addCash) : '—'}</td>
                <td className="px-2 py-2 text-right font-bold text-green-700">{fmt(totals.cashTotal)}</td>
                <td className="px-2 py-2 text-right border-l border-[#CDE7E7] text-blue-800">{totals.smpUpi > 0 ? fmt(totals.smpUpi) : '—'}</td>
                <td className="px-2 py-2 text-right text-blue-800">{totals.svkUpi > 0 ? fmt(totals.svkUpi) : '—'}</td>
                <td className="px-2 py-2 text-right text-blue-800">{totals.addUpi > 0 ? fmt(totals.addUpi) : '—'}</td>
                <td className="px-2 py-2 text-right font-bold text-blue-700">{fmt(totals.upiTotal)}</td>
                <td className="px-2 py-2 text-right font-bold border-l border-[#CDE7E7]">{fmt(totals.dayTotal)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

// ── Tab: Day Summary ──────────────────────────────────────────────────────────
async function exportDaySummaryExcel(entries: DayEntry[], academicYear: string): Promise<void> {
  await needXlsx();
  const header = [
    'Date', 'Students',
    'SMP Cash', 'SMP UPI',
    'SVK Cash', 'SVK UPI',
    'Add Cash', 'Add UPI',
    'Day Total',
  ];
  const dataRows = entries.map((e) => [
    e.dateLabel, e.studentCount,
    e.smpCash || null, e.smpUpi || null,
    e.svkCash || null, e.svkUpi || null,
    e.addCash || null, e.addUpi || null,
    e.dayTotal,
  ]);
  const tot = entries.reduce(
    (a, e) => ({
      studentCount: a.studentCount + e.studentCount,
      smpCash: a.smpCash + e.smpCash, smpUpi: a.smpUpi + e.smpUpi,
      svkCash: a.svkCash + e.svkCash, svkUpi: a.svkUpi + e.svkUpi,
      addCash: a.addCash + e.addCash, addUpi: a.addUpi + e.addUpi,
      dayTotal: a.dayTotal + e.dayTotal,
    }),
    { studentCount: 0, smpCash: 0, smpUpi: 0, svkCash: 0, svkUpi: 0, addCash: 0, addUpi: 0, dayTotal: 0 },
  );
  const totRow = [
    'TOTAL', tot.studentCount,
    tot.smpCash || null, tot.smpUpi || null,
    tot.svkCash || null, tot.svkUpi || null,
    tot.addCash || null, tot.addUpi || null,
    tot.dayTotal,
  ];
  const ws = XLSX.utils.aoa_to_sheet([header, ...dataRows, totRow]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Day Summary');
  XLSX.writeFile(wb, `Day_Summary_${academicYear}.xlsx`);
}

function DaySummaryTab({ feeRecords, academicYear, showAllYears }: { feeRecords: FeeRecord[]; academicYear: string; showAllYears: boolean }) {
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo,   setDateTo]   = useState('');

  const allDays = useMemo(() => buildDailyCollections(feeRecords), [feeRecords]);

  const filteredDays = useMemo(() => {
    let days = allDays;
    if (dateFrom) days = days.filter((e) => e.dateKey >= dateFrom);
    if (dateTo)   days = days.filter((e) => e.dateKey <= dateTo);
    return days;
  }, [allDays, dateFrom, dateTo]);

  const totals = useMemo(
    () =>
      filteredDays.reduce(
        (a, e) => ({
          studentCount: a.studentCount + e.studentCount,
          smpCash:  a.smpCash  + e.smpCash,  smpUpi:  a.smpUpi  + e.smpUpi,
          svkCash:  a.svkCash  + e.svkCash,  svkUpi:  a.svkUpi  + e.svkUpi,
          addCash:  a.addCash  + e.addCash,  addUpi:  a.addUpi  + e.addUpi,
          dayTotal: a.dayTotal + e.dayTotal,
        }),
        { studentCount: 0, smpCash: 0, smpUpi: 0, svkCash: 0, svkUpi: 0, addCash: 0, addUpi: 0, dayTotal: 0 },
      ),
    [filteredDays],
  );

  const hasFilter = !!dateFrom || !!dateTo;

  const n = (v: number) => (v > 0 ? fmt(v) : '—');

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      {/* Summary strip + export */}
      <div className="shrink-0 flex flex-wrap items-center gap-2">
        <StatChipRow entries={[
          { label: 'Cash',      value: fmt(totals.smpCash + totals.svkCash + totals.addCash), color: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200' },
          { label: 'UPI',       value: fmt(totals.smpUpi  + totals.svkUpi  + totals.addUpi),  color: 'text-blue-700',    bg: 'bg-blue-50',    border: 'border-blue-200'    },
          { label: 'Total',     value: fmt(totals.dayTotal),                                   color: 'text-gray-900',    bg: 'bg-gray-50',    border: 'border-[#CDE7E7]'    },
          { label: 'Days',      value: `${filteredDays.length} / ${allDays.length}`,            color: 'text-purple-700',  bg: 'bg-purple-50',  border: 'border-purple-200'  },
        ]} />
        {showAllYears && (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-400 bg-amber-50 text-[10px] font-semibold text-amber-700">
            Incl. Prior Year Dues
          </span>
        )}
        <div className="ml-auto">
          <ExportBar onExcel={() => exportDaySummaryExcel(filteredDays, academicYear)} />
        </div>
      </div>

      {/* Filters */}
      <FilterPanel collapsible={false} hasActiveFilters={hasFilter} onClear={() => { setDateFrom(''); setDateTo(''); }}>
        <span className="text-xs text-gray-500 font-medium">From</span>
        <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={fs} />
        <span className="text-xs text-gray-500 font-medium">To</span>
        <input type="date" value={dateTo}   onChange={(e) => setDateTo(e.target.value)}   className={fs} />
      </FilterPanel>

      {/* Table */}
      <div className="flex-1 min-h-0 bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee scroll-fee-h2">
        <table className="w-full text-[11px] whitespace-nowrap">
          <thead className={`sticky top-0 z-10 ${ACCENT}`}>
            <tr>
              <th className="px-3 py-2 text-left font-semibold" rowSpan={2}>Date</th>
              <th className="px-2 py-2 text-center font-semibold" rowSpan={2}>Students</th>
              <th className="px-2 py-2 text-center font-semibold border-l border-[#CDE7E7]" colSpan={2}>SMP</th>
              <th className="px-2 py-2 text-center font-semibold border-l border-[#CDE7E7]" colSpan={2}>SVK</th>
              <th className="px-2 py-2 text-center font-semibold border-l border-[#CDE7E7]" colSpan={2}>Additional</th>
              <th className="px-2 py-2 text-right font-semibold border-l border-[#CDE7E7]" rowSpan={2}>Day Total</th>
            </tr>
            <tr>
              <th className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7] bg-[#E3F6EC] text-[#0A7A4B]">Cash</th>
              <th className="px-2 py-1.5 text-right font-semibold bg-[#E4F0FB] text-[#0B5E99]">UPI</th>
              <th className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7] bg-[#E3F6EC] text-[#0A7A4B]">Cash</th>
              <th className="px-2 py-1.5 text-right font-semibold bg-[#E4F0FB] text-[#0B5E99]">UPI</th>
              <th className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7] bg-[#E3F6EC] text-[#0A7A4B]">Cash</th>
              <th className="px-2 py-1.5 text-right font-semibold bg-[#E4F0FB] text-[#0B5E99]">UPI</th>
            </tr>
          </thead>
          <tbody>
            {filteredDays.map((e, i) => (
              <tr key={e.dateKey} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                <td className="px-3 py-1.5 font-medium text-[#0B6567]">{e.dateLabel}</td>
                <td className="px-2 py-1.5 text-center text-gray-600">{e.studentCount}</td>
                <td className="px-2 py-1.5 text-right border-l border-[#E3F1F1] text-emerald-700">{n(e.smpCash)}</td>
                <td className="px-2 py-1.5 text-right text-blue-700">{n(e.smpUpi)}</td>
                <td className="px-2 py-1.5 text-right border-l border-[#E3F1F1] text-emerald-700">{n(e.svkCash)}</td>
                <td className="px-2 py-1.5 text-right text-blue-700">{n(e.svkUpi)}</td>
                <td className="px-2 py-1.5 text-right border-l border-[#E3F1F1] text-emerald-700">{n(e.addCash)}</td>
                <td className="px-2 py-1.5 text-right text-blue-700">{n(e.addUpi)}</td>
                <td className="px-2 py-1.5 text-right font-bold border-l border-[#E3F1F1]">{fmt(e.dayTotal)}</td>
              </tr>
            ))}
            {filteredDays.length === 0 && (
              <tr>
                <td colSpan={9} className="px-3 py-8 text-center text-xs text-gray-400">
                  No collections found{hasFilter ? ' for the selected date range' : ''}.
                </td>
              </tr>
            )}
          </tbody>
          {filteredDays.length > 0 && (
            <tfoot className={TFOOT}>
              <tr>
                <td className="px-3 py-2 text-gray-700">Total — {filteredDays.length} day{filteredDays.length !== 1 ? 's' : ''}</td>
                <td className="px-2 py-2 text-center text-gray-700">{totals.studentCount}</td>
                <td className="px-2 py-2 text-right border-l border-[#CDE7E7] text-emerald-700">{n(totals.smpCash)}</td>
                <td className="px-2 py-2 text-right text-blue-700">{n(totals.smpUpi)}</td>
                <td className="px-2 py-2 text-right border-l border-[#CDE7E7] text-emerald-700">{n(totals.svkCash)}</td>
                <td className="px-2 py-2 text-right text-blue-700">{n(totals.svkUpi)}</td>
                <td className="px-2 py-2 text-right border-l border-[#CDE7E7] text-emerald-700">{n(totals.addCash)}</td>
                <td className="px-2 py-2 text-right text-blue-700">{n(totals.addUpi)}</td>
                <td className="px-2 py-2 text-right border-l border-[#CDE7E7] text-gray-900">{fmt(totals.dayTotal)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

// ── Tab: Datewise Consolidated Headwise ───────────────────────────────────────
function DatewiseHeadwiseTab({ feeRecords, academicYear, fp, showAllYears }: { feeRecords: FeeRecord[]; academicYear: string; fp: CommonFilterProps; showAllYears: boolean }) {
  const entries: DatewiseHeadwiseEntry[] = useMemo(() => buildDatewiseHeadwise(feeRecords), [feeRecords]);

  const grandHeads = useMemo(() => {
    const totals = {} as Record<string, number>;
    for (const { key } of SMP_FEE_HEADS) totals[key] = 0;
    for (const e of entries) {
      for (const { key } of SMP_FEE_HEADS) totals[key] += e.heads[key];
    }
    return totals;
  }, [entries]);

  const grandTotal = useMemo(
    () => SMP_FEE_HEADS.reduce((s, { key }) => s + grandHeads[key], 0),
    [grandHeads],
  );

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      <div className="shrink-0">
        <CommonFilters collapsible={false} fp={fp} extra={
          <>
            <span className="text-xs text-gray-500">{entries.length} day{entries.length !== 1 ? 's' : ''}</span>
            {grandTotal > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[#0F8B8D]/30 bg-[#DDF0F0]/50 text-xs font-semibold text-[#0B6567]">
                {fmt(grandTotal)}
              </span>
            )}
            {showAllYears && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-amber-400 bg-amber-50 text-[10px] font-semibold text-amber-700">
                Incl. Prior Dues
              </span>
            )}
            <ExportBar
              onPdf={() => void reportPdf().then((m) => m.exportDatewiseHeadwisePdf(entries, academicYear))}
              onExcel={() => void reportExcel().then((m) => m.exportDatewiseHeadwiseExcel(entries, academicYear))}
            />
          </>
        } />
      </div>
      <div className="flex-1 min-h-0 bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee scroll-fee-h1">
        <table className="w-full text-[11px] whitespace-nowrap">
          <thead className={`sticky top-0 z-10 ${ACCENT}`}>
            <tr>
              <th className="px-2 py-1.5 text-left font-semibold">Date</th>
              {SMP_FEE_HEADS.map(({ key, label }) => (
                <th key={key} className="px-2 py-1.5 text-right font-semibold">{label}</th>
              ))}
              <th className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7]">Total</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e, i) => (
              <tr key={e.dateKey} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                <td className="px-2 py-1.5 font-medium text-[#0B6567]">{e.dateLabel}</td>
                {SMP_FEE_HEADS.map(({ key }) => (
                  <td key={key} className="px-2 py-1.5 text-right">
                    {e.heads[key] > 0 ? fmt(e.heads[key]) : '—'}
                  </td>
                ))}
                <td className="px-2 py-1.5 text-right font-bold border-l border-[#E3F1F1]">{fmt(e.total)}</td>
              </tr>
            ))}
            {entries.length === 0 && (
              <tr>
                <td colSpan={SMP_FEE_HEADS.length + 2} className="px-3 py-6 text-center text-xs text-gray-400">
                  No fee records found.
                </td>
              </tr>
            )}
          </tbody>
          {entries.length > 0 && (
            <tfoot className={TFOOT}>
              <tr>
                <td className="px-2 py-2">Total</td>
                {SMP_FEE_HEADS.map(({ key }) => (
                  <td key={key} className="px-2 py-2 text-right">{fmt(grandHeads[key])}</td>
                ))}
                <td className="px-2 py-2 text-right border-l border-[#CDE7E7]">{fmt(grandTotal)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

// ── Tab: Bank Remittance ──────────────────────────────────────────────────────

const AIDED_COURSES_SET = new Set<Course>(['CE', 'ME', 'EC', 'CS']);

interface RemittanceSummary {
  smpCash: number; smpPay: number;
  svkCash: number; svkPay: number;
  rcCash:  number; rcPay:  number;
  insCash: number; insPay: number;
}

function buildRemittanceSummaries(
  records: FeeRecord[],
  dateFrom?: string,
  dateTo?: string,
): { aided: RemittanceSummary; unaided: RemittanceSummary } {
  const aided:   RemittanceSummary = { smpCash:0, smpPay:0, svkCash:0, svkPay:0, rcCash:0, rcPay:0, insCash:0, insPay:0 };
  const unaided: RemittanceSummary = { smpCash:0, smpPay:0, svkCash:0, svkPay:0, rcCash:0, rcPay:0, insCash:0, insPay:0 };

  for (const r of records) {
    const d = r.date.slice(0, 10);
    if (dateFrom && d < dateFrom) continue;
    if (dateTo   && d > dateTo)   continue;

    const bucket  = AIDED_COURSES_SET.has(r.course) ? aided : unaided;
    const smpMode = r.smpPaymentMode        ?? r.paymentMode;
    const svkMode = r.svkPaymentMode        ?? r.paymentMode;
    const addMode = r.additionalPaymentMode ?? r.paymentMode;

    // SMP
    const smpAmt = SMP_FEE_HEADS.reduce((s, { key }) => s + r.smp[key], 0);
    bucket.smpCash += smpMode === 'CASH' ? smpAmt : smpMode === 'SPLIT' ? (r.smpSplit?.cash ?? 0) : 0;
    bucket.smpPay  += smpMode === 'UPI'  ? smpAmt : smpMode === 'SPLIT' ? (r.smpSplit?.upi  ?? 0) : 0;

    // SVK
    bucket.svkCash += svkMode === 'CASH' ? r.svk : svkMode === 'SPLIT' ? (r.svkSplit?.cash ?? 0) : 0;
    bucket.svkPay  += svkMode === 'UPI'  ? r.svk : svkMode === 'SPLIT' ? (r.svkSplit?.upi  ?? 0) : 0;

    // Additional heads — Red Cross & Insurance (pro-rated for SPLIT mode)
    const totalAdd = r.additionalPaid.reduce((s, h) => s + h.amount, 0);
    if (totalAdd > 0) {
      const splitCash = addMode === 'SPLIT' ? (r.additionalSplit?.cash ?? 0) : 0;
      const splitUpi  = addMode === 'SPLIT' ? (r.additionalSplit?.upi  ?? 0) : 0;
      for (const head of r.additionalPaid) {
        const lbl   = head.label.toLowerCase();
        const ratio = head.amount / totalAdd;
        const cash  = addMode === 'CASH' ? head.amount : addMode === 'SPLIT' ? Math.round(splitCash * ratio) : 0;
        const pay   = addMode === 'UPI'  ? head.amount : addMode === 'SPLIT' ? Math.round(splitUpi  * ratio) : 0;
        if (lbl.includes('red cross') || lbl.includes('redcross')) { bucket.rcCash  += cash; bucket.rcPay  += pay; }
        else if (lbl.includes('insur'))                            { bucket.insCash += cash; bucket.insPay += pay; }
      }
    }
  }

  return { aided, unaided };
}

function BankRemittanceTable({
  aided, unaided, label,
}: {
  aided: RemittanceSummary;
  unaided: RemittanceSummary;
  label?: string;
}) {
  const rows = [
    { name: 'SMP',       aidedCash: aided.smpCash, aidedPay: aided.smpPay, unaidedCash: unaided.smpCash, unaidedPay: unaided.smpPay },
    { name: 'SVK',       aidedCash: aided.svkCash, aidedPay: aided.svkPay, unaidedCash: unaided.svkCash, unaidedPay: unaided.svkPay },
    { name: 'Red Cross', aidedCash: aided.rcCash,  aidedPay: aided.rcPay,  unaidedCash: unaided.rcCash,  unaidedPay: unaided.rcPay  },
    { name: 'Insurance', aidedCash: aided.insCash, aidedPay: aided.insPay, unaidedCash: unaided.insCash, unaidedPay: unaided.insPay },
  ];

  const totAidedCash   = rows.reduce((s, r) => s + r.aidedCash,   0);
  const totAidedPay    = rows.reduce((s, r) => s + r.aidedPay,    0);
  const totUnaidedCash = rows.reduce((s, r) => s + r.unaidedCash, 0);
  const totUnaidedPay  = rows.reduce((s, r) => s + r.unaidedPay,  0);
  const grandTotal     = totAidedCash + totAidedPay + totUnaidedCash + totUnaidedPay;

  const cell = 'px-4 py-2.5 text-sm';

  return (
    <div className="rounded-xl border border-[#CDE7E7] overflow-hidden">
      {label && (
        <div className="px-4 py-2 bg-gray-100 border-b border-[#CDE7E7]">
          <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">{label}</span>
        </div>
      )}
      <table className="w-full text-sm">
        <thead className={`${ACCENT}`}>
          <tr>
            <th className="px-4 py-2 text-left font-semibold" rowSpan={2}>Fee Head</th>
            <th className="px-4 py-2 text-center font-semibold border-l border-[#CDE7E7] bg-[#DDF0F0] text-[#0B6567]" colSpan={2}>Aided</th>
            <th className="px-4 py-2 text-center font-semibold border-l border-[#CDE7E7] bg-[#EEF1F5] text-[#3A4250]" colSpan={2}>Unaided</th>
            <th className="px-4 py-2 text-right font-semibold border-l border-[#CDE7E7]" rowSpan={2}>Total</th>
          </tr>
          <tr>
            <th className="px-4 py-1.5 text-right text-xs font-semibold border-l border-[#CDE7E7] bg-[#E6F4F4] text-[#0B6567]">Cash</th>
            <th className="px-4 py-1.5 text-right text-xs font-semibold bg-[#E6F4F4] text-[#0B6567]">Pay</th>
            <th className="px-4 py-1.5 text-right text-xs font-semibold border-l border-[#CDE7E7] bg-[#F3F5F8] text-[#3A4250]">Cash</th>
            <th className="px-4 py-1.5 text-right text-xs font-semibold bg-[#F3F5F8] text-[#3A4250]">Pay</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EEF6F6]">
          {rows.map((row, i) => {
            const rowTotal = row.aidedCash + row.aidedPay + row.unaidedCash + row.unaidedPay;
            return (
              <tr key={row.name} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                <td className={`${cell} font-semibold text-gray-700`}>{row.name}</td>
                <td className={`${cell} text-right border-l border-[#E3F1F1] ${row.aidedCash > 0 ? 'text-emerald-700 font-medium' : 'text-gray-300'}`}>{row.aidedCash > 0 ? fmt(row.aidedCash) : '—'}</td>
                <td className={`${cell} text-right ${row.aidedPay > 0 ? 'text-blue-700 font-medium' : 'text-gray-300'}`}>{row.aidedPay > 0 ? fmt(row.aidedPay) : '—'}</td>
                <td className={`${cell} text-right border-l border-[#E3F1F1] ${row.unaidedCash > 0 ? 'text-emerald-700 font-medium' : 'text-gray-300'}`}>{row.unaidedCash > 0 ? fmt(row.unaidedCash) : '—'}</td>
                <td className={`${cell} text-right ${row.unaidedPay > 0 ? 'text-blue-700 font-medium' : 'text-gray-300'}`}>{row.unaidedPay > 0 ? fmt(row.unaidedPay) : '—'}</td>
                <td className={`${cell} text-right font-bold border-l border-[#E3F1F1] text-gray-800`}>{rowTotal > 0 ? fmt(rowTotal) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[#0B6567]">
          <tr>
            <td className="px-4 py-2.5 font-bold">Total</td>
            <td className={`px-4 py-2.5 text-right border-l border-[#CDE7E7] ${totAidedCash > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{totAidedCash > 0 ? fmt(totAidedCash) : '—'}</td>
            <td className={`px-4 py-2.5 text-right ${totAidedPay > 0 ? 'text-blue-700' : 'text-gray-300'}`}>{totAidedPay > 0 ? fmt(totAidedPay) : '—'}</td>
            <td className={`px-4 py-2.5 text-right border-l border-[#CDE7E7] ${totUnaidedCash > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{totUnaidedCash > 0 ? fmt(totUnaidedCash) : '—'}</td>
            <td className={`px-4 py-2.5 text-right ${totUnaidedPay > 0 ? 'text-blue-700' : 'text-gray-300'}`}>{totUnaidedPay > 0 ? fmt(totUnaidedPay) : '—'}</td>
            <td className="px-4 py-2.5 text-right border-l border-[#CDE7E7] text-gray-900">{fmt(grandTotal)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function totalAbstractCash(aided: RemittanceSummary, unaided: RemittanceSummary): number {
  return aided.smpCash + aided.svkCash + aided.rcCash + aided.insCash
    + unaided.smpCash + unaided.svkCash + unaided.rcCash + unaided.insCash;
}

function totalAbstractUpi(aided: RemittanceSummary, unaided: RemittanceSummary): number {
  return aided.smpPay + aided.svkPay + aided.rcPay + aided.insPay
    + unaided.smpPay + unaided.svkPay + unaided.rcPay + unaided.insPay;
}

async function exportRemittanceAbstractPdf(
  aided: RemittanceSummary, unaided: RemittanceSummary, label: string, academicYear: string,
  counts?: Record<number, string>,
): Promise<void> {
  await needPdf();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const MARGIN = 12;

  const dateStr = (() => {
    const d = new Date();
    return `${String(d.getDate()).padStart(2,'0')}-${d.toLocaleString('en-US',{month:'short'})}-${String(d.getFullYear()).slice(2)}`;
  })();

  const HEAD: [number,number,number] = [55, 65, 81];
  const WHITE: [number,number,number] = [255,255,255];
  const NEAR_BLACK: [number,number,number] = [25,25,25];
  const GRID: [number,number,number] = [210,215,220];

  const headStyles = { fillColor: HEAD, textColor: WHITE, fontStyle: 'bold' as const, fontSize: 9, cellPadding: { top:2.5, right:3, bottom:2.5, left:3 }, lineWidth: 0 };
  const bodyStyles = { fontSize: 9, cellPadding: { top:2.5, right:3, bottom:2.5, left:3 }, fillColor: WHITE, textColor: NEAR_BLACK, lineColor: GRID, lineWidth: 0.18 };

  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...NEAR_BLACK);
  doc.text('Fee Remittance Abstract', W / 2, 14, { align: 'center' });
  doc.setFontSize(9); doc.text(`${label} — ${academicYear}`, W / 2, 20, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(120,120,120);
  doc.text(`Generated: ${dateStr}`, W / 2, 25, { align: 'center' });
  doc.setTextColor(...NEAR_BLACK);

  const fmtN = (v: number) => v > 0 ? numPdf(v) : '-';

  const rows: [string, number, number][] = [
    ['SMP Cash', aided.smpCash, unaided.smpCash],
    ['SMP Pay',  aided.smpPay,  unaided.smpPay],
    ['SVK Cash', aided.svkCash, unaided.svkCash],
    ['SVK Pay',  aided.svkPay,  unaided.svkPay],
    ['RC Cash',  aided.rcCash,  unaided.rcCash],
    ['RC Pay',   aided.rcPay,   unaided.rcPay],
    ['Ins Cash', aided.insCash, unaided.insCash],
    ['Ins Pay',  aided.insPay,  unaided.insPay],
  ];
  const totAided   = rows.reduce((s, r) => s + r[1], 0);
  const totUnaided = rows.reduce((s, r) => s + r[2], 0);
  const body = rows.map(([name, a, u]) => [name, fmtN(a), fmtN(u), fmtN(a + u)]);
  body.push(['Total', fmtN(totAided), fmtN(totUnaided), fmtN(totAided + totUnaided)]);

  autoTable(doc, {
    startY: 30, margin: { left: MARGIN, right: MARGIN },
    head: [['', 'Aided', 'Unaided', 'Total']],
    body,
    headStyles,
    bodyStyles,
    alternateRowStyles: { fillColor: WHITE },
    columnStyles: {
      0: { cellWidth: 32 },
      1: { halign: 'right' }, 2: { halign: 'right' },
      3: { halign: 'right', fontStyle: 'bold' },
    },
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === body.length - 1) {
        data.cell.styles.fillColor = HEAD;
        data.cell.styles.textColor = WHITE;
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  const afterTable = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  const cashTotal = totalAbstractCash(aided, unaided);
  const upiTotal  = totalAbstractUpi(aided, unaided);
  const boxGap    = 4;
  const boxW      = (W - MARGIN * 2 - boxGap) / 2;

  doc.setDrawColor(...GRID);
  doc.setFillColor(236, 253, 245);
  doc.roundedRect(MARGIN, afterTable, boxW, 12, 1.5, 1.5, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(6, 95, 70);
  doc.text('Total Cash', MARGIN + 4, afterTable + 7.5);
  doc.text(`₹${numPdf(cashTotal)}`, MARGIN + boxW - 4, afterTable + 7.5, { align: 'right' });

  doc.setFillColor(239, 246, 255);
  doc.roundedRect(MARGIN + boxW + boxGap, afterTable, boxW, 12, 1.5, 1.5, 'F');
  doc.setTextColor(29, 78, 216);
  doc.text('Total UPI', MARGIN + boxW + boxGap + 4, afterTable + 7.5);
  doc.text(`₹${numPdf(upiTotal)}`, W - MARGIN - 4, afterTable + 7.5, { align: 'right' });
  doc.setTextColor(...NEAR_BLACK);

  // ── Denomination Calculator — appended below the Abstract, when counts were entered ──
  const denomTotal = counts ? DENOMINATIONS.reduce((s, d) => s + d * (Number(counts[d]) || 0), 0) : 0;
  if (counts && denomTotal > 0) {
    let y = afterTable + 16;
    if (y > H - 40) { doc.addPage(); y = 16; }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(...NEAR_BLACK);
    doc.text('Denomination Calculator', MARGIN, y);
    y += 3;

    const denomBody = DENOMINATIONS
      .filter((d) => (Number(counts[d]) || 0) > 0)
      .map((d) => {
        const count = Number(counts[d]) || 0;
        return [`Rs.${d}${d <= 2 ? ' coin' : ''}`, String(count), fmtN(d * count)];
      });
    const matched = denomTotal - cashTotal;
    denomBody.push(['Total Cash', '', fmtN(denomTotal)]);
    denomBody.push(['Target (Abstract Cash)', '', fmtN(cashTotal)]);
    denomBody.push([
      matched === 0 ? 'Exactly Matched' : matched > 0 ? `Excess of ${fmtN(matched)}` : `Shortage of ${fmtN(Math.abs(matched))}`,
      '', '',
    ]);

    autoTable(doc, {
      startY: y,
      margin: { left: MARGIN, right: MARGIN },
      head: [['Denomination', 'Count', 'Amount']],
      body: denomBody,
      headStyles,
      bodyStyles,
      alternateRowStyles: { fillColor: WHITE },
      columnStyles: { 0: { cellWidth: 40 }, 1: { halign: 'right' }, 2: { halign: 'right' } },
      didParseCell(data) {
        if (data.section === 'body' && data.row.index >= denomBody.length - 3) {
          data.cell.styles.fontStyle = 'bold';
        }
      },
    });
  }

  doc.setFont('helvetica','normal'); doc.setFontSize(6.5); doc.setTextColor(160,160,160);
  doc.text(`Fee Remittance Abstract ${academicYear}`, MARGIN, H - 6);

  doc.save(`Remittance_Abstract_${label.replace(/[^a-zA-Z0-9]/g,'_')}_${academicYear}.pdf`);
}

function RemittanceAbstractTable({
  aided, unaided, label, onPrint,
}: {
  aided: RemittanceSummary;
  unaided: RemittanceSummary;
  label?: string;
  onPrint?: () => void;
}) {
  type AbstractRow = { name: string; aided: number; unaided: number; mode: 'cash' | 'pay' };
  const groups: AbstractRow[][] = [
    [
      { name: 'SMP Cash', aided: aided.smpCash, unaided: unaided.smpCash, mode: 'cash' },
      { name: 'SMP Pay',  aided: aided.smpPay,  unaided: unaided.smpPay,  mode: 'pay'  },
    ],
    [
      { name: 'SVK Cash', aided: aided.svkCash, unaided: unaided.svkCash, mode: 'cash' },
      { name: 'SVK Pay',  aided: aided.svkPay,  unaided: unaided.svkPay,  mode: 'pay'  },
    ],
    [
      { name: 'RC Cash', aided: aided.rcCash, unaided: unaided.rcCash, mode: 'cash' },
      { name: 'RC Pay',  aided: aided.rcPay,  unaided: unaided.rcPay,  mode: 'pay'  },
    ],
    [
      { name: 'Ins Cash', aided: aided.insCash, unaided: unaided.insCash, mode: 'cash' },
      { name: 'Ins Pay',  aided: aided.insPay,  unaided: unaided.insPay,  mode: 'pay'  },
    ],
  ];

  const rows = groups.flat();
  const totAided   = rows.reduce((s, r) => s + r.aided,   0);
  const totUnaided = rows.reduce((s, r) => s + r.unaided, 0);
  const grandTotal = totAided + totUnaided;

  const cashRows = rows.filter((r) => r.mode === 'cash');
  const upiRows  = rows.filter((r) => r.mode === 'pay');
  const aidedCash   = cashRows.reduce((s, r) => s + r.aided,   0);
  const unaidedCash = cashRows.reduce((s, r) => s + r.unaided, 0);
  const aidedUpi    = upiRows.reduce((s, r) => s + r.aided,   0);
  const unaidedUpi  = upiRows.reduce((s, r) => s + r.unaided, 0);

  const cell = 'px-3 py-1.5 text-sm';

  return (
    <div className="rounded-xl border border-[#CDE7E7] overflow-hidden w-full flex flex-col">
      {label && (
        <div className="px-3 py-1.5 bg-gray-100 border-b border-[#CDE7E7] flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">{label}</span>
          {onPrint && (
            <button
              onClick={onPrint}
              className="flex items-center gap-1 rounded-full border border-gray-300 bg-white px-2.5 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-50 hover:border-gray-400 transition-colors whitespace-nowrap shadow-sm"
            >
              Print PDF
            </button>
          )}
        </div>
      )}
      <table className="w-full text-sm">
        <thead className={`${ACCENT}`}>
          <tr>
            <th className="px-3 py-1.5 text-left font-semibold"></th>
            <th className="px-3 py-1.5 text-right font-semibold border-l border-[#CDE7E7] bg-[#DDF0F0] text-[#0B6567]">Aided</th>
            <th className="px-3 py-1.5 text-right font-semibold border-l border-[#CDE7E7] bg-[#EEF1F5] text-[#3A4250]">Unaided</th>
            <th className="px-3 py-1.5 text-right font-semibold border-l border-[#CDE7E7]">Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EEF6F6]">
          {groups.map((group, gi) => (
            <Fragment key={group[0]!.name}>
              {group.map((row) => {
                const rowTotal = row.aided + row.unaided;
                return (
                  <tr key={row.name} className={gi % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                    <td className={`${cell} font-semibold text-gray-700`}>{row.name}</td>
                    <td className={`${cell} text-right border-l border-[#E3F1F1] ${row.aided   > 0 ? (row.mode === 'cash' ? 'text-emerald-700' : 'text-blue-700') + ' font-medium' : 'text-gray-300'}`}>{row.aided   > 0 ? fmt(row.aided)   : '—'}</td>
                    <td className={`${cell} text-right border-l border-[#E3F1F1] ${row.unaided > 0 ? (row.mode === 'cash' ? 'text-emerald-700' : 'text-blue-700') + ' font-medium' : 'text-gray-300'}`}>{row.unaided > 0 ? fmt(row.unaided) : '—'}</td>
                    <td className={`${cell} text-right font-bold border-l border-[#E3F1F1] text-gray-800`}>{rowTotal > 0 ? fmt(rowTotal) : '—'}</td>
                  </tr>
                );
              })}
            </Fragment>
          ))}
        </tbody>
        <tfoot className="bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[#0B6567]">
          <tr>
            <td className="px-3 py-2">Total</td>
            <td className={`px-3 py-2 text-right border-l border-[#CDE7E7] ${totAided   > 0 ? 'text-gray-900' : 'text-gray-300'}`}>{totAided   > 0 ? fmt(totAided)   : '—'}</td>
            <td className={`px-3 py-2 text-right border-l border-[#CDE7E7] ${totUnaided > 0 ? 'text-gray-900' : 'text-gray-300'}`}>{totUnaided > 0 ? fmt(totUnaided) : '—'}</td>
            <td className="px-3 py-2 text-right border-l border-[#CDE7E7] text-gray-900">{fmt(grandTotal)}</td>
          </tr>
          <tr className="border-t border-[#CDE7E7]">
            <td className="px-3 py-2 text-emerald-700">Total Cash</td>
            <td className={`px-3 py-2 text-right border-l border-[#CDE7E7] ${aidedCash   > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{aidedCash   > 0 ? fmt(aidedCash)   : '—'}</td>
            <td className={`px-3 py-2 text-right border-l border-[#CDE7E7] ${unaidedCash > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{unaidedCash > 0 ? fmt(unaidedCash) : '—'}</td>
            <td className="px-3 py-2 text-right border-l border-[#CDE7E7] text-emerald-700">{fmt(aidedCash + unaidedCash)}</td>
          </tr>
          <tr className="border-t border-[#CDE7E7]">
            <td className="px-3 py-2 text-blue-700">Total UPI</td>
            <td className={`px-3 py-2 text-right border-l border-[#CDE7E7] ${aidedUpi   > 0 ? 'text-blue-700' : 'text-gray-300'}`}>{aidedUpi   > 0 ? fmt(aidedUpi)   : '—'}</td>
            <td className={`px-3 py-2 text-right border-l border-[#CDE7E7] ${unaidedUpi > 0 ? 'text-blue-700' : 'text-gray-300'}`}>{unaidedUpi > 0 ? fmt(unaidedUpi) : '—'}</td>
            <td className="px-3 py-2 text-right border-l border-[#CDE7E7] text-blue-700">{fmt(aidedUpi + unaidedUpi)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

const DENOMINATIONS = [500, 200, 100, 50, 20, 10, 5, 2, 1] as const;

function denomStatusText(saving?: boolean, dirty?: boolean, savedAt?: string | null): string {
  if (saving) return 'Saving...';
  if (dirty) return 'Unsaved';
  if (savedAt) return `Saved ${new Date(savedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short' })}`;
  return '';
}

function DenominationCalculator({
  counts, onCountsChange, targetCash, label,
  onSave, saving, dirty, savedAt, error,
}: {
  counts: Record<number, string>;
  onCountsChange: (next: Record<number, string>) => void;
  targetCash: number;
  label?: string;
  onSave?: () => void;
  saving?: boolean;
  dirty?: boolean;
  savedAt?: string | null;
  error?: string;
}) {
  const total   = DENOMINATIONS.reduce((s, d) => s + d * (Number(counts[d]) || 0), 0);
  const matched = total - targetCash;

  const handleChange = (d: number, v: string) => {
    if (v !== '' && !/^\d*$/.test(v)) return;
    onCountsChange({ ...counts, [d]: v });
  };

  const handleReset = () => onCountsChange({});

  const cell = 'px-3 py-1 text-sm';

  return (
    <div className="rounded-xl border border-[#CDE7E7] overflow-hidden w-full flex flex-col">
      {label && (
        <div className="px-3 py-1.5 bg-gray-100 border-b border-[#CDE7E7] flex items-center gap-2">
          <span className="text-xs font-bold text-gray-500 uppercase tracking-wider truncate shrink-0">{label}</span>
          <div className="flex items-center gap-1.5 ml-auto min-w-0">
            {onSave && (
              <span className="text-[10px] text-gray-400 truncate max-w-[85px]" title={denomStatusText(saving, dirty, savedAt)}>
                {denomStatusText(saving, dirty, savedAt)}
              </span>
            )}
            {onSave && (
              <button
                onClick={onSave}
                disabled={saving || !dirty}
                className="shrink-0 flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 hover:border-emerald-400 transition-colors whitespace-nowrap shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {saving ? "Saving..." : "Save"}
              </button>
            )}
            <button
              onClick={handleReset}
              className="shrink-0 flex items-center gap-1 rounded-full border border-gray-300 bg-white px-2.5 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-50 hover:border-gray-400 transition-colors whitespace-nowrap shadow-sm"
            >
              Reset
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="px-3 py-1 text-[10px] text-red-600 bg-red-50 border-b border-red-100">{error}</p>
      )}
      <table className="w-full text-sm">
        <thead className={`${ACCENT}`}>
          <tr>
            <th className="px-3 py-1.5 text-left font-semibold">Denomination</th>
            <th className="px-3 py-1.5 text-right font-semibold border-l border-[#CDE7E7]">Count</th>
            <th className="px-3 py-1.5 text-right font-semibold border-l border-[#CDE7E7]">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EEF6F6]">
          {DENOMINATIONS.map((d, i) => {
            const count  = Number(counts[d]) || 0;
            const amount = d * count;
            return (
              <tr key={d} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                <td className={`${cell} font-semibold text-gray-700`}>₹{d}{d <= 2 ? ' coin' : ''}</td>
                <td className={`${cell} text-right border-l border-[#E3F1F1]`}>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={counts[d] ?? ''}
                    onChange={(e) => handleChange(d, e.target.value)}
                    placeholder="0"
                    className="w-14 text-right border border-[#CDE7E7] rounded px-1.5 py-0 text-sm leading-5 focus:outline-none focus:ring-1 focus:ring-[#0F8B8D]"
                  />
                </td>
                <td className={`${cell} text-right border-l border-[#E3F1F1] font-medium ${amount > 0 ? 'text-gray-800' : 'text-gray-300'}`}>{amount > 0 ? fmt(amount) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[#0B6567]">
          <tr>
            <td className="px-3 py-2" colSpan={2}>Total Cash</td>
            <td className="px-3 py-2 text-right border-l border-[#CDE7E7] text-gray-900">{fmt(total)}</td>
          </tr>
          <tr className="border-t border-[#CDE7E7]">
            <td className="px-3 py-2 text-gray-500 font-medium" colSpan={2}>Target</td>
            <td className="px-3 py-2 text-right border-l border-[#CDE7E7] text-gray-700">{fmt(targetCash)}</td>
          </tr>
          <tr className="border-t border-[#CDE7E7]">
            <td
              colSpan={3}
              className={`px-3 py-2 text-center ${
                matched === 0 ? 'text-emerald-700' :
                matched > 0   ? 'text-amber-700' :
                                 'text-red-700'
              }`}
            >
              {matched === 0
                ? 'Exactly Matched'
                : matched > 0
                  ? `Excess of ${fmt(matched)}`
                  : `Shortage of ${fmt(Math.abs(matched))}`}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

interface DenomAllocationRow {
  name: string;
  amount: number;
  shortfall: number;
  alloc: Record<number, number>;
}

// Greedily allocates the physical note/coin inventory (`counts`) across `targets` in the given
// order, largest denomination first. Any amount a head can't be covered for (inventory already
// spent on earlier, higher-priority heads) becomes that row's shortfall — this makes the result
// order-dependent and approximate by design, which matches how staff would physically hand out bundles.
function allocateDenominations(
  targets: { name: string; amount: number }[],
  counts: Record<number, string>,
): { rows: DenomAllocationRow[]; remaining: Record<number, number> } {
  const available: Record<number, number> = {};
  for (const d of DENOMINATIONS) available[d] = Number(counts[d]) || 0;

  const rows = targets.map((t) => {
    let remainingAmt = t.amount;
    const alloc: Record<number, number> = {};
    for (const d of DENOMINATIONS) {
      const need = Math.floor(remainingAmt / d);
      const take = Math.min(need, available[d]);
      alloc[d] = take;
      available[d] -= take;
      remainingAmt -= take * d;
    }
    return { name: t.name, amount: t.amount, shortfall: remainingAmt, alloc };
  });

  return { rows, remaining: available };
}

function DenominationAllocationTable({
  aided, unaided, counts, label,
}: {
  aided: RemittanceSummary;
  unaided: RemittanceSummary;
  counts: Record<number, string>;
  label?: string;
}) {
  const targets = [
    { name: 'SMP Cash (Aided)',   amount: aided.smpCash },
    { name: 'SMP Cash (Unaided)', amount: unaided.smpCash },
    { name: 'SVK Cash (Aided)',   amount: aided.svkCash },
    { name: 'SVK Cash (Unaided)', amount: unaided.svkCash },
    { name: 'RC Cash (Aided)',    amount: aided.rcCash },
    { name: 'RC Cash (Unaided)',  amount: unaided.rcCash },
    { name: 'Ins Cash (Aided)',   amount: aided.insCash },
    { name: 'Ins Cash (Unaided)', amount: unaided.insCash },
  ];
  const { rows } = allocateDenominations(targets, counts);

  const [idx, setIdx] = useState(0);
  const current = rows[Math.min(idx, rows.length - 1)]!;
  const allocated = current.amount - current.shortfall;

  const cell = 'px-3 py-1 text-sm';

  return (
    <div className="rounded-xl border border-[#CDE7E7] overflow-hidden w-full flex flex-col">
      {label && (
        <div className="px-3 py-1.5 bg-gray-100 border-b border-[#CDE7E7] flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">{label}</span>
          <div className="flex items-center gap-1.5">
            <button
              disabled={idx === 0}
              onClick={() => setIdx((i) => Math.max(0, i - 1))}
              className="w-6 h-6 flex items-center justify-center rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >‹</button>
            <span className="text-[11px] font-semibold text-gray-700 whitespace-nowrap">{current.name}</span>
            <button
              disabled={idx === rows.length - 1}
              onClick={() => setIdx((i) => Math.min(rows.length - 1, i + 1))}
              className="w-6 h-6 flex items-center justify-center rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >›</button>
          </div>
        </div>
      )}
      <table className="w-full text-sm">
        <thead className={`${ACCENT}`}>
          <tr>
            <th className="px-3 py-1.5 text-left font-semibold">Denomination</th>
            <th className="px-3 py-1.5 text-right font-semibold border-l border-[#CDE7E7]">Count</th>
            <th className="px-3 py-1.5 text-right font-semibold border-l border-[#CDE7E7]">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EEF6F6]">
          {DENOMINATIONS.map((d, i) => {
            const count  = current.alloc[d];
            const amount = d * count;
            return (
              <tr key={d} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                <td className={`${cell} font-semibold text-gray-700`}>₹{d}{d <= 2 ? ' coin' : ''}</td>
                <td className={`${cell} text-right border-l border-[#E3F1F1] tabular-nums ${count > 0 ? 'text-gray-800 font-medium' : 'text-gray-300'}`}>{count > 0 ? count : '—'}</td>
                <td className={`${cell} text-right border-l border-[#E3F1F1] font-medium tabular-nums ${amount > 0 ? 'text-gray-800' : 'text-gray-300'}`}>{amount > 0 ? fmt(amount) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[#0B6567]">
          <tr>
            <td className="px-3 py-2" colSpan={2}>Allocated</td>
            <td className="px-3 py-2 text-right border-l border-[#CDE7E7] text-gray-900">{fmt(allocated)}</td>
          </tr>
          <tr className="border-t border-[#CDE7E7]">
            <td className="px-3 py-2 text-gray-500 font-medium" colSpan={2}>Required</td>
            <td className="px-3 py-2 text-right border-l border-[#CDE7E7] text-gray-700">{fmt(current.amount)}</td>
          </tr>
          <tr className="border-t border-[#CDE7E7]">
            <td
              colSpan={3}
              className={`px-3 py-2 text-center ${current.shortfall > 0 ? 'text-red-700' : 'text-emerald-700'}`}
            >
              {current.shortfall > 0 ? `Short of ${fmt(current.shortfall)}` : 'Fully Covered'}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

const SBI_ACCOUNT    = '64049891981';
const CANARA_ACCOUNT = '19032200004180';

function BankAccountSummaryTable({ aided, unaided }: { aided: RemittanceSummary; unaided: RemittanceSummary }) {
  // SBI Aided breakdown
  const sbiAided = [
    { head: 'SMP',       cash: aided.smpCash, pay: aided.smpPay  },
    { head: 'Red Cross', cash: aided.rcCash,  pay: aided.rcPay   },
    { head: 'Insurance', cash: aided.insCash, pay: aided.insPay  },
  ];
  const sbiAidedCash = sbiAided.reduce((s, r) => s + r.cash, 0);
  const sbiAidedPay  = sbiAided.reduce((s, r) => s + r.pay,  0);

  // SBI Unaided breakdown
  const sbiUnaided = [
    { head: 'SMP',       cash: unaided.smpCash, pay: unaided.smpPay  },
    { head: 'Red Cross', cash: unaided.rcCash,  pay: unaided.rcPay   },
    { head: 'Insurance', cash: unaided.insCash, pay: unaided.insPay  },
  ];
  const sbiUnaidedCash = sbiUnaided.reduce((s, r) => s + r.cash, 0);
  const sbiUnaidedPay  = sbiUnaided.reduce((s, r) => s + r.pay,  0);

  const sbiCash = sbiAidedCash + sbiUnaidedCash;
  const sbiPay  = sbiAidedPay  + sbiUnaidedPay;

  // SVK
  const svkAidedCash   = aided.svkCash;
  const svkAidedPay    = aided.svkPay;
  const svkUnaidedCash = unaided.svkCash;
  const svkUnaidedPay  = unaided.svkPay;
  const svkCash        = svkAidedCash + svkUnaidedCash;
  const svkPay         = svkAidedPay  + svkUnaidedPay;

  const grandCash = sbiCash + svkCash;
  const grandPay  = sbiPay  + svkPay;

  const detailCell = 'px-3 py-2 text-sm';
  const subCell    = 'px-4 py-2 text-sm font-bold';

  const moneyCls = (v: number, pos: string) => v > 0 ? pos : 'text-gray-300';

  return (
    <div className="rounded-xl border border-[#CDE7E7] overflow-hidden">
      <div className="px-4 py-2 bg-gray-100 border-b border-[#CDE7E7]">
        <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">Bank Account Summary</span>
      </div>
      <table className="w-full text-sm">
        <thead className={`${ACCENT}`}>
          <tr>
            <th className="px-4 py-2 text-left font-semibold">Bank</th>
            <th className="px-4 py-2 text-left font-semibold">Account No.</th>
            <th className="px-4 py-2 text-left font-semibold">Challan</th>
            <th className="px-4 py-2 text-left font-semibold">Fee Head</th>
            <th className="px-4 py-2 text-right font-semibold border-l border-[#CDE7E7]">Cash (Challan)</th>
            <th className="px-4 py-2 text-right font-semibold">Pay (UPI)</th>
            <th className="px-4 py-2 text-right font-semibold border-l border-[#CDE7E7]">Total</th>
          </tr>
        </thead>
        <tbody>
          {/* ── SBI Aided detail rows ── */}
          {sbiAided.map((row, i) => (
            <tr key={'sbi-aided-' + row.head} className="bg-blue-50 border-b border-blue-100">
              {i === 0 && (
                <>
                  <td className={`${subCell} text-blue-700`} rowSpan={sbiAided.length}>SBI Ppl</td>
                  <td className={`${detailCell} font-mono text-gray-500`} rowSpan={sbiAided.length}>{SBI_ACCOUNT}</td>
                  <td className={`${detailCell} font-semibold text-blue-600`} rowSpan={sbiAided.length}>Aided</td>
                </>
              )}
              <td className={`${detailCell} pl-5 text-gray-600`}>{row.head}</td>
              <td className={`${detailCell} text-right border-l border-blue-100 font-medium ${moneyCls(row.cash, 'text-emerald-700')}`}>{row.cash > 0 ? fmt(row.cash) : '—'}</td>
              <td className={`${detailCell} text-right font-medium ${moneyCls(row.pay, 'text-blue-700')}`}>{row.pay > 0 ? fmt(row.pay) : '—'}</td>
              <td className={`${detailCell} text-right font-semibold border-l border-blue-100 text-blue-600`}>{(row.cash + row.pay) > 0 ? fmt(row.cash + row.pay) : '—'}</td>
            </tr>
          ))}
          {/* SBI Aided sub-total */}
          <tr className="bg-blue-100 border-b border-blue-200">
            <td className="px-4 py-1.5 text-xs font-bold text-blue-700 italic" colSpan={4}>Aided Sub-total</td>
            <td className={`px-4 py-1.5 text-right text-xs font-bold border-l border-blue-200 ${moneyCls(sbiAidedCash, 'text-emerald-700')}`}>{sbiAidedCash > 0 ? fmt(sbiAidedCash) : '—'}</td>
            <td className={`px-4 py-1.5 text-right text-xs font-bold ${moneyCls(sbiAidedPay, 'text-blue-700')}`}>{sbiAidedPay > 0 ? fmt(sbiAidedPay) : '—'}</td>
            <td className="px-4 py-1.5 text-right text-xs font-bold border-l border-blue-200 text-blue-700">{(sbiAidedCash + sbiAidedPay) > 0 ? fmt(sbiAidedCash + sbiAidedPay) : '—'}</td>
          </tr>

          {/* ── SBI Unaided detail rows ── */}
          {sbiUnaided.map((row, i) => (
            <tr key={'sbi-unaided-' + row.head} className="bg-indigo-50/60 border-b border-indigo-100">
              {i === 0 && (
                <>
                  <td className={`${subCell} text-blue-400`} rowSpan={sbiUnaided.length}></td>
                  <td className={`${detailCell} font-mono text-gray-400`} rowSpan={sbiUnaided.length}>{SBI_ACCOUNT}</td>
                  <td className={`${detailCell} font-semibold text-indigo-500`} rowSpan={sbiUnaided.length}>Unaided</td>
                </>
              )}
              <td className={`${detailCell} pl-5 text-gray-600`}>{row.head}</td>
              <td className={`${detailCell} text-right border-l border-indigo-100 font-medium ${moneyCls(row.cash, 'text-emerald-700')}`}>{row.cash > 0 ? fmt(row.cash) : '—'}</td>
              <td className={`${detailCell} text-right font-medium ${moneyCls(row.pay, 'text-blue-700')}`}>{row.pay > 0 ? fmt(row.pay) : '—'}</td>
              <td className={`${detailCell} text-right font-semibold border-l border-indigo-100 text-indigo-500`}>{(row.cash + row.pay) > 0 ? fmt(row.cash + row.pay) : '—'}</td>
            </tr>
          ))}
          {/* SBI Unaided sub-total */}
          <tr className="bg-indigo-100 border-b border-indigo-200">
            <td className="px-4 py-1.5 text-xs font-bold text-indigo-700 italic" colSpan={4}>Unaided Sub-total</td>
            <td className={`px-4 py-1.5 text-right text-xs font-bold border-l border-indigo-200 ${moneyCls(sbiUnaidedCash, 'text-emerald-700')}`}>{sbiUnaidedCash > 0 ? fmt(sbiUnaidedCash) : '—'}</td>
            <td className={`px-4 py-1.5 text-right text-xs font-bold ${moneyCls(sbiUnaidedPay, 'text-blue-700')}`}>{sbiUnaidedPay > 0 ? fmt(sbiUnaidedPay) : '—'}</td>
            <td className="px-4 py-1.5 text-right text-xs font-bold border-l border-indigo-200 text-indigo-700">{(sbiUnaidedCash + sbiUnaidedPay) > 0 ? fmt(sbiUnaidedCash + sbiUnaidedPay) : '—'}</td>
          </tr>
          {/* SBI Grand sub-total */}
          <tr className="bg-blue-200 border-b-2 border-blue-400">
            <td className="px-4 py-2 font-bold text-blue-900 text-xs uppercase tracking-wide" colSpan={4}>SBI Sub-total</td>
            <td className={`px-4 py-2 text-right font-bold border-l border-blue-300 ${moneyCls(sbiCash, 'text-emerald-800')}`}>{sbiCash > 0 ? fmt(sbiCash) : '—'}</td>
            <td className={`px-4 py-2 text-right font-bold ${moneyCls(sbiPay, 'text-blue-800')}`}>{sbiPay > 0 ? fmt(sbiPay) : '—'}</td>
            <td className="px-4 py-2 text-right font-bold border-l border-blue-300 text-blue-900">{(sbiCash + sbiPay) > 0 ? fmt(sbiCash + sbiPay) : '—'}</td>
          </tr>

          {/* ── SVK Aided ── */}
          <tr className="bg-emerald-50 border-b border-emerald-100">
            <td className={`${subCell} text-emerald-700`}>SVK Mgt</td>
            <td className={`${detailCell} font-mono text-gray-500`}>{CANARA_ACCOUNT}</td>
            <td className={`${detailCell} font-semibold text-emerald-600`}>Aided</td>
            <td className={`${detailCell} pl-5 text-gray-600`}>SVK</td>
            <td className={`${detailCell} text-right border-l border-emerald-100 font-medium ${moneyCls(svkAidedCash, 'text-emerald-700')}`}>{svkAidedCash > 0 ? fmt(svkAidedCash) : '—'}</td>
            <td className={`${detailCell} text-right font-medium ${moneyCls(svkAidedPay, 'text-blue-700')}`}>{svkAidedPay > 0 ? fmt(svkAidedPay) : '—'}</td>
            <td className={`${detailCell} text-right font-semibold border-l border-emerald-100 text-emerald-700`}>{(svkAidedCash + svkAidedPay) > 0 ? fmt(svkAidedCash + svkAidedPay) : '—'}</td>
          </tr>
          {/* ── SVK Unaided ── */}
          <tr className="bg-emerald-50/60 border-b border-emerald-100">
            <td className={`${subCell} text-emerald-300`}></td>
            <td className={`${detailCell} font-mono text-gray-400`}>{CANARA_ACCOUNT}</td>
            <td className={`${detailCell} font-semibold text-slate-500`}>Unaided</td>
            <td className={`${detailCell} pl-5 text-gray-600`}>SVK</td>
            <td className={`${detailCell} text-right border-l border-emerald-100 font-medium ${moneyCls(svkUnaidedCash, 'text-emerald-700')}`}>{svkUnaidedCash > 0 ? fmt(svkUnaidedCash) : '—'}</td>
            <td className={`${detailCell} text-right font-medium ${moneyCls(svkUnaidedPay, 'text-blue-700')}`}>{svkUnaidedPay > 0 ? fmt(svkUnaidedPay) : '—'}</td>
            <td className={`${detailCell} text-right font-semibold border-l border-emerald-100 text-slate-600`}>{(svkUnaidedCash + svkUnaidedPay) > 0 ? fmt(svkUnaidedCash + svkUnaidedPay) : '—'}</td>
          </tr>
          {/* SVK sub-total */}
          <tr className="bg-emerald-200 border-b-2 border-emerald-400">
            <td className="px-4 py-2 font-bold text-emerald-900 text-xs uppercase tracking-wide" colSpan={4}>SVK Sub-total</td>
            <td className={`px-4 py-2 text-right font-bold border-l border-emerald-300 ${moneyCls(svkCash, 'text-emerald-800')}`}>{svkCash > 0 ? fmt(svkCash) : '—'}</td>
            <td className={`px-4 py-2 text-right font-bold ${moneyCls(svkPay, 'text-blue-800')}`}>{svkPay > 0 ? fmt(svkPay) : '—'}</td>
            <td className="px-4 py-2 text-right font-bold border-l border-emerald-300 text-emerald-900">{(svkCash + svkPay) > 0 ? fmt(svkCash + svkPay) : '—'}</td>
          </tr>
        </tbody>
        <tfoot className="bg-[#E6F4F4] font-semibold border-t border-[#CDE7E7] text-[#0B6567]">
          <tr>
            <td className="px-4 py-2.5" colSpan={4}>Grand Total</td>
            <td className={`px-4 py-2.5 text-right border-l border-[#CDE7E7] ${grandCash > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{grandCash > 0 ? fmt(grandCash) : '—'}</td>
            <td className={`px-4 py-2.5 text-right ${grandPay > 0 ? 'text-blue-700' : 'text-gray-300'}`}>{grandPay > 0 ? fmt(grandPay) : '—'}</td>
            <td className="px-4 py-2.5 text-right border-l border-[#CDE7E7] text-gray-900">{fmt(grandCash + grandPay)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

// ── Export helpers ────────────────────────────────────────────────────────────

async function exportRemittanceExcel(aided: RemittanceSummary, unaided: RemittanceSummary, label: string, academicYear: string): Promise<void> {
  await needXlsx();
  const wb = XLSX.utils.book_new();

  // Sheet 1 — Fee Head Breakup
  const feeRows: (string | number)[][] = [
    ['Fee Head', 'Aided Cash', 'Aided Pay', 'Unaided Cash', 'Unaided Pay', 'Total'],
    ['SMP',       aided.smpCash, aided.smpPay, unaided.smpCash, unaided.smpPay, aided.smpCash + aided.smpPay + unaided.smpCash + unaided.smpPay],
    ['SVK',       aided.svkCash, aided.svkPay, unaided.svkCash, unaided.svkPay, aided.svkCash + aided.svkPay + unaided.svkCash + unaided.svkPay],
    ['Red Cross', aided.rcCash,  aided.rcPay,  unaided.rcCash,  unaided.rcPay,  aided.rcCash  + aided.rcPay  + unaided.rcCash  + unaided.rcPay],
    ['Insurance', aided.insCash, aided.insPay, unaided.insCash, unaided.insPay, aided.insCash + aided.insPay + unaided.insCash + unaided.insPay],
  ];
  const feeTotal = (k: keyof RemittanceSummary) => aided[k] + unaided[k];
  feeRows.push(['Total',
    feeTotal('smpCash') + feeTotal('rcCash') + feeTotal('insCash'),
    feeTotal('smpPay')  + feeTotal('rcPay')  + feeTotal('insPay'),
    feeTotal('smpCash') + feeTotal('rcCash') + feeTotal('insCash'),
    feeTotal('smpPay')  + feeTotal('rcPay')  + feeTotal('insPay'),
    ['smpCash','smpPay','svkCash','svkPay','rcCash','rcPay','insCash','insPay'].reduce((s, k) => s + aided[k as keyof RemittanceSummary] + unaided[k as keyof RemittanceSummary], 0),
  ]);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(feeRows), 'Fee Head Breakup');

  // Sheet 2 — Bank Account Summary
  const sbi = [
    { challan: 'Aided',   head: 'SMP',       cash: aided.smpCash,   pay: aided.smpPay   },
    { challan: 'Aided',   head: 'Red Cross',  cash: aided.rcCash,    pay: aided.rcPay    },
    { challan: 'Aided',   head: 'Insurance',  cash: aided.insCash,   pay: aided.insPay   },
    { challan: 'Unaided', head: 'SMP',        cash: unaided.smpCash, pay: unaided.smpPay },
    { challan: 'Unaided', head: 'Red Cross',  cash: unaided.rcCash,  pay: unaided.rcPay  },
    { challan: 'Unaided', head: 'Insurance',  cash: unaided.insCash, pay: unaided.insPay },
  ];
  const sbiAidedCash   = aided.smpCash   + aided.rcCash   + aided.insCash;
  const sbiAidedPay    = aided.smpPay    + aided.rcPay    + aided.insPay;
  const sbiUnaidedCash = unaided.smpCash + unaided.rcCash + unaided.insCash;
  const sbiUnaidedPay  = unaided.smpPay  + unaided.rcPay  + unaided.insPay;
  const sbiCash = sbiAidedCash + sbiUnaidedCash;
  const sbiPay  = sbiAidedPay  + sbiUnaidedPay;
  const svkCash = aided.svkCash + unaided.svkCash;
  const svkPay  = aided.svkPay  + unaided.svkPay;

  const bankRows: (string | number)[][] = [
    ['Bank', 'Account No.', 'Challan', 'Fee Head', 'Cash (Challan)', 'Pay (UPI)', 'Total'],
    ...sbi.map((r) => [SBI_ACCOUNT === r.challan ? 'SBI Ppl' : 'SBI Ppl', SBI_ACCOUNT, r.challan, r.head, r.cash || '', r.pay || '', (r.cash + r.pay) || '']),
    ['SBI Aided Sub-total',   '', '', '', sbiAidedCash   || '', sbiAidedPay   || '', (sbiAidedCash   + sbiAidedPay)   || ''],
    ['SBI Unaided Sub-total', '', '', '', sbiUnaidedCash || '', sbiUnaidedPay || '', (sbiUnaidedCash + sbiUnaidedPay) || ''],
    ['SBI Sub-total',         '', '', '', sbiCash        || '', sbiPay        || '', (sbiCash        + sbiPay)        || ''],
    ['SVK Mgt', CANARA_ACCOUNT, 'Aided',   'SVK', aided.svkCash   || '', aided.svkPay   || '', (aided.svkCash   + aided.svkPay)   || ''],
    ['SVK Mgt', CANARA_ACCOUNT, 'Unaided', 'SVK', unaided.svkCash || '', unaided.svkPay || '', (unaided.svkCash + unaided.svkPay) || ''],
    ['SVK Sub-total', '', '', '', svkCash || '', svkPay || '', (svkCash + svkPay) || ''],
    ['Grand Total', '', '', '', (sbiCash + svkCash) || '', (sbiPay + svkPay) || '', (sbiCash + svkCash + sbiPay + svkPay) || ''],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(bankRows), 'Bank Account Summary');

  XLSX.writeFile(wb, `Bank_Remittance_${label.replace(/[^a-zA-Z0-9]/g, '_')}_${academicYear}.xlsx`);
}

async function exportRemittancePdf(aided: RemittanceSummary, unaided: RemittanceSummary, label: string, academicYear: string): Promise<void> {
  await needPdf();
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const MARGIN = 14;

  const dateStr = (() => {
    const d = new Date();
    return `${String(d.getDate()).padStart(2,'0')}-${d.toLocaleString('en-US',{month:'short'})}-${String(d.getFullYear()).slice(2)}`;
  })();

  const HEAD: [number,number,number] = [55, 65, 81];   // gray-700
  const WHITE: [number,number,number] = [255,255,255];
  const NEAR_BLACK: [number,number,number] = [25,25,25];
  const GRID: [number,number,number] = [210,215,220];
  const BLUE: [number,number,number] = [29,78,216];
  const BLUE_LIGHT: [number,number,number] = [239,246,255];
  const INDIGO_LIGHT: [number,number,number] = [238,242,255];
  const GREEN_LIGHT: [number,number,number] = [236,253,245];
  const BLUE_SUB: [number,number,number] = [191,219,254];
  const GREEN_SUB: [number,number,number] = [167,243,208];

  const headStyles = { fillColor: HEAD, textColor: WHITE, fontStyle: 'bold' as const, fontSize: 8, cellPadding: { top:2, right:3, bottom:2, left:3 }, lineWidth: 0 };
  const bodyStyles = { fontSize: 8, cellPadding: { top:2, right:3, bottom:2, left:3 }, fillColor: WHITE, textColor: NEAR_BLACK, lineColor: GRID, lineWidth: 0.18 };

  // Title
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...NEAR_BLACK);
  doc.text(`Bank Remittance — ${academicYear}`, W / 2, 12, { align: 'center' });
  doc.setFontSize(9); doc.text(label, W / 2, 18, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(120,120,120);
  doc.text(`Generated: ${dateStr}`, W / 2, 23, { align: 'center' });
  doc.setTextColor(...NEAR_BLACK);

  const fmtN = (v: number) => v > 0 ? v.toLocaleString('en-IN') : '—';

  // ── Table 1: Fee Head Breakup ──
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...NEAR_BLACK);
  doc.text('Fee Head Breakup', MARGIN, 28);

  const feeHeads = [
    { name: 'SMP',       aC: aided.smpCash, aP: aided.smpPay, uC: unaided.smpCash, uP: unaided.smpPay },
    { name: 'SVK',       aC: aided.svkCash, aP: aided.svkPay, uC: unaided.svkCash, uP: unaided.svkPay },
    { name: 'Red Cross', aC: aided.rcCash,  aP: aided.rcPay,  uC: unaided.rcCash,  uP: unaided.rcPay  },
    { name: 'Insurance', aC: aided.insCash, aP: aided.insPay, uC: unaided.insCash, uP: unaided.insPay },
  ];
  const feeBody = feeHeads.map((r) => [r.name, fmtN(r.aC), fmtN(r.aP), fmtN(r.uC), fmtN(r.uP), fmtN(r.aC+r.aP+r.uC+r.uP)]);
  const totAC = feeHeads.reduce((s,r)=>s+r.aC,0), totAP = feeHeads.reduce((s,r)=>s+r.aP,0);
  const totUC = feeHeads.reduce((s,r)=>s+r.uC,0), totUP = feeHeads.reduce((s,r)=>s+r.uP,0);
  feeBody.push(['Total', fmtN(totAC), fmtN(totAP), fmtN(totUC), fmtN(totUP), fmtN(totAC+totAP+totUC+totUP)]);

  autoTable(doc, {
    startY: 31, margin: { left: MARGIN, right: MARGIN },
    head: [['Fee Head', 'Aided Cash', 'Aided Pay', 'Unaided Cash', 'Unaided Pay', 'Total']],
    body: feeBody,
    headStyles,
    bodyStyles,
    alternateRowStyles: { fillColor: WHITE },
    columnStyles: {
      0: { cellWidth: 32 },
      1: { halign: 'right' }, 2: { halign: 'right' },
      3: { halign: 'right' }, 4: { halign: 'right' },
      5: { halign: 'right', fontStyle: 'bold' },
    },
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === feeBody.length - 1) {
        data.cell.styles.fillColor = HEAD;
        data.cell.styles.textColor = WHITE;
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  // ── Table 2: Bank Account Summary ──
  const afterFee = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...NEAR_BLACK);
  doc.text('Bank Account Summary', MARGIN, afterFee);

  const sbiAidedCash   = aided.smpCash   + aided.rcCash   + aided.insCash;
  const sbiAidedPay    = aided.smpPay    + aided.rcPay    + aided.insPay;
  const sbiUnaidedCash = unaided.smpCash + unaided.rcCash + unaided.insCash;
  const sbiUnaidedPay  = unaided.smpPay  + unaided.rcPay  + unaided.insPay;
  const sbiCash = sbiAidedCash + sbiUnaidedCash;
  const sbiPay  = sbiAidedPay  + sbiUnaidedPay;
  const svkAC = aided.svkCash, svkAP = aided.svkPay;
  const svkUC = unaided.svkCash, svkUP = unaided.svkPay;
  const svkCash = svkAC + svkUC, svkPay = svkAP + svkUP;

  const bankBody: (string | number)[][] = [
    ['SBI Ppl', SBI_ACCOUNT,    'Aided',   'SMP',       fmtN(aided.smpCash), fmtN(aided.smpPay), fmtN(aided.smpCash+aided.smpPay)],
    ['',        SBI_ACCOUNT,    '',        'Red Cross',  fmtN(aided.rcCash),  fmtN(aided.rcPay),  fmtN(aided.rcCash+aided.rcPay)],
    ['',        SBI_ACCOUNT,    '',        'Insurance',  fmtN(aided.insCash), fmtN(aided.insPay), fmtN(aided.insCash+aided.insPay)],
    ['',        'Aided Sub-total','',      '',           fmtN(sbiAidedCash),  fmtN(sbiAidedPay),  fmtN(sbiAidedCash+sbiAidedPay)],
    ['',        SBI_ACCOUNT,    'Unaided', 'SMP',       fmtN(unaided.smpCash), fmtN(unaided.smpPay), fmtN(unaided.smpCash+unaided.smpPay)],
    ['',        SBI_ACCOUNT,    '',        'Red Cross',  fmtN(unaided.rcCash),  fmtN(unaided.rcPay),  fmtN(unaided.rcCash+unaided.rcPay)],
    ['',        SBI_ACCOUNT,    '',        'Insurance',  fmtN(unaided.insCash), fmtN(unaided.insPay), fmtN(unaided.insCash+unaided.insPay)],
    ['',        'Unaided Sub-total','',   '',           fmtN(sbiUnaidedCash),  fmtN(sbiUnaidedPay),  fmtN(sbiUnaidedCash+sbiUnaidedPay)],
    ['SBI Sub-total', '', '', '',         fmtN(sbiCash), fmtN(sbiPay),         fmtN(sbiCash+sbiPay)],
    ['SVK Mgt', CANARA_ACCOUNT, 'Aided',  'SVK',        fmtN(svkAC), fmtN(svkAP), fmtN(svkAC+svkAP)],
    ['',        CANARA_ACCOUNT, 'Unaided','SVK',         fmtN(svkUC), fmtN(svkUP), fmtN(svkUC+svkUP)],
    ['SVK Sub-total', '', '', '',         fmtN(svkCash), fmtN(svkPay),         fmtN(svkCash+svkPay)],
    ['Grand Total', '', '', '',           fmtN(sbiCash+svkCash), fmtN(sbiPay+svkPay), fmtN(sbiCash+svkCash+sbiPay+svkPay)],
  ];

  const sbiAidedRows   = [0,1,2];
  const sbiAidedSubRow = 3;
  const sbiUnaidedRows = [4,5,6];
  const sbiUnaidedSubRow = 7;
  const sbiSubRow = 8;
  const svkRows = [9,10];
  const svkSubRow = 11;
  const grandRow = 12;

  autoTable(doc, {
    startY: afterFee + 2, margin: { left: MARGIN, right: MARGIN },
    head: [['Bank', 'Account No.', 'Challan', 'Fee Head', 'Cash (Challan)', 'Pay (UPI)', 'Total']],
    body: bankBody,
    headStyles,
    bodyStyles,
    alternateRowStyles: { fillColor: WHITE },
    columnStyles: {
      0: { cellWidth: 22, fontStyle: 'bold' },
      1: { cellWidth: 36, font: 'courier', fontSize: 7 },
      2: { cellWidth: 22 },
      3: { cellWidth: 26 },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right', fontStyle: 'bold' },
    },
    didParseCell(data) {
      if (data.section !== 'body') return;
      const i = data.row.index;
      if (sbiAidedRows.includes(i))   { data.cell.styles.fillColor = BLUE_LIGHT; }
      if (sbiUnaidedRows.includes(i)) { data.cell.styles.fillColor = INDIGO_LIGHT; }
      if (svkRows.includes(i))        { data.cell.styles.fillColor = GREEN_LIGHT; }
      if (i === sbiAidedSubRow || i === sbiUnaidedSubRow) {
        data.cell.styles.fillColor = BLUE_SUB;
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.textColor = BLUE;
      }
      if (i === sbiSubRow || i === svkSubRow) {
        data.cell.styles.fillColor = BLUE_SUB;
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.textColor = [30, 64, 175];
      }
      if (i === svkSubRow) {
        data.cell.styles.fillColor = GREEN_SUB;
        data.cell.styles.textColor = [6, 95, 70];
      }
      if (i === grandRow) {
        data.cell.styles.fillColor = HEAD;
        data.cell.styles.textColor = WHITE;
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  // Footers
  const pages = (doc as unknown as { internal: { getNumberOfPages(): number } }).internal.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    const H = doc.internal.pageSize.getHeight();
    doc.setFont('helvetica','normal'); doc.setFontSize(6.5); doc.setTextColor(160,160,160);
    doc.text(`Bank Remittance ${academicYear}`, MARGIN, H - 5);
    doc.text(`Page ${p} of ${pages}`, W - MARGIN, H - 5, { align: 'right' });
  }

  doc.save(`Bank_Remittance_${label.replace(/[^a-zA-Z0-9]/g,'_')}_${academicYear}.pdf`);
}

async function exportRemittanceTrackerPdf(
  label: string,
  academicYear: string,
  summaryTable: { head: string[]; body: (string | number)[][]; foot?: (string | number)[] },
  logTable: { head: string[]; body: (string | number)[][] },
): Promise<void> {
  await needPdf();
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const MARGIN = 14;

  const dateStr = (() => {
    const d = new Date();
    return `${String(d.getDate()).padStart(2,'0')}-${d.toLocaleString('en-US',{month:'short'})}-${String(d.getFullYear()).slice(2)}`;
  })();

  const HEAD: [number,number,number] = [55, 65, 81];
  const WHITE: [number,number,number] = [255,255,255];
  const NEAR_BLACK: [number,number,number] = [25,25,25];
  const GRID: [number,number,number] = [210,215,220];

  const headStyles = { fillColor: HEAD, textColor: WHITE, fontStyle: 'bold' as const, fontSize: 8, cellPadding: { top:2, right:3, bottom:2, left:3 }, lineWidth: 0 };
  const bodyStyles = { fontSize: 8, cellPadding: { top:2, right:3, bottom:2, left:3 }, fillColor: WHITE, textColor: NEAR_BLACK, lineColor: GRID, lineWidth: 0.18, overflow: 'linebreak' as const };

  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...NEAR_BLACK);
  doc.text(`Remittance Tracker — ${academicYear}`, W / 2, 12, { align: 'center' });
  doc.setFontSize(9); doc.text(label, W / 2, 18, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(120,120,120);
  doc.text(`Generated: ${dateStr}`, W / 2, 23, { align: 'center' });
  doc.setTextColor(...NEAR_BLACK);

  doc.setFont('helvetica', 'bold'); doc.setFontSize(9);
  doc.text('Summary', MARGIN, 28);

  const body1 = summaryTable.foot ? [...summaryTable.body, summaryTable.foot] : summaryTable.body;

  autoTable(doc, {
    startY: 31, margin: { left: MARGIN, right: MARGIN },
    head: [summaryTable.head],
    body: body1,
    headStyles,
    bodyStyles,
    alternateRowStyles: { fillColor: WHITE },
    columnStyles: { 0: { cellWidth: 44, halign: 'left' } },
    didParseCell(data) {
      if (data.column.index > 0) data.cell.styles.halign = 'right';
      if (summaryTable.foot && data.section === 'body' && data.row.index === body1.length - 1) {
        data.cell.styles.fillColor = HEAD;
        data.cell.styles.textColor = WHITE;
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  const afterSummary = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...NEAR_BLACK);
  doc.text('Payment Log', MARGIN, afterSummary);

  const lastCol = logTable.head.length - 1;
  const logTotal = logTable.body.reduce((s, row) => {
    const raw = String(row[lastCol]).replace(/,/g, '');
    const n = parseFloat(raw);
    return s + (isNaN(n) ? 0 : n);
  }, 0);
  const logFootRow = logTable.head.map((_, i) => (i === lastCol ? numPdf(logTotal) : i === 0 ? 'Total' : ''));
  const body2 = [...logTable.body, logFootRow];

  autoTable(doc, {
    startY: afterSummary + 3, margin: { left: MARGIN, right: MARGIN },
    head: [logTable.head],
    body: body2,
    headStyles,
    bodyStyles,
    alternateRowStyles: { fillColor: WHITE },
    columnStyles: { [lastCol]: { halign: 'right', fontStyle: 'bold' } },
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === body2.length - 1) {
        data.cell.styles.fillColor = HEAD;
        data.cell.styles.textColor = WHITE;
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  const pages = (doc as unknown as { internal: { getNumberOfPages(): number } }).internal.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    const H = doc.internal.pageSize.getHeight();
    doc.setFont('helvetica','normal'); doc.setFontSize(6.5); doc.setTextColor(160,160,160);
    doc.text(`Remittance Tracker ${academicYear}`, MARGIN, H - 5);
    doc.text(`Page ${p} of ${pages}`, W - MARGIN, H - 5, { align: 'right' });
  }

  doc.save(`Remittance_${label.replace(/[^a-zA-Z0-9]/g,'_')}_${academicYear}.pdf`);
}

// Denomination counts are only meaningfully "equal" up to their numeric value —
// compares by DENOMINATIONS entries rather than raw object identity/key-order.
function denomCountsEqual(a: Record<number, string>, b: Record<number, string>): boolean {
  return DENOMINATIONS.every((d) => (Number(a[d]) || 0) === (Number(b[d]) || 0));
}

function BankRemittanceTab({ feeRecords, academicYear, showAllYears }: { feeRecords: FeeRecord[]; academicYear: string; showAllYears: boolean }) {
  const { user } = useAuth();
  const availableDates = useMemo(
    () => [...new Set(feeRecords.map((r) => r.date.slice(0, 10)))].sort(),
    [feeRecords],
  );

  const [viewMode,     setViewMode]     = useState<'daily' | 'period'>('daily');
  const [selectedDate, setSelectedDate] = useState<string>(() => availableDates[availableDates.length - 1] ?? new Date().toISOString().slice(0, 10));
  const [dateFrom,     setDateFrom]     = useState('');
  const [dateTo,       setDateTo]       = useState('');
  const [denomCounts,  setDenomCounts]  = useState<Record<number, string>>({});
  const [savedCounts,  setSavedCounts]  = useState<Record<number, string>>({});
  const [denomSavedAt, setDenomSavedAt] = useState<string | null>(null);
  const [denomSaving,  setDenomSaving]  = useState(false);
  const [denomError,   setDenomError]   = useState('');

  useEffect(() => {
    if (availableDates.length > 0 && !availableDates.includes(selectedDate)) {
      setSelectedDate(availableDates[availableDates.length - 1]);
    }
  }, [availableDates, selectedDate]);

  const denomDateKey = viewMode === 'daily' ? selectedDate : `${dateFrom || 'all'}_${dateTo || 'all'}`;
  const denomId = denominationAbstractId(academicYear, viewMode, denomDateKey);

  // Load previously-saved counts whenever the abstract's date/mode changes.
  useEffect(() => {
    let cancelled = false;
    setDenomCounts({});
    setSavedCounts({});
    setDenomSavedAt(null);
    setDenomError('');
    getDenominationAbstract(denomId).then((rec) => {
      if (cancelled) return;
      setDenomCounts(rec?.counts ?? {});
      setSavedCounts(rec?.counts ?? {});
      setDenomSavedAt(rec?.updatedAt ?? null);
    }).catch((err: unknown) => {
      if (cancelled) return;
      setDenomError(err instanceof Error ? err.message : 'Failed to load saved denominations.');
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [denomId]);

  const denomDirty = !denomCountsEqual(denomCounts, savedCounts);

  async function handleSaveDenom() {
    if (!user) return;
    setDenomSaving(true);
    setDenomError('');
    try {
      await saveDenominationAbstract(denomId, {
        academicYear: academicYear as AcademicYear,
        viewMode,
        ...(viewMode === 'daily'
          ? { date: selectedDate }
          : { ...(dateFrom ? { dateFrom } : {}), ...(dateTo ? { dateTo } : {}) }),
        counts: denomCounts,
        updatedBy: user.uid,
      });
      setSavedCounts(denomCounts);
      setDenomSavedAt(new Date().toISOString());
    } catch (err: unknown) {
      setDenomError(err instanceof Error ? err.message : 'Failed to save denominations.');
    } finally {
      setDenomSaving(false);
    }
  }

  const dateIdx  = availableDates.indexOf(selectedDate);
  const prevDate = dateIdx > 0 ? availableDates[dateIdx - 1] : null;
  const nextDate = dateIdx !== -1 && dateIdx < availableDates.length - 1 ? availableDates[dateIdx + 1] : null;

  const dailySummary = useMemo(
    () => buildRemittanceSummaries(feeRecords, selectedDate, selectedDate),
    [feeRecords, selectedDate],
  );

  const periodSummary = useMemo(
    () => viewMode === 'period' ? buildRemittanceSummaries(feeRecords, dateFrom || undefined, dateTo || undefined) : null,
    [feeRecords, viewMode, dateFrom, dateTo],
  );

  const exportLabel = useMemo(
    () => viewMode === 'daily'
      ? formatDayLabel(selectedDate)
      : (dateFrom || dateTo) ? `${dateFrom || '…'} to ${dateTo || '…'}` : 'All Records',
    [viewMode, selectedDate, dateFrom, dateTo],
  );

  const activeSummary = viewMode === 'daily' ? dailySummary : periodSummary;

  return (
    <div className="space-y-4">
      {/* View toggle + date navigation + export buttons */}
      <div className="flex flex-wrap gap-2 items-center">
        <SegmentedToggle
          options={[{ value: 'daily', label: 'Daily' }, { value: 'period', label: 'Period' }]}
          value={viewMode}
          onChange={(v) => setViewMode(v as 'daily' | 'period')}
        />

        {viewMode === 'daily' && (
          <div className="flex items-center gap-2">
            <button
              disabled={!prevDate}
              onClick={() => prevDate && setSelectedDate(prevDate)}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >‹</button>
            <input type="date" value={selectedDate} onChange={(e) => setSelectedDate(e.target.value)} className={fs} />
            <button
              disabled={!nextDate}
              onClick={() => nextDate && setSelectedDate(nextDate)}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >›</button>
          </div>
        )}

        {viewMode === 'period' && (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs text-gray-500 font-medium">From</span>
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={fs} />
            <span className="text-xs text-gray-500 font-medium">To</span>
            <input type="date" value={dateTo}   onChange={(e) => setDateTo(e.target.value)}   className={fs} />
            <ClearButton active={!!(dateFrom || dateTo)} onClick={() => { setDateFrom(''); setDateTo(''); }} />
          </div>
        )}

        {/* Legend */}
        <div className="flex flex-wrap items-center gap-3 text-xs text-gray-400">
          <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" /> Cash = Challan deposit</span>
          <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-blue-500 inline-block" /> Pay = UPI / auto-remitted</span>
          <span className="text-gray-300">·</span>
          <span>Aided: CE · ME · EC · CS &nbsp;|&nbsp; Unaided: EE</span>
          {showAllYears && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-400 bg-amber-50 text-[10px] font-semibold text-amber-700">
              Incl. Prior Year Dues
            </span>
          )}
        </div>

        {/* Export buttons */}
        {activeSummary && (
          <div className="ml-auto">
            <ExportBar
              onExcel={() => exportRemittanceExcel(activeSummary.aided, activeSummary.unaided, exportLabel, academicYear)}
              onPdf={() => exportRemittancePdf(activeSummary.aided, activeSummary.unaided, exportLabel, academicYear)}
            />
          </div>
        )}
      </div>

      {availableDates.length === 0 ? (
        <p className="text-sm text-gray-400 py-8 text-center">No fee records found.</p>
      ) : viewMode === 'daily' ? (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
            <RemittanceAbstractTable
              aided={dailySummary.aided}
              unaided={dailySummary.unaided}
              label={`Abstract — ${formatDayLabel(selectedDate)}`}
              onPrint={() => exportRemittanceAbstractPdf(dailySummary.aided, dailySummary.unaided, formatDayLabel(selectedDate), academicYear, denomCounts)}
            />
            <DenominationCalculator
              counts={denomCounts}
              onCountsChange={setDenomCounts}
              targetCash={totalAbstractCash(dailySummary.aided, dailySummary.unaided)}
              label="Denomination Calculator"
              onSave={handleSaveDenom}
              saving={denomSaving}
              dirty={denomDirty}
              savedAt={denomSavedAt}
              error={denomError}
            />
            <DenominationAllocationTable
              key={`daily-alloc-${selectedDate}`}
              aided={dailySummary.aided}
              unaided={dailySummary.unaided}
              counts={denomCounts}
              label="Denomination Allocation"
            />
          </div>
          <BankRemittanceTable
            aided={dailySummary.aided}
            unaided={dailySummary.unaided}
            label={`Remittance — ${formatDayLabel(selectedDate)}`}
          />
          <BankAccountSummaryTable aided={dailySummary.aided} unaided={dailySummary.unaided} />
        </>
      ) : periodSummary !== null ? (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
            <RemittanceAbstractTable
              aided={periodSummary.aided}
              unaided={periodSummary.unaided}
              label={dateFrom || dateTo ? `Abstract — ${dateFrom || '…'} → ${dateTo || '…'}` : 'Abstract — All Records'}
              onPrint={() => exportRemittanceAbstractPdf(periodSummary.aided, periodSummary.unaided, dateFrom || dateTo ? `${dateFrom || '…'} to ${dateTo || '…'}` : 'All Records', academicYear, denomCounts)}
            />
            <DenominationCalculator
              counts={denomCounts}
              onCountsChange={setDenomCounts}
              targetCash={totalAbstractCash(periodSummary.aided, periodSummary.unaided)}
              label="Denomination Calculator"
              onSave={handleSaveDenom}
              saving={denomSaving}
              dirty={denomDirty}
              savedAt={denomSavedAt}
              error={denomError}
            />
            <DenominationAllocationTable
              key={`period-alloc-${dateFrom}-${dateTo}`}
              aided={periodSummary.aided}
              unaided={periodSummary.unaided}
              counts={denomCounts}
              label="Denomination Allocation"
            />
          </div>
          <BankRemittanceTable
            aided={periodSummary.aided}
            unaided={periodSummary.unaided}
            label={dateFrom || dateTo ? `Period: ${dateFrom || '…'} → ${dateTo || '…'}` : 'All Records'}
          />
          <BankAccountSummaryTable aided={periodSummary.aided} unaided={periodSummary.unaided} />
        </>
      ) : null}
    </div>
  );
}

// ── Tab: Fee Distribution ─────────────────────────────────────────────────────

interface FeeDistRow {
  slNo: number;
  feeType: string;
  studentCount: number;
  feeAmountPerStudent: number;
  totalCollected: number;
  toGov: number;
  toSVK: number;
  toSMP: number;
}

function calcDistribution(
  ss: Student[],
  isAided: boolean,
  structMap: Map<string, FeeStructure>,
  finePaidMap: Map<string, number>,
): FeeDistRow[] {
  // Look up the saved fee structure for each student using normalized group keys,
  // matching the SMP Students Statistics Summary groupings (Regular/Lateral/SNQ per year).
  // Only admType is normalised (REPEATER/EXTERNAL/etc. → REGULAR; LATERAL stays LATERAL).
  // admCat is kept as-is so OTHERS students still find their OTHERS structure; GM is the fallback.
  const headMap = new Map<string, Record<SMPFeeHead, number>>();
  for (const s of ss) {
    const normAdmType = s.admType === 'LATERAL' ? 'LATERAL' : 'REGULAR';
    const st = structMap.get(`${s.course}__${s.year}__${normAdmType}__${s.admCat}`)
            ?? structMap.get(`${s.course}__${s.year}__${normAdmType}__GM`);
    if (st) headMap.set(s.id, st.smp);
  }

  function amt(s: Student, k: SMPFeeHead): number {
    return headMap.get(s.id)?.[k] ?? 0;
  }

  const rows: FeeDistRow[] = [];
  const nRef = { n: 1 };

  // Splits a year's tuition bucket into one row per distinct fee amount actually
  // charged, instead of a single row averaging over students who may be on
  // different fee-structure amounts (e.g. differing by course or admission category).
  // When every student in the bucket pays the same amount, this yields exactly one
  // row identical to the old averaged behavior.
  function pushTuitionRows(bucket: Student[], label: string) {
    if (bucket.length === 0) return;
    const byAmount = new Map<number, Student[]>();
    for (const s of bucket) {
      const a = amt(s, 'tuition');
      if (!byAmount.has(a)) byAmount.set(a, []);
      byAmount.get(a)!.push(s);
    }
    const distinctPaid = [...byAmount.keys()].filter(a => a > 0);
    const bucketTot = bucket.reduce((a, s) => a + amt(s, 'tuition'), 0);
    if (bucketTot <= 0) return;

    const groups: [number, Student[]][] = distinctPaid.length > 1
      ? [...byAmount.entries()].filter(([a]) => a > 0).sort((a, b) => a[0] - b[0])
      : [[bucketTot / bucket.length, bucket]];

    for (const [amount, students] of groups) {
      const tot = students.reduce((a, s) => a + amt(s, 'tuition'), 0);
      rows.push({
        slNo: nRef.n++,
        feeType: distinctPaid.length > 1 ? `${label} — ₹${Math.round(amount).toLocaleString('en-IN')}` : label,
        studentCount: students.length,
        feeAmountPerStudent: Math.round(tot / students.length),
        totalCollected: tot,
        toGov: isAided ? tot / 2 : 0,
        toSVK: isAided ? tot / 2 : tot,
        toSMP: 0,
      });
    }
  }

  // ── Tuition fees by year group ──
  // 1st Yr: 1ST YEAR non-SNQ + LATERAL 2ND YEAR non-SNQ (both pay 1st yr tuition rate)
  const t1 = ss.filter(s =>
    (s.year === '1ST YEAR' && s.admCat !== 'SNQ') ||
    (s.year === '2ND YEAR' && s.admType === 'LATERAL' && s.admCat !== 'SNQ'),
  );
  pushTuitionRows(t1, 'Tuition Fee 1st Yr');

  // 2nd Yr: 2ND YEAR non-LATERAL non-SNQ
  const t2 = ss.filter(s => s.year === '2ND YEAR' && s.admType !== 'LATERAL' && s.admCat !== 'SNQ');
  pushTuitionRows(t2, 'Tuition Fee 2nd Yr');

  // 3rd Yr: 3RD YEAR non-SNQ (includes LATERAL 3rd yr counted as regular)
  const t3 = ss.filter(s => s.year === '3RD YEAR' && s.admCat !== 'SNQ');
  pushTuitionRows(t3, 'Tuition Fee 3rd Yr');

  // ── Other SMP fee heads ──
  // Order matches reference HTML: dvp, adm, lab, rr, mag, idCard, sports, ass, lib, swf, twf, nss
  const otherHeads: { key: SMPFeeHead; label: string; libOnly?: true }[] = [
    { key: 'dvp',    label: 'DVP' },
    { key: 'adm',    label: 'ADMISSION' },
    { key: 'lab',    label: 'LAB' },
    { key: 'rr',     label: 'RR' },
    { key: 'mag',    label: 'MAGAZINE' },
    { key: 'idCard', label: 'ID CARD' },
    { key: 'sports', label: 'SPORTS' },
    { key: 'ass',    label: 'ASSOCIATION' },
    { key: 'lib',    label: 'LIBRARY', libOnly: true },
    { key: 'swf',    label: 'SWF' },
    { key: 'twf',    label: 'TWF' },
    { key: 'nss',    label: 'NSS' },
  ];

  for (const h of otherHeads) {
    // Library: only 1ST YEAR + LATERAL 2ND YEAR (all admCats)
    const eligible = h.libOnly
      ? ss.filter(s => s.year === '1ST YEAR' || (s.year === '2ND YEAR' && s.admType === 'LATERAL'))
      : ss;
    const tot = eligible.reduce((a, s) => a + amt(s, h.key), 0);
    if (eligible.length > 0 && tot > 0) {
      let toGov = 0, toSVK = 0, toSMP = 0;
      if (isAided) {
        if (h.key === 'dvp' || h.key === 'adm') {
          toGov = tot / 2; toSVK = tot / 2;
        } else if (h.key === 'lab' || h.key === 'rr' || h.key === 'mag' || h.key === 'idCard') {
          toGov = tot / 2; toSMP = tot / 2;
        } else {
          toSMP = tot;
        }
      } else {
        if (h.key === 'dvp' || h.key === 'adm') toSVK = tot;
        else toSMP = tot;
      }
      rows.push({
        slNo: nRef.n++, feeType: h.label,
        studentCount: eligible.length, feeAmountPerStudent: Math.round(tot / eligible.length),
        totalCollected: tot, toGov, toSVK, toSMP,
      });
    }
  }

  // ── Fine — from paid fee records, 100% to Government ──
  let fineCount = 0, fineTot = 0;
  for (const s of ss) {
    const f = finePaidMap.get(s.id) ?? 0;
    if (f > 0) { fineCount++; fineTot += f; }
  }
  if (fineTot > 0) {
    rows.push({
      slNo: nRef.n++, feeType: 'FINE',
      studentCount: fineCount, feeAmountPerStudent: Math.round(fineTot / fineCount),
      totalCollected: fineTot, toGov: fineTot, toSVK: 0, toSMP: 0,
    });
  }

  return rows;
}

function RemittanceTable({ dist, headerColor, className }: { dist: FeeDistRow[]; headerColor: string; className?: string }) {
  const totals = dist.reduce(
    (a, r) => ({ tot: a.tot + r.totalCollected, gov: a.gov + r.toGov, svk: a.svk + r.toSVK, smp: a.smp + r.toSMP }),
    { tot: 0, gov: 0, svk: 0, smp: 0 },
  );
  return (
    <div className={className ?? "bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee"}>
      <table className="w-full text-[11px]">
        <thead className={`sticky top-0 z-10 ${headerColor}`}>
          <tr>
            <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Sl</th>
            <th className="px-2 py-1.5 font-semibold" rowSpan={2}>Fee Type</th>
            <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Students</th>
            <th className="px-2 py-1.5 text-right font-semibold" rowSpan={2}>Fee Amt (₹)</th>
            <th className="px-2 py-1.5 text-right font-semibold" rowSpan={2}>Total Allotted</th>
            <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={3}>Fee Remittance (₹)</th>
          </tr>
          <tr>
            <th className="px-2 py-1 text-right font-semibold border-l border-[#CDE7E7]">To Govt.</th>
            <th className="px-2 py-1 text-right font-semibold">To SVK</th>
            <th className="px-2 py-1 text-right font-semibold">To SMP</th>
          </tr>
        </thead>
        <tbody>
          {dist.map((r, i) => (
            <tr key={r.slNo} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
              <td className="px-2 py-1.5 text-center text-gray-400">{r.slNo}</td>
              <td className="px-2 py-1.5 font-medium">{r.feeType}</td>
              <td className="px-2 py-1.5 text-center">{r.studentCount}</td>
              <td className="px-2 py-1.5 text-right">{fmt(r.feeAmountPerStudent)}</td>
              <td className="px-2 py-1.5 text-right font-semibold">{fmt(r.totalCollected)}</td>
              <td className="px-2 py-1.5 text-right border-l border-[#E3F1F1]">{r.toGov > 0 ? fmt(r.toGov) : '—'}</td>
              <td className="px-2 py-1.5 text-right">{r.toSVK > 0 ? fmt(r.toSVK) : '—'}</td>
              <td className="px-2 py-1.5 text-right">{r.toSMP > 0 ? fmt(r.toSMP) : '—'}</td>
            </tr>
          ))}
          {dist.length === 0 && (
            <tr><td colSpan={8} className="px-3 py-6 text-center text-gray-400">No data for the selected filters.</td></tr>
          )}
        </tbody>
        {dist.length > 0 && (
          <tfoot className={TFOOT}>
            <tr>
              <td className="px-2 py-2" colSpan={4}>GRAND TOTAL</td>
              <td className="px-2 py-2 text-right">{fmt(totals.tot)}</td>
              <td className="px-2 py-2 text-right border-l border-[#CDE7E7]">{fmt(totals.gov)}</td>
              <td className="px-2 py-2 text-right">{fmt(totals.svk)}</td>
              <td className="px-2 py-2 text-right">{fmt(totals.smp)}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

type DistTotals = { tot: number; gov: number; svk: number; smp: number };

function DistSummaryTable({ aidedCount, unaidedCount, totalCount, aidedTotals, unaidedTotals, grandTotals }: {
  aidedCount: number; unaidedCount: number; totalCount: number;
  aidedTotals: DistTotals; unaidedTotals: DistTotals; grandTotals: DistTotals;
}) {
  const rows = [
    { label: 'Aided Courses (CE, ME, EC, CS)', count: aidedCount,   t: aidedTotals,   bg: 'bg-indigo-50' },
    { label: 'Unaided Course (EE)',            count: unaidedCount, t: unaidedTotals, bg: 'bg-amber-50'  },
  ];
  return (
    <div>
      <table className="w-full text-[11px]">
        <thead className={`${ACCENT}`}>
          <tr>
            <th className="px-2 py-1.5 font-semibold">Course Type</th>
            <th className="px-2 py-1.5 text-center font-semibold">Students</th>
            <th className="px-2 py-1.5 text-right font-semibold">Total Fee Allotted</th>
            <th className="px-2 py-1.5 text-right font-semibold">To Government</th>
            <th className="px-2 py-1.5 text-right font-semibold">To SVK Management</th>
            <th className="px-2 py-1.5 text-right font-semibold">To SMP</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className={r.bg}>
              <td className="px-2 py-1.5 font-semibold">{r.label}</td>
              <td className="px-2 py-1.5 text-center">{r.count}</td>
              <td className="px-2 py-1.5 text-right">{fmt(r.t.tot)}</td>
              <td className="px-2 py-1.5 text-right text-red-700">{fmt(r.t.gov)}</td>
              <td className="px-2 py-1.5 text-right text-violet-700">{fmt(r.t.svk)}</td>
              <td className="px-2 py-1.5 text-right text-green-700">{fmt(r.t.smp)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className={TFOOT}>
          <tr>
            <td className="px-2 py-2">GRAND TOTAL</td>
            <td className="px-2 py-2 text-center">{totalCount}</td>
            <td className="px-2 py-2 text-right">{fmt(grandTotals.tot)}</td>
            <td className="px-2 py-2 text-right text-red-700">{fmt(grandTotals.gov)}</td>
            <td className="px-2 py-2 text-right text-violet-700">{fmt(grandTotals.svk)}</td>
            <td className="px-2 py-2 text-right text-green-700">{fmt(grandTotals.smp)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function CombinedDistTable({ aidedDist, unaidedDist, grandTotals, emptyText = 'No data for the selected filters.' }: {
  aidedDist: FeeDistRow[]; unaidedDist: FeeDistRow[]; grandTotals: DistTotals; emptyText?: string;
}) {
  const groups = [
    { key: 'a', label: 'Aided',   dist: aidedDist,   offset: 0,                labelCls: 'text-indigo-700', stripe: 'bg-indigo-50/40' },
    { key: 'u', label: 'Unaided', dist: unaidedDist, offset: aidedDist.length, labelCls: 'text-amber-700',  stripe: 'bg-amber-50/40'  },
  ];
  const empty = aidedDist.length === 0 && unaidedDist.length === 0;
  return (
    <div>
      <table className="w-full text-[11px]">
        <thead className={`sticky top-0 z-10 ${ACCENT}`}>
          <tr>
            <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Sl</th>
            <th className="px-2 py-1.5 font-semibold" rowSpan={2}>Course Type</th>
            <th className="px-2 py-1.5 font-semibold" rowSpan={2}>Fee Type</th>
            <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Students</th>
            <th className="px-2 py-1.5 text-right font-semibold" rowSpan={2}>Fee Amt (₹)</th>
            <th className="px-2 py-1.5 text-right font-semibold" rowSpan={2}>Total Allotted</th>
            <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={3}>Fee Remittance (₹)</th>
          </tr>
          <tr>
            <th className="px-2 py-1 text-right font-semibold border-l border-[#CDE7E7]">To Govt.</th>
            <th className="px-2 py-1 text-right font-semibold">To SVK</th>
            <th className="px-2 py-1 text-right font-semibold">To SMP</th>
          </tr>
        </thead>
        <tbody>
          {groups.flatMap((g) => g.dist.map((r, i) => (
            <tr key={`${g.key}-${r.slNo}`} className={i % 2 === 0 ? g.stripe : 'bg-white'}>
              <td className="px-2 py-1.5 text-center text-gray-400">{g.offset + i + 1}</td>
              <td className={`px-2 py-1.5 font-medium ${g.labelCls}`}>{g.label}</td>
              <td className="px-2 py-1.5 font-medium">{r.feeType}</td>
              <td className="px-2 py-1.5 text-center">{r.studentCount}</td>
              <td className="px-2 py-1.5 text-right">{fmt(r.feeAmountPerStudent)}</td>
              <td className="px-2 py-1.5 text-right font-semibold">{fmt(r.totalCollected)}</td>
              <td className="px-2 py-1.5 text-right border-l border-[#E3F1F1]">{r.toGov > 0 ? fmt(r.toGov) : '—'}</td>
              <td className="px-2 py-1.5 text-right">{r.toSVK > 0 ? fmt(r.toSVK) : '—'}</td>
              <td className="px-2 py-1.5 text-right">{r.toSMP > 0 ? fmt(r.toSMP) : '—'}</td>
            </tr>
          )))}
          {empty && (
            <tr><td colSpan={9} className="px-3 py-6 text-center text-gray-400">{emptyText}</td></tr>
          )}
        </tbody>
        {!empty && (
          <tfoot className={TFOOT}>
            <tr>
              <td className="px-2 py-2" colSpan={5}>GRAND TOTAL</td>
              <td className="px-2 py-2 text-right">{fmt(grandTotals.tot)}</td>
              <td className="px-2 py-2 text-right border-l border-[#CDE7E7]">{fmt(grandTotals.gov)}</td>
              <td className="px-2 py-2 text-right">{fmt(grandTotals.svk)}</td>
              <td className="px-2 py-2 text-right">{fmt(grandTotals.smp)}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

// ── Shared PDF helpers for Fee Distribution tab exports ──────────────────────

const PDF_HEAD: [number, number, number] = [55, 65, 81];
const PDF_WHITE: [number, number, number] = [255, 255, 255];
const PDF_NEAR_BLACK: [number, number, number] = [25, 25, 25];
const PDF_GRID: [number, number, number] = [210, 215, 220];
const PDF_PAD_H = 6; // left+right cellPadding of 3mm each

function pdfDateStr(): string {
  const d = new Date();
  return `${String(d.getDate()).padStart(2, '0')}-${d.toLocaleString('en-US', { month: 'short' })}-${String(d.getFullYear()).slice(2)}`;
}

/** Measures every column except `flexibleIdx` from header/body/footer content, giving the
 *  leftover page width to the flexible column (with a minimum floor), scaling fixed columns
 *  down proportionally if needed so the table never exceeds `usableWidth`. */
function computeAutoWidths(
  fontSize: number,
  headers: string[],
  rows: (string | number)[][],
  flexibleIdx: number,
  usableWidth: number,
  minFlexible = 30,
): number[] {
  const measureDoc = new jsPDF({ unit: 'mm', format: 'a4' });
  measureDoc.setFontSize(fontSize);

  let fixedTotal = 0;
  const widths = headers.map((h, idx) => {
    if (idx === flexibleIdx) return 0;
    measureDoc.setFont('helvetica', 'bold');
    let w = measureDoc.getTextWidth(h);
    measureDoc.setFont('helvetica', 'normal');
    for (const row of rows) {
      const cw = measureDoc.getTextWidth(String(row[idx] ?? ''));
      if (cw > w) w = cw;
    }
    const colW = w + PDF_PAD_H + 1.5;
    fixedTotal += colW;
    return colW;
  });

  const availableForFixed = usableWidth - minFlexible;
  if (fixedTotal > availableForFixed) {
    const scale = availableForFixed / fixedTotal;
    for (let i = 0; i < widths.length; i++) if (i !== flexibleIdx) widths[i] *= scale;
    fixedTotal = availableForFixed;
  }
  widths[flexibleIdx] = usableWidth - fixedTotal;
  return widths;
}

function pdfHeader(doc: JsPDFDoc, title: string, chips: string, pageW: number, margin: number): number {
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...PDF_NEAR_BLACK);
  doc.text(title, pageW / 2, 13, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(100, 116, 139);
  doc.text(chips, pageW / 2, 19, { align: 'center' });
  doc.setFontSize(7); doc.setTextColor(150, 150, 150);
  doc.text(`Generated: ${pdfDateStr()}`, pageW / 2, 24, { align: 'center' });
  doc.setDrawColor(...PDF_GRID); doc.setLineWidth(0.2);
  doc.line(margin, 26.5, pageW - margin, 26.5);
  doc.setTextColor(...PDF_NEAR_BLACK);
  return 31;
}

function pdfFooter(doc: JsPDFDoc, footerLabel: string, margin: number): void {
  const pages = (doc as unknown as { internal: { getNumberOfPages(): number } }).internal.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    const H = doc.internal.pageSize.getHeight();
    const W = doc.internal.pageSize.getWidth();
    doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5); doc.setTextColor(160, 160, 160);
    doc.text(footerLabel, margin, H - 5);
    doc.text(`Page ${p} of ${pages}`, W - margin, H - 5, { align: 'right' });
  }
}

// ── PDF: SMP Students Statistics Summary ─────────────────────────────────────

async function exportStudentStatsAndDistSummaryPdf(
  studentStats: Record<Course, { yr1: { reg: number; snq: number; total: number }; yr2: { reg: number; lat: number; snq: number; total: number }; yr3: { reg: number; snq: number; total: number }; grand: number }>,
  grandStatTotals: { yr1: { reg: number; snq: number; total: number }; yr2: { reg: number; lat: number; snq: number; total: number }; yr3: { reg: number; snq: number; total: number }; grand: number },
  aidedCount: number, aidedTotals: { tot: number; gov: number; svk: number; smp: number },
  unaidedCount: number, unaidedTotals: { tot: number; gov: number; svk: number; smp: number },
  totalStudents: number, grandTotals: { tot: number; gov: number; svk: number; smp: number },
  academicYear: string,
): Promise<void> {
  await needPdf();
  const margin = 12;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const usableW = pageW - margin * 2;

  const afterHeader = pdfHeader(doc, 'SMP Students Statistics & Fee Distribution Summary', `AY ${academicYear}`, pageW, margin);

  // ── Table 1: Student Statistics ──
  const statsHeaders = ['Sl', 'Course', '1st Yr Reg', '1st Yr SNQ', '1st Yr Total', '2nd Yr Reg', '2nd Yr Lat', '2nd Yr SNQ', '2nd Yr Total', '3rd Yr Reg', '3rd Yr SNQ', '3rd Yr Total', 'Grand Total'];
  const STATS_COURSE_IDX = 1;

  const statsBody: (string | number)[][] = COURSES.map((c, i) => {
    const st = studentStats[c];
    const courseType = (AIDED_COURSES as Course[]).includes(c) ? 'Aided' : 'Unaided';
    return [i + 1, `${c} (${courseType})`, st.yr1.reg || '—', st.yr1.snq || '—', st.yr1.total || '—', st.yr2.reg || '—', st.yr2.lat || '—', st.yr2.snq || '—', st.yr2.total || '—', st.yr3.reg || '—', st.yr3.snq || '—', st.yr3.total || '—', st.grand || '—'];
  });
  const statsFootRow: (string | number)[] = ['', 'GRAND TOTAL', grandStatTotals.yr1.reg, grandStatTotals.yr1.snq, grandStatTotals.yr1.total, grandStatTotals.yr2.reg, grandStatTotals.yr2.lat, grandStatTotals.yr2.snq, grandStatTotals.yr2.total, grandStatTotals.yr3.reg, grandStatTotals.yr3.snq, grandStatTotals.yr3.total, grandStatTotals.grand];

  const statsWidths = computeAutoWidths(8, statsHeaders, [...statsBody, statsFootRow], STATS_COURSE_IDX, usableW, 40);

  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...PDF_NEAR_BLACK);
  doc.text('SMP Students Statistics Summary', margin, afterHeader);

  autoTable(doc, {
    startY: afterHeader + 3, margin: { left: margin, right: margin },
    head: [[
      { content: 'Sl', rowSpan: 2 }, { content: 'Course', rowSpan: 2 },
      { content: '1st Year', colSpan: 3 }, { content: '2nd Year', colSpan: 4 }, { content: '3rd Year', colSpan: 3 },
      { content: 'Grand Total', rowSpan: 2 },
    ], [
      'Regular', 'SNQ', 'Total', 'Regular', 'Lateral', 'SNQ', 'Total', 'Regular', 'SNQ', 'Total',
    ]],
    body: [...statsBody, statsFootRow],
    headStyles: { fillColor: PDF_HEAD, textColor: PDF_WHITE, fontStyle: 'bold', fontSize: 8, halign: 'center', cellPadding: 2, lineWidth: 0 },
    bodyStyles: { fontSize: 8, cellPadding: 2, fillColor: PDF_WHITE, textColor: PDF_NEAR_BLACK, lineColor: PDF_GRID, lineWidth: 0.18, halign: 'center' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: Object.fromEntries(statsWidths.map((w, i) => [i, { cellWidth: w, halign: i === STATS_COURSE_IDX ? 'left' : 'center' }])),
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === statsBody.length) {
        data.cell.styles.fillColor = PDF_HEAD;
        data.cell.styles.textColor = PDF_WHITE;
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  // ── Table 2: Fee Distribution Summary ──
  const afterStats = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  const distHeaders = ['Course Type', 'Students', 'Total Fee Allotted', 'To Government', 'To SVK Management', 'To SMP'];
  const DIST_COURSE_TYPE_IDX = 0;

  const distBody: (string | number)[][] = [
    ['Aided Courses (CE, ME, EC, CS)', aidedCount, numPdf(aidedTotals.tot), numPdf(aidedTotals.gov), numPdf(aidedTotals.svk), numPdf(aidedTotals.smp)],
    ['Unaided Course (EE)', unaidedCount, numPdf(unaidedTotals.tot), numPdf(unaidedTotals.gov), numPdf(unaidedTotals.svk), numPdf(unaidedTotals.smp)],
  ];
  const distFootRow: (string | number)[] = ['GRAND TOTAL', totalStudents, numPdf(grandTotals.tot), numPdf(grandTotals.gov), numPdf(grandTotals.svk), numPdf(grandTotals.smp)];

  const distWidths = computeAutoWidths(9, distHeaders, [...distBody, distFootRow], DIST_COURSE_TYPE_IDX, usableW, 55);

  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...PDF_NEAR_BLACK);
  doc.text('Fee Distribution Summary', margin, afterStats);

  autoTable(doc, {
    startY: afterStats + 3, margin: { left: margin, right: margin },
    head: [distHeaders],
    body: [...distBody, distFootRow],
    headStyles: { fillColor: PDF_HEAD, textColor: PDF_WHITE, fontStyle: 'bold', fontSize: 9, cellPadding: 3, lineWidth: 0 },
    bodyStyles: { fontSize: 9, cellPadding: 3, fillColor: PDF_WHITE, textColor: PDF_NEAR_BLACK, lineColor: PDF_GRID, lineWidth: 0.18 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: Object.fromEntries(distWidths.map((w, i) => [i, { cellWidth: w, halign: i === DIST_COURSE_TYPE_IDX ? 'left' : (i === 1 ? 'center' : 'right') }])),
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === distBody.length) {
        data.cell.styles.fillColor = PDF_HEAD;
        data.cell.styles.textColor = PDF_WHITE;
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  pdfFooter(doc, `Student Statistics & Fee Distribution Summary ${academicYear}`, margin);
  doc.save(`SMP_Student_Stats_Fee_Distribution_Summary_${academicYear}.pdf`);
}

// ── PDF: Fee Remittance Abstract (Aided / Unaided) ───────────────────────────

async function exportRemittanceDistPdf(dist: FeeDistRow[], label: string, academicYear: string): Promise<void> {
  await needPdf();
  const margin = 14;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const usableW = pageW - margin * 2;

  const headers = ['Sl', 'Fee Type', 'Students', 'Fee Amt (₹)', 'Total Allotted', 'To Govt.', 'To SVK', 'To SMP'];
  const FEE_TYPE_IDX = 1;

  const totals = dist.reduce(
    (a, r) => ({ tot: a.tot + r.totalCollected, gov: a.gov + r.toGov, svk: a.svk + r.toSVK, smp: a.smp + r.toSMP }),
    { tot: 0, gov: 0, svk: 0, smp: 0 },
  );

  const body: (string | number)[][] = dist.map((r) => [
    r.slNo, r.feeType, r.studentCount, numPdf(r.feeAmountPerStudent), numPdf(r.totalCollected),
    r.toGov > 0 ? numPdf(r.toGov) : '—', r.toSVK > 0 ? numPdf(r.toSVK) : '—', r.toSMP > 0 ? numPdf(r.toSMP) : '—',
  ]);
  const footRow: (string | number)[] = ['', 'GRAND TOTAL', '', '', numPdf(totals.tot), numPdf(totals.gov), numPdf(totals.svk), numPdf(totals.smp)];

  const widths = computeAutoWidths(8.5, headers, [...body, footRow], FEE_TYPE_IDX, usableW, 40);

  const afterHeader = pdfHeader(doc, 'Fee Remittance Abstract', `${label}  ·  AY ${academicYear}`, pageW, margin);

  autoTable(doc, {
    startY: afterHeader, margin: { left: margin, right: margin },
    head: [headers],
    body: dist.length > 0 ? [...body, footRow] : [['', 'No data for the selected filters.', '', '', '', '', '', '']],
    headStyles: { fillColor: PDF_HEAD, textColor: PDF_WHITE, fontStyle: 'bold', fontSize: 8.5, cellPadding: { top: 2.5, right: 3, bottom: 2.5, left: 3 }, lineWidth: 0 },
    bodyStyles: { fontSize: 8.5, cellPadding: { top: 2.5, right: 3, bottom: 2.5, left: 3 }, fillColor: PDF_WHITE, textColor: PDF_NEAR_BLACK, lineColor: PDF_GRID, lineWidth: 0.18 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: Object.fromEntries(widths.map((w, i) => [i, { cellWidth: w, halign: i === 0 ? 'center' : i === FEE_TYPE_IDX ? 'left' : i === 2 ? 'center' : 'right' }])),
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === body.length) {
        data.cell.styles.fillColor = PDF_HEAD;
        data.cell.styles.textColor = PDF_WHITE;
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  pdfFooter(doc, `Fee Remittance Abstract — ${label} ${academicYear}`, margin);
  doc.save(`Fee_Remittance_Abstract_${label.replace(/[^a-zA-Z0-9]/g, '_')}_${academicYear}.pdf`);
}

// ── Remittance Modal ─────────────────────────────────────────────────────────

function RemittanceModal({
  payee,
  academicYear,
  knownRemittances,
  editing,
  onClose,
  scope = 'main',
  heads = GOV_HEADS,
}: {
  payee: RemittancePayee;
  academicYear: AcademicYear;
  /** Remittances already loaded by the tracker (recorded in / belonging to the viewed year) */
  knownRemittances: FeeRemittance[];
  editing?: FeeRemittance | null;
  onClose: () => void;
  scope?: RemittanceScope;
  heads?: { key: keyof GovHeadAmounts; label: string }[];
}) {
  // "Recorded in" year never changes on edit; "belongs to" = recorded year or up to 3 years back.
  const recordedYear: AcademicYear = editing ? editing.academicYear : academicYear;
  const yearOptions = useMemo(() => {
    const list: AcademicYear[] = [recordedYear];
    for (let i = 0; i < 3; i++) {
      const prev = previousAcademicYear(list[list.length - 1]);
      if (!prev) break;
      list.push(prev);
    }
    if (editing?.forYear && !list.includes(editing.forYear)) list.push(editing.forYear);
    return list;
  }, [recordedYear, editing]);
  const [forYear, setForYear] = useState<AcademicYear>(editing ? remittanceYear(editing) : academicYear);

  // Phases are numbered separately per belongs-to year. For a year other than the one
  // already loaded, also read that year's tracker so its original phases are counted.
  const { remittances: otherYearRemittances } = useFeeRemittances(forYear !== academicYear ? forYear : null, scope);
  const nextNum = useMemo(() => {
    const seen = new Set<string>();
    let max = 0;
    for (const r of [...knownRemittances, ...otherYearRemittances]) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      if (r.payee !== payee || remittanceYear(r) !== forYear || r.id === editing?.id) continue;
      const n = parseInt(r.phase);
      if (!isNaN(n) && n > max) max = n;
    }
    return max + 1;
  }, [knownRemittances, otherYearRemittances, payee, forYear, editing]);

  // null = follow the auto-suggestion (re-suggests when the year changes); a typed value sticks.
  const [phaseInput,  setPhaseInput]  = useState<string | null>(editing ? editing.phase : null);
  const phase = phaseInput ?? `${ordinal(nextNum)} Phase`;
  const [date,        setDate]        = useState(editing ? editing.date : new Date().toISOString().split('T')[0]);
  const [paymentMode, setPaymentMode] = useState<RemittanceMode>(editing ? editing.paymentMode : (payee === 'GOV' ? 'Online' : 'NEFT'));
  const [reference,   setReference]   = useState(editing ? editing.reference : '');
  const [remarks,     setRemarks]     = useState(editing ? editing.remarks : '');
  const [govHeads,    setGovHeads]    = useState<GovHeadAmounts>(editing?.govHeads ? { ...editing.govHeads } : { ...EMPTY_GOV_HEADS });
  const [govHeadRefs, setGovHeadRefs] = useState<GovHeadRefs>(editing?.govHeadRefs ? { ...editing.govHeadRefs } : { ...EMPTY_GOV_HEAD_REFS });
  const [amount,      setAmount]      = useState<number | ''>(editing ? editing.amount : '');
  const [challanFile, setChallanFile] = useState<File | null>(null);
  const [removeChallan, setRemoveChallan] = useState(false);
  const [headChallanFiles,   setHeadChallanFiles]   = useState<Partial<Record<keyof GovHeadAmounts, File>>>({});
  const [headChallanRemoved, setHeadChallanRemoved] = useState<Partial<Record<keyof GovHeadAmounts, boolean>>>({});
  const [saving,      setSaving]      = useState(false);
  const [err,         setErr]         = useState('');

  const govTotal = heads.reduce((s, { key }) => s + (govHeads[key] || 0), 0);

  function validateFile(file: File): string | null {
    if (file.size > 5 * 1024 * 1024) return 'File must be under 5 MB';
    if (!/\.(pdf|jpe?g|png)$/i.test(file.name)) return 'Only PDF, JPG or PNG files are allowed';
    return null;
  }

  function handleFileChange(file: File | null) {
    if (!file) { setChallanFile(null); return; }
    const invalid = validateFile(file);
    if (invalid) { setErr(invalid); return; }
    setErr('');
    setRemoveChallan(false);
    setChallanFile(file);
  }

  function handleHeadFileChange(key: keyof GovHeadAmounts, file: File | null) {
    if (!file) return;
    const invalid = validateFile(file);
    if (invalid) { setErr(invalid); return; }
    setErr('');
    setHeadChallanRemoved((prev) => ({ ...prev, [key]: false }));
    setHeadChallanFiles((prev) => ({ ...prev, [key]: file }));
  }

  function handleRemoveHeadChallan(key: keyof GovHeadAmounts) {
    setHeadChallanFiles((prev) => { const next = { ...prev }; delete next[key]; return next; });
    setHeadChallanRemoved((prev) => ({ ...prev, [key]: true }));
  }

  function updateHead(key: keyof GovHeadAmounts, val: string) {
    setGovHeads((prev) => ({ ...prev, [key]: parseFloat(val) || 0 }));
  }

  function updateHeadRef(key: keyof GovHeadRefs, val: string) {
    setGovHeadRefs((prev) => ({ ...prev, [key]: val }));
  }

  async function handleSave() {
    if (!phase.trim()) { setErr('Phase is required'); return; }
    if (!date)         { setErr('Date is required');  return; }
    const finalAmount = payee === 'GOV' ? govTotal : (typeof amount === 'number' ? amount : 0);
    if (finalAmount <= 0) { setErr('Enter a valid amount'); return; }
    const finalReference = payee === 'GOV'
      ? [...new Set(Object.values(govHeadRefs).map((v) => v.trim()).filter(Boolean))].join(', ')
      : reference.trim();
    setSaving(true);
    setErr('');
    try {
      const payload = {
        academicYear: recordedYear,
        forYear,
        payee,
        phase: phase.trim(),
        date,
        paymentMode,
        reference: finalReference,
        amount: finalAmount,
        ...(payee === 'GOV' ? { govHeads, govHeadRefs } : {}),
        remarks: remarks.trim(),
      };
      if (editing) {
        await updateFeeRemittance(editing.id, payload, {
          challanFile: challanFile ?? undefined,
          removeChallan,
          previousChallanPath: editing.challanPath,
          headChallans: headChallanFiles,
          removeHeadChallans: headChallanRemoved,
          previousHeadChallans: editing.govHeadChallans,
        }, scope);
      } else {
        await addFeeRemittance(payload, { challanFile: challanFile ?? undefined, headChallans: headChallanFiles }, scope);
      }
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to save');
      setSaving(false);
    }
  }

  const payeeLabel   = payee === 'GOV' ? 'Government (K2)' : payee === 'SVK' ? 'SVK Management' : 'SMP';
  const refLabel     = payee === 'GOV' ? 'K2 Challan Ref'  : 'Cheque / NEFT Ref';
  const challanLabel = payee === 'GOV' ? 'K2 Challan Copy' : 'Payment Proof Copy';
  const inp     = 'w-full rounded-xl border border-[#CDE7E7] px-2.5 py-1.5 text-sm bg-white text-[#262B35] focus:outline-none focus:ring-2 focus:ring-[#0F8B8D]/25 focus:border-[#0F8B8D]';
  const amtInp  = inp + ' text-right tabular-nums [appearance:none] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none';
  const fileInp = 'w-full text-xs text-gray-500 file:mr-2 file:py-1 file:px-2 file:rounded file:border-0 file:bg-gray-100 file:text-xs file:font-semibold file:text-gray-700 hover:file:bg-gray-200';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[#0B2E30]/45" onClick={onClose} />
      <div className="font-wp relative bg-white rounded-2xl border border-[#CDE7E7] shadow-2xl w-full max-w-md flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#CDE7E7] bg-[#F2FAFA]">
          <div>
            <p className="text-sm font-semibold text-[#0B6567]">{editing ? 'Edit Remittance' : 'Record Remittance'}</p>
            <p className="text-xs text-gray-400 mt-0.5">{payeeLabel}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-3 overflow-y-auto max-h-[70vh]">
          <div>
            <label className="text-xs font-semibold text-gray-500 block mb-0.5">Belongs to Academic Year</label>
            <select className={inp} value={forYear} onChange={(e) => setForYear(e.target.value as AcademicYear)}>
              {yearOptions.map((y) => (
                <option key={y} value={y}>{y}{y === recordedYear ? ' (current)' : ' — previous year dues'}</option>
              ))}
            </select>
            {forYear !== recordedYear && (
              <p className="mt-1 text-[11px] text-amber-700">
                Clears {forYear} dues — counted in the {forYear} tracker, not in {recordedYear}&apos;s balance.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-xs font-semibold text-gray-500 block mb-0.5">Phase {forYear !== recordedYear && <span className="font-normal text-gray-400">({forYear})</span>}</label>
              <input className={inp} value={phase} onChange={(e) => setPhaseInput(e.target.value)} placeholder="e.g. 1st Phase" />
            </div>
            <div>
              <label className="text-xs font-semibold text-gray-500 block mb-0.5">Date</label>
              <input type="date" className={inp} value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>

          <div className={payee === 'GOV' ? '' : 'grid grid-cols-2 gap-2'}>
            <div>
              <label className="text-xs font-semibold text-gray-500 block mb-0.5">Payment Mode</label>
              <select className={inp} value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as RemittanceMode)}>
                <option value="Online">Online</option>
                <option value="NEFT">NEFT</option>
                <option value="Cheque">Cheque</option>
              </select>
            </div>
            {payee !== 'GOV' && (
              <div>
                <label className="text-xs font-semibold text-gray-500 block mb-0.5">{refLabel}</label>
                <input className={inp} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Ref / Challan No." />
              </div>
            )}
          </div>

          {payee === 'GOV' ? (
            <>
              <div className="border-t border-[#E3F1F1] pt-3 space-y-2">
                <p className="text-xs font-bold uppercase text-gray-400 mb-1">Amount, K2 Challan Ref &amp; Soft Copy per Fee Head</p>
                {heads.map(({ key, label }) => {
                  const existingChallan = editing?.govHeadChallans?.[key];
                  const showExisting = existingChallan && !headChallanRemoved[key] && !headChallanFiles[key];
                  return (
                    <div key={key} className="border border-[#E3F1F1] rounded-lg p-1.5 space-y-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm text-gray-600 w-16 shrink-0">{label}</span>
                        <input
                          type="number" min="0" step="1"
                          className={amtInp + ' flex-1 min-w-0'}
                          value={govHeads[key] || ''}
                          onChange={(e) => updateHead(key, e.target.value)}
                          placeholder="0"
                        />
                        <input
                          type="text"
                          className={inp + ' flex-1 min-w-0'}
                          value={govHeadRefs[key]}
                          onChange={(e) => updateHeadRef(key, e.target.value)}
                          placeholder="Challan Ref"
                        />
                      </div>
                      <div className="pl-[4.75rem]">
                        {showExisting ? (
                          <div className="flex items-center gap-2 text-[11px]">
                            <a href={existingChallan.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">View</a>
                            <button type="button" className="text-gray-500 hover:text-gray-700" onClick={() => downloadFile(existingChallan.url, `${label}_${phase}.pdf`)}>Download</button>
                            <button type="button" className="ml-auto text-gray-400 hover:text-red-500" onClick={() => handleRemoveHeadChallan(key)}>Remove</button>
                          </div>
                        ) : (
                          <>
                            <input
                              type="file"
                              accept=".pdf,.jpg,.jpeg,.png"
                              className={`${fileInp} text-[11px] file:text-[11px]`}
                              onChange={(e) => handleHeadFileChange(key, e.target.files?.[0] ?? null)}
                            />
                            {headChallanRemoved[key] && <p className="text-[10px] text-amber-600 mt-0.5">Current file will be removed on save.</p>}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-between items-center bg-[#DDF0F0]/40 border border-[#0F8B8D]/25 rounded-lg px-3 py-2">
                <span className="text-sm font-bold text-[#0B6567]">Total</span>
                <span className="text-base font-bold text-[#0B6567] tabular-nums">{fmt(govTotal)}</span>
              </div>
            </>
          ) : (
            <div>
              <label className="text-xs font-semibold text-gray-500 block mb-0.5">Amount (₹)</label>
              <input
                type="number" min="0" step="1"
                className={amtInp}
                value={amount === '' ? '' : amount}
                onChange={(e) => setAmount(e.target.value === '' ? '' : parseFloat(e.target.value) || 0)}
                placeholder="0"
              />
            </div>
          )}

          {payee !== 'GOV' && (
          <div>
            <label className="text-xs font-semibold text-gray-500 block mb-0.5">{challanLabel} (optional)</label>
            {editing?.challanUrl && !removeChallan && !challanFile ? (
              <div className="flex items-center gap-2 text-xs bg-gray-50 border border-[#CDE7E7] rounded px-2 py-1.5">
                <a href={editing.challanUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">View</a>
                <button type="button" className="text-gray-500 hover:text-gray-700" onClick={() => downloadFile(editing.challanUrl!, `${payeeLabel}_${phase}.pdf`)}>Download</button>
                <button type="button" className="ml-auto text-gray-400 hover:text-red-500 shrink-0" onClick={() => setRemoveChallan(true)}>Remove</button>
              </div>
            ) : (
              <>
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  className={fileInp}
                  onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
                />
                {removeChallan && <p className="text-[10px] text-amber-600 mt-1">Current file will be removed on save.</p>}
              </>
            )}
          </div>
          )}

          <div>
            <label className="text-xs font-semibold text-gray-500 block mb-0.5">Remarks</label>
            <input className={inp} value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional" />
          </div>

          {err && <p className="text-red-500 text-xs">{err}</p>}
        </div>

        {/* Footer */}
        <div className="flex gap-2 justify-end px-5 py-3 border-t border-[#E3F1F1]">
          <button type="button" onClick={onClose} className={BTN_GRAY}>Cancel</button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className={BTN_PRIMARY}
          >
            {saving ? (challanFile ? 'Uploading…' : 'Saving…') : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Remittance Tracker panel (shared by Fee Distribution & WP Fee Distribution) ──

function govPayableFromDist(dist: FeeDistRow[]): GovHeadAmounts {
  const sg = (fn: (t: string) => boolean) => dist.filter((r) => fn(r.feeType)).reduce((s, r) => s + r.toGov, 0);
  return {
    tuition:  sg((t) => t.startsWith('Tuition')),
    dvp:      sg((t) => t === 'DVP'),
    adm:      sg((t) => t === 'ADMISSION'),
    lab:      sg((t) => t === 'LAB'),
    rr:       sg((t) => t === 'RR'),
    magazine: sg((t) => t === 'MAGAZINE'),
    idCard:   sg((t) => t === 'ID CARD'),
    fine:     sg((t) => t === 'FINE'),
  };
}

const byPhaseNum = (a: FeeRemittance, b: FeeRemittance) => (parseInt(a.phase) || 999) - (parseInt(b.phase) || 999);

/** Payment-log order: the viewed year's entries first (by phase), then other years newest-first. */
function sortLogEntries<T extends FeeRemittance>(list: T[], viewYear: string): T[] {
  return [...list].sort((a, b) => {
    const ya = remittanceYear(a), yb = remittanceYear(b);
    if (ya !== yb) {
      if (ya === viewYear) return -1;
      if (yb === viewYear) return 1;
      return yb.localeCompare(ya);
    }
    return byPhaseNum(a, b) || a.date.localeCompare(b.date);
  });
}

/** Year filter chips for a payment log — only shown when entries span more than one year. */
function RemittanceYearChips({ entries, viewYear, value, onChange }: {
  entries: FeeRemittance[];
  viewYear: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const years = [...new Set(entries.map(remittanceYear))].sort((a, b) => (a === viewYear ? -1 : b === viewYear ? 1 : b.localeCompare(a)));
  if (years.length < 2) return null;
  const chip = (key: string, label: string, list: FeeRemittance[]) => {
    const active = value === key;
    return (
      <button
        key={key}
        type="button"
        onClick={() => onChange(key)}
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
          active ? 'border-[#0F8B8D] bg-[#0F8B8D] text-white' : 'border-[#CDE7E7] bg-white text-[#0B6567] hover:bg-[#F2FAFA]'
        }`}
      >
        {label}
        <span className={`tabular-nums ${active ? 'text-white/85' : 'text-gray-400'}`}>{list.length} · {fmt(list.reduce((s, r) => s + r.amount, 0))}</span>
      </button>
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {chip('ALL', 'All years', entries)}
      {years.map((y) => chip(y, y === viewYear ? `${y} (current)` : y, entries.filter((r) => remittanceYear(r) === y)))}
    </div>
  );
}

/** Small badge on a log row whose belongs-to / recorded year differs from the viewed tracker year. */
function RemittanceYearBadge({ r, viewYear }: { r: FeeRemittance; viewYear: string }) {
  const forYear = remittanceYear(r);
  if (forYear !== viewYear) {
    return <span className="shrink-0 whitespace-nowrap rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-800" title={`Clears ${forYear} dues — not counted in ${viewYear}'s balance`}>for {forYear}</span>;
  }
  if (r.academicYear !== viewYear) {
    return <span className="shrink-0 whitespace-nowrap rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 text-[10.5px] font-medium text-sky-800" title={`Recorded in the ${r.academicYear} tracker as a previous-year dues payment`}>paid in {r.academicYear}</span>;
  }
  return null;
}

/** Remount with `key={trackerTab}` so edit/delete-confirm state resets on payee switch. */
function RemittanceTrackerPanel({
  scope,
  academicYear,
  trackerTab,
  payable: grandTotals,
  govPayableByHead,
  heads = GOV_HEADS,
  pdfLabelPrefix = '',
}: {
  scope: RemittanceScope;
  academicYear: string;
  trackerTab: RemittancePayee | 'CONSOLIDATED';
  payable: { gov: number; svk: number; smp: number };
  govPayableByHead: GovHeadAmounts;
  heads?: { key: keyof GovHeadAmounts; label: string }[];
  pdfLabelPrefix?: string;
}) {
  // ── Remittance tracker ────────────────────────────────────────────────────
  // Loaded = recorded in this year + recorded later but belonging to this year.
  const { remittances } = useFeeRemittances((academicYear as AcademicYear) || null, scope);

  // Only payments that BELONG to this year count against this year's payable/balance.
  const thisYearRemittances = useMemo(() => remittances.filter((r) => remittanceYear(r) === academicYear), [remittances, academicYear]);
  // Recorded here but clearing an earlier year's dues — listed, never in this year's balance.
  const prevDuesRemittances = useMemo(
    () => remittances.filter((r) => r.academicYear === academicYear && remittanceYear(r) !== academicYear),
    [remittances, academicYear],
  );
  const prevDuesPaid = useMemo(() => {
    const m = { GOV: 0, SVK: 0, SMP: 0 } as Record<RemittancePayee, number>;
    for (const r of prevDuesRemittances) m[r.payee] += r.amount;
    return m;
  }, [prevDuesRemittances]);
  const tabPrevDuesPaid = trackerTab === 'CONSOLIDATED' ? 0 : prevDuesPaid[trackerTab];
  // Payment-log entries per payee (this year + previous-year dues), with a year filter.
  const logFor = (payee: RemittancePayee) => sortLogEntries([...thisYearRemittances, ...prevDuesRemittances].filter((r) => r.payee === payee), academicYear);
  const [logYear, setLogYear] = useState<string>('ALL');
  const applyLogYear = <T extends FeeRemittance>(list: T[]) => (logYear === 'ALL' ? list : list.filter((r) => remittanceYear(r) === logYear));

  const govRemittances = useMemo(() => thisYearRemittances.filter((r) => r.payee === 'GOV').sort(byPhaseNum), [thisYearRemittances]);
  const svkRemittances = useMemo(() => thisYearRemittances.filter((r) => r.payee === 'SVK').sort(byPhaseNum), [thisYearRemittances]);
  const smpRemittances = useMemo(() => thisYearRemittances.filter((r) => r.payee === 'SMP').sort(byPhaseNum), [thisYearRemittances]);

  const govPaidByHead = useMemo((): GovHeadAmounts => {
    const h = { ...EMPTY_GOV_HEADS };
    for (const r of govRemittances) if (r.govHeads) for (const k of Object.keys(h) as (keyof GovHeadAmounts)[]) h[k] += r.govHeads[k] ?? 0;
    return h;
  }, [govRemittances]);

  const govPhaseMap = useMemo(() => {
    const m = new Map<string, GovHeadAmounts & { total: number }>();
    for (const r of govRemittances) {
      if (!r.govHeads) continue;
      const e = m.get(r.phase) ?? { ...EMPTY_GOV_HEADS, total: 0 };
      for (const k of Object.keys(EMPTY_GOV_HEADS) as (keyof GovHeadAmounts)[]) e[k] += r.govHeads[k] ?? 0;
      e.total += r.amount;
      m.set(r.phase, e);
    }
    return m;
  }, [govRemittances]);

  const govPhases     = useMemo(() => [...govPhaseMap.keys()].sort((a, b) => (parseInt(a) || 999) - (parseInt(b) || 999)), [govPhaseMap]);
  const govTotalPaid  = useMemo(() => govRemittances.reduce((s, r) => s + r.amount, 0), [govRemittances]);
  const svkPaid       = useMemo(() => svkRemittances.reduce((s, r) => s + r.amount, 0), [svkRemittances]);
  const smpPaid       = useMemo(() => smpRemittances.reduce((s, r) => s + r.amount, 0), [smpRemittances]);

  const [showModal,        setShowModal]        = useState(false);
  const [editingRemittance, setEditingRemittance] = useState<FeeRemittance | null>(null);
  const [deleteConfirming, setDeleteConfirming] = useState<string | null>(null);

  function getAttachments(r: FeeRemittance): { label: string; url: string }[] {
    const list: { label: string; url: string }[] = [];
    if (r.govHeadChallans) {
      for (const { key, label } of GOV_HEADS) {
        const c = r.govHeadChallans[key];
        if (c) list.push({ label, url: c.url });
      }
    }
    if (r.challanUrl) list.push({ label: r.govHeadChallans ? 'Payment Copy' : 'Attachment', url: r.challanUrl });
    return list;
  }

  async function handleDelete(id: string) {
    const r = remittances.find((r) => r.id === id);
    try { await deleteFeeRemittance(id, r?.challanPath, r?.govHeadChallans, scope); } catch { /* snapshot listener auto-updates on success */ }
    setDeleteConfirming(null);
  }

  return (
    <>
        <div className="flex-1 min-h-0 flex flex-col gap-3">
          <div className="flex-1 min-h-0 overflow-auto scroll-fee pr-0.5">
          {/* ── GOV panel ── */}
          {trackerTab === 'GOV' && (() => {
            const balance = grandTotals.gov - govTotalPaid;
            const log      = logFor('GOV');
            const shownLog = applyLogYear(log);
            return (
              <>
                <div className="flex flex-col gap-4">
<div className="flex flex-col gap-3">
<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
<div className="flex items-center gap-1.5 order-2">
                  {[
                    { label: 'Total Payable', value: grandTotals.gov, color: 'text-red-700',   bg: 'bg-red-50',   border: 'border-red-200'   },
                    { label: 'Total Paid',    value: govTotalPaid,    color: 'text-green-700', bg: 'bg-green-50', border: 'border-green-200' },
                    {
                      label: 'Balance',
                      value: balance,
                      color:  balance > 0 ? 'text-amber-700'   : balance < 0 ? 'text-red-600'   : 'text-emerald-700',
                      bg:     balance > 0 ? 'bg-amber-50'      : balance < 0 ? 'bg-red-50'      : 'bg-emerald-50',
                      border: balance > 0 ? 'border-amber-200' : balance < 0 ? 'border-red-300' : 'border-emerald-200',
                    },
                  ].map((c) => (
                    <div key={c.label} className={`inline-flex items-center gap-1.5 rounded-full border ${c.border} ${c.bg} px-3 py-[5px] whitespace-nowrap`}>
                      <span className="text-[10px] font-medium text-[#5B6371] uppercase tracking-wide">{c.label}</span>
                      <span className={`text-[13px] font-semibold tabular-nums ${c.color}`}>{fmt(c.value)}</span>
                    </div>
                  ))}
                  {tabPrevDuesPaid > 0 && (
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50/70 px-3 py-[5px] whitespace-nowrap" title="Recorded this year against earlier years' dues — not part of this year's Paid/Balance">
                      <span className="text-[10px] font-medium text-[#5B6371] uppercase tracking-wide">Prev-yr dues paid</span>
                      <span className="text-[13px] font-semibold tabular-nums text-amber-800">{fmt(tabPrevDuesPaid)}</span>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 order-1">
                  <button
                    onClick={() => { setEditingRemittance(null); setShowModal(true); }}
                    className={`${BTN_PRIMARY} inline-flex items-center gap-1.5`}
                  >
                    <span className="text-sm leading-none">+</span> Record Govt Payment
                  </button>
                  <button
                    onClick={() => exportRemittanceTrackerPdf(
                      `${pdfLabelPrefix}Government (K2)`,
                      academicYear,
                      {
                        head: ['Head', 'Total Payable', ...govPhases, 'Balance'],
                        body: heads.map(({ key, label }) => {
                          const payableH = govPayableByHead[key];
                          const paidH    = govPaidByHead[key];
                          const balH     = payableH - paidH;
                          return [label, numPdf(payableH), ...govPhases.map((ph) => numPdf(govPhaseMap.get(ph)?.[key] ?? 0)), balH === 0 ? 'Settled' : numPdf(balH)];
                        }),
                        foot: ['Total', numPdf(grandTotals.gov), ...govPhases.map((ph) => numPdf(govPhaseMap.get(ph)?.total ?? 0)), balance === 0 ? 'Settled' : numPdf(balance)],
                      },
                      {
                        head: ['Phase', 'For Year', 'Date', 'Mode', 'Reference', 'Remarks', 'Amount'],
                        body: shownLog.map((r) => [r.phase, remittanceYear(r), formatDmy(r.date), r.paymentMode, r.reference || '-', r.remarks || '-', numPdf(r.amount)]),
                      },
                    )}
                    className={BTN_GRAY}
                  >
                    PDF
                  </button>
                </div>
</div>
</div>
<div className="flex flex-col gap-3">
{/* Headwise phase table */}
                <div className="overflow-auto rounded-xl border border-[#CDE7E7] scroll-fee">
                  <table className="w-full text-sm">
                    <thead className={THEAD}>
                      <tr>
                        <th className="px-3 py-2 text-left font-bold text-gray-700">Head</th>
                        <th className="px-3 py-2 text-right font-bold text-gray-700 w-28">Total Payable</th>
                        {govPhases.map((ph) => (
                          <th key={ph} className="px-3 py-2 text-right font-bold text-gray-700 w-28">{ph}</th>
                        ))}
                        <th className="px-3 py-2 text-right font-bold text-gray-700 w-28 bg-amber-50/60">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF6F6]">
                      {heads.map(({ key, label }, i) => {
                        const payable = govPayableByHead[key];
                        const paid    = govPaidByHead[key];
                        const bal     = payable - paid;
                        return (
                          <tr key={key} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'}>
                            <td className="px-3 py-1.5 font-medium text-gray-700">{label}</td>
                            <td className="px-3 py-1.5 text-right text-gray-600">{fmt(payable)}</td>
                            {govPhases.map((ph) => {
                              const amt = govPhaseMap.get(ph)?.[key] ?? 0;
                              return (
                                <td key={ph} className="px-3 py-1.5 text-right text-gray-600">
                                  {amt > 0 ? fmt(amt) : <span className="text-gray-300">—</span>}
                                </td>
                              );
                            })}
                            <td className={`px-3 py-1.5 text-right font-semibold ${bal > 0 ? 'text-amber-700' : bal < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                              {bal === 0 ? '✓' : fmt(bal)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-[#E6F4F4] border-t border-[#CDE7E7] font-semibold text-[#0B6567]">
                      <tr>
                        <td className="px-3 py-1.5 text-gray-800">Total</td>
                        <td className="px-3 py-1.5 text-right text-gray-800">{fmt(grandTotals.gov)}</td>
                        {govPhases.map((ph) => {
                          const tot = govPhaseMap.get(ph)?.total ?? 0;
                          return (
                            <td key={ph} className="px-3 py-1.5 text-right text-gray-800">
                              {tot > 0 ? fmt(tot) : <span className="text-gray-300 font-normal">—</span>}
                            </td>
                          );
                        })}
                        <td className={`px-3 py-1.5 text-right ${balance > 0 ? 'text-amber-700' : balance < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                          {balance === 0 ? '✓' : fmt(balance)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                {/* Phase log */}
                {log.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase text-gray-400">Payment Log</p>
                      <RemittanceYearChips entries={log} viewYear={academicYear} value={logYear} onChange={setLogYear} />
                    </div>
                    {shownLog.map((r) => (
                      <div key={r.id} className="flex items-center gap-2 text-sm px-3 py-1.5 rounded-lg bg-gray-50 border border-[#E3F1F1]">
                        <span className="font-semibold text-gray-700 shrink-0 whitespace-nowrap">{r.phase}</span>
                        <span className="text-gray-500 shrink-0 whitespace-nowrap">{formatDmy(r.date)}</span>
                        <span className="text-gray-400 shrink-0 whitespace-nowrap">{r.paymentMode}</span>
                        <RemittanceYearBadge r={r} viewYear={academicYear} />
                        {(() => {
                          const count = getAttachments(r).length;
                          if (count === 0) return null;
                          return (
                            <span className="text-gray-400 shrink-0 text-sm leading-none" title="Attached file(s) — view/download from Edit">
                              📎{count > 1 ? count : ''}
                            </span>
                          );
                        })()}
                        <span className="font-semibold text-gray-800 ml-auto tabular-nums shrink-0 whitespace-nowrap">{fmt(r.amount)}</span>
                        {deleteConfirming === r.id ? (
                          <div className="flex items-center gap-1 shrink-0">
                            <button className="text-xs text-red-600 font-semibold hover:text-red-800" onClick={() => handleDelete(r.id)}>Confirm</button>
                            <button className="text-xs text-gray-400 hover:text-gray-600"            onClick={() => setDeleteConfirming(null)}>Cancel</button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              className="rounded-full border border-[#0F8B8D]/40 bg-[#0F8B8D]/[0.07] px-2.5 py-0.5 text-[11px] font-medium text-[#0B6567] hover:bg-[#0F8B8D]/[0.14] transition-colors cursor-pointer"
                              onClick={() => { setEditingRemittance(r); setShowModal(true); }}
                            >
                              Edit
                            </button>
                            <button
                              className="rounded-full border border-[#E11D48]/40 bg-[#E11D48]/[0.07] px-2.5 py-0.5 text-[11px] font-medium text-[#A5173A] hover:bg-[#E11D48]/[0.13] transition-colors cursor-pointer"
                              onClick={() => setDeleteConfirming(r.id)}
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                </div>
</div>
              </>
            );
          })()}


          {/* ── SVK / SMP panel (shared layout) ── */}
          {(trackerTab === 'SVK' || trackerTab === 'SMP') && (() => {
            const isSVK      = trackerTab === 'SVK';
            const rem        = isSVK ? svkRemittances : smpRemittances;
            const paid       = isSVK ? svkPaid        : smpPaid;
            const payable    = isSVK ? grandTotals.svk : grandTotals.smp;
            const balance    = payable - paid;
            const label      = isSVK ? 'SVK' : 'SMP';
            const log        = logFor(trackerTab);
            const shownLog   = applyLogYear(log);
            const phases     = [...new Set(rem.map((r) => r.phase))].sort((a, b) => (parseInt(a) || 999) - (parseInt(b) || 999));
            const phaseTotals = new Map(phases.map((ph) => [ph, rem.filter((r) => r.phase === ph).reduce((s, r) => s + r.amount, 0)]));
            return (
              <>
                <div className="flex flex-col gap-4">
<div className="flex flex-col gap-3">
<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
<div className="flex items-center gap-1.5 order-2">
                  {[
                    { label: 'Total Payable', value: payable, color: 'text-red-700',   bg: 'bg-red-50',   border: 'border-red-200'   },
                    { label: 'Total Paid',    value: paid,    color: 'text-green-700', bg: 'bg-green-50', border: 'border-green-200' },
                    {
                      label: 'Balance',
                      value: balance,
                      color:  balance > 0 ? 'text-amber-700'   : balance < 0 ? 'text-red-600'   : 'text-emerald-700',
                      bg:     balance > 0 ? 'bg-amber-50'      : balance < 0 ? 'bg-red-50'      : 'bg-emerald-50',
                      border: balance > 0 ? 'border-amber-200' : balance < 0 ? 'border-red-300' : 'border-emerald-200',
                    },
                  ].map((c) => (
                    <div key={c.label} className={`inline-flex items-center gap-1.5 rounded-full border ${c.border} ${c.bg} px-3 py-[5px] whitespace-nowrap`}>
                      <span className="text-[10px] font-medium text-[#5B6371] uppercase tracking-wide">{c.label}</span>
                      <span className={`text-[13px] font-semibold tabular-nums ${c.color}`}>{fmt(c.value)}</span>
                    </div>
                  ))}
                  {tabPrevDuesPaid > 0 && (
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50/70 px-3 py-[5px] whitespace-nowrap" title="Recorded this year against earlier years' dues — not part of this year's Paid/Balance">
                      <span className="text-[10px] font-medium text-[#5B6371] uppercase tracking-wide">Prev-yr dues paid</span>
                      <span className="text-[13px] font-semibold tabular-nums text-amber-800">{fmt(tabPrevDuesPaid)}</span>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 order-1">
                  <button
                    onClick={() => { setEditingRemittance(null); setShowModal(true); }}
                    className={`${BTN_PRIMARY} inline-flex items-center gap-1.5`}
                  >
                    <span className="text-sm leading-none">+</span> Record {label} Payment
                  </button>
                  <button
                    onClick={() => exportRemittanceTrackerPdf(
                      `${pdfLabelPrefix}${isSVK ? 'SVK Management' : 'SMP'}`,
                      academicYear,
                      {
                        head: ['Head', 'Total Payable', ...phases, 'Balance'],
                        body: [[
                          isSVK ? 'SVK Management' : 'SMP',
                          numPdf(payable),
                          ...phases.map((ph) => numPdf(phaseTotals.get(ph) ?? 0)),
                          balance === 0 ? 'Settled' : numPdf(balance),
                        ]],
                      },
                      {
                        head: ['Phase', 'For Year', 'Date', 'Mode', 'Reference', 'Remarks', 'Amount'],
                        body: shownLog.map((r) => [r.phase, remittanceYear(r), formatDmy(r.date), r.paymentMode, r.reference || '-', r.remarks || '-', numPdf(r.amount)]),
                      },
                    )}
                    className={BTN_GRAY}
                  >
                    PDF
                  </button>
                </div>
</div>
</div>
<div className="flex flex-col gap-3">
{/* Head / Total Payable / Phase / Balance table */}
                <div className="overflow-auto rounded-xl border border-[#CDE7E7] scroll-fee">
                  <table className="w-full text-sm">
                    <thead className={THEAD}>
                      <tr>
                        <th className="px-3 py-2 text-left font-bold text-gray-700">Head</th>
                        <th className="px-3 py-2 text-right font-bold text-gray-700 w-28">Total Payable</th>
                        {phases.map((ph) => (
                          <th key={ph} className="px-3 py-2 text-right font-bold text-gray-700 w-28">{ph}</th>
                        ))}
                        <th className="px-3 py-2 text-right font-bold text-gray-700 w-28 bg-amber-50/60">Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="bg-white">
                        <td className="px-3 py-1.5 font-medium text-gray-700">{isSVK ? 'SVK Management' : 'SMP'}</td>
                        <td className="px-3 py-1.5 text-right text-gray-600">{fmt(payable)}</td>
                        {phases.map((ph) => {
                          const amt = phaseTotals.get(ph) ?? 0;
                          return (
                            <td key={ph} className="px-3 py-1.5 text-right text-gray-600">
                              {amt > 0 ? fmt(amt) : <span className="text-gray-300">—</span>}
                            </td>
                          );
                        })}
                        <td className={`px-3 py-1.5 text-right font-semibold ${balance > 0 ? 'text-amber-700' : balance < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                          {balance === 0 ? '✓' : fmt(balance)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {log.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase text-gray-400">Payment Log</p>
                      <RemittanceYearChips entries={log} viewYear={academicYear} value={logYear} onChange={setLogYear} />
                    </div>
                    {shownLog.map((r) => (
                      <div key={r.id} className="flex items-center gap-2 text-sm px-3 py-1.5 rounded-lg bg-gray-50 border border-[#E3F1F1]">
                        <span className="font-semibold text-gray-700 shrink-0 whitespace-nowrap">{r.phase}</span>
                        <span className="text-gray-500 shrink-0 whitespace-nowrap">{formatDmy(r.date)}</span>
                        <span className="text-gray-400 shrink-0 whitespace-nowrap">{r.paymentMode}</span>
                        <RemittanceYearBadge r={r} viewYear={academicYear} />
                        {(() => {
                          const count = getAttachments(r).length;
                          if (count === 0) return null;
                          return (
                            <span className="text-gray-400 shrink-0 text-sm leading-none" title="Attached file(s) — view/download from Edit">
                              📎{count > 1 ? count : ''}
                            </span>
                          );
                        })()}
                        <span className="font-semibold text-gray-800 ml-auto tabular-nums shrink-0 whitespace-nowrap">{fmt(r.amount)}</span>
                        {deleteConfirming === r.id ? (
                          <div className="flex items-center gap-1 shrink-0">
                            <button className="text-xs text-red-600 font-semibold hover:text-red-800" onClick={() => handleDelete(r.id)}>Confirm</button>
                            <button className="text-xs text-gray-400 hover:text-gray-600"            onClick={() => setDeleteConfirming(null)}>Cancel</button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              className="rounded-full border border-[#0F8B8D]/40 bg-[#0F8B8D]/[0.07] px-2.5 py-0.5 text-[11px] font-medium text-[#0B6567] hover:bg-[#0F8B8D]/[0.14] transition-colors cursor-pointer"
                              onClick={() => { setEditingRemittance(r); setShowModal(true); }}
                            >
                              Edit
                            </button>
                            <button
                              className="rounded-full border border-[#E11D48]/40 bg-[#E11D48]/[0.07] px-2.5 py-0.5 text-[11px] font-medium text-[#A5173A] hover:bg-[#E11D48]/[0.13] transition-colors cursor-pointer"
                              onClick={() => setDeleteConfirming(r.id)}
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                </div>
</div>
              </>
            );
          })()}


          {/* ── Consolidated panel ── */}
          {trackerTab === 'CONSOLIDATED' && (() => {
            const totalPayable = grandTotals.gov + grandTotals.svk + grandTotals.smp;
            const totalPaid    = govTotalPaid + svkPaid + smpPaid;
            const totalBalance = totalPayable - totalPaid;

            const rows = [
              { label: 'Government (K2)', payable: grandTotals.gov, paid: govTotalPaid, color: 'text-red-700',    bg: 'bg-red-50',    border: 'border-red-200'    },
              { label: 'SVK Management',  payable: grandTotals.svk, paid: svkPaid,      color: 'text-violet-700', bg: 'bg-violet-50', border: 'border-violet-200' },
              { label: 'SMP',             payable: grandTotals.smp, paid: smpPaid,      color: 'text-green-700',  bg: 'bg-green-50',  border: 'border-green-200'  },
            ];

            const PAYEE_LABEL: Record<RemittancePayee, string> = { GOV: 'Govt', SVK: 'SVK', SMP: 'SMP' };
            const logAll = [...thisYearRemittances, ...prevDuesRemittances]
              .map((r) => ({ ...r, payeeLabel: PAYEE_LABEL[r.payee] }))
              .sort((a, b) => a.date.localeCompare(b.date));
            const allRemittances = applyLogYear(logAll);
            const prevDuesTotal  = prevDuesPaid.GOV + prevDuesPaid.SVK + prevDuesPaid.SMP;

            return (
              <>
                <div className="flex flex-col gap-4">
<div className="flex flex-col gap-3">
{/* Summary cards */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
<div className="flex items-center gap-1.5 order-2">
                  {[
                    { label: 'Total Payable', value: totalPayable, color: 'text-gray-800',   bg: 'bg-gray-50',   border: 'border-[#CDE7E7]'   },
                    { label: 'Total Remitted', value: totalPaid,   color: 'text-green-700',  bg: 'bg-green-50',  border: 'border-green-200'  },
                    {
                      label: 'Balance',
                      value: totalBalance,
                      color:  totalBalance > 0 ? 'text-amber-700'   : totalBalance < 0 ? 'text-red-600'   : 'text-emerald-700',
                      bg:     totalBalance > 0 ? 'bg-amber-50'      : totalBalance < 0 ? 'bg-red-50'      : 'bg-emerald-50',
                      border: totalBalance > 0 ? 'border-amber-200' : totalBalance < 0 ? 'border-red-300' : 'border-emerald-200',
                    },
                    { label: 'Entries', value: allRemittances.length as unknown as number, color: 'text-blue-700', bg: 'bg-blue-50', border: 'border-blue-200', isCount: true },
                    ...(prevDuesTotal > 0 ? [{ label: 'Prev-yr dues paid', value: prevDuesTotal, color: 'text-amber-800', bg: 'bg-amber-50/70', border: 'border-amber-300' }] : []),
                  ].map((c) => (
                    <div key={c.label} className={`inline-flex items-center gap-1.5 rounded-full border ${c.border} ${c.bg} px-3 py-[5px] whitespace-nowrap`}>
                      <span className="text-[10px] font-medium text-[#5B6371] uppercase tracking-wide">{c.label}</span>
                      <span className={`text-[13px] font-semibold tabular-nums ${c.color}`}>{'isCount' in c && c.isCount ? c.value : fmt(c.value as number)}</span>
                    </div>
                  ))}
                </div>

                <div className="flex justify-start order-1">
                  <button
                    onClick={() => exportRemittanceTrackerPdf(
                      `${pdfLabelPrefix}Consolidated`,
                      academicYear,
                      {
                        head: ['Payee', 'Payable', 'Remitted', 'Balance'],
                        body: rows.map((row) => {
                          const bal = row.payable - row.paid;
                          return [row.label, numPdf(row.payable), numPdf(row.paid), bal === 0 ? 'Settled' : numPdf(bal)];
                        }),
                        foot: ['Grand Total', numPdf(totalPayable), numPdf(totalPaid), totalBalance === 0 ? 'Settled' : numPdf(totalBalance)],
                      },
                      {
                        head: ['Payee', 'Phase', 'For Year', 'Date', 'Mode', 'Reference', 'Remarks', 'Amount'],
                        body: allRemittances.map((r) => [r.payeeLabel, r.phase, remittanceYear(r), formatDmy(r.date), r.paymentMode, r.reference || '-', r.remarks || '-', numPdf(r.amount)]),
                      },
                    )}
                    className={BTN_GRAY}
                  >
                    PDF
                  </button>
                </div>
                </div>

                </div>
<div className="flex flex-col gap-3">
{/* Payee summary table */}
                <div className="overflow-auto rounded-xl border border-[#CDE7E7] scroll-fee">
                  <table className="w-full text-sm">
                    <thead className={`${ACCENT}`}>
                      <tr>
                        <th className="px-3 py-2 text-left font-semibold">Payee</th>
                        <th className="px-3 py-2 text-right font-semibold">Payable</th>
                        <th className="px-3 py-2 text-right font-semibold">Remitted</th>
                        <th className="px-3 py-2 text-right font-semibold">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF6F6]">
                      {rows.map((row, i) => {
                        const bal = row.payable - row.paid;
                        return (
                          <tr key={row.label} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'}>
                            <td className="px-3 py-2 font-medium text-gray-700">{row.label}</td>
                            <td className="px-3 py-2 text-right text-gray-600">{fmt(row.payable)}</td>
                            <td className={`px-3 py-2 text-right font-semibold ${row.color}`}>{fmt(row.paid)}</td>
                            <td className={`px-3 py-2 text-right font-semibold ${bal > 0 ? 'text-amber-700' : bal < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                              {bal === 0 ? '✓ Settled' : fmt(bal)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-[#E6F4F4] border-t border-[#CDE7E7] font-semibold text-[#0B6567]">
                      <tr>
                        <td className="px-3 py-2 text-gray-800">Grand Total</td>
                        <td className="px-3 py-2 text-right text-gray-800">{fmt(totalPayable)}</td>
                        <td className="px-3 py-2 text-right text-green-700">{fmt(totalPaid)}</td>
                        <td className={`px-3 py-2 text-right ${totalBalance > 0 ? 'text-amber-700' : totalBalance < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                          {totalBalance === 0 ? '✓ Settled' : fmt(totalBalance)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                {/* Combined payment log */}
                {logAll.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase text-gray-400">All Payments — Chronological</p>
                      <RemittanceYearChips entries={logAll} viewYear={academicYear} value={logYear} onChange={setLogYear} />
                    </div>
                    {allRemittances.map((r) => (
                      <div key={r.id} className="flex items-center gap-2 text-sm px-3 py-1.5 rounded-lg bg-gray-50 border border-[#E3F1F1]">
                        <span className={`text-xs font-bold shrink-0 px-1.5 py-0.5 rounded ${
                          r.payeeLabel === 'Govt' ? 'bg-red-100 text-red-700' :
                          r.payeeLabel === 'SVK'  ? 'bg-violet-100 text-violet-700' :
                                                    'bg-green-100 text-green-700'
                        }`}>{r.payeeLabel}</span>
                        <span className="font-semibold text-gray-700 shrink-0 whitespace-nowrap">{r.phase}</span>
                        <span className="text-gray-500 shrink-0 whitespace-nowrap">{formatDmy(r.date)}</span>
                        <span className="text-gray-400 shrink-0 whitespace-nowrap">{r.paymentMode}</span>
                        <RemittanceYearBadge r={r} viewYear={academicYear} />
                        {(() => {
                          const count = getAttachments(r).length;
                          if (count === 0) return null;
                          return (
                            <span className="text-gray-400 shrink-0 text-sm leading-none" title="Attached file(s) — view/download from Edit">
                              📎{count > 1 ? count : ''}
                            </span>
                          );
                        })()}
                        <span className="font-semibold text-gray-800 ml-auto tabular-nums shrink-0 whitespace-nowrap">{fmt(r.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}

                {logAll.length === 0 && (
                  <p className="text-sm text-gray-400 text-center py-4">No remittances recorded yet.</p>
                )}
</div>
</div>
              </>
            );
          })()}

          </div>
        </div>

      {showModal && trackerTab !== 'CONSOLIDATED' && (
        <RemittanceModal
          payee={trackerTab}
          academicYear={academicYear as AcademicYear}
          knownRemittances={remittances}
          editing={editingRemittance}
          onClose={() => { setShowModal(false); setEditingRemittance(null); }}
          scope={scope}
          heads={heads}
        />
      )}
    </>
  );
}

// ── Tab: Fee Distribution ─────────────────────────────────────────────────────

function FeeDistributionTab({
  students,
  feeStructures,
  feeRecords,
  academicYear,
}: {
  students: Student[];
  feeStructures: FeeStructure[];
  feeRecords: FeeRecord[];
  academicYear: string;
}) {
  type DistCourseType = '' | 'Aided' | 'Unaided';
  type TableView = 'all' | 'studentstats' | 'summary' | 'aided' | 'unaided' | 'combined';

  const [courseTypeFilter, setCourseTypeFilter] = useState<DistCourseType>('');
  const [yearFilter2,      setYearFilter2]      = useState<Year | ''>('');
  const [courseFilter2,    setCourseFilter2]    = useState<Course | ''>('');
  const [admTypeFilter2,   setAdmTypeFilter2]   = useState<'' | 'REGULAR' | 'LATERAL' | 'REPEATER' | 'SNQ'>('');
  const [tableView,        setTableView]        = useState<TableView>('all');
  const [section,          setSection]          = useState<'distribution' | 'tracker'>('distribution');
  const [showRules,        setShowRules]        = useState(false);

  // ── Look-up maps ──
  const structMap = useMemo(() => {
    const m = new Map<string, FeeStructure>();
    for (const s of feeStructures) {
      m.set(`${s.course}__${s.year}__${s.admType}__${s.admCat}`, s);
    }
    return m;
  }, [feeStructures]);

  const finePaidMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of feeRecords) m.set(r.studentId, (m.get(r.studentId) ?? 0) + r.smp.fine);
    return m;
  }, [feeRecords]);

  // ── CONFIRMED students only ──
  // WP (EXTERNAL) students are excluded — their fee is tracked as manual counts
  // in the WP Fee Distribution tab, so counting them here would double-count.
  const confirmedStudents = useMemo(
    () => students.filter((s) => isConfirmedActive(s) && !isWPStudent(s)),
    [students],
  );

  // ── Apply own filters ──
  const filteredStudents = useMemo(() => {
    let ss = confirmedStudents;
    if (courseTypeFilter === 'Aided')   ss = ss.filter(s => (AIDED_COURSES as Course[]).includes(s.course));
    if (courseTypeFilter === 'Unaided') ss = ss.filter(s => (UNAIDED_COURSES as Course[]).includes(s.course));
    if (yearFilter2)    ss = ss.filter(s => s.year   === yearFilter2);
    if (courseFilter2)  ss = ss.filter(s => s.course === courseFilter2);
    if (admTypeFilter2) {
      ss = ss.filter(s => {
        if (admTypeFilter2 === 'SNQ')      return s.admCat === 'SNQ';
        if (admTypeFilter2 === 'LATERAL')  return s.admType === 'LATERAL'  && s.admCat !== 'SNQ';
        if (admTypeFilter2 === 'REPEATER') return s.admType === 'REPEATER' && s.admCat !== 'SNQ';
        // REGULAR: REGULAR + SNQ-admType rows that aren't lateral/repeater
        return s.admCat !== 'SNQ' && s.admType !== 'LATERAL' && s.admType !== 'REPEATER';
      });
    }
    return ss;
  }, [confirmedStudents, courseTypeFilter, yearFilter2, courseFilter2, admTypeFilter2]);

  const aidedFiltered   = useMemo(() => filteredStudents.filter(s => (AIDED_COURSES as Course[]).includes(s.course)),   [filteredStudents]);
  const unaidedFiltered = useMemo(() => filteredStudents.filter(s => (UNAIDED_COURSES as Course[]).includes(s.course)), [filteredStudents]);

  // ── Distribution calculations ──
  const aidedDist   = useMemo(() => calcDistribution(aidedFiltered,   true,  structMap, finePaidMap), [aidedFiltered,   structMap, finePaidMap]);
  const unaidedDist = useMemo(() => calcDistribution(unaidedFiltered, false, structMap, finePaidMap), [unaidedFiltered, structMap, finePaidMap]);

  const aidedTotals   = useMemo(() => aidedDist.reduce(  (a, r) => ({ tot: a.tot + r.totalCollected, gov: a.gov + r.toGov, svk: a.svk + r.toSVK, smp: a.smp + r.toSMP }), { tot: 0, gov: 0, svk: 0, smp: 0 }), [aidedDist]);
  const unaidedTotals = useMemo(() => unaidedDist.reduce((a, r) => ({ tot: a.tot + r.totalCollected, gov: a.gov + r.toGov, svk: a.svk + r.toSVK, smp: a.smp + r.toSMP }), { tot: 0, gov: 0, svk: 0, smp: 0 }), [unaidedDist]);
  const grandTotals   = useMemo(() => ({
    tot: aidedTotals.tot + unaidedTotals.tot,
    gov: aidedTotals.gov + unaidedTotals.gov,
    svk: aidedTotals.svk + unaidedTotals.svk,
    smp: aidedTotals.smp + unaidedTotals.smp,
  }), [aidedTotals, unaidedTotals]);

  // ── Remittance tracker (panel owns remittance data; the payee toggle lives in the section bar) ──
  const govPayableByHead = useMemo(() => govPayableFromDist([...aidedDist, ...unaidedDist]), [aidedDist, unaidedDist]);
  const [trackerTab,       setTrackerTab]       = useState<RemittancePayee | 'CONSOLIDATED'>('GOV');

  // ── Student statistics for summary table ──
  const studentStats = useMemo(() => {
    const allCourses = COURSES;
    type YrStat = { reg: number; lat: number; snq: number; total: number };
    const stats: Record<Course, { yr1: YrStat; yr2: YrStat; yr3: YrStat; grand: number }> = {} as never;
    for (const c of allCourses) {
      stats[c] = {
        yr1: { reg: 0, lat: 0, snq: 0, total: 0 },
        yr2: { reg: 0, lat: 0, snq: 0, total: 0 },
        yr3: { reg: 0, lat: 0, snq: 0, total: 0 },
        grand: 0,
      };
    }
    for (const s of filteredStudents) {
      if (!stats[s.course]) continue;
      const yr = s.year === '1ST YEAR' ? 'yr1' : s.year === '2ND YEAR' ? 'yr2' : 'yr3';
      const yrStat = stats[s.course][yr];
      if (s.admCat === 'SNQ') {
        yrStat.snq++;
      } else if (s.admType === 'LATERAL' && s.year !== '3RD YEAR') {
        yrStat.lat++;
      } else {
        yrStat.reg++;
      }
      yrStat.total++;
      stats[s.course].grand++;
    }
    return stats;
  }, [filteredStudents]);

  const grandStatTotals = useMemo(() => {
    const gt = { yr1: { reg: 0, snq: 0, total: 0 }, yr2: { reg: 0, lat: 0, snq: 0, total: 0 }, yr3: { reg: 0, snq: 0, total: 0 }, grand: 0 };
    for (const c of COURSES) {
      gt.yr1.reg   += studentStats[c].yr1.reg;
      gt.yr1.snq   += studentStats[c].yr1.snq;
      gt.yr1.total += studentStats[c].yr1.total;
      gt.yr2.reg   += studentStats[c].yr2.reg;
      gt.yr2.lat   += studentStats[c].yr2.lat;
      gt.yr2.snq   += studentStats[c].yr2.snq;
      gt.yr2.total += studentStats[c].yr2.total;
      gt.yr3.reg   += studentStats[c].yr3.reg;
      gt.yr3.snq   += studentStats[c].yr3.snq;
      gt.yr3.total += studentStats[c].yr3.total;
      gt.grand     += studentStats[c].grand;
    }
    return gt;
  }, [studentStats]);

  function clearFilters() {
    setCourseTypeFilter('');
    setYearFilter2('');
    setCourseFilter2('');
    setAdmTypeFilter2('');
    setTableView('all');
  }

  // ── Excel export ──
  async function exportDistExcel() {
    await needXlsx();
    const wb = XLSX.utils.book_new();

    // Student Statistics sheet
    const statsRows: (string | number)[][] = [
      ['Sl No', 'Course', '1st Yr Regular', '1st Yr SNQ', '1st Yr Total', '2nd Yr Regular', '2nd Yr Lateral', '2nd Yr SNQ', '2nd Yr Total', '3rd Yr Regular', '3rd Yr SNQ', '3rd Yr Total', 'Grand Total'],
    ];
    COURSES.forEach((c, i) => {
      const st = studentStats[c];
      const courseType = (AIDED_COURSES as Course[]).includes(c) ? 'Aided' : 'Unaided';
      statsRows.push([i + 1, `${c} (${courseType})`, st.yr1.reg, st.yr1.snq, st.yr1.total, st.yr2.reg, st.yr2.lat, st.yr2.snq, st.yr2.total, st.yr3.reg, st.yr3.snq, st.yr3.total, st.grand]);
    });
    statsRows.push(['', 'GRAND TOTAL', grandStatTotals.yr1.reg, grandStatTotals.yr1.snq, grandStatTotals.yr1.total, grandStatTotals.yr2.reg, grandStatTotals.yr2.lat, grandStatTotals.yr2.snq, grandStatTotals.yr2.total, grandStatTotals.yr3.reg, grandStatTotals.yr3.snq, grandStatTotals.yr3.total, grandStatTotals.grand]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(statsRows), 'Student Statistics');

    // Summary sheet
    const sumRows: (string | number)[][] = [
      ['Course Type', 'Total Students', 'Total Fee Allotted', 'To Government', 'To SVK Management', 'To SMP'],
      ['Aided Courses (CE, ME, EC, CS)', aidedFiltered.length, aidedTotals.tot, aidedTotals.gov, aidedTotals.svk, aidedTotals.smp],
      ['Unaided Course (EE)', unaidedFiltered.length, unaidedTotals.tot, unaidedTotals.gov, unaidedTotals.svk, unaidedTotals.smp],
      ['GRAND TOTAL', filteredStudents.length, grandTotals.tot, grandTotals.gov, grandTotals.svk, grandTotals.smp],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sumRows), 'Distribution Summary');

    // Aided sheet
    const aidedRows: (string | number)[][] = [['Sl No', 'Fee Type', 'Students', 'Fee Amount', 'Total Allotted', 'To Govt', 'To SVK', 'To SMP']];
    aidedDist.forEach(r => aidedRows.push([r.slNo, r.feeType, r.studentCount, r.feeAmountPerStudent, r.totalCollected, r.toGov, r.toSVK, r.toSMP]));
    aidedRows.push(['', 'GRAND TOTAL', '', '', aidedTotals.tot, aidedTotals.gov, aidedTotals.svk, aidedTotals.smp]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aidedRows), 'Aided Courses');

    // Unaided sheet
    const unaidedRows: (string | number)[][] = [['Sl No', 'Fee Type', 'Students', 'Fee Amount', 'Total Allotted', 'To Govt', 'To SVK', 'To SMP']];
    unaidedDist.forEach(r => unaidedRows.push([r.slNo, r.feeType, r.studentCount, r.feeAmountPerStudent, r.totalCollected, r.toGov, r.toSVK, r.toSMP]));
    unaidedRows.push(['', 'GRAND TOTAL', '', '', unaidedTotals.tot, unaidedTotals.gov, unaidedTotals.svk, unaidedTotals.smp]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(unaidedRows), 'Unaided Course');

    // Combined sheet
    const combinedRows: (string | number)[][] = [['Sl No', 'Course Type', 'Fee Type', 'Students', 'Fee Amount', 'Total Allotted', 'To Govt', 'To SVK', 'To SMP']];
    let cn = 1;
    aidedDist.forEach(r => combinedRows.push([cn++, 'Aided', r.feeType, r.studentCount, r.feeAmountPerStudent, r.totalCollected, r.toGov, r.toSVK, r.toSMP]));
    unaidedDist.forEach(r => combinedRows.push([cn++, 'Unaided', r.feeType, r.studentCount, r.feeAmountPerStudent, r.totalCollected, r.toGov, r.toSVK, r.toSMP]));
    combinedRows.push(['', '', 'GRAND TOTAL', '', '', grandTotals.tot, grandTotals.gov, grandTotals.svk, grandTotals.smp]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(combinedRows), 'Combined');

    XLSX.writeFile(wb, `SMP_Fee_Distribution_${new Date().toISOString().split('T')[0]}.xlsx`);
  }

  const show = (v: TableView) => tableView === 'all' || tableView === v;
  const VIEW_PILLS: { id: TableView; label: string }[] = [
    { id: 'all', label: 'All' }, { id: 'studentstats', label: 'Student Stats' }, { id: 'summary', label: 'Summary' },
    { id: 'aided', label: 'Aided' }, { id: 'unaided', label: 'Unaided' }, { id: 'combined', label: 'Combined' },
  ];

  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0">
      {/* Toolbar — filters inline with export / clear */}
      <FilterPanel
        collapsible={false}
        right={<ExportBar onExcel={exportDistExcel} />}
        hasActiveFilters={!!(courseTypeFilter || yearFilter2 || courseFilter2 || admTypeFilter2 || tableView !== 'all')}
        onClear={clearFilters}
      >
        <FilterDropdown<'Aided' | 'Unaided'> color="teal" value={courseTypeFilter} onChange={(v) => setCourseTypeFilter(v)} placeholder="Aided & Unaided"
          options={[{ value: 'Aided', label: 'Aided (CE, ME, EC, CS)' }, { value: 'Unaided', label: 'Unaided (EE)' }]} />
        <FilterDropdown<Year> color="teal" value={yearFilter2} onChange={(v) => setYearFilter2(v)} placeholder="All Years"
          options={YEARS.map((y) => ({ value: y, label: y }))} />
        <FilterDropdown<Course> color="teal" value={courseFilter2} onChange={(v) => setCourseFilter2(v)} placeholder="All Courses"
          options={COURSES.map((c) => ({ value: c, label: c }))} />
        <FilterDropdown<'REGULAR' | 'LATERAL' | 'REPEATER' | 'SNQ'> color="teal" value={admTypeFilter2} onChange={(v) => setAdmTypeFilter2(v)} placeholder="All Adm Types"
          options={[{ value: 'REGULAR', label: 'Regular' }, { value: 'LATERAL', label: 'Lateral' }, { value: 'REPEATER', label: 'Repeater' }, { value: 'SNQ', label: 'SNQ' }]} />
      </FilterPanel>

      {/* Metrics strip */}
      <StatChipRow compact entries={[
        { label: 'Students',  value: filteredStudents.length,   color: 'text-[#0B6567]', bg: 'bg-[#0F8B8D]/[0.08]', border: 'border-[#0F8B8D]/30' },
        { label: 'Total Fee', value: fmt(grandTotals.tot),      color: 'text-[#262B35]', bg: 'bg-white',            border: 'border-[#CDE7E7]'    },
        { label: 'Govt',      value: fmt(grandTotals.gov),      color: 'text-[#A5173A]', bg: 'bg-[#E11D48]/[0.06]', border: 'border-[#E11D48]/30' },
        { label: 'SVK',       value: fmt(grandTotals.svk),      color: 'text-violet-700', bg: 'bg-violet-50',       border: 'border-violet-200'   },
        { label: 'SMP',       value: fmt(grandTotals.smp),      color: 'text-[#0A7A4B]', bg: 'bg-[#0FA968]/[0.07]', border: 'border-[#0FA968]/35' },
        { label: 'Aided',     value: aidedFiltered.length,      color: 'text-[#3730A3]', bg: 'bg-[#EEF0FE]',        border: 'border-[#4F46E5]/25' },
        { label: 'Unaided',   value: unaidedFiltered.length,    color: 'text-[#9A5B00]', bg: 'bg-[#FEF5E4]',        border: 'border-[#D97706]/30' },
      ]} />

      {/* Section bar — Distribution | Remittance Tracker, and table-view pills */}
      <div className="shrink-0 flex items-center gap-2 flex-wrap">
        <SegmentedToggle
          options={[{ value: 'distribution', label: 'Distribution' }, { value: 'tracker', label: 'Remittance Tracker' }]}
          value={section}
          onChange={(v) => setSection(v as 'distribution' | 'tracker')}
        />
        {section === 'distribution' ? (
          <>
            <span className="w-px h-5 mx-1 shrink-0" style={{ background: HAIRLINE }} />
            <SegmentedToggle
              options={VIEW_PILLS.map(({ id, label }) => ({ value: id, label }))}
              value={tableView}
              onChange={(v) => setTableView(v as TableView)}
            />
            <button
              onClick={() => setShowRules((v) => !v)}
              className={`${BTN_GRAY} ml-auto inline-flex items-center gap-1.5 ${showRules ? '!border-[#0F8B8D]/50 !bg-[#0F8B8D]/10 !text-[#0B6567]' : ''}`}
              aria-expanded={showRules}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" /></svg>
              Rules
            </button>
          </>
        ) : (
          <>
            <span className="w-px h-5 mx-1 shrink-0" style={{ background: HAIRLINE }} />
            <SegmentedToggle
              options={[
                { value: 'GOV',  label: 'Government (K2)' },
                { value: 'SVK',  label: 'SVK Management'   },
                { value: 'SMP',  label: 'SMP'              },
                { value: 'CONSOLIDATED', label: 'Consolidated' },
              ]}
              value={trackerTab}
              onChange={(v) => setTrackerTab(v as RemittancePayee | 'CONSOLIDATED')}
            />
          </>
        )}
      </div>

      {section === 'distribution' ? (
        <div className="flex-1 min-h-0 overflow-auto scroll-fee">
          <div className="flex flex-col gap-4 pb-1">
            {showRules && (
              <ReportCard title="Distribution Rules" className="">
                <div className="p-3 text-[11px] text-[#5B6371] space-y-1 bg-[#F9FCFC]">
                  <p><span className="font-medium text-[#3730A3]">Aided (CE, ME, EC, CS):</span> Tuition / DVP / Admission → 50% Govt + 50% SVK | Lab / RR / Magazine / ID Card → 50% Govt + 50% SMP | Sports / Association / Library / SWF / TWF / NSS → 100% SMP | Fine → 100% Govt</p>
                  <p><span className="font-medium text-[#9A5B00]">Unaided (EE):</span> Tuition / DVP / Admission → 100% SVK | All other fees → 100% SMP | Fine → 100% Govt</p>
                  <p className="text-[#8A93A3]">Library fee applies only to 1st Year students and Lateral entry 2nd Year students. Fine is based on actual paid amounts from fee records.</p>
                </div>
              </ReportCard>
            )}

            {show('studentstats') && (
              <ReportCard
                title="SMP Students Statistics Summary"
                className=""
                actions={<button onClick={() => exportStudentStatsAndDistSummaryPdf(studentStats, grandStatTotals, aidedFiltered.length, aidedTotals, unaidedFiltered.length, unaidedTotals, filteredStudents.length, grandTotals, academicYear)} className={BTN_GRAY}>PDF</button>}
              >
                <div>
                  <table className="w-full text-[11px]">
              <thead className={`sticky top-0 z-10 ${ACCENT}`}>
                <tr>
                  <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Sl</th>
                  <th className="px-2 py-1.5 font-semibold" rowSpan={2}>Course</th>
                  <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={3}>1st Year</th>
                  <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={4}>2nd Year</th>
                  <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={3}>3rd Year</th>
                  <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" rowSpan={2}>Grand Total</th>
                </tr>
                <tr>
                  <th className="px-2 py-1 font-semibold border-l border-[#CDE7E7]">Regular</th>
                  <th className="px-2 py-1 font-semibold">SNQ</th>
                  <th className="px-2 py-1 font-semibold">Total</th>
                  <th className="px-2 py-1 font-semibold border-l border-[#CDE7E7]">Regular</th>
                  <th className="px-2 py-1 font-semibold">Lateral</th>
                  <th className="px-2 py-1 font-semibold">SNQ</th>
                  <th className="px-2 py-1 font-semibold">Total</th>
                  <th className="px-2 py-1 font-semibold border-l border-[#CDE7E7]">Regular</th>
                  <th className="px-2 py-1 font-semibold">SNQ</th>
                  <th className="px-2 py-1 font-semibold">Total</th>
                </tr>
              </thead>
              <tbody>
                {COURSES.map((c, i) => {
                  const st = studentStats[c];
                  const courseType = (AIDED_COURSES as Course[]).includes(c) ? 'Aided' : 'Unaided';
                  return (
                    <tr key={c} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                      <td className="px-2 py-1.5 text-center text-gray-400">{i + 1}</td>
                      <td className="px-2 py-1.5 font-semibold">{c} <span className="text-gray-400 font-normal">({courseType})</span></td>
                      <td className="px-2 py-1.5 text-center border-l border-[#E3F1F1]">{st.yr1.reg || '—'}</td>
                      <td className="px-2 py-1.5 text-center">{st.yr1.snq || '—'}</td>
                      <td className="px-2 py-1.5 text-center font-semibold">{st.yr1.total || '—'}</td>
                      <td className="px-2 py-1.5 text-center border-l border-[#E3F1F1]">{st.yr2.reg || '—'}</td>
                      <td className="px-2 py-1.5 text-center">{st.yr2.lat || '—'}</td>
                      <td className="px-2 py-1.5 text-center">{st.yr2.snq || '—'}</td>
                      <td className="px-2 py-1.5 text-center font-semibold">{st.yr2.total || '—'}</td>
                      <td className="px-2 py-1.5 text-center border-l border-[#E3F1F1]">{st.yr3.reg || '—'}</td>
                      <td className="px-2 py-1.5 text-center">{st.yr3.snq || '—'}</td>
                      <td className="px-2 py-1.5 text-center font-semibold">{st.yr3.total || '—'}</td>
                      <td className="px-2 py-1.5 text-center font-bold border-l border-[#E3F1F1]">{st.grand || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className={TFOOT}>
                <tr>
                  <td className="px-2 py-2" colSpan={2}>GRAND TOTAL</td>
                  <td className="px-2 py-2 text-center border-l border-[#CDE7E7]">{grandStatTotals.yr1.reg}</td>
                  <td className="px-2 py-2 text-center">{grandStatTotals.yr1.snq}</td>
                  <td className="px-2 py-2 text-center">{grandStatTotals.yr1.total}</td>
                  <td className="px-2 py-2 text-center border-l border-[#CDE7E7]">{grandStatTotals.yr2.reg}</td>
                  <td className="px-2 py-2 text-center">{grandStatTotals.yr2.lat}</td>
                  <td className="px-2 py-2 text-center">{grandStatTotals.yr2.snq}</td>
                  <td className="px-2 py-2 text-center">{grandStatTotals.yr2.total}</td>
                  <td className="px-2 py-2 text-center border-l border-[#CDE7E7]">{grandStatTotals.yr3.reg}</td>
                  <td className="px-2 py-2 text-center">{grandStatTotals.yr3.snq}</td>
                  <td className="px-2 py-2 text-center">{grandStatTotals.yr3.total}</td>
                  <td className="px-2 py-2 text-center border-l border-[#CDE7E7]">{grandStatTotals.grand}</td>
                </tr>
              </tfoot>
            </table>
                </div>
              </ReportCard>
            )}

            {show('summary') && (
              <ReportCard title="Fee Distribution Summary" className="">
                <DistSummaryTable
                  aidedCount={aidedFiltered.length} unaidedCount={unaidedFiltered.length} totalCount={filteredStudents.length}
                  aidedTotals={aidedTotals} unaidedTotals={unaidedTotals} grandTotals={grandTotals}
                />
              </ReportCard>
            )}

            {show('aided') && (
              <ReportCard
                title="Fee Remittance Abstract — Aided Courses (CE, ME, EC, CS)"
                actions={<button onClick={() => exportRemittanceDistPdf(aidedDist, 'Aided Courses (CE, ME, EC, CS)', academicYear)} className={BTN_GRAY}>PDF</button>}
              >
                <RemittanceTable dist={aidedDist} headerColor="bg-[#EEF0FE] text-[#3730A3]" className="" />
              </ReportCard>
            )}

            {show('unaided') && (
              <ReportCard
                title="Fee Remittance Abstract — Unaided Course (EE)"
                actions={<button onClick={() => exportRemittanceDistPdf(unaidedDist, 'Unaided Course (EE)', academicYear)} className={BTN_GRAY}>PDF</button>}
              >
                <RemittanceTable dist={unaidedDist} headerColor="bg-[#FEF5E4] text-[#9A5B00]" className="" />
              </ReportCard>
            )}

            {show('combined') && (
              <ReportCard title="Combined Fee Remittance Abstract (Aided &amp; Unaided)">
                <CombinedDistTable aidedDist={aidedDist} unaidedDist={unaidedDist} grandTotals={grandTotals} />
              </ReportCard>
            )}
          </div>
        </div>
      ) : (
        <RemittanceTrackerPanel
          key={trackerTab}
          scope="main"
          academicYear={academicYear}
          trackerTab={trackerTab}
          payable={grandTotals}
          govPayableByHead={govPayableByHead}
        />
      )}
    </div>
  );
}

// ── Tab: Fee Reg_1 ───────────────────────────────────────────────────────────

interface Reg1Row {
  record: FeeRecord;
  smpCash: number; smpPay: number;
  svkCash: number; svkPay: number;
  rcCash:  number; rcPay:  number;
  insCash: number; insPay: number;
  total:   number;
}

async function exportFeeReg1Excel(rows: Reg1Row[], academicYear: string): Promise<void> {
  await needXlsx();
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const header = ['Sl','Date','Rpt No','Name','Course','Year','SMP Cash','SMP Pay','SVK Cash','SVK Pay','RC Cash','RC Pay','Ins Cash','Ins Pay','Total','Remarks'];
  const dataRows = rows.map((r, i) => {
    const [ry, rm, rd] = r.record.date.slice(0, 10).split('-');
    return [
      i + 1,
      `${rd} ${MONTHS[parseInt(rm) - 1]} ${ry}`,
      r.record.receiptNumber || '',
      r.record.studentName,
      r.record.course,
      r.record.year,
      r.smpCash || null, r.smpPay  || null,
      r.svkCash || null, r.svkPay  || null,
      r.rcCash  || null, r.rcPay   || null,
      r.insCash || null, r.insPay  || null,
      r.total,
      r.record.remarks || '',
    ];
  });
  const tot = rows.reduce(
    (a, r) => ({
      smpCash: a.smpCash + r.smpCash, smpPay: a.smpPay + r.smpPay,
      svkCash: a.svkCash + r.svkCash, svkPay: a.svkPay + r.svkPay,
      rcCash:  a.rcCash  + r.rcCash,  rcPay:  a.rcPay  + r.rcPay,
      insCash: a.insCash + r.insCash, insPay: a.insPay + r.insPay,
      total:   a.total   + r.total,
    }),
    { smpCash: 0, smpPay: 0, svkCash: 0, svkPay: 0, rcCash: 0, rcPay: 0, insCash: 0, insPay: 0, total: 0 },
  );
  const totRow = [
    'TOTAL','','','','','',
    tot.smpCash || null, tot.smpPay  || null,
    tot.svkCash || null, tot.svkPay  || null,
    tot.rcCash  || null, tot.rcPay   || null,
    tot.insCash || null, tot.insPay  || null,
    tot.total, '',
  ];
  const ws = XLSX.utils.aoa_to_sheet([header, ...dataRows, totRow]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Fee Register 1');
  XLSX.writeFile(wb, `Fee_Register_1_${academicYear}.xlsx`);
}

interface Reg1ColDef {
  header: string;
  group?: string;
  halign: 'left' | 'center' | 'right';
  maxW?: number;
  get: (r: Reg1Row, i: number) => string | number;
}

async function exportFeeReg1Pdf(rows: Reg1Row[], academicYear: string, dateLabel: string): Promise<void> {
  await needPdf();
  const MONTHS      = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const FONT_SIZE   = 8;
  const CELL_PAD     = { top: 2, right: 2, bottom: 2, left: 2 };   // text columns
  const CELL_PAD_NUM = { top: 2, right: 2, bottom: 2, left: 1.5 }; // tighter for narrow money columns
  const PAD_H        = CELL_PAD.left + CELL_PAD.right;
  const margin       = 10;
  const LANDSCAPE_W  = 297 - margin * 2;
  const MIN_NAME_W   = 34;

  const fmtN = (v: number) => v > 0 ? v.toLocaleString('en-IN') : '—';

  // `group` pairs up Cash/Pay columns under one PDF-only two-row header (SMP / SVK / RC / Ins),
  // which keeps each sub-column's own header text short ("Cash"/"Pay") so its width is driven
  // by the actual amounts, not a wide label like "SMP Cash".
  const COLUMNS: Reg1ColDef[] = [
    { header: 'Sl',     halign: 'center', get: (_r, i) => i + 1 },
    { header: 'Date',   halign: 'left',   get: (r) => {
        const [ry, rm, rd] = r.record.date.slice(0, 10).split('-');
        return `${rd} ${MONTHS[parseInt(rm) - 1]} ${ry}`;
      } },
    { header: 'Rpt No', halign: 'left',   get: (r) => r.record.receiptNumber || '—' },
    { header: 'Name',   halign: 'left',   get: (r) => r.record.studentName },
    { header: 'Course', halign: 'center', get: (r) => r.record.course },
    { header: 'Year',   halign: 'left',   get: (r) => r.record.year },
    { header: 'Cash', group: 'SMP', halign: 'right', get: (r) => fmtN(r.smpCash) },
    { header: 'Pay',  group: 'SMP', halign: 'right', get: (r) => fmtN(r.smpPay) },
    { header: 'Cash', group: 'SVK', halign: 'right', get: (r) => fmtN(r.svkCash) },
    { header: 'Pay',  group: 'SVK', halign: 'right', get: (r) => fmtN(r.svkPay) },
    { header: 'Cash', group: 'RC',  halign: 'right', get: (r) => fmtN(r.rcCash) },
    { header: 'Pay',  group: 'RC',  halign: 'right', get: (r) => fmtN(r.rcPay) },
    { header: 'Cash', group: 'Ins', halign: 'right', get: (r) => fmtN(r.insCash) },
    { header: 'Pay',  group: 'Ins', halign: 'right', get: (r) => fmtN(r.insPay) },
    { header: 'Total',   halign: 'right', get: (r) => r.total.toLocaleString('en-IN') },
    { header: 'Remarks', halign: 'left', maxW: 32, get: (r) => r.record.remarks || '—' },
  ];

  // Totals are computed up front so the TOTAL row's own text (often wider than
  // any individual row, e.g. "1,59,074" vs a single payment of "14,520") is
  // accounted for when sizing columns below — otherwise the total gets clipped.
  const tot = rows.reduce(
    (a, r) => ({
      smpCash: a.smpCash + r.smpCash, smpPay: a.smpPay + r.smpPay,
      svkCash: a.svkCash + r.svkCash, svkPay: a.svkPay + r.svkPay,
      rcCash:  a.rcCash  + r.rcCash,  rcPay:  a.rcPay  + r.rcPay,
      insCash: a.insCash + r.insCash, insPay: a.insPay + r.insPay,
      total:   a.total   + r.total,
    }),
    { smpCash: 0, smpPay: 0, svkCash: 0, svkPay: 0, rcCash: 0, rcPay: 0, insCash: 0, insPay: 0, total: 0 },
  );
  const totalRow = [
    'TOTAL', '', '', `${rows.length} record${rows.length !== 1 ? 's' : ''}`, '', '',
    fmtN(tot.smpCash), fmtN(tot.smpPay),
    fmtN(tot.svkCash), fmtN(tot.svkPay),
    fmtN(tot.rcCash),  fmtN(tot.rcPay),
    fmtN(tot.insCash), fmtN(tot.insPay),
    tot.total.toLocaleString('en-IN'), '',
  ];

  // ── Measure every column except Name from its own header/content/total widths ─
  // Name is intentionally excluded — it gets whatever page width remains after
  // every other column has claimed only as much as its content actually needs.
  const NAME_IDX   = COLUMNS.findIndex((c) => c.header === 'Name');
  const measureDoc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  measureDoc.setFontSize(FONT_SIZE);

  let fixedTotal = 0;
  const colWidths: number[] = COLUMNS.map((col, idx) => {
    if (idx === NAME_IDX) return 0; // placeholder — filled below

    measureDoc.setFont('helvetica', 'bold');
    let w = measureDoc.getTextWidth(col.header);
    let wTot = measureDoc.getTextWidth(String(totalRow[idx]));
    if (wTot > w) w = wTot;
    measureDoc.setFont('helvetica', 'normal');
    for (let i = 0; i < rows.length; i++) {
      const cw = measureDoc.getTextWidth(String(col.get(rows[i], i)));
      if (cw > w) w = cw;
    }
    let colW = w + PAD_H + 1.5;
    if (col.maxW) colW = Math.min(colW, col.maxW);
    fixedTotal += colW;
    return colW;
  });

  // If every other column together would already leave Name cramped, shrink
  // them proportionally rather than letting the table spill past the page edge.
  const availableForFixed = LANDSCAPE_W - MIN_NAME_W;
  if (fixedTotal > availableForFixed) {
    const scale = availableForFixed / fixedTotal;
    for (let idx = 0; idx < colWidths.length; idx++) {
      if (idx !== NAME_IDX) colWidths[idx] *= scale;
    }
    fixedTotal = availableForFixed;
  }

  colWidths[NAME_IDX] = LANDSCAPE_W - fixedTotal;
  const finalWidths = colWidths;
  const tableWidth  = finalWidths.reduce((s, w) => s + w, 0);

  // ── Create the doc ────────────────────────────────────────────────────────
  const doc   = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  // ── Line 1: bold title ────────────────────────────────────────────────────
  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text('SMP Admissions — Fee Register 1', margin, 13);

  // ── Line 2: filter context  ·  count  |  date ────────────────────────────
  const chips = [`AY ${academicYear}`, dateLabel, `${rows.length} record${rows.length !== 1 ? 's' : ''}`];
  const dateStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(100, 116, 139);
  doc.text(chips.join('  ·  '), margin, 19.5);
  doc.text(`Generated ${dateStr}`, pageW - margin, 19.5, { align: 'right' });
  doc.setTextColor(0);

  // Thin separator
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.2);
  doc.line(margin, 22, pageW - margin, 22);

  // ── Build table data ──────────────────────────────────────────────────────
  const bodyRows = rows.map((r, i) => COLUMNS.map((c) => c.get(r, i)));

  // Two-row head: ungrouped columns span both rows; grouped Cash/Pay pairs get
  // a merged group label (SMP / SVK / RC / Ins) on row 1 and their own short
  // label on row 2 — mirrors the on-screen table's grouped header.
  const headRow1: (string | { content: string; colSpan?: number; rowSpan?: number; styles?: Record<string, unknown> })[] = [];
  const headRow2: (string | { content: string; styles?: Record<string, unknown> })[] = [];
  for (let i = 0; i < COLUMNS.length;) {
    const col = COLUMNS[i];
    if (col.group) {
      let j = i;
      while (j < COLUMNS.length && COLUMNS[j].group === col.group) j++;
      headRow1.push({ content: col.group, colSpan: j - i, styles: { halign: 'center' } });
      for (let k = i; k < j; k++) headRow2.push({ content: COLUMNS[k].header, styles: { halign: 'right' } });
      i = j;
    } else {
      headRow1.push({ content: col.header, rowSpan: 2, styles: { valign: 'middle', halign: col.halign } });
      i++;
    }
  }
  const headers = [headRow1, headRow2];

  const columnStyles: Record<number, { cellWidth: number; halign: 'left' | 'center' | 'right'; cellPadding?: typeof CELL_PAD }> = {};
  COLUMNS.forEach((col, idx) => {
    columnStyles[idx] = {
      cellWidth: finalWidths[idx],
      halign: col.halign,
      cellPadding: col.group ? CELL_PAD_NUM : CELL_PAD,
    };
  });

  autoTable(doc, {
    startY: 25,
    margin: { left: margin, right: margin, top: margin, bottom: 12 },
    head: headers,
    body: [...bodyRows, totalRow],
    tableWidth,
    styles: {
      fontSize: FONT_SIZE,
      cellPadding: CELL_PAD,
      valign: 'middle',
      overflow: 'ellipsize',
      lineColor: [226, 232, 240],
      lineWidth: 0.15,
      textColor: [20, 20, 20] as [number, number, number],
    },
    headStyles: {
      fillColor: [30, 64, 175],
      textColor: 255,
      fontStyle: 'bold',
      fontSize: FONT_SIZE,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles,
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === bodyRows.length) {
        data.cell.styles.fillColor = [30, 64, 175];
        data.cell.styles.textColor = 255;
        data.cell.styles.fontStyle = 'bold';
      }
    },
    didDrawPage: (data) => {
      const total = (doc as unknown as { internal: { getNumberOfPages(): number } })
        .internal.getNumberOfPages();
      doc.setFontSize(7.5);
      doc.setTextColor(148, 163, 184);
      doc.text(`Page ${data.pageNumber} of ${total}`, pageW - margin, pageH - 4, { align: 'right' });
      doc.setTextColor(0);
    },
  });

  doc.save(`Fee_Register_1_${academicYear}.pdf`);
}

// ── Tab: Budget ────────────────────────────────────────────────────────────
// Reads the same `calcDistribution()` output the Fee Distribution tab already computes,
// summing each head's `toSMP` as an auto-suggested "Allotted" starting value. Does not
// touch calcDistribution/FeeDistRow/RemittanceTable or the remittance tracker in any way —
// the suggestion is a one-way read used only to pre-fill a separate, persisted budget doc.

const STANDARD_BUDGET_HEADS: { key: BudgetHeadKey; label: string; matchFeeType: string }[] = [
  { key: 'lab',    label: 'Lab Fee',         matchFeeType: 'LAB' },
  { key: 'rr',     label: 'RR Fee',          matchFeeType: 'RR' },
  { key: 'mag',    label: 'Magazine Fee',    matchFeeType: 'MAGAZINE' },
  { key: 'idCard', label: 'ID Fee',          matchFeeType: 'ID CARD' },
  { key: 'sports', label: 'Sports Fee',      matchFeeType: 'SPORTS' },
  { key: 'ass',    label: 'Association Fee', matchFeeType: 'ASSOCIATION' },
  { key: 'lib',    label: 'Library Fee',     matchFeeType: 'LIBRARY' },
  { key: 'swf',    label: 'SWF',             matchFeeType: 'SWF' },
  { key: 'twf',    label: 'TWF',             matchFeeType: 'TWF' },
  { key: 'nss',    label: 'NSS Fee',         matchFeeType: 'NSS' },
];

function newExpenseId(): string {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function BudgetTab({
  students,
  feeStructures,
  feeRecords,
  academicYear,
}: {
  students: Student[];
  feeStructures: FeeStructure[];
  feeRecords: FeeRecord[];
  academicYear: string;
}) {
  const structMap = useMemo(() => {
    const m = new Map<string, FeeStructure>();
    for (const s of feeStructures) m.set(`${s.course}__${s.year}__${s.admType}__${s.admCat}`, s);
    return m;
  }, [feeStructures]);

  const finePaidMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of feeRecords) m.set(r.studentId, (m.get(r.studentId) ?? 0) + r.smp.fine);
    return m;
  }, [feeRecords]);

  // WP (EXTERNAL) students excluded, matching the Fee Distribution tab this mirrors.
  const confirmedStudents = useMemo(() => students.filter((s) => isConfirmedActive(s) && !isWPStudent(s)), [students]);
  const aidedStudents   = useMemo(() => confirmedStudents.filter(s => (AIDED_COURSES as Course[]).includes(s.course)),   [confirmedStudents]);
  const unaidedStudents = useMemo(() => confirmedStudents.filter(s => (UNAIDED_COURSES as Course[]).includes(s.course)), [confirmedStudents]);

  const aidedDist   = useMemo(() => calcDistribution(aidedStudents,   true,  structMap, finePaidMap), [aidedStudents,   structMap, finePaidMap]);
  const unaidedDist = useMemo(() => calcDistribution(unaidedStudents, false, structMap, finePaidMap), [unaidedStudents, structMap, finePaidMap]);

  const smpBreakupByHead = useMemo(() => {
    const m = new Map<string, { aided: number; unaided: number }>();
    for (const h of STANDARD_BUDGET_HEADS) {
      const aided   = aidedDist.filter(r => r.feeType === h.matchFeeType).reduce((s, r) => s + r.toSMP, 0);
      const unaided = unaidedDist.filter(r => r.feeType === h.matchFeeType).reduce((s, r) => s + r.toSMP, 0);
      m.set(h.key, { aided, unaided });
    }
    return m;
  }, [aidedDist, unaidedDist]);

  const smpAllottedByHead = useMemo(() => {
    const m = new Map<string, number>();
    for (const [key, { aided, unaided }] of smpBreakupByHead) m.set(key, aided + unaided);
    return m;
  }, [smpBreakupByHead]);

  const [heads, setHeads]     = useState<BudgetHeadEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving]   = useState(false);
  const [dirty, setDirty]     = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [newHeadLabel, setNewHeadLabel] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      const budget = await getSMPBudget(academicYear as AcademicYear);
      if (cancelled) return;
      if (budget && budget.heads.length > 0) {
        // Backfill any standard SMP-shared heads (e.g. newly tracked RR/Magazine/ID Fee)
        // that aren't in a previously-saved budget yet, while preserving saved data untouched.
        const existingByKey = new Map(budget.heads.filter(h => h.head !== 'other').map(h => [h.head, h]));
        const customHeads = budget.heads.filter(h => h.head === 'other');
        let backfilled = false;
        const merged = STANDARD_BUDGET_HEADS.map(std => {
          const existing = existingByKey.get(std.key);
          if (existing) return existing;
          backfilled = true;
          return { head: std.key, label: std.label, allotted: smpAllottedByHead.get(std.key) ?? 0, expenses: [] };
        });
        setHeads([...merged, ...customHeads]);
        setSavedAt(budget.updatedAt);
        setDirty(backfilled);
      } else {
        setHeads(STANDARD_BUDGET_HEADS.map(h => ({
          head: h.key,
          label: h.label,
          allotted: smpAllottedByHead.get(h.key) ?? 0,
          expenses: [],
        })));
        setSavedAt(null);
        setDirty(false);
      }
      setLoading(false);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [academicYear]);

  function updateAllotted(idx: number, val: string) {
    setHeads(prev => prev.map((h, i) => i === idx ? { ...h, allotted: parseFloat(val) || 0 } : h));
    setDirty(true);
  }

  function refreshSuggestion(idx: number) {
    setHeads(prev => prev.map((h, i) => {
      if (i !== idx) return h;
      const suggestion = smpAllottedByHead.get(h.head);
      return suggestion === undefined ? h : { ...h, allotted: suggestion };
    }));
    setDirty(true);
  }

  function addExpense(idx: number) {
    setHeads(prev => prev.map((h, i) => i === idx
      ? { ...h, expenses: [...h.expenses, { id: newExpenseId(), description: '', amount: 0, date: new Date().toISOString().split('T')[0] }] }
      : h));
    setDirty(true);
  }

  function updateExpense(idx: number, expId: string, field: keyof BudgetExpenseItem, val: string) {
    setHeads(prev => prev.map((h, i) => {
      if (i !== idx) return h;
      return {
        ...h,
        expenses: h.expenses.map(e => e.id === expId
          ? { ...e, [field]: field === 'amount' ? (parseFloat(val) || 0) : val }
          : e),
      };
    }));
    setDirty(true);
  }

  function removeExpense(idx: number, expId: string) {
    setHeads(prev => prev.map((h, i) => i === idx ? { ...h, expenses: h.expenses.filter(e => e.id !== expId) } : h));
    setDirty(true);
  }

  function addCustomHead() {
    const label = newHeadLabel.trim();
    if (!label) return;
    setHeads(prev => [...prev, { head: 'other', label, allotted: 0, expenses: [] }]);
    setNewHeadLabel('');
    setDirty(true);
  }

  function removeHead(idx: number) {
    setHeads(prev => prev.filter((_, i) => i !== idx));
    setDirty(true);
  }

  async function handleSave() {
    setSaving(true);
    try {
      await saveSMPBudget(academicYear as AcademicYear, heads);
      setSavedAt(new Date().toISOString());
      setDirty(false);
    } finally {
      setSaving(false);
    }
  }

  const grandAllotted = heads.reduce((s, h) => s + h.allotted, 0);
  const grandSpent     = heads.reduce((s, h) => s + h.expenses.reduce((a, e) => a + e.amount, 0), 0);
  const grandBalance   = grandAllotted - grandSpent;
  const grandAided     = heads.reduce((s, h) => s + (smpBreakupByHead.get(h.head)?.aided ?? 0), 0);
  const grandUnaided   = heads.reduce((s, h) => s + (smpBreakupByHead.get(h.head)?.unaided ?? 0), 0);

  const inp = 'w-full rounded-xl border border-[#CDE7E7] px-2 py-1 text-xs bg-white text-[#262B35] focus:outline-none focus:ring-2 focus:ring-[#0F8B8D]/25 focus:border-[#0F8B8D]';
  const amtInp = inp + ' text-right tabular-nums';

  if (loading) {
    return <div className="px-3 py-10 text-center text-sm text-gray-400">Loading budget…</div>;
  }

  return (
    <div className="flex flex-col gap-4 flex-1 min-h-0">
      {/* shrink-0 + a separate scrollable body below (not page-level scroll) keeps this bar
          always visible without fighting the page's own sticky "Back to Reports" bar —
          same toolbar-above-scroll-region pattern used by the other report tabs. */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#CDE7E7] bg-white px-4 py-3 shadow-sm">
        <div className="flex flex-wrap gap-8 text-sm">
          <div><div className="text-gray-400 text-xs">Total Allotted</div><div className="font-bold text-lg text-gray-800 tabular-nums">{fmt(grandAllotted)}</div></div>
          <div><div className="text-gray-400 text-xs">Total Spent</div><div className="font-bold text-lg text-gray-800 tabular-nums">{fmt(grandSpent)}</div></div>
          <div><div className="text-gray-400 text-xs">Balance</div><div className={`font-bold text-lg tabular-nums ${grandBalance < 0 ? 'text-red-600' : 'text-green-700'}`}>{fmt(grandBalance)}</div></div>
        </div>
        <div className="flex items-center gap-3">
          {savedAt && !dirty && <span className="text-[11px] text-gray-400">Saved {new Date(savedAt).toLocaleString('en-IN')}</span>}
          {dirty && <span className="text-[11px] text-amber-600">Unsaved changes</span>}
          <ExportBar onPdf={() => exportBudgetPdf(heads, smpBreakupByHead, academicYear)} onExcel={() => exportBudgetExcel(heads, smpBreakupByHead, academicYear)} />
          <button type="button" onClick={handleSave} disabled={saving} className={BTN_PRIMARY}>{saving ? 'Saving…' : 'Save Budget'}</button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto space-y-4">
      <div className="space-y-3">
        {heads.map((h, idx) => {
          const spent   = h.expenses.reduce((a, e) => a + e.amount, 0);
          const balance = h.allotted - spent;
          const suggestion = smpAllottedByHead.get(h.head);
          const breakup    = smpBreakupByHead.get(h.head);
          return (
            <div key={`${h.head}-${idx}`} className="rounded-xl border border-[#CDE7E7] bg-white overflow-hidden">
              <div className={`${ACCENT} flex flex-wrap items-center justify-between gap-3 px-3 py-2`}>
                <div className="flex items-baseline gap-2">
                  <span className="font-semibold text-sm">{h.label}</span>
                  {breakup && (
                    <span className="text-[11px] text-[#0B6567]/75 whitespace-nowrap">
                      (Aided: {fmt(breakup.aided)} &nbsp;·&nbsp; Unaided: {fmt(breakup.unaided)})
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <label className="flex items-center gap-1.5">
                    Allotted (₹)
                    <input type="number" className={amtInp + ' w-32 text-gray-900 text-base font-bold py-1.5'} value={h.allotted || ''} onChange={e => updateAllotted(idx, e.target.value)} />
                  </label>
                  {suggestion !== undefined && (
                    <button type="button" title={`Refresh suggestion (₹${fmt(suggestion)})`} onClick={() => refreshSuggestion(idx)} className="rounded-full bg-[#0F8B8D]/10 px-2 py-1 hover:bg-[#0F8B8D]/10 transition-colors">↻</button>
                  )}
                  {h.head === 'other' && (
                    <button type="button" onClick={() => removeHead(idx)} className="rounded-full bg-[#0F8B8D]/10 px-2 py-1 hover:bg-[#0F8B8D]/20 transition-colors">Remove</button>
                  )}
                </div>
              </div>

              <div className="overflow-auto">
                <table className="w-full text-[11px]">
                  <thead className={THEAD}>
                    <tr>
                      <th className="px-2 py-1.5 text-left font-semibold">Description</th>
                      <th className="px-2 py-1.5 text-left font-semibold w-32">Date</th>
                      <th className="px-2 py-1.5 text-right font-semibold w-28">Amount (₹)</th>
                      <th className="px-2 py-1.5 text-left font-semibold">Remarks</th>
                      <th className="px-2 py-1.5 w-10"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {h.expenses.map(e => (
                      <tr key={e.id} className="border-t border-[#E3F1F1]">
                        <td className="px-2 py-1"><input className={inp} value={e.description} onChange={ev => updateExpense(idx, e.id, 'description', ev.target.value)} placeholder="Expense description" /></td>
                        <td className="px-2 py-1"><input type="date" className={inp} value={e.date} onChange={ev => updateExpense(idx, e.id, 'date', ev.target.value)} /></td>
                        <td className="px-2 py-1"><input type="number" className={amtInp + ' font-semibold text-gray-900'} value={e.amount || ''} onChange={ev => updateExpense(idx, e.id, 'amount', ev.target.value)} /></td>
                        <td className="px-2 py-1"><input className={inp} value={e.remarks ?? ''} onChange={ev => updateExpense(idx, e.id, 'remarks', ev.target.value)} placeholder="Optional" /></td>
                        <td className="px-2 py-1 text-center">
                          <button type="button" onClick={() => removeExpense(idx, e.id)} className="text-red-500 hover:text-red-700">✕</button>
                        </td>
                      </tr>
                    ))}
                    {h.expenses.length === 0 && (
                      <tr><td colSpan={5} className="px-2 py-3 text-center text-gray-400">No expenses recorded yet.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E3F1F1] bg-gray-50 px-3 py-2">
                <button type="button" onClick={() => addExpense(idx)} className="text-xs font-medium text-[#0B6567] hover:underline">+ Add Expense</button>
                <div className="flex gap-5 text-xs items-baseline">
                  <span className="text-gray-500">Spent: <span className="font-bold text-sm text-gray-800 tabular-nums">{fmt(spent)}</span></span>
                  <span className="text-gray-500">Balance: <span className={`font-bold text-sm tabular-nums ${balance < 0 ? 'text-red-600' : 'text-green-700'}`}>{fmt(balance)}</span></span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 rounded-xl border border-dashed border-gray-300 bg-white px-3 py-2">
        <input className={inp + ' max-w-xs'} placeholder="Custom head name (e.g. Cultural Fee)" value={newHeadLabel} onChange={e => setNewHeadLabel(e.target.value)} />
        <button type="button" onClick={addCustomHead} className="text-xs font-medium text-[#0B6567] hover:underline whitespace-nowrap">+ Add Custom Head</button>
      </div>

      {/* ── Detailed summary table ── */}
      <div className="bg-white rounded-2xl border border-[#CDE7E7] overflow-auto scroll-fee">
        <div className={`${ACCENT} px-3 py-2 font-semibold text-sm`}>Budget Summary</div>
        <table className="w-full text-[12px]">
          <thead className={THEAD}>
            <tr>
              <th className="px-3 py-2 text-left font-semibold">Fee Head</th>
              <th className="px-3 py-2 text-right font-semibold">Aided (₹)</th>
              <th className="px-3 py-2 text-right font-semibold">Unaided (₹)</th>
              <th className="px-3 py-2 text-right font-semibold">Allotted (₹)</th>
              <th className="px-3 py-2 text-right font-semibold">Spent (₹)</th>
              <th className="px-3 py-2 text-right font-semibold">Balance (₹)</th>
            </tr>
          </thead>
          <tbody>
            {heads.map((h, i) => {
              const spent   = h.expenses.reduce((a, e) => a + e.amount, 0);
              const balance = h.allotted - spent;
              const breakup = smpBreakupByHead.get(h.head);
              return (
                <tr key={`${h.head}-${i}`} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                  <td className="px-3 py-1.5 font-medium">{h.label}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-gray-500">{breakup ? fmt(breakup.aided) : '—'}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-gray-500">{breakup ? fmt(breakup.unaided) : '—'}</td>
                  <td className="px-3 py-1.5 text-right font-semibold tabular-nums">{fmt(h.allotted)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmt(spent)}</td>
                  <td className={`px-3 py-1.5 text-right font-semibold tabular-nums ${balance < 0 ? 'text-red-600' : 'text-green-700'}`}>{fmt(balance)}</td>
                </tr>
              );
            })}
            {heads.length === 0 && (
              <tr><td colSpan={6} className="px-3 py-6 text-center text-gray-400">No budget heads yet.</td></tr>
            )}
          </tbody>
          {heads.length > 0 && (
            <tfoot className={TFOOT}>
              <tr>
                <td className="px-3 py-2">GRAND TOTAL</td>
                <td className="px-3 py-2 text-right">{fmt(grandAided)}</td>
                <td className="px-3 py-2 text-right">{fmt(grandUnaided)}</td>
                <td className="px-3 py-2 text-right">{fmt(grandAllotted)}</td>
                <td className="px-3 py-2 text-right">{fmt(grandSpent)}</td>
                <td className="px-3 py-2 text-right">{fmt(grandBalance)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      </div>
    </div>
  );
}

// ── Budget: Excel export ──────────────────────────────────────────────────

async function exportBudgetExcel(heads: BudgetHeadEntry[], breakupByHead: Map<string, { aided: number; unaided: number }>, academicYear: string): Promise<void> {
  await needXlsx();
  const wb = XLSX.utils.book_new();

  const summaryRows: (string | number)[][] = [['Fee Head', 'Aided', 'Unaided', 'Allotted', 'Spent', 'Balance']];
  let gAided = 0, gUnaided = 0, gAllotted = 0, gSpent = 0;
  for (const h of heads) {
    const spent = h.expenses.reduce((a, e) => a + e.amount, 0);
    const b = breakupByHead.get(h.head);
    gAided += b?.aided ?? 0; gUnaided += b?.unaided ?? 0; gAllotted += h.allotted; gSpent += spent;
    summaryRows.push([h.label, b?.aided ?? '', b?.unaided ?? '', h.allotted, spent, h.allotted - spent]);
  }
  summaryRows.push(['GRAND TOTAL', gAided, gUnaided, gAllotted, gSpent, gAllotted - gSpent]);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), 'Budget Summary');

  const expenseRows: (string | number)[][] = [['Fee Head', 'Description', 'Date', 'Amount', 'Remarks']];
  for (const h of heads) {
    for (const e of h.expenses) {
      expenseRows.push([h.label, e.description, e.date, e.amount, e.remarks ?? '']);
    }
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(expenseRows), 'Expense Details');

  XLSX.writeFile(wb, `SMP_Budget_${academicYear}.xlsx`);
}

// ── Budget: PDF export ────────────────────────────────────────────────────

async function exportBudgetPdf(heads: BudgetHeadEntry[], breakupByHead: Map<string, { aided: number; unaided: number }>, academicYear: string): Promise<void> {
  await needPdf();
  const margin = 14;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const usableW = pageW - margin * 2;

  const afterHeader = pdfHeader(doc, 'SMP Budget Report', `AY ${academicYear}`, pageW, margin);

  const summaryHeaders = ['Fee Head', 'Aided (Rs)', 'Unaided (Rs)', 'Allotted (Rs)', 'Spent (Rs)', 'Balance (Rs)'];
  const HEAD_IDX = 0;

  let gAided = 0, gUnaided = 0, gAllotted = 0, gSpent = 0;
  const summaryBody: (string | number)[][] = heads.map(h => {
    const spent = h.expenses.reduce((a, e) => a + e.amount, 0);
    const b = breakupByHead.get(h.head);
    gAided += b?.aided ?? 0; gUnaided += b?.unaided ?? 0; gAllotted += h.allotted; gSpent += spent;
    return [h.label, b ? numPdf(b.aided) : '—', b ? numPdf(b.unaided) : '—', numPdf(h.allotted), numPdf(spent), numPdf(h.allotted - spent)];
  });
  const summaryFoot: (string | number)[] = ['GRAND TOTAL', numPdf(gAided), numPdf(gUnaided), numPdf(gAllotted), numPdf(gSpent), numPdf(gAllotted - gSpent)];

  const summaryWidths = computeAutoWidths(9, summaryHeaders, [...summaryBody, summaryFoot], HEAD_IDX, usableW, 55);

  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...PDF_NEAR_BLACK);
  doc.text('Budget Summary', margin, afterHeader);

  autoTable(doc, {
    startY: afterHeader + 3, margin: { left: margin, right: margin },
    head: [summaryHeaders],
    body: [...summaryBody, summaryFoot],
    headStyles: { fillColor: PDF_HEAD, textColor: PDF_WHITE, fontStyle: 'bold', fontSize: 9, cellPadding: 3, lineWidth: 0 },
    bodyStyles: { fontSize: 9, cellPadding: 3, fillColor: PDF_WHITE, textColor: PDF_NEAR_BLACK, lineColor: PDF_GRID, lineWidth: 0.18 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: Object.fromEntries(summaryWidths.map((w, i) => [i, { cellWidth: w, halign: i === HEAD_IDX ? 'left' : 'right' }])),
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === summaryBody.length) {
        data.cell.styles.fillColor = PDF_HEAD;
        data.cell.styles.textColor = PDF_WHITE;
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  const expenseHeaders = ['Fee Head', 'Description', 'Date', 'Amount (Rs)', 'Remarks'];
  const EXP_DESC_IDX = 1;
  const expenseBody: (string | number)[][] = [];
  for (const h of heads) {
    for (const e of h.expenses) {
      expenseBody.push([h.label, e.description || '—', e.date, numPdf(e.amount), e.remarks || '—']);
    }
  }

  if (expenseBody.length > 0) {
    const afterSummary = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
    const expenseWidths = computeAutoWidths(8, expenseHeaders, expenseBody, EXP_DESC_IDX, usableW, 55);

    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...PDF_NEAR_BLACK);
    doc.text('Expense Details', margin, afterSummary);

    autoTable(doc, {
      startY: afterSummary + 3, margin: { left: margin, right: margin },
      head: [expenseHeaders],
      body: expenseBody,
      headStyles: { fillColor: PDF_HEAD, textColor: PDF_WHITE, fontStyle: 'bold', fontSize: 8, cellPadding: 2.5, lineWidth: 0 },
      bodyStyles: { fontSize: 8, cellPadding: 2.5, fillColor: PDF_WHITE, textColor: PDF_NEAR_BLACK, lineColor: PDF_GRID, lineWidth: 0.18 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: Object.fromEntries(expenseWidths.map((w, i) => [i, { cellWidth: w, halign: i === 3 ? 'right' : 'left' }])),
    });
  }

  pdfFooter(doc, `SMP Budget Report ${academicYear}`, margin);
  doc.save(`SMP_Budget_${academicYear}.pdf`);
}

function FeeReg1Tab({
  feeRecords, allStudents, showAllYears, academicYear,
}: {
  feeRecords: FeeRecord[];
  allStudents: Student[];
  showAllYears: boolean;
  academicYear: string;
}) {
  const [aidedFilter,   setAidedFilter]   = useState<'AIDED' | 'UNAIDED' | ''>('');
  const [courseFilter,  setCourseFilter]  = useState<Course | ''>('');
  const [yearFilter,    setYearFilter]    = useState<Year | ''>('');
  const [admTypeFilter, setAdmTypeFilter] = useState<AdmType | ''>('');
  const [admCatFilter,  setAdmCatFilter]  = useState<AdmCat | ''>('');
  const [dateFrom,      setDateFrom]      = useState('');
  const [dateTo,        setDateTo]        = useState('');
  const [searchTerm,      setSearchTerm]      = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const availableDates = useMemo(
    () => [...new Set(feeRecords.map((r) => r.date.slice(0, 10)))].sort(),
    [feeRecords],
  );
  const [selectedDate, setSelectedDate] = useState<string>(
    () => availableDates[availableDates.length - 1] ?? new Date().toISOString().slice(0, 10),
  );
  useEffect(() => {
    // '' is the intentional "All dates" state — never auto-filled back to a date.
    // Only repair a stale *specific* date (e.g. filters changed and it dropped out).
    if (selectedDate && availableDates.length > 0 && !availableDates.includes(selectedDate)) {
      setSelectedDate(availableDates[availableDates.length - 1]);
    }
  }, [availableDates, selectedDate]);
  const dateIdx  = availableDates.indexOf(selectedDate);
  const prevDate = dateIdx > 0 ? availableDates[dateIdx - 1] : null;
  const nextDate = dateIdx !== -1 && dateIdx < availableDates.length - 1 ? availableDates[dateIdx + 1] : null;
  const isRangeActive = !!(dateFrom || dateTo);

  const studentMap = useMemo(
    () => new Map(allStudents.map((s) => [s.id, s])),
    [allStudents],
  );

  const baseRows = useMemo((): Reg1Row[] => {
    let list = feeRecords;
    if (aidedFilter === 'AIDED')   list = list.filter((r) => AIDED_COURSES_SET.has(r.course));
    if (aidedFilter === 'UNAIDED') list = list.filter((r) => !AIDED_COURSES_SET.has(r.course));
    // The Date From/To range (below) and the single-day pill are two different ways to
    // narrow by date — a range takes precedence when set; the pill only applies when no
    // range is active. Leaving the pill on "All" (selectedDate === '') and no range set
    // shows every date, same as before either control existed.
    if (dateFrom || dateTo) {
      if (dateFrom) list = list.filter((r) => r.date.slice(0, 10) >= dateFrom);
      if (dateTo)   list = list.filter((r) => r.date.slice(0, 10) <= dateTo);
    } else if (selectedDate) {
      list = list.filter((r) => r.date.slice(0, 10) === selectedDate);
    }
    if (courseFilter)  list = list.filter((r) => r.course  === courseFilter);
    if (yearFilter)    list = list.filter((r) => r.year    === yearFilter);
    if (admTypeFilter) list = list.filter((r) => r.admType === admTypeFilter);
    if (admCatFilter)  list = list.filter((r) => r.admCat  === admCatFilter);

    return list.map((r): Reg1Row => {
      const smpMode = r.smpPaymentMode        ?? r.paymentMode;
      const svkMode = r.svkPaymentMode        ?? r.paymentMode;
      const addMode = r.additionalPaymentMode ?? r.paymentMode;

      const smpAmt  = SMP_FEE_HEADS.reduce((s, { key }) => s + r.smp[key], 0);
      const smpCash = smpMode === 'CASH' ? smpAmt : smpMode === 'SPLIT' ? (r.smpSplit?.cash ?? 0) : 0;
      const smpPay  = smpMode === 'UPI'  ? smpAmt : smpMode === 'SPLIT' ? (r.smpSplit?.upi  ?? 0) : 0;

      const svkCash = svkMode === 'CASH' ? r.svk : svkMode === 'SPLIT' ? (r.svkSplit?.cash ?? 0) : 0;
      const svkPay  = svkMode === 'UPI'  ? r.svk : svkMode === 'SPLIT' ? (r.svkSplit?.upi  ?? 0) : 0;

      let rcCash = 0, rcPay = 0, insCash = 0, insPay = 0;
      const totalAdd = r.additionalPaid.reduce((s, h) => s + h.amount, 0);
      if (totalAdd > 0) {
        const splitCash = addMode === 'SPLIT' ? (r.additionalSplit?.cash ?? 0) : 0;
        const splitUpi  = addMode === 'SPLIT' ? (r.additionalSplit?.upi  ?? 0) : 0;
        for (const head of r.additionalPaid) {
          const lbl   = head.label.toLowerCase();
          const ratio = head.amount / totalAdd;
          const cash  = addMode === 'CASH' ? head.amount : addMode === 'SPLIT' ? Math.round(splitCash * ratio) : 0;
          const pay   = addMode === 'UPI'  ? head.amount : addMode === 'SPLIT' ? Math.round(splitUpi  * ratio) : 0;
          if (lbl.includes('red cross') || lbl.includes('redcross')) { rcCash  += cash; rcPay  += pay; }
          else if (lbl.includes('insur'))                            { insCash += cash; insPay += pay; }
        }
      }

      const total = smpCash + smpPay + svkCash + svkPay + rcCash + rcPay + insCash + insPay;
      return { record: r, smpCash, smpPay, svkCash, svkPay, rcCash, rcPay, insCash, insPay, total };
    }).sort((a, b) => {
      const d = a.record.date.localeCompare(b.record.date);
      if (d !== 0) return d;
      return a.record.receiptNumber.localeCompare(b.record.receiptNumber);
    });
  }, [feeRecords, aidedFilter, selectedDate, courseFilter, yearFilter, admTypeFilter, admCatFilter, dateFrom, dateTo]);

  const rows = useMemo(() => {
    if (!debouncedSearch) return baseRows;
    const q = debouncedSearch.trim().toUpperCase();
    return baseRows.filter((r) => {
      const rec = r.record;
      const name = (studentMap.get(rec.studentId)?.studentNameSSLC ?? rec.studentName).toUpperCase();
      return (
        name.includes(q) ||
        (rec.regNumber ?? '').toUpperCase().includes(q) ||
        (rec.receiptNumber ?? '').includes(q)
      );
    });
  }, [baseRows, debouncedSearch, studentMap]);

  const totals = useMemo(() => rows.reduce(
    (acc, r) => ({
      smpCash: acc.smpCash + r.smpCash,
      smpPay:  acc.smpPay  + r.smpPay,
      svkCash: acc.svkCash + r.svkCash,
      svkPay:  acc.svkPay  + r.svkPay,
      rcCash:  acc.rcCash  + r.rcCash,
      rcPay:   acc.rcPay   + r.rcPay,
      insCash: acc.insCash + r.insCash,
      insPay:  acc.insPay  + r.insPay,
      total:   acc.total   + r.total,
    }),
    { smpCash: 0, smpPay: 0, svkCash: 0, svkPay: 0, rcCash: 0, rcPay: 0, insCash: 0, insPay: 0, total: 0 },
  ), [rows]);

  const hasActiveFilters = !!searchTerm || !!aidedFilter || !!courseFilter || !!yearFilter || !!admTypeFilter || !!admCatFilter || !!dateFrom || !!dateTo;
  function clearFilters() {
    setSearchTerm('');
    setAidedFilter(''); setCourseFilter(''); setYearFilter('');
    setAdmTypeFilter(''); setAdmCatFilter(''); setDateFrom(''); setDateTo('');
  }

  const td  = 'px-2 py-1.5 text-right text-[11px] tabular-nums';
  const tdL = 'px-2 py-1.5 text-left  text-[11px]';
  const tdC = 'px-2 py-1.5 text-center text-[11px]';
  const REG1_COL_WIDTHS = ['3%','7%','6%','13%','5%','6%','5.5%','5.5%','5.5%','5.5%','5%','5%','5%','5%','6%','12%'];
  const Reg1ColGroup = () => <colgroup>{REG1_COL_WIDTHS.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>;

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      {/* Filters */}
      <FilterPanel
        search={<>
          <SearchBox value={searchTerm} onChange={setSearchTerm} placeholder="Search name / reg / receipt…" />
          <div className={`flex items-center gap-2 ${isRangeActive ? 'opacity-40 pointer-events-none' : ''}`} title={isRangeActive ? 'Clear the date range filter to use the day selector' : undefined}>
            <button
              disabled={!prevDate}
              onClick={() => prevDate && setSelectedDate(prevDate)}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >‹</button>
            <input type="date" value={selectedDate} onChange={(e) => setSelectedDate(e.target.value)} className={fs} />
            <button
              disabled={!nextDate}
              onClick={() => nextDate && setSelectedDate(nextDate)}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >›</button>
            <button
              onClick={() => setSelectedDate(selectedDate ? '' : (availableDates[availableDates.length - 1] ?? ''))}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap transition-colors ${
                selectedDate
                  ? 'border-gray-300 bg-white text-gray-500 hover:bg-gray-50'
                  : 'border-[#0F8B8D]/40 bg-[#DDF0F0] text-[#0B6567]'
              }`}
              title={selectedDate ? 'Show all dates' : 'Jump back to the latest date'}
            >All</button>
          </div>
          <select value={aidedFilter}   onChange={(e) => setAidedFilter(e.target.value as 'AIDED' | 'UNAIDED' | '')} className={fs}>
            <option value="">Aided &amp; Unaided</option>
            <option value="AIDED">Aided (CE, ME, EC, CS)</option>
            <option value="UNAIDED">Unaided (EE)</option>
          </select>
        </>}
        right={<>
          {showAllYears && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-400 bg-amber-50 text-[10px] font-semibold text-amber-700">
              Incl. Prior Year Dues
            </span>
          )}
          <span className="text-xs text-gray-500 whitespace-nowrap">{rows.length} record{rows.length !== 1 ? 's' : ''}</span>
          <ExportBar
            onExcel={() => exportFeeReg1Excel(rows, academicYear)}
            onPdf={() => exportFeeReg1Pdf(rows, academicYear, formatDayLabel(selectedDate))}
          />
        </>}
        hasActiveFilters={hasActiveFilters}
        onClear={clearFilters}
      >
        <select value={courseFilter}  onChange={(e) => setCourseFilter(e.target.value as Course | '')} className={fs}>
          <option value="">All Courses</option>
          {COURSES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={yearFilter}    onChange={(e) => setYearFilter(e.target.value as Year | '')} className={fs}>
          <option value="">All Years</option>
          {YEARS.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <select value={admTypeFilter} onChange={(e) => setAdmTypeFilter(e.target.value as AdmType | '')} className={fs}>
          <option value="">All Adm Types</option>
          {ADM_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select value={admCatFilter}  onChange={(e) => setAdmCatFilter(e.target.value as AdmCat | '')} className={fs}>
          <option value="">All Adm Cats</option>
          {ADM_CATS.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
          className={fs} title="From date" />
        <input type="date" value={dateTo}   onChange={(e) => setDateTo(e.target.value)}
          className={fs} title="To date" />
      </FilterPanel>

      {/* Table */}
      <div className="flex-1 min-h-0 bg-white rounded-xl border border-[#CDE7E7] flex flex-col overflow-hidden">
      <div className="flex-1 min-h-0 overflow-auto scroll-fee scroll-fee-h2">
        <table className="w-full table-fixed text-[11px] border-collapse">
          <Reg1ColGroup />
          <thead className={`sticky top-0 z-10 ${ACCENT}`}>
            <tr>
              <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Sl</th>
              <th className="px-2 py-1.5 font-semibold whitespace-nowrap" rowSpan={2}>Date</th>
              <th className="px-2 py-1.5 font-semibold whitespace-nowrap" rowSpan={2}>Rpt No</th>
              <th className="px-2 py-1.5 font-semibold" rowSpan={2}>Name</th>
              <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Course</th>
              <th className="px-2 py-1.5 font-semibold whitespace-nowrap" rowSpan={2}>Year</th>
              <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={2}>SMP</th>
              <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={2}>SVK</th>
              <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={2}>RC</th>
              <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={2}>Ins</th>
              <th className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7] whitespace-nowrap" rowSpan={2}>Total</th>
              <th className="px-2 py-1.5 font-semibold border-l border-[#CDE7E7]" rowSpan={2}>Remarks</th>
            </tr>
            <tr>
              {(['Cash','Pay','Cash','Pay','Cash','Pay','Cash','Pay'] as const).map((h, i) => (
                <th key={i} className={`px-2 py-1 text-right text-[10px] font-semibold ${i % 2 === 0 ? 'border-l border-[#CDE7E7]' : ''}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={16} className="px-4 py-8 text-center text-gray-400 text-xs">No records match the current filters.</td>
              </tr>
            ) : rows.map((r, i) => {
              const student = studentMap.get(r.record.studentId);
              const [ry, rm, rd] = r.record.date.slice(0, 10).split('-');
              const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
              const dateStr = `${rd} ${MONTHS[parseInt(rm) - 1]} ${ry}`;
              return (
                <tr key={r.record.id} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                  <td className={`${tdC} text-gray-400`}>{i + 1}</td>
                  <td className={`${tdL} text-gray-500 whitespace-nowrap`}>{dateStr}</td>
                  <td className={`${tdL} text-gray-600 whitespace-nowrap`}>{r.record.receiptNumber || '—'}</td>
                  <td className={`${tdL} font-medium max-w-[130px] truncate`}>{student?.studentNameSSLC ?? r.record.studentName}</td>
                  <td className={`${tdC} font-semibold`}>{r.record.course}</td>
                  <td className={`${tdL} whitespace-nowrap`}>{r.record.year}</td>
                  <td className={`${td} border-l border-[#E3F1F1] ${r.smpCash > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{r.smpCash > 0 ? fmt(r.smpCash) : '—'}</td>
                  <td className={`${td} ${r.smpPay  > 0 ? 'text-blue-700'    : 'text-gray-300'}`}>{r.smpPay  > 0 ? fmt(r.smpPay)  : '—'}</td>
                  <td className={`${td} border-l border-[#E3F1F1] ${r.svkCash > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{r.svkCash > 0 ? fmt(r.svkCash) : '—'}</td>
                  <td className={`${td} ${r.svkPay  > 0 ? 'text-blue-700'    : 'text-gray-300'}`}>{r.svkPay  > 0 ? fmt(r.svkPay)  : '—'}</td>
                  <td className={`${td} border-l border-[#E3F1F1] ${r.rcCash  > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{r.rcCash  > 0 ? fmt(r.rcCash)  : '—'}</td>
                  <td className={`${td} ${r.rcPay   > 0 ? 'text-blue-700'    : 'text-gray-300'}`}>{r.rcPay   > 0 ? fmt(r.rcPay)   : '—'}</td>
                  <td className={`${td} border-l border-[#E3F1F1] ${r.insCash > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{r.insCash > 0 ? fmt(r.insCash) : '—'}</td>
                  <td className={`${td} ${r.insPay  > 0 ? 'text-blue-700'    : 'text-gray-300'}`}>{r.insPay  > 0 ? fmt(r.insPay)  : '—'}</td>
                  <td className={`${td} border-l border-[#E3F1F1] font-semibold text-gray-800`}>{r.total > 0 ? fmt(r.total) : '—'}</td>
                  <td className={`${tdL} border-l border-[#E3F1F1] text-gray-500 max-w-[160px] truncate`}>{r.record.remarks || '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > 0 && (
        <table className="w-full table-fixed text-[11px] border-collapse shrink-0">
          <Reg1ColGroup />
          <tfoot className="bg-[#E6F4F4] border-t border-[#CDE7E7] font-semibold text-[11px] text-[#0B6567]">
              <tr>
                <td className="px-2 py-2 text-center text-gray-400">—</td>
                <td className="px-2 py-2 whitespace-nowrap" colSpan={5}>Total — {rows.length} record{rows.length !== 1 ? 's' : ''}</td>
                <td className={`px-2 py-2 text-right border-l border-[#CDE7E7] ${totals.smpCash > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{totals.smpCash > 0 ? fmt(totals.smpCash) : '—'}</td>
                <td className={`px-2 py-2 text-right ${totals.smpPay  > 0 ? 'text-blue-700'    : 'text-gray-300'}`}>{totals.smpPay  > 0 ? fmt(totals.smpPay)  : '—'}</td>
                <td className={`px-2 py-2 text-right border-l border-[#CDE7E7] ${totals.svkCash > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{totals.svkCash > 0 ? fmt(totals.svkCash) : '—'}</td>
                <td className={`px-2 py-2 text-right ${totals.svkPay  > 0 ? 'text-blue-700'    : 'text-gray-300'}`}>{totals.svkPay  > 0 ? fmt(totals.svkPay)  : '—'}</td>
                <td className={`px-2 py-2 text-right border-l border-[#CDE7E7] ${totals.rcCash  > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{totals.rcCash  > 0 ? fmt(totals.rcCash)  : '—'}</td>
                <td className={`px-2 py-2 text-right ${totals.rcPay   > 0 ? 'text-blue-700'    : 'text-gray-300'}`}>{totals.rcPay   > 0 ? fmt(totals.rcPay)   : '—'}</td>
                <td className={`px-2 py-2 text-right border-l border-[#CDE7E7] ${totals.insCash > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{totals.insCash > 0 ? fmt(totals.insCash) : '—'}</td>
                <td className={`px-2 py-2 text-right ${totals.insPay  > 0 ? 'text-blue-700'    : 'text-gray-300'}`}>{totals.insPay  > 0 ? fmt(totals.insPay)  : '—'}</td>
                <td className="px-2 py-2 text-right border-l border-[#CDE7E7]">{fmt(totals.total)}</td>
                <td className="px-2 py-2 border-l border-[#CDE7E7]"></td>
              </tr>
          </tfoot>
        </table>
      )}
      </div>
    </div>
  );
}

// ── Tab: Additional Fee Receipts (bulk print) ────────────────────────────────
// Lets the office filter paid Additional Fee records (year/course/adm type
// &amp; cat/date) and bulk-print them 4 students per A4 sheet (Student Copy |
// Office Copy per row) via generateAdditionalFeeReceiptsBulk. Read-only — no
// writes here, and no changes to the existing single-receipt flow in
// feeReceipts.ts / FeeRegister.tsx.

// PDF/Excel register of the filtered rows, laid out like the Blue Register:
// Sl, Date, Year, Course, Name, Adm Type, one column per distinct additional
// head (Youth Red Cross, …) and Total.

interface AddlRegCol { key: string; label: string }

interface AddlRegColDef {
  header: string;
  halign: 'left' | 'center' | 'right';
  get: (r: AdditionalReceiptSource, i: number) => string | number;
}

// Optional overrides so the print-only WP Receipts view can reuse these
// exports: its own title / file name, and Sl numbers matching its slips.
interface AddlRegExportOpts {
  title?: string;                             // PDF heading + sheet name
  fileBase?: string;                          // file name before _<AY>
  slOf?: (i: number) => string | number;      // default i + 1
}

function addlHeadAmounts(r: AdditionalReceiptSource): Record<string, number> {
  const out: Record<string, number> = {};
  for (const h of r.additionalPaid) {
    const key = h.label.trim().toUpperCase();
    if (!key || h.amount <= 0) continue;
    out[key] = (out[key] ?? 0) + h.amount;
  }
  return out;
}

function addlTotal(r: AdditionalReceiptSource): number {
  return r.additionalPaid.reduce((s, h) => s + (h.amount > 0 ? h.amount : 0), 0);
}

function addlRegDate(date: string): string {
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const [ry, rm, rd] = date.slice(0, 10).split('-');
  return `${rd} ${MONTHS[parseInt(rm) - 1]} ${ry}`;
}

async function exportAdditionalFeeRegisterExcel<T extends AdditionalReceiptSource>(
  rows: T[], cols: AddlRegCol[], nameOf: (r: T) => string, academicYear: string, filterLabel = '',
  opts: AddlRegExportOpts = {},
): Promise<void> {
  await needXlsx();
  const slOf = opts.slOf ?? ((i: number) => i + 1);
  const header = ['Sl', 'Date', 'Year', 'Course', 'Name', 'Adm Type', ...cols.map((c) => c.label), 'Total'];
  const dataRows = rows.map((r, i) => {
    const amts = addlHeadAmounts(r);
    return [
      slOf(i), addlRegDate(r.date), r.year, r.course, nameOf(r), r.admType,
      ...cols.map((c) => amts[c.key] || null),
      addlTotal(r),
    ];
  });
  const colTotals = cols.map((c) => rows.reduce((s, r) => s + (addlHeadAmounts(r)[c.key] || 0), 0));
  const grandTotal = rows.reduce((s, r) => s + addlTotal(r), 0);
  const totRow = ['TOTAL', '', '', '', '', '', ...colTotals.map((v) => v || null), grandTotal];
  // Active filters go in their own row above the table (plus a spacer row).
  const preamble = filterLabel ? [[`Filters: ${filterLabel}`], []] : [];
  const ws = XLSX.utils.aoa_to_sheet([...preamble, header, ...dataRows, totRow]);
  // Column widths sized so the sheet fits an A4 portrait page when printed
  // (Excel's default orientation) — Name gets the room, the rest stay narrow.
  ws['!cols'] = [
    { wch: 5 }, { wch: 12 }, { wch: 10 }, { wch: 7 }, { wch: 34 }, { wch: 10 },
    ...cols.map((c) => ({ wch: Math.max(9, c.label.length + 1) })),
    { wch: 9 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, (opts.title ?? 'Additional Fee Register').slice(0, 31));
  XLSX.writeFile(wb, `${opts.fileBase ?? 'Additional_Fee_Register'}_${academicYear}.xlsx`);
}

async function exportAdditionalFeeRegisterPdf<T extends AdditionalReceiptSource>(
  rows: T[], cols: AddlRegCol[], nameOf: (r: T) => string, academicYear: string, dateLabel: string,
  filterLabel = '', opts: AddlRegExportOpts = {},
): Promise<void> {
  await needPdf();
  const slOf = opts.slOf ?? ((i: number) => i + 1);
  const FONT_SIZE   = 8;
  const PAD_H       = 4;
  const margin      = 10;
  const PORTRAIT_W  = 210 - margin * 2;
  const MIN_NAME_W  = 40;

  const fmtN = (v: number) => v > 0 ? v.toLocaleString('en-IN') : '—';
  const amtsByRow = rows.map(addlHeadAmounts);

  const COLUMNS: AddlRegColDef[] = [
    { header: 'Sl',       halign: 'center', get: (_r, i) => slOf(i) },
    { header: 'Date',     halign: 'left',   get: (r) => addlRegDate(r.date) },
    { header: 'Year',     halign: 'center', get: (r) => r.year },
    { header: 'Course',   halign: 'center', get: (r) => r.course },
    { header: 'Name',     halign: 'left',   get: (r) => nameOf(r as T) },
    { header: 'Adm Type', halign: 'center', get: (r) => r.admType },
    ...cols.map((c): AddlRegColDef => ({ header: c.label, halign: 'right', get: (_r, i) => fmtN(amtsByRow[i][c.key] || 0) })),
    { header: 'Total',    halign: 'right',  get: (r) => addlTotal(r).toLocaleString('en-IN') },
  ];

  const colTotals  = cols.map((c) => amtsByRow.reduce((s, a) => s + (a[c.key] || 0), 0));
  const grandTotal = rows.reduce((s, r) => s + addlTotal(r), 0);
  const totalRow = [
    'TOTAL', '', '', '', `${rows.length} record${rows.length !== 1 ? 's' : ''}`, '',
    ...colTotals.map(fmtN),
    grandTotal.toLocaleString('en-IN'),
  ];

  const NAME_IDX   = COLUMNS.findIndex((c) => c.header === 'Name');
  const measureDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  measureDoc.setFontSize(FONT_SIZE);

  let fixedTotal = 0;
  const colWidths: number[] = COLUMNS.map((col, idx) => {
    if (idx === NAME_IDX) return 0;
    measureDoc.setFont('helvetica', 'bold');
    let w = Math.max(measureDoc.getTextWidth(col.header), measureDoc.getTextWidth(String(totalRow[idx])));
    measureDoc.setFont('helvetica', 'normal');
    for (let i = 0; i < rows.length; i++) {
      const cw = measureDoc.getTextWidth(String(col.get(rows[i], i)));
      if (cw > w) w = cw;
    }
    const colW = w + PAD_H + 1.5;
    fixedTotal += colW;
    return colW;
  });

  // Same safeguard as the Blue Register: if many additional heads push the
  // fixed columns past the page, scale widths, font and padding together.
  const availableForFixed = PORTRAIT_W - MIN_NAME_W;
  let scale = 1;
  if (fixedTotal > availableForFixed) {
    scale = availableForFixed / fixedTotal;
    for (let idx = 0; idx < colWidths.length; idx++) {
      if (idx !== NAME_IDX) colWidths[idx] *= scale;
    }
    fixedTotal = availableForFixed;
  }
  colWidths[NAME_IDX] = PORTRAIT_W - fixedTotal;
  const tableWidth = colWidths.reduce((s, w) => s + w, 0);

  const renderFontSize = scale < 1 ? Math.max(5.5, FONT_SIZE * scale) : FONT_SIZE;
  const padScale       = renderFontSize / FONT_SIZE;
  const renderPad      = { top: 2 * padScale, right: 2 * padScale, bottom: 2 * padScale, left: 2 * padScale };

  const doc   = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(`SMP Admissions — ${opts.title ?? 'Additional Fee Register'}`, margin, 13);

  const chips = [`AY ${academicYear}`, dateLabel, `${rows.length} record${rows.length !== 1 ? 's' : ''}`];
  const dateStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(100, 116, 139);
  doc.text(chips.join('  ·  '), margin, 19.5);
  doc.text(`Generated ${dateStr}`, pageW - margin, 19.5, { align: 'right' });
  doc.setTextColor(0);

  // Active filters get their own (wrapped) line under the chips — they can be long.
  let ruleY = 22;
  if (filterLabel) {
    doc.setFontSize(7);
    doc.setTextColor(110, 110, 110);
    const lines = doc.splitTextToSize(`Filters: ${filterLabel}`, pageW - margin * 2) as string[];
    doc.text(lines, margin, 24);
    doc.setTextColor(0);
    ruleY = 24 + lines.length * 3 - 0.5;
  }

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.2);
  doc.line(margin, ruleY, pageW - margin, ruleY);

  const bodyRows = rows.map((r, i) => COLUMNS.map((c) => c.get(r, i)));
  const headers  = [COLUMNS.map((c) => ({ content: c.header, styles: { halign: c.halign } }))];

  const columnStyles: Record<number, { cellWidth: number; halign: 'left' | 'center' | 'right' }> = {};
  COLUMNS.forEach((col, idx) => {
    columnStyles[idx] = { cellWidth: colWidths[idx], halign: col.halign };
  });

  autoTable(doc, {
    startY: ruleY + 3,
    margin: { left: margin, right: margin, top: margin, bottom: 12 },
    head: headers,
    body: [...bodyRows, totalRow],
    tableWidth,
    styles: {
      fontSize: renderFontSize,
      cellPadding: renderPad,
      valign: 'middle',
      overflow: 'ellipsize',
      // No fills on header / TOTAL — plain outlined cells, so borders are a
      // darker grey than the Blue Register's to stay visible on their own.
      lineColor: [120, 120, 120],
      lineWidth: 0.2,
      textColor: [20, 20, 20] as [number, number, number],
    },
    headStyles: {
      fillColor: false,
      textColor: [20, 20, 20],
      fontStyle: 'bold',
      fontSize: renderFontSize,
      lineColor: [120, 120, 120],
      lineWidth: 0.2,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles,
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === bodyRows.length) {
        data.cell.styles.fillColor = false;
        data.cell.styles.fontStyle = 'bold';
      }
    },
    didDrawPage: (data) => {
      const total = (doc as unknown as { internal: { getNumberOfPages(): number } })
        .internal.getNumberOfPages();
      doc.setFontSize(7.5);
      doc.setTextColor(148, 163, 184);
      doc.text(`Page ${data.pageNumber} of ${total}`, pageW - margin, pageH - 4, { align: 'right' });
      doc.setTextColor(0);
    },
  });

  doc.save(`${opts.fileBase ?? 'Additional_Fee_Register'}_${academicYear}.pdf`);
}

// Multi-select Course / Year / Adm Type / Adm Cat for both views of this tab —
// same teal checkbox dropdowns as the shared CommonFilters bar (empty = All).
function AddlMultiFilters({
  course, setCourse, year, setYear, admType, setAdmType, admCat, setAdmCat,
}: {
  course: Course[];   setCourse: (v: Course[]) => void;
  year: Year[];       setYear: (v: Year[]) => void;
  admType: AdmType[]; setAdmType: (v: AdmType[]) => void;
  admCat: AdmCat[];   setAdmCat: (v: AdmCat[]) => void;
}) {
  return (
    <>
      <MultiSelectFilterDropdown<Course> tone="teal" value={course} onChange={setCourse} placeholder="All Courses"
        options={COURSES.map((c) => ({ value: c, label: c }))} />
      <MultiSelectFilterDropdown<Year> tone="teal" value={year} onChange={setYear} placeholder="All Years"
        options={YEARS.map((y) => ({ value: y, label: y }))} />
      <MultiSelectFilterDropdown<AdmType> tone="teal" value={admType} onChange={setAdmType} placeholder="All Adm Types"
        options={ADM_TYPES.map((t) => ({ value: t, label: t }))} />
      <MultiSelectFilterDropdown<AdmCat> tone="teal" value={admCat} onChange={setAdmCat} placeholder="All Adm Cats"
        options={ADM_CATS.map((c) => ({ value: c, label: c }))} />
    </>
  );
}

// "Filters:" line for the Additional Fee Register exports ('' when none) —
// same wording/separators as filterSummary() for the shared filter bar.
function addlFilterSummary(f: {
  aided: 'AIDED' | 'UNAIDED' | ''; course: Course[]; year: Year[]; admType: AdmType[]; admCat: AdmCat[]; search?: string;
}): string {
  const parts: string[] = [];
  if (f.aided)          parts.push(f.aided === 'AIDED' ? 'Aided' : 'Unaided');
  if (f.course.length)  parts.push(`Course: ${f.course.join(', ')}`);
  if (f.year.length)    parts.push(`Year: ${f.year.join(', ')}`);
  if (f.admType.length) parts.push(`Adm Type: ${f.admType.join(', ')}`);
  if (f.admCat.length)  parts.push(`Adm Cat: ${f.admCat.join(', ')}`);
  if (f.search?.trim()) parts.push(`Search: "${f.search.trim()}"`);
  return parts.join('  |  ');
}

function AdditionalFeeReceiptsTab({
  feeRecords, yearFeeRecords, allStudents, feeStructures, overrideByStudent, showAllYears, academicYear,
}: {
  feeRecords: FeeRecord[];
  yearFeeRecords: FeeRecord[];
  allStudents: Student[];
  feeStructures: FeeStructure[];
  overrideByStudent: Map<string, StudentFeeOverride>;
  showAllYears: boolean;
  academicYear: string;
}) {
  const [mode, setMode] = useState<'receipts' | 'collect' | 'wp'>('receipts');
  const segBtn = (active: boolean) =>
    `px-3.5 py-1.5 text-xs font-semibold transition-colors ${
      active ? 'bg-[#0F8B8D] text-white' : 'bg-white text-gray-600 hover:bg-gray-50'
    }`;
  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      <div className="flex shrink-0">
        <div className="inline-flex rounded-full border border-[#0F8B8D]/30 overflow-hidden shadow-sm">
          <button type="button" onClick={() => setMode('receipts')} className={segBtn(mode === 'receipts')}>Receipts</button>
          <button type="button" onClick={() => setMode('collect')}  className={segBtn(mode === 'collect')}>Collect Dues (Bulk)</button>
          <button type="button" onClick={() => setMode('wp')}       className={segBtn(mode === 'wp')}>WP Receipts</button>
        </div>
      </div>
      {mode === 'receipts' ? (
        <AdditionalFeeReceiptsList feeRecords={feeRecords} allStudents={allStudents} showAllYears={showAllYears} academicYear={academicYear} />
      ) : mode === 'wp' ? (
        <WPAdditionalReceiptsPanel
          allStudents={allStudents}
          feeStructures={feeStructures}
          overrideByStudent={overrideByStudent}
          academicYear={academicYear}
        />
      ) : (
        <BulkAdditionalCollectPanel
          feeRecords={yearFeeRecords}
          allStudents={allStudents}
          feeStructures={feeStructures}
          overrideByStudent={overrideByStudent}
          academicYear={academicYear as AcademicYear}
        />
      )}
    </div>
  );
}

// ── Bulk collection of pending Additional Fee heads ─────────────────────────
// Lists confirmed (non-WP) students who still owe any of the selected
// additional heads (allotted from override > fee structure, minus paid by exact
// label — same math as FeeCollectionModal), and collects the ticked ones in one
// go: one additional-only record + one Additional receipt number per student.
// WP students get their own print-only view (WPAdditionalReceiptsPanel below).

interface PendingAddlRow {
  student: Student;
  pending: Record<string, number>;  // key = trimmed label → pending amount
  labelByKey: Record<string, string>; // key → exact label as allotted (saved on the record)
  total: number;                    // over the selected heads only
}

function BulkAdditionalCollectPanel({
  feeRecords, allStudents, feeStructures, overrideByStudent, academicYear,
}: {
  feeRecords: FeeRecord[];
  allStudents: Student[];
  feeStructures: FeeStructure[];
  overrideByStudent: Map<string, StudentFeeOverride>;
  academicYear: AcademicYear;
}) {
  const { user } = useAuth();
  const [aidedFilter,   setAidedFilter]   = useState<'AIDED' | 'UNAIDED' | ''>('');
  const [courseFilter,  setCourseFilter]  = useState<Course[]>([]);   // empty = All
  const [yearFilter,    setYearFilter]    = useState<Year[]>([]);
  const [admTypeFilter, setAdmTypeFilter] = useState<AdmType[]>([]);
  const [admCatFilter,  setAdmCatFilter]  = useState<AdmCat[]>([]);
  const [searchTerm,      setSearchTerm]      = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const [date,    setDate]    = useState(() => {
    const d = new Date();  // local (IST) date, not UTC
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [payMode, setPayMode] = useState<'CASH' | 'UPI'>('CASH');
  const [remarks, setRemarks] = useState('');
  const [saving,  setSaving]  = useState(false);
  const [error,   setError]   = useState<string | null>(null);
  const [lastBatch, setLastBatch] = useState<FeeRecord[] | null>(null);

  // Every distinct additional head in this year's structures + overrides.
  const allHeads = useMemo(() => {
    const byKey = new Map<string, string>();
    const add = (heads: FeeAdditionalHead[]) => {
      for (const h of heads) {
        const key = h.label.trim().toUpperCase();
        if (key && h.amount > 0 && !byKey.has(key)) byKey.set(key, h.label.trim());
      }
    };
    for (const s of feeStructures) add(s.additionalHeads);
    for (const o of overrideByStudent.values()) add(o.additionalHeads);
    return [...byKey.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([key, label]) => ({ key, label }));
  }, [feeStructures, overrideByStudent]);

  // Heads switched OFF (so newly appearing heads default to on).
  const [offHeads, setOffHeads] = useState<Set<string>>(new Set());
  const selectedHeads = useMemo(() => allHeads.filter((h) => !offHeads.has(h.key)), [allHeads, offHeads]);
  function toggleHead(key: string) {
    setOffHeads((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  const structureByKey = useMemo(
    () => new Map(feeStructures.map((s) => [`${s.course}__${s.year}__${s.admType}__${s.admCat}`, s])),
    [feeStructures],
  );

  // studentId → (exact label → amount paid this AY)
  const paidByStudent = useMemo(() => {
    const map = new Map<string, Map<string, number>>();
    for (const r of feeRecords) {
      if (r.academicYear !== academicYear) continue;
      let m = map.get(r.studentId);
      if (!m) { m = new Map(); map.set(r.studentId, m); }
      for (const h of r.additionalPaid) m.set(h.label, (m.get(h.label) ?? 0) + h.amount);
    }
    return map;
  }, [feeRecords, academicYear]);

  const pendingRows = useMemo((): PendingAddlRow[] => {
    const selectedKeys = new Set(selectedHeads.map((h) => h.key));
    const out: PendingAddlRow[] = [];
    for (const s of allStudents) {
      if (!isConfirmedActive(s) || isWPStudent(s)) continue;
      if (aidedFilter === 'AIDED'   && !AIDED_COURSES_SET.has(s.course)) continue;
      if (aidedFilter === 'UNAIDED' &&  AIDED_COURSES_SET.has(s.course)) continue;
      if (courseFilter.length  && !courseFilter.includes(s.course))   continue;
      if (yearFilter.length    && !yearFilter.includes(s.year))       continue;
      if (admTypeFilter.length && !admTypeFilter.includes(s.admType)) continue;
      if (admCatFilter.length  && !admCatFilter.includes(s.admCat))   continue;

      const allotted = overrideByStudent.get(s.id)?.additionalHeads
        ?? structureByKey.get(`${s.course}__${s.year}__${s.admType}__${s.admCat}`)?.additionalHeads
        ?? [];
      const paid = paidByStudent.get(s.id);
      const pending: Record<string, number> = {};
      const labelByKey: Record<string, string> = {};
      let total = 0;
      for (const h of allotted) {
        const key = h.label.trim().toUpperCase();
        if (!selectedKeys.has(key)) continue;
        const due = Math.max(0, h.amount - (paid?.get(h.label) ?? 0));
        if (due <= 0) continue;
        pending[key] = (pending[key] ?? 0) + due;
        labelByKey[key] = h.label;
        total += due;
      }
      if (total > 0) out.push({ student: s, pending, labelByKey, total });
    }
    const courseIdx = (c: Course) => COURSES.indexOf(c);
    const yearIdx   = (y: Year)   => YEARS.indexOf(y);
    return out.sort((a, b) =>
      courseIdx(a.student.course) - courseIdx(b.student.course) ||
      yearIdx(a.student.year) - yearIdx(b.student.year) ||
      a.student.studentNameSSLC.localeCompare(b.student.studentNameSSLC));
  }, [allStudents, selectedHeads, aidedFilter, courseFilter, yearFilter, admTypeFilter, admCatFilter, overrideByStudent, structureByKey, paidByStudent]);

  const rows = useMemo(() => {
    if (!debouncedSearch) return pendingRows;
    const q = debouncedSearch.trim().toUpperCase();
    return pendingRows.filter((r) =>
      r.student.studentNameSSLC.toUpperCase().includes(q) ||
      (r.student.regNumber ?? '').toUpperCase().includes(q));
  }, [pendingRows, debouncedSearch]);

  const rowIds    = useMemo(() => rows.map((r) => r.student.id), [rows]);
  const rowIdsKey = rowIds.join('|');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Drop ids that leave the visible list (filters changed / just collected).
  useEffect(() => {
    const visible = new Set(rowIds);
    setSelected((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visible.has(id)) next.add(id); else changed = true;
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowIdsKey]);

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleAll() {
    setSelected((prev) => (prev.size === rows.length ? new Set() : new Set(rowIds)));
  }
  const allChecked  = rows.length > 0 && rows.every((r) => selected.has(r.student.id));
  const someChecked = rows.some((r) => selected.has(r.student.id)) && !allChecked;

  const selectedRows = rows.filter((r) => selected.has(r.student.id));
  const selTotal     = selectedRows.reduce((s, r) => s + r.total, 0);
  const headTotals   = selectedHeads.map((h) => selectedRows.reduce((s, r) => s + (r.pending[h.key] ?? 0), 0));

  const hasActiveFilters = !!searchTerm || !!aidedFilter || courseFilter.length > 0 || yearFilter.length > 0 || admTypeFilter.length > 0 || admCatFilter.length > 0;
  function clearFilters() {
    setSearchTerm('');
    setAidedFilter(''); setCourseFilter([]); setYearFilter([]);
    setAdmTypeFilter([]); setAdmCatFilter([]);
  }

  async function handleCollect() {
    if (selectedRows.length === 0 || !date || saving) return;
    const ok = window.confirm(
      `Collect ${fmt(selTotal)} from ${selectedRows.length} student${selectedRows.length !== 1 ? 's' : ''} ` +
      `on ${formatDayLabel(date)} (${payMode})?\n\nHeads: ${selectedHeads.map((h) => h.label).join(', ')}\n\n` +
      `Each student gets one Additional receipt number.`,
    );
    if (!ok) return;

    setSaving(true);
    setError(null);
    setLastBatch(null);
    const entries = selectedRows.map((r) => ({
      student: r.student,
      heads: Object.keys(r.pending).map((key) => ({ label: r.labelByKey[key], amount: r.pending[key] })),
    }));
    let saved: FeeRecord[] = [];
    try {
      saved = await collectAdditionalFeesBulk(academicYear, academicYear, entries, date, payMode, remarks.trim());
      setSelected(new Set());
    } catch (err) {
      saved = err instanceof BulkCollectError ? err.savedRecords : [];
      setError(
        `${err instanceof Error ? err.message : 'Bulk collection failed'}` +
        (saved.length > 0 ? ` — ${saved.length} of ${entries.length} were already saved (see below).` : ' — nothing was saved.'),
      );
    } finally {
      setSaving(false);
    }
    if (saved.length > 0) {
      setLastBatch(saved);
      if (user) {
        for (const r of saved) {
          const amt = r.additionalPaid.reduce((s, h) => s + h.amount, 0);
          void createStudentNotification({
            studentId: r.studentId,
            regNumber: r.regNumber,
            type: 'fee-paid',
            title: 'Fee Payment Received',
            message: `A payment of ₹${amt.toLocaleString()} (${r.additionalPaid.map((h) => h.label).join(', ')}) was recorded for ${academicYear} on ${date}.`,
            createdBy: user.uid,
          }).catch(() => {});
        }
      }
    }
  }

  function printBatch() {
    if (!lastBatch) return;
    generateAdditionalFeeReceiptsBulk(lastBatch.map((r) => ({ record: r, serial: r.additionalReceiptNumber })));
  }

  const batchTotal = lastBatch?.reduce((s, r) => s + r.additionalPaid.reduce((t, h) => t + h.amount, 0), 0) ?? 0;
  const colCount   = 7 + selectedHeads.length + 1;

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      <FilterPanel
        search={<>
          <SearchBox value={searchTerm} onChange={setSearchTerm} placeholder="Search name / reg…" />
          <select value={aidedFilter} onChange={(e) => setAidedFilter(e.target.value as 'AIDED' | 'UNAIDED' | '')} className={fs}>
            <option value="">Aided &amp; Unaided</option>
            <option value="AIDED">Aided (CE, ME, EC, CS)</option>
            <option value="UNAIDED">Unaided (EE)</option>
          </select>
        </>}
        right={<span className="text-xs text-gray-500 whitespace-nowrap">{rows.length} student{rows.length !== 1 ? 's' : ''} with dues</span>}
        hasActiveFilters={hasActiveFilters}
        onClear={clearFilters}
      >
        <AddlMultiFilters
          course={courseFilter} setCourse={setCourseFilter}
          year={yearFilter} setYear={setYearFilter}
          admType={admTypeFilter} setAdmType={setAdmTypeFilter}
          admCat={admCatFilter} setAdmCat={setAdmCatFilter}
        />
      </FilterPanel>

      {/* Heads to collect + batch settings */}
      <div className="shrink-0 bg-white rounded-xl border border-[#CDE7E7] px-3 py-2 flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wide mr-1">Heads</span>
        {allHeads.length === 0 ? (
          <span className="text-xs text-gray-400">No additional heads in this year's fee structures.</span>
        ) : allHeads.map((h) => {
          const on = !offHeads.has(h.key);
          return (
            <button
              key={h.key}
              type="button"
              onClick={() => toggleHead(h.key)}
              className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                on ? 'border-[#0F8B8D]/40 bg-[#DDF0F0] text-[#0B6567]' : 'border-[#CDE7E7] bg-white text-gray-400 line-through hover:border-[#0F8B8D]/40'
              }`}
            >{h.label}</button>
          );
        })}
        <div className="flex-1" />
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={fs} title="Collection date" />
        <div className="inline-flex rounded-full border border-[#0F8B8D]/25 overflow-hidden">
          {(['CASH', 'UPI'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setPayMode(m)}
              className={`px-3 py-1.5 text-xs font-semibold transition-colors ${payMode === m ? 'bg-[#0F8B8D] text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
            >{m}</button>
          ))}
        </div>
        <input
          type="text"
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
          placeholder="Remarks (optional)"
          className="w-44 rounded-full border border-[#0F8B8D]/25 px-3 py-1.5 text-xs bg-white text-gray-700 focus:outline-none focus:ring-2 focus:ring-[#0F8B8D]/30"
        />
        <span className="text-xs text-gray-600 whitespace-nowrap font-medium">
          {selectedRows.length} selected · {fmt(selTotal)}
        </span>
        <button
          type="button"
          onClick={handleCollect}
          disabled={selectedRows.length === 0 || !date || saving}
          className={`rounded-full px-4 py-1.5 text-xs font-semibold whitespace-nowrap shadow-sm transition-colors ${
            selectedRows.length === 0 || !date || saving
              ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
              : 'bg-emerald-600 text-white hover:bg-emerald-700'
          }`}
        >{saving ? 'Collecting…' : 'Collect'}</button>
      </div>

      {error && (
        <div className="shrink-0 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>
      )}
      {lastBatch && lastBatch.length > 0 && (
        <div className="shrink-0 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 flex flex-wrap items-center gap-3 text-xs text-emerald-800">
          <span>
            Collected <strong>{fmt(batchTotal)}</strong> from <strong>{lastBatch.length}</strong> student{lastBatch.length !== 1 ? 's' : ''} — receipts{' '}
            <strong>{lastBatch[0].additionalReceiptNumber}</strong>
            {lastBatch.length > 1 && <> – <strong>{lastBatch[lastBatch.length - 1].additionalReceiptNumber}</strong></>}
          </span>
          <div className="flex-1" />
          <button
            type="button"
            onClick={printBatch}
            className="rounded-full bg-[#0F8B8D] px-3.5 py-1.5 font-semibold text-white hover:bg-[#0B6567] shadow-sm"
          >Print these {lastBatch.length} receipt{lastBatch.length !== 1 ? 's' : ''} (4 per A4)</button>
          <button type="button" onClick={() => setLastBatch(null)} className="text-emerald-700 hover:underline">Dismiss</button>
        </div>
      )}

      <div className="flex-1 min-h-0 bg-white rounded-xl border border-[#CDE7E7] flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 overflow-auto scroll-fee scroll-fee-h1">
          <table className="w-full text-[11px] border-collapse">
            <thead className={`sticky top-0 z-10 ${ACCENT}`}>
              <tr>
                <th className="px-2 py-1.5 text-center w-8">
                  <input
                    type="checkbox"
                    checked={allChecked}
                    ref={(el) => { if (el) el.indeterminate = someChecked; }}
                    onChange={toggleAll}
                    className="cursor-pointer"
                  />
                </th>
                <th className="px-2 py-1.5 text-center font-semibold w-10">Sl</th>
                <th className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">Reg No</th>
                <th className="px-2 py-1.5 text-left font-semibold">Name</th>
                <th className="px-2 py-1.5 text-center font-semibold">Course</th>
                <th className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">Year</th>
                <th className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">Adm Type/Cat</th>
                {selectedHeads.map((h) => (
                  <th key={h.key} className="px-2 py-1.5 text-right font-semibold whitespace-nowrap border-l border-[#CDE7E7]">{h.label}</th>
                ))}
                <th className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7]">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="px-4 py-8 text-center text-gray-400 text-xs">
                    {selectedHeads.length === 0 ? 'Select at least one head to see pending dues.' : 'No students with pending dues for the selected heads and filters.'}
                  </td>
                </tr>
              ) : rows.map((r, i) => {
                const isSel = selected.has(r.student.id);
                return (
                  <tr
                    key={r.student.id}
                    onClick={() => toggleOne(r.student.id)}
                    className={`cursor-pointer ${isSel ? 'bg-[#DDF0F0]/40' : i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}`}
                  >
                    <td className="px-2 py-1 text-center" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={isSel} onChange={() => toggleOne(r.student.id)} className="cursor-pointer" />
                    </td>
                    <td className="px-2 py-1.5 text-center text-gray-400">{i + 1}</td>
                    <td className="px-2 py-1.5 text-gray-600 whitespace-nowrap">{r.student.regNumber || '—'}</td>
                    <td className="px-2 py-1.5 font-medium">{r.student.studentNameSSLC}</td>
                    <td className="px-2 py-1.5 text-center font-semibold">{r.student.course}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{r.student.year}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{r.student.admType} / {r.student.admCat}</td>
                    {selectedHeads.map((h) => {
                      const v = r.pending[h.key] ?? 0;
                      return (
                        <td key={h.key} className={`px-2 py-1.5 text-right tabular-nums border-l border-[#E3F1F1] ${v > 0 ? 'text-blue-700' : 'text-gray-300'}`}>
                          {v > 0 ? fmt(v) : '—'}
                        </td>
                      );
                    })}
                    <td className="px-2 py-1.5 text-right tabular-nums font-semibold border-l border-[#E3F1F1]">{fmt(r.total)}</td>
                  </tr>
                );
              })}
            </tbody>
            {rows.length > 0 && (
              <tfoot className={TFOOT}>
                <tr>
                  <td className="px-2 py-2" colSpan={7}>Selected — {selectedRows.length} of {rows.length}</td>
                  {selectedHeads.map((h, idx) => (
                    <td key={h.key} className="px-2 py-2 text-right tabular-nums border-l border-[#CDE7E7]">{headTotals[idx] > 0 ? fmt(headTotals[idx]) : '—'}</td>
                  ))}
                  <td className="px-2 py-2 text-right tabular-nums border-l border-[#CDE7E7]">{fmt(selTotal)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}

// ── WP Additional Fee Receipts (print only) ─────────────────────────────────
// WP (EXTERNAL) students have no feeRecords — their fee is tracked as manual
// counts in WP Fee Distribution — but the office still hands them Red Cross /
// Insurance slips. This view lists confirmed WP students with the additional
// heads a REGULAR student of the same Course + Year is allotted (a per-student
// override wins if one exists) and prints them 4 per A4 via
// generateAdditionalFeeReceiptsBulk. Deliberately read-only: nothing is saved,
// no receipt counter is consumed, and nothing reaches the Fee Register, Blue
// Register, Statistics or Cash Book. "No." is the row's position in this list.

interface WPAddlRow {
  student: Student;
  heads: FeeAdditionalHead[];        // allotted heads with amount > 0 (exact labels)
  noStructure: boolean;              // no REGULAR structure / override found
}

function WPAdditionalReceiptsPanel({
  allStudents, feeStructures, overrideByStudent, academicYear,
}: {
  allStudents: Student[];
  feeStructures: FeeStructure[];
  overrideByStudent: Map<string, StudentFeeOverride>;
  academicYear: string;
}) {
  const [courseFilter, setCourseFilter] = useState<Course[]>([]);   // empty = All
  const [yearFilter,   setYearFilter]   = useState<Year[]>([]);
  const [searchTerm,      setSearchTerm]      = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const [date, setDate] = useState(() => {
    const d = new Date();  // local (IST) date, not UTC
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });

  const structureByKey = useMemo(
    () => new Map(feeStructures.map((s) => [`${s.course}__${s.year}__${s.admType}__${s.admCat}`, s])),
    [feeStructures],
  );

  // Every confirmed WP student with the heads a REGULAR student of the same
  // Course + Year (same Adm Cat, else GM) is allotted.
  const wpRows = useMemo((): WPAddlRow[] => {
    const out: WPAddlRow[] = [];
    for (const s of allStudents) {
      if (!isConfirmedActive(s) || !isWPStudent(s)) continue;
      const allotted = overrideByStudent.get(s.id)?.additionalHeads
        ?? structureByKey.get(`${s.course}__${s.year}__REGULAR__${s.admCat}`)?.additionalHeads
        ?? structureByKey.get(`${s.course}__${s.year}__REGULAR__GM`)?.additionalHeads;
      const heads = (allotted ?? []).filter((h) => h.label.trim() && h.amount > 0);
      out.push({ student: s, heads, noStructure: heads.length === 0 });
    }
    const courseIdx = (c: Course) => COURSES.indexOf(c);
    const yearIdx   = (y: Year)   => YEARS.indexOf(y);
    return out.sort((a, b) =>
      courseIdx(a.student.course) - courseIdx(b.student.course) ||
      yearIdx(a.student.year) - yearIdx(b.student.year) ||
      a.student.studentNameSSLC.localeCompare(b.student.studentNameSSLC));
  }, [allStudents, overrideByStudent, structureByKey]);

  // Distinct heads across the WP rows — toggled as chips (all on by default).
  const allHeads = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const r of wpRows) {
      for (const h of r.heads) {
        const key = h.label.trim().toUpperCase();
        if (!byKey.has(key)) byKey.set(key, h.label.trim());
      }
    }
    return [...byKey.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([key, label]) => ({ key, label }));
  }, [wpRows]);

  const [offHeads, setOffHeads] = useState<Set<string>>(new Set());
  const selectedHeads = useMemo(() => allHeads.filter((h) => !offHeads.has(h.key)), [allHeads, offHeads]);
  function toggleHead(key: string) {
    setOffHeads((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  const rows = useMemo(() => {
    let list = wpRows;
    if (courseFilter.length) list = list.filter((r) => courseFilter.includes(r.student.course));
    if (yearFilter.length)   list = list.filter((r) => yearFilter.includes(r.student.year));
    if (debouncedSearch.trim()) {
      const q = debouncedSearch.trim().toUpperCase();
      list = list.filter((r) =>
        r.student.studentNameSSLC.toUpperCase().includes(q) ||
        (r.student.regNumber ?? '').toUpperCase().includes(q));
    }
    return list;
  }, [wpRows, courseFilter, yearFilter, debouncedSearch]);

  // Per-row amounts for the selected heads only.
  const selectedKeys = useMemo(() => new Set(selectedHeads.map((h) => h.key)), [selectedHeads]);
  const printHeadsOf = useCallback(
    (r: WPAddlRow) => r.heads.filter((h) => selectedKeys.has(h.label.trim().toUpperCase())),
    [selectedKeys],
  );
  const amountsOf = (r: WPAddlRow): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const h of printHeadsOf(r)) {
      const key = h.label.trim().toUpperCase();
      out[key] = (out[key] ?? 0) + h.amount;
    }
    return out;
  };
  const totalOf = (r: WPAddlRow) => printHeadsOf(r).reduce((s, h) => s + h.amount, 0);
  const isPrintable = (r: WPAddlRow) => totalOf(r) > 0;

  // Local serial = the row's position in the current list (same as Receipts view).
  const serialById = useMemo(
    () => new Map(rows.map((r, i) => [r.student.id, String(i + 1).padStart(4, '0')])),
    [rows],
  );

  const rowIds    = useMemo(() => rows.map((r) => r.student.id), [rows]);
  const rowIdsKey = rowIds.join('|');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  useEffect(() => {
    const visible = new Set(rowIds);
    setSelected((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visible.has(id)) next.add(id); else changed = true;
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowIdsKey]);

  const printableRows = rows.filter(isPrintable);
  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleAll() {
    setSelected((prev) => {
      const allOn = printableRows.length > 0 && printableRows.every((r) => prev.has(r.student.id));
      return allOn ? new Set() : new Set(printableRows.map((r) => r.student.id));
    });
  }
  const selectedRows = printableRows.filter((r) => selected.has(r.student.id));
  const allChecked   = printableRows.length > 0 && printableRows.every((r) => selected.has(r.student.id));
  const someChecked  = selectedRows.length > 0 && !allChecked;
  const selTotal     = selectedRows.reduce((s, r) => s + totalOf(r), 0);
  const headTotals   = selectedHeads.map((h) => selectedRows.reduce((s, r) => s + (amountsOf(r)[h.key] ?? 0), 0));

  const hasActiveFilters = !!searchTerm || courseFilter.length > 0 || yearFilter.length > 0;
  function clearFilters() {
    setSearchTerm(''); setCourseFilter([]); setYearFilter([]);
  }

  function handlePrint() {
    if (selectedRows.length === 0 || !date) return;
    generateAdditionalFeeReceiptsBulk(selectedRows.map((r) => ({
      record: {
        date,
        additionalPaid: printHeadsOf(r).map((h) => ({ label: h.label, amount: h.amount })),
        studentName: r.student.studentNameSSLC,
        year: r.student.year,
        course: r.student.course,
        admType: r.student.admType,
        admCat: r.student.admCat,
      },
      serial: serialById.get(r.student.id) ?? '—',
    })));
  }

  // Register export — every printable row in the current list (filters +
  // selected heads), same as the Receipts view exporting all filtered rows.
  // Sl = the row's list serial, so the register lines up with printed slips.
  function exportRows() {
    return printableRows.map((r) => ({
      date,
      additionalPaid: printHeadsOf(r).map((h) => ({ label: h.label, amount: h.amount })),
      studentName: r.student.studentNameSSLC,
      year: r.student.year,
      course: r.student.course,
      admType: r.student.admType,
      admCat: r.student.admCat,
      serial: serialById.get(r.student.id) ?? '—',
    }));
  }
  type WPExportRow = ReturnType<typeof exportRows>[number];
  const exportCols: AddlRegCol[] = selectedHeads;
  const exportFilterLabel = [
    addlFilterSummary({ aided: '', course: courseFilter, year: yearFilter, admType: [], admCat: [], search: debouncedSearch }),
    offHeads.size > 0 && selectedHeads.length > 0 ? `Heads: ${selectedHeads.map((h) => h.label).join(', ')}` : '',
  ].filter(Boolean).join('  |  ');
  function handleExport(kind: 'pdf' | 'excel') {
    const list = exportRows();
    if (list.length === 0 || !date) return;
    const opts = {
      title: 'WP Additional Fee Register',
      fileBase: 'WP_Additional_Fee_Register',
      slOf: (i: number) => list[i].serial,
    };
    const nameOf = (r: WPExportRow) => r.studentName;
    if (kind === 'pdf') {
      void exportAdditionalFeeRegisterPdf(list, exportCols, nameOf, academicYear, `Receipt date ${formatDate(date)}`, exportFilterLabel, opts);
    } else {
      void exportAdditionalFeeRegisterExcel(list, exportCols, nameOf, academicYear, exportFilterLabel, opts);
    }
  }

  const colCount = 7 + selectedHeads.length + 1;

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      <FilterPanel
        search={<SearchBox value={searchTerm} onChange={setSearchTerm} placeholder="Search name / reg…" />}
        right={<>
          <span className="text-xs text-gray-500 whitespace-nowrap">{selectedRows.length} / {rows.length} WP student{rows.length !== 1 ? 's' : ''} selected</span>
          <ExportBar onPdf={() => handleExport('pdf')} onExcel={() => handleExport('excel')} />
        </>}
        hasActiveFilters={hasActiveFilters}
        onClear={clearFilters}
      >
        <MultiSelectFilterDropdown<Course> tone="teal" value={courseFilter} onChange={setCourseFilter} placeholder="All Courses"
          options={COURSES.map((c) => ({ value: c, label: c }))} />
        <MultiSelectFilterDropdown<Year> tone="teal" value={yearFilter} onChange={setYearFilter} placeholder="All Years"
          options={YEARS.map((y) => ({ value: y, label: y }))} />
      </FilterPanel>

      {/* Heads to print + receipt date */}
      <div className="shrink-0 bg-white rounded-xl border border-[#CDE7E7] px-3 py-2 flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wide mr-1">Heads</span>
        {allHeads.length === 0 ? (
          <span className="text-xs text-gray-400">No additional heads in the Regular fee structures for these WP students.</span>
        ) : allHeads.map((h) => {
          const on = !offHeads.has(h.key);
          return (
            <button
              key={h.key}
              type="button"
              onClick={() => toggleHead(h.key)}
              className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                on ? 'border-[#0F8B8D]/40 bg-[#DDF0F0] text-[#0B6567]' : 'border-[#CDE7E7] bg-white text-gray-400 line-through hover:border-[#0F8B8D]/40'
              }`}
            >{h.label}</button>
          );
        })}
        <span className="text-[11px] text-gray-400">Print only — not saved, not in any register</span>
        <div className="flex-1" />
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={fs} title="Receipt date" />
        <span className="text-xs text-gray-600 whitespace-nowrap font-medium">
          {selectedRows.length} selected · {fmt(selTotal)}
        </span>
        <button
          type="button"
          onClick={handlePrint}
          disabled={selectedRows.length === 0 || !date}
          className={`rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shadow-sm transition-colors ${
            selectedRows.length === 0 || !date
              ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
              : 'bg-[#0F8B8D] text-white hover:bg-[#0B6567]'
          }`}
        >Print WP Receipts (4 per A4)</button>
      </div>

      <div className="flex-1 min-h-0 bg-white rounded-xl border border-[#CDE7E7] flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 overflow-auto scroll-fee scroll-fee-h1">
          <table className="w-full text-[11px] border-collapse">
            <thead className={`sticky top-0 z-10 ${ACCENT}`}>
              <tr>
                <th className="px-2 py-1.5 text-center w-8">
                  <input
                    type="checkbox"
                    checked={allChecked}
                    ref={(el) => { if (el) el.indeterminate = someChecked; }}
                    onChange={toggleAll}
                    className="cursor-pointer"
                  />
                </th>
                <th className="px-2 py-1.5 text-center font-semibold w-10">Sl</th>
                <th className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">Reg No</th>
                <th className="px-2 py-1.5 text-left font-semibold">Name</th>
                <th className="px-2 py-1.5 text-center font-semibold">Course</th>
                <th className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">Year</th>
                <th className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">Adm Type/Cat</th>
                {selectedHeads.map((h) => (
                  <th key={h.key} className="px-2 py-1.5 text-right font-semibold whitespace-nowrap border-l border-[#CDE7E7]">{h.label}</th>
                ))}
                <th className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7]">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="px-4 py-8 text-center text-gray-400 text-xs">No confirmed WP students match the current filters.</td>
                </tr>
              ) : rows.map((r, i) => {
                const printable = isPrintable(r);
                const isSel = printable && selected.has(r.student.id);
                const amts = amountsOf(r);
                return (
                  <tr
                    key={r.student.id}
                    onClick={() => printable && toggleOne(r.student.id)}
                    className={`${printable ? 'cursor-pointer' : 'text-gray-400'} ${isSel ? 'bg-[#DDF0F0]/40' : i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}`}
                  >
                    <td className="px-2 py-1 text-center" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={isSel} disabled={!printable} onChange={() => toggleOne(r.student.id)} className="cursor-pointer disabled:cursor-not-allowed" />
                    </td>
                    <td className="px-2 py-1.5 text-center text-gray-400">{serialById.get(r.student.id)}</td>
                    <td className="px-2 py-1.5 text-gray-600 whitespace-nowrap">{r.student.regNumber || '—'}</td>
                    <td className="px-2 py-1.5 font-medium">{r.student.studentNameSSLC}</td>
                    <td className="px-2 py-1.5 text-center font-semibold">{r.student.course}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{r.student.year}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">WP / {r.student.admCat}</td>
                    {r.noStructure ? (
                      <td colSpan={selectedHeads.length + 1} className="px-2 py-1.5 text-center text-[11px] text-amber-600 border-l border-[#E3F1F1]">
                        No Regular fee structure for {r.student.course} {r.student.year}
                      </td>
                    ) : (<>
                      {selectedHeads.map((h) => {
                        const v = amts[h.key] ?? 0;
                        return (
                          <td key={h.key} className={`px-2 py-1.5 text-right tabular-nums border-l border-[#E3F1F1] ${v > 0 ? 'text-blue-700' : 'text-gray-300'}`}>
                            {v > 0 ? fmt(v) : '—'}
                          </td>
                        );
                      })}
                      <td className="px-2 py-1.5 text-right tabular-nums font-semibold border-l border-[#E3F1F1]">{fmt(totalOf(r))}</td>
                    </>)}
                  </tr>
                );
              })}
            </tbody>
            {rows.length > 0 && (
              <tfoot className={TFOOT}>
                <tr>
                  <td className="px-2 py-2" colSpan={7}>Selected — {selectedRows.length} of {rows.length}</td>
                  {selectedHeads.map((h, idx) => (
                    <td key={h.key} className="px-2 py-2 text-right tabular-nums border-l border-[#CDE7E7]">{headTotals[idx] > 0 ? fmt(headTotals[idx]) : '—'}</td>
                  ))}
                  <td className="px-2 py-2 text-right tabular-nums border-l border-[#CDE7E7]">{fmt(selTotal)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}

function AdditionalFeeReceiptsList({
  feeRecords, allStudents, showAllYears, academicYear,
}: {
  feeRecords: FeeRecord[];
  allStudents: Student[];
  showAllYears: boolean;
  academicYear: string;
}) {
  const [aidedFilter,   setAidedFilter]   = useState<'AIDED' | 'UNAIDED' | ''>('');
  const [courseFilter,  setCourseFilter]  = useState<Course[]>([]);   // empty = All
  const [yearFilter,    setYearFilter]    = useState<Year[]>([]);
  const [admTypeFilter, setAdmTypeFilter] = useState<AdmType[]>([]);
  const [admCatFilter,  setAdmCatFilter]  = useState<AdmCat[]>([]);
  const [dateFrom,      setDateFrom]      = useState('');
  const [dateTo,        setDateTo]        = useState('');
  const [searchTerm,      setSearchTerm]      = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const paidAdditionalRecords = useMemo(
    () => feeRecords.filter((r) => r.additionalPaid.some((h) => h.amount > 0)),
    [feeRecords],
  );

  const availableDates = useMemo(
    () => [...new Set(paidAdditionalRecords.map((r) => r.date.slice(0, 10)))].sort(),
    [paidAdditionalRecords],
  );
  const [selectedDate, setSelectedDate] = useState<string>(
    () => availableDates[availableDates.length - 1] ?? '',
  );
  useEffect(() => {
    // '' is the intentional "All dates" state — never auto-filled back to a date.
    // Only repair a stale *specific* date (e.g. filters changed and it dropped out).
    if (selectedDate && availableDates.length > 0 && !availableDates.includes(selectedDate)) {
      setSelectedDate(availableDates[availableDates.length - 1]);
    }
  }, [availableDates, selectedDate]);
  const dateIdx    = selectedDate ? availableDates.indexOf(selectedDate) : -1;
  const prevDate   = dateIdx > 0 ? availableDates[dateIdx - 1] : null;
  const nextDate   = dateIdx !== -1 && dateIdx < availableDates.length - 1 ? availableDates[dateIdx + 1] : null;
  const isRangeActive = !!(dateFrom || dateTo);

  const studentMap = useMemo(
    () => new Map(allStudents.map((s) => [s.id, s])),
    [allStudents],
  );

  const baseRows = useMemo(() => {
    let list = paidAdditionalRecords;
    if (aidedFilter === 'AIDED')   list = list.filter((r) => AIDED_COURSES_SET.has(r.course));
    if (aidedFilter === 'UNAIDED') list = list.filter((r) => !AIDED_COURSES_SET.has(r.course));
    // Same precedence rule as Fee Reg_1: an explicit From/To range wins over the
    // single-day pill; leaving both empty shows every date.
    if (dateFrom || dateTo) {
      if (dateFrom) list = list.filter((r) => r.date.slice(0, 10) >= dateFrom);
      if (dateTo)   list = list.filter((r) => r.date.slice(0, 10) <= dateTo);
    } else if (selectedDate) {
      list = list.filter((r) => r.date.slice(0, 10) === selectedDate);
    }
    if (courseFilter.length)  list = list.filter((r) => courseFilter.includes(r.course));
    if (yearFilter.length)    list = list.filter((r) => yearFilter.includes(r.year));
    if (admTypeFilter.length) list = list.filter((r) => admTypeFilter.includes(r.admType));
    if (admCatFilter.length)  list = list.filter((r) => admCatFilter.includes(r.admCat));

    return [...list].sort((a, b) => {
      const d = a.date.localeCompare(b.date);
      if (d !== 0) return d;
      return a.additionalReceiptNumber.localeCompare(b.additionalReceiptNumber);
    });
  }, [paidAdditionalRecords, aidedFilter, selectedDate, courseFilter, yearFilter, admTypeFilter, admCatFilter, dateFrom, dateTo]);

  const rows = useMemo(() => {
    if (!debouncedSearch) return baseRows;
    const q = debouncedSearch.trim().toUpperCase();
    return baseRows.filter((r) => {
      const name = (studentMap.get(r.studentId)?.studentNameSSLC ?? r.studentName).toUpperCase();
      return (
        name.includes(q) ||
        (r.regNumber ?? '').toUpperCase().includes(q) ||
        (r.additionalReceiptNumber ?? '').includes(q)
      );
    });
  }, [baseRows, debouncedSearch, studentMap]);

  // Export columns — one per distinct additional head, scoped to baseRows so the
  // set doesn't flicker while a search is typed (same as the Blue Register).
  const addCols = useMemo((): AddlRegCol[] => {
    const labelByKey = new Map<string, string>();
    for (const r of baseRows) {
      for (const h of r.additionalPaid) {
        const key = h.label.trim().toUpperCase();
        if (key && h.amount > 0 && !labelByKey.has(key)) labelByKey.set(key, h.label.trim());
      }
    }
    return [...labelByKey.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([key, label]) => ({ key, label }));
  }, [baseRows]);

  const nameOf = (r: FeeRecord) => studentMap.get(r.studentId)?.studentNameSSLC ?? r.studentName;

  const rowIds = useMemo(() => rows.map((r) => r.id), [rows]);
  const rowIdsKey = rowIds.join('|');

  // Local serial shown in the "Addl Rpt No" column and printed on the slip —
  // this row's position (Sl No) in the current report, not the real database
  // additionalReceiptNumber. Kept as a lookup so printing a subset still uses
  // each row's own report position rather than restarting at 0001.
  const localSerialById = useMemo(
    () => new Map(rows.map((r, i) => [r.id, String(i + 1).padStart(4, '0')])),
    [rows],
  );

  // Nothing is selected by default — the office picks which receipts to print.
  // When filters change, ids that fall out of the visible list are dropped
  // from the selection (rather than staying invisibly "selected"), but no new
  // ids are ever auto-added.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  useEffect(() => {
    const visible = new Set(rowIds);
    setSelected((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visible.has(id)) next.add(id); else changed = true;
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowIdsKey]);

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleAll() {
    setSelected((prev) => (prev.size === rows.length ? new Set() : new Set(rowIds)));
  }

  const hasActiveFilters = !!searchTerm || !!aidedFilter || courseFilter.length > 0 || yearFilter.length > 0 || admTypeFilter.length > 0 || admCatFilter.length > 0 || !!dateFrom || !!dateTo;
  function clearFilters() {
    setSearchTerm('');
    setAidedFilter(''); setCourseFilter([]); setYearFilter([]);
    setAdmTypeFilter([]); setAdmCatFilter([]); setDateFrom(''); setDateTo('');
    setSelectedDate(availableDates[availableDates.length - 1] ?? '');
  }

  function handlePrint() {
    const selectedRecords = rows.filter((r) => selected.has(r.id));
    if (selectedRecords.length === 0) return;
    generateAdditionalFeeReceiptsBulk(
      selectedRecords.map((r) => ({ record: r, serial: localSerialById.get(r.id) ?? '—' })),
    );
  }

  const allChecked  = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const someChecked = rows.some((r) => selected.has(r.id)) && !allChecked;

  const exportFilterLabel = addlFilterSummary({
    aided: aidedFilter, course: courseFilter, year: yearFilter,
    admType: admTypeFilter, admCat: admCatFilter, search: debouncedSearch,
  });

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      <FilterPanel
        search={<>
          <SearchBox value={searchTerm} onChange={setSearchTerm} placeholder="Search name / reg / receipt…" />
          <div className={`flex items-center gap-2 ${isRangeActive ? 'opacity-40 pointer-events-none' : ''}`} title={isRangeActive ? 'Clear the date range filter to use the day selector' : undefined}>
            <button
              disabled={!prevDate}
              onClick={() => prevDate && setSelectedDate(prevDate)}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >‹</button>
            <input type="date" value={selectedDate} onChange={(e) => setSelectedDate(e.target.value)} className={fs} />
            <button
              disabled={!nextDate}
              onClick={() => nextDate && setSelectedDate(nextDate)}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >›</button>
            <button
              onClick={() => setSelectedDate(selectedDate ? '' : (availableDates[availableDates.length - 1] ?? ''))}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap transition-colors ${
                selectedDate
                  ? 'border-gray-300 bg-white text-gray-500 hover:bg-gray-50'
                  : 'border-[#0F8B8D]/40 bg-[#DDF0F0] text-[#0B6567]'
              }`}
              title={selectedDate ? 'Show all dates' : 'Jump back to the latest date'}
            >All</button>
          </div>
          <select value={aidedFilter} onChange={(e) => setAidedFilter(e.target.value as 'AIDED' | 'UNAIDED' | '')} className={fs}>
            <option value="">Aided &amp; Unaided</option>
            <option value="AIDED">Aided (CE, ME, EC, CS)</option>
            <option value="UNAIDED">Unaided (EE)</option>
          </select>
        </>}
        right={<>
          {showAllYears && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-400 bg-amber-50 text-[10px] font-semibold text-amber-700">
              Incl. Prior Year Dues
            </span>
          )}
          <span className="text-xs text-gray-500 whitespace-nowrap">{selected.size} / {rows.length} selected</span>
          <ExportBar
            onPdf={() => rows.length > 0 && exportAdditionalFeeRegisterPdf(rows, addCols, nameOf, academicYear, reportDateLabel(selectedDate, dateFrom, dateTo), exportFilterLabel)}
            onExcel={() => rows.length > 0 && exportAdditionalFeeRegisterExcel(rows, addCols, nameOf, academicYear, exportFilterLabel)}
          />
          <button
            onClick={handlePrint}
            disabled={selected.size === 0}
            className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shadow-sm transition-colors ${
              selected.size === 0
                ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                : 'bg-[#0F8B8D] text-white hover:bg-[#0B6567]'
            }`}
          >
            Print Receipts (4 per A4)
          </button>
        </>}
        hasActiveFilters={hasActiveFilters}
        onClear={clearFilters}
      >
        <AddlMultiFilters
          course={courseFilter} setCourse={setCourseFilter}
          year={yearFilter} setYear={setYearFilter}
          admType={admTypeFilter} setAdmType={setAdmTypeFilter}
          admCat={admCatFilter} setAdmCat={setAdmCatFilter}
        />
        <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={fs} title="From date" />
        <input type="date" value={dateTo}   onChange={(e) => setDateTo(e.target.value)}   className={fs} title="To date" />
      </FilterPanel>

      <div className="flex-1 min-h-0 bg-white rounded-xl border border-[#CDE7E7] flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 overflow-auto scroll-fee scroll-fee-h1">
          <table className="w-full table-fixed text-[11px] border-collapse">
            <colgroup>
              <col style={{ width: '4%' }} /><col style={{ width: '4%' }} /><col style={{ width: '9%' }} />
              <col style={{ width: '10%' }} /><col style={{ width: '20%' }} /><col style={{ width: '7%' }} />
              <col style={{ width: '8%' }} /><col style={{ width: '10%' }} /><col style={{ width: '18%' }} /><col style={{ width: '10%' }} />
            </colgroup>
            <thead className={`sticky top-0 z-10 ${ACCENT}`}>
              <tr>
                <th className="px-2 py-1.5 text-center">
                  <input
                    type="checkbox"
                    checked={allChecked}
                    ref={(el) => { if (el) el.indeterminate = someChecked; }}
                    onChange={toggleAll}
                    className="cursor-pointer"
                  />
                </th>
                <th className="px-2 py-1.5 text-center font-semibold">Sl</th>
                <th className="px-2 py-1.5 font-semibold whitespace-nowrap">Date</th>
                <th className="px-2 py-1.5 font-semibold whitespace-nowrap">Addl Rpt No</th>
                <th className="px-2 py-1.5 font-semibold">Name</th>
                <th className="px-2 py-1.5 text-center font-semibold">Course</th>
                <th className="px-2 py-1.5 font-semibold whitespace-nowrap">Year</th>
                <th className="px-2 py-1.5 font-semibold whitespace-nowrap">Adm Type/Cat</th>
                <th className="px-2 py-1.5 font-semibold">Heads</th>
                <th className="px-2 py-1.5 text-right font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-gray-400 text-xs">No paid Additional Fee records match the current filters.</td>
                </tr>
              ) : rows.map((r, i) => {
                const student = studentMap.get(r.studentId);
                const isSelected = selected.has(r.id);
                const items = r.additionalPaid.filter((h) => h.amount > 0);
                const total = items.reduce((s, h) => s + h.amount, 0);
                return (
                  <tr key={r.id} className={isSelected ? 'bg-[#DDF0F0]/40' : i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                    <td className="px-2 py-1 text-center">
                      <input type="checkbox" checked={isSelected} onChange={() => toggleOne(r.id)} className="cursor-pointer" />
                    </td>
                    <td className="px-2 py-1.5 text-center text-gray-400">{i + 1}</td>
                    <td className="px-2 py-1.5 text-gray-500 whitespace-nowrap">{formatDate(r.date)}</td>
                    <td className="px-2 py-1.5 text-gray-600 whitespace-nowrap">{localSerialById.get(r.id) ?? '—'}</td>
                    <td className="px-2 py-1.5 font-medium truncate">{student?.studentNameSSLC ?? r.studentName}</td>
                    <td className="px-2 py-1.5 text-center font-semibold">{r.course}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{r.year}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{r.admType} / {r.admCat}</td>
                    <td className="px-2 py-1.5 truncate text-gray-600">{items.map((h) => h.label).join(', ')}</td>
                    <td className="px-2 py-1.5 text-right font-semibold">{total}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ── Tab: Blue Register ──────────────────────────────────────────────────────
// One row per receipt: individual SMP fee-head breakup (Adm…Fine, single amount
// per head — no cash/pay split), a Total, and an optional set of dynamic columns
// (one per distinct additionalPaid label — Red Cross, Insurance, etc.) toggled
// on/off as a group.

interface BlueRegRow {
  record: FeeRecord;
  smp: Record<SMPFeeHead, number>;
  svk: number;
  additional: Record<string, number>; // key = trimmed upper-case label
  smpTotal: number;
  addTotal: number;
}

interface BlueRegAddCol { key: string; label: string }

// Short column headers for common additional-fee labels (e.g. "Student Insurance" →
// "Ins", "Youth Red Cross" → "RC") so the toggled-on columns stay narrow and don't
// overlap; anything else falls back to its own label as-is.
function blueRegShortLabel(label: string): string {
  const l = label.toLowerCase();
  if (l.includes('insur')) return 'Ins';
  if (l.includes('red cross') || l.includes('redcross')) return 'RC';
  return label;
}

interface BlueRegColDef {
  header: string;
  halign: 'left' | 'center' | 'right';
  maxW?: number;
  get: (r: BlueRegRow, i: number) => string | number;
}

async function exportBlueRegisterExcel(
  rows: BlueRegRow[], addCols: BlueRegAddCol[], showAdditional: boolean, showSvk: boolean, academicYear: string,
  filterLabel = '',
): Promise<void> {
  await needXlsx();
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const header = [
    'Sl','Date','Rpt No','Course','Year','Name',
    ...SMP_FEE_HEADS.map((h) => h.label),
    ...(showSvk ? ['SVK'] : []),
    ...(showAdditional ? addCols.map((c) => blueRegShortLabel(c.label)) : []),
    'Total',
  ];
  const dataRows = rows.map((r, i) => {
    const [ry, rm, rd] = r.record.date.slice(0, 10).split('-');
    const total = r.smpTotal + (showSvk ? r.svk : 0) + (showAdditional ? r.addTotal : 0);
    return [
      i + 1,
      `${rd} ${MONTHS[parseInt(rm) - 1]} ${ry}`,
      r.record.receiptNumber || '',
      r.record.course,
      r.record.year,
      r.record.studentName,
      ...SMP_FEE_HEADS.map((h) => r.smp[h.key] || null),
      ...(showSvk ? [r.svk || null] : []),
      ...(showAdditional ? addCols.map((c) => r.additional[c.key] || null) : []),
      total,
    ];
  });
  const smpTotals = SMP_FEE_HEADS.map((h) => rows.reduce((s, r) => s + r.smp[h.key], 0));
  const svkTotal   = rows.reduce((s, r) => s + r.svk, 0);
  const addTotals  = addCols.map((c) => rows.reduce((s, r) => s + (r.additional[c.key] || 0), 0));
  const grandTotal = rows.reduce((s, r) => s + r.smpTotal + (showSvk ? r.svk : 0) + (showAdditional ? r.addTotal : 0), 0);
  const totRow = [
    'TOTAL','','','','','',
    ...smpTotals.map((v) => v || null),
    ...(showSvk ? [svkTotal || null] : []),
    ...(showAdditional ? addTotals.map((v) => v || null) : []),
    grandTotal,
  ];
  // Active filters go in their own row above the table (plus a spacer row).
  const preamble = filterLabel ? [[`Filters: ${filterLabel}`], []] : [];
  const ws = XLSX.utils.aoa_to_sheet([...preamble, header, ...dataRows, totRow]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Blue Register');
  XLSX.writeFile(wb, `Blue_Register_${academicYear}.xlsx`);
}

async function exportBlueRegisterPdf(
  rows: BlueRegRow[], addCols: BlueRegAddCol[], showAdditional: boolean, showSvk: boolean, academicYear: string, dateLabel: string,
  filterLabel = '',
): Promise<void> {
  await needPdf();
  const MONTHS      = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const FONT_SIZE    = 8;
  const CELL_PAD     = { top: 2, right: 2, bottom: 2, left: 2 };
  const PAD_H        = CELL_PAD.left + CELL_PAD.right;
  const margin       = 10;
  const LANDSCAPE_W  = 297 - margin * 2;
  const MIN_NAME_W   = 30;

  const fmtN = (v: number) => v > 0 ? v.toLocaleString('en-IN') : '—';

  const COLUMNS: BlueRegColDef[] = [
    { header: 'Sl',     halign: 'center', get: (_r, i) => i + 1 },
    { header: 'Date',   halign: 'left',   get: (r) => {
        const [ry, rm, rd] = r.record.date.slice(0, 10).split('-');
        return `${rd} ${MONTHS[parseInt(rm) - 1]} ${ry}`;
      } },
    { header: 'Rpt No', halign: 'left',   get: (r) => r.record.receiptNumber || '—' },
    { header: 'Course', halign: 'center', get: (r) => r.record.course },
    { header: 'Year',   halign: 'center', get: (r) => r.record.year },
    { header: 'Name',   halign: 'left',   get: (r) => r.record.studentName },
    ...SMP_FEE_HEADS.map((h): BlueRegColDef => ({ header: h.label, halign: 'right', get: (r) => fmtN(r.smp[h.key]) })),
    ...(showSvk ? [{ header: 'SVK', halign: 'right', get: (r) => fmtN(r.svk) } as BlueRegColDef] : []),
    ...(showAdditional ? addCols.map((c): BlueRegColDef => ({ header: blueRegShortLabel(c.label), halign: 'right', get: (r) => fmtN(r.additional[c.key] || 0) })) : []),
    { header: 'Total', halign: 'right', get: (r) => (r.smpTotal + (showSvk ? r.svk : 0) + (showAdditional ? r.addTotal : 0)).toLocaleString('en-IN') },
  ];

  const smpTotals = SMP_FEE_HEADS.map((h) => rows.reduce((s, r) => s + r.smp[h.key], 0));
  const svkTotal   = rows.reduce((s, r) => s + r.svk, 0);
  const addTotals  = addCols.map((c) => rows.reduce((s, r) => s + (r.additional[c.key] || 0), 0));
  const grandTotal = rows.reduce((s, r) => s + r.smpTotal + (showSvk ? r.svk : 0) + (showAdditional ? r.addTotal : 0), 0);
  const totalRow = [
    'TOTAL', '', '', '', '', `${rows.length} record${rows.length !== 1 ? 's' : ''}`,
    ...smpTotals.map(fmtN),
    ...(showSvk ? [fmtN(svkTotal)] : []),
    ...(showAdditional ? addTotals.map(fmtN) : []),
    grandTotal.toLocaleString('en-IN'),
  ];

  const NAME_IDX   = COLUMNS.findIndex((c) => c.header === 'Name');
  const measureDoc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  measureDoc.setFontSize(FONT_SIZE);

  let fixedTotal = 0;
  const colWidths: number[] = COLUMNS.map((col, idx) => {
    if (idx === NAME_IDX) return 0;
    measureDoc.setFont('helvetica', 'bold');
    let w = measureDoc.getTextWidth(col.header);
    const wTot = measureDoc.getTextWidth(String(totalRow[idx]));
    if (wTot > w) w = wTot;
    measureDoc.setFont('helvetica', 'normal');
    for (let i = 0; i < rows.length; i++) {
      const cw = measureDoc.getTextWidth(String(col.get(rows[i], i)));
      if (cw > w) w = cw;
    }
    let colW = w + PAD_H + 1.5;
    if (col.maxW) colW = Math.min(colW, col.maxW);
    fixedTotal += colW;
    return colW;
  });

  // When there are many columns (e.g. all 14 SMP heads plus SVK/additional-fee
  // toggles on), the ideal widths measured above can exceed the page — shrinking
  // just the column *boxes* while keeping text at full size is what caused the
  // widest cells (the TOTAL row's large sums) to get ellipsized/cut off. So the
  // font size and cell padding are scaled down by the same factor as the columns,
  // keeping content proportional to the box it renders in.
  const availableForFixed = LANDSCAPE_W - MIN_NAME_W;
  let scale = 1;
  if (fixedTotal > availableForFixed) {
    scale = availableForFixed / fixedTotal;
    for (let idx = 0; idx < colWidths.length; idx++) {
      if (idx !== NAME_IDX) colWidths[idx] *= scale;
    }
    fixedTotal = availableForFixed;
  }

  colWidths[NAME_IDX] = LANDSCAPE_W - fixedTotal;
  const finalWidths = colWidths;
  const tableWidth  = finalWidths.reduce((s, w) => s + w, 0);

  const renderFontSize = scale < 1 ? Math.max(5.5, FONT_SIZE * scale) : FONT_SIZE;
  const padScale      = renderFontSize / FONT_SIZE;
  const renderPad     = { top: 2 * padScale, right: 2 * padScale, bottom: 2 * padScale, left: 2 * padScale };
  const renderPadNum  = { top: 2 * padScale, right: 2 * padScale, bottom: 2 * padScale, left: 1.5 * padScale };

  const doc   = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text('SMP Admissions — Blue Register', margin, 13);

  const chips = [`AY ${academicYear}`, dateLabel, `${rows.length} record${rows.length !== 1 ? 's' : ''}`];
  const dateStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(100, 116, 139);
  doc.text(chips.join('  ·  '), margin, 19.5);
  doc.text(`Generated ${dateStr}`, pageW - margin, 19.5, { align: 'right' });
  doc.setTextColor(0);

  // Active filters get their own (wrapped) line under the chips — they can be long.
  let ruleY = 22;
  if (filterLabel) {
    doc.setFontSize(7);
    doc.setTextColor(110, 110, 110);
    const lines = doc.splitTextToSize(`Filters: ${filterLabel}`, pageW - margin * 2) as string[];
    doc.text(lines, margin, 24);
    doc.setTextColor(0);
    ruleY = 24 + lines.length * 3 - 0.5;
  }

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.2);
  doc.line(margin, ruleY, pageW - margin, ruleY);

  const bodyRows = rows.map((r, i) => COLUMNS.map((c) => c.get(r, i)));
  const headers  = [COLUMNS.map((c) => ({ content: c.header, styles: { halign: c.halign as 'left' | 'center' | 'right' } }))];

  const columnStyles: Record<number, { cellWidth: number; halign: 'left' | 'center' | 'right'; cellPadding?: typeof CELL_PAD }> = {};
  COLUMNS.forEach((col, idx) => {
    columnStyles[idx] = {
      cellWidth: finalWidths[idx],
      halign: col.halign,
      cellPadding: idx > NAME_IDX ? renderPadNum : renderPad,
    };
  });

  autoTable(doc, {
    startY: ruleY + 3,
    margin: { left: margin, right: margin, top: margin, bottom: 12 },
    head: headers,
    body: [...bodyRows, totalRow],
    tableWidth,
    styles: {
      fontSize: renderFontSize,
      cellPadding: renderPad,
      valign: 'middle',
      overflow: 'ellipsize',
      lineColor: [226, 232, 240],
      lineWidth: 0.15,
      textColor: [20, 20, 20] as [number, number, number],
    },
    headStyles: {
      fillColor: [30, 64, 175],
      textColor: 255,
      fontStyle: 'bold',
      fontSize: renderFontSize,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles,
    didParseCell(data) {
      if (data.section === 'body' && data.row.index === bodyRows.length) {
        data.cell.styles.fillColor = [30, 64, 175];
        data.cell.styles.textColor = 255;
        data.cell.styles.fontStyle = 'bold';
      }
    },
    didDrawPage: (data) => {
      const total = (doc as unknown as { internal: { getNumberOfPages(): number } })
        .internal.getNumberOfPages();
      doc.setFontSize(7.5);
      doc.setTextColor(148, 163, 184);
      doc.text(`Page ${data.pageNumber} of ${total}`, pageW - margin, pageH - 4, { align: 'right' });
      doc.setTextColor(0);
    },
  });

  doc.save(`Blue_Register_${academicYear}.pdf`);
}

function BlueRegisterTab({
  feeRecords, allStudents, showAllYears, academicYear,
}: {
  feeRecords: FeeRecord[];
  allStudents: Student[];
  showAllYears: boolean;
  academicYear: string;
}) {
  const [aidedFilter,   setAidedFilter]   = useState<'AIDED' | 'UNAIDED' | ''>('');
  const [courseFilter,  setCourseFilter]  = useState<Course[]>([]);   // empty = All
  const [yearFilter,    setYearFilter]    = useState<Year[]>([]);
  const [admTypeFilter, setAdmTypeFilter] = useState<AdmType[]>([]);
  const [admCatFilter,  setAdmCatFilter]  = useState<AdmCat[]>([]);
  const [dateFrom,      setDateFrom]      = useState('');
  const [dateTo,        setDateTo]        = useState('');
  const [searchTerm,      setSearchTerm]      = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showAdditional,  setShowAdditional]  = useState(false);
  const [showSvk,         setShowSvk]         = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const availableDates = useMemo(
    () => [...new Set(feeRecords.map((r) => r.date.slice(0, 10)))].sort(),
    [feeRecords],
  );
  const [selectedDate, setSelectedDate] = useState<string>(
    () => availableDates[availableDates.length - 1] ?? new Date().toISOString().slice(0, 10),
  );
  useEffect(() => {
    if (selectedDate && availableDates.length > 0 && !availableDates.includes(selectedDate)) {
      setSelectedDate(availableDates[availableDates.length - 1]);
    }
  }, [availableDates, selectedDate]);
  const dateIdx  = availableDates.indexOf(selectedDate);
  const prevDate = dateIdx > 0 ? availableDates[dateIdx - 1] : null;
  const nextDate = dateIdx !== -1 && dateIdx < availableDates.length - 1 ? availableDates[dateIdx + 1] : null;
  const isRangeActive = !!(dateFrom || dateTo);

  const studentMap = useMemo(
    () => new Map(allStudents.map((s) => [s.id, s])),
    [allStudents],
  );

  const baseRows = useMemo((): BlueRegRow[] => {
    let list = feeRecords;
    if (aidedFilter === 'AIDED')   list = list.filter((r) => AIDED_COURSES_SET.has(r.course));
    if (aidedFilter === 'UNAIDED') list = list.filter((r) => !AIDED_COURSES_SET.has(r.course));
    if (dateFrom || dateTo) {
      if (dateFrom) list = list.filter((r) => r.date.slice(0, 10) >= dateFrom);
      if (dateTo)   list = list.filter((r) => r.date.slice(0, 10) <= dateTo);
    } else if (selectedDate) {
      list = list.filter((r) => r.date.slice(0, 10) === selectedDate);
    }
    if (courseFilter.length)  list = list.filter((r) => courseFilter.includes(r.course));
    if (yearFilter.length)    list = list.filter((r) => yearFilter.includes(r.year));
    if (admTypeFilter.length) list = list.filter((r) => admTypeFilter.includes(r.admType));
    if (admCatFilter.length)  list = list.filter((r) => admCatFilter.includes(r.admCat));

    return list.map((r): BlueRegRow => {
      const smp = {} as Record<SMPFeeHead, number>;
      let smpTotal = 0;
      for (const { key } of SMP_FEE_HEADS) {
        smp[key] = r.smp[key];
        smpTotal += r.smp[key];
      }
      const additional: Record<string, number> = {};
      let addTotal = 0;
      for (const head of r.additionalPaid) {
        const key = head.label.trim().toUpperCase();
        if (!key) continue;
        additional[key] = (additional[key] ?? 0) + head.amount;
        addTotal += head.amount;
      }
      return { record: r, smp, svk: r.svk, additional, smpTotal, addTotal };
    }).sort((a, b) => {
      const d = a.record.date.localeCompare(b.record.date);
      if (d !== 0) return d;
      return a.record.receiptNumber.localeCompare(b.record.receiptNumber);
    });
  }, [feeRecords, aidedFilter, selectedDate, courseFilter, yearFilter, admTypeFilter, admCatFilter, dateFrom, dateTo]);

  // Dynamic additional-fee columns — labels are free text on FeeRecord.additionalPaid,
  // so the column set is the union of distinct (trimmed, upper-cased) labels seen in
  // the filtered rows, scoped to baseRows (not the text-searched `rows`) so the column
  // set doesn't flicker as the user types a search.
  const additionalCols = useMemo(() => {
    const labelByKey = new Map<string, string>();
    for (const r of baseRows) {
      for (const head of r.record.additionalPaid) {
        const key = head.label.trim().toUpperCase();
        if (key && !labelByKey.has(key)) labelByKey.set(key, head.label.trim());
      }
    }
    return [...labelByKey.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([key, label]) => ({ key, label }));
  }, [baseRows]);

  const rows = useMemo(() => {
    if (!debouncedSearch) return baseRows;
    const q = debouncedSearch.trim().toUpperCase();
    return baseRows.filter((r) => {
      const rec = r.record;
      const name = (studentMap.get(rec.studentId)?.studentNameSSLC ?? rec.studentName).toUpperCase();
      return (
        name.includes(q) ||
        (rec.regNumber ?? '').toUpperCase().includes(q) ||
        (rec.receiptNumber ?? '').includes(q)
      );
    });
  }, [baseRows, debouncedSearch, studentMap]);

  const totals = useMemo(() => {
    const smp = {} as Record<SMPFeeHead, number>;
    for (const { key } of SMP_FEE_HEADS) smp[key] = 0;
    const additional: Record<string, number> = {};
    let smpTotal = 0;
    let svkTotal = 0;
    let addTotal = 0;
    for (const r of rows) {
      for (const { key } of SMP_FEE_HEADS) smp[key] += r.smp[key];
      for (const key of Object.keys(r.additional)) additional[key] = (additional[key] ?? 0) + r.additional[key];
      smpTotal += r.smpTotal;
      svkTotal += r.svk;
      addTotal += r.addTotal;
    }
    return { smp, additional, smpTotal, svkTotal, addTotal };
  }, [rows]);

  const hasActiveFilters = !!searchTerm || !!aidedFilter || courseFilter.length > 0 || yearFilter.length > 0 || admTypeFilter.length > 0 || admCatFilter.length > 0 || !!dateFrom || !!dateTo;
  function clearFilters() {
    setSearchTerm('');
    setAidedFilter(''); setCourseFilter([]); setYearFilter([]);
    setAdmTypeFilter([]); setAdmCatFilter([]); setDateFrom(''); setDateTo('');
  }

  const exportFilterLabel = addlFilterSummary({
    aided: aidedFilter, course: courseFilter, year: yearFilter,
    admType: admTypeFilter, admCat: admCatFilter, search: debouncedSearch,
  });

  const td  = 'px-2 py-1.5 text-right text-[11px] tabular-nums';
  const tdL = 'px-2 py-1.5 text-left  text-[11px]';
  const tdC = 'px-2 py-1.5 text-center text-[11px]';

  const visibleAddCols = showAdditional ? additionalCols : [];
  const FIXED_PCT = 3 + 7 + 6 + 5 + 6 + 12 + 6; // Sl, Date, Rcpt No, Course, Year, Name, Total
  const varCount  = SMP_FEE_HEADS.length + (showSvk ? 1 : 0) + visibleAddCols.length;
  const varPct    = (100 - FIXED_PCT) / varCount;
  const colWidths = ['3%','7%','6%','5%','6%','12%', ...Array(varCount).fill(`${varPct}%`), '6%'];
  const BlueRegColGroup = () => <colgroup>{colWidths.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>;

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      {/* Filters */}
      <FilterPanel
        search={<>
          <SearchBox value={searchTerm} onChange={setSearchTerm} placeholder="Search name / reg / receipt…" />
          <div className={`flex items-center gap-2 ${isRangeActive ? 'opacity-40 pointer-events-none' : ''}`} title={isRangeActive ? 'Clear the date range filter to use the day selector' : undefined}>
            <button
              disabled={!prevDate}
              onClick={() => prevDate && setSelectedDate(prevDate)}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >‹</button>
            <input type="date" value={selectedDate} onChange={(e) => setSelectedDate(e.target.value)} className={fs} />
            <button
              disabled={!nextDate}
              onClick={() => nextDate && setSelectedDate(nextDate)}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >›</button>
            <button
              onClick={() => setSelectedDate(selectedDate ? '' : (availableDates[availableDates.length - 1] ?? ''))}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap transition-colors ${
                selectedDate
                  ? 'border-gray-300 bg-white text-gray-500 hover:bg-gray-50'
                  : 'border-[#0F8B8D]/40 bg-[#DDF0F0] text-[#0B6567]'
              }`}
              title={selectedDate ? 'Show all dates' : 'Jump back to the latest date'}
            >All</button>
          </div>
          <select value={aidedFilter}   onChange={(e) => setAidedFilter(e.target.value as 'AIDED' | 'UNAIDED' | '')} className={fs}>
            <option value="">Aided &amp; Unaided</option>
            <option value="AIDED">Aided (CE, ME, EC, CS)</option>
            <option value="UNAIDED">Unaided (EE)</option>
          </select>
        </>}
        right={<>
          {showAllYears && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-400 bg-amber-50 text-[10px] font-semibold text-amber-700">
              Incl. Prior Year Dues
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowSvk((v) => !v)}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
              showSvk
                ? 'border-[#0F8B8D]/40 bg-[#DDF0F0] text-[#0B6567]'
                : 'border-[#CDE7E7] bg-white text-gray-500 hover:border-[#0F8B8D]/40'
            }`}
            title="Toggle the SVK fee column"
          >
            SVK Fee
          </button>
          <button
            type="button"
            onClick={() => setShowAdditional((v) => !v)}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
              showAdditional
                ? 'border-[#0F8B8D]/40 bg-[#DDF0F0] text-[#0B6567]'
                : 'border-[#CDE7E7] bg-white text-gray-500 hover:border-[#0F8B8D]/40'
            }`}
            title="Toggle additional fee columns (Red Cross, Insurance, etc.)"
          >
            Additional Fees
          </button>
          <span className="text-xs text-gray-500 whitespace-nowrap">{rows.length} record{rows.length !== 1 ? 's' : ''}</span>
          <ExportBar
            onExcel={() => exportBlueRegisterExcel(rows, additionalCols, showAdditional, showSvk, academicYear, exportFilterLabel)}
            onPdf={() => exportBlueRegisterPdf(rows, additionalCols, showAdditional, showSvk, academicYear, reportDateLabel(selectedDate, dateFrom, dateTo), exportFilterLabel)}
          />
        </>}
        hasActiveFilters={hasActiveFilters}
        onClear={clearFilters}
      >
        <AddlMultiFilters
          course={courseFilter} setCourse={setCourseFilter}
          year={yearFilter} setYear={setYearFilter}
          admType={admTypeFilter} setAdmType={setAdmTypeFilter}
          admCat={admCatFilter} setAdmCat={setAdmCatFilter}
        />
        <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
          className={fs} title="From date" />
        <input type="date" value={dateTo}   onChange={(e) => setDateTo(e.target.value)}
          className={fs} title="To date" />
      </FilterPanel>

      {/* Table */}
      <div className="flex-1 min-h-0 bg-white rounded-xl border border-[#CDE7E7] flex flex-col overflow-hidden">
      <div className="flex-1 min-h-0 overflow-auto scroll-fee scroll-fee-h1">
        <table className="w-full table-fixed text-[11px] border-collapse">
          <BlueRegColGroup />
          <thead className={`sticky top-0 z-10 ${ACCENT}`}>
            <tr>
              <th className="px-2 py-1.5 text-center font-semibold">Sl</th>
              <th className="px-2 py-1.5 font-semibold whitespace-nowrap">Date</th>
              <th className="px-2 py-1.5 font-semibold whitespace-nowrap">Rcpt No</th>
              <th className="px-2 py-1.5 text-center font-semibold">Course</th>
              <th className="px-2 py-1.5 font-semibold whitespace-nowrap">Year</th>
              <th className="px-2 py-1.5 font-semibold">Name of the Student</th>
              {SMP_FEE_HEADS.map((h) => (
                <th key={h.key} className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7] whitespace-nowrap">{h.label}</th>
              ))}
              {showSvk && (
                <th className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7] whitespace-nowrap">SVK</th>
              )}
              {visibleAddCols.map((c) => (
                <th key={c.key} className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7] whitespace-nowrap" title={c.label}>{blueRegShortLabel(c.label)}</th>
              ))}
              <th className="px-2 py-1.5 text-right font-semibold border-l border-[#CDE7E7] whitespace-nowrap">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={6 + SMP_FEE_HEADS.length + (showSvk ? 1 : 0) + visibleAddCols.length + 1} className="px-4 py-8 text-center text-gray-400 text-xs">No records match the current filters.</td>
              </tr>
            ) : rows.map((r, i) => {
              const student = studentMap.get(r.record.studentId);
              const [ry, rm, rd] = r.record.date.slice(0, 10).split('-');
              const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
              const dateStr = `${rd} ${MONTHS[parseInt(rm) - 1]} ${ry}`;
              const rowTotal = r.smpTotal + (showSvk ? r.svk : 0) + (showAdditional ? r.addTotal : 0);
              return (
                <tr key={r.record.id} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                  <td className={`${tdC} text-gray-400`}>{i + 1}</td>
                  <td className={`${tdL} text-gray-500 whitespace-nowrap`}>{dateStr}</td>
                  <td className={`${tdL} text-gray-600 whitespace-nowrap`}>{r.record.receiptNumber || '—'}</td>
                  <td className={`${tdC} font-semibold`}>{r.record.course}</td>
                  <td className={`${tdL} whitespace-nowrap`}>{r.record.year}</td>
                  <td className={`${tdL} font-medium max-w-[160px] truncate`}>{student?.studentNameSSLC ?? r.record.studentName}</td>
                  {SMP_FEE_HEADS.map((h) => (
                    <td key={h.key} className={`${td} border-l border-[#E3F1F1] ${r.smp[h.key] > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{r.smp[h.key] > 0 ? fmt(r.smp[h.key]) : '—'}</td>
                  ))}
                  {showSvk && (
                    <td className={`${td} border-l border-[#E3F1F1] ${r.svk > 0 ? 'text-purple-700' : 'text-gray-300'}`}>{r.svk > 0 ? fmt(r.svk) : '—'}</td>
                  )}
                  {visibleAddCols.map((c) => (
                    <td key={c.key} className={`${td} border-l border-[#E3F1F1] ${(r.additional[c.key] ?? 0) > 0 ? 'text-blue-700' : 'text-gray-300'}`}>{(r.additional[c.key] ?? 0) > 0 ? fmt(r.additional[c.key]) : '—'}</td>
                  ))}
                  <td className={`${td} border-l border-[#E3F1F1] font-semibold text-gray-800`}>{rowTotal > 0 ? fmt(rowTotal) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > 0 && (
        <table className="w-full table-fixed text-[11px] border-collapse shrink-0">
          <BlueRegColGroup />
          <tfoot className="bg-[#E6F4F4] border-t border-[#CDE7E7] font-semibold text-[11px] text-[#0B6567]">
              <tr>
                <td className="px-2 py-2 text-center text-gray-400">—</td>
                <td className="px-2 py-2 whitespace-nowrap" colSpan={5}>Total — {rows.length} record{rows.length !== 1 ? 's' : ''}</td>
                {SMP_FEE_HEADS.map((h) => (
                  <td key={h.key} className={`px-2 py-2 text-right border-l border-[#CDE7E7] ${totals.smp[h.key] > 0 ? 'text-emerald-700' : 'text-gray-300'}`}>{totals.smp[h.key] > 0 ? fmt(totals.smp[h.key]) : '—'}</td>
                ))}
                {showSvk && (
                  <td className={`px-2 py-2 text-right border-l border-[#CDE7E7] ${totals.svkTotal > 0 ? 'text-purple-700' : 'text-gray-300'}`}>{totals.svkTotal > 0 ? fmt(totals.svkTotal) : '—'}</td>
                )}
                {visibleAddCols.map((c) => (
                  <td key={c.key} className={`px-2 py-2 text-right border-l border-[#CDE7E7] ${(totals.additional[c.key] ?? 0) > 0 ? 'text-blue-700' : 'text-gray-300'}`}>{(totals.additional[c.key] ?? 0) > 0 ? fmt(totals.additional[c.key]) : '—'}</td>
                ))}
                <td className="px-2 py-2 text-right border-l border-[#CDE7E7]">{fmt(totals.smpTotal + (showSvk ? totals.svkTotal : 0) + (showAdditional ? totals.addTotal : 0))}</td>
              </tr>
          </tfoot>
        </table>
      )}
      </div>
    </div>
  );
}

// ── Shared filter props + component ───────────────────────────────────────────
// Course / Year / Adm Type / Adm Cat / Fee Status are multi-select (empty = All),
// like the Students page; Aided/Unaided stays single-pick.
interface CommonFilterProps {
  aidedFilter: 'AIDED' | 'UNAIDED' | '';
  setAidedFilter: (v: 'AIDED' | 'UNAIDED' | '') => void;
  courseFilter: Course[];
  setCourseFilter: (v: Course[]) => void;
  yearFilter: Year[];
  setYearFilter: (v: Year[]) => void;
  admTypeFilter: AdmType[];
  setAdmTypeFilter: (v: AdmType[]) => void;
  admCatFilter: AdmCat[];
  setAdmCatFilter: (v: AdmCat[]) => void;
  feeStatusFilter: FeeStatus[];
  setFeeStatusFilter: (v: FeeStatus[]) => void;
  stats: { total: number; paidCount: number; notPaid: number; duesCount: number; noDuesCount: number };
  hasActiveFilters: boolean;
  clearFilters: () => void;
}

// One-line description of the active filters, for export headers ('' when none).
function filterSummary(fp: CommonFilterProps, search?: string): string {
  const parts: string[] = [];
  if (fp.aidedFilter) parts.push(fp.aidedFilter === 'AIDED' ? 'Aided' : 'Unaided');
  if (fp.courseFilter.length)    parts.push(`Course: ${fp.courseFilter.join(', ')}`);
  if (fp.yearFilter.length)      parts.push(`Year: ${fp.yearFilter.join(', ')}`);
  if (fp.admTypeFilter.length)   parts.push(`Adm Type: ${fp.admTypeFilter.join(', ')}`);
  if (fp.admCatFilter.length)    parts.push(`Adm Cat: ${fp.admCatFilter.join(', ')}`);
  if (fp.feeStatusFilter.length) parts.push(`Fee Status: ${fp.feeStatusFilter.map((s) => FEE_STATUS_LABEL[s]).join(', ')}`);
  if (search?.trim())            parts.push(`Search: "${search.trim()}"`);
  return parts.join('  |  ');
}

function CommonFilters({ fp, extra, search, collapsible }: { fp: CommonFilterProps; extra?: ReactNode; search?: ReactNode; collapsible?: boolean }) {
  const toggleStatus = (st: FeeStatus) => fp.setFeeStatusFilter(
    fp.feeStatusFilter.includes(st) ? fp.feeStatusFilter.filter((x) => x !== st) : [...fp.feeStatusFilter, st],
  );
  return (
    <div className="space-y-1.5">
      {fp.stats.total > 0 && (
        <div className="flex flex-wrap gap-1.5">
          <Chip label="Total"       count={fp.stats.total}       active={fp.feeStatusFilter.length === 0}           colorClass="border-[#0F8B8D] bg-[#0F8B8D]/10 text-[#0B6567]"          onClick={() => fp.setFeeStatusFilter([])} />
          <Chip label="Paid"        count={fp.stats.paidCount}   active={fp.feeStatusFilter.includes('PAID')}        colorClass="border-[#0FA968]/60 bg-[#0FA968]/10 text-[#0A7A4B]"       onClick={() => toggleStatus('PAID')} />
          <Chip label="Not Paid"    count={fp.stats.notPaid}     active={fp.feeStatusFilter.includes('NOT_PAID')}    colorClass="border-[#E11D48]/50 bg-[#E11D48]/[0.08] text-[#A5173A]"             onClick={() => toggleStatus('NOT_PAID')} />
          <Chip label="Fee Dues"    count={fp.stats.duesCount}   active={fp.feeStatusFilter.includes('FEE_DUES')}    colorClass="border-[#D97706]/60 bg-[#D97706]/10 text-[#9A5B00]"       onClick={() => toggleStatus('FEE_DUES')} />
          <Chip label="No Fee Dues" count={fp.stats.noDuesCount} active={fp.feeStatusFilter.includes('NO_FEE_DUES')} colorClass="border-[#0FA968]/60 bg-[#0FA968]/10 text-[#0A7A4B]" onClick={() => toggleStatus('NO_FEE_DUES')} />
        </div>
      )}
      <FilterPanel search={search} right={extra} hasActiveFilters={fp.hasActiveFilters} onClear={fp.clearFilters} collapsible={collapsible}>
        <FilterDropdown<'AIDED' | 'UNAIDED'> color="teal" value={fp.aidedFilter} onChange={(v) => fp.setAidedFilter(v)} placeholder="Aided & Unaided"
          options={[{ value: 'AIDED', label: 'Aided (CE, ME, EC, CS)' }, { value: 'UNAIDED', label: 'Unaided (EE)' }]} />
        <MultiSelectFilterDropdown<Course> tone="teal" value={fp.courseFilter} onChange={fp.setCourseFilter} placeholder="All Courses"
          options={COURSES.map((c) => ({ value: c, label: c }))} />
        <MultiSelectFilterDropdown<Year> tone="teal" value={fp.yearFilter} onChange={fp.setYearFilter} placeholder="All Years"
          options={YEARS.map((y) => ({ value: y, label: y }))} />
        <MultiSelectFilterDropdown<AdmType> tone="teal" value={fp.admTypeFilter} onChange={fp.setAdmTypeFilter} placeholder="All Adm Types"
          options={ADM_TYPES.map((t) => ({ value: t, label: t }))} />
        <MultiSelectFilterDropdown<AdmCat> tone="teal" value={fp.admCatFilter} onChange={fp.setAdmCatFilter} placeholder="All Adm Cats"
          options={ADM_CATS.map((c) => ({ value: c, label: c }))} />
        <MultiSelectFilterDropdown<FeeStatus> tone="teal" value={fp.feeStatusFilter} onChange={fp.setFeeStatusFilter} placeholder="All Fee Status"
          options={(Object.keys(FEE_STATUS_LABEL) as FeeStatus[]).map((s) => ({ value: s, label: FEE_STATUS_LABEL[s] }))} />
      </FilterPanel>
    </div>
  );
}

// ── Tab: WP (Working Professional) Fee Distribution ──────────────────────────
// Working Professionals are evening-college admissions that enroll exactly like a
// Lateral-entry admission (direct 2nd Year entry) — see manualCertificate.ts. They are
// NOT tracked as their own Student records, so this tab does not read `students` at all.
// Counts are entered manually per course/year/category, then fed through the same
// `calcDistribution()` used by the Fee Distribution tab (via synthetic admType='LATERAL'
// placeholders) so every fee-head/remittance-split rule stays byte-identical. This tab
// is fully independent — it never touches FeeDistributionTab/BudgetTab/calcDistribution
// or their persisted data.

function emptyWPCounts(): WPStudentCounts {
  const zero = (): WPCourseYearCounts => ({ reg: 0, lat: 0, snq: 0 });
  return Object.fromEntries(COURSES.map(c => [c, { yr1: zero(), yr2: zero(), yr3: zero() }])) as WPStudentCounts;
}

function buildWPSyntheticStudents(counts: WPStudentCounts): Student[] {
  const list: Student[] = [];
  let idx = 0;
  const YEAR_BY_KEY: Record<'yr1' | 'yr2' | 'yr3', Year> = { yr1: '1ST YEAR', yr2: '2ND YEAR', yr3: '3RD YEAR' };
  for (const c of COURSES) {
    (['yr1', 'yr2', 'yr3'] as const).forEach((yrKey) => {
      const bucket = counts[c][yrKey];
      const groups: [number, AdmCat][] = [[bucket.reg, 'GM'], [bucket.lat, 'GM'], [bucket.snq, 'SNQ']];
      for (const [count, admCat] of groups) {
        for (let i = 0; i < count; i++) {
          list.push({
            id: `wp-${c}-${yrKey}-${admCat}-${idx++}`,
            course: c,
            year: YEAR_BY_KEY[yrKey],
            admType: 'LATERAL',
            admCat,
          } as unknown as Student);
        }
      }
    });
  }
  return list;
}

type WPAdmFilter = '' | 'REGULAR' | 'LATERAL' | 'SNQ';

const WP_YEAR_KEY: Record<string, 'yr1' | 'yr2' | 'yr3'> = { '1ST YEAR': 'yr1', '2ND YEAR': 'yr2', '3RD YEAR': 'yr3' };

/** Zeroes count buckets excluded by the WP tab's filter bar, so the filtered counts can
 *  flow through buildWPSyntheticStudents → calcDistribution unchanged. */
function filterWPCounts(
  counts: WPStudentCounts,
  f: { courseType: '' | 'Aided' | 'Unaided'; year: Year | ''; course: Course | ''; admType: WPAdmFilter },
): WPStudentCounts {
  const out = emptyWPCounts();
  for (const c of COURSES) {
    if (f.courseType === 'Aided'   && !(AIDED_COURSES as Course[]).includes(c))   continue;
    if (f.courseType === 'Unaided' && !(UNAIDED_COURSES as Course[]).includes(c)) continue;
    if (f.course && f.course !== c) continue;
    for (const yrKey of ['yr1', 'yr2', 'yr3'] as const) {
      if (f.year && WP_YEAR_KEY[f.year] !== yrKey) continue;
      const b = counts[c][yrKey];
      out[c][yrKey] = {
        reg: !f.admType || f.admType === 'REGULAR' ? b.reg : 0,
        lat: !f.admType || f.admType === 'LATERAL' ? b.lat : 0,
        snq: !f.admType || f.admType === 'SNQ'     ? b.snq : 0,
      };
    }
  }
  return out;
}

function sumDist(dist: FeeDistRow[]): DistTotals {
  return dist.reduce((a, r) => ({ tot: a.tot + r.totalCollected, gov: a.gov + r.toGov, svk: a.svk + r.toSVK, smp: a.smp + r.toSMP }), { tot: 0, gov: 0, svk: 0, smp: 0 });
}

type WPStats = Record<Course, { yr1: { reg: number; snq: number; total: number }; yr2: { reg: number; lat: number; snq: number; total: number }; yr3: { reg: number; snq: number; total: number }; grand: number }>;

// Shape matching exportStudentStatsAndDistSummaryPdf's expected studentStats type
function wpStatsFromCounts(c: WPStudentCounts): WPStats {
  const stats = {} as WPStats;
  for (const course of COURSES) {
    const cc = c[course];
    const yr1Total = cc.yr1.reg + cc.yr1.lat + cc.yr1.snq;
    const yr2Total = cc.yr2.reg + cc.yr2.lat + cc.yr2.snq;
    const yr3Total = cc.yr3.reg + cc.yr3.lat + cc.yr3.snq;
    stats[course] = {
      yr1: { reg: cc.yr1.reg, snq: cc.yr1.snq, total: yr1Total },
      yr2: { reg: cc.yr2.reg, lat: cc.yr2.lat, snq: cc.yr2.snq, total: yr2Total },
      yr3: { reg: cc.yr3.reg, snq: cc.yr3.snq, total: yr3Total },
      grand: yr1Total + yr2Total + yr3Total,
    };
  }
  return stats;
}

function wpGrandOf(stats: WPStats) {
  const gt = { yr1: { reg: 0, snq: 0, total: 0 }, yr2: { reg: 0, lat: 0, snq: 0, total: 0 }, yr3: { reg: 0, snq: 0, total: 0 }, grand: 0 };
  for (const c of COURSES) {
    const st = stats[c];
    gt.yr1.reg += st.yr1.reg; gt.yr1.snq += st.yr1.snq; gt.yr1.total += st.yr1.total;
    gt.yr2.reg += st.yr2.reg; gt.yr2.lat += st.yr2.lat; gt.yr2.snq += st.yr2.snq; gt.yr2.total += st.yr2.total;
    gt.yr3.reg += st.yr3.reg; gt.yr3.snq += st.yr3.snq; gt.yr3.total += st.yr3.total;
    gt.grand += st.grand;
  }
  return gt;
}

/** Splits WP counts into aided/unaided distributions + totals via the shared calcDistribution. */
function wpDistFor(c: WPStudentCounts, structMap: Map<string, FeeStructure>, fineMap: Map<string, number>) {
  const all     = buildWPSyntheticStudents(c);
  const aided   = all.filter(s => (AIDED_COURSES as Course[]).includes(s.course));
  const unaided = all.filter(s => (UNAIDED_COURSES as Course[]).includes(s.course));
  const aidedDist     = calcDistribution(aided,   true,  structMap, fineMap);
  const unaidedDist   = calcDistribution(unaided, false, structMap, fineMap);
  const aidedTotals   = sumDist(aidedDist);
  const unaidedTotals = sumDist(unaidedDist);
  return {
    allCount: all.length, aidedCount: aided.length, unaidedCount: unaided.length,
    aidedDist, unaidedDist, aidedTotals, unaidedTotals,
    grandTotals: {
      tot: aidedTotals.tot + unaidedTotals.tot,
      gov: aidedTotals.gov + unaidedTotals.gov,
      svk: aidedTotals.svk + unaidedTotals.svk,
      smp: aidedTotals.smp + unaidedTotals.smp,
    },
  };
}

/** WP has no fee records, hence no fine — the Govt tracker omits the Fine head. */
const WP_GOV_HEADS = GOV_HEADS.filter((h) => h.key !== 'fine');

function WPFeeDistributionTab({
  feeStructures,
  academicYear,
}: {
  feeStructures: FeeStructure[];
  academicYear: string;
}) {
  type DistCourseType = '' | 'Aided' | 'Unaided';
  type TableView = 'all' | 'studentstats' | 'summary' | 'aided' | 'unaided' | 'combined';

  const [counts,   setCounts]   = useState<WPStudentCounts>(emptyWPCounts);
  const [loading,  setLoading]  = useState(true);
  const [saving,   setSaving]   = useState(false);
  const [dirty,    setDirty]    = useState(false);
  const [savedAt,  setSavedAt]  = useState<string | null>(null);

  const [courseTypeFilter, setCourseTypeFilter] = useState<DistCourseType>('');
  const [yearFilter,       setYearFilter]       = useState<Year | ''>('');
  const [courseFilter,     setCourseFilter]     = useState<Course | ''>('');
  const [admTypeFilter,    setAdmTypeFilter]    = useState<WPAdmFilter>('');
  const [tableView,        setTableView]        = useState<TableView>('all');
  const [section,          setSection]          = useState<'distribution' | 'tracker'>('distribution');
  const [trackerTab,       setTrackerTab]       = useState<RemittancePayee | 'CONSOLIDATED'>('GOV');
  const [showRules,        setShowRules]        = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      const rec = await getWPFeeDistribution(academicYear as AcademicYear);
      if (cancelled) return;
      if (rec) {
        setCounts({ ...emptyWPCounts(), ...rec.counts });
        setSavedAt(rec.updatedAt);
      } else {
        setCounts(emptyWPCounts());
        setSavedAt(null);
      }
      setDirty(false);
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [academicYear]);

  function updateCount(course: Course, yrKey: 'yr1' | 'yr2' | 'yr3', field: keyof WPCourseYearCounts, val: string) {
    const n = Math.max(0, parseInt(val, 10) || 0);
    setCounts(prev => ({ ...prev, [course]: { ...prev[course], [yrKey]: { ...prev[course][yrKey], [field]: n } } }));
    setDirty(true);
  }

  async function handleSave() {
    setSaving(true);
    try {
      await saveWPFeeDistribution(academicYear as AcademicYear, counts);
      setSavedAt(new Date().toISOString());
      setDirty(false);
    } finally {
      setSaving(false);
    }
  }

  const structMap = useMemo(() => {
    const m = new Map<string, FeeStructure>();
    for (const s of feeStructures) m.set(`${s.course}__${s.year}__${s.admType}__${s.admCat}`, s);
    return m;
  }, [feeStructures]);

  const emptyFineMap = useMemo(() => new Map<string, number>(), []);

  const filteredCounts = useMemo(
    () => filterWPCounts(counts, { courseType: courseTypeFilter, year: yearFilter, course: courseFilter, admType: admTypeFilter }),
    [counts, courseTypeFilter, yearFilter, courseFilter, admTypeFilter],
  );

  // Filtered — drives every distribution table, chip and export.
  const { allCount, aidedCount, unaidedCount, aidedDist, unaidedDist, aidedTotals, unaidedTotals, grandTotals } =
    useMemo(() => wpDistFor(filteredCounts, structMap, emptyFineMap), [filteredCounts, structMap, emptyFineMap]);

  // Unfiltered — drives the remittance tracker so payable/balance never shift with the filter bar.
  const fullDist = useMemo(() => wpDistFor(counts, structMap, emptyFineMap), [counts, structMap, emptyFineMap]);
  const govPayableByHead = useMemo(() => govPayableFromDist([...fullDist.aidedDist, ...fullDist.unaidedDist]), [fullDist]);

  // Entry table always shows every row (unfiltered); exports follow the filters.
  const entryStats    = useMemo(() => wpStatsFromCounts(counts),         [counts]);
  const filteredStats = useMemo(() => wpStatsFromCounts(filteredCounts), [filteredCounts]);
  const entryGrand    = useMemo(() => wpGrandOf(entryStats),    [entryStats]);
  const filteredGrand = useMemo(() => wpGrandOf(filteredStats), [filteredStats]);

  function clearFilters() {
    setCourseTypeFilter('');
    setYearFilter('');
    setCourseFilter('');
    setAdmTypeFilter('');
    setTableView('all');
  }

  async function exportWPDistExcel() {
    await needXlsx();
    const wb = XLSX.utils.book_new();

    const statsRows: (string | number)[][] = [
      ['Sl No', 'Course', '1st Yr Regular', '1st Yr SNQ', '1st Yr Total', '2nd Yr Regular', '2nd Yr Lateral', '2nd Yr SNQ', '2nd Yr Total', '3rd Yr Regular', '3rd Yr SNQ', '3rd Yr Total', 'Grand Total'],
    ];
    COURSES.forEach((c, i) => {
      const st = filteredStats[c];
      const courseType = (AIDED_COURSES as Course[]).includes(c) ? 'Aided' : 'Unaided';
      statsRows.push([i + 1, `${c} (${courseType})`, st.yr1.reg, st.yr1.snq, st.yr1.total, st.yr2.reg, st.yr2.lat, st.yr2.snq, st.yr2.total, st.yr3.reg, st.yr3.snq, st.yr3.total, st.grand]);
    });
    const g = filteredGrand;
    statsRows.push(['', 'GRAND TOTAL', g.yr1.reg, g.yr1.snq, g.yr1.total, g.yr2.reg, g.yr2.lat, g.yr2.snq, g.yr2.total, g.yr3.reg, g.yr3.snq, g.yr3.total, g.grand]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(statsRows), 'WP Student Statistics');

    const sumRows: (string | number)[][] = [
      ['Course Type', 'Total Students', 'Total Fee Allotted', 'To Government', 'To SVK Management', 'To SMP'],
      ['Aided Courses (CE, ME, EC, CS)', aidedCount, aidedTotals.tot, aidedTotals.gov, aidedTotals.svk, aidedTotals.smp],
      ['Unaided Course (EE)', unaidedCount, unaidedTotals.tot, unaidedTotals.gov, unaidedTotals.svk, unaidedTotals.smp],
      ['GRAND TOTAL', allCount, grandTotals.tot, grandTotals.gov, grandTotals.svk, grandTotals.smp],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sumRows), 'Distribution Summary');

    const aidedRows: (string | number)[][] = [['Sl No', 'Fee Type', 'Students', 'Fee Amount', 'Total Allotted', 'To Govt', 'To SVK', 'To SMP']];
    aidedDist.forEach(r => aidedRows.push([r.slNo, r.feeType, r.studentCount, r.feeAmountPerStudent, r.totalCollected, r.toGov, r.toSVK, r.toSMP]));
    aidedRows.push(['', 'GRAND TOTAL', '', '', aidedTotals.tot, aidedTotals.gov, aidedTotals.svk, aidedTotals.smp]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aidedRows), 'Aided Courses');

    const unaidedRows: (string | number)[][] = [['Sl No', 'Fee Type', 'Students', 'Fee Amount', 'Total Allotted', 'To Govt', 'To SVK', 'To SMP']];
    unaidedDist.forEach(r => unaidedRows.push([r.slNo, r.feeType, r.studentCount, r.feeAmountPerStudent, r.totalCollected, r.toGov, r.toSVK, r.toSMP]));
    unaidedRows.push(['', 'GRAND TOTAL', '', '', unaidedTotals.tot, unaidedTotals.gov, unaidedTotals.svk, unaidedTotals.smp]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(unaidedRows), 'Unaided Course');

    const combinedRows: (string | number)[][] = [['Sl No', 'Course Type', 'Fee Type', 'Students', 'Fee Amount', 'Total Allotted', 'To Govt', 'To SVK', 'To SMP']];
    let cn = 1;
    aidedDist.forEach(r => combinedRows.push([cn++, 'Aided', r.feeType, r.studentCount, r.feeAmountPerStudent, r.totalCollected, r.toGov, r.toSVK, r.toSMP]));
    unaidedDist.forEach(r => combinedRows.push([cn++, 'Unaided', r.feeType, r.studentCount, r.feeAmountPerStudent, r.totalCollected, r.toGov, r.toSVK, r.toSMP]));
    combinedRows.push(['', '', 'GRAND TOTAL', '', '', grandTotals.tot, grandTotals.gov, grandTotals.svk, grandTotals.smp]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(combinedRows), 'Combined');

    XLSX.writeFile(wb, `WP_Fee_Distribution_${new Date().toISOString().split('T')[0]}.xlsx`);
  }

  const numInp = 'w-12 text-center border border-[#CDE7E7] rounded px-1 py-0.5 text-[11px] bg-white focus:outline-none focus:ring-1 focus:ring-[#0F8B8D]/50 focus:border-[#0F8B8D] [appearance:none] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none';

  const show = (v: TableView) => tableView === 'all' || tableView === v;
  const VIEW_PILLS: { id: TableView; label: string }[] = [
    { id: 'all', label: 'All' }, { id: 'studentstats', label: 'Student Stats' }, { id: 'summary', label: 'Summary' },
    { id: 'aided', label: 'Aided' }, { id: 'unaided', label: 'Unaided' }, { id: 'combined', label: 'Combined' },
  ];

  if (loading) return <PageSpinner />;

  const countCell = (c: Course, yrKey: 'yr1' | 'yr2' | 'yr3', field: keyof WPCourseYearCounts, border = false) => (
    <td className={`px-2 py-1.5 text-center${border ? ' border-l border-[#E3F1F1]' : ''}`}>
      <input type="number" min="0" className={numInp} value={counts[c][yrKey][field] || ''} onChange={e => updateCount(c, yrKey, field, e.target.value)} placeholder="0" />
    </td>
  );

  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0">
      {/* Toolbar — filters inline with export / clear */}
      <FilterPanel
        collapsible={false}
        right={<ExportBar onExcel={exportWPDistExcel} />}
        hasActiveFilters={!!(courseTypeFilter || yearFilter || courseFilter || admTypeFilter || tableView !== 'all')}
        onClear={clearFilters}
      >
        <FilterDropdown<'Aided' | 'Unaided'> color="teal" value={courseTypeFilter} onChange={(v) => setCourseTypeFilter(v)} placeholder="Aided & Unaided"
          options={[{ value: 'Aided', label: 'Aided (CE, ME, EC, CS)' }, { value: 'Unaided', label: 'Unaided (EE)' }]} />
        <FilterDropdown<Year> color="teal" value={yearFilter} onChange={(v) => setYearFilter(v)} placeholder="All Years"
          options={YEARS.map((y) => ({ value: y, label: y }))} />
        <FilterDropdown<Course> color="teal" value={courseFilter} onChange={(v) => setCourseFilter(v)} placeholder="All Courses"
          options={COURSES.map((c) => ({ value: c, label: c }))} />
        <FilterDropdown<'REGULAR' | 'LATERAL' | 'SNQ'> color="teal" value={admTypeFilter} onChange={(v) => setAdmTypeFilter(v)} placeholder="All Adm Types"
          options={[{ value: 'REGULAR', label: 'Regular' }, { value: 'LATERAL', label: 'Lateral' }, { value: 'SNQ', label: 'SNQ' }]} />
      </FilterPanel>

      {/* Metrics strip */}
      <StatChipRow compact entries={[
        { label: 'WP Students', value: allCount,             color: 'text-[#0B6567]',  bg: 'bg-[#0F8B8D]/[0.08]', border: 'border-[#0F8B8D]/30' },
        { label: 'Total Fee',   value: fmt(grandTotals.tot), color: 'text-[#262B35]',  bg: 'bg-white',            border: 'border-[#CDE7E7]'    },
        { label: 'Govt',        value: fmt(grandTotals.gov), color: 'text-[#A5173A]',  bg: 'bg-[#E11D48]/[0.06]', border: 'border-[#E11D48]/30' },
        { label: 'SVK',         value: fmt(grandTotals.svk), color: 'text-violet-700', bg: 'bg-violet-50',        border: 'border-violet-200'   },
        { label: 'SMP',         value: fmt(grandTotals.smp), color: 'text-[#0A7A4B]',  bg: 'bg-[#0FA968]/[0.07]', border: 'border-[#0FA968]/35' },
        { label: 'Aided',       value: aidedCount,           color: 'text-[#3730A3]',  bg: 'bg-[#EEF0FE]',        border: 'border-[#4F46E5]/25' },
        { label: 'Unaided',     value: unaidedCount,         color: 'text-[#9A5B00]',  bg: 'bg-[#FEF5E4]',        border: 'border-[#D97706]/30' },
      ]} />

      {/* Section bar — Distribution | Remittance Tracker, and table-view pills */}
      <div className="shrink-0 flex items-center gap-2 flex-wrap">
        <SegmentedToggle
          options={[{ value: 'distribution', label: 'Distribution' }, { value: 'tracker', label: 'Remittance Tracker' }]}
          value={section}
          onChange={(v) => setSection(v as 'distribution' | 'tracker')}
        />
        {section === 'distribution' ? (
          <>
            <span className="w-px h-5 mx-1 shrink-0" style={{ background: HAIRLINE }} />
            <SegmentedToggle
              options={VIEW_PILLS.map(({ id, label }) => ({ value: id, label }))}
              value={tableView}
              onChange={(v) => setTableView(v as TableView)}
            />
            <button
              onClick={() => setShowRules((v) => !v)}
              className={`${BTN_GRAY} ml-auto inline-flex items-center gap-1.5 ${showRules ? '!border-[#0F8B8D]/50 !bg-[#0F8B8D]/10 !text-[#0B6567]' : ''}`}
              aria-expanded={showRules}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" /></svg>
              Rules
            </button>
          </>
        ) : (
          <>
            <span className="w-px h-5 mx-1 shrink-0" style={{ background: HAIRLINE }} />
            <SegmentedToggle
              options={[
                { value: 'GOV',  label: 'Government (K2)' },
                { value: 'SVK',  label: 'SVK Management'   },
                { value: 'SMP',  label: 'SMP'              },
                { value: 'CONSOLIDATED', label: 'Consolidated' },
              ]}
              value={trackerTab}
              onChange={(v) => setTrackerTab(v as RemittancePayee | 'CONSOLIDATED')}
            />
          </>
        )}
      </div>

      {section === 'distribution' ? (
        <div className="flex-1 min-h-0 overflow-auto scroll-fee">
          <div className="flex flex-col gap-4 pb-1">
            {showRules && (
              <ReportCard title="Distribution Rules" className="">
                <div className="p-3 text-[11px] text-[#5B6371] space-y-1 bg-[#F9FCFC]">
                  <p>Working Professional (Evening College) admissions aren't tracked as fee records, so counts are entered manually in the WP Students Statistics table. This tab is independent — it does not affect the Fee Distribution or Budget tabs.</p>
                  <p><span className="font-medium text-[#3730A3]">Aided (CE, ME, EC, CS):</span> Tuition / DVP / Admission → 50% Govt + 50% SVK | Lab / RR / Magazine / ID Card → 50% Govt + 50% SMP | Sports / Association / Library / SWF / TWF / NSS → 100% SMP</p>
                  <p><span className="font-medium text-[#9A5B00]">Unaided (EE):</span> Tuition / DVP / Admission → 100% SVK | All other fees → 100% SMP</p>
                  <p className="text-[#8A93A3]">All WP admissions are treated as Lateral-entry, so Library fee applies to WP 1st and 2nd Year counts, and 2nd Year tuition is charged at the 1st Year rate — same as regular Lateral entrants. Fine is not applicable (no fee records). The Remittance Tracker's payable always uses the full, unfiltered counts.</p>
                </div>
              </ReportCard>
            )}

            {show('studentstats') && (
              <ReportCard
                title="WP Students Statistics (Manual Entry)"
                className=""
                actions={
                  <div className="flex items-center gap-2">
                    {dirty
                      ? <span className="text-[10px] font-medium text-amber-600">Unsaved changes</span>
                      : savedAt && <span className="text-[10px] text-gray-400">Saved {new Date(savedAt).toLocaleString()}</span>}
                    <button onClick={handleSave} disabled={saving || !dirty} className={`${BTN_PRIMARY} disabled:opacity-40 disabled:cursor-not-allowed`}>
                      {saving ? 'Saving…' : 'Save'}
                    </button>
                    <button
                      onClick={() => exportStudentStatsAndDistSummaryPdf(filteredStats, filteredGrand, aidedCount, aidedTotals, unaidedCount, unaidedTotals, allCount, grandTotals, academicYear)}
                      className={BTN_GRAY}
                    >
                      PDF
                    </button>
                  </div>
                }
              >
                <div>
                  <table className="w-full text-[11px]">
                    <thead className={`sticky top-0 z-10 ${ACCENT}`}>
                      <tr>
                        <th className="px-2 py-1.5 text-center font-semibold" rowSpan={2}>Sl</th>
                        <th className="px-2 py-1.5 font-semibold" rowSpan={2}>Course</th>
                        <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={3}>1st Year</th>
                        <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={4}>2nd Year</th>
                        <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" colSpan={3}>3rd Year</th>
                        <th className="px-2 py-1.5 text-center font-semibold border-l border-[#CDE7E7]" rowSpan={2}>Grand Total</th>
                      </tr>
                      <tr>
                        <th className="px-2 py-1 font-semibold border-l border-[#CDE7E7]">Regular</th>
                        <th className="px-2 py-1 font-semibold">SNQ</th>
                        <th className="px-2 py-1 font-semibold">Total</th>
                        <th className="px-2 py-1 font-semibold border-l border-[#CDE7E7]">Regular</th>
                        <th className="px-2 py-1 font-semibold">Lateral</th>
                        <th className="px-2 py-1 font-semibold">SNQ</th>
                        <th className="px-2 py-1 font-semibold">Total</th>
                        <th className="px-2 py-1 font-semibold border-l border-[#CDE7E7]">Regular</th>
                        <th className="px-2 py-1 font-semibold">SNQ</th>
                        <th className="px-2 py-1 font-semibold">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {COURSES.map((c, i) => {
                        const st = entryStats[c];
                        const courseType = (AIDED_COURSES as Course[]).includes(c) ? 'Aided' : 'Unaided';
                        return (
                          <tr key={c} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                            <td className="px-2 py-1.5 text-center text-gray-400">{i + 1}</td>
                            <td className="px-2 py-1.5 font-semibold">{c} <span className="text-gray-400 font-normal">({courseType})</span></td>
                            {countCell(c, 'yr1', 'reg', true)}
                            {countCell(c, 'yr1', 'snq')}
                            <td className="px-2 py-1.5 text-center font-semibold">{st.yr1.total || '—'}</td>
                            {countCell(c, 'yr2', 'reg', true)}
                            {countCell(c, 'yr2', 'lat')}
                            {countCell(c, 'yr2', 'snq')}
                            <td className="px-2 py-1.5 text-center font-semibold">{st.yr2.total || '—'}</td>
                            {countCell(c, 'yr3', 'reg', true)}
                            {countCell(c, 'yr3', 'snq')}
                            <td className="px-2 py-1.5 text-center font-semibold">{st.yr3.total || '—'}</td>
                            <td className="px-2 py-1.5 text-center font-bold border-l border-[#E3F1F1]">{st.grand || '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className={TFOOT}>
                      <tr>
                        <td className="px-2 py-2" colSpan={2}>GRAND TOTAL</td>
                        <td className="px-2 py-2 text-center border-l border-[#CDE7E7]">{entryGrand.yr1.reg}</td>
                        <td className="px-2 py-2 text-center">{entryGrand.yr1.snq}</td>
                        <td className="px-2 py-2 text-center">{entryGrand.yr1.total}</td>
                        <td className="px-2 py-2 text-center border-l border-[#CDE7E7]">{entryGrand.yr2.reg}</td>
                        <td className="px-2 py-2 text-center">{entryGrand.yr2.lat}</td>
                        <td className="px-2 py-2 text-center">{entryGrand.yr2.snq}</td>
                        <td className="px-2 py-2 text-center">{entryGrand.yr2.total}</td>
                        <td className="px-2 py-2 text-center border-l border-[#CDE7E7]">{entryGrand.yr3.reg}</td>
                        <td className="px-2 py-2 text-center">{entryGrand.yr3.snq}</td>
                        <td className="px-2 py-2 text-center">{entryGrand.yr3.total}</td>
                        <td className="px-2 py-2 text-center border-l border-[#CDE7E7]">{entryGrand.grand}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </ReportCard>
            )}

            {show('summary') && (
              <ReportCard title="WP Fee Distribution Summary" className="">
                <DistSummaryTable
                  aidedCount={aidedCount} unaidedCount={unaidedCount} totalCount={allCount}
                  aidedTotals={aidedTotals} unaidedTotals={unaidedTotals} grandTotals={grandTotals}
                />
              </ReportCard>
            )}

            {show('aided') && (
              <ReportCard
                title="WP Fee Remittance Abstract — Aided Courses (CE, ME, EC, CS)"
                actions={<button onClick={() => exportRemittanceDistPdf(aidedDist, 'WP Aided Courses (CE, ME, EC, CS)', academicYear)} className={BTN_GRAY}>PDF</button>}
              >
                <RemittanceTable dist={aidedDist} headerColor="bg-[#EEF0FE] text-[#3730A3]" className="" />
              </ReportCard>
            )}

            {show('unaided') && (
              <ReportCard
                title="WP Fee Remittance Abstract — Unaided Course (EE)"
                actions={<button onClick={() => exportRemittanceDistPdf(unaidedDist, 'WP Unaided Course (EE)', academicYear)} className={BTN_GRAY}>PDF</button>}
              >
                <RemittanceTable dist={unaidedDist} headerColor="bg-[#FEF5E4] text-[#9A5B00]" className="" />
              </ReportCard>
            )}

            {show('combined') && (
              <ReportCard title="Combined WP Fee Remittance Abstract (Aided &amp; Unaided)">
                <CombinedDistTable aidedDist={aidedDist} unaidedDist={unaidedDist} grandTotals={grandTotals} emptyText="No counts entered yet." />
              </ReportCard>
            )}
          </div>
        </div>
      ) : (
        <RemittanceTrackerPanel
          key={trackerTab}
          scope="wp"
          academicYear={academicYear}
          trackerTab={trackerTab}
          payable={fullDist.grandTotals}
          govPayableByHead={govPayableByHead}
          heads={WP_GOV_HEADS}
          pdfLabelPrefix="WP — "
        />
      )}
    </div>
  );
}

// ── Main Page ──────────────────────────────────────────────────────────────────
export function FeeReportsPage() {
  const { settings, loading: settingsLoading } = useSettings();
  const academicYear = (settings?.currentAcademicYear ?? null) as AcademicYear | null;

  const [aidedFilter,     setAidedFilter]     = useState<'AIDED' | 'UNAIDED' | ''>('');
  const [courseFilter,    setCourseFilter]    = useState<Course[]>([]);
  const [yearFilter,      setYearFilter]      = useState<Year[]>([]);
  const [admTypeFilter,   setAdmTypeFilter]   = useState<AdmType[]>([]);
  const [admCatFilter,    setAdmCatFilter]    = useState<AdmCat[]>([]);
  const [feeStatusFilter, setFeeStatusFilter] = useState<FeeStatus[]>([]);
  const [activeTab,       setActiveTab]       = useState<TabId | null>(null);
  const [showAllYears,    setShowAllYears]    = useState(false);

  const DATE_TAB_IDS = new Set<TabId>(['daily-collections', 'day-summary', 'datewise-headwise', 'bank-remittance', 'fee-reg-1', 'blue-register']);

  const { students: allStudents, loading: studentsLoading } = useStudents(academicYear);
  const { records: feeRecords,   loading: feeLoading       } = useFeeRecords(academicYear);
  // Fetches all payments whose date falls within the current financial year (Apr–Mar),
  // including prior-year dues collected this year. Only subscribes when toggle is on.
  // Statistics › Previous Year reads the same records (prior-year dues collected this FY).
  const { records: allYearsRecords, loading: allYearsLoading } = useFeeRecords(
    showAllYears || activeTab === 'statistics' ? academicYear : null,
    { mode: 'by-date' },
  );
  const { overrides: feeOverrides, loading: overridesLoading } = useFeeOverrides(academicYear);
  const [feeStructures, setFeeStructures] = useState<FeeStructure[]>(() => peekFeeStructures(academicYear));

  useEffect(() => {
    if (!academicYear) { setFeeStructures([]); return; }
    getFeeStructuresByAcademicYear(academicYear).then(setFeeStructures).catch(() => {});
  }, [academicYear]);

  // SNQ refunds for the year — netted against SMP paid so a refunded student shows 0 due,
  // and Paid totals in Fee List / Dues Report aren't inflated by refunded amounts.
  // Live + cache-first, so a revisit never waits on the network.
  const { refunds: refunds } = useRefundRecords(academicYear);

  // Map: studentId → override (for O(1) lookup per student)
  const overrideByStudent = useMemo(
    () => new Map(feeOverrides.map((o) => [o.studentId, o])),
    [feeOverrides],
  );

  // ── All students as fee rows (shared with the Fee Register — utils/studentFeeRows) ──
  // Only CONFIRMED students appear in student-based tabs (Statistics, Fee List, Dues, Course & Year, Consolidated).
  // Cancelled students with paid fees still appear in receipt-based tabs (Daily Collections, Datewise Headwise, Bank Remittance)
  // because those tabs consume raw feeRecords directly, not this list.
  const { allStudentRows, discontinuedEntries } = useMemo(
    () => buildStudentFeeRows({ students: allStudents, feeRecords, feeStructures, overrides: feeOverrides, refunds }),
    [allStudents, feeRecords, feeStructures, feeOverrides, refunds],
  );

  // ── Stats for chips ───────────────────────────────────────────────────────
  const stats = useMemo(() => {
    const total       = allStudentRows.length;
    const paidCount   = allStudentRows.filter((r) => r.paid > 0).length;
    const duesCount   = allStudentRows.filter((r) => r.balance !== null && r.balance > 0).length;
    const noDuesCount = allStudentRows.filter((r) => r.balance !== null && r.balance <= 0).length;
    return { total, paidCount, notPaid: total - paidCount, duesCount, noDuesCount };
  }, [allStudentRows]);

  // ── Report hub card content (cheap, derived from data already loaded — no new
  //    Firestore reads: everything below comes from allStudentRows/feeRecords/
  //    feeStructures, all already subscribed to above) ───────────────────────
  const uniqueCollectionDays = useMemo(() => new Set(feeRecords.map((r) => r.date.slice(0, 10))).size, [feeRecords]);

  // True SMP / SVK / Additional split for both allotted and paid, plus per-bucket
  // balances (clamped at 0, matching the existing per-student balance convention).
  const dashboardTotals = useMemo(() => {
    const smpAllotted        = allStudentRows.reduce((s, r) => s + (r.smpAllotted ?? 0), 0);
    const svkBaseAllotted    = allStudentRows.reduce((s, r) => s + (r.svkBaseAllotted ?? 0), 0);
    const additionalAllotted = allStudentRows.reduce((s, r) => s + (r.additionalAllotted ?? 0), 0);
    const totalAllotted      = smpAllotted + svkBaseAllotted + additionalAllotted;

    // Paid is decomposed straight from feeRecords (not the combined svkPaidByStudent
    // map above) so SVK and Additional come out as genuinely separate figures.
    let smpPaid = 0, svkPaid = 0, additionalPaid = 0;
    for (const r of feeRecords) {
      smpPaid        += SMP_FEE_HEADS.reduce((t, { key }) => t + r.smp[key], 0);
      svkPaid        += r.svk;
      additionalPaid += r.additionalPaid.reduce((t, h) => t + h.amount, 0);
    }
    const totalPaid = smpPaid + svkPaid + additionalPaid;

    return {
      smpAllotted, svkBaseAllotted, additionalAllotted, totalAllotted,
      smpPaid, svkPaid, additionalPaid, totalPaid,
      smpBalance:        Math.max(0, smpAllotted - smpPaid),
      svkBalance:        Math.max(0, svkBaseAllotted - svkPaid),
      additionalBalance: Math.max(0, additionalAllotted - additionalPaid),
      totalBalance:      Math.max(0, totalAllotted - totalPaid),
    };
  }, [allStudentRows, feeRecords]);

  // Cash vs UPI, reusing the existing getRecordSplit() helper (already used by
  // Bank Remittance / Fee Reg_1) instead of reimplementing mode detection.
  const cashUpiSplit = useMemo(() => {
    let cash = 0, upi = 0;
    for (const r of feeRecords) {
      const s = getRecordSplit(r);
      cash += s.smpCash + s.svkCash + s.addCash;
      upi  += s.smpUpi  + s.svkUpi  + s.addUpi;
    }
    return { cash, upi };
  }, [feeRecords]);

  // Aided vs Unaided collected, filtering the same allStudentRows other tabs use.
  const aidedUnaidedSplit = useMemo(() => {
    let aided = 0, unaided = 0;
    for (const r of allStudentRows) {
      if ((AIDED_COURSES as Course[]).includes(r.student.course))        aided   += r.paid;
      else if ((UNAIDED_COURSES as Course[]).includes(r.student.course)) unaided += r.paid;
    }
    return { aided, unaided };
  }, [allStudentRows]);

  const feeStructureStats = useMemo(() => ({
    count:   feeStructures.length,
    courses: new Set(feeStructures.map((s) => s.course)).size,
    years:   new Set(feeStructures.map((s) => s.year)).size,
  }), [feeStructures]);

  const hubCardContent = useMemo((): Partial<Record<TabId, HubCardContent>> => {
    const t = dashboardTotals;
    const st = (label: string, value: string): HubStat => ({ label, value });
    // Students, Allotted, Paid, Balance columns x SMP/SVK/Additional rows + Total row —
    // same row-header x column-header + totals-row idiom as Dashboard's Admission
    // Type-wise modal. Student count doesn't decompose by fee type, so it's shown only
    // on the Total row and left blank on the per-type rows.
    const feeMatrix: HubMatrix = {
      columns: ['Students', 'Allotted', 'Paid', 'Balance'],
      rowLabels: ['SMP', 'SVK', 'Additional'],
      data: [
        ['—', fmtCompact(t.smpAllotted),        fmtCompact(t.smpPaid),        fmtCompact(t.smpBalance)],
        ['—', fmtCompact(t.svkBaseAllotted),    fmtCompact(t.svkPaid),        fmtCompact(t.svkBalance)],
        ['—', fmtCompact(t.additionalAllotted), fmtCompact(t.additionalPaid), fmtCompact(t.additionalBalance)],
      ],
      totalRow: [String(stats.total), fmtCompact(t.totalAllotted), fmtCompact(t.totalPaid), fmtCompact(t.totalBalance)],
    };
    return {
      statistics:        { headline: `${fmt(t.totalPaid)} Collected`,     matrix: feeMatrix },
      'fee-list':        { headline: `${stats.total} Students`,           matrix: feeMatrix },
      dues:              { headline: `${stats.duesCount} With Dues`,      matrix: feeMatrix },
      'course-year':     { headline: `${stats.total} Students`,           matrix: feeMatrix },
      consolidated:      { headline: `${feeRecords.length} Records`,      matrix: feeMatrix },
      'daily-collections': {
        headline: `${fmt(t.totalPaid)} Collected`,
        rows: [
          st('Cash', fmt(cashUpiSplit.cash)),
          st('UPI', fmt(cashUpiSplit.upi)),
          st('Days', String(uniqueCollectionDays)),
          st('Students', String(stats.total)),
        ],
      },
      'day-summary': {
        headline: `${uniqueCollectionDays} Collection Days`,
        rows: [
          st('Cash', fmt(cashUpiSplit.cash)),
          st('UPI', fmt(cashUpiSplit.upi)),
          st('Total', fmt(t.totalPaid)),
        ],
      },
      'datewise-headwise': {
        headline: `${fmt(t.smpPaid)} SMP Collected`,
        rows: [
          st('Records', String(feeRecords.length)),
          st('Total', fmt(t.totalPaid)),
        ],
      },
      'bank-remittance': {
        headline: `${fmt(t.totalPaid)} To Remit`,
        rows: [
          st('Cash', fmt(cashUpiSplit.cash)),
          st('UPI', fmt(cashUpiSplit.upi)),
          st('Aided', fmt(aidedUnaidedSplit.aided)),
          st('Unaided', fmt(aidedUnaidedSplit.unaided)),
        ],
      },
      'fee-distribution': {
        headline: `${fmt(t.totalPaid)} Distributed`,
        rows: [
          st('Aided', fmt(aidedUnaidedSplit.aided)),
          st('Unaided', fmt(aidedUnaidedSplit.unaided)),
          st('SMP', fmt(t.smpPaid)),
          st('SVK', fmt(t.svkPaid)),
        ],
      },
      'fee-reg-1': {
        headline: `${feeRecords.length} Records`,
        rows: [
          st('SMP', fmt(t.smpPaid)),
          st('SVK', fmt(t.svkPaid)),
          st('Total', fmt(t.totalPaid)),
        ],
      },
      'fee-structure': {
        headline: `${feeStructureStats.count} Combinations`,
        rows: [
          st('Courses', String(feeStructureStats.courses)),
          st('Years', String(feeStructureStats.years)),
        ],
      },
    };
  }, [dashboardTotals, stats, feeRecords.length, uniqueCollectionDays, cashUpiSplit, aidedUnaidedSplit, feeStructureStats]);

  // ── Filtered rows ─────────────────────────────────────────────────────────
  const matchesFieldFilters = useCallback((s: Student) =>
    (aidedFilter !== 'AIDED'   || (AIDED_COURSES as Course[]).includes(s.course)) &&
    (aidedFilter !== 'UNAIDED' || (UNAIDED_COURSES as Course[]).includes(s.course)) &&
    (!courseFilter.length  || courseFilter.includes(s.course)) &&
    (!yearFilter.length    || yearFilter.includes(s.year)) &&
    (!admTypeFilter.length || admTypeFilter.includes(s.admType)) &&
    (!admCatFilter.length  || admCatFilter.includes(s.admCat)),
  [aidedFilter, courseFilter, yearFilter, admTypeFilter, admCatFilter]);

  const filteredRows = useMemo((): StudentFeeRow[] => {
    let rows = allStudentRows.filter((r) => matchesFieldFilters(r.student));
    // Several fee statuses → a student matching any of them is kept.
    if (feeStatusFilter.length) rows = rows.filter((r) => feeStatusFilter.some((st) => matchesFeeStatus(r, st)));
    return rows.slice().sort((a, b) => {
      const y = (YEAR_ORDER[a.student.year] ?? 9) - (YEAR_ORDER[b.student.year] ?? 9);
      if (y !== 0) return y;
      const c = a.student.course.localeCompare(b.student.course);
      if (c !== 0) return c;
      return a.student.studentNameSSLC.localeCompare(b.student.studentNameSSLC);
    });
  }, [allStudentRows, matchesFieldFilters, feeStatusFilter]);

  // Statistics › Discontinued (fee-status filter doesn't apply — they owe nothing).
  const filteredDiscontinued = useMemo(
    () => discontinuedEntries
      .filter((e) => matchesFieldFilters(e.row.student))
      .sort((a, b) => (b.row.paid > 0 ? 1 : 0) - (a.row.paid > 0 ? 1 : 0)
        || (YEAR_ORDER[a.row.student.year] ?? 9) - (YEAR_ORDER[b.row.student.year] ?? 9)
        || a.row.student.course.localeCompare(b.row.student.course)
        || a.row.student.studentNameSSLC.localeCompare(b.row.student.studentNameSSLC)),
    [discontinuedEntries, matchesFieldFilters],
  );

  // ── Filtered fee records (Consolidated tab) ───────────────────────────────
  const filteredFeeRecords = useMemo(() => {
    if (!aidedFilter && !courseFilter.length && !yearFilter.length && !admTypeFilter.length && !admCatFilter.length && !feeStatusFilter.length)
      return feeRecords;
    const ids = new Set(filteredRows.map((r) => r.student.id));
    return feeRecords.filter((r) => ids.has(r.studentId));
  }, [feeRecords, filteredRows, aidedFilter, courseFilter, yearFilter, admTypeFilter, admCatFilter, feeStatusFilter]);

  // ── Records for date-based tabs (all-years toggle aware) ──────────────────
  // When showAllYears is on: use allYearsRecords and filter by record's own fields
  // (can't use student IDs since those students may belong to other academic years).
  // When off: use current-year records via the existing paths.
  const dateTabRecords = showAllYears ? allYearsRecords : feeRecords;

  // Filters a fee-record list by the record's own course/year/type fields (the students
  // may belong to other academic years, so student IDs can't be used).
  const allYearsFieldFiltered = useMemo(() => {
    let records = allYearsRecords;
    if (aidedFilter === 'AIDED')   records = records.filter((r) => (AIDED_COURSES as Course[]).includes(r.course));
    if (aidedFilter === 'UNAIDED') records = records.filter((r) => (UNAIDED_COURSES as Course[]).includes(r.course));
    if (courseFilter.length)  records = records.filter((r) => courseFilter.includes(r.course));
    if (yearFilter.length)    records = records.filter((r) => yearFilter.includes(r.year));
    if (admTypeFilter.length) records = records.filter((r) => admTypeFilter.includes(r.admType));
    if (admCatFilter.length)  records = records.filter((r) => admCatFilter.includes(r.admCat));
    return records;
  }, [allYearsRecords, aidedFilter, courseFilter, yearFilter, admTypeFilter, admCatFilter]);

  const dateTabFilteredRecords = showAllYears ? allYearsFieldFiltered : filteredFeeRecords;

  // Statistics › Previous Year: dues of earlier academic years collected this financial year.
  const priorYearRecords = useMemo(
    () => allYearsFieldFiltered.filter((r) => r.academicYear !== academicYear),
    [allYearsFieldFiltered, academicYear],
  );

  const hasActiveFilters =
    !!aidedFilter || courseFilter.length > 0 || yearFilter.length > 0 || admTypeFilter.length > 0 || admCatFilter.length > 0 || feeStatusFilter.length > 0;

  function clearFilters() {
    setAidedFilter(''); setCourseFilter([]); setYearFilter([]); setAdmTypeFilter([]); setAdmCatFilter([]);
    setFeeStatusFilter([]);
  }

  const loading = settingsLoading || studentsLoading || feeLoading || overridesLoading || (showAllYears && allYearsLoading);

  const activeMeta = activeTab ? TAB_META.find((t) => t.id === activeTab) : undefined;

  const fp: CommonFilterProps = {
    aidedFilter, setAidedFilter,
    courseFilter, setCourseFilter,
    yearFilter, setYearFilter,
    admTypeFilter, setAdmTypeFilter,
    admCatFilter, setAdmCatFilter,
    feeStatusFilter, setFeeStatusFilter,
    stats,
    hasActiveFilters,
    clearFilters,
  };

  return (
    <div
      className="font-wp -m-4 p-4 min-h-[calc(100%+2rem)] h-[calc(100%+2rem)] flex flex-col gap-3 overflow-auto"
      style={{ background: 'linear-gradient(160deg, #F4FBFB 0%, #FCFEFE 45%, #EFF8F8 100%)', animation: 'page-enter 0.22s ease-out' }}
    >
      {/* Page header — eyebrow + title + year chip; inside a report: back pill + report-name title + year toggle */}
      <div className="flex-shrink-0 flex items-center gap-3 min-w-0">
        {activeTab !== null && (
          <button
            onClick={() => setActiveTab(null)}
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-[#CDE7E7] bg-white px-3 py-1.5 text-[11.5px] font-medium text-[#0B6567] hover:border-[#0F8B8D]/40 hover:bg-[#0F8B8D]/[0.06] transition-colors cursor-pointer"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><line x1="19" y1="12" x2="5" y2="12" /><polyline points="12 19 5 12 12 5" /></svg>
            Reports
          </button>
        )}
        <div className="min-w-0">
          <p className="text-[9px] font-medium uppercase tracking-[1px] text-[#8A93A3] leading-none">
            SMP Admissions · Fee Reports{activeMeta ? ` · ${activeMeta.group}` : ''}
          </p>
          <div className="mt-1.5 flex items-center gap-2">
            <h2 className="text-[22px] font-bold leading-none tracking-[-0.3px] truncate" style={{ color: TEAL_INK }}>{activeMeta ? activeMeta.label : 'Fee Reports'}</h2>
            {academicYear && (
              <span className="rounded-full border bg-white px-2.5 py-[4px] text-[10.5px] font-medium leading-none tabular-nums" style={{ borderColor: '#0F8B8D66', color: TEAL_INK }}>
                {academicYear}
              </span>
            )}
          </div>
        </div>
        <div className="flex-1" />
        {activeTab !== null && DATE_TAB_IDS.has(activeTab) && (
          <button
            onClick={() => setShowAllYears((v) => !v)}
            className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11.5px] font-medium transition-colors cursor-pointer ${
              showAllYears
                ? 'bg-[#D97706] border-[#D97706] text-white'
                : 'bg-white border-[#CDE7E7] text-[#5B6371] hover:border-[#0F8B8D]/40 hover:text-[#0B6567]'
            }`}
            title={showAllYears ? 'Showing all payments collected in this financial year (incl. prior-year dues) — click to show current year only' : 'Click to also show prior-year dues collected in this financial year'}
          >
            {showAllYears ? 'Incl. Prior Dues' : 'Current Year Only'}
          </button>
        )}
      </div>

      {/* Content */}
      <div className={activeTab === null ? 'flex flex-col' : 'flex-1 min-h-0 flex flex-col'}>
        {loading ? (
          <PageSpinner />
        ) : !academicYear ? (
          <p className="text-sm text-gray-400 py-8 text-center">No academic year configured.</p>
        ) : activeTab === null ? (
          <ReportHub onSelect={setActiveTab} content={hubCardContent} />
        ) : (
          <div key={activeTab} className="flex-1 min-h-0 flex flex-col" style={{ animation: 'content-enter 0.22s ease-out' }}>
            {activeTab === 'statistics'        && <StatisticsTab       rows={filteredRows}             academicYear={academicYear} fp={fp} priorRecords={priorYearRecords} priorLoading={allYearsLoading} discontinued={filteredDiscontinued} />}
            {activeTab === 'fee-list'          && <FeeListTab          rows={filteredRows}             academicYear={academicYear} fp={fp} />}
            {activeTab === 'dues'              && <DuesTab             rows={filteredRows}             academicYear={academicYear} fp={fp} />}
            {activeTab === 'course-year'       && <CourseYearTab       rows={filteredRows}             academicYear={academicYear} fp={fp} />}
            {activeTab === 'consolidated'      && <ConsolidatedTab     feeRecords={filteredFeeRecords}  academicYear={academicYear} fp={fp} />}
            {activeTab === 'daily-collections' && <DailyCollectionsTab feeRecords={dateTabRecords}          academicYear={academicYear} showAllYears={showAllYears} />}
            {activeTab === 'day-summary'       && <DaySummaryTab       feeRecords={dateTabRecords}          academicYear={academicYear} showAllYears={showAllYears} />}
            {activeTab === 'datewise-headwise' && <DatewiseHeadwiseTab feeRecords={dateTabFilteredRecords}  academicYear={academicYear} fp={fp} showAllYears={showAllYears} />}
            {activeTab === 'additional-fee-receipts' && <AdditionalFeeReceiptsTab feeRecords={dateTabRecords} yearFeeRecords={feeRecords} allStudents={allStudents} feeStructures={feeStructures} overrideByStudent={overrideByStudent} showAllYears={showAllYears} academicYear={academicYear} />}
            {activeTab === 'bank-remittance'   && <BankRemittanceTab   feeRecords={dateTabRecords}          academicYear={academicYear} showAllYears={showAllYears} />}
            {activeTab === 'fee-distribution'  && <FeeDistributionTab  students={allStudents} feeStructures={feeStructures} feeRecords={feeRecords} academicYear={academicYear} />}
            {activeTab === 'wp-fee-distribution' && <WPFeeDistributionTab feeStructures={feeStructures} academicYear={academicYear} />}
            {activeTab === 'budget'            && <BudgetTab           students={allStudents} feeStructures={feeStructures} feeRecords={feeRecords} academicYear={academicYear} />}
            {activeTab === 'fee-reg-1'         && <FeeReg1Tab          feeRecords={dateTabRecords} allStudents={allStudents} showAllYears={showAllYears} academicYear={academicYear} />}
            {activeTab === 'blue-register'     && <BlueRegisterTab     feeRecords={dateTabRecords} allStudents={allStudents} showAllYears={showAllYears} academicYear={academicYear} />}
            {activeTab === 'fee-structure'     && <FeeStructureView />}
          </div>
        )}
      </div>
    </div>
  );
}
