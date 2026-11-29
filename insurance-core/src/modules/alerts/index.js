'use strict';

/**
 * Alerts module: e-mails people when something needs them.
 *   - an insurer's WhatsApp number is disconnected: its admins and the platform team (then daily, then "back")
 *   - WhatsApp messages could not be delivered after every retry: the platform team
 *   - an error spike in the last hour: the platform team
 * Run by a scheduled function; the platform team sets its recipients and sends a test from the staff app.
 * This file is the composition root and the only public entry point.
 *
 * Layers: domain/ (rules: what, to whom, how often; e-mail texts), application/ (ports, checks,
 * settings), infrastructure/ (Resend, Firestore stores, error counter), interface/ (the `alerts` callable).
 */

const { makeRunChecks } = require('./application/useCases/runChecks');
const { makeAlertSettings } = require('./application/useCases/settings');
const { createAlertsController } = require('./interface/alertsController');
const { createResendMailer } = require('./infrastructure/resendMailer');
const {
  createFirestoreAlertStore, createFirestoreErrorCounter, createMemoryAlertStore, createMemoryErrorCounter, createMemoryMailer,
} = require('./infrastructure/firestoreAlertStore');
const rules = require('./domain/rules');

/**
 * @param mailer      createResendMailer(...) or null (checks still run and log; nothing is e-mailed)
 * @param signals     { whatsappConnections, failedMessages, ackFailedMessages } from the other modules
 * @param recipients  { tenantAdmins(tenantId) } from the auth module
 * @param guard       ({ caller }) -> identity for platform staff only (the auth module)
 */
function createAlertsModule({ store, errors, mailer = null, signals, recipients, tenants, guard = null, from = null, appUrl = null, now = () => new Date(), logger = console }) {
  for (const [name, port] of Object.entries({ store, errors, signals, recipients, tenants })) {
    if (!port) throw new Error(`createAlertsModule needs ${name}.`);
  }
  const clock = { now };
  const runChecks = makeRunChecks({ store, signals, errors, recipients, mailer: mailer || { send: async () => { throw new Error('no mailer configured'); } }, tenants, appUrl, clock, logger });
  const api = { runChecks };
  if (guard) {
    const settings = makeAlertSettings({ guard, store, mailer, from, appUrl });
    Object.assign(api, settings);
    api.handle = createAlertsController(settings);
  }
  return api;
}

/** A logger that also counts errors for the spike alert (counting never breaks the caller). */
function withErrorCounting(logger, counter) {
  return {
    ...logger,
    log: (...a) => logger.log(...a),
    warn: (...a) => (logger.warn || logger.log)(...a),
    error: (...a) => { try { counter.record(); } catch { /* never */ } logger.error(...a); },
  };
}

module.exports = {
  createAlertsModule, createResendMailer, createFirestoreAlertStore, createFirestoreErrorCounter,
  createMemoryAlertStore, createMemoryErrorCounter, createMemoryMailer, withErrorCounting, rules,
};
