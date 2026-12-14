// SPDX-License-Identifier: GPL-3.0-or-later
// RttR savegame warehouse editor core (no dependencies)
"use strict";

// ---------------- bzip2 decoder ----------------
function bunzip2(src) {
  let pos = 0, bitBuf = 0, bitCnt = 0;
  function bits(n) {
    let r = 0;
    while (n > 0) {
      if (bitCnt === 0) {
        if (pos >= src.length) throw new Error("bzip2: Datenende erreicht");
        bitBuf = src[pos++]; bitCnt = 8;
      }
      const take = Math.min(n, bitCnt);
      const shift = bitCnt - take;
      r = (r * (1 << take)) + ((bitBuf >>> shift) & ((1 << take) - 1));
      bitCnt -= take; n -= take;
    }
    return r;
  }
  if (bits(8) !== 0x42 || bits(8) !== 0x5a || bits(8) !== 0x68) throw new Error("Kein bzip2-Block");
  const level = bits(8) - 0x30;
  if (level < 1 || level > 9) throw new Error("bzip2: ungültige Blockgröße");
  const maxBlock = level * 100000;
  const out = [];
  let outLen = 0;
  const tt = new Uint32Array(maxBlock);

  for (;;) {
    const m1 = bits(24), m2 = bits(24);
    if (m1 === 0x177245 && m2 === 0x385090) { bits(32); break; }
    if (m1 !== 0x314159 || m2 !== 0x265359) throw new Error("bzip2: ungültiger Blockkopf");
    bits(32); // block CRC
    if (bits(1)) throw new Error("bzip2: randomisierte Blöcke nicht unterstützt");
    const origPtr = bits(24);
    // symbol map
    const used = bits(16);
    const seqToUnseq = [];
    for (let i = 0; i < 16; i++) {
      if (used & (0x8000 >>> i)) {
        const k = bits(16);
        for (let j = 0; j < 16; j++) if (k & (0x8000 >>> j)) seqToUnseq.push(i * 16 + j);
      }
    }
    const nInUse = seqToUnseq.length;
    const alphaSize = nInUse + 2;
    const nGroups = bits(3);
    if (nGroups < 2 || nGroups > 6) throw new Error("bzip2: ungültige Gruppenzahl");
    const nSelectors = bits(15);
    const mtfGroups = [0, 1, 2, 3, 4, 5].slice(0, nGroups);
    const selectors = new Uint8Array(nSelectors);
    for (let i = 0; i < nSelectors; i++) {
      let j = 0;
      while (bits(1)) { j++; if (j >= nGroups) throw new Error("bzip2: Selektorfehler"); }
      const v = mtfGroups[j];
      mtfGroups.splice(j, 1); mtfGroups.unshift(v);
      selectors[i] = v;
    }
    // code lengths + decode tables
    const tables = [];
    for (let g = 0; g < nGroups; g++) {
      const lens = new Uint8Array(alphaSize);
      let cur = bits(5);
      for (let s = 0; s < alphaSize; s++) {
        for (;;) {
          if (cur < 1 || cur > 20) throw new Error("bzip2: Codelänge");
          if (!bits(1)) break;
          cur += bits(1) ? -1 : 1;
        }
        lens[s] = cur;
      }
      let minLen = 32, maxLen = 0;
      for (const l of lens) { if (l < minLen) minLen = l; if (l > maxLen) maxLen = l; }
      // canonical: limit/base/perm
      const perm = [];
      for (let l = minLen; l <= maxLen; l++) for (let s = 0; s < alphaSize; s++) if (lens[s] === l) perm.push(s);
      const limit = new Int32Array(maxLen + 2), base = new Int32Array(maxLen + 2);
      let code = 0, idx = 0;
      for (let l = minLen; l <= maxLen; l++) {
        let cnt = 0;
        for (let s = 0; s < alphaSize; s++) if (lens[s] === l) cnt++;
        base[l] = idx - code;          // perm index = code + base
        code += cnt; idx += cnt;
        limit[l] = code - 1;           // max code of this length
        code <<= 1;
      }
      tables.push({ minLen, maxLen, limit, base, perm });
    }
    // decode MTF/RLE2 symbols
    const mtf = [];
    for (let i = 0; i < 256; i++) mtf.push(i);
    const unzftab = new Uint32Array(256);
    let count = 0, runPos = 0, run = 0, selIdx = 0, groupLeft = 0, tbl = null;
    function flushRun() {
      if (run > 0) {
        const b = seqToUnseq[mtf[0]];
        if (count + run > maxBlock) throw new Error("bzip2: Block zu groß");
        unzftab[b] += run;
        for (let i = 0; i < run; i++) tt[count++] = b;
        run = 0; runPos = 0;
      }
    }
    for (;;) {
      if (groupLeft === 0) {
        if (selIdx >= nSelectors) throw new Error("bzip2: Selektoren erschöpft");
        tbl = tables[selectors[selIdx++]]; groupLeft = 50;
      }
      groupLeft--;
      let l = tbl.minLen, c = bits(l);
      while (c > tbl.limit[l]) { l++; if (l > tbl.maxLen) throw new Error("bzip2: Huffmanfehler"); c = (c << 1) | bits(1); }
      const sym = tbl.perm[c + tbl.base[l]];
      if (sym <= 1) { // RUNA / RUNB
        run += (sym + 1) << runPos; runPos++;
        continue;
      }
      flushRun();
      if (sym === alphaSize - 1) break; // EOB
      const k = sym - 1;
      const v = mtf[k];
      mtf.splice(k, 1); mtf.unshift(v);
      const b = seqToUnseq[v];
      if (count >= maxBlock) throw new Error("bzip2: Block zu groß");
      unzftab[b]++;
      tt[count++] = b;
    }
    if (origPtr >= count) throw new Error("bzip2: origPtr");
    // inverse BWT
    const cftab = new Uint32Array(256);
    for (let i = 0, s = 0; i < 256; i++) { cftab[i] = s; s += unzftab[i]; }
    for (let i = 0; i < count; i++) {
      const b = tt[i] & 0xff;
      tt[cftab[b]] |= (i << 8);
      cftab[b]++;
    }
    // undo RLE1 while walking
    // runs of 4 equal bytes plus a count byte expand up to 51x, so the buffer grows on demand
    let block = new Uint8Array(count * 2 + 300);
    const grow = need => { const nb = new Uint8Array(Math.max(need, block.length * 2)); nb.set(block); block = nb; };
    let bl = 0;
    let p = tt[origPtr] >>> 8;
    let last = -1, same = 0;
    for (let i = 0; i < count; i++) {
      const e = tt[p]; const b = e & 0xff; p = e >>> 8;
      if (same === 4) {
        if (bl + b > block.length) grow(bl + b);
        block.fill(last, bl, bl + b); bl += b;
        same = 0; last = -1;
        continue;
      }
      if (b === last) same++; else { same = 1; last = b; }
      if (bl >= block.length) grow(bl + 1);
      block[bl++] = b;
    }
    out.push(block.subarray(0, bl)); outLen += bl;
    // clear high bits for next block
    tt.fill(0, 0, count);
  }
  const res = new Uint8Array(outLen);
  let o = 0;
  for (const b of out) { res.set(b, o); o += b.length; }
  return res;
}

