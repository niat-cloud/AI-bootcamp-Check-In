import { describe, expect, it } from 'vitest';
import { collegeKey, groupColleges } from '../src/lib/colleges.js';

describe('college names', () => {
  it('sees one college in its many spellings', () => {
    for (const name of ['Narayana Junior College', 'narayan jr clg', 'NARAYANA', 'Naryana jr.college', 'Narayana Kukatpally']) expect(collegeKey(name)).toBe('narayana');
    for (const name of ['Sri Chaitanya Jr Kalasala', 'sree chaithanya college', 'Sri chaitanya DD colony']) expect(collegeKey(name)).toBe('sri chaitanya');
    for (const name of ['SR Junior College', 's.r. college', 'S R jr clg']) expect(collegeKey(name)).toBe('sr');
  });

  it('keeps different colleges apart', () => {
    const keys = ['Sri Chaitanya', 'Sri Chaitanya Bharathi', 'New Chaitanya', 'Sri Gayatri', 'SR Gayatri', 'Narayana', 'Narayanan'].map(collegeKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(collegeKey('  .. ')).toBe('');
  });

  it('adds the spellings up under the most common one', () => {
    const rows = [['narayana jr clg', 5, 2], ['Narayan College', 3, 1], ['NRI jr college', 4, 4], ['', 9, 9]] as const;
    expect(groupColleges(rows.map(([college, registered, attended]) => ({ college, count: { registered, attended } })))).toEqual([
      { name: 'Narayana Junior College', registered: 8, attended: 3, spellings: 2 },
      { name: 'NRI Junior College', registered: 4, attended: 4, spellings: 1 },
    ]);
  });
});
