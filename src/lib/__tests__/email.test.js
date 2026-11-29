import { describe, expect, it } from 'vitest';
import { composeLink, findOfferEmail, GMAIL_MAX_LENGTH, gmailComposeUrl, isValidEmail, mailtoUrl } from '../email';

describe('isValidEmail', () => {
  it('accepte une adresse complète', () => {
    for (const email of ['camille.martin@exemple.fr', 'rh+jobs@exemple.co.uk', ' recrutement@exemple.fr ', 'prénom@exemple.fr']) {
      expect(isValidEmail(email)).toBe(true);
    }
  });

  it('refuse une adresse incomplète ou plusieurs adresses', () => {
    for (const email of [
      '',
      'camille',
      'camille@',
      'camille@exemple',
      'camille@exemple.',
      '@exemple.fr',
      'camille martin@exemple.fr',
      'a@exemple.fr, b@exemple.fr',
      'a@exemple..fr',
      null,
      undefined,
    ]) {
      expect(isValidEmail(email)).toBe(false);
    }
  });
});

describe('findOfferEmail', () => {
  it('trouve l’adresse que l’offre donne pour postuler', () => {
    expect(findOfferEmail('Poste à pourvoir. Envoyez votre CV à recrutement@decathlon.fr.')).toBe('recrutement@decathlon.fr');
  });

  it('préfère une adresse de recrutement à une adresse générique, où qu’elle soit', () => {
    expect(findOfferEmail('Questions : contact@exemple.fr. Candidatures : RH.Lyon@Exemple.fr')).toBe('rh.lyon@exemple.fr');
    expect(findOfferEmail('Écrivez à contact@exemple.fr')).toBe('contact@exemple.fr');
  });

  it('écarte les adresses qui ne servent pas à postuler', () => {
    expect(findOfferEmail('Vos données : dpo@exemple.fr. Ne pas répondre : no-reply@exemple.fr')).toBe('');
    expect(findOfferEmail('Exercer vos droits : rgpd@exemple.fr. Postuler : jobs@exemple.fr')).toBe('jobs@exemple.fr');
  });

  it('rend une chaîne vide sans adresse', () => {
    expect(findOfferEmail('')).toBe('');
    expect(findOfferEmail(undefined)).toBe('');
    expect(findOfferEmail('Postulez sur notre site : www.exemple.fr/carrieres')).toBe('');
  });
});

describe('liens de rédaction', () => {
  it('mailto : espaces en %20 et retours à la ligne en %0D%0A (RFC 6068)', () => {
    const url = mailtoUrl({
      to: 'rh@exemple.fr',
      subject: 'Candidature – Vendeuse',
      body: 'Bonjour,\n\nJe vous adresse ma candidature.',
    });
    expect(url).toBe(
      'mailto:rh@exemple.fr?subject=Candidature%20%E2%80%93%20Vendeuse&body=Bonjour%2C%0D%0A%0D%0AJe%20vous%20adresse%20ma%20candidature.',
    );
  });

  it('mailto : garde l’arobase de l’adresse et encode le reste', () => {
    expect(mailtoUrl({ to: ' camille+jobs@exemple.fr ' })).toBe('mailto:camille%2Bjobs@exemple.fr');
  });

  it('Gmail : fenêtre de rédaction préremplie', () => {
    const url = new URL(gmailComposeUrl({ to: 'rh@exemple.fr', subject: 'Relance : candidature', body: 'Bonjour,\nMerci' }));
    expect(`${url.origin}${url.pathname}`).toBe('https://mail.google.com/mail/');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      view: 'cm',
      fs: '1',
      to: 'rh@exemple.fr',
      su: 'Relance : candidature',
      body: 'Bonjour,\nMerci',
    });
  });

  it('met le message dans le lien quand il est court', () => {
    expect(composeLink('app', { to: 'rh@exemple.fr', subject: 'Objet', body: 'Bonjour' })).toEqual({
      href: 'mailto:rh@exemple.fr?subject=Objet&body=Bonjour',
      bodyIncluded: true,
    });
  });

  it('laisse le message hors du lien quand il dépasse la limite de la messagerie', () => {
    const message = { to: 'rh@exemple.fr', subject: 'Objet', body: 'é'.repeat(400) }; // 2 400 caractères encodés
    expect(composeLink('app', message)).toEqual({ href: 'mailto:rh@exemple.fr?subject=Objet', bodyIncluded: false });
    const gmail = composeLink('gmail', message);
    expect(gmail.bodyIncluded).toBe(true);
    expect(gmail.href.length).toBeLessThanOrEqual(GMAIL_MAX_LENGTH);
    const long = composeLink('gmail', { ...message, body: 'é'.repeat(1500) });
    expect(long.bodyIncluded).toBe(false);
    expect(new URL(long.href).searchParams.get('body')).toBeNull();
    expect(new URL(long.href).searchParams.get('to')).toBe('rh@exemple.fr');
  });
});
