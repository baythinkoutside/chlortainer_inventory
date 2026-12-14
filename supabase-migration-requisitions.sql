-- Requisitions (2026-12-14)
-- QuickBooks Online is the system of record for vendor purchase orders. The app's purchase_orders
-- rows are now requisitions: requests for parts sent to TGO, who places the PO in QuickBooks.
-- Flow: Draft → Submitted (sent to TGO, no QuickBooks PO # needed) → Ordered → Partially Received → Received, or Cancelled.
-- Table names stay the same; only statuses and two columns change.

alter table purchase_orders add column if not exists qbo_po_number  text;  -- QuickBooks PO #, added whenever TGO has it
alter table purchase_orders add column if not exists submitted_date date;  -- day the requisition was submitted to TGO

-- 'Sent' (the old name for Ordered) stays allowed so older rows and the previous app build keep working.
alter table purchase_orders drop constraint if exists purchase_orders_status_check;
alter table purchase_orders add constraint purchase_orders_status_check
  check (status in ('Draft','Submitted','Ordered','Sent','Partially Received','Received','Cancelled'));

create index if not exists idx_purchase_orders_qbo_po on purchase_orders(qbo_po_number);
