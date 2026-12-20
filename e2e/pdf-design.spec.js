import { test, expect, exampleResume } from './support/fixtures.js';
import {
  hasPoppler,
  pdfFonts,
  pdfGrayAt,
  pdfImages,
  pdfInfo,
  pdfLines,
  pdfPagesText,
  pdfRawText,
  pdfShadeDiff,
  pdfStrayPixels,
  pdfUrls,
  pdfWordBoxes,
  POPPLER_MISSING,
} from './support/pdf.js';

// PDF design en téléchargement direct (src/lib/designPdf/) : le modèle en couleur tel que l'affiche le
// navigateur, sans la fenêtre d'impression. Comparé au PDF que Chrome imprime pour la même version
// (« PDF design via l'impression ») : mêmes pages, mots aux mêmes endroits.

test.skip(() => !hasPoppler(), POPPLER_MISSING);

const UI_TEXT = ['Télécharger', 'Éditeur de CV', 'Enregistré', 'Apparence', 'Ajuster à 1 page', 'Taille réelle'];
const DIRECT = /PDF design — téléchargement direct/;
const PRINT = /PDF design via l’impression/;
const pagesLabel = (n) => `${n} page${n > 1 ? 's' : ''}`;

async function openDownload(page, app) {
  await app.toolbar.locator('.tb-download').click();
  const dialog = page.getByRole('dialog', { name: 'Télécharger mon CV' });
  await expect(dialog).toBeVisible();
  return dialog;
}

// Ouvre « Télécharger », attend le PDF design préparé, le télécharge. → { file, name, announced }.
async function downloadDesign(page, app) {
  const dialog = await openDownload(page, app);
  const option = dialog.getByRole('button', { name: DIRECT });
  await expect(option.locator('.dl-option-pages')).toHaveText(/^Ce PDF fait \d+ pages?\.$/, { timeout: 20_000 });
  const announced = Number((await option.locator('.dl-option-pages').textContent()).match(/\d+/)[0]);
  const download = await app.download(() => option.click());
  await expect(dialog).toHaveCount(0);
  return { ...download, announced };
}

// Même version imprimée par Chrome (styles d'impression, pages découpées par l'application).
async function printDesign(page, app, file) {
  await app.interceptPrint();
  const dialog = await openDownload(page, app);
  await dialog.getByRole('button', { name: PRINT }).click();
  await app.waitForPrintCall();
  await page.waitForTimeout(300);
  const pdf = await app.printToPdf(file);
  await app.finishPrint();
  return pdf;
}

// Morceaux d'un même mot, que pdftotext sépare quand ses lettres sont un peu écartées (titre en capitales
// espacées sous Linux, où Chrome arrondit au pixel les chasses des polices web, à l'impression comme dans
// le PDF direct) : recollés quand l'écart est bien plus petit qu'une espace. Le découpage exact varie d'un
// PDF à l'autre avec les chasses des polices intégrées, pas avec la place des lettres.
function joinFragments(words) {
  const out = [];
  for (const word of words) {
    const last = out.at(-1);
    const gap = last ? word.left - last.right : Infinity;
    if (last && Math.abs(word.top - last.top) < 0.2 && gap > -0.1 && gap < 0.15 * (word.bottom - word.top)) {
      Object.assign(last, { text: last.text + word.text, right: word.right, bottom: Math.max(last.bottom, word.bottom) });
    } else {
      out.push({ ...word });
    }
  }
  return out;
}

