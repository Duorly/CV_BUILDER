import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileUp, TriangleAlert } from 'lucide-react';
import Modal from '../shell/Modal';
import { CSV_MIME, decodeCsvBytes } from '../../lib/csv';
import { downloadText } from '../../lib/files';
import { joinNonEmpty } from '../../lib/schema';
import { contactListTemplate, parseContactList } from './contactImport';

// Fenêtre « Importer une liste d'entreprises » : un CSV tenu dans un tableur devient une série de
// candidatures « À envoyer ». Rien n'est ajouté avant d'avoir vu ce que le fichier contient.

const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
const PREVIEW_COUNT = 5;
// Une liste d'entreprises pèse quelques Ko : au-delà, ce n'est pas le bon fichier.
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export default function ImportContactsDialog({ applications, onImport, onClose }) {
  const inputRef = useRef(null);
  const [state, setState] = useState({ fileName: '', result: null, error: '' });
  const { result } = state;
  const count = result?.applications.length || 0;

  const onFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setState({
        fileName: file.name,
        result: null,
        error: 'Ce fichier est trop gros pour une liste d’entreprises (2 Mo au plus) : est-ce bien le bon fichier ?',
      });
      return;
    }
    try {
      const parsed = parseContactList(decodeCsvBytes(await file.arrayBuffer()), applications);
      setState({ fileName: file.name, result: parsed.error ? null : parsed, error: parsed.error || '' });
    } catch {
      setState({ fileName: file.name, result: null, error: 'Ce fichier n’a pas pu être lu.' });
    }
  };

  const footer = (
    <>
      <button type="button" className="btn" onClick={onClose}>
        Annuler
      </button>
      <button
        type="button"
        className="btn btn-primary"
        disabled={!count}
        onClick={() => onImport(result.applications)}
      >
        {count ? `Ajouter ${plural(count, 'candidature', 'candidatures')}` : 'Ajouter'}
      </button>
    </>
  );

  return createPortal(
    <>
      <Modal title="Importer une liste d’entreprises" onClose={onClose} size="lg" className="import-contacts" footer={footer}>
        <p>
          Votre liste d’entreprises est dans un tableur (Excel, LibreOffice, Google Sheets)&nbsp;? Enregistrez-la au
          format <strong>CSV</strong> : chaque ligne devient une candidature «&nbsp;À envoyer&nbsp;», prête pour
          l’e-mail de candidature.
        </p>
        <p>
          La première ligne donne le titre des colonnes, dans l’ordre de votre choix : <strong>Entreprise</strong>,{' '}
          <strong>Poste</strong>, <strong>Contact</strong>, <strong>E-mail</strong>, <strong>Lien de l’offre</strong>,{' '}
          <strong>Notes</strong>. L’entreprise ou le poste suffit : les autres colonnes sont facultatives.
        </p>
        <p className="field-hint">
          Utilisez des adresses données pour recevoir des candidatures : celle d’une offre, d’un site carrières, d’un
          recruteur rencontré. Un e-mail personnalisé, adressé à la bonne personne, a bien plus de chances d’aboutir
          qu’un envoi en nombre.
        </p>
        <div className="import-contacts-actions">
          <button
            type="button"
            className="btn"
            onClick={() => downloadText(contactListTemplate(), 'Modele_liste_entreprises.csv', CSV_MIME)}
          >
            <Download size={15} aria-hidden="true" /> Télécharger un modèle
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => inputRef.current?.click()} data-autofocus>
            <FileUp size={15} aria-hidden="true" /> Choisir le fichier CSV…
          </button>
        </div>

        {state.error && (
          <p className="callout callout-danger" role="alert">
            <TriangleAlert size={16} aria-hidden="true" />
            <span>{state.error}</span>
          </p>
        )}

        {result && (
          <div className="import-contacts-summary" role="status">
            <p>
              <strong>{state.fileName}</strong> : {plural(result.rows, 'ligne', 'lignes')}.
            </p>
            <ul className="plain-list">
              <li>
                {count
                  ? plural(count, 'candidature à ajouter', 'candidatures à ajouter')
                  : 'Aucune nouvelle candidature à ajouter.'}
              </li>
              {result.duplicates > 0 && (
                <li>
                  {plural(
                    result.duplicates,
                    'ligne déjà présente dans le suivi, ignorée',
                    'lignes déjà présentes dans le suivi, ignorées',
                  )}
                  .
                </li>
              )}
              {result.untitled > 0 && (
                <li>
                  {plural(result.untitled, 'ligne sans entreprise ni poste, ignorée', 'lignes sans entreprise ni poste, ignorées')}
                  .
                </li>
              )}
              {result.invalidEmails > 0 && (
                <li>
                  {result.invalidEmails > 1
                    ? `${result.invalidEmails} adresses e-mail semblent incomplètes : corrigez-les dans le tableau.`
                    : '1 adresse e-mail semble incomplète : corrigez-la dans le tableau.'}
                </li>
              )}
              {result.ignoredColumns.length > 0 && (
                <li>
                  {result.ignoredColumns.length > 1 ? 'Colonnes non reprises' : 'Colonne non reprise'} :{' '}
                  {result.ignoredColumns.join(', ')}.
                </li>
              )}
            </ul>
            {count > 0 && (
              <ul className="import-contacts-preview" aria-label="Aperçu des candidatures à ajouter">
                {result.applications.slice(0, PREVIEW_COUNT).map((app) => (
                  <li key={app.id}>
                    {joinNonEmpty([app.company, app.position], ' – ')}
                    {app.contactEmail && <span className="muted"> · {app.contactEmail}</span>}
                  </li>
                ))}
                {count > PREVIEW_COUNT && <li className="muted">… et {count - PREVIEW_COUNT} autres</li>}
              </ul>
            )}
          </div>
        )}
      </Modal>
      {/* Hors de la fenêtre : le champ caché n'entre pas dans le cycle de tabulation. */}
      <input
        ref={inputRef}
        type="file"
        accept=".csv,.txt,text/csv"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={onFile}
      />
    </>,
    document.body,
  );
}
