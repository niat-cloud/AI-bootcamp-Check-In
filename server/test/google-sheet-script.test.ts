import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

/** Runs integrations/google-sheet/Code.gs against a pretend spreadsheet, since Google's can't run here. */
const code = readFileSync(new URL('../../integrations/google-sheet/Code.gs', import.meta.url), 'utf8');

interface Sent { url: string; auth: string; body: { headers: string[]; rows: string[][]; firstRow: number; reconcile?: boolean } }

function world() {
  const props = new Map<string, string>();
  const sent: Sent[] = [];
  const triggers: string[] = [];
  const alerts: string[] = [];
  const answers = ['https://site.test/', 'the-key'];
  const state = { status: 200, rejected: [] as { row: number; reason: string }[], message: '', moved: '' };

  const makeSheet = (name: string, id: number, grid: unknown[][]) => ({
    grid, getName: () => name, getSheetId: () => id,
    getLastRow: () => grid.length, getLastColumn: () => Math.max(0, ...grid.map((r) => r.length)),
    getRange: (row: number, col: number, rows: number, cols: number) => {
      if (rows < 1 || cols < 1) throw new Error('The number of rows in the range must be at least 1.');
      const read = () => Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => grid[row - 1 + r]?.[col - 1 + c] ?? ''));
      return {
        getValues: read, getDisplayValues: () => read().map((r) => r.map(String)),
        setValues: (v: unknown[][]) => v.forEach((r, i) => { grid[row - 1 + i] = r; }),
      };
    },
    clearContents: () => { grid.length = 0; }, appendRow: (r: unknown[]) => { grid.push(r); },
  });
  const main = makeSheet('Form', 77, [['Timestamp', 'Your Name', 'Your Mobile Number', 'School/College Location', 'Slot']]);
  const sheets = [main];
  const book = {
    getSheets: () => sheets, getSheetByName: (n: string) => sheets.find((s) => s.getName() === n) ?? null,
    insertSheet: (n: string) => { const s = makeSheet(n, 99, []); sheets.push(s); return s; }, getNumSheets: () => sheets.length,
  };
  const ui = {
    ButtonSet: { OK_CANCEL: 1 }, Button: { OK: 'ok' }, alert: (...a: string[]) => { alerts.push(a[a.length > 1 ? 1 : 0]); return 'ok'; },
    prompt: () => { const text = answers.shift()!; return { getSelectedButton: () => 'ok', getResponseText: () => text }; },
  };
  const trigger = (fn: string) => { const t = { timeBased: () => t, everyMinutes: () => t, everyDays: () => t, atHour: () => t, create: () => { triggers.push(fn); } }; return t; };
  const context = vm.createContext({
    SpreadsheetApp: { getUi: () => ui, getActive: () => book, getActiveSheet: () => main },
    PropertiesService: { getDocumentProperties: () => ({
      getProperty: (k: string) => props.get(k) ?? null, setProperty: (k: string, v: string) => props.set(k, v),
      setProperties: (o: Record<string, string>) => Object.entries(o).forEach(([k, v]) => props.set(k, v)), deleteProperty: (k: string) => props.delete(k) }) },
    LockService: { getDocumentLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: { newTrigger: trigger, getProjectTriggers: () => triggers.map((t) => ({ getHandlerFunction: () => t })),
      deleteTrigger: (t: { getHandlerFunction: () => string }) => { triggers.splice(triggers.indexOf(t.getHandlerFunction()), 1); } },
    Utilities: { DigestAlgorithm: {}, Charset: {}, computeDigest: (_a: unknown, text: string) => text, base64Encode: (t: string) => t },
    UrlFetchApp: { fetch: (url: string, o: { payload: string; headers: { Authorization: string } }) => {
      const body = JSON.parse(o.payload) as Sent['body'];
      sent.push({ url, auth: o.headers.Authorization, body });
      const rejected = state.rejected.filter((r) => r.row >= body.firstRow && r.row < body.firstRow + body.rows.length);
      return { getHeaders: () => (state.moved ? { Location: state.moved } : {}), getResponseCode: () => state.status, getContentText: () => JSON.stringify(state.status === 200
        ? { received: body.rows.length, added: body.rows.length, updated: 0, needsCity: 0, rejected } : { message: state.message }) };
    } },
  });
  vm.runInContext(code, context);
  const add = (n: number) => { for (let i = 0; i < n; i++) main.grid.push(['12/31/2026 10:00:00', `P${main.grid.length + 1}`, '9000000000', 'Hyderabad', 'Sunday, 3rd January, 2027']); };
  return { run: (fn: string) => vm.runInContext(`${fn}()`, context), add, main, sheets, sent, triggers, alerts, props, state };
}

