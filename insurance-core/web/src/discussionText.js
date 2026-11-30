// Texts of a case's internal discussion.
const FR = {
  title: 'Discussion interne', hint: 'Visible par l’équipe seulement, jamais par le client. Tapez @ pour mentionner un collègue : il reçoit un e-mail avec le lien du dossier.',
  empty: 'Aucun message pour l’instant.', placeholder: 'Écrire à l’équipe…', send: 'Envoyer', sending: 'Envoi…', attach: 'Joindre un fichier',
  remove: 'Retirer', readOnly: 'Lecture seule : votre rôle ne permet pas d’écrire ici.', you: 'vous',
  close: 'Fermer la discussion', autoClose: 'Se ferme seule après 3 minutes sans activité ; un message en cours est gardé.',
  openLabel: (n, mentioned) => `Ouvrir la discussion interne${n ? ` (${n} nouveau${n > 1 ? 'x' : ''} message${n > 1 ? 's' : ''}${mentioned ? ', vous êtes mentionné' : ''})` : ''}`,
  notified: (n) => `${n} collègue${n > 1 ? 's' : ''} prévenu${n > 1 ? 's' : ''} par e-mail.`,
  notDelivered: (names) => `E-mail non envoyé à ${names} (le message est bien enregistré).`,
  suggestions: 'Collègues', noMatch: 'Aucun collègue ne correspond.',
  errors: {
    COMMENT_EMPTY: 'Écrivez un message ou joignez un fichier.', COMMENT_TOO_LONG: 'Message trop long (4000 caractères maximum).',
    TOO_MANY_MENTIONS: '10 mentions au maximum.', TOO_MANY_FILES: '3 fichiers au maximum.',
    FILE_TYPE: 'Fichiers acceptés : PDF, images (JPEG, PNG, WebP), Word, Excel.', FILE_TOO_LARGE: '5 Mo au maximum par fichier, 7 Mo par message.',
    FILE_NOT_FOUND: 'Fichier introuvable.', CASE_NOT_FOUND: 'Dossier introuvable.',
  },
};
const EN = {
  title: 'Internal discussion', hint: 'Seen by the team only, never by the customer. Type @ to mention a colleague: they get an e-mail with the link to the case.',
  empty: 'No message yet.', placeholder: 'Write to the team…', send: 'Send', sending: 'Sending…', attach: 'Attach a file',
  remove: 'Remove', readOnly: 'Read only: your role cannot write here.', you: 'you',
  close: 'Close the discussion', autoClose: 'Closes by itself after 3 minutes without activity; a message being written is kept.',
  openLabel: (n, mentioned) => `Open the internal discussion${n ? ` (${n} new message${n > 1 ? 's' : ''}${mentioned ? ', you are mentioned' : ''})` : ''}`,
  notified: (n) => `${n} colleague${n > 1 ? 's' : ''} notified by e-mail.`,
  notDelivered: (names) => `E-mail not sent to ${names} (the message is saved).`,
  suggestions: 'Colleagues', noMatch: 'No colleague matches.',
  errors: {
    COMMENT_EMPTY: 'Write a message or attach a file.', COMMENT_TOO_LONG: 'Message too long (4000 characters max).',
    TOO_MANY_MENTIONS: '10 mentions at most.', TOO_MANY_FILES: '3 files at most.',
    FILE_TYPE: 'Accepted files: PDF, pictures (JPEG, PNG, WebP), Word, Excel.', FILE_TOO_LARGE: '5 MB at most per file, 7 MB per message.',
    FILE_NOT_FOUND: 'File not found.', CASE_NOT_FOUND: 'Case not found.',
  },
};
export const discussionText = (lang) => (lang === 'en' ? EN : FR);
