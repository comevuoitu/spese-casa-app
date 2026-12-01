# Spese di casa

A small app for keeping track of household expenses: condominium fees (yearly budgets, instalments, final statements), electricity, gas and internet bills (with the real cost per kWh), Italian local taxes (TARI and IMU), home works with tax deductions, questions for the building manager, deadlines, vehicles and driving licences.

**Open the app:** https://comevuoitu.github.io/spese-casa-app/

It installs on iPhone, iPad, Android, Mac and PC, and works offline. Optionally, the Google script can put upcoming deadlines into one of your Google Calendars, so your phone reminds you even when the app is closed. The app's interface is in Italian; the guide is in Italian and English.

## Use it with your own data

Everyone uses this same published app, so app updates reach everyone automatically. Each user keeps their data on **their own Google Drive**, through a small Google Apps Script protected by a secret key they choose. Whoever publishes the app cannot see anyone's data, and this repository contains no personal data.

To start, open the app and tap "Prima volta? Leggi la guida · Guide". In short:

1. Create a Google Apps Script project in your Google account and paste the script from [`script-google.txt`](https://comevuoitu.github.io/spese-casa-app/script-google.txt) (it contains no key: you write your own).
2. Deploy it as a web app ("Execute as: Me", "Who has access: Anyone") and copy the address ending in `/exec`.
3. Open the app, enter the script address and your key, and choose "Inizia da zero" (start from scratch).

The full step-by-step guide is in [`guide.txt`](guide.txt) (English) and [`guida.txt`](guida.txt) (Italian). It is written so that a person, or an AI assistant helping them, can follow it.

## Repository contents

| File | Purpose |
|---|---|
| `index.html`, `app.js`, `art.js`, `styles.css` | the app |
| `sw.js`, `manifest.webmanifest`, `icons/` | installation and offline use |
| `lib/exceljs.min.js` | Excel file generation (ExcelJS, MIT) |
| `script-google.txt` | the Google Apps Script each user copies (no key inside) |
| `guide.txt`, `guida.txt` | the guide in English and Italian (also shown in the app) |
| `Versioni.txt` | version history (in Italian), with a note on whether the script needs updating |
| `LICENSE`, `TERZE-PARTI.txt` | licence and third-party components |

## Licence

Copyright (C) 2026 comevuoitu. Spese di casa is free software under the **GNU General Public License version 3** or later (see [`LICENSE`](LICENSE)): you may use, study, modify and share it; if you distribute a modified version, it must use the same licence with its source code available. There is no warranty. The licence covers the code, not your data, which stays on your own Google Drive. Third-party components are listed in [`TERZE-PARTI.txt`](TERZE-PARTI.txt).
