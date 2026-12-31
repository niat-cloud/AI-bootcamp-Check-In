import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatDate } from '../../../lib/api';
import { n, type Count, type Insights } from './data';

/** The page's charts. Maroon always means "came", its tint "missed", grey "still to come". */

export const CAME = 'bg-niat-maroon';
export const MISSED = 'bg-niat-maroon/45';
export const UPCOMING = 'bg-stone-300';
const UNKNOWN = 'bg-white ring-1 ring-inset ring-stone-300';
/** Who was in the room. The three were checked for colour-blind readers; the numbers are in the table below them. */
const AGAIN = 'bg-[#D99A00]';
const WALK_IN = 'bg-[#1D6FA5]';

/** Shown on hover and focus. Not laid out until then, or it would widen the page near the right edge. */
export function Tip({ children, align = 'left' }: { children: ReactNode; align?: 'left' | 'center' | 'right' }) {
  return (
    <span role="tooltip" className={`pointer-events-none absolute bottom-full z-20 mb-1.5 hidden w-max max-w-64 rounded-lg bg-niat-text px-2.5 py-1.5 text-left text-xs leading-relaxed text-white shadow-lg group-hover:block group-focus-visible:block ${
      align === 'center' ? 'left-1/2 -translate-x-1/2' : align === 'right' ? 'right-0' : 'left-0'}`}>{children}</span>
  );
}

/** One group of people, split by what became of them. Its length is the group's size. */
export function SplitBar({ count, max, day, height = 'h-2' }: { count: Count; max: number; day?: boolean; height?: string }) {
  const parts = [
    { label: 'Came', value: count.attended, tone: CAME },
    { label: day ? 'Didn’t come that day' : 'Missed', value: count.due - count.came, tone: MISSED },
    { label: 'Still to come', value: count.upcoming, tone: UPCOMING },
    { label: 'No check-in event', value: count.registered - count.attended - (count.due - count.came) - count.upcoming, tone: UNKNOWN },
  ].filter((p) => p.value > 0);
  const share = count.registered / Math.max(1, max);
  const tiny = share < 0.05; // too short for gaps and rounded ends
  return (
    <span tabIndex={0} className={`group relative block w-full rounded outline-offset-4 ${height}`} aria-label={parts.map((p) => `${p.label} ${n(p.value)}`).join(', ')}>
      <span className={`flex h-full transition-[width] duration-500 ${tiny ? '' : 'gap-0.5'}`} style={{ width: `max(14px, ${share * 100}%)` }}>
        {parts.map((p) => <span key={p.label} className={`h-full min-w-0 ${tiny ? '' : 'last:rounded-r'} ${p.tone}`} style={{ flexGrow: p.value, flexBasis: 0 }} />)}
      </span>
      <Tip>{parts.map((p) => <span key={p.label} className="block"><b className="font-semibold tabular-nums">{n(p.value)}</b> {p.label.toLowerCase()}</span>)}</Tip>
    </span>
  );
}

export function Key({ items }: { items: [label: string, swatch: string][] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-niat-muted">
      {items.map(([label, swatch]) => <li key={label} className="inline-flex items-center gap-1.5"><span className={`h-2.5 w-2.5 shrink-0 rounded-sm ${swatch}`} aria-hidden="true" />{label}</li>)}
    </ul>
  );
}
export const splitKey = (day?: boolean): [string, string][] => [['Came', CAME], [day ? 'Didn’t come that day' : 'Missed', MISSED], ['Still to come', UPCOMING], ['No check-in event on their date', UNKNOWN]];

/** Clean axis steps: 0 and up to four steps of 1, 2 or 5 × 10ⁿ. */
function ticks(max: number) {
  const raw = Math.max(1, max) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= raw)!);
  return Array.from({ length: Math.ceil(Math.max(1, max) / step) + 1 }, (_, i) => i * step);
}

