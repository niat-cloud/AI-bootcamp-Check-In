import { useEffect, useRef, useState } from 'react';
import ConfirmButton from '../../components/ConfirmButton';
import { api, publicUrl, type EventInfo, type Room } from '../../lib/api';

/** Halls hold no fixed number of students; the server still wants a capacity, so give one no hall reaches. */
const HALL_CAPACITY = 1000;

const hallLink = (event: EventInfo, roomId: number) => publicUrl(`${event.publicPath}/project?room=${roomId}`);

/** The hall's QR code with its name underneath, as a PNG to print or put on the hall's screen. */
async function hallQrPng(url: string, hall: string, event: string): Promise<string> {
  const QR = await import('qrcode');
  const canvas = document.createElement('canvas');
  canvas.width = 1000;
  canvas.height = 1240;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const qr = document.createElement('canvas');
  await QR.toCanvas(qr, url, { width: 840, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#191919', light: '#FFFFFF' } });
  ctx.drawImage(qr, 80, 60);
  ctx.fillStyle = '#191919';
  ctx.textAlign = 'center';
  ctx.font = '800 84px system-ui, sans-serif';
  ctx.fillText(hall, 500, 1010, 900);
  ctx.fillStyle = '#6B6B6B';
  ctx.font = '600 36px system-ui, sans-serif';
  ctx.fillText('Scan to submit your team’s project', 500, 1080, 900);
  ctx.fillText(event, 500, 1140, 900);
  return canvas.toDataURL('image/png');
}

/**
 * College events by team name: the admin adds the halls (Hall 5, Hall 6 …). Each hall gets its own QR code;
 * a team scans it, enters its team name and submits. There's no student list and no phone numbers.
 */
export function Halls({ event, onChanged }: { event: EventInfo; onChanged: () => void }) {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const editable = event.status !== 'completed';

  const eventIdRef = useRef(event.id);
  eventIdRef.current = event.id;
  const load = () => {
    const forEvent = event.id;
    return api<Room[]>(`/events/${forEvent}/rooms`).then((r) => { if (eventIdRef.current === forEvent) setRooms(r); });
  };
  useEffect(() => { load(); }, [event.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (action: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage({ ok: true, text: ok });
      return true;
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
      return false;
    } finally {
      setBusy(false);
      await load();
      onChanged();
    }
  };

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const hall = name.trim();
    if (!hall) return;
    if (rooms.some((r) => r.name.trim().toLowerCase() === hall.toLowerCase())) {
      setMessage({ ok: false, text: `There’s already a hall called ${hall}.` });
      return;
    }
    if (await run(() => api(`/events/${event.id}/rooms`, { body: { name: hall, capacity: HALL_CAPACITY } }), `${hall} added.`)) setName('');
  };

  const rename = async (room: Room, to: string) => {
    const hall = to.trim();
    setRenaming(null);
    if (!hall || hall === room.name) return;
    await run(() => api(`/events/${event.id}/rooms/${room.id}`, {
      method: 'PATCH', body: { name: hall, capacity: room.capacity, priority: room.priority, isActive: room.isActive !== false },
    }), `Renamed to ${hall}.`);
  };

  const download = async (room: Room) => {
    try {
      const png = await hallQrPng(hallLink(event, room.id), room.name, event.name);
      const a = document.createElement('a');
      a.href = png;
      a.download = `qr-${event.slug}-${room.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
      a.click();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message || 'Could not make the QR code.' });
    }
  };

  return (
    <div className="card mb-6">
      <h2 className="text-lg font-semibold">Halls</h2>
      <p className="mt-1 text-sm text-niat-muted">
        Add the halls teams will sit in. Each hall gets its own QR code: put it on the hall’s screen or print it.
        A team scans it, enters its team name (every team needs a different one) and submits its project. No student list or phone numbers needed.
      </p>

      {editable && (
        <form onSubmit={add} className="mt-4 flex flex-wrap gap-2">
          <input className="input max-w-xs" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Hall 5" maxLength={60} aria-label="Hall name" />
          <button type="submit" className="btn-secondary" disabled={busy || !name.trim()}>+ Add hall</button>
        </form>
      )}

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-sm">
          <thead className="border-b border-niat-line text-niat-muted">
            <tr><th className="py-2">Hall</th><th>Teams submitted</th><th><span className="sr-only">Actions</span></th></tr>
          </thead>
          <tbody>
            {rooms.map((r) => (
              <tr key={r.id} className="border-b border-niat-line/60">
                <td className="py-2.5 font-medium">
                  {renaming?.id === r.id
                    ? (
                      <form onSubmit={(e) => { e.preventDefault(); rename(r, renaming.name); }} className="flex gap-2">
                        <input className="input py-1.5" value={renaming.name} autoFocus maxLength={60} aria-label="New hall name"
                          onChange={(e) => setRenaming({ id: r.id, name: e.target.value })}
                          onKeyDown={(e) => { if (e.key === 'Escape') setRenaming(null); }} />
                        <button type="submit" className="font-semibold text-niat-maroon hover:underline">Save</button>
                        <button type="button" className="text-niat-muted hover:underline" onClick={() => setRenaming(null)}>Cancel</button>
                      </form>
                    )
                    : r.name}
                  {r.isActive === false && <span className="ml-2 rounded bg-stone-200 px-1.5 py-0.5 text-[10px] font-bold uppercase text-niat-muted">Disabled</span>}
                </td>
                <td className="tabular-nums">{r.teamCount}</td>
                <td className="space-x-3 whitespace-nowrap text-right">
                  {event.publicPath && <>
                    <button type="button" className="font-semibold text-niat-maroon hover:underline" onClick={() => download(r)}>Download QR</button>
                    <a className="font-semibold text-niat-maroon hover:underline" href={hallLink(event, r.id)} target="_blank" rel="noopener noreferrer">Open ↗</a>
                  </>}
                  {editable && <button type="button" className="font-semibold text-niat-maroon hover:underline" onClick={() => setRenaming({ id: r.id, name: r.name })}>Rename</button>}
                  {editable && !r.teamCount && (
                    <ConfirmButton className="font-semibold text-rose-700 hover:underline" confirmText={`Remove ${r.name}?`}
                      onConfirm={async () => { await run(() => api(`/events/${event.id}/rooms/${r.id}`, { method: 'DELETE' }), `${r.name} removed.`); }}>
                      Remove
                    </ConfirmButton>
                  )}
                </td>
              </tr>
            ))}
            {rooms.length === 0 && <tr><td colSpan={3} className="py-4 text-center text-niat-muted">No halls yet. Add at least one.</td></tr>}
          </tbody>
        </table>
      </div>
      {event.status === 'draft' && rooms.length > 0 && (
        <p className="mt-3 text-sm text-niat-muted">The QR codes work once you activate the event and open submissions on the Projects page.</p>
      )}
      {message && (
        <p className={`mt-3 text-sm ${message.ok ? 'text-emerald-700' : 'text-niat-maroon'}`} role={message.ok ? 'status' : 'alert'}>{message.text}</p>
      )}
    </div>
  );
}
