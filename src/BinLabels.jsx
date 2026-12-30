// ChlorTainer Inventory System — Bin Labels tab
// Prints part bin labels (photo, part ID, description, UOM/Min, QR + Code 128),
// and small item (SKU) labels that go on the parts themselves (part ID + Code 128).
import { useState, useMemo } from "react";

// Label stock presets. Sizes in inches.
export const LABEL_SIZES = {
  "3x2": {
    name: '3" × 2" thermal roll — full label (recommended)',
    w: 3, h: 2, mode: "roll", full: true,
  },
  "2x1": {
    name: '2" × 1" thermal roll — compact (no photo / QR)',
    w: 2, h: 1, mode: "roll", full: false,
  },
  "avery5163": {
    name: 'Letter sheet, 4" × 2", 10 per sheet — Avery 5163 / 8163 / 5523',
    w: 4, h: 2, mode: "sheet", full: true,
    // Avery 5163 geometry
    perPage: 10, cols: 2, top: 0.5, left: 0.15625, colGap: 0.1875,
  },
  "avery5160": {
    name: 'Letter sheet, 2.625" × 1", 30 per sheet — Avery 5160 / 8160: part #, description, barcode (no photo / QR)',
    w: 2.625, h: 1, mode: "sheet", full: false,
    perPage: 30, cols: 3, top: 0.5, left: 0.1875, colGap: 0.125,
  },
  // Same Avery 5160 geometry, but the whole sheet is enlarged/shifted to undo a printer that
  // shrinks the page (rows drift up toward the bottom of the sheet). Tunable on the Bin Labels tab.
  "avery5160adj": {
    name: 'Letter sheet, 2.625" × 1", 30 per sheet — Avery 5160 / 8160 — ADJUSTED for printer scaling',
    w: 2.625, h: 1, mode: "sheet", full: false,
    perPage: 30, cols: 3, top: 0.5, left: 0.1875, colGap: 0.125,
    adjustable: true,
  },
  // Avery 8163 (inkjet) / 5163 (laser): same geometry as "avery5163", with printer-scaling correction.
  "avery8163adj": {
    name: 'Letter sheet, 4" × 2", 10 per sheet — Avery 8163 / 5163 — ADJUSTED for printer scaling',
    w: 4, h: 2, mode: "sheet", full: true,
    perPage: 10, cols: 2, top: 0.5, left: 0.15625, colGap: 0.1875,
    adjustable: true, defaultCal: { scale: 108.7, dx: 0, dy: -0.15 },
  },
  // Avery print-to-the-edge 3" × 1½" rectangles (rounded corners), 12 per sheet. The labels stand upright
  // on the sheet (1½" wide × 3" tall): 4 columns × 3 rows, margins 0.6875" top/bottom and 0.78125"
  // left/right, 0.3125" between labels both ways. Each 3" × 1½" bin label is printed rotated 90° into its
  // spot (rotate: true), so it reads correctly once peeled off and stuck on the shelf sideways.
  // The full label (photo, part #, description, QR + barcode) is scaled down; the description is cut to 2 lines.
  "avery3x15": {
    name: 'Letter sheet, 3" × 1½", 12 per sheet — Avery print-to-the-edge rectangle (photo, QR, barcode)',
    w: 3, h: 1.5, mode: "sheet", full: true, k: 0.85, descLines: 2,
    perPage: 12, cols: 4, top: 0.6875, left: 0.78125, colGap: 0.3125, rowGap: 0.3125, rotate: true,
  },
  "avery3x15adj": {
    name: 'Letter sheet, 3" × 1½", 12 per sheet — Avery print-to-the-edge rectangle — ADJUSTED for printer scaling',
    w: 3, h: 1.5, mode: "sheet", full: true, k: 0.85, descLines: 2,
    perPage: 12, cols: 4, top: 0.6875, left: 0.78125, colGap: 0.3125, rowGap: 0.3125, rotate: true,
    adjustable: true, defaultCal: { scale: 108.7, dx: 0, dy: -0.15 },
  },
  // ── Item (SKU) labels: stuck on the part or its bag ──
  "item1x05": {
    name: '1" × 0.5" thermal roll — part #, description, barcode (TGO item label)',
    w: 1, h: 0.5, mode: "roll", kind: "item", tiny: true, mini: true, desc: true,
  },
  "item2x1": {
    name: '2" × 1" thermal roll — part #, barcode, short description',
    w: 2, h: 1, mode: "roll", kind: "item", desc: true,
  },
  "item125": {
    name: '1.25" × 0.75" thermal roll — part #, description, barcode',
    w: 1.25, h: 0.75, mode: "roll", kind: "item", tiny: true, desc: true,
  },
  "avery5167": {
    name: 'Letter sheet, 1.75" × 0.5", 80 per sheet — Avery 5167 (laser): part #, description, barcode',
    w: 1.75, h: 0.5, mode: "sheet", kind: "item", tiny: true, mini: true, desc: true,
    perPage: 80, cols: 4, top: 0.5, left: 0.28125, colGap: 0.3125,
  },
};
const kindOf = (size) => size.kind || "bin";

// Bin label QR codes hold a link to the part in this app (…/#part=CT-5109). A phone camera opens it
// straight to the part's detail popup; the in-app scanner reads the part # out of the link.
export function partLink(id) {
  const base = typeof window !== "undefined" ? window.location.origin + window.location.pathname : "";
  return `${base}#part=${encodeURIComponent(id)}`;
}

// Default print-scaling correction for "adjustable" sheet presets (measured from a 5160 test sheet:
// the printer output came out ~96.3% size, centred on the page).
// Each adjusted stock keeps its own setting (stock.defaultCal overrides this default).
export const DEFAULT_CAL = { scale: 103.8, dx: 0, dy: 0.05 };
const num = (v, d) => (v === "" || v == null || !Number.isFinite(+v) ? d : +v);
const cleanCal = (c, def = DEFAULT_CAL) => ({
  scale: Math.max(85, Math.min(115, num(c?.scale, def.scale) || def.scale)),
  dx: Math.max(-1, Math.min(1, num(c?.dx, def.dx))),
  dy: Math.max(-1, Math.min(1, num(c?.dy, def.dy))),
});
const defCal = (size) => size?.defaultCal || DEFAULT_CAL;

