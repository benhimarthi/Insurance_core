'use strict';

const { nameOf, keywordsOf, lineOf } = require('../../../shared/product');
const { normalizeText } = require('./nlu');

/**
 * An insurer may sell several products (car, home): the chat finds which one the customer wants from
 * their words ("je veux assurer ma maison"), or asks. The names and the words are the products' own
 * (product definition: name, keywords), so a new product needs no code here.
 */

/** [{ line, config }] the insurer sells, in a stable order (the loader's `configs`, else the one config). */
function offeredProducts({ configs, config }) {
  if (configs && typeof configs === 'object') {
    const list = Object.entries(configs).filter(([, c]) => c).map(([line, c]) => ({ line, config: c }));
    if (list.length) return list;
  }
  return config ? [{ line: lineOf(config), config }] : [];
}

// whole words or phrases only: "car" must not match "carte grise", "auto" not "autre"
const words = (s) => ` ${normalizeText(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/**
 * The product the message names, or null when it names none or several. With allowNumber, "2" picks
 * the second product of the list the customer was shown.
 */
function pickProduct(products, message, { allowNumber = false } = {}) {
  const text = words(message);
  if (allowNumber && /^ \d+ $/.test(text)) return products[Number(text.trim()) - 1] || null;
  const hits = products.filter((p) => [...keywordsOf(p.config), ...Object.values(nameOf(p.config))]
    .some((k) => typeof k === 'string' && text.includes(words(k))));
  return hits.length === 1 ? hits[0] : null;
}

/** "Quelle assurance souhaitez-vous ? 1) Assurance auto 2) Assurance habitation", as a choice question. */
const productQuestion = (products, ask) => ({
  path: 'line', type: 'enum', ask,
  choices: products.map((p) => ({ value: p.line, labels: nameOf(p.config), keywords: [] })),
});

module.exports = { offeredProducts, pickProduct, productQuestion };
