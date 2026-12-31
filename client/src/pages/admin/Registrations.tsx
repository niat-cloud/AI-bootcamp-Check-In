import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, downloadFile, formatDate, type ApiError } from '../../lib/api';
import { PageHeader, useAdmin } from './AdminLayout';
import { Card, Segmented, StatTile } from './dashboard/ui';
import { EmptyState, formatPhone, Icons } from './kit';

interface CityTotals {
  city: string;
  label: string;
  people: number;
  attended: number;
  bookings: number;
  slots: { slot: string | null; people: number; attended: number }[];
}

interface Sync {
  channel: 'sheet' | 'platform' | 'file';
  lastSeenAt: string;
  lastRowsAt: string | null;
  lastResult?: { rejected: { row: number; reason: string }[] } | null;
}

interface Overview {
  total: number;
  cities: CityTotals[];
  needsCity: { text: string; count: number }[];
  cityChoices: { city: string; label: string }[];
  sync: Sync[];
  configured: boolean;
}

interface Person {
  id: number;
  name: string;
  phone: string;
  college: string;
  city: string;
  cityRaw: string;
  slot: string | null;
  source: string | null;
  registeredAt: string | null;
  attended: boolean;
  bookings: number;
}

type Status = '' | 'attended' | 'not_attended';

const n = (v: number) => v.toLocaleString('en-IN');

