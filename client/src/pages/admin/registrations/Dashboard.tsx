import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Card, Empty, StatTile } from '../dashboard/ui';
import { VERDICT } from './Callers';
import { Key, LIKELY, REGISTERED, Spark, SplitBar, splitKey, UPCOMING } from './charts';
import { about, dayAndDate, n, pct, people, shortDate, showUp, sourceLabel, useNumbers, weekday, type DashboardData, type DateAhead, type Filters } from './data';
import { dateStatus, moreClass, pickClass, Pill, RankList, Sections } from './parts';
import { Lead, Rooms } from './PastEvents';
import { Areas, Trend } from './Regions';

/** The whole picture on one page. Each part has a view of its own with the rest of it. */
export default function Dashboard({ filters }: { filters: Filters }) {
  const { data, loading, error } = useNumbers<DashboardData>('dashboard', filters.query);
  const everyone = !filters.source && !filters.code;
  return (
    <Sections ready={data !== null} loading={loading} error={error}>
      {() => {
        const d = data!;
        if (!d.totals.registered && !d.events.length) return [<Card title="Dashboard"><Empty>No one matches these filters.</Empty></Card>];
        const day = Boolean(filters.slot);
        const rooms = <Rooms data={d} everyone={everyone} day={day} table={false} />;
        const lead = d.lead.length > 1 && <Lead rows={d.lead} />;
        return [
          <Totals data={d} day={day} />,
          <Part title="Events" to={filters.to('events')} link="All past events">
            <div className={`grid gap-6 ${d.dates || lead ? 'xl:grid-cols-2' : ''}`}>
              {d.dates ? <><NextEvent dates={d.dates} unserved={d.unserved} filters={filters} /><div className="flex min-w-0 flex-col gap-6">{rooms}{lead}</div></> : <>{rooms}{lead}</>}
            </div>
          </Part>,
          <Part title="Cities" to={filters.to('regions')} link="Regions in full">
            {!day && <Trend data={d} />}
            <Cities data={d} filters={filters} />
            {d.dates && <NoDate data={d} dates={d.dates} filters={filters} />}
          </Part>,
          <Part title="Who brings people" to={filters.to('callers')} link="All callers and sources">
            <Key items={splitKey(day)} />
            <div className="grid gap-6 xl:grid-cols-2"><TopCallers data={d} filters={filters} /><TopSources data={d} filters={filters} /></div>
          </Part>,
          <Part title="Who comes" to={filters.to('regions')} link="All areas and colleges">
            {d.areas.length > 0 && <div className={`grid gap-6 ${d.areas.length > 1 ? 'xl:grid-cols-2' : ''}`}>{d.areas.map((a) => <Areas key={a.city} area={a} top={4} />)}</div>}
            <TopColleges data={d} day={day} />
          </Part>,
        ];
      }}
    </Sections>
  );
}

function Part({ title, to, link, children }: { title: string; to: string; link: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-4 pt-2">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-bold tracking-tight text-niat-text">{title}</h2>
        <Link to={to} className="text-sm font-semibold text-niat-maroon hover:underline">{link} <span aria-hidden="true">→</span></Link>
      </div>
      <div className="space-y-6">{children}</div>
    </section>
  );
}

function Totals({ data: d, day }: { data: DashboardData; /** One date is chosen. */ day: boolean }) {
  const t = d.totals;
  const rate = (x: typeof d.showUp) => (x.booked ? Math.round((x.came / x.booked) * 100) : null);
  const [now, before] = [rate(d.showUp), rate(d.showUpBefore)];
  const points = now !== null && before !== null ? now - before : null;
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
      <StatTile wrap label="Registered" value={n(t.registered)} hint={`${n(d.week)} this week, ${n(d.weekBefore)} by ${weekday(d.today)} last week`} />
      <StatTile wrap label="Attended" value={n(t.attended)} hint={`${pct(t.attended, t.registered)} of everyone registered`} />
      <StatTile wrap label={day ? 'Show-up' : d.showUp.events > 1 ? `Show-up, last ${d.showUp.events} events` : 'Show-up, last event'} value={now === null ? '–' : `${now}%`}
        hint={points === null ? 'Came, of those who booked the date' : points === 0 ? `Same as the ${d.showUpBefore.events} before` : `${Math.abs(points)} ${Math.abs(points) === 1 ? 'point' : 'points'} ${points > 0 ? 'above' : 'below'} the ${d.showUpBefore.events} before`} />
      <StatTile wrap label="Still to come" value={n(t.upcoming)} hint="Booked for a date ahead" />
      <StatTile wrap label="Missed" value={n(t.missed)} hint="Their event passed and they never came" />
      <StatTile wrap label="Came more than once" value={n(t.again)} hint={t.attended ? `${pct(t.again, t.attended)} of everyone who came` : 'No one has come yet'} />
    </dl>
  );
}

