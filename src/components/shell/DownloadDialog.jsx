import { useEffect, useRef, useState } from 'react';
import { CircleAlert, Eye, FileDown, Info, LoaderCircle, Palette, Printer, TriangleAlert } from 'lucide-react';
import Modal from './Modal';
import { currentPrintBrowser } from './browser';

function Option({ icon: Icon, title, badge, fileName, children, onClick, disabled, busy, autoFocus }) {
  return (
    <button
      type="button"
      className="dl-option"
      onClick={onClick}
      disabled={disabled}
      aria-busy={busy || undefined}
      data-autofocus={autoFocus || undefined}
    >
      <span className="dl-option-icon" aria-hidden="true">
        {busy ? <LoaderCircle size={20} className="spin" /> : <Icon size={20} />}
      </span>
      <span className="dl-option-text">
        <span className="dl-option-title">
          {title}
          {badge && <span className="badge badge-ok">{badge}</span>}
        </span>
        <span className="dl-option-desc">{children}</span>
        {fileName && (
          <span className="dl-option-file">
            Fichier : <code>{fileName}</code>
          </span>
        )}
      </span>
    </button>
  );
}

const pagesLabel = (n) => `${n} page${n > 1 ? 's' : ''}`;
// Pages d'un PDF direct préparé à l'ouverture ; rien si sa préparation a échoué (nouvel essai au clic).
const pagesNote = (pages, failed) =>
  pages ? `Ce PDF fait ${pagesLabel(pages)}.` : failed ? '' : 'Calcul du nombre de pages…';
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// Fenêtre « Télécharger » : PDF texte directs (ATS et design) ou impression du navigateur.
// Les PDF directs sont préparés dès l'ouverture (onPreparePdf, puis onPrepareDesignPdf) : la fenêtre
// annonce leur nombre de pages réel (celui du PDF ATS diffère de l'aperçu), et ce que le PDF design
// direct ne peut pas reprendre (emoji, police du système).
// previewPages : pages de l'aperçu ATS affiché (modèle ATS seulement), pour signaler un PDF direct plus long.
// designLabel : nom du modèle en couleur du CV (« Design », « Classique » ou « Expert »), celui du « PDF design » ;
// designLayout : sa mise en page en quelques mots (« deux colonnes »).
export default function DownloadDialog({
  view,
  fileBase,
  designFileBase = fileBase,
  nameMissing,
  template = 'design',
  designLabel = 'Design',
  designLayout = 'deux colonnes',
  previewPages = null,
  hasPhoto = false,
  altered = null,
  onPreparePdf,
  onPrepareDesignPdf,
  onDirectPdf,
  onShowAtsPreview,
  onShowDesignPreview,
  onPrint,
  onClose,
}) {
  const [busy, setBusy] = useState(null); // option en cours : 'ats' | 'design'
  const [error, setError] = useState(null); // { kind: 'ats' | 'design', message }
  const [prepared, setPrepared] = useState({ ats: null, design: null }); // { blob, name, pages, … }
  const [failed, setFailed] = useState({ ats: false, design: false }); // préparation échouée : pages inconnues
  const preparing = useRef({ ats: null, design: null });
  const [browser] = useState(currentPrintBrowser);
  // Chaque option a son nom de fichier : la version design ne remplace pas la version ATS.
  const fileName = `${fileBase}.pdf`;
  const designFileName = `${designFileBase}.pdf`;
  const isLetter = view === 'letter';

  useEffect(() => {
    if (isLetter) return undefined;
    let alive = true;
    const keep = (kind, promise) => {
      preparing.current[kind] = promise;
      // Un échec est signalé au clic sur l'option (nouvel essai), pas à l'ouverture.
      promise.then(
        (result) => alive && setPrepared((current) => ({ ...current, [kind]: result })),
        () => alive && setFailed((current) => ({ ...current, [kind]: true })),
      );
      return promise;
    };
    const ats = onPreparePdf ? keep('ats', onPreparePdf(fileName)) : Promise.resolve();
    // Le PDF design ensuite : les deux occupent le navigateur, le PDF ATS est le plus demandé.
    if (onPrepareDesignPdf) {
      keep(
        'design',
        ats
          .catch(() => {})
          .then(() => {
            if (!alive) throw new Error('Fenêtre fermée');
            return onPrepareDesignPdf(designFileName);
          }),
      );
    }
    return () => {
      alive = false;
    };
    // Une seule fois : la fenêtre est modale, le CV ne change pas tant qu'elle est ouverte.
  }, []);

  const direct = async (kind) => {
    setBusy(kind);
    setError(null);
    try {
      let result = prepared[kind] || (await preparing.current[kind]?.catch(() => null));
      if (!result) result = await (kind === 'design' ? onPrepareDesignPdf(designFileName) : onPreparePdf(fileName));
      await onDirectPdf(result);
      onClose();
    } catch (err) {
      console.error(err);
      const message = String(err?.message || 'Le PDF n’a pas pu être créé').trim();
      setError({ kind, message: /[.!?…]$/.test(message) ? message : `${message}.` });
      setBusy(null);
    }
  };

  const otherEngine = browser.id !== 'chromium';
  const backgroundsLabel = otherEngine ? 'Imprimer les arrière-plans' : 'Graphiques d’arrière-plan';
  const lost = altered?.fragments?.length ? altered : null;
  const symbols = altered?.symbols?.length ? altered.symbols : null;
  const pages = prepared.ats?.pages || 0;
  // Aperçu ATS (et son impression) sur moins de pages que le PDF direct, par exemple après
  // « Ajuster à 1 page » : c'est l'impression, fidèle à l'aperçu, qui est recommandée.
  const longerThanPreview = template === 'ats' && previewPages > 0 && pages > previewPages;
  const preferPrint = Boolean(lost) || longerThanPreview;
  // PDF design direct : caractères sans police dans le PDF (emoji…), police du système remplacée.
  const design = prepared.design;
  const designPages = design?.pages || 0;
  const designMissing = design?.missing?.length ? design.missing : null;
  const designSubstitutes = design?.substitutes?.length ? design.substitutes : null;
  const preferDesignPrint = Boolean(designMissing || designSubstitutes);
  // Ce que l'impression garde, elle : « tous les caractères », « la police », ou les deux.
  const designKept = [designMissing && 'tous les caractères', designSubstitutes && 'la police'].filter(Boolean).join(' et ');

  return (
    <Modal
      title={isLetter ? 'Télécharger la lettre' : 'Télécharger mon CV'}
      onClose={onClose}
      dismissible={!busy}
      size="lg"
      footer={
        <button type="button" className="btn" onClick={onClose} disabled={Boolean(busy)}>
          Fermer
        </button>
      }
    >
      {nameMissing && (
        <div className="callout callout-warn">
          <CircleAlert size={16} aria-hidden="true" />
          <p>Votre nom n’est pas encore renseigné : il n’apparaîtra ni sur le document ni dans le nom du fichier.</p>
        </div>
      )}

      <div className="dl-options">
        {isLetter ? (
          <Option
            icon={Printer}
            title="Lettre en PDF, via l’impression"
            fileName={fileName}
            onClick={() => onPrint('letter')}
            autoFocus
          >
            Votre navigateur crée un PDF texte au format A4, prêt à joindre à votre candidature.
          </Option>
        ) : (
          <>
            <div className="dl-option-group">
              <Option
                icon={FileDown}
                title="PDF ATS — téléchargement direct"
                badge={preferPrint ? null : 'Recommandé pour les sites carrières'}
                fileName={fileName}
                onClick={() => direct('ats')}
                disabled={Boolean(busy)}
                busy={busy === 'ats'}
                autoFocus={!preferPrint}
              >
                {busy === 'ats'
                  ? 'Préparation du PDF… (quelques secondes la première fois)'
                  : 'Une colonne sobre, sans photo ni couleurs de fond, texte lisible par les logiciels de recrutement, liens cliquables. Le fichier est téléchargé directement.'}
                <span className={`dl-option-pages${pages > 1 ? ' is-warn' : ''}`} aria-live="polite">
                  {pagesNote(pages, failed.ats)}
                </span>
              </Option>
              {longerThanPreview && (
                <p className="dl-option-note dl-option-note--warn">
                  <span>
                    Ce PDF a sa propre mise en page : il fait {pagesLabel(pages)}, contre {pagesLabel(previewPages)} dans
                    l’aperçu ATS. « PDF ATS via l’impression » reprend exactement l’aperçu.
                  </span>
                </p>
              )}
              {template !== 'ats' && (
                <p className="dl-option-note">
                  <span>
                    Ce n’est pas la mise en page affichée à l’écran (modèle {designLabel}) : une seule colonne
                    {hasPhoto ? ', sans votre photo' : ''}, d’où un nombre de pages parfois différent.
                  </span>
                  {onShowAtsPreview && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onShowAtsPreview} disabled={Boolean(busy)}>
                      <Eye size={14} aria-hidden="true" />
                      Voir l’aperçu ATS
                    </button>
                  )}
                </p>
              )}
            </div>
            <Option
              icon={Printer}
              title="PDF ATS via l’impression"
              badge={preferPrint ? 'Recommandé pour votre CV' : null}
              fileName={fileName}
              onClick={() => onPrint('ats')}
              disabled={Boolean(busy)}
              autoFocus={preferPrint}
            >
              Même version une colonne, mise en page par votre navigateur
              {lost
                ? ', qui garde tous les caractères de votre CV.'
                : longerThanPreview
                  ? `, exactement comme l’aperçu ATS (${pagesLabel(previewPages)}).`
                  : '. Utile si le téléchargement direct ne fonctionne pas.'}
            </Option>
            <div className="dl-option-group">
              <Option
                icon={Palette}
                title="PDF design — téléchargement direct"
                badge={preferDesignPrint ? null : 'Pour un envoi par e-mail'}
                fileName={designFileName}
                onClick={() => direct('design')}
                disabled={Boolean(busy)}
                busy={busy === 'design'}
              >
                {busy === 'design'
                  ? 'Préparation du PDF… (quelques secondes la première fois)'
                  : template === 'ats'
                    ? `${capitalize(designLayout)} et vos couleurs : c’est le modèle ${designLabel}, et non l’aperçu affiché (modèle ATS). À envoyer directement à un recruteur. Le fichier est téléchargé directement.`
                    : `${capitalize(designLayout)} et vos couleurs, comme dans l’aperçu. À envoyer directement à un recruteur. Le fichier est téléchargé directement.`}
                <span className="dl-option-pages" aria-live="polite">
                  {pagesNote(designPages, failed.design)}
                </span>
              </Option>
              {template === 'ats' && onShowDesignPreview && (
                <p className="dl-option-note">
                  <span>Vérifiez sa mise en page avant de l’envoyer : elle n’est pas affichée en ce moment.</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={onShowDesignPreview}
                    disabled={Boolean(busy)}
                  >
                    <Eye size={14} aria-hidden="true" />
                    Voir l’aperçu {designLabel}
                  </button>
                </p>
              )}
            </div>
            <Option
              icon={Printer}
              title="PDF design via l’impression"
              badge={preferDesignPrint ? 'Recommandé pour votre CV' : null}
              fileName={designFileName}
              onClick={() => onPrint('design')}
              disabled={Boolean(busy)}
            >
              Même version {designLabel}, mise en page par votre navigateur
              {preferDesignPrint
                ? `, qui garde ${designKept} de votre CV.`
                : '. Utile si le téléchargement direct ne fonctionne pas.'}
            </Option>
          </>
        )}
      </div>

      {lost && (
        <div className="callout callout-warn" role="note">
          <TriangleAlert size={16} aria-hidden="true" />
          <p>
            <strong>Le PDF direct ne peut pas écrire certains caractères de votre CV :</strong>{' '}
            {lost.fragments.map((f) => `« ${f} »`).join(', ')}
            {lost.more ? '…' : ''}. Ils y seraient simplifiés (« Ș » devient « S ») ou retirés. Choisissez plutôt{' '}
            <strong>PDF ATS via l’impression</strong> : même version une colonne, avec tous vos caractères.
          </p>
        </div>
      )}

      {symbols && !isLetter && (
        <div className="callout" role="note">
          <Info size={16} aria-hidden="true" />
          <p>
            Les emoji et symboles de votre CV ({symbols.join(' ')}) ne sont pas repris dans le{' '}
            <strong>PDF ATS — téléchargement direct</strong> : ils gênent les logiciels de recrutement et n’y
            apportent aucun mot-clé.{lost ? '' : ' Le reste du texte est intact.'}
          </p>
        </div>
      )}

      {designMissing && !isLetter && (
        <div className="callout callout-warn" role="note">
          <TriangleAlert size={16} aria-hidden="true" />
          <p>
            <strong>Le PDF design direct ne peut pas écrire certains caractères de votre CV :</strong>{' '}
            {designMissing.map((c) => `« ${c} »`).join(', ')}. Ils en seraient retirés. Pour les garder, choisissez
            plutôt <strong>PDF design via l’impression</strong>.
          </p>
        </div>
      )}

      {designSubstitutes && !isLetter && (
        <div className="callout" role="note">
          <Info size={16} aria-hidden="true" />
          <p>
            {designSubstitutes.map(({ from, to }) => (
              <span key={from}>
                La police <strong>{from}</strong>, celle de votre ordinateur, ne peut pas être intégrée au{' '}
                <strong>PDF design — téléchargement direct</strong> : elle y est remplacée par {to}.{' '}
              </span>
            ))}
            Pour la garder, choisissez <strong>PDF design via l’impression</strong>, ou une autre police dans
            « Apparence ».
          </p>
        </div>
      )}

      {(browser.ios || (browser.id === 'firefox' && !isLetter)) && (
        <div className="callout callout-warn">
          <TriangleAlert size={16} aria-hidden="true" />
          <p>
            {browser.ios ? (
              <>
                <strong>
                  Sur iPhone et iPad, {isLetter ? 'la lettre s’enregistre' : 'un PDF « via l’impression » s’enregistre'}{' '}
                  depuis la fenêtre d’impression.
                </strong>{' '}
                Suivez les étapes ci-dessous : il n’y a ni imprimante ni marges à choisir.
              </>
            ) : (
              // La version design est découpée en pages par l'application (src/lib/pageGeometry.js), pour
              // l'impression comme pour le PDF direct : vérifiée avec les moteurs de Chrome / Edge et de
              // Safari, pas avec celui de Firefox.
              <>
                <strong>Vous utilisez {browser.name}.</strong> Les PDF design sont vérifiés avec Chrome, Edge et
                Safari : si le PDF ne ressemble pas à l’aperçu, créez-le depuis l’un d’eux.
              </>
            )}
            {!isLetter && (
              <>
                {' '}
                Le <strong>PDF ATS — téléchargement direct</strong>, lui, fonctionne dans tous les navigateurs.
              </>
            )}
          </p>
        </div>
      )}

      {error && (
        <div className="callout callout-danger" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <p>
            {error.message}{' '}
            {error.kind === 'design'
              ? 'Vous pouvez aussi choisir « PDF design via l’impression » : même mise en page.'
              : 'Vous pouvez aussi choisir « PDF ATS via l’impression » : le résultat est équivalent.'}
          </p>
        </div>
      )}

      <div className="dl-help">
        {browser.ios ? (
          <>
            <strong>Pour enregistrer le PDF sur iPhone ou iPad</strong>, après avoir touché l’option {isLetter ? 'ci-dessus' : 'choisie'} :
            <ol>
              <li>
                dans la fenêtre d’impression, touchez l’icône <strong>Partager</strong> (le carré avec une flèche vers
                le haut) ;
              </li>
              <li>
                choisissez <strong>Enregistrer dans Fichiers</strong>, puis un dossier (par exemple « Sur mon
                iPhone ») ;
              </li>
              <li>joignez ensuite ce fichier à votre candidature depuis l’app Fichiers ou votre messagerie.</li>
            </ol>
          </>
        ) : browser.android ? (
          <>
            <strong>Pour enregistrer le PDF sur Android</strong>, après avoir touché l’option {isLetter ? 'ci-dessus' : 'choisie'} :
            <ol>
              <li>
                en haut de la fenêtre d’impression, choisissez l’imprimante <strong>Enregistrer au format PDF</strong>{' '}
                (et non une imprimante) ;
              </li>
              <li>
                touchez le bouton <strong>PDF</strong> (rond, avec une flèche vers le bas) ;
              </li>
              <li>choisissez un dossier (par exemple « Téléchargements »), puis touchez <strong>Enregistrer</strong>.</li>
            </ol>
          </>
        ) : (
          <>
            <strong>Si vous passez par l’impression</strong>, dans la fenêtre qui s’ouvre :
            <ol>
              <li>
                Destination : <strong>Enregistrer au format PDF</strong> (et non une imprimante) ;
              </li>
              <li>
                Marges : <strong>Par défaut</strong> ;
              </li>
              <li>
                décochez <strong>En-têtes et pieds de page</strong>
                {otherEngine ? '' : ' (dans « Plus de paramètres »)'}, sinon l’adresse de la page et la date
                s’impriment dans les marges{isLetter ? '.' : ' ;'}
              </li>
              {!isLetter && (
                <li>
                  pour la version design, cochez <strong>{backgroundsLabel}</strong>
                  {otherEngine ? '' : ' (dans « Plus de paramètres »)'} pour garder les couleurs.
                </li>
              )}
            </ol>
          </>
        )}
      </div>
    </Modal>
  );
}
