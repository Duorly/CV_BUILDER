import { describe, expect, it } from 'vitest';
import { createCv, normalizeApplication } from '../../../lib/storage';
import {
  buildEmail,
  canIncludeLetter,
  emailKindFor,
  emailQueue,
  previousEmailsTo,
  readMailClient,
  recipientFor,
  saveMailClient,
  withEmailSent,
} from '../emailUtils';

const TODAY = '2026-11-30';
const app = (fields) => normalizeApplication({ createdAt: '2026-11-01T10:00:00.000Z', ...fields });
const SIGNATURE = 'Camille Martin\n06 12 34 56 78\nlinkedin.com/in/camille-martin-exemple';
const cvWith = ({ lang = 'fr', letter = {}, ...meta } = {}) =>
  createCv({
    ...meta,
    data: {
      personalInfo: { name: 'Camille Martin', phone: '06 12 34 56 78', email: 'camille@exemple.fr' },
      socialLinks: [{ name: 'LinkedIn', url: 'https://www.linkedin.com/in/camille-martin-exemple/' }],
    },
    settings: { lang },
    coverLetter: letter,
  });

describe('normalizeApplication : contact et journal des e-mails', () => {
  it('garde le contact et les envois valides', () => {
    const normalized = normalizeApplication({
      contactName: 'Madame Dubois',
      contactEmail: 42,
      emails: [
        { kind: 'relance', date: '2026-11-08', to: 'rh@exemple.fr', subject: 'Relance' },
        { kind: 'inconnu', date: '2026-11-01' },
        { kind: 'relance', date: '08/11/2026' },
        'texte',
        null,
      ],
    });
    expect(normalized.contactName).toBe('Madame Dubois');
    expect(normalized.contactEmail).toBe('42');
    expect(normalized.emails).toEqual([
      { kind: 'relance', date: '2026-11-08', to: 'rh@exemple.fr', subject: 'Relance' },
      { kind: 'candidature', date: '2026-11-01', to: '', subject: '' },
    ]);
  });

  it('part de valeurs vides pour une ancienne candidature', () => {
    expect(normalizeApplication({ company: 'Fnac' })).toMatchObject({ contactName: '', contactEmail: '', emails: [] });
  });
});

describe('buildEmail : candidature', () => {
  it('rédige l’e-mail d’une candidature à une offre, signé du nom, du téléphone et du profil LinkedIn', () => {
    const email = buildEmail({
      kind: 'candidature',
      app: app({ company: 'Decathlon', position: 'Chargée de communication', contactName: 'Madame Dubois' }),
      cv: cvWith(),
    });
    expect(email.subject).toBe('Candidature – Chargée de communication – Camille Martin');
    expect(email.body).toBe(
      [
        'Bonjour Madame Dubois,',
        'Je vous adresse ma candidature au poste de Chargée de communication au sein de Decathlon.',
        'Vous trouverez ci-joint mon CV.',
        'Je reste à votre disposition pour échanger lors d’un entretien.',
        `Bien cordialement,\n${SIGNATURE}`,
      ].join('\n\n'),
    );
  });

  it('candidature spontanée, élision devant une voyelle, lettre jointe', () => {
    const email = buildEmail({ app: app({ company: 'Orange' }), cv: cvWith({ letter: { body: 'Ma lettre.' } }) });
    expect(email.subject).toBe('Candidature spontanée – Camille Martin');
    expect(email.body).toContain('Bonjour,\n\nJe vous adresse ma candidature spontanée pour rejoindre les équipes d’Orange.');
    expect(email.body).toContain('Vous trouverez ci-joint mon CV et ma lettre de motivation.');
    expect(buildEmail({ app: app({ position: 'Assistante RH' }), cv: cvWith() }).body).toContain(
      'Je vous adresse ma candidature au poste d’Assistante RH.',
    );
  });

  it('reprend l’entreprise et le poste de la version quand la candidature ne les a pas', () => {
    const email = buildEmail({ app: app({}), cv: cvWith({ company: 'Transdev', jobTitle: 'Assistante de direction' }) });
    expect(email.body).toContain('au poste d’Assistante de direction au sein de Transdev.');
  });

  it('sans version de CV, n’invente ni nom ni signature', () => {
    const email = buildEmail({ app: app({ company: 'Fnac' }), cv: null });
    expect(email.subject).toBe('Candidature spontanée');
    expect(email.body.endsWith('Bien cordialement,')).toBe(true);
  });

  it('reprend la lettre de motivation dans le message si demandé', () => {
    const cv = cvWith({
      letter: { salutation: 'Madame Dubois,', body: 'Premier paragraphe.\r\n\r\nSecond paragraphe.', signature: 'Camille M.' },
    });
    expect(canIncludeLetter('candidature', cv)).toBe(true);
    expect(canIncludeLetter('relance', cv)).toBe(false);
    expect(canIncludeLetter('candidature', cvWith())).toBe(false);
    const email = buildEmail({ app: app({ company: 'Fnac', position: 'Vendeuse' }), cv, includeLetter: true });
    // L'objet garde le nom du CV ; la signature reprend celle de la lettre.
    expect(email.subject).toBe('Candidature – Vendeuse – Camille Martin');
    expect(email.body).toBe(
      'Madame Dubois,\n\nPremier paragraphe.\n\nSecond paragraphe.\n\n' +
        'Je vous prie d’agréer, Madame Dubois, l’expression de mes salutations distinguées.\n\n' +
        'Camille M.\n06 12 34 56 78\nlinkedin.com/in/camille-martin-exemple',
    );
  });

  it('suit la langue de la version de CV', () => {
    const email = buildEmail({
      app: app({ company: 'Airbus', position: 'Data Analyst' }),
      cv: cvWith({ lang: 'en' }),
    });
    expect(email.subject).toBe('Application – Data Analyst – Camille Martin');
    expect(email.body).toMatch(/^Dear Hiring Manager,\n\nI am writing to apply for the position of Data Analyst at Airbus\./);
    expect(email.body).toContain(`Kind regards,\n${SIGNATURE}`);
  });
});

