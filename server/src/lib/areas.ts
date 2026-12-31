/**
 * Which part of a city a person comes from. Early sign-ups and everyone at check-in type their area freely
 * ("kukatapally", "Mehdipatnam , Hyd", "Sri Chaitanya college Kukatpally"). This finds the one area named in
 * the text and the zone it belongs to. Anything unclear is null: a gap is better than a wrong place.
 */

export interface Area { area: string; zone: string }

/** People who come from another town. Kept apart from the zones, so no zone looks larger than it is. */
export const OUTSIDE = 'Outside the city';

/** zone → its areas. After "=" come other names and misspellings the matching below would not find by itself. */
const HYDERABAD: Record<string, string[]> = {
  'Kukatpally & Miyapur': ['Kukatpally', 'KPHB=kphb colony,kukatpally housing board', 'JNTU', 'Nizampet=nijampet', 'Pragathi Nagar', 'Bachupally', 'Miyapur',
    'Madinaguda', 'Hafeezpet', 'Chandanagar', 'Lingampally=serilingampally', 'BHEL', 'Ramachandrapuram=rc puram', 'Beeramguda', 'Ameenpur', 'Patancheru=patancheruvu', 'Moosapet', 'Balanagar', 'Hydernagar', 'Bharat Nagar', 'Mallampet', 'Isnapur'],
  'Madhapur & Gachibowli': ['Madhapur', 'Hitec City=hitech city,hi tech city', 'Kondapur', 'Gachibowli', 'Manikonda', 'Puppalaguda', 'Narsingi', 'Kokapet', 'Raidurg=rayadurgam,rai durg',
    'Shaikpet', 'Film Nagar', 'Nallagandla', 'Tellapur', 'Kollur', 'Nanakramguda', 'Gopanpally', 'Gandipet'],
  'Ameerpet & Banjara Hills': ['Ameerpet', 'SR Nagar=sanjeeva reddy nagar', 'Srinagar Colony=srinagar', 'Yousufguda', 'Borabanda', 'Erragadda', 'Sanath Nagar', 'Moti Nagar', 'Rahmath Nagar', 'Punjagutta', 'Begumpet',
    'Banjara Hills', 'Jubilee Hills', 'Khairatabad', 'Somajiguda', 'Vengal Rao Nagar', 'Krishna Nagar', 'Balkampet'],
  'Narayanguda & Nallakunta': ['Narayanguda', 'Himayatnagar', 'Baghlingampally', 'Nallakunta', 'DD Colony=durgabai deshmukh colony', 'Chikkadpally', 'Musheerabad', 'Amberpet', 'Kachiguda', 'Vidyanagar',
    'Barkatpura', 'Nampally', 'Abids', 'Koti', 'RTC X Roads=rtc cross roads,rtc x road', 'Ramnagar', 'Adikmet', 'Domalguda', 'Kavadiguda', 'Basheerbagh', 'Sultan Bazar'],
  'Dilsukhnagar & LB Nagar': ['Dilsukhnagar=dsnr', 'Kothapet', 'Chaitanyapuri', 'Saroornagar', 'LB Nagar', 'Vanasthalipuram', 'Hayathnagar', 'Champapet', 'Nagole', 'Hastinapuram', 'BN Reddy Nagar=bn reddy',
    'Karmanghat', 'Malakpet', 'Meerpet', 'Balapur', 'Santosh Nagar', 'Saidabad', 'Badangpet', 'Pedda Amberpet', 'Ibrahimpatnam', 'Turkayamjal', 'Almasguda', 'Tukkuguda', 'Gaddiannaram', 'Moosarambagh'],
  'Uppal & ECIL': ['Uppal', 'Habsiguda', 'Tarnaka', 'Ramanthapur', 'Boduppal', 'Peerzadiguda', 'Medipally', 'Nacharam', 'Mallapur', 'ECIL=ecil x roads', 'Kushaiguda', 'AS Rao Nagar', 'Kapra', 'Nagaram',
    'Dammaiguda', 'Keesara=kesara', 'Ghatkesar', 'Moula Ali', 'Cherlapally', 'Chengicherla', 'Narapally', 'Lalapet', 'Chilkanagar'],
  'Secunderabad & Kompally': ['Secunderabad', 'Marredpally', 'Karkhana', 'Tirumalagiri=trirumalagiri,trimulgherry', 'Alwal=alval', 'Malkajgiri', 'Neredmet', 'Safilguda', 'Sainikpuri', 'Bowenpally', 'Suchitra', 'Kompally',
    'Medchal', 'Chintal', 'IDPL', 'Jeedimetla', 'Quthbullapur', 'Shapur Nagar', 'Suraram', 'Gajularamaram', 'Jagathgirigutta', 'Dundigal', 'Gandimaisamma', 'Padmarao Nagar', 'Sitaphalmandi', 'Warasiguda', 'Chilkalguda', 'Lothkunta', 'Yapral', 'Petbasheerabad', 'Bahadurpally', 'Gundlapochampally'],
  'Mehdipatnam & Old City': ['Mehdipatnam', 'Masab Tank', 'Gudimalkapur', 'Attapur', 'Tolichowki=toli chowki', 'Langer House=langar houz', 'Bandlaguda Jagir', 'Sun City', 'Shivarampally', 'Rajendranagar', 'Shamshabad',
    'Puranapool=puranpool', 'Charminar', 'Falaknuma', 'Chandrayangutta', 'Bahadurpura', 'Golconda', 'Nanal Nagar', 'Asif Nagar', 'Karwan', 'Kismatpur', 'Moghalpura', 'Shalibanda', 'Yakutpura'],
  [OUTSIDE]: ['Bhongir=bhuvanagiri', 'Sangareddy', 'Siddipet', 'Khammam', 'Karimnagar', 'Warangal', 'Hanamkonda=hanmakonda', 'Mahabubnagar', 'Nalgonda', 'Nizamabad', 'Suryapet', 'Mulugu', 'Adilabad', 'Vikarabad', 'Jangaon', 'Shadnagar', 'Chevella', 'Medak', 'Kamareddy', 'Zaheerabad', 'Gajwel', 'Tirupati', 'Nellore', 'Rajahmundry', 'Ongole', 'Kadapa',
    'Guntur', 'Vijayawada', 'Visakhapatnam=vizag', 'Kakinada', 'Anantapur', 'Kurnool', 'Bengaluru=bangalore,banglore'],
};

