// Reads a TGO Job Control List (.xlsx): the vessels, and the Main / Loose / Spare Parts it lists.
// The lists are typed by hand, so everything here is a suggestion that a person confirms before it is saved.
// parseJcl() takes plain rows, so it can be tested without a browser. readJclFile() turns the file into those rows.
import { similarity } from "./slipParser.js";

export const VESSEL_TYPES = ["Ton", "Single 150", "Dual 150", "Twin 150", "Double Ton", "Twin Double Ton", "Dual Double Ton", "ChlorTanker"];

const clean = (v) => String(v ?? "").replace(/[\s\u00a0]+/g, " ").trim();
const cellText = (v) => {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return `${v.getUTCMonth() + 1}/${v.getUTCDate()}/${v.getUTCFullYear()}`;
  if (typeof v === "object") {
    if (v.richText) return v.richText.map((t) => t.text).join("");
    if ("result" in v) return cellText(v.result);
    if ("text" in v) return cellText(v.text);
    return "";
  }
  return String(v);
};

export async function readJclFile(file) {
  if (!/\.xlsx$/i.test(file.name)) throw new Error("Choose the Job Control List as an .xlsx file. An older .xls file has to be saved as .xlsx in Excel first.");
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const sheets = [];
  wb.eachSheet((ws) => {
    if (ws.state && ws.state !== "visible") return;
    const rows = [];
    ws.eachRow({ includeEmpty: true }, (r, n) => {
      const out = [];
      for (let c = 1; c <= Math.min(ws.columnCount, 26); c++) {
        const cell = r.getCell(c);
        out.push(cell.isMerged && cell.master !== cell ? "" : clean(cellText(cell.value)));
      }
      rows[n - 1] = out;
    });
    sheets.push({ name: ws.name, rows: Array.from(rows, (r) => r || []) });
  });
  return sheets;
}

const SECTION = /^(MAIN|LOOSE|SPARE)\s+PARTS\b/i;
const LIST_NAME = { MAIN: "Main Parts", LOOSE: "Loose Parts", SPARE: "Spare Parts" };
const handOf = (t) => { const h = [...new Set((t.match(/\b(LH|RH)\b/gi) || []).map((x) => x.toUpperCase()))]; return h.length === 1 ? h[0] : ""; };