// ---------------- names ----------------
const GOODS = ["Bier","Zange","Hammer","Axt","Säge","Spitzhacke","Schaufel","Schmelztiegel","Angel","Sense",
  "Wasser (leer, ungenutzt)","Wasser","Beil","Nudelholz","Bogen","Boot","Schwert","Eisen","Mehl","Fisch","Brot",
  "Schild","Holz","Bretter","Steine","Schild (Wikinger)","Schild (Afrikaner)","Getreide","Münzen","Gold","Eisenerz",
  "Kohle","Fleisch","Schinken","Schild (Japaner)","Trauben","Wein","Felle","Leder","Rüstung"];
const JOBS = ["Träger/Gehilfe","Holzfäller","Fischer","Förster","Schreiner","Steinmetz","Jäger","Bauer","Müller",
  "Bäcker","Metzger","Bergmann","Brauer","Schweinezüchter","Eselzüchter","Eisengießer","Münzpräger","Schlosser",
  "Waffenschmied","Bauarbeiter","Planierer","Gefreiter","Obergefreiter","Unteroffizier","Offizier","General",
  "Geologe","Schiffsbauer","Späher","Packesel","Bootsträger","Köhler","Weinbauer","Winzer","Tempeldiener",
  "Abdecker","Gerber","Lederer"];

// ---------------- savegame parsing ----------------
function u32le(b, p) { return (b[p] | (b[p+1] << 8) | (b[p+2] << 16)) + b[p+3] * 0x1000000; }
function u32be(b, p) { return b[p] * 0x1000000 + ((b[p+1] << 16) | (b[p+2] << 8) | b[p+3]); }
function u16be(b, p) { return (b[p] << 8) | b[p+1]; }
function putU32be(b, p, v) { b[p] = (v >>> 24) & 255; b[p+1] = (v >>> 16) & 255; b[p+2] = (v >>> 8) & 255; b[p+3] = v & 255; }
function putU32le(b, p, v) { b[p] = v & 255; b[p+1] = (v >>> 8) & 255; b[p+2] = (v >>> 16) & 255; b[p+3] = (v >>> 24) & 255; }

const td = (typeof TextDecoder !== "undefined") ? new TextDecoder("utf-8") : null;
function shortString(b, p) {
  const n = b[p];
  let s = td ? td.decode(b.subarray(p + 1, p + 1 + n)) : Buffer.from(b.subarray(p + 1, p + 1 + n)).toString("utf8");
  return { s: s.replace(/\0+$/, ""), next: p + 1 + n };
}