const BENGALURU: Record<string, string[]> = {
  'Malleshwaram & Rajajinagar': ['Malleshwaram', 'Rajajinagar', 'Yeshwanthpur', 'Kurubarahalli=kurubrali', 'Mahalakshmi Layout', 'Basaveshwaranagar', 'Kamakshipalya', 'Magadi Road', 'Mathikere', 'Sadashivanagar', 'Srirampura', 'Subramanyanagar'],
  'Peenya & Jalahalli': ['Peenya', 'Goraguntepalya', 'Laggere', '8th Mile=eighth mile,8th mile,8th mail', 'Dasarahalli', 'Nagasandra', 'Jalahalli', 'Vidyaranyapura', 'Nandini Layout', 'Hegganahalli', 'Chikkabanavara', 'Bagalagunte', 'Abbigere', 'Kammagondanahalli', 'MS Palya', 'Hesaraghatta', 'Madanayakanahalli', 'Makali'],
  'Yelahanka & Hebbal': ['Yelahanka=yalanka,yelanka', 'Hebbal', 'RT Nagar', 'Sahakar Nagar', 'Jakkur', 'Thanisandra', 'Sanjay Nagar', 'Kodigehalli', 'Amruthahalli', 'Kogilu', 'Bagalur', 'Rajanukunte', 'Ganganagar=cbi main road,cbi road', 'JC Nagar', 'Nagawara'],
  'Hennur & Indiranagar': ['Hennur', 'HBR Layout', 'Kammanahalli', 'Lingarajapuram=lingarajpuram', 'Banaswadi', 'Horamavu', 'Kalyan Nagar', 'Frazer Town', 'Indiranagar', 'Ramamurthy Nagar', 'CV Raman Nagar', 'Domlur', 'Ulsoor=halasuru', 'Shivajinagar', 'KG Halli', 'DJ Halli', 'Cox Town'],
  'Whitefield & KR Puram': ['Whitefield', 'KR Puram=krishnarajapuram', 'Marathahalli', 'Mahadevapura', 'Varthur', 'Bellandur', 'Hoodi', 'Kadugodi', 'Brookefield'],
  'Jayanagar & Electronic City': ['Jayanagar', 'JP Nagar', 'BTM Layout=btm', 'Banashankari', 'Basavanagudi', 'Koramangala', 'HSR Layout=hsr', 'Bommanahalli', 'Bannerghatta', 'Electronic City=electronics city', 'Chandapura', 'Neraluru', 'Attibele', 'Bommasandra', 'Jigani', 'Begur', 'Hongasandra', 'Konanakunte', 'Uttarahalli', 'Kumaraswamy Layout', 'Padmanabhanagar', 'Girinagar', 'Hanumanthanagar', 'Chamarajpet', 'Sarjapur'],
  'Vijayanagar & Kengeri': ['Vijayanagar', 'Nagarbhavi=nagarabhavi', 'Ullal', 'Kengeri', 'RR Nagar=rajarajeshwari nagar', 'Herohalli', 'Mysore Road=mysuru road', 'Sunkadakatte', 'Govindarajanagar', 'Attiguppe', 'Chandra Layout', 'Mallathahalli', 'Nayandahalli'],
  [OUTSIDE]: ['Doddaballapur', 'Nelamangala', 'Hoskote', 'Anekal', 'Devanahalli', 'Ramanagara', 'Tumakuru=tumkur', 'Mysuru=mysore', 'Kolar', 'Hyderabad'],
};