function useWidth(initial: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(initial);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

const shortDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Registrations per day, with a dashed line on each event date. */
export function Trend({ days, eventDates, span }: { days: Insights['days']; eventDates: string[]; span: number }) {
  const [ref, width] = useWidth(700);
  const [hover, setHover] = useState<number | null>(null);
  const end = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const counts = new Map(days.map((d) => [d.day, d.registered]));
  const series = Array.from({ length: span }, (_, i) => { const day = addDays(end, i - span + 1); return { day, value: counts.get(day) ?? 0 }; });
  const axis = ticks(Math.max(...series.map((s) => s.value)));
  const top = axis[axis.length - 1];
  const H = 176;
  const x = (i: number) => (series.length > 1 ? (i / (series.length - 1)) * width : 0);
  const y = (v: number) => H - (v / top) * H;
  const line = series.map((s, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(s.value).toFixed(1)}`).join('');
  const marks = series.flatMap((s, i) => (eventDates.includes(s.day) ? [i] : []));
  const every = Math.ceil(series.length / Math.max(2, Math.floor(width / 72)));
  const shown = hover === null ? null : series[hover];
  const move = (clientX: number, el: Element) => {
    const box = el.getBoundingClientRect();
    setHover(Math.max(0, Math.min(series.length - 1, Math.round(((clientX - box.left) / box.width) * (series.length - 1)))));
  };
  return (
    <div className="flex gap-2">
      <div className="relative w-8 shrink-0 text-right text-xs tabular-nums text-niat-muted" style={{ height: H }} aria-hidden="true">
        {axis.map((t) => <span key={t} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${(t / top) * 100}%` }}>{n(t)}</span>)}
      </div>
      <div ref={ref} className="min-w-0 flex-1">
        <div className="relative cursor-crosshair touch-pan-y outline-offset-4" style={{ height: H }} tabIndex={0} role="img"
          aria-label={`Registrations per day for ${span} days. Highest: ${n(Math.max(...series.map((s) => s.value)))}. Use the arrow keys to read each day.`}
          onPointerMove={(e) => move(e.clientX, e.currentTarget)} onPointerDown={(e) => move(e.clientX, e.currentTarget)} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
          onKeyDown={(e) => { const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0; if (by) { e.preventDefault(); setHover((h) => Math.max(0, Math.min(series.length - 1, (h ?? series.length - 1) + by))); } }}>
          <svg width={width} height={H} className="absolute inset-0 overflow-visible" aria-hidden="true">
            {axis.map((t) => <line key={t} x1={0} x2={width} y1={y(t)} y2={y(t)} className={t ? 'stroke-stone-100' : 'stroke-stone-300'} />)}
            {marks.map((i) => <line key={i} x1={x(i)} x2={x(i)} y1={0} y2={H} className="stroke-stone-400" strokeDasharray="3 4" />)}
            <path d={`${line}L${width},${H}L0,${H}Z`} className="fill-niat-maroon/10" />
            <path d={line} fill="none" strokeWidth={2} strokeLinejoin="round" className="stroke-niat-maroon" />
            {hover !== null && <>
              <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="stroke-niat-text/40" />
              <circle cx={x(hover)} cy={y(series[hover].value)} r={5} strokeWidth={2} className="fill-niat-maroon stroke-white" />
            </>}
          </svg>
          {shown && hover !== null && (
            <div role="status" className="pointer-events-none absolute -top-2 z-10 -translate-y-full whitespace-nowrap rounded-lg bg-niat-text px-2.5 py-1.5 text-xs text-white shadow-lg"
              style={hover > series.length / 2 ? { right: width - x(hover) } : { left: x(hover) }}>
              <b className="font-semibold tabular-nums">{n(shown.value)} registered</b> · {formatDate(shown.day)}{eventDates.includes(shown.day) && ' · event day'}
            </div>
          )}
        </div>
        <div className="relative mt-2 h-4 text-xs text-niat-muted" aria-hidden="true">
          {series.map((s, i) => (series.length - 1 - i) % every === 0 && x(i) > 24 && (
            <span key={s.day} className="absolute whitespace-nowrap" style={i === series.length - 1 ? { right: 0 } : { left: x(i), transform: 'translateX(-50%)' }}>{shortDate(s.day)}</span>
          ))}
        </div>
      </div>
    </div>
  );
}

const ROOM = [
  { key: 'registered', label: 'Registered', tone: CAME },
  { key: 'again', label: 'Came again, not registered', tone: AGAIN },
  { key: 'walkIns', label: 'Walk-in, first time', tone: WALK_IN },
] as const;
export const roomKey: [string, string][] = ROOM.map((r) => [r.label, r.tone]);

