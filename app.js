/*
 * Spese di casa
 * Copyright (C) 2026 comevuoitu
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. This program is distributed WITHOUT ANY WARRANTY;
 * see the file LICENSE or https://www.gnu.org/licenses/gpl-3.0.html.
 */
"use strict";
/* Spese di casa: PWA. Data live in Google Drive (dati.json) through a personal Apps Script; a Google Sheet copy is rebuilt after each change. */

// ---------------------------------------------------------------- config & state
const VERSION = "2.5";
const LS = { cfg: "spese.cfg", cache: "spese.cache" };
const TEST = window.SPESE_TEST || null;
// "Segnala un problema": the app author's Google Form, shown inside the app. Answers go to the author's sheet.
// Only the technical field is filled in by the app (version, page, device); no data from the app is sent.
const FORM_URL = "https://docs.google.com/forms/d/e/1FAIpQLSfdHdexPrU8sIMFwB1b5PsFHDpryGTn8U60ymEhylxdbYUO_g/viewform";
const FORM_INFO = "entry.1287823686";

const S = { cfg: load(LS.cfg) || { url: "", key: "" }, data: null, etag: null, pending: [], sync: "idle", sheetUrl: null, excelTimer: null, flushTimer: null };

// names, addresses and people live only in the data on Google Drive (data.config), never in this public code
const IMM_DEF = { casa1: "Casa", box1: "Box", altre: "Altre case" };
const CFG = () => (S.data && S.data.config) || {};
const caseNome = k => ((CFG().immobili || {})[k] || {}).nome || IMM_DEF[k] || k || "";
const caseAddr = k => ((CFG().immobili || {})[k] || {}).indirizzo || "";
const caseDett = k => ((CFG().immobili || {})[k] || {}).dettagli || "";
const caseLong = k => caseAddr(k) ? (k === "box1" ? caseNome(k) + " " : "") + caseAddr(k) : caseNome(k);
const hasBox = () => CFG().box !== false;
const hasVeh = () => CFG().veicoli !== false;
const caseEntries = () => Object.keys(IMM_DEF).filter(k => k !== "box1" || hasBox()).map(k => [k, caseLong(k)]);
const TIPI = { condominio: "Condominio", straordinaria: "Straordinaria", tari: "TARI", imu: "IMU", casa: "Lavori e arredi", extra: "Extra box", luce: "Luce", gas: "Gas", internet: "Internet" };
const detrList = () => [""].concat((CFG().detrazioni || []).map(d => d.label));
const detrPct = l => { const d = (CFG().detrazioni || []).find(x => x.label === l); return d && d.pct ? d.pct / 100 : 0; };
const MESI = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];
const MESI_L = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];

// ---------------------------------------------------------------- helpers
function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function drop(k) { try { localStorage.removeItem(k); } catch (e) {} }
const $ = (s, r = document) => r.querySelector(s);
const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtE = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
const eur = v => (v == null || isNaN(v)) ? "–" : fmtE.format(v);
const r2 = v => Math.round(v * 100) / 100;
const pad = n => String(n).padStart(2, "0");
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const dmy = iso => iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : "–";
const toDate = iso => new Date(iso + "T12:00:00");
const daysTo = iso => Math.round((toDate(iso) - toDate(todayISO())) / 86400000);
const addDays = (iso, n) => { const d = toDate(iso); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const addMonths = (iso, n) => { const d = toDate(iso); const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); d.setDate(Math.min(day, last)); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const sum = (a, f) => r2(a.reduce((t, x) => t + (f(x) || 0), 0));
const uid = () => "M" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
function parseNum(raw) {
  let v = String(raw == null ? "" : raw).trim().replace(/[€\s]/g, "");
  if (v === "") return null;
  if (v.includes(",")) v = v.replace(/\./g, "").replace(",", ".");
  else if ((v.match(/\./g) || []).length > 1 || /^\d{1,3}\.\d{3}$/.test(v)) v = v.replace(/\./g, "");
  const n = Number(v); return isNaN(n) ? NaN : r2(n);
}
const inNum = v => v == null ? "" : String(v).replace(".", ",");
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 2600); }

// ---------------------------------------------------------------- domain
function stato(m) {
  if (m.stato === "riportata") return { t: "Riportata", c: "", open: false };
  if (m.stato === "chiusa") return { t: "Chiusa", c: "", open: false };
  if (m.pagato != null) {
    if (m.importo != null && m.pagato < m.importo - 0.009) return { t: "Pagata in parte", c: "warn", open: false };
    return { t: "Pagata", c: "ok", open: false };
  }
  if (m.importo == null) return { t: "Importo da definire", c: "", open: true, nd: true };
  if (!m.scadenza) return { t: "Senza scadenza", c: "warn", open: true, nd: true };
  const d = daysTo(m.scadenza);
  if (d < 0) return { t: `Scaduta da ${-d} ${d === -1 ? "giorno" : "giorni"}`, c: "crit", open: true, late: true };
  if (d <= 30) return { t: d === 0 ? "Scade oggi" : `Tra ${d} ${d === 1 ? "giorno" : "giorni"}`, c: "warn", open: true, soon: true };
  return { t: "Da pagare", c: "acc", open: true, later: true };
}
const M = () => S.data ? S.data.movimenti : [];
const G = () => S.data ? S.data.gestioni : [];
const openItems = (f = () => true) => M().filter(m => f(m) && stato(m).open);
function gestCalc(g) {
  const rate = M().filter(m => m.gestione === g.id).sort((a, b) => (a.ordine || 0) - (b.ordine || 0) || (a.scadenza || "").localeCompare(b.scadenza || ""));
  const voci = g.voci || [];
  const prev = sum(voci, v => v.prev);
  const hasCons = voci.some(v => v.cons != null);
  const cons = hasCons ? sum(voci, v => v.cons) : null;
  const previste = sum(rate.filter(m => m.stato !== "riportata"), m => m.importo);
  const pagato = sum(rate, m => m.pagato);
  const aperte = sum(rate.filter(m => stato(m).open), m => m.importo);
  const saldo = cons != null && g.saldoPrec != null ? r2(cons + g.saldoPrec - pagato) : null;
  const check = saldo != null && g.saldoAdmin != null ? r2(saldo - g.saldoAdmin) : null;
  const nRate = rate.filter(m => m.stato !== "riportata" && m.stato !== "chiusa").length;
  const nPag = rate.filter(m => m.pagato != null).length;
  const late = rate.filter(m => stato(m).late).length;
  return { rate, voci, prev, cons, previste, pagato, aperte, saldo, check, nRate, nPag, late, pct: previste > 0 ? Math.min(1, pagato / previste) : (nRate ? nPag / nRate : 0) };
}
function refDate(m) { return m.dataPag || m.al || m.scadenza || m.data || null; }

// ---------------------------------------------------------------- data ops (applied locally and replayed on conflicts)
function apply(data, op) {
  if (op.op === "mov") { const i = data.movimenti.findIndex(x => x.id === op.item.id); if (i >= 0) data.movimenti[i] = op.item; else data.movimenti.push(op.item); }
  if (op.op === "delmov") data.movimenti = data.movimenti.filter(x => x.id !== op.id);
  if (op.op === "delgest") data.gestioni = data.gestioni.filter(x => x.id !== op.id);
  if (op.op === "gest") { const i = data.gestioni.findIndex(x => x.id === op.item.id); if (i >= 0) data.gestioni[i] = op.item; else data.gestioni.push(op.item); }
  if (op.op === "delprom") data.promemoria = data.promemoria.filter(x => x.id !== op.id);
  if (op.op === "prom") { const i = data.promemoria.findIndex(x => x.id === op.item.id); if (i >= 0) data.promemoria[i] = op.item; else data.promemoria.push(op.item); }
  if (op.op === "conto" && !data.conti.includes(op.name)) data.conti.push(op.name);
  if (/^g(veh|delveh|item|delitem|pat|patente|delpatente|km|import|flag)$/.test(op.op)) applyGarage(data, op);
  if (op.op === "rekey") rekey(data);
  if (op.op === "config") data.config = op.config;
  // op "avvisi": nothing to change here; flush() recalculates data.avvisi before saving
  data.aggiornato = new Date().toISOString();
}
// 1.5: the old property codes (which spelled the street names) become neutral codes; only hashes of the old codes appear here
const fnv = s => { let h = 0x811c9dc5; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16); };
const OLDK = {"48e5a9d5": "casa1", "6ca926e8": "box1"};
const newKey = k => (k && OLDK[fnv(k)]) || k;
const newGid = id => { if (!id) return id; const i = id.indexOf("-"); return i > 0 && OLDK[fnv(id.slice(0, i))] ? OLDK[fnv(id.slice(0, i))] + id.slice(i) : id; };
const needsRekey = data => !data.config || data.movimenti.some(m => OLDK[fnv(m.casa || "")]) || data.gestioni.some(g => OLDK[fnv(g.casa || "")]);
function rekey(data) {
  data.movimenti.forEach(m => { m.casa = newKey(m.casa); if (m.gestione) m.gestione = newGid(m.gestione); });
  data.gestioni.forEach(g => { g.casa = newKey(g.casa); g.id = newGid(g.id); });
  (data.promemoria || []).forEach(p => { p.casa = newKey(p.casa); });
  if (!data.config) {
    const used = [...new Set(data.movimenti.map(m => m.detrazione).filter(Boolean))].sort();
    data.config = { immobili: { casa1: { nome: "Casa", indirizzo: "", dettagli: "" }, box1: { nome: "Box", indirizzo: "", dettagli: "" } },
      detrazioni: used.map(l => { const m = /(\d+(?:[.,]\d+)?)\s*%/.exec(l); return { label: l, pct: m ? parseFloat(m[1].replace(",", ".")) : 0 }; }), detrazioniTitolo: "Detrazioni" };
  }
}
function commit(op, msg) {
  apply(S.data, op);
  S.pending.push(op);
  persistCache();
  render();
  if (msg) toast(msg);
  clearTimeout(S.flushTimer);
  S.flushTimer = setTimeout(flush, 500);
}
function persistCache() { save(LS.cache, { data: S.data, etag: S.etag, pending: S.pending, url: S.cfg.url, sheetUrl: S.sheetUrl }); }

// ---------------------------------------------------------------- backend: Google Apps Script "ponte" in your Google Drive
// Every call is a POST with text/plain body (no CORS preflight). The script checks the secret key.
async function api(action, payload = {}) {
  if (!S.cfg.url) throw Object.assign(new Error("App non collegata"), { setup: true });
  let r;
  try {
    r = await fetch(S.cfg.url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(Object.assign({ key: S.cfg.key, action }, payload)), redirect: "follow" });
  } catch (e) { throw Object.assign(new Error("Google Drive non raggiungibile"), { net: true }); }
  if (!r.ok) throw new Error("Google risponde con errore " + r.status);
  let j; try { j = await r.json(); } catch (e) { throw Object.assign(new Error("Risposta non valida: controlla l'indirizzo dello script e che sia pubblicato per \"Chiunque\""), { setup: true }); }
  if (j.error === "chiave") throw Object.assign(new Error("Chiave sbagliata"), { setup: true });
  if (j.error) throw new Error(j.error);
  return j;
}
async function downloadData() {
  const j = await api("load");
  if (j.notFound) throw Object.assign(new Error("dati.json non trovato"), { notFound: true });
  if (j.sheetUrl) S.sheetUrl = j.sheetUrl;
  return { data: j.data, etag: j.rev };
}
// One save at a time. What is added while a save is on its way stays in the list and goes with the next one: only the changes
// that were really sent are taken off it. (Before 2.4.1 the whole list was emptied, and a change added meanwhile could be lost.)
async function flush() {
  if (TEST) { S.pending = []; setSync("ok"); return; }
  if (S.inVolo || !S.pending.length) return;
  if (!navigator.onLine) { setSync("offline"); return; }
  S.inVolo = true; setSync("saving");
  try {
    let conflitti = 0;
    while (S.pending.length) {
      S.data.avvisi = calcAvvisi();
      const lista = S.pending, n = lista.length, j = await api("save", { baseRev: S.etag, data: S.data });
      if (j.conflict) {                        // changed on another device: take theirs and replay our edits
        if (++conflitti > 3) throw new Error("Troppi salvataggi insieme, riprovo");
        S.data = j.data; S.etag = j.rev; S.pending.forEach(op => apply(S.data, op)); persistCache(); continue;
      }
      if (!j.ok) throw new Error("Salvataggio non riuscito");
      if (S.pending === lista) { S.etag = j.rev; S.pending = lista.slice(n); } // otherwise a backup was restored meanwhile
      conflitti = 0; persistCache();
    }
    setSync("ok"); render(); scheduleSheet();
  } catch (e) {
    setSync(e.setup ? "setup" : "err");
    if (!e.setup) setTimeout(() => flush(), 20000);
  } finally { S.inVolo = false; }
}
function scheduleSheet() { clearTimeout(S.excelTimer); S.excelTimer = setTimeout(() => updateSheet(false), 5000); }
async function updateSheet(manual) {
  if (TEST) { if (manual) toast("Foglio aggiornato (prova)"); return; }
  try { const j = await api("sheet"); if (j.sheetUrl) S.sheetUrl = j.sheetUrl; if (manual) toast("Foglio Google aggiornato"); }
  catch (e) { if (manual) toast("Non sono riuscito ad aggiornare il foglio"); }
}
function setSync(s) { S.sync = s; const el = $("#sync"); if (!el) return;
  const map = { ok: ["Salvato", "ok"], saving: ["Salvo…", ""], offline: ["Offline, salvo dopo", "warn"], err: ["Non salvato, riprovo", "crit"], setup: ["Controlla il collegamento", "crit"], idle: ["", ""] };
  const [t, c] = map[s] || ["", ""]; el.textContent = t; el.className = "sync " + c; el.hidden = !t; }

// ---------------------------------------------------------------- Excel (ExcelJS)
async function buildWorkbook(only) {
  const X = window.ExcelJS; const wb = new X.Workbook(); wb.creator = "Spese di casa";
  const EUR = '#,##0.00 "€";-#,##0.00 "€";"-"', DATE = "dd/mm/yyyy";
  const H = { font: { bold: true, color: { argb: "FFFFFFFF" } }, fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FF2A6FDB" } }, alignment: { vertical: "middle", wrapText: true } };
  const d = iso => iso ? new Date(iso + "T00:00:00Z") : null;
  function sheet(name, title, cols) {
    const ws = wb.addWorksheet(name.replace(/[\\\/\?\*\[\]:]/g, "-").slice(0, 31));
    ws.addRow([title]).font = { bold: true, size: 14 };
    ws.addRow([]);
    return ws;
  }
  function table(ws, headers, rows, formats = {}) {
    const hr = ws.addRow(headers); hr.eachCell(c => Object.assign(c, { font: H.font, fill: H.fill, alignment: H.alignment }));
    rows.forEach(r => { const row = ws.addRow(r); Object.entries(formats).forEach(([i, f]) => { row.getCell(+i + 1).numFmt = f; }); });
    return hr.number;
  }
  function widths(ws, w) { w.forEach((x, i) => ws.getColumn(i + 1).width = x); }
  function gestSheet(g) {
    const k = gestCalc(g);
    const ws = sheet(`${caseNome(g.casa)} ${g.nome}`, `${caseLong(g.casa)}: ${g.tipo === "straordinaria" ? g.nome : "gestione " + g.nome}`);
    if (g.periodo) ws.addRow([g.periodo]).font = { italic: true, color: { argb: "FF5F6B77" } };
    ws.addRow([]);
    ws.addRow(["Voci"]).font = { bold: true, size: 12 };
    table(ws, ["Voce", "Preventivo", "Consuntivo", "Differenza", "Note"],
      k.voci.map(v => [v.voce, v.prev, v.cons, v.cons != null && v.prev != null ? r2(v.cons - v.prev) : null, v.note || ""]), { 1: EUR, 2: EUR, 3: EUR });
    const t = ws.addRow(["Totale", k.prev, k.cons, k.cons != null ? r2(k.cons - k.prev) : null]); t.font = { bold: true }; [2, 3, 4].forEach(i => t.getCell(i).numFmt = EUR);
    ws.addRow([]); ws.addRow(["Rate"]).font = { bold: true, size: 12 };
    table(ws, ["Rata", "Scadenza", "Importo", "Pagato", "Data pagamento", "Conto", "Stato", "Note"],
      k.rate.map(m => [m.voce, d(m.scadenza), m.importo, m.pagato, d(m.dataPag), m.conto || "", stato(m).t, m.note || ""]), { 1: DATE, 2: EUR, 3: EUR, 4: DATE });
    const t2 = ws.addRow(["Totale", null, k.previste, k.pagato]); t2.font = { bold: true }; [3, 4].forEach(i => t2.getCell(i).numFmt = EUR);
    ws.addRow([]); ws.addRow(["Saldo"]).font = { bold: true, size: 12 };
    [["Saldo precedente (+ debito, − credito)", g.saldoPrec], ["Saldo calcolato (consuntivo + precedente − pagato)", k.saldo], ["Saldo comunicato dall'amministratore", g.saldoAdmin], ["Controllo (0 = torna)", k.check]]
      .forEach(([a, b]) => { const r = ws.addRow([a, b]); r.getCell(2).numFmt = EUR; });
    if ((g.note || []).length) { ws.addRow([]); ws.addRow(["Note"]).font = { bold: true, size: 12 }; g.note.forEach(n => { const r = ws.addRow([n]); r.getCell(1).alignment = { wrapText: true }; }); }
    widths(ws, [46, 14, 14, 14, 16, 22, 18, 50]);
  }
  if (only) { gestSheet(only); return new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }); }

  // Scadenze
  let ws = sheet("Scadenze", `Da pagare al ${dmy(todayISO())}`);
  const open = openItems().sort((a, b) => (a.scadenza || "9999").localeCompare(b.scadenza || "9999"));
  table(ws, ["Scadenza", "Immobile", "Tipo", "Descrizione", "Importo", "Conto", "Stato"],
    open.map(m => [d(m.scadenza), caseLong(m.casa), TIPI[m.tipo], m.voce, m.importo, m.conto || "", stato(m).t]), { 0: DATE, 4: EUR });
  widths(ws, [12, 16, 14, 46, 13, 22, 22]);
  // Riepilogo
  ws = sheet("Riepilogo", "Riepilogo per immobile e tipo");
  const rows = [];
  ["casa1", "box1"].forEach(c => Object.keys(TIPI).forEach(t => { const x = M().filter(m => m.casa === c && m.tipo === t); if (x.length) rows.push([caseLong(c), TIPI[t], sum(x, m => m.pagato), sum(x.filter(m => stato(m).open), m => m.importo)]); }));
  table(ws, ["Immobile", "Tipo", "Pagato", "Da pagare"], rows, { 2: EUR, 3: EUR });
  ws.addRow([]); ws.addRow(["Speso per anno (data di pagamento; per le bollette fine del periodo)"]).font = { bold: true, size: 12 };
  const yrs = [...new Set(M().filter(m => m.casa !== "altre").map(m => (refDate(m) || "").slice(0, 4)).filter(Boolean))].sort();
  table(ws, ["Anno", ...Object.values(TIPI), "Totale"], yrs.map(y => { const x = M().filter(m => m.casa !== "altre" && (refDate(m) || "").startsWith(y)); const vals = Object.keys(TIPI).map(t => sum(x.filter(m => m.tipo === t), m => m.pagato)); return [y, ...vals, r2(vals.reduce((a, b) => a + b, 0))]; }),
    Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, EUR])));
  widths(ws, [18, 16, 14, 14, 14, 14, 14, 14, 14, 14, 14]);
  // gestioni
  [...G()].sort((a, b) => a.casa.localeCompare(b.casa) || b.nome.localeCompare(a.nome)).forEach(gestSheet);
  // tasse
  ws = sheet("TARI e IMU", "TARI e IMU, " + caseLong("casa1"));
  table(ws, ["Anno", "Tributo", "Descrizione", "Scadenza", "Dovuto", "di cui imposta", "Pagato", "Data pagamento", "Note"],
    M().filter(m => m.tipo === "tari" || m.tipo === "imu").sort((a, b) => (a.categoria || "").localeCompare(b.categoria || "")).map(m => [m.categoria, TIPI[m.tipo], m.voce, d(m.scadenza), m.importo, m.imposta, m.pagato, d(m.dataPag), m.note || ""]), { 3: DATE, 4: EUR, 5: EUR, 6: EUR, 7: DATE });
  widths(ws, [8, 8, 40, 12, 12, 12, 12, 14, 60]);
  // lavori
  ws = sheet("Lavori e arredi", "Lavori e arredi, " + caseLong("casa1"));
  table(ws, ["Data", "Categoria", "Descrizione", "Fornitore", "Intestatario", "Importo", "Pagato", "Detrazione", "Detrazione stimata", "Note"],
    M().filter(m => m.tipo === "casa").sort((a, b) => (a.data || "9").localeCompare(b.data || "9")).map(m => [d(m.data), m.categoria, m.voce, m.fornitore, m.intestatario, m.importo, m.pagato, m.detrazione || "", m.detrazioneImporto, m.note || ""]), { 0: DATE, 5: EUR, 6: EUR, 8: EUR });
  widths(ws, [12, 22, 46, 26, 20, 12, 12, 28, 14, 50]);
  // bollette
  ws = sheet("Bollette e internet", "Luce, gas e internet");
  table(ws, ["Utenza", "Immobile", "Dal", "Al", "Fornitore", "Fattura", "Importo", "Consumo", "Unità", "€ ogni 30 gg", "Scadenza", "Note"],
    M().filter(m => ["luce", "gas", "internet"].includes(m.tipo)).sort((a, b) => a.tipo.localeCompare(b.tipo) || a.casa.localeCompare(b.casa) || (b.dal || "").localeCompare(a.dal || "")).map(m => {
      const gg = m.dal && m.al ? daysBetween(m.dal, m.al) : null;
      return [TIPI[m.tipo], caseLong(m.casa), d(m.dal), d(m.al), m.fornitore, m.fattura, m.importo, m.consumo, m.unita, gg ? r2(m.importo / gg * 30) : null, d(m.scadenza), m.note || ""];
    }), { 2: DATE, 3: DATE, 6: EUR, 9: EUR, 10: DATE });
  widths(ws, [10, 16, 12, 12, 20, 18, 11, 10, 7, 12, 12, 40]);
  // movimenti + da chiedere
  ws = sheet("Movimenti", "Tutti i movimenti");
  table(ws, ["ID", "Immobile", "Tipo", "Gestione", "Categoria o anno", "Descrizione", "Scadenza", "Importo", "Pagato", "Data pagamento", "Conto", "Stato", "Note"],
    M().map(m => [m.id, caseLong(m.casa), TIPI[m.tipo], m.gestione || "", m.categoria || "", m.voce, d(m.scadenza), m.importo, m.pagato, d(m.dataPag), m.conto || "", stato(m).t, m.note || ""]), { 6: DATE, 7: EUR, 8: EUR, 9: DATE });
  widths(ws, [10, 16, 14, 24, 18, 46, 12, 12, 12, 14, 22, 18, 50]);
  const GG = GD();
  if (GG.vehicles.length || PATENTI().length) {
    const vn = id => (VH(id) || {}).name || id;
    ws = sheet("Veicoli", "Veicoli");
    table(ws, ["Nome", "Tipo", "Targa", "Marca", "Modello", "Carburante", "Km", "Immatricolazione", "Intestatario", "Telaio", "Stato", "Spese anno in corso", "Spese totali"],
      GG.vehicles.map(v => [v.name, v.type, v.plate, v.marca, v.modello, v.carburante, v.km, d(v.immatricolazione), v.intestatario, v.telaio, v.storico ? "storico" : (v.fascia || "in uso"), vSpent(v.id, todayISO().slice(0, 4)), vSpent(v.id)]), { 7: DATE, 11: EUR, 12: EUR });
    widths(ws, [28, 8, 11, 16, 30, 11, 10, 14, 24, 20, 10, 14, 14]);
    ws = sheet("Scadenze veicoli", "Scadenze dei veicoli e della patente");
    table(ws, ["Scadenza", "Veicolo", "Tipo", "Importo", "Stato", "Note"], vehicleDeadlines(true).map(x => [d(x.date), x.patente ? "Patente " + (x.label || "") : vn(x.vid), x.cat, x.cost, dlState(x).t, x.auto ? "dall'ultima spesa registrata" : x.note || ""]), { 0: DATE, 3: EUR });
    widths(ws, [12, 28, 16, 12, 22, 40]);
    if (PATENTI().length) { ws = sheet("Patenti", "Patenti di guida");
      table(ws, ["Titolare", "Numero", "Categorie", "Rilascio", "Scadenza", "Punti", "Note"], PATENTI().map(p => [p.titolare || "", p.numero || "", catLabel(p), d(p.rilascio), d(p.scadenza), p.punti, p.note || ""]), { 3: DATE, 4: DATE });
      widths(ws, [28, 16, 20, 12, 12, 8, 40]); }
    ws = sheet("Spese veicoli", "Spese e interventi");
    table(ws, ["Data", "Veicolo", "Categoria", "Importo", "Fornitore o compagnia", "Km", "Scadenza", "Copertura dal", "al", "Componenti", "Note"],
      GG.items.filter(i => i.kind === "expense").sort((a, b) => (a.date || "").localeCompare(b.date || "")).map(i => [d(i.date), vn(i.vid), i.cat, i.cost, i.fornitore || i.compagnia || "", i.km, d(i.scadenza), d(i.da), d(i.a), (i.componenti || []).map(c => c.n + (c.c != null ? " " + c.c + " €" : "")).join("; "), i.note || ""]), { 0: DATE, 3: EUR, 6: DATE, 7: DATE, 8: DATE });
    widths(ws, [12, 28, 18, 12, 28, 10, 12, 12, 12, 50, 50]);
    ws = sheet("Ricariche e rifornimenti", "Ricariche e rifornimenti");
    table(ws, ["Data", "Veicolo", "Km", "Importo", "kWh", "€/kWh", "Litri", "Pieno", "Corrente", "Potenza kW", "Durata min", "Fornitore", "Note"],
      GG.items.filter(i => i.kind === "fuel").sort((a, b) => (a.date || "").localeCompare(b.date || "")).map(i => [d(i.date), vn(i.vid), i.km, i.total, i.energia, i.energia ? Math.round(i.total / i.energia * 1000) / 1000 : null, i.liters, i.pieno ? "sì" : "", i.corrente || "", i.potenza, i.tempo, i.fornitore || "", i.note || ""]), { 0: DATE, 3: EUR, 5: '0.000 "€"' });
    widths(ws, [12, 28, 10, 11, 8, 9, 8, 7, 9, 10, 10, 22, 40]);
  }
  ws = sheet("Da chiedere", "Cose da chiedere");
  table(ws, ["Immobile", "Riferimento", "Priorità", "Problema", "Cosa fare", "Fatto"], S.data.promemoria.map(p => [caseLong(p.casa), p.riferimento || "", p.priorita || "", p.testo, p.azione || "", p.fatto ? "sì" : ""]));
  widths(ws, [16, 18, 10, 80, 50, 6]);
  return new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000) + 1;
async function downloadBlob(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === "AbortError") return; } }
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

// ---------------------------------------------------------------- small UI pieces
const IC = {
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M9 5l7 7-7 7"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/></svg>',
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  dl: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>'
};
function ring(pct, label, color) {
  const r = 22, c = 2 * Math.PI * r, off = c * (1 - pct);
  return `<svg class="ring" viewBox="0 0 52 52"><circle cx="26" cy="26" r="${r}" fill="none" stroke="var(--neutral-soft)" stroke-width="6"/>
    <circle cx="26" cy="26" r="${r}" fill="none" stroke="${color}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 26 26)"/>
    <text x="26" y="30" text-anchor="middle">${esc(label)}</text></svg>`;
}
function calBox(iso) { if (!iso) return '<div class="cal"><b>?</b><span>data</span></div>'; return `<div class="cal"><b>${+iso.slice(8, 10)}</b><span>${MESI[+iso.slice(5, 7) - 1]} ${iso.slice(2, 4)}</span></div>`; }
function itemRow(m, o = {}) {
  const s = stato(m); const cls = s.late ? " late" : s.soon ? " soon" : "";
  const amount = m.pagato != null ? m.pagato : m.importo;
  const pay = o.pay !== false && s.open && m.importo != null ? `<button class="paybtn" data-pay="${esc(m.id)}">Pagata</button>` : "";
  const sub = o.sub != null ? o.sub : [caseNome(m.casa), TIPI[m.tipo], gName(m) || m.categoria].filter(Boolean).join(" · ");
  return `<div class="item${cls}" role="button" tabindex="0" data-edit="${esc(m.id)}">${calBox(o.date ? o.date(m) : (m.scadenza || refDate(m)))}
    <div><div class="t1">${esc(m.voce)}${m.stima ? ' <span class="pill">stima</span>' : ""}</div><div class="t2">${esc(sub)}</div></div>
    <div class="right"><span class="amt num">${eur(amount)}</span><span class="pill ${s.c}">${esc(s.t)}</span>${pay}</div></div>`;
}
function gName(m) { const g = m.gestione && G().find(x => x.id === m.gestione); return g ? g.nome : ""; }
function emptyBox(art, text) { return `<div class="empty">${ART[art] || ""}<div>${text}</div></div>`; }

