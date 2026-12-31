import { useEventHref } from '../AdminLayout';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { duration, minutesSince, pct, type DashboardData } from './data';
import { Legend } from './ui';

export function KpiRow({ data, now, showCallList }: { data: DashboardData; now: number; showCallList: () => void }) {
  const href = useEventHref();
  const s = data.stats;
  const oldestWait = data.waiting[0]?.arrivedAt;
  const segments = [
    { value: s.seated, swatch: 'bg-niat-maroon', label: 'Seated' },
    { value: s.waiting, swatch: 'bg-amber-400', label: 'Waiting for a seat' },
    { value: s.notArrived, swatch: 'bg-stone-200', label: 'Not arrived' },
  ];

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
      <div className="card col-span-2 flex flex-col !p-4">
        <div className="flex items-start justify-between gap-3">
          <span className="text-sm font-semibold text-niat-muted">Arrived</span>
          <span className="text-sm text-niat-muted">
            <strong className="font-semibold text-niat-text">+{s.arrivedLast15Min}</strong> in the last 15 min
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-4xl font-bold tracking-tight text-niat-text tabular-nums">{s.arrived.toLocaleString('en-IN')}</span>
          <span className="text-sm text-niat-muted">
            of {s.total.toLocaleString('en-IN')} registered · <strong className="font-semibold text-niat-text">{pct(s.arrived, s.total)}%</strong>
            {s.expected > 0 && <> · {pct(s.arrived, s.expected)}% of {s.expected.toLocaleString('en-IN')} expected</>}
          </span>
        </div>
        {s.otherSlots > 0 && (
          <p className="mt-1 text-[13px] text-niat-muted">
            Booked this date: <strong className="font-semibold text-niat-text">{s.slotArrived.toLocaleString('en-IN')} of {s.slotRegistered.toLocaleString('en-IN')}</strong> came ({pct(s.slotArrived, s.slotRegistered)}%).
            {' '}From other dates: <strong className="font-semibold text-niat-text">{s.otherSlotsArrived.toLocaleString('en-IN')}</strong> came.
          </p>
        )}
        <div className="mt-auto pt-3">
          {/* Everyone registered, split by where they are now. */}
          <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded" role="img"
            aria-label={segments.map((g) => `${g.label}: ${g.value}`).join(', ')}>
            {s.total === 0 ? <div className="h-full w-full bg-stone-100" /> : segments.filter((g) => g.value > 0).map((g) => (
              <div key={g.label} className={`h-full transition-[width] duration-500 ${g.swatch}`} style={{ width: `${(g.value / s.total) * 100}%` }} />
            ))}
          </div>
          <div className="mt-2">
            <Legend items={segments.map((g) => ({
              swatch: g.swatch,
              label: <>{g.label} <strong className="font-semibold text-niat-text tabular-nums">{g.value.toLocaleString('en-IN')}</strong></>,
            }))} />
          </div>
        </div>
      </div>

      <Tile label="Not arrived" value={s.notArrived} hint={s.otherSlots > 0 ? 'Booked this date, not here yet' : 'Registered, not here yet'}
        action={s.notArrived > 0 && <button type="button" onClick={showCallList} className="cursor-pointer text-sm font-semibold text-niat-maroon hover:underline">Call list <span aria-hidden="true">→</span></button>} />
      <Tile label="Waiting for a seat" value={s.waiting} tone={s.waiting > 0 ? 'warn' : undefined}
        hint={s.waiting > 0 && oldestWait ? `Longest wait ${duration(minutesSince(oldestWait, now))}` : 'Everyone who arrived has a seat'}
        action={s.waiting > 0 && <Link to={href('teams')} className="text-sm font-semibold text-niat-maroon hover:underline">Add seats <span aria-hidden="true">→</span></Link>} />
      <Tile label="Seats left" value={s.seatsLeft} hint={`of ${s.capacity.toLocaleString('en-IN')} seats in open rooms`}
        action={s.capacity > 0 && (
          <div className="h-1.5 w-full rounded-full bg-niat-maroon/15" aria-hidden="true">
            <div className="h-full rounded-full bg-niat-maroon transition-[width] duration-500" style={{ width: `${((s.capacity - s.seatsLeft) / s.capacity) * 100}%` }} />
          </div>
        )} />
      <Tile label="Walk-ins" value={s.walkIns} hint="First time here, not on the list"
        action={s.returning > 0 && <Link to={`${href('participants')}?filter=returning`} className="text-sm font-semibold text-niat-maroon hover:underline">{s.returning.toLocaleString('en-IN')} came again <span aria-hidden="true">→</span></Link>} />
    </div>
  );
}

function Tile({ label, value, hint, action, tone }: {
  label: string;
  value: number;
  hint: string;
  action?: ReactNode;
  tone?: 'warn';
}) {
  return (
    <div className={`card flex flex-col !p-4 ${tone === 'warn' ? 'border-amber-300 bg-amber-50/50' : ''}`}>
      <span className="text-[13px] font-semibold text-niat-muted">{label}</span>
      <span className={`mt-0.5 text-[28px] font-bold leading-tight tracking-tight tabular-nums ${tone === 'warn' ? 'text-amber-800' : 'text-niat-text'}`}>
        {value.toLocaleString('en-IN')}
      </span>
      <span className="mt-0.5 text-[13px] leading-snug text-niat-muted">{hint}</span>
      {action && <div className="mt-auto pt-2.5">{action}</div>}
    </div>
  );
}