// Même rendu que le PDF imprimé par Chrome, page par page : mots placés au même endroit (même texte, à
// moins de `tolerance` mm), rien de dessiné en plus ou en moins (fonds, filets, puces, icônes, photo), à
// quelques points de lissage près, et mêmes teintes de fond, même très claires.
// drawing: false : les mots seulement, quand les deux PDF n'ont pas les mêmes dessins de lettres
// (police du système, que Chrome intègre et que le PDF direct remplace par une police standard).
function expectSamePdf(direct, printed, { tolerance = 0.6, strayPixels = 12, drawing = true } = {}) {
  const pages = pdfInfo(printed).pages;
  expect(pdfInfo(direct).pages).toBe(pages);
  for (let n = 1; n <= pages; n += 1) {
    if (drawing) {
      expect(pdfStrayPixels(direct, printed, n).length, `page ${n} : dessiné en plus`).toBeLessThanOrEqual(strayPixels);
      expect(pdfStrayPixels(printed, direct, n).length, `page ${n} : dessiné en moins`).toBeLessThanOrEqual(strayPixels);
    }
    expect(pdfShadeDiff(direct, printed, n), `page ${n} : teinte des fonds`).toBeLessThan(2);
    const ours = joinFragments(pdfWordBoxes(direct, n));
    const theirs = joinFragments(pdfWordBoxes(printed, n));
    // Hauteur d'un mot : celle de sa police. Avec d'autres dessins de lettres, le mot doit seulement
    // rester sur la même ligne.
    const sameLine = (a, b) =>
      drawing
        ? Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < tolerance
        : Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.bottom - a.top, b.bottom - b.top) / 2;
    const near = (a, b) => a.text === b.text && Math.abs(a.left - b.left) < tolerance && sameLine(a, b);
    const strays = ours.filter((w) => !theirs.some((t) => near(w, t))).map((w) => `${w.text} (${w.left.toFixed(1)}, ${w.top.toFixed(1)})`);
    const lost = theirs.filter((t) => !ours.some((w) => near(w, t))).map((t) => `${t.text} (${t.left.toFixed(1)}, ${t.top.toFixed(1)})`);
    expect(strays, `page ${n} : mots déplacés ou en trop`).toEqual([]);
    expect(lost, `page ${n} : mots absents`).toEqual([]);
  }
}

async function importCv(page, app, cv, name = 'cv.json') {
  await app.open();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Importer un fichier JSON/ }).click();
  await (await chooser).setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(cv)) });
  await expect(app.resume.locator('h1')).toHaveText(cv.personalInfo.name);
}

// Haut et bas de chaque page : le texte garde sa marge, jamais rogné au bord.
function expectMargins(file) {
  for (let n = 1; n <= pdfInfo(file).pages; n += 1) {
    const words = pdfWordBoxes(file, n);
    expect(Math.min(...words.map((w) => w.top)), `haut de la page ${n}`).toBeGreaterThan(7);
    expect(Math.max(...words.map((w) => w.bottom)), `bas de la page ${n}`).toBeLessThan(290);
  }
}

async function setFont(page, app, id) {
  await app.toolbarButton('Apparence').click();
  const panel = page.getByRole('complementary', { name: 'Apparence' });
  await panel.getByLabel('Police', { exact: true }).selectOption(id);
  await page.keyboard.press('Escape');
}

const longCv = (times = 3) => {
  const cv = structuredClone(exampleResume);
  cv.experiences = Array.from({ length: times }, (_, i) => cv.experiences.map((e) => ({ ...e, title: `${e.title} ${i + 1}` }))).flat();
  return cv;
};

test('PDF design direct : fichier nommé, comme l’impression, texte, polices et liens', async ({ page, app }) => {
  await app.loadExample();
  const download = await downloadDesign(page, app);
  expect(download.name).toBe('CV_Camille_Martin_couleur.pdf');
  await app.expectToast('PDF téléchargé : CV_Camille_Martin_couleur.pdf');
  const info = pdfInfo(download.file);
  expect(info.pageSize).toContain('(A4)');
  expect(info.pages).toBe(download.announced);
  await expect(app.pageBadge).toHaveText(pagesLabel(info.pages));
  expect(info.title).toBe('CV_Camille_Martin_couleur');
  expect(info.author).toBe('Camille Martin');

  const all = pdfPagesText(download.file).join(' ');
  for (const text of UI_TEXT) expect(all).not.toContain(text);
  for (const expected of ['Camille Martin', exampleResume.experiences[0].company, "CENTRES D'INTÉRÊT", 'camille-martin-exemple']) {
    expect(all).toContain(expected);
  }
  expect(all).not.toContain('camille-martinexemple');
  expect(pdfLines(download.file).filter((line) => /[a-z]-$/.test(line))).toEqual([]);
  // Libellés réservés aux lecteurs d'écran : absents, comme à l'impression.
  expect(all).not.toContain('E-mail :');
  // Polices du modèle intégrées en TrueType, jamais en Type 3.
  const fonts = pdfFonts(download.file);
  expect(fonts.filter((f) => f.type === 'Type 3')).toEqual([]);
  expect(fonts.every((f) => /Inter/.test(f.name))).toBe(true);
  // Liens cliquables.
  const urls = pdfUrls(download.file);
  expect(urls).toContain(`mailto:${exampleResume.personalInfo.email}`);
  expect(urls.some((u) => u.includes('linkedin.com/in/camille-martin-exemple'))).toBe(true);

  const printed = await printDesign(page, app, 'design-imprime.pdf');
  expectSamePdf(download.file, printed);
});

