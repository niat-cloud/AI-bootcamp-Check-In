import { describe, expect, it } from 'vitest';
import { cityBook, locationCity, resolveCity } from '../src/lib/cities.js';
import { classFrom, mapHeadings, parseSlot, parseTimestamp, readRegistration } from '../src/lib/registrationRow.js';

const HEADERS = ['Timestamp', 'Your Name', 'Your Mobile Number', 'College Name  (Please mention full name of School/College)',
  'School/College Location', 'College Address', 'Standard', 'Educational Stream', 'Slot', 'Source', 'Medium', 'Campaign',
  'Invite Code', 'URL Link', 'Bootcamp ID', 'Column 13', 'Column 14'];
const book = cityBook([{ name: 'Hyderabad', city: 'Hyderabad' }, { name: 'Warangal Campus', city: 'Warangal' }], [{ alias: 'kphb', city: 'hyderabad' }]);

describe('reading the registrations sheet', () => {
  it('finds every column of the real sheet, wherever it sits', () => {
    const { columns, missing } = mapHeadings(HEADERS);
    expect(missing).toEqual([]);
    expect(Object.fromEntries(columns)).toEqual({ registeredAt: 0, name: 1, phone: 2, college: 3, city: 4, address: 5, standard: 6,
      stream: 7, slot: 8, source: 9, medium: 10, campaign: 11, inviteCode: 12, url: 13, bootcampId: 14 });
    expect(mapHeadings([...HEADERS].reverse()).columns.get('phone')).toBe(14);
  });

  it('names the headings that are missing', () => {
    expect(mapHeadings(HEADERS.filter((h) => h !== 'Slot')).missing).toEqual(['Slot']);
  });

  it('reads slots and Indian timestamps', () => {
    expect(parseSlot('Sunday, 3rd January, 2027')).toBe('2027-01-03');
    expect(parseSlot('Sunday, 22nd November, 2026')).toBe('2026-11-22');
    expect(parseSlot('31st February, 2026')).toBeNull();
    expect(parseSlot('')).toBeNull();
    expect(parseTimestamp('12/31/2026 13:44:31')).toBe('2026-12-31T13:44:31+05:30');
    expect(parseTimestamp('9/5/2026 9:04:05')).toBe('2026-09-05T09:04:05+05:30');
    expect(parseTimestamp('soon')).toBeNull();
    // The sheet mixes both orders; the slot tells which one a row uses.
    expect(parseTimestamp('1/12/2026 10:00:00', '2026-12-13')).toBe('2026-12-01T10:00:00+05:30');
    expect(parseTimestamp('12/1/2026 10:00:00', '2026-12-13')).toBe('2026-12-01T10:00:00+05:30');
    expect(parseTimestamp('1/2/2027 10:00:00', '2027-01-03')).toBe('2027-01-02T10:00:00+05:30');
    expect(parseTimestamp('27/12/2026 10:00:00', '2027-01-03')).toBe('2026-12-27T10:00:00+05:30');
    expect(parseTimestamp('1/12/2026 10:00:00')).toBe('2026-01-12T10:00:00+05:30');
  });

  it('words the class as the check-in page does', () => {
    const std = 'Studying Intermediate 2nd year / 12th standard';
    expect(classFrom(std, 'MPC / PCM (Maths Background)')).toBe('Class 12 · PCM / MPC');
    expect(classFrom(std, 'PCBM (Maths + Biology Background)')).toBe('Class 12 · PCMB');
    expect(classFrom(std, 'PCM + CS (Maths + Computer Science)')).toBe('Class 12 · PCM + CS');
    expect(classFrom(std, 'BiPC / PCB (Biology Background)')).toBe('Class 12 · Biology');
    expect(classFrom('Studying Intermediate 1st year / 11th standard', 'Commerce')).toBe('Class 11 · Commerce');
    expect(classFrom('Other', 'Other')).toBeNull();
  });

  it('says why a row cannot be used', () => {
    expect(readRegistration({ name: 'A', phone: '12345' }, book)).toEqual({ error: 'Invalid mobile number' });
    expect(readRegistration({ phone: '9876543210' }, book)).toEqual({ error: 'Missing name' });
  });
});

describe('which city a registration belongs to', () => {
  it('recognises spellings, admin aliases and a city inside a longer text', () => {
    for (const text of ['Hyderabad', ' HYDERABAD.', 'hyd', 'kphb', 'Mehdipatnam, Hyd, Telangana']) {
      expect(resolveCity(text, '2027-01-03', null, book)).toBe('hyderabad');
    }
    expect(resolveCity('Bangalore', '2027-01-03', null, book)).toBe('bengaluru');
    expect(resolveCity('Vizag', null, null, book)).toBe('visakhapatnam');
    expect(resolveCity('warangal', '2027-01-03', null, book)).toBe('warangal');
  });

  it('reads an area or a blank as Hyderabad only while events ran there alone', () => {
    expect(resolveCity('Kukatpally', '2026-10-04', null, book)).toBe('hyderabad');
    expect(resolveCity('', '2026-09-06', null, book)).toBe('hyderabad');
    expect(resolveCity('', null, '2026-08-20', book)).toBe('hyderabad');
    expect(resolveCity('Bengaluru', '2026-10-18', null, book)).toBe('bengaluru');
    expect(resolveCity('Kukatpally', '2026-11-01', null, book)).toBeNull();
    expect(resolveCity('', null, null, book)).toBeNull();
  });

  it('never guesses between two cities', () => {
    expect(resolveCity('Hyderabad or Vijayawada', '2027-01-03', null, book)).toBeNull();
  });

  it('gives every campus of a city that city’s registrations', () => {
    expect(locationCity({ name: 'Hyderabad – Madhapur', city: '' })).toBe('hyderabad');
    expect(locationCity({ name: 'Main campus', city: 'Bangalore' })).toBe('bengaluru');
    expect(locationCity({ name: 'Warangal', city: '' })).toBe('warangal');
  });
});
