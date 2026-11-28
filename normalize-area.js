// normalize-area.js
//
// Solves the core problem driving this whole feature: the same
// arrondissement or suburb shows up written many different ways across
// our 9 sources — "Paris 16ème" (Barnes/SeLoger), "Paris 16e" (Junot/
// ParisRental), "Paris 16th" (Book-a-Flat), "PARIS 16EME ARRONDISSEMENT"
// (Perenium), "Paris 16ème (75016)" (DanielFeau) — all the same place,
// four different strings. Filtering by raw address text would miss most
// matches. This maps ANY of those variants to one canonical value.
//
// Works in both Node (require) and the browser (plain <script> tag) via
// the export guard at the bottom — no build step needed for the frontend.

// Canonical suburb/town list — display name plus every spelling variant
// seen live across sources (case differences handled separately via
// lowercasing before comparison, so only genuinely different spellings,
// accents, or abbreviations need listing here).
const SUBURB_ALIASES = [
  { canonical: 'Neuilly-sur-Seine', aliases: ['neuilly-sur-seine', 'neuilly sur seine', 'neuilly'] },
  { canonical: 'Boulogne-Billancourt', aliases: ['boulogne-billancourt', 'boulogne billancourt', 'boulogne'] },
  { canonical: 'Levallois-Perret', aliases: ['levallois-perret', 'levallois perret', 'levallois'] },
  { canonical: 'Rueil-Malmaison', aliases: ['rueil-malmaison', 'rueil malmaison', 'rueil'] },
  { canonical: 'Suresnes', aliases: ['suresnes'] },
  { canonical: 'Puteaux', aliases: ['puteaux'] },
  { canonical: 'Saint-Cloud', aliases: ['saint-cloud', 'saint cloud', 'st-cloud', 'st cloud'] },
  { canonical: 'Saint-Germain-en-Laye', aliases: ['saint-germain-en-laye', 'saint germain en laye', 'st-germain-en-laye', 'st germain en laye'] },
  { canonical: 'Le Vésinet', aliases: ['le vésinet', 'le vesinet'] },
  { canonical: 'Vaucresson', aliases: ['vaucresson'] },
  { canonical: 'Garches', aliases: ['garches'] },
  { canonical: 'Marnes-la-Coquette', aliases: ['marnes-la-coquette', 'marnes la coquette'] },
  { canonical: "Ville-d'Avray", aliases: ["ville-d'avray", 'ville d avray', "ville-d avray"] },
  { canonical: 'Versailles', aliases: ['versailles'] },
  { canonical: 'Courbevoie', aliases: ['courbevoie'] },
  { canonical: 'Issy-les-Moulineaux', aliases: ['issy-les-moulineaux', 'issy les moulineaux', 'issy'] },
  { canonical: 'Colombes', aliases: ['colombes'] },
  { canonical: 'Nanterre', aliases: ['nanterre'] },
  { canonical: 'Chatou', aliases: ['chatou'] },
  { canonical: 'Croissy-sur-Seine', aliases: ['croissy-sur-seine', 'croissy sur seine'] },
  { canonical: 'La Celle-Saint-Cloud', aliases: ['la celle-saint-cloud', 'la celle saint cloud'] },
  // ---- Petite couronne, 93 (Seine-Saint-Denis) and 94 (Val-de-Marne) --
  // NEW (2026-11-27): towns bordering Paris to the north, east and south,
  // requested by Seville. Two extra safeguards on these entries:
  //   - postal: matched first, before any name. 93xxx/94xxx codes are
  //     unambiguous, while names often aren't.
  //   - streetGuard: many of these names are ALSO Paris street names
  //     ("rue de Charenton" 12e, "avenue de Saint-Ouen" 17e, "rue de
  //     Montreuil" 11e, "Porte de Bagnolet" 20e, "cours de Vincennes"...).
  //     A name only counts if it isn't directly preceded by rue/avenue/
  //     porte/bois/etc. Order matters: Saint-Maurice is listed before
  //     Saint-Maur-des-Fossés because "saint-maur" is inside "saint-maurice".
  { canonical: "Saint-Ouen-sur-Seine", aliases: ['saint-ouen-sur-seine', 'saint ouen sur seine', 'saint-ouen', 'saint ouen', 'st-ouen', 'st ouen'], postal: ['93400'], streetGuard: true, couronne: true },
  { canonical: "Saint-Denis", aliases: ['saint-denis', 'saint denis', 'st-denis', 'st denis'], postal: ['93200', '93210'], streetGuard: true, couronne: true },
  { canonical: "Aubervilliers", aliases: ['aubervilliers'], postal: ['93300'], streetGuard: true, couronne: true },
  { canonical: "Pantin", aliases: ['pantin'], postal: ['93500'], streetGuard: true, couronne: true },
  { canonical: "Le Pré-Saint-Gervais", aliases: ['pré-saint-gervais', 'pre saint gervais', 'pre-saint-gervais'], postal: ['93310'], streetGuard: true, couronne: true },
  { canonical: "Les Lilas", aliases: ['les lilas'], postal: ['93260'], streetGuard: true, couronne: true },
  { canonical: "Romainville", aliases: ['romainville'], postal: ['93230'], streetGuard: true, couronne: true },
  { canonical: "Bagnolet", aliases: ['bagnolet'], postal: ['93170'], streetGuard: true, couronne: true },
  { canonical: "Montreuil", aliases: ['montreuil-sous-bois', 'montreuil'], postal: ['93100'], streetGuard: true, couronne: true },
  { canonical: "Saint-Mandé", aliases: ['saint-mandé', 'saint mande', 'st-mande', 'st mande'], postal: ['94160'], streetGuard: true, couronne: true },
  { canonical: "Vincennes", aliases: ['vincennes'], postal: ['94300'], streetGuard: true, couronne: true },
  { canonical: "Fontenay-sous-Bois", aliases: ['fontenay-sous-bois', 'fontenay sous bois'], postal: ['94120'], streetGuard: true, couronne: true },
  { canonical: "Nogent-sur-Marne", aliases: ['nogent-sur-marne', 'nogent sur marne'], postal: ['94130'], streetGuard: true, couronne: true },
  { canonical: "Joinville-le-Pont", aliases: ['joinville-le-pont', 'joinville le pont'], postal: ['94340'], streetGuard: true, couronne: true },
  { canonical: "Saint-Maurice", aliases: ['saint-maurice', 'saint maurice'], postal: ['94410'], streetGuard: true, couronne: true },
  { canonical: "Saint-Maur-des-Fossés", aliases: ['saint-maur-des-fossés', 'saint maur des fosses', 'saint-maur', 'saint maur', 'st-maur', 'st maur'], postal: ['94100', '94210'], streetGuard: true, couronne: true },
  { canonical: "Charenton-le-Pont", aliases: ['charenton-le-pont', 'charenton le pont', 'charenton'], postal: ['94220'], streetGuard: true, couronne: true },
  { canonical: "Maisons-Alfort", aliases: ['maisons-alfort', 'maisons alfort'], postal: ['94700'], streetGuard: true, couronne: true },
  { canonical: "Alfortville", aliases: ['alfortville'], postal: ['94140'], streetGuard: true, couronne: true },
  { canonical: "Ivry-sur-Seine", aliases: ['ivry-sur-seine', 'ivry sur seine'], postal: ['94200'], streetGuard: true, couronne: true },
  { canonical: "Vitry-sur-Seine", aliases: ['vitry-sur-seine', 'vitry sur seine'], postal: ['94400'], streetGuard: true, couronne: true },
  { canonical: "Le Kremlin-Bicêtre", aliases: ['kremlin-bicêtre', 'kremlin bicetre', 'kremlin-bicetre', 'le kremlin'], postal: ['94270'], streetGuard: true, couronne: true },
  { canonical: "Gentilly", aliases: ['gentilly'], postal: ['94250'], streetGuard: true, couronne: true },
  { canonical: "Arcueil", aliases: ['arcueil'], postal: ['94110'], streetGuard: true, couronne: true },
  { canonical: "Cachan", aliases: ['cachan'], postal: ['94230'], streetGuard: true, couronne: true },
  { canonical: "Villejuif", aliases: ['villejuif'], postal: ['94800'], streetGuard: true, couronne: true },
];