test('PDF design direct, modèle Classique avec l’aperçu ATS affiché : plusieurs pages, colonne jusqu’aux bords', async ({ page, app }) => {
  await importCv(page, app, longCv(3), 'cv-long.json');
  await app.setTemplate('Classique');
  await app.setTemplate('ATS (sobre)');

  const download = await downloadDesign(page, app);
  expect(download.name).toBe('CV_Camille_Martin_couleur.pdf');
  // Le PDF est celui du modèle en couleur, sans changer l'aperçu affiché.
  await expect(app.resume).toHaveClass(/resume-ats-template/);
  const { pages } = pdfInfo(download.file);
  expect(pages).toBeGreaterThanOrEqual(2);
  expect(pages).toBe(download.announced);

  // Chaque expérience une seule fois : rien de répété ni de perdu d'une page à l'autre.
  const all = pdfPagesText(download.file).join(' ');
  const occurrences = (text) => all.split(text).length - 1;
  for (const n of [1, 2, 3]) expect(occurrences(`${exampleResume.experiences[0].title} ${n}`)).toBe(1);
  expect(occurrences('Camille Martin')).toBe(1);
  expect(all).toContain('COMPÉTENCES');
  expectMargins(download.file);
  // Colonne vert foncé jusqu'aux bords de chaque page, y compris tout en bas de la dernière ; la colonne
  // principale reste blanche jusqu'au bord.
  for (let n = 1; n <= pages; n += 1) {
    for (const y of [0.002, 0.998]) {
      expect(pdfGrayAt(download.file, n, 0.01, y), `colonne, page ${n}, ${y < 0.5 ? 'haut' : 'bas'}`).toBeLessThan(128);
      expect(pdfGrayAt(download.file, n, 0.99, y), `page ${n}, bord droit`).toBe(255);
    }
  }
  const fonts = pdfFonts(download.file);
  expect(fonts.filter((f) => f.type === 'Type 3')).toEqual([]);
  expect(fonts.every((f) => /OpenSans/.test(f.name))).toBe(true);

  const printed = await printDesign(page, app, 'classique-imprime.pdf');
  expectSamePdf(download.file, printed);
});

for (const [label, heading] of [
  ['Expert', 'COMPÉTENCES'],
  ['Focus', 'FORMATION'],
]) {
  test(`PDF design direct, modèle ${label} : plusieurs pages, comme l’impression`, async ({ page, app }) => {
    await importCv(page, app, longCv(3), 'cv-long.json');
    await app.setTemplate(label);
    const download = await downloadDesign(page, app);
    const { pages } = pdfInfo(download.file);
    expect(pages).toBeGreaterThanOrEqual(2);
    expect(pages).toBe(download.announced);
    await expect(app.pageBadge).toHaveText(pagesLabel(pages));
    const all = pdfPagesText(download.file).join(' ');
    for (const expected of ['Camille Martin', `${exampleResume.experiences[0].title} 3`, heading, 'camille-martin-exemple']) {
      expect(all).toContain(expected);
    }
    expectMargins(download.file);
    const printed = await printDesign(page, app, `${label}-imprime.pdf`);
    expectSamePdf(download.file, printed);
  });
}

