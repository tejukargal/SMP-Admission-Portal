import { useState, useRef, useEffect, type ChangeEvent, type DragEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../components/common/Button';
import { parseResultPdf, type ParsedResultLedger } from '../utils/resultPdfParser';
import { importExamResults, loadStudentLookup, type ImportResultsSummary, type StudentLookup } from '../services/resultService';
import { sittingOf } from '../utils/resultStanding';
import { useResults } from '../hooks/useResults';

type Phase = 'select' | 'review' | 'importing' | 'done';
type ItemStatus = 'parsing' | 'ready' | 'error' | 'unsupported' | 'importing' | 'done' | 'failed';

interface FileItem {
  id: number;
  file: File;
  name: string;
  status: ItemStatus;
  include: boolean;
  ledger?: ParsedResultLedger;
  error?: string;
  progress?: { current: number; total: number };
  summary?: ImportResultsSummary;
}

/** Courses in the file, read from each Reg No (a combined ledger PDF holds all five). */
function ledgerCourses(ledger: ParsedResultLedger): string[] {
  const set = new Set<string>();
  for (const r of ledger.results) {
    const m = r.regNumber.match(/^\d{3}([A-Z]{2})\d/);
    if (m) set.add(m[1]);
  }
  if (set.size === 0 && ledger.course) set.add(ledger.course);
  return Array.from(set).sort();
}

const isPdf = (f: File) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

/** Import order: oldest sitting first; within a sitting, "before revaluation"
 *  printings before the rest, so the later (after-revaluation) file wins. */
function importOrder(a: FileItem, b: FileItem): number {
  const ka = a.ledger ? sittingOf(a.ledger.examSession).key : '';
  const kb = b.ledger ? sittingOf(b.ledger.examSession).key : '';
  const ra = /before/i.test(a.name) ? 0 : 1;
  const rb = /before/i.test(b.name) ? 0 : 1;
  return ka.localeCompare(kb) || ra - rb || a.name.localeCompare(b.name);
}

const STATUS_STYLE: Record<ItemStatus, string> = {
  parsing: 'bg-blue-50 text-blue-700',
  ready: 'bg-emerald-50 text-emerald-700',
  error: 'bg-red-50 text-red-700',
  unsupported: 'bg-gray-100 text-gray-500',
  importing: 'bg-blue-50 text-blue-700',
  done: 'bg-emerald-50 text-emerald-700',
  failed: 'bg-red-50 text-red-700',
};
const STATUS_LABEL: Record<ItemStatus, string> = {
  parsing: 'Reading…',
  ready: 'Ready',
  error: 'Could not read',
  unsupported: 'Skipped',
  importing: 'Importing…',
  done: 'Imported',
  failed: 'Failed',
};

export function ImportResults() {
  const navigate = useNavigate();
  const { refetch } = useResults();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  const [phase, setPhase] = useState<Phase>('select');
  const [items, setItems] = useState<FileItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [globalError, setGlobalError] = useState('');

  // Folder picker: "webkitdirectory" isn't in React's input typings.
  useEffect(() => {
    dirInputRef.current?.setAttribute('webkitdirectory', '');
  }, []);

  function patch(id: number, p: Partial<FileItem>) {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...p } : it)));
  }

  async function addFiles(files: File[]) {
    if (files.length === 0) return;
    setGlobalError('');
    const fresh: FileItem[] = files
      .slice()
      .sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name))
      .map((file) => ({
        id: nextId.current++,
        file,
        name: file.webkitRelativePath || file.name,
        status: isPdf(file) ? 'parsing' : 'unsupported',
        include: isPdf(file),
        error: isPdf(file) ? undefined : 'Not a PDF; only Result Ledger PDFs are imported',
      }));
    setItems((prev) => [...prev, ...fresh]);
    setPhase('review');

    // Parse one at a time: pdf.js work is heavy, and the list fills in as it goes.
    for (const it of fresh) {
      if (it.status !== 'parsing') continue;
      try {
        const ledger = await parseResultPdf(it.file);
        if (ledger.results.length === 0) {
          patch(it.id, { status: 'error', include: false, error: 'No student records found in this PDF' });
        } else {
          patch(it.id, { status: 'ready', ledger });
        }
      } catch (err) {
        patch(it.id, { status: 'error', include: false, error: err instanceof Error ? err.message : 'Failed to read PDF' });
      }
    }
  }

  function onPick(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    void addFiles(files);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    void addFiles(Array.from(e.dataTransfer.files ?? []));
  }

  const parsing = items.some((it) => it.status === 'parsing');
  const chosen = items.filter((it) => it.include && it.status === 'ready' && it.ledger);
  const chosenRecords = chosen.reduce((n, it) => n + (it.ledger?.results.length ?? 0), 0);

  // Same course + same sitting in two chosen files → the later import overwrites.
  function overlapNote(it: FileItem): string {
    if (!it.ledger || !it.include) return '';
    const sit = sittingOf(it.ledger.examSession).slug;
    const courses = ledgerCourses(it.ledger);
    const others = chosen.filter((o) => o.id !== it.id && o.ledger
      && sittingOf(o.ledger.examSession).slug === sit
      && ledgerCourses(o.ledger).some((c) => courses.includes(c)));
    if (others.length === 0) return '';
    return `Same course & sitting as ${others.map((o) => o.name.split('/').pop()).join(', ')}. The file imported later replaces the earlier one (files named "before…" go first); untick the one you don't want.`;
  }

  async function handleImport() {
    const queue = chosen.slice().sort(importOrder);
    if (queue.length === 0) return;
    setPhase('importing');
    setGlobalError('');
    let lookup: StudentLookup;
    try {
      lookup = await loadStudentLookup();
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Could not load students');
      setPhase('review');
      return;
    }
    for (const it of queue) {
      const ledger = it.ledger!;
      patch(it.id, { status: 'importing', progress: { current: 0, total: ledger.results.length } });
      try {
        const summary = await importExamResults(
          {
            format: ledger.format,
            course: ledger.course,
            collegeCode: ledger.collegeCode,
            examSession: ledger.examSession,
            results: ledger.results,
          },
          (current, total) => patch(it.id, { progress: { current, total } }),
          lookup,
        );
        patch(it.id, { status: 'done', summary });
      } catch (err) {
        patch(it.id, {
          status: 'failed',
          summary: { success: 0, failed: ledger.results.length, errors: [{ regNumber: '', message: err instanceof Error ? err.message : 'Import failed' }] },
        });
      }
    }
    refetch();
    setPhase('done');
  }

  function handleReset() {
    setItems([]);
    setPhase('select');
    setGlobalError('');
  }

  const importedItems = items.filter((it) => it.status === 'done' || it.status === 'failed');
  const importedRecords = importedItems.reduce((n, it) => n + (it.summary?.success ?? 0), 0);
  const skippedRecords = importedItems.reduce((n, it) => n + (it.summary?.failed ?? 0), 0);

  return (
    <div className="max-w-5xl space-y-4">
      {/* ── File picker / drop zone ── */}
      {(phase === 'select' || phase === 'review') && (
        <section className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
          <h3 className="text-base font-semibold text-gray-800 mb-4">
            {phase === 'select' ? 'Select Result Ledger PDFs' : 'Add more files'}
          </h3>
          <div
            className={`border-2 border-dashed rounded-lg text-center transition-colors ${phase === 'select' ? 'p-10' : 'p-5'} ${dragOver ? 'border-blue-400 bg-blue-50' : 'border-gray-300'}`}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
          >
            {phase === 'select' && <div className="text-4xl mb-3">📄</div>}
            <p className="text-sm font-medium text-gray-700">Drop PDF files here, or</p>
            <div className="mt-3 flex items-center justify-center gap-2">
              <Button size="sm" onClick={() => fileInputRef.current?.click()}>Choose files</Button>
              <Button size="sm" variant="secondary" onClick={() => dirInputRef.current?.click()}>Choose a folder</Button>
            </div>
            <p className="text-xs text-gray-400 mt-2">
              Pick several files at once. A chosen folder includes its sub-folders; non-PDF files (e.g. old .xls ledgers) are listed and skipped.
            </p>
          </div>
          <input ref={fileInputRef} type="file" accept=".pdf" multiple className="hidden" onChange={onPick} />
          <input ref={dirInputRef} type="file" multiple className="hidden" onChange={onPick} />
          {phase === 'select' && (
            <p className="mt-4 text-xs text-gray-400">
              Each student is matched to an enrolled student via <strong>Register Number</strong>; unmatched students are still imported.
              Results are grouped by exam sitting (Apr/May or Nov/Dec of a year), however the ledger prints it. Imported results stay hidden
              from students until you publish the sitting from the Results page.
            </p>
          )}
        </section>
      )}

      {/* ── File list ── */}
      {items.length > 0 && (
        <section className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
          <div className="flex items-start justify-between mb-3 gap-4">
            <div>
              <h3 className="text-base font-semibold text-gray-800">
                {phase === 'done' ? 'Import complete' : phase === 'importing' ? 'Importing…' : 'Review files'}
              </h3>
              <p className="text-sm text-gray-500 mt-0.5">
                {phase === 'done'
                  ? `${importedRecords} records imported from ${importedItems.filter((it) => it.status === 'done').length} file(s)${skippedRecords ? ` · ${skippedRecords} skipped` : ''}`
                  : `${chosen.length} file${chosen.length === 1 ? '' : 's'} selected · ${chosenRecords} student records${parsing ? ' · still reading files…' : ''}`}
              </p>
            </div>
            {phase === 'review' && (
              <button className="text-xs text-gray-400 hover:text-gray-600 underline cursor-pointer shrink-0" onClick={handleReset}>
                Clear list
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-gray-500 border-b border-gray-100">
                  <th className="pb-2 pr-3 font-medium w-6"></th>
                  <th className="pb-2 pr-3 font-medium">File</th>
                  <th className="pb-2 pr-3 font-medium">Course</th>
                  <th className="pb-2 pr-3 font-medium">Exam sitting</th>
                  <th className="pb-2 pr-3 font-medium text-right">Students</th>
                  <th className="pb-2 pr-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => {
                  const note = phase === 'review' ? overlapNote(it) : '';
                  const sit = it.ledger ? sittingOf(it.ledger.examSession) : null;
                  return (
                    <tr key={it.id} className="border-b border-gray-50 align-top">
                      <td className="py-2 pr-3">
                        <input
                          type="checkbox"
                          checked={it.include}
                          disabled={phase !== 'review' || it.status !== 'ready'}
                          onChange={(e) => patch(it.id, { include: e.target.checked })}
                          aria-label={`Include ${it.name}`}
                        />
                      </td>
                      <td className="py-2 pr-3 text-gray-700">
                        <div className="font-medium break-all">{it.name}</div>
                        {it.error && <div className="text-[11px] text-gray-400 mt-0.5">{it.error}</div>}
                        {note && <div className="text-[11px] text-amber-700 mt-0.5">{note}</div>}
                        {it.summary && it.summary.errors.length > 0 && (
                          <div className="text-[11px] text-red-600 mt-0.5">
                            {it.summary.errors.slice(0, 3).map((e) => `${e.regNumber ? `${e.regNumber}: ` : ''}${e.message}`).join(' · ')}
                            {it.summary.errors.length > 3 && ` · +${it.summary.errors.length - 3} more`}
                          </div>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-gray-700">{it.ledger ? ledgerCourses(it.ledger).join(', ') : '—'}</td>
                      <td className="py-2 pr-3 text-gray-700">
                        {sit && it.ledger ? (
                          <>
                            <div className="font-medium">{sit.label}</div>
                            {it.ledger.examSession !== sit.label && (
                              <div className="text-[11px] text-gray-400">printed “{it.ledger.examSession}”</div>
                            )}
                          </>
                        ) : '—'}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums text-gray-700">
                        {it.status === 'importing' && it.progress
                          ? `${it.progress.current}/${it.progress.total}`
                          : it.summary ? it.summary.success : it.ledger?.results.length ?? '—'}
                      </td>
                      <td className="py-2 pr-3">
                        <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[it.status]}`}>
                          {STATUS_LABEL[it.status]}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {globalError && <p className="mt-4 text-sm text-red-600 bg-red-50 rounded-md px-4 py-3">{globalError}</p>}

          <div className="mt-5 flex gap-3">
            {phase === 'review' && (
              <>
                <Button size="lg" disabled={parsing || chosen.length === 0} onClick={() => { void handleImport(); }}>
                  {parsing ? 'Reading files…' : `Import ${chosen.length} file${chosen.length === 1 ? '' : 's'} (${chosenRecords} records)`}
                </Button>
                <Button size="lg" variant="secondary" onClick={handleReset}>Cancel</Button>
              </>
            )}
            {phase === 'done' && (
              <>
                <Button onClick={() => navigate('/results')}>View Results</Button>
                <Button variant="secondary" onClick={handleReset}>Import more files</Button>
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
