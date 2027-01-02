import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

/** Runs integrations/google-slides/Code.gs against pretend Google Slides and Drive, since Google's can't run here. */
const code = readFileSync(new URL('../../integrations/google-slides/Code.gs', import.meta.url), 'utf8');

interface Item { id: string; type: 'IMAGE' | 'SHAPE' | 'GROUP'; title: string; note: string; value: string; size: number; link: string | null; children: Item[] }
const item = (id: string, type: Item['type'], children: Item[] = []): Item => ({ id, type, title: '', note: '', value: 'old', size: 40, link: null, children });
const masterSlides = () => [
  [item('h2e492797af48176b_1_0', 'IMAGE'), item('g409f49c97af_3_1', 'SHAPE'), item('other', 'SHAPE')],
  [item('h65a2c3d81f4e67ae_1_0', 'IMAGE'), item('g3fb2f611add_0_298', 'SHAPE')],
  [item('g3fb36cd9752_69_3734', 'SHAPE'), item('h751ead9486d38bcb_2_15', 'SHAPE'), item('g1', 'GROUP', [item('h751ead9486d38bcb_2_18', 'SHAPE')])],
  [item('g3fb36cd9752_69_2165', 'SHAPE'), item('g2', 'GROUP', [item('g3fb36cd9752_69_2168', 'SHAPE')]), item('h7e4211c8aa4f1bb0_1_1', 'IMAGE')],
];

