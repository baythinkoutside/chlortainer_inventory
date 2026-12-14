// Inventory workbook export (Admin only).
// Builds an .xlsx of the parts shown on the Inventory tab for the selected filter
// (Needs ordering / Out of stock / All parts) and downloads it in the browser.
// ExcelJS is loaded on demand so it never adds weight to the main app bundle.

const NAVY = "FF1F3864";
const SHIPPED_LP = ["Sent to Fabricator", "Received", "Received with issues", "Shipped", "Delivered"];
const CLOSED_ORDER = ["Closed", "Cancelled"];
const LIST_SHORT = { "Loose Parts": "Loose", "Main Parts": "Main", "Spare Parts": "Spare" };

// "2026-12-14" -> Date at UTC midnight, so Excel shows the same calendar day.
const toDate = (s) => {
  if (!s) return null;
  const m = String(s).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
};
const pacificDay = (ts) => new Date(ts).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }); // YYYY-MM-DD
const num = (n) => (n === null || n === undefined || n === "" || Number.isNaN(+n) ? null : +n);
const fmtQty = (n) => (Number.isInteger(n) ? String(n) : String(+n.toFixed(2)));

// Most recent cycle count per part, from the audit log (stock adjustments with reason "Cycle count").
async function loadCycleCounts(sb) {
  const out = new Map();
  if (!sb) return out;
  const page = 1000;
  for (let from = 0; from < 50000; from += page) {
    const { data, error } = await sb.from("audit_log")
      .select("entity_id,created_at,user_email,details")
      .eq("action", "stock_adjust").eq("details->>reason", "Cycle count")
      .order("created_at", { ascending: false }).range(from, from + page - 1);
    if (error) throw new Error("Could not read cycle counts: " + error.message);
    for (const r of data || []) {
      const cur = out.get(r.entity_id);
      if (cur) { cur.times += 1; continue; }
      out.set(r.entity_id, {
        date: pacificDay(r.created_at), by: r.user_email || "",
        counted: num(r.details?.to), variance: num(r.details?.variance), times: 1,
      });
    }
    if (!data || data.length < page) break;
  }
  return out;
}

