import { useEffect, useMemo, useState } from 'react';
import type { AcademicYear, FeeStructure } from '../types';
import { useStudents } from './useStudents';
import { useFeeRecords } from './useFeeRecords';
import { useFeeOverrides } from './useFeeOverrides';
import { useRefundRecords } from './useRefundRecords';
import { getFeeStructuresByAcademicYear, peekFeeStructures } from '../services/feeStructureService';
import { buildStudentFeeRows } from '../utils/studentFeeRows';

/** Per-student allotted / paid / balance for a year (same maths as Fee Reports).
 *  All sources are shared cache-first listeners, so using this alongside other
 *  pages adds no extra Firestore reads. Pass null to stay idle. */
export function useStudentFeeRows(academicYear: AcademicYear | null) {
  const { students, loading: studentsLoading } = useStudents(academicYear);
  const { records, loading: recordsLoading } = useFeeRecords(academicYear);
  const { overrides, loading: overridesLoading } = useFeeOverrides(academicYear);
  const { refunds } = useRefundRecords(academicYear);
  // Structures tagged with the year they belong to: a year switch shows that year's
  // cached copy immediately (no effect-driven reset), then the fetch replaces it.
  const [loaded, setLoaded] = useState<{ year: AcademicYear | null; list: FeeStructure[] }>(
    () => ({ year: academicYear, list: peekFeeStructures(academicYear) }),
  );
  if (loaded.year !== academicYear) setLoaded({ year: academicYear, list: peekFeeStructures(academicYear) });
  const feeStructures = loaded.list;

  useEffect(() => {
    if (!academicYear) return;
    let cancelled = false;
    getFeeStructuresByAcademicYear(academicYear)
      .then((list) => { if (!cancelled) setLoaded({ year: academicYear, list }); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [academicYear]);

  const built = useMemo(
    () => buildStudentFeeRows({ students, feeRecords: records, feeStructures, overrides, refunds }),
    [students, records, feeStructures, overrides, refunds],
  );

  return {
    rows: built.allStudentRows,
    discontinuedEntries: built.discontinuedEntries,
    students,
    loading: studentsLoading || recordsLoading || overridesLoading,
  };
}
