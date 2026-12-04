// Lists all warehouses of a savegame: node tools/inspect.js <spielstand.sav>
"use strict";
const fs = require("fs");
const path = require("path");
const C = require(path.join(__dirname, "..", "src", "core.js"));

if (process.argv.length < 3) { console.error("Aufruf: node tools/inspect.js <spielstand.sav>"); process.exit(1); }
const save = C.parseSave(new Uint8Array(fs.readFileSync(process.argv[2])));
console.log(`Karte: ${save.mapName} | Spieldaten-Version: ${save.gdVersion} | Lager: ${save.warehouses.length}`);
for (const w of save.warehouses) {
  const inv = C.readInv(save, w);
  const goods = inv.goods.map((g, i) => g.r ? `${C.GOODS[i]} ${g.r}` : "").filter(Boolean).join(", ");
  console.log(`\nSpieler ${w.player + 1} · ${w.type} (${w.x}/${w.y})\n  ${goods || "keine Waren"}`);
}
console.log("\nGesamtbestand gefunden für Spieler:", Object.keys(save.globals).map(p => Number(p) + 1).join(", ") || "keinen");
