import { useState } from 'react';
import type { ExamResultSubject } from '../../types';
import {
  isAbsent, isNotEligible, splitMarks, isClear,
  type StudentStanding,
} from '../../utils/resultStanding';
import { statusColor } from './resultUi';

interface Props {
  standing: StudentStanding;
  onClose: () => void;
}

// ── Design tokens — Results revamp (student-portal look, plum) ──────────────
const PLUM = '#9333EA';
const MINT = '#0FA968';
const CORAL = '#E11D48';
const AMBER = '#D97706';
const SKY = '#0284C7';
const FALLBACK_COLOR = '#8A93A3';
const DEPT_DOT: Record<string, string> = {
  CE: '#3B82F6', ME: '#10B981', CS: '#8B5CF6', EC: '#F97316', EE: '#EF4444',
};
const DEPT_HUE: Record<string, number> = { CE: 217, ME: 160, EC: 25, CS: 258, EE: 0 };
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI'];

/** Accent colour deepened for use as text on a light background. */
const inkOf = (c: string) => `color-mix(in srgb, ${c} 72%, #000)`;

function subjectColor(s: ExamResultSubject): string {
  if (s.result === 'P') return MINT;
  if (isAbsent(s) || isNotEligible(s)) return AMBER;
  return CORAL;
}

function subjectLabel(s: ExamResultSubject): string {
  if (s.result === 'P') return 'Pass';
  if (isNotEligible(s)) return 'Not eligible';
  if (isAbsent(s)) return 'Absent';
  return 'Fail';
}

function Pill({ value, color, dot, title }: { value: React.ReactNode; color: string; dot?: boolean; title?: string }) {
  return (
    <span
      title={title}
      className="inline-flex items-center gap-1 rounded-full border px-2.5 py-[5px] text-[11px] font-medium leading-none whitespace-nowrap"
      style={{ background: `${color}14`, borderColor: `${color}66`, color: inkOf(color) }}
    >
      {dot && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: color }} />}
      {value}
    </span>
  );
}

function StatTile({ label, value, sub, color, emphasis }: { label: string; value: React.ReactNode; sub?: string; color: string; emphasis?: boolean }) {
  return (
    <div
      className="flex-1 min-w-[120px] rounded-xl border px-3 py-2"
      style={{
        background: `linear-gradient(135deg, ${color}${emphasis ? '24' : '12'}, ${color}04)`,
        borderColor: `${color}${emphasis ? '66' : '38'}`,
        boxShadow: emphasis ? `0 3px 12px ${color}1F` : undefined,
      }}
    >
      <div className="text-[8.5px] font-medium uppercase tracking-[0.8px]" style={{ color: inkOf(color) }}>{label}</div>
      <div className="mt-0.5 text-[15px] font-semibold tabular-nums leading-tight" style={{ color: inkOf(color) }}>{value}</div>
      {sub && <div className="mt-0.5 text-[10px] font-medium text-[#8A93A3] leading-tight">{sub}</div>}
    </div>
  );
}