// ---------------------------------------------------------------- views
const ROUTES = {};
function route() { const h = (location.hash || "#home").slice(1).split("/"); return { name: h[0] || "home", arg: decodeURIComponent(h.slice(1).join("/") || "") }; }
function render() {
  const app = $("#app");
  if (!S.data) return;
  if (!TEST && !S.pending.length && !S.avvisiCheck && JSON.stringify(calcAvvisi()) !== JSON.stringify(S.data.avvisi || [])) { S.avvisiCheck = true; setTimeout(() => { commit({ op: "avvisi" }); S.avvisiCheck = false; }, 0); }
  if (needsRekey(S.data) && !S.rekeying) { S.rekeying = true; setTimeout(() => { commit({ op: "rekey" }); S.rekeying = false; }, 0); }
  S.lastCW = CW();
  const r = route(); const v = ROUTES[r.name] || ROUTES.home;
  const out = v(r.arg);
  $("#title").textContent = out.title;
  $("#back").hidden = !out.back;
  $("#back").dataset.to = out.back || "";
  app.innerHTML = out.html;
  document.querySelectorAll(".tabs a").forEach(a => { if (a.dataset.tab === (out.tab || r.name)) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  const late = openItems(m => stato(m).late).length + openVehDl().filter(d => dlState(d).late).length; const dot = $("#latedot"); dot.textContent = late; dot.hidden = !late;
  setBadge();
  if ($(".rc[data-rcv]")) rcUpdate();
  setSync(S.sync);
}

ROUTES.home = () => {
  const open = openItems(); const late = open.filter(m => stato(m).late), soon = open.filter(m => stato(m).soon);
  const vd = openVehDl(), vLate = vd.filter(d => dlState(d).late), vSoon = vd.filter(d => dlState(d).soon);
  const vtxt = (vLate.length || vSoon.length) ? `<div class="small" style="color:inherit;opacity:.85">Veicoli: ${[vLate.length && vLate.length + " scadut" + (vLate.length === 1 ? "a" : "e"), vSoon.length && vSoon.length + " entro 30 giorni"].filter(Boolean).join(", ")}</div>` : "";
  let st;
  if (late.length) st = `<a class="status crit" href="#scadenze/scadute"><div class="ill">${ART.alarm}</div><div><div class="big num">${eur(sum(late, m => m.importo))}</div><div>${late.length === 1 ? "1 pagamento scaduto" : late.length + " pagamenti scaduti"}${soon.length ? ` · ${soon.length} entro 30 giorni` : ""}</div>${vtxt}</div>${IC.chev}</a>`;
  else if (soon.length) st = `<a class="status warn" href="#scadenze/presto"><div class="ill">${ART.soon}</div><div><div class="big num">${eur(sum(soon, m => m.importo))}</div><div>${soon.length === 1 ? "1 pagamento" : soon.length + " pagamenti"} entro 30 giorni</div>${vtxt}</div>${IC.chev}</a>`;
  else if (vLate.length || vSoon.length) st = `<a class="status ${vLate.length ? "crit" : "warn"}" href="#scadenze/${vLate.length ? "scadute" : "presto"}"><div class="ill">${ART[vLate.length ? "alarm" : "soon"]}</div><div><div class="big">Casa in regola</div>${vtxt}</div>${IC.chev}</a>`;
  else st = `<a class="status ok" href="#scadenze/tutte"><div class="ill">${ART.ok}</div><div><div class="big">Tutto in regola</div><div>Nessun pagamento nei prossimi 30 giorni</div></div>${IC.chev}</a>`;
  const casaOpen = open.filter(m => m.casa === "casa1"), boxOpen = open.filter(m => m.casa === "box1");
  const badge = a => { const l = a.filter(m => stato(m).late).length, s = a.filter(m => stato(m).soon).length; return l ? `<span class="pill crit badge">${l} scadut${l === 1 ? "a" : "e"}</span>` : s ? `<span class="pill warn badge">${s} in arrivo</span>` : ""; };
  const last = t => M().filter(m => m.tipo === t && m.casa !== "altre" && m.dal && !arch(t, m.casa)).sort((a, b) => b.dal.localeCompare(a.dal))[0];
  const ut = (t, cls, art, name) => { const l = last(t); return `<a class="tile ${cls}" href="#utenza/${t}"><div class="ill">${ART[art]}</div><h3>${name}</h3><div class="sub num">${l ? eur(l.importo) : "–"}</div></a>`; };
  const utVis = [["luce", "t-luce", "luce", "Luce"], ["gas", "t-gas", "gas", "Gas"], ["internet", "t-net", "net", "Internet"]].filter(u => utAttiva(u[0])), utArch = utArchiviate();
  const prom = S.data.promemoria.filter(p => !p.fatto).length;
  return { title: "Spese di casa", tab: "home", html: `
    ${st}
    <div class="grid2${hasBox() ? "" : " solo"}">
      <a class="tile t-casa${hasBox() ? "" : " wide"}" href="#casa/casa1">${badge(casaOpen)}<div class="ill">${ART.casa}</div><h3>${esc(caseNome("casa1"))}</h3><div class="sub">${caseAddr("casa1") ? esc(caseAddr("casa1")) + " · " : ""}${casaOpen.length ? eur(sum(casaOpen, m => m.importo)) + " da pagare" : "nulla da pagare"}</div></a>
      ${hasBox() ? `<a class="tile t-box" href="#casa/box1">${badge(boxOpen)}<div class="ill">${ART.box}</div><h3>${esc(caseNome("box1"))}</h3><div class="sub">${caseAddr("box1") ? esc(caseAddr("box1")) + " · " : ""}${boxOpen.length ? eur(sum(boxOpen, m => m.importo)) + " da pagare" : "nulla da pagare"}</div></a>` : ""}
    </div>
    ${vehTile()}
    ${utVis.length ? `<div class="sec-h"><h2>Forniture</h2><span class="small">ultima bolletta</span></div>
    <div class="grid3"${utVis.length < 3 ? ` style="grid-template-columns:repeat(${Math.max(2, utVis.length)},minmax(0,1fr))"` : ""}>${utVis.map(u => ut(...u)).join("")}</div>` : ""}
    ${utArch.length ? `<div class="archlink small">In archivio: ${utArch.map(([t, c]) => `<a href="#utenza/${t}${t === "luce" ? "/" + c : ""}">${esc(utNome(t, c))}</a>`).join(", ")}</div>` : ""}
    <div class="grid3">
      <a class="tile t-tax" href="#tasse"><div class="ill">${ART.tasse}</div><h3>Tasse</h3><div class="sub">TARI e IMU</div></a>
      <a class="tile t-work" href="#lavori"><div class="ill">${ART.lavori}</div><h3>Lavori</h3><div class="sub">e detrazioni</div></a>
      <a class="tile t-ask" href="#chiedere">${prom ? `<span class="pill acc badge">${prom}</span>` : ""}<div class="ill">${ART.ask}</div><h3>Da chiedere</h3><div class="sub">${prom} apert${prom === 1 ? "a" : "e"}</div></a>
    </div>` };
};

ROUTES.casa = casa => {
  casa = newKey(casa); if (!IMM_DEF[casa]) casa = "casa1";
  const isBox = casa === "box1";
  const gs = G().filter(g => g.casa === casa).sort((a, b) => (b.tipo === "straordinaria") - (a.tipo === "straordinaria") || b.nome.localeCompare(a.nome));
  const open = openItems(m => m.casa === casa);
  const cards = gs.map(g => {
    const k = gestCalc(g);
    const color = k.late ? "var(--crit)" : k.aperte > 0 ? "var(--accent)" : "var(--ok)";
    const pill = k.late ? `<span class="pill crit">${k.late} scadut${k.late === 1 ? "a" : "e"}</span>` : k.aperte > 0 ? `<span class="pill acc">${eur(k.aperte)} da pagare</span>`
      : k.check != null ? (Math.abs(k.check) < 0.01 ? '<span class="pill ok">torna</span>' : `<span class="pill warn">diff. ${eur(k.check)}</span>`) : '<span class="pill">in attesa consuntivo</span>';
    return `<a class="ycard" href="#gestione/${encodeURIComponent(g.id)}"><div class="row1">${ring(k.pct, Math.round(k.pct * 100) + "%", color)}<div><h3>${esc(g.tipo === "straordinaria" ? "Straord. " + g.nome.replace("Straordinaria ", "") : g.nome)}</h3><div class="k">${k.nPag}/${k.nRate} rate pagate</div></div></div>${pill}</a>`;
  }).join("");
  const extra = isBox ? M().filter(m => m.casa === "box1" && m.tipo === "extra") : [];
  return { title: caseLong(casa), back: "home", tab: "home", html: `
    <div class="hero"><div class="ill ${isBox ? "t-box" : "t-casa"}" style="background:${isBox ? "linear-gradient(160deg,#e7e9f4,#f6f7fb)" : "linear-gradient(160deg,#dcefff,#f3f8ff)"}">${ART[isBox ? "box" : "casa"]}</div>
      <div><h2>${isBox ? "Il box" : "La casa"}</h2><div class="small">${esc([caseAddr(casa), caseDett(casa)].filter(Boolean).join(", ")) || '<a href="#impostazioni">aggiungi indirizzo e dettagli</a>'}</div>
      <div style="margin-top:8px">${open.length ? `<span class="pill ${open.some(m => stato(m).late) ? "crit" : "acc"}">${eur(sum(open, m => m.importo))} da pagare</span>` : '<span class="pill ok">nulla da pagare</span>'}</div></div></div>
    <div class="sec-h"><h2>Condominio</h2><span class="small">tocca un anno</span></div>
    <div class="cards">${cards}</div>
    ${gs.length ? "" : `<div class="small" style="margin:4px 0 8px">Nessuna gestione ancora. Crea quella dell'anno in corso con il preventivo dell'amministratore, poi aggiungi le rate.</div>`}
    <div class="actions"><button class="btn${gs.length ? "" : " primary"}" data-newgest="${esc(casa)}">${IC.plus} Nuova gestione</button></div>
    ${isBox ? `<div class="sec-h"><h2>Spese extra</h2><span class="small num">${eur(sum(extra, m => m.importo))}</span></div><div class="list">${extra.map(m => itemRow(m, { date: x => x.data || x.dataPag })).join("") || ""}</div>
      <div class="grid3"><a class="tile t-luce" href="#utenza/luce/box1"><div class="ill">${ART.luce}</div><h3>Luce box</h3><div class="sub">wallbox</div></a><a class="tile t-car" href="#veicoli" style="grid-column:span 2"><div class="ill">${vehImg(GD().vehicles.filter(v => !v.storico)[0])}</div><h3>Veicoli</h3><div class="sub">cosa c'è nel box</div></a></div>`
    : `<div class="grid3"><a class="tile t-tax" href="#tasse"><div class="ill">${ART.tasse}</div><h3>Tasse</h3><div class="sub">TARI e IMU</div></a><a class="tile t-work" href="#lavori"><div class="ill">${ART.lavori}</div><h3>Lavori</h3><div class="sub">e detrazioni</div></a><a class="tile t-luce" href="#utenza/luce"><div class="ill">${ART.luce}</div><h3>Bollette</h3><div class="sub">${[["luce", "luce"], ["gas", "gas"], ["internet", "rete"]].filter(x => utAttiva(x[0])).map(x => x[1]).join(", ") || "archivio"}</div></a></div>`}` };
};

ROUTES.gestione = id => {
  const g = G().find(x => x.id === id); if (!g) return ROUTES.home();
  const k = gestCalc(g);
  const color = k.late ? "var(--crit)" : k.aperte > 0 ? "var(--accent)" : "var(--ok)";
  const chk = k.check == null ? '<span class="pill">consuntivo non ancora inserito</span>' : Math.abs(k.check) < 0.01 ? '<span class="pill ok">torna con l\'amministratore</span>' : `<span class="pill warn">differenza ${eur(k.check)}</span>`;
  const sg = v => v == null ? "–" : (v > 0 ? "+" : "") + eur(v);
  return { title: g.tipo === "straordinaria" ? g.nome : `Gestione ${g.nome}`, back: "casa/" + g.casa, tab: "home", html: `
    <div class="hero" style="grid-template-columns:auto 1fr"><div style="width:96px;display:grid;place-items:center">${ring(k.pct, Math.round(k.pct * 100) + "%", color).replace('class="ring"', 'class="ring" style="width:88px;height:88px"')}</div>
      <div><h2>${esc(caseLong(g.casa))}</h2><div class="small">${k.nPag} rate pagate su ${k.nRate}</div><div style="margin-top:8px">${chk}</div></div></div>
    <div class="kpis"><div class="kpi"><span>Preventivo</span><b class="num">${eur(k.prev)}</b></div><div class="kpi"><span>Consuntivo</span><b class="num">${eur(k.cons)}</b></div><div class="kpi"><span>Pagato</span><b class="num">${eur(k.pagato)}</b></div>
      <div class="kpi"><span>Saldo prec.</span><b class="num">${sg(g.saldoPrec)}</b></div><div class="kpi"><span>Saldo calcolato</span><b class="num">${sg(k.saldo)}</b></div><div class="kpi"><span>Amministratore</span><b class="num">${sg(g.saldoAdmin)}</b></div></div>
    <div class="sec-h"><h2>Rate</h2><span class="small num">previste ${eur(k.previste)}</span></div>
    <div class="list">${k.rate.map(m => itemRow(m, { sub: [m.conto ? "da " + m.conto : "", m.dataPag ? "pagata il " + dmy(m.dataPag) : ""].filter(Boolean).join(" · ") })).join("") || '<div class="item"><div></div><div class="t2">Nessuna rata</div><div></div></div>'}</div>
    <div class="sec-h"><h2>Preventivo e consuntivo</h2></div>
    <div class="tblwrap"><table><thead><tr><th>Voce</th><th class="n">Prev.</th><th class="n">Cons.</th><th class="n">Diff.</th></tr></thead><tbody>
      ${k.voci.map(v => `<tr><td>${esc(v.voce)}${v.note ? `<div class="small">${esc(v.note)}</div>` : ""}</td><td class="n">${eur(v.prev)}</td><td class="n">${eur(v.cons)}</td><td class="n">${v.cons != null && v.prev != null ? sg(r2(v.cons - v.prev)) : "–"}</td></tr>`).join("")}
      <tr class="tot"><td>Totale</td><td class="n">${eur(k.prev)}</td><td class="n">${eur(k.cons)}</td><td class="n">${k.cons != null ? sg(r2(k.cons - k.prev)) : "–"}</td></tr></tbody></table></div>
    ${(g.note || []).length ? `<div class="sec-h"><h2>Note</h2></div><ul class="notes">${g.note.map(n => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
    <div class="actions"><button class="btn" data-addrata="${esc(g.id)}">${IC.plus} Aggiungi rata</button><button class="btn" data-editgest="${esc(g.id)}">Aggiorna consuntivo</button><button class="btn" data-defgest="${esc(g.id)}">Modifica gestione</button><button class="btn primary" data-xlsgest="${esc(g.id)}">${IC.dl} Excel della gestione</button></div>` };
};

// forniture archiviate: config.archivio = { "gas/casa1": { dal, nota } }. Le bollette restano tra i movimenti: cambia solo cosa si vede.
const UT_N = { luce: "Luce", gas: "Gas", internet: "Internet" };
const utKey = (tipo, casa) => tipo + "/" + (tipo === "luce" ? casa || "casa1" : "casa1");
const arch = (tipo, casa) => (CFG().archivio || {})[utKey(tipo, casa)] || null;
const utLuoghi = tipo => tipo === "luce" && hasBox() ? ["casa1", "box1"] : ["casa1"];
const utAttiva = tipo => utLuoghi(tipo).some(c => !arch(tipo, c));
const utNome = (tipo, casa) => UT_N[tipo] + (tipo === "luce" ? (casa === "box1" ? " del box" : hasBox() ? " di casa" : "") : "");
const utArchiviate = () => Object.keys(UT_N).flatMap(t => utLuoghi(t).filter(c => arch(t, c)).map(c => [t, c]));
function archForm(k) {
  const [tipo, casa] = k.split("/"), a = arch(tipo, casa), last = M().filter(m => m.tipo === tipo && m.casa === casa && m.al).map(m => m.al).sort().pop();
  const aperte = openItems(m => m.tipo === tipo && m.casa === casa).length;
  openSheet(`<h2>${a ? "Modifica archivio" : "Archivia"}: ${esc(utNome(tipo, casa).toLowerCase())}</h2><form class="form" id="af">
    <div class="small full">La fornitura sparisce dalla pagina iniziale e finisce nell'archivio. Bollette, grafici ed Excel restano come sono e puoi riattivarla quando vuoi.${aperte ? ` <b>${aperte === 1 ? "C'è ancora 1 bolletta da pagare: resta" : `Ci sono ancora ${aperte} bollette da pagare: restano`} nelle scadenze.</b>` : ""}</div>
    <label class="full">Chiusa dal<input type="date" id="a-dal" value="${esc(a ? a.dal || "" : last && daysTo(last) > 0 ? last : todayISO())}" required></label>
    <label class="full">Nota (facoltativa)<input id="a-nota" value="${esc(a ? a.nota || "" : "")}" placeholder="es. contatore tolto, lettura finale 1234"></label>
    <div class="actions full"><button type="button" class="btn" data-close>Annulla</button><button class="btn primary">${a ? "Salva" : "Archivia"}</button></div></form>`);
  $("#af").onsubmit = e => { e.preventDefault(); const x = { dal: val("a-dal") }; if (val("a-nota")) x.nota = val("a-nota"); closeSheet(); archSave(k, x, a ? "Salvato" : "Archiviata"); };
}
function archSave(k, x, msg) {
  const c = JSON.parse(JSON.stringify(CFG())); c.archivio = Object.assign({}, c.archivio); if (x) c.archivio[k] = x; else delete c.archivio[k];
  if (!Object.keys(c.archivio).length) delete c.archivio;
  commit({ op: "config", config: c }, msg); window.scrollTo(0, 0);
}
// storico di una fornitura chiusa: totali e tabella per anno (anno di fine periodo della bolletta)
function archNote(bills, a) {
  const ap = bills.filter(b => stato(b).open);
  return `<div class="pdfnote" style="margin:0 0 12px"><b>Archiviata, chiusa dal ${dmy(a.dal)}.</b>${a.nota ? " " + esc(a.nota) : ""}${ap.length ? `<br>${ap.length === 1 ? "1 bolletta ancora da pagare" : ap.length + " bollette ancora da pagare"}: ${eur(sum(ap, b => b.importo))}.` : ""}</div>`;
}
function archView(bills, unit) {
  const y = {}; bills.forEach(b => { const k = (b.al || b.dal || b.data || b.scadenza || "").slice(0, 4) || "–"; const r = y[k] = y[k] || { n: 0, e: 0, c: 0 }; r.n++; r.e += b.importo || 0; r.c += b.consumo || 0; });
  const tot = sum(bills, b => b.importo), cons = sum(bills, b => b.consumo), dal = bills.map(b => b.dal).filter(Boolean).sort()[0];
  const riga = (k, r, c = "") => `<tr${c}><td>${k}</td><td class="n">${r.n}</td>${unit ? `<td class="n">${nf(r.c, 0)}</td>` : ""}<td class="n">${eur(r.e)}</td></tr>`;
  return `<div class="kpis"><div class="kpi"><span>Speso in tutto</span><b class="num">${eur(tot)}</b></div><div class="kpi"><span>${unit ? "Consumo totale" : "Bollette"}</span><b class="num">${unit ? nf(cons, 0) + " " + unit : bills.length}</b></div><div class="kpi"><span>Prima bolletta</span><b class="num">${dal ? MESI[+dal.slice(5, 7) - 1] + " " + dal.slice(0, 4) : "–"}</b></div></div>
    ${bills.length ? `<div class="sec-h"><h2>Per anno</h2></div><div class="tblwrap"><table><thead><tr><th>Anno</th><th class="n">Bollette</th>${unit ? `<th class="n">${unit}</th>` : ""}<th class="n">Totale</th></tr></thead><tbody>${Object.keys(y).sort().reverse().map(k => riga(k, y[k])).join("")}${riga("Totale", { n: bills.length, e: tot, c: cons }, ' class="tot"')}</tbody></table></div>` : ""}`;
}
ROUTES.utenza = arg => {
  const [tipo, casaArg] = arg.split("/");
  const casa = tipo === "luce" ? (casaArg || "casa1") : "casa1";
  const bills = M().filter(m => m.tipo === tipo && m.casa === casa).sort((a, b) => (b.dal || b.scadenza || "").localeCompare(a.dal || a.scadenza || ""));
  const name = { luce: "Luce", gas: "Gas", internet: "Internet" }[tipo];
  const art = { luce: "luce", gas: "gas", internet: "net" }[tipo];
  const unit = tipo === "luce" ? "kWh" : tipo === "gas" ? "Smc" : null;
  const last12 = bills.filter(b => b.al && daysTo(b.al) > -365);
  const days12 = sum(last12, b => b.dal && b.al ? daysBetween(b.dal, b.al) : 0);
  const per30 = days12 ? r2(sum(last12, b => b.importo) / days12 * 30) : null;
  const cons12 = unit ? sum(last12, b => b.consumo) : null;
  const yearNow = todayISO().slice(0, 4);
  const thisYear = sum(bills.filter(b => (b.al || "").startsWith(yearNow)), b => b.importo);
  // chart: last 18 bills, cost per 30 days
  const ch = bills.filter(b => b.dal && b.al && b.importo > 0).slice(0, 18).reverse();
  let chart = "";
  if (ch.length > 1) {
    const vals = ch.map(b => b.importo / daysBetween(b.dal, b.al) * 30); const max = Math.max(...vals) * 1.15;
    const W = CW(), Hh = CH(140), bw = W / ch.length;
    chart = `<div class="chart"><svg viewBox="0 0 ${W} ${Hh + 22}">
      ${[0.5, 1].map(f => `<line x1="0" x2="${W}" y1="${Hh - Hh * f / 1.15}" y2="${Hh - Hh * f / 1.15}" stroke="var(--line)" stroke-dasharray="3 3"/><text x="2" y="${Hh - Hh * f / 1.15 - 3}">${Math.round(max / 1.15 * f)} €</text>`).join("")}
      ${ch.map((b, i) => { const h = vals[i] / max * Hh; const lastB = i === ch.length - 1; return `<rect x="${i * bw + bw * 0.18}" y="${Hh - h}" width="${bw * 0.64}" height="${h}" rx="3" fill="${lastB ? "var(--accent)" : "color-mix(in srgb, var(--accent) 45%, transparent)"}"><title>${dmy(b.dal)}: ${eur(b.importo)}</title></rect>`; }).join("")}
      ${ch.map((b, i) => ((i % 3 === 0 && ch.length - 1 - i >= 3) || i === ch.length - 1) ? `<text x="${i === 0 ? 2 : i === ch.length - 1 ? W - 2 : i * bw + bw / 2}" y="${Hh + 15}" text-anchor="${i === 0 ? "start" : i === ch.length - 1 ? "end" : "middle"}">${MESI[+b.dal.slice(5, 7) - 1]} ${b.dal.slice(2, 4)}</text>` : "").join("")}
    </svg><div class="small" style="padding:0 6px 6px">Costo ogni 30 giorni, ultime ${ch.length} bollette</div></div>`;
  }
  const seg = tipo === "luce" && hasBox() ? `<div class="seg" role="group"><button aria-pressed="${casa === "casa1"}" data-go="#utenza/luce/casa1">Casa</button><button aria-pressed="${casa === "box1"}" data-go="#utenza/luce/box1">Box (wallbox)</button></div>` : "";
  const ar = arch(tipo, casa), vis = Object.keys(UT_N).filter(t => utAttiva(t) || t === tipo);
  const tabsU = vis.length < 2 ? "" : `<div class="seg" role="group">${vis.map(t => `<button aria-pressed="${t === tipo}" data-go="#utenza/${t}">${{ luce: "Luce", gas: "Gas", internet: "Internet" }[t]}</button>`).join("")}</div>`;
  return { title: name + (tipo === "luce" && casa === "box1" ? " box" : ""), back: "home", tab: "home", html: `
    ${tabsU}
    <div class="hero"><div class="ill" style="background:${{ luce: "linear-gradient(160deg,#fff3cf,#fffaf0)", gas: "linear-gradient(160deg,#ffe4dc,#fff5f1)", internet: "linear-gradient(160deg,#e1f5ef,#f3fbf8)" }[tipo]}">${ART[art]}</div>
      <div><h2>${name}${tipo === "luce" ? (casa === "box1" ? " del box" : " di casa") : ""}</h2><div class="small">${bills[0] ? (bills[0].fornitore || "") + " · ultima " + eur(bills[0].importo) : "Nessuna bolletta"}</div></div></div>
    ${seg}
    ${ar ? archNote(bills, ar) : ""}${unit ? unitBox(tipo, casa, bills, unit) : ""}
    ${ar ? archView(bills, unit) : `<div class="kpis"><div class="kpi"><span>Ogni 30 gg (12 mesi)</span><b class="num">${eur(per30)}</b></div><div class="kpi"><span>Nel ${yearNow}</span><b class="num">${eur(thisYear)}</b></div>
      <div class="kpi"><span>${unit ? "Consumo 12 mesi" : "Bollette"}</span><b class="num">${unit ? Math.round(cons12) + " " + unit : bills.length}</b></div></div>`}
    ${chart}
    ${ar ? `<div class="grid2 btnrow"><button class="btn" data-newbill="${tipo}/${casa}">${IC.plus} Bolletta finale</button><button class="btn" data-pdfbill="${casa}">Leggi da PDF</button><button class="btn" data-archform="${tipo}/${casa}">Modifica</button><button class="btn" data-riattiva="${tipo}/${casa}">Riattiva</button></div>` : `<div class="grid2 btnrow"><button class="btn primary" data-newbill="${tipo}/${casa}">${IC.plus} Nuova bolletta</button><button class="btn" data-pdfbill="${casa}">Leggi da PDF</button></div>`}
    <div class="list">${bills.map(b => itemRow(b, { date: x => x.dal, sub: [b.dal && b.al ? dmy(b.dal) + " – " + dmy(b.al) : "", b.consumo != null && unit ? b.consumo + " " + unit : ""].filter(Boolean).join(" · ") })).join("")}</div>
    ${ar ? "" : `<button class="btn block" data-archform="${tipo}/${casa}" style="margin-top:14px">Archivia questa fornitura</button>`}` };
};

// cost per unit (kWh or Smc) computed on the WHOLE bill: energy, transport, system charges, taxes and VAT, divided by consumption
const unitBills = (tipo, casa) => M().filter(m => m.tipo === tipo && m.casa === casa && m.importo > 0 && m.consumo > 0 && (m.al || m.dal))
  .sort((a, b) => (a.al || a.dal).localeCompare(b.al || b.dal)).map(b => Object.assign({}, b, { pu: b.importo / b.consumo }));
const eurU = (n, unit) => n == null ? "–" : new Intl.NumberFormat("it-IT", { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(n) + " €/" + unit;
const monthLabel = b => { const d = b.dal || b.al; const lab = MESI_L[+d.slice(5, 7) - 1] + " " + d.slice(0, 4); return b.dal && b.al && daysBetween(b.dal, b.al) > 40 ? dmy(b.dal) + " – " + dmy(b.al) : lab; };
function unitStats(tipo, casa) {
  const raw = unitBills(tipo, casa); if (!raw.length) return null;
  // a bill with almost no consumption (e.g. the first month of a new meter) gives a meaningless price: keep it in the list, not in the stats
  const med = raw.map(b => b.pu).sort((a, b) => a - b)[Math.floor(raw.length / 2)];
  const all = raw.filter(b => b.pu <= med * 3 && b.pu >= med / 3); const out = raw.filter(b => !all.includes(b));
  if (!all.length) return null;
  const last = all[all.length - 1];
  const y = all.filter(b => daysTo(b.al || b.dal) > -365);
  const avg12 = y.length ? sum(y, b => b.importo) / sum(y, b => b.consumo) : null;
  return { all, raw, out, last, avg12, y };
}
function unitBox(tipo, casa, bills, unit) {
  const st = unitStats(tipo, casa);
  if (!st) return `<div class="small" style="margin:2px 0 10px">Per vedere il costo al ${unit} servono bollette con importo e consumo.</div>`;
  const d = st.avg12 ? (st.last.pu / st.avg12 - 1) * 100 : null;
  const trend = d == null || st.y.length < 2 ? "" : Math.abs(d) < 2 ? "in linea con la media dei 12 mesi" : `${d > 0 ? "+" : "−"}${nf(Math.abs(d), 0)}% rispetto alla media dei 12 mesi (${eurU(st.avg12, unit)})`;
  return `<a class="ycard unitbox" href="#costounit/${tipo}/${casa}">
    <div class="row1"><div><span class="k">Costo medio al ${unit} · ${esc(monthLabel(st.last))}</span><b class="num big">${eurU(st.last.pu, unit)}</b>
    <div class="k">${esc(trend || "calcolato sul totale della bolletta")}</div></div>${IC.chev}</div></a>`;
}
ROUTES.costounit = arg => {
  const [tipo, casaArg] = (arg || "luce").split("/"); const casa = casaArg || "casa1";
  const unit = tipo === "gas" ? "Smc" : "kWh";
  const st = unitStats(tipo, casa);
  const who = tipo === "luce" ? (casa === "box1" ? "Luce del box" : "Luce di casa") : "Gas";
  const seg = tipo === "luce" && hasBox() ? `<div class="seg" role="group"><button aria-pressed="${casa === "casa1"}" data-go="#costounit/luce/casa1">Casa</button><button aria-pressed="${casa === "box1"}" data-go="#costounit/luce/box1">Box (wallbox)</button></div>` : "";
  if (!st) return { title: "Costo al " + unit, back: "utenza/" + tipo + (tipo === "luce" ? "/" + casa : ""), tab: "home", html: seg + emptyBox(tipo === "gas" ? "gas" : "luce", `Servono bollette con importo e consumo in ${unit}.`) };
  const pts = st.all.slice(-24); const vals = pts.map(b => b.pu);
  const lo = Math.min(...vals, st.avg12 || Infinity), hi = Math.max(...vals, st.avg12 || 0);
  const pad = (hi - lo) * 0.15 || hi * 0.1, y0 = Math.max(0, lo - pad), y1 = hi + pad;
  const W = CW(), Hh = CH(150), L = 4, R = 4, X = i => pts.length === 1 ? W / 2 : L + i * (W - L - R) / (pts.length - 1), Y = v => Hh - (v - y0) / (y1 - y0) * (Hh - 10);
  const path = pts.map((b, i) => `${i ? "L" : "M"}${X(i).toFixed(1)} ${Y(b.pu).toFixed(1)}`).join(" ");
  const ticks = [y0 + (y1 - y0) * 0.25, y0 + (y1 - y0) * 0.75];
  const step = Math.max(1, Math.ceil(pts.length / 6));
  const chart = `<div class="chart"><svg viewBox="0 0 ${W} ${Hh + 24}">
    ${ticks.map(v => `<line x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)" stroke-dasharray="3 3"/><text x="2" y="${Y(v) - 3}">${nf(v, 2)} €</text>`).join("")}
    ${st.avg12 ? `<line x1="0" x2="${W}" y1="${Y(st.avg12)}" y2="${Y(st.avg12)}" stroke="var(--warn)" stroke-width="1.5" stroke-dasharray="6 4"/>` : ""}
    <path d="${path}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${pts.map((b, i) => `<circle cx="${X(i)}" cy="${Y(b.pu)}" r="${i === pts.length - 1 ? 5 : 3.2}" fill="${i === pts.length - 1 ? "var(--accent)" : "var(--surface)"}" stroke="var(--accent)" stroke-width="2"><title>${esc(monthLabel(b))}: ${eurU(b.pu, unit)}</title></circle>`).join("")}
    ${pts.map((b, i) => (i % step === 0 || i === pts.length - 1) && !(i !== pts.length - 1 && pts.length - 1 - i < step) ? `<text x="${X(i)}" y="${Hh + 16}" text-anchor="${i === 0 ? "start" : i === pts.length - 1 ? "end" : "middle"}">${MESI[+(b.dal || b.al).slice(5, 7) - 1]} ${(b.dal || b.al).slice(2, 4)}</text>` : "").join("")}
  </svg><div class="small" style="padding:0 6px 6px">€ per ${unit} di ogni bolletta, ultime ${pts.length}. La linea <span style="color:var(--warn);font-weight:700">tratteggiata arancione</span> è la media degli ultimi 12 mesi.${st.out.length ? ` Escluse dal grafico e dalle medie ${st.out.length === 1 ? "1 bolletta" : st.out.length + " bollette"} con consumo troppo basso per dare un prezzo sensato (${st.out.map(b => esc(monthLabel(b))).join(", ")}).` : ""}</div></div>`;
  const mn = st.all.reduce((a, b) => b.pu < a.pu ? b : a), mx = st.all.reduce((a, b) => b.pu > a.pu ? b : a);
  return { title: "Costo al " + unit, back: "utenza/" + tipo + (tipo === "luce" ? "/" + casa : ""), tab: "home", html: `
    ${seg}
    <div class="small" style="margin:0 0 10px">${esc(who)}: totale di ogni bolletta (energia, trasporto, oneri, imposte e IVA) diviso per i ${unit} consumati.</div>
    <div class="kpis"><div class="kpi"><span>Ultimo mese, €/${unit}</span><b class="num">${nf(st.last.pu, 3)}</b></div><div class="kpi"><span>Media 12 mesi, €/${unit}</span><b class="num">${st.avg12 == null ? "–" : nf(st.avg12, 3)}</b></div>
      <div class="kpi"><span>Min e max, €/${unit}</span><b class="num" style="font-size:15px">${nf(mn.pu, 3)} · ${nf(mx.pu, 3)}</b></div></div>
    ${chart}
    <div class="list">${st.raw.slice().reverse().map(b => `<div class="item" role="button" tabindex="0" data-edit="${esc(b.id)}">${calBox(b.dal || b.al)}<div><div class="t1">${esc(monthLabel(b))}</div><div class="t2">${eur(b.importo)} · ${nf(b.consumo, 1)} ${unit}${b.fornitore ? " · " + esc(b.fornitore) : ""}</div></div><div class="right"><span class="amt num">${eurU(b.pu, unit)}</span></div></div>`).join("")}</div>` };
};

ROUTES.scadenze = tab => {
  tab = tab || (openItems(m => stato(m).late).length || openVehDl().some(d => dlState(d).late) ? "scadute" : "presto");
  const all = openItems();
  const groups = { scadute: all.filter(m => stato(m).late), presto: all.filter(m => stato(m).soon), tutte: all };
  const list = (groups[tab] || all).slice().sort((a, b) => (a.scadenza || "9999").localeCompare(b.scadenza || "9999"));
  const vAll = openVehDl(), vg = { scadute: vAll.filter(d => dlState(d).late), presto: vAll.filter(d => dlState(d).soon), tutte: vAll }, vl = vg[tab] || vAll;

  const lbl = { scadute: "Scadute", presto: "Entro 30 giorni", tutte: "Tutte" };
  const art = { scadute: "ok", presto: "ok", tutte: "ok" };
  return { title: "Scadenze", tab: "scadenze", html: `
    <div class="seg" role="group">${Object.keys(lbl).map(k => `<button aria-pressed="${k === tab}" data-go="#scadenze/${k}">${lbl[k]} (${groups[k].length + vg[k].length})</button>`).join("")}</div>
    <div class="sec-h"><h2>${lbl[tab]}</h2><span class="small num">${eur(sum(list, m => m.importo))}</span></div>
    ${list.length ? `<div class="list">${list.map(m => itemRow(m)).join("")}</div>` : emptyBox(art[tab], tab === "scadute" ? "Niente di scaduto per la casa. Bravo." : "Niente per la casa in questo periodo.")}
    ${vl.length ? `<div class="sec-h"><h2>Veicoli</h2><a class="small" href="#veicoli">apri</a></div><div class="list">${vl.map(dlRow).join("")}</div>` : ""}` };
};

ROUTES.tasse = () => {
  const x = M().filter(m => m.tipo === "tari" || m.tipo === "imu").sort((a, b) => (b.categoria || "").localeCompare(a.categoria || "") || (b.scadenza || "").localeCompare(a.scadenza || ""));
  const yrs = [...new Set(x.map(m => m.categoria))];
  return { title: "TARI e IMU", back: "casa/casa1", tab: "home", html: `
    <div class="hero"><div class="ill" style="background:linear-gradient(160deg,#e6f0e2,#f5f9f3)">${ART.tasse}</div><div><h2>Tasse sulla casa</h2><div class="small">Pagato in tutto ${eur(sum(x, m => m.pagato))}</div></div></div>
    <button class="btn primary block" data-newmov="casa1/tari">${IC.plus} Nuova TARI o IMU</button>
    ${yrs.map(y => `<div class="sec-h"><h2>${esc(y)}</h2><span class="small num">${eur(sum(x.filter(m => m.categoria === y), m => m.importo))}</span></div><div class="list">${x.filter(m => m.categoria === y).map(m => itemRow(m, { sub: [TIPI[m.tipo], m.imposta != null && m.imposta !== m.importo ? "imposta " + eur(m.imposta) : ""].filter(Boolean).join(" · ") })).join("")}</div>`).join("")}` };
};

ROUTES.lavori = () => {
  const x = M().filter(m => m.tipo === "casa");
  const cats = [...new Set(x.map(m => m.categoria || "Altro"))];
  const det = {}; x.forEach(m => { if (detrPct(m.detrazione)) { det[m.detrazione] = det[m.detrazione] || { s: 0, d: 0 }; det[m.detrazione].s += m.importo || 0; det[m.detrazione].d += m.detrazioneImporto || 0; } });
  const dk = Object.keys(det); const dtot = r2(dk.reduce((t, k) => t + det[k].d, 0));
  return { title: "Lavori e arredi", back: "casa/casa1", tab: "home", html: `
    <div class="hero"><div class="ill" style="background:linear-gradient(160deg,#fdebd3,#fff8ef)">${ART.lavori}</div><div><h2>${eur(sum(x, m => m.importo))}</h2><div class="small">spesi in lavori e arredi dal 2020</div></div></div>
    ${dk.length ? `<div class="sec-h"><h2>${esc(CFG().detrazioniTitolo || "Detrazioni")}</h2><span class="small num">${eur(r2(dtot / 10))} all'anno</span></div>
      <div class="tblwrap"><table><thead><tr><th>Bonus</th><th class="n">Spesa</th><th class="n">Detrazione</th></tr></thead><tbody>
      ${dk.map(k => `<tr><td>${esc(k.replace(/\s*\([^)]*\)\s*$/, ""))}</td><td class="n">${eur(r2(det[k].s))}</td><td class="n">${eur(r2(det[k].d))}</td></tr>`).join("")}
      <tr class="tot"><td>Totale in 10 anni</td><td></td><td class="n">${eur(dtot)}</td></tr></tbody></table></div>
      <div class="small">Bonus mobili: massimo 5.000 € di spesa, cioè 2.500 € di detrazione.</div>` : ""}
    <button class="btn primary block" data-newmov="casa1/casa">${IC.plus} Nuova spesa</button>
    ${cats.map(c => { const y = x.filter(m => (m.categoria || "Altro") === c).sort((a, b) => (b.data || "").localeCompare(a.data || "")); return `<div class="sec-h"><h2>${esc(c)}</h2><span class="small num">${eur(sum(y, m => m.importo))}</span></div><div class="list">${y.map(m => itemRow(m, { date: z => z.data || z.scadenza, sub: [m.fornitore, m.detrazione].filter(Boolean).join(" · ") })).join("")}</div>`; }).join("")}` };
};

ROUTES.chiedere = () => {
  const p = S.data.promemoria; const ord = { Alta: 0, Media: 1, Bassa: 2 };
  const open = p.filter(x => !x.fatto).sort((a, b) => (ord[a.priorita] ?? 3) - (ord[b.priorita] ?? 3));
  const done = p.filter(x => x.fatto);
  // only the checkbox marks a question as done; tapping the text opens it to edit
  const row = x => `<div class="prom${x.fatto ? " done" : ""}"><label class="promchk" title="${x.fatto ? "Riapri" : "Segna come risolta"}"><input type="checkbox" data-prom="${esc(x.id)}"${x.fatto ? " checked" : ""} aria-label="Risolta"></label><button type="button" class="promtxt" data-editprom="${esc(x.id)}"><div class="t1">${esc(x.testo)}</div>
    <div class="t2">${x.priorita && !x.fatto ? `<span class="pill ${x.priorita === "Alta" ? "crit" : x.priorita === "Media" ? "warn" : ""}">${esc(x.priorita)}</span> ` : ""}${esc(caseNome(x.casa) || "")}${x.riferimento ? " · " + esc(x.riferimento) : ""}</div>
    ${x.azione && x.azione !== "Nessuna azione." ? `<div class="t2"><b>Cosa fare:</b> ${esc(x.azione)}</div>` : ""}</button></div>`;
  return { title: "Da chiedere", back: "home", tab: "home", html: `
    <button class="btn primary block" data-newprom>${IC.plus} Aggiungi</button>
    ${open.length ? `<div class="list">${open.map(row).join("")}</div>` : emptyBox("ok", "Nessuna domanda aperta.")}
    ${done.length ? `<div class="sec-h"><h2>Risolte</h2><span class="small">${done.length}</span></div><div class="list">${done.map(row).join("")}</div>` : ""}` };
};

let Q = { q: "", tipo: "" };
ROUTES.movimenti = () => {
  let x = M().filter(m => (!Q.tipo || m.tipo === Q.tipo));
  if (Q.q) { const q = Q.q.toLowerCase(); x = x.filter(m => [m.voce, m.fornitore, m.note, m.conto, m.categoria, gName(m), caseLong(m.casa)].join(" ").toLowerCase().includes(q)); }
  x.sort((a, b) => (refDate(b) || "0").localeCompare(refDate(a) || "0"));
  return { title: "Movimenti", tab: "movimenti", html: `
    <input class="search" id="q" type="search" placeholder="Cerca: rata, TARI, fornitore…" value="${esc(Q.q)}">
    <div class="seg" role="group"><button aria-pressed="${!Q.tipo}" data-tipo="">Tutti</button>${Object.entries(TIPI).map(([k, v]) => `<button aria-pressed="${Q.tipo === k}" data-tipo="${k}">${v}</button>`).join("")}</div>
    <div class="sec-h"><span class="small">${x.length} movimenti</span><span class="small num">pagati ${eur(sum(x, m => m.pagato))}</span></div>
    <button class="btn primary block" data-newmov="">${IC.plus} Nuovo movimento</button>
    <div class="list">${x.slice(0, 150).map(m => itemRow(m, { date: refDate })).join("")}</div>
    ${x.length > 150 ? '<div class="small">Mostro i 150 più recenti: usa la ricerca per gli altri.</div>' : ""}` };
};

ROUTES.impostazioni = () => ({ title: "Impostazioni", tab: "impostazioni", html: `
  <div class="hero" style="grid-template-columns:64px 1fr"><div style="width:64px;height:64px">${ART.logo}</div><div><h2>Spese di casa</h2><div class="small">versione ${VERSION}</div><button class="btn" data-act="versioni" style="margin-top:8px;min-height:36px;padding:6px 12px">Novità e versioni</button> <button class="btn" data-act="guida" style="margin-top:8px;min-height:36px;padding:6px 12px">Guida</button>${reportBtn(' style="margin-top:8px;min-height:36px;padding:6px 12px"')}</div></div>
  ${installBox()}
  ${badgeBox()}
  <div class="sec-h"><h2>Immobili e detrazioni</h2><span class="small">salvati solo su Drive</span></div>
  <button class="ycard" data-act="config" style="width:100%"><div><h3>${esc(caseLong("casa1"))}${hasBox() ? " · " + esc(caseLong("box1")) : ""}</h3>
    <div class="k">${(CFG().detrazioni || []).length} tipi di detrazione · tocca per cambiare nomi, indirizzi e dettagli</div></div></button>
  <div class="list">
    <div class="item" style="grid-template-columns:1fr auto"><div><div class="t1">Dove stanno i dati</div><div class="t2">Google Drive, cartella "Spese di casa": dati.json e il foglio Google</div></div><span></span></div>
    <div class="item" style="grid-template-columns:1fr auto"><div><div class="t1">Ultimo salvataggio</div><div class="t2">${S.data.aggiornato ? new Date(S.data.aggiornato).toLocaleString("it-IT") : "–"}</div></div><span></span></div>
  </div>
  <div class="actions">
    ${S.sheetUrl ? `<a class="btn primary" href="${esc(S.sheetUrl)}" target="_blank" rel="noopener">Apri il foglio Google</a>` : ""}
    <button class="btn" data-act="sheet">Aggiorna il foglio Google</button>
    <button class="btn" data-act="xlsall">${IC.dl} Scarica Excel completo</button>
    <button class="btn" data-act="backup">${IC.dl} Scarica dati.json</button>
    <button class="btn" data-act="gimport">Importa da Il mio garage</button><input type="file" id="gimport" accept=".json,application/json" hidden>
    <button class="btn" data-act="setup">Cambia collegamento</button>
    <button class="btn danger" data-act="logout">Scollega questo dispositivo</button>
  </div>
  <div class="sec-h"><h2>Backup</h2><span class="small">uno a settimana, per un anno</span></div>
  <div class="list" id="backups"><div class="item" style="grid-template-columns:1fr"><div class="t2">Tocca "Mostra i backup" per vedere le copie salvate su Google Drive.</div></div></div>
  <div class="actions"><button class="btn" data-act="listbk">Mostra i backup</button><button class="btn" data-act="restorefile">Ripristina da un file</button></div>
  <input type="file" id="restorefile" accept=".json,application/json" hidden>
  <div class="small">L'app non salva i dati altrove: sul dispositivo tiene solo una copia per aprirsi subito e funzionare offline. Prima di ogni ripristino lo script salva comunque una copia dei dati attuali.</div>` });

// ---------------------------------------------------------------- sheets (forms)
// with mouse and keyboard the open panel takes the focus and gives it back when it closes (not on touch: it would pop up the keyboard)
const FINE = () => matchMedia("(hover: hover) and (pointer: fine)").matches;
function openSheet(html) {
  if (!$("#sheet").classList.contains("open")) S.lastFocus = document.activeElement;
  $("#sheet").innerHTML = '<div class="grab"></div>' + html; $("#sheet").scrollTop = 0; $("#sheet").classList.add("open"); $("#scrim").classList.add("open");
  if (FINE()) setTimeout(() => { const f = $("#sheet").querySelector("input:not([type=hidden]):not([hidden]):not([readonly]), select, textarea, button.primary, button"); if (f) f.focus({ preventScroll: true }); }, 60);
}
function closeSheet() {
  $("#sheet").classList.remove("open"); $("#scrim").classList.remove("open");
  const f = S.lastFocus; S.lastFocus = null;
  if (f && f !== document.body && document.contains(f) && FINE()) try { f.focus({ preventScroll: true }); } catch (e) {}
  if ($("#sheet").contains(document.activeElement)) document.activeElement.blur();
}
// charts are drawn at the real width of the content, so their text keeps its size on a computer screen
const CW = () => { const m = $("#app"); const w = m ? m.clientWidth - 32 : 340; return Math.round(Math.max(300, Math.min(w, 960))); };
const CH = (h) => CW() > 520 ? Math.round(h * 1.35) : h;
const opt = (vals, sel) => vals.map(v => { const [k, l] = Array.isArray(v) ? v : [v, v]; return `<option value="${esc(k)}"${k === (sel ?? "") ? " selected" : ""}>${esc(l || "Nessuna")}</option>`; }).join("");
const contiSel = (id, val) => { const l = S.data.conti.slice(); if (val && !l.includes(val)) l.push(val); return `<select id="${id}"><option value="">Non indicato</option>${opt(l, val)}<option value="__new">Altro conto…</option></select><input id="${id}-new" placeholder="Nome del nuovo conto" hidden>`; };
function readConto(id) { let v = $("#" + id).value; if (v === "__new") { v = $("#" + id + "-new").value.trim(); if (v && !S.data.conti.includes(v)) commit({ op: "conto", name: v }); } return v || null; }
const val = id => { const e = $("#" + id); return e ? e.value.trim() : ""; };
const num = id => parseNum(val(id));

function payForm(id) {
  const m = M().find(x => x.id === id); if (!m) return;
  openSheet(`<h2>Segna pagata</h2><div class="small">${esc(m.voce)}</div><form class="form" id="f">
    <label>Importo pagato<input id="p-imp" inputmode="decimal" value="${inNum(m.importo)}"></label>
    <label>Data<input id="p-data" type="date" value="${todayISO()}"></label>
    <label class="full">Da quale conto${contiSel("p-conto", m.conto)}</label>
    <div class="actions full"><button type="button" class="btn" data-close>Annulla</button><button class="btn primary">Pagata</button></div></form>`);
  $("#f").onsubmit = e => { e.preventDefault(); const imp = num("p-imp"); if (imp == null || isNaN(imp)) return toast("Scrivi un importo, per esempio 72,74");
    closeSheet(); commit({ op: "mov", item: Object.assign({}, m, { pagato: imp, dataPag: val("p-data") || todayISO(), conto: readConto("p-conto") }) }, "Pagamento registrato"); confetti(); };
}

function movForm(id, preset) {
  const m = id ? M().find(x => x.id === id) : Object.assign({ id: uid(), casa: "casa1", tipo: "casa", voce: "" }, preset || {});
  if (!m) return;
  const isBill = ["luce", "gas", "internet"].includes(m.tipo);
  const gopts = [["", "Nessuna"], ...G().filter(g => g.casa === m.casa).map(g => [g.id, g.nome])];
  const pdfInfo = m._pdf ? `<div class="pdfnote full">${m._avvisi && m._avvisi.length ? m._avvisi.map(a => `<b>${esc(a)}</b><br>`).join("") : ""}Dati letti dal PDF${m._parziale ? " (fornitore non riconosciuto: lettura parziale)" : ""}. Controllali prima di salvare.</div>` : "";
  openSheet(`<h2>${id ? "Modifica" : "Nuovo movimento"}</h2><form class="form" id="f">
    ${pdfInfo}${!id && !m._pdf ? `<button type="button" class="btn full" data-pdfbill="${esc(m.casa)}">Compila da una bolletta PDF</button>` : ""}
    <label>Immobile<select id="m-casa">${opt(caseEntries(), m.casa)}</select></label>
    <label>Tipo<select id="m-tipo">${opt(Object.entries(TIPI), m.tipo)}</select></label>
    <label class="full">Descrizione<input id="m-voce" value="${esc(m.voce)}" required></label>
    <label>Gestione<select id="m-gest">${opt(gopts, m.gestione || "")}</select></label>
    <label>Categoria o anno<input id="m-cat" value="${esc(m.categoria || "")}" placeholder="es. Cucina, 2026"></label>
    <label>Importo dovuto<input id="m-imp" inputmode="decimal" value="${inNum(m.importo)}" placeholder="0,00"></label>
    <label>Scadenza<input id="m-scad" type="date" value="${esc(m.scadenza || "")}"></label>
    <label>Importo pagato<input id="m-pag" inputmode="decimal" value="${inNum(m.pagato)}" placeholder="vuoto se da pagare"></label>
    <label>Data pagamento<input id="m-dpag" type="date" value="${esc(m.dataPag || "")}"></label>
    <label class="full">Conto${contiSel("m-conto", m.conto)}</label>
    <div class="full form" id="bill" ${isBill ? "" : "hidden"} style="grid-template-columns:1fr 1fr;gap:12px">
      <label>Periodo dal<input id="m-dal" type="date" value="${esc(m.dal || "")}"></label>
      <label>Periodo al<input id="m-al" type="date" value="${esc(m.al || "")}"></label>
      <label>Consumo<input id="m-cons" inputmode="decimal" value="${inNum(m.consumo)}"></label>
      <label>Unità<select id="m-un">${opt([["", "–"], "kWh", "Smc"], m.unita || "")}</select></label>
      <label class="full">Numero fattura<input id="m-fatt" value="${esc(m.fattura || "")}"></label>
    </div>
    <label>Fornitore<input id="m-forn" value="${esc(m.fornitore || "")}"></label>
    <label>Intestatario<input id="m-int" value="${esc(m.intestatario || "")}"></label>
    <label>Data fattura<input id="m-data" type="date" value="${esc(m.data || "")}"></label>
    <label>Stato particolare<select id="m-stato">${opt([["", "Normale"], ["riportata", "Riportata all'anno dopo"], ["chiusa", "Chiusa senza pagare"]], m.stato || "")}</select></label>
    <label>Detrazione<select id="m-detr">${opt(detrList().includes(m.detrazione || "") ? detrList() : detrList().concat([m.detrazione]), m.detrazione || "")}</select></label>
    <label>Detrazione stimata<input id="m-detimp" inputmode="decimal" value="${inNum(m.detrazioneImporto)}"></label>
    <label class="full check"><input type="checkbox" id="m-stima"${m.stima ? " checked" : ""}> Importo stimato</label>
    <label class="full">Note<textarea id="m-note">${esc(m.note || "")}</textarea></label>
    <div class="actions full">${id ? '<button type="button" class="btn danger" id="m-del">Elimina</button>' : ""}<button type="button" class="btn" data-close>Annulla</button><button class="btn primary">Salva</button></div></form>`);
  $("#m-tipo").onchange = () => { $("#bill").hidden = !["luce", "gas", "internet"].includes($("#m-tipo").value); };
  $("#m-casa").onchange = () => { $("#m-gest").innerHTML = opt([["", "Nessuna"], ...G().filter(g => g.casa === $("#m-casa").value).map(g => [g.id, g.nome])], ""); };
  $("#f").onsubmit = e => {
    e.preventDefault();
    const nums = { importo: num("m-imp"), pagato: num("m-pag"), consumo: num("m-cons"), detrazioneImporto: num("m-detimp") };
    if (Object.values(nums).some(v => v !== null && isNaN(v))) return toast("Controlla gli importi: usa la virgola per i decimali");
    if (!val("m-voce")) return toast("Scrivi una descrizione");
    const detr = val("m-detr");
    if (nums.detrazioneImporto == null && detrPct(detr) && nums.importo != null) nums.detrazioneImporto = r2(nums.importo * detrPct(detr));
    const item = Object.assign({}, m, nums, { casa: val("m-casa"), tipo: val("m-tipo"), voce: val("m-voce"), gestione: val("m-gest") || null, categoria: val("m-cat") || null,
      scadenza: val("m-scad") || null, dataPag: val("m-dpag") || null, conto: readConto("m-conto"), dal: val("m-dal") || null, al: val("m-al") || null, unita: val("m-un") || null,
      fattura: val("m-fatt") || null, fornitore: val("m-forn") || null, intestatario: val("m-int") || null, data: val("m-data") || null, stato: val("m-stato") || null,
      detrazione: detr || null, stima: $("#m-stima").checked, note: val("m-note") || null });
    if (item.pagato != null && !item.dataPag) item.dataPag = todayISO();
    if (!item.ordine) item.ordine = Date.now();
    ["_pdf", "_avvisi", "_parziale"].forEach(k => delete item[k]);
    Object.keys(item).forEach(k => { if (item[k] === null || item[k] === "" || item[k] === false) delete item[k]; });
    closeSheet(); commit({ op: "mov", item }, id ? "Salvato" : "Aggiunto");
  };
  const del = $("#m-del");
  if (del) del.onclick = () => { if (del.dataset.armed) { closeSheet(); commit({ op: "delmov", id }, "Eliminato"); } else { del.dataset.armed = 1; del.textContent = "Tocca ancora per eliminare"; } };
}

function billVoce(tipo, casa, dal, al) {
  const lab = !dal ? "" : dal.slice(8) === "01" && (!al || al.slice(0, 7) === dal.slice(0, 7)) ? `${MESI_L[+dal.slice(5, 7) - 1]} ${dal.slice(0, 4)}`
    : dal.slice(8) === "01" && al && al === addDays(addMonths(al.slice(0, 8) + "01", 1), -1) ? `${MESI_L[+dal.slice(5, 7) - 1]} - ${MESI_L[+al.slice(5, 7) - 1]} ${al.slice(0, 4)}`
    : `${dmy(dal)} - ${al ? dmy(al) : ""}`;
  return `${{ luce: casa === "box1" ? "Luce box" : "Luce casa", gas: "Gas casa", internet: "Internet" }[tipo] || "Bolletta"}${lab ? ", " + lab : ""}`;
}

// ---------------------------------------------------------------- bollette da PDF (sola lettura: il PDF non viene salvato né inviato)
function loadScript(src) { return new Promise((ok, ko) => { if (document.querySelector(`script[src="${src}"]`)) return ok(); const e = document.createElement("script"); e.src = src; e.onload = ok; e.onerror = () => ko(new Error("non riesco a caricare " + src)); document.head.appendChild(e); }); }
function pickPdf(casa) {
  const i = document.createElement("input"); i.type = "file"; i.accept = "application/pdf,.pdf";
  i.onchange = () => { if (i.files[0]) pdfBill(i.files[0], casa); };
  i.click();
}
const normAddr = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
async function pdfBill(file, casaPref) {
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") return toast("Scegli un file PDF");
  toast("Leggo la bolletta…");
  let r, testo;
  try { await loadScript("bollette-pdf.js"); testo = await SpeseBollette.estraiTesto(file); r = SpeseBollette.leggiBolletta(testo); }
  catch (e) { return toast(navigator.onLine || !S.pdfOk ? "Non riesco a leggere questo PDF" : "La prima lettura di un PDF richiede la rete"); }
  S.pdfOk = true;
  if (testo.replace(/\s/g, "").length < 50) return toast("Questo PDF è una scansione senza testo: inseriscila a mano");
  const dup = r.fattura && M().find(m => m.fattura && m.fattura.toUpperCase() === r.fattura.toUpperCase());
  if (dup) { closeSheet(); toast("Questa bolletta è già inserita"); return movForm(dup.id); }
  // immobile: dall'indirizzo nella bolletta, altrimenti quello da cui sei partito
  const T = normAddr(testo);
  const casa = caseEntries().map(e => e[0]).find(k => k !== "altre" && caseAddr(k) && T.includes(normAddr(caseAddr(k)))) || (casaPref && casaPref !== "altre" ? casaPref : "casa1");
  const tipo = r.tipo || "luce";
  const last = M().filter(m => m.tipo === tipo && m.casa === casa && m.dal).sort((a, b) => b.dal.localeCompare(a.dal))[0];
  const p = { tipo, casa, fornitore: r.fornitore || (last && last.fornitore), fattura: r.fattura, data: r.data, importo: r.importo, scadenza: r.scadenza,
    dal: r.dal, al: r.al, consumo: r.consumo, unita: r.unita || (tipo === "luce" ? "kWh" : tipo === "gas" ? "Smc" : null), conto: last && last.conto,
    voce: billVoce(tipo, casa, r.dal, r.al), categoria: (r.al || r.data || todayISO()).slice(0, 4),
    note: r.note.join(" ") || null, _pdf: true, _avvisi: r.avvisi.concat(r.tipo ? [] : ["Non ho capito se è luce, gas o internet: scegli il tipo."]), _parziale: r.parziale };
  Object.keys(p).forEach(k => { if (p[k] == null) delete p[k]; });
  closeSheet(); movForm(null, p);
}

function newBill(tipo, casa) {
  const last = M().filter(m => m.tipo === tipo && m.casa === casa && m.dal).sort((a, b) => b.dal.localeCompare(a.dal))[0];
  const p = { tipo, casa, unita: tipo === "luce" ? "kWh" : tipo === "gas" ? "Smc" : null, fornitore: last && last.fornitore };
  if (last && last.al) {
    p.dal = addDays(last.al, 1);
    const monthly = last.dal.slice(8) === "01" || daysBetween(last.dal, last.al) <= 31;
    p.al = monthly ? addDays(addMonths(p.dal, 1), -1) : null;
    const lab = p.dal.slice(8) === "01" ? `${MESI_L[+p.dal.slice(5, 7) - 1]} ${p.dal.slice(0, 4)}` : `${dmy(p.dal)} - ${p.al ? dmy(p.al) : ""}`;
    p.voce = `${{ luce: casa === "box1" ? "Luce box" : "Luce casa", gas: "Gas casa", internet: "Internet" }[tipo]}, ${lab}`;
    if (tipo === "internet") p.importo = last.importo;
  }
  p.categoria = (p.al || todayISO()).slice(0, 4);
  movForm(null, p);
}

// new condominium year (or extraordinary works): name, period and the budget lines of the administrator's preventivo
function gestDefForm(casa, g) {
  const isNew = !g; g = g || { casa, tipo: "ordinaria", voci: [], note: [] };
  const y = new Date().getFullYear(), sugg = casa === "box1" ? String(y) : `${y}-${String(y + 1).slice(2)}`;
  const nome0 = (g.nome || "").replace(/^Straordinaria /, "");
  openSheet(`<h2>${isNew ? "Nuova gestione" : "Modifica gestione"} · ${esc(caseNome(casa))}</h2><div class="small">Una gestione è un anno del condominio (o un lavoro straordinario). Le cifre sono quelle del preventivo; il consuntivo si aggiunge dopo.</div><form class="form" id="gd">
    <label>Nome<input id="gd-nome" value="${esc(nome0 || sugg)}" placeholder="es. ${sugg}"></label>
    <label>Tipo<select id="gd-tipo">${opt([["ordinaria", "Ordinaria"], ["straordinaria", "Straordinaria (lavori)"]], g.tipo)}</select></label>
    <label class="full">Periodo e note brevi<textarea id="gd-per" placeholder="es. Periodo 01/07/${y} – 30/06/${y + 1}">${esc(g.periodo || "")}</textarea></label>
    <label class="full">Voci del preventivo, una per riga: voce | importo<textarea id="gd-voci" rows="6" placeholder="Spese di proprietà | 1200
Riscaldamento | 800">${esc((g.voci || []).map(v => v.voce + (v.prev != null ? " | " + inNum(v.prev) : "")).join("\n"))}</textarea></label>
    <div class="actions full">${!isNew && !M().some(m => m.gestione === g.id) ? '<button type="button" class="btn danger" id="gd-del">Elimina</button>' : ""}<button type="button" class="btn" data-close>Annulla</button><button class="btn primary">Salva</button></div></form>`);
  $("#gd").onsubmit = e => {
    e.preventDefault();
    const nome = val("gd-nome"), tipo = val("gd-tipo"); if (!nome) return toast("Scrivi il nome, per esempio " + sugg);
    let bad = false;
    const voci = val("gd-voci").split("\n").map(l => l.trim()).filter(Boolean).map(l => {
      const [a, b] = l.split("|").map(x => x.trim()); const n = b ? parseNum(b) : null; if (n !== null && isNaN(n)) bad = true;
      const old = (g.voci || []).find(v => v.voce === a) || {}; return Object.assign({}, old, { voce: a, prev: n });
    });
    if (bad) return toast("Controlla gli importi: usa la virgola per i decimali");
    const full = tipo === "straordinaria" ? "Straordinaria " + nome : nome;
    let id = g.id;
    if (isNew) { const slug = full.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); id = casa + "-" + slug; let k = 2; while (G().some(x => x.id === id)) id = casa + "-" + slug + "-" + k++; }
    closeSheet(); commit({ op: "gest", item: Object.assign({}, g, { id, casa, nome: full, tipo, periodo: val("gd-per"), voci }) }, isNew ? "Gestione creata" : "Gestione salvata");
    if (isNew) location.hash = "#gestione/" + encodeURIComponent(id);
  };
  const d = $("#gd-del"); if (d) d.onclick = () => { if (d.dataset.armed) { closeSheet(); commit({ op: "delgest", id: g.id }, "Gestione eliminata"); location.hash = "#casa/" + casa; } else { d.dataset.armed = 1; d.textContent = "Tocca ancora per eliminare"; } };
}
function gestForm(id) {
  const g = G().find(x => x.id === id); if (!g) return;
  openSheet(`<h2>Consuntivo ${esc(g.nome)}</h2><div class="small">Scrivi le cifre del riparto consuntivo e il saldo che ti comunica l'amministratore (+ da pagare, − a credito).</div><form class="form" id="f">
    ${(g.voci || []).map((v, i) => `<label class="full">${esc(v.voce)} <span class="small">prev. ${eur(v.prev)}</span><input id="g-${i}" inputmode="decimal" value="${inNum(v.cons)}"></label>`).join("")}
    <label>Saldo precedente<input id="g-prec" inputmode="decimal" value="${inNum(g.saldoPrec)}"></label>
    <label>Saldo amministratore<input id="g-adm" inputmode="decimal" value="${inNum(g.saldoAdmin)}"></label>
    <label class="full">Aggiungi una nota<textarea id="g-nota"></textarea></label>
    <div class="actions full"><button type="button" class="btn" data-close>Annulla</button><button class="btn primary">Salva</button></div></form>`);
  $("#f").onsubmit = e => {
    e.preventDefault();
    const voci = (g.voci || []).map((v, i) => Object.assign({}, v, { cons: num("g-" + i) }));
    const prec = num("g-prec"), adm = num("g-adm");
    if (voci.some(v => v.cons !== null && isNaN(v.cons)) || [prec, adm].some(v => v !== null && isNaN(v))) return toast("Controlla gli importi");
    const nota = val("g-nota");
    closeSheet(); commit({ op: "gest", item: Object.assign({}, g, { voci, saldoPrec: prec, saldoAdmin: adm, note: nota ? (g.note || []).concat([nota]) : (g.note || []) }) }, "Gestione aggiornata");
  };
}
function promForm(id) {
  const p = id ? S.data.promemoria.find(x => x.id === id) : null;
  const x = p || { casa: "casa1", priorita: "Media", testo: "", azione: "", riferimento: "", fatto: false };
  const imm = [["casa1", caseNome("casa1")]].concat(hasBox() || x.casa === "box1" ? [["box1", caseNome("box1")]] : []);
  openSheet(`<h2>${p ? "Modifica la domanda" : "Cosa devi chiedere"}</h2><form class="form" id="f">
    <label>Immobile<select id="q-casa">${opt(imm, x.casa)}</select></label>
    <label>Priorità<select id="q-pr">${opt(["Alta", "Media", "Bassa"], x.priorita || "Media")}</select></label>
    <label class="full">Riferimento (facoltativo)<input id="q-rif" value="${esc(x.riferimento || "")}" placeholder="es. 2026/27"></label>
    <label class="full">Domanda o problema<textarea id="q-t" rows="5">${esc(x.testo || "")}</textarea></label>
    <label class="full">A chi, o cosa fare<textarea id="q-a" rows="3">${esc(x.azione || "")}</textarea></label>
    ${p ? `<label class="full check"><input type="checkbox" id="q-done"${x.fatto ? " checked" : ""}> Risolta</label>` : ""}
    <div class="actions full">${p ? '<button type="button" class="btn danger" id="q-del">Elimina</button>' : ""}<button type="button" class="btn" data-close>Annulla</button><button class="btn primary">${p ? "Salva" : "Aggiungi"}</button></div></form>`);
  $("#f").onsubmit = e => { e.preventDefault(); if (!val("q-t")) return toast("Scrivi la domanda");
    const item = Object.assign({}, x, { id: x.id || uid(), casa: val("q-casa"), priorita: val("q-pr"), riferimento: val("q-rif"), testo: val("q-t"), azione: val("q-a"), fatto: p ? $("#q-done").checked : false });
    if (!item.riferimento) delete item.riferimento;
    closeSheet(); commit({ op: "prom", item }, p ? "Salvata" : "Aggiunta"); };
  const d = $("#q-del"); if (d) d.onclick = () => { if (d.dataset.armed) { closeSheet(); commit({ op: "delprom", id: p.id }, "Eliminata"); } else { d.dataset.armed = 1; d.textContent = "Tocca ancora per eliminare"; } };
}

// ---------------------------------------------------------------- backup e ripristino
const bkLabel = n => { const m = n.match(/dati-(\d{4})-(\d{2})-(\d{2})(?:_(\d{2})-(\d{2}))?/); return m ? `${m[3]}/${m[2]}/${m[1]}${m[4] ? " " + m[4] + ":" + m[5] + " (prima di un ripristino)" : ""}` : n; };
async function listBackups() {
  const box = $("#backups"); if (!box) return;
  if (TEST) { box.innerHTML = '<div class="item" style="grid-template-columns:1fr"><div class="t2">In prova non ci sono backup.</div></div>'; return; }
  box.innerHTML = '<div class="item" style="grid-template-columns:1fr"><div class="t2">Carico…</div></div>';
  try {
    const j = await api("backups");
    box.innerHTML = (j.backups || []).slice(0, 30).map(b => `<div class="item" style="grid-template-columns:1fr auto"><div><div class="t1">${esc(bkLabel(b.name))}</div><div class="t2">dati com'erano all'inizio di quel giorno</div></div><button class="btn" data-act="restore" data-name="${esc(b.name)}">Ripristina</button></div>`).join("")
      || '<div class="item" style="grid-template-columns:1fr"><div class="t2">Ancora nessun backup: il primo si crea alla prima modifica di oggi.</div></div>';
  } catch (e) { box.innerHTML = `<div class="item" style="grid-template-columns:1fr"><div class="t2">${esc(e.message)}</div></div>`; }
}
async function doRestore(payload, label) {
  if (TEST) return toast("In prova non si ripristina");
  if (S.pending.length || S.inVolo) return toast("Aspetta che l'ultima modifica sia salvata");
  try {
    toast("Ripristino…");
    const j = await api("restore", payload);
    S.data = j.data; S.etag = j.rev; S.pending = []; persistCache(); render(); scheduleSheet();
    toast("Ripristinato " + (label ? bkLabel(label) : "dal file"));
  } catch (e) { toast(e.message); }
}
document.addEventListener("change", async e => {
  if (e.target.id !== "restorefile") return;
  const f = e.target.files[0]; if (!f) return;
  try { const data = JSON.parse(await f.text()); if (!Array.isArray(data.movimenti)) throw new Error("Il file non contiene dati validi"); await doRestore({ data }, null); }
  catch (err) { toast(err.message); }
});

// ---------------------------------------------------------------- garage (vehicles, from "Il mio garage")
const CD = ["Bollo", "Assicurazione", "Revisione", "Tagliando", "Cambio gomme", "Altra scadenza"];
const CI = ["Manutenzione", "Tagliando", "Gomme"];
const CS = ["Assicurazione", "Bollo", "Revisione", "Lavaggio", "Multe", "Parcheggi e pedaggi", "Altro"];
const SUP = ["Tagliando", "Gomme", "Manutenzione", "Lavaggio", "Revisione", "Accessori"];
const FORME = ["Crossover", "SUV compatto", "Utilitaria", "Berlina", "Moto naked", "Bici"];
const BICI = "Bici elettrica", isBici = v => !!v && v.type === BICI;
const CDB = ["Assicurazione", "Controllo", "Altra scadenza"], CIB = ["Manutenzione"], CSB = ["Accessori", "Assicurazione", "Lavaggio", "Altro"];
const GD = () => (S.data && S.data.garage) || { vehicles: [], items: [], kmMensili: [], patente: null };
const VH = id => GD().vehicles.find(v => v.id === id);
const GI = (vid, k) => GD().items.filter(i => i.vid === vid && i.kind === k);
const nf = (n, d = 0) => new Intl.NumberFormat("it-IT", { maximumFractionDigits: d }).format(n || 0);
const eur3 = n => new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR", minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(n || 0);
const gid7 = () => Math.random().toString(36).slice(2, 9);
const tmin = m => m ? Math.floor(m / 60) + " h " + String(m % 60).padStart(2, "0") + " min" : "";

function ensureGarage(data) { if (!data.garage) data.garage = { vehicles: [], items: [], kmMensili: [], patente: null }; return data.garage; }
function applyGarage(data, op) {
  const g = ensureGarage(data);
  const up = (arr, it, key = "id") => { const i = arr.findIndex(x => x[key] === it[key]); if (i >= 0) arr[i] = it; else arr.push(it); };
  if (op.op === "gveh") up(g.vehicles, op.item);
  if (op.op === "gdelveh") { g.vehicles = g.vehicles.filter(v => v.id !== op.id); g.items = g.items.filter(i => i.vid !== op.id); g.kmMensili = g.kmMensili.filter(r => r.vid !== op.id); }
  if (op.op === "gitem") up(g.items, op.item);
  if (op.op === "gdelitem") g.items = g.items.filter(i => i.id !== op.id);
  if (op.op === "gpat") g.patente = op.item;
  if (op.op === "gpatente" || op.op === "gdelpatente") {
    if (!g.patenti) { g.patenti = g.patente ? [Object.assign({ id: "p1" }, g.patente)] : []; delete g.patente; }
    if (op.op === "gpatente") up(g.patenti, op.item); else g.patenti = g.patenti.filter(x => x.id !== op.id);
  }
  if (op.op === "gkm") { const i = g.kmMensili.findIndex(r => r.vid === op.row.vid && r.anno === op.row.anno); if (i >= 0) g.kmMensili[i] = op.row; else g.kmMensili.push(op.row); }
  if (op.op === "gimport") data.garage = op.garage;
  if (op.op === "gflag") { g.flags = g.flags || {}; g.flags[op.name] = true; }
}

// expenses that carry their own expiry become automatic deadlines (as in Il mio garage)
function autoDeadlines() {
  const out = [], dk = i => i.cat === "Assicurazione" ? i.a : i.scadenza;
  GD().vehicles.filter(v => !v.storico).forEach(v => (isBici(v) ? ["Assicurazione"] : ["Bollo", "Revisione", "Assicurazione"]).forEach(c => {
    const b = GI(v.id, "expense").filter(i => i.cat === c && dk(i)).sort((x, y) => dk(y).localeCompare(dk(x)))[0];
    if (b && !GI(v.id, "deadline").some(d => d.cat === c && d.date === dk(b))) out.push({ id: "auto-" + b.id, src: b.id, vid: v.id, kind: "deadline", auto: true, cat: c, date: dk(b), cost: b.cost, done: false, sospesa: c === "Assicurazione" ? sospAperta(b) : null });
  }));
  return out;
}
// sospensione dell'assicurazione: sosp = [{ dal, al }]; finché l'ultima non ha "al" la polizza è sospesa e la scadenza non conta.
// Alla riattivazione la fine copertura ("a") si sposta avanti dei giorni di sospensione; la fine originale resta in "aOrig".
const sospAperta = i => { const l = (i.sosp || [])[(i.sosp || []).length - 1]; return l && !l.al ? l.dal : null; };
const ggTra = (a, b) => Math.round((new Date(b + "T12:00:00") - new Date(a + "T12:00:00")) / 86400000);
function sospForm(id) {
  const i = GD().items.find(x => x.id === id); if (!i) return;
  const v = VH(i.vid), aperta = sospAperta(i);
  if (!aperta) {
    openSheet(`<h2>Sospendi l'assicurazione</h2><form class="form" id="sf">
      <div class="small full">${esc(v ? v.name : "")}: copertura fino al ${dmy(i.a)}. Mentre è sospesa la scadenza non conta e non compare negli avvisi.</div>
      <label class="full">Sospesa dal<input type="date" id="s-dal" value="${todayISO()}" required></label>
      <div class="actions full"><button type="button" class="btn" data-close>Annulla</button><button class="btn primary">Sospendi</button></div></form>`);
    $("#sf").onsubmit = e => { e.preventDefault(); const dal = val("s-dal"); if (!dal) return toast("Scegli la data");
      if (i.a && dal > i.a) return toast("La polizza è già scaduta in quella data");
      closeSheet(); commit({ op: "gitem", item: Object.assign({}, i, { sosp: (i.sosp || []).concat([{ dal }]) }) }, "Assicurazione sospesa"); };
    return;
  }
  const calc = al => i.a ? addDays(i.a, Math.max(0, ggTra(aperta, al))) : "";
  openSheet(`<h2>Riattiva l'assicurazione</h2><form class="form" id="sf">
    <div class="small full">${esc(v ? v.name : "")}: sospesa dal ${dmy(aperta)}; prima della sospensione la copertura finiva il ${dmy(i.a)}.</div>
    <label>Riattivata il<input type="date" id="s-al" value="${todayISO()}" required></label>
    <label>Nuova fine copertura<input type="date" id="s-a" value="${calc(todayISO())}"></label>
    <div class="small full" id="s-info">La scadenza si sposta avanti di tanti giorni quanti è rimasta sospesa. Alcune compagnie hanno regole diverse (per esempio una durata minima): controlla la data sul nuovo certificato e correggila se serve.</div>
    <div class="actions full"><button type="button" class="btn danger" id="s-annulla">Annulla la sospensione</button><button type="button" class="btn" data-close>Chiudi</button><button class="btn primary">Riattiva</button></div></form>`);
  $("#s-al").onchange = () => { const al = val("s-al"); if (al) { $("#s-a").value = calc(al); $("#s-info").textContent = `Sospesa per ${Math.max(0, ggTra(aperta, al))} giorni: la fine copertura passa dal ${dmy(i.a)} al ${dmy(calc(al))}. Controlla la data sul nuovo certificato.`; } };
  $("#s-annulla").onclick = () => { closeSheet(); commit({ op: "gitem", item: Object.assign({}, i, { sosp: i.sosp.slice(0, -1) }) }, "Sospensione annullata"); };
  $("#sf").onsubmit = e => { e.preventDefault(); const al = val("s-al"), a = val("s-a") || calc(al);
    if (!al || al < aperta) return toast("La riattivazione deve essere dopo l'inizio della sospensione");
    const sosp = i.sosp.slice(0, -1).concat([{ dal: aperta, al, giorni: ggTra(aperta, al), aPrima: i.a }]);
    closeSheet(); commit({ op: "gitem", item: Object.assign({}, i, { sosp, a, aOrig: i.aOrig || i.a }) }, `Riattivata: copertura fino al ${dmy(a)}`); };
}

function vehicleDeadlines(includeDone) {
  const g = GD();
  const list = [...g.items.filter(i => i.kind === "deadline" && (includeDone || !i.done)), ...autoDeadlines()];
  PATENTI().forEach(p => { if (p.scadenza) list.push({ id: "pat-" + p.id, patId: p.id, kind: "deadline", cat: "Patente", label: p.titolare || "", date: p.scadenza, patente: true, done: false }); });
  g.vehicles.filter(v => isBici(v) && !v.storico).forEach(v => list.push(...biciDeadlines(v)));
  return list.filter(d => d.date).sort((a, b) => a.date.localeCompare(b.date));
}
// ---------------------------------------------------------------- bici elettrica: manutenzione a km, batteria, garanzie
// v.usura = [{ id, nome, ogni (km) oppure mesi, kmUlt, dataUlt, rinvio }]. L'ultimo cambio si ricava dagli interventi
// (item.usura contiene l'id, oppure un componente ha lo stesso nome); se non ce ne sono vale kmUlt/dataUlt (0 = originale).
// "rinvio" (km o data) sposta il controllo quando il pezzo è stato guardato e va ancora bene. Intervalli di partenza indicativi.
const USURA_BICI = [["pant", "Pastiglie freno anteriore", 2000], ["ppost", "Pastiglie freno posteriore", 2000], ["catena", "Catena", 3000], ["pignoni", "Pignoni e corona", 9000],
  ["gant", "Copertone anteriore", 5000], ["gpost", "Copertone posteriore", 4000], ["cavi", "Cavi di freni e cambio", 5000], ["check", "Controllo generale", null, 12]];
const usuraDef = v => v.usura || USURA_BICI.map(([id, nome, ogni, mesi]) => mesi ? { id, nome, mesi } : { id, nome, ogni });
const addMesi = (iso, n) => { const y = +iso.slice(0, 4), m = +iso.slice(5, 7) - 1 + n, last = new Date(y, m + 1, 0).getDate(), d = new Date(y, m, Math.min(+iso.slice(8, 10), last)); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const lc = x => String(x || "").trim().toLowerCase();
// km al giorno: dalle letture degli ultimi 12 mesi circa, altrimenti dalla data di acquisto
function kmGiorno(v) {
  const R = kmMap(v.id), ks = Object.keys(R).map(Number).sort((a, b) => a - b), l = ks[ks.length - 1], f = ks.find(k => k >= l - 12);
  if (ks.length > 1 && f < l && R[l] > R[f]) return (R[l] - R[f]) / ((l - f) * 30.44);
  const g = v.acquisto ? -daysTo(v.acquisto) : 0; return g > 30 && v.km > 0 ? v.km / g : null;
}
function usuraStato(v, c) {
  const it = GI(v.id, "expense").filter(i => (i.usura || []).includes(c.id) || (i.componenti || []).some(x => lc(x.n) === lc(c.nome)));
  if (c.mesi) {
    const u = it.map(i => i.date).concat(c.dataUlt || []).filter(Boolean).sort().pop() || null, base = u || v.acquisto || null;
    let data = base ? addMesi(base, c.mesi) : null; if (data && c.rinvio && c.rinvio > data) data = c.rinvio;
    const n = data ? daysTo(data) : null;
    return { data, ult: u, due: n == null || n <= 0, soon: n != null && n > 0 && n <= 30, pct: n == null ? 100 : Math.max(3, Math.min(100, 100 - n / (c.mesi * 30.44) * 100)),
      txt: n == null ? "Da fare" : n <= 0 ? "Da fare" : `Tra ${n} giorni`, sub: u ? `ultima volta il ${dmy(u)}, ogni ${c.mesi} mesi` : `ogni ${c.mesi} mesi, mai segnato` };
  }
  const km = v.km || 0, u = it.filter(i => i.km > 0).sort((a, b) => b.km - a.km)[0], ult = Math.max(u ? u.km : 0, c.kmUlt || 0);
  const prox = Math.max(ult + c.ogni, c.rinvio > ult ? c.rinvio : 0), resta = prox - km, soglia = Math.max(100, c.ogni * 0.1), g = kmGiorno(v);
  return { km: true, ult, fatti: Math.max(0, km - ult), prox, resta, due: resta <= 0, soon: resta > 0 && resta <= soglia, pct: Math.max(3, Math.min(100, (km - ult) / Math.max(1, prox - ult) * 100)),
    txt: resta <= 0 ? "Da controllare" : `Tra ${nf(resta)} km`, stima: resta > 0 && g ? addDays(todayISO(), Math.round(resta / g)) : null,
    sub: `${ult ? `ultimo cambio a ${nf(ult)} km` : "originale"}, ${nf(Math.max(0, km - ult))} km fatti` };
}
function biciDeadlines(v) {
  const out = [], oggi = todayISO();
  const st = usuraDef(v).map(c => [c, usuraStato(v, c)]), k = st.filter(([c, x]) => (!c.mesi && (x.due || x.soon)) || (c.mesi && !x.ult && x.due)).map(([c]) => c.nome); // mai segnato: niente "scaduta da"
  if (k.length) out.push({ id: "us-" + v.id, usura: true, vid: v.id, kind: "deadline", cat: "Manutenzione", date: oggi, n: k.length, note: k.join(", "), done: false });
  st.filter(([c, x]) => c.mesi && x.data && (x.ult || !x.due)).forEach(([c, x]) => out.push({ id: `usd-${v.id}-${c.id}`, usData: c.id, vid: v.id, kind: "deadline", cat: c.nome, date: x.data, note: `ogni ${c.mesi} mesi`, done: false }));
  [["garFine", "Garanzia bici"], ["battGar", "Garanzia batteria"]].forEach(([f, cat]) => { if (v[f] && v[f] >= oggi) out.push({ id: `gar-${v.id}-${f}`, gar: true, vid: v.id, kind: "deadline", cat, date: v[f], note: "fine della garanzia", done: false }); });
  if (v.battProm > 0) out.push({ id: "batt-" + v.id, batt: true, vid: v.id, kind: "deadline", cat: "Ricarica batteria", date: addMesi(v.battUlt || oggi, v.battUlt ? v.battProm : 0), note: "bici ferma: tienila tra il 40 e l'80%", done: false });
  return out;
}
// costo al km: spese registrate, con e senza il prezzo di acquisto
const biciCosto = v => { const t = vSpent(v.id); return v.km > 0 && (t > 0 || v.prezzo > 0) ? { base: t / v.km, tot: v.prezzo > 0 ? (t + v.prezzo) / v.km : null } : null; };
function usuraRow(v, c) {
  const x = usuraStato(v, c), col = x.due || x.soon ? "warn" : "accent";
  return `<div class="item usrow${x.due || x.soon ? " soon" : ""}" role="button" tabindex="0" data-us="${esc(v.id)}|${esc(c.id)}"><div><div class="t1">${esc(c.nome)}</div><div class="t2">${esc(x.sub)}${x.km ? ` · ogni ${nf(c.ogni)} km` : ""}${x.stima ? ` · circa ${MESI_L[+x.stima.slice(5, 7) - 1].toLowerCase()} ${x.stima.slice(0, 4)}` : ""}</div>
    <div class="bar"><i style="width:${x.pct}%;background:var(--${col})"></i></div></div><div class="right"><span class="pill ${x.due || x.soon ? "warn" : "acc"}">${esc(x.txt)}</span></div></div>`;
}
function usuraView(v) {
  const L = usuraDef(v).map(c => [c, usuraStato(v, c)]).sort((a, b) => (b[1].due - a[1].due) || b[1].pct - a[1].pct), n = L.filter(([, x]) => x.due || x.soon).length, k = biciCosto(v);
  return `<div class="kpis"><div class="kpi"><span>Km attuali</span><b class="num">${v.km ? nf(v.km) : "–"}</b></div><div class="kpi"><span>Da controllare</span><b class="num">${n}</b></div><div class="kpi"><span>Costo al km</span><b class="num">${k ? eur3(k.base) : "–"}</b></div></div>
    ${k ? `<div class="small">Costo al km calcolato sulle spese registrate${k.tot ? `; con l'acquisto ${eur3(k.tot)}` : ""}.</div>` : ""}
    <div class="grid2 btnrow"><button class="btn primary" data-kmadd>Aggiorna i km</button><button class="btn" data-usnew="${esc(v.id)}">${IC.plus} Componente</button></div>
    ${v.km ? "" : `<div class="small">Scrivi i km attuali per sapere cosa controllare.</div>`}
    <div class="list">${L.map(([c]) => usuraRow(v, c)).join("")}</div>
    <div class="small">Tocca una riga quando cambi il pezzo o lo controlli. Gli intervalli sono indicativi: dipendono da peso, salite, pioggia e tipo di pezzo; si possono modificare.</div>
    ${battCard(v)}`;
}
function battCard(v) {
  const r = [["Capacità", v.battWh && nf(v.battWh) + " Wh"], ["In uso dal", (v.battData || v.acquisto) && dmy(v.battData || v.acquisto)], ["Garanzia fino al", v.battGar && dmy(v.battGar)], ["Promemoria ricarica", v.battProm > 0 ? `ogni ${v.battProm} ${v.battProm === 1 ? "mese" : "mesi"}` : "spento"]].filter(x => x[1]);
  return `<div class="sec-h"><h2>Batteria</h2></div><div class="tblwrap"><table><tbody>${r.map(([a, b]) => `<tr><th style="width:50%">${a}</th><td>${esc(b)}</td></tr>`).join("")}</tbody></table></div>
    <button class="btn block" data-bbatt="${esc(v.id)}">Modifica i dati della batteria</button>`;
}
const usSave = (v, usura, msg) => commit({ op: "gveh", item: Object.assign({}, VH(v.id), { usura }) }, msg);
function usuraSheet(vid, cid) {
  const v = VH(vid), c = v && usuraDef(v).find(x => x.id === cid); if (!c) return; const x = usuraStato(v, c);
  openSheet(`<h2>${esc(c.nome)}</h2><div class="small">${esc(v.name)}: ${esc(x.sub)}. ${x.km ? (x.resta > 0 ? `Prossimo controllo a ${nf(x.prox)} km.` : `Il controllo era previsto a ${nf(x.prox)} km.`) : x.data ? `Prossima volta il ${dmy(x.data)}.` : ""}</div>
    <div class="stack"><button class="btn primary" data-usdo="${esc(vid)}|${esc(cid)}">${c.mesi ? "Fatto: registra l'intervento" : "Cambiato: registra l'intervento"}</button>
      <button class="btn" data-usok="${esc(vid)}|${esc(cid)}">Controllato, va ancora bene</button>
      <button class="btn" data-usedit="${esc(vid)}|${esc(cid)}">Modifica intervallo</button><button class="btn" data-close>Chiudi</button></div>`);
}
function usuraDone(vid, cid) {
  const v = VH(vid), c = usuraDef(v).find(x => x.id === cid), x = usuraStato(v, c);
  const F = [["date", "Data", "date"], ["km", "Km della bici", "n"], ["cost", "Importo €", "n"]].concat(c.mesi ? [] : [["pross", "Prossimo cambio tra (km)", "n"]], [["fornitore", "Officina o negozio", "xf"], ["note", "Note", "t"]]);
  gForm(c.nome + (c.mesi ? ": fatto" : ": cambiato"), F, { date: todayISO(), km: v.km || null, pross: c.ogni }, o => {
    if (!o.date) return toast("Manca la data"); if (!c.mesi && !(o.km > 0)) return toast("Mancano i km della bici: non ho salvato");
    const it = { id: gid7(), vid, kind: "expense", cat: "Manutenzione", date: o.date, km: o.km, cost: o.cost, fornitore: o.fornitore, usura: [c.id], componenti: [{ n: c.nome, q: 1, c: o.cost }], note: o.note };
    if (!c.mesi && o.km > x.ult) it.durata = o.km - x.ult;
    Object.keys(it).forEach(k => { if (it[k] === "" || it[k] == null) delete it[k]; });
    commit({ op: "gitem", item: it }, "Registrato");
    const nu = usuraDef(v).map(y => { if (y.id !== cid) return y; const z = Object.assign({}, y); delete z.rinvio; if (!c.mesi && o.pross > 0) z.ogni = Math.round(o.pross); return z; });
    commit({ op: "gveh", item: Object.assign({}, VH(vid), { usura: nu, km: Math.max(v.km || 0, o.km || 0) || undefined }) }); confetti();
  });
  if (!c.mesi && x.fatti > 0) $("#gf").insertAdjacentHTML("afterbegin", `<div class="small full">Il pezzo attuale ha fatto ${nf(x.fatti)} km. Se è durato più o meno del previsto, cambia qui sotto il numero di km per il prossimo.</div>`);
}
function usuraOk(vid, cid) {
  const v = VH(vid), c = usuraDef(v).find(x => x.id === cid), d = c.mesi ? 3 : Math.max(100, Math.round(c.ogni * 0.25 / 50) * 50);
  gForm(c.nome, [["fra", c.mesi ? "Ricontrolla tra (mesi)" : "Ricontrolla tra (km)", "n"]], { fra: d }, o => {
    if (!(o.fra > 0)) return toast("Scrivi tra quanto ricontrollare");
    usSave(v, usuraDef(v).map(y => y.id === cid ? Object.assign({}, y, { rinvio: c.mesi ? addMesi(todayISO(), Math.round(o.fra)) : (v.km || 0) + Math.round(o.fra) }) : y), "Ti avviso più avanti"); });
}
function usuraEdit(vid, cid) {
  const v = VH(vid), L = usuraDef(v), c = L.find(x => x.id === cid) || { id: gid7(), nome: "" };
  gForm(cid ? "Modifica componente" : "Nuovo componente", [["nome", "Nome", "xf"], ["ogni", "Ogni quanti km", "n"], ["mesi", "Oppure ogni quanti mesi", "n"], ["kmUlt", "Ultimo cambio a km (vuoto se originale)", "n"], ["dataUlt", "Ultima volta il", "date"]], c, o => {
    if (!o.nome) return toast("Scrivi il nome"); if (!(o.ogni > 0) && !(o.mesi > 0)) return toast("Scrivi ogni quanti km o ogni quanti mesi");
    const n = Object.assign({}, c, o); if (n.ogni > 0) delete n.mesi; else delete n.ogni;
    if (c.ogni !== n.ogni || c.mesi !== n.mesi) delete n.rinvio;
    Object.keys(n).forEach(k => { if (n[k] === "" || n[k] == null) delete n[k]; });
    usSave(v, cid ? L.map(y => y.id === cid ? n : y) : L.concat([n]), "Salvato");
  }, cid ? () => usSave(v, L.filter(y => y.id !== cid), "Componente tolto") : null);
}
function biciBatt(vid) {
  const v = VH(vid);
  gForm("Batteria · " + v.name, [["battWh", "Capacità (Wh)", "n"], ["battData", "In uso dal (se cambiata)", "date"], ["battGar", "Garanzia fino al", "date"], ["battProm", "Promemoria di ricarica ogni (mesi)", "n"], ["battUlt", "Ultima ricarica", "date"], ["battNote", "Note", "t"]], v, o => {
    if (o.battWh != null && (o.battWh < 50 || o.battWh > 2000)) return toast("La capacità sembra fuori misura: per una bici è tra 200 e 1000 Wh");
    const n = Object.assign({}, v, o); if (n.battProm > 0 && !n.battUlt) n.battUlt = todayISO();
    Object.keys(o).forEach(k => { if (n[k] === "" || n[k] == null || n[k] === 0) delete n[k]; });
    commit({ op: "gveh", item: n }, "Batteria salvata"); });
  $("#gf").insertAdjacentHTML("afterbegin", '<div class="small full">La capacità è scritta sull\'etichetta: Volt × Ah, per esempio 36 V × 13 Ah = 468 Wh. Il promemoria serve se tieni la bici ferma, per esempio d\'inverno: 1 o 2 mesi vanno bene; lascialo vuoto se la usi sempre.</div>');
}
const furtoRows = v => [["Bici", [v.marca, v.modello].filter(Boolean).join(" ") || v.name], ["Colore", v.colNome], ["Numero di telaio", v.telaio], ["Marcatura o registro", v.marcatura], ["Codice chiave batteria", v.chiave], ["Acquisto", [v.acquisto && dmy(v.acquisto), v.negozio].filter(Boolean).join(", ")], ["Prezzo", v.prezzo && eur(v.prezzo)], ["Segni particolari", v.segni]];

function dlState(d) {
  if (d.done) return { t: "Fatta", c: "ok", open: false };
  if (d.usura) return { t: `${d.n} da controllare`, c: "warn", open: true, soon: true };
  if (d.sospesa) return { t: `Sospesa dal ${dmy(d.sospesa)}`, c: "", open: false, sospesa: true };
  const n = daysTo(d.date);
  if (n < 0) return { t: `Scaduta da ${-n} ${n === -1 ? "giorno" : "giorni"}`, c: "crit", open: true, late: true };
  if (n <= 30) return { t: n === 0 ? "Scade oggi" : `Tra ${n} ${n === 1 ? "giorno" : "giorni"}`, c: "warn", open: true, soon: true };
  return { t: `Tra ${n} giorni`, c: "acc", open: true, later: true };
}
function dlRow(d) {
  const s = dlState(d), v = VH(d.vid);
  const pct = s.late ? 100 : Math.max(4, Math.min(100, Math.round((1 - daysTo(d.date) / 90) * 100)));
  const btn = d.done || d.gar ? "" : d.usura ? `<button class="paybtn" data-go="#veicolo/${encodeURIComponent(d.vid)}/usura">Apri</button>` : d.usData ? `<button class="paybtn" data-usdo="${esc(d.vid)}|${esc(d.usData)}">Fatto</button>` : d.batt ? `<button class="paybtn" data-battok="${esc(d.vid)}">Ricaricata</button>` : d.patente ? `<button class="paybtn" data-pat="${esc(d.patId)}">Aggiorna</button>` : d.sospesa ? `<button class="paybtn" data-sosp="${esc(d.src)}">Riattiva</button>` : d.auto ? `<button class="paybtn" data-renew="${esc(d.vid)}/${esc(d.cat)}">Rinnova</button>` : `<button class="paybtn" data-dldone="${esc(d.id)}">Fatta</button>`;
  return `<div class="item${s.late ? " late" : s.soon ? " soon" : ""}" role="button" tabindex="0" data-dl="${esc(d.id)}">${calBox(d.date)}
    <div><div class="t1">${esc(d.cat)}${v ? " · " + esc(v.name) : ""}${d.patente && d.label ? " · " + esc(d.label) : ""}</div><div class="t2">${d.patente ? "Patente " + esc(catLabel(PATENTI().find(x => x.id === d.patId) || {})) : d.auto ? "dall'ultima spesa registrata" : esc(d.note || "promemoria")}</div>
    ${s.open ? `<div class="bar"><i style="width:${pct}%;background:var(--${s.late ? "crit" : s.soon ? "warn" : "accent"})"></i></div>` : ""}</div>
    <div class="right">${d.cost ? `<span class="amt num">${eur(d.cost)}</span>` : ""}<span class="pill ${s.c}">${esc(s.t)}</span>${btn}</div></div>`;
}
const PATENTI = () => { const g = GD(); return g.patenti || (g.patente ? [Object.assign({ id: "p1" }, g.patente)] : []); };
const catLabel = p => { const c = (p.categorie || []).slice(); const t = c.length === 2 ? "A e B" : c.join(""); return [t, p.altre].filter(Boolean).join(", ") || "categorie non indicate"; };
const openVehDl = () => vehicleDeadlines(false).filter(d => dlState(d).open);

// spending and consumption
const vSpent = (vid, y) => GD().items.filter(i => i.vid === vid && (!y || (i.date || "").startsWith(y))).reduce((s, i) => s + (i.kind === "fuel" ? i.total || 0 : i.kind === "expense" ? i.cost || 0 : 0), 0);
function fuelRows(vid) {
  const a = GI(vid, "fuel").sort((x, y) => (x.date || "").localeCompare(y.date || "") || (x.km || 0) - (y.km || 0));
  return a.map((f, i) => { const p = a[i - 1], dkm = p && p.pieno && f.pieno && f.km > 0 && p.km > 0 && f.km > p.km && f.liters > 0 ? f.km - p.km : 0; return Object.assign({}, f, { kml: dkm ? dkm / f.liters : null, dkm }); });
}
function elecRows(vid) {
  const a = GI(vid, "fuel").sort((x, y) => (x.km || 0) - (y.km || 0) || (x.date || "").localeCompare(y.date || ""));
  return a.map((f, i) => { const p = a[i - 1], d = p && f.km && p.km && f.km > p.km ? f.km - p.km : 0; return Object.assign({}, f, { dkm: d, k100: d && f.energia > 0 ? f.energia / d * 100 : null }); });
}
function consumo(v) {
  if (v.carburante === "Elettrico") { const r = elecRows(v.id).filter(x => x.k100); const e = r.reduce((s, x) => s + x.energia, 0), k = r.reduce((s, x) => s + x.dkm, 0); return k ? nf(e / k * 100, 1) + " kWh/100 km" : "n.d."; }
  const r = fuelRows(v.id).filter(x => x.kml); const l = r.reduce((s, x) => s + x.liters, 0); return l ? nf(r.reduce((s, x) => s + x.dkm, 0) / l, 1) + " km/l" : "n.d.";
}
const kmMap = vid => { const R = {}; GD().kmMensili.filter(r => r.vid === vid).forEach(r => r.mesi.forEach((x, i) => { if (x) R[r.anno * 12 + i] = x; })); return R; };

// vehicle illustration, drawn from shape and colours (replaces the photos)
function vehArt(v) {
  const c1 = (v && v.col1) || "#8a96a3", c2 = (v && v.col2) || "#16181b", f = (v && v.forma) || (v && v.type === "Moto" ? "Moto naked" : isBici(v) ? "Bici" : "Crossover");
  const wheel = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#1d2025"/><circle cx="${x}" cy="${y}" r="${r * 0.48}" fill="#b8bec6"/><circle cx="${x}" cy="${y}" r="${r * 0.16}" fill="#5d646d"/>`;
  const out = 'stroke="#0003" stroke-width="1.2"';
  if (f === "Moto naked") return `<svg viewBox="0 0 160 96" aria-hidden="true"><ellipse cx="82" cy="86" rx="66" ry="4" fill="#0002"/>
    ${wheel(38, 66, 19)}${wheel(124, 66, 19)}
    <path d="M38 66 L66 44 L96 46 L124 66" fill="none" stroke="${c2}" stroke-width="5" stroke-linejoin="round"/>
    <path d="M66 44 L80 66 L96 46" fill="none" stroke="${c2}" stroke-width="4"/>
    <rect x="70" y="52" width="22" height="13" rx="4" fill="#4b5058"/>
    <path d="M58 40 Q60 30 78 30 L98 31 Q106 32 106 40 L100 46 L64 46 Z" fill="${c1}" ${out}/>
    <path d="M36 42 Q44 36 60 38 L62 44 L40 46 Z" fill="#202328"/>
    <path d="M106 36 L116 26 L124 26" fill="none" stroke="#2a2d33" stroke-width="3" stroke-linecap="round"/>
    <path d="M112 40 L124 66" stroke="#9aa1aa" stroke-width="4"/>
    <circle cx="117" cy="36" r="5" fill="#f3d36b" stroke="#2a2d33" stroke-width="2"/></svg>`;
  if (f === "Bici") { const w = x => `<circle cx="${x}" cy="62" r="21" fill="none" stroke="#1d2025" stroke-width="4"/><circle cx="${x}" cy="62" r="17.5" fill="none" stroke="#aeb5bd" stroke-width="1"/>${[0, 30, 60, 90, 120, 150].map(a => { const r = a * Math.PI / 180, dx = 17 * Math.cos(r), dy = 17 * Math.sin(r); return `<path d="M${(x - dx).toFixed(1)} ${(62 - dy).toFixed(1)} L${(x + dx).toFixed(1)} ${(62 + dy).toFixed(1)}" stroke="#aeb5bd" stroke-width=".8"/>`; }).join("")}<circle cx="${x}" cy="62" r="6" fill="none" stroke="#7c848e" stroke-width="1.6"/><circle cx="${x}" cy="62" r="3" fill="#4b5058"/>`;
    return `<svg viewBox="0 0 160 96" aria-hidden="true"><ellipse cx="80" cy="86" rx="66" ry="4" fill="#0002"/>${w(38)}${w(122)}
    <path d="M17 52 A23 23 0 0 1 50 41 M102 47 A23 23 0 0 1 135 42" fill="none" stroke="${c2}" stroke-width="2.5" stroke-linecap="round"/>
    <path d="M38 62 L70 64 L58 30 Z" fill="none" stroke="${c1}" stroke-width="4" stroke-linejoin="round"/><path d="M60 34 L106 24" stroke="${c1}" stroke-width="5"/>
    <path d="M70 64 L108 26" stroke="${c1}" stroke-width="9" stroke-linecap="round"/><path d="M76 55 L99 32" stroke="${c2}" stroke-width="4" stroke-linecap="round"/>
    <path d="M104 14 L108 27 L122 62" fill="none" stroke="${c2}" stroke-width="4" stroke-linejoin="round"/><path d="M96 13 L114 12" stroke="${c2}" stroke-width="4" stroke-linecap="round"/>
    <path d="M58 30 L54 18" stroke="${c2}" stroke-width="3"/><path d="M44 17 Q54 12 66 16 Q60 20 50 20 Z" fill="${c2}"/><circle cx="70" cy="64" r="7" fill="none" stroke="#4b5058" stroke-width="3"/><path d="M70 64 L78 73 M75 74 L82 73" stroke="#2a2d33" stroke-width="3" stroke-linecap="round"/>
    <circle cx="112" cy="24" r="3" fill="#f3d36b"/><rect x="24" y="33" width="4" height="4" rx="1" fill="#e2574c"/><path d="M26 35 L56 33" stroke="${c2}" stroke-width="2"/></svg>`; }
  const shapes = {
    "Crossover": { body: "M10 62 Q10 48 22 46 L44 42 Q56 26 74 24 L110 24 Q124 25 134 40 L148 44 Q154 46 154 56 L154 64 Q154 68 150 68 L14 68 Q10 68 10 62 Z",
      roof: "M74 24 L110 24 Q124 25 134 40 L128 42 Q120 30 110 29 L76 29 Q66 30 58 42 L44 42 Q56 26 74 24 Z",
      win: ["M60 42 Q67 31 77 30 L96 30 L96 42 Z", "M100 30 L110 30 Q120 31 127 42 L100 42 Z"], w: [[40, 68, 13], [124, 68, 13]], light: "M146 48 L154 50 L154 54 L146 53 Z" },
    "SUV compatto": { body: "M10 64 L10 50 Q12 44 20 43 L40 40 L52 22 Q54 20 58 20 L116 20 Q122 20 126 26 L138 40 L148 42 Q154 44 154 52 L154 64 Q154 68 150 68 L14 68 Q10 68 10 64 Z",
      roof: "M52 22 Q54 20 58 20 L116 20 Q122 20 126 26 L138 40 L132 40 L120 26 L62 25 L54 40 L40 40 Z",
      win: ["M56 40 L64 26 L92 26 L92 40 Z", "M96 26 L118 26 L130 40 L96 40 Z"], w: [[40, 68, 14], [124, 68, 14]], light: "M146 46 L154 48 L154 53 L146 52 Z" },
    "Berlina": { body: "M8 64 L8 53 Q8 48 14 47 L46 44 L58 29 Q60 27 64 27 L100 27 Q104 27 106 29 L120 44 L148 46 Q154 47 154 53 L154 64 Q154 68 150 68 L12 68 Q8 68 8 64 Z",
      roof: "M58 29 Q60 27 64 27 L100 27 Q104 27 106 29 L120 44 L115 44 L102 31 L66 31 L53 44 L46 44 Z",
      win: ["M56 43 L66 32 L82 32 L82 43 Z", "M86 32 L101 32 L112 43 L86 43 Z"], w: [[38, 68, 12], [124, 68, 12]], light: "M148 49 L154 50 L154 55 L148 54 Z" },
    "Utilitaria": { body: "M18 64 L18 48 Q20 42 28 41 L42 38 L56 21 Q58 19 62 19 L102 19 Q110 19 114 27 L124 40 L134 42 Q140 44 140 52 L140 64 Q140 68 136 68 L22 68 Q18 68 18 64 Z",
      roof: "M56 21 Q58 19 62 19 L102 19 Q110 19 114 27 L124 40 L118 40 L108 26 L64 25 L56 38 L42 38 Z",
      win: ["M58 38 L66 25 L84 25 L84 38 Z", "M88 25 L106 25 L116 38 L88 38 Z"], w: [[42, 68, 12], [116, 68, 12]], light: "M132 46 L140 48 L140 53 L132 52 Z" }
  };
  const s = shapes[f] || shapes.Crossover;
  return `<svg viewBox="0 0 160 96" aria-hidden="true"><ellipse cx="82" cy="84" rx="70" ry="4" fill="#0002"/>
    <path d="${s.body}" fill="${c1}" ${out}/><path d="${s.roof}" fill="${c2}"/>
    ${s.win.map(w => `<path d="${w}" fill="#bcd7f2" opacity=".9"/>`).join("")}
    <path d="${s.light}" fill="#f3d36b"/><rect x="${f === "Utilitaria" ? 18 : 10}" y="50" width="5" height="5" rx="1" fill="#e2574c"/>
    ${s.w.map(([x, y, r]) => wheel(x, y, r)).join("")}</svg>`;
}

// photo if present and chosen, otherwise the drawing
const hasFoto = v => v && v.foto && v.vista !== "Disegno";
function vehImg(v) { return hasFoto(v) ? `<img class="vfoto ${v.fotoTipo === "scontornata" ? "cut" : "full"}" alt="" src="${v.foto}">` : vehArt(v); }
// shrink a picture (data URL or File) to max 560 px; keeps transparency when the browser can write WebP
async function shrinkImg(src, keepAlpha) {
  const url = typeof src === "string" ? src : URL.createObjectURL(src);
  const im = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error("Immagine non leggibile")); i.src = url; });
  const k = Math.min(1, 560 / Math.max(im.naturalWidth, im.naturalHeight));
  const c = document.createElement("canvas"); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  const x = c.getContext("2d"); if (!keepAlpha) { x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); } x.drawImage(im, 0, 0, c.width, c.height);
  if (typeof src !== "string") URL.revokeObjectURL(url);
  const w = c.toDataURL("image/webp", 0.8);
  if (w.startsWith("data:image/webp")) return w;
  if (keepAlpha) return typeof src === "string" ? src : c.toDataURL("image/png");
  return c.toDataURL("image/jpeg", 0.8);
}
function fotoSheet(id) {
  const v = VH(id); if (!v) return;
  openSheet(`<h2>Immagine · ${esc(v.name)}</h2><div class="vart">${vehImg(v)}</div>
    <input type="file" id="vfoto" accept="image/*" hidden data-vid="${esc(v.id)}">
    <div class="stack">
      <button class="btn primary" data-fotopick>${v.foto ? "Cambia foto" : "Scegli una foto"}</button>
      ${v.foto ? `<button class="btn" data-vista="${esc(v.id)}|${v.vista === "Disegno" ? "Foto" : "Disegno"}">${v.vista === "Disegno" ? "Usa la foto" : "Usa il disegno"}</button>` : ""}
      <button class="btn" data-editveh="${esc(v.id)}">Cambia forma e colori del disegno</button>
      ${v.foto ? `<button class="btn danger" data-fotodel="${esc(v.id)}">Togli la foto</button>` : ""}
      <button class="btn" data-close>Chiudi</button></div>
    <div class="small">Una foto con lo sfondo trasparente (PNG o WebP) si vede meglio. Il disegno resta sempre disponibile.</div>`);
}

