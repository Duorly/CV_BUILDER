import { defaultStorage } from '../../lib/storage';
import { findOfferEmail, isValidEmail, MAIL_CLIENTS } from '../../lib/email';
import { prettyUrl } from '../../lib/files';
import { defaultClosing, defaultSalutation, formatLongDate, letterLang } from '../letter/letterUtils';
import { addDaysIso, AWAITING_STATUSES, FOLLOW_UP_DAYS, isFollowUpDue, isIsoDate, markFollowedUp } from './trackerUtils';

// E-mails de candidature et de relance préparés depuis le suivi. L'utilisatrice les relit, les
// envoie depuis sa propre messagerie, puis confirme l'envoi : rien ne part sans elle.

const text = (value) => String(value ?? '').trim();
const withName = (subject, name) => (name ? `${subject} – ${name}` : subject);

// « au poste d’assistante », « les équipes d’Orange » : élision devant une voyelle (le h, muet ou
// aspiré selon le mot, n'est pas élidé).
const de = (word) => (/^[aeiouàâäéèêëîïôöùûü]/i.test(word) ? `d’${word}` : `de ${word}`);

function localDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// Date d'envoi de la candidature : celle du suivi, sinon celle du premier e-mail de candidature.
function sentDateOf(app) {
  if (isIsoDate(app.date)) return app.date;
  return (app.emails || []).find((e) => e.kind === 'candidature' && isIsoDate(e.date))?.date || '';
}

const FRENCH = {
  hello: (contact) => (contact ? `Bonjour ${contact},` : 'Bonjour,'),
  regards: 'Bien cordialement,',
  candidature: ({ position, company, hasLetter }) => ({
    subject: position ? `Candidature – ${position}` : 'Candidature spontanée',
    paragraphs: [
      position
        ? `Je vous adresse ma candidature au poste ${de(position)}${company ? ` au sein ${de(company)}` : ''}.`
        : `Je vous adresse ma candidature spontanée${company ? ` pour rejoindre les équipes ${de(company)}` : ''}.`,
      hasLetter ? 'Vous trouverez ci-joint mon CV et ma lettre de motivation.' : 'Vous trouverez ci-joint mon CV.',
      'Je reste à votre disposition pour échanger lors d’un entretien.',
    ],
  }),
  relance: ({ position, company, sentDate, again }) => ({
    subject: position ? `Relance : candidature au poste ${de(position)}` : 'Relance : candidature spontanée',
    paragraphs: [
      `Je me permets de revenir ${again ? 'à nouveau ' : ''}vers vous au sujet de ma candidature ${
        position ? `au poste ${de(position)}` : 'spontanée'
      }${sentDate ? `, que je vous ai adressée le ${formatLongDate(localDate(sentDate), 'fr')}` : ''}.`,
      `${position ? 'Ce poste' : `Rejoindre ${company ? `les équipes ${de(company)}` : 'vos équipes'}`} m’intéresse toujours vivement, et je reste à votre disposition pour un entretien ou pour tout complément d’information.`,
      'Vous trouverez à nouveau mon CV en pièce jointe.',
    ],
  }),
};

const ENGLISH = {
  hello: (contact) => (contact ? `Dear ${contact},` : 'Dear Hiring Manager,'),
  regards: 'Kind regards,',
  candidature: ({ position, company, hasLetter }) => ({
    subject: position ? `Application – ${position}` : 'Speculative application',
    paragraphs: [
      position
        ? `I am writing to apply for the position of ${position}${company ? ` at ${company}` : ''}.`
        : `I am writing to express my interest in joining ${company || 'your team'}.`,
      hasLetter ? 'Please find attached my CV and cover letter.' : 'Please find attached my CV.',
      'I would welcome the opportunity to discuss my application with you.',
    ],
  }),
  relance: ({ position, company, sentDate, again }) => ({
    subject: position ? `Follow-up: application for the position of ${position}` : 'Follow-up: speculative application',
    paragraphs: [
      `I am writing to follow up ${again ? 'again ' : ''}on ${
        position ? `my application for the position of ${position}` : 'my speculative application'
      }${sentDate ? `, sent on ${formatLongDate(localDate(sentDate), 'en')}` : ''}.`,
      `I remain very interested in ${position ? 'this position' : `joining ${company || 'your team'}`} and would be happy to arrange an interview or to provide any further information.`,
      'Please find my CV attached again.',
    ],
  }),
};

// Signature : nom (ou celui signé dans la lettre), téléphone, profil LinkedIn s'il figure dans le CV.
function signatureLines(cv, firstLine = '') {
  const pi = cv?.data?.personalInfo || {};
  const linkedin = (cv?.data?.socialLinks || []).find(
    (link) => !link.hidden && /linkedin\.com/i.test(String(link.url || '')),
  );
  return [firstLine || text(pi.name), text(pi.phone), linkedin ? prettyUrl(linkedin.url) : ''].filter(Boolean);
}

// La lettre de la version peut servir de message (candidature seulement).
export const canIncludeLetter = (kind, cv) => kind === 'candidature' && Boolean(text(cv?.coverLetter?.body));

