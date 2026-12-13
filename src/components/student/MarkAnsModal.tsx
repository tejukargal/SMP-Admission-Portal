import { useState } from 'react';
import type { CSSProperties } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { markAnsSemester, clearAnsSemester } from '../../services/ansLetterService';
import { ANS_HEX, ANS_PASSCODE, formatAnsDate, semLabel, semestersForYear } from '../../utils/ansSemester';
import type { AnsSemester, Student } from '../../types';

const INK = '#7C2D12';
const HAIRLINE = '#F3D3C2';
const FIELD =
  'w-full rounded-xl border border-[#C2410C]/30 bg-[#FFF8F4] px-3 py-2 text-[13px] font-medium text-[#262B35] placeholder:text-[#8A93A3] placeholder:font-normal focus:outline-none focus:bg-white focus:border-[#C2410C] focus:ring-2 focus:ring-[#C2410C]/20 transition-all';

/** True when the browser can mask a plain text field (Chrome, Edge, Safari, recent Firefox). */
const MASK_VIA_CSS =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('-webkit-text-security', 'disc');

/**
 * Mark / clear the ANS tag (not qualified for that semester's exam) on one enrollment doc.
 * Semesters offered follow the doc's study year; every save needs the ANS pass code.
 */
export function MarkAnsModal({ student, defaultSemester, onClose, onSaved }: {
  student: Student;
  defaultSemester?: AnsSemester;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const { user } = useAuth();
  const sems = semestersForYear(student.year);
  const marks = student.ansMarks ?? [];
  const markFor = (n: AnsSemester) => marks.find((m) => m.semester === n);

  const [sem, setSem] = useState<AnsSemester | null>(
    defaultSemester && sems?.includes(defaultSemester) ? defaultSemester : sems?.[0] ?? null,
  );
  const [remark, setRemark] = useState(() => (sem ? markFor(sem)?.remark ?? '' : ''));
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const current = sem ? markFor(sem) : undefined;

  function pick(n: AnsSemester) {
    setSem(n);
    setRemark(markFor(n)?.remark ?? '');
    setError('');
  }

  async function run(action: 'mark' | 'clear') {
    if (!sem || !user) return;
    if (code !== ANS_PASSCODE) { setError('Incorrect pass code.'); return; }
    setSaving(true);
    setError('');
    try {
      if (action === 'mark') {
        await markAnsSemester(student.id, {
          semester: sem,
          markedAt: current?.markedAt ?? new Date().toISOString(),
          markedBy: user.uid,
          markedByName: user.email ?? undefined,
          remark,
        });
        onSaved(`${student.studentNameSSLC} marked ANS for ${semLabel(sem)}.`);
      } else {
        await clearAnsSemester(student.id, sem);
        onSaved(`ANS cleared for ${student.studentNameSSLC} (${semLabel(sem)}).`);
      }
      onClose();
    } catch {
      setError('Could not save. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center font-wp">
      <div className="absolute inset-0 bg-black/40" onClick={() => !saving && onClose()} aria-hidden="true" />
      <div
        className="relative bg-white rounded-2xl shadow-xl w-full max-w-md mx-4 border overflow-hidden"
        style={{ borderColor: HAIRLINE, animation: 'modal-enter 0.22s ease-out' }}
      >
        {/* Header */}
        <div className="px-5 pt-4 pb-3 border-b flex items-start gap-3" style={{ borderColor: '#FBE6DA', background: '#FFF8F4' }}>
          <span className="inline-flex items-center justify-center w-9 h-9 rounded-xl border shrink-0" style={{ background: '#FFEDE3', borderColor: `${ANS_HEX}40`, color: ANS_HEX }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="10" y1="14" x2="14" y2="18"/><line x1="14" y1="14" x2="10" y2="18"/>
            </svg>
          </span>
          <div className="min-w-0">
            <h3 className="text-[14px] font-bold" style={{ color: INK }}>Mark ANS — Attendance Not Satisfactory</h3>
            <p className="mt-0.5 text-[12px] text-[#5B6371] truncate">
              <span className="font-medium text-[#262B35]">{student.studentNameSSLC}</span>
              {' · '}{student.regNumber || 'No Reg No'}{' · '}{student.course} · {student.year} · {student.academicYear}
            </p>
          </div>
        </div>

        <div className="px-5 py-4 space-y-4">
          {!sems ? (
            <p className="text-[13px] text-[#B8402F]">This student has no study year set, so no semester can be marked.</p>
          ) : (
            <>
              <div>
                <p className="text-[10px] font-medium uppercase tracking-[0.6px] text-[#8A93A3] mb-1.5">Semester</p>
                <div className="grid grid-cols-2 gap-2">
                  {sems.map((n) => {
                    const m = markFor(n);
                    const selected = sem === n;
                    return (
                      <button
                        key={n}
                        type="button"
                        onClick={() => pick(n)}
                        className="rounded-xl border px-3 py-2 text-left cursor-pointer transition-all"
                        style={selected
                          ? { borderColor: ANS_HEX, background: '#FFEDE3', boxShadow: `0 0 0 2px ${ANS_HEX}33` }
                          : { borderColor: HAIRLINE, background: '#fff' }}
                      >
                        <span className="block text-[13px] font-semibold" style={{ color: INK }}>{semLabel(n)}</span>
                        <span className="mt-0.5 flex items-center gap-1.5 text-[11px] font-medium" style={{ color: m ? ANS_HEX : '#0FA968' }}>
                          <span className="w-1.5 h-1.5 rounded-full" style={{ background: m ? ANS_HEX : '#0FA968' }} />
                          {m ? `ANS since ${formatAnsDate(m.markedAt)}` : 'Regular'}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-[11px] text-[#8A93A3]">
                  Tracking only — the student stays on the confirmed list and in all counts.
                </p>
              </div>

              <label className="block">
                <span className="block text-[10px] font-medium uppercase tracking-[0.6px] text-[#8A93A3] mb-1.5">Remark (optional)</span>
                <input
                  type="text"
                  value={remark}
                  onChange={(e) => setRemark(e.target.value)}
                  placeholder="e.g. Attendance 32%"
                  maxLength={120}
                  className={FIELD}
                />
              </label>

              <label className="block">
                <span className="block text-[10px] font-medium uppercase tracking-[0.6px] text-[#8A93A3] mb-1.5">Pass code</span>
                {/* Not type="password": browsers treat any password field as a login
                    form and auto-fill the site's saved login password into it. A text
                    field masked with -webkit-text-security looks the same but is never
                    touched by the password manager (falls back to a "new-password"
                    field on browsers without that CSS property). */}
                <input
                  type={MASK_VIA_CSS ? 'text' : 'password'}
                  name="ans-pass-code"
                  autoComplete={MASK_VIA_CSS ? 'off' : 'new-password'}
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-form-type="other"
                  style={MASK_VIA_CSS ? ({ WebkitTextSecurity: 'disc' } as CSSProperties) : undefined}
                  value={code}
                  onChange={(e) => { setCode(e.target.value); setError(''); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' && code) void run('mark'); }}
                  placeholder="Enter ANS pass code"
                  autoFocus
                  className={FIELD}
                />
              </label>
              {error && <p className="text-[12px] font-medium text-[#E2533F]">{error}</p>}
            </>
          )}
        </div>

        <div className="px-5 py-3 border-t flex items-center gap-2" style={{ borderColor: '#FBE6DA', background: '#FFFBF8' }}>
          {current && (
            <button
              type="button"
              onClick={() => void run('clear')}
              disabled={saving || !code}
              className="inline-flex items-center rounded-full border border-[#0FA968]/50 bg-white px-3.5 py-1.5 text-[11.5px] font-medium text-[#0B7F4F] hover:bg-[#0FA968]/[0.07] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              Clear ANS ({sem && semLabel(sem)})
            </button>
          )}
          <span className="ml-auto" />
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="inline-flex items-center rounded-full border border-[#E4E7EC] bg-white px-3.5 py-1.5 text-[11.5px] font-medium text-[#5B6371] hover:bg-gray-50 cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          {sems && (
            <button
              type="button"
              onClick={() => void run('mark')}
              disabled={saving || !code || !sem}
              className="inline-flex items-center rounded-full px-4 py-1.5 text-[11.5px] font-medium text-white hover:brightness-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-[filter]"
              style={{ background: `linear-gradient(135deg, #EA580C, ${ANS_HEX})`, boxShadow: `0 3px 10px ${ANS_HEX}40` }}
            >
              {saving ? 'Saving…' : current ? 'Update ANS' : `Mark ANS${sem ? ` · ${semLabel(sem)}` : ''}`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
