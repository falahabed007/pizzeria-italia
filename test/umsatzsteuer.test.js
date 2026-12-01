// Umsatzsteuer im Monatsbericht: Rechenkern (umsatzsteuer.js), Kartentabelle (ust-karte.json)
// und die Seiten im Berichtsdokument (ust-pdf.js). Laeuft ohne Datenbank und ohne .env: npm test
//
// umsatzsteuer.js und ust-pdf.js sind an allen Standorten Byte fuer Byte gleich und kommen aus dem
// Werkzeug berichte-nachbauen/ust; hier nicht von Hand aendern. Nur ust-karte.json gehoert dem Laden.
const test        = require('node:test');
const assert      = require('node:assert/strict');
const path        = require('path');
const fs          = require('fs');
const PDFDocument = require('pdfkit');
const Ust         = require('../umsatzsteuer');
const UstPdf      = require('../ust-pdf');

const TABELLE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ust-karte.json'), 'utf8'));
const KARTE   = Ust.karteBauen(TABELLE);
const MENU    = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'Menue', 'menu.json'), 'utf8'));
const TAG     = '2026-11-20T17:00:00Z';

const bestellung = (items, extra = {}) => {
  const warenwert = items.reduce((s, i) => s + i.price * (i.qty || 1), 0);
  const o = { orderNum: 1, mode: 'lieferung', payment: 'bar', createdAt: TAG, deliveryFee: 0, serviceFee: 0.99, discount: 0, items, ...extra };
  if (o.total === undefined) o.total = Math.round((warenwert + o.deliveryFee + o.serviceFee - o.discount) * 100) / 100;
  return o;
};
const pos = (name, price, qty = 1, extraDetails = []) => ({ name, price, qty, extraDetails });

test('nur Speisen: alles 7 %', () => {
  const u = Ust.aufteilen(bestellung([pos('6 Salami', 8), pos('71 Lasagne', 10)], { deliveryFee: 2 }), KARTE);
  assert.equal(u.brutto7, 20.99);
  assert.equal(u.brutto19, 0);
  assert.equal(u.netto7, 19.62);
  assert.equal(u.ust7, 1.37);
  assert.deepEqual(u.unklar, []);
});

test('nur Getraenke: alles 19 %, auch Servicegebuehr', () => {
  const u = Ust.aufteilen(bestellung([pos('Coca Cola 0,33 l', 2.75, 2)], { mode: 'abholung' }), KARTE);
  assert.equal(u.brutto7, 0);
  assert.equal(u.brutto19, 6.49);
  assert.equal(u.netto19, 5.45);
  assert.equal(u.ust19, 1.04);
  assert.equal(u.gruppen.service19, 0.99);
});

test('gemischt: Liefer- und Servicegebuehr anteilig nach Warenwert', () => {
  // Warenwert 11,00 € Speise (Positionspreis samt Extras) + 2,75 € Getraenk = 13,75 €; Getraenkeanteil 20 %
  const o = bestellung([pos('1 Margherita', 11, 1, [{ name: '28 cm', price: 0 }, { name: 'Salami', price: 0.5 }]), pos('Fanta 0,33 l', 2.75)],
    { deliveryFee: 2.5, serviceFee: 0.99, total: 17.24 });
  const u = Ust.aufteilen(o, KARTE);
  assert.equal(u.anteil19, 0.2);
  assert.equal(u.gruppen.liefer7, 2);
  assert.equal(u.gruppen.liefer19, 0.5);
  assert.equal(u.gruppen.service7, 0.79);
  assert.equal(u.gruppen.service19, 0.2);
  assert.equal(u.brutto19, 3.45);
  assert.equal(u.brutto7, 13.79);
  assert.equal(Ust.cent(u.brutto7) + Ust.cent(u.brutto19), Ust.cent(o.total));
  assert.deepEqual(u.unklar, []);
});