describe('buildEmail : relance', () => {
  it('rappelle la date d’envoi de la candidature', () => {
    const email = buildEmail({
      kind: 'relance',
      app: app({ company: 'Decathlon', position: 'Vendeuse', status: 'envoyee', date: '2026-11-01' }),
      cv: cvWith(),
    });
    expect(email.subject).toBe('Relance : candidature au poste de Vendeuse – Camille Martin');
    expect(email.body).toContain(
      'Je me permets de revenir vers vous au sujet de ma candidature au poste de Vendeuse, que je vous ai adressée le 1er novembre 2026.',
    );
    expect(email.body).toContain('Ce poste m’intéresse toujours vivement');
    expect(email.body).toContain('Vous trouverez à nouveau mon CV en pièce jointe.');
  });

  it('dit « à nouveau » après une première relance ; candidature spontanée', () => {
    const relaunched = app({
      company: 'Fnac',
      status: 'relancee',
      date: '2026-11-01',
      emails: [{ kind: 'relance', date: '2026-11-08', to: 'rh@fnac.fr' }],
    });
    const email = buildEmail({ kind: 'relance', app: relaunched, cv: cvWith() });
    expect(email.subject).toBe('Relance : candidature spontanée – Camille Martin');
    expect(email.body).toContain(
      'Je me permets de revenir à nouveau vers vous au sujet de ma candidature spontanée, que je vous ai adressée le 1er novembre 2026.',
    );
    expect(email.body).toContain('Rejoindre les équipes de Fnac m’intéresse toujours vivement');
  });

  it('en anglais', () => {
    const email = buildEmail({
      kind: 'relance',
      app: app({ position: 'Data Analyst', date: '2026-11-02' }),
      cv: cvWith({ lang: 'en' }),
    });
    expect(email.subject).toBe('Follow-up: application for the position of Data Analyst – Camille Martin');
    expect(email.body).toContain(
      'I am writing to follow up on my application for the position of Data Analyst, sent on 2 November 2026.',
    );
  });
});

describe('emailKindFor et recipientFor', () => {
  it('propose la candidature, puis la relance tant qu’une réponse est attendue', () => {
    expect(emailKindFor(app({ status: 'a_envoyer' }))).toBe('candidature');
    expect(emailKindFor(app({ status: 'envoyee' }))).toBe('relance');
    expect(emailKindFor(app({ status: 'relancee' }))).toBe('relance');
    for (const status of ['entretien', 'offre', 'refusee', 'abandon']) expect(emailKindFor(app({ status }))).toBeNull();
  });

  it('écrit au contact, sinon à l’adresse du dernier envoi, sinon à celle de l’offre', () => {
    const cv = cvWith({ jobOffer: 'Envoyez votre CV à recrutement@exemple.fr' });
    expect(recipientFor(app({ contactEmail: ' claire@exemple.fr ' }), cv)).toEqual({
      address: 'claire@exemple.fr',
      fromOffer: false,
    });
    expect(recipientFor(app({ emails: [{ kind: 'candidature', date: '2026-11-01', to: 'rh@exemple.fr' }] }), cv)).toEqual({
      address: 'rh@exemple.fr',
      fromOffer: false,
    });
    expect(recipientFor(app({}), cv)).toEqual({ address: 'recrutement@exemple.fr', fromOffer: true });
    expect(recipientFor(app({}), null)).toEqual({ address: '', fromOffer: false });
  });
});

