'use strict';

/** Names as printed vs as typed: case, accents and Arabic digits/diacritics do not matter. */
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function normalize(s) {
  return String(s)
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
}

const tokens = (s) => normalize(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Order-insensitive name similarity in [0, 1] ("BENALI Amine" vs "Amine Benali" = 1). */
function nameSimilarity(a, b) {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return 0;
  const shared = [...ta].filter((t) => tb.has(t)).length;
  return shared / new Set([...ta, ...tb]).size;
}

module.exports = { nameSimilarity };
