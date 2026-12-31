import { useState, type ReactNode } from 'react';
import { api, type ApiError } from '../../../lib/api';
import { Card, Empty, Segmented } from '../dashboard/ui';
import { Key, SplitBar, splitKey } from './charts';
import { n, showUp, sourceLabel, useNumbers, type CodeOption, type Credited, type Filters, type Insights } from './data';
import { moreClass, pickClass, Sections } from './parts';

/** Who brings people, and whether they come: the callers first, then the sources. */
export default function Callers({ filters, canName, onNamed }: { filters: Filters; canName: boolean; onNamed: () => void }) {
  const [version, setVersion] = useState(0);
  const { data, loading, error } = useNumbers<Insights>('insights', filters.query, version);
  const named = () => { setVersion((v) => v + 1); onNamed(); };
  return (
    <Sections ready={data !== null} loading={loading} error={error}>
      {() => [<People data={data!} filters={filters} canName={canName} onNamed={named} />, <Sources data={data!} filters={filters} />]}
    </Sections>
  );
}

type Sort = 'registered' | 'attended' | 'extra';
const SORTS: { value: Sort; label: string }[] = [{ value: 'registered', label: 'Most registered' }, { value: 'attended', label: 'Most attended' }, { value: 'extra', label: 'Best turnout' }];
/** For "best turnout", people with too few students to judge go last. */
const sorted = <T extends Credited>(rows: T[], by: Sort): T[] => [...rows].sort((a, b) =>
  (by === 'extra' ? Number(a.verdict === 'too_few') - Number(b.verdict === 'too_few') : 0) || b[by] - a[by] || b.registered - a.registered);
const signed = (v: number) => (v > 0 ? `+${n(v)}` : v < 0 ? `−${n(-v)}` : '0');
export const VERDICT: Record<Credited['verdict'], { text: string; tone: string }> = {
  above: { text: 'More than usual', tone: 'font-semibold text-emerald-800' }, below: { text: 'Fewer than usual', tone: 'font-semibold text-niat-maroon' },
  unclear: { text: 'About usual', tone: 'text-niat-muted' }, too_few: { text: 'Too early to tell', tone: 'text-niat-muted' },
};

const ROW = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_5rem_5rem_4.5rem_8.5rem]';

function Head({ first }: { first: string }) {
  return (
    <div role="row" className={`${ROW} mt-3 hidden border-b border-niat-line pb-2 text-xs font-semibold text-niat-muted sm:grid`}>
      <span role="columnheader">{first}</span><span role="columnheader" aria-label="What became of them" /><span role="columnheader" className="text-right">Registered</span><span role="columnheader" className="text-right">Attended</span>
      <span role="columnheader" className="text-right" title="Came on the date they booked, of those whose date had an event">Show-up</span>
      <span role="columnheader" className="text-right" title="How many more or fewer came than the same people would have at each event’s average">Against average</span>
    </div>
  );
}

/** Name, split bar, registered, attended, show-up, against average. On a phone: name and show-up, the bar, then the rest. */
function Row({ name, count, max, day }: { name: ReactNode; count: Credited; max: number; day: boolean }) {
  const verdict = VERDICT[count.verdict];
  return (
    <div role="row" className={`${ROW} border-b border-niat-line/60 py-2.5 text-sm last:border-0`}>
      <div role="cell" className="min-w-0">{name}</div>
      <span className="text-right font-bold tabular-nums text-niat-text sm:hidden" aria-hidden="true">{showUp(count)}</span>
      <div role="cell" className="col-span-2 sm:col-span-1"><SplitBar count={count} max={max} day={day} /></div>
      <span className="col-span-2 text-xs tabular-nums text-niat-muted sm:hidden">{n(count.registered)} registered · {n(count.attended)} attended · <span className={verdict.tone}>{verdict.text.toLowerCase()}</span></span>
      <span role="cell" className="hidden text-right tabular-nums sm:block">{n(count.registered)}</span>
      <span role="cell" className="hidden text-right tabular-nums sm:block">{n(count.attended)}</span>
      <span role="cell" className="hidden text-right font-bold tabular-nums sm:block">{showUp(count)}</span>
      <span role="cell" className="hidden text-right leading-tight sm:block" title={count.due ? `${n(count.came)} came; ${n(Math.round(count.expected))} would have at each event’s average` : undefined}>
        {count.verdict !== 'too_few' && <b className="block font-semibold tabular-nums">{signed(count.extra)}</b>}<span className={`text-xs ${verdict.tone}`}>{verdict.text}</span></span>
    </div>
  );
}

const TOP = 10;

