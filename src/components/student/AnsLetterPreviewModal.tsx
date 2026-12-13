import { useEffect, useState } from 'react';
import type { AnsLetterRecord, Student } from '../../types';
import { buildAnsLetterHTML, generateAnsLetter } from '../../utils/ansLetter';
import { saveAnsLetterRecord } from '../../services/ansLetterService';
import { useAuth } from '../../contexts/AuthContext';

interface Props {
  student: Student;
  onClose: () => void;
  /** View an already-issued letter for reference — reprinting won't add another ansHistory entry. */
  readOnly?: boolean;
  /** The issued letter being viewed — dates the letter with its issue date instead of today. */
  record?: AnsLetterRecord;
}

function fmtIssued(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function AnsLetterPreviewModal({ student, onClose, readOnly = false, record }: Props) {
  const { user } = useAuth();
  const [previewHtml, setPreviewHtml] = useState('');

  useEffect(() => {
    setPreviewHtml(buildAnsLetterHTML(student, record?.issuedAt));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [student.id, record?.id]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function handlePrint() {
    generateAnsLetter(student, record?.issuedAt);
    if (user && !readOnly) {
      void saveAnsLetterRecord(student.id, {
        studentId: student.id,
        studentName: student.studentNameSSLC,
        regNumber: student.regNumber ?? '',
        fatherName: student.fatherName,
        course: student.course,
        year: student.year,
        academicYear: student.academicYear,
        issuedAt: new Date().toISOString(),
        issuedBy: user.uid,
      });
    }
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ animation: 'backdrop-enter 0.18s ease-out' }}
    >
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div
        className="font-wp relative bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        style={{ width: '860px', maxWidth: '100%', maxHeight: 'calc(100vh - 3rem)', animation: 'modal-enter 0.22s ease-out' }}
        onClick={(e) => e.stopPropagation()}
      >

        {/* ── Header ── */}
        <div className="px-5 py-3.5 flex items-center justify-between shrink-0" style={{ background: 'linear-gradient(135deg, #E08A00, #9A5B00)' }}>
          <div className="min-w-0 flex-1 flex items-center gap-2 flex-wrap">
            <h2 className="text-[14px] font-bold text-white flex items-center gap-2 shrink-0">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-white/20 ring-1 ring-white/40 shrink-0">
                <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <polyline points="6 9 6 2 18 2 18 9"/>
                  <path d="M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/>
                  <rect x="6" y="14" width="12" height="8"/>
                </svg>
              </span>
              {readOnly ? 'ANS Letter — Reference View' : 'Print Preview — ANS Letter'}
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full text-[10px] font-semibold px-2.5 py-0.5 bg-white/20 text-white border border-white/40 truncate max-w-xs">
              {student.studentNameSSLC}
            </span>
            {record && fmtIssued(record.issuedAt) && (
              <span className="inline-flex items-center rounded-full text-[10px] font-semibold px-2.5 py-0.5 bg-white/20 text-white border border-white/40 shrink-0">
                Issued {fmtIssued(record.issuedAt)}
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            className="flex items-center justify-center w-7 h-7 rounded-full bg-white/20 hover:bg-white/35 text-white text-lg leading-none transition-colors cursor-pointer shrink-0 ml-3"
          >
            ×
          </button>
        </div>

        {/* ── Info banner ── */}
        <div className="px-4 py-2 bg-[#FFF9EF] border-b border-[#F6E3C4] flex items-center gap-2 shrink-0">
          <svg className="w-3.5 h-3.5 text-[#E08A00] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="10"/>
            <line x1="12" y1="8" x2="12" y2="12"/>
            <line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          <span className="text-xs font-medium text-[#9A5B00]">
            {readOnly
              ? `Reference copy${record && fmtIssued(record.issuedAt) ? ` dated ${fmtIssued(record.issuedAt)} (as issued)` : ''}, built from the student's current details — reprinting will not add another record to the history.`
              : 'Prints on a single A4 sheet — Intimation Letter with tear-off mailing section.'}
          </span>
        </div>

        {/* ── Preview iframe ── */}
        <div className="flex-1 overflow-auto min-h-0 bg-slate-300">
          {previewHtml ? (
            <iframe
              srcDoc={previewHtml}
              title="ANS Letter Print Preview"
              className="w-full border-0 block"
              style={{ height: '900px' }}
            />
          ) : (
            <div className="flex items-center justify-center h-64">
              <div className="skeleton h-4 w-32 rounded" />
            </div>
          )}
        </div>

        {/* ── Footer ── */}
        <div className="px-5 py-3 border-t border-[#F6E3C4] bg-[#FFFAF2] shrink-0 flex items-center justify-between">
          <span className="text-[11px] font-medium text-[#8A93A3]">
            {readOnly ? 'Viewing for reference only' : 'Verify all details before printing'}
          </span>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="rounded-full border border-[#E08A00]/45 bg-white px-4 py-1.5 text-xs font-medium text-[#9A5B00] hover:bg-[#E08A00]/[0.08] cursor-pointer transition-colors"
            >
              Close
            </button>
            <button
              onClick={handlePrint}
              style={{ background: 'linear-gradient(135deg, #E08A00, #9A5B00)', boxShadow: '0 3px 10px #E08A0040' }}
              className="rounded-full text-white px-4 py-1.5 text-xs font-medium hover:brightness-95 transition-[filter] flex items-center gap-1.5 cursor-pointer"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <polyline points="6 9 6 2 18 2 18 9"/>
                <path d="M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/>
                <rect x="6" y="14" width="12" height="8"/>
              </svg>
              {readOnly ? 'Reprint' : 'Print'}
            </button>
          </div>
        </div>

      </div>
    </div>
  );
}
