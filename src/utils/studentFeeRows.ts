import type { FeeRecord, FeeStructure, Student, StudentFeeOverride } from '../types';
import { SMP_FEE_HEADS } from '../types';
import type { StudentFeeRow } from './feeReportData';
import type { DiscontinuedEntry } from './feeStatistics';
import { isDiscontinued } from './studentStatus';
import { isFeeNettingRefund } from '../services/refundService';
import type { RefundRecord } from '../services/refundService';

export interface StudentFeeRowInputs {
  students: Student[];
  feeRecords: FeeRecord[];          // records of the academic year (by-year)
  feeStructures: FeeStructure[];
  overrides: StudentFeeOverride[];
  refunds: RefundRecord[];
}

/**
 * Per-student allotted / paid / balance rows — the single source of truth used by
 * Fee Reports (Statistics, Fee List, Dues…) and the Fee Register's Paid Status filter.
 * Override takes precedence over structure per student. Fine allotted is
 * max(base fine, total fine paid) so fine payments never produce a negative balance.
 * Only CONFIRMED students become rows; confirmed-then-left students are returned
 * separately as discontinued entries (never part of dues).
 */
export function buildStudentFeeRows({ students, feeRecords, feeStructures, overrides, refunds }: StudentFeeRowInputs): {
  allStudentRows: StudentFeeRow[];
  discontinuedEntries: DiscontinuedEntry[];
} {
  // SNQ refunds — netted against SMP paid so a refunded student shows 0 due.
  const refundedByStudent = new Map<string, number>();
  for (const r of refunds.filter(isFeeNettingRefund)) refundedByStudent.set(r.studentId, (refundedByStudent.get(r.studentId) ?? 0) + r.refundAmount);

  const overrideByStudent = new Map(overrides.map((o) => [o.studentId, o]));

  // ── Allotted maps (split SMP / SVK) ──────────────────────────────────────
  const smpAllottedNoFineByKey  = new Map<string, number>();
  const structureFineByKey      = new Map<string, number>();
  const svkAllottedByKey        = new Map<string, number>();
  const svkBaseAllottedByKey    = new Map<string, number>();
  const additionalAllottedByKey = new Map<string, number>();
  for (const s of feeStructures) {
    const key = `${s.course}__${s.year}__${s.admType}__${s.admCat}`;
    const additionalSum = s.additionalHeads.reduce((t, h) => t + h.amount, 0);
    smpAllottedNoFineByKey.set(key, SMP_FEE_HEADS.reduce((t, { key: k }) => t + (k === 'fine' ? 0 : s.smp[k]), 0));
    structureFineByKey.set(key, s.smp.fine);
    svkAllottedByKey.set(key, s.svk + additionalSum);
    svkBaseAllottedByKey.set(key, s.svk);
    additionalAllottedByKey.set(key, additionalSum);
  }

  // ── Paid maps (split SMP / SVK) + fine paid per student ──────────────────
  const smpPaidByStudent        = new Map<string, number>();
  const svkPaidByStudent        = new Map<string, number>();
  const svkBasePaidByStudent    = new Map<string, number>();
  const additionalPaidByStudent = new Map<string, number>();
  const finePaidByStudent       = new Map<string, number>();
  for (const r of feeRecords) {
    const smpTotal = SMP_FEE_HEADS.reduce((t, { key }) => t + r.smp[key], 0);
    const addlTotal = r.additionalPaid.reduce((t, h) => t + h.amount, 0);
    smpPaidByStudent.set(r.studentId,        (smpPaidByStudent.get(r.studentId)        ?? 0) + smpTotal);
    svkPaidByStudent.set(r.studentId,        (svkPaidByStudent.get(r.studentId)        ?? 0) + r.svk + addlTotal);
    svkBasePaidByStudent.set(r.studentId,    (svkBasePaidByStudent.get(r.studentId)    ?? 0) + r.svk);
    additionalPaidByStudent.set(r.studentId, (additionalPaidByStudent.get(r.studentId) ?? 0) + addlTotal);
    finePaidByStudent.set(r.studentId,       (finePaidByStudent.get(r.studentId)       ?? 0) + r.smp.fine);
  }

  // netRefunds=false keeps paid amounts gross (used for discontinued students, whose refunds
  // are reported separately as Refunded / Retained).
  const toRow = (s: Student, netRefunds: boolean): StudentFeeRow => {
    const override = overrideByStudent.get(s.id);
    const key      = `${s.course}__${s.year}__${s.admType}__${s.admCat}`;
    const finePaid = finePaidByStudent.get(s.id) ?? 0;

    let smpAllotted: number | null;
    let svkAllotted: number | null;
    let svkBaseAllotted: number | null;
    let additionalAllotted: number | null;

    if (override) {
      const effFine   = Math.max(override.smp.fine, finePaid);
      const smpNoFine = SMP_FEE_HEADS.reduce((t, { key: k }) => t + (k === 'fine' ? 0 : override.smp[k]), 0);
      smpAllotted = smpNoFine + effFine;
      additionalAllotted = override.additionalHeads.reduce((t, h) => t + h.amount, 0);
      svkBaseAllotted = override.svk;
      svkAllotted = svkBaseAllotted + additionalAllotted;
    } else {
      const smpNoFine  = smpAllottedNoFineByKey.has(key) ? smpAllottedNoFineByKey.get(key)! : null;
      const effFine    = Math.max(structureFineByKey.get(key) ?? 0, finePaid);
      smpAllotted = smpNoFine !== null ? smpNoFine + effFine : null;
      svkAllotted = svkAllottedByKey.has(key) ? svkAllottedByKey.get(key)! : null;
      svkBaseAllotted = svkBaseAllottedByKey.has(key) ? svkBaseAllottedByKey.get(key)! : null;
      additionalAllotted = additionalAllottedByKey.has(key) ? additionalAllottedByKey.get(key)! : null;
    }

    const allotted    = smpAllotted !== null ? (smpAllotted + (svkAllotted ?? 0)) : null;
    const refunded    = netRefunds ? (refundedByStudent.get(s.id) ?? 0) : 0;
    const smpPaid     = Math.max(0, (smpPaidByStudent.get(s.id) ?? 0) - refunded);
    const svkPaid     = svkPaidByStudent.get(s.id) ?? 0;
    const svkBasePaid = svkBasePaidByStudent.get(s.id) ?? 0;
    const additionalPaidAmt = additionalPaidByStudent.get(s.id) ?? 0;
    const paid        = smpPaid + svkPaid;
    // Balances clamped at 0: a student who paid more than currently allotted is fully
    // settled, not "negative due" — and must never subtract from a cohort's balance.
    const smpBalance  = smpAllotted !== null ? Math.max(0, smpAllotted - smpPaid) : null;
    const svkBalance  = svkAllotted !== null ? Math.max(0, svkAllotted - svkPaid) : null;
    const balance     = allotted    !== null ? Math.max(0, allotted    - paid)    : null;
    const svkBaseBalance    = svkBaseAllotted    !== null ? Math.max(0, svkBaseAllotted    - svkBasePaid)       : null;
    const additionalBalance = additionalAllotted !== null ? Math.max(0, additionalAllotted - additionalPaidAmt) : null;
    return {
      student: s, smpAllotted, svkAllotted, allotted, smpPaid, svkPaid, paid, smpBalance, svkBalance, balance,
      svkBaseAllotted, additionalAllotted,
      svkBasePaid, additionalPaid: additionalPaidAmt, svkBaseBalance, additionalBalance,
    };
  };

  return {
    allStudentRows: students.filter((s) => s.admissionStatus?.trim() === 'CONFIRMED').map((s) => toRow(s, true)),
    // Seats cancelled before joining (no flag, no fee paid) are left out.
    discontinuedEntries: students
      .filter((s) => s.admissionStatus?.trim() === 'CANCELLED')
      .map((s): DiscontinuedEntry => ({ row: toRow(s, false), refunded: refundedByStudent.get(s.id) ?? 0 }))
      .filter((e) => isDiscontinued(e.row.student, e.row.paid)),
  };
}