// "(1) LH and (1) RH Ton ChlorTainers" → one entry per vessel
export function readVessels(text) {
  const t = clean(text), marks = [...t.matchAll(/\((\d+)\)/g)];
  let segs = marks.map((m, i) => ({ n: +m[1], text: t.slice(m.index, marks[i + 1]?.index ?? t.length) }));
  // "(2) Ton ChlorTainers - (1) New (RH), (1) Refurbished (LH)": the first number is the total
  if (segs.length > 1 && !handOf(segs[0].text) && segs[0].n === segs.slice(1).reduce((a, s) => a + s.n, 0)) segs = segs.slice(1);
  else if (segs.length > 1 && !segs.every((s) => handOf(s.text))) segs = [{ n: segs[0].n, text: t }];
  const noQty = !segs.length;
  if (noQty) segs = [{ n: 1, text: t }];
  const out = segs.flatMap((s) => Array.from({ length: Math.min(s.n, 50) }, () => ({ hand: handOf(s.text), condition: /refurb/i.test(s.text) ? "Refurbished" : "New", serial_no: "" })));
  const serials = [...t.matchAll(/serial\s*(?:no\.?|number|#)?\s*#?\s*:?\s*([\w]+(?:-[\w]+)+)/gi)].map((m) => m[1]);
  if (serials.length === out.length) out.forEach((v, i) => { v.serial_no = serials[i]; });
  return { vessels: out, noQty };
}

const typeFromTab = (name) => {
  const n = clean(name).toLowerCase().replace(/^\d+\s+(?=ton)/, "").replace(/s$/, "");
  return VESSEL_TYPES.find((t) => t.toLowerCase() === n) || "";
};

function parseSheet({ name, rows }) {
  const h = rows.findIndex((r) => r.some((c) => /^ITEM TYPE$/i.test(c)));
  if (h < 0) return null;
  const col = (re) => rows[h].findIndex((c) => re.test(c));
  const cItem = col(/^ITEM TYPE$/i), cVendor = col(/^VENDOR$/i), cDesc = col(/QUANTITY/i);
  if (cDesc < 0) return null;
  const cNew = cVendor >= 0 && cVendor + 1 < cDesc ? cVendor + 1 : -1, cOld = cDesc - 1;   // some lists leave the first number column unlabeled
  const cOrdered = col(/^ORDERED$/i), cPo = col(/^PO\s*#?$/i), cDeliv = col(/^DELIVERY/i);
  const at = (r, c) => (c >= 0 ? r[c] || "" : "");
  const isVessel = (r) => /^VESSELS?\b/i.test(at(r, cItem));

  const top = rows.slice(0, h).flat().filter(Boolean).join(" | ");
  const m = top.match(/JOB CONTROL LIST FOR:?\s*\|?\s*([^|]*)/i);
  const customerPo = clean(top.match(/CUSTOMER PO\s*#?\s*:?\s*\|?\s*([^|]*)/i)?.[1] || "");
  const out = { tab: clean(name), type: typeFromTab(name), job: clean(m?.[1] || "").replace(/^CUSTOMER PO.*/i, ""), date: top.match(/\d{1,2}\/\d{1,2}\/\d{4}/)?.[0] || "", customerPo,
    perVessel: /PER VESSEL/i.test(rows[h][cDesc]), vessels: [], notes: [], parts: [] };

  const drawing = rows.slice(h + 1).find((r) => /^SHOP DRAWING/i.test(at(r, cItem)));
  let list = "";
  for (const r of rows.slice(h + 1)) {
    const item = at(r, cItem), sec = item.match(SECTION);
    if (sec) { list = LIST_NAME[sec[1].toUpperCase()]; continue; }
    const desc = at(r, cDesc);
    if (!list) {
      if (!isVessel(r) || !desc) continue;
      const read = readVessels(desc);
      if (read.noQty) out.notes.push("The vessel line doesn't say how many. Counted as 1.");
      if (read.vessels.some((v) => !v.hand) && drawing) {
        const d = readVessels(at(drawing, cDesc));
        if (d.vessels.length === read.vessels.length && d.vessels.every((v) => v.hand)) {
          read.vessels.forEach((v, i) => { v.hand = d.vessels[i].hand; });
          out.notes.push("Left or right hand was read from the shop drawings line.");
        }
      }
      const vendor = clean(at(r, cVendor)), po = clean(at(r, cPo));
      read.vessels.forEach((v) => out.vessels.push({ ...v, vessel_type: out.type, fabricator: vendor, tgo_po: po, ordered: clean(at(r, cOrdered)), delivery: clean(at(r, cDeliv)), source: desc }));
      continue;
    }
    if (!desc) continue;
    const q = desc.match(/^\((\d+)\)\s*(.*)$/);
    out.parts.push({ list, no: at(r, cNew).toUpperCase(), old: at(r, cOld).toUpperCase(), n: q ? +q[1] : 1, desc: q ? q[2] : desc });
  }
  return out;
}

export function parseJcl(sheets) {
  const found = sheets.map(parseSheet).filter((s) => s && s.vessels.length);
  if (!found.length) return { error: "This doesn't look like a Job Control List. I couldn't find a VESSEL line under the ITEM TYPE heading." };
  return { sheets: found };
}

// How many stock units a Job Control List line means. Tubing is listed by the section and stocked in feet;
// paint is listed by the bottle and stocked in ounces.
function stockQty(line, part) {
  if (part?.uom === "FT") { const ft = +(line.desc.match(/(\d+(?:\.\d+)?)\s*(?:'|ft\b)/i)?.[1] || 0); if (ft) return line.n * ft; }
  if (part?.uom === "FL OZ") { const oz = +((part.description || "").match(/(\d+(?:\.\d+)?)\s*oz\b/i)?.[1] || 0); if (oz) return line.n * oz; }
  return line.n;
}

// Job Control List parts against the packing slips loaded on the order. Nothing is changed; it only reports.
// The two are matched on the number the slip printed, then the part's own numbers, then the description,
// because the lists still carry old numbers.
export function compareJcl(jclParts, packingLines, parts) {
  const byId = Object.fromEntries(parts.map((p) => [p.id, p]));
  const out = { lists: [], notLoaded: [], count: 0 };
  for (const list of [...new Set(jclParts.map((p) => p.list))]) {
    const want = jclParts.filter((p) => p.list === list), have = packingLines.filter((l) => l.list_type === list);
    if (!have.length) { out.notLoaded.push(list); continue; }
    const pairs = [];
    want.forEach((w, wi) => have.forEach((l, li) => {
      const p = byId[l.part_id] || {}, U = (x) => String(x || "").toUpperCase().trim();
      const nums = [l.printed_no, p.new_part_no, p.legacy_part_no].map(U).filter(Boolean);
      const sim = Math.max(similarity(w.desc, l.printed_desc || ""), similarity(w.desc, p.description || ""));
      const hit = (w.no && nums.includes(w.no)) || (w.old && nums.includes(w.old));
      if (hit || sim >= 0.6) pairs.push({ wi, li, s: (hit ? 1 : 0) + sim });
    }));
    pairs.sort((a, b) => b.s - a.s);
    const uw = new Set(), ul = new Set(), rows = [];
    for (const p of pairs) {
      if (uw.has(p.wi) || ul.has(p.li)) continue;
      uw.add(p.wi); ul.add(p.li);
      const l = have[p.li], part = byId[l.part_id], n = stockQty(want[p.wi], part);
      if (n !== +l.qty) rows.push({ kind: "qty", part_id: l.part_id, desc: part?.description || l.printed_desc, jcl: n, slip: +l.qty, uom: part?.uom || "" });
    }
    want.forEach((w, i) => { if (!uw.has(i)) rows.push({ kind: "missing", no: w.no || w.old, desc: w.desc, jcl: w.n, slip: 0 }); });
    have.forEach((l, i) => { if (!ul.has(i)) rows.push({ kind: "extra", part_id: l.part_id, desc: byId[l.part_id]?.description || l.printed_desc, jcl: 0, slip: +l.qty }); });
    out.lists.push({ list, checked: want.length, rows }); out.count += rows.length;
  }
  return out;
}