describe('the Google Sheet script', () => {
  let w: ReturnType<typeof world>;
  beforeEach(() => { w = world(); w.add(1200); });

  it('sends the whole sheet once at set-up, in batches, then runs every minute and nightly', () => {
    w.run('setUp');
    expect(w.sent.map((s) => [s.body.firstRow, s.body.rows.length, s.body.reconcile])).toEqual([[2, 500, false], [502, 500, false], [1002, 200, true]]);
    expect(w.sent[0]).toMatchObject({ url: 'https://site.test/api/registrations/sync', auth: 'Bearer the-key' });
    expect(w.triggers).toEqual(['sendNewRows', 'sendEverything']);
    expect(w.alerts.at(-1)).toContain('1200 rows sent');
  });

  it('sends only the end of the sheet when someone registers, and nothing when nobody did', () => {
    w.run('setUp');
    w.sent.length = 0;
    w.run('sendNewRows');
    expect(w.sent).toEqual([]);
    w.add(2);
    w.run('sendNewRows');
    expect(w.sent).toHaveLength(1);
    const { firstRow, rows } = w.sent[0].body;
    expect(firstRow + rows.length - 1).toBe(1203);
    expect(rows.length).toBe(27);
    expect(rows.at(-1)![1]).toBe('P1203');
    // Quiet for a while: a short hello, so the platform can tell "nothing new" from "stopped".
    w.props.set('lastContact', '0');
    w.run('sendNewRows');
    expect(w.sent.at(-1)!.body.rows).toEqual([]);
  });

  it('stops at an old address that redirects, and names the new one', () => {
    w.state.moved = 'https://new.test/api/registrations/sync';
    expect(() => w.run('setUp')).toThrow('Run Set up again with https://new.test');
    expect(w.triggers).toEqual([]);
  });

  it('keeps unsent registrations for the next minute when the platform is down', () => {
    w.run('setUp');
    w.add(1);
    Object.assign(w.state, { status: 503, message: 'Busy' });
    expect(() => w.run('sendNewRows')).toThrow('Busy');
    w.state.status = 200;
    w.sent.length = 0;
    w.run('sendNewRows');
    expect(w.sent[0].body.rows.at(-1)![1]).toBe('P1202');
  });

  it('survives deleted rows and lists problems in their own tab, leaving the registrations untouched', () => {
    w.state.rejected = [{ row: 600, reason: 'Invalid mobile number' }];
    w.run('setUp');
    const before = JSON.stringify(w.main.grid);
    const errors = w.sheets.find((s) => s.getName() === 'Sync errors')!;
    expect(errors.grid.slice(1).map((r) => r.slice(0, 2))).toEqual([[600, 'Invalid mobile number']]);
    expect(JSON.stringify(w.main.grid)).toBe(before);
    w.main.grid.length = 1000;
    w.sent.length = 0;
    w.run('sendNewRows');
    expect(w.sent[0].body.firstRow + w.sent[0].body.rows.length - 1).toBe(1000);
    w.state.rejected = [];
    w.run('sendEverything');
    expect(errors.grid).toHaveLength(1);
  });
});
