import { useState, type ReactNode } from 'react';
import { Card, Empty, Segmented } from '../dashboard/ui';
import { CAME, Daily, Key, Line, Spark, SplitBar, splitKey, UNKNOWN } from './charts';
import { n, pct, shortDate, showUp, useNumbers, type City, type Count, type Filters, type Insights } from './data';
import { moreClass, pickClass, Sections } from './parts';

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const add = <T extends Count>(list: T[]): Count => ({
  registered: sum(list.map((c) => c.registered)), due: sum(list.map((c) => c.due)), came: sum(list.map((c) => c.came)),
  missed: sum(list.map((c) => c.missed)), attended: sum(list.map((c) => c.attended)), upcoming: sum(list.map((c) => c.upcoming)),
});
const addWeeks = (list: City[]) => (list[0]?.weeks ?? []).map((_, i) => sum(list.map((c) => c.weeks[i])));

/** Where people register, where they turn up, and which part of the city they come from. */
export default function Regions({ filters }: { filters: Filters }) {
  const { data, loading, error } = useNumbers<Insights>('insights', filters.query);
  return (
    <Sections ready={data !== null} loading={loading} error={error}>
      {() => {
        const d = data!;
        if (!d.cities.length) return [<Card title="Regions"><Empty>No one matches these filters.</Empty></Card>];
        return [
          <States data={d} filters={filters} />,
          !filters.slot && <Trend data={d} />,
          d.areas.length > 0 && <div className={`grid gap-6 ${d.areas.length > 1 ? 'xl:grid-cols-2' : ''}`}>{d.areas.map((a) => <Areas key={a.city} area={a} />)}</div>,
          <Colleges key={filters.query} data={d} day={Boolean(filters.slot)} />,
        ];
      }}
    </Sections>
  );
}

const ROW = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1.5 text-sm sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_5rem_5rem_4.5rem_6.5rem]';

function Row({ name, count, weeks, max, day, indent }: { name: ReactNode; count: Count; weeks: number[]; max: number; day: boolean; indent?: boolean }) {
  return (
    <div role="row" className={`${ROW} border-b border-niat-line/60 py-2.5 last:border-0`}>
      <span role="cell" className={`flex min-w-0 flex-col items-start ${indent ? 'pl-5' : ''}`}>{name}</span>
      <span className="text-right font-bold tabular-nums sm:hidden" aria-hidden="true">{showUp(count)}</span>
      <span role="cell" className={`col-span-2 sm:col-span-1 ${indent ? 'pl-5 sm:pl-0' : ''}`}><SplitBar count={count} max={max} day={day} height={indent ? 'h-1.5' : 'h-2.5'} />
        <span className="mt-1 block text-xs tabular-nums text-niat-muted sm:hidden">{n(count.registered)} registered · {n(count.attended)} attended</span></span>
      <span role="cell" className="hidden text-right tabular-nums sm:block">{n(count.registered)}</span>
      <span role="cell" className="hidden text-right tabular-nums sm:block">{n(count.attended)}</span>
      <span role="cell" className="hidden text-right font-bold tabular-nums sm:block">{showUp(count)}</span>
      <span role="cell" className="hidden sm:block"><Spark values={weeks} /></span>
    </div>
  );
}

/** The gap between the best and worst turnout, when both have enough people to compare. */
function turnoutHeadline(cities: City[]) {
  const rated = cities.filter((c) => c.due >= 100).map((c) => ({ ...c, rate: Math.round((c.came / c.due) * 100) })).sort((a, b) => b.rate - a.rate);
  if (cities.length === 1) return `${cities[0].label}: ${n(cities[0].registered)} registered, ${n(cities[0].attended)} attended`;
  if (rated.length < 2) return 'Registrations and turnout by region';
  const [best, worst] = [rated[0], rated[rated.length - 1]];
  return best.rate - worst.rate < 5 ? 'Turnout is similar in every large city' : `Turnout in ${worst.label} is ${best.rate - worst.rate} points below ${best.label}`;
}

