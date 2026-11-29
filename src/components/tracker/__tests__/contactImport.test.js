import { describe, expect, it } from 'vitest';
import { toCsv } from '../../../lib/csv';
import { normalizeApplication } from '../../../lib/storage';
import { applicationsToCsv } from '../trackerUtils';
import { CONTACT_COLUMNS, contactListTemplate, parseContactList } from '../contactImport';

describe('parseContactList', () => {
  it('reconnaît les colonnes à leur titre, dans n’importe quel ordre', () => {
    const csv =
      "E-mail du recruteur;Société;Intitulé du poste;Nom du contact;Lien de l'annonce;Commentaires;Ville\r\n" +
      'rh@decathlon.fr;Decathlon;Vendeuse;Madame Dubois;https://exemple.fr/offre/1;Salon de l’emploi;Lyon\r\n';
    const result = parseContactList(csv);
    expect(result.error).toBeUndefined();
    expect(result.ignoredColumns).toEqual(['Ville']);
    expect(result.applications).toHaveLength(1);
    expect(result.applications[0]).toMatchObject({
      company: 'Decathlon',
      position: 'Vendeuse',
      contactName: 'Madame Dubois',
      contactEmail: 'rh@decathlon.fr',
      offerUrl: 'https://exemple.fr/offre/1',
      notes: 'Salon de l’emploi',
      status: 'a_envoyer',
      date: '',
      cvId: null,
      emails: [],
    });
  });

  it('ignore les doublons (déjà suivis ou répétés) et les lignes sans entreprise ni poste', () => {
    const existing = [normalizeApplication({ company: 'Fnac', position: 'Vendeuse', contactEmail: 'rh@fnac.fr' })];
    const csv = toCsv([
      ['Entreprise', 'Poste', 'E-mail'],
      ['FNAC', 'vendeuse', 'RH@fnac.fr'], // déjà dans le suivi (casse ignorée)
      ['Fnac', 'Caissière', 'rh@fnac.fr'], // même adresse, autre poste : gardée
      ['Boulanger', '', 'jobs@boulanger.fr'],
      ['Boulanger', '', 'jobs@boulanger.fr'], // répétée dans le fichier
      ['', '', 'orphelin@exemple.fr'],
      ['Darty', 'Conseiller', 'darty.fr'], // adresse incomplète : importée, signalée
    ]);
    const result = parseContactList(csv, existing);
    expect(result.applications.map((a) => `${a.company}/${a.position}`)).toEqual([
      'Fnac/Caissière',
      'Boulanger/',
      'Darty/Conseiller',
    ]);
    expect(result).toMatchObject({ rows: 6, duplicates: 2, untitled: 1, invalidEmails: 1, ignoredColumns: [] });
  });

  it('retire l’apostrophe que l’export CSV ajoute devant un début de formule', () => {
    const csv = toCsv([
      ['Entreprise', 'Notes'],
      ['Fnac', '- relancer en janvier'],
    ]);
    expect(parseContactList(csv).applications[0].notes).toBe('- relancer en janvier');
  });

  it('réimporter l’export du suivi n’ajoute rien', () => {
    const existing = [
      normalizeApplication({
        company: 'Fnac',
        position: 'Vendeuse',
        contactName: 'Madame Dubois',
        contactEmail: 'rh@fnac.fr',
        status: 'envoyee',
        date: '2026-11-02',
      }),
    ];
    const result = parseContactList(applicationsToCsv(existing, [], '2026-11-30'), existing);
    expect(result.applications).toEqual([]);
    expect(result.duplicates).toBe(1);
    expect(result.ignoredColumns).toContain('Statut');
  });

  it('explique ce qui ne va pas', () => {
    expect(parseContactList('').error).toMatch(/vide/);
    expect(parseContactList('Nom;Ville\nDupont;Lyon').error).toMatch(/Entreprise/);
    expect(parseContactList(contactListTemplate()).error).toMatch(/ligne de titres/);
  });

  it('le modèle donne les colonnes attendues, sans ligne d’exemple', () => {
    expect(contactListTemplate().replace(/^﻿/, '').trim()).toBe(CONTACT_COLUMNS.join(';'));
  });
});
