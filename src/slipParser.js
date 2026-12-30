// QuickBooks packing-slip reader. Pure functions: feed it positioned text items, get slip lines back.
// Items: [{str, x, y, page}] (PDF coordinates; y grows upward). Nothing here touches the DOM or Supabase.

const ROW_TOL = 2.5;
const QTY = /^\d+(\.\d+)?\s*('|ft\.?|fl\.?\s*oz\.?|oz\.?|ea\.?)?$/i;   // 4, 20', 2 fl oz.

function clusterRows(items) {
  const sorted = [...items].filter(i => i.str && i.str.trim()).sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
  const rows = [];
  for (const it of sorted) {
    const last = rows[rows.length - 1];
    if (last && last.page === it.page && Math.abs(last.y - it.y) <= ROW_TOL) last.items.push(it);
    else rows.push({ page: it.page, y: it.y, items: [it] });
  }
  rows.forEach(r => { r.items.sort((a, b) => a.x - b.x); r.items = joinTouching(r.items); });
  return rows;
}
// Some PDFs split one word into touching pieces ("2" + "0'", "3014" + "J"). Put them back together.
// w (the piece's width) is needed to tell; without it nothing is joined.
function joinTouching(items) {
  const out = [];
  for (const it of items) {
    const p = out[out.length - 1], gap = p && p.w ? it.x - (p.x + p.w) : null;
    if (gap !== null && gap > -2 && gap < 0.8 && !/\s$/.test(p.str) && !/^\s/.test(it.str)) {
      out[out.length - 1] = { ...p, str: p.str + it.str, w: it.x + (it.w || 0) - p.x };
    } else out.push(it);
  }
  return out;
}
const rowText = (r, pred = () => true) => r.items.filter(pred).map(i => i.str.trim()).join(" ").replace(/\s+/g, " ").trim();

export function parseSlip(items) {
  const rows = clusterRows(items);
  if (rows.length === 0) return { error: "No text found in this PDF (it may be a scanned image)." };

  const title = rowText(rows[0]);
  const hdrIdx = rows.findIndex(r => r.items.some(i => i.str.trim() === "Ordered") && r.items.some(i => /^Description/i.test(i.str.trim())));
  if (hdrIdx < 0) return { error: "Could not find the Description / Ordered columns. Is this a QuickBooks packing slip?" };
  const hdr = rows[hdrIdx];
  const ordered = hdr.items.find(i => i.str.trim() === "Ordered");
  const shipped = hdr.items.find(i => i.str.trim() === "Shipped");
  const qtyMin = ordered.x - 30;
  const qtyMax = shipped ? shipped.x - 4 : ordered.x + 70;

  // Quote number / dates (row under the "Quote Number" header)
  let quote = "", slipDate = "", po = "";
  const qIdx = rows.findIndex(r => r.items.some(i => /Quote Number/i.test(i.str)));
  if (qIdx >= 0 && rows[qIdx + 1]) {
    const joined = rowText(rows[qIdx + 1]);
    quote = (joined.match(/^\S+/) || [""])[0];
    const dates = (joined.replace(/\s*\/\s*/g, "/").match(/\d{1,2}\/\d{1,2}\/\d{4}/g)) || [];
    slipDate = dates[0] || "";
    // P.O. = whatever is left on the row after the quote number and the dates (e.g. 26-200-02, 70286-CHLOR)
    const restTokens = joined.replace(/\s*\/\s*/g, "/").split(/\s+/).slice(1).filter(t => !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(t));
    po = restTokens.join(" ");
  }

  const lines = []; const qtys = []; const descRows = [];
  for (let k = hdrIdx + 1; k < rows.length; k++) {
    const r = rows[k];
    if (/Shipping Discrepancies/i.test(rowText(r))) break;
    const desc = rowText(r, i => i.x < qtyMin);
    r.items.filter(i => i.x >= qtyMin && i.x <= qtyMax && QTY.test(i.str.trim()))
      .forEach(i => qtys.push({ y: r.y, page: r.page, val: parseFloat(i.str) }));
    const m = desc.match(/^(\d{4}[A-Z]?)(?:\s*[-–]\s*|\s+)(.*)$/);
    if (desc) descRows.push({ m, desc, y: r.y, page: r.page });
  }
  // A row with its own quantity is a parts line even when its number can't be read (e.g. an edited PDF that
  // splits "6203" into pieces). Keep it as an unread line so someone has to choose the part; never drop it.
  const owned = new Set();
  const strays = qtys.filter(q => {
    const near = descRows.filter(d => d.page === q.page && Math.abs(d.y - q.y) <= 6).sort((a, b) => Math.abs(a.y - q.y) - Math.abs(b.y - q.y))[0];
    if (near) owned.add(near);
    return !near && !descRows.some(d => d.page === q.page && Math.abs(d.y - q.y) <= 14);
  });
  let prev = null;
  for (const d of descRows) {
    const unread = !d.m && owned.has(d) && (!prev || owned.has(prev));
    if (d.m || unread) {
      lines.push({ no: d.m ? d.m[1] : "", desc: d.m ? d.m[2].trim() : d.desc, y: d.y, page: d.page, qty: null, row: lines.length + 1, ...(unread ? { unread: true } : {}) });
      prev = d;
    } else if (lines.length) lines[lines.length - 1].desc += " " + d.desc;   // wrapped description
  }
  strays.forEach(q => lines.push({ no: "", desc: "(no part number or description could be read)", y: q.y, page: q.page, qty: null, row: lines.length + 1, unread: true }));
  // Attach each quantity to the nearest line that still has none (same-row matches win first)
  const pairs = [];
  qtys.forEach((q, qi) => lines.forEach((l, li) => { if (l.page === q.page) pairs.push({ d: Math.abs(q.y - l.y), qi, li }); }));
  pairs.sort((a, b) => a.d - b.d);
  const usedQ = new Set(), usedL = new Set();
  for (const p of pairs) {
    if (usedQ.has(p.qi) || usedL.has(p.li)) continue;
    if (p.d > 30) continue;                       // too far away to trust
    lines[p.li].qty = qtys[p.qi].val; usedQ.add(p.qi); usedL.add(p.li);
  }
  // Ship date: third date on the Quote Number row (Quote · Date · Ship Date · P.O.)
  let shipDate = "";
  if (qIdx >= 0 && rows[qIdx + 1]) {
    const dates = (rowText(rows[qIdx + 1]).replace(/\s*\/\s*/g, "/").match(/\d{1,2}\/\d{1,2}\/\d{4}/g)) || [];
    shipDate = dates[1] || "";
  }
  const { soldTo, shipTo } = readAddresses(rows, qIdx >= 0 ? qIdx : hdrIdx);
  return { title, quote, slipDate, shipDate, po, soldTo, shipTo, lines: lines.map(({ y, page, ...l }) => l) };
}

// "Sold To:" / "Ship To:" blocks sit side by side above the Quote Number row.
// Everything left of the "Ship To:" label belongs to Sold To; the rest to Ship To.
function readAddresses(rows, stopIdx) {
  const lblIdx = rows.findIndex(r => r.items.some(i => /^Sold To:?$/i.test(i.str.trim())));
  if (lblIdx < 0 || lblIdx >= stopIdx) return { soldTo: null, shipTo: null };
  const shipLbl = rows[lblIdx].items.find(i => /^Ship To:?$/i.test(i.str.trim()));
  const split = shipLbl ? shipLbl.x - 4 : Infinity;
  const sold = [], ship = [];
  for (let k = lblIdx + 1; k < stopIdx; k++) {
    const a = rowText(rows[k], i => i.x < split), b = rowText(rows[k], i => i.x >= split);
    if (a) sold.push(a);
    if (b) ship.push(b);
  }
  return { soldTo: parseAddress(sold), shipTo: shipLbl ? parseAddress(ship) : null };
}

// Lines of an address block -> {name, attn, address, city, state, zip, phone}
export function parseAddress(lines) {
  if (!lines || !lines.length) return null;
  const out = { name: "", attn: "", address: "", city: "", state: "", zip: "", phone: "" };
  const rest = [];
  for (const raw of lines) {
    const l = raw.trim();
    let m;
    if ((m = l.match(/^Attn:?\s*(.*)$/i))) out.attn = m[1];
    else if (/^\(?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}$/.test(l)) out.phone = l;
    else if ((m = l.match(/^(.+?),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/))) { out.city = m[1]; out.state = m[2]; out.zip = m[3]; }
    else rest.push(l);
  }
  out.name = rest.shift() || "";
  out.address = rest.join(", ");
  return out;
}

// Which list does the slip title name? ("Ton Main Parts" -> "Main Parts")
export function guessListType(title, listNames) {
  const t = (title || "").toLowerCase();
  return listNames.find(n => t.includes(n.toLowerCase())) ||
         listNames.find(n => new RegExp(`\\b${n.toLowerCase().split(" ")[0]}\\b`).test(t)) || "";   // whole word, so "Maintenance" isn't read as Main
}

const words = s => new Set((s || "").toLowerCase().replace(/[^a-z0-9"/. ]+/g, " ").split(/\s+/).filter(w => w.length > 2));
export function similarity(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0; A.forEach(w => { if (B.has(w)) n++; });
  return n / Math.min(A.size, B.size);
}

// Match one printed number + description to parts. Slips may print the old OR the new number.
// A part whose description says "alternate to CT-xxxx" is only the fallback, so point at the main part.
const alternateFlag = (parts, pick) => {
  const id = (pick?.description || "").match(/alternate to (CT-[A-Z0-9-]+)/i)?.[1]?.toUpperCase();
  const main = id && parts.find(p => p.id === id);
  return main ? [`${pick.id} is the alternate to ${main.id} (${main.stock || 0} in stock). Choose ${main.id} unless the alternate is really wanted.`] : [];
};

export function matchPart(parts, no, desc) {
  const n = String(no).toUpperCase();
  const hits = parts.filter(p =>
    String(p.new_part_no || "").toUpperCase() === n || String(p.legacy_part_no || "").toUpperCase() === n);
  const scored = hits.map(p => ({ part: p, score: similarity(desc, p.description), via: String(p.new_part_no || "").toUpperCase() === n ? "new" : "old" }))
    .sort((a, b) => b.score - a.score);
  const flags = [];
  let pick = null;
  if (scored.length === 1) {
    pick = scored[0].part;
    if (scored[0].score < 0.34) flags.push("Description differs from this part. Check it.");
  } else if (scored.length > 1) {
    flags.push("This number belongs to more than one part. Check the match.");
    if (scored[0].score >= 0.5 && scored[0].score - scored[1].score >= 0.2) pick = scored[0].part;
  } else {
    // number not found: suggest by description
    const guess = parts.map(p => ({ part: p, score: similarity(desc, p.description), via: "desc" }))
      .filter(x => x.score >= 0.6).sort((a, b) => b.score - a.score).slice(0, 4);
    scored.push(...guess);
    flags.push("Part number not found. Pick the part or skip the line.");
  }
  flags.push(...alternateFlag(parts, pick));
  return { candidates: scored, pick, flags };
}

// Match a printed number using ONE numbering scheme for the whole document.
// scheme "old" = legacy_part_no (pre 9/16/2026 renumbering), "new" = new_part_no.
// The other scheme is only used to explain a miss, never to pick silently.
const norm = v => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export function matchPartScheme(parts, no, desc, scheme) {
  const n = norm(no);
  const field = scheme === "old" ? "legacy_part_no" : "new_part_no";
  const otherField = scheme === "old" ? "new_part_no" : "legacy_part_no";
  const otherName = scheme === "old" ? "NEW" : "OLD";
  const score = p => similarity(desc, p.description);
  const primary = parts.filter(p => norm(p[field]) === n).map(p => ({ part: p, score: score(p) })).sort((a, b) => b.score - a.score);
  const other = parts.filter(p => norm(p[otherField]) === n && !primary.some(x => x.part.id === p.id)).map(p => ({ part: p, score: score(p) }));
  const flags = [], notes = [];
  let pick = null, hit = "primary";
  if (primary.length === 1) {
    pick = primary[0].part;
    if (primary[0].score < 0.34) flags.push("Description differs from this part. Check it.");
    if (other.length) notes.push(`Shared number: as ${scheme === "old" ? "a NEW" : "an OLD"} number, ${no} is ${other[0].part.id} (${other[0].part.description}).`);
  } else if (primary.length > 1) {
    flags.push("This number belongs to more than one part. Check the match.");
    if (primary[0].score >= 0.5 && primary[0].score - primary[1].score >= 0.2) pick = primary[0].part;
  } else if (other.length) {
    hit = "other";
    flags.push(`${no} is not ${scheme === "old" ? "an OLD" : "a NEW"} part number, but it is ${scheme === "old" ? "a NEW" : "an OLD"} number (${other[0].part.id}). Check the "Use old part numbers" box, or pick the part.`);
  } else {
    hit = "none";
    flags.push("Part number not found. Pick the part or skip the line.");
  }
  const guess = primary.length ? [] : parts.map(p => ({ part: p, score: score(p) })).filter(x => x.score >= 0.6).sort((a, b) => b.score - a.score).slice(0, 4);
  const candidates = [...primary, ...other, ...guess].filter((c, i, a) => a.findIndex(x => x.part.id === c.part.id) === i);
  flags.push(...alternateFlag(parts, pick));
  return { candidates, pick, flags, notes, hit };
}
