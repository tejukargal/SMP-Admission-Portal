import { useState, useMemo, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useResults } from '../hooks/useResults';
import { useAuth } from '../contexts/AuthContext';
import { FilterDropdown } from '../components/common/FilterDropdown';
import { ResultDetailModal } from '../components/results/ResultDetailModal';
import { statusColor } from '../components/results/resultUi';
import { PageSpinner } from '../components/common/PageSpinner';
import { backfillSessionFields, setSessionPublished } from '../services/resultService';
import {
  listSessions, buildSessionRows, sessionStats, toppers, buildStandings, backlogRows, isClear, docSessionSlug, dedupeResults,
  type SessionRow, type StudentStanding, type BacklogRow, type ResultStatus,
} from '../utils/resultStanding';
import { exportSessionResults, exportStandings, exportBacklogs } from '../utils/resultExports';
import type { Course } from '../types';

const PAGE_SIZE = 100;
const COURSES: Course[] = ['CE', 'ME', 'EC', 'CS', 'EE'];
type Tab = 'session' | 'students' | 'backlogs';

// ── Design tokens — student-portal look, plum / berry ───────────────────────
const PLUM = '#9333EA';
const PLUM_INK = '#6B21A8';
const MINT = '#0FA968';
const CORAL = '#E11D48';
const AMBER = '#D97706';
const SKY = '#0284C7';
const FALLBACK_COLOR = '#8A93A3';
const DEPT_DOT: Record<string, string> = {
  CE: '#3B82F6', ME: '#10B981', CS: '#8B5CF6', EC: '#F97316', EE: '#EF4444',
};
const DEPT_HUE: Record<string, number> = { CE: 217, ME: 160, EC: 25, CS: 258, EE: 0 };

/** Accent colour deepened for use as text on a light background. */
const inkOf = (c: string) => `color-mix(in srgb, ${c} 72%, #000)`;

// Outline chip: white fill + tinted hairline and ink; solid colour when selected.
function chipStyle(color: string, selected: boolean): React.CSSProperties {
  return selected
    ? { background: color, borderColor: color, color: '#fff', boxShadow: `0 2px 8px ${color}40` }
    : { background: '#fff', borderColor: `${color}73`, color: inkOf(color) };
}

const OUTLINE_PILL_BTN =
  'shrink-0 inline-flex items-center gap-1.5 rounded-full border border-[#E9D8F7] bg-white px-3 py-1.5 text-[11.5px] font-medium text-[#262B35] hover:border-[#9333EA]/40 hover:bg-[#9333EA]/[0.06] hover:text-[#6B21A8] focus:outline-none focus:ring-2 focus:ring-[#9333EA]/30 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap';
// Header band colours are mirrored in index.css (.scroll-results) for the scrollbar gutter.
const TH =
  'h-9 px-3 py-0 align-middle text-[9.5px] font-medium uppercase tracking-[0.6px] whitespace-nowrap bg-[#F2E8FC] border-b border-[#DDC7F3] text-[#6B21A8]';
const TD = 'px-3 py-2 whitespace-nowrap text-[11.5px] font-medium';
const NUM = 'text-black tabular-nums';

/** Department ring monogram — pastel gradient in the department's hue with a thin ring. */
function RingAvatar({ name, course }: { name: string; course: string }) {
  const h = DEPT_HUE[course] ?? 275;
  const ring = DEPT_DOT[course] ?? FALLBACK_COLOR;
  return (
    <span
      className="w-[22px] h-[22px] rounded-full flex items-center justify-center shrink-0 text-[9.5px] font-medium tracking-[0.3px]"
      style={{
        background: `linear-gradient(135deg, hsl(${h - 6} 85% 88%), hsl(${h + 8} 85% 74%))`,
        color: `hsl(${h} 70% 22%)`,
        boxShadow: `0 0 0 1px #fff, 0 0 0 2px ${ring}80`,
      }}
      title={course}
    >
      {(name || '?').charAt(0)}
    </span>
  );
}

/** Compact thin-line pill: accent-tinted fill, border and ink text. */
function LinePill({ value, color, minWidth, title }: { value?: React.ReactNode; color?: string; minWidth?: number; title?: string }) {
  if (value === undefined || value === null || value === '') return <span className="text-[#C4C8D0] text-[10px]">—</span>;
  const c = color ?? FALLBACK_COLOR;
  return (
    <span
      title={title}
      className="inline-flex items-center justify-center rounded-full border px-[7px] py-[4.5px] text-[10.5px] font-medium leading-none whitespace-nowrap"
      style={{ background: `${c}14`, borderColor: `${c}73`, color: inkOf(c), minWidth }}
    >
      {value}
    </span>
  );
}

function EmptyState({ title, tone = 'muted' }: { title: string; tone?: 'muted' | 'error' }) {
  const isError = tone === 'error';
  const c = isError ? CORAL : PLUM;
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 py-14 text-center px-6" style={{ animation: 'content-enter 0.26s ease-out' }}>
      <div className="w-14 h-14 rounded-2xl border flex items-center justify-center" style={{ borderColor: `${c}33`, background: `${c}0D`, color: c }}>
        {isError ? (
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        ) : (
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="6"/><path d="M15.5 13.5L17 22l-5-3-5 3 1.5-8.5"/></svg>
        )}
      </div>
      <p className="text-[14px] font-medium max-w-md" style={{ color: isError ? inkOf(c) : '#5B6371' }}>{title}</p>
    </div>
  );
}

function AnimNum({ value }: { value: number | string }) {
  return (
    <span key={value} className="font-medium tabular-nums" style={{ display: 'inline-block', animation: 'stat-pop 0.28s ease-out' }}>
      {value}
    </span>
  );
}

