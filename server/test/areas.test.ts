import { describe, expect, it } from 'vitest';
import { areaOf, areasOf, OUTSIDE, zonesOf } from '../src/lib/areas.js';

const hyd = (t: string) => areaOf(t, 'hyderabad')?.area ?? null;
const blr = (t: string) => areaOf(t, 'bengaluru')?.area ?? null;

describe('areaOf', () => {
  it('reads misspellings, spacing and initials', () => {
    const cases: Record<string, string> = {
      'Dilshuknagar': 'Dilsukhnagar', 'dhilshuknagar hyd': 'Dilsukhnagar', 'dilsuknagar': 'Dilsukhnagar', 'kukatapally': 'Kukatpally', 'mehidhipatnam': 'Mehdipatnam',
      'bagh lingampally': 'Baghlingampally', 'chanda nagar': 'Chandanagar', 'Chandhanagar': 'Chandanagar', 'S.R. Nagar': 'SR Nagar', 'srnagar': 'SR Nagar', 'sr nager': 'SR Nagar',
      'hubsiguda': 'Habsiguda', 'Taranaka': 'Tarnaka', 'yousfguda': 'Yousufguda', 'himayath nagar': 'Himayatnagar', 'narayana guda': 'Narayanguda', 'gatkeshar': 'Ghatkesar',
      'gajulramaram': 'Gajularamaram', 'hafizpet': 'Hafeezpet', 'secundrabad': 'Secunderabad', 'mallkajgiri': 'Malkajgiri', 'boddupal': 'Boduppal', 'madapur': 'Madhapur',
      'punjagutta': 'Punjagutta', 'trirumalagiri': 'Tirumalagiri', 'langerhouse laxmi nagar': 'Langer House', 'hitech city': 'Hitec City',
    };
    for (const [text, area] of Object.entries(cases)) expect([text, hyd(text)]).toEqual([text, area]);
    for (const [text, area] of Object.entries({ malleswaram: 'Malleshwaram', yeswanthpur: 'Yeshwanthpur', 'r t nagar': 'RT Nagar', yalanka: 'Yelahanka', '8th mail': '8th Mile', 'peenya 2nd stage': 'Peenya', 'jalahalli village': 'Jalahalli', 'hennur cross': 'Hennur' })) {
      expect([text, blr(text)]).toEqual([text, area]);
    }
  });

  it('finds the place inside a longer text', () => {
    expect(hyd('Mehdipatnam , Hyd , Telangana')).toBe('Mehdipatnam');
    expect(hyd('Sri Chaitanya college Kukatpally')).toBe('Kukatpally');
    expect(hyd('Balapur X road opposite petrol pump')).toBe('Balapur');
    expect(hyd('Champapet, Ranga Reddy district')).toBe('Champapet');
    expect(hyd('Flat 12, 500072')).toBe('Kukatpally');
  });

  it('keeps SR Nagar and Saroornagar apart', () => {
    expect(hyd('Saroornagar, NTR Nagar')).toBe('Saroornagar');
    expect(hyd('sr nagar')).toBe('SR Nagar');
    expect(hyd('Srinagar colony')).toBe('Srinagar Colony');
    expect(hyd('Pedda Amberpet')).toBe('Pedda Amberpet');
  });

  it('prefers the narrower name, and gives up when two zones are named', () => {
    expect(hyd('Tarnaka, Secunderabad')).toBe('Tarnaka');
    expect(hyd('New Nallakunta Baghlingampally')).toBe('Nallakunta');
    expect(hyd('Kukatpally or Dilsukhnagar')).toBeNull();
  });

  it('says nothing for the city alone, non-places, shared names and cities without areas', () => {
    for (const t of ['', 'Hyderabad', 'hyd', 'yes', 'college', 'Apple', 'Narayana Junior College', 'Sri Chaitanya', 'Ranga Reddy', 'Telangana', 'Hyderguda', 'RK Puram', 'Balaji Nagar', 'main road', 'near temple', '999999']) {
      expect([t, hyd(t)]).toEqual([t, null]);
    }
    for (const t of ['Bengaluru', 'Bangalore Urban', 'Banglore', 'opp RV college', 'Karnataka']) expect([t, blr(t)]).toEqual([t, null]);
    expect(areaOf('Benz Circle', 'vijayawada')).toBeNull();
    expect(areaOf(null, 'hyderabad')).toBeNull();
  });

  it('keeps other towns out of the zones', () => {
    expect(areaOf('Bhongir near by hospital', 'hyderabad')?.zone).toBe(OUTSIDE);
    expect(areasOf('hyderabad').some((a) => a.area === 'Bhongir')).toBe(false);
  });

  it('finds every listed area by its own name, in its own zone', () => {
    for (const city of ['hyderabad', 'bengaluru']) {
      expect(zonesOf(city).length).toBeGreaterThan(5);
      for (const a of areasOf(city)) expect(areaOf(a.area, city)).toEqual(a);
    }
  });
});
