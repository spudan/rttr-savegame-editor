// Lists all warehouses and military buildings of a savegame: node tools/inspect.js <spielstand.sav>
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
const pls = [...new Set(save.military.map(m => m.player))].sort((a, b) => a - b);
for (const pl of pls) {
  const ms = save.military.filter(m => m.player === pl).map(m => [m, C.readMil(save, m)]);
  const n = f => ms.filter(f).length, sum = f => ms.reduce((a, x) => a + f(x), 0);
  console.log(`\nSpieler ${pl + 1} · ${ms.length} Militärgebäude: Münzzufuhr an ${n(x => x[1].coinsOn)}, Münzen ${sum(x => x[1].coins)}/${sum(x => x[0].maxCoins)}` +
    (save.leather ? `, Rüstungszufuhr an ${n(x => x[1].armorOn)}, Rüstungen ${sum(x => x[1].armor)}/${sum(x => x[0].maxArmor)}` : ""));
}
if (save.milSkipped.length) console.log(`\nNicht sicher gelesene Militärgebäude: ${save.milSkipped.length}`);
console.log("\nGesamtbestand gefunden für Spieler:", Object.keys(save.globals).map(p => Number(p) + 1).join(", ") || "keinen");