function parseSave(file) {
  if (String.fromCharCode(...file.subarray(0, 6)) !== "RTTRSV") throw new Error("Keine Return-to-the-Roots-Speicherdatei (Signatur fehlt).");
  const major = file[6], minor = file[7];
  let p = 8 + 8 + 8;
  let r = shortString(file, p); const mapName = r.s; p = r.next;
  const nNames = u32le(file, p); p += 4;
  const names = [];
  for (let i = 0; i < nNames; i++) { r = shortString(file, p); names.push(r.s); p = r.next; }
  const startGF = u32le(file, p); p += 4;
  let slots = null; // player names by slot (the name list above only holds used slots)
  try { slots = readPlayerSlots(file, p + 4, u32le(file, p), minor); } catch (e) { slots = null; }
  { const L = u32le(file, p); p += 4 + L; } // player data
  const addons = readAddons(file, p + 4, u32le(file, p)); // GGS
  { const L = u32le(file, p); p += 4 + L; }
  const flagPos = p;
  const flag = u32le(file, p);
  let data;
  if (flag === 1) {
    const ulen = u32le(file, p + 4), clen = u32le(file, p + 8);
    data = bunzip2(file.subarray(p + 12, p + 12 + clen));
    if (data.length !== ulen) throw new Error("Entpackte Länge stimmt nicht (" + data.length + " statt " + ulen + ").");
  } else {
    data = file.slice(p + 4, p + 4 + flag);
    if (data.length !== flag) throw new Error("Datei unvollständig.");
  }
  if (String.fromCharCode(data[0], data[1], data[2]) !== "VER") throw new Error("Spieldaten haben unerwartetes Format.");
  const gdVersion = u32be(data, 4);
  const save = { file, major, minor, mapName, names, slots, flagPos, data, gdVersion, startGF, addons };
  save.leather = gdVersion >= 12 && !!addons[ADDON_LEATHER];
  findWarehouses(save);
  findGlobals(save);
  findMilitary(save);
  return save;
}

// player data blob: u8 count, then per slot: state (0 free, 1 human, 2 locked, 3 AI),
// for used slots [AI type, level], name (u32 length + bytes), [portrait u32], nation, color u32, team
function readPlayerSlots(b, p, len, minor) {
  const end = p + len, n = b[p++], res = [];
  for (let i = 0; i < n; i++) {
    const st = b[p++];
    if (st !== 1 && st !== 3) { res.push(null); continue; }
    if (st === 3) p += 2;
    const L = u32be(b, p); p += 4;
    if (p + L > end) throw new Error("player data");
    res.push((td ? td.decode(b.subarray(p, p + L)) : Buffer.from(b.subarray(p, p + L)).toString("utf8")).replace(/\0+$/, ""));
    p += L + (minor >= 1 ? 4 : 0) + 1 + 4 + 1;
  }
  if (p > end) throw new Error("player data");
  return res;
}

// GlobalGameSettings blob: 7 bytes of settings, then addon count and (id, status) pairs (big endian)
const ADDON_LEATHER = 0x01000001;
function readAddons(b, p, len) {
  const res = {};
  if (len < 11) return res;
  const n = u32be(b, p + 7);
  if (11 + 8 * n > len) return res;
  for (let i = 0; i < n; i++) res[u32be(b, p + 11 + 8 * i)] = u32be(b, p + 15 + 8 * i);
  return res;
}

function layout(v) {
  if (v >= 12) return { NG: 40, NJ: 38, armored: true };
  if (v === 11) return { NG: 37, NJ: 35, armored: false };
  return { NG: 35, NJ: 32, armored: false };
}

function findWarehouses(save) {
  const u = save.data;
  const L = layout(save.gdVersion);
  save.NG = L.NG; save.NJ = L.NJ;
  const N = L.NG + L.NJ, INV = 9 * N, ARM = L.armored ? 40 : 0;
  function valid(p) {
    for (let i = 0; i < N; i++) {
      const q = p + 9 * i;
      if (u[q + 8] > 7 || u32be(u, q) > 1000000 || u32be(u, q + 4) > 1000000) return false;
    }
    return true;
  }
  const res = [];
  const end = u.length - 16;
  for (let o = 0; o < end; o++) {
    if (u[o + 4] !== 0) continue;
    const got = u[o + 5];
    if (got !== 2 && got !== 4) continue; // 2 = HQ, 4 = Lagerhaus
    const oid = u32be(u, o);
    if (oid === 0 || oid > 5000000) continue;
    const x = u16be(u, o + 7), y = u16be(u, o + 9), pl = u[o + 11];
    if (pl > 15 || x > 1024 || y > 1024) continue;
    // noBase::nop must be NodalObjectType::Building (6); a building only has a road
    // towards its flag (direction 4), so routes 0..3 are null and route 4 is set
    if (u[o + 6] !== 6) continue;
    let routesOk = true;
    for (let k = o + 12; k < o + 28; k++) if (u[k] !== 0) { routesOk = false; break; }
    if (!routesOk || u32be(u, o + 28) === 0) continue;
    const sc = (0xFFFF ^ got ^ oid) & 0xFFFF, s1 = sc >> 8, s2 = sc & 255;
    const start = o + 12, lim = Math.min(u.length - 1, start + 600000);
    for (let e = start; e < lim; e++) {
      if (u[e] !== s1 || u[e + 1] !== s2) continue;
      let pInv;
      if (got === 2) { if (u[e - 1] > 1) continue; pInv = e - 1 - ARM - INV; }
      else pInv = e - ARM - INV;
      if (pInv > start && valid(pInv) && !res.some(r => r.inv === pInv)) {
        res.push({ type: got === 2 ? "Hauptquartier" : "Lagerhaus", objId: oid, player: pl, x, y, inv: pInv,
                   armPos: L.armored ? pInv + INV : -1 });
        break;
      }
    }
  }
  save.warehouses = res;
}

