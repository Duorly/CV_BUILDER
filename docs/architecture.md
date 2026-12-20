# Architecture

CV Builder is a single-page React application with no backend. Everything (CVs, cover letters, job applications,
settings, API keys) lives in the user's browser. This document explains how the code is organised and the rules that
keep the printed and downloaded CVs reliable.

- [Stack](#stack)
- [Project structure](#project-structure)
- [Data](#data)
- [Templates](#templates)
- [Printing and page geometry](#printing-and-page-geometry)
- [Text extraction rules](#text-extraction-rules)
- [Direct ATS PDF](#direct-ats-pdf)
- [Direct design PDF](#direct-design-pdf)
- [Fonts](#fonts)
- [AI features](#ai-features)
- [Applications by e-mail](#applications-by-e-mail)
- [Tests](#tests)

## Stack

- **React 18** and **Vite 5**, plain JavaScript (JSX), plain CSS (one stylesheet per area, no CSS framework).
- **@react-pdf/renderer** for the direct ATS PDF download, **pdfkit** and **fontkit** for the direct design PDF.
- **@dnd-kit** for drag and drop, **lucide-react** for icons, **@fontsource/** packages for the bundled fonts.
- **Vitest** for unit tests, **Playwright** (driving the installed Google Chrome) for end-to-end tests, **poppler**
  to read the generated PDFs.

## Project structure

```
src/
├── main.jsx                 # entry point, ErrorBoundary around <App/>
├── fonts.js                 # bundled fonts (one static file per weight)
├── App.jsx                  # shared state (library, view, open dialog) and screen assembly
├── app/                     # app-level hooks and blocks: import/export, versions, AI, printing,
│                            #   undo/redo, welcome screen, workspace, banners, dialogs
├── components/
│   ├── shell/               # toolbar, version menu, Appearance pane, template picker, preview frame,
│   │                        #   dialogs, autosave
│   ├── editor/              # CV editing form
│   ├── templates/           # CV templates, page-break indicator, print styles
│   ├── letter/              # cover letter (editor + A4 rendering)
│   ├── tracker/             # job application tracker, application and follow-up e-mails, list import
│   ├── ai/                  # job-offer tailoring, translation, AI settings
│   ├── pdf/                 # direct PDF document (@react-pdf/renderer)
│   └── ErrorBoundary.jsx    # fallback screen
├── lib/
│   ├── schema.js            # data shape, defaults, normalizeData / normalizeSettings, template styles, fonts
│   ├── storage.js           # library, localStorage, import / export formats
│   ├── libraryActions.js    # operations on versions (add, duplicate, merge…)
│   ├── useHistory.js        # undo / redo
│   ├── labels.js            # CV labels in French and English
│   ├── pageGeometry.js      # A4 geometry shared by the preview and printing
│   ├── files.js             # file names, downloads, photo compression
│   ├── backup.js            # last export date, backup reminder
│   ├── typography.js        # French non-breaking spaces (display and PDF)
│   ├── pdfExport.js         # direct PDF downloads (ATS and design)
│   ├── designPdf/           # direct design PDF: the colour template as displayed, written with pdfkit
│   ├── ai/                  # Claude / Gemini: providers and keys, client, anonymisation,
│   │                        #   offer analysis, proposed changes, translation, cover letter
│   ├── email.js             # e-mail addresses, application address in a job offer, compose links
│   └── csv.js               # tracker CSV export, CSV reading (list import)
├── data/exampleResume.json  # fictional example CV (Camille Martin)
└── styles/                  # one stylesheet per area; app.css imports the UI ones in order
e2e/                         # Playwright specs, one file per feature; shared helpers in e2e/support/
scripts/                     # optional Node tools: recruiting addresses published on company websites
docs/                        # user guide (French), deployment, architecture
```

The UI text and the existing code comments are in French: the app is written for French-speaking job seekers.

## Data

- Everything is stored in `localStorage` under `cv-builder:library:v2`:
  `{ version, currentId, cvs: [...], applications: [...] }`. Each CV version holds `data` (the CV content),
  `settings` (appearance) and `coverLetter`.
- Each application holds its company, position, offer link, contact (`contactName`, `contactEmail`), status, send
  and follow-up dates (`YYYY-MM-DD`), linked CV version, notes, and `emails`: the log of the e-mails whose sending
  the user confirmed (`{ kind: 'candidature' | 'relance', date, to, subject }`).
- Other keys: `cv-builder:backup` (date of the last full export), the AI settings and keys (`lib/ai/providers.js`),
  and UI preferences (`cv-builder:appearance-open`, `appearance-width`, `editor-width`, `preview-zoom`,
  `mail-client`: the mail app chosen in the e-mail window).
- Every piece of external data (localStorage, imported file, AI response) goes through `normalizeData` /
  `normalizeSettings`: rendering code can assume every field exists and has the right type. Unknown values fall back
  to defaults.
- Imports accept a full backup, a single exported version, or the legacy v1 format (the raw CV object). Photos are
  only accepted as embedded images (`data:image/…`) and are re-encoded (cropped, EXIF metadata removed).
- Importing into an existing library merges by id (`mergeLibraries`): the most recent copy (`updatedAt`) wins.
- Autosave runs 500 ms after the last change, and immediately when the tab is hidden or closed. Two open tabs
  coordinate through the `storage` event; conflicting edits pause saving and let the user choose.

## Templates

`settings.template` is `'design'` (a colour template, printed by the browser) or `'ats'` (one sober column). The
colour template's look is `settings.designStyle`, listed in `DESIGN_STYLES` (`lib/schema.js`):

| `designStyle` | UI name   | Layout                                                                      | Component           |
| ------------- | --------- | --------------------------------------------------------------------------- | ------------------- |
| `modern`      | Design    | sidebar with name, contact details, skills (tags or list); main column      | `ResumeDesign.jsx`  |
| `classic`     | Classique | full-height dark sidebar; job title opens the page; keywords as text        | `ResumeClassic.jsx` |
| `focus`       | Focus     | full-width header; education in the sidebar; main column for experience     | `ResumeFocus.jsx`   |
| `expert`      | Expert    | one full-width column; dates in the left margin; built for two-page CVs     | `ResumeExpert.jsx`  |

The ATS template is `ResumeATS.jsx`. `components/templates/registry.js` maps settings to the component; the preview
and the template picker's thumbnails both use it.

- **Defaults per style**: `STYLE_DEFAULTS` holds each style's colours and font. `designStylePatch` switches style and
  replaces colours and font only if the user had not changed them.
- **Columns**: `SECTION_COLUMNS` gives each built-in section's column; `STYLE_COLUMNS` overrides it per style (Focus
  moves education to the sidebar); custom sections carry their own `column`. `isSingleColumn` tells the editor when
  column placement does not apply (ATS, Expert).
- **Shared rendering helpers** live in `templates/shared.js` (`prepare`, `renderableSections`, `themeStyle`,
  `displayColors`…) and `templates/parts.jsx` (`SrLabel`, `BreakableText`, `KeepCompounds`, `ContactItems`).
  Nothing empty or hidden is rendered: empty items, bullets and sections are filtered out before rendering.
- **Colours** are adjusted for contrast (`displayColors`): text and accents that would be unreadable on their
  background are darkened or lightened in the same hue. The Appearance pane lists which ones were adjusted.
- **Thumbnails**: every template accepts a `thumbnail` prop, which drops the `#resume-root` id and the page-break
  indicator. `components/shell/TemplatePicker.jsx` renders the first page of the CV in each template, scaled down.

### Adding a template

1. Add an entry to `DESIGN_STYLES` and `STYLE_DEFAULTS` (`lib/schema.js`), and `STYLE_COLUMNS` if sections move.
2. Write `components/templates/ResumeXxx.jsx` and `styles/resume-xxx.css`, starting from the closest existing
   template. Keep `id="resume-root"` (unless `thumbnail`), `PageBreakOverlay` with the template's print columns, and
   `.print-sidebar-bg` if the template has a coloured sidebar.
3. Register it in `components/templates/registry.js` and give it a tagline in `TemplatePicker.jsx`.
4. Update the copy that lists templates (Appearance pane hints, editor hints, the French user guide).
5. Add it to the template loop in `templates/__tests__/templates.test.js`, write a `describe` block for its
   specifics, an e2e spec, and a multi-page print test in `e2e/telechargement.spec.js`.

## Printing and page geometry

The colour templates and the cover letter are printed by the browser ("Save as PDF"). `lib/pageGeometry.js` holds the
geometry shared by the preview and print styles:

- **`design` mode** (colour templates): no `@page` margin, so a coloured sidebar can reach the page edges. The
  browser does not paginate these templates itself: print engines differ (Safari repeats neither the column padding
  at the top and bottom of each page nor the fixed sidebar background down to the bottom of the last page), and
  print dialogs add their own margins. Instead:
  - `paginateDesign` lays out each column on its own (the columns a template declares with `data-print-columns`, or
    the root), without its top and bottom padding, in a hidden multi-column container whose columns are one page's
    usable height. The browser places the breaks with its own rules (`break-inside`, headings kept with what
    follows, orphans and widows); each element and line of text is then matched with its position in the preview.
    Safari's multi-column layout ignores `break-after: avoid`: a heading left alone at the bottom of a page is moved
    to the next one, with the headings just before it on that page (forced column break, in the copy only). Chrome
    already keeps them together, so nothing changes there.
  - On `beforeprint`, `lib/printPages.js` builds the printed pages next to the preview: one 210 × 297 mm box per
    page, the sidebar background (`.print-sidebar-bg`) over its full height, and for each column a window onto the
    slice of the preview that belongs to that page, placed under the column's top padding. `print.css` prints only
    these pages; they are removed on `afterprint`. Whatever belongs to another page or column is hidden
    (`visibility: hidden`), not just clipped, so no text is extracted twice from the PDF.
  - The result is the same in Chrome, Edge and Safari (checked with WebKit's print engine), and matches the preview
    and its page count. If building the pages fails, the template's own print styles (`box-decoration-break:
    clone`, fixed `.print-sidebar-bg`) still give the right result in Chrome.
- **`ats` mode**: `@page` margins (14 mm × the Margins setting); the on-screen padding that stands for them is
  removed when printing.
- **Page count and page-break indicator**: `measurePrintLayout` uses the same pagination for colour templates. For
  the ATS template and the letter, it clones the document into a hidden multi-column container whose columns are the
  size of a printed page: the browser fragments it with the same engine it uses for printing, so the number of
  columns is the number of pages, and the position of each element gives the page breaks drawn in the preview
  (`PageBreakOverlay`).
- Before calling `window.print()`, the app waits for the displayed fonts to load (at most 3 s), so a font picked just
  before printing is not replaced by a fallback.

Safari draws pages slightly smaller than the PDF page it creates: a hairline (about 0.3 mm) stays white along the
top edge. Firefox has not been checked; the download dialog says so to Firefox users.

## Text extraction rules

Recruiting software (ATS) reads the text of the PDF. The templates follow a few rules, each backed by a test:

- Links and e-mail addresses break after `/` or `@`, or before a hyphen, never right after it (`BreakableText`):
  a hyphen at the end of a line is taken for a hyphenation and removed (`camille-martin-exemple` →
  `camille-martinexemple`).
- In narrow columns, hyphenated words stay on one line (`KeepCompounds`): `Information-Communication` must not become
  `InformationCommunication`. Date ranges break before the dash, never after it.
- Icons are hidden from extraction, and visually hidden labels (`SrLabel`, e.g. "E-mail : ") keep the extracted text
  meaningful.
- Uppercase headings keep a moderate letter spacing (≤ 0.06 em): wider spacing can be extracted as
  `F O R M A T I O N`, depending on the system's text rendering (seen on Linux with 0.08 em).

## Direct ATS PDF

`components/pdf/ResumePdfDocument.jsx` renders the ATS layout with `@react-pdf/renderer` (one column, same order and
titles), downloaded directly without the print dialog (`lib/pdfExport.js`). It uses the standard PDF font Helvetica,
so it does not depend on the browser, but only covers the Windows-1252 character set: `pdf/pdfCoverage.js` lists the
characters it would alter, and the download dialog then recommends printing instead. Its real page count is computed
when the dialog opens.

## Direct design PDF

The colour template (Design, Classique, Focus or Expert) can also be downloaded directly, without the print dialog
(`lib/designPdf/`, loaded on demand). It is not a second layout: the browser lays the CV out and the app writes what it
displays, so the PDF matches the preview and the printed PDF.

- `index.js` renders the colour template off screen (even when the ATS preview is displayed), waits for its fonts and
  images, then hands it to `capture.js`.
- `capture.js` reads the rendered DOM: boxes (backgrounds, borders, rounded corners, clipping), text character by
  character (`Range.getClientRects`, so line breaks, justification and spacing are the browser's), pseudo-elements
  (copied into real elements while measuring), images (`object-fit`), lucide icons (SVG shapes and their matrices)
  and links. Pages come from the same pagination as printing (`paginateDesign`, `pageWindows`); the sidebar
  background is the `.print-sidebar-bg` band with its `@media print` rules.
- `fonts.js` picks, for each character, the font the browser uses: the page's `@font-face` rules (family list,
  `unicode-range`, weight and style matching as in CSS Fonts), then the face's WOFF file, embedded as a TrueType subset
  (WOFF2 cannot be subset by fontkit). System families become the standard PDF fonts: Helvetica / Arial as Helvetica,
  Georgia as Times (reported as a substitution). Characters no font can write (emoji…) are left out and reported.
- `writer.js` writes the PDF with pdfkit: each glyph at its measured position (`TJ`, ligatures off, so the extracted
  text keeps real spaces and no "ﬁ"), synthetic bold and italic as Chrome draws them, and, like Chrome when printing,
  boxes, icons, images and baselines aligned on whole CSS pixels of the page. Standard fonts, whose widths differ
  from the displayed font, are stretched word by word (`Tz`) so no word is split when the text is extracted.
  Safari rounds each character's measured position to the pixel: `capture.js` detects it (unequal steps along a row
  of "x") and the writer then lets letters follow the font's advances from the start of each word. Chrome reports
  where it draws (on Linux it rounds web font advances to the pixel), so letters stay where measured.
- The download dialog prepares it when it opens (after the ATS PDF): it announces its page count, and recommends
  printing instead when characters would be left out or a system font replaced.

`e2e/pdf-design.spec.js` compares each direct design PDF with the PDF Chrome prints for the same CV: same pages, every
word within 0.6 mm, nothing drawn in addition or missing (rendered at 60 dpi) and the same background shades, for
every template, every font, a photo and multi-page CVs.

## Fonts

- The fonts offered in the Appearance pane are listed in `FONT_OPTIONS` (`lib/schema.js`), grouped by `FONT_GROUPS`.
  Except Helvetica / Arial and Georgia (system fonts), they are bundled with the app (`@fontsource/…` packages,
  imported in `src/fonts.js`): no request to Google Fonts, and the browser only downloads the fonts being displayed.
- They are **static files, one per weight**: Chrome embeds them as TrueType in printed PDFs. Variable fonts (such as
  Google Fonts' Inter) end up as Type 3 fonts, which some ATS read badly. Check with `pdffonts CV.pdf`: no "Type 3".
- Font files must stay files, never `data:` URLs (`assetsInlineLimit` in `vite.config.js`): the CSP would block them.
- There is no "system font" option: on macOS, Chrome embeds San Francisco as Type 3, without spaces between words.
- **Adding a font**: import its weights 400 to 800 and its 400 italic in `src/fonts.js`, add it to `FONT_OPTIONS`,
  then run `e2e/telechargement.spec.js`, which prints every font with three templates and checks that the PDF embeds
  it and that words are still separated, and add it to the font list of `e2e/pdf-design.spec.js` (direct design PDF:
  its WOFF files must be readable by fontkit). Lato, Source Sans 3, EB Garamond and Poppins were rejected: their narrow
  spaces disappear when the text is extracted ("CamilleMartin").

## AI features

The AI features (tailoring a CV to a job offer, translation, cover letter draft) are optional and call the provider
directly from the browser with the user's own API key: Anthropic (Claude) or Google (Gemini). Code is in `lib/ai/`.

- `providers.js` lists providers, models and cost estimates, and stores the API keys and settings in `localStorage`
  (a key can be forgotten from the settings); `client.js` performs the calls.
- `privacy.js` builds what is sent: the CV **without photo or contact details**, with the person's name, e-mail and
  phone replaced by placeholders (`[NOM]`, `[E-MAIL]`, `[TÉLÉPHONE]`) and restored in the answer. Hidden items are
  not sent.
- `changes.js` turns the model's answer into individual proposals the user accepts one by one. Proposals that change
  numbers, add bullets or mention keywords the user did not confirm are flagged and left unchecked.
- `translation.js` translates into a new version and lists items whose numbers changed.
- Every AI response goes through `normalizeData` before reaching the app.

## Applications by e-mail

The tracker prepares application and follow-up e-mails (`components/tracker/emailUtils.js`) from the application and
its CV version: subject, salutation with the contact's name, signature (name, phone, LinkedIn link), in the version's
language. The version's cover letter can replace the message.

- **The app never sends anything and contacts no server.** `lib/email.js` builds a link that opens the message in the
  user's own mailbox: Gmail's compose window (`https://mail.google.com/mail/?view=cm…`, a plain navigation in a new
  tab) or a `mailto:` link for the desktop mail app. A copy-paste mode covers every other webmail (Outlook.com has no
  documented compose link). No CSP change is involved.
- Links that would be too long (`MAILTO_MAX_LENGTH`, `GMAIL_MAX_LENGTH`) leave the body out, and the window copies it
  to the clipboard. Attachments cannot travel in such links: the window offers the application's CV version to
  download and attach, first as the direct design PDF (`renderDesignPdf`, read by the recruiter), then as the direct
  ATS PDF (`renderResumePdf`). Emoji dropped from the design PDF or a replaced system font are shown after the
  download, with the way to keep them (print).
- The user confirms each sending ("C’est envoyé"). `withEmailSent` then updates the status and dates (follow-up
  7 days later) and appends the e-mail to the application's log. Batches (ready applications, due follow-ups) walk
  the queue one application at a time; nothing is sent unattended.
- Contacts come from the user: typed in, read from the job offer pasted in a CV version (`findOfferEmail`, which
  prefers recruiting addresses and skips `dpo@`, `no-reply@`…), or imported from a CSV list
  (`components/tracker/contactImport.js`: columns recognised by their titles, Windows-1252 files from Excel
  decoded, duplicates skipped).
- The optional Node script `scripts/adresses-recrutement.mjs` (`npm run adresses`) produces such a list from the
  websites of companies the user names: robots.txt and Crawl-delay honoured, a few pages per site, only the
  company's own recruiting and generic addresses (named ones only from careers pages), no de-obfuscation, no
  guessing. Its tests (`scripts/__tests__/`, run by `npm test`) use a simulated web: no request leaves the machine.

## Tests

```bash
npm test            # unit tests (Vitest), about 1 s
npm run e2e         # end-to-end tests (Playwright + installed Google Chrome + poppler)
```

- **Unit tests** sit next to the code in `__tests__/` folders. Template tests render each template to static HTML and
  check what is (and is not) displayed; PDF tests render real PDFs and read their text.
- **End-to-end tests** build the app into a temporary folder (never `dist/`), serve it with `vite preview` on port
  4300 and drive Google Chrome. Each test starts from an empty browser and fails on any console error, uncaught
  exception or request to another server. Claude and Gemini are mocked (`e2e/support/ai-mock.js`): no real key, no
  billed call.
- `vite preview` serves the same security headers as production, so a resource blocked by the CSP fails the tests.
- PDF checks use poppler (`pdftotext`, `pdfinfo`, `pdffonts`, `pdftoppm`, `pdfimages`); without it, download and
  letter tests are skipped.
- Useful variables: `E2E_PORT` (other port), `E2E_DIST_DIR` (build folder), `E2E_CHANNEL=chromium` (Playwright's
  Chromium instead of Google Chrome, e.g. on Linux ARM: run `npx playwright install chromium` first).
- **Privacy guard**: drop an export of a real CV (yours) into `examples/`, which git ignores. Unit and e2e tests then
  check that none of its data (name, e-mail, phone, profile URLs) ends up in the source files or the production
  build. Without that file, these tests are skipped.
