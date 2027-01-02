import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ConfirmButton from '../../components/ConfirmButton';
import { api, type EventInfo } from '../../lib/api';
import { useAdmin } from './AdminLayout';

interface RoomSlides {
  id: number;
  name: string;
  whatsappUrl: string | null;
  feedbackUrl: string | null;
  deckUrl: string | null;
  updatedAt: string | null;
  problem: string | null;
  state: 'ended' | 'needs_location' | 'not_generated' | 'not_connected' | 'making' | 'updating' | 'ready' | 'problem';
}
interface EventSlides { connected: boolean; live: boolean; rooms: RoomSlides[] }

const STATE: Record<RoomSlides['state'], { text: string; tone: string }> = {
  ready: { text: 'Slides are up to date', tone: 'bg-emerald-50 text-emerald-800' },
  making: { text: 'Making the slides…', tone: 'bg-niat-cream text-[#7A4B00]' },
  updating: { text: 'Updating the slides…', tone: 'bg-niat-cream text-[#7A4B00]' },
  problem: { text: 'Needs attention', tone: 'bg-niat-pink text-niat-maroon' },
  not_generated: { text: 'No slides yet', tone: 'bg-stone-100 text-stone-700' },
  needs_location: { text: 'Choose the event’s location first', tone: 'bg-stone-100 text-stone-700' },
  not_connected: { text: 'Waiting for Google Slides', tone: 'bg-stone-100 text-stone-700' },
  ended: { text: 'Event is over', tone: 'bg-stone-100 text-stone-700' },
};

function useEventSlides(eventId: number, everyMs: number) {
  const [data, setData] = useState<EventSlides | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<EventSlides>(`/events/${eventId}/slides`)
    .then((d) => { setData(d); setError(null); }).catch((err) => setError((err as Error).message)), [eventId]);
  useEffect(() => {
    load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, everyMs);
    return () => clearInterval(timer);
  }, [load, everyMs]);
  return { data, error, load };
}

/** "Generate slides" for each room, for every kind of event. `changes` goes up when rooms are added or changed. */
export function SlidesCard({ event, changes }: { event: EventInfo; changes: number }) {
  const { user } = useAdmin();
  const { data, error, load } = useEventSlides(event.id, 15_000);
  useEffect(() => { if (changes) load(); }, [load, changes]);

  if (error && !data) return <p className="card mb-6 text-sm text-niat-maroon" role="alert">{error}</p>;
  const word = event.checkinEnabled ? 'room' : event.submissionMode === 'team_name' ? 'hall' : 'classroom';
  const sameAs = (r: RoomSlides, key: 'whatsappUrl' | 'feedbackUrl') => data?.rooms.find((o) => o.id !== r.id && r[key] !== null && o[key] === r[key])?.name;

  return (
    <div className="card mb-6">
      <h2 className="text-lg font-semibold">Slides</h2>
      <p className="mt-1 max-w-3xl text-sm text-niat-muted">
        Give each {word}’s two links and press <b>Generate slides</b>. The QR codes, the {word}’s name and the submission link are added for you.
        The winners’ slides say “To be announced” until you save the winners on the Projects page, and then the same slides are updated.
      </p>
      {event.whatsappUrl && (
        <div className="mt-4 flex items-center gap-4 rounded-xl bg-niat-warm-white p-3 ring-1 ring-niat-line">
          <QrThumb link={event.whatsappUrl} name="community" event={event} />
          <p className="text-sm"><b>WhatsApp community</b><br /><span className="text-niat-muted">For the whole event. Click the QR code to download it.</span></p>
        </div>
      )}
      {data && !data.connected ? (
        <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Google Slides isn’t connected yet, so slides can’t be made. {user.role === 'super_admin'
            ? <Link className="font-semibold underline" to="/admin/slides">Connect it once</Link> : 'Ask a super admin to connect it.'}
        </p>
      ) : data && !data.live && data.rooms.some((r) => r.state !== 'ended') && (
        <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          Google Slides has been silent for over 30 minutes, so slides aren’t being made or updated. Open the master deck and choose <b>Classroom slides → Status</b>.
        </p>
      )}
      {data && (data.rooms.length ? (
        <ul className="mt-4 divide-y divide-niat-line border-t border-niat-line">
          {data.rooms.map((r) => (
            <RoomRow key={r.id} event={event} room={r} sameGroup={sameAs(r, 'whatsappUrl')} sameForm={sameAs(r, 'feedbackUrl')} onChanged={load} />
          ))}
        </ul>
      ) : <p className="mt-4 text-sm text-niat-muted">Add a {word} first.</p>)}
    </div>
  );
}