function readInv(save, w) {
  const u = save.data, goods = [], jobs = [];
  for (let i = 0; i < save.NG; i++) goods.push({ v: u32be(u, w.inv + 9 * i), r: u32be(u, w.inv + 9 * i + 4) });
  for (let i = 0; i < save.NJ; i++) { const q = w.inv + 9 * (save.NG + i); jobs.push({ v: u32be(u, q), r: u32be(u, q + 4) }); }
  return { goods, jobs };
}

// Find each player's global inventory (goods array followed by people array, big endian u32)
function findGlobals(save) {
  const u = save.data, NG = save.NG, NJ = save.NJ;
  const players = [...new Set(save.warehouses.map(w => w.player))];
  save.globals = {};
  for (const pl of players) {
    const sg = new Array(NG).fill(0), sj = new Array(NJ).fill(0);
    for (const w of save.warehouses.filter(w => w.player === pl)) {
      const inv = readInv(save, w);
      inv.goods.forEach((g, i) => sg[i] += g.r);
      inv.jobs.forEach((j, i) => sj[i] += j.r);
    }
    const sumG = sg.reduce((a, b) => a + b, 0);
    let best = null;
    const len = 4 * (NG + NJ);
    for (let p = 0; p + len <= u.length; p++) {
      let ok = true, diff = 0;
      for (let i = 0; i < NG; i++) {
        const v = u32be(u, p + 4 * i);
        if (v < sg[i] || v > 1000000) { ok = false; break; }
        diff += v - sg[i];
      }
      if (!ok) continue;
      for (let i = 0; i < NJ; i++) {
        const v = u32be(u, p + 4 * (NG + i));
        if (v < sj[i] || v > 1000000) { ok = false; break; }
      }
      if (!ok) continue;
      if (diff > 2000 + sumG) continue;
      if (!best || diff < best.diff) best = { pos: p, diff, count: 1 };
      else if (diff === best.diff) best.count++;
    }
    if (best && best.count === 1) save.globals[pl] = best.pos;
  }
  // a position claimed by two players is ambiguous -> drop
  const seen = {};
  for (const pl in save.globals) { const q = save.globals[pl]; (seen[q] = seen[q] || []).push(pl); }
  for (const q in seen) if (seen[q].length > 1) for (const pl of seen[q]) delete save.globals[pl];
}

// ---------------- military buildings ----------------
// nobMilitary layout (s25client, game data version 12..15), after the common building header:
//   nobBaseMilitary: leave_house, leaving_event, go_out, [age < v14], troops_on_mission, aggressors,
//                    aggressive_defenders, defender_
//   nobMilitary:     new_built, numCoins, coinsDisabled, frontier_distance, size, capturing,
//                    capturing_soldiers, gold_order_event, upgrade_event, ordered_troops, ordered_coins,
//                    troops, far_away_capturers, troop_limits[5], numArmor, armorAllowed,
//                    armor_order_event, armor_upgrade_event, ordered_armor, safety code
// Embedded objects and events are written inline the first time they are referenced, so the parser
// follows every possible reading and only accepts a building whose fields are unambiguous.
const MIL_NAMES = { 1: "Baracke", 2: "Wachstube", 4: "Wachturm", 9: "Festung" }; // BuildingType
const MIL_SIZE = { 1: 0, 2: 1, 4: 2, 9: 3 };
const MAX_TROOPS = [2, 3, 6, 9], MAX_COINS = [1, 2, 4, 6], MAX_ARMOR = [1, 2, 4, 6];
const GOT_MIL = 3, GOT_SOLDIER = 12, GOT_ROAD = 56, GOT_WARE = 57;
const GOOD_COINS = 28, GOOD_ARMOR = 39;
const EV_UPGRADE = 2, EV_ARMOR_UPGRADE = 4;

