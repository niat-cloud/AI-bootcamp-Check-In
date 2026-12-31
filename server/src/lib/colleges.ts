/**
 * Students type their college freely, so one college arrives in dozens of spellings ("Narayana Jr Clg",
 * "narayan junior college"). This groups the spellings; the most common one becomes the name shown.
 */

/** Words that say what kind of place it is, not which one. */
const GENERIC = new Set(`junior jr jnr juniour junor college colleges clg clgs collage collge colege colleg coll colg cllg kalasala kalashala kalasa
  kalasalaa kalsala kalashaala kalasalai school schools high hr sec secondary higher senior institute institution institutions educational
  education pu puc p u pre university universty independent composite the of for and boys girls co ed degree`.split(/\s+/));

const SPELLINGS: [RegExp, string][] = [
  [/^(sree|shree|shri|shr[iy]|sr[ey]e?|srii)$/, 'sri'],
  [/^ch[aeiy]{1,2}th?[aei]*n+[aeiy]*$/, 'chaitanya'],
  [/^nar+[ae]*y[ae]*n+[ae]*$/, 'narayana'],
  [/^mang[ae]?l[oa]re?$/, 'mangalore'],
  [/^gay[ae]?th?ri$/, 'gayatri'],
  [/^va[sh]+i[sh]+t+h?a$/, 'vasishta'],
  [/^bh?arath?[iy]$/, 'bharathi'],
  [/^sh?es[ha]*dripuram$/, 'seshadripuram'],
];

/** Chains whose campus is often typed after the name ("Narayana Kukatpally"). Bharathi is a college of its own. */
const CHAINS = [/^narayana(?= )/, /^sri chaitanya(?= (?!bharathi))/];

/** Shown in capitals: initials that also look like words, besides short words without a vowel (SR, RJS). */
const INITIALS = new Set(['nri', 'pes', 'mes', 'kle', 'bel', 'ams', 'acs', 'pu', 'iit', 'dav', 'reva']);
const SHORT_FORMS: Record<string, string> = { jr: 'Junior', clg: 'College', collge: 'College', collage: 'College', st: 'St', dr: 'Dr' };

/** The same key for every spelling of one college; '' when nothing usable was typed. */
export function collegeKey(raw: string): string {
  const words = raw.toLowerCase().normalize('NFKD').replace(/[.'’`]/g, ' ').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  // "s r", "s.r." and "sr" are the same initials.
  const joined: string[] = [];
  let initials = '';
  for (const w of [...words, '']) {
    if (w.length === 1 && /[a-z]/.test(w)) { initials += w; continue; }
    if (initials) joined.push(initials);
    initials = '';
    if (w) joined.push(w);
  }
  const all = joined.map((w) => SPELLINGS.find(([pattern]) => pattern.test(w))?.[1] ?? w);
  const own = all.filter((w) => !GENERIC.has(w));
  // "Junior College" alone names nothing, but "Pre University College" typed by many is still better shown than lost.
  const key = (own.length ? own : all).join(' ');
  return CHAINS.map((c) => key.match(c)?.[0]).find(Boolean) ?? key;
}

export type CollegeGroup<C> = C & { name: string; spellings: number };

/** Adds up the spellings of each college, count by count. Rows without a college are left out. */
export function groupColleges<C extends { registered: number; attended: number }>(rows: { college: string; count: C }[]): CollegeGroup<C>[] {
  const groups = new Map<string, { count: Record<string, number>; names: Map<string, number> }>();
  for (const { college, count } of rows) {
    const key = collegeKey(college);
    if (!key) continue;
    const g = groups.get(key) ?? { count: {}, names: new Map<string, number>() };
    for (const [k, v] of Object.entries(count)) g.count[k] = (g.count[k] ?? 0) + (v as number);
    const name = college.replace(/\s+/g, ' ').trim();
    g.names.set(name, (g.names.get(name) ?? 0) + count.registered);
    groups.set(key, g);
  }
  return [...groups.values()].map(({ names, count }) => {
    const [name] = [...names].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0];
    return { ...(count as unknown as C), name: tidy(name), spellings: names.size };
  }).sort((x, y) => y.registered - x.registered || y.attended - x.attended || x.name.localeCompare(y.name));
}

/** "sr jr clg" → "SR Junior College", "NARAYANA college" → "Narayana College". */
const tidy = (name: string) => name.toLowerCase().split(' ').map((w) =>
  SHORT_FORMS[w] ?? (INITIALS.has(w) || /^[b-df-hj-np-tv-z]{2,4}$/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
