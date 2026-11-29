const PROFILE_TEXT = {
  fr: {
    title: 'Mon profil', loading: 'Chargement…', open: 'Mon profil',
    intro: 'Tout est facultatif. Vos collègues voient votre photo, votre nom et votre fonction ; le téléphone et l’adresse ne sont visibles que par vous.',
    photo: 'Photo', changePhoto: 'Changer la photo', addPhoto: 'Ajouter une photo', removePhoto: 'Retirer la photo',
    photoHelp: 'JPEG, PNG ou WebP. Elle est recadrée en carré et réduite avant l’envoi.',
    identity: 'Identité', displayName: 'Nom affiché', jobTitle: 'Fonction', email: 'E-mail de connexion',
    contact: 'Coordonnées (privées)', phone: 'Téléphone', addressLine: 'Adresse', city: 'Ville', postalCode: 'Code postal', country: 'Pays',
    preferences: 'Préférences', language: 'Langue préférée', languages: { '': '—', fr: 'Français', en: 'English', ar: 'العربية' },
    insurer: 'Assureur et rôle', insurerHelp: 'L’assureur sur lequel vous travaillez, et votre rôle chez lui.',
    session: 'Session', signedInAs: (e) => `Connecté en tant que ${e}.`,
    save: 'Enregistrer', saved: 'Profil enregistré.', photoSaved: 'Photo enregistrée.', photoRemoved: 'Photo retirée.',
    notDeployed: 'Les profils ne sont pas encore déployés sur ce projet.',
    errors: {
      PROFILE_INVALID: 'Certains champs sont invalides :', PHOTO_TYPE: 'Choisissez une image JPEG, PNG ou WebP.',
      PHOTO_INVALID: 'Cette image n’a pas pu être lue.', PHOTO_TOO_LARGE: 'Cette image est trop lourde, même réduite.',
      PHOTO_UNSUPPORTED: 'Ce navigateur ne sait pas ouvrir ce format d’image (par ex. HEIC). Choisissez une photo JPEG ou PNG, ou une capture d’écran de la photo.',
    },
    // the server's field messages, in French
    fieldError: (path, message) => {
      const max = /At most (\d+)/.exec(message || '');
      if (max) return `${max[1]} caractères maximum.`;
      if (/< and >/.test(message || '')) return 'Les caractères < et > ne sont pas acceptés.';
      if (path === 'phone') return 'Chiffres, espaces et + ( ) . - / uniquement, ex. +212 6 00 00 00 00.';
      if (path === 'postalCode') return 'Lettres, chiffres, espaces et tirets.';
      if (path === 'language') return 'Choisissez une langue de la liste.';
      return message;
    },
  },
  en: {
    title: 'My profile', loading: 'Loading…', open: 'My profile',
    intro: 'Everything is optional. Colleagues see your photo, name and job title; phone and address are only visible to you.',
    photo: 'Photo', changePhoto: 'Change photo', addPhoto: 'Add a photo', removePhoto: 'Remove photo',
    photoHelp: 'JPEG, PNG or WebP. It is cropped to a square and reduced before upload.',
    identity: 'Identity', displayName: 'Display name', jobTitle: 'Job title', email: 'Sign-in e-mail',
    contact: 'Contact details (private)', phone: 'Phone', addressLine: 'Address', city: 'City', postalCode: 'Postal code', country: 'Country',
    preferences: 'Preferences', language: 'Preferred language', languages: { '': '—', fr: 'Français', en: 'English', ar: 'العربية' },
    insurer: 'Insurer and role', insurerHelp: 'The insurer you are working on, and your role there.',
    session: 'Session', signedInAs: (e) => `Signed in as ${e}.`,
    save: 'Save', saved: 'Profile saved.', photoSaved: 'Photo saved.', photoRemoved: 'Photo removed.',
    notDeployed: 'Profiles are not deployed on this project yet.',
    errors: {
      PROFILE_INVALID: 'Some fields are invalid:', PHOTO_TYPE: 'Choose a JPEG, PNG or WebP image.',
      PHOTO_INVALID: 'This image could not be read.', PHOTO_TOO_LARGE: 'This image is too large, even reduced.',
      PHOTO_UNSUPPORTED: 'This browser cannot open this image format (e.g. HEIC). Choose a JPEG or PNG photo, or a screenshot of it.',
    },
    fieldError: (path, message) => message,
  },
};
export const profileText = (lang) => PROFILE_TEXT[lang] || PROFILE_TEXT.fr;