function findMilitary(save) {
  save.military = []; save.milSkipped = [];
  if (save.gdVersion < 12) return;
  const u = save.data, n = u.length;
  const b8 = p => (p < n ? u[p] : 255);
  const b16 = p => (p + 2 <= n ? u16be(u, p) : -1);
  const b32 = p => (p + 4 <= n ? u32be(u, p) : 0xFFFFFFFF);
  const idOk = id => id > 0 && id < 0x1000000;
  const code = (got, id) => (0xFFFF ^ got ^ id) & 0xFFFF;
  const LIM = 48;
  const uniq = a => (a.length > 1 ? [...new Set(a)] : a).slice(0, LIM);
  const step = (ps, f) => uniq(ps.flatMap(f));
  const ageBytes = save.gdVersion < 14 ? 4 : 0;
  const codes = codeIndex(u);

  function varsize(p) {
    let r = 0;
    for (let i = 0; i < 5; i++) { const c = b8(p + i); r += (c & 0x7f) * 2 ** (7 * i); if (!(c & 0x80)) return [r, p + i + 1]; }
    return null;
  }
  // event slot: null, an already written event, or an inline event of `owner`
  function event(p, owner, ids) {
    const inst = b32(p);
    if (inst === 0) return [p + 4];
    if (inst >= 0x10000000) return [];
    const r = [p + 4];
    if (b32(p + 4) === owner && (!ids || ids.includes(b32(p + 16))) && b16(p + 20) === ((0xFFFF ^ inst) & 0xFFFF)) r.push(p + 22);
    return r;
  }
  // object slot: null, reference, or the object written inline. The type id follows the object id
  // unless the slot implies it (got). Inline objects are read exactly where a reader exists,
  // otherwise skipped to the next few occurrences of their safety code.
  function obj(p, got, nonNull) {
    const id = b32(p);
    if (id === 0) return nonNull ? [] : [p + 4];
    if (!idOk(id)) return [];
    const r = [p + 4];
    let g = got, body = p + 4;
    if (!g) { g = b16(p + 4); body = p + 6; if (g < 2 || g > 80) return r; }
    const exact = READERS[g] ? READERS[g](body, id, g) : [];
    if (exact.length) return r.concat(exact);
    return r.concat(codes.after(code(g, id), body, 3).map(q => q + 2));
  }
  // soldier figures: noFigure + nofSoldier, then the part of the concrete class
  function soldierBody(p, id, got) {
    if (b8(p) !== 9 || b8(p + 5) > 5) return []; // nop Figure, pos, move dir
    const out = [];
    for (const a of event(p + 7, id)) {
      let q = a + 8; // pause event
      if (b8(q) > 1) continue; q++;
      const fs = b8(q++); if (fs > 3) continue;
      const job = b8(q++); if (job < 21 || job > 25) continue;
      q++; // player
      let qs = obj(q, GOT_ROAD).map(c => c + 2); // road segment, rs_pos
      qs = qs.filter(c => b8(c) <= 1 && b8(c + 1) <= 1 && b8(c + 2) <= 1).map(c => c + 3);
      if (fs <= 1) qs = step(qs, c => obj(c, 0)); // goal
      qs = qs.filter(c => b8(c) <= 1).map(c => c + 1 + (fs === 2 ? 16 : 0)); // waiting, wander state
      if (fs !== 1 && fs !== 2) qs = step(qs, c => obj(c, 0)); // home building
      qs = qs.map(c => c + 1); // hitpoints
      if (got === GOT_SOLDIER) qs = step(qs, c => event(c, id)); // healing event
      else {
        qs = qs.filter(c => b8(c) <= 19);
        const ends = [];
        for (const c of qs) {
          const st = b8(c), active = st > 1;
          let rs = obj(c + 1, 0).map(d => d + 4); // enemy, fight spot
          if (got === 10) { // attacker
            if (active) {
              rs = step(rs, d => obj(d, 0)).filter(d => b8(d) <= 1); // attacked goal, mayBeHunted
              rs = rs.flatMap(d => { const vs = varsize(d + 1); return vs && vs[0] <= 16 ? [vs[1] + vs[0]] : []; });
              rs = step(rs, d => obj(d, 9)).map(d => d + 2); // hunting defender, radius
              if (st === 7) rs = step(rs, d => event(d, id));
              rs = rs.map(d => d + 12); // harbor, ship pos, ship id
            }
          } else if (got === 9) { // aggressive defender
            if (active) rs = step(step(rs, d => obj(d, 10)), d => obj(d, 0));
          } else if (st !== 0) rs = step(rs, d => obj(d, 10)); // defender
          ends.push(...rs);
        }
        qs = uniq(ends);
      }
      for (const c of qs) if (b16(c) === code(got, id)) out.push(c + 2);
    }
    return uniq(out);
  }
  function wareBody(q, id) {
    if (b8(q) > 6 || b8(q + 1) > 10) return [];
    let qs = obj(q + 2, 0).filter(c => b8(c) === GOOD_COINS || b8(c) === GOOD_ARMOR || b8(c) < 40);
    qs = step(qs.map(c => c + 1), c => obj(c, 0)).map(c => c + 4); // type, goal, next harbor
    return qs.filter(c => b16(c) === code(GOT_WARE, id)).map(c => c + 2);
  }
  const READERS = { 9: soldierBody, 10: soldierBody, 11: soldierBody, 12: soldierBody, [GOT_WARE]: wareBody };
  function container(ps, max, item) {
    const out = [];
    for (const p of ps) {
      const vs = varsize(p); if (!vs || vs[0] > max) continue;
      let cur = [vs[1]];
      for (let i = 0; i < vs[0] && cur.length; i++) cur = step(cur, item);
      out.push(...cur);
    }
    return uniq(out);
  }
  // from the building type byte up to and including upgrade_event
  function heads(b, oid) {
    const bt = b8(b); if (!(bt in MIL_SIZE)) return [];
    const size = MIL_SIZE[bt], nation = b8(b + 1);
    if (nation > 4) return [];
    const dx = b32(b + 2) | 0, dy = b32(b + 6) | 0;
    if (Math.abs(dx) > 0x1000000 || Math.abs(dy) > 0x1000000 || b8(b + 10) > 50) return []; // door offset (1000000 = none)
    let ps = container([b + 11], 30, p => obj(p, 0, true)); // leave_house
    ps = step(ps, p => event(p, oid, [0]));
    ps = ps.filter(p => b8(p) <= 1).map(p => p + 1 + ageBytes); // go_out, age
    ps = container(ps, 100, p => obj(p, 0, true)); // troops_on_mission
    ps = container(ps, 200, p => obj(p, 10, true)); // aggressors
    ps = container(ps, 200, p => obj(p, 9, true)); // aggressive_defenders
    ps = step(ps, p => obj(p, 11)); // defender_
    const res = [];
    for (const s of ps) {
      if (b8(s) > 1 || b8(s + 1) > MAX_COINS[size] || b8(s + 2) > 1 || b8(s + 3) > 3 || b8(s + 4) !== size ||
          b8(s + 5) > 1 || b32(s + 6) > 100) continue;
      for (const g of event(s + 10, oid, [1]))
        for (const a of event(g, oid, [EV_UPGRADE])) res.push({ s, upg: g, after: a, bt, size, nation });
    }
    return res;
  }
  // from troop_limits to the end of ordered_armor
  function tails(t, oid, size) {
    for (let i = 0; i < 5; i++) if (b8(t + i) > MAX_TROOPS[size]) return [];
    if (b8(t + 5) > MAX_ARMOR[size] || b8(t + 6) > 1) return [];
    const res = [];
    for (const a of event(t + 7, oid, [3]))
      for (const c of event(a, oid, [EV_ARMOR_UPGRADE]))
        for (const e of container([c], MAX_ARMOR[size], p => obj(p, GOT_WARE, true))) res.push({ t, armUp: a, end: e });
    return res;
  }
  function parseAt(b, oid) {
    const hs = heads(b, oid);
    if (!hs.length) return null;
    const endCode = code(GOT_MIL, oid), found = [];
    for (const h of hs) {
      let qs = container([h.after], 9, p => obj(p, GOT_SOLDIER, true)); // ordered_troops
      qs = container(qs, 6, p => obj(p, GOT_WARE, true)); // ordered_coins
      qs = container(qs, 9, p => obj(p, GOT_SOLDIER, true)); // troops
      qs = container(qs, 100, p => obj(p, 10, true)); // far_away_capturers
      for (const t of qs) for (const r of tails(t, oid, h.size)) if (b16(r.end) === endCode) found.push({ h, ...r });
    }
    if (!found.length) return { fail: true };
    const key = f => [f.h.s, f.h.upg, f.t, f.armUp].join();
    if (new Set(found.map(key)).size > 1) return { fail: true, ambiguous: true };
    return found[0];
  }

  for (let o = 0; o + 40 < n; o++) {
    if (u[o + 4] !== 0 || u[o + 5] !== GOT_MIL || u[o + 6] !== 6) continue;
    const oid = u32be(u, o);
    if (!idOk(oid)) continue;
    const x = u16be(u, o + 7), y = u16be(u, o + 9), pl = u[o + 11];
    if (pl > 15 || x > 1024 || y > 1024) continue;
    let routesOk = true;
    for (let k = o + 12; k < o + 28; k++) if (u[k] !== 0) { routesOk = false; break; }
    const rs = u32be(u, o + 28);
    if (!routesOk || !idOk(rs)) continue;
    // the road to the flag is either a reference (fixed offsets) or written inline (ends with its safety code)
    let r = u32be(u, o + 32) === 0 ? parseAt(o + 36, oid) : null;
    if (!r || r.fail) {
      r = null;
      for (const q of codes.after(code(GOT_ROAD, rs), o + 32, 8)) {
        if (u32be(u, q + 2) !== 0 || !heads(q + 6, oid).length) continue;
        r = parseAt(q + 6, oid);
        if (!r.fail) break;
      }
    }
    if (!r || r.fail) { save.milSkipped.push({ objId: oid, x, y, player: pl }); continue; }
    const s = r.h.s, t = r.t;
    save.military.push({
      objId: oid, player: pl, x, y, bt: r.h.bt, type: MIL_NAMES[r.h.bt], size: r.h.size, nation: r.h.nation,
      pNewBuilt: s, pCoins: s + 1, pCoinsOff: s + 2, pUpgEv: r.h.upg, pArmor: t + 5, pArmorOn: t + 6, pArmorUpEv: r.armUp,
      maxCoins: MAX_COINS[r.h.size], maxArmor: MAX_ARMOR[r.h.size]
    });
  }
}

