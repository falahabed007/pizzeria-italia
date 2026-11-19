// PayPal-Routen in server.js, gestartet im Kindprozess ohne .env und ohne Datenbank
// (testhilfe/). PayPal ist entweder nicht eingerichtet (fetch gesperrt) oder wird
// vorgetaeuscht (PAYPAL_ATTRAPPE). Nie eine Anfrage an das echte PayPal. npm test
const test   = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');
const { starteServer: starteProbe } = require('../testhilfe/server-probe');
// Feste Uhrzeit im Server (testhilfe/uhr.js): Lieferung ist in Italia nur in den Lieferzeiten
// moeglich (lieferungOffen). Mittwoch 18.11.2026 19:00 Berlin = Lieferung offen.
const UHR_OFFEN = '2026-11-18T18:00:00Z', UHR_NUR_ABHOLUNG = '2026-11-18T15:45:00Z';   // 16:45 Berlin
const UHR = path.join(__dirname, '..', 'testhilfe', 'uhr.js');
const starteServer = ({ env = {}, uhr = UHR_OFFEN, ...rest } = {}) =>
  starteProbe({ ...rest, env: { NODE_OPTIONS: `--require ${JSON.stringify(UHR)}`, UHR_ATTRAPPE: uhr, ...env } });

const KUNDE = { first: 'Max', last: 'Muster', email: 'max@example.org', phone: '0123', street: 'Weg', house: '1', city: 'Beckum' };
// So schickt index.html eine Online-Bestellung (redirectToOnlinePayment)
function rumpf(extra = {}) {
  return { items: [{ name: 'Pizza Margherita', price: 8.5, qty: 2, extraDetails: [], note: '' },
                   { name: 'Cola', price: 2.5, qty: 1, extraDetails: [], note: '' }],
           subtotal: 19.5, discount: 0, deliveryFee: 1, serviceFee: 0.99, total: 1.00,   // total vom Gast: wird ignoriert
           mode: 'lieferung', note: 'klingeln', coupon: null, customer: KUNDE, ...extra };
}
const post = (s, pfad, body, admin = false) => s.holen(pfad, { method: 'POST', admin, body: JSON.stringify(body) });

test('ohne PayPal-Werte: paypal:false, alle PayPal-Routen lehnen ab, keine Anfrage nach aussen', async () => {
  const s = await starteServer();
  try {
    const c = await s.holen('/api/config', { admin: false });
    assert.equal(c.json.paypal, false);
    assert.deepEqual(Object.keys(c.json), ['whatsapp', 'serviceFee', 'deliveryCities', 'paypal']);
    const o = await post(s, '/api/create-paypal-order', rumpf());
    assert.equal(o.status, 503); assert.equal(o.json.paypal, false); assert.ok(!o.json.url);
    assert.equal((await post(s, '/api/paypal-capture', { paypalOrderId: 'ABCDEF123' })).status, 503);
    assert.equal((await post(s, '/api/paypal-webhook', { event_type: 'PAYMENT.CAPTURE.COMPLETED' })).status, 503);
    assert.equal((await s.holen('/api/admin/paypal', { admin: false })).status, 401);
    const st = await s.holen('/api/admin/paypal');
    assert.equal(st.status, 200);
    assert.equal(st.json.modus, 'aus'); assert.equal(st.json.fuerGaesteSichtbar, false);
    assert.match(s.log, /PayPal nicht eingerichtet/);
    assert.ok(!s.log.includes('FETCH-GESPERRT') && !s.log.includes('GESPEICHERT'), s.log);
  } finally { s.stop(); }
});

test('Schluessel ohne PAYPAL_ENV=live: Warnzeile, paypal:false, keine Anfrage, Status ohne Geheimnisse', async () => {
  const env = { PAYPAL_CLIENT_ID: 'FANTASIE-ID-1234', PAYPAL_CLIENT_SECRET: 'FANTASIE-GEHEIM-5678' };
  for (const PAYPAL_ENV of [undefined, 'sandbox', 'Live']) {
    const s = await starteServer({ env: { ...env, ...(PAYPAL_ENV ? { PAYPAL_ENV } : {}) } });
    try {
      assert.equal((await s.holen('/api/config', { admin: false })).json.paypal, false);
      assert.equal((await post(s, '/api/create-paypal-order', rumpf())).status, 503);
      const st = await s.holen('/api/admin/paypal');
      assert.equal(st.status, 200);
      assert.ok(!st.text.includes('FANTASIE'), st.text);
      assert.match(s.log, /PAYPAL_ENV ist nicht "live"/);
      assert.ok(!s.log.includes('FETCH-GESPERRT'), s.log);
    } finally { s.stop(); }
  }
});