const ago = (iso: string) => {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

/** The sheet checks in every 10 minutes even with nothing new, so half an hour of silence means it stopped. */
const SILENT_MS = 30 * 60_000;

/** Everyone who ever registered, by city. Events fill themselves from this list. */
export default function Registrations() {
  const { user } = useAdmin();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Overview>('/platform/registrations').then((o) => { setOverview(o); setError(null); }).catch((e: ApiError) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  const people = overview?.cities.reduce((sum, c) => sum + c.people, 0) ?? 0;
  const attended = overview?.cities.reduce((sum, c) => sum + c.attended, 0) ?? 0;
  const isSuper = user.role === 'super_admin';

  return (
    <div className="pb-12">
      <PageHeader title="Registrations"
        subtitle="Everyone who registered, by city. A check-in event lists its city’s people automatically, leaving out those who already attended."
        badge={overview && <SyncPill overview={overview} />} />

      {error && <p role="alert" className="mb-4 rounded-xl bg-niat-pink px-4 py-3 text-sm font-medium text-niat-maroon-dark">{error}</p>}

      {!overview ? (!error && <div className="h-40 animate-pulse rounded-2xl bg-white shadow-[var(--shadow-card)]" aria-busy="true" />) : overview.total === 0 ? (
        <EmptyState icon={Icons.sheet} title="No registrations yet">
          {isSuper
            ? 'Connect the registrations Google Sheet once. After that, new sign-ups appear here within a minute or two.'
            : 'They appear here as soon as people register for your city.'}
        </EmptyState>
      ) : (
        <div className="space-y-4">
          <dl className="grid grid-cols-3 gap-2 sm:gap-3">
            <StatTile label="People" value={n(people)} hint={`${n(overview.total)} registrations in all`} />
            <StatTile label="Attended" value={n(attended)} hint="Checked in at an event on this platform" tone={attended ? 'good' : undefined} />
            <StatTile label="Not attended yet" value={n(people - attended)} hint="Can still be invited" />
          </dl>
          {isSuper && <SyncProblems overview={overview} />}
          {overview.needsCity.length > 0 && <NeedsCity overview={overview} onChanged={load} />}
          <People cities={overview.cities} />
        </div>
      )}
    </div>
  );
}

function SyncPill({ overview }: { overview: Overview }) {
  const live = overview.sync.find((s) => s.channel !== 'file');
  if (!live) return <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-semibold text-stone-700">Google Sheet not connected</span>;
  const silent = live.channel === 'sheet' && Date.now() - new Date(live.lastSeenAt).getTime() > SILENT_MS;
  return (
    <span role="status" className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${
      silent ? 'bg-amber-50 text-amber-900 ring-amber-200' : 'bg-emerald-50 text-emerald-800 ring-emerald-200'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${silent ? 'bg-amber-500' : 'bg-emerald-600'}`} aria-hidden="true" />
      {silent ? `Google Sheet last seen ${ago(live.lastSeenAt)}` : `In sync · ${ago(live.lastSeenAt)}`}
    </span>
  );
}

/** Super admin: rows the last sync could not use, and what to do when the sheet goes quiet. */
function SyncProblems({ overview }: { overview: Overview }) {
  const sheet = overview.sync.find((s) => s.channel === 'sheet');
  const rejected = sheet?.lastResult?.rejected ?? [];
  const silent = sheet && Date.now() - new Date(sheet.lastSeenAt).getTime() > SILENT_MS;
  if (!silent && !rejected.length && overview.configured) return null;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      {!overview.configured && <p>The server has no sync key yet, so new registrations can’t arrive. Set <code>REGISTRATION_SYNC_KEY</code> in the hosting settings.</p>}
      {silent && <p>The Google Sheet has stopped sending. In the sheet, open <b>Bootcamp sync → Status</b> to see why. Registrations made meanwhile are sent once it is running again.</p>}
      {rejected.length > 0 && (
        <p>{rejected.length === 1 ? 'One row' : `${rejected.length} rows`} of the sheet couldn’t be used:{' '}
          {rejected.slice(0, 5).map((r) => `row ${r.row} (${r.reason.toLowerCase()})`).join(', ')}{rejected.length > 5 ? ' and more' : ''}. Correct {rejected.length === 1 ? 'it' : 'them'} in the sheet and {rejected.length === 1 ? 'it is' : 'they are'} picked up by the next nightly send.</p>
      )}
    </div>
  );
}

/** Super admin: places the form collected that aren't a known city. Matching one is remembered. */
function NeedsCity({ overview, onChanged }: { overview: Overview; onChanged: () => void }) {
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async (text: string) => {
    setBusy(text);
    try {
      const r = await api<{ updated: number }>('/platform/registrations/assign-city', { body: { text, city: choice[text] } });
      setMessage({ ok: true, text: `${n(r.updated)} ${r.updated === 1 ? 'registration' : 'registrations'} moved.${text ? ` “${text}” will be recognised from now on.` : ''}` });
      onChanged();
    } catch (err) {
      setMessage({ ok: false, text: (err as ApiError).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title="Which city is this?" subtitle={<>These registrations don’t name a city we know, so no event lists them yet. If it is a new city, <Link to="/admin/locations" className="font-semibold text-niat-maroon hover:underline">add the location</Link> instead.</>}>
      {message && <p role="status" className={`mb-3 rounded-lg px-3 py-2 text-sm ${message.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-niat-pink text-niat-maroon-dark'}`}>{message.text}</p>}
      <ul className="max-h-80 divide-y divide-niat-line overflow-y-auto">
        {overview.needsCity.map((c) => (
          <li key={c.text} className="flex flex-wrap items-center gap-3 py-2.5">
            <span className="mr-auto min-w-0 text-sm"><b className="font-semibold text-niat-text">{c.text || 'Left blank'}</b> <span className="text-niat-muted">· {n(c.count)}</span></span>
            <select aria-label={`City for ${c.text || 'blank'}`} className="rounded-lg border border-niat-line bg-white px-2.5 py-1.5 text-sm"
              value={choice[c.text] ?? ''} onChange={(e) => setChoice({ ...choice, [c.text]: e.target.value })}>
              <option value="">Choose a city…</option>
              {overview.cityChoices.map((o) => <option key={o.city} value={o.city}>{o.label}</option>)}
            </select>
            <button type="button" className="btn-secondary px-3 py-1.5 text-sm" disabled={!choice[c.text] || busy !== null} onClick={() => save(c.text)}>
              {busy === c.text ? 'Saving…' : 'Save'}
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The city totals and, below them, the people: one line each, with the latest slot they booked. */
function People({ cities }: { cities: CityTotals[] }) {
  const [params, setParams] = useSearchParams();
  const city = params.get('city') ?? '';
  const slot = params.get('slot') ?? '';
  const status = (params.get('status') ?? '') as Status;
  const [q, setQ] = useState(params.get('q') ?? '');
  const [list, setList] = useState<{ total: number; rows: Person[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // The filters live in the address, so Back, refresh and a shared link show the same list.
  const set = (changes: Record<string, string>) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [key, value] of Object.entries(changes)) if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });

  const query = new URLSearchParams({ city, slot, status, q: q.trim() }).toString();
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api<{ total: number; rows: Person[] }>(`/platform/registrations/people?${query}`, { signal: controller.signal })
        .then((r) => { setList(r); setError(null); })
        .catch((err) => { if ((err as Error).name !== 'AbortError') setError((err as Error).message); });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);

  const exportList = async () => {
    setExporting(true);
    try {
      await downloadFile(`/platform/registrations/export?${query}`, 'registrations.csv');
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const chosen = cities.find((c) => c.city === city);
  const slots = [...new Set((chosen ? [chosen] : cities).flatMap((c) => c.slots.map((s) => s.slot)))]
    .sort((a, b) => (b ?? '').localeCompare(a ?? ''));

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" role="group" aria-label="Cities">
        {cities.map((c) => (
          <button key={c.city} type="button" aria-pressed={city === c.city} onClick={() => set({ city: city === c.city ? '' : c.city, slot: '' })}
            className={`cursor-pointer rounded-2xl border bg-white p-4 text-left shadow-[var(--shadow-card)] transition-colors ${
              city === c.city ? 'border-niat-maroon/50 ring-2 ring-niat-maroon/15' : 'border-niat-line hover:border-niat-maroon/25'}`}>
            <span className="block text-sm font-semibold text-niat-muted">{c.label}</span>
            <span className="mt-0.5 block text-2xl font-bold tabular-nums text-niat-text">{n(c.people)}</span>
            <span className="block text-[13px] text-niat-muted">{c.attended ? `${n(c.attended)} attended · ${n(c.people - c.attended)} not yet` : 'None attended yet'}</span>
          </button>
        ))}
      </div>

      <Card title={chosen ? `People in ${chosen.label}` : 'People'}
        subtitle={list ? `${n(list.total)} ${list.total === 1 ? 'person' : 'people'}, with the latest slot each one booked` : 'Loading…'}
        actions={<>
          <Segmented<Status> label="Attendance" value={status} onChange={(v) => set({ status: v })}
            options={[{ value: '', label: 'Everyone' }, { value: 'not_attended', label: 'Not attended' }, { value: 'attended', label: 'Attended' }]} />
          <select aria-label="Slot booked" value={slot} onChange={(e) => set({ slot: e.target.value })}
            className="rounded-lg border border-niat-line bg-white px-2.5 py-1.5 text-sm text-niat-text">
            <option value="">All slots</option>
            {slots.map((s) => <option key={s ?? 'none'} value={s ?? 'none'}>{s ? formatDate(s) : 'No slot chosen'}</option>)}
          </select>
          <input type="search" aria-label="Search people" placeholder="Name, phone, college…" value={q}
            onChange={(e) => { setQ(e.target.value); set({ q: e.target.value.trim() }); }}
            className="w-56 rounded-lg border border-niat-line bg-white px-2.5 py-1.5 text-sm outline-none focus:border-niat-maroon focus:ring-4 focus:ring-niat-maroon/10" />
          <button type="button" className="btn-secondary px-3 py-1.5 text-sm" onClick={exportList} disabled={exporting || !list?.total}>
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
        </>}>
        {error && <p role="alert" className="mb-3 rounded-lg bg-niat-pink px-3 py-2 text-sm text-niat-maroon-dark">{error}</p>}
        {list?.rows.length === 0 ? (
          <p className="rounded-xl bg-niat-warm-white px-4 py-8 text-center text-sm text-niat-muted">No one matches these filters.</p>
        ) : (
          <div className="-mx-5 max-h-[36rem] overflow-auto border-y border-niat-line">
            <table className="w-full text-left text-[13px]">
              <thead className="sticky top-0 bg-niat-warm-white text-xs font-semibold text-niat-muted">
                <tr>
                  <th className="px-5 py-2.5">Name</th><th className="px-3">Phone</th>{!chosen && <th className="px-3">City</th>}
                  <th className="px-3">Slot booked</th><th className="px-3">Attended</th><th className="px-3">Source</th><th className="px-5">School / college</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-niat-line/60">
                {list?.rows.map((p) => (
                  <tr key={p.id} className="h-10 hover:bg-stone-50">
                    <td className="px-5 font-semibold text-niat-text">
                      {p.name}
                      {p.bookings > 1 && <span className="ml-2 whitespace-nowrap rounded-full bg-stone-100 px-1.5 py-px text-[11px] font-semibold text-niat-muted">booked {p.bookings} times</span>}
                    </td>
                    <td className="whitespace-nowrap px-3 tabular-nums"><a href={`tel:+91${p.phone}`} className="text-niat-maroon hover:underline">{formatPhone(p.phone)}</a></td>
                    {!chosen && <td className="whitespace-nowrap px-3 text-niat-muted">{p.city}</td>}
                    <td className="whitespace-nowrap px-3 text-niat-muted">{p.slot ? formatDate(p.slot) : '—'}</td>
                    <td className="whitespace-nowrap px-3">{p.attended ? <span className="font-medium text-emerald-700">✓ Yes</span> : <span className="text-niat-muted">Not yet</span>}</td>
                    <td className="max-w-[9rem] truncate px-3 text-niat-muted">{p.source ?? '—'}</td>
                    <td className="max-w-[16rem] truncate px-5 text-niat-muted" title={p.college}>{p.college || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list && list.rows.length < list.total && (
          <p className="mt-3 text-sm text-niat-muted">Showing the newest {list.rows.length} of {n(list.total)}. Export the CSV for the full list.</p>
        )}
      </Card>
    </>
  );
}