function People({ data, filters, canName, onNamed }: { data: Insights; filters: Filters; canName: boolean; onNamed: () => void }) {
  const [sort, setSort] = useState<Sort>('registered');
  const [all, setAll] = useState(false);
  const day = Boolean(filters.slot);
  const codes = data.sources.flatMap((s) => s.codes.map((c) => ({ ...c, source: s.source })));
  const several = new Set(codes.map((c) => c.source)).size > 1;
  const unnamed = codes.filter((c) => !c.name).length;
  const rest = data.sources.reduce((total, s) => total + (s.codes.length ? s.uncoded?.registered ?? 0 : s.registered), 0);
  const [best] = codes.filter((c) => c.verdict === 'above').sort((a, b) => b.extra - a.extra);
  const max = Math.max(1, ...codes.map((c) => c.registered));
  const rows = sorted(codes, sort);
  return (
    <Card title={filters.code ? 'One caller' : best ? `${best.name ?? best.code} brought ${n(best.extra)} more people than average` : codes.length ? 'No caller stands out from the average yet' : 'Callers'}
      subtitle="Each invite code is a person who calls students. A student counts for whoever their latest registration came through."
      actions={codes.length > 1 && <Segmented<Sort> label="Sort by" value={sort} onChange={setSort} options={SORTS} />}>
      {filters.code && <button type="button" className={`${moreClass} pt-0`} onClick={() => filters.set({ code: '' })}><span aria-hidden="true">←</span> Back to all callers</button>}
      {!codes.length ? <Empty>No registration with an invite code matches these filters.</Empty> : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2"><Key items={splitKey(day)} />
            {unnamed > 0 && <span className="text-xs font-semibold text-amber-900">{unnamed === 1 ? '1 code has' : `${unnamed} codes have`} no name yet{canName ? '' : '. A super admin can add it'}</span>}</div>
          <div role="table" aria-label="Callers">
            <Head first="Caller" />
            {(all ? rows : rows.slice(0, TOP)).map((c) => (
              <Row key={`${c.source}|${c.code}`} day={day} count={c} max={max} name={<>
                <CodeName code={c} canName={canName} onNamed={onNamed} onPick={() => filters.set({ source: c.source, code: c.code })} />
                {several && <span className="block truncate text-xs text-niat-muted">{sourceLabel(c.source)}</span>}</>} />
            ))}
          </div>
          {rows.length > TOP && <button type="button" aria-expanded={all} className={moreClass} onClick={() => setAll(!all)}>{all ? `Show the first ${TOP}` : `Show all ${rows.length} callers`}</button>}
          {rest > 0 && !filters.code && <p className="mt-3 text-sm text-niat-muted">{n(rest)} more registered without an invite code.</p>}
          <p className="mt-3 text-xs text-niat-muted"><b className="font-semibold text-niat-text">Against average</b> compares each caller’s students with everyone booked for the same events, so a hard city or a slow Sunday doesn’t count against anyone. “More” or “fewer than usual” appears only when it is unlikely to be luck.</p>
        </>
      )}
    </Card>
  );
}

const TOP_SOURCES = 6;

function Sources({ data, filters }: { data: Insights; filters: Filters }) {
  const [sort, setSort] = useState<Sort>('registered');
  const [all, setAll] = useState(false);
  const day = Boolean(filters.slot);
  const rows = sorted(data.sources, sort);
  const max = Math.max(1, ...rows.map((s) => s.registered));
  const total = rows.reduce((sum, s) => sum + s.registered, 0);
  const [largest] = data.sources;
  return (
    <Card title={rows.length > 1 && total ? `${Math.round((largest.registered / total) * 100)}% of registrations come through “${sourceLabel(largest.source)}”` : 'Sources'} subtitle="The channel each person registered through"
      actions={rows.length > 1 && <Segmented<Sort> label="Sort by" value={sort} onChange={setSort} options={SORTS} />}>
      {!rows.length ? <Empty>No registrations match these filters.</Empty> : (
        <>
          <Key items={splitKey(day)} />
          <div role="table" aria-label="Sources">
            <Head first="Source" />
            {(all ? rows : rows.slice(0, TOP_SOURCES)).map((s) => <Row key={s.source} day={day} count={s} max={max}
              name={<button type="button" className={`${pickClass} max-w-full`} title="Show only this source" onClick={() => filters.set({ source: s.source, code: '' })}>{sourceLabel(s.source)}</button>} />)}
          </div>
          {rows.length > TOP_SOURCES && <button type="button" aria-expanded={all} className={moreClass} onClick={() => setAll(!all)}>{all ? `Show the first ${TOP_SOURCES}` : `Show all ${rows.length} sources`}</button>}
        </>
      )}
    </Card>
  );
}

/** A code with the person it belongs to. The super admin can add or change the name in place. */
function CodeName({ code, canName, onNamed, onPick }: { code: CodeOption; canName: boolean; onNamed: () => void; onPick: () => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await api('/platform/registrations/invite-codes', { body: { code: code.code, name: (draft ?? '').trim() } });
      setDraft(null);
      setError(null);
      onNamed();
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  if (draft !== null) {
    return (
      <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <input autoFocus aria-label={`Name for ${code.code}`} placeholder={`Who has ${code.code}?`} value={draft} maxLength={80} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') setDraft(null); }}
          className="w-32 min-w-0 flex-1 rounded-md border border-niat-line bg-white px-2 py-1 text-sm outline-none focus:border-niat-maroon" />
        <button type="submit" disabled={busy} className="cursor-pointer text-[13px] font-semibold text-niat-maroon hover:underline disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
        {error && <span role="alert" className="w-full text-xs text-niat-maroon">{error}</span>}
      </form>
    );
  }
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <button type="button" className={pickClass} title="Show only this invite code" onClick={onPick}>{code.name ?? code.code}</button>
      {code.name && <span className="shrink-0 text-xs text-niat-muted">{code.code}</span>}
      {canName && (
        <button type="button" aria-label={code.name ? `Change the name for ${code.code}` : `Add a name for ${code.code}`} onClick={() => setDraft(code.name ?? '')}
          className="shrink-0 cursor-pointer text-xs font-semibold text-niat-maroon hover:underline">{code.name ? 'Edit' : 'Add name'}</button>
      )}
    </span>
  );
}
