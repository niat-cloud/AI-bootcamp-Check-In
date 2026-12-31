/**
 * Loads an exported registrations sheet (.tsv, .csv or .xlsx) into the registrations table.
 *
 *   npm run registrations:load -- "C:/path/Total Registration.tsv"            only checks the file and prints a report
 *   npm run registrations:load -- "C:/path/Total Registration.tsv" --write    saves it to DATABASE_URL
 *
 * Writing to a database that isn't on this computer also needs ALLOW_REMOTE_LOAD=1, so it is never an accident.
 * Loading the same file twice changes nothing. Prints counts and row numbers only, never names or numbers.
 */
import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { pool } from '../db/pool.js';
import { cityBook, cityLabel } from '../lib/cities.js';
import { mapHeadings, type RawRegistration } from '../lib/registrationRow.js';
import { checkRows, ingest } from '../services/registrations.js';

function readGrid(file: string): string[][] {
  const data = readFileSync(file);
  // raw: keep "10/4/2026" and phone numbers exactly as written instead of guessing dates and numbers.
  const book = /\.(tsv|csv|txt)$/i.test(file)
    ? XLSX.read(data.toString('utf8').replace(/^\uFEFF/, ''), { type: 'string', raw: true, ...(/\.csv$/i.test(file) ? {} : { FS: '\t' }) })
    : XLSX.read(data);
  const grid = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], { header: 1, raw: false, defval: '', blankrows: true });
  return grid.map((r) => r.map((c) => String(c ?? '')));
}

async function main() {
  const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
  const write = process.argv.includes('--write');
  if (!file) throw new Error('Give the file to load: npm run registrations:load -- "path/to/file.tsv" [--write]');

  const [headers, ...body] = readGrid(file);
  const { columns, missing } = mapHeadings(headers ?? []);
  if (missing.length) throw new Error(`The file is missing these columns: ${missing.join(', ')}`);
  const rows = body
    .map((cells, i) => ({ row: i + 2, data: Object.fromEntries([...columns].map(([f, c]) => [f, cells[c]])) as RawRegistration }))
    .filter((r) => r.data.name || r.data.phone);

  const { bookings, rejected } = checkRows(rows, cityBook([], []));
  const tally = (values: string[]) => Object.entries(values.reduce<Record<string, number>>((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {}))
    .sort((a, b) => b[1] - a[1]);
  console.log(`Rows in the file:        ${rows.length}`);
  console.log(`Registrations to save:   ${bookings.length}  (${new Set(bookings.map((b) => b.phone)).size} different people)`);
  console.log(`Same person, same slot:  ${rows.length - bookings.length - rejected.length} merged`);
  console.log(`Can't be used:           ${rejected.length}${rejected.length ? `  (${rejected.slice(0, 20).map((r) => `row ${r.row}: ${r.reason}`).join('; ')})` : ''}`);
  console.log('\nPeople by city:');
  for (const [city, n] of tally([...new Map(bookings.map((b) => [`${b.phone}|${b.city}`, b.city ? cityLabel(b.city) : '(needs a city)'])).values()])) {
    console.log(`  ${city.padEnd(18)} ${n}`);
  }

  if (!write) {
    console.log('\nNothing was saved. Add --write to save.');
    return;
  }
  const host = new URL(process.env.DATABASE_URL ?? '').hostname;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host) && process.env.ALLOW_REMOTE_LOAD !== '1') {
    throw new Error(`DATABASE_URL points at ${host}, not this computer. Set ALLOW_REMOTE_LOAD=1 if you mean to load the live database.`);
  }
  const total = { added: 0, updated: 0, unchanged: 0 };
  for (let i = 0; i < rows.length; i += 1000) {
    const r = await ingest(rows.slice(i, i + 1000), 'file', i + 1000 >= rows.length);
    total.added += r.added; total.updated += r.updated; total.unchanged += r.unchanged;
  }
  console.log(`\nSaved to ${host}: ${total.added} added, ${total.updated} updated, ${total.unchanged} already there.`);
}

main()
  .catch((err) => { console.error((err as Error).message); process.exitCode = 1; })
  .finally(() => pool.end());
