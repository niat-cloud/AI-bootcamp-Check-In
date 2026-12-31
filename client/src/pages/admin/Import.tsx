import ConfirmButton from '../../components/ConfirmButton';
import { useEffect, useMemo, useState } from 'react';
import { api, type EventInfo } from '../../lib/api';
import { downloadCsv, fieldsFor, guessMapping, normalizePhone, parseFile, type FieldKey, type ParsedSheet } from '../../lib/parseSheet';
import { NoEvent, PageHeader, useAdmin } from './AdminLayout';
import AutoList from './AutoList';
import { EmptyState, Icons } from './kit';

/** A blank file with the right headings, so the team fills the list in a shape the import reads first time. */
function downloadTemplate(college: boolean) {
  const header = fieldsFor(college).map((f) => f.label).join(',');
  const url = URL.createObjectURL(new Blob(['\uFEFF' + header + '\r\n'], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'participants-template.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const STEPS = ['Choose a file', 'Match the columns', 'Import'];

function Steps({ current }: { current: number }) {
  return (
    <ol className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm sm:gap-x-2" aria-label="Import steps">
      {STEPS.map((label, i) => {
        const state = i < current ? 'done' : i === current ? 'now' : 'next';
        return (
          <li key={label} className="flex items-center gap-2" aria-current={state === 'now' ? 'step' : undefined}>
            <span className={`grid h-6 w-6 place-items-center rounded-full text-xs font-bold ${
              state === 'done' ? 'bg-emerald-600 text-white' : state === 'now' ? 'bg-niat-maroon text-white' : 'bg-stone-200 text-niat-muted'}`}>
              {state === 'done' ? '✓' : i + 1}
            </span>
            <span className={state === 'next' ? 'text-niat-muted' : 'font-semibold text-niat-text'}>{label}</span>
            {i < STEPS.length - 1 && <span className="mx-1 hidden h-px w-8 bg-niat-line sm:block" aria-hidden="true" />}
          </li>
        );
      })}
    </ol>
  );
}

interface ImportSummary {
  totalRows: number;
  valid: number;
  imported: number;
  alreadyRegistered: number;
  newPeople: number;
  returningPeople: number;
  classroomsCreated?: number;
  rejected: { rowNumber: number; name: string; phone: string; reason: string }[];
}

type Issue = 'Empty row' | 'Missing name' | 'Missing phone number' | 'Invalid phone number' | 'Duplicate phone in file' | 'Missing classroom';

export default function Import() {
  const { event } = useAdmin();
  const [file, setFile] = useState<File | null>(null);
  const [sheet, setSheet] = useState<ParsedSheet | null>(null);
  const [mapping, setMapping] = useState<Record<FieldKey, number> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [participantCount, setParticipantCount] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const college = event?.checkinEnabled === false;
  const FIELDS = fieldsFor(college);

  const [importsKey, setImportsKey] = useState(0);
  const loadCount = () => {
    if (event) api<{ total: number }>(`/events/${event.id}/participants?slot=this`).then((r) => setParticipantCount(r.total));
    setImportsKey((k) => k + 1);
  };
  useEffect(loadCount, [event?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const onFile = async (f: File | undefined) => {
    setError(null);
    setSummary(null);
    setSheet(null);
    if (!f) return;
    if (!/\.(xlsx|xls|csv)$/i.test(f.name)) {
      setError('Please choose an .xlsx or .csv file.');
      return;
    }
    try {
      const parsed = await parseFile(f);
      if (!parsed.headers.length) throw new Error('The file appears to be empty.');
      setFile(f);
      setSheet(parsed);
      setMapping(guessMapping(parsed.headers));
    } catch (err) {
      setError(`Could not read the file: ${(err as Error).message}`);
    }
  };

  const analysed = useMemo(() => {
    if (!sheet || !mapping) return null;
    const seen = new Map<string, number>();
    return sheet.rows.map((r) => {
      const get = (k: FieldKey) => (mapping[k] >= 0 ? r.cells[mapping[k]] : '');
      const values = {
        name: get('name'), phone: get('phone'), schoolCollege: get('schoolCollege'), className: get('className'),
        parentPhone: get('parentPhone'), parentName: get('parentName'), location: get('location'), source: get('source'),
        classroom: college ? get('classroom') : '',
      };
      let issue: Issue | null = null;
      const phone = normalizePhone(values.phone);
      if (r.cells.every((c) => !c)) issue = 'Empty row';
      else if (!values.name) issue = 'Missing name';
      else if (!values.phone) issue = 'Missing phone number';
      else if (!phone) issue = 'Invalid phone number';
      else if (seen.has(phone)) issue = 'Duplicate phone in file';
      else if (college && !values.classroom) issue = 'Missing classroom';
      if (phone && !seen.has(phone) && !issue) seen.set(phone, r.rowNumber);
      return { rowNumber: r.rowNumber, ...values, issue };
    });
  }, [sheet, mapping, college]);

  const valid = analysed?.filter((r) => !r.issue) ?? [];
  const problems = analysed?.filter((r) => r.issue) ?? [];
  const missingRequired = mapping ? FIELDS.filter((f) => f.required && mapping[f.key] < 0) : [];
  const withoutSource = !college && mapping && mapping.source >= 0 ? valid.filter((r) => !r.source).length : 0;
  const classrooms = college ? new Set(valid.map((r) => r.classroom.trim().replace(/\s+/g, ' ').toLowerCase())).size : 0;

  const doImport = async () => {
    if (!event || !analysed) return;
    setBusy(true);
    setError(null);
    try {
      // Send every row (including problem rows) so the server's summary accounts for all of them.
      const result = await api<ImportSummary>(`/events/${event.id}/import`, {
        body: { rows: analysed.map(({ issue: _issue, ...r }) => r), fileName: file?.name },
      });
      setSummary(result);
      setSheet(null);
      loadCount();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!event) return <NoEvent />;
  if (event.status === 'completed') {
    return (
      <div>
        <PageHeader title="Import Participants" />
        <EmptyState icon={Icons.upload} title="This event is completed">Create a new event to import participants for it.</EmptyState>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Import Participants"
        subtitle={<>{event.name} · <b className="font-semibold text-niat-text tabular-nums">{participantCount ?? '…'}</b> registered for this event</>}
        actions={<button type="button" className="btn-secondary" onClick={() => downloadTemplate(college)}>{Icons.download} Blank template</button>}
      />

      <AutoList event={event} onChanged={loadCount} />

      <Steps current={summary ? 3 : sheet ? 1 : 0} />

      <div className="card">
        <label
          className={`group flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors ${
            dragging ? 'border-niat-maroon bg-niat-pink/50' : 'border-niat-line bg-niat-warm-white/50 hover:border-niat-maroon/50 hover:bg-niat-cream/40'}`}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); onFile(e.dataTransfer.files[0]); }}
        >
          <span className={`grid h-14 w-14 place-items-center rounded-2xl bg-white text-niat-maroon shadow-sm transition-transform duration-200 [&>svg]:h-7 [&>svg]:w-7 ${dragging ? '-translate-y-1' : 'group-hover:-translate-y-0.5'}`}>
            {Icons.upload}
          </span>
          <span className="mt-4 text-lg font-bold text-niat-text">{dragging ? 'Drop it here' : file && sheet ? `Replace ${file.name}` : 'Drop an Excel or CSV file here'}</span>
          <span className="mt-1 text-sm text-niat-muted">or <span className="font-semibold text-niat-maroon underline-offset-2 group-hover:underline">choose a file</span> · .xlsx, .xls or .csv</span>
          <span className="mt-5 flex flex-wrap justify-center gap-1.5">
            {FIELDS.map((f) => (
              <span key={f.key} className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${f.required ? 'bg-niat-maroon/10 text-niat-maroon' : 'bg-stone-100 text-niat-muted'}`}>
                {f.label}{f.required ? '' : ' · optional'}
              </span>
            ))}
          </span>
          <span className="mt-2 text-xs text-niat-muted">Columns can be in any order, with any heading. You match them in the next step.</span>
          <input type="file" accept=".xlsx,.xls,.csv" className="sr-only" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {error && <p className="mt-4 rounded-lg border border-niat-maroon/20 bg-niat-pink px-3 py-2.5 text-sm font-medium text-niat-maroon" role="alert">{error}</p>}
      </div>

      {sheet && mapping && analysed && (
        <div className="card mt-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold">{file?.name}</h2>
              <p className="mt-1 text-3xl font-bold tabular-nums">{valid.length} <span className="text-lg font-semibold text-niat-muted">students ready</span></p>
              {college && valid.length > 0 && <p className="mt-1 text-niat-muted">in <b className="text-niat-text tabular-nums">{classrooms}</b> classroom{classrooms === 1 ? '' : 's'}</p>}
              {problems.length > 0 && <p className="mt-1 text-amber-700">{problems.length} row{problems.length > 1 ? 's' : ''} need attention (listed below — they will not be imported)</p>}
            </div>
            <button className="btn-primary px-6 py-3 text-lg" disabled={busy || valid.length === 0 || missingRequired.length > 0} onClick={doImport}>
              {busy ? 'Importing…' : `Import ${valid.length} Students`}
            </button>
          </div>

          <div className="mt-5 grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {FIELDS.map((f) => (
              <label key={f.key} className="block">
                <span className="label">{mapping[f.key] >= 0 ? '✓' : f.required ? '✗' : '○'} {f.label}{f.required ? '' : ' (optional)'}</span>
                <select
                  className={`input ${f.required && mapping[f.key] < 0 ? 'border-rose-400' : ''}`}
                  value={mapping[f.key]}
                  onChange={(e) => setMapping({ ...mapping, [f.key]: Number(e.target.value) })}
                >
                  <option value={-1}>— not in file —</option>
                  {sheet.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                </select>
              </label>
            ))}
          </div>
          {missingRequired.length > 0 && (
            <p className="mt-3 text-sm text-rose-600">Choose a column for: {missingRequired.map((f) => f.label).join(', ')}</p>
          )}
          {college
            ? <p className="mt-3 text-sm text-niat-muted">Each new classroom name becomes a classroom of this event. Students can only team up with classmates in the same classroom.</p>
            : <p className="mt-3 text-sm text-niat-muted">Source is only visible to admins. Students never see it when they check in.</p>}
          {withoutSource > 0 && (
            <p className="mt-1 text-sm text-amber-700">
              {withoutSource} student{withoutSource > 1 ? 's have' : ' has'} no source in the file. They will be imported and shown as “Not specified” on the dashboard.
            </p>
          )}

          <h3 className="mt-6 font-semibold">Preview (first 8 rows)</h3>
          <PreviewTable rows={valid.slice(0, 8)} college={college} />

          {problems.length > 0 && (
            <>
              <div className="mt-6 flex items-center justify-between">
                <h3 className="font-semibold text-amber-800">Rows that need attention ({problems.length})</h3>
                <button className="btn-secondary text-sm" onClick={() => downloadCsv('rows-to-fix.csv', problems.map((p) => ({
                  Row: p.rowNumber, Issue: p.issue, Name: p.name, Phone: p.phone, 'School/College': p.schoolCollege, Class: p.className,
                  Area: p.location, Source: p.source, ...(college ? { Classroom: p.classroom } : {}),
                })))}>Download list</button>
              </div>
              <PreviewTable rows={problems.slice(0, 50)} showIssue college={college} />
              {problems.length > 50 && <p className="mt-2 text-sm text-niat-muted">…and {problems.length - 50} more (download the list to see all).</p>}
            </>
          )}
        </div>
      )}

      {summary && <SummaryCard summary={summary} />}
      {!sheet && <CopyFromPrevious event={event} onDone={loadCount} />}
      {!sheet && <PastImports event={event} refreshKey={importsKey} onChanged={loadCount} />}
    </div>
  );
}

function PreviewTable({ rows, showIssue, college }: {
  rows: { rowNumber: number; name: string; phone: string; schoolCollege: string; className: string; location: string; source: string; classroom: string; issue: string | null }[];
  showIssue?: boolean;
  college?: boolean;
}) {
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-niat-line text-niat-muted">
          <tr><th className="py-2 pr-3">Row</th>{showIssue && <th className="pr-3">Issue</th>}<th className="pr-3">Name</th><th className="pr-3">Phone</th><th className="pr-3">School/College</th><th className="pr-3">Class</th><th className="pr-3">Area</th>{college ? <th>Classroom</th> : <th>Source</th>}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.rowNumber} className="border-b border-niat-line/60">
              <td className="py-1.5 pr-3 font-mono text-niat-muted/70">{r.rowNumber}</td>
              {showIssue && <td className="pr-3 font-medium text-amber-700">{r.issue}</td>}
              <td className="pr-3">{r.name}</td>
              <td className="pr-3 font-mono">{r.phone}</td>
              <td className="pr-3">{r.schoolCollege}</td>
              <td className="pr-3">{r.className}</td>
              <td className="pr-3">{r.location}</td>
              <td>{college ? r.classroom : r.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SummaryCard({ summary }: { summary: ImportSummary }) {
  return (
    <div className="card mt-6 border-emerald-200 bg-emerald-50/50">
      <h2 className="text-lg font-semibold text-emerald-800">Import complete</h2>
      <dl className="mt-4 grid gap-4 sm:grid-cols-4">
        <Stat label="Rows in file" value={summary.totalRows} />
        <Stat label="Added to this event" value={summary.imported} />
        <Stat label="Already registered" value={summary.alreadyRegistered} />
        <Stat label="Not imported" value={summary.rejected.length} warn={summary.rejected.length > 0} />
      </dl>
      <p className="mt-3 text-sm text-niat-muted">
        {summary.newPeople} new people, {summary.returningPeople} returning from earlier events (their details were updated from this file).
        {summary.classroomsCreated ? ` ${summary.classroomsCreated} new classroom${summary.classroomsCreated > 1 ? 's were' : ' was'} added to the event.` : ''}
      </p>
      {summary.rejected.length > 0 && (
        <div className="mt-4">
          <button className="btn-secondary text-sm" onClick={() => downloadCsv('not-imported.csv', summary.rejected.map((r) => ({ Row: r.rowNumber, Reason: r.reason, Name: r.name, Phone: r.phone })))}>
            Download {summary.rejected.length} rows that were not imported
          </button>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div>
      <dt className="text-sm text-niat-muted">{label}</dt>
      <dd className={`text-2xl font-bold ${warn ? 'text-amber-700' : ''}`}>{value}</dd>
    </div>
  );
}

interface ImportBatch {
  id: number;
  kind: 'file' | 'copy';
  label: string;
  addedCount: number;
  createdBy: string | null;
  createdAt: string;
  removedAt: string | null;
  remaining: number;
  arrived: number;
}

/** Every import of this event, with a Remove button for a wrong one (people who already arrived are kept). */
export function PastImports({ event, refreshKey, onChanged }: { event: EventInfo; refreshKey: number; onChanged: () => void }) {
  const [data, setData] = useState<{ batches: ImportBatch[]; earlier: { remaining: number; arrived: number } } | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const load = () => api<typeof data>(`/events/${event.id}/imports`).then(setData).catch(() => {});
  useEffect(() => { load(); }, [event.id, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const remove = async (id: number | 'earlier') => {
    try {
      const r = await api<{ removed: number; kept: number }>(`/events/${event.id}/imports/${id}/remove`, { method: 'POST' });
      setMessage({ tone: 'ok', text: `Removed ${r.removed} from this event.${r.kept ? ` Kept ${r.kept} who already arrived (remove them on the Participants page if needed).` : ''}` });
      load();
      onChanged();
    } catch (err) {
      setMessage({ tone: 'error', text: (err as Error).message });
    }
  };

  const rows = [
    ...(data?.batches ?? []).map((b) => ({ key: String(b.id), id: b.id as number | 'earlier', title: b.label,
      sub: `${new Date(b.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${b.createdBy ? ` · ${b.createdBy}` : ''} · added ${b.addedCount}`,
      remaining: b.remaining, arrived: b.arrived })),
    ...(data && data.earlier.remaining > 0 ? [{ key: 'earlier', id: 'earlier' as const, title: 'Earlier imports',
      sub: 'Imported before imports were recorded', remaining: data.earlier.remaining, arrived: data.earlier.arrived }] : []),
  ];
  if (!rows.length) return null;

  return (
    <div className="card mt-6">
      <h2 className="text-lg font-semibold">Past imports</h2>
      <p className="mt-1 text-sm text-niat-muted">Imported the wrong list? Remove it here. Only people who haven’t arrived are removed.</p>
      {message && <p className={`mt-3 rounded-lg px-3 py-2 text-sm ${message.tone === 'ok' ? 'bg-emerald-50 text-emerald-900' : 'bg-niat-pink text-niat-maroon-dark'}`}>{message.text}</p>}
      <ul className="mt-3 divide-y divide-niat-line">
        {rows.map((r) => (
          <li key={r.key} className="flex flex-wrap items-center gap-3 py-3">
            <div className="mr-auto min-w-0">
              <div className="truncate font-semibold">{r.title}</div>
              <div className="text-xs text-niat-muted">{r.sub}</div>
            </div>
            <span className="text-sm text-niat-muted">{r.remaining} registered · {r.arrived} arrived</span>
            {event.status !== 'completed' && r.remaining > r.arrived && (
              <ConfirmButton className="btn-danger py-1.5 text-sm"
                confirmText={`Remove the ${r.remaining - r.arrived} people from “${r.title}” who haven’t arrived?`}
                onConfirm={() => remove(r.id)}>
                Remove this import
              </ConfirmButton>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CopyFromPrevious({ event, onDone }: { event: EventInfo; onDone: () => void }) {
  const [events, setEvents] = useState<EventInfo[]>([]);
  const [source, setSource] = useState('');
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    api<EventInfo[]>('/events').then((all) => setEvents(all.filter((e) => e.id !== event.id && (e.participantCount ?? 0) > 0)));
  }, [event.id]);

  if (events.length === 0) return null;

  const copy = async () => {
    try {
      const r = await api<{ imported: number }>(`/events/${event.id}/copy-from/${source}`, { method: 'POST' });
      setResult(`${r.imported} participants added. People already registered were skipped.`);
      onDone();
    } catch (err) {
      setResult((err as Error).message);
    }
  };

  return (
    <div className="card mt-6">
      <h2 className="text-lg font-semibold">Reuse participants from a previous event</h2>
      <p className="mt-1 text-sm text-niat-muted">Copies the participant list only. Seats and attendance always start fresh.</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <select className="input max-w-sm" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">Choose an event…</option>
          {events.map((e) => <option key={e.id} value={e.id}>{e.name} — {e.date} ({e.participantCount} participants)</option>)}
        </select>
        <button className="btn-secondary" disabled={!source} onClick={copy}>Copy participants</button>
      </div>
      {result && <p className="mt-3 text-sm text-niat-text">{result}</p>}
    </div>
  );
}
