import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDate, type ApiError } from '../../lib/api';
import { PageHeader, useAdmin } from './AdminLayout';
import { Card } from './dashboard/ui';
import { EmptyState, Icons } from './kit';
import { n, NO_SOURCE, sourceLabel, useFilters, type Filters, type Overview, type View } from './registrations/data';
import Callers from './registrations/Callers';
import DecideNow from './registrations/DecideNow';
import { Attendees, People } from './registrations/Lists';
import PastEvents from './registrations/PastEvents';
import Regions from './registrations/Regions';

const ago = (iso: string) => {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

/** The sheet checks in every 10 minutes even with nothing new, so half an hour of silence means it stopped. */
const SILENT_MS = 30 * 60_000;

/** On a phone the tabs scroll sideways: bring the open one into sight. */
const showTab = (tab: HTMLButtonElement | null) => tab?.scrollIntoView({ block: 'nearest', inline: 'center' });

/** One question per view, then the lists behind them. */
const VIEWS: { value: View; label: string; list?: boolean }[] = [
  { value: 'decide', label: 'Decide now' }, { value: 'regions', label: 'Regions' }, { value: 'callers', label: 'Who brings people' }, { value: 'events', label: 'Past events' },
  { value: 'people', label: 'Registered people', list: true }, { value: 'attendees', label: 'Attendees', list: true },
];

/** Everyone who ever registered and everyone who came, by city, source and invite code. Events fill themselves from this list. */
export default function Registrations() {
  const { user } = useAdmin();
  const filters = useFilters();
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

  const isSuper = user.role === 'super_admin';

  return (
    <div className="pb-12">
      <PageHeader title="Registrations"
        subtitle="What needs a decision, where people come from, who brings them, and who came."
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
          {isSuper && <SyncProblems overview={overview} />}
          {overview.needsCity.length > 0 && <NeedsCity overview={overview} onChanged={load} />}
          <nav aria-label="Registrations views" className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-niat-line">
            {VIEWS.map((v, i) => [
              v.list && !VIEWS[i - 1].list && <span key="divider" className="mx-3 my-2.5 w-px shrink-0 bg-niat-line" aria-hidden="true" />,
              <button key={v.value} type="button" ref={filters.view === v.value ? showTab : undefined} aria-current={filters.view === v.value ? 'page' : undefined}
                onClick={() => filters.set({ view: v.value === 'decide' ? '' : v.value, status: '', q: '' }, false)}
                className={`cursor-pointer whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors ${
                  filters.view === v.value ? 'border-niat-maroon text-niat-maroon' : 'border-transparent text-niat-muted hover:text-niat-text'}`}>{v.label}</button>
            ])}
          </nav>
          <FilterBar overview={overview} filters={filters} />
          {filters.view === 'people' ? <People key={filters.status} filters={filters} /> : filters.view === 'attendees' ? <Attendees filters={filters} />
            : filters.view === 'regions' ? <Regions filters={filters} /> : filters.view === 'events' ? <PastEvents filters={filters} />
              : filters.view === 'callers' ? <Callers filters={filters} canName={isSuper} onNamed={load} /> : <DecideNow filters={filters} />}
        </div>
      )}
    </div>
  );
}

/** One row of filters for every view. Decisions are about places and dates ahead, so there only the city narrows them. */
function FilterBar({ overview, filters }: { overview: Overview; filters: Filters }) {
  const states = [...new Set(overview.cities.map((c) => c.state))].sort();
  const cities = overview.cities.filter((c) => (filters.city ? c.city === filters.city : !filters.state || c.state === filters.state));
  const slots = [...new Set(cities.flatMap((c) => c.slots.map((s) => s.slot)))].sort((a, b) => (b ?? '').localeCompare(a ?? ''));
  const sources = overview.sources.map((s) => ({ ...s, key: s.source ?? NO_SOURCE }));
  const codes = sources.filter((s) => !filters.source || s.key === filters.source).flatMap((s) => s.codes)
    .sort((a, b) => Number(!a.name) - Number(!b.name) || (a.name ?? a.code).localeCompare(b.name ?? b.code));
  const placeOnly = filters.view === 'decide';
  const kept = placeOnly && Boolean(filters.slot || filters.source || filters.code);
  const box = (on: boolean) => `max-w-full rounded-lg border bg-white px-2.5 py-1.5 text-sm ${on ? 'border-niat-maroon/50 font-semibold text-niat-maroon' : 'border-niat-line text-niat-text'}`;
  return (
    <div role="group" aria-label="Filters" className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
      <select aria-label="State or city" className={box(Boolean(filters.city || filters.state))}
        value={filters.city ? `c:${filters.city}` : filters.state ? `s:${filters.state}` : ''}
        onChange={(e) => { const v = e.target.value; const city = v.startsWith('c:') ? v.slice(2) : ''; const state = v.startsWith('s:') ? v.slice(2) : '';
          // Keep the date if the new choice has it.
          const has = overview.cities.some((c) => (city ? c.city === city : !state || c.state === state) && c.slots.some((s) => (s.slot ?? 'none') === filters.slot));
          filters.set({ city, state, slot: has ? filters.slot : '' }); }}>
        <option value="">All states and cities</option>
        {states.map((state) => (
          <optgroup key={state} label={state}>
            {overview.cities.filter((c) => c.state === state).length > 1 && <option value={`s:${state}`}>All of {state}</option>}
            {overview.cities.filter((c) => c.state === state).map((c) => <option key={c.city} value={`c:${c.city}`}>{c.label}</option>)}
          </optgroup>
        ))}
      </select>
      {!placeOnly && <><select aria-label="Event date" className={box(Boolean(filters.slot))} value={filters.slot} onChange={(e) => filters.set({ slot: e.target.value })}>
        <option value="">All dates</option>
        {slots.map((s) => <option key={s ?? 'none'} value={s ?? 'none'}>{s ? formatDate(s) : 'No slot chosen'}</option>)}
      </select>
      <select aria-label="Source" className={box(Boolean(filters.source))} value={filters.source} onChange={(e) => filters.set({ source: e.target.value, code: '' })}>
        <option value="">All sources</option>
        {sources.map((s) => <option key={s.key} value={s.key}>{sourceLabel(s.source)}</option>)}
      </select>
      {codes.length > 0 && (
        <select aria-label="Invite code" className={box(Boolean(filters.code))} value={filters.code} onChange={(e) => filters.set({ code: e.target.value })}>
          <option value="">All invite codes</option>
          {codes.map((c) => <option key={c.code} value={c.code}>{c.name ? `${c.name} (${c.code})` : c.code}</option>)}
        </select>
      )}</>}
      {kept && <span className="col-span-2 text-xs text-niat-muted">The date, source and code you chose apply to the other views.</span>}
      {filters.active && (
        <button type="button" className="cursor-pointer px-2 py-1.5 text-sm font-semibold text-niat-maroon hover:underline"
          onClick={() => filters.set({ state: '', city: '', slot: '', source: '', code: '' })}>Clear filters</button>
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