// Strips accents so "Vésinet" and "Vesinet" compare equal — French place
// names get written both ways depending on the source's own conventions.
function stripAccents(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// True when EVERY occurrence of `alias` in `lower` is part of a street,
// gate or park name ("rue de montreuil", "porte de bagnolet", "bois de
// vincennes") rather than the town itself. Used for streetGuard entries.
const STREET_PREFIX = /(?:rue|avenue|av\.?|bd|boulevard|cours|porte|faubourg|fbg|place|quai|chaussee|villa|passage|impasse|square|allee|route|bois|cite|hameau|sentier)\s+(?:de\s+la\s+|de\s+l'|de\s+|d'|d\s|des\s+|du\s+)?$/;
function onlyAsStreetName(lower, alias) {
  let idx = lower.indexOf(alias);
  while (idx !== -1) {
    const before = lower.slice(Math.max(0, idx - 30), idx);
    if (!STREET_PREFIX.test(before)) return false; // a genuine town mention
    idx = lower.indexOf(alias, idx + 1);
  }
  return true;
}

function normalizeArea(rawAddress) {
  if (!rawAddress || typeof rawAddress !== 'string') {
    return { area: 'Unknown', kind: 'unknown' };
  }

  const text = rawAddress.trim();
  const lower = stripAccents(text.toLowerCase());

  // ---- Paris arrondissements ----------------------------------------
  // Covers every ordinal style seen live: "1er", "6e", "7ème", "16eme",
  // "16th", plus the spelled-out "20EME ARRONDISSEMENT" / "16th
  // arrondissement" forms that don't have "Paris" directly attached to
  // the number in the same way.
  const arrPatterns = [
    // Suffix made optional after finding Eiffel Housing writes bare
    // "Paris 16" with no ordinal suffix at all — the trailing \b still
    // protects against false matches on longer unrelated numbers (e.g.
    // "Paris 16234" stops at "16" then fails the boundary check, since
    // "6" to "2" isn't a boundary).
    // Split into two alternatives, same fix as parse-listing.js: a
    // suffixed ordinal (er/ème/th) is already complete, no guard needed;
    // a bare number (Eiffel Housing's "Paris 16") needs the digit-guard
    // to avoid misreading "Paris 2 200 €" as arrondissement 2.
    // BUG FIX (2026-09-02): same lookahead bug as parse-listing.js —
    // (?!\s*\d) treats a newline as whitespace and looks past a line
    // break into the next line, wrongly rejecting valid matches when
    // the next line happens to start with a digit. Restricted to
    // [ \t]* (same line only).
    /paris\s*(\d{1,2})\s*(?:er|ème|eme|e|th|st|nd|rd)\b|paris\s*(\d{1,2})(?![ \t]*\d)\b/i,
    /(\d{1,2})\s*(?:ème|eme|th|st|nd|rd)\s*(?:arrondissement|district)/i,
    /\(?\b750(\d{2})\b\)?/, // postal code fallback, e.g. "(75016)" or "75012" -> arrondissement number; 750XX is unambiguously Paris, no "Paris" word required nearby
  ];

  for (const pattern of arrPatterns) {
    const m = text.match(pattern);
    if (m) {
      let n = parseInt(m[1] || m[2], 10);
      if (n >= 1 && n <= 20) {
        const label = n === 1 ? 'Paris 1er' : `Paris ${n}e`;
        return { area: label, kind: 'paris', arrondissement: n };
      }
    }
  }

  // ---- Known suburb towns --------------------------------------------
  // Postal codes first (only entries that list them — the petite
  // couronne towns), since a 93xxx/94xxx code is unambiguous.
  for (const entry of SUBURB_ALIASES) {
    if (!entry.postal) continue;
    for (const code of entry.postal) {
      if (new RegExp('(^|\\D)' + code + '(\\D|$)').test(text)) {
        return { area: entry.canonical, kind: 'suburb' };
      }
    }
  }
  for (const entry of SUBURB_ALIASES) {
    for (const alias of entry.aliases) {
      const a = stripAccents(alias);
      if (!lower.includes(a)) continue;
      if (entry.streetGuard && onlyAsStreetName(lower, a)) continue;
      return { area: entry.canonical, kind: 'suburb' };
    }
  }

  // ---- Fallback: genuinely unrecognized ------------------------------
  // Keeps the raw text as its own bucket rather than hiding it — an
  // imperfect address is still better shown than silently dropped.
  return { area: text || 'Unknown', kind: 'other' };
}

// UMD-lite export: works via require() in Node (the data-generation
// pipeline) and as a plain global in the browser (the frontend), with no
// build step or bundler needed for either.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { normalizeArea, SUBURB_ALIASES };
} else if (typeof window !== 'undefined') {
  window.normalizeArea = normalizeArea;
  window.SUBURB_ALIASES = SUBURB_ALIASES;
}
