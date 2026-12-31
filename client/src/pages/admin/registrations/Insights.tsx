import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDate, type ApiError } from '../../../lib/api';
import { Card, Empty, Segmented } from '../dashboard/ui';
import { CAME, Key, MISSED, RoomChart, roomKey, SplitBar, splitKey, Tip, Trend, UPCOMING } from './charts';
import { n, showUp, sourceLabel, type CodeOption, type Count, type Credited, type Filters, type Insights as Data } from './data';

/** Fewer people than this make a show-up rate too noisy to read anything into. */
const MIN_TO_COMPARE = 20;
const rate = (c: Count) => (c.due ? c.came / c.due : 0);
const ZERO: Credited = { registered: 0, due: 0, came: 0, attended: 0, upcoming: 0, expected: 0 };
const FIELDS = Object.keys(ZERO) as (keyof Credited)[];
const combine = (a: Credited, b: Partial<Credited>, sign = 1) => Object.fromEntries(FIELDS.map((k) => [k, a[k] + sign * (b[k] ?? 0)])) as unknown as Credited;
const add = (list: Partial<Credited>[]) => list.reduce<Credited>((a, c) => combine(a, c), ZERO);

/** Loads one set of numbers, keeping the previous ones on screen until the new ones arrive. */
function useInsights(query: string | null, version = 0) {
  const [state, setState] = useState<{ query: string; data: Data } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    const load = () => api<Data>(`/platform/registrations/insights?${query}`, { signal: controller.signal })
      .then((data) => { setState({ query, data }); setError(null); })
      .catch((err) => { if ((err as Error).name !== 'AbortError') setError((err as Error).message); });
    load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 60_000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [query, version]);
  return { data: state?.data ?? null, loading: state?.query !== query, error };
}

