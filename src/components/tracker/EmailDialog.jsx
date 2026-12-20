import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  ExternalLink,
  FileDown,
  LoaderCircle,
  Palette,
  Paperclip,
  SkipForward,
  TriangleAlert,
} from 'lucide-react';
import Modal from '../shell/Modal';
import AutoGrowTextarea from '../letter/AutoGrowTextarea';
import { documentFileBase } from '../shell/fileNames';
import { pdfAlteredText } from '../pdf/pdfCoverage';
import { composeLink, isValidEmail, MAIL_CLIENTS } from '../../lib/email';
import { downloadBlob } from '../../lib/files';
import { renderDesignPdf, renderResumePdf } from '../../lib/pdfExport';
import { designStyleLabel, joinNonEmpty } from '../../lib/schema';
import { buildEmail, canIncludeLetter, previousEmailsTo, readMailClient, recipientFor, saveMailClient } from './emailUtils';
import { frenchDate } from './trackerUtils';

// Fenêtre « E-mail de candidature / de relance » : le message est préparé à partir de la candidature
// et de sa version de CV ; l'utilisatrice le relit, l'ouvre dans sa messagerie (Gmail, logiciel de
// messagerie ou copier-coller), y joint son CV, l'envoie, puis confirme ici. Avec plusieurs
// candidatures, la fenêtre les enchaîne une par une : rien n'est envoyé sans elle.
// Le CV à joindre est d'abord la version en couleur (PDF design direct) : l'e-mail va à un recruteur,
// qui le lit. La version ATS reste proposée, pour une entreprise qui passe les CV reçus dans un logiciel.

const appLabel = (app) => joinNonEmpty([app.company, app.position], ' – ') || 'candidature sans titre';

// Consigne affichée dans le pied de la fenêtre (toujours visible) une fois le message ouvert.
const OPENED_HINTS = {
  gmail: 'Message ouvert dans Gmail (nouvel onglet) : joignez-y votre CV, envoyez-le, puis cliquez sur « C’est envoyé ».',
  app: 'Message ouvert dans votre messagerie : joignez-y votre CV, envoyez-le, puis cliquez sur « C’est envoyé ». Rien ne s’est ouvert ? Choisissez « Gmail » ou « Autre messagerie ».',
  copy: 'Collez l’adresse, l’objet et le message dans un nouvel e-mail, joignez-y votre CV, envoyez-le, puis cliquez sur « C’est envoyé ».',
};

// Version qui signe le message : celle de la candidature, sinon la version affichée (nom et
// téléphone seulement : sa lettre et son offre visent une autre entreprise).
function senderCv(cv, cvs, currentCvId) {
  if (cv) return cv;
  const current = cvs.find((c) => c.id === currentCvId);
  return current ? { data: current.data, settings: current.settings } : null;
}

function initialDraft(key, { app, cv, sender, kind }) {
  const { address, fromOffer } = recipientFor(app, cv);
  return {
    key,
    to: address,
    fromOffer,
    ...buildEmail({ kind, app, cv: sender }),
    includeLetter: false,
    opened: false,
    notice: '',
    pdf: null,
  };
}