function world() {
  const props = new Map<string, string>();
  const decks = new Map<string, { name: string; slides: Item[][]; trashed: boolean }>([['MASTER', { name: 'Master', slides: masterSlides(), trashed: false }]]);
  const folders: string[] = [];
  const triggers: string[] = [];
  const alerts: string[] = [];
  const answers = ['https://site.test/', 'the-key'];
  const sent: any[] = [];
  const writes: string[] = [];
  const state = { jobs: [] as any[][], status: 200, message: '', selected: null as Item | null, breakWrites: false, copies: 0 };

  const wrap = (i: Item): any => ({
    getObjectId: () => i.id, getPageElementType: () => i.type, getTitle: () => i.title, setTitle: (t: string) => { i.title = t; },
    getDescription: () => i.note, setDescription: (t: string) => { i.note = t; },
    asGroup: () => ({ getChildren: () => i.children.map(wrap) }),
    asImage: () => ({ replace: (b: string) => { writes.push(i.id); i.value = b; i.title = ''; } }),
    asShape() { return this; },
    getText: () => ({
      setText: (t: string) => { if (state.breakWrites) throw new Error('Service error'); writes.push(i.id); i.value = t; },
      getTextStyle: () => ({ getFontSize: () => i.size, setFontSize: (n: number) => { i.size = n; }, setLinkUrl: (u: string) => { i.link = u; }, hasLink: () => i.link !== null, removeLink: () => { i.link = null; } }),
    }),
  });
  const flat = (id: string) => { const all = (list: Item[]): Item[] => list.flatMap((i) => [i, ...all(i.children)]); return all(decks.get(id)!.slides.flat()); };
  const deck = (id: string) => ({
    getId: () => id, getName: () => decks.get(id)!.name, saveAndClose: () => {},
    getSlides: () => decks.get(id)!.slides.map((s) => ({ getPageElements: () => s.map(wrap) })),
    getPageElementById: (e: string) => { const i = flat(id).find((x) => x.id === e); return i ? wrap(i) : null; },
    getSelection: () => ({ getPageElementRange: () => (state.selected ? { getPageElements: () => [wrap(state.selected!)] } : null) }),
  });
  const folder = (name: string): any => ({
    getId: () => name, isTrashed: () => false, createFolder: (n: string) => { folders.push(n); return folder(n); },
    getFoldersByName: (n: string) => ({ hasNext: () => folders.includes(n), next: () => folder(n) }),
  });
  const ui = {
    ButtonSet: { OK_CANCEL: 1 }, Button: { OK: 'ok' }, alert: (t: string) => { alerts.push(t); },
    prompt: () => { const text = answers.shift()!; return { getSelectedButton: () => 'ok', getResponseText: () => text }; },
  };
  const context = vm.createContext({
    SlidesApp: { getUi: () => ui, getActivePresentation: () => deck('MASTER'), openById: deck, PageElementType: { GROUP: 'GROUP', IMAGE: 'IMAGE', SHAPE: 'SHAPE' } },
    DriveApp: {
      getFileById: (id: string) => ({ isTrashed: () => decks.get(id)!.trashed, makeCopy: (name: string) => {
        const copy = `COPY${++state.copies}`;
        decks.set(copy, { name, trashed: false, slides: structuredClone(decks.get(id)!.slides) });
        return { getId: () => copy };
      } }),
      getFolderById: (id: string | null) => { if (!id) throw new Error('Invalid argument: id'); return folder(id); }, createFolder: folder,
    },
    PropertiesService: { getUserProperties: () => ({
      getProperty: (k: string) => props.get(k) ?? null, setProperty: (k: string, v: string) => props.set(k, v),
      setProperties: (o: Record<string, string>) => Object.entries(o).forEach(([k, v]) => props.set(k, v)), deleteProperty: (k: string) => props.delete(k) }) },
    LockService: { getUserLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: { newTrigger: (fn: string) => { const t = { timeBased: () => t, everyMinutes: () => t, create: () => { triggers.push(fn); } }; return t; },
      getProjectTriggers: () => triggers.map((t) => ({ getHandlerFunction: () => t })), deleteTrigger: () => { triggers.pop(); } },
    Utilities: { DigestAlgorithm: {}, Charset: {}, computeDigest: (_a: unknown, t: string) => t, base64Encode: (t: string) => t, base64Decode: (t: string) => t, newBlob: (t: string) => t },
    UrlFetchApp: { fetch: (url: string, o: { payload: string; headers: { Authorization: string } }) => {
      const body = JSON.parse(o.payload);
      sent.push({ url, auth: o.headers.Authorization, ...body });
      return { getHeaders: () => ({}), getResponseCode: () => state.status, getContentText: () => JSON.stringify(state.status === 200
        ? { jobs: body.connect ? [] : state.jobs.shift() ?? [], left: 0, nextCheckSeconds: 300 } : { message: state.message }) };
    } },
  });
  vm.runInContext(code, context);
  const find = (deckId: string, id: string) => flat(deckId).find((i) => i.id === id)!;
  return { run: (fn: string) => vm.runInContext(`${fn}()`, context), props, decks, folders, triggers, alerts, answers, sent, writes, state, find };
}

const job = (over: object = {}) => ({
  roomId: 7, copyNo: 1, deckId: null, version: 'v1', name: 'Bootcamp · 2027-01-03 · Hall 3', folder: 'Hyderabad · Bootcamp',
  images: { 'whatsapp-qr': 'WA', 'submission-qr': 'SUB' },
  texts: { 'room-name': 'AI Bootcamp · Hall 3', 'submission-label': 'Submission QR\nHall 3', 'active-champ': 'To be announced', 'runner-up': 'To be announced',
    'winner': 'To be announced', 'runner-up-link': 'Project link', 'winner-link': 'Project link' },
  ...over,
});
const WINNER = 'g3fb36cd9752_69_2165';
const WINNER_LINK = 'g3fb36cd9752_69_2168';

describe('the Google Slides script', () => {
  let w: ReturnType<typeof world>;
  beforeEach(() => { w = world(); w.run('setUp'); w.sent.length = 0; });

  it('marks the known places by itself and starts checking', () => {
    expect(w.triggers).toEqual(['checkForWork']);
    expect(w.find('MASTER', WINNER_LINK).title).toBe('bootcamp:winner-link');
    expect(w.alerts.at(-1)).toContain('Connected');
    expect(w.alerts.at(-1)).not.toContain('Not found');
  });

  it('copies the master for a new room, fills it in and leaves the master alone', () => {
    w.state.jobs = [[job()]];
    w.run('checkForWork');
    expect(w.decks.get('COPY1')!.name).toBe('Bootcamp · 2027-01-03 · Hall 3');
    expect(w.find('COPY1', 'h2e492797af48176b_1_0')).toMatchObject({ value: 'WA', title: 'bootcamp:whatsapp-qr' });
    expect(w.find('COPY1', 'g3fb2f611add_0_298').value).toBe('Submission QR\nHall 3');
    expect(w.find('COPY1', 'h7e4211c8aa4f1bb0_1_1').value).toBe('old'); // no feedback link: the master's own picture
    expect(w.find('MASTER', WINNER).value).toBe('old');
    expect(w.sent[1]).toMatchObject({ url: 'https://site.test/api/slides/sync', auth: 'Bearer the-key', master: { id: 'MASTER' } });
    expect(w.sent[1].results).toEqual([{ roomId: 7, copyNo: 1, version: 'v1', done: true, deckId: 'COPY1' }]);
    // Quiet until the time the platform asked for.
    w.run('checkForWork');
    expect(w.sent).toHaveLength(2);
  });

  it('later changes only what is different, in the same slides, and shrinks long names', () => {
    w.state.jobs = [[job()]];
    w.run('checkForWork');
    w.writes.length = 0;
    const url = 'https://team.example/app';
    const name = 'The Extremely Ambitious Innovators';
    w.state.jobs = [[job({ deckId: 'COPY1', version: 'v2', texts: { ...job().texts, 'winner': `Team 4\n${name}`, 'winner-link': url } })]];
    w.run('updateNow');
    expect(w.writes).toEqual([WINNER, WINNER_LINK]);
    expect(w.find('COPY1', WINNER).size).toBe(30);
    expect(w.find('COPY1', WINNER_LINK).link).toBe(url);
    expect(w.alerts.at(-1)).toBe('1 room(s) updated.');
    // Back to a short name: the designer's size again, and the old link is gone.
    w.state.jobs = [[job({ deckId: 'COPY1', version: 'v3' })]];
    w.run('updateNow');
    expect(w.find('COPY1', WINNER).size).toBe(40);
    expect(w.find('COPY1', WINNER_LINK).link).toBeNull();
    expect(w.state.copies).toBe(1);
  });

  it('never makes a second copy when filling in the first one failed', () => {
    w.state.breakWrites = true;
    w.state.jobs = [[job()]];
    w.run('updateNow');
    expect(w.sent.at(-1).results[0]).toMatchObject({ done: false, deckId: 'COPY1', problem: 'Service error' });
    expect(w.alerts.at(-1)).toContain('Nothing was updated.');
    w.state.breakWrites = false;
    w.state.jobs = [[job()]];
    w.run('updateNow');
    expect(w.state.copies).toBe(1);
    expect(w.find('COPY1', WINNER).value).toBe('To be announced');
    // A new copy asked for on the platform is a new copy.
    w.state.jobs = [[job({ copyNo: 2 })]];
    w.run('updateNow');
    expect(w.state.copies).toBe(2);
  });

  it('says so when the slides are in the bin, or a place is not in the deck', () => {
    w.state.jobs = [[job()]];
    w.run('updateNow');
    w.decks.get('COPY1')!.trashed = true;
    w.state.jobs = [[job({ deckId: 'COPY1', version: 'v2' })]];
    w.run('updateNow');
    expect(w.sent.at(-1).results[0].problem).toContain('Drive bin');
    const deck = w.decks.get('COPY1')!;
    deck.trashed = false;
    deck.slides = deck.slides.slice(0, 3);
    w.state.jobs = [[job({ deckId: 'COPY1', version: 'v2' })]];
    w.run('updateNow');
    expect(w.sent.at(-1).results[0]).toMatchObject({ done: true, problem: 'Not found in the slides: Winning team, Winning project link.' });
  });

  it('marks another picture by hand, and refuses a text box as a picture', () => {
    w.state.selected = w.find('MASTER', 'other');
    w.answers.push('1');
    w.run('markSelected');
    expect(w.alerts.at(-1)).toContain('must be a picture');
    w.answers.push('8');
    w.run('markSelected');
    expect(JSON.parse(w.props.get('marks:MASTER')!).winner).toEqual(['other', WINNER]);
  });

  it('waits five minutes after the platform refuses', () => {
    Object.assign(w.state, { status: 409, message: 'Another deck is connected now.' });
    expect(() => w.run('updateNow')).toThrow('Another deck');
    w.run('checkForWork');
    expect(w.sent).toHaveLength(1);
  });
});
