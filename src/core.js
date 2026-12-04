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
    const block = new Uint8Array(count * 2 + 300);
    let bl = 0;
    let p = tt[origPtr] >>> 8;
    let last = -1, same = 0;
    for (let i = 0; i < count; i++) {
      const e = tt[p]; const b = e & 0xff; p = e >>> 8;
      if (same === 4) {
        if (bl + b > block.length) throw new Error("bzip2: RLE");
        for (let j = 0; j < b; j++) block[bl++] = last;
        same = 0; last = -1;
        continue;
      }
      if (b === last) same++; else { same = 1; last = b; }
      if (bl >= block.length) throw new Error("bzip2: RLE");
      block[bl++] = b;
    }
    // block may exceed estimate: grow handled by generous size; copy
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
  p += 4; // start_gf
  for (let k = 0; k < 2; k++) { const L = u32le(file, p); p += 4 + L; } // player data, GGS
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
  const save = { file, major, minor, mapName, names, flagPos, data, gdVersion };
  findWarehouses(save);
  findGlobals(save);
  return save;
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
    // armored soldiers must not exceed soldier count
    if (c.kind === "j" && c.w.armPos >= 0 && c.idx >= 21 && c.idx <= 25) {
      const rank = c.idx - 21;
      const av = c.w.armPos + 4 * rank, ar = c.w.armPos + 20 + 4 * rank;
      if (u32be(u, av) > nv) putU32be(u, av, nv);
      if (u32be(u, ar) > c.value) putU32be(u, ar, c.value);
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

if (typeof module !== "undefined") module.exports = { bunzip2, parseSave, readInv, applyChanges, buildSave, GOODS, JOBS };
