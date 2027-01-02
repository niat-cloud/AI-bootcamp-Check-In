import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import ConfirmButton from '../../components/ConfirmButton';
import { api } from '../../lib/api';
import { PageHeader, useAdmin } from './AdminLayout';

interface Settings {
  hasKey: boolean; live: boolean; masterName: string | null; masterUrl: string | null;
  lastSeenAt: string | null; decks: number;
}
const GUIDE = 'https://github.com/niat-cloud/AI-bootcamp-Check-In/blob/main/integrations/google-slides/README.md';
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

/** Super admin: connects the master Google Slides deck that every room's slides are copied from. */
export default function ClassroomSlides() {
  const { user } = useAdmin();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () => api<Settings>('/platform/slides').then(setSettings).catch((err) => setError((err as Error).message));
    if (user.role !== 'super_admin') return;
    load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 15_000);
    return () => clearInterval(timer);
  }, [user.role]);

  if (user.role !== 'super_admin') return <Navigate to="/admin" replace />;

  const makeKey = async () => {
    setError(null);
    try {
      setKey((await api<{ key: string }>('/platform/slides/key', { method: 'POST' })).key);
      setCopied(false);
      setSettings(await api<Settings>('/platform/slides'));
    } catch (err) { setError((err as Error).message); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(key!); setCopied(true); } catch { /* blocked: the key can be selected */ }
  };
  return (
    <div>
      <PageHeader title="Classroom slides" subtitle="Connect the master deck once. After that, “Generate slides” on an event’s setup page makes each room its own copy." />
      {error && <p className="mb-4 text-sm font-semibold text-niat-maroon" role="alert">{error}</p>}
      {settings && <>
        <section className="card mb-6">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold">Master deck</h2>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${settings.live ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}>
              {settings.live ? 'Connected' : settings.masterName ? 'Not answering' : 'Not connected'}
            </span>
          </div>
          {settings.masterName ? (
            <p className="mt-2 text-sm text-niat-muted">
              <a className="font-semibold text-niat-maroon hover:underline" href={settings.masterUrl!} target="_blank" rel="noopener noreferrer">{settings.masterName} ↗</a>
              {settings.lastSeenAt && <> · last checked in {when(settings.lastSeenAt)}</>} · slides made for {settings.decks} room{settings.decks === 1 ? '' : 's'}
            </p>
          ) : (
            <ol className="mt-3 max-w-2xl list-decimal space-y-1.5 pl-5 text-sm">
              <li>Make a key below and copy it.</li>
              <li>In the master deck, open <b>Extensions → Apps Script</b> and paste the script from the <a className="font-semibold text-niat-maroon underline" href={GUIDE} target="_blank" rel="noopener noreferrer">setup guide</a>.</li>
              <li>Reload the deck and choose <b>Classroom slides → Set up</b>. Paste <code>{window.location.origin}</code> and the key.</li>
            </ol>
          )}
          {settings.masterName && !settings.live && (
            <p className="mt-2 text-sm text-amber-900">Open the master deck and choose <b>Classroom slides → Status</b>. It says what stopped.</p>
          )}
          <div className="mt-4">
            {key ? (
              <div className="max-w-xl rounded-xl bg-niat-warm-white p-4 ring-1 ring-niat-line">
                <div className="flex items-center gap-3">
                  <code className="min-w-0 flex-1 break-all text-sm">{key}</code>
                  <button type="button" className="btn-secondary py-2 text-sm" onClick={copy}>{copied ? 'Copied ✓' : 'Copy'}</button>
                </div>
                <p className="mt-2 text-sm text-niat-muted">Paste it into <b>Set up</b> in the master deck now. It isn’t shown again; you can always make a new one.</p>
              </div>
            ) : settings.hasKey ? (
              <ConfirmButton className="btn-secondary py-2 text-sm" confirmText="Make a new key? The current one stops working until you run Set up again." onConfirm={makeKey}>Make a new key</ConfirmButton>
            ) : <button type="button" className="btn-primary" onClick={makeKey}>Make a key</button>}
          </div>
        </section>

        <p className="text-sm text-niat-muted">
          Each room’s copy takes as much Google Drive space as the master deck. Delete the folders of past events in Drive when you no longer need them.
        </p>
      </>}
    </div>
  );
}
