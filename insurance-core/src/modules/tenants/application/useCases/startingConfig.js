'use strict';

const { AppError } = require('../../../../shared/errors');
const { prefixFromId } = require('../../domain/tenant');

/**
 * Starting rules for an insurer's product (a new insurer's car rules, or a product it adds later):
 * the platform's template for the line, with the insurer's name and its own policy prefix.
 * templates: { motor: rules, home: rules }, each with its own copy of the product definition.
 */
function makeStartingConfig(templates) {
  return function startingConfig(tenantId, name, line = 'motor') {
    if (!templates[line]) throw new AppError('invalid-argument', 'CONFIG_REQUIRED');
    const c = JSON.parse(JSON.stringify(templates[line]));
    for (const k of Object.keys(c)) if (k.startsWith('_')) delete c[k]; // the template's notes are about the template
    if (c.product) for (const k of Object.keys(c.product)) if (k.startsWith('_')) delete c.product[k];
    c.line = line;
    c.branding = { ...(c.branding || {}), insurerName: name };
    // each product numbers its own policies: ACME (car), ACMEH (home)
    c.policy = { ...(c.policy || {}), numberPrefix: prefixFromId(tenantId) + (line === 'motor' ? '' : line[0].toUpperCase()) };
    return c;
  };
}

module.exports = { makeStartingConfig };