export async function exportInventoryWorkbook({
  sb, parts, filterKey, filterLabel, search, suppliers = [], replenByPart, statusOf,
  orders = [], packingLines = [], lps = [], userEmail,
}) {
  const { default: ExcelJS } = await import("exceljs");
  const counts = await loadCycleCounts(sb);

  const sup = new Map(suppliers.map((s) => [s.id, s]));
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const openOrder = (id) => { const o = orderById.get(id); return !!o && !CLOSED_ORDER.includes(o.status); };

  // Qty already picked per order / packing list / part (cancelled LPs returned their parts).
  const picked = new Map();
  const shippedToDate = new Map();
  for (const lp of lps) {
    if (lp.status === "Cancelled") continue;
    for (const it of lp.items || []) {
      const k = `${lp.order_id}|${it.list}|${it.partId}`;
      picked.set(k, (picked.get(k) || 0) + (+it.picked || 0));
      if (SHIPPED_LP.includes(lp.status)) {
        const q = it.source === "direct" ? +it.qty || 0 : +it.picked || 0;
        if (q) shippedToDate.set(it.partId, (shippedToDate.get(it.partId) || 0) + q);
      }
    }
  }

  // Remaining packing-list demand on open orders.
  const demandLines = [];
  const demandByPart = new Map();
  for (const l of packingLines) {
    if (!openOrder(l.order_id)) continue;
    const req = +l.qty || 0;
    const got = picked.get(`${l.order_id}|${l.list_type}|${l.part_id}`) || 0;
    const remaining = Math.max(0, req - got);
    demandLines.push({ ...l, req, got, remaining });
    if (remaining <= 0) continue;
    const o = orderById.get(l.order_id);
    const proj = o?.project_name || o?.id || l.order_id;
    const byProj = demandByPart.get(l.part_id) || new Map();
    const lists = byProj.get(proj) || {};
    const lt = LIST_SHORT[l.list_type] || l.list_type || "List";
    lists[lt] = (lists[lt] || 0) + remaining;
    byProj.set(proj, lists);
    demandByPart.set(l.part_id, byProj);
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = userEmail || "ChlorTainer Inventory";
  wb.created = new Date();
  const font = { name: "Arial", size: 10 };

  const styleSheet = (ws) => {
    const hdr = ws.getRow(1);
    hdr.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    hdr.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
    hdr.alignment = { wrapText: true, vertical: "middle", horizontal: "center" };
    hdr.height = 32;
    ws.eachRow((row, i) => { if (i > 1) row.font = font; });
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } };
  };

  // ── Parts ────────────────────────────────────────────────────────────────
  const ws = wb.addWorksheet("Parts", { views: [{ state: "frozen", xSplit: 1, ySplit: 1 }] });
  ws.columns = [
    { header: "Part ID", key: "id", width: 11 },
    { header: "New Part #", key: "newNo", width: 9 },
    { header: "Old Part #", key: "oldNo", width: 9 },
    { header: "QBO Item", key: "qboItem", width: 22 },
    { header: "Description", key: "desc", width: 38 },
    { header: "Category", key: "cat", width: 14 },
    { header: "UOM", key: "uom", width: 6 },
    { header: "Status", key: "status", width: 9 },
    { header: "Bin Location", key: "loc", width: 11 },
    { header: "Supplier", key: "supplier", width: 22 },
    { header: "QBO Vendor", key: "qboVendor", width: 22 },
    { header: "Mfg Part #", key: "mfg", width: 16 },
    { header: "Ships Direct", key: "direct", width: 7 },
    { header: "Unit Cost", key: "cost", width: 10, style: { numFmt: '$#,##0.00;($#,##0.00);"-"' } },
    { header: "Lead Time (days)", key: "lead", width: 9 },
    { header: "On Hand", key: "onHand", width: 9 },
    { header: "Reorder Trigger (Min)", key: "min", width: 10 },
    { header: "Reserved", key: "reserved", width: 9 },
    { header: "On Order", key: "onOrder", width: 9 },
    { header: "Open Project Demand", key: "demand", width: 10 },
    { header: "Projects", key: "projects", width: 28 },
    { header: "Packing Lists & Qty", key: "lists", width: 42 },
    { header: "Suggested Order Qty", key: "orderQty", width: 10 },
    { header: "Est. Order Cost", key: "extCost", width: 11, style: { numFmt: '$#,##0.00;($#,##0.00);"-"' } },
    { header: "Need-By", key: "needBy", width: 11, style: { numFmt: "mm/dd/yyyy" } },
    { header: "Order-By", key: "orderBy", width: 11, style: { numFmt: "mm/dd/yyyy" } },
    { header: "App Status", key: "appStatus", width: 17 },
    { header: "Replenishment Note", key: "reason", width: 36 },
    { header: "Qty Shipped to Date", key: "shipped", width: 10 },
    { header: "Last Cycle Count Date", key: "lastCount", width: 11, style: { numFmt: "mm/dd/yyyy" } },
    { header: "Days Since Last Count", key: "daysSince", width: 10 },
    { header: "Last Counted Qty", key: "countQty", width: 9 },
    { header: "Last Count Variance", key: "countVar", width: 9 },
    { header: "Counted By", key: "countBy", width: 18 },
    { header: "Times Counted", key: "countTimes", width: 8 },
    { header: "Inactive Reason", key: "inactive", width: 18 },
  ];
  const colOf = (key) => ws.getColumn(key).letter;
  const fills = { red: "FFF8CBAD", amber: "FFFFE699", blue: "FFDDEBF7", gray: "FFE7E6E6", green: "FFE2EFDA" };

  for (const p of parts) {
    const r = replenByPart?.get(p.id);
    const st = statusOf ? statusOf(p) : { label: "", color: "green" };
    const links = p.suppliers || [];
    const primary = (r?.supplier_id && links.find((l) => l.supplierId === r.supplier_id)) || links[0];
    const supRecs = links.map((l) => sup.get(l.supplierId)).filter(Boolean);
    const byProj = demandByPart.get(p.id);
    const demand = byProj ? [...byProj.values()].reduce((s, o) => s + Object.values(o).reduce((a, b) => a + b, 0), 0) : 0;
    const qty = r ? (r.firm_order_qty || r.order_qty || 0) : 0;
    const cc = counts.get(p.id);
    const unitCost = r?.unit_cost ?? (Number.isFinite(primary?.unitCost) ? primary.unitCost : null);
    const row = ws.addRow({
      id: p.id, newNo: p.new_part_no || null, oldNo: p.legacy_part_no || null, qboItem: p.qbo_item_id || null,
      desc: p.description, cat: p.category, uom: p.uom || "EA",
      status: p.part_status || (p.active === false ? "Inactive" : "Active"), loc: p.location || null,
      supplier: supRecs.map((s) => s.name).join(", ") || links.map((l) => l.supplierId).join(", ") || null,
      qboVendor: supRecs.map((s) => s.qbo_vendor_id).filter(Boolean).join(", ") || null,
      mfg: links.map((l) => l.mfgPartNo).filter(Boolean).join(", ") || null,
      direct: p.directFrom ? "Y" : "N",
      cost: unitCost,
      lead: r?.lead_days ?? num(primary?.leadDays),
      onHand: +p.stock || 0, min: +p.minStock || 0,
      reserved: r?.allocated_qty || 0, onOrder: r?.on_order || 0,
      demand,
      projects: byProj ? [...byProj.keys()].join("; ") : null,
      lists: byProj ? [...byProj.entries()].map(([pr, ls]) => `${pr}: ` + Object.entries(ls).map(([k, v]) => `${k} ${fmtQty(v)}`).join(", ")).join("; ") : null,
      orderQty: qty,
      extCost: qty && unitCost != null ? Math.round(qty * unitCost * 100) / 100 : null,
      needBy: toDate(r?.need_by), orderBy: qty ? toDate(r?.firm_order_by || r?.order_by) : null,
      appStatus: st.label, reason: r?.reason || null,
      shipped: shippedToDate.get(p.id) || 0,
      lastCount: cc ? toDate(cc.date) : null,
      countQty: cc?.counted ?? null, countVar: cc?.variance ?? null, countBy: cc?.by || null, countTimes: cc?.times || 0,
      inactive: p.inactive_reason || null,
    });
    const lc = `${colOf("lastCount")}${row.number}`;
    const daysResult = cc ? Math.round((toDate(pacificDay(Date.now())) - toDate(cc.date)) / 86400000) : "Never counted";
    row.getCell("daysSince").value = { formula: `IF(${lc}="","Never counted",TODAY()-${lc})`, result: daysResult };
    const statusCell = row.getCell("appStatus");
    statusCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fills[st.color] || fills.green } };
    statusCell.font = { ...font, bold: true };
    if (!cc) row.getCell("daysSince").fill = { type: "pattern", pattern: "solid", fgColor: { argb: fills.amber } };
  }
  styleSheet(ws);
  // Totals row under the table
  if (parts.length) {
    const last = ws.rowCount;
    const t = ws.addRow({ desc: "Total estimated order cost" });
    t.getCell("extCost").value = { formula: `SUBTOTAL(9,${colOf("extCost")}2:${colOf("extCost")}${last})` };
    t.font = { ...font, bold: true };
  }

  // ── Project Demand ───────────────────────────────────────────────────────
  const exported = new Set(parts.map((p) => p.id));
  const partById = new Map(parts.map((p) => [p.id, p]));
  const wd = wb.addWorksheet("Project Demand", { views: [{ state: "frozen", ySplit: 1 }] });
  wd.columns = [
    { header: "Project", key: "proj", width: 34 }, { header: "Order ID", key: "order", width: 20 },
    { header: "Order Status", key: "ostatus", width: 11 }, { header: "Quote / SO #", key: "quote", width: 10 },
    { header: "Customer PO #", key: "po", width: 13 },
    { header: "Order Ship Date", key: "ship", width: 11, style: { numFmt: "mm/dd/yyyy" } },
    { header: "Packing List", key: "list", width: 12 }, { header: "Line #", key: "line", width: 6 },
    { header: "Part # As Printed", key: "printed", width: 11 }, { header: "Part ID", key: "part", width: 11 },
    { header: "New Part #", key: "newNo", width: 9 }, { header: "Old Part #", key: "oldNo", width: 9 },
    { header: "Description", key: "desc", width: 38 },
    { header: "Qty Required", key: "req", width: 9 }, { header: "Qty Picked", key: "got", width: 9 },
    { header: "Qty Remaining", key: "rem", width: 10 }, { header: "Source", key: "src", width: 11 },
  ];
  const sorted = demandLines.filter((l) => exported.has(l.part_id))
    .sort((a, b) => String(a.order_id).localeCompare(String(b.order_id)) || String(a.list_type).localeCompare(String(b.list_type)) || (a.line_no ?? 999) - (b.line_no ?? 999));
  for (const l of sorted) {
    const o = orderById.get(l.order_id) || {};
    const p = partById.get(l.part_id) || {};
    wd.addRow({
      proj: o.project_name || null, order: l.order_id, ostatus: o.status || null, quote: o.quote_number || null, po: o.po_number || null,
      ship: toDate(o.ship_date), list: l.list_type, line: l.line_no ?? null, printed: l.printed_no || null, part: l.part_id,
      newNo: p.new_part_no || null, oldNo: p.legacy_part_no || null, desc: p.description || l.printed_desc || null,
      req: l.req, got: l.got, rem: l.remaining, src: p.directFrom ? "Direct ship" : "Warehouse",
    });
  }
  styleSheet(wd);

  // ── Notes ────────────────────────────────────────────────────────────────
  const wn = wb.addWorksheet("Notes");
  wn.columns = [{ width: 26 }, { width: 110 }];
  const now = new Date();
  const notes = [
    ["ChlorTainer Inventory Export"],
    ["Filter", `${filterLabel} (${parts.length} parts)${search ? ` · search "${search}"` : ""}`],
    ["Exported", `${now.toLocaleString("en-US", { timeZone: "America/Los_Angeles" })} Pacific by ${userEmail || "admin"}`],
    [],
    ["Parts", "One row per part in the selected filter: old and new part numbers, supplier and QBO vendor, cost, stock, reorder trigger, open project demand, suggested order and cycle count."],
    ["Project Demand", "Packing-list lines on open orders for the exported parts, with the part number as printed on the slip and the qty still to pick."],
    [],
    ["Suggested Order Qty", "From the app's Replenishment forecast, so it matches the Inventory and Replenishment screens."],
    ["Open Project Demand", "Packing-list qty on open orders minus what has already been picked onto license plates."],
    ["Last Cycle Count", "Latest stock adjustment logged with reason Cycle count in the audit log. Picks and receipts are not counts."],
    ["QBO Vendor", "The QuickBooks vendor reference stored on the supplier record."],
  ];
  notes.forEach((n) => wn.addRow(n));
  wn.eachRow((row) => { row.font = font; row.alignment = { wrapText: true, vertical: "top" }; row.getCell(1).font = { ...font, bold: true }; });
  wn.getRow(1).getCell(1).font = { name: "Arial", size: 14, bold: true };

  const buf = await wb.xlsx.writeBuffer();
  const day = now.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const fileName = `ChlorTainer Inventory - ${filterLabel} - ${day}.xlsx`;
  const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return { fileName, rows: parts.length, filterKey };
}