// ---------------------------------------------------------------- garage views
ROUTES.veicoli = () => {
  const g = GD(); const y = todayISO().slice(0, 4);
  const act = g.vehicles.filter(v => !v.storico), old = g.vehicles.filter(v => v.storico);
  const dl = openVehDl();
  const card = v => { const nd = dl.filter(d => d.vid === v.id); const late = nd.filter(d => dlState(d).late).length;
    return `<a class="ycard vcard" href="#veicolo/${encodeURIComponent(v.id)}"><div class="vart">${vehImg(v)}</div>
      <div><h3>${esc(v.name)}</h3><div class="k">${esc((isBici(v) ? [[v.marca, v.modello].filter(Boolean).join(" ") || BICI] : [v.plate, v.carburante]).filter(Boolean).join(" · "))}</div>${v.fascia ? `<span class="pill warn" style="margin-top:4px">${esc(v.fascia.toLowerCase())}</span>` : ""}</div>
      <div class="vstats"><span>Km<b class="num">${v.km ? nf(v.km) : "–"}</b></span><span>Spese ${y}<b class="num">${eur(vSpent(v.id, y))}</b></span>${statTerza(v)}</div>
      ${late ? `<span class="pill crit">${late} scadut${late === 1 ? "a" : "e"}</span>` : nd.length ? `<span class="pill warn">${nd.filter(d => dlState(d).soon).length || nd.length} in arrivo</span>` : '<span class="pill ok">in regola</span>'}</a>`; };
  return { title: "Veicoli", back: "home", tab: "home", html: `
    ${!g.vehicles.length ? `<div class="empty">${vehArt({ forma: "Crossover", col1: "#2a6fdb", col2: "#17212b" })}<div>Nessun veicolo ancora. Importa i dati da Il mio garage, oppure aggiungi un veicolo.</div>
      <input type="file" id="gimport" accept=".json,application/json" hidden><button class="btn primary" data-act="gimport">Importa da Il mio garage</button></div>` : ""}
    ${dl.length ? `<div class="sec-h"><h2>Scadenze</h2><span class="small">${dl.length}</span></div><div class="list">${dl.slice(0, 6).map(dlRow).join("")}</div>` : ""}
    ${act.length ? `<div class="sec-h"><h2>I veicoli</h2><span class="small">spese ${y}: ${eur(act.reduce((s, v) => s + vSpent(v.id, y), 0))}</span></div><div class="cards vcards">${act.map(card).join("")}</div>` : ""}
    <div class="sec-h"><h2>Patenti</h2><span class="small">${PATENTI().length || ""}</span></div>
    ${PATENTI().map(p => `<button class="ycard" data-pat="${esc(p.id)}" style="width:100%;margin-bottom:10px"><div class="row1"><div class="cal" style="width:52px"><b>${p.punti != null ? esc(p.punti) : "–"}</b><span>punti</span></div>
      <div><h3>${esc(p.titolare || "Patente di guida")}</h3><div class="k">Patente ${esc(catLabel(p))}${p.numero ? " · N. " + esc(p.numero) : ""}${p.scadenza ? " · scade il " + dmy(p.scadenza) : ""}</div></div></div>
      ${p.scadenza ? `<span class="pill ${dlState({ date: p.scadenza }).c}">${esc(dlState({ date: p.scadenza }).t)}</span>` : ""}</button>`).join("")}
    <div class="actions"><button class="btn" data-pat="">${IC.plus} Aggiungi patente</button></div>
    ${old.length ? `<div class="sec-h"><h2>Storico</h2><span class="small">non più in uso</span></div><div class="cards vcards">${old.map(card).join("")}</div>` : ""}
    <div class="actions"><button class="btn primary" data-addveh>${IC.plus} Nuovo veicolo</button>${g.vehicles.length ? '<input type="file" id="gimport" accept=".json,application/json" hidden><button class="btn" data-act="gimport">Reimporta da Il mio garage</button>' : ""}</div>` };
};