function States({ data, filters }: { data: Insights; filters: Filters }) {
  const day = Boolean(filters.slot);
  const states = [...new Set(data.cities.map((c) => c.state))].map((state) => { const cities = data.cities.filter((c) => c.state === state); return { state, cities, total: add(cities), weeks: addWeeks(cities) }; })
    .sort((a, b) => b.total.registered - a.total.registered);
  const max = Math.max(1, ...states.map((s) => s.total.registered));
  const cityName = (c: City, sub?: string) => <><button type="button" className={`${pickClass} max-w-full`} title={`Show only ${c.label}`} onClick={() => filters.set({ city: c.city, state: '' })}>{c.label}</button>{sub && <span className="text-xs text-niat-muted">{sub}</span>}</>;
  return (
    <Card title={turnoutHeadline(data.cities)} subtitle={data.cities.length > 1 ? 'Choose a state or city to see only its numbers' : 'What became of everyone who registered'}>
      <Key items={splitKey(day)} />
      <div role="table" aria-label="States and cities" className="mt-3">
        <div role="row" className={`${ROW} hidden border-b border-niat-line pb-2 !text-xs font-semibold text-niat-muted sm:grid`}>
          <span role="columnheader">State and city</span><span role="columnheader" aria-label="What became of them" /><span role="columnheader" className="text-right">Registered</span><span role="columnheader" className="text-right">Attended</span>
          <span role="columnheader" className="text-right" title="Came on the date they booked, of those whose date had an event">Show-up</span><span role="columnheader" title="Each row on its own scale">Last 12 weeks</span>
        </div>
        {states.flatMap((s) => (s.cities.length === 1
          ? [<Row key={s.state} day={day} count={s.total} weeks={s.weeks} max={max} name={cityName(s.cities[0], s.state)} />]
          : [<Row key={s.state} day={day} count={s.total} weeks={s.weeks} max={max} name={<><button type="button" className={`${pickClass} max-w-full`} onClick={() => filters.set({ state: s.state, city: '' })}>{s.state}</button><span className="text-xs text-niat-muted">{s.cities.length} cities</span></>} />,
            ...s.cities.map((c) => <Row key={c.city} indent day={day} count={c} weeks={c.weeks} max={max} name={cityName(c)} />)]))}
      </div>
    </Card>
  );
}

