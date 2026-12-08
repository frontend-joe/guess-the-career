import test from "node:test";
import assert from "node:assert/strict";
import { flagFor } from "./flags.ts";

/** The letters a flag emoji is written in, so a test can name what it expects. */
function letters(flag: string | null): string | null {
  if (flag === null) return null;
  return [...flag]
    .map((c) => c.codePointAt(0)!)
    .filter((cp) => cp >= 0x1f1e6 && cp <= 0x1f1ff)
    .map((cp) => String.fromCharCode(cp - 0x1f1e6 + 65))
    .join("");
}

test("the ordinary case comes straight from the standard", () => {
  assert.equal(letters(flagFor("Brazil")), "BR");
  assert.equal(letters(flagFor("Ukraine")), "UA");
  assert.equal(letters(flagFor("Georgia")), "GE");
});

// The bug this file exists to stop. ICU still answers to the retired codes
// and gives them the successor's name, so walking the alphabet found Russia
// at RU and again at SU, and the second write won: every Russian on the
// board flew the Soviet flag, and every Serb the Yugoslav one.
test("a retired code never takes the living country's name", () => {
  assert.equal(letters(flagFor("Russia")), "RU");
  assert.equal(letters(flagFor("Serbia")), "RS");
  assert.equal(letters(flagFor("Germany")), "DE");
  assert.equal(letters(flagFor("Zimbabwe")), "ZW");
  assert.equal(letters(flagFor("Vietnam")), "VN");
  assert.equal(letters(flagFor("Yemen")), "YE");
  assert.equal(letters(flagFor("Benin")), "BJ");
  assert.equal(letters(flagFor("Vanuatu")), "VU");
});

test("football's spellings win over the standard's", () => {
  assert.equal(letters(flagFor("Czech Republic")), "CZ"); // Intl says Czechia
  assert.equal(letters(flagFor("Ivory Coast")), "CI"); // Côte d'Ivoire
  assert.equal(letters(flagFor("Turkey")), "TR"); // Türkiye
  assert.equal(letters(flagFor("DR Congo")), "CD"); // Congo - Kinshasa
  assert.equal(letters(flagFor("Congo")), "CG"); // Congo - Brazzaville
});

// Intl writes "&" and every football source writes "and".
test("and is spelled out", () => {
  assert.equal(letters(flagFor("Trinidad and Tobago")), "TT");
  assert.equal(letters(flagFor("Bosnia and Herzegovina")), "BA");
});

test("the home nations fly their own flags", () => {
  const england = flagFor("England");
  assert.ok(england && england.startsWith("\u{1F3F4}"));
  assert.equal(
    [...england!].map((c) => c.codePointAt(0)!.toString(16)).join(" "),
    "1f3f4 e0067 e0062 e0065 e006e e0067 e007f",
  );
  assert.ok(flagFor("Scotland"));
  assert.ok(flagFor("Wales"));
});

// Unicode has no flag for a country that no longer exists, and a successor's
// would be the wrong country: a Yugoslav international is not Serbian
// because the map changed. The board shows the name instead.
test("a country that no longer exists has no flag", () => {
  assert.equal(flagFor("Yugoslavia"), null);
  assert.equal(flagFor("Soviet Union"), null);
  assert.equal(flagFor("Czechoslovakia"), null);
  assert.equal(flagFor("East Germany"), null);
  assert.equal(flagFor("Serbia and Montenegro"), null);
  assert.equal(flagFor("Netherlands Antilles"), null);
});

// There is no Northern Ireland flag in Unicode. Said out loud here so that
// nobody "fixes" it later with the Ulster banner or the Irish tricolour.
test("Northern Ireland has no flag to fly", () => {
  assert.equal(flagFor("Northern Ireland"), null);
});

// The badge this feeds carries fees and shirt numbers too. Null is what
// keeps those printing as themselves.
test("anything that is not a country is not a flag", () => {
  assert.equal(flagFor("37.5m"), null);
  assert.equal(flagFor("8 shirt"), null);
  assert.equal(flagFor("17098246 km²"), null);
  assert.equal(flagFor(""), null);
  assert.equal(flagFor("   "), null);
  assert.equal(flagFor(null), null);
  assert.equal(flagFor(undefined), null);
});

test("case and padding do not matter", () => {
  assert.equal(letters(flagFor("  bRaZiL  ")), "BR");
});
