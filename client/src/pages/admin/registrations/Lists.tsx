import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, downloadFile, formatDate } from '../../../lib/api';
import { Card, Segmented } from '../dashboard/ui';
import { formatPhone } from '../kit';
import { n, type AttendeeKind, type Filters, type Status } from './data';

interface Person {
  id: number; name: string; phone: string; college: string; city: string; state: string; slot: string | null;
  source: string | null; code: string | null; codeName: string | null; registeredAt: string | null; attended: boolean; bookings: number;
}
interface Attendee {
  id: number; name: string; phone: string; college: string; city: string; state: string; eventId: number; event: string; date: string;
  checkedInAt: string | null; walkIn: boolean; /** 2 = their second event. */ visit: number; source: string | null; code: string | null; codeName: string | null;
}

const TH = ({ children, edge }: { children: ReactNode; edge?: boolean }) => <th className={`whitespace-nowrap py-2.5 font-semibold ${edge ? 'px-5' : 'px-3'}`}>{children}</th>;
const Phone = ({ phone }: { phone: string }) => <a href={`tel:+91${phone}`} className="text-niat-maroon hover:underline">{formatPhone(phone)}</a>;
const InvitedBy = ({ code, name }: { code: string | null; name: string | null }) => (code
  ? <span title={name ? code : undefined}>{name ?? code}</span> : <>—</>);
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();

const STATUSES: { value: Status; label: string }[] = [
  { value: '', label: 'Everyone' }, { value: 'remind', label: 'To remind: booked over a week ahead' }, { value: 'unserved', label: 'Their date had no event' },
  { value: 'missed', label: 'Missed their date' }, { value: 'not_attended', label: 'Not attended' }, { value: 'attended', label: 'Attended' },
];

