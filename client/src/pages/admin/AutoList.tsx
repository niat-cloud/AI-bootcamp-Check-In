import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ConfirmButton from '../../components/ConfirmButton';
import { api, formatDate, type ApiError, type EventInfo } from '../../lib/api';

interface Status {
  available: boolean;
  enabled: boolean;
  city: string | null;
  listed: number;
  thisSlot: number;
  earlierSlot: number;
  laterSlot: number;
}

/** On the Import page: the event's automatic list from its city's registrations, and its switch. */
export default function AutoList({ event, onChanged }: { event: EventInfo; onChanged: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStatus(null);
    api<Status>(`/events/${event.id}/registrations`).then(setStatus).catch(() => {});
  }, [event.id]);

  if (!status?.available) return null;

  const turn = async (enabled: boolean) => {
    setBusy(true);
    try {
      setStatus(await api<Status>(`/events/${event.id}/registrations`, { body: { enabled } }));
      setError(null);
      onChanged();
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  const n = (v: number) => v.toLocaleString('en-IN');

  return (
    <section className={`mb-6 rounded-2xl border p-5 ${status.enabled ? 'border-emerald-200 bg-emerald-50/60' : 'border-niat-line bg-white shadow-[var(--shadow-card)]'}`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-2xl">
          <h2 className="text-lg font-semibold">{status.enabled ? `Connected to ${status.city} registrations` : `Use ${status.city} registrations`}</h2>
          <p className="mt-1 text-sm text-niat-muted">
            {status.enabled
              ? 'You don’t need to import anything. New registrations join this event within a minute or two, including people who register just before it starts.'
              : `Adds everyone registered in ${status.city} who hasn’t attended yet, and keeps adding new ones. Nobody you imported is changed.`}
          </p>
        </div>
        {status.enabled ? (
          <ConfirmButton className="cursor-pointer text-sm font-semibold text-niat-muted hover:text-niat-maroon hover:underline"
            confirmText="Stop the automatic list? People it added who haven’t arrived leave this event. Your imports stay." onConfirm={() => turn(false)}>
            Turn off
          </ConfirmButton>
        ) : (
          <button type="button" className="btn-primary" disabled={busy} onClick={() => turn(true)}>{busy ? 'Adding people…' : 'Turn on'}</button>
        )}
      </div>
      {status.enabled && (
        <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3">
          {([
            [`Booked ${formatDate(event.date)}`, status.thisSlot, 'this'],
            ['Earlier slot, not checked in yet', status.earlierSlot, 'earlier'],
            ...(status.laterSlot ? [['Booked a later slot', status.laterSlot, 'later'] as const] : []),
          ] as const).map(([label, value, slot]) => (
            <div key={slot}>
              <dt className="text-[13px] text-niat-muted">{label}</dt>
              <dd><Link to={`/admin/events/${event.id}/participants?slot=${slot}`} className="text-2xl font-bold tabular-nums text-niat-text hover:text-niat-maroon hover:underline">{n(value)}</Link></dd>
            </div>
          ))}
        </dl>
      )}
      {error && <p role="alert" className="mt-3 text-sm font-semibold text-niat-maroon">{error}</p>}
    </section>
  );
}