/** Weekly registrations side by side on one scale, or day by day once a single city is chosen. */
function Trend({ data }: { data: Insights }) {
  const [span, setSpan] = useState<'30' | '90'>('30');
  const weekly = addWeeks(data.cities);
  const [late, early] = [sum(weekly.slice(-5, -1)), sum(weekly.slice(-9, -5))];
  const change = early ? Math.round((late / early - 1) * 100) : 0;
  const title = early < 20 ? 'Registrations over time' : Math.abs(change) < 10 ? 'Registrations are steady' : `Registrations are ${change > 0 ? 'up' : 'down'} ${Math.abs(change)}% on the month before`;
  const compared = `${n(late)} in the last four full weeks, ${n(early)} in the four before.`;
  if (data.cities.length === 1) {
    return (
      <Card title={title} subtitle={`${compared} People registered per day; triangles mark event days.`}
        actions={<Segmented label="Period" value={span} onChange={setSpan} options={[{ value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} />}>
        <Daily days={data.days} today={data.today} eventDates={data.events.map((e) => e.date)} span={Number(span)} />
      </Card>
    );
  }
  const large = data.cities.filter((c) => sum(c.weeks) >= 40).slice(0, 2);
  const rest = data.cities.filter((c) => !large.includes(c));
  const groups = [...large.map((c) => ({ label: c.label, cities: [c] })), ...(rest.length ? [{ label: rest.length === 1 ? rest[0].label : 'Other cities', cities: rest }] : [])]
    .map((g) => ({ ...g, weeks: addWeeks(g.cities), events: new Set(data.events.filter((e) => g.cities.some((c) => c.city === e.city)).map((e) => e.date)) }));
  const max = Math.max(1, ...groups.flatMap((g) => g.weeks));
  const inWeek = (dates: Set<string>, start: string) => [...dates].some((d) => { const days = (Date.parse(d) - Date.parse(start)) / 86_400_000; return days >= 0 && days < 7; });
  return (
    <Card title={title} subtitle={`${compared} People registered per week, all on the same scale; triangles mark weeks with an event.`}>
      <div className="grid gap-x-8 gap-y-7 md:grid-cols-2 xl:grid-cols-3">
        {groups.map((g) => (
          <div key={g.label} className="min-w-0">
            <p className="mb-3 flex items-baseline justify-between gap-2 text-sm"><b className="font-bold">{g.label}</b><span className="text-niat-muted"><b className="font-semibold tabular-nums text-niat-text">{n(g.weeks[g.weeks.length - 1])}</b> this week so far</span></p>
            <Line height={120} max={max} points={data.weeks.map((date, i) => ({ date, value: g.weeks[i], event: inWeek(g.events, date) }))} label={`${g.label}: registrations per week, oldest first: ${g.weeks.join(', ')}.`}
              tip={(p) => <><b className="font-semibold tabular-nums">{n(p.value)} registered</b> · week of {shortDate(p.date)}{p.event && ' · event week'}</>} />
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Where a city's attendees come from. The share nobody can place comes first, because it is large. */
function Areas({ area: a }: { area: Insights['areas'][number] }) {
  const placed = a.known - a.outside;
  const [first] = a.zones;
  const max = Math.max(1, ...a.zones.map((z) => z.people));
  return (
    <Card className="h-full" title={first && placed >= 50 ? `${first.zone} sends the most ${a.label} attendees` : `Where ${a.label}’s attendees come from`}
      subtitle="By the area they gave at check-in">
      <div role="img" aria-label={`Area known for ${n(a.known)} of ${n(a.attended)} attendees`}>
        <div className="flex h-2 gap-0.5"><span className={`rounded-l ${CAME}`} style={{ width: pct(a.known, a.attended) }} /><span className={`flex-1 rounded-r ${UNKNOWN}`} /></div>
        <p className="mt-1.5 text-xs text-niat-muted">Area known for <b className="font-semibold text-niat-text">{n(a.known)} of {n(a.attended)}</b> attendees ({pct(a.known, a.attended)}). The rest gave only the city, or a place we don’t recognise. Walk-ins are included.</p>
      </div>
      {!a.zones.length ? <div className="mt-4"><Empty>Too few people from any one part of the city to say.</Empty></div> : (
        <ol className="mt-5 space-y-4">
          {a.zones.map((z) => (
            <li key={z.zone}>
              <div className="flex items-baseline justify-between gap-3 text-sm"><span className="font-semibold text-niat-text">{z.zone}</span>
                <span className="shrink-0 tabular-nums text-niat-muted"><b className="font-bold text-niat-text">{n(z.people)}</b> · {pct(z.people, placed)}</span></div>
              <div className={`mt-1 h-2 rounded-r ${CAME}`} style={{ width: `max(4px, ${(z.people / max) * 100}%)` }} />
              {z.areas.length > 0 && <p className="mt-1 text-xs text-niat-muted">{z.areas.slice(0, 5).map((x) => `${x.area} ${n(x.people)}`).join(' · ')}</p>}
            </li>
          ))}
        </ol>
      )}
      <p className="mt-auto pt-5 text-xs text-niat-muted">{a.outside > 0 && `${n(a.outside)} more came from outside the city. `}This shows who came, not where demand is: the registration form doesn’t ask for an area. Places with fewer than 10 people are left out.</p>
    </Card>
  );
}

const TOP = 10;

function Colleges({ data, day }: { data: Insights; day: boolean }) {
  const [all, setAll] = useState(false);
  const { rows, total } = data.colleges;
  const max = Math.max(1, ...rows.map((r) => r.registered));
  return (
    <Card title={rows.length ? `${rows[0].name} brings the most people` : 'Schools and colleges'} subtitle="Schools and colleges by registrations. Different spellings of one college are counted together.">
      {!rows.length ? <Empty>No college names match these filters.</Empty> : (
        <>
          <Key items={splitKey(day)} />
          <ol className="mt-4 grid gap-x-10 gap-y-3.5 lg:grid-cols-2">
            {(all ? rows : rows.slice(0, TOP)).map((r) => (
              <li key={r.name}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-semibold text-niat-text" title={r.spellings > 1 ? `${r.name}, typed in ${r.spellings} ways` : r.name}>{r.name}</span>
                  <span className="shrink-0 tabular-nums text-niat-muted">{n(r.registered)}<span className="hidden sm:inline"> registered</span><b className="ml-3 inline-block min-w-11 text-right font-bold text-niat-text">{showUp(r)}</b></span>
                </div>
                <div className="mt-1.5"><SplitBar count={r} max={max} day={day} /></div>
              </li>
            ))}
          </ol>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-niat-muted">
            <span>{n(total)} {total === 1 ? 'college' : 'colleges'} in all. Bold is the show-up rate.</span>
            {rows.length > TOP && <button type="button" className={moreClass} aria-expanded={all} onClick={() => setAll(!all)}>{all ? `Show the top ${TOP}` : `Show the top ${rows.length}`}</button>}
          </div>
        </>
      )}
    </Card>
  );
}
