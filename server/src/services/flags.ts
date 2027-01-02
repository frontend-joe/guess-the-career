/**
 * A nationality's flag, as one string the clients can simply draw.
 *
 * It lives on the server because three clients deriving a flag three ways is
 * three chances for the recorded video to show a board none of the players
 * saw. The apps get the finished character and render it; nobody else owns a
 * country table.
 *
 * Unicode is the whole mechanism. A country's flag is its two-letter ISO code
 * written in regional indicators, so the only thing worth storing is the code
 * — and `Intl.DisplayNames` already knows every country's English name, which
 * means the map builds itself and stays right as the world's names change.
 * What is hand-written below is only what Intl cannot be asked: the three
 * British subdivisions, and the handful of names football says differently
 * from the standard.
 */

/** 🇫🇷 from "FR". Two regional indicators, which is all a flag emoji is. */
function regional(code: string): string {
  return [...code.toUpperCase()]
    .map((c) => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65))
    .join("");
}

/**
 * 🏴󠁧󠁢󠁥󠁮󠁧󠁿 from "gbeng". A black flag, the subdivision's code in tag characters,
 * and a cancel tag. The only three in Unicode are England, Scotland and
 * Wales — there is no Northern Ireland flag, which is why it is not here and
 * why the board falls back to its name.
 */
function subdivision(tag: string): string {
  return (
    "\u{1F3F4}" +
    [...tag].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("") +
    "\u{E007F}"
  );
}

/**
 * A flag the clients hold as a picture, because Unicode has no character for
 * it. The apps know these two names and nothing else about countries.
 *
 * Both come from the web game, which has drawn them for years: the apps were
 * the odd ones out, not the flags. Northern Ireland has no emoji at all —
 * England, Scotland and Wales are the only three subdivisions Unicode
 * encodes — and Yugoslavia has none because Unicode does not flag a country
 * that has ended.
 */
const BUNDLED = {
  northernIreland: "asset:northern-ireland",
  yugoslavia: "asset:yugoslavia",
} as const;

/** Whether a flag is a bundled picture rather than a character to print. */
export const ASSET_PREFIX = "asset:";

/**
 * Names Intl does not answer to, or answers to differently from football.
 *
 * Deliberately NOT here: the Soviet Union, Czechoslovakia, East and West
 * Germany, the Netherlands Antilles. The web game draws a German flag for
 * both Germanies; that puts the wrong country on the board, and a board of
 * NATIONALITIES is the one place that matters most. They keep their names,
 * which are the truth. Yugoslavia has its own flag to draw.
 *
 * Serbia and Montenegro is drawn as Serbia, as the web game does: its name
 * took two lines of a badge, and the nationalities round counts it as Serbia
 * too — see clubNationalities.
 */
const EXCEPTIONS: Record<string, string> = {
  england: subdivision("gbeng"),
  scotland: subdivision("gbsct"),
  wales: subdivision("gbwls"),
  "northern ireland": BUNDLED.northernIreland,
  yugoslavia: BUNDLED.yugoslavia,
  // The two ways football writes the later Yugoslav states, both of which
  // flew this flag.
  "fr yugoslavia": BUNDLED.yugoslavia,
  "sfr yugoslavia": BUNDLED.yugoslavia,
  "serbia and montenegro": regional("RS"),
  // Intl says "Czechia", "Côte d'Ivoire", "Türkiye", "Congo - Kinshasa" and
  // "Congo - Brazzaville". Football says these.
  "czech republic": regional("CZ"),
  "ivory coast": regional("CI"),
  turkey: regional("TR"),
  "dr congo": regional("CD"),
  "democratic republic of the congo": regional("CD"),
  congo: regional("CG"),
  // Spellings and shorthands that turn up in scraped infoboxes.
  usa: regional("US"),
  "united states of america": regional("US"),
  holland: regional("NL"),
  "south korea": regional("KR"),
  "north korea": regional("KP"),
  macedonia: regional("MK"),
  "cape verde": regional("CV"),
  burma: regional("MM"),
  "east timor": regional("TL"),
  swaziland: regional("SZ"),
  "cabo verde": regional("CV"),
};

/**
 * Codes that are no longer a country's, and must not answer to its name.
 *
 * ICU still carries the retired ones and gives them the successor's name, so
 * a plain walk of the alphabet finds "Russia" twice — once at RU and once at
 * SU — and the second write wins. That put the Soviet flag on every Russian
 * and the Yugoslav flag on every Serb. Fifteen names collide this way; these
 * are the losing codes, and skipping them leaves exactly one code per name.
 *
 * Their own names lose their flags with them, which is correct: there is no
 * East German or Netherlands Antillean flag in Unicode, and the successor's
 * would be the wrong country.
 */
const RETIRED = new Set([
  "AN", "BU", "CS", "DD", "DY", "FX", "HV", "NH",
  "RH", "SU", "TP", "UK", "VD", "YD", "YU", "ZR",
]);

/**
 * Every country's English name, lowercased, to its flag.
 *
 * Built once from Intl by walking all 676 two-letter codes and keeping the
 * ones it recognises. The "&" variant is indexed too, because Intl writes
 * "Bosnia & Herzegovina" and every football source writes "and".
 */
const BY_NAME: Map<string, string> = (() => {
  const map = new Map<string, string>();
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  for (let a = 65; a < 91; a++) {
    for (let b = 65; b < 91; b++) {
      const code = String.fromCharCode(a, b);
      if (RETIRED.has(code)) continue;
      let name: string | undefined;
      try {
        name = names.of(code);
      } catch {
        continue;
      }
      if (!name || name === code) continue;
      const flag = regional(code);
      map.set(name.toLowerCase(), flag);
      if (name.includes("&")) map.set(name.toLowerCase().replace(/&/g, "and"), flag);
    }
  }
  // Last, so football's spelling wins over the standard's.
  for (const [name, flag] of Object.entries(EXCEPTIONS)) map.set(name, flag);
  return map;
})();

/**
 * The flag for a nationality as the board writes it, or null.
 *
 * Either a character to print, or `asset:<name>` for one of the two the
 * clients carry as a picture. Null for anything that is not a country we can
 * flag — a transfer fee, a shirt number, a country with no flag anywhere.
 * The caller shows the text instead, so an unknown name is never worse than
 * it was.
 */
export function flagFor(nationality: string | null | undefined): string | null {
  if (!nationality) return null;
  const key = nationality.trim().toLowerCase();
  if (!key) return null;
  return BY_NAME.get(key) || null;
}