// positions of every 16-bit value in the data, for finding safety codes quickly
function codeIndex(u) {
  const n = Math.max(0, u.length - 1), start = new Uint32Array(65537);
  for (let i = 0; i < n; i++) start[((u[i] << 8) | u[i + 1]) + 1]++;
  for (let c = 0; c < 65536; c++) start[c + 1] += start[c];
  const fill = start.slice(0, 65536), pos = new Uint32Array(n);
  for (let i = 0; i < n; i++) pos[fill[(u[i] << 8) | u[i + 1]]++] = i;
  return {
    after(c, from, k) { // first k positions >= from holding the value c
      let lo = start[c], hi = start[c + 1];
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (pos[mid] < from) lo = mid + 1; else hi = mid; }
      const r = [];
      for (let i = lo; i < start[c + 1] && r.length < k; i++) r.push(pos[i]);
      return r;
    }
  };
}

function readMil(save, m) {
  const u = save.data;
  return {
    newBuilt: u[m.pNewBuilt] === 1, coins: u[m.pCoins], coinsOn: u[m.pCoinsOff] === 0,
    armor: u[m.pArmor], armorOn: u[m.pArmorOn] === 1,
    upgEv: u32be(u, m.pUpgEv), armorUpEv: u32be(u, m.pArmorUpEv)
  };
}

