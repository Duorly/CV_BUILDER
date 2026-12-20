import { test, expect } from './support/fixtures.js';

// k bis) Candidatures par e-mail : message préparé depuis le suivi, ouvert dans Gmail ou dans la
// messagerie de l'ordinateur, envoi confirmé → statut, dates et journal ; relances ; import
// d'une liste d'entreprises. L'application elle-même ne contacte aucun serveur.

const frenchDate = (iso) => iso.split('-').reverse().join('/');

// Gmail simulé : l'onglet ouvert par « Ouvrir dans Gmail » ne contacte jamais le vrai service.
async function fakeGmail(page) {
  await page
    .context()
    .route('https://mail.google.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Gmail (simulé)</title>' }),
    );
}

// Un lien mailto: lancerait l'application de messagerie du système : on note le lien à la place.
async function captureMailto(page) {
  await page.evaluate(() => {
    window.__mailto = [];
    document.addEventListener(
      'click',
      (event) => {
        const link = event.target.closest?.('a[href^="mailto:"]');
        if (!link) return;
        window.__mailto.push(link.href);
        event.preventDefault();
      },
      true,
    );
  });
}

async function openGmail(page, link) {
  const [gmail] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
  await gmail.waitForURL(/^https:\/\/mail\.google\.com\//);
  const url = new URL(gmail.url());
  await gmail.close();
  return url;
}

test('e-mail de candidature : message préparé, ouvert dans Gmail, CV joint, envoi noté', async ({ page, app }) => {
  await fakeGmail(page);
  await app.loadExample();
  await app.view('Candidatures');
  const tracker = page.locator('.tracker');
  await tracker.getByRole('button', { name: 'Ajouter ma première candidature' }).click();
  const form = tracker.locator('form.tracker-form');
  await form.getByLabel('Entreprise').fill('Decathlon');
  await form.getByLabel('Poste', { exact: true }).fill('Chargée de communication');
  await form.getByLabel('Version de CV utilisée').selectOption({ index: 1 });
  await form.getByLabel('Contact', { exact: true }).fill('Madame Dubois');
  await form.getByLabel('E-mail du contact').fill('recrutement@decathlon-exemple.fr');
  await form.getByRole('button', { name: 'Ajouter' }).click();

  const row = tracker.locator('.tracker-row');
  const label = 'Decathlon – Chargée de communication';
  await expect(row.getByLabel(`E-mail du contact : ${label}`)).toHaveValue('recrutement@decathlon-exemple.fr');
  await expect(tracker.getByRole('button', { name: /Envoyer les candidatures prêtes \(1\)/ })).toBeVisible();

  await row.getByRole('button', { name: `E-mail de candidature : ${label}` }).click();
  const dialog = page.getByRole('dialog', { name: 'E-mail de candidature' });
  await expect(dialog.getByLabel('Destinataire')).toHaveValue('recrutement@decathlon-exemple.fr');
  const subject = 'Candidature – Chargée de communication – Camille Martin';
  await expect(dialog.getByLabel('Objet')).toHaveValue(subject);
  const body = dialog.getByLabel('Message', { exact: true });
  await expect(body).toHaveValue(
    /^Bonjour Madame Dubois,\n\nJe vous adresse ma candidature au poste de Chargée de communication au sein de Decathlon\./,
  );
  // Le message se personnalise avant de partir.
  const text = await body.inputValue();
  await body.fill(text.replace('Vous trouverez', 'Votre magasin de Lyon m’a donné envie de vous écrire.\n\nVous trouverez'));

  // Le CV de la candidature se télécharge pour être joint : en couleur (lu par le recruteur), ou en version ATS.
  await expect(dialog.locator('.email-attach')).toContainText('Le CV en couleur est le modèle Design');
  const colour = await app.download(() =>
    dialog.getByRole('button', { name: 'Télécharger le CV en couleur (PDF)' }).click(),
  );
  expect(colour.name).toBe('CV_Camille_Martin_couleur.pdf');
  await expect(dialog.getByText(`${colour.name} téléchargé`)).toBeVisible();
  const ats = await app.download(() => dialog.getByRole('button', { name: 'Version ATS (PDF)' }).click());
  expect(ats.name).toBe('CV_Camille_Martin.pdf');
  await expect(dialog.getByText(`${ats.name} téléchargé`)).toBeVisible();

  // Rien n'est noté tant que le message n'a pas été ouvert dans la messagerie.
  await expect(dialog.getByLabel('Envoyer avec')).toHaveValue('gmail');
  const confirm = dialog.getByRole('button', { name: 'C’est envoyé' });
  await expect(confirm).toBeDisabled();
  const gmail = await openGmail(page, dialog.getByRole('link', { name: 'Ouvrir dans Gmail' }));
  expect(gmail.searchParams.get('view')).toBe('cm');
  expect(gmail.searchParams.get('to')).toBe('recrutement@decathlon-exemple.fr');
  expect(gmail.searchParams.get('su')).toBe(subject);
  expect(gmail.searchParams.get('body')).toContain('Votre magasin de Lyon m’a donné envie de vous écrire.');
  await expect(dialog.getByText(/Message ouvert dans Gmail/)).toBeVisible();

  await confirm.click();
  await expect(dialog).toHaveCount(0);
  const today = await app.todayIso();
  await expect(row.getByLabel(`Statut : ${label}`)).toHaveValue('envoyee');
  await expect(row.getByLabel(`Date d’envoi : ${label}`)).toHaveValue(today);
  await expect(row.getByLabel(`Date de relance : ${label}`)).toHaveValue(await app.todayIso(7));
  await expect(row.locator('.tracker-email-history')).toHaveText(`E-mails : candidature le ${frenchDate(today)}`);
  await app.expectToast('Candidature notée comme envoyée : Decathlon – Chargée de communication.');
  // La suite : l'e-mail de relance.
  await expect(row.getByRole('button', { name: `E-mail de relance : ${label}` })).toBeVisible();
  await expect(tracker.getByRole('button', { name: /Envoyer les candidatures prêtes/ })).toHaveCount(0);

  const library = await app.waitForSaved((lib) => lib?.applications[0]?.emails?.length === 1);
  expect(library.applications[0].emails[0]).toEqual({
    kind: 'candidature',
    date: today,
    to: 'recrutement@decathlon-exemple.fr',
    subject,
  });
});

test('relance arrivée à échéance : e-mail ouvert dans la messagerie, prochaine relance à J+7', async ({ page, app }) => {
  await app.startBlank();
  await app.view('Candidatures');
  const tracker = page.locator('.tracker');
  await tracker.getByRole('button', { name: 'Ajouter ma première candidature' }).click();
  const form = tracker.locator('form.tracker-form');
  await form.getByLabel('Entreprise').fill('Boulangerie Martin');
  await form.getByLabel('E-mail du contact').fill('contact@boulangerie-exemple.fr');
  await form.getByLabel('Statut').selectOption({ label: 'Envoyée' });
  await form.getByLabel('Date d’envoi').fill(await app.todayIso(-8));
  await form.getByRole('button', { name: 'Ajouter' }).click();
  const row = tracker.locator('.tracker-row');
  await expect(row.locator('.tracker-due')).toHaveText('Relance à faire');

  await captureMailto(page);
  await tracker.getByRole('button', { name: /Faire les relances par e-mail \(1\)/ }).click();
  const dialog = page.getByRole('dialog', { name: 'E-mail de relance' });
  await expect(dialog.getByLabel('Objet')).toHaveValue('Relance : candidature spontanée');
  await expect(dialog.getByLabel('Message', { exact: true })).toHaveValue(
    /^Bonjour,\n\nJe me permets de revenir vers vous au sujet de ma candidature spontanée, que je vous ai adressée le \d{1,2}(er)? \S+ \d{4}\./,
  );
  // CV vierge : aucune version liée, la fenêtre dit quoi joindre.
  await expect(dialog.getByText(/Aucune version de CV n’est associée à cette candidature/)).toBeVisible();

  await dialog.getByLabel('Envoyer avec').selectOption('app');
  await dialog.getByRole('link', { name: 'Ouvrir dans ma messagerie' }).click();
  const [href] = await page.evaluate(() => window.__mailto);
  expect(href).toMatch(
    /^mailto:contact@boulangerie-exemple\.fr\?subject=Relance%20%3A%20candidature%20spontan%C3%A9e&body=Bonjour%2C%0D%0A%0D%0AJe%20me%20permets/,
  );
  await expect(dialog.getByText(/Message ouvert dans votre messagerie/)).toBeVisible();
  await dialog.getByRole('button', { name: 'C’est envoyé' }).click();
  await expect(dialog).toHaveCount(0);

  await expect(row.getByLabel('Statut : Boulangerie Martin')).toHaveValue('relancee');
  await expect(row.getByLabel('Date de relance : Boulangerie Martin')).toHaveValue(await app.todayIso(7));
  await expect(row.locator('.tracker-due')).toHaveCount(0);
  await expect(tracker.getByRole('button', { name: /Faire les relances/ })).toHaveCount(0);
  await app.expectToast('Relance notée pour Boulangerie Martin');
  // La messagerie choisie est retenue pour la prochaine fois.
  expect(await page.evaluate(() => localStorage.getItem('cv-builder:mail-client'))).toBe('app');
});

test('importer une liste d’entreprises, puis enchaîner les e-mails de candidature', async ({ page, app }) => {
  await fakeGmail(page);
  await app.loadExample();
  await app.view('Candidatures');
  const tracker = page.locator('.tracker');
  await tracker.getByRole('button', { name: 'Importer une liste…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Importer une liste d’entreprises' });

  // Le modèle ne contient que la ligne de titres.
  const template = await app.download(() => dialog.getByRole('button', { name: 'Télécharger un modèle' }).click());
  expect(template.name).toBe('Modele_liste_entreprises.csv');
  expect(template.text().replace(/^﻿/, '').trim()).toBe("Entreprise;Poste;Contact;E-mail;Lien de l'offre;Notes");

  const csv = [
    'Entreprise;Poste;Contact;E-mail;Ville',
    'Fnac;Vendeuse conseil;Madame Leroy;recrutement@fnac-exemple.fr;Lyon',
    'Boulanger;;;jobs@boulanger-exemple.fr;Lille',
    'Darty;Conseillère;;;Paris',
    ';;;orphelin@exemple.fr;',
  ].join('\r\n');
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Choisir le fichier CSV…' }).click();
  await (await chooser).setFiles({ name: 'entreprises.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  const summary = dialog.locator('.import-contacts-summary');
  await expect(summary).toContainText('entreprises.csv : 4 lignes.');
  await expect(summary).toContainText('3 candidatures à ajouter');
  await expect(summary).toContainText('1 ligne sans entreprise ni poste, ignorée.');
  await expect(summary).toContainText('Colonne non reprise : Ville.');
  await dialog.getByRole('button', { name: 'Ajouter 3 candidatures' }).click();
  await expect(dialog).toHaveCount(0);
  await app.expectToast('3 candidatures ajoutées au suivi.');
  await expect(tracker.locator('.tracker-row')).toHaveCount(3);

  // Deux candidatures ont une adresse : la série les enchaîne, une par une.
  await tracker.getByRole('button', { name: /Envoyer les candidatures prêtes \(2\)/ }).click();
  const mail = page.getByRole('dialog', { name: 'Candidatures par e-mail' });
  const target = mail.locator('.email-target');
  await expect(target).toContainText('1 sur 2');
  await expect(target).toContainText('Fnac – Vendeuse conseil');
  await expect(mail.getByLabel('Message', { exact: true })).toHaveValue(/^Bonjour Madame Leroy,/);
  const gmail = await openGmail(page, mail.getByRole('link', { name: 'Ouvrir dans Gmail' }));
  expect(gmail.searchParams.get('to')).toBe('recrutement@fnac-exemple.fr');
  await mail.getByRole('button', { name: 'C’est envoyé' }).click();

  await expect(mail.locator('.email-flash')).toHaveText('Envoi noté : Fnac – Vendeuse conseil.');
  await expect(target).toContainText('2 sur 2');
  await expect(target).toContainText('Boulanger');
  await expect(mail.getByLabel('Objet')).toHaveValue('Candidature spontanée – Camille Martin');
  await expect(mail.getByRole('button', { name: 'C’est envoyé' })).toBeDisabled();
  await mail.getByRole('button', { name: 'Passer' }).click();
  await expect(mail).toHaveCount(0);
  await app.expectToast('Candidature notée comme envoyée : Fnac – Vendeuse conseil.');

  await expect(tracker.getByLabel('Statut : Fnac – Vendeuse conseil')).toHaveValue('envoyee');
  await expect(tracker.getByLabel('Statut : Boulanger')).toHaveValue('a_envoyer');
  await expect(tracker.getByRole('button', { name: /Envoyer les candidatures prêtes \(1\)/ })).toBeVisible();

  // Réimporter la même liste n'ajoute aucun doublon.
  await tracker.getByRole('button', { name: 'Importer une liste…' }).click();
  const again = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Choisir le fichier CSV…' }).click();
  await (await again).setFiles({ name: 'entreprises.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await expect(summary).toContainText('Aucune nouvelle candidature à ajouter.');
  await expect(summary).toContainText('3 lignes déjà présentes dans le suivi, ignorées.');
  await expect(dialog.getByRole('button', { name: 'Ajouter', exact: true })).toBeDisabled();
});

test('autre messagerie : adresse, objet et message copiés pour être collés', async ({ page, app }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await app.loadExample();
  await app.view('Candidatures');
  const tracker = page.locator('.tracker');
  await tracker.getByRole('button', { name: 'Ajouter ma première candidature' }).click();
  const form = tracker.locator('form.tracker-form');
  await form.getByLabel('Entreprise').fill('Orange');
  await form.getByLabel('E-mail du contact').fill('jobs@orange-exemple.fr');
  await form.getByRole('button', { name: 'Ajouter' }).click();

  await tracker.getByRole('button', { name: 'E-mail de candidature : Orange' }).click();
  const dialog = page.getByRole('dialog', { name: 'E-mail de candidature' });
  // Sans version liée, le message est signé avec les coordonnées de la version affichée.
  await expect(dialog.getByLabel('Message', { exact: true })).toHaveValue(
    /^Bonjour,\n\nJe vous adresse ma candidature spontanée pour rejoindre les équipes d’Orange\.[\s\S]*\nBien cordialement,\nCamille Martin\n/,
  );
  await dialog.getByLabel('Envoyer avec').selectOption('copy');
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await dialog.getByRole('button', { name: 'Copier l’adresse' }).click();
  await expect(dialog.locator('.email-footer-note')).toHaveText('Adresse copiée.');
  expect(await clipboard()).toBe('jobs@orange-exemple.fr');
  await dialog.getByRole('button', { name: 'Copier l’objet' }).click();
  expect(await clipboard()).toBe('Candidature spontanée – Camille Martin');
  await dialog.getByRole('button', { name: 'Copier le message' }).click();
  await expect(dialog.locator('.email-footer-note')).toHaveText('Message copié.');
  expect(await clipboard()).toMatch(/^Bonjour,\n\nJe vous adresse ma candidature spontanée/);

  await dialog.getByRole('button', { name: 'C’est envoyé' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(tracker.getByLabel('Statut : Orange')).toHaveValue('envoyee');
});
