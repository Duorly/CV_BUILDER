// Adresses e-mail : validation, adresse de candidature lue dans une offre, liens qui ouvrent un
// message prérempli dans la messagerie de l'utilisatrice. L'application n'envoie rien elle-même
// et ne contacte aucun serveur : c'est la messagerie qui envoie, après relecture.

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@(?:[^\s@<>()[\]\\,;:".]+\.)+[^\s@<>()[\]\\,;:".]{2,}$/;

export function isValidEmail(value) {
  return EMAIL.test(String(value ?? '').trim());
}

// Adresse à laquelle postuler, lue dans le texte d'une offre (« Envoyez votre CV à recrutement@… ») :
// le recruteur l'a publiée pour recevoir les candidatures. Les adresses qui ne servent pas à
// postuler (données personnelles, « ne pas répondre »…) sont écartées ; une adresse de
// recrutement passe avant une adresse générique (contact@…).
const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const NOT_FOR_APPLICATIONS =
  /^(?:no-?reply|ne-?pas-?repondre|do-?not-?reply|dpo|rgpd|gdpr|privacy|vie-?privee|donnees|cnil|unsubscribe|desinscription|newsletter|abuse|postmaster|webmaster)/i;
const FOR_APPLICATIONS = /recrut|candidat|emploi|job|career|carriere|talent|hiring|(?:^|[._-])(?:rh|drh|hr|cv)(?:$|[._-])/i;

const localPart = (email) => String(email).split('@')[0];

// Adresse qui ne sert pas à postuler (données personnelles, « ne pas répondre », technique).
export const isNotForApplications = (email) => NOT_FOR_APPLICATIONS.test(localPart(email));
// Adresse de recrutement (recrutement@, rh@, jobs@, carrieres@…).
export const isRecruitingAddress = (email) => FOR_APPLICATIONS.test(localPart(email));

// Toutes les adresses valides d'un texte, en minuscules, sans doublon, dans l'ordre d'apparition.
export function extractEmails(text) {
  return [
    ...new Set((String(text ?? '').match(EMAIL_IN_TEXT) || []).map((e) => e.replace(/^\.+/, '').toLowerCase())),
  ].filter(isValidEmail);
}

export function findOfferEmail(text) {
  const found = extractEmails(text).filter((email) => !isNotForApplications(email));
  return found.find(isRecruitingAddress) || found[0] || '';
}

// Messageries proposées : Gmail (fenêtre de rédaction dans le navigateur), le logiciel de
// messagerie de l'ordinateur (lien mailto:), ou n'importe quelle autre par copier-coller.
// Outlook.com n'a pas de lien de rédaction documenté : il passe par le copier-coller.
export const MAIL_CLIENTS = [
  { id: 'gmail', label: 'Gmail', open: 'Ouvrir dans Gmail' },
  { id: 'app', label: 'Logiciel de messagerie (Mail, Outlook…)', open: 'Ouvrir dans ma messagerie' },
  { id: 'copy', label: 'Autre messagerie (copier-coller)', open: '' },
];

// Au-delà, le texte du message ne passe plus dans le lien : certaines messageries tronquent un
// lien mailto: de plus de 2 000 caractères, et une adresse Gmail trop longue est refusée. Le lien
// part alors sans le texte, que l'interface copie pour qu'il soit collé.
export const MAILTO_MAX_LENGTH = 2000;
export const GMAIL_MAX_LENGTH = 8000;

const crlf = (text) => String(text ?? '').replace(/\r\n?|\n/g, '\r\n');

// RFC 6068 : espaces en %20 (jamais « + »), retours à la ligne en %0D%0A.
export function mailtoUrl({ to = '', subject = '', body = '' } = {}) {
  const address = String(to).trim().split('@').map(encodeURIComponent).join('@');
  const params = [];
  if (subject) params.push(`subject=${encodeURIComponent(subject)}`);
  if (body) params.push(`body=${encodeURIComponent(crlf(body))}`);
  return `mailto:${address}${params.length ? `?${params.join('&')}` : ''}`;
}

// Fenêtre de rédaction de Gmail, dans le compte Google ouvert dans le navigateur.
export function gmailComposeUrl({ to = '', subject = '', body = '' } = {}) {
  const params = [
    ['view', 'cm'],
    ['fs', '1'],
    ['to', String(to).trim()],
    ['su', subject],
    ['body', body],
  ]
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`);
  return `https://mail.google.com/mail/?${params.join('&')}`;
}

// Lien qui ouvre le message dans la messagerie choisie ('gmail' ou 'app'). Trop long, il part
// sans le texte du message : bodyIncluded vaut alors false.
export function composeLink(client, message) {
  const build = client === 'gmail' ? gmailComposeUrl : mailtoUrl;
  const max = client === 'gmail' ? GMAIL_MAX_LENGTH : MAILTO_MAX_LENGTH;
  const full = build(message);
  if (full.length <= max) return { href: full, bodyIncluded: true };
  return { href: build({ ...message, body: '' }), bodyIncluded: false };
}
