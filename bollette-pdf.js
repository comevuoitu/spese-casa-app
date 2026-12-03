/*
 * Spese di casa: legge le bollette in PDF sul dispositivo (nessun invio a server).
 * Copyright (C) 2026 comevuoitu. Software libero, licenza GNU GPL versione 3 o successiva. Nessuna garanzia.
 *
 * estraiTesto(file): testo del PDF con pdf.js (lib/pdf.min.js, Apache-2.0), caricato solo quando serve.
 * leggiBolletta(testo): riconosce fornitore e tipo e restituisce i campi trovati.
 * Regole scritte su bollette reali: Sorgenia (luce e gas) e Vodafone/Fastweb (internet di casa).
 * Per gli altri fornitori prova regole generiche e segnala che la lettura è parziale.
 */
(function (root) {
  "use strict";
  const MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
  const pad = n => String(n).padStart(2, "0");
  const iso = (d, m, y) => { y = +y; if (y < 100) y += 2000; return `${y}-${pad(m)}-${pad(d)}`; };
  const isoDMY = s => { const m = /(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/.exec(s || ""); return m ? iso(m[1], m[2], m[3]) : null; };
  const lastDay = (y, m) => new Date(Date.UTC(+y, +m, 0)).getUTCDate();
  const mese = s => MESI.indexOf(String(s || "").toLowerCase()) + 1;
  const num = s => { if (s == null) return null; const v = parseFloat(String(s).replace(/\./g, "").replace(",", ".")); return isNaN(v) ? null : v; };
  const first = (t, res) => { for (const re of res) { const m = re.exec(t); if (m) return m.slice(1).find(x => x != null); } return null; };
  const EUR = "(\\d{1,3}(?:\\.\\d{3})*,\\d{2})";

  async function estraiTesto(file, maxPagine) {
    const pdfjs = await import(new URL("lib/pdf.min.js", document.baseURI).href);
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("lib/pdf.worker.min.js", document.baseURI).href;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
    let out = "";
    for (let p = 1; p <= Math.min(doc.numPages, maxPagine || 8); p++) {
      const tc = await (await doc.getPage(p)).getTextContent();
      out += tc.items.map(i => i.str + (i.hasEOL ? "\n" : " ")).join("") + "\n";
    }
    doc.destroy();
    return out;
  }

  // "Ottobre 2026", "Settembre - Ottobre 2026", "dal 01/09/2026 al 31/10/2026"
  function periodo(t) {
    let m = /Periodo di fatturazione:?\s+(?:dal\s+)?(\d{1,2}\/\d{1,2}\/\d{4})\s*(?:-|al|a)\s*(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(t);
    if (m) return { dal: isoDMY(m[1]), al: isoDMY(m[2]) };
    m = /Periodo di fatturazione:?\s+([a-zà]+)(?:\s+(\d{4}))?\s*-\s*([a-zà]+)\s+(\d{4})/i.exec(t);
    if (m && mese(m[1]) && mese(m[3])) { const y1 = m[2] || (mese(m[1]) > mese(m[3]) ? +m[4] - 1 : m[4]);
      return { dal: iso(1, mese(m[1]), y1), al: iso(lastDay(m[4], mese(m[3])), mese(m[3]), m[4]) }; }
    m = /Periodo di fatturazione:?\s+([a-zà]+)\s+(\d{4})/i.exec(t);
    if (m && mese(m[1])) return { dal: iso(1, mese(m[1]), m[2]), al: iso(lastDay(m[2], mese(m[1])), mese(m[1]), m[2]) };
    m = /\bDal\s+(\d{1,2}\/\d{1,2}\/\d{4})\s+al\s+(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(t);
    if (m) return { dal: isoDMY(m[1]), al: isoDMY(m[2]) };
    return {};
  }

  function sorgenia(t, r) {
    r.fornitore = "Sorgenia";
    r.tipo = /SERVIZIO ENERGIA ELETTRICA|POD\s+IT\d/i.test(t) ? "luce" : /SERVIZIO GAS|GAS NATURALE|\bPDR\b|\bSmc\b/i.test(t) ? "gas" : null;
    r.importo = num(first(t, [new RegExp("TOTALE DA PAGARE\\s+" + EUR), new RegExp("TOTALE BOLLETTA\\s+" + EUR)]));
    r.scadenza = isoDMY(first(t, [/DA SALDARE ENTRO\s+(\d{2}\/\d{2}\/\d{4})/i, /entro il\s+(\d{2}\/\d{2}\/\d{4})/i]));
    r.fattura = first(t, [/N\.\s*fattura elettronica\s+([A-Z]{0,3}\d{6,})/i, /([A-Z]{1,3}\d{8,})\s+N\.\s*fattura/i, /\b(V\d{9,})\b/]);
    r.data = isoDMY(first(t, [/(\d{2}\/\d{2}\/\d{4})\s+Emessa il/i, /Emessa il\s+(\d{2}\/\d{2}\/\d{4})/i]));
    const c = /Consumo totale del periodo fatturato\s+(\d{1,3}(?:\.\d{3})*(?:,\d+)?)\s*(kWh|Smc)/i.exec(t);
    if (c) { r.consumo = num(c[1]); r.unita = /smc/i.test(c[2]) ? "Smc" : "kWh"; if (!r.tipo) r.tipo = r.unita === "Smc" ? "gas" : "luce"; }
    r.indirizzo = first(t, [/INDIRIZZO DEL PUNTO\s+(.+?)\s*-\s*\d{5}/i, /INDIRIZZO DI FORNITURA\s+(.+?)\s*-?\s*\d{5}/i]);
    if (/Addebito Diretto SEPA|\bSDD\b/i.test(t)) r.note.push("Pagamento con addebito automatico (SDD).");
    if (/consumi stimati|basata su\s+consumi\s+stimati/i.test(t)) r.note.push("Consumi stimati, non effettivi.");
    if (!/pagamenti risultano\s+regolari/i.test(t) && /insolut|non risultano pagat|risultano non pagat/i.test(t)) r.avvisi.push("La bolletta segnala pagamenti non regolari: controlla.");
    Object.assign(r, periodo(t));
  }

  function vodafone(t, r) {
    r.fornitore = "Vodafone"; r.tipo = "internet";
    r.fattura = first(t, [/NUMERO FATTURA:\s*([A-Z]{1,3}\d{6,})/i, /conto\s+telefonico\s+Vodafone\s+([A-Z]{1,3}\d{6,})/i, /Nr\.\s*Fattura non fiscale\s+([A-Z]{1,3}\d{6,})/i]);
    r.importo = num(first(t, [new RegExp("Importo totale\\s+" + EUR), new RegExp("Totale da pagare\\s+" + EUR)]));
    let m = /SCADENZA:\s*(\d{2})-(\d{2})-(\d{2,4})/i.exec(t);
    if (m) r.scadenza = iso(m[1], m[2], m[3]);
    else { m = /Scadenza\s+(\d{1,2})\s+([a-z]+)\s+(\d{4})/i.exec(t); if (m && mese(m[2])) r.scadenza = iso(m[1], mese(m[2]), m[3]); }
    m = /DATA FATTURA:\s*(\d{2})-(\d{2})-(\d{2,4})/i.exec(t);
    if (m) r.data = iso(m[1], m[2], m[3]);
    else { m = /emess[oa] il\s+(\d{1,2})\s+([a-z]+)\s+(\d{4})/i.exec(t); if (m && mese(m[2])) r.data = iso(m[1], mese(m[2]), m[3]); }
    Object.assign(r, periodo(t));
    m = /Indirizzo:\s*(.+?),\s*[A-Z]/.exec(t); if (m) r.indirizzo = m[1];
    m = /fatture risultano\s+non pagate:\s*(.+?)\s+per\s+un\s+totale\s+di\s+([\d.,]+)\s*Euro/i.exec(t);
    if (m) r.avvisi.push(`Vodafone segnala come non pagata: ${m[1].trim()} (${m[2]} €).`);
    if (/Bollettino Postale/i.test(t)) r.note.push("Pagamento con bollettino.");
  }

  function generica(t, r) {
    r.parziale = true;
    r.importo = num(first(t, [new RegExp("TOTALE DA PAGARE\\s*:?\\s*(?:€\\s*)?" + EUR, "i"), new RegExp("IMPORTO (?:TOTALE|DA PAGARE)\\s*:?\\s*(?:€\\s*)?" + EUR, "i"), new RegExp("TOTALE (?:BOLLETTA|FATTURA)\\s*:?\\s*(?:€\\s*)?" + EUR, "i")]));
    r.scadenza = isoDMY(first(t, [/scadenza[^0-9]{0,20}(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})/i, /entro il\s+(\d{1,2}\/\d{1,2}\/\d{4})/i]));
    r.fattura = first(t, [/(?:fattura|bolletta)\s*(?:n\.|n°|numero)\s*:?\s*([A-Z0-9\/-]{5,})/i]);
    const c = /(\d{1,3}(?:\.\d{3})*(?:,\d+)?)\s*(kWh|Smc)\b/i.exec(t);
    if (c) { r.consumo = num(c[1]); r.unita = /smc/i.test(c[2]) ? "Smc" : "kWh"; }
    r.tipo = /\bSmc\b|\bPDR\b/i.test(t) ? "gas" : /\bkWh\b|\bPOD\b/i.test(t) ? "luce" : /fibra|internet|telefon|adsl|ftth/i.test(t) ? "internet" : null;
    const f = /\b(A2A|Enel|Eni|Plenitude|Edison|Hera|Iren|Acea|Sorgenia|Octopus|Iberdrola|Engie|TIM|WindTre|Wind|Fastweb|Iliad|Vodafone|Sky)\b/i.exec(t);
    if (f) r.fornitore = f[1];
    Object.assign(r, periodo(t));
  }

  function leggiBolletta(testo) {
    const t = String(testo || "").replace(/[  ﻿]/g, " ").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n+/g, " ");
    const r = { note: [], avvisi: [] };
    if (/sorgenia/i.test(t)) sorgenia(t, r);
    else if (/vodafone|fastweb/i.test(t) && /conto telefonico|rete fissa/i.test(t)) vodafone(t, r);
    else generica(t, r);
    r.trovati = ["importo", "scadenza", "fattura", "dal", "al", "consumo"].filter(k => r[k] != null);
    return r;
  }

  const api = { estraiTesto, leggiBolletta };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.SpeseBollette = api;
})(typeof window !== "undefined" ? window : globalThis);