// EventManager (written after the map): u32 count, the events (references, or inline for events no
// object points to), u32 next instance id. Every active event is written inline exactly once, so the
// list is the one that holds exactly the inline events found elsewhere.
function findEventManager(save) {
  const u = save.data, n = u.length, gf = save.startGF;
  const inlineAt = q => {
    if (q + 22 > n) return 0;
    const inst = u32be(u, q);
    if (inst === 0 || inst >= 0x10000000 || u16be(u, q + 20) !== ((0xFFFF ^ inst) & 0xFFFF)) return 0;
    const obj = u32be(u, q + 4), start = u32be(u, q + 8), len = u32be(u, q + 12);
    return obj > 0 && obj < 0x1000000 && start <= gf && start + len > gf && len < 1000000 && u32be(u, q + 16) < 64 ? inst : 0;
  };
  const known = [];
  for (let q = 0; q + 22 <= n; q++) { const inst = inlineAt(q); if (inst) known.push({ q, inst }); }
  if (!known.length) return null;
  const hits = [];
  for (let p = 0; p + 8 <= n; p++) {
    const cnt = u32be(u, p);
    if (cnt !== known.length || p + 8 + 4 * cnt > n) continue;
    let q = p + 4, ok = true, maxId = 0;
    const ids = new Set();
    for (let i = 0; i < cnt; i++) {
      if (q + 4 > n) { ok = false; break; }
      const inst = u32be(u, q);
      if (inst === 0 || inst >= 0x10000000 || ids.has(inst)) { ok = false; break; }
      ids.add(inst); if (inst > maxId) maxId = inst;
      q += inlineAt(q) === inst ? 22 : 4;
    }
    if (!ok || q + 4 > n) continue;
    const ctr = u32be(u, q);
    if (ctr <= maxId || ctr >= 0x10000000) continue;
    const before = known.filter(k => k.q < p);
    if (!before.length || before.some(k => !ids.has(k.inst))) continue;
    hits.push({ pos: p, count: cnt, end: q, ctr });
    if (hits.length > 1) return null;
  }
  return hits.length === 1 ? hits[0] : null;
}

