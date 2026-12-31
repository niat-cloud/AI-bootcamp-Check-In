import { Link } from 'react-router-dom';
import { formatDate } from '../../../lib/api';
import { Card, Empty } from '../dashboard/ui';
import { CAME, Key, RoomChart, roomKey } from './charts';
import { n, pct, showUp, useNumbers, type Filters, type Insights } from './data';
import { Sections } from './parts';

/** How full past events were, who was in the room, and when the people who came had registered. */
export default function PastEvents({ filters }: { filters: Filters }) {
  const { data, loading, error } = useNumbers<Insights>('insights', filters.query);
  // With a source or caller chosen, only some of the room is counted: seats say nothing then.
  const everyone = !filters.source && !filters.code;
  return (
    <Sections ready={data !== null} loading={loading} error={error}>
      {() => [<Rooms data={data!} everyone={everyone} day={Boolean(filters.slot)} />, data!.lead.length > 1 && <Lead rows={data!.lead} />]}
    </Sections>
  );
}

export function Rooms({ data, everyone, day, table = true }: { data: Insights; everyone: boolean; /** One date is chosen. */ day: boolean; table?: boolean }) {
  // The dates ahead are on the dashboard.
  const events = data.events.filter((e) => e.date < data.today || e.attended);
  const recent = events.filter((e) => e.held && e.seats).slice(0, 4);
  const [filled, seats] = [recent.reduce((s, e) => s + e.attended, 0), recent.reduce((s, e) => s + e.seats, 0)];
  const columns: [string, string][] = [['Booked', 'Registered for this date'], ['Came', 'Of those booked'], ['Show-up', 'Came, of those booked'], ['Other dates', 'Registered for another date and came to this one'],
    ['Came again', 'Attended an earlier event and came back without registering for this date'], ['Walk-ins', 'First time here, and no registration under their number'], ['Attended', 'Everyone in the room'],
    ...(everyone ? [['Seats filled', 'Attended, of the seats in the rooms that were switched on'] as [string, string]] : [])];
  return (
    <Card title={everyone && recent.length ? (recent.length > 1 ? `The last ${recent.length} events filled ${pct(filled, seats)} of their seats` : `${day ? 'This' : 'The last'} event filled ${pct(filled, seats)} of its seats`) : 'Who was in the room'}
      subtitle="Everyone who attended each event, and how they got there">
      {!events.length ? <Empty>No past check-in event matches these filters.</Empty> : (
        <>
          {events.some((e) => e.attended) && <><div className="mb-6"><Key items={[...roomKey, ...(everyone ? [['Seats', 'bg-niat-text !h-0.5'] as [string, string]] : [])]} /></div><RoomChart events={events} seats={everyone} /></>}
          {table && <div className="-mx-5 mt-5 max-h-[30rem] overflow-auto border-t border-niat-line">
            <table className="w-full min-w-[50rem] text-left text-sm">
              <thead className="sticky top-0 z-10 bg-niat-warm-white text-xs text-niat-muted">
                <tr>
                  {['Event', 'Date'].map((h, i) => <th key={h} className={`py-2.5 font-semibold ${i ? 'px-3' : 'sticky left-0 bg-niat-warm-white px-5'}`}>{h}</th>)}
                  {columns.map(([h, why]) => <th key={h} title={why} className="whitespace-nowrap px-3 py-2.5 text-right font-semibold last:pr-5">{h}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-niat-line/60 tabular-nums">
                {events.map((e) => (
                  <tr key={e.id} className="group/row h-12 hover:bg-stone-50">
                    <td className="sticky left-0 max-w-[10rem] bg-white px-5 py-1.5 group-hover/row:bg-stone-50 sm:max-w-[13rem] min-[85rem]:max-w-[19rem]">
                      <Link to={`/admin/events/${e.id}`} className="line-clamp-2 font-semibold leading-snug text-niat-text hover:text-niat-maroon hover:underline" title={e.name}>{e.name}</Link>
                      <span className="block truncate text-xs text-niat-muted">{e.location ?? 'No location'}{e.held ? '' : ' · no check-in recorded'}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 text-niat-muted">{formatDate(e.date)}</td>
                    <td className="px-3 text-right">{n(e.booked)}</td>
                    <td className="px-3 text-right">{n(e.bookedCame)}</td>
                    <td className="px-3 text-right font-semibold">{e.held ? showUp({ due: e.booked, came: e.bookedCame }) : '–'}</td>
                    <td className="px-3 text-right">{n(e.otherCame)}</td>
                    <td className="px-3 text-right">{n(e.cameAgain)}</td>
                    <td className="px-3 text-right">{n(e.walkIns)}</td>
                    <td className="px-3 text-right font-bold last:pr-5">{n(e.attended)}</td>
                    {everyone && <td className="px-3 pr-5 text-right">{e.held && e.seats ? <>{pct(e.attended, e.seats)} <span className="text-xs text-niat-muted">of {n(e.seats)}</span></> : '–'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
        </>
      )}
    </Card>
  );
}

const LEAD = ['Up to 2 days before', '3 to 7 days before', 'More than a week before'];

/** Whether people who register late come more often than those who register early. */
export function Lead({ rows }: { rows: Insights['lead'] }) {
  const rate = (r: { due: number; came: number }) => r.came / r.due;
  const [first, last] = [rows[0], rows[rows.length - 1]];
  const gap = Math.round((rate(first) - rate(last)) * 100);
  const known = first.due >= 100 && last.due >= 100;
  return (
    <Card title={known && gap >= 5 ? 'The earlier people register, the less often they come' : known && gap <= -5 ? 'People who register early come more often' : 'When people register, and whether they come'}
      subtitle="Show-up by how long before their date people registered">
      <ul className="space-y-5">
        {rows.map((r) => (
          <li key={r.bucket}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="font-semibold text-niat-text">{LEAD[r.bucket]}</span>
              <span className="tabular-nums text-niat-muted">{r.due >= 20 && <>{n(r.came)} of {n(r.due)} · </>}<b className="text-base font-bold text-niat-text">{showUp(r)}</b></span>
            </div>
            <div className="mt-1.5 h-3 rounded-r bg-stone-100"><div className={`h-full rounded-r transition-[width] duration-500 ${CAME}`} style={{ width: `${rate(r) * 100}%` }} /></div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
