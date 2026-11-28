'use strict';

/** YYYY-MM-DD only (what readers are asked for); anything else is unreadable. */
function parseDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Full years elapsed between two dates. */
function yearsBetween(from, to) {
  let years = to.getUTCFullYear() - from.getUTCFullYear();
  const months = to.getUTCMonth() - from.getUTCMonth();
  if (months < 0 || (months === 0 && to.getUTCDate() < from.getUTCDate())) years -= 1;
  return years;
}

module.exports = { parseDate, yearsBetween };