const VTABS = [["scadenze", "Scadenze"], ["rifornimenti", "Ricariche e rifornimenti"], ["interventi", "Interventi"], ["spese", "Spese"], ["km", "Km"], ["note", "Note"], ["dati", "Dati"]];
ROUTES.veicolo = arg => {
  const [id, tabArg] = arg.split("/"); const v = VH(id); if (!v) return ROUTES.veicoli();
  const tab = tabArg || (isBici(v) ? "usura" : "scadenze"); const y = todayISO().slice(0, 4);
  const bici = isBici(v), el = v.carburante === "Elettrico" && !bici;
  const tabs = bici ? [VTABS[0], ["usura", "Manutenzione"]].concat(VTABS.slice(2)) : el ? VTABS.slice(0, 2).concat([["ricarica", "Calcolatore"]], VTABS.slice(2)) : VTABS;
  const seg = `<div class="seg" role="group">${tabs.map(([k, l]) => `<button aria-pressed="${k === tab}" data-go="#veicolo/${encodeURIComponent(v.id)}/${k}">${k === "rifornimenti" ? (el ? "Ricariche" : "Rifornimenti") : l}</button>`).join("")}</div>`;
  let body = "";
  if (tab === "scadenze") {
    const all = [...GI(v.id, "deadline"), ...autoDeadlines().filter(d => d.vid === v.id), ...(bici ? biciDeadlines(v) : [])].sort((a, b) => a.done - b.done || a.date.localeCompare(b.date));
    body = `<button class="btn primary block" data-gadd="deadline">${IC.plus} Nuova scadenza</button>${all.length ? `<div class="list">${all.map(dlRow).join("")}</div>` : emptyBox("ok", "Nessuna scadenza per questo veicolo.")}`;
  } else if (tab === "usura" && bici) {
    body = usuraView(v);
  } else if (tab === "rifornimenti" && !bici) {
    if (el) {
      const r = elecRows(v.id); const tot = sum(r, x => x.total), kw = r.reduce((s, x) => s + (x.energia || 0), 0); const cs = r.filter(x => x.k100);
      const ce = cs.reduce((s, x) => s + x.energia, 0), cd = cs.reduce((s, x) => s + x.dkm, 0);
      body = `<div class="kpis"><div class="kpi"><span>Prezzo medio</span><b class="num">${kw ? eur3(tot / kw) : "–"}</b></div><div class="kpi"><span>Spesa totale</span><b class="num">${eur(tot)}</b></div><div class="kpi"><span>Energia</span><b class="num">${nf(kw, 0)} kWh</b></div></div>
        ${(() => { const pr = r.filter(x => x.energia > 0 && x.total > 0).map(x => x.total / x.energia); return pr.length > 1 ? `<div class="small">Prezzo più basso ${eur3(Math.min(...pr))}/kWh, più alto ${eur3(Math.max(...pr))}/kWh.</div>` : ""; })()}
        <div class="small">Consumo medio: ${cd ? nf(ce / cd * 100, 1) + " kWh/100 km" : "servono i km alle ricariche"}. Il prezzo medio è per kWh.</div>
        ${costChart(r.filter(x => x.date && x.total), x => x.total)}
        <button class="btn primary block" data-gadd="fuel">${IC.plus} Nuova ricarica</button>
        <div class="list">${r.slice().sort((a, b) => (b.date || "").localeCompare(a.date || "")).map(x => grow(x, [x.corrente, x.energia ? nf(x.energia, 1) + " kWh" : "", x.tempo ? tmin(x.tempo) : "", x.energia ? eur3(x.total / x.energia) + "/kWh" : "", x.fornitore].filter(Boolean).join(" · "), x.total)).join("")}</div>`;
    } else {
      const r = fuelRows(v.id); const tot = sum(r, x => x.total), l = r.reduce((s, x) => s + (x.liters || 0), 0);
      body = `<div class="kpis"><div class="kpi"><span>Consumo medio</span><b class="num">${esc(consumo(v))}</b></div><div class="kpi"><span>Prezzo medio</span><b class="num">${l ? eur3(tot / l) + "/l" : "–"}</b></div><div class="kpi"><span>Spesa totale</span><b class="num">${eur(tot)}</b></div></div>
        ${costChart(r.filter(x => x.date && x.total), x => x.total)}
        <button class="btn primary block" data-gadd="fuel">${IC.plus} Nuovo rifornimento</button>
        <div class="list">${r.slice().sort((a, b) => (b.date || "").localeCompare(a.date || "")).map(x => grow(x, [x.liters ? nf(x.liters, 2) + " l" : "", x.km ? nf(x.km) + " km" : "", x.kml ? nf(x.kml, 1) + " km/l" : "", x.pieno ? "pieno" : ""].filter(Boolean).join(" · "), x.total)).join("")}</div>`;
    }
  } else if (tab === "interventi" || tab === "spese") {
    const CC = bici ? (tab === "spese" ? CSB : CIB) : tab === "spese" ? CS : CI; const a = GI(v.id, "expense").filter(i => CC.includes(i.cat)).sort((x, z) => (z.date || "").localeCompare(x.date || ""));
    const cats = [...new Set(a.map(i => i.cat))];
    body = `<div class="kpis"><div class="kpi"><span>Totale</span><b class="num">${eur(sum(a, i => i.cost))}</b></div><div class="kpi"><span>Nel ${y}</span><b class="num">${eur(sum(a.filter(i => (i.date || "").startsWith(y)), i => i.cost))}</b></div><div class="kpi"><span>Voci</span><b class="num">${a.length}</b></div></div>
      <button class="btn primary block" data-gadd="${tab === "spese" ? "spese" : "interv"}">${IC.plus} ${tab === "spese" ? "Nuova spesa" : "Nuovo intervento"}</button>
      ${cats.length ? cats.map(c => `<div class="sec-h"><h2>${esc(c)}</h2><span class="small num">${eur(sum(a.filter(i => i.cat === c), i => i.cost))}</span></div><div class="list">${a.filter(i => i.cat === c).map(i => grow(i, [i.fornitore || i.compagnia, i.cat === "Assicurazione" && (i.da || i.a) ? `copertura ${dmy(i.da)} → ${dmy(i.a)}` : "", i.cat === "Assicurazione" && sospAperta(i) ? `sospesa dal ${dmy(sospAperta(i))}` : i.cat === "Assicurazione" && (i.sosp || []).length ? `sospesa ${i.sosp.reduce((n, x) => n + (x.giorni || 0), 0)} giorni` : "", i.scadenza ? "scadenza " + dmy(i.scadenza) : "", i.km ? nf(i.km) + " km" : "", i.stagione ? i.stagione + (i.condizione ? ", " + i.condizione : "") : "", (i.componenti || []).length ? i.componenti.length + " component" + (i.componenti.length === 1 ? "e" : "i") : ""].filter(Boolean).join(" · ") || i.note || "", i.cost)).join("")}</div>`).join("") : emptyBox("lavori", "Nessuna voce.")}`;
  } else if (tab === "km") {
    const R = kmMap(v.id), K2 = Object.keys(R).map(Number), Y = [...new Set(K2.map(k => Math.floor(k / 12)))].sort((a, b) => b - a);
    const perYear = Y.map(yy => { const ks = K2.filter(k => Math.floor(k / 12) === yy).sort((a, b) => a - b), pk = K2.filter(k => Math.floor(k / 12) === yy - 1); const s0 = pk.length ? Math.max(...pk) : ks.length > 1 ? ks[0] : null, e = ks[ks.length - 1]; return [yy, s0 == null ? null : R[e] - R[s0]]; });
    body = `<div class="kpis"><div class="kpi"><span>Km attuali</span><b class="num">${v.km ? nf(v.km) : "–"}</b></div>${perYear.slice(0, 2).map(([yy, k]) => `<div class="kpi"><span>Percorsi ${yy}</span><b class="num">${k == null ? "–" : nf(k)}</b></div>`).join("")}</div>
      <button class="btn primary block" data-kmadd>${IC.plus} Lettura dei km di questo mese</button>
      <div class="tblwrap"><table><thead><tr><th>Anno</th>${MESI.map(m => `<th class="n">${m}</th>`).join("")}</tr></thead><tbody>${Y.map(yy => `<tr><td><b>${yy}</b></td>${MESI.map((_, i) => `<td class="n">${R[yy * 12 + i] ? nf(R[yy * 12 + i]) : ""}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="13" class="small">Nessuna lettura.</td></tr>`}</tbody></table></div>
      <div class="small">Km percorsi per anno: dall'ultima lettura dell'anno precedente all'ultima dell'anno.</div>`;
  } else if (tab === "ricarica" && el) {
    body = rcView(v);
  } else if (tab === "note") {
    const a = GI(v.id, "note").sort((x, z) => (z.date || "").localeCompare(x.date || ""));
    body = `<button class="btn primary block" data-gadd="note">${IC.plus} Nuova nota</button>${a.length ? `<div class="list">${a.map(i => `<div class="item" role="button" tabindex="0" data-gedit="${esc(i.id)}" style="grid-template-columns:auto 1fr">${calBox(i.date)}<div class="t2" style="color:var(--ink);white-space:pre-wrap">${esc(i.text)}</div></div>`).join("")}</div>` : emptyBox("ask", "Nessuna nota.")}`;
  } else {
    if (bici) {
      const tb = r => `<div class="tblwrap"><table><tbody>${r.map(([k, x]) => `<tr><th style="width:46%">${k}</th><td>${x ? esc(x) : "–"}</td></tr>`).join("")}</tbody></table></div>`;
      body = `<div class="sec-h"><h2>In caso di furto</h2><span class="small">per la denuncia</span></div>${tb(furtoRows(v))}<button class="btn block" data-furto="${esc(v.id)}">Copia questi dati</button>
        <div class="sec-h"><h2>Altri dati</h2></div>${tb([["Proprietario", v.intestatario], ["Km attuali", v.km && nf(v.km)], ["Garanzia bici fino al", v.garFine && dmy(v.garFine)], ["Garanzia batteria fino al", v.battGar && dmy(v.battGar)], ["Capacità batteria", v.battWh && nf(v.battWh) + " Wh"]])}
        <button class="btn primary block" data-editveh="${esc(v.id)}">Modifica bici</button>`;
    } else {
    const rows = [["Tipo", v.type], ["Targa", v.plate], ["Intestatario", v.intestatario], ["Marca e modello", [v.marca, v.modello].filter(Boolean).join(" ")], ["Immatricolazione", v.immatricolazione && dmy(v.immatricolazione)], ["Acquisto", v.acquisto && dmy(v.acquisto)], ["Carburante", v.carburante], ["Km attuali", v.km && nf(v.km)], ["Telaio", v.telaio], ["ASI", v.asi ? ["Sì", v.crs && "CRS " + v.crs, v.asiData && "dal " + dmy(v.asiData)].filter(Boolean).join(" · ") : "No"], ["Gomme anteriori", [v.antStd, v.antAlt && "alt. " + v.antAlt].filter(Boolean).join(" · ")], ["Gomme posteriori", [v.postStd, v.postAlt && "alt. " + v.postAlt].filter(Boolean).join(" · ")], ["Dismissione", v.dismissione && dmy(v.dismissione)]];
    body = `<div class="tblwrap"><table><tbody>${rows.map(([k, x]) => `<tr><th style="width:42%">${k}</th><td>${x ? esc(x) : "–"}</td></tr>`).join("")}</tbody></table></div><button class="btn primary block" data-editveh="${esc(v.id)}">Modifica veicolo</button>`; }
  }
  return { title: v.name, back: "veicoli", tab: "home", html: `
    <div class="hero vhero"><button class="vart big" data-foto="${esc(v.id)}" aria-label="Cambia immagine">${vehImg(v)}<span class="vedit">${IC.cam}</span></button><div><h2>${esc(v.name)}</h2><div class="small">${esc([v.plate, bici ? BICI : v.carburante, v.km ? nf(v.km) + " km" : ""].filter(Boolean).join(" · "))}</div>
      <div style="margin-top:8px"><span class="pill acc">${eur(vSpent(v.id, y))} nel ${y}</span></div></div></div>
    ${seg}${body}` };
};
// ---------------------------------------------------------------- calcolatore di ricarica (veicoli elettrici)
// Stima energia, tempo e costo di una ricarica. La potenza scende avvicinandosi al 100%:
// la potenza reale è il minimo tra quella della colonnina, quella massima del veicolo e la curva del veicolo.
// Curva indicativa (frazione della potenza massima del veicolo in base alla carica):
// DC: piena fino al 50%, poi scende al 45% a 80% e al 12% a 100%; AC: piena fino al 90%, poi scende al 40% a 100%.
const RC_CURVE = { DC: [[0, 1], [50, 1], [80, 0.45], [100, 0.12]], AC: [[0, 1], [90, 1], [100, 0.4]] };
const rcF = (tipo, soc) => { const c = RC_CURVE[tipo]; for (let i = 1; i < c.length; i++) if (soc <= c[i][0]) { const [x0, y0] = c[i - 1], [x1, y1] = c[i]; return y0 + (y1 - y0) * (soc - x0) / (x1 - x0); } return c[c.length - 1][1]; };
const rcKey = vid => "spese.ricarica." + vid;
function rcLoad(v) {
  let p = {}; try { p = JSON.parse(localStorage.getItem(rcKey(v.id)) || "{}"); } catch (e) {}
  return Object.assign({ tipo: "AC", potenza: 11, perdite: "", curva: true, start: 20, target: 80, ore: 1, min: 0, prezzo: "" }, p);
}
function rcSave(vid, p) { try { localStorage.setItem(rcKey(vid), JSON.stringify(p)); } catch (e) {} }
// prezzo di partenza: media €/kWh delle ricariche di quel tipo (AC o DC) del veicolo nell'ultimo anno; per AC, se mancano, la luce di casa
function rcPrezzo(v, tipo) {
  const r = GI(v.id, "fuel").filter(x => x.energia > 0 && x.total > 0 && daysTo(x.date) > -365);
  const t = r.filter(x => x.corrente === tipo), use = t.length ? t : tipo === "AC" ? [] : r;
  if (use.length) return { p: sum(use, x => x.total) / sum(use, x => x.energia), da: `media delle tue ricariche ${t.length ? tipo : ""} dell'ultimo anno`.replace("  ", " ") };
  const u = unitStats("luce", "casa1"); if (tipo === "AC" && u && u.avg12) return { p: u.avg12, da: "costo medio della luce di casa, bolletta intera" };
  return null;
}
// simulazione a passi di 0,25%: restituisce minuti, kWh in batteria e dalla rete fino al target o al tempo massimo
function rcSim(o, fino, maxMin) {
  const eff = 1 - o.perdite / 100; let soc = o.start, min = 0, eB = 0; const step = 0.25;
  while (soc < fino - 1e-9) {
    const ds = Math.min(step, fino - soc), pv = o.pmax * (o.curva ? Math.min(1, rcF(o.tipo, soc + ds / 2) * (o.m || 1)) : 1), p = Math.min(o.potenza, pv) * eff;
    if (!(p > 0)) break;
    const e = o.cap * ds / 100, dt = e / p * 60;
    if (maxMin != null && min + dt > maxMin) { const f = (maxMin - min) / dt; soc += ds * f; eB += e * f; min = maxMin; break; }
    soc += ds; eB += e; min += dt;
  }
  return { min, soc, eB, eG: eB / eff };
}
// taratura: se il veicolo ha il tempo DC 10→80% dichiarato, la curva DC viene scalata (fattore m) finché la simulazione
// alla potenza massima del veicolo dà proprio quel tempo. Con m < 1 il picco dura meno (es. auto a 800 V con picchi brevi).
function rcCalib(cap, pmax, perdite, t1080) {
  if (!(cap > 0 && pmax > 0 && t1080 > 0)) return 1;
  const time = m => rcSim({ cap, tipo: "DC", potenza: pmax, pmax, perdite, curva: true, start: 10, m }, 80).min;
  let lo = 0.05, hi = 3;
  if (time(hi) > t1080) return hi; if (time(lo) < t1080) return lo;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (time(mid) > t1080) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
function rcOpts(v, p) {
  const cap = parseNum(String(v.batteria || "")) || 0, tipo = p.tipo === "DC" ? "DC" : "AC";
  const vmax = parseNum(String((tipo === "AC" ? v.maxAC : v.maxDC) || "")) || 0, potenza = parseNum(String(p.potenza)) || 0;
  const perd = p.perdite === "" || p.perdite == null ? (tipo === "AC" ? 10 : 6) : parseNum(String(p.perdite));
  const o = { cap, tipo, potenza, pmax: vmax || potenza, vmax, perdite: Math.min(50, Math.max(0, perd || 0)), curva: p.curva !== false, start: Math.min(100, Math.max(0, +p.start || 0)), m: 1 };
  const t1080 = parseNum(String(v.t1080 || "")) || 0;
  if (tipo === "DC" && vmax && t1080) { o.m = rcCalib(cap, vmax, o.perdite, t1080); o.tarata = true; }
  return o;
}
const durTxt = m => { const t = Math.round(m); return t < 60 ? `${t} min` : `${Math.floor(t / 60)} h ${pad(t % 60)} min`; };
function rcView(v) {
  const p = rcLoad(v), pr = rcPrezzo(v, p.tipo === "DC" ? "DC" : "AC");
  if (!parseNum(String(v.batteria || ""))) return `<div class="card">${emptyBox("luce", "Per usare il calcolatore serve la capacità utilizzabile della batteria.")}<button class="btn primary block" data-battform="${esc(v.id)}" style="margin-top:10px">Inserisci i dati della batteria</button><div class="small" style="margin-top:8px">Batteria utilizzabile (kWh) e, se le conosci, le potenze massime di ricarica AC e DC e il tempo DC dal 10 all'80% dichiarato dal costruttore.</div></div>`;
  const num = (id, lab, val, u, extra = "") => `<label>${lab}<span class="inu"><input id="rc-${id}" inputmode="decimal" value="${esc(val)}"${extra}><span>${u}</span></span></label>`;
  const bn = x => parseNum(String(x || "")), cap = bn(v.batteria);
  const batt = [`Batteria ${nf(cap, 1)} kWh`, bn(v.maxAC) && `AC ${nf(bn(v.maxAC), 1)} kW`, bn(v.maxDC) && `DC ${nf(bn(v.maxDC), 0)} kW`, bn(v.t1080) && `10→80% in ${nf(bn(v.t1080), 0)} min`].filter(Boolean).join(" · ");
  const strano = cap > 200 ? `<div class="pdfnote" style="margin-top:8px"><b>${nf(cap, 1)} kWh sembra troppo: le auto hanno di solito tra 20 e 120 kWh. Forse la virgola non è stata presa (es. 705 invece di 70,5).</b></div>` : "";
  return `<div class="rc" data-rcv="${esc(v.id)}">
    <div class="card battrow"><div><div class="t1">Dati della batteria</div><div class="small">${esc(batt)}</div>${strano}</div><button class="btn" data-battform="${esc(v.id)}">Modifica</button></div>
    <div class="card"><div class="form">
      <label>Tipo di ricarica<select id="rc-tipo">${opt([["AC", "AC, wallbox o colonnina"], ["DC", "DC, colonnina rapida"]], p.tipo)}</select></label>
      ${num("potenza", "Potenza della colonnina", p.potenza, "kW")}
      ${num("perdite", "Perdite", p.perdite, "%", ` placeholder="${p.tipo === "DC" ? 6 : 10}"`)}
      ${num("prezzo", "Prezzo", p.prezzo, "€/kWh", ` placeholder="${pr ? nf(pr.p, 3) : "0,000"}"`)}
      <label class="full check"><input type="checkbox" id="rc-curva"${p.curva !== false ? " checked" : ""}> Curva di ricarica realistica (rallenta verso il 100%)</label>
      <div class="small full" id="rc-info"></div>
    </div></div>
    <div class="sec-h"><h2>Quanto tempo serve</h2></div>
    <div class="card"><div class="form">${num("start", "Carica di partenza", p.start, "%")}${num("target", "Carica da raggiungere", p.target, "%")}</div><div id="rc-out1" class="rcout"></div></div>
    <div class="sec-h"><h2>Quanto carico in un certo tempo</h2></div>
    <div class="card"><div class="form">${num("ore", "Ore", p.ore, "h")}${num("min", "Minuti", p.min, "min")}</div><div id="rc-out2" class="rcout"></div></div>
    <div id="rc-chart"></div>
    <div class="small" style="margin:10px 4px">Stima indicativa: la curva vera dipende dall'auto, dalla temperatura della batteria e dalla colonnina. La carica di partenza vale per entrambi i calcoli. Le impostazioni restano su questo dispositivo.</div>
  </div>`;
}
function rcUpdate() {
  const root = $(".rc[data-rcv]"); if (!root) return;
  const v = VH(root.dataset.rcv); if (!v) return;
  const g = id => $("#rc-" + id), p = { tipo: g("tipo").value, potenza: g("potenza").value, perdite: g("perdite").value, prezzo: g("prezzo").value, curva: g("curva").checked, start: g("start").value, target: g("target").value, ore: g("ore").value, min: g("min").value };
  rcSave(v.id, p);
  g("perdite").placeholder = p.tipo === "DC" ? 6 : 10;
  const pr = rcPrezzo(v, p.tipo); g("prezzo").placeholder = pr ? nf(pr.p, 3).replace(/^(\d+)$/, "$1,000") : "0,000";
  const o = rcOpts(v, p), prezzo = parseNum(String(p.prezzo)) || (pr && pr.p) || 0;
  const lim = o.vmax && o.vmax < o.potenza ? `Il veicolo accetta al massimo ${nf(o.vmax, 1)} kW in ${o.tipo}: la colonnina non viene sfruttata tutta. ` : !o.vmax ? `Potenza massima ${o.tipo} del veicolo non indicata: uso quella della colonnina. ` : "";
  g("info").textContent = `${o.tarata ? "Curva DC tarata sul tempo 10→80% dichiarato. " : o.tipo === "DC" && o.curva ? "Curva DC generica: per tararla inserisci il tempo 10→80% nei dati della batteria. " : ""}${lim}${p.prezzo ? "" : pr ? `Prezzo: ${pr.da}.` : "Scrivi il prezzo per vedere il costo."}`;
  const box = (k, val) => `<div><span>${k}</span><b class="num">${val}</b></div>`;
  const costo = eG => prezzo ? eur(eG * prezzo) : "–";
  const t = Math.min(100, Math.max(0, +p.target || 0));
  if (!(o.potenza > 0)) { g("out1").innerHTML = g("out2").innerHTML = `<div class="small">Scrivi la potenza della colonnina.</div>`; g("chart").innerHTML = ""; return; }
  if (t <= o.start) g("out1").innerHTML = `<div class="small">La carica da raggiungere deve essere più alta di quella di partenza.</div>`;
  else { const r = rcSim(o, t), fine = new Date(Date.now() + r.min * 60000);
    g("out1").innerHTML = `<div class="rcbig num">${durTxt(r.min)}</div><div class="small">Se attacchi adesso, finisce verso le ${pad(fine.getHours())}:${pad(fine.getMinutes())}${fine.getDate() !== new Date().getDate() ? " di domani" : ""}.</div>
      <div class="rcgrid">${box("In batteria", nf(r.eB, 1) + " kWh")}${box("Dalla rete", nf(r.eG, 1) + " kWh")}${box("Costo stimato", costo(r.eG))}${box("Potenza media", nf(r.eG / (r.min / 60), 1) + " kW")}</div>`; }
  const mins = (Math.max(0, +p.ore || 0)) * 60 + Math.min(59, Math.max(0, +p.min || 0));
  const r2 = rcSim(o, 100, mins);
  g("out2").innerHTML = `<div class="rcbat" role="img" aria-label="Carica finale ${nf(r2.soc, 0)}%"><div style="width:${r2.soc}%"></div><span class="num">${nf(o.start, 0)}% → ${nf(r2.soc, 0)}%</span></div>
    <div class="rcgrid">${box("In batteria", nf(r2.eB, 1) + " kWh")}${box("Dalla rete", nf(r2.eG, 1) + " kWh")}${box("Costo stimato", costo(r2.eG))}${box("Aggiunti", "+" + nf(r2.soc - o.start, 0) + "%")}</div>${r2.soc >= 99.9 && r2.min < mins - 1 ? `<div class="small">Arriva al 100% in ${durTxt(r2.min)}.</div>` : ""}`;
  // grafico: potenza in base alla carica
  const W = CW(), H = CH(130), L = 34, B = 20, pts = [], pM = Math.max(o.potenza, 1);
  for (let s2 = 0; s2 <= 100; s2 += 1) pts.push([s2, Math.min(o.potenza, o.pmax * (o.curva ? Math.min(1, rcF(o.tipo, s2) * (o.m || 1)) : 1))]);
  const X = s2 => L + (W - L - 6) * s2 / 100, Y = q => 6 + (H - 6) * (1 - q / (pM * 1.1));
  const path = pts.map(([a, b], i) => `${i ? "L" : "M"}${X(a).toFixed(1)} ${Y(b).toFixed(1)}`).join("");
  const s1 = o.start, s3 = t > o.start ? t : r2.soc, area = pts.filter(([a]) => a >= s1 && a <= s3);
  const areaP = area.length ? `M${X(area[0][0])} ${Y(0)}` + area.map(([a, b]) => `L${X(a).toFixed(1)} ${Y(b).toFixed(1)}`).join("") + `L${X(area[area.length - 1][0])} ${Y(0)}Z` : "";
  g("chart").innerHTML = `<div class="chart"><svg viewBox="0 0 ${W} ${H + B}">
    <line x1="${L}" x2="${W - 6}" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--line)"/>
    ${[0, pM / 2, pM].map(q => `<text x="${L - 4}" y="${Y(q) + 4}" text-anchor="end">${nf(q, 0)}</text>`).join("")}
    ${areaP ? `<path d="${areaP}" fill="color-mix(in srgb, var(--accent) 22%, transparent)"/>` : ""}
    <path d="${path}" fill="none" stroke="var(--accent)" stroke-width="2.5"/>
    ${[0, 20, 40, 60, 80, 100].map(q => `<text x="${X(q)}" y="${H + 14}" text-anchor="${q === 0 ? "start" : q === 100 ? "end" : "middle"}">${q}%</text>`).join("")}
  </svg><div class="small" style="padding:0 6px 6px">Potenza di ricarica (kW) in base alla carica; in colore la parte del calcolo "Quanto tempo serve"</div></div>`;
}
function battForm(vid) {
  const v = VH(vid); if (!v) return;
  const f = (k, lab, u, ph) => `<label class="full">${lab}<span class="inu"><input id="b-${k}" inputmode="decimal" autocomplete="off" value="${esc(inNum(v[k] ?? null))}" placeholder="${ph}"><span>${u}</span></span></label>`;
  openSheet(`<h2>Dati della batteria</h2><form class="form" id="bf">
    <div class="small full">Li trovi sul libretto, sul sito del costruttore o su siti come ev-database.org. Per i decimali puoi usare la virgola o il punto.</div>
    ${f("batteria", "Capacità utilizzabile (netta)", "kWh", "es. 70,5")}${f("maxAC", "Ricarica AC massima del veicolo", "kW", "es. 11")}
    ${f("maxDC", "Ricarica DC massima del veicolo", "kW", "es. 100")}${f("t1080", "Tempo DC dal 10 all'80% dichiarato", "min", "es. 35")}
    <div class="actions full"><button type="button" class="btn" data-close>Annulla</button><button class="btn primary">Salva</button></div></form>`);
  $("#bf").onsubmit = e => { e.preventDefault(); const it = Object.assign({}, v); let bad = "";
    [["batteria", 5, 250], ["maxAC", 1, 50], ["maxDC", 10, 500], ["t1080", 5, 120]].forEach(([k, lo, hi]) => { const raw = $("#b-" + k).value.trim(); const n = parseNum(raw);
      if (raw === "") delete it[k]; else if (n == null || isNaN(n)) bad = "Controlla i numeri"; else if (n < lo || n > hi) bad = `Il valore ${raw} sembra fuori misura: controlla la virgola`; else it[k] = n; });
    if (bad) return toast(bad);
    closeSheet(); commit({ op: "gveh", item: it }, "Dati della batteria salvati"); };
}
addEventListener("input", e => { if (e.target.closest && e.target.closest(".rc[data-rcv]")) rcUpdate(); });
addEventListener("change", e => { if (e.target.closest && e.target.closest(".rc[data-rcv]")) rcUpdate(); });

function statTerza(v) {
  if (isBici(v)) { const k = biciCosto(v); return `<span>Costo al km<b class="num">${k ? eur3(k.base) : "–"}</b></span>`; }
  const c = consumo(v);
  if (c === "n.d." && v.carburante === "Elettrico") { const r = GI(v.id, "fuel"), kw = r.reduce((s, x) => s + (x.energia || 0), 0); if (kw) return `<span>Medio<b class="num">${eur3(sum(r, x => x.total) / kw)}/kWh</b></span>`; }
  return `<span>Consumo<b class="num">${esc(c)}</b></span>`;
}
function autoSheet(d) {
  const v = VH(d.vid);
  openSheet(`<h2>${esc(d.cat)} · ${esc(v ? v.name : "")}</h2><div class="small">${d.sospesa ? `Sospesa dal ${dmy(d.sospesa)}. Prima della sospensione la copertura finiva il ${dmy(d.date)}.` : `Scadenza del ${dmy(d.date)}, presa dall'ultima spesa registrata.`}</div>
    <div class="stack">
      ${d.cat === "Assicurazione" ? `<button class="btn${d.sospesa ? " primary" : ""}" data-sosp="${esc(d.src)}">${d.sospesa ? "Riattiva l'assicurazione" : "Sospendi l'assicurazione (es. per l'inverno)"}</button>` : ""}
      <button class="btn${d.sospesa ? "" : " primary"}" data-renew="${esc(d.vid)}/${esc(d.cat)}">Rinnova: registra la nuova spesa</button>
      <button class="btn" data-autook="${esc(d.vid)}|${esc(d.cat)}|${esc(d.date)}">Fatta, oppure non serve più</button>
      <button class="btn" data-gedit="${esc(d.src)}">Apri la spesa</button>
      <button class="btn" data-close>Chiudi</button></div>`);
}
function grow(i, sub, amount) {
  return `<div class="item" role="button" tabindex="0" data-gedit="${esc(i.id)}">${calBox(i.date)}<div><div class="t1">${esc(i.cat || (i.kind === "fuel" ? (i.fuel === "Elettrico" ? "Ricarica" : "Rifornimento") : ""))}</div><div class="t2">${esc(sub)}</div></div><div class="right"><span class="amt num">${eur(amount)}</span></div></div>`;
}
function costChart(rows, f) {
  // spending per month, last 12 months
  const now = new Date(); const months = [];
  for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); months.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`); }
  const vals = months.map(m => rows.filter(x => (x.date || "").startsWith(m)).reduce((s, x) => s + (f(x) || 0), 0));
  if (!vals.some(Boolean)) return "";
  const max = Math.max(...vals) * 1.15, W = CW(), Hh = CH(120), bw = W / 12;
  return `<div class="chart"><svg viewBox="0 0 ${W} ${Hh + 22}">
    <line x1="0" x2="${W}" y1="${Hh - Hh / 1.15}" y2="${Hh - Hh / 1.15}" stroke="var(--line)" stroke-dasharray="3 3"/><text x="2" y="${Hh - Hh / 1.15 - 3}">${Math.round(max / 1.15)} €</text>
    ${vals.map((v, i) => { const h = v / max * Hh; return `<rect x="${i * bw + bw * 0.18}" y="${Hh - h}" width="${bw * 0.64}" height="${h}" rx="3" fill="${i === 11 ? "var(--accent)" : "color-mix(in srgb, var(--accent) 45%, transparent)"}"><title>${months[i]}: ${eur(v)}</title></rect>`; }).join("")}
    ${months.map((m, i) => (i % 3 === 0 || i === 11) ? `<text x="${i === 0 ? 2 : i === 11 ? W - 2 : i * bw + bw / 2}" y="${Hh + 15}" text-anchor="${i === 0 ? "start" : i === 11 ? "end" : "middle"}">${MESI[+m.slice(5) - 1]} ${m.slice(2, 4)}</text>` : "").join("")}
  </svg><div class="small" style="padding:0 6px 6px">Spesa per mese, ultimi 12 mesi</div></div>`;
}

// ---------------------------------------------------------------- garage forms
// field: [key, label, type, options, showIfCats]; types: x text, n number, date, s select, t textarea, b checkbox, c componenti, d durata, q litri calcolati
const EF = cats => [["cat", "Categoria", "s", cats], ["date", "Data", "date"], ["cost", "Importo €", "n"], ["scadenza", "Scadenza", "date", 0, ["Bollo", "Revisione"]],
  ["km", "Chilometri", "n", 0, cats === CS || cats === CSB ? ["Revisione", "Lavaggio", "Altro", "Accessori"] : 0], ["stagione", "Gomme montate", "s", ["", "Estive", "Invernali"], ["Gomme"]], ["condizione", "Condizione", "s", ["", "Nuove", "Usate"], ["Gomme"]],
  ["fornitore", "Fornitore", "xf", 0, SUP], ["componenti", "Componenti", "c", 0, ["Tagliando", "Manutenzione"]], ["compagnia", "Compagnia", "xf", 0, ["Assicurazione"]],
  ["da", "Inizio copertura", "date", 0, ["Assicurazione"]], ["a", "Fine copertura", "date", 0, ["Assicurazione"]], ["np", "Numero polizza", "x", 0, ["Assicurazione"]], ["note", "Descrizione", "t"]];
const GK = {
  fuelE: { s: "Ricarica", f: [["date", "Data", "date"], ["km", "Chilometri", "n"], ["corrente", "Corrente", "s", ["", "AC", "DC"]], ["potenza", "Potenza (kW)", "n"], ["tempo", "Durata", "d"], ["energia", "Energia (kWh)", "n"], ["fornitore", "Fornitore", "x"], ["total", "Importo €", "n"], ["note", "Note", "t"]] },
  fuel: { s: "Rifornimento", f: [["date", "Data", "date"], ["km", "Chilometri", "n"], ["total", "Importo €", "n"], ["prezzo", "Prezzo al litro €", "n"], ["liters", "Litri (calcolati)", "q"], ["pieno", "Pieno", "b"], ["note", "Note", "t"]] },
  deadline: { s: "Scadenza", f: [["cat", "Tipo", "s", CD], ["date", "Scadenza", "date"], ["cost", "Importo €", "n"], ["note", "Note", "t"]] },
  interv: { s: "Intervento", f: EF(CI) }, spese: { s: "Spesa", f: EF(CS) }, intervB: { s: "Intervento", f: EF(CIB) }, speseB: { s: "Spesa", f: EF(CSB) },
  deadlineB: { s: "Scadenza", f: [["cat", "Tipo", "s", CDB], ["date", "Scadenza", "date"], ["cost", "Importo €", "n"], ["note", "Note", "t"]] },
  note: { s: "Nota", f: [["date", "Data", "date"], ["text", "Testo", "t"]] }
};
const VF = [["name", "Nome", "x"], ["type", "Tipo", "s", ["Auto", "Moto"]], ["plate", "Targa", "x"], ["intestatario", "Intestatario", "x"], ["marca", "Marca", "x"], ["modello", "Modello", "x"],
  ["vista", "Nella scheda mostra", "s", ["Foto", "Disegno"]], ["forma", "Forma del disegno", "s", FORME], ["col1", "Colore principale", "col"], ["col2", "Colore secondario (tetto o telaio)", "col"],
  ["immatricolazione", "Immatricolazione", "date"], ["acquisto", "Acquisto", "date"], ["carburante", "Carburante", "s", ["Benzina", "Diesel", "Elettrico"]], ["batteria", "Batteria utilizzabile (kWh, solo elettriche)", "n"], ["maxAC", "Ricarica AC massima del veicolo (kW)", "n"], ["maxDC", "Ricarica DC massima del veicolo (kW)", "n"], ["t1080", "Tempo DC dal 10 all'80% dichiarato (minuti)", "n"], ["km", "Km attuali", "n"], ["telaio", "Numero di telaio", "x"],
  ["antStd", "Gomme anteriori (standard)", "x"], ["antAlt", "Gomme anteriori (alternativa)", "x"], ["postStd", "Gomme posteriori (standard)", "x"], ["postAlt", "Gomme posteriori (alternativa)", "x"],
  ["asi", "Iscritto ASI", "b"], ["crs", "CRS n°", "x"], ["asiData", "Data iscrizione ASI", "date"], ["storico", "Non più in uso (storico)", "b"], ["dismissione", "Data di dismissione", "date"]];
// bici: campi propri (niente targa, bollo, revisione, carburante)
const VFB = [["name", "Nome", "xf"], ["marca", "Marca", "x"], ["modello", "Modello", "x"], ["km", "Km attuali", "n"], ["intestatario", "Proprietario", "x"], ["acquisto", "Data di acquisto", "date"], ["prezzo", "Prezzo di acquisto €", "n"], ["negozio", "Negozio", "x"], ["garFine", "Garanzia fino al", "date"],
  ["telaio", "Numero di telaio", "x"], ["chiave", "Codice chiave batteria", "x"], ["marcatura", "Marcatura o registro bici", "x"], ["colNome", "Colore", "x"], ["segni", "Segni particolari (adesivi, graffi, accessori)", "t"],
  ["vista", "Nella scheda mostra", "s", ["Foto", "Disegno"]], ["col1", "Colore del telaio nel disegno", "col"], ["storico", "Non più in uso (storico)", "b"], ["dismissione", "Data di dismissione", "date"]];
const PF = [["titolare", "Titolare", "xf"], ["numero", "Numero patente", "x"], ["catA", "Categoria A (moto)", "b"], ["catB", "Categoria B (auto)", "b"],
  ["altre", "Altre categorie (es. AM, A2, BE, C)", "xf"], ["rilascio", "Rilasciata il", "date"], ["scadenza", "Scadenza", "date"], ["punti", "Punti", "n"], ["note", "Note", "t"]];

function gForm(title, F, v, ok, del) {
  const cr = c => `<div class="cr"><input placeholder="Componente" value="${esc(c.n || "")}"><input inputmode="decimal" placeholder="Qtà" value="${inNum(c.q)}"><input inputmode="decimal" placeholder="€" value="${inNum(c.c)}"><button type="button" class="btn" data-rmc>×</button></div>`;
  const fld = ([k, l, t, o, w]) => {
    const x = v[k] ?? ""; const wa = w ? ` data-w="${w.join("|")}"` : "";
    if (t === "b") return `<label class="full check"${wa}><input type="checkbox" name="${k}"${x ? " checked" : ""}> ${l}</label>`;
    if (t === "t") return `<label class="full"${wa}>${l}<textarea name="${k}">${esc(x)}</textarea></label>`;
    if (t === "s") return `<label${wa}>${l}<select name="${k}">${o.map(c => `<option${c === x ? " selected" : ""} value="${esc(c)}">${esc(c || "–")}</option>`).join("")}</select></label>`;
    if (t === "col") return `<label${wa}>${l}<input type="color" name="${k}" value="${esc(x || "#8a96a3")}" style="height:44px;padding:4px"></label>`;
    if (t === "d") return `<label class="full"${wa}>${l}<span style="display:flex;gap:8px"><input inputmode="numeric" data-h placeholder="ore" value="${x === "" ? "" : Math.floor(x / 60)}"><input inputmode="numeric" data-m placeholder="minuti" value="${x === "" ? "" : x % 60}"></span></label>`;
    if (t === "c") return `<div class="full" data-c${wa}><div class="small" style="font-weight:600;margin-bottom:6px">${l}</div><div class="cl">${(x && x.length ? x : [{}]).map(cr).join("")}</div><button type="button" class="btn" data-addc>${IC.plus} Componente</button></div>`;
    if (t === "xf") return `<label class="full"${wa}>${l}<input name="${k}" type="text" value="${esc(x)}"></label>`;
    return `<label${wa}>${l}<input name="${k}" ${t === "date" ? 'type="date"' : t === "n" || t === "q" ? 'inputmode="decimal"' : 'type="text"'}${t === "q" ? " readonly" : ""} value="${esc(t === "n" || t === "q" ? inNum(x === "" ? null : x) : x)}"></label>`;
  };
  openSheet(`<h2>${esc(title)}</h2><form class="form" id="gf">${F.map(fld).join("")}
    <div class="actions full">${del ? '<button type="button" class="btn danger" id="gdel">Elimina</button>' : ""}<button type="button" class="btn" data-close>Annulla</button><button class="btn primary">Salva</button></div></form>`);
  const f = $("#gf");
  const up = () => { const c = f.elements.cat; f.querySelectorAll("[data-w]").forEach(l => { l.hidden = !!c && !l.dataset.w.split("|").includes(c.value); }); };
  f.addEventListener("change", up); up();
  f.addEventListener("click", e => { if (e.target.closest("[data-addc]")) f.querySelector(".cl").insertAdjacentHTML("beforeend", cr({})); const rm = e.target.closest("[data-rmc]"); if (rm) rm.closest(".cr").remove(); });
  const T = f.elements.total, P = f.elements.prezzo, Lt = f.elements.liters;
  if (T && P && Lt) { const cl = () => { const t = parseNum(T.value), p = parseNum(P.value); if (t > 0 && p > 0) Lt.value = inNum(r2(t / p)); }; T.addEventListener("input", cl); P.addEventListener("input", cl); }
  f.onsubmit = e => {
    e.preventDefault(); const o = {}; let bad = false;
    F.forEach(([k, , t]) => {
      const box = f.querySelector(`[name="${k}"]`) || (t === "c" ? f.querySelector("[data-c]") : null) || (t === "d" ? f.querySelector("[data-h]") : null);
      const hid = box && box.closest("[hidden]");
      if (t === "c") { o[k] = hid ? [] : [...f.querySelectorAll(".cr")].map(r => { const [a, b, c] = r.querySelectorAll("input"); return { n: a.value.trim(), q: parseNum(b.value), c: parseNum(c.value) }; }).filter(x => x.n || x.c != null); return; }
      if (t === "d") { const h = f.querySelector("[data-h]").value, m = f.querySelector("[data-m]").value; o[k] = h === "" && m === "" ? null : (+h || 0) * 60 + (+m || 0); return; }
      if (t === "b") { o[k] = f.elements[k].checked; return; }
      const val2 = hid ? "" : f.elements[k].value.trim();
      if (t === "n" || t === "q") { const n = parseNum(val2); if (n !== null && isNaN(n)) bad = true; o[k] = n; } else o[k] = val2;
    });
    if (bad) return toast("Controlla i numeri: usa la virgola per i decimali");
    closeSheet(); ok(o);
  };
  const d = $("#gdel"); if (d) d.onclick = () => { if (d.dataset.armed) { closeSheet(); del(); } else { d.dataset.armed = 1; d.textContent = "Tocca ancora per eliminare"; } };
}
function gItemForm(vid, kind, item, pre) {
  const v = VH(vid); const isNew = !item;
  const key = kind === "fuel" && v && v.carburante === "Elettrico" ? "fuelE" : kind === "expense" ? (CI.includes(item.cat) || CIB.includes(item.cat) ? "interv" : "spese") : kind;
  const def = (isBici(v) && GK[key + "B"]) || GK[key];
  const base = item || { id: gid7(), vid, kind: kind === "interv" || kind === "spese" ? "expense" : kind, date: todayISO(), ...(kind === "fuel" ? (v && v.carburante === "Elettrico" ? { fuel: "Elettrico" } : { pieno: true, fuel: v && v.carburante }) : {}), ...(kind === "deadline" ? { done: false } : {}), ...(pre || {}) };
  if (base.kind === "fuel" && base.prezzo == null && base.liters > 0 && base.total > 0) base.prezzo = Math.round(base.total / base.liters * 1000) / 1000;
  gForm((isNew ? (def.s === "Ricarica" || def.s === "Spesa" || def.s === "Scadenza" || def.s === "Nota" ? "Nuova " : "Nuovo ") + def.s.toLowerCase() : def.s) + (v ? " · " + v.name : ""), def.f, base,
    o => { const it = Object.assign({}, base, o); if (key === "fuel" && it.total > 0 && it.prezzo > 0) it.liters = r2(it.total / it.prezzo);
      Object.keys(it).forEach(k => { if (it[k] === "" || it[k] === null) delete it[k]; });
      commit({ op: "gitem", item: it }, isNew ? "Aggiunto" : "Salvato");
      if (v && it.km > (v.km || 0)) commit({ op: "gveh", item: Object.assign({}, v, { km: it.km }) });
      if (isNew && it.kind === "expense") confetti(); },
    isNew ? null : () => commit({ op: "gdelitem", id: base.id }, "Eliminato"));
}
function newVehSheet() {
  openSheet(`<h2>Che veicolo aggiungi?</h2><div class="stack">${["Auto", "Moto", BICI].map(t => `<button class="btn" data-newveh="${t}">${t}</button>`).join("")}<button class="btn" data-close>Annulla</button></div>`);
}
function gVehForm(id, tipo) {
  const v = id ? VH(id) : tipo === BICI ? { id: gid7(), type: BICI, forma: "Bici", col1: "#2f7f9e", col2: "#1d2025", carburante: "Elettrico" } : tipo === "Moto" ? { id: gid7(), type: "Moto", forma: "Moto naked", col1: "#c8322b", col2: "#16181b", carburante: "Benzina" } : { id: gid7(), type: "Auto", forma: "Crossover", col1: "#8a96a3", col2: "#16181b", carburante: "Benzina" };
  const bici = isBici(v);
  gForm(bici ? (id ? "Modifica bici" : "Nuova bici elettrica") : id ? "Modifica veicolo" : "Nuovo veicolo", bici ? VFB : VF, v, o => {
    const it = Object.assign({}, v, o); it.plate = (it.plate || "").toUpperCase(); if (!it.colore) it.colore = it.col1; if (bici) { VFB.forEach(([k]) => { if (it[k] === "" || it[k] === null) delete it[k]; }); if (!it.usura) it.usura = usuraDef(it); }
    if (!it.name) return toast("Scrivi il nome del veicolo");
    commit({ op: "gveh", item: it }, id ? "Salvato" : "Veicolo aggiunto"); if (!id) location.hash = "#veicolo/" + encodeURIComponent(it.id);
  }, id ? () => { commit({ op: "gdelveh", id }, "Veicolo eliminato"); location.hash = "#veicoli"; } : null);
}
function kmForm(vid) {
  const now = todayISO(); const anno = +now.slice(0, 4), mese = +now.slice(5, 7) - 1;
  const row = GD().kmMensili.find(r => r.vid === vid && r.anno === anno) || { vid, anno, mesi: Array(12).fill(null) };
  openSheet(`<h2>Lettura dei km</h2><form class="form" id="kf"><label>Mese<select id="k-m">${MESI_L.map((m, i) => `<option value="${i}"${i === mese ? " selected" : ""}>${m}</option>`).join("")}</select></label>
    <label>Anno<input id="k-y" inputmode="numeric" value="${anno}"></label><label class="full">Km sul contachilometri<input id="k-v" inputmode="numeric" value="${row.mesi[mese] ?? ""}"></label>
    <div class="actions full"><button type="button" class="btn" data-close>Annulla</button><button class="btn primary">Salva</button></div></form>`);
  $("#kf").onsubmit = e => { e.preventDefault(); const y = +val("k-y"), m = +val("k-m"), km = parseNum(val("k-v").replace(/\./g, "")); if (!y || km == null || isNaN(km)) return toast("Scrivi i km");
    const r = GD().kmMensili.find(x => x.vid === vid && x.anno === y) || { vid, anno: y, mesi: Array(12).fill(null) }; const nr = Object.assign({}, r, { mesi: r.mesi.slice() }); nr.mesi[m] = km;
    closeSheet(); commit({ op: "gkm", row: nr }, "Lettura salvata"); const v = VH(vid); if (v && km > (v.km || 0)) commit({ op: "gveh", item: Object.assign({}, v, { km }) }); };
}
function patForm(id) {
  const cur = id ? PATENTI().find(x => x.id === id) : null;
  const base = Object.assign({ id: gid7(), categorie: [] }, cur || {});
  const v = Object.assign({}, base, { catA: (base.categorie || []).includes("A"), catB: (base.categorie || []).includes("B") });
  gForm(cur ? "Patente" + (cur.titolare ? " · " + cur.titolare : "") : "Nuova patente", PF, v, o => {
    const it = Object.assign({}, base, o, { categorie: [o.catA && "A", o.catB && "B"].filter(Boolean) }); delete it.catA; delete it.catB;
    Object.keys(it).forEach(k => { if (it[k] === "" || it[k] === null) delete it[k]; });
    commit({ op: "gpatente", item: it }, "Patente salvata");
  }, cur ? () => commit({ op: "gdelpatente", id: cur.id }, "Patente eliminata") : null);
}
const addYear = iso => { const d = new Date(iso + "T12:00:00"); d.setFullYear(d.getFullYear() + 1); return d.toISOString().slice(0, 10); };
function garageClick(t, e) {
  const st = x => { e.stopPropagation(); return x; };
  const cur = () => decodeURIComponent((location.hash.split("/")[1] || ""));
  const ga = t.closest("[data-gadd]"); if (ga) return st(gItemForm(cur(), ga.dataset.gadd)) || null;
  const dd = t.closest("[data-dldone]"); if (dd) { st();
    const it = GD().items.find(i => i.id === dd.dataset.dldone); if (!it) return null;
    commit({ op: "gitem", item: Object.assign({}, it, { done: true }) }, "Fatta"); confetti();
    gItemForm(it.vid, "deadline", null, { cat: it.cat, date: addYear(it.date), cost: it.cost }); return null; }
  const rn = t.closest("[data-renew]"); if (rn) { st(); closeSheet(); const [vid, cat] = rn.dataset.renew.split("/");
    const last = GI(vid, "expense").filter(i => i.cat === cat).sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0] || {};
    const pre = { cat, cost: last.cost, fornitore: last.fornitore, compagnia: last.compagnia, np: last.np };
    if (cat === "Assicurazione" && last.a) Object.assign(pre, { da: last.a, a: addYear(last.a) }); else if (last.scadenza) pre.scadenza = addYear(last.scadenza);
    Object.keys(pre).forEach(k => pre[k] == null && delete pre[k]); gItemForm(vid, "spese", null, pre); return null; }
  const sp = t.closest("[data-sosp]"); if (sp) { st(); closeSheet(); sospForm(sp.dataset.sosp); return null; }
  const ao = t.closest("[data-autook]"); if (ao) { const [vid, cat, date] = ao.dataset.autook.split("|"); closeSheet(); commit({ op: "gitem", item: { id: gid7(), vid, kind: "deadline", cat, date, done: true, note: "segnata come fatta" } }, "Fatta"); return null; }
  const pt = t.closest("[data-pat]"); if (pt) return st(patForm(pt.dataset.pat)) || null;
  const dl = t.closest("[data-dl]"); if (dl) { const id = dl.dataset.dl;
    const bd = GD().vehicles.filter(isBici).flatMap(biciDeadlines).find(x => x.id === id);
    if (bd) { if (bd.usura) location.hash = `#veicolo/${encodeURIComponent(bd.vid)}/usura`; else if (bd.usData) usuraSheet(bd.vid, bd.usData); else if (bd.batt || id.endsWith("battGar")) biciBatt(bd.vid); else gVehForm(bd.vid); return null; }
    if (id.startsWith("pat-")) return patForm(id.slice(4)) || null;
    if (id.startsWith("auto-")) { const ad = autoDeadlines().find(x => x.id === id); if (ad) autoSheet(ad); return null; }
    const src = id; const it = GD().items.find(i => i.id === src); if (it) gItemForm(it.vid, it.kind, it); return null; }
  const ge = t.closest("[data-gedit]"); if (ge) { const it = GD().items.find(i => i.id === ge.dataset.gedit); if (it) gItemForm(it.vid, it.kind, it); return null; }
  if (t.closest("[data-addveh]")) return newVehSheet() || null;
  const nv = t.closest("[data-newveh]"); if (nv) return gVehForm(null, nv.dataset.newveh) || null;
  const two = (k, f) => { const x = t.closest(`[data-${k}]`); if (!x) return false; st(); f(...x.dataset[k].split("|")); return true; };
  if (two("usdo", usuraDone) || two("usok", usuraOk) || two("usedit", usuraEdit) || two("usnew", id => usuraEdit(id, null)) || two("bbatt", biciBatt) || two("us", usuraSheet)) return null;
  if (two("battok", id => commit({ op: "gveh", item: Object.assign({}, VH(id), { battUlt: todayISO() }) }, "Ricarica segnata"))) return null;
  if (two("furto", id => { const v = VH(id), tx = furtoRows(v).filter(r => r[1]).map(r => r.join(": ")).join("\n"); navigator.clipboard.writeText(tx).then(() => toast("Copiati"), () => toast("Non riesco a copiare")); })) return null;
  const fo = t.closest("[data-foto]"); if (fo) return fotoSheet(fo.dataset.foto) || null;
  if (t.closest("[data-fotopick]")) { $("#vfoto").click(); return null; }
  const vi = t.closest("[data-vista]"); if (vi) { const [id, vs] = vi.dataset.vista.split("|"); closeSheet(); commit({ op: "gveh", item: Object.assign({}, VH(id), { vista: vs }) }, vs === "Foto" ? "Mostro la foto" : "Mostro il disegno"); return null; }
  const fd = t.closest("[data-fotodel]"); if (fd) { if (fd.dataset.armed) { const o = Object.assign({}, VH(fd.dataset.fotodel)); ["foto", "fotoTipo", "fotoDir"].forEach(k => delete o[k]); o.vista = "Disegno"; closeSheet(); commit({ op: "gveh", item: o }, "Foto tolta"); } else { fd.dataset.armed = 1; fd.textContent = "Tocca ancora per togliere la foto"; } return null; }
  if (t.closest("[data-gimpfoto]")) { closeSheet(); doImportGarage(S.gimp, true); return null; }
  if (t.closest("[data-gimpall]")) { closeSheet(); doImportGarage(S.gimp, false); return null; }
  const bfm = t.closest("[data-battform]"); if (bfm) return battForm(bfm.dataset.battform) || null;
  const ev = t.closest("[data-editveh]"); if (ev) return gVehForm(ev.dataset.editveh) || null;
  if (t.closest("[data-kmadd]")) return kmForm(cur()) || null;
  return undefined;
}
async function importGarage(file) {
  let p; try { p = JSON.parse(await file.text()); } catch (e) { return toast("File non valido"); }
  if (!Array.isArray(p.vehicles) || !Array.isArray(p.items)) return toast("Non è un file di Il mio garage");
  S.gimp = p;
  if (!GD().vehicles.length) return doImportGarage(p, false);
  openSheet(`<h2>Il garage c'è già</h2><div class="small">Nell'app ci sono già ${GD().vehicles.length} veicoli e ${GD().items.length} voci. Cosa prendo da questo file?</div>
    <div class="stack">
      <button class="btn primary" data-gimpfoto>Solo le foto dei veicoli</button>
      <button class="btn danger" data-gimpall>Tutto: sostituisce veicoli, spese e scadenze</button>
      <button class="btn" data-close>Annulla</button></div>`);
}
async function doImportGarage(p, onlyPhotos) {
  if (!p) return;
  toast("Preparo le foto…");
  const fotos = {};
  for (const v of p.vehicles) if (v.foto) { try { fotos[v.id] = await shrinkImg(v.foto, v.fotoTipo === "scontornata"); } catch (e) { fotos[v.id] = v.foto; } }
  const pick = v => ({ foto: fotos[v.id], fotoTipo: v.fotoTipo || "intera", vista: v.vista === "Modellino 3D" ? "Disegno" : "Foto" });
  if (onlyPhotos) {
    let n = 0;
    GD().vehicles.forEach(cur => { const src = p.vehicles.find(x => x.id === cur.id); if (src && fotos[src.id]) { commit({ op: "gveh", item: Object.assign({}, cur, pick(src)) }); n++; } });
    return toast(n ? `Foto aggiunte a ${n} veicol${n === 1 ? "o" : "i"}` : "Nessuna foto da aggiungere");
  }
  const drop = ["foto", "fotoSfondo", "fotoTipo", "fotoDir", "vista", "_m"];
  const vehicles = p.vehicles.map(v => { const o = Object.assign({}, v); drop.forEach(k => delete o[k]); return fotos[v.id] ? Object.assign(o, pick(v)) : o; });
  const items = p.items.map(i => { const o = Object.assign({}, i); delete o._m; return o; });
  const garage = { vehicles, items, kmMensili: ((p.extra || {}).kmMensili) || [], patenti: p.patenti || (p.patente ? [Object.assign({ id: gid7() }, p.patente)] : PATENTI()) };
  commit({ op: "gimport", garage }, `Importati ${vehicles.length} veicoli e ${items.length} voci`);
}

// 1.4 added some vehicle details once (flag "mig14"); that data lives only in dati.json.
// in-app guide: GUIDA.md is shipped with the app and rendered with a tiny markdown subset
function mdLite(md) {
  const inl = t => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out = []; let list = null, code = null, sub = false;
  const closeSub = () => { if (sub) { out.push("</ul>"); sub = false; } };
  const close = () => { closeSub(); if (list) { out.push(`</${list}>`); list = null; } };
  md.split("\n").forEach(l => {
    if (code !== null) { if (/^```/.test(l)) { out.push(`<pre class="changelog">${esc(code.join("\n"))}</pre>`); code = null; } else code.push(l); return; }
    if (/^```/.test(l)) { close(); code = []; return; }
    let m;
    if ((m = /^(#{1,4})\s+(.*)/.exec(l))) { close(); const n = Math.min(4, m[1].length + 1); out.push(`<h${n}>${inl(m[2])}</h${n}>`); return; }
    if (list && (m = /^\s{2,}[-*]\s+(.*)/.exec(l))) { if (!sub) { out.push("<ul>"); sub = true; } out.push(`<li>${inl(m[1])}</li>`); return; }
    closeSub();
    if ((m = /^\s*[-*]\s+(.*)/.exec(l))) { if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inl(m[1])}</li>`); return; }
    if ((m = /^\s*\d+[.)]\s+(.*)/.exec(l))) { if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inl(m[1])}`); return; }
    if (/^\s*\|/.test(l)) { close(); if (!/^\s*\|[\s:|-]+\|\s*$/.test(l)) out.push(`<div class="mdrow">${l.split("|").slice(1, -1).map(c => `<span>${inl(c.trim())}</span>`).join("")}</div>`); return; }
    if (!l.trim()) { close(); return; }
    close(); out.push(`<p>${inl(l)}</p>`);
  });
  close(); return out.join("");
}
async function showGuide(lang) {
  lang = lang || (S.guideLang) || (/^it\b/i.test(navigator.language || "it") ? "it" : "en"); S.guideLang = lang;
  let txt = "";
  try { const r = await fetch(lang === "en" ? "guide.txt" : "guida.txt", { cache: "no-cache" }); if (!r.ok) throw 0; txt = await r.text(); } catch (e) { return toast(lang === "en" ? "Cannot load the guide" : "Non riesco a leggere la guida"); }
  openSheet(`<div class="seg" role="group" style="margin-bottom:6px"><button aria-pressed="${lang === "it"}" data-guide="it">Italiano</button><button aria-pressed="${lang === "en"}" data-guide="en">English</button></div>
    <div class="guide">${mdLite(txt)}</div><div class="actions"><button class="btn" data-close>${lang === "en" ? "Close" : "Chiudi"}</button></div>`);
}
async function showVersions() {
  let txt = "";
  try { const r = await fetch("Versioni.txt", { cache: "no-cache" }); if (!r.ok) throw 0; txt = await r.text(); } catch (e) { return toast("Non riesco a leggere lo storico delle versioni"); }
  openSheet(`<h2>Novità e versioni</h2><div class="small">Versione installata: ${VERSION}</div><pre class="changelog">${esc(txt.replace(/^.*\n+/, ""))}</pre><div class="actions"><button class="btn" data-close>Chiudi</button></div>`);
}
function configForm() {
  const c = JSON.parse(JSON.stringify(CFG())); const im = c.immobili || {};
  const row = (k, lab) => { const x = im[k] || {}; return `<div class="full sec-h" style="margin:4px 0 0"><h2 style="font-size:16px">${lab}</h2></div>
    <label>Nome breve<input id="c-${k}-nome" value="${esc(x.nome || IMM_DEF[k])}"></label><label>Indirizzo<input id="c-${k}-ind" value="${esc(x.indirizzo || "")}"></label>
    <label class="full">Dettagli (unità, piano, millesimi…)<input id="c-${k}-det" value="${esc(x.dettagli || "")}"></label>`; };
  openSheet(`<h2>Immobili e detrazioni</h2><div class="small">Questi dati stanno solo nel file su Google Drive, non nel codice dell'app.</div><form class="form" id="cf">
    ${row("casa1", "Casa")}
    <label class="full check"><input type="checkbox" id="c-hasbox"${c.box !== false ? " checked" : ""}> Ho anche un box o un posto auto</label>
    <div id="c-boxrow" class="full form" style="padding:0;${c.box === false ? "display:none" : ""}">${row("box1", "Box")}</div>
    <label class="full check"><input type="checkbox" id="c-hasveh"${c.veicoli !== false ? " checked" : ""}> Mostra la sezione Veicoli (auto, moto, patenti)</label>
    <div class="full sec-h" style="margin:4px 0 0"><h2 style="font-size:16px">Detrazioni</h2></div>
    <label class="full">Titolo della sezione<input id="c-dtit" value="${esc(c.detrazioniTitolo || "Detrazioni")}"></label>
    <label class="full">Tipi di detrazione, uno per riga: nome e percentuale separati da "|"<textarea id="c-det" rows="5">${esc((c.detrazioni || []).map(d => d.label + (d.pct ? " | " + String(d.pct).replace(".", ",") : "")).join("\n"))}</textarea></label>
    <div class="actions full"><button type="button" class="btn" data-close>Annulla</button><button class="btn primary">Salva</button></div></form>`);
  $("#c-hasbox").onchange = ev => { $("#c-boxrow").style.display = ev.target.checked ? "" : "none"; };
  $("#cf").onsubmit = e => {
    e.preventDefault();
    const imm = {}; ["casa1", "box1"].forEach(k => { imm[k] = { nome: val(`c-${k}-nome`) || IMM_DEF[k], indirizzo: val(`c-${k}-ind`), dettagli: val(`c-${k}-det`) }; });
    const det = val("c-det").split("\n").map(l => l.trim()).filter(Boolean).map(l => { const [a, b] = l.split("|").map(x => x.trim()); const n = parseFloat((b || "").replace(",", ".")); return { label: a, pct: isNaN(n) ? 0 : n }; });
    closeSheet(); commit({ op: "config", config: Object.assign({}, c, { immobili: imm, detrazioni: det, detrazioniTitolo: val("c-dtit") || "Detrazioni", box: $("#c-hasbox").checked, veicoli: $("#c-hasveh").checked }) }, "Salvato su Drive");
  };
}
// Open deadlines saved with the data as "avvisi", so the Google script can put them in a calendar.
// Only open items with a date; no filtering by today, so the list changes only when the data changes.
function calcAvvisi() {
  const out = [];
  openItems(m => /^\d{4}-\d{2}-\d{2}$/.test(m.scadenza || "")).forEach(m => out.push({ id: "m-" + m.id, data: m.scadenza, titolo: m.voce || TIPI[m.tipo] || "Scadenza", dettagli: [caseNome(m.casa), TIPI[m.tipo], m.importo != null ? eur(m.importo) : ""].filter(Boolean).join(" · ") }));
  if (S.data && S.data.garage) vehicleDeadlines(false).filter(d => !d.sospesa && !d.usura).forEach(d => { const v = VH(d.vid);
    out.push({ id: "v-" + d.id, data: d.date, titolo: [d.cat, v && v.name, d.patente && d.label].filter(Boolean).join(" "), dettagli: [d.cost ? eur(d.cost) : "", d.note || ""].filter(Boolean).join(" · ") }); });
  return out.sort((a, b) => a.data.localeCompare(b.data) || a.id.localeCompare(b.id));
}

// "Segnala un problema": opens the Google Form in a panel, with the technical field already filled in.
window.addEventListener("error", e => { S.lastErr = String(e.message || "").slice(0, 200); });
function reportUrl(embedded) {
  const r = route(), info = ["v" + VERSION, "pagina " + r.name, matchMedia("(display-mode: standalone)").matches || navigator.standalone ? "installata" : "browser",
    innerWidth + "x" + innerHeight, navigator.userAgent, S.lastErr ? "errore: " + S.lastErr : ""].filter(Boolean).join(" | ").slice(0, 500);
  return FORM_URL + "?" + (embedded ? "embedded=true&" : "") + "usp=pp_url&" + FORM_INFO + "=" + encodeURIComponent(info);
}
function reportForm() {
  openSheet(`<h2>Segnala un problema</h2>
    <div class="small">Racconta cosa stavi facendo, cosa ti aspettavi e cosa è successo invece. La segnalazione arriva a chi sviluppa l'app; i tuoi dati non vengono inviati. <b>Non scrivere importi, nomi, indirizzi o altri dati personali.</b></div>
    <iframe class="formframe" src="${esc(reportUrl(true))}" title="Modulo per segnalare un problema" loading="lazy"></iframe>
    <div class="actions"><a class="btn" href="${esc(reportUrl(false))}" target="_blank" rel="noopener">Apri il modulo a parte</a><button type="button" class="btn primary" data-close>Chiudi</button></div>`);
}
const reportBtn = (st = "") => FORM_URL ? ` <button class="btn report" data-act="segnala"${st}>Segnala un problema</button>` : "";

// Number on the installed app's icon: overdue deadlines plus those due within BADGE_DAYS.
// Updated only while the app is open. Works where the browser supports the Badging API
// (Chrome and Edge on Windows and Mac; Safari on iPhone, iPad and Mac after notification permission);
// Chrome on Android does not support it.
const BADGE_DAYS = 7;
const appleWeb = () => /iPhone|iPad|Macintosh/.test(navigator.userAgent) && !/Chrome|CriOS|Edg|Android|Firefox/.test(navigator.userAgent);
function badgeCount() {
  const mv = openItems(m => m.scadenza && m.importo != null && daysTo(m.scadenza) <= BADGE_DAYS).length;
  const vd = openVehDl().filter(d => daysTo(d.date) <= BADGE_DAYS).length;
  return mv + vd;
}
function setBadge() {
  if (!("setAppBadge" in navigator)) return;
  const n = badgeCount();
  if (n === S.badgeN) return;
  S.badgeN = n;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}
function badgeBox() {
  if (!("setAppBadge" in navigator) || !appleWeb() || !("Notification" in window) || Notification.permission !== "default") return "";
  return `<div class="sec-h"><h2>Numero sull'icona</h2></div><div class="small">Su iPhone, iPad e Mac il numero delle scadenze vicine compare sull'icona dell'app solo se lo permetti.</div><button class="btn block" data-act="badgeperm" style="margin-top:8px">Mostra il numero sull'icona</button>`;
}
function installBox() {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (standalone) return "";
  const ios = /iPhone|iPad|Macintosh/.test(navigator.userAgent) && !/Chrome|CriOS|Android/.test(navigator.userAgent);
  if (S.installEvt) return `<div class="sec-h"><h2>Installa</h2></div><button class="btn primary block" data-act="install">Installa l'app su questo dispositivo</button>`;
  if (ios) return "";
  return `<div class="sec-h"><h2>Installa</h2></div><div class="small">Chrome non ha ancora proposto l'installazione su questo dispositivo. Se il tasto "Installa" non compare qui dopo qualche secondo, dal menu ⋮ usa "Aggiungi a schermata Home".</div>`;
}
function vehTile() {
  if (!hasVeh()) return "";
  const g = GD(), act = g.vehicles.filter(v => !v.storico), dl = openVehDl(), l = dl.filter(d => dlState(d).late).length, so = dl.filter(d => dlState(d).soon).length;
  const y = todayISO().slice(0, 4);
  return `<a class="tile t-car wide" href="#veicoli">${l ? `<span class="pill crit badge">${l} scadut${l === 1 ? "a" : "e"}</span>` : so ? `<span class="pill warn badge">${so} in arrivo</span>` : ""}
    <div class="ill">${act.length ? act.slice(0, 3).map(vehImg).join("") : vehArt({ forma: "Crossover", col1: "#9aa8b6", col2: "#3b4652" })}</div>
    <div><h3>Veicoli</h3><div class="sub">${act.length ? `${act.length} in uso · ${eur(act.reduce((s, v) => s + vSpent(v.id, y), 0))} spesi nel ${y}` : "auto e moto: scadenze, ricariche, spese"}</div></div></a>`;
}

// ---------------------------------------------------------------- confetti
function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const c = document.createElement("canvas"); c.className = "confetti"; document.body.appendChild(c);
  const ctx = c.getContext("2d"); const W = c.width = innerWidth * devicePixelRatio, Hh = c.height = innerHeight * devicePixelRatio;
  const cols = ["#2a6fdb", "#f5b82e", "#2fbf71", "#e5483d", "#7b5cd6"];
  const ps = Array.from({ length: 90 }, () => ({ x: W / 2, y: Hh * 0.55, vx: (Math.random() - 0.5) * 18 * devicePixelRatio, vy: (-Math.random() * 16 - 6) * devicePixelRatio, s: (4 + Math.random() * 5) * devicePixelRatio, c: cols[Math.floor(Math.random() * cols.length)], r: Math.random() * 6 }));
  let t = 0; (function step() { ctx.clearRect(0, 0, W, Hh); ps.forEach(p => { p.x += p.vx; p.y += p.vy; p.vy += 0.6 * devicePixelRatio; p.r += 0.2; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); ctx.restore(); });
    if (++t < 90) requestAnimationFrame(step); else c.remove(); })();
}

// ---------------------------------------------------------------- events
document.addEventListener("click", async e => {
  const t = e.target;
  if (t.closest("#newbtn")) return newEntry();
  const pay = t.closest("[data-pay]"); if (pay) { e.stopPropagation(); return payForm(pay.dataset.pay); }
  const ed = t.closest("[data-edit]"); if (ed) return movForm(ed.dataset.edit);
  const go = t.closest("[data-go]"); if (go) { location.hash = go.dataset.go; return; }
  if (t.closest("[data-close]") || t.id === "scrim") return closeSheet();
  if (t.closest("#back")) { location.hash = "#" + ($("#back").dataset.to || "home"); return; }
  const ag = t.closest("[data-addrata]"); if (ag) { const g = G().find(x => x.id === ag.dataset.addrata); return movForm(null, { casa: g.casa, tipo: g.tipo === "straordinaria" ? "straordinaria" : "condominio", gestione: g.id, voce: "Rata " }); }
  const eg = t.closest("[data-editgest]"); if (eg) return gestForm(eg.dataset.editgest);
  const ng = t.closest("[data-newgest]"); if (ng) return gestDefForm(ng.dataset.newgest);
  const dg = t.closest("[data-defgest]"); if (dg) { const g = G().find(x => x.id === dg.dataset.defgest); return g && gestDefForm(g.casa, g); }
  const xg = t.closest("[data-xlsgest]"); if (xg) { const g = G().find(x => x.id === xg.dataset.xlsgest); toast("Preparo l'Excel…"); return downloadBlob(await buildWorkbook(g), `${caseNome(g.casa)} ${g.nome}.xlsx`); }
  const pb = t.closest("[data-pdfbill]"); if (pb) return pickPdf(pb.dataset.pdfbill);
  const af = t.closest("[data-archform]"); if (af) return archForm(af.dataset.archform);
  const ra = t.closest("[data-riattiva]"); if (ra) return archSave(ra.dataset.riattiva, null, "Riattivata");
  const nb = t.closest("[data-newbill]"); if (nb) { const [tp, cs] = nb.dataset.newbill.split("/"); return newBill(tp, cs); }
  const nm = t.closest("[data-newmov]"); if (nm) { const [cs, tp] = nm.dataset.newmov.split("/"); return movForm(null, { casa: cs || "casa1", tipo: tp || "casa", categoria: tp === "tari" ? todayISO().slice(0, 4) : undefined }); }
  if (t.closest("[data-newprom]")) return promForm();
  const ep = t.closest("[data-editprom]"); if (ep) return promForm(ep.dataset.editprom);
  const gl = t.closest("[data-guide]"); if (gl) return showGuide(gl.dataset.guide);
  const vg = garageClick(t, e); if (vg !== undefined) return vg;
  const tp = t.closest("[data-tipo]"); if (tp) { Q.tipo = tp.dataset.tipo; return render(); }
  const act = t.closest("[data-act]");
  if (act) {
    const a = act.dataset.act;
    if (a === "sheet") { toast("Aggiorno il foglio…"); return updateSheet(true); }
    if (a === "xlsall") { toast("Preparo l'Excel…"); return downloadBlob(await buildWorkbook(), "Spese_Casa.xlsx"); }
    if (a === "backup") return downloadBlob(new Blob([JSON.stringify(S.data, null, 1)], { type: "application/json" }), "dati.json");
    if (a === "setup") return showSetup();
    if (a === "logout") { drop(LS.cfg); drop(LS.cache); location.reload(); return; }
    if (a === "import") return $("#importfile").click();
    if (a === "listbk") return listBackups();
    if (a === "segnala") return reportForm();
    if (a === "versioni") return showVersions();
    if (a === "guida") return showGuide();
    if (a === "zero") return startFromZero();
    if (a === "config") return configForm();
    if (a === "badgeperm") { Notification.requestPermission().then(r => { S.badgeN = null; setBadge(); toast(r === "granted" ? "Fatto: il numero comparirà sull'icona" : "Permesso non dato"); render(); }); return; }
    if (a === "install" && S.installEvt) { const ev = S.installEvt; S.installEvt = null; ev.prompt(); ev.userChoice.then(c => { if (c.outcome !== "accepted") toast("Installazione annullata"); render(); }); return; }
    if (a === "gimport") return $("#gimport").click();
    if (a === "restorefile") return $("#restorefile").click();
    if (a === "restore") {
      if (act.dataset.armed !== "1") { act.dataset.armed = "1"; act.textContent = "Tocca ancora per ripristinare"; return; }
      return doRestore({ name: act.dataset.name }, act.dataset.name);
    }
  }
});
// computer: keyboard shortcuts (N new, / search, 1-4 sections, Esc closes) and charts redrawn when the width changes a lot
function newEntry() { if (!S.data) return; const r = route(); if (r.name === "veicolo") { const b = document.querySelector("[data-gadd]"); if (b) return b.click(); } if (r.name === "utenza") { const b = document.querySelector("[data-newbill]"); if (b) return b.click(); } movForm(); }
document.addEventListener("keydown", e => {
  if (e.metaKey || e.ctrlKey || e.altKey || !S.data) return;
  const t = e.target; if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  if ($("#sheet").classList.contains("open")) return;
  const k = e.key;
  if (k === "n" || k === "N") { e.preventDefault(); return newEntry(); }
  if (k === "/") { e.preventDefault(); if (route().name !== "movimenti") location.hash = "#movimenti"; setTimeout(() => { const q = $("#q"); if (q) q.focus(); }, 80); return; }
  const tabs = { 1: "#home", 2: "#scadenze", 3: "#movimenti", 4: "#impostazioni" }; if (tabs[k]) { e.preventDefault(); location.hash = tabs[k]; }
});
let rsT = 0; addEventListener("resize", () => { clearTimeout(rsT); rsT = setTimeout(() => { const w = CW(); if (S.data && Math.abs(w - (S.lastCW || w)) > 40) render(); S.lastCW = w; }, 200); });
document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-edit],[data-gedit],[data-dl],[data-us]")) { e.preventDefault(); e.target.click(); } });
document.addEventListener("change", e => {
  const t = e.target;
  if (t.dataset.prom) { const p = S.data.promemoria.find(x => x.id === t.dataset.prom); if (p) commit({ op: "prom", item: Object.assign({}, p, { fatto: t.checked }) }, t.checked ? "Risolta" : "Riaperta"); }
  if (t.id === "vfoto" && t.files[0]) { const vid = t.dataset.vid, f = t.files[0]; closeSheet(); toast("Preparo la foto…");
    const alpha = /png|webp/.test(f.type);
    shrinkImg(f, alpha).then(u => commit({ op: "gveh", item: Object.assign({}, VH(vid), { foto: u, fotoTipo: alpha ? "scontornata" : "intera", vista: "Foto" }) }, "Foto salvata")).catch(e => toast(e.message)); }
  if (t.id === "gimport" && t.files[0]) { importGarage(t.files[0]); t.value = ""; }
  if (t.matches("select[id$='conto']")) { const n = $("#" + t.id + "-new"); if (n) n.hidden = t.value !== "__new"; }
});
let qT; document.addEventListener("input", e => { if (e.target.id === "q") { Q.q = e.target.value; clearTimeout(qT); qT = setTimeout(() => { const p = e.target.selectionStart; render(); const q = $("#q"); if (q) { q.focus(); q.setSelectionRange(p, p); } }, 250); } });
window.addEventListener("hashchange", () => { closeSheet(); render(); window.scrollTo(0, 0); });
window.addEventListener("online", () => flush());
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") { if (S.pending.length) { clearTimeout(S.flushTimer); flush(); } return; } if (document.visibilityState === "visible" && S.data && !TEST && !S.pending.length) refresh(); });

