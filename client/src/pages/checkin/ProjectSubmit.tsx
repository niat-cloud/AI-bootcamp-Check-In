import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../../lib/api';
import { atLeast } from '../../lib/device';
import { digitsHint, typedPhone } from '../../lib/phone';
import {
  CheckinButton, CheckinField, CheckinNotice, CheckinShell, Seeker, Shield, StateCard,
} from '../../components/checkin/CheckinUI';

type RoomStatus = 'not_open' | 'open' | 'closed';

interface PublicRoom {
  id: number;
  name: string;
  status: RoomStatus;
  deadline: string | null;
  teams: { id: number; teamNumber: number; name: string; members: number; submitted: boolean }[];
  /** College events: students on the list in this classroom, how many are in a submitted team, the team size. */
  students?: number;
  inTeams?: number;
  teamSize?: number;
  /** College events by team name: how many teams have submitted in this hall. */
  submitted?: number;
}

/** College events by team name: the team's name, once it's known to be free, and what the form needs. */
interface NamedTeam {
  teamName: string;
  roomStatus: RoomStatus;
  deadline: string | null;
  themes: string[];
}

/** College events: the team lead, once their number is confirmed. */
interface Lead {
  id: number;
  name: string;
  teamSize: number;
  roomStatus: RoomStatus;
  deadline: string | null;
  themes: string[];
}

interface Classmate {
  id: number;
  name: string;
  /** Last four digits only, e.g. ••••••3210. */
  phone: string;
  inTeam: boolean;
}

interface Submission {
  teamName: string | null;
  projectName: string;
  theme: string;
  problemStatement: string;
  projectUrl: string;
  submittedAt: string;
  updatedAt: string;
  isLate: boolean;
  submittedBy: string | null;
}

interface TeamInfo {
  team: { id: number; teamNumber: number; name: string; room: string };
  roomStatus: RoomStatus;
  deadline: string | null;
  members: { id: number; name: string; seat: string }[];
  submission: Submission | null;
  themes: string[];
}

interface Form {
  teamName: string;
  projectName: string;
  theme: string;
  problemStatement: string;
  projectUrl: string;
}

type Screen =
  | { kind: 'loading' }
  | { kind: 'rooms' }
  | { kind: 'teams'; roomId: number }
  | { kind: 'team'; info: TeamInfo }
  | { kind: 'verify'; info: TeamInfo; memberId: number }
  | { kind: 'form'; info: TeamInfo; memberId: number; phone: string }
  | { kind: 'done'; info: TeamInfo }
  // College events (no check-in): classroom → lead's number → teammates → the same form.
  | { kind: 'lead'; roomId: number }
  | { kind: 'teammates'; roomId: number; lead: Lead; phone: string; chosen: Classmate[] }
  | { kind: 'collegeForm'; roomId: number; lead: Lead; phone: string; chosen: Classmate[] }
  // College events by team name (no list, no phone numbers): hall → team name → the same form.
  | { kind: 'teamName'; roomId: number; initial?: string }
  | { kind: 'namedForm'; roomId: number; team: NamedTeam };

// This phone remembers its team, so reopening the page goes straight back to it.
const teamKey = (path: string) => `aibootcamp.project.${path}`;
const recallTeam = (path: string): number | null => {
  try { return Number(localStorage.getItem(teamKey(path))) || null; } catch { return null; }
};
const rememberTeam = (path: string, teamId: number) => { try { localStorage.setItem(teamKey(path), String(teamId)); } catch { /* storage unavailable */ } };
const forgetTeam = (path: string) => { try { localStorage.removeItem(teamKey(path)); } catch { /* storage unavailable */ } };

// The number this phone checked in with (saved by the check-in page), to fill in "Confirm it's you".
const recallCheckinPhone = (path: string) => {
  try { const v = localStorage.getItem(`aibootcamp.phone.${path}`) ?? ''; return v.startsWith('ref:') ? '' : v; } catch { return ''; }
};

/** 98765 43210, +91 98765 43210, 098765 43210 → 9876543210 (or null). */
function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();

/**
 * "Submit by 4:30 PM · 12 min left". In the last 5 minutes it turns red and stays pinned to the top of the
 * screen while the student scrolls through the form; after the deadline it says submissions are marked late.
 */
function Deadline({ deadline }: { deadline: string | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, []);
  if (!deadline) return null;
  const ms = new Date(deadline).getTime() - now;
  const left = Math.ceil(ms / 60_000);
  const urgent = ms > 0 && left <= 5;
  const secs = Math.max(0, Math.ceil(ms / 1000));
  // The page wrapper clips horizontal overflow, which stops `position: sticky` from pinning, so the
  // pinned banner is fixed to the screen and leaves an equal-height spacer in the page.
  const pinned = ms <= 0 || urgent;
  return (
    <>
    {pinned && <div aria-hidden className="mt-4 h-[52px]" />}
    <div role={urgent ? 'alert' : undefined}
      className={`rounded-2xl px-4 py-3 text-center text-sm font-bold ring-1 ${pinned
        ? 'fixed left-1/2 top-[max(0.5rem,env(safe-area-inset-top))] z-30 w-[calc(100%-1.5rem)] max-w-[406px] -translate-x-1/2 shadow-lg' : 'mt-4'} ${urgent
        ? 'bg-[var(--checkin-maroon)] text-white ring-[var(--checkin-maroon-deep)]'
        : ms > 0
          ? 'bg-white/80 text-[var(--checkin-ink)] ring-[var(--checkin-line)]'
          : 'bg-[var(--checkin-blush)] text-[#7A0619] ring-[rgb(165_9_37/0.15)]'}`}>
      {urgent
        ? <>⏰ Only {secs < 60 ? `${secs} seconds` : `${left} min`} left! Submit by {clock(deadline)}</>
        : ms > 0
          ? <>Submit by {clock(deadline)} · {left} min left</>
          : <>The deadline ({clock(deadline)}) has passed. Submit now: late projects are marked late.</>}
    </div>
    </>
  );
}

function Header({ title, text }: { title: string; text?: string }) {
  return (
    <div className="checkin-enter text-center">
      <Shield size={48} className="mx-auto" />
      <p className="mt-3 text-xs font-extrabold uppercase tracking-[0.2em] text-[var(--checkin-maroon)]">Project submission</p>
      <h1 className="mt-1 text-[28px] font-extrabold leading-tight tracking-tight">{title}</h1>
      {text && <p className="mx-auto mt-1.5 max-w-[32ch] text-[15px] leading-relaxed text-[var(--checkin-muted)]">{text}</p>}
    </div>
  );
}

const closedText = (status: RoomStatus) => status === 'not_open'
  ? 'Submissions for this room haven’t opened yet. Your instructor will tell you when to submit.'
  : 'Submissions for this room are closed. If your team hasn’t submitted, talk to your instructor.';