/** Everyone who attended, per event date, by how they got there. */
export function RoomChart({ events }: { events: Insights['events'] }) {
  const [ref, width] = useWidth(700);
  const dates = [...events.filter((e) => e.attended).reduce((m, e) => {
    const d = m.get(e.date) ?? { date: e.date, registered: 0, again: 0, walkIns: 0, total: 0 };
    d.registered += e.bookedCame + e.otherCame; d.again += e.cameAgain; d.walkIns += e.walkIns; d.total += e.attended;
    return m.set(e.date, d);
  }, new Map<string, { date: string; registered: number; again: number; walkIns: number; total: number }>()).values()].sort((a, b) => a.date.localeCompare(b.date));
  if (!dates.length) return null;
  const shown = dates.slice(-Math.max(4, Math.floor(width / 44)));
  if (shown.length === 1) {
    const [d] = shown;
    return (
      <ul className="flex h-7 gap-0.5" aria-label={`Who attended on ${formatDate(d.date)}`}>
        {ROOM.filter((r) => d[r.key]).map((r, i) => (
          <li key={r.key} tabIndex={0} aria-label={`${r.label}: ${n(d[r.key])}`} className={`group relative min-w-1.5 first:rounded-l last:rounded-r ${r.tone}`} style={{ flexGrow: d[r.key], flexBasis: 0 }}>
            <Tip align={i ? 'right' : 'left'}><b className="font-semibold">{n(d[r.key])}</b> {r.label.toLowerCase()}</Tip>
          </li>
        ))}
      </ul>
    );
  }
  const axis = ticks(Math.max(...shown.map((d) => d.total)));
  const top = axis[axis.length - 1];
  return (
    <div className="flex gap-2">
      <div className="relative h-44 w-8 shrink-0 text-right text-xs tabular-nums text-niat-muted" aria-hidden="true">
        {axis.map((t) => <span key={t} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${(t / top) * 100}%` }}>{n(t)}</span>)}
      </div>
      <div ref={ref} className="min-w-0 flex-1">
        <div className="relative h-44">
          {axis.map((t) => <div key={t} className={`absolute inset-x-0 h-px ${t ? 'bg-stone-100' : 'bg-stone-300'}`} style={{ bottom: `${(t / top) * 100}%` }} aria-hidden="true" />)}
          <ol className="absolute inset-0 flex items-end justify-around gap-2" aria-label="Attended per event date">
            {shown.map((d, i) => (
              <li key={d.date} tabIndex={0} className="group relative flex h-full flex-1 items-end justify-center outline-none"
                aria-label={`${formatDate(d.date)}: ${n(d.total)} attended. ${ROOM.map((r) => `${r.label} ${n(d[r.key])}`).join(', ')}`}>
                <div className="relative flex w-full max-w-9 flex-col-reverse gap-0.5 group-hover:opacity-85 group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-niat-maroon" style={{ height: `${(d.total / top) * 100}%` }}>
                  {ROOM.filter((r) => d[r.key]).map((r) => <span key={r.key} className={`block min-h-0.5 last:rounded-t ${r.tone}`} style={{ flexGrow: d[r.key], flexBasis: 0 }} />)}
                  <span className="absolute inset-x-0 bottom-full mb-1 text-center text-xs font-semibold tabular-nums text-niat-text group-hover:invisible" aria-hidden="true">{n(d.total)}</span>
                  <Tip align={i === 0 ? 'left' : i === shown.length - 1 ? 'right' : 'center'}><b className="block font-semibold">{n(d.total)} attended · {shortDate(d.date)}</b>
                    {ROOM.map((r) => <span key={r.key} className="block"><b className="font-semibold tabular-nums">{n(d[r.key])}</b> {r.label.toLowerCase()}</span>)}</Tip>
                </div>
              </li>
            ))}
          </ol>
        </div>
        <ol className="mt-2 flex justify-around gap-2 text-xs text-niat-muted" aria-hidden="true">{shown.map((d) => <li key={d.date} className="flex-1 whitespace-nowrap text-center">{shortDate(d.date)}</li>)}</ol>
      </div>
    </div>
  );
}