// Objet et texte de l'e-mail, dans la langue de la version de CV. Avec includeLetter, le message
// reprend la lettre de motivation de la version (formule d'appel, corps, formule de politesse).
export function buildEmail({ kind = 'candidature', app = {}, cv = null, includeLetter = false } = {}) {
  const lang = letterLang(cv?.settings?.lang);
  const T = lang === 'en' ? ENGLISH : FRENCH;
  const name = text(cv?.data?.personalInfo?.name);
  const position = text(app.position) || text(cv?.jobTitle);
  const company = text(app.company) || text(cv?.company);
  const letter = cv?.coverLetter || {};

  if (includeLetter && canIncludeLetter(kind, cv)) {
    const salutation = text(letter.salutation) || defaultSalutation(lang);
    return {
      subject: withName(T.candidature({ position, company }).subject, name),
      body: [
        salutation,
        text(letter.body).replace(/\r\n?/g, '\n'),
        text(letter.closing) || defaultClosing(lang, salutation),
        signatureLines(cv, text(letter.signature)).join('\n'),
      ]
        .filter(Boolean)
        .join('\n\n'),
    };
  }

  const template =
    kind === 'relance'
      ? T.relance({
          position,
          company,
          sentDate: sentDateOf(app),
          again: (app.emails || []).some((e) => e.kind === 'relance'),
        })
      : T.candidature({ position, company, hasLetter: Boolean(text(letter.body)) });
  return {
    subject: withName(template.subject, name),
    body: [T.hello(text(app.contactName)), ...template.paragraphs, [T.regards, ...signatureLines(cv)].join('\n')].join(
      '\n\n',
    ),
  };
}

// E-mail proposé selon le statut : la candidature tant qu'elle n'est pas partie, une relance tant
// qu'une réponse est attendue ; aucun ensuite (entretien, offre, refus, abandon).
export function emailKindFor(app) {
  if (app.status === 'a_envoyer') return 'candidature';
  if (AWAITING_STATUSES.includes(app.status)) return 'relance';
  return null;
}

// Destinataire : l'adresse du contact, sinon celle du dernier e-mail envoyé, sinon l'adresse de
// candidature lue dans l'offre de la version de CV liée (fromOffer : à faire vérifier).
export function recipientFor(app, cv) {
  const own = text(app.contactEmail);
  if (own) return { address: own, fromOffer: false };
  const logged = [...(app.emails || [])].reverse().find((e) => text(e.to));
  if (logged) return { address: text(logged.to), fromOffer: false };
  const offer = findOfferEmail(cv?.jobOffer);
  return { address: offer, fromOffer: Boolean(offer) };
}

// Candidatures à traiter à la suite, celles qui ont une adresse : « À envoyer » (les plus
// anciennes d'abord) ou relances arrivées à échéance (les plus en retard d'abord).
export function emailQueue(applications, cvs, kind, today) {
  const cvOf = (app) => cvs.find((cv) => cv.id === app.cvId);
  const wanted = kind === 'relance' ? (app) => isFollowUpDue(app, today) : (app) => app.status === 'a_envoyer';
  const order = kind === 'relance' ? (app) => app.followUpDate : (app) => String(app.createdAt);
  return applications
    .filter((app) => wanted(app) && isValidEmail(recipientFor(app, cvOf(app)).address))
    .sort((a, b) => order(a).localeCompare(order(b)))
    .map((app) => app.id);
}

// Envoi confirmé par l'utilisatrice : l'e-mail rejoint le journal de la candidature et le suivi
// avance. Candidature : « Envoyée » aujourd'hui, relance à J+7 (sauf date future déjà choisie).
// Relance : « Relancée », prochaine relance à J+7. L'adresse utilisée devient celle du contact :
// les relances partiront là où la candidature est partie.
export function withEmailSent(app, { kind, to, subject }, today) {
  const entry = { kind: kind === 'relance' ? 'relance' : 'candidature', date: today, to: text(to), subject: text(subject) };
  let next;
  if (entry.kind === 'relance') {
    next = markFollowedUp(app, today);
  } else {
    const keepFollowUp = isIsoDate(app.followUpDate) && app.followUpDate > today;
    next = {
      ...app,
      status: 'envoyee',
      date: today,
      followUpDate: keepFollowUp ? app.followUpDate : addDaysIso(today, FOLLOW_UP_DAYS),
    };
  }
  return {
    ...next,
    contactEmail: entry.to || app.contactEmail,
    emails: [...(app.emails || []), entry],
  };
}

// Autres candidatures pour lesquelles cette adresse a déjà reçu un e-mail : écrire deux fois au
// même recruteur se fait en connaissance de cause.
export function previousEmailsTo(applications, address, exceptId) {
  const target = text(address).toLowerCase();
  if (!target) return [];
  return applications.filter(
    (app) => app.id !== exceptId && (app.emails || []).some((e) => text(e.to).toLowerCase() === target),
  );
}

// Messagerie choisie dans la fenêtre d'e-mail : préférence de ce navigateur (pas dans les sauvegardes).
const MAIL_CLIENT_KEY = 'cv-builder:mail-client';

export function readMailClient(storage = defaultStorage()) {
  try {
    const id = storage?.getItem(MAIL_CLIENT_KEY);
    return MAIL_CLIENTS.some((client) => client.id === id) ? id : MAIL_CLIENTS[0].id;
  } catch {
    return MAIL_CLIENTS[0].id;
  }
}

export function saveMailClient(id, storage = defaultStorage()) {
  try {
    storage?.setItem(MAIL_CLIENT_KEY, id);
  } catch {
    /* préférence non retenue : sans gravité */
  }
}