/**
 * The page instructors show on the classroom screen at build time, e.g. /hyderabad/18-oct-2026/project:
 * room → team → "who's submitting?" → project details and link → submitted.
 * A room-specific QR code adds ?room=ID and skips the room step.
 *
 * A college event has no check-in, so there are no teams until they submit: room → the team lead's number →
 * the lead adds their teammates from the classroom's list → project details and link → submitted.
 * Or, if the admin chose "team name" for it: hall (each hall's QR skips this) → team name → project → submitted.
 */
export default function ProjectSubmit() {
  const { location = '', slug = '' } = useParams();
  const [search] = useSearchParams();
  const base = `/public/events/${encodeURIComponent(location)}/${encodeURIComponent(slug)}`;
  const path = `${location}/${slug}`.toLowerCase();
  const presetRoom = Number(search.get('room')) || null;

  const [rooms, setRooms] = useState<PublicRoom[] | null>(null);
  const [college, setCollege] = useState(false);
  const [teamNameMode, setTeamNameMode] = useState(false);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [screen, setScreen] = useState<Screen>({ kind: 'loading' });
  const [error, setError] = useState<string | null>(null);

  const loadRooms = useCallback(async () => {
    const data = await api<{ rooms: PublicRoom[]; college?: boolean; teamNameMode?: boolean }>(`${base}/projects`);
    setRooms(data.rooms);
    setCollege(Boolean(data.college));
    setTeamNameMode(Boolean(data.teamNameMode));
    return { rooms: data.rooms, teamNameMode: Boolean(data.teamNameMode) };
  }, [base]);

  const openTeam = useCallback(async (teamId: number) => {
    setError(null);
    const info = await api<TeamInfo>(`${base}/projects/teams/${teamId}`);
    rememberTeam(path, teamId);
    setScreen({ kind: 'team', info });
  }, [base, path]);

  const start = useCallback(async () => {
    setLoadError(null);
    setScreen({ kind: 'loading' });
    try {
      const { rooms: list, teamNameMode: named } = await loadRooms();
      const saved = recallTeam(path);
      if (!named && saved && list.some((r) => r.teams.some((t) => t.id === saved))) {
        await openTeam(saved);
        return;
      }
      const preset = list.find((r) => r.id === presetRoom) ?? (list.length === 1 ? list[0] : undefined);
      // A college room's list carries its student count; a check-in room's doesn't.
      const roomStep = named ? 'teamName' : list.some((r) => r.students !== undefined) ? 'lead' : 'teams';
      setScreen(preset ? { kind: roomStep, roomId: preset.id } : { kind: 'rooms' });
    } catch (err) {
      setLoadError(err as ApiError);
    }
  }, [loadRooms, openTeam, path, presetRoom]);

  useEffect(() => { start(); }, [start]);

  const backToTeams = async (roomName?: string) => {
    forgetTeam(path);
    const list = await loadRooms().then((d) => d.rooms).catch(() => rooms ?? []);
    const room = list.find((r) => r.name === roomName) ?? list.find((r) => r.id === presetRoom) ?? (list.length === 1 ? list[0] : undefined);
    setScreen(room ? { kind: roomStep, roomId: room.id } : { kind: 'rooms' });
  };

  const roomStep = teamNameMode ? 'teamName' as const : college ? 'lead' as const : 'teams' as const;

  /** The team's name is free in this event: on to the project form. */
  const onTeamName = async (roomId: number, teamName: string) => {
    const result = await atLeast(api<NamedTeam & { available: boolean }>(
      `${base}/projects/rooms/${roomId}/team-name`, { body: { teamName } }), 400);
    if (!result.available) {
      throw new ApiError(409, 'TEAM_NAME_TAKEN',
        `A team called “${result.teamName}” has already submitted. If that’s your team, you’re done. Otherwise pick a different name.`);
    }
    setScreen({ kind: 'namedForm', roomId, team: result });
  };

  /** The lead's number is confirmed: on to their team (already submitted) or to adding teammates. */
  const onLead = async (roomId: number, phone: string) => {
    const result = await atLeast(api<{ teamId: number | null; lead: { id: number; name: string } | null } & Omit<Lead, 'id' | 'name'>>(
      `${base}/projects/rooms/${roomId}/lead`, { body: { phone } }), 500);
    if (result.teamId) return openTeam(result.teamId);
    setScreen({
      kind: 'teammates', roomId, phone, chosen: [],
      lead: { ...result.lead!, teamSize: result.teamSize, roomStatus: result.roomStatus, deadline: result.deadline, themes: result.themes },
    });
  };

  if (loadError) {
    const code = loadError.code;
    return (
      <CheckinShell footer="help">
        <StateCard
          title={code === 'EVENT_NOT_ACTIVE' ? 'This event isn’t live' : loadError.status === 404 ? 'This link doesn’t exist' : 'Can’t reach the event'}
          actions={code !== 'EVENT_NOT_ACTIVE' && loadError.status !== 404 && <CheckinButton onClick={start} arrow={false}>Try again</CheckinButton>}>
          {loadError.status === 0 ? 'Check your internet connection, then try again.' : loadError.message}
        </StateCard>
      </CheckinShell>
    );
  }

  switch (screen.kind) {
    case 'loading':
      return <CheckinShell footer="none"><Seeker message="Loading your event…" /></CheckinShell>;

    case 'rooms':
      return (
        <CheckinShell footer="help">
          <Header title={teamNameMode ? 'Which hall are you in?' : college ? 'Which classroom are you in?' : 'Which room are you in?'}
            text={teamNameMode ? 'Choose the hall your team is sitting in.' : college ? 'Choose the classroom you’re sitting in.' : 'Choose the room your team is sitting in.'} />
          <div className="mt-6 space-y-3 pb-4">
            {(rooms ?? []).map((room, i) => (
              <button key={room.id} type="button" onClick={() => setScreen({ kind: roomStep, roomId: room.id })}
                className="checkin-glass checkin-enter flex w-full items-center justify-between px-5 py-4 text-left"
                style={{ '--i': i + 1 } as React.CSSProperties}>
                <span>
                  <span className="block text-lg font-extrabold">{room.name}</span>
                  <span className="text-sm text-[var(--checkin-muted)]">
                    {teamNameMode
                      ? `${room.submitted ?? 0} team${room.submitted === 1 ? '' : 's'} submitted`
                      : college
                      ? `${room.teams.length} team${room.teams.length === 1 ? '' : 's'} submitted · ${room.inTeams ?? 0} of ${room.students ?? 0} students`
                      : `${room.teams.filter((t) => t.submitted).length} of ${room.teams.length} teams submitted`}
                  </span>
                </span>
                <span aria-hidden className="text-xl text-[var(--checkin-maroon)]">→</span>
              </button>
            ))}
          </div>
        </CheckinShell>
      );

    case 'teams': {
      const room = rooms?.find((r) => r.id === screen.roomId);
      if (!room) return null;
      return (
        <CheckinShell footer="help">
          <Header title={room.name} text="Tap your team number. It’s on your seat card from check-in." />
          {room.status === 'open'
            ? <Deadline deadline={room.deadline} />
            : <CheckinNotice>{closedText(room.status)}</CheckinNotice>}
          {error && <CheckinNotice>{error}</CheckinNotice>}
          <div className="checkin-enter mt-5 grid grid-cols-3 gap-2.5 pb-4" style={{ '--i': 1 } as React.CSSProperties}>
            {room.teams.map((team) => (
              <button key={team.id} type="button"
                onClick={() => openTeam(team.id).catch((err) => setError((err as ApiError).message))}
                className={`relative flex min-h-[76px] flex-col items-center justify-center rounded-2xl px-2 py-3 ring-1 transition-transform active:scale-95 ${team.submitted
                  ? 'bg-emerald-50 ring-emerald-300' : 'bg-white/85 ring-[var(--checkin-line)]'}`}>
                <span className="text-xs font-bold text-[var(--checkin-muted)]">{team.name.replace(/\s*\d+$/, '')}</span>
                <span className="text-2xl font-extrabold tabular-nums">{team.teamNumber}</span>
                {team.submitted && <span className="text-[11px] font-bold text-emerald-700">✓ Submitted</span>}
              </button>
            ))}
          </div>
          {(rooms?.length ?? 0) > 1 && (
            <div className="pb-2 text-center">
              <button type="button" onClick={() => setScreen({ kind: 'rooms' })} className="checkin-link px-2 py-2 text-sm">Change room</button>
            </div>
          )}
        </CheckinShell>
      );
    }

    case 'team':
      return (
        <CheckinShell footer="help">
          <TeamStep info={screen.info}
            onNotMine={() => backToTeams(screen.info.team.room)}
            onPick={(memberId) => setScreen({ kind: 'verify', info: screen.info, memberId })} />
        </CheckinShell>
      );

    case 'verify':
      return (
        <CheckinShell footer="entry">
          <VerifyStep info={screen.info} memberId={screen.memberId} initialPhone={recallCheckinPhone(path)}
            onBack={() => setScreen({ kind: 'team', info: screen.info })}
            onVerify={async (phone) => {
              await atLeast(api(`${base}/projects/teams/${screen.info.team.id}/verify`, { body: { memberId: screen.memberId, phone } }), 500);
              setScreen({ kind: 'form', info: screen.info, memberId: screen.memberId, phone });
            }} />
        </CheckinShell>
      );

    case 'form':
      return (
        <CheckinShell footer="help">
          <FormStep info={screen.info} memberId={screen.memberId}
            onBack={() => setScreen({ kind: 'team', info: screen.info })}
            onSubmit={async (form) => {
              const result = await atLeast(api<TeamInfo>(`${base}/projects/teams/${screen.info.team.id}`, {
                body: { ...form, memberId: screen.memberId, phone: screen.phone },
              }), 900);
              setScreen({ kind: 'done', info: result });
            }}
            onAlreadySubmitted={() => openTeam(screen.info.team.id).catch(() => setScreen({ kind: 'team', info: screen.info }))} />
        </CheckinShell>
      );

    case 'done':
      return (
        <CheckinShell footer="help">
          <DoneStep info={screen.info} />
        </CheckinShell>
      );

    case 'teamName': {
      const room = rooms?.find((r) => r.id === screen.roomId);
      if (!room) return null;
      return (
        <CheckinShell footer="entry">
          <TeamNameStep room={room} initial={screen.initial} onTeamName={(name) => onTeamName(room.id, name)}
            onChangeRoom={(rooms?.length ?? 0) > 1 ? () => setScreen({ kind: 'rooms' }) : undefined} />
        </CheckinShell>
      );
    }

    case 'namedForm': {
      const room = rooms?.find((r) => r.id === screen.roomId);
      const { team } = screen;
      const roomName = room?.name ?? '';
      const info: TeamInfo = {
        team: { id: 0, teamNumber: 0, name: team.teamName, room: roomName },
        roomStatus: team.roomStatus,
        deadline: team.deadline,
        members: [],
        submission: null,
        themes: team.themes,
      };
      return (
        <CheckinShell footer="help">
          <FormStep info={info} memberId={0} lockedTeamName={team.teamName}
            onBack={() => setScreen({ kind: 'teamName', roomId: screen.roomId, initial: team.teamName })}
            onSubmit={async (form) => {
              const result = await atLeast(api<{ teamId: number; teamName: string; roomName: string; late: boolean }>(
                `${base}/projects/rooms/${screen.roomId}/team-submit`, { body: form }), 900);
              const now = new Date().toISOString();
              setScreen({
                kind: 'done',
                info: {
                  ...info,
                  team: { ...info.team, id: result.teamId, name: result.teamName, room: result.roomName },
                  submission: {
                    teamName: null, projectName: form.projectName, theme: form.theme, problemStatement: form.problemStatement,
                    projectUrl: form.projectUrl, submittedAt: now, updatedAt: now, isLate: result.late, submittedBy: null,
                  },
                },
              });
            }}
            onAlreadySubmitted={() => setScreen({ kind: 'teamName', roomId: screen.roomId, initial: team.teamName })} />
        </CheckinShell>
      );
    }

    case 'lead': {
      const room = rooms?.find((r) => r.id === screen.roomId);
      if (!room) return null;
      return (
        <CheckinShell footer="entry">
          <LeadStep room={room} onLead={(phone) => onLead(room.id, phone)}
            onChangeRoom={(rooms?.length ?? 0) > 1 ? () => setScreen({ kind: 'rooms' }) : undefined} />
        </CheckinShell>
      );
    }

    case 'teammates': {
      const room = rooms?.find((r) => r.id === screen.roomId);
      return (
        <CheckinShell footer="help">
          <TeammatesStep base={base} roomId={screen.roomId} roomName={room?.name ?? ''} lead={screen.lead} phone={screen.phone}
            initial={screen.chosen}
            onBack={() => setScreen({ kind: 'lead', roomId: screen.roomId })}
            onDone={(chosen) => setScreen({ ...screen, kind: 'collegeForm', chosen })} />
        </CheckinShell>
      );
    }

    case 'collegeForm': {
      const room = rooms?.find((r) => r.id === screen.roomId);
      const { lead, chosen } = screen;
      // The form and review screens are the check-in event's, given the team being formed.
      const info: TeamInfo = {
        team: { id: 0, teamNumber: 0, name: 'Your team', room: room?.name ?? '' },
        roomStatus: lead.roomStatus,
        deadline: lead.deadline,
        members: [{ id: lead.id, name: lead.name, seat: '' }, ...chosen.map((c) => ({ id: c.id, name: c.name, seat: '' }))],
        submission: null,
        themes: lead.themes,
      };
      return (
        <CheckinShell footer="help">
          <FormStep info={info} memberId={lead.id}
            extraRows={[['Team members', info.members.map((m) => m.name).join(', ')]]}
            onBack={() => setScreen({ ...screen, kind: 'teammates' })}
            onSubmit={async (form) => {
              const result = await atLeast(api<TeamInfo & { teamId: number }>(`${base}/projects/rooms/${screen.roomId}/submit`, {
                body: { ...form, phone: screen.phone, memberIds: chosen.map((c) => c.id) },
              }), 900);
              rememberTeam(path, result.teamId);
              setScreen({ kind: 'done', info: result });
            }}
            onAlreadySubmitted={() => onLead(screen.roomId, screen.phone).catch(() => setScreen({ kind: 'lead', roomId: screen.roomId }))} />
        </CheckinShell>
      );
    }
  }
}