// changes: array of {m, coinsOn?, armorOn?, coins?, armor?}
// Toggles are written in place. Filling a building also gives it its promotion event if it has none,
// otherwise the game would only start promoting once the next soldier or coin arrives.
function applyMilitary(save, changes) {
  const u = save.data, inserts = [];
  for (const c of changes) {
    const m = c.m, st = readMil(save, m), gp = save.globals[m.player];
    if (c.coinsOn !== undefined) u[m.pCoinsOff] = c.coinsOn ? 0 : 1;
    if (c.armorOn !== undefined) u[m.pArmorOn] = c.armorOn ? 1 : 0;
    const fills = [["coins", m.pCoins, m.maxCoins, GOOD_COINS, st.upgEv, m.pUpgEv, EV_UPGRADE],
                   ["armor", m.pArmor, m.maxArmor, GOOD_ARMOR, st.armorUpEv, m.pArmorUpEv, EV_ARMOR_UPGRADE]];
    for (const [k, pos, max, good, ev, evPos, evId] of fills) {
      if (c[k] === undefined) continue;
      const v = Math.max(0, Math.min(max, c[k])), delta = v - u[pos];
      if (!delta) continue;
      u[pos] = v;
      if (gp !== undefined) { const q = gp + 4 * good; putU32be(u, q, Math.max(0, u32be(u, q) + delta)); }
      if (v > 0 && !ev) inserts.push({ m, pos: evPos, id: evId });
    }
  }
  if (!inserts.length) return;
  const em = findEventManager(save);
  if (!em) throw new Error("Die Ereignisliste des Spiels wurde nicht gefunden, deshalb kann ich keine Gebäude füllen.");
  const edits = []; // {pos, del, bytes}
  let ctr = em.ctr;
  const refs = new Uint8Array(4 * inserts.length);
  inserts.forEach((ins, i) => {
    const inst = ctr++, ev = new Uint8Array(22);
    putU32be(ev, 0, inst); putU32be(ev, 4, ins.m.objId); putU32be(ev, 8, save.startGF);
    putU32be(ev, 12, 100 + (ins.m.objId * 7 + i * 53) % 300); putU32be(ev, 16, ins.id);
    ev[20] = ((0xFFFF ^ inst) >> 8) & 255; ev[21] = (0xFFFF ^ inst) & 255;
    edits.push({ pos: ins.pos, del: 4, bytes: ev });
    putU32be(refs, 4 * i, inst);
  });
  putU32be(u, em.pos, em.count + inserts.length);
  putU32be(u, em.end, ctr);
  edits.push({ pos: em.end, del: 0, bytes: refs });
  edits.sort((a, b) => a.pos - b.pos);
  const out = new Uint8Array(u.length + edits.reduce((a, e) => a + e.bytes.length - e.del, 0));
  let src = 0, dst = 0;
  for (const e of edits) {
    out.set(u.subarray(src, e.pos), dst); dst += e.pos - src;
    out.set(e.bytes, dst); dst += e.bytes.length;
    src = e.pos + e.del;
  }
  out.set(u.subarray(src), dst);
  save.data = out;
  save.reparse = true; // positions changed
}

// changes: array of {w, kind:'g'|'j', idx, value}
function applyChanges(save, changes) {
  const u = save.data;
  for (const c of changes) {
    const q = c.w.inv + 9 * (c.kind === "g" ? c.idx : save.NG + c.idx);
    const v = u32be(u, q), r = u32be(u, q + 4);
    const delta = c.value - r;
    if (delta === 0) continue;
    const nv = Math.max(0, v + delta);
    putU32be(u, q, nv); putU32be(u, q + 4, c.value);
    const gp = save.globals[c.w.player];
    if (gp !== undefined) {
      const gq = gp + 4 * (c.kind === "g" ? c.idx : save.NG + c.idx);
      putU32be(u, gq, Math.max(0, u32be(u, gq) + delta));
    }
    // armored soldiers must not exceed soldier count (in the warehouse and in the player's total)
    if (c.kind === "j" && c.w.armPos >= 0 && c.idx >= 21 && c.idx <= 25) {
      const rank = c.idx - 21;
      const av = c.w.armPos + 4 * rank, ar = c.w.armPos + 20 + 4 * rank;
      if (u32be(u, av) > nv) putU32be(u, av, nv);
      const oldArmored = u32be(u, ar);
      if (oldArmored > c.value) {
        putU32be(u, ar, c.value);
        if (gp !== undefined) {
          const ga = gp + 4 * (save.NG + save.NJ + rank);
          putU32be(u, ga, Math.max(0, u32be(u, ga) - (oldArmored - c.value)));
        }
      }
    }
  }
}

// Writes the savegame with uncompressed game data (accepted by RttR's loader)
function buildSave(save) {
  const head = save.file.subarray(0, save.flagPos);
  const out = new Uint8Array(head.length + 4 + save.data.length);
  out.set(head, 0);
  putU32le(out, head.length, save.data.length);
  out.set(save.data, head.length + 4);
  return out;
}

if (typeof module !== "undefined") module.exports = { bunzip2, parseSave, readInv, applyChanges, buildSave, readMil, applyMilitary, findEventManager, GOODS, JOBS };