test('PDF design direct avec photo : la photo recadrée, à sa place', async ({ page, app }) => {
  await app.loadExample();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#ed-photo-pick').click();
  await (await chooser).setFiles(await app.generatedPng({ width: 600, height: 400 }));
  await expect(app.resume.locator('.profile-img img')).toBeVisible();

  const download = await downloadDesign(page, app);
  const images = pdfImages(download.file).filter((image) => image.type === 'image');
  expect(images).toHaveLength(1);
  expect(images[0].page).toBe(1);
  const printed = await printDesign(page, app, 'photo-imprime.pdf');
  expectSamePdf(download.file, printed);
});

test('emoji dans le CV : la fenêtre dit que le PDF design direct les retire, et recommande l’impression', async ({ page, app }) => {
  await app.loadExample();
  await page.locator('#ed-pi-title').fill('✨ Chargée de communication 🚀');
  const dialog = await openDownload(page, app);
  const direct = dialog.getByRole('button', { name: DIRECT });
  await expect(direct.locator('.dl-option-pages')).toHaveText(/^Ce PDF fait/, { timeout: 20_000 });
  await expect(dialog.locator('.callout', { hasText: 'Le PDF design direct ne peut pas écrire certains caractères' })).toContainText(
    '« ✨ », « 🚀 »',
  );
  await expect(dialog.getByRole('button', { name: PRINT })).toContainText('Recommandé pour votre CV');
  await expect(direct).not.toContainText('Pour un envoi par e-mail');
  const download = await app.download(() => direct.click());
  const text = pdfLines(download.file).join(' ');
  expect(text).toContain('Chargée de communication');
  expect(text).not.toMatch(/[✨🚀]/u);
  expect(pdfFonts(download.file).filter((f) => f.type === 'Type 3')).toEqual([]);
});

test('e-mail de candidature : le CV en couleur joint est ce PDF design, emoji signalés', async ({ page, app }) => {
  await app.loadExample();
  await page.locator('#ed-pi-title').fill('Chargée de communication 🚀');
  const reference = await downloadDesign(page, app);

  await app.view('Candidatures');
  const tracker = page.locator('.tracker');
  await tracker.getByRole('button', { name: 'Ajouter ma première candidature' }).click();
  const form = tracker.locator('form.tracker-form');
  await form.getByLabel('Entreprise').fill('Decathlon');
  await form.getByLabel('Version de CV utilisée').selectOption({ index: 1 });
  await form.getByLabel('E-mail du contact').fill('recrutement@decathlon-exemple.fr');
  await form.getByRole('button', { name: 'Ajouter' }).click();
  await tracker.locator('.tracker-row').getByRole('button', { name: 'E-mail de candidature : Decathlon' }).click();
  const dialog = page.getByRole('dialog', { name: 'E-mail de candidature' });

  // Rendu depuis le suivi, sans l'aperçu à l'écran : le même PDF que « Télécharger ».
  const colour = await app.download(() =>
    dialog.getByRole('button', { name: 'Télécharger le CV en couleur (PDF)' }).click(),
  );
  expect(colour.name).toBe(reference.name);
  expect(pdfPagesText(colour.file)).toEqual(pdfPagesText(reference.file));
  expectSamePdf(colour.file, reference.file, { tolerance: 0.05, strayPixels: 0 });
  // L'emoji, qu'aucune police du CV n'a, est retiré : la fenêtre le dit et renvoie vers l'impression.
  await expect(dialog.locator('.email-attach .callout')).toHaveText(
    'Ces caractères de votre CV manquent dans ce PDF : « 🚀 ». Pour garder tous les caractères, ouvrez cette version puis « Télécharger » › « PDF design via l’impression ».',
  );
});

