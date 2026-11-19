// Feste Uhrzeit fuer den Server im Kindprozess (nur Tests): UHR_ATTRAPPE=<ISO-Zeit>,
// geladen per NODE_OPTIONS="--require <dieser Pfad>". Die Uhr laeuft ab diesem Zeitpunkt
// normal weiter. Damit haengen Tests mit Lieferung (lieferungOffen) nicht von der Tageszeit ab.
'use strict';
const fest = process.env.UHR_ATTRAPPE;
if (fest) {
  const Echt = Date;
  const start = Echt.now();
  const basis = Echt.parse(fest);
  if (Number.isNaN(basis)) throw new Error('UHR_ATTRAPPE ungueltig: ' + fest);
  const jetzt = () => basis + (Echt.now() - start);
  class Uhr extends Echt {
    constructor(...a) { if (a.length === 0) super(jetzt()); else super(...a); }
    static now() { return jetzt(); }
  }
  // mongoose erkennt Schema-Typen am Namen
  Object.defineProperty(Uhr, 'name', { value: 'Date' });
  globalThis.Date = Uhr;
}