// queue : [{ id, kind }] avec kind 'candidature' | 'relance'.
// onSent(id, kind, { to, subject }) note l'envoi et retourne la candidature mise à jour.
// onClose(sent) : candidatures mises à jour par les envois confirmés pendant la séance.
export default function EmailDialog({ queue, applications, cvs, currentCvId, onSent, onClose }) {
  const uid = useId();
  const fieldId = (name) => `${uid}-${name}`;
  const [position, setPosition] = useState(0);
  const [sent, setSent] = useState([]);
  const [flash, setFlash] = useState('');
  const [client, setClient] = useState(readMailClient);
  const headRef = useRef(null);

  const item = queue[position];
  const app = item ? applications.find((a) => a.id === item.id) : null;
  const kind = item?.kind === 'relance' ? 'relance' : 'candidature';
  const cv = app ? cvs.find((c) => c.id === app.cvId) || null : null;
  const sender = senderCv(cv, cvs, currentCvId);
  const key = item ? `${position}:${item.id}:${kind}` : '';

  const [draft, setDraft] = useState(() => (app ? initialDraft(key, { app, cv, sender, kind }) : null));
  // Candidature suivante : le brouillon repart de son propre message.
  if (app && draft?.key !== key) setDraft(initialDraft(key, { app, cv, sender, kind }));

  const total = queue.length;
  const goNext = (nextSent = sent) => {
    if (position + 1 >= total) onClose(nextSent);
    else setPosition(position + 1);
  };

  // Candidature supprimée entre-temps (autre onglet) : on passe à la suivante.
  useEffect(() => {
    if (item && !app) goNext();
  });

  // À chaque candidature suivante, le focus revient en haut de la fenêtre (lecteurs d'écran).
  useEffect(() => {
    if (position > 0) headRef.current?.focus();
  }, [position]);

  if (!item || !app || !draft || draft.key !== key) return null;

  const set = (patch) => setDraft((d) => (d.key === key ? { ...d, ...patch } : d));
  const to = draft.to.trim();
  const toValid = isValidEmail(to);
  const clientInfo = MAIL_CLIENTS.find((c) => c.id === client) || MAIL_CLIENTS[0];
  const link = client === 'copy' ? null : composeLink(client, { to, subject: draft.subject, body: draft.body });
  const letterAvailable = canIncludeLetter(kind, cv);
  const hasLetter = Boolean(cv?.coverLetter?.body?.trim());
  const altered = cv ? pdfAlteredText(cv.data) : null;
  // Lettres que la version ATS simplifierait (« Ș » → « S ») ; ses emoji retirés, eux, ne la gênent pas.
  const lossyAts = Boolean(altered?.fragments.length);
  const working = draft.pdf?.state === 'working';
  const designLabel = designStyleLabel(cv?.settings);
  // PDF design téléchargé : caractères sans police (emoji…) retirés, police du système remplacée.
  const designDone = draft.pdf?.kind === 'design' && draft.pdf.state === 'done' ? draft.pdf : null;
  const designMissing = designDone?.missing?.length ? designDone.missing : null;
  const designSubstitutes = designDone?.substitutes?.length ? designDone.substitutes : null;
  const designKept = [designMissing && 'tous les caractères', designSubstitutes && 'la police']
    .filter(Boolean)
    .join(' et ');
  const footerNote = draft.notice || (draft.opened ? OPENED_HINTS[client] : '');

  const savedEmail = String(app.contactEmail || '').trim();
  let toHint = '';
  if (draft.fromOffer) toHint = 'Adresse trouvée dans le texte de l’offre : vérifiez qu’elle sert bien à recevoir les candidatures.';
  else if (!to) toHint = 'L’adresse du recruteur, ou celle que l’offre indique pour postuler.';
  else if (!toValid) toHint = 'Cette adresse semble incomplète.';
  else if (to.toLowerCase() !== savedEmail.toLowerCase()) {
    toHint = savedEmail ? 'Elle remplacera l’adresse notée dans le suivi.' : 'Elle sera notée comme adresse du contact.';
  }

  const already = previousEmailsTo(applications, to, app.id).map((other) => {
    const last = other.emails.filter((e) => e.to.trim().toLowerCase() === to.toLowerCase()).at(-1);
    return `${appLabel(other)} (${frenchDate(last.date)})`;
  });

  const copy = async (value, success) => {
    try {
      await navigator.clipboard.writeText(value);
      set({ opened: true, notice: success });
    } catch {
      set({ notice: 'La copie a échoué : sélectionnez le texte, puis copiez-le (Ctrl+C, ou ⌘+C sur Mac).' });
    }
  };

  const open = () => {
    set({ opened: true, notice: '' });
    if (!link.bodyIncluded) {
      copy(
        draft.body,
        'Le message est trop long pour passer par le lien : il a été copié. Collez-le dans le corps de l’e-mail (Ctrl+V, ou ⌘+V sur Mac).',
      );
    }
  };

  const changeClient = (id) => {
    setClient(id);
    saveMailClient(id);
    set({ notice: '' });
  };

  const toggleLetter = (includeLetter) =>
    set({ includeLetter, body: buildEmail({ kind, app, cv: sender, includeLetter }).body });

  // pdfKind : 'design' (CV en couleur, recommandé) ou 'ats'.
  const downloadCv = async (pdfKind) => {
    set({ pdf: { kind: pdfKind, state: 'working' } });
    try {
      const fileName = documentFileBase({
        kind: pdfKind,
        lang: cv.settings.lang,
        name: cv.data.personalInfo.name,
        company: cv.company,
      });
      const render = pdfKind === 'design' ? renderDesignPdf : renderResumePdf;
      const { blob, name, missing, substitutes } = await render({ data: cv.data, settings: cv.settings, fileName });
      downloadBlob(blob, name);
      set({ pdf: { kind: pdfKind, state: 'done', name, missing, substitutes } });
    } catch (error) {
      set({ pdf: { kind: pdfKind, state: 'error', message: error.message } });
    }
  };

  const confirmSent = () => {
    const updated = onSent(app.id, kind, { to, subject: draft.subject });
    const nextSent = updated ? [...sent, updated] : sent;
    setSent(nextSent);
    setFlash(`Envoi noté : ${appLabel(app)}.`);
    goNext(nextSent);
  };

  const skip = () => {
    setFlash('');
    goNext();
  };

  // Mode copier-coller : un bouton « Copier » à côté de l'adresse et de l'objet.
  const copyButton = (value, what, success) =>
    client === 'copy' && (
      <button
        type="button"
        className="btn btn-ghost btn-sm email-copy"
        onClick={() => copy(value, success)}
        disabled={!value}
        aria-label={`Copier ${what}`}
      >
        <Copy size={13} aria-hidden="true" /> Copier
      </button>
    );

  const title =
    kind === 'relance'
      ? total > 1
        ? 'Relances par e-mail'
        : 'E-mail de relance'
      : total > 1
        ? 'Candidatures par e-mail'
        : 'E-mail de candidature';

  let primary;
  if (client === 'copy') {
    primary = (
      <button
        type="button"
        className={`btn ${draft.opened ? '' : 'btn-primary'}`.trim()}
        onClick={() => copy(draft.body, 'Message copié.')}
        data-autofocus
      >
        <Copy size={15} aria-hidden="true" /> Copier le message
      </button>
    );
  } else if (toValid) {
    primary = (
      <a
        className={`btn ${draft.opened ? '' : 'btn-primary'}`.trim()}
        href={link.href}
        target={client === 'gmail' ? '_blank' : undefined}
        rel="noopener noreferrer"
        onClick={open}
        data-autofocus
      >
        <ExternalLink size={15} aria-hidden="true" /> {clientInfo.open}
      </a>
    );
  } else {
    primary = (
      <button type="button" className="btn btn-primary" disabled title="Indiquez d’abord l’adresse du destinataire">
        <ExternalLink size={15} aria-hidden="true" /> {clientInfo.open}
      </button>
    );
  }

  const footer = (
    <>
      <p className="email-footer-note" role="status">
        {footerNote}
      </p>
      <button type="button" className="btn" onClick={() => onClose(sent)}>
        {total > 1 ? 'Arrêter' : 'Fermer'}
      </button>
      {total > 1 && (
        <button type="button" className="btn" onClick={skip}>
          <SkipForward size={15} aria-hidden="true" /> Passer
        </button>
      )}
      {primary}
      <button
        type="button"
        className={`btn ${draft.opened ? 'btn-primary' : ''}`.trim()}
        onClick={confirmSent}
        disabled={!draft.opened || !toValid}
        title={draft.opened ? 'Noter l’envoi dans le suivi' : 'Ouvrez ou copiez d’abord le message'}
      >
        <Check size={15} aria-hidden="true" /> C’est envoyé
      </button>
    </>
  );

  return createPortal(
    <Modal title={title} onClose={() => onClose(sent)} size="lg" className="email-dialog" footer={footer}>
      {flash && (
        <p className="email-flash">
          <Check size={14} aria-hidden="true" /> {flash}
        </p>
      )}
      <div className="email-head">
        <p className="email-target" ref={headRef} tabIndex={-1}>
          {total > 1 && (
            <span className="badge">
              {position + 1} sur {total}
            </span>
          )}
          <span>
            <strong>{app.company || 'Entreprise non précisée'}</strong>
            {app.position ? ` – ${app.position}` : ''}
          </span>
        </p>
        <label className="email-client">
          <span>Envoyer avec</span>
          <select className="select" value={client} onChange={(e) => changeClient(e.target.value)}>
            {MAIL_CLIENTS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="field">
        <div className="email-label-row">
          <label className="field-label" htmlFor={fieldId('to')}>
            Destinataire
          </label>
          {copyButton(toValid ? to : '', 'l’adresse', 'Adresse copiée.')}
        </div>
        <input
          id={fieldId('to')}
          className="input"
          type="email"
          inputMode="email"
          autoComplete="off"
          value={draft.to}
          onChange={(e) => set({ to: e.target.value, fromOffer: false })}
          placeholder="ex. recrutement@exemple.fr"
          aria-invalid={to !== '' && !toValid}
          aria-describedby={toHint ? fieldId('to-hint') : undefined}
          data-autofocus={toValid ? undefined : true}
        />
        {toHint && (
          <p className="field-hint" id={fieldId('to-hint')}>
            {toHint}
          </p>
        )}
      </div>

      {already.length > 0 && (
        <p className="callout callout-warn">
          <TriangleAlert size={16} aria-hidden="true" />
          <span>
            Vous avez déjà écrit à cette adresse pour : {already.join(', ')}. Vérifiez qu’un nouvel e-mail est utile.
          </span>
        </p>
      )}

      <div className="field">
        <div className="email-label-row">
          <label className="field-label" htmlFor={fieldId('subject')}>
            Objet
          </label>
          {copyButton(draft.subject, 'l’objet', 'Objet copié.')}
        </div>
        <input
          id={fieldId('subject')}
          className="input"
          value={draft.subject}
          onChange={(e) => set({ subject: e.target.value })}
        />
      </div>

      <div className="field">
        <label className="field-label" htmlFor={fieldId('body')}>
          Message
        </label>
        <AutoGrowTextarea
          id={fieldId('body')}
          className="textarea email-body"
          rows={8}
          value={draft.body}
          onChange={(e) => set({ body: e.target.value })}
          aria-describedby={fieldId('body-hint')}
        />
        <p className="field-hint" id={fieldId('body-hint')}>
          Relisez et personnalisez le message : une phrase sur ce qui vous attire dans cette entreprise fait la
          différence.
        </p>
      </div>

      {letterAvailable && (
        <div className="check-field">
          <input
            type="checkbox"
            id={fieldId('letter')}
            checked={draft.includeLetter}
            onChange={(e) => toggleLetter(e.target.checked)}
            aria-describedby={fieldId('letter-hint')}
          />
          <div className="check-field-text">
            <label htmlFor={fieldId('letter')}>Mettre ma lettre de motivation dans le message</label>
            <span className="field-hint" id={fieldId('letter-hint')}>
              Le message est remplacé par la lettre de cette version de CV.
            </span>
          </div>
        </div>
      )}

      <section className="email-attach" aria-labelledby={fieldId('attach')}>
        <h3 className="email-attach-title" id={fieldId('attach')}>
          <Paperclip size={14} aria-hidden="true" /> Pièce jointe
        </h3>
        {cv ? (
          <>
            <p>
              Votre messagerie ne peut pas recevoir le CV automatiquement : téléchargez-le, puis joignez-le au message.
            </p>
            <div className="email-attach-row">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => downloadCv('design')}
                disabled={working}
                aria-busy={(working && draft.pdf.kind === 'design') || undefined}
              >
                {working && draft.pdf.kind === 'design' ? (
                  <LoaderCircle size={14} className="spin" aria-hidden="true" />
                ) : (
                  <Palette size={14} aria-hidden="true" />
                )}
                Télécharger le CV en couleur (PDF)
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => downloadCv('ats')}
                disabled={working}
                aria-busy={(working && draft.pdf.kind === 'ats') || undefined}
              >
                {working && draft.pdf.kind === 'ats' ? (
                  <LoaderCircle size={14} className="spin" aria-hidden="true" />
                ) : (
                  <FileDown size={14} aria-hidden="true" />
                )}
                Version ATS (PDF)
              </button>
              {draft.pdf?.state === 'done' && (
                <span className="email-attach-done">
                  <Check size={14} aria-hidden="true" /> {draft.pdf.name} téléchargé
                </span>
              )}
            </div>
            {draft.pdf?.state === 'error' && (
              <p className="email-error" role="alert">
                {draft.pdf.message}
                {draft.pdf.kind === 'design' && (
                  <>
                    {' '}
                    Joignez la version ATS, ou ouvrez cette version puis «&nbsp;Télécharger&nbsp;» › «&nbsp;PDF design
                    via l’impression&nbsp;».
                  </>
                )}
              </p>
            )}
            {(designMissing || designSubstitutes) && (
              <p className="callout callout-warn">
                <TriangleAlert size={16} aria-hidden="true" />
                <span>
                  {designMissing &&
                    `Ces caractères de votre CV manquent dans ce PDF : ${designMissing.map((c) => `« ${c} »`).join(', ')}. `}
                  {designSubstitutes?.map(({ from, to }) => `Ce PDF remplace la police ${from} par ${to}. `)}
                  Pour garder {designKept}, ouvrez cette version puis «&nbsp;Télécharger&nbsp;» › «&nbsp;PDF design via
                  l’impression&nbsp;».
                </span>
              </p>
            )}
            <p className="field-hint">
              Le CV en couleur est le modèle {designLabel} de «&nbsp;{cv.name}&nbsp;», à envoyer à un recruteur. La
              version ATS, une colonne sobre, convient si l’entreprise passe les CV reçus dans un logiciel de
              recrutement
              {hasLetter && !draft.includeLetter
                ? ' ; la lettre de motivation se télécharge depuis la vue « Lettre » de cette version'
                : ''}
              .
            </p>
            {lossyAts && (
              <p className="field-hint">
                Certains caractères de ce CV ne passent pas dans la version ATS : joignez plutôt le CV en couleur.
              </p>
            )}
          </>
        ) : (
          <p>
            Aucune version de CV n’est associée à cette candidature : choisissez-la dans la colonne «&nbsp;Version de
            CV&nbsp;» du tableau, ou joignez vous-même votre CV.
          </p>
        )}
      </section>
    </Modal>,
    document.body,
  );
}