function SectionCard({ title, icon, right, children }: { title: string; icon: React.ReactNode; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border bg-white overflow-hidden" style={{ borderColor: `${PLUM}2E` }}>
      <div
        className="px-3.5 py-2 flex items-center gap-2 border-b"
        style={{ background: `linear-gradient(90deg, ${PLUM}12, ${PLUM}03)`, borderColor: `${PLUM}1F` }}
      >
        <span
          className="w-6 h-6 rounded-[8px] flex items-center justify-center shrink-0 text-white"
          style={{ background: `linear-gradient(135deg, ${PLUM}, ${inkOf(PLUM)})`, boxShadow: `0 2px 6px ${PLUM}40` }}
        >
          {icon}
        </span>
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.8px]" style={{ color: inkOf(PLUM) }}>{title}</span>
        {right && <span className="ml-auto">{right}</span>}
      </div>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

const TH = 'px-3 py-2 text-[9.5px] font-medium uppercase tracking-[0.6px] text-[#6B21A8] whitespace-nowrap bg-[#F6EEFD]';
const TD = 'px-3 py-2 text-[11.5px] font-medium tabular-nums whitespace-nowrap';

function MarkCell({ value }: { value: string }) {
  if (!value || value === '--') return <span className="text-[#C4C8D0]">—</span>;
  if (/^(AB|NE|XX)$/i.test(value)) return <span style={{ color: inkOf(AMBER) }}>{value.toUpperCase()}</span>;
  return <span className="text-black">{value}</span>;
}

/** "✓ 4  ✗ 1" pair; dims a zero side, "—" when nothing was written. */
function PassFail({ passed, failed, passLabel = '✓', failLabel = '✗' }: { passed: number; failed: number; passLabel?: string; failLabel?: string }) {
  if (passed === 0 && failed === 0) return <span className="text-[#C4C8D0]">—</span>;
  return (
    <span className="inline-flex items-center gap-2 tabular-nums">
      <span style={{ color: passed ? inkOf(MINT) : '#C4C8D0' }}>{passLabel} {passed}</span>
      <span style={{ color: failed ? inkOf(CORAL) : '#C4C8D0' }}>{failLabel} {failed}</span>
    </span>
  );
}

/**
 * One-glance paper count across all imported sittings: overall tiles, then
 * sitting by sitting (new papers vs backlog retakes) and semester by semester.
 */
function PaperSummary({ st }: { st: StudentStanding }) {
  const { overall: o, bySession, bySem } = st.tally;
  const passedSub = [
    o.firstAttempt ? `${o.firstAttempt} first try` : '',
    o.onRetake ? `${o.onRetake} on retake` : '',
    o.elsewhere ? `${o.elsewhere} unseen sitting` : '',
  ].filter(Boolean).join(' · ');
  return (
    <SectionCard
      title="Paper summary"
      icon={<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>}
      right={<span className="text-[10px] font-medium text-[#8A93A3]">all imported sittings</span>}
    >
      <div className="p-3 space-y-3 min-w-[620px]">
        <div className="flex flex-wrap gap-2">
          <StatTile label="Papers written" value={o.papers} sub={`${o.attempts} sitting${o.attempts === 1 ? '' : 's'} in total`} color={PLUM} />
          <StatTile label="Passed" value={o.passed} sub={passedSub || undefined} color={MINT} />
          <StatTile label="Pending" value={o.pending} sub={o.pending ? 'still to clear' : 'nothing pending'} color={o.pending ? CORAL : MINT} emphasis={o.pending > 0} />
          {o.bridge.papers > 0 && (
            <StatTile label="Bridge papers" value={`${o.bridge.passed}/${o.bridge.papers}`} sub={o.bridge.pending ? `${o.bridge.pending} pending` : 'all passed'} color={AMBER} />
          )}
        </div>

        {/* Sitting by sitting */}
        <div className="rounded-xl border border-[#EFE4FA] overflow-hidden">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="text-left">
                <th className={TH}>Exam sitting</th>
                <th className={`${TH} text-center`}>Sem</th>
                <th className={`${TH} text-center`}>Written</th>
                <th className={TH}>New papers</th>
                <th className={TH}>Backlogs retaken</th>
                <th className={`${TH} text-center`}>Pending after</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F3ECFB]">
              {bySession.map((x) => (
                <tr key={x.slug}>
                  <td className={`${TD} text-[#262B35]`}>{x.label}</td>
                  <td className={`${TD} text-center text-black`}>{x.currentSem || '—'}</td>
                  <td className={`${TD} text-center text-black`}>
                    {x.written}
                    {x.absent > 0 && <span className="ml-1 text-[10px]" style={{ color: inkOf(AMBER) }}>({x.absent} AB)</span>}
                  </td>
                  <td className={TD}><PassFail passed={x.newPassed} failed={x.newFailed} /></td>
                  <td className={TD}><PassFail passed={x.backlogCleared} failed={x.backlogFailed} passLabel="cleared" failLabel="still failed" /></td>
                  <td className={`${TD} text-center`} style={{ color: inkOf(x.pendingAfter ? CORAL : MINT) }}>{x.pendingAfter}</td>
                </tr>
              ))}
              <tr className="bg-[#FAF5FE]">
                <td className={`${TD} font-semibold text-[#6B21A8]`}>Now</td>
                <td className={`${TD} text-center text-[#8A93A3]`}>{st.currentSem || '—'}</td>
                <td className={`${TD} text-center font-semibold text-black`}>{o.papers} papers</td>
                <td className={TD} colSpan={2}>
                  <span className="tabular-nums" style={{ color: inkOf(MINT) }}>{o.passed} passed</span>
                  {o.elsewhere > 0 && (
                    <span className="ml-2 text-[10.5px] text-[#8A93A3]" title="The latest semester grid shows these credits earned, but the sitting where they were passed isn't imported">
                      incl. {o.elsewhere} cleared in a sitting not imported
                    </span>
                  )}
                </td>
                <td className={`${TD} text-center font-semibold`} style={{ color: inkOf(o.pending ? CORAL : MINT) }}>{o.pending}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Semester by semester */}
        <div className="rounded-xl border border-[#EFE4FA] overflow-hidden">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="text-left">
                <th className={TH}>Semester</th>
                <th className={`${TH} text-center`}>Papers</th>
                <th className={TH}>Passed</th>
                <th className={`${TH} text-center`}>Pending</th>
                <th className={`${TH} text-right`}>Credits</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F3ECFB]">
              {bySem.map((x) => (
                <tr key={x.sem}>
                  <td className={`${TD} text-[#262B35]`}>Sem {ROMAN[x.sem - 1] ?? x.sem}</td>
                  <td className={`${TD} text-center text-black`}>{x.papers || <span className="text-[#C4C8D0]" title="No ledger with this semester's papers has been imported">—</span>}</td>
                  <td className={TD}>
                    <span className="tabular-nums" style={{ color: inkOf(MINT) }}>{x.passed}</span>
                    {(x.firstAttempt > 0 || x.onRetake > 0 || x.elsewhere > 0) && (
                      <span className="ml-2 text-[10.5px] text-[#8A93A3]">
                        {[
                          x.firstAttempt ? `${x.firstAttempt} first try` : '',
                          x.onRetake ? `${x.onRetake} on retake` : '',
                          x.elsewhere ? `${x.elsewhere} unseen sitting` : '',
                        ].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </td>
                  <td className={`${TD} text-center`} style={{ color: x.pending ? inkOf(CORAL) : '#C4C8D0' }}>{x.pending}</td>
                  <td className={`${TD} text-right text-black`}>{x.creditsApplied !== null ? `${x.creditsEarned ?? 0}/${x.creditsApplied}` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[10.5px] font-medium text-[#8A93A3]">
          New papers = the sitting's current-semester papers written for the first time. Backlogs retaken = papers from
          earlier semesters (or earlier sittings) written again. Counts cover the imported ledgers; bridge papers are counted separately.
        </p>
      </div>
    </SectionCard>
  );
}

export function ResultDetailModal({ standing: st, onClose }: Props) {
  const h = DEPT_HUE[st.course] ?? 275;
  const ring = DEPT_DOT[st.course] ?? FALLBACK_COLOR;
  const sColor = statusColor(st.status);
  const [openSessions, setOpenSessions] = useState<Set<string>>(() => new Set(st.sessions.slice(0, 1).map((s) => s.slug)));
  const mainBacklogs = st.backlogs.filter((b) => !b.bridge);
  const bridgeBacklogs = st.backlogs.filter((b) => b.bridge);

  function toggleSession(slug: string) {
    setOpenSessions((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  const creditsPct = st.credits.applied > 0 ? Math.round((st.credits.earned / st.credits.applied) * 100) : 0;

  return (
    <div className="font-wp fixed inset-0 z-50 flex items-center justify-center" style={{ animation: 'backdrop-enter 0.15s ease-out' }}>
      <div className="absolute inset-0 bg-[#2A0E45]/40" onClick={onClose} aria-hidden="true" />
      <div
        className="relative bg-white rounded-[22px] border border-[#E9D8F7] w-[820px] max-w-[calc(100vw-2rem)] h-[88vh] mx-4 flex flex-col overflow-hidden"
        style={{ animation: 'modal-enter 0.2s ease-out', boxShadow: '0 24px 60px rgba(42,14,69,0.24), 0 4px 14px rgba(18,20,26,0.06)' }}
      >
        {/* Hero header */}
        <div
          className="relative overflow-hidden px-5 pt-4 pb-3.5 shrink-0 border-b border-[#9333EA]/15"
          style={{ background: `linear-gradient(135deg, ${PLUM}24 0%, ${PLUM}0B 55%, #FFFFFF 100%)` }}
        >
          <span className="pointer-events-none absolute -top-20 -right-10 w-48 h-48 rounded-full border-[24px]" style={{ borderColor: `${PLUM}10` }} aria-hidden="true" />
          <div className="relative flex items-start gap-3">
            <span
              className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 text-[16px] font-semibold"
              style={{
                background: `linear-gradient(135deg, hsl(${h - 6} 85% 88%), hsl(${h + 8} 85% 74%))`,
                color: `hsl(${h} 70% 22%)`,
                boxShadow: `0 0 0 2px #fff, 0 0 0 3.5px ${ring}80`,
              }}
              title={st.course}
            >
              {(st.studentName || '?').charAt(0)}
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="text-[17px] font-bold text-[#6B21A8] leading-tight tracking-[-0.2px] truncate" title={st.studentName}>
                {st.studentName || '(name withheld on ledger)'}
              </h3>
              {st.parentName && <p className="mt-0.5 text-[11px] font-medium text-[#8A93A3] truncate">S/D/O {st.parentName}</p>}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full border border-[#9333EA]/40 bg-white/85 px-2.5 py-[5px] text-[11px] font-semibold leading-none text-black tabular-nums">
                  <span className="text-[8.5px] font-medium uppercase tracking-[0.6px] text-[#8A93A3]">Reg</span>
                  {st.regNumber}
                </span>
                <Pill value={st.course} color={DEPT_DOT[st.course] ?? FALLBACK_COLOR} />
                {st.batch && <Pill value={`Batch ${st.batch}`} color={FALLBACK_COLOR} />}
                {st.currentSem > 0 && <Pill value={`Sem ${st.currentSem}`} color={PLUM} />}
                {st.lateral && <Pill value="Lateral entry" color={AMBER} title="Joined in Sem III (marked # on the ledger)" />}
                <Pill value={st.status} color={sColor} dot />
              </div>
            </div>
            <button
              onClick={onClose}
              className="relative flex items-center justify-center w-8 h-8 rounded-full border border-[#9333EA]/35 bg-white text-[#6B21A8] hover:bg-[#F6EEFD] hover:border-[#9333EA]/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#9333EA]/30 transition-colors cursor-pointer shrink-0 shadow-[0_1px_4px_rgba(18,20,26,0.06)]"
              aria-label="Close"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-4 overflow-y-auto flex-1 min-h-0 bg-[#FCFAFE]" style={{ animation: 'content-enter 0.26s ease-out' }}>

          {/* Standing summary */}
          <div className="flex flex-wrap gap-2">
            <StatTile
              label="Standing"
              value={st.status}
              sub={isClear(st.status) ? 'No credit pending' : st.status === 'Credits pending' ? 'Board prints "FAILS"' : `As of ${st.latestSessionLabel}`}
              color={sColor}
              emphasis
            />
            <StatTile label="CGPA" value={st.cgpa ?? 'Pending'} sub={st.cgpa === null ? 'Shown once all credits are earned' : undefined} color={PLUM} />
            <StatTile label="% Conversion" value={st.percent ?? '—'} sub={st.percent !== null ? 'CGPA × 10 − 7.5' : undefined} color={SKY} />
            <StatTile label="Credits" value={`${st.credits.earned} / ${st.credits.applied}`} sub={`${creditsPct}% earned`} color={AMBER} />
          </div>
          {st.latest.remark && (
            <p className="rounded-xl border px-3 py-2 text-[12px] font-medium" style={{ borderColor: `${AMBER}55`, background: `${AMBER}0D`, color: inkOf(AMBER) }}>
              Ledger remark ({st.latestSessionLabel}): {st.latest.remark}
            </p>
          )}

          {/* Paper summary — every sitting counted in one place */}
          {st.tally.overall.papers > 0 && <PaperSummary st={st} />}

          {/* Semester timeline */}
          {st.grid.length > 0 && (
            <SectionCard
              title="Semester timeline"
              icon={<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>}
              right={<span className="text-[10px] font-medium text-[#8A93A3]">as printed on {st.latestSessionLabel}</span>}
            >
              <div className="grid grid-cols-6 gap-2 p-3 min-w-[620px]">
                {[1, 2, 3, 4, 5, 6].map((sem) => {
                  const g = st.grid.find((x) => x.semester === sem);
                  if (!g || g.creditsApplied === null) {
                    return (
                      <div key={sem} className="rounded-xl border border-dashed border-[#E3D5F3] px-2.5 py-2 text-center">
                        <div className="text-[10px] font-semibold text-[#B9A6CF]">Sem {ROMAN[sem - 1]}</div>
                        <div className="mt-2 text-[10.5px] font-medium text-[#C4C8D0]">{st.lateral && sem <= 2 ? 'Lateral' : '—'}</div>
                      </div>
                    );
                  }
                  const full = g.creditsEarned !== null && g.creditsEarned >= g.creditsApplied;
                  const c = full ? MINT : CORAL;
                  return (
                    <div key={sem} className="rounded-xl border px-2.5 py-2" style={{ borderColor: `${c}55`, background: `linear-gradient(160deg, ${c}10, #fff)` }}>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-semibold" style={{ color: inkOf(PLUM) }}>Sem {ROMAN[sem - 1]}</span>
                        <span className="text-[10px] font-bold" style={{ color: inkOf(c) }}>{full ? '✓' : 'pending'}</span>
                      </div>
                      <div className="mt-1 text-[16px] font-semibold tabular-nums leading-none" style={{ color: inkOf(PLUM) }}>{g.sgpa ?? '—'}</div>
                      <div className="text-[8.5px] font-medium uppercase tracking-[0.6px] text-[#8A93A3]">SGPA</div>
                      <div className="mt-1.5 text-[10.5px] font-medium tabular-nums text-[#4B5068]">{g.creditsEarned ?? 0}/{g.creditsApplied} cr</div>
                      {g.attempts !== null && (
                        <div className="text-[10px] font-medium text-[#8A93A3]" title="Exam sittings taken to reach this SGPA">
                          {g.attempts} attempt{g.attempts === 1 ? '' : 's'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </SectionCard>
          )}

          {/* Backlogs */}
          {(mainBacklogs.length > 0 || bridgeBacklogs.length > 0 || st.pendingSems.length > 0) && (
            <SectionCard
              title={`Backlogs (${mainBacklogs.length + bridgeBacklogs.length})`}
              icon={<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>}
            >
              <table className="min-w-full text-xs">
                <thead>
                  <tr className="text-left">
                    <th className={TH}>Sem</th>
                    <th className={TH}>Code</th>
                    <th className={TH}>Subject</th>
                    <th className={`${TH} text-center`}>Attempts</th>
                    <th className={TH}>Last tried</th>
                    <th className={TH}>Last IA / Tr / Pr</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3ECFB]">
                  {[...mainBacklogs, ...bridgeBacklogs].map((b) => (
                    <tr key={`${b.bridge ? 'B' : 'M'}${b.code}`}>
                      <td className={TD}>{b.sem}</td>
                      <td className={`${TD} text-[#5B6371]`}>{b.code}</td>
                      <td className="px-3 py-2 text-[12px] font-medium text-[#262B35]">
                        {b.subject}
                        {b.bridge && <span className="ml-1.5"><Pill value="Bridge" color={AMBER} /></span>}
                      </td>
                      <td className={`${TD} text-center text-black`}>{b.attempts}</td>
                      <td className={`${TD} text-[#5B6371]`}>{b.lastSession}</td>
                      <td className={TD}>
                        {b.lastMarks.replace(/\//g, ' / ')}
                        {b.lastAbsent && <span className="ml-1.5"><Pill value="Absent" color={AMBER} /></span>}
                      </td>
                    </tr>
                  ))}
                  {st.pendingSems.map((sem) => (
                    <tr key={`sem${sem}`}>
                      <td className={TD}>{sem}</td>
                      <td colSpan={5} className="px-3 py-2 text-[11.5px] font-medium text-[#8A93A3]">
                        Credits pending in Sem {sem}; the failed paper is in an exam session that hasn't been imported.
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </SectionCard>
          )}

          {/* Session history */}
          <SectionCard
            title={`Exam sessions (${st.sessions.length})`}
            icon={<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19.5A2.5 2.5 0 016.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z"/></svg>}
          >
            <div className="divide-y divide-[#F3ECFB]">
              {st.sessions.map((s) => {
                const open = openSessions.has(s.slug);
                const subs = s.docs.flatMap((d) => d.subjects).sort((a, b) => Number(!!a.bridge) - Number(!!b.bridge) || b.sem - a.sem || a.code.localeCompare(b.code));
                const main = subs.filter((x) => !x.bridge);
                const passed = main.filter((x) => x.result === 'P').length;
                return (
                  <div key={s.slug}>
                    <button
                      type="button"
                      onClick={() => toggleSession(s.slug)}
                      className="w-full flex items-center gap-2 px-3.5 py-2.5 text-left hover:bg-[#FAF5FE] cursor-pointer transition-colors"
                    >
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#6B21A8" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 0.15s' }}><polyline points="9 18 15 12 9 6"/></svg>
                      <span className="text-[12.5px] font-semibold text-[#6B21A8]">{s.label}</span>
                      <span className="text-[11px] font-medium text-[#8A93A3]">
                        {passed}/{main.length} paper{main.length === 1 ? '' : 's'} passed
                      </span>
                      <span className="ml-auto flex items-center gap-1.5">
                        {!s.published && <Pill value="Not published" color={FALLBACK_COLOR} title="Hidden from the student until this session is published" />}
                        <Pill value={s.status} color={statusColor(s.status)} dot />
                      </span>
                    </button>
                    {open && (
                      <table className="min-w-full text-xs border-t border-[#F3ECFB]">
                        <thead>
                          <tr className="text-left">
                            <th className={TH}>Sem</th>
                            <th className={TH}>Code</th>
                            <th className={TH}>Subject</th>
                            <th className={`${TH} text-right`}>IA</th>
                            <th className={`${TH} text-right`}>Theory</th>
                            <th className={`${TH} text-right`}>Practical</th>
                            <th className={TH}>Result</th>
                            <th className={`${TH} text-right`}>Credit</th>
                            <th className={TH}>Grade</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F3ECFB]">
                          {subs.map((x, i) => {
                            const m = splitMarks(x.iaTrPr);
                            return (
                              <tr key={i} className="hover:bg-[#FAF5FE] transition-colors">
                                <td className="px-3 py-2">
                                  <span className="inline-flex items-center justify-center min-w-[22px] rounded-md bg-[#F6EEFD] text-[#6B21A8] px-1.5 py-[3px] text-[10.5px] font-semibold tabular-nums leading-none">{x.sem}</span>
                                </td>
                                <td className={`${TD} text-[#5B6371]`}>{x.code}</td>
                                <td className="px-3 py-2 text-[12px] font-medium text-[#262B35]">
                                  {x.subject}
                                  {x.bridge && <span className="ml-1.5"><Pill value="Bridge" color={AMBER} /></span>}
                                </td>
                                <td className={`${TD} text-right`}><MarkCell value={m.ia} /></td>
                                <td className={`${TD} text-right`}><MarkCell value={m.tr} /></td>
                                <td className={`${TD} text-right`}><MarkCell value={m.pr} /></td>
                                <td className="px-3 py-2"><Pill value={subjectLabel(x)} color={subjectColor(x)} /></td>
                                <td className={`${TD} text-right text-black`}>{x.credit}</td>
                                <td className="px-3 py-2 text-[12px] font-semibold text-[#6B21A8]">{x.grade}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                );
              })}
            </div>
          </SectionCard>

          <p className="text-[10.5px] font-medium text-[#8A93A3] text-center pb-1">
            Provisional, for institutional reference only (as printed on the Board's result ledger).
            The ledger lists only the papers written in each session; the semester grid and standing are cumulative.
          </p>
        </div>
      </div>
    </div>
  );
}
