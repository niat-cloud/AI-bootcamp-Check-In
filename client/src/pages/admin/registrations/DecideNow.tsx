import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Card, Empty, Segmented, StatTile } from '../dashboard/ui';
import { Key, LIKELY, REGISTERED, Spark, SplitBar, splitKey, UPCOMING } from './charts';
import { about, dayAndDate, n, pct, people, shortDate, showUp, sourceLabel, useNumbers, weekday, type DateAhead, type Decision, type Decisions, type Filters } from './data';
import { dateStatus, moreClass, pickClass, Pill, Sections, type Tone } from './parts';

/** The first view: will the next event fill, what needs a decision, and how each city stands. */
export default function DecideNow({ filters }: { filters: Filters }) {
  const { data, loading, error } = useNumbers<Decisions>('decisions', filters.placeQuery);
  return (
    <Sections ready={data !== null} loading={loading} error={error}>
      {() => {
        const d = data!;
        return [
          <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] xl:grid-rows-[auto_1fr]">
            <NextEvent dates={d.dates} />
            <div className="grid min-w-0 xl:col-start-2 xl:row-span-2 xl:row-start-1"><Waiting decisions={d.decisions} filters={filters} /></div>
            <Glance data={d} />
          </div>,
          <Cities data={d} filters={filters} />,
          <NoDate data={d} filters={filters} />,
        ];
      }}
    </Sections>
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

/** The next event as bookings and expected people against its seats, then the other dates ahead, a line each. */
function NextEvent({ dates }: { dates: DateAhead[] }) {
  const next = dates.filter((d) => d.eventId !== null && d.daysLeft > 0).sort((a, b) => a.daysLeft - b.daysLeft || b.booked - a.booked)[0];
  const others = dates.filter((d) => d !== next).slice(0, 5);
  if (!next && !others.length) {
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

const URGENCY: Record<Decision['urgency'], { tone: Tone; text: string }> = { now: { tone: 'act', text: 'Act now' }, this_week: { tone: 'soon', text: 'This week' }, later: { tone: 'quiet', text: 'When you can' } };

interface Words { title: string; why: ReactNode; action: string; to: string }
/** What a decision says and where it leads. The server sends only its kind and numbers. */
function wording(d: Decision, link: (changes: Record<string, string>) => string): Words {
  const v = (key: string) => d.numbers[key] ?? 0;
  const place = d.label ?? '';
  const on = d.date ? shortDate(d.date) : '';
  const event = `/admin/events/${d.eventId}`;
  const booked = link({ view: 'people', city: d.city ?? '', slot: d.date ?? '' });
  const credit = link({ view: 'callers', source: d.source ?? '', code: d.code ?? '' });
  const caller = d.name ?? d.code;
  switch (d.kind) {
    case 'fill': return { title: `Get about ${n(about(v('more')))} more bookings for ${place}, ${on}`, action: 'See who brings people', to: link({ view: 'callers', city: d.city ?? '' }),
      why: <>That would fill all {n(v('seats'))} seats{v('toCome') >= 5 && `, on top of the ${n(about(v('toCome')))} or so who usually still book`}. If it can’t be done, plan rooms and staff for about {n(about(v('likely')))}.{v('usual') > 0 && ` Bookings have slowed to ${n(v('recent'))} in 3 days, from a usual ${n(about(v('usual')))}.`}</> };
    case 'overflow': return { title: `Find about ${n(about(v('short')))} more seats for ${place}, ${on}`, action: 'Add a room', to: `${event}/setup`,
      why: `About ${n(about(v('likely')))} are likely to come, perhaps ${n(about(v('high')))}. The rooms hold ${n(v('seats'))}.` };
    case 'small': return { title: `Decide whether ${place} on ${on} is worth running`, action: 'See who booked', to: booked,
      why: `Only about ${n(v('likely'))} are likely to come. The alternative is to move the ${people(v('booked'))} who booked to another date.` };
    case 'no_seats': return { title: `Add rooms for ${place}, ${on}`, action: 'Add a room', to: `${event}/setup`, why: `${people(v('booked'))} booked, and no room is switched on yet.` };
    case 'no_event': return { title: `${place}, ${on}: create the event or move ${people(v('booked'))}`, action: 'See who booked', to: booked,
      why: <>They booked a date that has no event.{d.numbers.usual !== undefined && ` At the usual turnout about ${n(v('usual'))} would come.`} <Link to="/admin/events/new" className="font-semibold text-niat-maroon hover:underline">Create the event</Link></> };
    case 'remind': return { title: `Remind ${people(v('people'))} who booked ${place}, ${on} early`, action: 'Open the call list', to: link({ view: 'people', status: 'remind', city: d.city ?? '', slot: d.date ?? '' }),
      why: 'They booked more than a week ahead. Early bookers come least often.' };
    case 'unserved': return { title: `Offer a new date to ${people(v('people'))} from ${place}, ${on}`, action: 'Open the call list', to: link({ view: 'people', status: 'unserved', city: d.city ?? '', slot: d.date ?? '' }),
      why: `They booked ${on}, but no check-in was recorded that day${d.eventId ? '. There is an event coming up to invite them to.' : ' and no event is planned yet.'}` };
    case 'credit_up': return { title: caller ? `Give ${caller} more students to call` : `Do more with ${sourceLabel(d.source)}`, action: 'See the numbers', to: credit,
      why: `${n(v('came'))} of ${n(v('due'))} came, ${n(v('extra'))} more than usual at the same events.` };
    case 'credit_down': return { title: caller ? `Talk to ${caller} about who they invite` : `Rethink ${sourceLabel(d.source)}`, action: 'See the numbers', to: credit,
      why: `${n(v('came'))} of ${n(v('due'))} came, ${n(-v('extra'))} fewer than usual at the same events.` };
    case 'name_codes': return { title: `Put names to ${n(v('codes'))} invite ${v('codes') === 1 ? 'code' : 'codes'}`, action: 'Add the names', to: link({ view: 'callers' }), why: 'Until then the page can’t say who brings people.' };
  }
}

const FIRST = 5;

function Waiting({ decisions, filters }: { decisions: Decision[]; filters: Filters }) {
  const [who, setWho] = useState<'all' | Decision['who']>('all');
  const [all, setAll] = useState(false);
  const link = (changes: Record<string, string>) => {
    const keep = new URLSearchParams(filters.placeQuery);
    for (const [key, value] of Object.entries(changes)) if (value) keep.set(key, value);
    if (keep.has('city')) keep.delete('state');
    return `/admin/registrations?${keep}`;
  };
  const mine = decisions.filter((d) => who === 'all' || d.who === who);
  const urgent = decisions.filter((d) => d.urgency === 'now').length;
  return (
    <Card title={!decisions.length ? 'Nothing needs a decision today' : urgent ? `${n(urgent)} ${urgent === 1 ? 'decision' : 'decisions'} can’t wait` : `${n(decisions.length)} ${decisions.length === 1 ? 'decision is' : 'decisions are'} waiting`}
      subtitle={decisions.length ? 'Most urgent first' : undefined}
      actions={decisions.length > 1 && <Segmented label="Whose decisions" value={who} onChange={setWho} options={[{ value: 'all', label: 'All' }, { value: 'owner', label: 'Registrations' }, { value: 'management', label: 'Management' }]} />}>
      {!mine.length ? <Empty>{decisions.length ? 'Nothing here for them right now.' : 'Nothing is waiting right now. This list updates by itself as people register.'}</Empty> : (
        <>
          <ol className="-my-1 divide-y divide-niat-line/60">
            {(all ? mine : mine.slice(0, FIRST)).map((d) => {
              const w = wording(d, link);
              return (
                <li key={d.id} className="py-3">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="text-sm font-bold leading-snug text-niat-text">{w.title}</h3>
                    <Pill tone={URGENCY[d.urgency].tone}>{URGENCY[d.urgency].text}</Pill>
                  </div>
                  <p className="mt-0.5 text-[13px] leading-snug text-niat-muted">{w.why}</p>
                  <Link to={w.to} className="mt-1 inline-block text-[13px] font-semibold text-niat-maroon hover:underline">{w.action} <span aria-hidden="true">→</span></Link>
                </li>
              );
            })}
          </ol>
          {mine.length > FIRST && <button type="button" aria-expanded={all} className={moreClass} onClick={() => setAll(!all)}>{all ? `Show the first ${FIRST}` : `Show all ${mine.length}`}</button>}
        </>
      )}
    </Card>
  );
}

function Glance({ data }: { data: Decisions }) {
  const s = data.summary;
  const change = s.week - s.weekBefore;
  const rate = (x: typeof s.showUp) => (x.booked ? Math.round((x.came / x.booked) * 100) : null);
  const [now, before] = [rate(s.showUp), rate(s.showUpBefore)];
  const points = now !== null && before !== null ? now - before : null;
  return (
    <dl className="grid min-w-0 grid-cols-2 gap-3">
      <StatTile wrap label="Registered this week" value={n(s.week)} hint={change === 0 ? `Same as by ${weekday(data.today)} last week` : `${n(Math.abs(change))} ${change > 0 ? 'more' : 'fewer'} than by ${weekday(data.today)} last week`} />
      <StatTile wrap label={s.showUp.events > 1 ? `Show-up, last ${s.showUp.events} events` : 'Show-up, last event'} value={now === null ? '–' : `${now}%`}
        hint={points === null ? 'Came, of those who booked the date' : points === 0 ? 'Same as the events before' : `${Math.abs(points)} ${Math.abs(points) === 1 ? 'point' : 'points'} ${points > 0 ? 'above' : 'below'} the ${s.showUpBefore.events} before`} />
      <StatTile wrap label="Registered, never came" value={n(s.registered - s.attended)} hint={`Of ${n(s.registered)} registered`} />
      <StatTile wrap label="Came more than once" value={n(s.again)} hint={s.attended ? `${pct(s.again, s.attended)} of everyone who came` : 'No one has come yet'} />
    </dl>
  );
}

function Cities({ data, filters }: { data: Decisions; filters: Filters }) {
  const { cities } = data;
  if (!cities.length) return <Card title="Cities"><Empty>No one has registered here yet.</Empty></Card>;
  const max = Math.max(...cities.map((c) => c.registered));
  const total = cities.reduce((sum, c) => sum + c.registered, 0);
  const [first] = cities;
  const COLS = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1.5 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_4.5rem_4.5rem] lg:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_4.5rem_4.5rem_6.5rem_11rem]';
  return (
    <Card title={cities.length > 1 ? `${first.label} brings ${pct(first.registered, total)} of registrations` : `${first.label} at a glance`}
      subtitle="Show-up is who came on the date they booked, for dates that had a check-in event"
      actions={<Link to={`/admin/registrations?${new URLSearchParams([...new URLSearchParams(filters.placeQuery), ['view', 'regions']])}`} className="text-sm font-semibold text-niat-maroon hover:underline">Areas and trends <span aria-hidden="true">→</span></Link>}>
      <Key items={splitKey()} />
      <div role="table" aria-label="Cities" className="mt-3">
        <div role="row" className={`${COLS} hidden border-b border-niat-line pb-2 text-xs font-semibold text-niat-muted sm:grid`}>
          <span role="columnheader">City</span><span role="columnheader" aria-label="What became of them" /><span role="columnheader" className="text-right">Registered</span><span role="columnheader" className="text-right">Show-up</span>
          <span role="columnheader" className="hidden lg:block" title="Each city on its own scale">Last 12 weeks</span><span role="columnheader" className="hidden lg:block">Next date</span>
        </div>
        {cities.map((c) => {
          const next = data.dates.find((d) => d.city === c.city);
          const status = dateStatus(next);
          return (
            <div role="row" key={c.city} className={`${COLS} border-b border-niat-line/60 py-3 text-sm last:border-0`}>
              <span role="cell" className="flex min-w-0 flex-col items-start"><button type="button" className={`${pickClass} max-w-full`} title={`Show only ${c.label}`} onClick={() => filters.set({ city: c.city, state: '' })}>{c.label}</button><span className="text-xs text-niat-muted">{c.state}</span></span>
              <span className="text-right font-bold tabular-nums sm:hidden" aria-hidden="true">{showUp(c)}</span>
              <span role="cell" className="col-span-2 sm:col-span-1"><SplitBar count={c} max={max} height="h-2.5" /></span>
              <span role="cell" className="hidden text-right tabular-nums sm:block">{n(c.registered)}</span>
              <span role="cell" className="hidden text-right font-bold tabular-nums sm:block">{showUp(c)}</span>
              <span role="cell" className="hidden lg:block"><Spark values={c.weeks} /></span>
              <span role="cell" className="col-span-2 flex flex-wrap items-center gap-x-2 gap-y-1 sm:col-span-4 lg:col-span-1"><Pill tone={status.tone}>{status.text}</Pill>
                <span className="text-xs text-niat-muted">{next && dayAndDate(next.date)}<span className="sm:hidden">{next && ' · '}{n(c.registered)} registered</span></span></span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

/** People who never came, in cities that have nothing planned: where the next event could go. */
function NoDate({ data, filters }: { data: Decisions; filters: Filters }) {
  const rows = data.cities.filter((c) => !data.dates.some((d) => d.city === c.city)).map((c) => ({ ...c, waiting: c.registered - c.attended }))
    .filter((c) => c.waiting > 0).sort((a, b) => b.waiting - a.waiting);
  if (!rows.length) return null;
  const total = rows.reduce((sum, c) => sum + c.waiting, 0);
  return (
    <Card title={`${people(total)} in ${rows.length === 1 ? rows[0].label : `${rows.length} cities`} registered, never came, and have no date to come to`} subtitle="The more of them are recent, the more an event there would draw">
      <ul className="space-y-4">
        {rows.map((c) => {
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