test('Abholung ohne Liefergebuehr, mit Rabatt anteilig', () => {
  const o = bestellung([pos('16 Calzone (gefüllt)', 10), pos('Sprite 0,33 l', 2.5)],
    { mode: 'abholung', deliveryFee: 0, discount: 1.25, total: 12.24 });
  const u = Ust.aufteilen(o, KARTE);
  assert.equal(u.gruppen.liefer7 + u.gruppen.liefer19, 0);
  assert.equal(u.gruppen.rabatt7, 1);
  assert.equal(u.gruppen.rabatt19, 0.25);
  assert.equal(Ust.cent(u.brutto7) + Ust.cent(u.brutto19), 1224);
  assert.equal(Ust.artText(o), 'Abholung');
});

test('Familien-Pizza mit Zutaten und gleichnamige Gerichte: Speise 7 %', () => {
  const o = bestellung([
    pos('Familien-Pizza (50 cm)', 25, 1, [{ name: 'Salami', price: 0 }, { name: 'Pilze', price: 0 }, { name: 'Schinken', price: 0 }, { name: 'Mais', price: 0 }, { name: 'Lachs', price: 2 }]),
    pos('84 Putengeschnetzeltes', 9), pos('86a Putengeschnetzeltes', 8.5),
  ], { mode: 'abholung' });
  const u = Ust.aufteilen(o, KARTE);
  assert.equal(u.brutto19, 0);
  assert.equal(u.brutto7, 43.49);
  assert.deepEqual(u.unklar, []);
});

test('Kartentabelle deckt die Karte (Menue/menu.json)', () => {
  const fehlt = [];
  for (const kat of MENU.kategorien || []) {
    for (const it of kat.items || []) {
      const preis = it.preis ?? it.normal ?? it.mini ?? it.maxi;
      const namen = [it.name];
      // So kommt der Name in die Bestellung: Artikelnummer vorn, wenn es eine rein numerische gibt
      if (/^\d+[a-z]?$/.test(String(it.num || ''))) namen.push(`${it.num} ${it.name}`);
      for (const name of namen) {
        const u = Ust.aufteilen(bestellung([pos(name, preis)]), KARTE);
        if (u.unklar.length) fehlt.push(`${kat.id}: ${name}`);
      }
    }
  }
  assert.deepEqual(fehlt, [], 'Diese Artikel der Karte fehlen in ust-karte.json:\n' + fehlt.join('\n'));
});

test('Getraenke der Karte stehen mit Kartenpreis in der Tabelle', () => {
  const getr = (MENU.kategorien || []).find(k => k.id === 'getraenke');
  for (const it of getr.items) {
    const a = Ust.finde(KARTE, it.name);
    assert.ok(a && a.art === 'getraenk', it.name);
    assert.equal(Ust.preisAm(a.preis, TAG), it.preis, it.name);
  }
});

test('Seiten im Berichtsdokument: quer, hinten, danach wieder hoch', async () => {
  const ust = Ust.auswerten([bestellung([pos('6 Salami', 8)]), bestellung([pos('Sprite 0,33 l', 2.75)], { orderNum: 2 })], KARTE);
  const csv = Ust.csvUmsaetze(ust);
  assert.match(csv, /^﻿Nr\.;Datum;/);
  assert.match(csv, /Summe \(2 Bestellungen\)/);
  const formate = [];
  const pdf = await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });   // wie generatePdf in server.js
    const teile = [];
    doc.on('data', c => teile.push(c));
    doc.on('end', () => resolve(Buffer.concat(teile)));
    doc.on('error', reject);
    doc.on('pageAdded', () => formate.push(doc.page.width > doc.page.height ? 'quer' : 'hoch'));
    doc.text('Monatsbericht');
    UstPdf.zeichnen(doc, ust, { laden: TABELLE.laden, monat: '2026-11' });
    doc.addPage();                                               // falls noch etwas folgt
    doc.end();
  });
  assert.deepEqual(formate, ['quer', 'hoch']);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length, 3);
});