/** Clickable KPI tile; filters the table when selected. */
function KpiTile({ label, value, sub, color, selected, onClick, title }: {
  label: string; value: number | string; sub?: string; color: string; selected?: boolean; onClick?: () => void; title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`shrink-0 min-w-[96px] rounded-xl border px-3 py-1.5 text-left transition-all duration-150 active:scale-[0.98] ${onClick ? 'cursor-pointer hover:brightness-[0.98]' : 'cursor-default'}`}
      style={selected
        ? { background: color, borderColor: color, color: '#fff', boxShadow: `0 3px 10px ${color}40` }
        : { background: `linear-gradient(135deg, ${color}14, #fff)`, borderColor: `${color}55`, color: inkOf(color) }}
    >
      <div className="text-[8.5px] font-medium uppercase tracking-[0.6px] leading-tight opacity-90">{label}</div>
      <div className="text-[17px] font-semibold leading-tight"><AnimNum value={value} /></div>
      {sub && <div className="text-[9.5px] font-medium leading-tight opacity-80">{sub}</div>}
    </button>
  );
}

function ChipButton({ label, count, color, selected, dimmed, onClick, title }: {
  label: string; count?: React.ReactNode; color: string; selected: boolean; dimmed?: boolean; onClick: () => void; title?: string;
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-3 py-[6px] text-[11px] font-medium whitespace-nowrap transition-all duration-150 cursor-pointer active:scale-[0.97] hover:brightness-[0.97] ${dimmed && !selected ? 'opacity-[0.5] hover:opacity-100' : ''}`}
      style={chipStyle(color, selected)}
    >
      {!selected && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: color }} />}
      <span>{label}</span>
      {count !== undefined && <span className="tabular-nums">{count}</span>}
    </button>
  );
}

function ViewButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="inline-flex items-center justify-center gap-1 rounded-[7px] border border-[#9333EA]/45 bg-white px-2.5 py-[6px] text-[11px] font-medium leading-none text-[#6B21A8] transition-[background-color,box-shadow] duration-150 hover:bg-[#9333EA]/[0.08] hover:shadow-[0_2px_8px_rgba(18,20,26,0.06)] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#9333EA]/30"
    >
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
      View
    </button>
  );
}

function NameCell({ name, course, lateral, remark }: { name: string; course: string; lateral?: boolean; remark?: string }) {
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <RingAvatar name={name} course={course} />
      <span className="text-[12.5px] font-medium text-[#6B21A8]">{name || <span className="text-[#8A93A3] italic">name not printed</span>}</span>
      {lateral && <LinePill value="Lateral" color={AMBER} title="Lateral entry — joined in Sem III (# on the ledger)" />}
      {remark && <LinePill value="Withheld" color={AMBER} title={remark} />}
    </div>
  );
}

function CreditsBar({ earned, applied }: { earned: number; applied: number }) {
  const pct = applied > 0 ? Math.min(100, Math.round((earned / applied) * 100)) : 0;
  const c = pct >= 100 ? MINT : pct >= 75 ? AMBER : CORAL;
  return (
    <div className="flex items-center gap-2 min-w-[120px]">
      <div className="h-1.5 flex-1 rounded-full bg-[#F1E8FA] overflow-hidden">
        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: c }} />
      </div>
      <span className={`text-[11px] ${NUM}`}>{earned}/{applied}</span>
    </div>
  );
}

function TableShell({ head, children, footer }: { head: React.ReactNode; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <div className="flex-1 min-h-0 bg-white rounded-2xl border border-[#E9D8F7] overflow-hidden flex flex-col transition-shadow duration-200 hover:shadow-[0_4px_16px_rgba(59,7,100,0.06)]">
      <div className="scroll-results flex-1 min-h-0 overflow-auto">
        <table className="w-full text-xs border-separate border-spacing-0">
          <thead className="sticky top-0 z-10"><tr>{head}</tr></thead>
          <tbody className="[&>tr:not(:first-child)>td]:border-t [&>tr:not(:first-child)>td]:border-t-[#F1E8FA]">{children}</tbody>
        </table>
      </div>
      <div className="flex-shrink-0 px-4 py-2 border-t border-[#E9D8F7] bg-[#FAF6FE] text-[11px] font-medium text-[#8A93A3]">{footer}</div>
    </div>
  );
}

function LoadMoreRow({ colSpan, remaining, onClick }: { colSpan: number; remaining: number; onClick: () => void }) {
  if (remaining <= 0) return null;
  return (
    <tr>
      <td colSpan={colSpan} className="px-4 py-3 text-center">
        <button className={OUTLINE_PILL_BTN} onClick={onClick}>Load more ({remaining} remaining)</button>
      </td>
    </tr>
  );
}

const STATUS_FILTER_OPTIONS: ResultStatus[] = ['Distinction', 'First Class', 'Second Class', 'Pass', 'Credits pending', 'Withheld', 'Bridge only'];
type SessionKpi = '' | 'cleared' | 'allClear' | 'pending' | 'Distinction' | 'First Class' | 'Second Class' | 'Withheld';

export function Results() {
  const navigate = useNavigate();
  const { role } = useAuth();
  const isAdmin = role === 'admin';
  const { results: storedResults, loading, error, refetch } = useResults();
  const rawResults = useMemo(() => dedupeResults(storedResults), [storedResults]);

  const [tab, setTab] = useState<Tab>('session');
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [courseFilter, setCourseFilter] = useState<Course | ''>('');
  const [sessionSlug, setSessionSlug] = useState('');
  const [kpi, setKpi] = useState<SessionKpi>('');
  const [semFilter, setSemFilter] = useState('');
  const [sessionView, setSessionView] = useState<'list' | 'toppers'>('list');
  const [batchFilter, setBatchFilter] = useState('');
  const [standingFilter, setStandingFilter] = useState<ResultStatus | ''>('');
  const [paperFilter, setPaperFilter] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [detailReg, setDetailReg] = useState<string | null>(null);
  const [busy, setBusy] = useState<'' | 'publish' | 'export'>('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  // One-off upgrade of docs imported before sessions were tracked (adds
  // sessionSlug / sessionKey / published:false). Admin-only, runs once per load.
  const backfillTried = useRef(false);
  useEffect(() => {
    if (!isAdmin || loading || backfillTried.current || storedResults.length === 0) return;
    backfillTried.current = true;
    backfillSessionFields(storedResults)
      .then((n) => { if (n > 0) refetch(); })
      .catch(() => { /* non-fatal: values are derived on read anyway */ });
  }, [isAdmin, loading, storedResults, refetch]);

  // ── Derived data ──────────────────────────────────────────────────────────
  const sessions = useMemo(() => listSessions(rawResults), [rawResults]);
  const activeSession = sessions.find((s) => s.slug === sessionSlug) ?? sessions[0];
  const standings = useMemo(() => buildStandings(rawResults), [rawResults]);
  const standingByReg = useMemo(() => new Map(standings.map((s) => [s.regNumber, s])), [standings]);
  const sessionRows = useMemo(
    () => (activeSession ? buildSessionRows(rawResults, activeSession.slug) : []),
    [rawResults, activeSession],
  );
  const allBacklogs = useMemo(() => backlogRows(standings), [standings]);

  const q = debouncedSearch.trim().toUpperCase();

  // Session tab — course scope first (drives the KPI numbers), then KPI / sem / search.
  const sessionScoped = useMemo(
    () => sessionRows.filter((r) => !courseFilter || r.course === courseFilter),
    [sessionRows, courseFilter],
  );
  const stats = useMemo(() => sessionStats(sessionScoped), [sessionScoped]);
  const tops = useMemo(() => toppers(sessionScoped), [sessionScoped]);
  const sessionFiltered = useMemo(() => sessionScoped.filter((r) => {
    if (semFilter && r.currentSem !== Number(semFilter)) return false;
    if (kpi === 'cleared' && !(r.failed === 0 && r.passed > 0)) return false;
    if (kpi === 'allClear' && !isClear(r.status)) return false;
    if (kpi === 'pending' && r.status !== 'Credits pending') return false;
    if ((kpi === 'Distinction' || kpi === 'First Class' || kpi === 'Second Class' || kpi === 'Withheld') && r.status !== kpi) return false;
    return matchesSearch(q, r.regNumber, r.studentName);
  }), [sessionScoped, semFilter, kpi, q]);

  const courseSessionStats = useMemo(() => {
    const out: Record<string, { n: number; pct: number | null }> = {};
    for (const c of COURSES) {
      const s = sessionStats(sessionRows.filter((r) => r.course === c));
      out[c] = { n: s.appeared, pct: s.passPercent };
    }
    return out;
  }, [sessionRows]);

  // Students tab
  const batchOptions = useMemo(() => {
    const set = new Set<number>();
    for (const s of standings) if (s.batch) set.add(s.batch);
    return Array.from(set).sort((a, b) => b - a).map(String);
  }, [standings]);
  const studentsFiltered = useMemo(() => standings.filter((s) => {
    if (courseFilter && s.course !== courseFilter) return false;
    if (batchFilter && String(s.batch) !== batchFilter) return false;
    if (semFilter && s.currentSem !== Number(semFilter)) return false;
    if (standingFilter && s.status !== standingFilter) return false;
    return matchesSearch(q, s.regNumber, s.studentName);
  }), [standings, courseFilter, batchFilter, semFilter, standingFilter, q]);
  const standingCounts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const s of standings) {
      if (courseFilter && s.course !== courseFilter) continue;
      if (batchFilter && String(s.batch) !== batchFilter) continue;
      out[s.status] = (out[s.status] ?? 0) + 1;
    }
    return out;
  }, [standings, courseFilter, batchFilter]);

  // Backlogs tab
  const backlogScoped = useMemo(() => allBacklogs.filter((b) => {
    if (courseFilter && b.course !== courseFilter) return false;
    if (batchFilter && String(b.batch) !== batchFilter) return false;
    if (semFilter && b.sem !== Number(semFilter)) return false;
    return true;
  }), [allBacklogs, courseFilter, batchFilter, semFilter]);
  const paperCounts = useMemo(() => {
    const m = new Map<string, { code: string; subject: string; n: number }>();
    for (const b of backlogScoped) {
      const e = m.get(b.code);
      if (e) e.n++;
      else m.set(b.code, { code: b.code, subject: b.subject, n: 1 });
    }
    return Array.from(m.values()).sort((a, b) => b.n - a.n || a.code.localeCompare(b.code));
  }, [backlogScoped]);
  const backlogFiltered = useMemo(() => backlogScoped.filter((b) => {
    if (paperFilter && b.code !== paperFilter) return false;
    return matchesSearch(q, b.regNumber, b.studentName);
  }), [backlogScoped, paperFilter, q]);
  const backlogStudents = useMemo(() => new Set(backlogFiltered.map((b) => b.regNumber)).size, [backlogFiltered]);

  const currentList: unknown[] = tab === 'session' ? sessionFiltered : tab === 'students' ? studentsFiltered : backlogFiltered;
  useEffect(() => { setVisibleCount(PAGE_SIZE); }, [tab, currentList.length, sessionSlug]);

  const hasActiveFilters = !!searchTerm || !!courseFilter || !!semFilter || !!kpi || !!batchFilter || !!standingFilter || !!paperFilter;
  function clearFilters() {
    setSearchTerm(''); setDebouncedSearch(''); setCourseFilter(''); setSemFilter('');
    setKpi(''); setBatchFilter(''); setStandingFilter(''); setPaperFilter('');
  }

  function filtersLine(): string {
    const parts: string[] = [];
    if (courseFilter) parts.push(`Course: ${courseFilter}`);
    if (semFilter) parts.push(`Sem: ${semFilter}`);
    if (tab === 'session' && kpi) parts.push(`Show: ${kpi === 'cleared' ? 'Cleared this exam' : kpi === 'allClear' ? 'All clear' : kpi === 'pending' ? 'Credits pending' : kpi}`);
    if (tab !== 'session' && batchFilter) parts.push(`Batch: ${batchFilter}`);
    if (tab === 'students' && standingFilter) parts.push(`Standing: ${standingFilter}`);
    if (tab === 'backlogs' && paperFilter) parts.push(`Paper: ${paperFilter}`);
    if (q) parts.push(`Search: ${q}`);
    return parts.join(' · ');
  }

  async function handleExport() {
    setBusy('export');
    try {
      if (tab === 'session' && activeSession) await exportSessionResults(activeSession.label, sessionFiltered, tops, filtersLine());
      else if (tab === 'students') await exportStandings(studentsFiltered, filtersLine());
      else await exportBacklogs(backlogFiltered, filtersLine());
    } finally {
      setBusy('');
    }
  }

  const sessionPublishedAll = !!activeSession && activeSession.publishedCount === activeSession.docCount;
  const sessionPublishedSome = !!activeSession && activeSession.publishedCount > 0 && !sessionPublishedAll;
  async function handlePublish(publish: boolean) {
    if (!activeSession) return;
    // All stored docs of the session (incl. superseded copies) so the flag is consistent.
    const docs = storedResults.filter((d) => docSessionSlug(d) === activeSession.slug);
    const msg = publish
      ? `Publish ${activeSession.label} results of ${activeSession.studentCount} students? Students will be able to see their own result for this session.`
      : `Hide ${activeSession.label} results from students again?`;
    if (!window.confirm(msg)) return;
    setBusy('publish');
    try {
      await setSessionPublished(docs, publish);
      setNotice(publish ? `${activeSession.label} is now visible to students.` : `${activeSession.label} is hidden from students.`);
      refetch();
    } catch (err) {
      setNotice(err instanceof Error ? `Could not update: ${err.message}` : 'Could not update publish state.');
    } finally {
      setBusy('');
    }
  }

  const detailStanding: StudentStanding | null = detailReg ? standingByReg.get(detailReg) ?? null : null;

  if (loading) return <PageSpinner />;

  const semOptions = ['1', '2', '3', '4', '5', '6'].map((s) => ({ value: s, label: `Sem ${s}` }));
  const tabDefs: { key: Tab; label: string; count: number }[] = [
    { key: 'session', label: 'Exam Session', count: sessionRows.length },
    { key: 'students', label: 'Students', count: standings.length },
    { key: 'backlogs', label: 'Backlogs', count: allBacklogs.length },
  ];

  return (
    <>
      <div
        className="font-wp -m-4 p-4 h-[calc(100%+2rem)] flex flex-col gap-3"
        style={{ background: 'linear-gradient(160deg, #FAF6FE 0%, #FDFCFF 45%, #F6F0FD 100%)', animation: 'page-enter 0.22s ease-out' }}
      >
        {/* Page header + tabs */}
        <div className="flex-shrink-0 flex items-center gap-4 min-w-0">
          <div className="shrink-0">
            <p className="text-[9px] font-medium uppercase tracking-[1px] text-[#8A93A3] leading-none">SMP Admissions · Results</p>
            <h2 className="mt-1.5 text-[22px] font-bold text-[#6B21A8] leading-none tracking-[-0.3px]">Results</h2>
          </div>
          <span className="w-px h-8 bg-[#E9D8F7] shrink-0 self-center" />
          <div className="inline-flex items-center gap-1 rounded-full border border-[#E9D8F7] bg-white p-1">
            {tabDefs.map((t) => {
              const sel = tab === t.key;
              return (
                <button
                  key={t.key}
                  onClick={() => { setTab(t.key); setKpi(''); setStandingFilter(''); setPaperFilter(''); }}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-all cursor-pointer ${sel ? 'text-white' : 'text-[#6B21A8] hover:bg-[#F6EEFD]'}`}
                  style={sel ? { background: `linear-gradient(135deg, ${PLUM}, ${PLUM_INK})`, boxShadow: `0 2px 8px ${PLUM}40` } : undefined}
                >
                  {t.label}
                  <span className={`tabular-nums text-[10.5px] ${sel ? 'text-white/85' : 'text-[#8E5BC0]'}`}>{t.count}</span>
                </button>
              );
            })}
          </div>

          {isAdmin && (
            <button
              onClick={() => void navigate('/settings?tab=import-results')}
              className="ml-auto shrink-0 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-medium text-white hover:brightness-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#9333EA]/40 focus-visible:ring-offset-2 cursor-pointer transition-[filter]"
              style={{ background: `linear-gradient(135deg, ${PLUM}, ${PLUM_INK})`, boxShadow: `0 3px 10px ${PLUM}40` }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
              Import Results
            </button>
          )}
        </div>

        {/* Toolbar card — search + filters */}
        <div className="flex-shrink-0 rounded-2xl border border-[#E9D8F7] bg-white overflow-hidden transition-shadow duration-200 hover:shadow-[0_4px_16px_rgba(59,7,100,0.05)]">
          <div className="flex items-center gap-2 px-2.5 py-2">
            <div className="relative shrink-0 w-52">
              <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#6B21A8] pointer-events-none" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
                <circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>
              </svg>
              <input
                type="text"
                placeholder="Search reg no / name…"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className={`w-full rounded-full border border-[#9333EA]/40 bg-[#FAF5FE] py-2 text-[14px] font-medium text-[#6B21A8] placeholder:text-[#6B21A8]/55 placeholder:font-normal focus:outline-none focus:bg-white focus:border-[#9333EA] focus:ring-2 focus:ring-[#9333EA]/20 transition-all duration-150 pl-9 ${searchTerm ? 'pr-8' : 'pr-3'}`}
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center rounded-full bg-[#D97706]/10 hover:bg-[#D97706]/20 text-[#D97706] transition-colors duration-150 shrink-0"
                  aria-label="Clear search"
                >
                  <svg width="8" height="8" viewBox="0 0 8 8" fill="none"><path d="M1 1l6 6M7 1L1 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar px-px py-0.5 min-w-0">
              {tab === 'session' && sessions.length > 0 && (
                <FilterDropdown<string>
                  color="plum"
                  hideClear
                  value={activeSession?.slug ?? ''}
                  onChange={(v) => { setSessionSlug(v); setKpi(''); }}
                  placeholder="Exam Session"
                  options={sessions.map((s) => ({ value: s.slug, label: `${s.label} · ${s.studentCount}` }))}
                />
              )}
              <FilterDropdown<Course | ''>
                color="plum"
                value={courseFilter}
                onChange={(v) => setCourseFilter(v as Course | '')}
                placeholder="Course"
                options={COURSES.map((c) => ({ value: c, label: c }))}
              />
              <FilterDropdown<string>
                color="plum"
                value={semFilter}
                onChange={setSemFilter}
                placeholder={tab === 'session' ? 'Sem written' : tab === 'students' ? 'Current sem' : 'Paper sem'}
                options={semOptions}
              />
              {tab !== 'session' && (
                <FilterDropdown<string>
                  color="plum"
                  value={batchFilter}
                  onChange={setBatchFilter}
                  placeholder="Batch"
                  options={batchOptions.map((b) => ({ value: b, label: `Batch ${b}` }))}
                />
              )}
              {tab === 'students' && (
                <FilterDropdown<ResultStatus | ''>
                  color="plum"
                  value={standingFilter}
                  onChange={(v) => setStandingFilter(v as ResultStatus | '')}
                  placeholder="Standing"
                  options={STATUS_FILTER_OPTIONS.map((s) => ({ value: s, label: s }))}
                />
              )}
              {tab === 'backlogs' && (
                <FilterDropdown<string>
                  color="plum"
                  value={paperFilter}
                  onChange={setPaperFilter}
                  placeholder="Paper"
                  options={paperCounts.map((p) => ({ value: p.code, label: `${p.code} · ${p.subject.slice(0, 28)} (${p.n})` }))}
                />
              )}
            </div>

            {hasActiveFilters && (
              <>
                <span className="w-px h-5 bg-[#E9D8F7] shrink-0" />
                <button
                  onClick={clearFilters}
                  className="shrink-0 inline-flex items-center gap-1 rounded-full bg-[#D97706]/10 px-3 py-1.5 text-[11.5px] font-medium text-[#D97706] hover:bg-[#D97706]/[0.16] focus:outline-none focus:ring-2 focus:ring-[#D97706]/30 cursor-pointer transition-colors whitespace-nowrap"
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                  Clear
                </button>
              </>
            )}

            <div className="ml-auto shrink-0 flex items-center gap-1.5">
              {tab === 'session' && activeSession && isAdmin && (
                <>
                  <LinePill
                    value={sessionPublishedAll ? 'Visible to students' : sessionPublishedSome ? `Partly visible ${activeSession.publishedCount}/${activeSession.docCount}` : 'Hidden from students'}
                    color={sessionPublishedAll ? MINT : sessionPublishedSome ? AMBER : FALLBACK_COLOR}
                    title="Students (portal and daily briefing) can only see a session after it is published"
                  />
                  <button className={OUTLINE_PILL_BTN} disabled={busy !== ''} onClick={() => void handlePublish(!sessionPublishedAll)}>
                    {busy === 'publish' ? 'Saving…' : sessionPublishedAll ? 'Unpublish' : 'Publish to students'}
                  </button>
                </>
              )}
              <button className={OUTLINE_PILL_BTN} disabled={busy !== '' || currentList.length === 0} onClick={() => void handleExport()}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                {busy === 'export' ? 'Exporting…' : 'Excel'}
              </button>
            </div>
          </div>
          {notice && (
            <div className="px-3.5 py-1.5 border-t border-[#F1E8FA] bg-[#FAF6FE] text-[11.5px] font-medium text-[#6B21A8] flex items-center gap-2">
              {notice}
              <button className="ml-auto text-[#8A93A3] hover:text-[#6B21A8] cursor-pointer" onClick={() => setNotice('')} aria-label="Dismiss">✕</button>
            </div>
          )}
        </div>

        {/* Body */}
        {error ? (
          <EmptyState tone="error" title={error} />
        ) : rawResults.length === 0 ? (
          <EmptyState title="No results imported yet. Admins can import a Result Ledger PDF from Settings → Import Results." />
        ) : tab === 'session' ? (
          <SessionTab
            rows={sessionFiltered}
            total={sessionScoped.length}
            stats={stats}
            tops={tops}
            kpi={kpi}
            setKpi={setKpi}
            courseFilter={courseFilter}
            setCourseFilter={setCourseFilter}
            courseStats={courseSessionStats}
            view={sessionView}
            setView={setSessionView}
            visibleCount={visibleCount}
            onMore={() => setVisibleCount((c) => c + PAGE_SIZE)}
            onView={setDetailReg}
          />
        ) : tab === 'students' ? (
          <StudentsTab
            rows={studentsFiltered}
            total={standings.length}
            counts={standingCounts}
            standingFilter={standingFilter}
            setStandingFilter={setStandingFilter}
            visibleCount={visibleCount}
            onMore={() => setVisibleCount((c) => c + PAGE_SIZE)}
            onView={setDetailReg}
          />
        ) : (
          <BacklogsTab
            rows={backlogFiltered}
            students={backlogStudents}
            papers={paperCounts}
            paperFilter={paperFilter}
            setPaperFilter={setPaperFilter}
            visibleCount={visibleCount}
            onMore={() => setVisibleCount((c) => c + PAGE_SIZE)}
            onView={setDetailReg}
          />
        )}
      </div>

      {detailStanding && <ResultDetailModal standing={detailStanding} onClose={() => setDetailReg(null)} />}
    </>
  );
}