test('PayPal vorgetaeuscht: paypal:true, Bestellung mit Betrag vom Server und denselben Pruefungen wie Stripe', async () => {
  const s = await starteServer({ env: { PAYPAL_ATTRAPPE: '1', PAYPAL_ENV: 'live',
    PAYPAL_CLIENT_ID: 'FANTASIE-ID-1234', PAYPAL_CLIENT_SECRET: 'FANTASIE-GEHEIM-5678' } });
  try {
    // Webhook wird beim Start sichergestellt (in der Attrappe schon vorhanden)
    for (let i = 0; i < 50 && !s.log.includes('PayPal wird angeboten'); i++) await new Promise(r => setTimeout(r, 100));
    assert.equal((await s.holen('/api/config', { admin: false })).json.paypal, true);

    const anlegen = () => (s.log.match(/PAYPAL-ATTRAPPE POST \/v2\/checkout\/orders/g) || []).length;
    // Pruefungen vor PayPal: ohne Kundendaten, Warenkorb passt nicht, ungueltige Art
    assert.equal((await post(s, '/api/create-paypal-order', rumpf({ customer: undefined }))).status, 400);
    assert.equal((await post(s, '/api/create-paypal-order', rumpf({ subtotal: 1 }))).status, 400);
    assert.equal((await post(s, '/api/create-paypal-order', rumpf({ items: [] }))).status, 400);
    assert.equal((await post(s, '/api/create-paypal-order', rumpf({ mode: 'drohne' }))).status, 400);
    assert.equal(anlegen(), 0, 'PayPal darf vor bestandenen Pruefungen nicht gefragt werden');

    const o = await post(s, '/api/create-paypal-order', rumpf());
    assert.equal(o.status, 200, o.text);
    assert.match(o.json.url, /^https:\/\/www\.paypal\.com\//);
    assert.equal(anlegen(), 1);
    const pp = JSON.parse(s.log.match(/PAYPAL-ATTRAPPE POST \/v2\/checkout\/orders (\{.*\})/)[1]);
    assert.equal(pp.purchase_units[0].amount.value, '21.49');          // 19,50 + 1,00 + 0,99 (nicht 1,00)
    assert.equal(pp.purchase_units[0].custom_id, String(o.json.orderNum));
    const gespeichert = JSON.parse(s.log.match(/GESPEICHERT Order (\{.*\})/)[1]);
    assert.equal(gespeichert.payment, 'paypal');
    assert.equal(gespeichert.status, 'awaiting_payment');
    assert.equal(gespeichert.paymentStatus, 'pending');
    assert.equal(gespeichert.paypalOrderId, 'PPATTRAPPE123');
    assert.equal(gespeichert.total, 21.49);
    assert.equal(gespeichert.discount, 0);

    // Rabatt wie bei Stripe serverseitig (berechneRabatt) - in Italia stillgelegt: kein Code
    // senkt den Betrag, auch nicht der alte FINANZ-Code oder der Platzhalter
    for (const [i, coupon] of [[1, 'finanz'], [2, 'ZZ-STILLGELEGT']]) {
      const gross = rumpf({ items: [{ name: 'Familienpizza', price: 25, qty: 3, extraDetails: [], note: '' }], subtotal: 75, discount: 7.5, coupon });
      const r = await post(s, '/api/create-paypal-order', gross);
      assert.equal(r.status, 200, r.text);
      const alle = [...s.log.matchAll(/PAYPAL-ATTRAPPE POST \/v2\/checkout\/orders (\{.*\})/g)];
      assert.equal(JSON.parse(alle[i][1]).purchase_units[0].amount.value, '76.99');   // 75 + 1 + 0,99, kein Rabatt
      const g2 = [...s.log.matchAll(/GESPEICHERT Order (\{.*\})/g)].map(m => JSON.parse(m[1]))[i];
      assert.equal(g2.discount, 0); assert.equal(g2.coupon, null);
    }
    assert.ok(!s.log.includes('FETCH-GESPERRT'), s.log);
  } finally { s.stop(); }
});

test('PayPal vorgetaeuscht: Lieferung ausserhalb der Lieferzeit abgelehnt wie bei Barbestellung, Abholung geht', async () => {
  const s = await starteServer({ uhr: UHR_NUR_ABHOLUNG, env: { PAYPAL_ATTRAPPE: '1', PAYPAL_ENV: 'live',
    PAYPAL_CLIENT_ID: 'FANTASIE-ID-1234', PAYPAL_CLIENT_SECRET: 'FANTASIE-GEHEIM-5678' } });
  try {
    for (let i = 0; i < 50 && !s.log.includes('PayPal wird angeboten'); i++) await new Promise(r => setTimeout(r, 100));
    const anlegen = () => (s.log.match(/PAYPAL-ATTRAPPE POST \/v2\/checkout\/orders/g) || []).length;
    const l = await post(s, '/api/create-paypal-order', rumpf());
    assert.equal(l.status, 409, l.text);
    assert.match(l.json.message, /Lieferung ist nur/);
    assert.equal(anlegen(), 0, 'PayPal darf fuer eine abgelehnte Lieferung nicht gefragt werden');
    // Dieselbe Ablehnung wie die Barbestellung (/api/orders)
    const bar = await post(s, '/api/orders', { ...rumpf(), payment: 'bar' });
    assert.equal(bar.status, 409); assert.equal(bar.json.message, l.json.message);
    const a = await post(s, '/api/create-paypal-order', rumpf({ mode: 'abholung', deliveryFee: 0 }));
    assert.equal(a.status, 200, a.text);
    const pp = JSON.parse(s.log.match(/PAYPAL-ATTRAPPE POST \/v2\/checkout\/orders (\{.*\})/)[1]);
    assert.equal(pp.purchase_units[0].amount.value, '20.49');          // 19,50 + 0,99
    assert.ok(!s.log.includes('FETCH-GESPERRT'), s.log);
  } finally { s.stop(); }
});