const inDays = (d: number) => (d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);

function headline(d: DateAhead) {
  const event = `${d.daysLeft < 7 ? weekday(d.date) : shortDate(d.date)}’s ${d.label} event`;
  if (!d.seats) return `${event} has no rooms yet`;
  if (!d.forecast) return `${event} has ${n(d.booked)} ${d.booked === 1 ? 'booking' : 'bookings'} for ${n(d.seats)} seats`;
  const open = d.seats - d.forecast.likely;
  return open < 0 ? `${event} may be about ${n(about(-open))} seats short`
    : open <= 0.1 * d.seats ? `${event} is on track to fill its ${n(d.seats)} seats`
      : `${event} may leave about ${n(about(open))} of its ${n(d.seats)} seats empty`;
}

/** The next event as bookings and expected people against its seats, then the other dates ahead, a line each, and whom to call. */
function NextEvent({ dates, unserved, filters }: { dates: DateAhead[]; unserved: DashboardData['unserved']; filters: Filters }) {
  const next = dates.filter((d) => d.eventId !== null && d.daysLeft > 0).sort((a, b) => a.daysLeft - b.daysLeft || b.booked - a.booked)[0];
  const others = dates.filter((d) => d !== next).slice(0, 5);
  const calls = [
    // Only for a date that has an event: nobody should be reminded of one that may not happen.
    ...dates.filter((d) => d.eventId !== null && d.remind >= 5 && d.daysLeft > 0 && d.daysLeft <= 7).map((d) => ({ status: 'remind', ...d, people: d.remind, why: `booked ${shortDate(d.date)} over a week ahead, and early bookers come least often` })),
    ...unserved.map((u) => ({ status: 'unserved', ...u, why: `booked ${shortDate(u.date)}, when no check-in was recorded` })),
  ];
  if (!next && !others.length && !calls.length) {
    return <Card title="No event is planned"><Empty>Create one, and this shows how full it is going to be. <Link to="/admin/events/new" className="font-semibold text-niat-maroon hover:underline">Create an event</Link></Empty></Card>;
  }
  return (
    <Card title={next ? headline(next) : 'No event is planned'} subtitle={next && `${dayAndDate(next.date)} · ${inDays(next.daysLeft)}`}
      actions={next && <Link to={`/admin/events/${next.eventId}`} className="text-sm font-semibold text-niat-maroon hover:underline">Open the event <span aria-hidden="true">→</span></Link>}>
      {next && <Fill date={next} />}
      {others.length > 0 && (
        <ul className={`divide-y divide-niat-line/60 ${next ? 'mt-5 border-t border-niat-line pt-2' : ''}`} aria-label="Other dates">
          {others.map((d) => {
            const status = dateStatus(d);
            const name = <><b className="font-semibold">{d.label}</b> <span className="text-niat-muted">· {dayAndDate(d.date)} · {n(d.booked)} booked</span></>;
            return (
              <li key={`${d.city}${d.date}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 text-sm">
                {d.eventId ? <Link to={`/admin/events/${d.eventId}`} className="min-w-0 hover:text-niat-maroon hover:underline">{name}</Link> : <span className="min-w-0">{name}</span>}
                <Pill tone={status.tone}>{status.text}</Pill>
              </li>
            );
          })}
        </ul>
      )}
      {calls.length > 0 && (
        <div className="mt-4 rounded-xl bg-niat-warm-white px-4 py-3 text-sm">
          <h3 className="text-xs font-semibold text-niat-muted">People to call</h3>
          <ul className="mt-1 space-y-1">
            {calls.map((c) => <li key={`${c.status}${c.city}${c.date}`} className="text-niat-muted">
              <Link className="font-semibold text-niat-maroon hover:underline" to={filters.to('people', { status: c.status, city: c.city, state: '', slot: c.date })}>{people(c.people)} in {c.label}</Link> {c.why}</li>)}
          </ul>
        </div>
      )}
    </Card>
  );
}

function Fill({ date: d }: { date: DateAhead }) {
  const f = d.forecast;
  const max = Math.max(1, d.seats, d.booked, f?.high ?? 0) * 1.04;
  const at = (v: number) => `${(v / max) * 100}%`;
  const row = 'grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-3 text-sm sm:grid-cols-[6.5rem_minmax(0,1fr)]';
  const slow = d.pace && d.pace.usual >= 10 && d.pace.recent < 0.6 * d.pace.usual;
  return (
    <>
      {f && (
        <p className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-5xl font-bold tracking-tight text-niat-text"><span className="text-2xl font-semibold text-niat-muted">about </span>{n(about(f.likely))}</span>
          <span className="text-sm text-niat-muted">people likely to come{d.seats > 0 && <>, for <b className="font-semibold text-niat-text">{n(d.seats)} seats</b></>}</span>
        </p>
      )}
      <div className="mt-4" role="img" aria-label={`${n(d.booked)} booked.${f ? ` About ${n(about(f.likely))} likely to come, between ${n(about(f.low))} and ${n(about(f.high))}.` : ''}${d.seats ? ` ${n(d.seats)} seats.` : ''}`}>
        {d.seats > 0 && <div className={row}><span /><span className="relative h-5 text-xs font-semibold text-niat-text"><span className="absolute -translate-x-full whitespace-nowrap pr-1.5" style={{ left: at(d.seats) }}>{n(d.seats)} seats</span></span></div>}
        <div className="relative space-y-3">
          <div className={row}><span className="text-niat-muted">Booked</span>
            <span className="relative h-6"><span className={`absolute inset-y-0 left-0 rounded-r ${UPCOMING}`} style={{ width: `max(3px, ${at(d.booked)})` }} />
              <b className="absolute inset-y-0 left-2 flex items-center font-semibold tabular-nums">{n(d.booked)}</b></span></div>
          {f && <div className={row}><span className="text-niat-muted">Likely</span>
            <span className="relative h-6"><span className={`absolute inset-y-0 left-0 rounded-r ${LIKELY}`} style={{ width: at(f.likely) }} />
              <span className="absolute top-1/2 h-0.5 -translate-y-1/2 bg-stone-500" style={{ left: at(f.low), width: at(f.high - f.low) }} />
              {[f.low, f.high].map((v) => <span key={v} className="absolute inset-y-1 w-0.5 bg-stone-500" style={{ left: at(v) }} />)}</span></div>}
          {d.seats > 0 && <div className={`${row} pointer-events-none absolute inset-y-0 w-full`} style={{ marginTop: 0 }}><span /><span className="relative h-full"><span className="absolute -inset-y-1 border-l-2 border-dashed border-niat-text" style={{ left: at(d.seats) }} /></span></div>}
        </div>
      </div>
      <div className="mt-4 space-y-1 text-sm text-niat-muted">
        {f ? (
          <>
            <p>Between <b className="font-semibold text-niat-text">{n(about(f.low))} and {n(about(f.high))}</b>. That is the bookings so far plus about {n(about(f.toCome))} that usually still arrive, at the turnout of the last {f.events} events here.</p>
            {slow && d.pace && <p><b className="font-semibold text-niat-maroon">Bookings have slowed:</b> {n(d.pace.recent)} in the last 3 days, when about {n(about(d.pace.usual))} is usual.{d.ifStopped !== null && ` If they stopped now, about ${n(about(d.ifStopped))} would come.`}</p>}
          </>
        ) : <p>{d.noForecast === 'too_early' ? 'An estimate appears a week before the date. Any earlier it would be a guess.' : 'An estimate needs three past events in this city.'}</p>}
      </div>
    </>
  );
}

const FIRST_CITIES = 8;

function Cities({ data, filters }: { data: DashboardData; filters: Filters }) {
  const [all, setAll] = useState(false);
  const { cities, dates } = data;
  if (!cities.length) return <Card title="Cities"><Empty>No one has registered here yet.</Empty></Card>;
  const max = Math.max(...cities.map((c) => c.registered));
  const total = cities.reduce((sum, c) => sum + c.registered, 0);
  const [first] = cities;
  const COLS = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1.5 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_4.5rem_4.5rem] lg:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_4.5rem_4.5rem_6.5rem_11rem]';
  return (
    <Card title={cities.length > 1 ? `${first.label} brings ${pct(first.registered, total)} of registrations` : `${first.label} at a glance`}
      subtitle="Show-up is who came on the date they booked, for dates that had a check-in event">
      <Key items={splitKey(Boolean(filters.slot))} />
      <div role="table" aria-label="Cities" className="mt-3">
        <div role="row" className={`${COLS} hidden border-b border-niat-line pb-2 text-xs font-semibold text-niat-muted sm:grid`}>
          <span role="columnheader">City</span><span role="columnheader" aria-label="What became of them" /><span role="columnheader" className="text-right">Registered</span><span role="columnheader" className="text-right">Show-up</span>
          <span role="columnheader" className="hidden lg:block" title="Each city on its own scale">Last 12 weeks</span><span role="columnheader" className="hidden lg:block">{dates && 'Next date'}</span>
        </div>
        {(all ? cities : cities.slice(0, FIRST_CITIES)).map((c) => {
          const next = dates?.find((d) => d.city === c.city);
          const status = dateStatus(next);
          return (
            <div role="row" key={c.city} className={`${COLS} border-b border-niat-line/60 py-3 text-sm last:border-0`}>
              <span role="cell" className="flex min-w-0 flex-col items-start"><button type="button" className={`${pickClass} max-w-full`} title={`Show only ${c.label}`} onClick={() => filters.set({ city: c.city, state: '' })}>{c.label}</button><span className="text-xs text-niat-muted">{c.state}</span></span>
              <span className="text-right font-bold tabular-nums sm:hidden" aria-hidden="true">{showUp(c)}</span>
              <span role="cell" className="col-span-2 sm:col-span-1"><SplitBar count={c} max={max} day={Boolean(filters.slot)} height="h-2.5" /></span>
              <span role="cell" className="hidden text-right tabular-nums sm:block">{n(c.registered)}</span>
              <span role="cell" className="hidden text-right font-bold tabular-nums sm:block">{showUp(c)}</span>
              <span role="cell" className="hidden lg:block"><Spark values={c.weeks} /></span>
              <span role="cell" className="col-span-2 flex flex-wrap items-center gap-x-2 gap-y-1 sm:col-span-4 lg:col-span-1">{dates && <Pill tone={status.tone}>{status.text}</Pill>}
                <span className="text-xs text-niat-muted">{next && dayAndDate(next.date)}<span className="sm:hidden">{next && ' · '}{n(c.registered)} registered</span></span></span>
            </div>
          );
        })}
      </div>
      {cities.length > FIRST_CITIES && <button type="button" aria-expanded={all} className={moreClass} onClick={() => setAll(!all)}>{all ? `Show the first ${FIRST_CITIES}` : `Show all ${cities.length} cities`}</button>}
    </Card>
  );
}

/** People who never came, in cities that have nothing planned: where the next event could go. */
function NoDate({ data, dates, filters }: { data: DashboardData; dates: DateAhead[]; filters: Filters }) {
  const rows = data.cities.filter((c) => !dates.some((d) => d.city === c.city)).map((c) => ({ ...c, waiting: c.registered - c.attended }))
    .filter((c) => c.waiting > 0).sort((a, b) => b.waiting - a.waiting);
  if (!rows.length) return null;
  const total = rows.reduce((sum, c) => sum + c.waiting, 0);
  return (
    <Card title={`${people(total)} in ${rows.length === 1 ? rows[0].label : `${rows.length} cities`} registered, never came, and have no date to come to`} subtitle="The more of them are recent, the more an event there would draw">
      <ul className="space-y-4">
        {rows.slice(0, 5).map((c) => {
          const recent = c.weeks.slice(-4).reduce((a, b) => a + b, 0);
          return (
            <li key={c.city} className="grid items-center gap-x-5 gap-y-1 text-sm sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_19rem]">
              <button type="button" className={pickClass} onClick={() => filters.set({ view: 'people', status: 'not_attended', city: c.city, state: '' }, false)}>{c.label}</button>
              <span className="flex items-center gap-2"><span className={`h-3 rounded-r ${REGISTERED}`} style={{ width: `max(3px, ${(c.waiting / rows[0].waiting) * 85}%)` }} /><b className="font-semibold tabular-nums">{n(c.waiting)}</b></span>
              <span className="text-xs text-niat-muted">{recent ? `${n(recent)} registered in the last 4 weeks` : 'None in the last 4 weeks'} · {c.lastEvent ? `last event ${shortDate(c.lastEvent)}` : 'never had an event'}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const TOP = 5;

function TopCallers({ data, filters }: { data: DashboardData; filters: Filters }) {
  const codes = data.sources.flatMap((s) => s.codes.map((c) => ({ ...c, source: s.source }))).sort((a, b) => b.registered - a.registered);
  const [best] = codes.filter((c) => c.verdict === 'above').sort((a, b) => b.extra - a.extra);
  return (
    <Card title={best ? `${best.name ?? best.code} brought ${n(best.extra)} more people than average` : 'Callers'} subtitle="Callers by registrations. Bold is the show-up rate.">
      {!codes.length ? <Empty>No registration with an invite code matches these filters.</Empty> : (
        <RankList day={Boolean(filters.slot)} rows={codes.slice(0, TOP).map((c) => ({
          key: `${c.source}|${c.code}`, count: c, name: <button type="button" className={pickClass} title="Show only this caller" onClick={() => filters.set({ source: c.source, code: c.code })}>{c.name ?? c.code}</button>,
          note: (c.verdict === 'above' || c.verdict === 'below') && <span className={`hidden shrink-0 text-xs sm:inline ${VERDICT[c.verdict].tone}`}>{VERDICT[c.verdict].text}</span> }))} />
      )}
    </Card>
  );
}

function TopSources({ data, filters }: { data: DashboardData; filters: Filters }) {
  const [largest] = data.sources;
  return (
    <Card title={data.sources.length > 1 ? `${pct(largest.registered, data.totals.registered)} of registrations come through “${sourceLabel(largest.source)}”` : 'Sources'} subtitle="Sources by registrations. Bold is the show-up rate.">
      {!largest ? <Empty>No registrations match these filters.</Empty> : (
        <RankList day={Boolean(filters.slot)} rows={data.sources.slice(0, TOP).map((s) => ({
          key: s.source, count: s, name: <button type="button" className={pickClass} title="Show only this source" onClick={() => filters.set({ source: s.source, code: '' })}>{sourceLabel(s.source)}</button>,
          note: (s.verdict === 'above' || s.verdict === 'below') && <span className={`hidden shrink-0 text-xs sm:inline ${VERDICT[s.verdict].tone}`}>{VERDICT[s.verdict].text}</span> }))} />
      )}
    </Card>
  );
}

function TopColleges({ data, day }: { data: DashboardData; day: boolean }) {
  const { rows, total } = data.colleges;
  return (
    <Card title={rows.length ? `${rows[0].name} brings the most people` : 'Schools and colleges'} subtitle={`The largest of ${n(total)} ${total === 1 ? 'college' : 'colleges'}. Bold is the show-up rate.`}>
      {!rows.length ? <Empty>No college names match these filters.</Empty> : <><Key items={splitKey(day)} />
        <RankList day={day} className="mt-4 grid gap-x-10 gap-y-3.5 lg:grid-cols-2" rows={rows.slice(0, 6).map((r) => ({ key: r.name, count: r, title: r.name, name: <span className="truncate">{r.name}</span> }))} /></>}
    </Card>
  );
}