function matchesSearch(q: string, reg: string, name: string): boolean {
  return !q || reg.toUpperCase().includes(q) || name.toUpperCase().includes(q);
}

// ── Exam Session tab ─────────────────────────────────────────────────────────

function SessionTab({
  rows, total, stats, tops, kpi, setKpi, courseFilter, setCourseFilter, courseStats, view, setView, visibleCount, onMore, onView,
}: {
  rows: SessionRow[];
  total: number;
  stats: ReturnType<typeof sessionStats>;
  tops: ReturnType<typeof toppers>;
  kpi: SessionKpi;
  setKpi: (k: SessionKpi) => void;
  courseFilter: Course | '';
  setCourseFilter: (c: Course | '') => void;
  courseStats: Record<string, { n: number; pct: number | null }>;
  view: 'list' | 'toppers';
  setView: (v: 'list' | 'toppers') => void;
  visibleCount: number;
  onMore: () => void;
  onView: (reg: string) => void;
}) {
  const toggle = (k: SessionKpi) => setKpi(kpi === k ? '' : k);
  const visible = rows.slice(0, visibleCount);
  return (
    <>
      {/* KPI strip */}
      <div className="flex-shrink-0 flex items-stretch gap-1.5 overflow-x-auto no-scrollbar py-0.5">
        <KpiTile label="Appeared" value={stats.appeared} color={PLUM} selected={kpi === ''} onClick={() => setKpi('')} title="Students who wrote this exam session" />
        <KpiTile label="Cleared this exam" value={stats.clearedThisSession} color={SKY} selected={kpi === 'cleared'} onClick={() => toggle('cleared')} title="Passed every paper they wrote in this session" />
        <KpiTile label="All clear" value={stats.allClear} sub={stats.passPercent !== null ? `${stats.passPercent}% pass` : undefined} color={MINT} selected={kpi === 'allClear'} onClick={() => toggle('allClear')} title="No credit pending in any semester: the Board prints a class (Distinction / First / Second)" />
        <KpiTile label="Credits pending" value={stats.pending} color={CORAL} selected={kpi === 'pending'} onClick={() => toggle('pending')} title='The Board prints "FAILS": at least one paper from some semester is still to clear' />
        <span className="w-px bg-[#E9D8F7] mx-1 shrink-0" />
        {(['Distinction', 'First Class', 'Second Class'] as const).map((c) => (
          <KpiTile key={c} label={c} value={stats.byStatus[c] ?? 0} color={statusColor(c)} selected={kpi === c} onClick={() => toggle(c)} />
        ))}
        {stats.withheld > 0 && (
          <KpiTile label="Withheld" value={stats.withheld} color={AMBER} selected={kpi === 'Withheld'} onClick={() => toggle('Withheld')} title="Ledger printed a remark (e.g. Pending for Marks Card Issue Clear) instead of the name" />
        )}
      </div>

      {/* Course chips (pass % per course) + view switch */}
      <div className="flex-shrink-0 flex items-center gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 flex-1 py-0.5">
          {COURSES.map((c) => {
            const s = courseStats[c];
            const sel = courseFilter === c;
            return (
              <ChipButton
                key={c}
                label={c}
                count={s.n ? <>{s.n}{s.pct !== null && <span className="opacity-75"> · {s.pct}%</span>}</> : 0}
                color={DEPT_DOT[c]}
                selected={sel}
                dimmed={(!!courseFilter && !sel) || s.n === 0}
                onClick={() => setCourseFilter(sel ? '' : c)}
                title={`${c}: ${s.n} appeared · pass % = all clear ÷ appeared`}
              />
            );
          })}
          <span className="ml-2 text-[10.5px] font-medium text-[#8A93A3] whitespace-nowrap">
            The ledger lists only papers written this session; CGPA and standing are cumulative.
          </span>
        </div>
        <div className="shrink-0 inline-flex items-center gap-0.5 rounded-full border border-[#E9D8F7] bg-white p-0.5">
          {(['list', 'toppers'] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={`rounded-full px-3 py-1 text-[11.5px] font-medium cursor-pointer transition-colors ${view === v ? 'bg-[#F2E8FC] text-[#6B21A8]' : 'text-[#8A93A3] hover:text-[#6B21A8]'}`}
            >
              {v === 'list' ? 'Results list' : `Toppers`}
            </button>
          ))}
        </div>
      </div>

      {view === 'toppers' ? (
        <ToppersPanel groups={tops} onView={onView} />
      ) : rows.length === 0 ? (
        <EmptyState title="No students match these filters." />
      ) : (
        <TableShell
          head={<>
            <th className={`${TH} text-left w-8`}>#</th>
            <th className={`${TH} text-left`}>Student</th>
            <th className={`${TH} text-left`}>Reg No</th>
            <th className={`${TH} text-center`}>Course</th>
            <th className={`${TH} text-center`}>Sem</th>
            <th className={`${TH} text-left`}>This exam</th>
            <th className={`${TH} text-right`}>SGPA</th>
            <th className={`${TH} text-right`}>CGPA</th>
            <th className={`${TH} text-right`}>%</th>
            <th className={`${TH} text-center`}>Standing</th>
            <th className={`${TH} text-left w-20`}>Details</th>
          </>}
          footer={<>Showing <span className="text-[#262B35] tabular-nums">{Math.min(visibleCount, rows.length)}</span> of <span className="text-[#262B35] tabular-nums">{rows.length}</span>{rows.length < total && <span> (filtered from {total})</span>}</>}
        >
          {visible.map((r, idx) => (
            <tr key={r.key} className="hover:bg-[#FAF5FE] transition-colors">
              <td className={`${TD} text-[11px] text-[#8A93A3] tabular-nums`}>{idx + 1}</td>
              <td className="px-3 py-2 whitespace-nowrap"><NameCell name={r.studentName} course={r.course} lateral={r.lateral} remark={r.remark} /></td>
              <td className={`${TD} ${NUM}`}>{r.regNumber}</td>
              <td className={`${TD} text-center`}><LinePill value={r.course} color={DEPT_DOT[r.course]} minWidth={34} /></td>
              <td className={`${TD} text-center`}>
                <LinePill value={r.semsWritten.length > 1 ? `${r.currentSem} +${r.semsWritten.length - 1}` : r.currentSem || '—'} color={PLUM} title={r.semsWritten.length > 1 ? `Also wrote backlog papers of Sem ${r.semsWritten.slice(1).join(', ')}` : undefined} />
              </td>
              <td className={TD}>
                <span
                  className="inline-flex items-center gap-1.5"
                  title={`${r.passed + r.failed} papers written this exam: ${r.newPassed + r.newFailed} new (Sem ${r.currentSem}), ${r.backlogCleared + r.backlogFailed} backlog retakes`}
                >
                  {r.backlogCleared + r.backlogFailed > 0 && <span className="text-[10px] text-[#8A93A3]">New</span>}
                  <span className="tabular-nums" style={{ color: inkOf(MINT) }}>✓ {r.newPassed}</span>
                  {r.newFailed > 0 && <span className="tabular-nums" style={{ color: inkOf(CORAL) }}>✗ {r.newFailed}</span>}
                  {r.backlogCleared + r.backlogFailed > 0 && (
                    <>
                      <span className="text-[#E3D5F3]">·</span>
                      <span className="text-[10px] text-[#8A93A3]">Backlog</span>
                      <span className="tabular-nums" style={{ color: r.backlogCleared ? inkOf(MINT) : '#C4C8D0' }}>✓ {r.backlogCleared}</span>
                      {r.backlogFailed > 0 && <span className="tabular-nums" style={{ color: inkOf(CORAL) }}>✗ {r.backlogFailed}</span>}
                    </>
                  )}
                  {r.absent > 0 && <span className="tabular-nums text-[10.5px]" style={{ color: inkOf(AMBER) }}>({r.absent} AB)</span>}
                </span>
              </td>
              <td className={`${TD} text-right ${NUM}`}>{r.sgpa ?? '—'}</td>
              <td className={`${TD} text-right ${NUM}`}>{r.cgpa ?? <span className="text-[#C4C8D0]">pending</span>}</td>
              <td className={`${TD} text-right ${NUM}`}>{r.percent ?? '—'}</td>
              <td className={`${TD} text-center`}><LinePill value={r.status} color={statusColor(r.status)} minWidth={92} /></td>
              <td className="px-3 py-2 whitespace-nowrap"><ViewButton onClick={() => onView(r.regNumber)} /></td>
            </tr>
          ))}
          <LoadMoreRow colSpan={11} remaining={rows.length - visibleCount} onClick={onMore} />
        </TableShell>
      )}
    </>
  );
}