test('police Georgia : remplacée par Times dans le PDF design direct, et la fenêtre le dit', async ({ page, app }) => {
  await app.loadExample();
  await setFont(page, app, 'georgia');
  const dialog = await openDownload(page, app);
  const direct = dialog.getByRole('button', { name: DIRECT });
  await expect(direct.locator('.dl-option-pages')).toHaveText(/^Ce PDF fait/, { timeout: 20_000 });
  await expect(dialog.locator('.callout', { hasText: 'La police Georgia' })).toContainText('elle y est remplacée par Times');
  await expect(dialog.getByRole('button', { name: PRINT })).toContainText('Recommandé pour votre CV');
  const download = await app.download(() => direct.click());
  const fonts = pdfFonts(download.file);
  expect(fonts.length).toBeGreaterThan(0);
  expect(fonts.every((f) => /^Times-/.test(f.name))).toBe(true);
  // Chaque mot à sa place et d'un seul tenant, malgré les chasses de Times, différentes de celles de Georgia.
  const text = pdfLines(download.file).join(' ');
  for (const expected of ['Camille Martin', 'Chargée de communication', 'campagnes multicanales']) expect(text).toContain(expected);
  const printed = await printDesign(page, app, 'georgia-imprime.pdf');
  expectSamePdf(download.file, printed, { drawing: false });
});

// Chaque police web du CV, intégrée telle quelle : mêmes mots aux mêmes endroits qu'à l'impression.
for (const [id, name] of [
  ['opensans', 'OpenSans'],
  ['roboto', 'Roboto'],
  ['montserrat', 'Montserrat'],
  ['raleway', 'Raleway'],
  ['nunito', 'Nunito'],
  ['worksans', 'WorkSans'],
  ['plexsans', 'IBMPlexSans'],
  ['helvetica', 'Helvetica'],
  ['lora', 'Lora'],
  ['merriweather', 'Merriweather'],
  ['sourceserif', 'SourceSerif4'],
  ['ptserif', 'PTSerif'],
  ['baskerville', 'LibreBaskerville'],
  ['plexserif', 'IBMPlexSerif'],
]) {
  test(`PDF design direct, police ${name} : intégrée, comme l’impression`, async ({ page, app }) => {
    await app.loadExample();
    await setFont(page, app, id);
    const download = await downloadDesign(page, app);
    const fonts = pdfFonts(download.file);
    expect(fonts.filter((f) => f.type === 'Type 3')).toEqual([]);
    expect(fonts.every((f) => f.name.replace(/^[A-Z]{6}\+/, '').startsWith(name)), JSON.stringify(fonts)).toBe(true);
    const raw = pdfRawText(download.file);
    for (const expected of ['Camille Martin', exampleResume.experiences[0].company]) expect(raw).toContain(expected);
    const printed = await printDesign(page, app, `${id}-imprime.pdf`);
    // Helvetica, police standard du PDF, n'y est pas intégrée : le lecteur de PDF dessine la sienne.
    expectSamePdf(download.file, printed, { drawing: id !== 'helvetica' });
  });
}

test('PDF design direct impossible (polices injoignables) : message en français, impression proposée', async ({
  page,
  app,
  consoleGuard,
}) => {
  consoleGuard.allow(/status of 503/);
  consoleGuard.allow(/Création du PDF design impossible/);
  consoleGuard.allow(/La création du PDF design a échoué/);
  // Fichiers WOFF que lit le PDF direct (l'aperçu, lui, utilise le WOFF2).
  await page.route(/\.woff(\?.*)?$/, (route) => route.fulfill({ status: 503, body: '' }));
  await app.loadExample();
  const dialog = await openDownload(page, app);
  const direct = dialog.getByRole('button', { name: DIRECT });
  // Préparation échouée : plus de « Calcul du nombre de pages… ».
  await expect(direct.locator('.dl-option-pages')).toHaveText('', { timeout: 20_000 });
  await direct.click();
  await expect(dialog.getByRole('alert')).toContainText('La création du PDF design a échoué.');
  await expect(dialog.getByRole('alert')).toContainText('« PDF design via l’impression » : même mise en page');
  await expect(dialog.getByRole('button', { name: PRINT })).toBeEnabled();
});