describe('emailQueue', () => {
  it('retient les candidatures « À envoyer » qui ont une adresse, les plus anciennes d’abord', () => {
    const cv = cvWith({ jobOffer: 'Candidatures : jobs@exemple.fr' });
    const list = [
      app({ id: 'b', contactEmail: 'b@exemple.fr', createdAt: '2026-11-03T10:00:00.000Z' }),
      app({ id: 'a', contactEmail: 'a@exemple.fr', createdAt: '2026-11-02T10:00:00.000Z' }),
      app({ id: 'offre', cvId: cv.id, createdAt: '2026-11-04T10:00:00.000Z' }),
      app({ id: 'sans-adresse' }),
      app({ id: 'adresse-incomplete', contactEmail: 'rh@exemple' }),
      app({ id: 'envoyee', status: 'envoyee', contactEmail: 'c@exemple.fr' }),
    ];
    expect(emailQueue(list, [cv], 'candidature', TODAY)).toEqual(['a', 'b', 'offre']);
  });

  it('retient les relances arrivées à échéance, les plus en retard d’abord', () => {
    const list = [
      app({ id: 'tard', status: 'envoyee', followUpDate: '2026-11-20', contactEmail: 'a@exemple.fr' }),
      app({ id: 'tres-tard', status: 'relancee', followUpDate: '2026-11-10', contactEmail: 'b@exemple.fr' }),
      app({ id: 'pas-encore', status: 'envoyee', followUpDate: '2026-12-05', contactEmail: 'c@exemple.fr' }),
      app({ id: 'sans-adresse', status: 'envoyee', followUpDate: '2026-11-10' }),
      app({ id: 'entretien', status: 'entretien', followUpDate: '2026-11-10', contactEmail: 'd@exemple.fr' }),
    ];
    expect(emailQueue(list, [], 'relance', TODAY)).toEqual(['tres-tard', 'tard']);
  });
});

describe('withEmailSent', () => {
  it('candidature : « Envoyée » aujourd’hui, relance à J+7, envoi noté', () => {
    const next = withEmailSent(
      app({ status: 'a_envoyer', date: '2026-11-15' }),
      { kind: 'candidature', to: ' rh@exemple.fr ', subject: 'Candidature – Vendeuse ' },
      TODAY,
    );
    expect(next).toMatchObject({ status: 'envoyee', date: TODAY, followUpDate: '2026-12-07', contactEmail: 'rh@exemple.fr' });
    expect(next.emails).toEqual([{ kind: 'candidature', date: TODAY, to: 'rh@exemple.fr', subject: 'Candidature – Vendeuse' }]);
  });

  it('garde une date de relance future déjà choisie, pas une date passée', () => {
    const send = (followUpDate) =>
      withEmailSent(app({ followUpDate }), { kind: 'candidature', to: 'rh@exemple.fr' }, TODAY).followUpDate;
    expect(send('2026-12-15')).toBe('2026-12-15');
    expect(send('2026-11-02')).toBe('2026-12-07');
  });

  it('relance : « Relancée », prochaine relance à J+7, journal complété', () => {
    const sent = app({
      status: 'envoyee',
      date: '2026-11-20',
      followUpDate: '2026-11-27',
      contactEmail: 'rh@exemple.fr',
      emails: [{ kind: 'candidature', date: '2026-11-20', to: 'rh@exemple.fr', subject: 'Candidature' }],
    });
    const next = withEmailSent(sent, { kind: 'relance', to: 'rh@exemple.fr', subject: 'Relance' }, TODAY);
    expect(next).toMatchObject({ status: 'relancee', date: '2026-11-20', followUpDate: '2026-12-07' });
    expect(next.emails.map((e) => e.kind)).toEqual(['candidature', 'relance']);
  });

  it('l’adresse corrigée dans la fenêtre devient celle du contact', () => {
    const next = withEmailSent(app({ contactEmail: 'rh@exemple' }), { kind: 'candidature', to: 'rh@exemple.fr' }, TODAY);
    expect(next.contactEmail).toBe('rh@exemple.fr');
  });
});

describe('previousEmailsTo', () => {
  it('liste les autres candidatures auxquelles cette adresse a déjà reçu un e-mail', () => {
    const a = app({ id: 'a', emails: [{ kind: 'candidature', date: '2026-11-01', to: 'RH@exemple.fr' }] });
    const b = app({ id: 'b', contactEmail: 'rh@exemple.fr' });
    expect(previousEmailsTo([a, b], ' rh@exemple.fr', 'b').map((x) => x.id)).toEqual(['a']);
    expect(previousEmailsTo([a, b], 'rh@exemple.fr', 'a')).toEqual([]);
    expect(previousEmailsTo([a, b], '', 'b')).toEqual([]);
  });
});

describe('messagerie choisie', () => {
  it('est retenue dans ce navigateur, Gmail par défaut', () => {
    const values = new Map();
    const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
    expect(readMailClient(storage)).toBe('gmail');
    saveMailClient('app', storage);
    expect(readMailClient(storage)).toBe('app');
    values.set('cv-builder:mail-client', 'pigeon');
    expect(readMailClient(storage)).toBe('gmail');
  });

  it('se passe d’un stockage refusé', () => {
    const refused = () => {
      throw new Error('refusé');
    };
    const storage = { getItem: refused, setItem: refused };
    expect(readMailClient(storage)).toBe('gmail');
    expect(() => saveMailClient('app', storage)).not.toThrow();
  });
});
