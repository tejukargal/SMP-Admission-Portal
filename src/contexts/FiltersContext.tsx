import { createContext, useContext, useState, type ReactNode } from 'react';
import { getCachedSettings } from '../services/settingsService';
import { useSettings } from './SettingsContext';
import type { Course, Year, Gender, AcademicYear, AdmType, AdmCat, Category } from '../types';

const PAGE_SIZE = 100;

interface DashboardFilters {
  searchTerm: string;
  academicYearFilter: AcademicYear | '';
  courseFilter: Course | '';
  yearFilter: Year | '';
  genderFilter: Gender | '';
  categoryFilter: Category | '';
  admTypeFilter: AdmType | '';
  admCatFilter: AdmCat | '';
  admStatusFilter: string;
  visibleCount: number;
}

interface StudentsFilters {
  searchTerm: string;
  courseFilter: Course[];
  yearFilter: Year[];
  genderFilter: Gender[];
  categoryFilter: Category[];
  admTypeFilter: AdmType[];
  admCatFilter: AdmCat[];
  /** ANS chip: only students with any ANS semester tag. */
  ansOnly: boolean;
  /** ANS semesters ('1'..'6'), OR-ed; non-empty implies ANS-only. */
  ansSemFilter: string[];
  /** TC chip: only students with a Transfer Certificate issued. */
  tcOnly: boolean;
  admStatusFilter: string;
  visibleCount: number;
}

// WP Students page (/wp-students) — same shape as StudentsFilters minus
// admTypeFilter, since every WP row is admType EXTERNAL by definition.
interface WPFilters {
  searchTerm: string;
  courseFilter: Course[];
  yearFilter: Year[];
  genderFilter: Gender[];
  categoryFilter: Category[];
  admCatFilter: AdmCat[];
  visibleCount: number;
}

interface FiltersContextValue {
  dashboardFilters: DashboardFilters;
  setDashboardFilters: (filters: Partial<DashboardFilters>) => void;
  clearDashboardFilters: () => void;
  studentsFilters: StudentsFilters;
  setStudentsFilters: (filters: Partial<StudentsFilters>) => void;
  clearStudentsFilters: () => void;
  wpFilters: WPFilters;
  setWpFilters: (filters: Partial<WPFilters>) => void;
  clearWpFilters: () => void;
}

const defaultDashboard: DashboardFilters = {
  searchTerm: '',
  academicYearFilter: '',
  courseFilter: '',
  yearFilter: '',
  genderFilter: '',
  categoryFilter: '',
  admTypeFilter: '',
  admCatFilter: '',
  admStatusFilter: '',
  visibleCount: PAGE_SIZE,
};

const defaultStudents: StudentsFilters = {
  searchTerm: '',
  courseFilter: [],
  yearFilter: [],
  genderFilter: [],
  categoryFilter: [],
  admTypeFilter: [],
  admCatFilter: [],
  ansOnly: false,
  ansSemFilter: [],
  tcOnly: false,
  admStatusFilter: '',
  visibleCount: PAGE_SIZE,
};

const defaultWp: WPFilters = {
  searchTerm: '',
  courseFilter: [],
  yearFilter: [],
  genderFilter: [],
  categoryFilter: [],
  admCatFilter: [],
  visibleCount: PAGE_SIZE,
};

const FiltersContext = createContext<FiltersContextValue | null>(null);

export function FiltersProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();

  // Initialise academic year synchronously from the settings cache so the
  // Dashboard never starts with an empty year filter on return visits.
  const [dashboardFilters, setDashboard] = useState<DashboardFilters>(() => ({
    ...defaultDashboard,
    academicYearFilter: (getCachedSettings()?.currentAcademicYear ?? '') as AcademicYear | '',
  }));
  const [studentsFilters, setStudents] = useState<StudentsFilters>(defaultStudents);
  const [wpFilters, setWp] = useState<WPFilters>(defaultWp);

  // When settings load, apply the current academic year if no year filter has
  // been selected yet. When the current academic year itself changes (e.g.
  // 2026-27 → 2024-25 in Settings), switch the Dashboard to the new year —
  // otherwise it keeps showing the previous year's statistics.
  const currentAcademicYear = settings?.currentAcademicYear;
  const [appliedYear, setAppliedYear] = useState<AcademicYear | undefined>(currentAcademicYear);
  if (currentAcademicYear && currentAcademicYear !== appliedYear) {
    const yearChanged = appliedYear !== undefined;
    setAppliedYear(currentAcademicYear);
    setDashboard((prev) =>
      prev.academicYearFilter && !yearChanged
        ? prev
        : { ...prev, academicYearFilter: currentAcademicYear }
    );
  }

  function setDashboardFilters(patch: Partial<DashboardFilters>) {
    setDashboard((prev) => ({ ...prev, ...patch }));
  }

  function clearDashboardFilters() {
    setDashboard({ ...defaultDashboard, academicYearFilter: currentAcademicYear ?? '' });
  }

  function setStudentsFilters(patch: Partial<StudentsFilters>) {
    setStudents((prev) => ({ ...prev, ...patch }));
  }

  function clearStudentsFilters() {
    setStudents(defaultStudents);
  }

  function setWpFilters(patch: Partial<WPFilters>) {
    setWp((prev) => ({ ...prev, ...patch }));
  }

  function clearWpFilters() {
    setWp(defaultWp);
  }

  return (
    <FiltersContext.Provider
      value={{
        dashboardFilters,
        setDashboardFilters,
        clearDashboardFilters,
        studentsFilters,
        setStudentsFilters,
        clearStudentsFilters,
        wpFilters,
        setWpFilters,
        clearWpFilters,
      }}
    >
      {children}
    </FiltersContext.Provider>
  );
}

export function useFilters() {
  const ctx = useContext(FiltersContext);
  if (!ctx) throw new Error('useFilters must be used within FiltersProvider');
  return ctx;
}