function RoomRow({ event, room, sameGroup, sameForm, onChanged }: {
  event: EventInfo; room: RoomSlides; sameGroup?: string; sameForm?: string; onChanged: () => Promise<void>;
}) {
  const [group, setGroup] = useState(room.whatsappUrl ?? '');
  const [form, setForm] = useState(room.feedbackUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = group.trim() !== (room.whatsappUrl ?? '') || form.trim() !== (room.feedbackUrl ?? '');

  // Follow what another admin saved, but never overwrite what is being typed here.
  const saved = useRef(room);
  useEffect(() => {
    if (group === (saved.current.whatsappUrl ?? '')) setGroup(room.whatsappUrl ?? '');
    if (form === (saved.current.feedbackUrl ?? '')) setForm(room.feedbackUrl ?? '');
    saved.current = room;
  }, [room]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (path: string, body?: object) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/events/${event.id}/rooms/${room.id}/${path}`, { method: 'POST', body });
      // What was pasted may have been tidied by the server: show the saved links instead.
      if (body) saved.current = { ...saved.current, whatsappUrl: group, feedbackUrl: form };
      await onChanged();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const generate = (e: React.FormEvent) => { e.preventDefault(); run('slides', { whatsappUrl: group, feedbackUrl: form }); };
  const state = STATE[room.state];
  const locked = room.state === 'ended' || room.state === 'needs_location';
  const first = room.state === 'not_generated';

  return (
    <li className="grid gap-x-5 gap-y-3 py-4 lg:grid-cols-[minmax(0,1fr)_230px]">
      <form onSubmit={generate} className="min-w-0">
        <div className="font-semibold">{room.name}</div>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <label className="min-w-0"><span className="label">WhatsApp group link</span>
            <input className="input" value={group} onChange={(e) => setGroup(e.target.value)} maxLength={500} autoComplete="off" spellCheck={false}
              placeholder="https://chat.whatsapp.com/…" disabled={locked} />
          </label>
          <label className="min-w-0"><span className="label">Feedback form link</span>
            <input className="input" value={form} onChange={(e) => setForm(e.target.value)} maxLength={1000} autoComplete="off" spellCheck={false}
              placeholder="https://forms.gle/…" disabled={locked} />
          </label>
        </div>
        {!dirty && sameGroup && <p className="mt-2 text-sm text-amber-800">⚠ {sameGroup} has the same WhatsApp group link. Check that it isn’t a mix-up.</p>}
        {!dirty && sameForm && <p className="mt-2 text-sm text-amber-800">⚠ {sameForm} has the same feedback form link. Check that it isn’t a mix-up.</p>}
        {error && <p className="mt-2 text-sm font-medium text-niat-maroon" role="alert">{error}</p>}
        {!locked && (first || dirty || room.state === 'problem') && (
          <button type="submit" className="btn-primary mt-3 py-2 text-sm" disabled={busy || !group.trim() || !form.trim()}>
            {busy ? 'Saving…' : first ? 'Generate slides' : dirty ? 'Update slides' : 'Try again'}
          </button>
        )}
      </form>
      <div className="text-sm lg:text-right">
        <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${state.tone}`}>{state.text}</span>
        {(room.state === 'making' || room.state === 'updating') && <p className="mt-1.5 text-niat-muted">Usually takes a minute or two.</p>}
        {room.problem && <p className="mt-1.5 text-niat-maroon">{room.problem}</p>}
        {room.deckUrl && (
          <div className="mt-2 flex flex-wrap items-center gap-3 lg:justify-end">
            <a className="font-semibold text-niat-maroon hover:underline" href={room.deckUrl} target="_blank" rel="noopener noreferrer">Open slides ↗</a>
            {room.state !== 'ended' && (
              <ConfirmButton className="font-semibold text-niat-muted hover:underline" disabled={busy}
                confirmText="Make these slides again from the master deck? Changes made by hand in the current ones aren’t carried over. The old file stays in Drive."
                onConfirm={() => run('slides/new-copy')}>
                Make a new copy
              </ConfirmButton>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/** On the winners' card: whether the room's slides have caught up with the saved winners. */
export function WinnersOnSlides({ eventId, roomId, saved }: { eventId: number; roomId: number; saved: string }) {
  const { data, load } = useEventSlides(eventId, 8_000);
  useEffect(() => { load(); }, [load, saved]);
  const room = data?.rooms.find((r) => r.id === roomId);
  if (!data || !room?.deckUrl || room.state === 'ended') return null;
  if (room.state === 'ready') {
    return (
      <p className="mt-3 text-sm text-emerald-800" role="status">
        ✓ {saved ? 'This room’s slides show the saved winners.' : 'This room’s slides say “To be announced” until you save.'}{' '}
        <a className="font-semibold underline" href={room.deckUrl} target="_blank" rel="noopener noreferrer">Open slides ↗</a>
        {saved && ' If they were already open on the projector, reload them first.'}
      </p>
    );
  }
  return room.state === 'problem' || !data.live
    ? <p className="mt-3 text-sm text-niat-maroon" role="alert">The slides aren’t being updated{room.problem ? `: ${room.problem}` : '.'} “Announce winners” still works.</p>
    : <p className="mt-3 text-sm text-[#7A4B00]" role="status">Putting this on the room’s slides… usually a minute or two. “Announce winners” already works.</p>;
}

/** The WhatsApp QR code, made in the browser. Click to download it, for a poster or a message. */
function QrThumb({ link, name, event }: { link: string; name: string; event: EventInfo }) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setQr(null);
    import('qrcode').then((QR) => QR.toDataURL(link, { width: 720, margin: 4, errorCorrectionLevel: 'M' }))
      .then((png) => { if (!cancelled) setQr(png); }).catch(() => {});
    return () => { cancelled = true; };
  }, [link]);
  if (!qr) return <div className="h-18 w-18 shrink-0 rounded-lg border border-dashed border-niat-line" />;
  return (
    <a href={qr} download={`whatsapp-${name}-${event.slug}.png`} title="Download this QR code"
      className="block h-18 w-18 shrink-0 overflow-hidden rounded-lg border border-niat-line bg-white">
      <img src={qr} alt={`WhatsApp ${name} QR code. Download`} className="h-full w-full" />
    </a>
  );
}