// ---------------------------------------------------------------- start
function screen(html) { $("#title").textContent = "Spese di casa"; $("#back").hidden = true; $("#app").innerHTML = `<div class="center"><div class="box">${html}</div></div>`; }
const logoSvg = () => `<svg class="logo" viewBox="0 0 120 120">${ART.logo.replace(/<\/?svg[^>]*>/g, "")}</svg>`;
function showSetup(msg) {
  screen(`${logoSvg()}<h2>Collega Google Drive</h2>
    ${msg ? `<div class="pill crit">${esc(msg)}</div>` : ""}
    <div class="muted">Incolla l'indirizzo dell'app web che ti ha dato Google Apps Script (finisce con <b>/exec</b>) e la chiave segreta che hai scritto nello script.</div>
    <form class="form" id="setup" style="width:100%">
      <label class="full">Indirizzo dello script<input id="s-url" value="${esc(S.cfg.url)}" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" autocapitalize="off"></label>
      <label class="full">Chiave segreta<input id="s-key" type="password" value="${esc(S.cfg.key)}" autocomplete="off" autocapitalize="off"></label>
      <button class="btn primary full">Collega</button></form>
    <button class="btn" data-act="guida">Prima volta? Leggi la guida · Guide</button>${reportBtn()}`);
  $("#setup").onsubmit = e => { e.preventDefault(); const url = val("s-url"), key = val("s-key");
    if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(url)) return toast("L'indirizzo deve iniziare con https://script.google.com/macros/s/ e finire con /exec");
    if (key.length < 8) return toast("La chiave deve avere almeno 8 caratteri");
    S.cfg = { url, key }; save(LS.cfg, S.cfg); drop(LS.cache); S.data = null; start(); };
}
function emptyData() {
  return { versione: 1, aggiornato: new Date().toISOString(), movimenti: [], gestioni: [], promemoria: [], conti: [],
    config: { immobili: { casa1: { nome: "Casa", indirizzo: "", dettagli: "" }, box1: { nome: "Box", indirizzo: "", dettagli: "" } }, detrazioni: [], detrazioniTitolo: "Detrazioni", box: true, veicoli: true },
    garage: { vehicles: [], items: [], kmMensili: [], patenti: [], flags: { mig14: true } } };
}
async function startFromZero() {
  try { toast("Creo dati.json su Drive…"); const data = emptyData(); const j = await api("save", { baseRev: 0, data, create: true }); if (!j.ok) throw new Error("Creazione non riuscita");
    S.data = data; S.etag = j.rev; persistCache(); location.hash = "#impostazioni"; render(); updateSheet(false); toast("Pronto! Ora scrivi nomi e indirizzi"); setTimeout(configForm, 400);
  } catch (e) { toast(e.message); }
}
function showImport() {
  screen(`${ART.ask}<h2>Collegato! Ora i dati</h2><div class="muted">Nella cartella <b>Spese di casa</b> del tuo Google Drive non c'è ancora dati.json. Se inizi adesso, scegli <b>Inizia da zero</b>. Se hai già un file dati.json (per esempio un backup), caricalo.</div>
    <input type="file" id="importfile" accept=".json,application/json" hidden>
    <button class="btn primary" data-act="zero">Inizia da zero</button><button class="btn" data-act="import">Carica un dati.json</button><button class="btn" onclick="location.reload()">Riprova</button>`);
  $("#importfile").onchange = async ev => {
    const f = ev.target.files[0]; if (!f) return;
    try { const data = JSON.parse(await f.text()); if (!data.movimenti) throw new Error("File non valido");
      toast("Carico…"); const j = await api("save", { baseRev: 0, data, create: true }); if (!j.ok) throw new Error("Caricamento non riuscito");
      S.data = data; S.etag = j.rev; persistCache(); render(); updateSheet(false); toast("Dati caricati");
    } catch (e) { toast(e.message); }
  };
}
let recuperato = false;
async function refresh() {
  try {
    const prima = S.etag, remote = await downloadData();
    // same version on Drive but this device has something newer: a change that an older app version took off the list without sending it
    if (S.data && !recuperato && remote.etag === S.etag && !S.pending.length && !S.inVolo && (S.data.aggiornato || "") > (remote.data.aggiornato || "")) { S.pending.push({ op: "avvisi" }); persistCache(); }
    recuperato = true;
    // if a save went through while this was loading, the answer is older than what is here: a higher number is newer,
    // a lower one is taken only if nothing was saved meanwhile (the script was installed again and counts from the start)
    if (!S.data || remote.etag > S.etag || (remote.etag !== S.etag && !S.inVolo && S.etag === prima)) { S.data = remote.data; S.etag = remote.etag; S.pending.forEach(op => apply(S.data, op)); persistCache(); render(); }
    if (S.pending.length) flush(); else setSync("ok");
  } catch (e) {
    if (e.notFound) return showImport();
    if (e.setup) { if (!S.data) return showSetup(e.message); setSync("setup"); return; }
    setSync(navigator.onLine ? "err" : "offline");
    if (!S.data) screen(`<h2>Google Drive non risponde</h2><div class="muted">${esc(e.message)}</div><button class="btn primary" onclick="location.reload()">Riprova</button><button class="btn" data-act="setup">Controlla il collegamento</button>`);
  }
}
async function start() {
  if (TEST) { S.data = TEST.data; S.etag = 1; render(); setSync("ok"); return; }
  if (!S.cfg.url || !S.cfg.key) return showSetup();
  const cache = load(LS.cache);
  if (cache && cache.data && cache.url === S.cfg.url) { S.data = cache.data; S.etag = cache.etag; S.pending = cache.pending || []; S.sheetUrl = cache.sheetUrl || null; render(); }
  else screen(`${logoSvg()}<div class="muted">Carico i dati da Google Drive…</div>`);
  await refresh();
}
if ("serviceWorker" in navigator && !TEST) navigator.serviceWorker.register("sw.js").catch(() => {});
// Some hosts (Netlify's free plan) overlay a small badge in the bottom-right corner, in its own iframe.
// The app does not hide it: it measures it and lifts the tab bar above it, and drops the space when the badge goes away.
function fitBadge() {
  let h = 0;
  document.querySelectorAll("iframe").forEach(f => {
    if (f.closest("#app, #sheet")) return;
    const r = f.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.height < 160 && r.bottom > innerHeight - 140 && r.right > innerWidth - 40) h = Math.max(h, Math.ceil(innerHeight - r.top) + 4);
  });
  if (h !== S.badgeH) { S.badgeH = h; document.documentElement.style.setProperty("--badge-space", h + "px"); }
}
new MutationObserver(() => requestAnimationFrame(fitBadge)).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden"] });
addEventListener("resize", fitBadge); setTimeout(fitBadge, 800); setTimeout(fitBadge, 3000);
// install button: Chrome fires beforeinstallprompt only when it considers the app installable
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); S.installEvt = e; if (route().name === "impostazioni") render(); });
window.addEventListener("appinstalled", () => { S.installEvt = null; toast("App installata"); if (route().name === "impostazioni") render(); });
start();

// on the computer: drop a bill PDF anywhere in the app
addEventListener("dragover", e => { if (S.data && [...(e.dataTransfer.items || [])].some(i => i.kind === "file")) { e.preventDefault(); document.body.classList.add("dropping"); } });
addEventListener("dragleave", e => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
addEventListener("drop", e => { document.body.classList.remove("dropping"); const f = e.dataTransfer.files && e.dataTransfer.files[0]; if (!f || !S.data) return; e.preventDefault(); pdfBill(f, route().name === "utenza" ? route().arg && route().arg.split("/")[1] : null); });