/** The dashboard: how many registered, how many came, who brought them and where they came from. */
export default function Insights({ filters, canName, onNamed }: { filters: Filters; canName: boolean; onNamed: () => void }) {
  const [version, setVersion] = useState(0);
  const { data, loading, error } = useInsights(filters.query, version);
  // One caller is compared with everyone under the same source; a city or source with everything.
  const baseKeys = filters.code ? ['state', 'city', 'slot', 'source'] as const : ['slot'] as const;
  const compared = Boolean(filters.code || filters.source || filters.city || filters.state);
  const base = useInsights(compared ? new URLSearchParams(baseKeys.flatMap((k) => (filters[k] ? [[k, filters[k]]] : []))).toString() : null);

  if (!data) {
    return error ? <p role="alert" className="rounded-xl bg-niat-pink px-4 py-3 text-sm text-niat-maroon-dark">{error}</p>
      : <div className="h-64 animate-pulse rounded-2xl bg-white shadow-[var(--shadow-card)]" aria-busy="true" />;
  }
  const oneCity = Boolean(filters.city) || data.cities.length === 1;
  const sections = [
    <Summary data={data} filters={filters} base={compared && base.data && !base.loading ? { count: base.data.totals, name: filters.code ? `all of ${sourceLabel(filters.source || 'this source')}` : 'the overall rate' } : null} />,
    (data.upcoming.length > 0 || data.lead.length > 1) && (
      <div className={`grid gap-6 ${data.upcoming.length && data.lead.length > 1 ? 'xl:grid-cols-2' : ''}`}>
        {data.upcoming.length > 0 && <ComingUp dates={data.upcoming} />}
        {data.lead.length > 1 && <Lead rows={data.lead} />}
      </div>
    ),
    !filters.slot && <Registering data={data} />,
    <Sources data={data} filters={filters} canName={canName} onNamed={() => { setVersion((v) => v + 1); onNamed(); }} />,
    <Room data={data} />,
    <div className={`grid gap-6 ${oneCity ? '' : 'xl:grid-cols-2'}`}>
      {!oneCity && <Cities data={data} filters={filters} />}
      <Colleges key={filters.query} data={data} day={Boolean(filters.slot)} wide={oneCity} />
    </div>,
  ].filter(Boolean) as ReactNode[];
  return (
    <div className={`space-y-6 transition-opacity ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
      {error && <p role="alert" className="text-sm text-niat-maroon">Couldn’t refresh: {error}</p>}
      {sections.map((section, i) => <div key={i} className="stagger animate-fade-up" style={{ '--i': i } as CSSProperties}>{section}</div>)}
    </div>
  );
}

const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '–');

/** The one number that matters, how it comes about, and the groups behind it. */
function Summary({ data, filters, base }: { data: Data; filters: Filters; base: { count: Count; name: string } | null }) {
  const t = data.totals;
  const day = filters.slot && filters.slot !== 'none' ? formatDate(filters.slot) : null;
  const missed = t.due - t.came - t.attendedOther;
  const points = base && base.count.due && t.due ? Math.round(rate(t) * 100) - Math.round(rate(base.count) * 100) : null;
  const stages = [
    { label: day ? `Booked ${day}` : 'Registered', value: t.registered, tone: MISSED, tip: 'Each person counts once' },
    { label: 'Their event took place', value: t.due, tone: 'bg-niat-maroon/70', tip: `${pct(t.due, t.registered)} of everyone registered. For the rest the date is ahead, or no check-in event was recorded.` },
    { label: day ? 'Came that day' : 'Attended', value: t.came, tone: CAME, tip: `${showUp(t)} of those whose event took place` },
  ];
  if (!t.registered && !t.unregistered) {
    return <Card title="From registration to attendance"><Empty>No one matches these filters.</Empty></Card>;
  }
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card title="From registration to attendance">
        <div className="grid gap-x-10 gap-y-6 md:grid-cols-[13rem_minmax(0,1fr)] md:items-center">
          <div>
            <p className="text-sm font-semibold text-niat-muted">Show-up rate</p>
            <p className="text-5xl font-bold leading-tight tracking-tight text-niat-text">{showUp(t)}</p>
            <p className="mt-1 text-sm text-niat-muted">{t.due ? <>{n(t.came)} of {n(t.due)} people {day ? 'came that day' : 'whose event took place came'}</> : 'No event has taken place for them yet'}</p>
            {points !== null && base && (
              <p className="mt-2 text-sm font-semibold text-niat-text">
                {points === 0 ? 'Same as ' : <>{Math.abs(points)} {Math.abs(points) === 1 ? 'point' : 'points'} {points > 0 ? 'above' : 'below'} </>}<span className="font-normal text-niat-muted">{base.name}</span>
              </p>
            )}
          </div>
          <ol className="space-y-5">
            {stages.map((s) => (
              <li key={s.label} tabIndex={0} className="group relative rounded outline-offset-4">
                <div className="flex items-baseline justify-between gap-3 text-sm"><span className="font-semibold text-niat-text">{s.label}</span><span className="font-bold tabular-nums text-niat-text">{n(s.value)}</span></div>
                <div className={`mt-1.5 h-8 min-w-1 rounded-r transition-[width] duration-500 ${s.tone}`} style={{ width: `${t.registered ? (s.value / t.registered) * 100 : 0}%` }} />
                <Tip>{s.tip}</Tip>
              </li>
            ))}
          </ol>
        </div>
      </Card>
      <div className="grid grid-cols-2 gap-3">
        <Tile label="Missed their date" value={missed} hint="Never came to any event" action={missed > 0 ? 'See who to call' : undefined} onClick={() => filters.set({ view: 'people', status: 'missed' }, false)} />
        {day ? <Tile label="Came another date" value={t.attendedOther} hint={`Booked ${day}, came to another`} />
          : <Tile label="Still to come" value={t.upcoming} hint="Their date is ahead" />}
        <Tile label="Came more than once" value={t.again} hint="Attended two or more events" action={t.again > 0 ? 'See them' : undefined} onClick={() => filters.set({ view: 'attendees', status: 'returning' }, false)} />
        {t.unregistered !== null ? <Tile label="Never registered online" value={t.unregistered} hint="Came without a registration" />
          : <Tile label="Share of attendance" value={base && base.count.attended ? pct(t.attended, base.count.attended) : '–'} hint={filters.code && filters.source ? `Of everyone from ${sourceLabel(filters.source)} who came` : 'Of all registered people who came'} />}
      </div>
    </div>
  );
}

function Tile({ label, value, hint, action, onClick }: { label: string; value: number | string; hint: string; action?: string; onClick?: () => void }) {
  const body = (
    <>
      <span className="text-[13px] font-semibold leading-snug text-niat-muted">{label}</span>
      <span className="mt-1 text-[28px] font-bold leading-tight tracking-tight text-niat-text">{typeof value === 'number' ? n(value) : value}</span>
      <span className="mt-0.5 text-[12.5px] leading-snug text-niat-muted">{hint}</span>
      {action && <span className="mt-auto pt-2 text-[13px] font-semibold text-niat-maroon group-hover:underline">{action} <span aria-hidden="true">→</span></span>}
    </>
  );
  const box = 'card flex min-w-0 flex-col !p-4 text-left';
  return action
    ? <button type="button" onClick={onClick} className={`${box} group cursor-pointer transition-colors hover:border-niat-maroon/40`}>{body}</button>
    : <div className={box}>{body}</div>;
}

const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Dates still ahead: how many booked, and how many that usually brings. */
function ComingUp({ dates }: { dates: Data['upcoming'] }) {
  const shown = dates.slice(0, 6);
  const max = Math.max(1, ...shown.map((d) => Math.max(d.booked, d.estimate?.high ?? 0)));
  const at = (v: number) => `${(v / max) * 100}%`;
  return (
    <Card title="Coming up" subtitle="Booked so far, and how many people that usually brings through the door">
      <ul className="space-y-5">
        {shown.map((d) => (
          <li key={`${d.city}${d.date}`}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate">
                {d.event ? <Link to={`/admin/events/${d.event}`} className={pickClass}>{d.label}</Link> : <span className="font-semibold text-niat-text">{d.label}</span>}
                <span className="text-niat-muted"> · {shortDay(d.date)}</span>
              </span>
              <span className="shrink-0 tabular-nums text-niat-muted">{d.estimate ? <>about <b className="text-base font-bold text-niat-text">{n(d.estimate.likely)}</b> of {n(d.booked)}</> : <><b className="text-base font-bold text-niat-text">{n(d.booked)}</b> booked</>}</span>
            </div>
            <div tabIndex={0} className="group relative mt-1.5 h-3 outline-offset-4">
              <span className={`absolute inset-y-0 left-0 rounded-r ${UPCOMING}`} style={{ width: `max(6px, ${at(d.booked)})` }} />
              {d.estimate && <>
                <span className={`absolute inset-y-0 rounded ${MISSED}`} style={{ left: at(d.estimate.low), width: `max(4px, ${at(d.estimate.high - d.estimate.low)})` }} />
                <span className={`absolute -inset-y-1 w-1 -translate-x-1/2 rounded-full ring-2 ring-white ${CAME}`} style={{ left: at(d.estimate.likely) }} />
              </>}
              <Tip>{d.estimate
                ? <>If bookings stopped now: about <b className="font-semibold">{n(d.estimate.likely)}</b>, between {n(d.estimate.low)} and {n(d.estimate.high)} at the worst and best of the last {d.estimate.events} events here</>
                : 'Fewer than three past events here, too few for an estimate'}</Tip>
            </div>
            <p className="mt-1.5 text-xs text-niat-muted">
              {!d.event && 'No event created yet. '}{d.estimate ? `${n(d.estimate.low)} to ${n(d.estimate.high)} at the worst and best of the last ${d.estimate.events} events.` : 'Too few past events here for an estimate.'}
              {d.early > 0 && ` ${n(d.early)} booked over a week ahead: remind them first.`}
            </p>
          </li>
        ))}
      </ul>
      <div className="mt-5"><Key items={[['Booked', UPCOMING], ['Usual range', MISSED], ['Most likely', CAME]]} /></div>
    </Card>
  );
}

const LEAD = ['Up to 2 days before', '3 to 7 days before', 'More than a week before'];

/** The sooner before the event people register, the likelier they come. */
function Lead({ rows }: { rows: Data['lead'] }) {
  return (
    <Card title="When people register, and whether they come" subtitle="Show-up on the date itself, by how long before it they registered">
      <ul className="space-y-5">
        {rows.map((r) => (
          <li key={r.bucket}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="font-semibold text-niat-text">{LEAD[r.bucket]}</span>
              <span className="tabular-nums text-niat-muted">{n(r.came)} of {n(r.due)} · <b className="text-base font-bold text-niat-text">{showUp(r)}</b></span>
            </div>
            <div className="mt-1.5 h-3 rounded-r bg-stone-100"><div className={`h-full rounded-r transition-[width] duration-500 ${CAME}`} style={{ width: `${r.due ? (r.came / r.due) * 100 : 0}%` }} /></div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Registering({ data }: { data: Data }) {
  const [chosen, setSpan] = useState<'30' | '90' | null>(null);
  const sum = (from: number, to: number) => {
    const day = (ago: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - ago * 86_400_000));
    return data.days.filter((d) => d.day <= day(from) && d.day >= day(to)).reduce((total, d) => total + d.registered, 0);
  };
  const [week, before] = [sum(0, 6), sum(7, 13)];
  // A city whose events are over has next to nothing in the last month: start with the longer view.
  const span = chosen ?? (sum(0, 29) < 10 ? '90' : '30');
  return (
    <Card title="Registrations per day"
      subtitle={<><b className="font-semibold text-niat-text">{n(week)}</b> in the last 7 days, {n(before)} in the 7 before. Dashed lines are event days.</>}
      actions={<Segmented label="Period" value={span} onChange={setSpan} options={[{ value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} />}>
      <Trend days={data.days} eventDates={data.events.map((e) => e.date)} span={Number(span)} />
    </Card>
  );
}

type Sort = 'registered' | 'attended' | 'edge';
/** How many more (or fewer) came than the same people would have at each event's average. */
const edge = (c: Credited) => c.came - c.expected;
/** Whether that difference is larger than chance alone would often give (two standard deviations). */
const clear = (c: Credited) => c.due >= MIN_TO_COMPARE && Math.abs(edge(c)) > 2 * Math.sqrt(c.expected * (1 - c.expected / c.due));
const edgeText = (c: Credited) => { if (!c.due) return '–'; const v = Math.round(edge(c)); return v > 0 ? `+${n(v)}` : v < 0 ? `−${n(-v)}` : '0'; };
const sorted = <T extends Credited>(rows: T[], by: Sort): T[] => [...rows].sort((a, b) => (by === 'edge' ? edge(b) - edge(a) : b[by] - a[by]) || b.registered - a.registered);

const ROW = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_5rem_5rem_4.5rem_6rem]';

/** Name, split bar, registered, attended, show-up, against average. On a phone: name and show-up, the bar, then the counts. */
function Line({ name, count, max, day, strong, small }: { name: ReactNode; count: Credited; max: number; day?: boolean; strong?: boolean; small?: boolean }) {
  return (
    <div className={`${ROW} text-sm ${strong ? 'py-3' : 'py-2'}`}>
      <div className="min-w-0">{name}</div>
      <span className="text-right font-bold tabular-nums text-niat-text sm:hidden">{showUp(count)}</span>
      <div className="col-span-2 sm:col-span-1"><SplitBar count={count} max={max} day={day} /></div>
      <span className="col-span-2 text-xs tabular-nums text-niat-muted sm:hidden">{n(count.registered)} registered · {n(count.attended)} attended{count.due ? ` · ${edgeText(count)} vs average` : ''}</span>
      <span className="hidden text-right tabular-nums text-niat-text sm:block">{n(count.registered)}</span>
      <span className="hidden text-right tabular-nums text-niat-text sm:block">{n(count.attended)}</span>
      <span className={`hidden text-right tabular-nums sm:block ${small ? 'text-niat-muted' : 'font-bold text-niat-text'}`} title={small ? `Fewer than ${MIN_TO_COMPARE} people so far: too few to compare` : undefined}>{showUp(count)}</span>
      <span className={`hidden text-right tabular-nums sm:block ${clear(count) ? 'font-bold text-niat-text' : 'text-niat-muted'}`}
        title={count.due ? `${n(count.came)} came; ${n(Math.round(count.expected))} would have at each event’s average` : undefined}>{edgeText(count)}</span>
    </div>
  );
}

const pickClass = 'cursor-pointer truncate text-left font-semibold text-niat-text underline decoration-niat-line underline-offset-4 hover:text-niat-maroon hover:decoration-niat-maroon';
const TOP_CODES = 8;
const TOP_SOURCES = 6;

function Sources({ data, filters, canName, onNamed }: { data: Data; filters: Filters; canName: boolean; onNamed: () => void }) {
  const [sort, setSort] = useState<Sort>('registered');
  const [all, setAll] = useState(false);
  const [allSources, setAllSources] = useState(false);
  const day = Boolean(filters.slot);
  const max = Math.max(1, ...data.sources.map((s) => s.registered));
  const unnamed = data.sources.flatMap((s) => s.codes).filter((c) => !c.name).length;
  return (
    <Card title="Sources and invite codes" subtitle="Each invite code is a person who calls students. A student counts for whoever their latest registration came through."
      actions={data.sources.length > 0 && <Segmented<Sort> label="Sort by" value={sort} onChange={setSort}
        options={[{ value: 'registered', label: 'Most registered' }, { value: 'attended', label: 'Most attended' }, { value: 'edge', label: 'Best against average' }]} />}>
      {!data.sources.length ? <Empty>No registrations match these filters.</Empty> : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
            <Key items={splitKey(day)} />
            {canName && unnamed > 0 && <span className="text-xs text-niat-muted">{unnamed === 1 ? '1 code needs' : `${unnamed} codes need`} a name</span>}
          </div>
          <div className={`${ROW} hidden border-b border-niat-line pb-2 text-xs font-semibold text-niat-muted sm:grid`}>
            <span>Source</span><span /><span className="text-right">Registered</span><span className="text-right">Attended</span><span className="text-right" title="Came, of the people whose event took place">Show-up</span><span className="text-right" title="How many more or fewer came than the same people would have at each event’s average">Vs average</span>
          </div>
          <ul className="divide-y divide-niat-line/60">
            {sorted(data.sources, sort).slice(0, allSources ? undefined : TOP_SOURCES).map((s) => {
              const codes = sorted(s.codes, sort);
              const coded = add(s.codes);
              const rest = combine(s, coded, -1);
              const codeMax = Math.max(1, rest.registered, ...s.codes.map((c) => c.registered));
              const shown = all ? codes : codes.slice(0, TOP_CODES);
              return (
                <li key={s.source}>
                  <Line strong day={day} count={s} max={max} small={s.due < MIN_TO_COMPARE}
                    name={<button type="button" className={`${pickClass} max-w-full`} title="Show only this source" onClick={() => filters.set({ source: s.source, code: '' })}>{sourceLabel(s.source)}</button>} />
                  {codes.length > 0 && (
                    <div className="mb-3 border-l-2 border-niat-line pl-3 sm:pl-4">
                      {filters.code && <button type="button" className="cursor-pointer pb-1 text-[13px] font-semibold text-niat-maroon hover:underline" onClick={() => filters.set({ code: '' })}><span aria-hidden="true">←</span> Back to all codes</button>}
                      <ul className="divide-y divide-niat-line/50">
                        {shown.map((c) => (
                          <li key={c.code}><Line day={day} count={c} max={codeMax} small={c.due < MIN_TO_COMPARE}
                            name={<CodeName code={c} canName={canName} onNamed={onNamed} onPick={() => filters.set({ source: s.source, code: c.code })} />} /></li>
                        ))}
                        {rest.registered > 0 && !filters.code && (all || codes.length <= TOP_CODES) && <li><Line day={day} count={rest} max={codeMax} small name={<span className="text-niat-muted">No invite code</span>} /></li>}
                      </ul>
                      {codes.length > TOP_CODES && (
                        <button type="button" aria-expanded={all} className="cursor-pointer py-2 text-[13px] font-semibold text-niat-maroon hover:underline" onClick={() => setAll(!all)}>
                          {all ? `Show the first ${TOP_CODES}` : `Show all ${codes.length} codes`}
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {data.sources.length > TOP_SOURCES && (
            <button type="button" aria-expanded={allSources} className="cursor-pointer self-start py-2 text-[13px] font-semibold text-niat-maroon hover:underline" onClick={() => setAllSources(!allSources)}>
              {allSources ? `Show the first ${TOP_SOURCES} sources` : `Show all ${data.sources.length} sources`}
            </button>
          )}
          <p className="mt-3 text-xs text-niat-muted"><b className="font-semibold text-niat-text">Show-up</b> counts only people whose event took place. <b className="font-semibold text-niat-text">Vs average</b> is how many more or fewer came than usual for the same events, so a hard city or a slow Sunday doesn’t count against anyone. Bold means it is probably more than luck.</p>
        </>
      )}
    </Card>
  );
}

/** A code with the person it belongs to. The super admin can add or change the name in place. */
function CodeName({ code, canName, onNamed, onPick }: { code: CodeOption; canName: boolean; onNamed: () => void; onPick: () => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await api('/platform/registrations/invite-codes', { body: { code: code.code, name: (draft ?? '').trim() } });
      setDraft(null);
      setError(null);
      onNamed();
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  if (draft !== null) {
    return (
      <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <input autoFocus aria-label={`Name for ${code.code}`} placeholder={`Who has ${code.code}?`} value={draft} maxLength={80} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') setDraft(null); }}
          className="w-32 min-w-0 flex-1 rounded-md border border-niat-line bg-white px-2 py-1 text-sm outline-none focus:border-niat-maroon" />
        <button type="submit" disabled={busy} className="cursor-pointer text-[13px] font-semibold text-niat-maroon hover:underline disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
        {error && <span role="alert" className="w-full text-xs text-niat-maroon">{error}</span>}
      </form>
    );
  }
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <button type="button" className={pickClass} title="Show only this invite code" onClick={onPick}>{code.name ?? code.code}</button>
      {code.name && <span className="shrink-0 text-xs text-niat-muted">{code.code}</span>}
      {canName && (
        <button type="button" aria-label={code.name ? `Change the name for ${code.code}` : `Add a name for ${code.code}`} onClick={() => setDraft(code.name ?? '')}
          className="shrink-0 cursor-pointer text-xs font-semibold text-niat-maroon hover:underline">{code.name ? 'Edit' : 'Add name'}</button>
      )}
    </span>
  );
}

function Room({ data }: { data: Data }) {
  return (
    <Card title="Who was in the room" subtitle="Everyone who attended each event, and how they got there">
      {!data.events.length ? <Empty>No check-in event matches these filters.</Empty> : (
        <>
          {data.events.some((e) => e.attended) && <><div className="mb-8"><Key items={roomKey} /></div><RoomChart events={data.events} /></>}
          <div className="-mx-5 mt-5 max-h-[26rem] overflow-auto border-t border-niat-line">
            <table className="w-full min-w-[46rem] text-left text-sm">
              <thead className="sticky top-0 z-10 bg-niat-warm-white text-xs text-niat-muted">
                <tr>
                  {['Event', 'Date'].map((h, i) => <th key={h} className={`py-2.5 font-semibold ${i ? 'px-3' : 'sticky left-0 bg-niat-warm-white px-5'}`}>{h}</th>)}
                  {[['Booked', 'Registered for this date'], ['Came', 'Of those booked'], ['Show-up', 'Came, of those booked'], ['Other dates', 'Registered for another date and came to this one'],
                    ['Came again', 'Attended an earlier event and came back without registering for this date'], ['Walk-ins', 'First time here, and no registration under their number'], ['Attended', 'Everyone in the room']].map(([h, why]) => (
                    <th key={h} title={why} className="whitespace-nowrap px-3 py-2.5 text-right font-semibold last:pr-5">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-niat-line/60 tabular-nums">
                {data.events.map((e) => (
                  <tr key={e.id} className="group/row h-12 hover:bg-stone-50">
                    <td className="sticky left-0 max-w-[10rem] bg-white py-1.5 sm:max-w-[13rem] min-[85rem]:max-w-[19rem] px-5 group-hover/row:bg-stone-50">
                      <Link to={`/admin/events/${e.id}`} className="line-clamp-2 font-semibold leading-snug text-niat-text hover:text-niat-maroon hover:underline" title={e.name}>{e.name}</Link>
                      <span className="block truncate text-xs text-niat-muted">{e.location ?? 'No location'}{e.status === 'active' ? ' · live' : e.status === 'draft' ? ' · not started' : ''}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 text-niat-muted">{formatDate(e.date)}</td>
                    <td className="px-3 text-right">{n(e.booked)}</td>
                    <td className="px-3 text-right">{n(e.bookedCame)}</td>
                    <td className="px-3 text-right font-semibold">{e.held ? pct(e.bookedCame, e.booked) : '–'}</td>
                    <td className="px-3 text-right">{n(e.otherCame)}</td>
                    <td className="px-3 text-right">{n(e.cameAgain)}</td>
                    <td className="px-3 text-right">{n(e.walkIns)}</td>
                    <td className="px-5 text-right font-bold">{n(e.attended)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

/** Name and numbers on one line, a full-width bar below. */
function Stacked({ name, count, max, day, indent }: { name: ReactNode; count: Count; max: number; day?: boolean; indent?: boolean }) {
  return (
    <div className={indent ? 'pl-4' : ''}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate">{name}</span>
        <span className="shrink-0 tabular-nums text-niat-muted"><span className="hidden sm:inline">{n(count.registered)} registered · </span>{n(count.attended)} came<b className="ml-3 inline-block w-9 text-right font-bold text-niat-text">{showUp(count)}</b></span>
      </div>
      <div className="mt-1.5"><SplitBar count={count} max={max} day={day} height={indent ? 'h-1.5' : 'h-2'} /></div>
    </div>
  );
}

function Cities({ data, filters }: { data: Data; filters: Filters }) {
  const day = Boolean(filters.slot);
  const states = [...new Set(data.cities.map((c) => c.state))].map((state) => { const cities = data.cities.filter((c) => c.state === state); return { state, cities, total: add(cities) }; })
    .sort((a, b) => b.total.registered - a.total.registered);
  const max = Math.max(1, ...states.map((s) => s.total.registered));
  return (
    <Card title="States and cities" subtitle="Show-up counts only people whose event took place">
      {!states.length ? <Empty>No registrations match these filters.</Empty> : (
        <ul className="space-y-5">
          {states.map((s) => (
            <li key={s.state} className="space-y-3">
              {s.cities.length === 1
                ? <Stacked day={day} count={s.total} max={max} name={<><button type="button" className={pickClass} onClick={() => filters.set({ city: s.cities[0].city, state: '' })}>{s.cities[0].label}</button>{s.cities[0].label !== s.state && <span className="text-niat-muted">, {s.state}</span>}</>} />
                : <Stacked day={day} count={s.total} max={max} name={<button type="button" className={pickClass} onClick={() => filters.set({ state: s.state, city: '' })}>{s.state}</button>} />}
              {s.cities.length > 1 && s.cities.map((c) => (
                <Stacked key={c.city} indent day={day} count={c} max={max} name={<button type="button" className="cursor-pointer text-niat-text hover:text-niat-maroon hover:underline" onClick={() => filters.set({ city: c.city, state: '' })}>{c.label}</button>} />
              ))}
            </li>
          ))}
        </ul>
      )}
      {states.length > 0 && <div className="mt-auto pt-6"><Key items={splitKey(day)} /></div>}
    </Card>
  );
}

const TOP = 10;

function Colleges({ data, day, wide }: { data: Data; day: boolean; wide: boolean }) {
  const [all, setAll] = useState(false);
  const { rows, total } = data.colleges;
  const max = Math.max(1, ...rows.map((r) => r.registered));
  return (
    <Card title="Top schools and colleges" subtitle="Different spellings of one college are counted together">
      {!rows.length ? <Empty>No college names match these filters.</Empty> : (
        <>
          <ol className={`grid gap-x-10 gap-y-3.5 ${wide ? 'lg:grid-cols-2' : ''}`}>
            {(all ? rows : rows.slice(0, TOP)).map((r) => (
              <li key={r.name}><Stacked day={day} count={r} max={max} name={<span className="font-semibold text-niat-text" title={r.spellings > 1 ? `${r.name}, typed in ${r.spellings} ways` : r.name}>{r.name}</span>} /></li>
            ))}
          </ol>
          {wide && <div className="mt-5"><Key items={splitKey(day)} /></div>}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-niat-muted">
            <span>{n(total)} {total === 1 ? 'college' : 'colleges'} in all</span>
            {rows.length > TOP && <button type="button" className="cursor-pointer font-semibold text-niat-maroon hover:underline" aria-expanded={all} onClick={() => setAll(!all)}>{all ? `Show the top ${TOP}` : `Show the top ${rows.length}`}</button>}
          </div>
        </>
      )}
    </Card>
  );
}