function ToppersPanel({ groups, onView }: { groups: ReturnType<typeof toppers>; onView: (reg: string) => void }) {
  if (groups.length === 0) return <EmptyState title="No toppers yet: nobody in this selection passed every paper this session." />;
  const MEDAL = ['#E0A800', '#9AA4B2', '#C27C4A'];
  return (
    <div className="flex-1 min-h-0 overflow-auto">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3 pb-2">
        {groups.map((g) => (
          <div key={`${g.course}${g.sem}`} className="rounded-2xl border border-[#E9D8F7] bg-white overflow-hidden">
            <div className="px-3.5 py-2 flex items-center gap-2 border-b border-[#F1E8FA] bg-[#FAF6FE]">
              <LinePill value={g.course} color={DEPT_DOT[g.course]} minWidth={34} />
              <span className="text-[12px] font-semibold text-[#6B21A8]">Semester {g.sem}</span>
              <span className="ml-auto text-[10px] font-medium text-[#8A93A3]">by SGPA</span>
            </div>
            <ol className="divide-y divide-[#F6F0FC]">
              {g.rows.map((r, i) => (
                <li key={r.key}>
                  <button onClick={() => onView(r.regNumber)} className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left hover:bg-[#FAF5FE] cursor-pointer">
                    <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0" style={{ background: MEDAL[i] ?? FALLBACK_COLOR }}>{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12px] font-medium text-[#262B35] truncate">{r.studentName}</span>
                      <span className="block text-[10.5px] font-medium text-[#8A93A3] tabular-nums">{r.regNumber}</span>
                    </span>
                    <span className="text-right">
                      <span className="block text-[14px] font-semibold tabular-nums" style={{ color: inkOf(PLUM) }}>{r.sgpa}</span>
                      <span className="block text-[9.5px] font-medium text-[#8A93A3] tabular-nums">CGPA {r.cgpa ?? '—'}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Students tab ────────────────────────────────────────────────────────────

function StudentsTab({
  rows, total, counts, standingFilter, setStandingFilter, visibleCount, onMore, onView,
}: {
  rows: StudentStanding[];
  total: number;
  counts: Record<string, number>;
  standingFilter: ResultStatus | '';
  setStandingFilter: (s: ResultStatus | '') => void;
  visibleCount: number;
  onMore: () => void;
  onView: (reg: string) => void;
}) {
  const visible = rows.slice(0, visibleCount);
  return (
    <>
      <div className="flex-shrink-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
        {STATUS_FILTER_OPTIONS.filter((s) => (counts[s] ?? 0) > 0).map((s) => (
          <ChipButton
            key={s}
            label={s}
            count={counts[s] ?? 0}
            color={statusColor(s)}
            selected={standingFilter === s}
            dimmed={!!standingFilter && standingFilter !== s}
            onClick={() => setStandingFilter(standingFilter === s ? '' : s)}
          />
        ))}
        <span className="ml-2 text-[10.5px] font-medium text-[#8A93A3] whitespace-nowrap">
          Standing = as printed on each student's latest imported exam session.
        </span>
      </div>
      {rows.length === 0 ? (
        <EmptyState title="No students match these filters." />
      ) : (
        <TableShell
          head={<>
            <th className={`${TH} text-left w-8`}>#</th>
            <th className={`${TH} text-left`}>Student</th>
            <th className={`${TH} text-left`}>Reg No</th>
            <th className={`${TH} text-center`}>Course</th>
            <th className={`${TH} text-center`}>Batch</th>
            <th className={`${TH} text-center`}>Sem</th>
            <th className={`${TH} text-left`}>Credits earned</th>
            <th className={`${TH} text-right`}>CGPA</th>
            <th className={`${TH} text-left`} title="Papers written across all imported sittings · passed · still pending">Papers</th>
            <th className={`${TH} text-center`}>Standing</th>
            <th className={`${TH} text-left`}>Latest exam</th>
            <th className={`${TH} text-left w-20`}>Details</th>
          </>}
          footer={<>Showing <span className="text-[#262B35] tabular-nums">{Math.min(visibleCount, rows.length)}</span> of <span className="text-[#262B35] tabular-nums">{rows.length}</span>{rows.length < total && <span> (filtered from {total})</span>}</>}
        >
          {visible.map((s, idx) => {
            return (
              <tr key={s.key} className="hover:bg-[#FAF5FE] transition-colors">
                <td className={`${TD} text-[11px] text-[#8A93A3] tabular-nums`}>{idx + 1}</td>
                <td className="px-3 py-2 whitespace-nowrap"><NameCell name={s.studentName} course={s.course} lateral={s.lateral} /></td>
                <td className={`${TD} ${NUM}`}>{s.regNumber}</td>
                <td className={`${TD} text-center`}><LinePill value={s.course} color={DEPT_DOT[s.course]} minWidth={34} /></td>
                <td className={`${TD} text-center ${NUM}`}>{s.batch ?? '—'}</td>
                <td className={`${TD} text-center`}><LinePill value={s.currentSem || '—'} color={PLUM} /></td>
                <td className={TD}><CreditsBar earned={s.credits.earned} applied={s.credits.applied} /></td>
                <td className={`${TD} text-right ${NUM}`}>{s.cgpa ?? <span className="text-[#C4C8D0]">pending</span>}</td>
                <td className={TD}>
                  <PaperCount st={s} />
                </td>
                <td className={`${TD} text-center`}><LinePill value={s.status} color={statusColor(s.status)} minWidth={92} /></td>
                <td className={`${TD} text-[#5B6371]`}>{s.latestSessionLabel}</td>
                <td className="px-3 py-2 whitespace-nowrap"><ViewButton onClick={() => onView(s.regNumber)} /></td>
              </tr>
            );
          })}
          <LoadMoreRow colSpan={12} remaining={rows.length - visibleCount} onClick={onMore} />
        </TableShell>
      )}
    </>
  );
}

/** "11 · ✓ 9 · ✗ 2" (written · passed · pending), with the pending papers and first-try/retake split as a tooltip. */
function PaperCount({ st }: { st: StudentStanding }) {
  const o = st.tally.overall;
  if (o.papers === 0) return <span className="text-[#C4C8D0]">—</span>;
  const pendingList = st.backlogs.filter((b) => !b.bridge).map((b) => `Sem ${b.sem} ${b.code} ${b.subject}`);
  const title = [
    `${o.papers} papers written (${o.attempts} sittings)`,
    `Passed ${o.passed}: ${o.firstAttempt} first try, ${o.onRetake} on retake${o.elsewhere ? `, ${o.elsewhere} in a sitting not imported` : ''}`,
    o.pending ? `Pending ${o.pending}:\n${pendingList.join('\n')}` : 'Nothing pending',
  ].join('\n');
  return (
    <span className="inline-flex items-center gap-1.5 tabular-nums" title={title}>
      <span className="text-black">{o.papers}</span>
      <span className="text-[#E3D5F3]">·</span>
      <span style={{ color: inkOf(MINT) }}>✓ {o.passed}</span>
      <span style={{ color: o.pending ? inkOf(CORAL) : '#C4C8D0' }}>✗ {o.pending}</span>
    </span>
  );
}

// ── Backlogs tab ────────────────────────────────────────────────────────────

function BacklogsTab({
  rows, students, papers, paperFilter, setPaperFilter, visibleCount, onMore, onView,
}: {
  rows: BacklogRow[];
  students: number;
  papers: { code: string; subject: string; n: number }[];
  paperFilter: string;
  setPaperFilter: (p: string) => void;
  visibleCount: number;
  onMore: () => void;
  onView: (reg: string) => void;
}) {
  const visible = rows.slice(0, visibleCount);
  return (
    <>
      <div className="flex-shrink-0 flex items-center gap-1.5 min-w-0">
        <KpiTile label="Pending papers" value={rows.length} color={CORAL} />
        <KpiTile label="Students" value={students} color={PLUM} />
        <span className="w-px self-stretch bg-[#E9D8F7] mx-1 shrink-0" />
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 flex-1 py-0.5">
          <span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.6px] text-[#8A93A3]">Most pending</span>
          {papers.slice(0, 12).map((p) => (
            <ChipButton
              key={p.code}
              label={p.code}
              count={p.n}
              color={CORAL}
              selected={paperFilter === p.code}
              dimmed={!!paperFilter && paperFilter !== p.code}
              onClick={() => setPaperFilter(paperFilter === p.code ? '' : p.code)}
              title={p.subject}
            />
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <EmptyState title="No pending papers for these filters." />
      ) : (
        <TableShell
          head={<>
            <th className={`${TH} text-left w-8`}>#</th>
            <th className={`${TH} text-left`}>Student</th>
            <th className={`${TH} text-left`}>Reg No</th>
            <th className={`${TH} text-center`}>Course</th>
            <th className={`${TH} text-center`}>Sem</th>
            <th className={`${TH} text-left`}>Paper</th>
            <th className={`${TH} text-center`}>Attempts</th>
            <th className={`${TH} text-left`}>Last tried</th>
            <th className={`${TH} text-left`}>Last IA / Tr / Pr</th>
            <th className={`${TH} text-left w-20`}>Details</th>
          </>}
          footer={<>Showing <span className="text-[#262B35] tabular-nums">{Math.min(visibleCount, rows.length)}</span> of <span className="text-[#262B35] tabular-nums">{rows.length}</span> pending papers · attempts count only the sittings imported here</>}
        >
          {visible.map((b, idx) => (
            <tr key={b.key} className="hover:bg-[#FAF5FE] transition-colors">
              <td className={`${TD} text-[11px] text-[#8A93A3] tabular-nums`}>{idx + 1}</td>
              <td className="px-3 py-2 whitespace-nowrap"><NameCell name={b.studentName} course={b.course} lateral={b.standing.lateral} /></td>
              <td className={`${TD} ${NUM}`}>{b.regNumber}</td>
              <td className={`${TD} text-center`}><LinePill value={b.course} color={DEPT_DOT[b.course]} minWidth={34} /></td>
              <td className={`${TD} text-center`}><LinePill value={b.sem} color={PLUM} /></td>
              <td className="px-3 py-2">
                <span className="text-[11px] font-medium text-[#5B6371] tabular-nums mr-1.5">{b.code}</span>
                <span className="text-[11.5px] font-medium text-[#262B35]">{b.subject}</span>
                {b.bridge && <span className="ml-1.5"><LinePill value="Bridge" color={AMBER} /></span>}
              </td>
              <td className={`${TD} text-center ${NUM}`}>{b.attempts}</td>
              <td className={`${TD} text-[#5B6371]`}>{b.lastSession}</td>
              <td className={`${TD} ${NUM}`}>
                {b.lastMarks.replace(/\//g, ' / ')}
                {b.lastAbsent && <span className="ml-1.5"><LinePill value="Absent" color={AMBER} /></span>}
              </td>
              <td className="px-3 py-2 whitespace-nowrap"><ViewButton onClick={() => onView(b.regNumber)} /></td>
            </tr>
          ))}
          <LoadMoreRow colSpan={10} remaining={rows.length - visibleCount} onClick={onMore} />
        </TableShell>
      )}
    </>
  );
}