// Bin layout order: R1-S1-B01 … R3-S4-Bnn, then floor (FL-nn), then parts with no location.
// Shelves are numbered from the top (S1 = top shelf).
export function locKey(loc) {
  const s = String(loc || "").trim().toUpperCase();
  let m = s.match(/^R(\d+)-S(\d+)-B(\d+)$/);
  if (m) return [0, +m[1], +m[2], +m[3], s];
  m = s.match(/^FL-?(\d+)$/);
  if (m) return [1, 0, 0, +m[1], s];
  return s ? [2, 0, 0, 0, s] : [3, 0, 0, 0, ""];
}
const byLoc = (a, b) => { const x = locKey(a.location), y = locKey(b.location);
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x[4].localeCompare(y[4]) || a.id.localeCompare(b.id, undefined, { numeric: true }); };
const zoneOf = (loc) => { const k = locKey(loc); return k[0] === 0 ? `R${k[1]}` : k[0] === 1 ? "FL" : k[0] === 2 ? "other" : "none"; };
const ZONES = [["", "All"], ["R1", "Rack 1 · Common"], ["R2", "Rack 2 · Ton / Double Ton"], ["R3", "Rack 3 · 150"], ["FL", "Floor"], ["none", "No location"]];

const PREF_KEY = "chlortainer_binlabel_prefs_v2";
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch { return {}; }
}
function savePrefs(p) {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch { /* ignore */ }
}

// Bin label "Changed since" filter (parts.label_changed_at is set by a database trigger).
const CHANGED_OPTS = [["", "Changed: any time (all parts)"], ["last", "Needs a new label (changed since it was last printed)"],
  ["7", "Changed in the last 7 days"], ["30", "Changed in the last 30 days"], ["date", "Changed since date…"]];
function daysAgoISO(n) {
  const d = new Date(); d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function changedCutoff(mode, since, lastPrint) {
  const at = (s) => { const d = new Date(s); return isNaN(d) ? null : d; };
  if (mode === "last") return null;   // per part: see needsNewLabel
  if (mode === "7" || mode === "30") return at(`${daysAgoISO(+mode)}T00:00:00`);
  if (mode === "date") return since ? at(`${since}T00:00:00`) : null;
  return null;
}
const fmtDay = (t) => { const d = new Date(t); return isNaN(d) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); };

const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function labelHtml(p, size, opts) {
  const id = esc(p.id);
  const desc = esc(p.description);
  if (size.kind === "item") {
    return `<div class="lbl item${size.tiny ? " tiny" : ""}${size.mini ? " mini" : ""}">
      <div class="row"><span class="pid">${id}</span>${size.tiny ? "" : `<span class="uom">${esc(p.uom || "EA")}</span>`}</div>
      ${size.desc ? `<div class="desc1">${desc}</div>` : ""}
      <svg class="c128 nb" data-code="${id}"></svg>
    </div>`;
  }
  const meta = [`UOM: ${esc(p.uom || "EA")}`];
  if (opts.showMin && +p.minStock > 0) meta.push(`Min: ${+p.minStock}`);
  if (p.legacy_part_no) meta.push(`Old #${esc(p.legacy_part_no)}`);
  if (opts.showLoc && p.location) meta.push(`<b class="loc">${/^FL/i.test(p.location) ? "Floor" : "Bin"} ${esc(p.location)}</b>`);

  if (!size.full) {
    return `<div class="lbl compact">
      <div class="row"><span class="pid">${id}</span><span class="meta">${meta.join(" · ")}</span></div>
      <div class="desc1">${desc}</div>
      <svg class="c128" data-code="${id}"></svg>
    </div>`;
  }
  const photo = opts.showPhoto && p.image_url
    ? `<div class="photo"><img src="${esc(p.image_url)}" alt=""/></div>` : "";
  return `<div class="lbl full">
    <div class="top">
      ${photo}
      <div class="txt">
        <div class="pid">${id}</div>
        <div class="desc">${desc}</div>
        <div class="meta">${meta.join(" &nbsp;·&nbsp; ")}</div>
      </div>
    </div>
    <div class="bot">
      <div class="qr" data-code="${esc(partLink(p.id))}"></div>
      <svg class="c128" data-code="${id}"></svg>
    </div>
  </div>`;
}

