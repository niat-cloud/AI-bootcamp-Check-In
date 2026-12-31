import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { formatDate } from '../../../lib/api';
import { n, shortDate, type Count, type Insights } from './data';

/**
 * The page's charts. Each colour has one meaning: greys are before an event (booked, registered, expected),
 * maroon is after it (came, and lighter for missed), hollow is "nobody recorded it".
 */

export const CAME = 'bg-niat-maroon';
export const MISSED = 'bg-niat-maroon/60';
export const UPCOMING = 'bg-stone-300';
export const REGISTERED = 'bg-stone-500';
export const LIKELY = 'bg-stone-800';
export const UNKNOWN = 'bg-white ring-1 ring-inset ring-stone-300';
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
    { label: day ? 'Didn’t come that day' : 'Missed', value: count.missed, tone: MISSED },
    { label: 'Still to come', value: count.upcoming, tone: UPCOMING },
    { label: 'No check-in event', value: count.registered - count.attended - count.missed - count.upcoming, tone: UNKNOWN },
  ].filter((p) => p.value > 0);
  const share = count.registered / Math.max(1, max);
  const tiny = share < 0.05; // too short for gaps and rounded ends
  return (
    <span tabIndex={0} role="img" className={`group relative block w-full rounded outline-offset-4 ${height}`} aria-label={parts.map((p) => `${p.label} ${n(p.value)}`).join(', ')}>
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
  // Before the first paint: a chart drawn at the guessed width would push the page sideways for a moment.
  useLayoutEffect(() => {
    if (!ref.current) return;
    setWidth(ref.current.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Registrations over time: a line with a small triangle under each point that had an event. Hover, touch or arrow keys read it. */
export function Line({ points, max, height = 176, label, tip }: {
  points: { date: string; value: number; event: boolean }[];
  /** The top of the scale, when several charts share one. */
  max?: number; height?: number; label: string; tip: (point: { date: string; value: number; event: boolean }) => ReactNode;
}) {
  const [ref, width] = useWidth(600);
  const [hover, setHover] = useState<number | null>(null);
  const axis = ticks(max ?? Math.max(...points.map((p) => p.value)));
  const top = axis[axis.length - 1];
  const last = points.length - 1;
  const x = (i: number) => (last ? (i / last) * width : 0);
  const y = (v: number) => height - (v / top) * height;
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
  const every = Math.ceil(points.length / Math.max(2, Math.floor(width / 72)));
  const shown = hover === null ? null : points[hover];
  const move = (clientX: number, el: Element) => {
    const box = el.getBoundingClientRect();
    setHover(Math.max(0, Math.min(last, Math.round(((clientX - box.left) / box.width) * last))));
  };
  return (
    <div className="flex gap-2">
      <div className="relative w-8 shrink-0 text-right text-xs tabular-nums text-niat-muted" style={{ height }} aria-hidden="true">
        {axis.map((t) => <span key={t} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${(t / top) * 100}%` }}>{n(t)}</span>)}
      </div>
      <div ref={ref} className="min-w-0 flex-1">
        <div className="relative cursor-crosshair touch-pan-y outline-offset-4" style={{ height }} tabIndex={0} role="img" aria-label={`${label} Use the arrow keys to read each point.`}
          onPointerMove={(e) => move(e.clientX, e.currentTarget)} onPointerDown={(e) => move(e.clientX, e.currentTarget)} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
          onKeyDown={(e) => { const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0; if (by) { e.preventDefault(); setHover((h) => Math.max(0, Math.min(last, (h ?? last) + by))); } }}>
          <svg width={width} height={height} className="absolute inset-0 overflow-visible" aria-hidden="true">
            {axis.map((t) => <line key={t} x1={0} x2={width} y1={y(t)} y2={y(t)} className={t ? 'stroke-stone-100' : 'stroke-stone-300'} />)}
            <path d={`${path}L${width},${height}L0,${height}Z`} className="fill-stone-500/10" />
            <path d={path} fill="none" strokeWidth={2} strokeLinejoin="round" className="stroke-stone-500" />
            {points.map((p, i) => p.event && <path key={p.date} d={`M${x(i) - 4},${height + 9}l4,-6l4,6z`} className="fill-niat-maroon" />)}
            {hover === null ? <circle cx={x(last)} cy={y(points[last].value)} r={3.5} className="fill-stone-500" /> : <>
              <line x1={x(hover)} x2={x(hover)} y1={0} y2={height} className="stroke-niat-text/40" />
              <circle cx={x(hover)} cy={y(points[hover].value)} r={5} strokeWidth={2} className="fill-stone-600 stroke-white" />
            </>}
          </svg>
          {shown && hover !== null && (
            <div role="status" className="pointer-events-none absolute -top-2 z-10 -translate-y-full whitespace-nowrap rounded-lg bg-niat-text px-2.5 py-1.5 text-xs text-white shadow-lg"
              style={hover > points.length / 2 ? { right: width - x(hover) } : { left: x(hover) }}>{tip(shown)}</div>
          )}
        </div>
        <div className="relative mt-3 h-4 text-xs text-niat-muted" aria-hidden="true">
          {points.map((p, i) => (last - i) % every === 0 && x(i) > 24 && (
            <span key={p.date} className="absolute whitespace-nowrap" style={i === last ? { right: 0 } : { left: x(i), transform: 'translateX(-50%)' }}>{shortDate(p.date)}</span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Registrations per day up to today. */
export function Daily({ days, today, eventDates, span }: { days: Insights['days']; today: string; eventDates: string[]; span: number }) {
  const counts = new Map(days.map((d) => [d.day, d.registered]));
  const points = Array.from({ length: span }, (_, i) => { const date = addDays(today, i - span + 1); return { date, value: counts.get(date) ?? 0, event: eventDates.includes(date) }; });
  return <Line points={points} label={`Registrations per day for ${span} days. Highest: ${n(Math.max(...points.map((p) => p.value)))}.`}
    tip={(p) => <><b className="font-semibold tabular-nums">{n(p.value)} registered</b> · {formatDate(p.date)}{p.event && ' · event day'}</>} />;
}

/** Twelve weeks as a line without a scale: only its shape says something. */
export function Spark({ values }: { values: number[] }) {
  const top = Math.max(1, ...values);
  const [w, h] = [96, 22];
  const at = (v: number, i: number) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - (v / top) * h).toFixed(1)}`;
  return (
    <svg width={w + 6} height={h + 6} viewBox={`-3 -3 ${w + 6} ${h + 6}`} role="img" aria-label={`Registrations per week, oldest first: ${values.join(', ')}`}>
      <polyline points={values.map(at).join(' ')} fill="none" strokeWidth={1.75} strokeLinejoin="round" className="stroke-stone-500" />
      <circle cx={w} cy={h - (values[values.length - 1] / top) * h} r={2.5} className="fill-stone-600" />
    </svg>
  );
}

const ROOM = [
  { key: 'registered', label: 'Registered', tone: CAME },
  { key: 'again', label: 'Came again, not registered', tone: AGAIN },
  { key: 'walkIns', label: 'Walk-in, first time', tone: WALK_IN },
] as const;
export const roomKey: [string, string][] = ROOM.map((r) => [r.label, r.tone]);

/** Everyone who attended, per event date, by how they got there, against the seats there were. */
export function RoomChart({ events, seats }: { events: Insights['events']; /** Off while a filter shows only some of the people. */ seats: boolean }) {
  const [ref, width] = useWidth(700);
  const dates = [...events.filter((e) => e.attended).reduce((m, e) => {
    const d = m.get(e.date) ?? { date: e.date, registered: 0, again: 0, walkIns: 0, total: 0, seats: 0 };
    d.registered += e.bookedCame + e.otherCame; d.again += e.cameAgain; d.walkIns += e.walkIns; d.total += e.attended; d.seats += seats ? e.seats : 0;
    return m.set(e.date, d);
  }, new Map<string, { date: string; registered: number; again: number; walkIns: number; total: number; seats: number }>()).values()].sort((a, b) => a.date.localeCompare(b.date));
  if (!dates.length) return null;
  const shown = dates.slice(-Math.max(4, Math.floor(width / 44)));
  const axis = ticks(Math.max(...shown.map((d) => Math.max(d.total, d.seats))));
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
                aria-label={`${formatDate(d.date)}: ${n(d.total)} attended${d.seats ? ` for ${n(d.seats)} seats` : ''}. ${ROOM.map((r) => `${r.label} ${n(d[r.key])}`).join(', ')}`}>
                {d.seats > 0 && <span className="absolute z-10 h-0.5 w-11 max-w-full bg-niat-text" style={{ bottom: `${(d.seats / top) * 100}%` }} />}
                <div className="relative flex w-full max-w-9 flex-col-reverse gap-0.5 group-hover:opacity-85 group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-niat-maroon" style={{ height: `${(d.total / top) * 100}%` }}>
                  {ROOM.filter((r) => d[r.key]).map((r) => <span key={r.key} className={`block min-h-0.5 last:rounded-t ${r.tone}`} style={{ flexGrow: d[r.key], flexBasis: 0 }} />)}
                  <span className="absolute inset-x-0 bottom-1 text-center text-xs font-semibold tabular-nums text-white" aria-hidden="true">{d.total / top > 0.14 ? n(d.total) : ''}</span>
                  <Tip align={i === 0 ? 'left' : i === shown.length - 1 ? 'right' : 'center'}><b className="block font-semibold">{n(d.total)} attended{d.seats ? ` for ${n(d.seats)} seats` : ''} · {shortDate(d.date)}</b>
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
