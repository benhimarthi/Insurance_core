'use strict';

const { parseDate, yearsBetween } = require('./dates');
const { nameSimilarity } = require('./names');

/**
 * Once every required document is accepted, compares them with what the customer declared and
 * with each other. Mismatches are never rejections: they become flags that send the case to an
 * underwriter (a driver can legitimately differ from the owner). Tolerances come from the rules.
 */
function crossCheck(input, docs, config, now) {
  const cfg = config.documents;
  const flags = [];
  const id = docs.national_id;
  const reg = docs.vehicle_registration;

  if (id) {
    const age = yearsBetween(parseDate(id.fields.birthDate), now);
    if (Math.abs(age - input.driver.age) > (cfg.ageTolerance ?? 1)) {
      flags.push({ code: 'AGE_MISMATCH', message: `Declared age (${input.driver.age}) differs from the age on the ID document (${age}).` });
    }
  }
  if (reg) {
    const vehicleAge = yearsBetween(parseDate(reg.fields.firstRegistrationDate), now);
    if (Math.abs(vehicleAge - input.vehicle.ageYears) > (cfg.vehicleAgeTolerance ?? 1)) {
      flags.push({ code: 'VEHICLE_AGE_MISMATCH', message: `Declared vehicle age (${input.vehicle.ageYears}) differs from the registration document (${vehicleAge}).` });
    }
  }
  if (id && reg && nameSimilarity(id.fields.fullName, reg.fields.ownerName) < (cfg.nameSimilarityMin ?? 0.5)) {
    flags.push({ code: 'OWNER_MISMATCH', message: 'The registered owner differs from the person on the ID document.' });
  }
  return flags;
}

module.exports = { crossCheck };