/**
 * College events by team name, step 1: the team's name. No phone number and no list; the name just has to
 * be one no other team in the event has submitted under.
 */
function TeamNameStep({ room, initial = '', onTeamName, onChangeRoom }: {
  room: PublicRoom;
  initial?: string;
  onTeamName: (teamName: string) => Promise<void>;
  onChangeRoom?: () => void;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const open = room.status === 'open';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const teamName = name.trim().replace(/\s+/g, ' ');
    if (teamName.length < 2) {
      setError(new ApiError(400, 'VALIDATION', 'Enter your team’s name.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onTeamName(teamName);
    } catch (err) {
      setError(err as ApiError);
      setBusy(false);
    }
  };

  return (
    <div className="pb-4">
      <Header title={room.name} text="One person submits for the whole team." />
      {open ? <Deadline deadline={room.deadline} /> : <CheckinNotice>{closedText(room.status)}</CheckinNotice>}
      <div className="checkin-glass checkin-enter mt-4 p-4 text-left text-[15px] leading-relaxed" style={{ '--i': 1 } as React.CSSProperties}>
        <p className="font-extrabold">How it works</p>
        <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-[var(--checkin-muted)]">
          <li>Enter your team’s name.</li>
          <li>Fill in your project: the problem it solves and its link.</li>
          <li>Submit. Done!</li>
        </ol>
      </div>
      <form onSubmit={submit} noValidate className="checkin-enter mt-5" style={{ '--i': 2 } as React.CSSProperties}>
        <CheckinField label="Team name" value={name} maxLength={60} placeholder="e.g. Code Crusaders" autoCapitalize="words" enterKeyHint="go"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => { setName(e.target.value); setError(null); }}
          error={error ? (error.status === 0 ? 'No connection. Check your internet and try again.' : error.message) : undefined}
          hint={error ? undefined : 'Every team needs a different name. You can’t change it after submitting.'} />
        <div className="mt-5 space-y-2 text-center">
          <CheckinButton type="submit" loading={busy} loadingLabel="Checking the name" disabled={!open} className="disabled:opacity-50">Continue</CheckinButton>
          {onChangeRoom && <button type="button" onClick={onChangeRoom} disabled={busy} className="checkin-link px-2 py-2 text-sm">Change hall</button>}
        </div>
      </form>
    </div>
  );
}

/**
 * College events, step 1: one student per team, the lead, enters their own number. It must be on the
 * college's list in this classroom. A lead whose team has already submitted sees that submission.
 */
function LeadStep({ room, onLead, onChangeRoom }: {
  room: PublicRoom;
  onLead: (phone: string) => Promise<void>;
  onChangeRoom?: () => void;
}) {
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const open = room.status === 'open';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!normalizePhone(phone)) {
      setError(new ApiError(400, 'INVALID_PHONE', 'Enter a valid 10-digit mobile number.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onLead(normalizePhone(phone)!);
    } catch (err) {
      setError(err as ApiError);
      setBusy(false);
    }
  };

  return (
    <div className="pb-4">
      <Header title={room.name} text="One person submits for the whole team: the team lead." />
      {open ? <Deadline deadline={room.deadline} /> : <CheckinNotice>{closedText(room.status)}</CheckinNotice>}
      <div className="checkin-glass checkin-enter mt-4 p-4 text-left text-[15px] leading-relaxed" style={{ '--i': 1 } as React.CSSProperties}>
        <p className="font-extrabold">How it works</p>
        <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-[var(--checkin-muted)]">
          <li>The team lead enters their own mobile number.</li>
          <li>They add their {room.teamSize ? room.teamSize - 1 : ''} teammates from this classroom.</li>
          <li>They fill in the project and submit. Done!</li>
        </ol>
      </div>
      <form onSubmit={submit} noValidate className="checkin-enter mt-5" style={{ '--i': 2 } as React.CSSProperties}>
        <CheckinField label="Team lead’s mobile number" prefix="+91" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={14}
          placeholder="98765 43210" value={phone} enterKeyHint="go"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => { setPhone(typedPhone(e.target.value)); setError(null); }}
          error={error && error.code !== 'WRONG_ROOM' ? (error.status === 0 ? 'No connection. Check your internet and try again.' : error.message) : undefined}
          hint={error ? undefined : digitsHint(phone) ?? 'The number your college has for you.'} />
        {error?.code === 'WRONG_ROOM' && (
          <CheckinNotice action={onChangeRoom && <button type="button" onClick={onChangeRoom} className="checkin-link px-2 py-1 text-sm">Change classroom</button>}>
            {error.message}
          </CheckinNotice>
        )}
        <div className="mt-5 space-y-2 text-center">
          <CheckinButton type="submit" loading={busy} loadingLabel="Checking">Continue</CheckinButton>
          {onChangeRoom && <button type="button" onClick={onChangeRoom} disabled={busy} className="checkin-link px-2 py-2 text-sm">Change classroom</button>}
        </div>
      </form>
    </div>
  );
}