/** Post codes people type instead of a place. Only ones with a single clear area. */
const PINS: Record<string, Record<string, string>> = {
  hyderabad: { 500072: 'Kukatpally', 500050: 'Chandanagar', 500055: 'Jeedimetla', 500062: 'ECIL' },
  bengaluru: { 560091: 'Herohalli', 560097: 'Vidyaranyapura' },
};

/**
 * Deliberately not listed, because the city has two or more of them: Hyderguda, RK Puram, Addagutta, Bolarum
 * and Bollaram, Balaji Nagar, Jawahar Nagar, Kamala Nagar, Gayathri Nagar, Ramagondanahalli.
 */

/** Names wide enough to cover other areas: "Tarnaka, Secunderabad" means Tarnaka. */
const WIDE = new Set(['Secunderabad']);

/** "S.R. Nagar" and "sr nagar" → ["sr", "nagar"]; "8th mile" keeps its number. */
function words(text: string): string[] {
  const out: string[] = [];
  let initials = '';
  for (const w of [...text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean), '']) {
    if (/^[a-z]$/.test(w)) { initials += w; continue; }
    if (initials) out.push(initials);
    initials = '';
    if (w) out.push(w);
  }
  return out;
}

/** What is left of a name once the letters people disagree on are gone: "Dhilshuknagar" and "Dilsukhnagar" → dlskngr. */
function sound(name: string): string {
  const s = name.replace(/([bcdgjkpst])h/g, '$1').replace(/w/g, 'v').replace(/z/g, 's').replace(/q/g, 'k').replace(/(.)\1+/g, '$1');
  return s.charAt(0) + s.slice(1).replace(/[aeiouy]/g, '');
}
/** Shorter ones are shared by too many words ("Uppal", "Apple"), so those names must be spelled as listed. */
const MIN_SOUND = 4;

interface Index { exact: Map<string, Area>; sounds: Map<string, Area> }

function buildIndex(zones: Record<string, string[]>): Index {
  const index: Index = { exact: new Map(), sounds: new Map() };
  for (const [zone, entries] of Object.entries(zones)) {
    for (const entry of entries) {
      const [area, others = ''] = entry.split('=');
      for (const name of [area, ...others.split(',').filter(Boolean)]) {
        const joined = words(name).join('');
        index.exact.set(joined, { area, zone });
        const key = sound(joined);
        // Two areas that sound the same: the first of the two in one zone, neither when the zones differ.
        if (key.length >= MIN_SOUND) {
          const taken = index.sounds.get(key);
          index.sounds.set(key, !taken ? { area, zone } : taken.zone === zone ? taken : { area: '', zone: '' });
        }
      }
    }
  }
  return index;
}

const INDEXES: Record<string, Index> = { hyderabad: buildIndex(HYDERABAD), bengaluru: buildIndex(BENGALURU) };

/** The zones of a city in the order to show them, or [] for a city without areas yet. */
export const zonesOf = (city: string): string[] => Object.keys(city === 'hyderabad' ? HYDERABAD : city === 'bengaluru' ? BENGALURU : {});

/** For a drop-down on the registration form: every area of a city, by name. */
export const areasOf = (city: string): Area[] => [...new Map([...(INDEXES[city]?.exact.values() ?? [])].map((a) => [a.area, a])).values()]
  .filter((a) => a.zone !== OUTSIDE).sort((a, b) => a.area.localeCompare(b.area));

/** The area named in `text`, or null when there is none, only the city, or two in different zones. */
export function areaOf(text: string | null | undefined, city: string): Area | null {
  const index = INDEXES[city];
  if (!index || !text) return null;
  const list = words(text);
  const found: Area[] = [];
  for (let from = 0; from < list.length;) {
    let used = 0;
    // The longest run of words that names an area: "chanda nagar", "bagh lingampally", "hitech city".
    for (let size = Math.min(4, list.length - from); size > 0 && !used; size--) {
      const joined = list.slice(from, from + size).join('');
      const area = index.exact.get(joined) ?? (/\d/.test(joined) ? undefined : index.sounds.get(sound(joined)));
      if (area?.area) { found.push(area); used = size; }
    }
    from += used || 1;
  }
  const exactOnes = found.filter((a) => !WIDE.has(a.area));
  const named = exactOnes.length ? exactOnes : found;
  if (!named.length) {
    const pin = list.map((w) => PINS[city]?.[w]).find(Boolean);
    return pin ? index.exact.get(words(pin).join('')) ?? null : null;
  }
  return new Set(named.map((a) => a.zone)).size === 1 ? named[0] : null;
}
