/**
 * Which city a registration belongs to. The form's "School/College Location" is mostly a clean city name,
 * but early sign-ups typed an area ("Kukatpally") or nothing at all.
 */

/** Cities the bootcamp has run in, recognised even before they are added under Admin → Locations. */
const KNOWN_CITIES = ['hyderabad', 'bengaluru', 'visakhapatnam', 'vijayawada', 'guntur', 'tirupati', 'delhi'];

const STATES: Record<string, string> = {
  hyderabad: 'Telangana', bengaluru: 'Karnataka', visakhapatnam: 'Andhra Pradesh', vijayawada: 'Andhra Pradesh',
  guntur: 'Andhra Pradesh', tirupati: 'Andhra Pradesh', delhi: 'Delhi',
};

const SYNONYMS: Record<string, string> = {
  hyd: 'hyderabad', hyderbad: 'hyderabad', hydrabad: 'hyderabad', secunderabad: 'hyderabad',
  bangalore: 'bengaluru', banglore: 'bengaluru', bengalore: 'bengaluru', bengaluru: 'bengaluru', blr: 'bengaluru',
  vizag: 'visakhapatnam', vishakhapatnam: 'visakhapatnam', visakapatnam: 'visakhapatnam',
  tirupathi: 'tirupati', 'new delhi': 'delhi',
};

/**
 * Through this date events ran in Hyderabad only (Bengaluru's first registrations name Bengaluru), so an
 * area or a blank from back then means Hyderabad. Confirmed by the bootcamp team on 31 Dec 2026.
 */
const HYDERABAD_ONLY_THROUGH = '2026-10-18';

/** "Hyderabad ", "HYDERABAD." and "hyderabad" are the same text. */
export const cityKey = (text: string | null | undefined) =>
  (text ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();

export const cityLabel = (city: string) => city.replace(/\b[a-z]/g, (c) => c.toUpperCase());

export interface LocationName { name: string; city: string; state?: string }

/** The one city named somewhere in the text ("Mehdipatnam, Hyd"), or null when none or several are. */
function cityWithin(key: string, known: Set<string>): string | null {
  const found = new Set<string>();
  for (const [word, city] of [...[...known].map((c) => [c, c]), ...Object.entries(SYNONYMS)]) {
    if (` ${key} `.includes(` ${word} `)) found.add(city);
  }
  return found.size === 1 ? [...found][0] : null;
}

/** The city whose registrations a location's events use: its City field, else the city in its name. */
export function locationCity(loc: LocationName): string | null {
  const known = new Set(KNOWN_CITIES);
  for (const text of [loc.city, loc.name]) {
    const key = cityKey(text);
    if (!key) continue;
    const city = SYNONYMS[key] ?? cityWithin(key, known);
    if (city) return city;
  }
  return cityKey(loc.city) || cityKey(loc.name) || null;
}

/** True for a city's own name or a known spelling of it, false for an area such as "Kukatpally". */
export const isCityName = (key: string, book: CityBook) => book.known.has(key) || key in SYNONYMS;

export interface CityBook { known: Set<string>; aliases: Map<string, string>; states: Map<string, string> }

/** A city's state: built in for the known cities, else as typed under Admin → Locations. */
export const cityState = (city: string, book: CityBook) => STATES[city] ?? book.states.get(city) ?? 'Other states';

export function cityBook(locations: LocationName[], aliases: { alias: string; city: string }[]): CityBook {
  const known = new Set(KNOWN_CITIES);
  const states = new Map<string, string>();
  for (const l of locations) {
    const city = locationCity(l);
    if (!city) continue;
    known.add(city);
    if (l.state?.trim()) states.set(city, l.state.trim());
  }
  return { known, states, aliases: new Map(aliases.map((a) => [a.alias, a.city])) };
}

/**
 * The city of one registration, or null when an admin has to say. `slot` and `registeredOn` are
 * YYYY-MM-DD; the slot decides, and the registration date stands in for sign-ups from before slots existed.
 */
export function resolveCity(raw: string, slot: string | null, registeredOn: string | null, book: CityBook): string | null {
  const key = cityKey(raw);
  if (key) {
    const city = book.aliases.get(key) ?? SYNONYMS[key] ?? (book.known.has(key) ? key : cityWithin(key, book.known));
    if (city) return city;
  }
  const date = slot ?? registeredOn;
  return date && date <= HYDERABAD_ONLY_THROUGH ? 'hyderabad' : null;
}