/** "Rahul", "rahul k", "3210" or a full mobile number: what the lead typed to find a classmate. */
const matches = (c: Classmate, q: string) => {
  const digits = q.replace(/\D/g, '');
  if (digits && digits.length <= 4) return c.phone.endsWith(digits) || c.phone.slice(-4).includes(digits);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((w) => c.name.toLowerCase().includes(w));
};

/**
 * College events, step 2: the lead picks their teammates from the classroom's list, by name or number.
 * Classmates already in a submitted team can't be picked. The team can be smaller than the team size,
 * after a reminder.
 */
function TeammatesStep({ base, roomId, roomName, lead, phone, initial, onBack, onDone }: {
  base: string;
  roomId: number;
  roomName: string;
  lead: Lead;
  phone: string;
  initial: Classmate[];
  onBack: () => void;
  onDone: (chosen: Classmate[]) => void;
}) {
  const [classmates, setClassmates] = useState<Classmate[] | null>(null);
  const [chosen, setChosen] = useState<Classmate[]>(initial);
  const [query, setQuery] = useState('');
  const [exact, setExact] = useState<Classmate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmSmall, setConfirmSmall] = useState(false);
  const needed = lead.teamSize - 1;
  const full = chosen.length >= needed;
  const open = lead.roomStatus === 'open';

  const load = useCallback(() => {
    setError(null);
    api<Classmate[]>(`${base}/projects/rooms/${roomId}/classmates`, { body: { phone } })
      .then(setClassmates)
      .catch((err) => setError((err as ApiError).status === 0 ? 'No connection. Check your internet and try again.' : (err as ApiError).message));
  }, [base, roomId, phone]);
  useEffect(load, [load]);

  // A full 10-digit number is looked up exactly (the list only shows the last four digits).
  const fullNumber = normalizePhone(query);
  useEffect(() => {
    setExact(null);
    if (!fullNumber) return;
    let live = true;
    api<Classmate[]>(`${base}/projects/rooms/${roomId}/classmates`, { body: { phone, q: fullNumber } })
      .then((r) => { if (live) setExact(r); })
      .catch(() => { if (live) setExact([]); });
    return () => { live = false; };
  }, [base, roomId, phone, fullNumber]);

  const chosenIds = new Set(chosen.map((c) => c.id));
  const results = useMemo(() => {
    if (fullNumber) return exact ?? [];
    const list = classmates ?? [];
    // With nothing typed, show who can still be added; while searching, also who's taken, so the lead knows why.
    return query.trim() ? list.filter((c) => matches(c, query.trim())) : list.filter((c) => !c.inTeam);
  }, [classmates, exact, fullNumber, query]);

  const add = (c: Classmate) => {
    if (full || c.inTeam || chosenIds.has(c.id)) return;
    setChosen([...chosen, c]);
    setQuery('');
    setConfirmSmall(false);
  };
  const remove = (id: number) => { setChosen(chosen.filter((c) => c.id !== id)); setConfirmSmall(false); };

  const next = () => {
    if (chosen.length < needed && !confirmSmall) {
      setConfirmSmall(true);
      return;
    }
    onDone(chosen);
  };

  return (
    <div className="pb-4">
      <Header title="Add your teammates" text={`${roomName} · Teams of ${lead.teamSize}: you and ${needed} classmates.`} />
      {open ? <Deadline deadline={lead.deadline} /> : <CheckinNotice>{closedText(lead.roomStatus)}</CheckinNotice>}

      <div className="checkin-glass checkin-enter mt-4 p-4 text-left" style={{ '--i': 1 } as React.CSSProperties}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-extrabold">Your team</h2>
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold tabular-nums ${full ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : 'bg-white/90 ring-1 ring-[var(--checkin-line)]'}`}>
            {chosen.length + 1} of {lead.teamSize}
          </span>
        </div>
        <ul className="mt-2.5 space-y-1.5">
          <li className="flex min-h-11 items-center gap-3 rounded-xl bg-[var(--checkin-maroon)] px-3 py-2 text-white">
            <span className="flex-1 text-[15px] font-bold">{lead.name}</span>
            <span className="text-xs font-bold uppercase tracking-wide text-white/80">Lead (you)</span>
          </li>
          {chosen.map((c) => (
            <li key={c.id} className="flex min-h-11 items-center gap-3 rounded-xl bg-white/90 px-3 py-2 ring-1 ring-[var(--checkin-line)]">
              <span className="flex-1">
                <span className="block text-[15px] font-bold">{c.name}</span>
                <span className="font-mono text-xs text-[var(--checkin-muted)]">{c.phone}</span>
              </span>
              <button type="button" onClick={() => remove(c.id)} aria-label={`Remove ${c.name}`}
                className="grid h-9 w-9 place-items-center rounded-full text-lg font-bold text-[var(--checkin-maroon)] hover:bg-[var(--checkin-blush)]">×</button>
            </li>
          ))}
          {Array.from({ length: Math.max(0, needed - chosen.length) }, (_, i) => (
            <li key={`empty-${i}`} className="flex min-h-11 items-center rounded-xl border border-dashed border-[var(--checkin-line)] px-3 py-2 text-sm text-[var(--checkin-muted)]">
              Teammate {chosen.length + i + 2}
            </li>
          ))}
        </ul>
      </div>

      {!full && open && (
        <div className="checkin-enter mt-4" style={{ '--i': 2 } as React.CSSProperties}>
          <CheckinField label="Find a classmate" type="search" value={query} autoComplete="off" autoCapitalize="words" spellCheck={false}
            placeholder="Name, or their mobile number" enterKeyHint="search"
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)}
            hint="Type part of a name, the last 4 digits, or the full number." />
          <div className="mt-3 max-h-[46vh] space-y-1.5 overflow-y-auto pb-1" aria-live="polite">
            {classmates === null && !error && <p className="py-3 text-center text-sm text-[var(--checkin-muted)]">Loading your classmates…</p>}
            {classmates !== null && results.length === 0 && (
              <p className="py-3 text-center text-sm text-[var(--checkin-muted)]">
                {fullNumber && exact === null ? 'Looking up that number…'
                  : query.trim() ? 'No classmate in this classroom matches. Check the spelling or try their number.'
                    : 'Everyone else in this classroom is already in a team.'}
              </p>
            )}
            {results.map((c) => {
              const picked = chosenIds.has(c.id);
              return (
                <button key={c.id} type="button" onClick={() => add(c)} disabled={c.inTeam || picked}
                  className="flex min-h-14 w-full items-center gap-3 rounded-2xl bg-white/90 px-4 py-2.5 text-left ring-1 ring-[var(--checkin-line)] transition-transform enabled:active:scale-[0.98] disabled:opacity-55">
                  <span className="flex-1">
                    <span className="block text-[16px] font-bold">{c.name}</span>
                    <span className="font-mono text-xs text-[var(--checkin-muted)]">{c.phone}</span>
                  </span>
                  <span className={`text-sm font-extrabold ${c.inTeam || picked ? 'text-[var(--checkin-muted)]' : 'text-[var(--checkin-maroon)]'}`}>
                    {c.inTeam ? 'In a team' : picked ? 'Added' : '+ Add'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {error && <CheckinNotice action={<button type="button" onClick={load} className="checkin-link px-2 py-1 text-sm">Try again</button>}>{error}</CheckinNotice>}
      {confirmSmall && (
        <CheckinNotice>
          Teams are of {lead.teamSize}. You’ve added {chosen.length} teammate{chosen.length === 1 ? '' : 's'}. Add the rest, or continue if your team really is smaller.
        </CheckinNotice>
      )}
      <div className="mt-5 space-y-2 text-center">
        <CheckinButton type="button" onClick={next} disabled={!open}>
          {confirmSmall ? `Continue with ${chosen.length + 1} member${chosen.length ? 's' : ''}` : 'Continue to project details'}
        </CheckinButton>
        <button type="button" onClick={onBack} className="checkin-link px-2 py-2 text-sm">Not the lead? Go back</button>
      </div>
    </div>
  );
}

/**
 * "Is this really you?" The student who tapped a name enters the mobile number they checked in with,
 * so nobody can submit a project for a team they aren't on.
 */
function VerifyStep({ info, memberId, initialPhone, onBack, onVerify }: {
  info: TeamInfo;
  memberId: number;
  initialPhone: string;
  onBack: () => void;
  onVerify: (phone: string) => Promise<void>;
}) {
  const member = info.members.find((m) => m.id === memberId);
  const [phone, setPhone] = useState(initialPhone);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const digits = normalizePhone(phone);
    if (!digits) {
      setError('Enter a valid 10-digit mobile number, the one you used at check-in.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onVerify(digits);
    } catch (err) {
      const apiErr = err as ApiError;
      setError(apiErr.status === 0 ? 'No connection. Check your internet and try again.' : apiErr.message);
      setBusy(false);
    }
  };

  return (
    <div className="pb-4">
      <Header title={`Is this you, ${member?.name.split(' ')[0] ?? ''}?`}
        text="Enter the mobile number you used at check-in. Only members of this team can submit for it." />

      <div className="checkin-glass checkin-enter mt-5 p-4 text-left" style={{ '--i': 1 } as React.CSSProperties}>
        <p className="text-[13px] font-semibold text-[var(--checkin-muted)]">You’re submitting for the whole team</p>
        <p className="mt-0.5 text-[17px] font-extrabold">{info.team.name} · {info.team.room}</p>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {info.members.map((m) => (
            <li key={m.id} className={`rounded-full px-2.5 py-1 text-[13px] font-bold ${m.id === memberId
              ? 'bg-[var(--checkin-maroon)] text-white' : 'bg-white/90 ring-1 ring-[var(--checkin-line)]'}`}>
              {m.name}{m.id === memberId ? ' (you)' : ''}
            </li>
          ))}
        </ul>
      </div>

      <form onSubmit={submit} noValidate className="checkin-enter mt-5" style={{ '--i': 2 } as React.CSSProperties}>
        <CheckinField label="Your mobile number" prefix="+91" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={14}
          placeholder="98765 43210" value={phone} enterKeyHint="go" autoFocus={!initialPhone}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => { setPhone(typedPhone(e.target.value)); setError(null); }}
          error={error ?? undefined} hint={error ? undefined : digitsHint(phone) ?? 'The same number you entered when you got your seat.'} />
        <div className="mt-5 space-y-2 text-center">
          <CheckinButton type="submit" loading={busy} loadingLabel="Checking">Yes, it’s me · Continue</CheckinButton>
          <button type="button" onClick={onBack} disabled={busy} className="checkin-link px-2 py-2 text-sm">Not you? Choose another name</button>
        </div>
      </form>
    </div>
  );
}

/** The "one chance" rule, shown before a team starts and again on the form. */
function OneChance({ className = '' }: { className?: string }) {
  return (
    <div className={`checkin-enter rounded-2xl bg-amber-50 px-4 py-3.5 text-left ring-1 ring-amber-300 ${className}`}>
      <p className="text-[15px] font-extrabold text-amber-900">⚠ One chance only</p>
      <p className="mt-1 text-sm leading-relaxed text-amber-900">
        Each team can submit <b>once</b>. After you submit, it can’t be changed. Decide together, then let one person submit for the team.
      </p>
    </div>
  );
}

function TeamStep({ info, onPick, onNotMine }: { info: TeamInfo; onPick: (memberId: number) => void; onNotMine: () => void }) {
  const open = info.roomStatus === 'open';
  if (info.submission) {
    // Already submitted: show it, with no way to submit again.
    return (
      <div className="pb-4">
        <SubmittedHero info={info} title="Already submitted" />
        <p className="checkin-enter mx-auto mt-4 max-w-[32ch] text-center text-[15px] font-semibold leading-relaxed">
          Your team’s project is in. Each team submits once, so there’s nothing more to do. Good luck!
        </p>
        <SubmissionCard submission={info.submission} title="Your team’s submission" />
        <div className="mt-3 text-center">
          <button type="button" onClick={onNotMine} className="checkin-link px-2 py-2 text-sm">Not my team</button>
        </div>
      </div>
    );
  }
  return (
    <div className="pb-4">
      <Header title={`${info.team.name} · ${info.team.room}`}
        text={open ? 'Is this your team? Tap your own name. You’ll confirm it with your mobile number.' : undefined} />
      {open ? <Deadline deadline={info.deadline} /> : <CheckinNotice>{closedText(info.roomStatus)}</CheckinNotice>}
      {open && <OneChance className="mt-4" />}

      <div className="checkin-glass checkin-enter mt-4 p-4" style={{ '--i': 1 } as React.CSSProperties}>
        <h2 className="px-1 text-sm font-extrabold">{open ? 'Who’s submitting?' : 'Team members'}</h2>
        <div className="mt-3 space-y-2">
          {info.members.map((m) => (
            <button key={m.id} type="button" disabled={!open} onClick={() => onPick(m.id)}
              className="flex min-h-14 w-full items-center gap-3 rounded-2xl bg-white/90 px-4 py-3 text-left ring-1 ring-[var(--checkin-line)] transition-transform enabled:active:scale-[0.98] disabled:cursor-default">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--checkin-blush)] text-sm font-extrabold text-[var(--checkin-maroon)]">
                {info.team.teamNumber}{m.seat}
              </span>
              <span className="flex-1 text-[16px] font-bold">{m.name}</span>
              {open && <span aria-hidden className="text-lg text-[var(--checkin-maroon)]">→</span>}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-3 text-center">
        <button type="button" onClick={onNotMine} className="checkin-link px-2 py-2 text-sm">Not my team</button>
      </div>
    </div>
  );
}

function SubmissionCard({ submission, title }: { submission: Submission; title: string }) {
  return (
    <div className="checkin-glass checkin-enter mt-5 p-5 text-left">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-extrabold">{title}</h2>
        <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200">
          ✓ {submission.isLate ? 'Submitted late' : 'Submitted'}
        </span>
      </div>
      {submission.teamName && <p className="mt-3 text-sm font-bold text-[var(--checkin-muted)]">Team “{submission.teamName}”</p>}
      <p className={`${submission.teamName ? 'mt-1' : 'mt-3'} text-lg font-extrabold leading-snug`}>{submission.projectName}</p>
      <p className="mt-0.5 text-sm font-semibold text-[var(--checkin-maroon)]">{submission.theme}</p>
      <p className="mt-2 text-sm leading-relaxed text-[var(--checkin-muted)]">{submission.problemStatement}</p>
      <a href={submission.projectUrl} target="_blank" rel="noopener noreferrer"
        className="mt-3 block break-all rounded-xl bg-white/90 px-3 py-2 font-mono text-sm text-[var(--checkin-ink)] ring-1 ring-[var(--checkin-line)]">
        {submission.projectUrl}
      </a>
      <p className="mt-2 text-xs text-[var(--checkin-muted)]">
        {submission.submittedBy ? `By ${submission.submittedBy} · ` : ''}{clock(submission.updatedAt)}
      </p>
    </div>
  );
}

function TextArea({ label, value, onChange, error, hint, maxLength }: {
  label: string; value: string; onChange: (v: string) => void; error?: string; hint?: string; maxLength: number;
}) {
  const id = useId();
  return (
    <div className="text-left">
      <label htmlFor={id} className="mb-1.5 block pl-1 text-[13px] font-bold text-[var(--checkin-ink)]">{label}</label>
      <div className="checkin-field" data-invalid={Boolean(error) || undefined}>
        <textarea id={id} rows={4} value={value} maxLength={maxLength} onChange={(e) => onChange(e.target.value)}
          aria-invalid={Boolean(error) || undefined} aria-describedby={`${id}-msg`}
          className="resize-none px-4 py-3 text-[16px] font-semibold leading-relaxed" />
      </div>
      <p id={`${id}-msg`} className={`mt-1.5 pl-1 text-[13px] ${error ? 'font-semibold text-[var(--checkin-maroon)]' : 'text-[var(--checkin-muted)]'}`}>{error ?? hint}</p>
    </div>
  );
}

const CHECKS = [
  'We opened the link and it shows our published app (not the Lovable editor).',
  'The project name, theme and problem are correct.',
  'Our whole team agrees this is our final submission.',
];

/**
 * Two steps on one screen: fill in the details, then review everything and tick the final checks.
 * The answers stay in place when going back from the review, or when the link check fails.
 */
function FormStep({ info, memberId, extraRows = [], lockedTeamName, onBack, onSubmit, onAlreadySubmitted }: {
  info: TeamInfo;
  memberId: number;
  /** The team name was already given (college events by team name): don't ask for it again. */
  lockedTeamName?: string;
  /** More lines for the review, e.g. the members of a college team being formed. */
  extraRows?: [string, string][];
  onBack: () => void;
  onSubmit: (form: Form) => Promise<void>;
  onAlreadySubmitted: () => void;
}) {
  const [form, setForm] = useState<Form>({ teamName: lockedTeamName ?? '', projectName: '', theme: '', problemStatement: '', projectUrl: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof Form, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [checked, setChecked] = useState<boolean[]>(CHECKS.map(() => false));
  const [busy, setBusy] = useState(false);
  const member = info.members.find((m) => m.id === memberId);
  const set = (key: keyof Form) => (value: string) => {
    setForm({ ...form, [key]: value });
    if (errors[key]) setErrors({ ...errors, [key]: undefined });
  };
  // Question numbers: one fewer when the team name was asked on the screen before.
  const n = (i: number) => (lockedTeamName ? i - 1 : i);
  const url = form.projectUrl.trim();
  const linkHref = /^https?:\/\//i.test(url) ? url : `https://${url}`;

  const review = (e: React.FormEvent) => {
    e.preventDefault();
    const found: typeof errors = {};
    if (form.teamName.trim().length < 2) found.teamName = 'Enter your team’s name.';
    if (form.projectName.trim().length < 2) found.projectName = 'Enter your project’s name.';
    if (!form.theme) found.theme = 'Choose a theme.';
    if (form.problemStatement.trim().length < 15) found.problemStatement = 'Describe the problem in a sentence or two.';
    if (!url) found.projectUrl = 'Paste your published project link.';
    setErrors(found);
    if (Object.keys(found).length) return;
    setServerError(null);
    setChecked(CHECKS.map(() => false));
    setReviewing(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const submit = async () => {
    if (busy || !checked.every(Boolean)) return;
    setBusy(true);
    setServerError(null);
    try {
      await onSubmit({ ...form, teamName: form.teamName.trim(), projectName: form.projectName.trim(), problemStatement: form.problemStatement.trim(), projectUrl: url });
    } catch (err) {
      const apiErr = err as ApiError;
      setBusy(false);
      if (apiErr.code === 'ALREADY_SUBMITTED' || apiErr.code === 'TEAM_NAME_TAKEN') {
        if (lockedTeamName && apiErr.code === 'TEAM_NAME_TAKEN') { setServerError(apiErr.message); return; }
        return onAlreadySubmitted();
      }
      if (apiErr.code === 'INVALID_PROJECT_LINK') {
        // Back to the form with the link highlighted; nothing was saved.
        setReviewing(false);
        setErrors({ projectUrl: apiErr.message });
        return;
      }
      setServerError(apiErr.status === 0 ? 'No connection. Nothing was submitted yet, so you can try again.' : apiErr.message);
    }
  };

  if (reviewing) {
    const rows = ([
      lockedTeamName ? ['Hall', info.team.room] : ['Team', `${info.team.name} · ${info.team.room}`],
      ['Submitted by', member?.name ?? ''],
      ...extraRows,
      ['Team name', form.teamName.trim()],
      ['Project name', form.projectName.trim()],
      ['Theme', form.theme],
      ['Problem', form.problemStatement.trim()],
    ] as [string, string][]).filter(([, value]) => value);
    return (
      <div className="pb-4">
        <Header title="Check before you submit" text="This is final. Once you submit, your team can’t change it." />
        <Deadline deadline={info.deadline} />
        <div className="checkin-glass checkin-enter mt-4 p-5" style={{ '--i': 1 } as React.CSSProperties}>
          <dl className="divide-y divide-[var(--checkin-line)]">
            {rows.map(([label, value]) => (
              <div key={label} className="py-3 first:pt-0">
                <dt className="text-[13px] font-semibold text-[var(--checkin-muted)]">{label}</dt>
                <dd className="mt-0.5 break-words text-[16px] font-bold leading-snug">{value}</dd>
              </div>
            ))}
            <div className="pt-3">
              <dt className="text-[13px] font-semibold text-[var(--checkin-muted)]">Project link</dt>
              <dd className="mt-1 break-all font-mono text-[15px] font-semibold">{url}</dd>
              <a href={linkHref} target="_blank" rel="noopener noreferrer" className="checkin-ghost mt-3 min-h-12 gap-2 text-[15px]">
                Open the link to check it <span aria-hidden>↗</span>
              </a>
            </div>
          </dl>
        </div>

        <fieldset className="checkin-enter mt-4 space-y-2" style={{ '--i': 2 } as React.CSSProperties}>
          <legend className="mb-2 pl-1 text-[15px] font-extrabold">Tick all three to submit</legend>
          {CHECKS.map((text, i) => (
            <label key={text} className={`flex cursor-pointer items-start gap-3 rounded-2xl px-4 py-3.5 ring-1 transition-colors ${checked[i]
              ? 'bg-emerald-50 ring-emerald-400' : 'bg-white/85 ring-[var(--checkin-line)]'}`}>
              <input type="checkbox" checked={checked[i]} disabled={busy}
                onChange={(e) => setChecked(checked.map((c, j) => (j === i ? e.target.checked : c)))}
                className="mt-0.5 h-5 w-5 shrink-0 accent-emerald-600" />
              <span className="text-[15px] font-semibold leading-snug">{text}</span>
            </label>
          ))}
        </fieldset>

        {serverError && <CheckinNotice>{serverError}</CheckinNotice>}
        <div className="mt-5 space-y-2 text-center">
          <CheckinButton type="button" onClick={submit} loading={busy} loadingLabel="Submitting your project"
            disabled={!checked.every(Boolean)} className="disabled:opacity-50">
            Submit — final
          </CheckinButton>
          <button type="button" onClick={() => setReviewing(false)} disabled={busy} className="checkin-link px-2 py-2 text-sm">
            Go back and edit
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="pb-4">
      <Header title="Submit your project" text={`${info.team.name} · ${info.team.room}${member ? ` · submitting as ${member.name}` : ''}`} />
      <Deadline deadline={info.deadline} />
      <OneChance className="mt-4" />
      <form onSubmit={review} noValidate className="checkin-glass checkin-enter mt-4 space-y-5 p-5" style={{ '--i': 1 } as React.CSSProperties}>
        {!lockedTeamName && <CheckinField label="1. Team name" value={form.teamName} maxLength={60} error={errors.teamName}
          placeholder="e.g. Code Crusaders"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => set('teamName')(e.target.value)} autoCapitalize="words" enterKeyHint="next" />}

        <CheckinField label={`${n(2)}. Project name`} value={form.projectName} maxLength={80} error={errors.projectName}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => set('projectName')(e.target.value)} autoCapitalize="words" enterKeyHint="next" />

        <fieldset className="text-left">
          <legend className="mb-1.5 block pl-1 text-[13px] font-bold text-[var(--checkin-ink)]">{n(3)}. Theme</legend>
          <div className="space-y-2">
            {info.themes.map((theme) => (
              <label key={theme} className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl px-4 py-3 transition-colors ${form.theme === theme
                ? 'bg-[var(--checkin-blush)] ring-2 ring-[var(--checkin-maroon)]' : 'bg-white/85 ring-1 ring-[var(--checkin-line)]'}`}>
                <input type="radio" name="theme" value={theme} checked={form.theme === theme} onChange={() => set('theme')(theme)}
                  className="h-5 w-5 shrink-0 accent-[var(--checkin-maroon)]" />
                <span className="text-[16px] font-bold">{theme}</span>
              </label>
            ))}
          </div>
          {errors.theme && <p className="mt-1.5 pl-1 text-[13px] font-semibold text-[var(--checkin-maroon)]">{errors.theme}</p>}
        </fieldset>

        <TextArea label={`${n(4)}. What problem does it solve?`} value={form.problemStatement} onChange={set('problemStatement')} maxLength={600}
          error={errors.problemStatement} hint="Who has this problem, and how does your app help them?" />

        <CheckinField label={`${n(5)}. Published project link`} type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          placeholder="your-app.lovable.app" value={form.projectUrl} maxLength={500} error={errors.projectUrl}
          hint="In Lovable, click Publish and copy the link that ends in .lovable.app. Not the editor link."
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => set('projectUrl')(e.target.value)} enterKeyHint="done" />

        <div className="pt-1">
          <CheckinButton type="submit">Review before submitting</CheckinButton>
          <p className="mt-2 text-center text-xs text-[var(--checkin-muted)]">Nothing is sent yet. You’ll check everything on the next screen.</p>
        </div>
      </form>
      <div className="mt-3 text-center">
        <button type="button" onClick={onBack} className="checkin-link px-2 py-2 text-sm">Back</button>
      </div>
    </div>
  );
}

/** The big green card: an instructor walking past can see at a glance that the team has submitted. */
function SubmittedHero({ info, title }: { info: TeamInfo; title: string }) {
  return (
    <div className="checkin-enter mt-2 overflow-hidden rounded-[28px] bg-gradient-to-b from-emerald-600 to-emerald-700 px-6 py-8 text-center text-white shadow-[0_20px_44px_-20px_rgb(4_120_87/0.7)]">
      <div className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-white text-5xl font-black text-emerald-700 animate-seat-pop" aria-hidden>✓</div>
      <p className="mt-5 text-sm font-extrabold uppercase tracking-[0.2em] text-emerald-100">{title}</p>
      <h1 className="mt-2 text-[clamp(2.75rem,15vw,4rem)] font-black leading-none tracking-tight">{info.team.name}</h1>
      <p className="mt-2 text-xl font-bold text-emerald-50">{info.team.room}</p>
      {info.submission?.teamName && <p className="mt-4 break-words text-base font-bold text-emerald-50">Team “{info.submission.teamName}”</p>}
      {info.submission && <p className={`${info.submission.teamName ? 'mt-1' : 'mt-4'} break-words text-lg font-extrabold`}>“{info.submission.projectName}”</p>}
      {info.submission && (
        <p className="mt-1 text-sm font-semibold text-emerald-100">
          at {clock(info.submission.updatedAt)}{info.submission.isLate ? ' · marked late' : ''}
        </p>
      )}
    </div>
  );
}

function DoneStep({ info }: { info: TeamInfo }) {
  return (
    <div className="pb-4">
      <SubmittedHero info={info} title="Project submitted" />
      <p className="checkin-enter mx-auto mt-4 max-w-[32ch] text-center text-[15px] font-semibold leading-relaxed" style={{ '--i': 1 } as React.CSSProperties}>
        Show this screen to your instructor. This is your team’s final submission. The judges will review it, and the winners are announced in your room.
      </p>
      {info.submission && <SubmissionCard submission={info.submission} title="What we received" />}
    </div>
  );
}