// Wraps finished label HTML in a printable page: one label per page on a roll,
// or placed at fixed positions on Letter sheets (Avery). Shared by bin, item and LP labels.
function pageDoc(labels, size, skipN, title, labelCss, autoPrint) {
  const W = size.w, H = size.h;
  // Footprint of one label on the sheet: rotated labels stand upright (h wide × w tall).
  const CW = size.rotate ? H : W, CH = size.rotate ? W : H;
  let body, pageCss;
  if (size.mode === "sheet") {
    const skip = Math.max(0, Math.min(size.perPage - 1, +skipN || 0));
    const cells = [...Array(skip).fill(null), ...labels];
    const pages = [];
    for (let i = 0; i < cells.length; i += size.perPage) pages.push(cells.slice(i, i + size.perPage));
    // Each label is placed at a fixed position on its sheet (not flowed in a grid),
    // so phones, tablets and desktops all paginate the same way: perPage labels per sheet.
    const ruler = size.test ? (() => {
      // Ruler down the gap between the first two columns: ticks every 1/2", numbered every inch (1–10).
      const x = size.left + CW + size.colGap / 2 - 0.09;
      let t = "";
      for (let i = 2; i <= 20; i++) t += `<i style="top:${i / 2}in;width:${i % 2 ? 0.1 : 0.18}in">${i % 2 ? "" : `<b>${i / 2}</b>`}</i>`;
      return `<div class="ruler" style="left:${x.toFixed(4)}in;top:0;height:10.5in">${t}</div>`;
    })() : "";
    const [open, close] = size.adjustable ? [`<div class="inner">${ruler}`, "</div>"] : ["", ""];
    body = pages.map((pg) => `<div class="sheet">${open}${pg.map((c, j) => c === null ? "" :
      `<div class="cell" style="left:${(size.left + (j % size.cols) * (CW + size.colGap)).toFixed(4)}in;top:${(size.top + Math.floor(j / size.cols) * (CH + (size.rowGap || 0))).toFixed(4)}in">${c}</div>`).join("")}${close}</div>`).join("");
    pageCss = `@page{size:letter;margin:0}
      html,body{width:8.5in}
      .sheet{position:relative;width:8.5in;height:10.99in;overflow:hidden;page-break-after:always;break-after:page}
      .sheet:last-child{page-break-after:auto;break-after:auto}
      .cell{position:absolute${size.rotate ? `;width:${CW}in;height:${CH}in` : ""}}
      ${size.rotate ? `.cell>.lbl{position:absolute;left:0;top:0;transform-origin:0 0;transform:translate(${CW}in,0) rotate(90deg)}` : ""}
      ${size.adjustable ? (() => { const c = cleanCal(size.cal, defCal(size));
        return `.ruler{position:absolute;width:.18in;border-left:1px solid #000}
        .ruler i{position:absolute;left:0;width:.18in;border-top:1px solid #000}
        .ruler b{position:absolute;left:.04in;font:700 7pt Arial;transform:translateY(-120%)}
        .tbox{position:absolute;inset:0;border:1px dashed #000;display:flex;align-items:center;justify-content:center;font:700 14pt Arial;color:#888}
        .sheet>.inner{position:absolute;inset:0;transform-origin:4.25in 5.495in;transform:translate(${c.dx}in,${c.dy}in) scale(${(c.scale / 100).toFixed(4)})}`; })() : ""}
      @media screen{.sheet{outline:1px dashed #bbb;margin:0 auto 16px;background:#fff}}`;
  } else {
    body = labels.map((l) => `<div class="pg">${l}</div>`).join("");
    pageCss = `@page{size:${W}in ${H}in;margin:0}
      .pg{width:${W}in;height:${H}in;page-break-after:always;break-after:page;overflow:hidden}
      .pg:last-child{page-break-after:auto;break-after:auto}
      @media screen{.pg{outline:1px dashed #bbb;margin:0 auto 12px;background:#fff}}`;
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=816"><title>${esc(title)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{font-family:Arial,Helvetica,sans-serif;color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact}
@media screen{body{background:#eee;padding:16px}}
${pageCss}
.lbl{width:${W}in;height:${H}in;overflow:hidden;display:flex;flex-direction:column}
${labelCss}
</style></head><body>
${body}
<script>
${autoPrint ? 'window.addEventListener("load",function(){setTimeout(function(){window.print();},300);});' : ""}
<\/script>
</body></html>`;
}

function buildDoc(list, size, opts, autoPrint) {
  const W = size.w;
  // Scale typography with label width (3" label = 1.0)
  const k = size.k ?? (size.full ? W / 3 : 1);
  const f = Math.min(k, 1.1); // font scale, capped so 4" labels don't overflow
  const labels = list.map((p) => labelHtml(p, size, opts));
  const title = `${kindOf(size) === "item" ? "Item" : "Bin"} Labels (${list.length})`;
  const css = `
.lbl.empty{visibility:hidden}
.full{padding:${0.09 * k}in ${0.1 * k}in}
.full .top{display:flex;gap:${0.08 * k}in;height:52%;min-height:0}
.full .photo{flex:0 0 ${0.95 * k}in;height:100%;display:flex;align-items:center;justify-content:center;border:1px solid #000;border-radius:${0.04 * k}in;overflow:hidden}
.full .photo img{max-width:100%;max-height:100%;object-fit:contain;${size.mode === "roll" ? "filter:grayscale(1) contrast(1.15)" : ""}}
.full .txt{flex:1;min-width:0;min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:${0.03 * k}in}
.full .pid{font-family:"Courier New",monospace;font-weight:900;font-size:${14 * f}pt;letter-spacing:.3px;line-height:1}
.full .desc{flex:0 1 auto;min-height:0;font-weight:700;font-size:${9 * f}pt;line-height:1.15;display:-webkit-box;-webkit-line-clamp:${size.descLines || 3};-webkit-box-orient:vertical;overflow:hidden}
.full .meta{flex-shrink:0;font-size:${7.5 * f}pt;margin-top:auto}
.full .loc{color:#C8102E;font-size:${9.5 * f}pt;white-space:nowrap}
.full .bot{flex:1;display:flex;align-items:center;gap:${0.08 * k}in;min-height:0;padding-top:${0.05 * k}in;border-top:1.5px solid #000;margin-top:${0.05 * k}in}
.full .qr{flex:0 0 auto;height:100%;aspect-ratio:1}
.full .qr svg{width:100%;height:100%;display:block}
.full .c128{flex:1;height:100%;min-width:0;display:block}
.compact{padding:.05in .08in;gap:.02in}
.compact .row{display:flex;justify-content:space-between;align-items:baseline;gap:.05in}
.compact .pid{font-family:"Courier New",monospace;font-weight:900;font-size:10pt;line-height:1}
.compact .meta{font-size:6pt;white-space:nowrap}
.compact .desc1{font-size:6.5pt;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.1}
.compact .c128{flex:1;width:100%;min-height:0;display:block}
.item{padding:.04in .07in;gap:.015in}
.item .row{display:flex;justify-content:space-between;align-items:baseline;gap:.04in}
.item .pid{font-family:"Courier New",monospace;font-weight:900;font-size:10pt;line-height:1}
.item .uom{font-size:6pt}
.item .desc1{font-size:6.5pt;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.1}
.item .c128{flex:1;width:100%;min-height:0;display:block}
.item.tiny{padding:.03in .05in;gap:.01in}
.item.tiny .pid{font-size:7.5pt;text-align:center;width:100%}
.item.tiny .row{justify-content:center}
.item.tiny .desc1{text-align:center}
.item.mini{padding:.02in .03in .015in;gap:0}
.item.mini .pid{font-size:6.5pt;letter-spacing:0}
.item.mini .desc1{font-size:5pt;font-weight:700;text-align:center;line-height:1.15;margin-bottom:.01in}`;
  return pageDoc(labels, size.adjustable ? { ...size, cal: opts.cal } : size, opts.skip, title, css, autoPrint);
}

// Plain-paper alignment test for adjusted sheet stocks: dashed outline of every label (with its number)
// plus an inch ruler, drawn with the current correction so it shows exactly where labels will print.
export function printAlignmentTest(sizeKey, cal) {
  const size = LABEL_SIZES[sizeKey];
  if (!size || !size.adjustable) return;
  const labels = Array.from({ length: size.perPage }, (_, i) => `<div class="lbl" style="position:relative"><div class="tbox">${i + 1}</div></div>`);
  const html = pageDoc(labels, { ...size, cal, test: true }, 0, "Label alignment test", "", true);
  const w = window.open("", "_blank");
  if (!w) { alert("Allow pop-ups to print labels."); return; }
  w.document.open(); w.document.write(html); w.document.close();
}

// Item labels get a blank margin each side so scanners find the start and end.
// Barcodes and QR codes are drawn here with the bundled libraries and written into the page
// as SVG, so label printing works offline and never waits on a CDN.
async function drawCodes(html) {
  let JsBarcode = null, qrcode = null;
  try { JsBarcode = (await import("jsbarcode")).default; } catch { /* drawn as text below */ }
  try { qrcode = (await import("qrcode-generator")).default; } catch { /* QR left blank */ }
  const unesc = (t) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const bar = new Map();
  html = html.replace(/<svg class="c128( nb)?" data-code="([^"]*)"><\/svg>/g, (m, nb, code) => {
    const key = (nb ? "n|" : "t|") + code;
    if (!bar.has(key)) {
      if (!JsBarcode) { bar.set(key, `<div class="c128" style="font:700 9pt monospace">${code}</div>`); }
      else {
        try {
          const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          JsBarcode(el, unesc(code), { format: "CODE128", width: 2, height: 60, displayValue: !nb, fontSize: 13, textMargin: 1, margin: nb ? 8 : 0, lineColor: "#000" });
          const w = el.getAttribute("width"), h = el.getAttribute("height");
          if (w && h) el.setAttribute("viewBox", `0 0 ${parseFloat(w)} ${parseFloat(h)}`);
          el.removeAttribute("width"); el.removeAttribute("height");
          el.setAttribute("preserveAspectRatio", "none");
          el.setAttribute("class", "c128" + (nb ? " nb" : ""));
          bar.set(key, el.outerHTML);
        } catch { bar.set(key, '<div style="color:red;font-size:8pt">Barcode error</div>'); }
      }
    }
    return bar.get(key);
  });
  html = html.replace(/<div class="qr" data-code="([^"]*)"><\/div>/g, (m, code) => {
    if (!qrcode) return '<div class="qr"></div>';
    try {
      const q = qrcode(0, "M"); q.addData(unesc(code)); q.make();
      const n = q.getModuleCount(); let d = "";
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
      return `<div class="qr"><svg viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><path d="${d}" fill="#000"/></svg></div>`;
    } catch { return '<div class="qr"></div>'; }
  });
  return html;
}

export async function printBinLabels(list, sizeKey, opts, autoPrint = true) {
  const size = LABEL_SIZES[sizeKey] || LABEL_SIZES["3x2"];
  const w = window.open("", "_blank");            // open inside the click so pop-up blockers allow it
  if (!w) { alert("Allow pop-ups to print labels."); return; }
  w.document.write("<p style='font:14px Arial;padding:24px'>Preparing labels…</p>");
  const html = await drawCodes(buildDoc(list, size, opts, autoPrint));
  w.document.open();
  w.document.write(html);
  w.document.close();
}

// ─── Relocation batch ────────────────────────────────────────────────────────
// After parts are placed in new bins, print their bin labels in one batch from the Staging panel,
// using this device's saved bin-label stock and options. Printing stamps "last bin label print",
// so the Bin Labels tab's "Changed since last bin label print" filter stays in step.
function savedBinSetup() {
  const prefs = loadPrefs();
  const sizeKey = prefs.sizeKey && LABEL_SIZES[prefs.sizeKey] && kindOf(LABEL_SIZES[prefs.sizeKey]) === "bin" ? prefs.sizeKey : "avery5163";
  return { prefs, sizeKey, size: LABEL_SIZES[sizeKey] };
}
export function binLabelStockName() { return savedBinSetup().size.name; }
// Bin label prints are recorded in the shared audit log (action bin_labels_printed, details.parts = ids),
// so every device knows which labels are already printed. A part needs a new bin label when it is in a
// bin and its label content changed after its last recorded print. Changes before LABEL_BASELINE count as
// printed (labels were done on the Bin Labels tab before prints were recorded).
export const LABEL_BASELINE = "2026-12-15T16:30:00Z";
export function needsNewLabel(p, printedAt = {}) {
  if (p.active === false || p.move_pending_at || !String(p.location || "").trim() || !p.label_changed_at) return false;
  const changed = new Date(p.label_changed_at);
  const printed = printedAt[p.id] && new Date(printedAt[p.id]) > new Date(LABEL_BASELINE) ? new Date(printedAt[p.id]) : new Date(LABEL_BASELINE);
  return changed > printed;
}
export function partsNeedingNewLabels(parts, printedAt = {}) {
  return parts.filter((p) => needsNewLabel(p, printedAt)).sort(byLoc);
}
export function printBinLabelsBatch(parts, actions) {
  const { prefs, sizeKey, size } = savedBinSetup();
  const all = { ...(prefs.cal ? { avery5160adj: prefs.cal } : {}), ...(prefs.cals || {}) };
  const cal = cleanCal(all[sizeKey], defCal(size));
  actions?.recordBinLabelPrint?.(parts.map((p) => p.id));
  return printBinLabels([...parts].sort(byLoc), sizeKey,
    { showPhoto: prefs.showPhoto ?? true, showMin: prefs.showMin ?? true, showLoc: prefs.showLoc ?? true, skip: 0, cal }, true);
}

// ─── Item label print queue ──────────────────────────────────────────────────
// Received stock is added here (Scan → Receive Stock, PO receiving). Shared across devices,
// so parts can be received on a phone and the labels printed at the label printer.
function PrintQueue({ queue, allParts, actions, itemKey, setItemKey, ui }) {
  const { C, Btn, Sel } = ui;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [printedIds, setPrintedIds] = useState(null);   // ids sent to the printer, waiting for "printed OK?"
  const [skip, setSkip] = useState(0);
  const partOf = (id) => allParts.find((p) => p.id === id);
  const rows = queue.filter((r) => partOf(r.part_id));
  const total = rows.reduce((s, r) => s + (+r.qty || 0), 0);
  const size = LABEL_SIZES[itemKey];
  const run = async (fn) => { setBusy(true); setErr(""); try { await fn(); } catch (e) { setErr(e.message || String(e)); } setBusy(false); };

  const print = (auto) => {
    const list = rows.flatMap((r) => Array(Math.min(500, +r.qty || 0)).fill(partOf(r.part_id)));
    printBinLabels(list, itemKey, { skip }, auto);
    if (auto) setPrintedIds(rows.map((r) => r.id));
  };

  const when = (t) => { const d = new Date(t); return isNaN(d) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" }); };
  const src = (r) => r.source === "po_receive" ? `Received${r.ref ? ` · ${r.ref}` : ""}` : r.source === "receive_no_po" ? "Received · no PO" : "Added";

  return (
    <div style={{ background: C.white, border: `2px solid ${rows.length ? C.amber : C.border}`, borderRadius: 8, padding: 14, marginBottom: 16, display: "grid", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div style={{ fontWeight: 800, color: C.navy, fontSize: 15 }}>🧾 Print queue</div>
        <div style={{ fontSize: 12, color: C.textMid }}>{rows.length ? <>{rows.length} part{rows.length !== 1 ? "s" : ""} · <b>{total}</b> label{total !== 1 ? "s" : ""}</> : "Empty. Received stock is added here when \"Add to the item label print queue\" is ticked."}</div>
      </div>

      {printedIds && <div style={{ background: C.greenBg || "#EAF6EC", border: `1px solid ${C.greenBdr || "#A7D7B0"}`, borderRadius: 6, padding: "10px 12px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
        <span style={{ flex: 1, minWidth: 180 }}>Did the labels print OK? Clear them from the queue so they don't print twice.</span>
        <Btn variant="navy" disabled={busy} onClick={() => run(async () => { await actions.removeLabelQueue(printedIds); setPrintedIds(null); })}>✓ Printed — clear</Btn>
        <Btn variant="outline" disabled={busy} onClick={() => setPrintedIds(null)}>Keep in queue</Btn>
      </div>}

      {rows.length > 0 && <>
        <div style={{ border: `1px solid ${C.border}`, borderRadius: 6, maxHeight: 280, overflowY: "auto" }}>
          {rows.map((r) => { const p = partOf(r.part_id); return (
            <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 10px", borderBottom: `1px solid ${C.border}` }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontFamily: "monospace", fontWeight: 700, color: C.amber, fontSize: 12 }}>{r.part_id}</div>
                <div style={{ fontSize: 12, color: C.textDark, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.description}</div>
                <div style={{ fontSize: 10, color: C.textLight }}>{src(r)} · {when(r.created_at)}{r.created_by ? ` · ${r.created_by}` : ""}</div>
              </div>
              <input type="number" min="0" defaultValue={r.qty} key={`${r.id}-${r.qty}`} disabled={busy} title="Labels to print (0 removes)"
                onBlur={(e) => { if (+e.target.value !== +r.qty) run(() => actions.updateLabelQueue(r.id, e.target.value)); }}
                style={{ width: 64, padding: "6px", fontFamily: "monospace", fontSize: 14, textAlign: "center", border: `1px solid ${C.border}`, borderRadius: 5 }} />
              <button disabled={busy} onClick={() => run(() => actions.removeLabelQueue([r.id]))} title="Remove from queue"
                style={{ border: "none", background: "none", color: C.textLight, fontSize: 18, cursor: "pointer", padding: 4 }}>✕</button>
            </div>); })}
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div style={{ flex: "1 1 260px" }}><Sel label="Item label stock" value={itemKey} onChange={(e) => setItemKey(e.target.value)}>
            {Object.entries(LABEL_SIZES).filter(([, v]) => kindOf(v) === "item").map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}
          </Sel></div>
          {size.mode === "sheet" && <label style={{ fontSize: 12, color: C.textMid, display: "grid", gap: 2 }}>Skip used labels
            <input type="number" min="0" max={size.perPage - 1} value={skip} onChange={(e) => setSkip(e.target.value)} style={{ width: 90, padding: 6, border: `1px solid ${C.border}`, borderRadius: 5 }} /></label>}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Btn variant="navy" disabled={busy} onClick={() => print(true)}>🖨️ Print queue ({total})</Btn>
          <Btn variant="outline" disabled={busy} onClick={() => print(false)}>👁 Preview</Btn>
          <Btn variant="ghost" disabled={busy} onClick={() => { if (window.confirm(`Remove all ${rows.length} part${rows.length !== 1 ? "s" : ""} from the print queue without printing?`)) run(() => actions.removeLabelQueue(rows.map((r) => r.id))); }}>Clear queue</Btn>
        </div>
      </>}
      {err && <div style={{ fontSize: 12, color: C.red }}>⚠ {err}</div>}
    </div>
  );
}

export default function BinLabelsTab({ parts, allParts = parts, labelQueue = [], labelPrintedAt = {}, actions, ui }) {
  const { C, Btn, Input, Sel, SectionTitle } = ui;
  const prefs = useMemo(loadPrefs, []);
  const [kind, setKind] = useState(prefs.kind === "item" ? "item" : "bin");
  const [binKey, setBinKey] = useState(prefs.sizeKey && LABEL_SIZES[prefs.sizeKey] && kindOf(LABEL_SIZES[prefs.sizeKey]) === "bin" ? prefs.sizeKey : "avery5163");
  const [itemKey, setItemKey] = useState(prefs.itemKey && LABEL_SIZES[prefs.itemKey] ? prefs.itemKey : "item1x05");
  const sizeKey = kind === "item" ? itemKey : binKey;
  const setSizeKey = kind === "item" ? setItemKey : setBinKey;
  const [perUnit, setPerUnit] = useState(false);   // item labels: one per unit on hand
  const [showPhoto, setShowPhoto] = useState(prefs.showPhoto ?? true);
  const [showMin, setShowMin] = useState(prefs.showMin ?? true);
  const [showLoc, setShowLoc] = useState(prefs.showLoc ?? true);
  const [copies, setCopies] = useState(1);
  const [skip, setSkip] = useState(0);
  // Printer correction, kept per adjusted stock. (Older saves had a single "cal" for the 5160 option.)
  const [cals, setCals] = useState(() => ({ ...(prefs.cal ? { avery5160adj: prefs.cal } : {}), ...(prefs.cals || {}) }));
  const cal = cals[binKey] ?? defCal(LABEL_SIZES[binKey]);
  const setCal = (c) => setCals((all) => ({ ...all, [binKey]: c }));
  const setCalField = (k) => (e) => setCal({ ...cal, [k]: e.target.value });
  const cleanCals = () => Object.fromEntries(Object.entries(cals).filter(([k]) => LABEL_SIZES[k]).map(([k, v]) => [k, cleanCal(v, defCal(LABEL_SIZES[k]))]));
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [order, setOrder] = useState(prefs.order || "loc");   // "loc" = bin layout order, "id" = part number
  const [zone, setZone] = useState("");
  const [sel, setSel] = useState(() => new Set());
  // "Changed since" filter: parts whose bin-label content (location, description, photo, UOM,
  // min, old #) changed — stamped by the database in parts.label_changed_at.
  const [changed, setChanged] = useState(CHANGED_OPTS.some(([k]) => k === prefs.changed) ? prefs.changed : "");
  const [since, setSince] = useState(prefs.since || daysAgoISO(7));
  const [lastPrint, setLastPrint] = useState(prefs.lastBinPrint || "");
  const cutoff = changedCutoff(changed, since, lastPrint);

  const size = LABEL_SIZES[sizeKey];
  const sorted = useMemo(() => [...parts].sort(order === "loc" ? byLoc : (a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })), [parts, order]);
  const zoneCount = useMemo(() => { const c = {}; parts.forEach((p) => { const z = zoneOf(p.location); c[z] = (c[z] || 0) + 1; }); return c; }, [parts]);
  const cats = useMemo(() => [...new Set(parts.map((p) => p.category).filter(Boolean))].sort(), [parts]);
  const shown = sorted.filter((p) =>
    (changed !== "last" || needsNewLabel(p, labelPrintedAt)) &&
    (!cutoff || (p.label_changed_at && new Date(p.label_changed_at) >= cutoff && String(p.location || "").trim())) &&
    (!zone || zoneOf(p.location) === zone) &&
    (!cat || p.category === cat) &&
    (!q || `${p.id} ${p.new_part_no || ""} ${p.legacy_part_no || ""} ${p.description}`.toLowerCase().includes(q.toLowerCase())));

  const toggle = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const selectShown = () => setSel((s) => { const n = new Set(s); shown.forEach((p) => n.add(p.id)); return n; });
  const clearAll = () => setSel(new Set());

  const chosen = sorted.filter((p) => sel.has(p.id));
  const n = Math.max(1, Math.min(500, +copies || 1));
  const each = (p) => (kind === "item" && perUnit ? Math.max(0, Math.min(500, Math.round(+p.stock || 0))) : n);
  const list = chosen.flatMap((p) => Array(each(p)).fill(p));
  const noPhoto = chosen.filter((p) => !p.image_url).length;
  const sheets = size.mode === "sheet" ? Math.ceil((list.length + (+skip || 0)) / size.perPage) : 0;

  const go = (auto) => {
    const c = cleanCal(cal, defCal(size));
    if (size.adjustable) setCal(c);
    const printedAt = auto && kind === "bin" ? new Date().toISOString() : lastPrint;
    if (printedAt !== lastPrint) setLastPrint(printedAt);
    savePrefs({ kind, sizeKey: binKey, itemKey, showPhoto, showMin, showLoc, order, changed, since, lastBinPrint: printedAt, cals: { ...cleanCals(), ...(size.adjustable ? { [sizeKey]: c } : {}) } });
    printBinLabels(list, sizeKey, { showPhoto, showMin, showLoc, skip, cal: c }, auto);
    if (auto && kind === "bin") actions?.recordBinLabelPrint?.(chosen.map((p) => p.id));
  };

  const chk = { display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: C.textDark, cursor: "pointer" };

  return (
    <div>
      <SectionTitle>Print Labels</SectionTitle>
      {actions && <PrintQueue queue={labelQueue} allParts={allParts} actions={actions} itemKey={itemKey}
        setItemKey={(k) => { setItemKey(k); savePrefs({ kind, sizeKey: binKey, itemKey: k, showPhoto, showMin, showLoc, order, changed, since, lastBinPrint: lastPrint, cals: cleanCals() }); }} ui={ui} />}
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        {[["bin", "🗄️ Bin labels", "For shelves and bins"], ["item", "🏷️ Item labels", "Small SKU labels for the parts themselves"]].map(([k, l, d]) =>
          <button key={k} onClick={() => setKind(k)} style={{ flex: 1, textAlign: "left", padding: "10px 14px", borderRadius: 8, cursor: "pointer", minHeight: 52,
            border: `2px solid ${kind === k ? C.navy : C.border}`, background: kind === k ? "#EEF3F8" : C.white }}>
            <div style={{ fontWeight: 800, color: C.navy, fontSize: 14 }}>{l}</div><div style={{ fontSize: 12, color: C.textMid }}>{d}</div>
          </button>)}
      </div>

      <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 8, padding: 16, marginBottom: 16, display: "grid", gap: 12 }}>
        <Sel label="Label stock" value={sizeKey} onChange={(e) => setSizeKey(e.target.value)}>
          {Object.entries(LABEL_SIZES).filter(([, v]) => kindOf(v) === kind).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}
        </Sel>
        <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "flex-end" }}>
          {size.full && <label style={chk}><input type="checkbox" checked={showPhoto} onChange={(e) => setShowPhoto(e.target.checked)} /> Include photo</label>}
          {kind === "bin" && <label style={chk}><input type="checkbox" checked={showMin} onChange={(e) => setShowMin(e.target.checked)} /> Show Min qty</label>}
          {kind === "item" && <label style={chk}><input type="checkbox" checked={perUnit} onChange={(e) => setPerUnit(e.target.checked)} /> One per unit on hand</label>}
          {size.full && <label style={chk}><input type="checkbox" checked={showLoc} onChange={(e) => setShowLoc(e.target.checked)} /> Show bin location</label>}
          {!(kind === "item" && perUnit) && <div style={{ width: 110 }}><Input label="Copies each" type="number" min="1" max={kind === "item" ? 500 : 50} value={copies} onChange={(e) => setCopies(e.target.value)} /></div>}
          {size.mode === "sheet" && <div style={{ width: 150 }}><Input label="Skip used labels" type="number" min="0" max={size.perPage - 1} value={skip} onChange={(e) => setSkip(e.target.value)} /></div>}
        </div>
        {size.adjustable && <div style={{ border: `1px dashed ${C.border}`, borderRadius: 6, padding: "10px 12px", display: "grid", gap: 8 }}>
          <div style={{ fontSize: 12, color: C.textMid }}><b>Printer alignment</b> (saved on this device, separately for each stock). Print the <b>alignment test</b> on plain paper and measure from the <b>1</b> to the <b>10</b> mark on the ruler: it should be exactly 9". New Scale = Scale × 9 ÷ measured. Then lay the test over a label sheet against a window and use Shift (inches, + = right / down) to line the dashed boxes up with the labels.</div>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
            <div style={{ width: 110 }}><Input label="Scale %" type="number" step="0.1" min="85" max="115" value={cal.scale} onChange={setCalField("scale")} /></div>
            <div style={{ width: 110 }}><Input label="Shift right (in)" type="number" step="0.01" min="-1" max="1" value={cal.dx} onChange={setCalField("dx")} /></div>
            <div style={{ width: 110 }}><Input label="Shift down (in)" type="number" step="0.01" min="-1" max="1" value={cal.dy} onChange={setCalField("dy")} /></div>
            <Btn variant="ghost" style={{ padding: "8px 12px", fontSize: 12 }} onClick={() => setCal({ ...defCal(size) })}>Reset</Btn>
            <Btn variant="outline" style={{ padding: "8px 12px", fontSize: 12 }} onClick={() => printAlignmentTest(sizeKey, cleanCal(cal, defCal(size)))}>🎯 Print alignment test</Btn>
          </div>
        </div>}
        <div style={{ fontSize: 12, color: C.textMid }}>
          {size.mode === "roll"
            ? <>Print with the label printer selected, paper size <b>{size.w}" × {size.h}"</b>, scale <b>100%</b> / "Actual size", margins <b>None</b>, headers &amp; footers <b>off</b>.</>
            : <>Print on <b>Letter</b>, scale <b>100%</b> / "Actual size", margins <b>None</b>, headers &amp; footers <b>off</b>. {sheets > 0 && <>Needs <b>{sheets}</b> sheet{sheets > 1 ? "s" : ""}.</>}</>}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <Btn variant="navy" disabled={!list.length} onClick={() => go(true)}>🖨️ Print {list.length || ""} Label{list.length === 1 ? "" : "s"}</Btn>
          <Btn variant="outline" disabled={!list.length} onClick={() => go(false)}>👁 Preview</Btn>
          {size.full && showPhoto && noPhoto > 0 && <span style={{ fontSize: 12, color: C.warnText }}>⚠ {noPhoto} selected part{noPhoto > 1 ? "s have" : " has"} no photo</span>}
        </div>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
        {ZONES.filter(([z]) => !z || zoneCount[z]).map(([z, l]) => (
          <button key={z || "all"} onClick={() => setZone(z)} style={{ padding: "6px 12px", borderRadius: 16, fontSize: 12, fontWeight: 700, cursor: "pointer", minHeight: 34,
            border: `1.5px solid ${zone === z ? C.navy : C.border}`, background: zone === z ? C.navy : C.white, color: zone === z ? "#fff" : C.navy }}>
            {l}{z ? ` (${zoneCount[z]})` : ""}</button>))}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10, alignItems: "flex-end" }}>
        <Sel value={order} onChange={(e) => setOrder(e.target.value)}>
          <option value="loc">Order: bin layout (rack, shelf, bin)</option>
          <option value="id">Order: part number</option>
        </Sel>
        <Sel value={changed} onChange={(e) => setChanged(e.target.value)}>
          {CHANGED_OPTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Sel>
        {changed === "date" && <Input type="date" value={since} max={daysAgoISO(0)} onChange={(e) => setSince(e.target.value)} style={{ width: 160 }} />}
        <div style={{ flex: "1 1 220px" }}><Input placeholder="Search part # or description…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: "100%" }} /></div>
        {cats.length > 0 && <Sel value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="">All categories</option>
          {cats.map((c) => <option key={c} value={c}>{c}</option>)}
        </Sel>}
        <Btn variant="outline" style={{ padding: "8px 12px", fontSize: 12 }} onClick={selectShown}>Select all shown ({shown.length})</Btn>
        <Btn variant="ghost" style={{ padding: "8px 12px", fontSize: 12 }} onClick={clearAll} disabled={!sel.size}>Clear ({sel.size})</Btn>
      </div>

      <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 8, maxHeight: 520, overflowY: "auto" }}>
        {shown.map((p) => (
          <label key={p.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", borderBottom: `1px solid ${C.border}`, cursor: "pointer", background: sel.has(p.id) ? C.amberLight : C.white }}>
            <input type="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} />
            {p.image_url
              ? <img src={p.image_url} alt="" style={{ width: 36, height: 36, objectFit: "cover", borderRadius: 4, border: `1px solid ${C.border}` }} />
              : <div style={{ width: 36, height: 36, borderRadius: 4, background: C.offWhite, border: `1px dashed ${C.border}` }} />}
            <span style={{ fontFamily: "monospace", fontWeight: 700, color: C.navy, fontSize: 12, minWidth: 92 }}>{p.location || "—"}</span>
            <span style={{ fontFamily: "monospace", fontWeight: 700, color: C.amber, fontSize: 12, minWidth: 74 }}>{p.id}</span>
            <span style={{ fontSize: 13, color: C.textDark, flex: 1 }}>{p.description}</span>
            {(cutoff || changed === "last") && p.label_changed_at && <span title="Bin label content last changed" style={{ fontSize: 11, fontWeight: 700, color: C.amber, whiteSpace: "nowrap" }}>Changed {fmtDay(p.label_changed_at)}</span>}
            <span style={{ fontSize: 11, color: C.textLight }}>{kind === "item" ? `${p.stock ?? 0} ${p.uom || "EA"} on hand` : `${p.uom}${+p.minStock > 0 ? ` · Min ${p.minStock}` : ""}`}</span>
          </label>
        ))}
        {!shown.length && <div style={{ padding: 32, textAlign: "center", color: C.textLight }}>{changed === "last" ? "Every bin label is up to date." : cutoff ? `No bin label changes since ${fmtDay(cutoff)}.` : "No parts match."}</div>}
      </div>
    </div>
  );
}

// ─── License plate box labels ────────────────────────────────────────────────
// Stuck on the outside of each box / container that goes with a license plate.
// One label per packing-list box (in packing-list order), so "Box 2 of 5" matches the LP print.
export const LP_LABEL_SIZES = {
  "avery5164": {
    name: 'Letter sheet, 4" × 3⅓", 6 per sheet — Avery 5164 / 8164 (laser)',
    w: 4, h: 3.3333, mode: "sheet",
    perPage: 6, cols: 2, top: 0.5, left: 0.15625, colGap: 0.1875,
  },
  "lp4x6": {
    name: '4" × 6" thermal roll (shipping label printer)',
    w: 4, h: 6, mode: "roll",
  },
};

// Boxes of the warehouse lines, grouped by packing list (Main / Loose / Spare…) then box,
// in the same order as the license plate print. Direct-ship lines are not in the container.
export function lpBoxes(lp, items, packingSlipTypes = []) {
  const listOf = (it) => it.list || lp.packing_slip_type || "Items";
  const order = packingSlipTypes.map((t) => t.name);
  const rank = (n) => { const i = order.indexOf(n); return i < 0 ? 999 : i; };
  const wh = (items || []).filter((it) => it.source !== "direct");
  const lists = [...new Set(wh.map(listOf))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const out = [];
  lists.forEach((name) => {
    const rows = wh.filter((it) => listOf(it) === name);
    const boxOf = (it) => (it.box && it.box !== name ? it.box : "");
    [...new Set(rows.map(boxOf))].forEach((bx) => {
      const r = rows.filter((it) => boxOf(it) === bx);
      out.push({ list: name, box: bx, lines: r.length, pcs: r.reduce((s, it) => s + (+it.qty || 0), 0) });
    });
  });
  return out.length ? out : [{ list: lp.packing_slip_type || "", box: "", lines: 0, pcs: 0 }];
}

// Identifies the box. The street address is on the shipping label, which PackMail prints.
function lpLabelHtml(lp, addrs, projectName, b, i, n) {
  const kv = (k, v) => (v ? `<div class="kv"><span>${k}</span><b>${esc(v)}</b></div>` : "");
  const to = (addrs.deliverTo || addrs.shipTo)?.name;
  const boxName = b.box ? b.box.replace(new RegExp("^" + b.list.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*", "i"), "") || b.box : "";
  return `<div class="lbl lpl">
    <div class="hd"><span class="co">ChlorTainer</span><span class="sub">License Plate</span><span class="of">${i} of ${n}</span></div>
    <div class="lpid">${esc(lp.id)}</div>
    <svg class="c128 nb" data-code="${esc(lp.id)}"></svg>
    ${to ? `<div class="to"><span>${addrs.deliverTo ? "Deliver parts to" : "Ship to"}</span>${esc(to)}</div>` : ""}
    <div class="grp">${esc(b.list || "Shipment")}${boxName ? ` · <span class="bx">📦 ${esc(boxName)}</span>` : ""}${b.lines ? `<span class="cnt">${b.lines} line${b.lines !== 1 ? "s" : ""} · ${b.pcs} pc${b.pcs !== 1 ? "s" : ""}</span>` : ""}</div>
    <div class="kvs">${kv("Project", projectName || addrs.shipTo?.name)}${kv(addrs.deliverTo ? "Final site" : "Sold to", (addrs.deliverTo ? addrs.shipTo : addrs.soldTo)?.name)}${kv("Order", lp.order_id)}${kv("Quote", lp.quote_number)}${kv("Customer PO", lp.po_number)}</div>
  </div>`;
}

export async function printLpLabels({ lp, items, addrs = {}, projectName, packingSlipTypes, sizeKey, copies = 1, skip = 0 }, autoPrint = true) {
  const size = LP_LABEL_SIZES[sizeKey] || LP_LABEL_SIZES.avery5164;
  const w = window.open("", "_blank");            // open inside the click so pop-up blockers allow it
  if (!w) { alert("Allow pop-ups to print labels."); return; }
  w.document.write("<p style='font:14px Arial;padding:24px'>Preparing labels…</p>");
  const boxes = lpBoxes(lp, items, packingSlipTypes);
  const c = Math.max(1, Math.min(20, +copies || 1));
  const labels = boxes.flatMap((b, i) => Array(c).fill(lpLabelHtml(lp, addrs, projectName, b, i + 1, boxes.length)));
  const tall = size.h >= 5; // 4" × 6" gets bigger type
  const css = `
.lpl{padding:.14in .18in;gap:${tall ? ".08in" : ".04in"}}
.lpl .hd{display:flex;align-items:baseline;gap:.08in;border-bottom:3px solid #000;padding-bottom:.03in}
.lpl .co{font-weight:900;font-size:${tall ? 16 : 12}pt}.lpl .sub{font-size:${tall ? 9 : 7.5}pt;text-transform:uppercase;letter-spacing:1px}
.lpl .of{margin-left:auto;font-weight:900;font-size:${tall ? 16 : 12}pt}
.lpl .lpid{font-family:"Courier New",monospace;font-weight:900;font-size:${tall ? 30 : 22}pt;text-align:center;line-height:1.05}
.lpl .c128{width:100%;height:${tall ? "1.3in" : ".62in"};display:block;flex-shrink:0}
.lpl .grp{font-weight:900;font-size:${tall ? 15 : 11}pt;text-transform:uppercase;border:2px solid #000;padding:.03in .06in;display:flex;flex-wrap:wrap;gap:.06in;align-items:baseline}
.lpl .bx{text-transform:none}.lpl .cnt{margin-left:auto;font-size:${tall ? 9 : 7.5}pt;font-weight:700;text-transform:none}
.lpl .kvs{display:grid;grid-template-columns:1fr 1fr;gap:.02in .12in}
.lpl .kv span{display:block;font-size:${tall ? 7.5 : 6}pt;text-transform:uppercase;letter-spacing:.5px}
.lpl .kv b{font-size:${tall ? 11 : 8.5}pt;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lpl .to{font-weight:900;font-size:${tall ? 20 : 14}pt;line-height:1.1;overflow:hidden}.lpl .to span{display:block;font-size:${tall ? 7.5 : 6}pt;font-weight:400;text-transform:uppercase;letter-spacing:.5px}`;
  const html = await drawCodes(pageDoc(labels, size, skip, `${lp.id} — Box Labels (${labels.length})`, css, autoPrint));
  w.document.open();
  w.document.write(html);
  w.document.close();
}
