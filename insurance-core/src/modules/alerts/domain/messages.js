'use strict';

/** The e-mails (French: the insurers' staff language). Plain text and a minimal HTML version. */

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATE = { disconnected: 'déconnecté', logged_out: 'déconnecté du téléphone', expired: 'session expirée', need_scan: 'en attente d’un nouveau QR code', need_passkey: 'clé d’accès demandée' };

function mail(subject, paragraphs, link) {
  const text = [...paragraphs, link ? `${link.label} : ${link.url}` : null, '', '— Insurance Core (message automatique)'].filter((x) => x !== null).join('\n\n');
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1d1d1b">${paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}`
    + (link ? `<p><a href="${esc(link.url)}" style="display:inline-block;padding:10px 16px;background:#1f5fbf;color:#fff;border-radius:6px;text-decoration:none">${esc(link.label)}</a></p>` : '')
    + '<p style="color:#6b6b66;font-size:13px">— Insurance Core (message automatique)</p></div>';
  return { subject, text, html };
}

function whatsappDown({ type, tenantName, displayNumber, connection, appUrl }) {
  const number = displayNumber ? ` ${displayNumber}` : '';
  if (type === 'resolve') {
    return mail(`WhatsApp reconnecté · ${tenantName}`, [`Le numéro WhatsApp${number} de ${tenantName} est de nouveau connecté : les clients reçoivent à nouveau les réponses.`]);
  }
  return mail(`${type === 'remind' ? 'Toujours déconnecté' : 'Action requise'} : WhatsApp ${tenantName}`, [
    `Le numéro WhatsApp${number} de ${tenantName} est ${STATE[connection] || connection}. Tant qu’il n’est pas reconnecté, les clients qui écrivent sur WhatsApp ne reçoivent aucune réponse.`,
    'Pour le reconnecter : ouvrez l’application, « Assureur et règles » → WhatsApp → « Reconnecter par QR code », puis scannez le code avec le téléphone de ce numéro (WhatsApp → Appareils connectés → Connecter un appareil).',
  ], appUrl ? { label: 'Ouvrir l’application', url: appUrl } : null);
}

function messagesFailed({ tenantName, count, examples }) {
  return mail(`${count} message${count > 1 ? 's' : ''} WhatsApp non remis · ${tenantName}`, [
    `${count} message${count > 1 ? 's' : ''} WhatsApp de ${tenantName} n’${count > 1 ? 'ont' : 'a'} pas pu être remis malgré toutes les tentatives.`,
    examples.length ? `Dernière erreur du fournisseur : ${examples[0]}` : '',
    'Vérifiez la connexion du numéro et l’abonnement du fournisseur. Les dossiers concernés sont visibles dans « Dossiers ».',
  ].filter(Boolean));
}

function errorSpike({ type, count }) {
  if (type === 'resolve') return mail('Erreurs revenues à la normale', ['Le nombre d’erreurs de la dernière heure est revenu sous le seuil d’alerte.']);
  return mail(`${type === 'remind' ? 'Toujours beaucoup' : 'Pic'} d’erreurs : ${count} dans la dernière heure`, [
    `${count} erreurs ont été enregistrées par les fonctions dans la dernière heure.`,
    'Consultez les journaux : console Firebase → Functions → Journaux (ou Google Cloud → Logging).',
  ]);
}

function testMail({ appUrl }) {
  return mail('Test des alertes Insurance Core', ['Ce message confirme que les alertes par e-mail fonctionnent.'], appUrl ? { label: 'Ouvrir l’application', url: appUrl } : null);
}

module.exports = { whatsappDown, messagesFailed, errorSpike, testMail };