/** Everyone who registered: one line per person, with the latest slot they booked. */
export function People({ filters }: { filters: Filters }) {
  return (
    <List<Person> filters={filters} path="/platform/registrations/people" exportPath="/platform/registrations/export" extra={{ status: filters.status }}
      title="Registered people" noun={['person', 'people']} note="one line each, with the latest slot they booked"
      actions={
        <select aria-label="Which people" value={filters.status} onChange={(e) => filters.set({ status: e.target.value })} className="rounded-lg border border-niat-line bg-white px-2.5 py-1.5 text-sm text-niat-text">
          {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>}
      head={<><TH edge>Name</TH><TH>Phone</TH><TH>City</TH><TH>Slot booked</TH><TH>Attended</TH><TH>Source</TH><TH>Invited by</TH><TH edge>School / college</TH></>}
      row={(p) => (
        <tr key={p.id} className="h-10 hover:bg-stone-50">
          <td className="whitespace-nowrap px-5 font-semibold text-niat-text">{p.name}
            {p.bookings > 1 && <span className="ml-2 whitespace-nowrap rounded-full bg-stone-100 px-1.5 py-px text-[11px] font-semibold text-niat-muted">booked {p.bookings} times</span>}</td>
          <td className="whitespace-nowrap px-3 tabular-nums"><Phone phone={p.phone} /></td>
          <td className="whitespace-nowrap px-3 text-niat-muted">{p.city}</td>
          <td className="whitespace-nowrap px-3 text-niat-muted">{p.slot ? formatDate(p.slot) : '—'}</td>
          <td className="whitespace-nowrap px-3">{p.attended ? <span className="font-medium text-emerald-700">✓ Yes</span> : <span className="text-niat-muted">Not yet</span>}</td>
          <td className="max-w-[8rem] truncate px-3 text-niat-muted">{p.source ?? '—'}</td>
          <td className="max-w-[8rem] truncate px-3 text-niat-muted"><InvitedBy code={p.code} name={p.codeName} /></td>
          <td className="max-w-[14rem] truncate px-5 text-niat-muted" title={p.college}>{p.college || '—'}</td>
        </tr>
      )} />
  );
}

/** Everyone who checked in: one line per person and event. */
export function Attendees({ filters }: { filters: Filters }) {
  return (
    <List<Attendee> filters={filters} path="/platform/registrations/attendees" exportPath="/platform/registrations/attendees/export" extra={{ status: filters.status }}
      title="Attendees" noun={['check-in', 'check-ins']} note="one line for each event a person came to"
      actions={<Segmented<AttendeeKind> label="Who" value={filters.status as AttendeeKind} onChange={(status) => filters.set({ status })}
        options={[{ value: '', label: 'Everyone' }, { value: 'returning', label: 'Came again' }, { value: 'walk_in', label: 'Walk-ins' }]} />}
      head={<><TH edge>Name</TH><TH>Phone</TH><TH>Event</TH><TH>City</TH><TH>Checked in</TH><TH>Source</TH><TH>Invited by</TH><TH edge>School / college</TH></>}
      row={(a) => (
        <tr key={a.id} className="h-10 hover:bg-stone-50">
          <td className="whitespace-nowrap px-5 font-semibold text-niat-text">{a.name}
            {a.visit > 1 && <span className="ml-2 whitespace-nowrap rounded-full bg-emerald-50 px-1.5 py-px text-[11px] font-semibold text-emerald-800">{a.visit === 2 ? '2nd' : a.visit === 3 ? '3rd' : `${a.visit}th`} visit</span>}
            {a.walkIn && <span className="ml-2 whitespace-nowrap rounded-full bg-niat-cream px-1.5 py-px text-[11px] font-semibold text-[#7A4B00]">Walk-in</span>}</td>
          <td className="whitespace-nowrap px-3 tabular-nums"><Phone phone={a.phone} /></td>
          <td className="max-w-[14rem] truncate px-3"><Link to={`/admin/events/${a.eventId}`} className="text-niat-text hover:text-niat-maroon hover:underline" title={a.event}>{a.event}</Link></td>
          <td className="whitespace-nowrap px-3 text-niat-muted">{a.city || '—'}</td>
          <td className="whitespace-nowrap px-3 text-niat-muted">{formatDate(a.date)}{a.checkedInAt ? `, ${time(a.checkedInAt)}` : ''}</td>
          <td className="max-w-[8rem] truncate px-3 text-niat-muted">{a.source ?? '—'}</td>
          <td className="max-w-[8rem] truncate px-3 text-niat-muted"><InvitedBy code={a.code} name={a.codeName} /></td>
          <td className="max-w-[14rem] truncate px-5 text-niat-muted" title={a.college}>{a.college || '—'}</td>
        </tr>
      )} />
  );
}

/** A searchable table of the newest 200 rows; the CSV has them all. */
function List<T>({ filters, path, exportPath, extra, title, noun, note, actions, head, row }: {
  filters: Filters; path: string; exportPath: string; extra?: Record<string, string>; title: string; noun: [string, string]; note: string;
  actions?: ReactNode; head: ReactNode; row: (item: T) => ReactNode;
}) {
  const [q, setQ] = useState(filters.q);
  const [list, setList] = useState<{ total: number; rows: T[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const params = new URLSearchParams(filters.query);
  for (const [key, value] of Object.entries({ ...extra, q: q.trim() })) if (value) params.set(key, value);
  const query = params.toString();

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api<{ total: number; rows: T[] }>(`${path}?${query}`, { signal: controller.signal })
        .then((r) => { setList(r); setError(null); })
        .catch((err) => { if ((err as Error).name !== 'AbortError') setError((err as Error).message); });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [path, query]);

  const exportList = async () => {
    setExporting(true);
    try {
      await downloadFile(`${exportPath}?${query}`, `${title.toLowerCase().replace(/\s+/g, '-')}.csv`);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <Card title={title} subtitle={list ? `${n(list.total)} ${list.total === 1 ? noun[0] : noun[1]}, ${note}` : 'Loading…'}
      actions={<>
        {actions}
        <input type="search" aria-label={`Search ${title.toLowerCase()}`} placeholder="Name, phone, college…" value={q}
          onChange={(e) => { setQ(e.target.value); filters.set({ q: e.target.value.trim() }); }}
          className="w-52 rounded-lg border border-niat-line bg-white px-2.5 py-1.5 text-sm outline-none focus:border-niat-maroon focus:ring-4 focus:ring-niat-maroon/10" />
        <button type="button" className="btn-secondary px-3 py-1.5 text-sm" onClick={exportList} disabled={exporting || !list?.total}>{exporting ? 'Exporting…' : 'Export CSV'}</button>
      </>}>
      {error && <p role="alert" className="mb-3 rounded-lg bg-niat-pink px-3 py-2 text-sm text-niat-maroon-dark">{error}</p>}
      {list?.rows.length === 0 ? <p className="rounded-xl bg-niat-warm-white px-4 py-8 text-center text-sm text-niat-muted">No one matches these filters.</p> : (
        <div className="-mx-5 max-h-[38rem] overflow-auto border-y border-niat-line">
          <table className="w-full text-left text-[13px]">
            <thead className="sticky top-0 z-10 bg-niat-warm-white text-xs text-niat-muted"><tr>{head}</tr></thead>
            <tbody className="divide-y divide-niat-line/60">{list?.rows.map(row)}</tbody>
          </table>
        </div>
      )}
      {list && list.rows.length < list.total && <p className="mt-3 text-sm text-niat-muted">Showing the newest {list.rows.length} of {n(list.total)}. Export the CSV for the full list.</p>}
    </Card>
  );
}
