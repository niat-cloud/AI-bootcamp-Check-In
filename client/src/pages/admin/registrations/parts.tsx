import type { CSSProperties, ReactNode } from 'react';
import { SplitBar } from './charts';
import { about, n, showUp, type Count, type DateAhead } from './data';

/** Small pieces shared by the Registrations views. */

/** A link that filters the page in place. */
export const pickClass = 'cursor-pointer truncate text-left font-semibold text-niat-text underline decoration-niat-line underline-offset-4 hover:text-niat-maroon hover:decoration-niat-maroon';
export const moreClass = 'cursor-pointer self-start py-2 text-[13px] font-semibold text-niat-maroon hover:underline';

/** Groups of people, largest first: a name, how many registered, the show-up rate, and a bar of what became of them. */
export function RankList({ rows, day, className = 'space-y-3.5' }: { rows: { key: string; name: ReactNode; title?: string; note?: ReactNode; count: Count }[]; day: boolean; className?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.count.registered));
  return (
    <ol className={className}>
      {rows.map((r) => (
        <li key={r.key} className="min-w-0">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="flex min-w-0 items-baseline gap-2 font-semibold text-niat-text" title={r.title}><span className="flex min-w-0">{r.name}</span>{r.note}</span>
            <span className="shrink-0 tabular-nums text-niat-muted">{n(r.count.registered)}<span className="hidden sm:inline"> registered</span><b className="ml-3 inline-block min-w-11 text-right font-bold text-niat-text">{showUp(r.count)}</b></span>
          </div>
          <div className="mt-1.5"><SplitBar count={r.count} max={max} day={day} /></div>
        </li>
      ))}
    </ol>
  );
}

export type Tone = 'act' | 'soon' | 'good' | 'quiet';
const TONES: Record<Tone, string> = {
  act: 'bg-niat-pink text-niat-maroon-dark ring-niat-maroon/20', soon: 'bg-amber-50 text-amber-900 ring-amber-200',
  good: 'bg-emerald-50 text-emerald-800 ring-emerald-200', quiet: 'bg-stone-100 text-stone-700 ring-stone-200',
};
const SIGNS: Record<Tone, string> = { act: '▲', soon: '▲', good: '✓', quiet: '•' };
/** A status in words. The sign repeats the colour for anyone who can't tell them apart. */
export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${TONES[tone]}`}>
    <span className="text-[9px]" aria-hidden="true">{SIGNS[tone]}</span>{children}</span>;
}

/** How a coming date stands, in two or three words. */
export function dateStatus(d: DateAhead | undefined): { tone: Tone; text: string } {
  if (!d) return { tone: 'quiet', text: 'Nothing planned' };
  if (d.eventId === null) return { tone: 'act', text: 'No event created' };
  if (d.daysLeft === 0) return { tone: 'good', text: 'Today' };
  if (!d.seats) return { tone: 'soon', text: 'No rooms yet' };
  if (!d.forecast) return { tone: 'quiet', text: d.noForecast === 'too_early' ? 'Too early to say' : 'Too few past events' };
  const open = d.seats - d.forecast.likely;
  if (open < 0) return { tone: 'soon', text: `About ${n(about(-open))} seats short` };
  return open <= 0.1 * d.seats ? { tone: 'good', text: 'On track to fill' } : { tone: open > 0.25 * d.seats ? 'act' : 'soon', text: `About ${n(about(open))} seats free` };
}

/** Loading, failing, and showing the last numbers while new ones arrive, the same for every view. */
export function Sections({ ready, loading, error, children }: { ready: boolean; loading: boolean; error: string | null; children: () => ReactNode[] }) {
  if (!ready) {
    return error ? <p role="alert" className="rounded-xl bg-niat-pink px-4 py-3 text-sm text-niat-maroon-dark">{error}</p>
      : <div className="h-64 animate-pulse rounded-2xl bg-white shadow-[var(--shadow-card)]" aria-busy="true" />;
  }
  return (
    <div className={`space-y-6 transition-opacity ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
      {error && <p role="alert" className="text-sm text-niat-maroon">Couldn’t refresh: {error}</p>}
      {children().filter(Boolean).map((section, i) => <div key={i} className="stagger animate-fade-up" style={{ '--i': i } as CSSProperties}>{section}</div>)}
    </div>
  );
}
