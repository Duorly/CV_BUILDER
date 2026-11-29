import { parseCsv, toCsv } from '../../lib/csv';
import { isValidEmail } from '../../lib/email';
import { normalizeApplication } from '../../lib/storage';

// Import d'une liste d'entreprises tenue dans un tableur (Excel, LibreOffice, Google Sheets),
// enregistrée en CSV : chaque ligne devient une candidature « À envoyer ». Les colonnes sont
// reconnues à leur titre, dans n'importe quel ordre.

export const CONTACT_COLUMNS = ['Entreprise', 'Poste', 'Contact', 'E-mail', "Lien de l'offre", 'Notes'];

// Fichier modèle : la ligne de titres seule (une ligne d'exemple finirait importée par mégarde).
export const contactListTemplate = () => toCsv([CONTACT_COLUMNS]);

const normalizeTitle = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// Première règle qui reconnaît le titre, dans cet ordre : « E-mail du contact » est une adresse,
// « Nom de l'entreprise » une entreprise. Une colonne déjà trouvée n'est pas remplacée.
const COLUMN_RULES = [
  ['contactEmail', /\b(e ?mails?|mails?|courriels?)\b/],
  ['offerUrl', /\b(liens?|url|site|annonces?)\b/],
  ['company', /\b(entreprises?|societes?|company|employeurs?|organismes?|organisation|structure)\b/],
  ['position', /\b(postes?|intitule|position|job|metier)\b/],
  ['contactName', /\b(contacts?|recruteurs?|recruteuses?|interlocuteur|interlocutrice|nom|name)\b/],
  ['notes', /\b(notes?|commentaires?|remarques?)\b/],
];

// L'export CSV du suivi protège les cellules commençant par = + - @ d'une apostrophe (formules
// Excel) : on la retire à la relecture.
const cellText = (value) =>
  String(value ?? '')
    .trim()
    .replace(/^'(?=[=+\-@])/, '');

const sameText = (value) => normalizeTitle(value);

// Retourne { error } ou { applications, duplicates, untitled, invalidEmails, ignoredColumns, rows }.
// Une ligne est un doublon si le suivi (ou une ligne précédente) a déjà la même entreprise, le
// même poste et la même adresse : réimporter sa liste complétée n'ajoute que les nouvelles lignes.
export function parseContactList(text, existing = []) {
  const rows = parseCsv(text);
  if (rows.length === 0) return { error: 'Ce fichier est vide.' };

  const columns = {};
  const ignoredColumns = [];
  rows[0].forEach((title, index) => {
    const key = normalizeTitle(title);
    const rule = COLUMN_RULES.find(([field, pattern]) => !(field in columns) && pattern.test(key));
    if (rule) columns[rule[0]] = index;
    else if (String(title).trim()) ignoredColumns.push(String(title).trim());
  });
  if (!('company' in columns) && !('position' in columns)) {
    return {
      error:
        'Aucune colonne « Entreprise » ni « Poste » n’a été trouvée. La première ligne du fichier doit donner le titre des colonnes : Entreprise, Poste, Contact, E-mail, Lien de l’offre, Notes.',
    };
  }
  if (rows.length === 1) {
    return { error: 'Ce fichier ne contient que la ligne de titres : ajoutez une ligne par entreprise.' };
  }

  const keyOf = (app) => [app.company, app.position, String(app.contactEmail ?? '').trim().toLowerCase()].map(sameText).join('|');
  const seen = new Set(existing.map(keyOf));
  const result = { applications: [], duplicates: 0, untitled: 0, invalidEmails: 0, ignoredColumns, rows: rows.length - 1 };

  for (const row of rows.slice(1)) {
    const cell = (field) => (field in columns ? cellText(row[columns[field]]) : '');
    const fields = {
      company: cell('company'),
      position: cell('position'),
      contactName: cell('contactName'),
      contactEmail: cell('contactEmail'),
      offerUrl: cell('offerUrl'),
      notes: cell('notes'),
    };
    if (!fields.company && !fields.position) {
      result.untitled += 1;
      continue;
    }
    const key = keyOf(fields);
    if (seen.has(key)) {
      result.duplicates += 1;
      continue;
    }
    seen.add(key);
    if (fields.contactEmail && !isValidEmail(fields.contactEmail)) result.invalidEmails += 1;
    result.applications.push(normalizeApplication({ ...fields, status: 'a_envoyer', date: '' }));
  }
  return result;
}
