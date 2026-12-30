// ChlorTainer Inventory System v2.1
import { useState, useEffect, useRef, useMemo, useId, Component } from "react";
import { forecast, FIRM_STATUSES } from "./replenishment.js";
import BinLabelsTab, { LP_LABEL_SIZES, lpBoxes, printLpLabels, partsNeedingNewLabels, printBinLabelsBatch, binLabelStockName } from "./BinLabels.jsx";
import { readJclFile, parseJcl, compareJcl, VESSEL_TYPES } from "./jclParser.js";
import { parseSlip, guessListType, matchPart, matchPartScheme, similarity } from "./slipParser.js";
import { exportInventoryWorkbook } from "./inventoryExport.js";

// ─── Supabase via CDN ─────────────────────────────────────────────────────────
const STORAGE_KEY = "chlortainer_sb_config";
let _sb = null;

// Built-in connection: the project URL and anon (public) key are safe to ship in the
// client (access is controlled by Supabase RLS/auth), so new users skip the setup screen.
// Netlify env vars VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY override these defaults.
const DEFAULT_CONFIG = {
  url: import.meta.env.VITE_SUPABASE_URL || "https://mwvxbxbxwwmekdfwmfao.supabase.co",
  key: import.meta.env.VITE_SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im13dnhieGJ4d3dtZWtkZndtZmFvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODI3NDUxNzMsImV4cCI6MjA5ODMyMTE3M30.JhGyJrpwZyxIU7otUILVg6a_a7B85mLV0VAsVU60QdI",
};
function loadConfig() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || DEFAULT_CONFIG; } catch { return DEFAULT_CONFIG; }
}
function saveConfig(cfg) { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)); }
function clearConfig() { localStorage.removeItem(STORAGE_KEY); _sb = null; }

async function initSB(url, key) {
  if (_sb) return _sb;
  if (!window.supabase) {
    await new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js";
      s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
  }
  _sb = window.supabase.createClient(url, key);
  return _sb;
}

// ─── Current User ─────────────────────────────────────────────────────────────
let _currentUser = null;
function getCurrentUser() { return _currentUser; }
function setCurrentUser(u) { _currentUser = u; }

// Write to audit log — call after any data change
async function logAudit(action, entityType, entityId, details={}) {
  try {
    const u = getCurrentUser();
    await _sb.from("audit_log").insert({
      user_id: u?.id || null,
      user_email: u?.email || "unknown",
      action, entity_type: entityType, entity_id: entityId,
      details,
    });
  } catch(_) {} // never block the main action
}

const C = {
  navy:"#1C2B3A", navyLight:"#2C3E50",
  red:"#C8102E", redLight:"#FFF0F2", redBorder:"#F5A0AE",
  amber:"#F5A623", amberLight:"#FEF6E7", amberBdr:"#F5C842",
  white:"#FFFFFF", offWhite:"#F5F6F7", border:"#E0E3E7",
  textDark:"#1C2B3A", textMid:"#4A5568", textLight:"#8A9BB0",
  greenBg:"#EDFBF3", greenText:"#1A6B42", greenBdr:"#7ECFA4",
  warnBg:"#FFF8E6", warnText:"#8A5A00", warnBdr:"#F5C842",
};

// ─── UI Primitives ────────────────────────────────────────────────────────────
function BarcodeDisplay({ code, size="md" }) {
  const h=size==="lg"?52:30, w=size==="lg"?176:112, fs=size==="lg"?12:9;
  const chars=code.split("").map(c=>c.charCodeAt(0));
  return (
    <div style={{display:"inline-flex",flexDirection:"column",alignItems:"center",gap:3}}>
      <svg width={w} height={h} style={{display:"block"}}>
        <rect width={w} height={h} fill="#fff"/>
        {chars.map((c,i)=>i%2===0?<rect key={i} x={(i/chars.length)*w} width={(c%3)+1} height={h} fill={C.navy}/>:null)}
      </svg>
      <span style={{fontFamily:"monospace",fontSize:fs,color:C.textDark,letterSpacing:1.5,fontWeight:600}}>{code}</span>
    </div>
  );
}

function Badge({ children, color="blue" }) {
  const map={blue:{bg:"#EBF2FA",text:"#1C4E80",bd:"#9DC3E6"},red:{bg:C.redLight,text:C.red,bd:C.redBorder},
    green:{bg:C.greenBg,text:C.greenText,bd:C.greenBdr},amber:{bg:C.warnBg,text:C.warnText,bd:C.warnBdr},
    gray:{bg:C.offWhite,text:C.textMid,bd:C.border},navy:{bg:"#E8EDF2",text:C.navy,bd:"#B0BEC5"}};
  const s=map[color]||map.gray;
  return <span style={{background:s.bg,color:s.text,border:`1px solid ${s.bd}`,borderRadius:3,padding:"2px 8px",fontSize:11,fontWeight:700,letterSpacing:.3}}>{children}</span>;
}

const inputStyle={boxSizing:"border-box",maxWidth:"100%",minWidth:0,border:`1.5px solid ${C.border}`,borderRadius:5,padding:"9px 12px",fontSize:14,fontFamily:"sans-serif",color:C.textDark,outline:"none",background:C.white};

function Field({label,children}){
  return <div style={{display:"flex",flexDirection:"column",gap:5,minWidth:0}}>
    <label style={{fontSize:11,fontWeight:700,color:C.textMid,textTransform:"uppercase",letterSpacing:.8}}>{label}</label>
    {children}
  </div>;
}
function Input({label,...props}){
  const el=<input {...props} style={{...inputStyle,...(props.style||{})}}/>;
  return label?<Field label={label}>{el}</Field>:el;
}
function Sel({label,children,...props}){
  const el=<select {...props} style={{...inputStyle,background:C.white,width:"100%"}}>{children}</select>;
  return label?<Field label={label}>{el}</Field>:el;
}
function Btn({children,variant="primary",onClick,style={},disabled=false}){
  const v={primary:{background:C.red,color:"#fff",border:"none"},navy:{background:C.navy,color:"#fff",border:"none"},
    amber:{background:C.amber,color:C.navy,border:"none"},outline:{background:C.white,color:C.navy,border:`1.5px solid ${C.navy}`},
    ghost:{background:"transparent",color:C.textLight,border:"none"},danger:{background:C.white,color:C.red,border:`1.5px solid ${C.redBorder}`}};
  const s=v[variant]||v.primary;
  return <button onClick={onClick} disabled={disabled} style={{...s,borderRadius:5,padding:"9px 18px",fontSize:13,fontWeight:700,cursor:disabled?"not-allowed":"pointer",opacity:disabled?.5:1,display:"inline-flex",alignItems:"center",gap:6,letterSpacing:.2,...style}}>{children}</button>;
}
function SectionTitle({children}){
  return <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14}}>
    <div style={{width:4,height:20,background:C.amber,borderRadius:2,flexShrink:0}}/>
    <span style={{fontSize:14,fontWeight:800,color:C.navy,textTransform:"uppercase",letterSpacing:.5}}>{children}</span>
  </div>;
}
// Popups: Esc or a tap outside closes the top one; confirmClose asks first when there is unsaved input.
// "Top" = the last popup in the page (a nested popup sits inside, and after, its parent).
let _openModals=0;
function Modal({title,onClose,children,width=620,confirmClose=null}){
  const isPhone=useIsPhone();
  const rootRef=useRef(null);
  const downOnBackdrop=useRef(false);
  const tryClose=()=>{ if(confirmClose&&!window.confirm(confirmClose)) return; onClose(); };
  const closeRef=useRef(tryClose); closeRef.current=tryClose;
  useEffect(()=>{
    if(_openModals++===0) document.body.dataset.prevOverflow=document.body.style.overflow;
    document.body.style.overflow="hidden";
    const onKey=e=>{
      if(e.key!=="Escape"||e.defaultPrevented) return;
      const all=document.querySelectorAll("[data-modal]");
      if(all[all.length-1]!==rootRef.current) return;
      e.preventDefault(); closeRef.current();
    };
    window.addEventListener("keydown",onKey);
    return ()=>{ window.removeEventListener("keydown",onKey); if(--_openModals===0){ document.body.style.overflow=document.body.dataset.prevOverflow||""; delete document.body.dataset.prevOverflow; } };
  },[]);
  return <div ref={rootRef} data-modal="" onMouseDown={e=>{downOnBackdrop.current=e.target===e.currentTarget;}} onClick={e=>{ if(downOnBackdrop.current&&e.target===e.currentTarget) tryClose(); }}
    style={{position:"fixed",inset:0,background:"rgba(28,43,58,0.72)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center",padding:isPhone?0:16}}>
    <div role="dialog" aria-modal="true" aria-label={typeof title==="string"?title:undefined}
      style={{background:C.white,borderRadius:isPhone?0:8,width:"100%",maxWidth:isPhone?"100%":width,height:isPhone?"100%":"auto",maxHeight:isPhone?"100dvh":"92vh",overflowY:"auto",overflowX:"hidden",boxShadow:"0 24px 64px rgba(0,0,0,.35)",WebkitOverflowScrolling:"touch"}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,padding:isPhone?"6px 8px 6px 16px":"10px 12px 10px 24px",borderBottom:`3px solid ${C.amber}`,background:C.navy,position:"sticky",top:0,zIndex:5,paddingTop:isPhone?"calc(6px + env(safe-area-inset-top))":undefined}}>
        <h3 style={{margin:0,fontSize:16,fontWeight:800,color:C.white,letterSpacing:.3,minWidth:0,overflowWrap:"anywhere"}}>{title}</h3>
        <button onClick={tryClose} aria-label="Close" title="Close (Esc)" style={{background:"none",border:"none",cursor:"pointer",fontSize:26,color:"#C9D3DE",lineHeight:1,width:44,height:44,flexShrink:0}}>×</button>
      </div>
      <div style={{padding:isPhone?"16px 16px calc(24px + env(safe-area-inset-bottom))":24}}>{children}</div>
    </div>
  </div>;
}
function Spinner({text="Loading…"}){
  return <div style={{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:60,gap:14}}>
    <div style={{width:36,height:36,border:`3px solid ${C.amber}`,borderTopColor:"transparent",borderRadius:"50%",animation:"spin 1s linear infinite"}}/>
    <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
    <span style={{fontSize:13,color:C.textMid}}>{text}</span>
  </div>;
}

// ─── Setup Screen ─────────────────────────────────────────────────────────────
function SetupScreen({ onConnected }) {
  const [url,setUrl]=useState("");
  const [key,setKey]=useState("");
  const [testing,setTesting]=useState(false);
  const [err,setErr]=useState("");
  const [copied,setCopied]=useState(false);

  const SQL=`-- Run in Supabase SQL Editor → New Query
create table if not exists suppliers(id text primary key,name text not null,contact text,phone text,created_at timestamptz default now());
create table if not exists parts(id text primary key,description text not null,category text,uom text default 'EA',stock integer default 0,min_stock integer default 0,location text,created_at timestamptz default now());
create table if not exists part_suppliers(id uuid primary key default gen_random_uuid(),part_id text references parts(id) on delete cascade,supplier_id text references suppliers(id) on delete cascade,mfg_part_no text,lead_days integer default 0,unit_cost numeric(10,2) default 0,unique(part_id,supplier_id));
create table if not exists license_plates(id text primary key,type text default 'Outbound',destination text,status text default 'Pending',created_at date default current_date,items jsonb default '[]');
alter table parts disable row level security;
alter table suppliers disable row level security;
alter table part_suppliers disable row level security;
alter table license_plates disable row level security;
insert into suppliers(id,name,contact,phone) values('SUP-001','Aldrich Chemical Co.','orders@aldrichchem.com','800-325-3010'),('SUP-002','Parker Hannifin','industrial@parker.com','216-896-3000'),('SUP-003','Swagelok','info@swagelok.com','440-349-5934'),('SUP-004','McMaster-Carr','orders@mcmaster.com','630-833-0300') on conflict do nothing;
insert into parts(id,description,category,uom,stock,min_stock,location) values('CT-BC-0001','HDPE Containment Body 55gal','Containment','EA',24,10,'A-01-03'),('CT-BC-0002','PTFE Gasket 2-inch','Seals & Gaskets','EA',8,25,'B-03-01'),('CT-BC-0003','316 SS Ball Valve 1/2"','Valves','EA',42,15,'C-02-04'),('CT-BC-0004','Chlorine Sensor Probe','Instrumentation','EA',5,5,'D-01-01'),('CT-BC-0005','HDPE Lid Assembly','Containment','EA',19,8,'A-01-04'),('CT-BC-0006','Vent Filter HEPA 4"','Filtration','EA',3,12,'B-04-02') on conflict do nothing;
insert into part_suppliers(part_id,supplier_id,mfg_part_no,lead_days,unit_cost) values('CT-BC-0001','SUP-002','HB-55-HDPE',7,142),('CT-BC-0001','SUP-004','MC-HDPE-55G',5,138.50),('CT-BC-0002','SUP-003','SS-PTFE-2',3,4.75),('CT-BC-0002','SUP-004','MC-GKT-PTFE',2,5.10),('CT-BC-0003','SUP-003','SW-BV-SS-050',4,67.80),('CT-BC-0004','SUP-001','AC-CLR-PRB-01',14,312),('CT-BC-0005','SUP-002','HB-LID-ASM',7,58.25),('CT-BC-0005','SUP-004','MC-LID-HDPE',4,55),('CT-BC-0006','SUP-004','MC-VNT-HEPA4',2,18.40) on conflict do nothing;`;

  async function connect() {
    if (!url||!key) return;
    setTesting(true); setErr("");
    try {
      const sb = await initSB(url.trim(), key.trim());
      const { error } = await sb.from("parts").select("id").limit(1);
      if (error) throw new Error(error.message);
      saveConfig({ url:url.trim(), key:key.trim() });
      onConnected();
    } catch(e) { setErr(e.message||"Connection failed"); setTesting(false); _sb=null; }
  }

  return (
    <div style={{minHeight:"100vh",background:C.offWhite}}>
      <div style={{background:C.navy,borderBottom:`4px solid ${C.amber}`,padding:"16px 24px",display:"flex",alignItems:"center",gap:10}}>
        <div style={{background:C.amber,width:5,height:32,borderRadius:2}}/>
        <div><div style={{fontSize:18,fontWeight:900,color:C.white}}>ChlorTainer</div>
          <div style={{fontSize:9,fontWeight:700,color:C.amber,letterSpacing:2.5,textTransform:"uppercase"}}>Inventory System — Setup</div></div>
      </div>
      <div style={{maxWidth:600,margin:"32px auto",padding:"0 20px"}}>
        <div style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:10,padding:24,marginBottom:16}}>
          <SectionTitle>Step 1 — Run SQL in Supabase</SectionTitle>
          <p style={{fontSize:13,color:C.textMid,margin:"0 0 12px"}}>Go to <strong>Supabase → SQL Editor → New Query</strong>, paste and run:</p>
          <div style={{position:"relative"}}>
            <pre style={{background:"#0D1520",color:"#A8C8E8",borderRadius:8,padding:16,fontSize:10,overflowX:"auto",margin:0,lineHeight:1.6,maxHeight:180,overflowY:"auto"}}>{SQL}</pre>
            <button onClick={()=>{navigator.clipboard.writeText(SQL);setCopied(true);setTimeout(()=>setCopied(false),2000);}}
              style={{position:"absolute",top:8,right:8,background:copied?C.greenText:C.amber,color:copied?"#fff":C.navy,border:"none",borderRadius:5,padding:"4px 10px",fontSize:11,fontWeight:700,cursor:"pointer"}}>
              {copied?"✅ Copied":"Copy SQL"}
            </button>
          </div>
        </div>
        <div style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:10,padding:24}}>
          <SectionTitle>Step 2 — Enter Credentials</SectionTitle>
          <p style={{fontSize:13,color:C.textMid,margin:"0 0 16px"}}>From <strong>Supabase → Project Settings → API</strong>:</p>
          <div style={{display:"grid",gap:14}}>
            <Input label="Project URL" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://xxxx.supabase.co"/>
            <Input label="Anon Public Key" value={key} onChange={e=>setKey(e.target.value)} placeholder="eyJ..." style={{fontFamily:"monospace",fontSize:12}}/>
          </div>
          {err&&<div style={{marginTop:12,background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.red}}>❌ {err}</div>}
          <div style={{marginTop:16}}>
            <Btn onClick={connect} disabled={!url||!key||testing} style={{width:"100%",justifyContent:"center"}}>
              {testing?"Connecting…":"Connect to Supabase"}
            </Btn>
          </div>
          <p style={{fontSize:11,color:C.textLight,margin:"10px 0 0"}}>Credentials saved to this browser only.</p>
        </div>
      </div>
    </div>
  );
}

// ─── Login Screen ─────────────────────────────────────────────────────────────
function LoginScreen({ onLogin }) {
  const [email,setEmail]=useState("");
  const [loading,setLoading]=useState(false);
  const [sent,setSent]=useState(false);
  const [err,setErr]=useState("");

  async function sendLink(){
    if(!email) return;
    setLoading(true); setErr("");
    try {
      const {error} = await _sb.auth.signInWithOtp({
        email:email.trim(),
        options:{ shouldCreateUser:false, emailRedirectTo:window.location.origin }
      });
      if(error) throw new Error(error.message);
      setSent(true);
    } catch(e){ setErr(e.message); }
    setLoading(false);
  }

  return (
    <div style={{minHeight:"100vh",background:C.offWhite,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
      <div style={{width:"100%",maxWidth:400}}>
        <div style={{background:C.navy,borderBottom:`4px solid ${C.amber}`,borderRadius:"10px 10px 0 0",padding:"24px 28px",display:"flex",alignItems:"center",gap:10}}>
          <div style={{background:C.amber,width:5,height:36,borderRadius:2}}/>
          <div>
            <div style={{fontSize:20,fontWeight:900,color:C.white}}>ChlorTainer</div>
            <div style={{fontSize:10,fontWeight:700,color:C.amber,letterSpacing:2.5,textTransform:"uppercase"}}>Inventory System</div>
          </div>
        </div>
        <div style={{background:C.white,border:`1.5px solid ${C.border}`,borderTop:"none",borderRadius:"0 0 10px 10px",padding:28}}>
          {sent ? (
            <>
              <div style={{fontSize:15,fontWeight:700,color:C.navy,marginBottom:10}}>📧 Check your email</div>
              <p style={{fontSize:13,color:C.textMid,margin:0,lineHeight:1.5}}>
                We sent a sign-in link to <b>{email.trim()}</b>. Open it on this device to sign in.
              </p>
              <Btn onClick={()=>{setSent(false);setErr("");}}
                style={{width:"100%",justifyContent:"center",marginTop:16}}>
                Use a different email
              </Btn>
            </>
          ) : (
            <>
              <div style={{fontSize:15,fontWeight:700,color:C.navy,marginBottom:20}}>Sign in to continue</div>
              <Field label="Email">
                <input type="email" value={email} onChange={e=>setEmail(e.target.value)}
                  onKeyDown={e=>e.key==="Enter"&&sendLink()}
                  placeholder="you@chlortainer.com"
                  style={{...inputStyle,width:"100%"}}/>
              </Field>
              {err&&<div style={{marginTop:12,background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.red}}>❌ {err}</div>}
              <Btn onClick={sendLink} disabled={!email||loading}
                style={{width:"100%",justifyContent:"center",marginTop:16}}>
                {loading?"Sending…":"Email me a sign-in link"}
              </Btn>
              <p style={{fontSize:11,color:C.textLight,margin:"12px 0 0",textAlign:"center"}}>
                Only registered users can sign in. Contact your administrator for access.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Data Hook ────────────────────────────────────────────────────────────────
function useData() {
  const [parts,setParts]=useState([]);
  const [suppliers,setSuppliers]=useState([]);
  const [lps,setLps]=useState([]);
  const [mfgBarcodes,setMfgBarcodes]=useState([]);
  const [supplierStock,setSupplierStock]=useState([]);
  const [packingSlipTypes,setPackingSlipTypes]=useState([]);
  const [customers,setCustomers]=useState([]);
  const [fabricators,setFabricators]=useState([]);
  const [vesselModels,setVesselModels]=useState([]);
  const [controlLines,setControlLines]=useState([]);
  const [orders,setOrders]=useState([]);
  const [orderLines,setOrderLines]=useState([]);
  const [packingLines,setPackingLines]=useState([]);
  const [maintKits,setMaintKits]=useState([]);
  const [kitLines,setKitLines]=useState([]);
  const [asmLines,setAsmLines]=useState([]);   // assembly bill of materials: assembly part -> component parts
  const [maintLines,setMaintLines]=useState([]);
  const [procurement,setProcurement]=useState([]);
  const [purchaseOrders,setPurchaseOrders]=useState([]);
  const [poLines,setPoLines]=useState([]);
  const [labelQueue,setLabelQueue]=useState([]);   // item labels waiting to print (shared across devices)
  const [labelPrintedAt,setLabelPrintedAt]=useState({});   // part id → last bin label print (from audit_log, shared)
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState(null);

  const fetchAll = async () => {
    const sb = _sb;
    const [{data:sups},{data:rawParts},{data:links},{data:plates},{data:barcodes},{data:supStock},{data:pst},{data:custs},
           {data:vms},{data:cls},{data:ords},{data:ols},{data:kits},{data:kls},{data:mls},{data:procs},{data:pos},{data:pols},{data:fabs},{data:fabStockRows}] = await Promise.all([
      sb.from("suppliers").select("*").order("name"),
      sb.from("parts").select("*").order("id"),
      sb.from("part_suppliers").select("*"),
      sb.from("license_plates").select("*").order("created_at",{ascending:false}),
      sb.from("mfg_barcodes").select("*").order("created_at",{ascending:false}),
      sb.from("supplier_stock").select("*"),
      sb.from("packing_slip_types").select("*").order("sort_order"),
      sb.from("customers").select("*").order("name"),
      sb.from("vessel_models").select("*").order("name"),
      sb.from("control_list_lines").select("*").order("line_no",{nullsFirst:false}).order("created_at"),
      sb.from("orders").select("*").order("created_at",{ascending:false}),
      sb.from("order_lines").select("*").order("created_at"),
      sb.from("maintenance_kits").select("*").order("name"),
      sb.from("maintenance_kit_lines").select("*"),
      sb.from("maintenance_order_lines").select("*").order("created_at"),
      sb.from("part_procurement").select("*"),
      sb.from("purchase_orders").select("*").order("created_at",{ascending:false}),
      sb.from("purchase_order_lines").select("*").order("created_at"),
      sb.from("fabricators").select("*").order("name"),
      sb.from("fabricator_stock").select("*"),   // empty (error ignored) until the fabricator-stock migration is in
    ]);
    const stitched=(rawParts||[]).map(p=>{
      const ls=(links||[]).filter(l=>l.part_id===p.id);
      // Ships direct = every supplier link ships direct (never held in TGO stock, never picked here).
      const directFrom=ls.length>0&&ls.every(l=>l.ships_direct)?((sups||[]).find(x=>x.id===ls[0].supplier_id)?.name||ls[0].supplier_id):null;
      // Fabricator stock = kept and shipped by vessel manufacturers, never on TGO racks; one count per fabricator.
      const fabStock=p.stocked_at==="fabricator"?(fabStockRows||[]).filter(r=>r.part_id===p.id).map(r=>({...r,name:(fabs||[]).find(f=>f.id===r.fabricator_id)?.name||r.fabricator_id})):[];
      return {...p,minStock:p.min_stock,directFrom:p.stocked_at==="fabricator"?null:directFrom,atFab:p.stocked_at==="fabricator",fabStock,
        suppliers:ls.map(l=>({supplierId:l.supplier_id,mfgPartNo:l.mfg_part_no,leadDays:l.lead_days,unitCost:parseFloat(l.unit_cost),shipsDirect:!!l.ships_direct}))};
    });
    setSuppliers(sups||[]);
    setParts(stitched);
    setLps((plates||[]).map(lp=>({...lp,createdAt:lp.created_at,items:lp.items||[]})));
    setMfgBarcodes(barcodes||[]);
    setSupplierStock(supStock||[]);
    setPackingSlipTypes(pst||[]);
    setCustomers(custs||[]);
    setFabricators(fabs||[]);
    setVesselModels(vms||[]);
    setControlLines(cls||[]);
    setOrders(ords||[]);
    setOrderLines(ols||[]);
    { const {data:opl}=await sb.from("order_packing_lines").select("*").order("list_type").order("line_no",{nullsFirst:false}).order("created_at"); setPackingLines(opl||[]); }
    setMaintKits(kits||[]);
    setKitLines(kls||[]);
    setMaintLines(mls||[]);
    setProcurement(procs||[]);
    setPurchaseOrders(pos||[]);
    setPoLines(pols||[]);
    { const {data:lq}=await sb.from("label_queue").select("*").order("created_at"); setLabelQueue(lq||[]); }
    { const {data:lp}=await sb.from("audit_log").select("created_at,details").eq("action","bin_labels_printed").order("created_at");
      const m={}; (lp||[]).forEach(r=>(r.details?.parts||[]).forEach(id=>{ m[id]=r.created_at; })); setLabelPrintedAt(m); }
    { const {data:ac}=await sb.from("assembly_components").select("*").order("created_at"); setAsmLines(ac||[]); }
  };

  useEffect(()=>{
    let subs=[];
    (async()=>{
      try {
        await fetchAll();
        setLoading(false);
        const refresh=()=>fetchAll();
        subs=[
          _sb.channel("p").on("postgres_changes",{event:"*",schema:"public",table:"parts"},refresh).subscribe(),
          _sb.channel("s").on("postgres_changes",{event:"*",schema:"public",table:"suppliers"},refresh).subscribe(),
          _sb.channel("l").on("postgres_changes",{event:"*",schema:"public",table:"part_suppliers"},refresh).subscribe(),
          _sb.channel("lp").on("postgres_changes",{event:"*",schema:"public",table:"license_plates"},refresh).subscribe(),
          _sb.channel("mb").on("postgres_changes",{event:"*",schema:"public",table:"mfg_barcodes"},refresh).subscribe(),
          _sb.channel("ss").on("postgres_changes",{event:"*",schema:"public",table:"supplier_stock"},refresh).subscribe(),
          _sb.channel("pst").on("postgres_changes",{event:"*",schema:"public",table:"packing_slip_types"},refresh).subscribe(),
          _sb.channel("cust").on("postgres_changes",{event:"*",schema:"public",table:"customers"},refresh).subscribe(),
          _sb.channel("lq").on("postgres_changes",{event:"*",schema:"public",table:"label_queue"},async()=>{ const {data}=await _sb.from("label_queue").select("*").order("created_at"); setLabelQueue(data||[]); }).subscribe(),
        ];
      } catch(e){setError(e.message);setLoading(false);}
    })();
    return ()=>subs.forEach(s=>s.unsubscribe());
  },[]);

  async function addPart(form){
    const newNo=(form.newPartNo||"").trim();
    const legacyNo=(form.legacyPartNo||"").trim();
    if(!newNo) throw new Error("A new part number is required.");
    const id=`${PART_PREFIX}${newNo}`;
    if(parts.some(p=>p.id.toUpperCase()===id.toUpperCase())) throw new Error(`${id} already exists.`);
    await dbRun(_sb.from("parts").insert({id,new_part_no:newNo,legacy_part_no:legacyNo||null,new_no_pending:false,description:form.description,category:form.category,uom:form.uom,stock:+form.stock||0,min_stock:+form.minStock||0,location:form.location}));
    await logAudit("part_add","part",id,{description:form.description,category:form.category,stock:+form.stock||0,new_part_no:newNo,legacy_part_no:legacyNo||null});
  }
  async function uploadPartImage(partId, file) {
    const ext = file.name.split('.').pop() || 'jpg';
    const path = `${partId}.${ext}`;
    // Remove old image first
    await _sb.storage.from("part-images").remove([`${partId}.jpg`,`${partId}.jpeg`,`${partId}.png`,`${partId}.webp`]).catch(()=>{});
    const { error } = await _sb.storage.from("part-images").upload(path, file, { upsert: true, contentType: file.type });
    if (error) throw new Error(error.message);
    const { data } = _sb.storage.from("part-images").getPublicUrl(path);
    const url = data.publicUrl + `?t=${Date.now()}`; // cache bust
    await _sb.from("parts").update({ image_url: url }).eq("id", partId);
    await logAudit("image_upload","part",partId,{url});
  }
  async function removePartImage(partId) {
    await _sb.storage.from("part-images").remove([`${partId}.jpg`,`${partId}.jpeg`,`${partId}.png`,`${partId}.webp`]).catch(()=>{});
    await _sb.from("parts").update({ image_url: null }).eq("id", partId);
    await logAudit("image_remove","part",partId,{});
  }
  async function updatePartDescription(partId,description){
    const to=String(description||"").trim().replace(/\s+/g," ");
    if(!to) throw new Error("The description can't be blank.");
    const {data:pr,error}=await _sb.from("parts").select("description").eq("id",partId).single();
    if(error) throw new Error(error.message);
    if(pr.description===to) return;
    await dbRun(_sb.from("parts").update({description:to}).eq("id",partId));
    await logAudit("part_description","part",partId,{field:"description",from:pr.description,to});
    await fetchAll();
  }
  async function setPartActive(partId,active,reason=""){
    await dbRun(_sb.from("parts").update({active,inactive_reason:active?null:(reason||null)}).eq("id",partId));
    await logAudit(active?"part_reactivate":"part_deactivate","part",partId,{reason:reason||undefined});
    await fetchAll();
  }
  // Bin moves: {to} places the part; {pending:true} pulls it and sets it aside; {inactiveReason} retires it.
  async function movePart(partId,{to=null,pending=false,inactiveReason=null,refresh=true}={}){
    const {data:pr,error}=await _sb.from("parts").select("location,move_from,move_pending_at").eq("id",partId).single();
    if(error) throw new Error(error.message);
    const from=pr?.location||pr?.move_from||null;
    const clear={move_from:null,move_pending_at:null,move_pending_by:null};
    if(inactiveReason!=null){
      await dbRun(_sb.from("parts").update({active:false,inactive_reason:inactiveReason,...clear}).eq("id",partId));
      await logAudit("part_deactivate","part",partId,{reason:inactiveReason,from_location:from,source:"move"});
    }else if(to){
      if(!/^(R\d+-S[1-6]-B\d{2}|FL-\d{2})$/.test(to)) throw new Error("Choose a full location (rack, shelf and bin, or a floor spot).");
      await dbRun(_sb.from("parts").update({location:to,...clear}).eq("id",partId));
      await logAudit(pr?.move_pending_at?"part_move_in":"part_move","part",partId,{field:"location",from,to});
    }else if(pending){
      await dbRun(_sb.from("parts").update({location:null,move_from:from,move_pending_at:new Date().toISOString(),move_pending_by:getCurrentUser()?.email||null}).eq("id",partId));
      await logAudit("part_move_out","part",partId,{field:"location",from,to:null});
    }else throw new Error("Nothing to do.");
    if(refresh) await fetchAll();
  }
  // Staging in bulk: send many parts to staging, or place many staged parts in one bin.
  // Returns {ok:[ids], failed:[{id,error}]}; reloads once at the end.
  async function movePartsBulk(partIds,opts={}){
    const ok=[],failed=[];
    for(const id of partIds){
      try{ await movePart(id,{...opts,refresh:false}); ok.push(id); }
      catch(e){ failed.push({id,error:e.message||String(e)}); }
    }
    await fetchAll();
    return {ok,failed};
  }
  async function updateStock(partId,newStock,details={}){
    const part=parts.find(p=>p.id===partId);
    await _sb.from("parts").update({stock:newStock}).eq("id",partId);
    await logAudit("stock_adjust","part",partId,{from:part?.stock,to:newStock,...details});
  }
  const supplierKey=n=>String(n||"").toLowerCase().replace(/[^a-z0-9]/g,"");
  const supplierDupe=(name,exceptId)=>suppliers.find(s=>s.id!==exceptId&&supplierKey(s.name)===supplierKey(name));
  async function addSupplier(form){
    const name=(form.name||"").trim();
    const dupe=supplierDupe(name);
    if(dupe) throw new Error(`"${dupe.name}" is already a supplier (${dupe.id}).`);
    // Next number after the highest existing SUP-### (count+1 could reuse an id after a delete).
    const max=suppliers.reduce((m,s)=>Math.max(m,+(String(s.id).match(/^SUP-(\d+)$/)?.[1]||0)),0);
    const id=`SUP-${String(max+1).padStart(3,"0")}`;
    const {error}=await _sb.from("suppliers").insert({id,name,contact:form.contact,phone:form.phone,qbo_vendor_id:(form.qbo_vendor_id||"").trim()||null});
    if(error) throw new Error(error.message);
    await logAudit("supplier_add","supplier",id,{name});
    await fetchAll();
  }
  // Admin only (enforced in the UI).
  async function updateSupplier(id,form){
    const name=(form.name||"").trim();
    if(!name) throw new Error("Supplier name is required.");
    const dupe=supplierDupe(name,id);
    if(dupe) throw new Error(`"${dupe.name}" is already a supplier (${dupe.id}).`);
    const before=suppliers.find(s=>s.id===id)||{};
    const next={name,contact:(form.contact||"").trim(),phone:(form.phone||"").trim(),qbo_vendor_id:(form.qbo_vendor_id||"").trim()||null};
    const {error}=await _sb.from("suppliers").update(next).eq("id",id);
    if(error) throw new Error(error.message);
    const changes=Object.fromEntries(Object.keys(next).filter(k=>(before[k]||null)!==(next[k]||null)).map(k=>[k,{from:before[k]??null,to:next[k]}]));
    await logAudit("supplier_edit","supplier",id,{name,changes});
    await fetchAll();
  }
  // What still points at a supplier. A supplier can only be deleted when nothing does.
  async function supplierUsage(id){
    const count=async(t,col)=>{ const {count:n,error}=await _sb.from(t).select("*",{count:"exact",head:true}).eq(col,id); if(error) throw new Error(error.message); return n||0; };
    const [links,stock,reqs,barcodes,pref,backup]=await Promise.all([
      count("part_suppliers","supplier_id"),count("supplier_stock","supplier_id"),count("purchase_orders","supplier_id"),
      count("mfg_barcodes","supplier_id"),count("part_procurement","preferred_supplier_id"),count("part_procurement","backup_supplier_id")]);
    return {links,stock,reqs,barcodes,procurement:pref+backup};
  }
  async function deleteSupplier(id){
    const u=await supplierUsage(id);
    const used=[u.links&&`${u.links} linked part(s)`,u.stock&&`${u.stock} supplier stock record(s)`,u.reqs&&`${u.reqs} requisition(s)`,
      u.barcodes&&`${u.barcodes} product barcode(s)`,u.procurement&&`${u.procurement} replenishment setting(s)`].filter(Boolean);
    if(used.length) throw new Error(`Can't delete: this supplier is still used by ${used.join(", ")}. Move or unlink those first.`);
    const sup=suppliers.find(s=>s.id===id)||{};
    const {error}=await _sb.from("suppliers").delete().eq("id",id);
    if(error) throw new Error(error.message);
    await logAudit("supplier_delete","supplier",id,{name:sup.name,contact:sup.contact||null,phone:sup.phone||null,qbo_vendor_id:sup.qbo_vendor_id||null});
    await fetchAll();
  }
  async function linkSupplier(partId,form){
    await dbRun(_sb.from("part_suppliers").upsert({part_id:partId,supplier_id:form.supplierId,mfg_part_no:form.mfgPartNo||null,lead_days:+form.leadDays||0,unit_cost:+form.unitCost||0,...(form.shipsDirect!==undefined?{ships_direct:!!form.shipsDirect}:{})}));
    await logAudit("supplier_link","part",partId,{supplier_id:form.supplierId,mfg_part_no:form.mfgPartNo,ships_direct:!!form.shipsDirect});
    await afterDirectChange(partId);
  }
  // Turn drop-ship on or off for every supplier link of a part (the Ships from box and each supplier row).
  async function setShipsDirect(partId,on,supplierId=null){
    let q=_sb.from("part_suppliers").update({ships_direct:!!on}).eq("part_id",partId);
    if(supplierId) q=q.eq("supplier_id",supplierId);
    await dbRun(q);
    await logAudit("supplier_link","part",partId,{ships_direct:!!on,supplier_id:supplierId||"all"});
    await afterDirectChange(partId);
  }
  // A part that now ships direct from every supplier never comes to TGO: take it out of staging and its bin.
  async function afterDirectChange(partId){
    const {data:ls}=await _sb.from("part_suppliers").select("ships_direct").eq("part_id",partId);
    if((ls||[]).length>0&&ls.every(l=>l.ships_direct))
      await dbRun(_sb.from("parts").update({location:null,move_pending_at:null,move_from:null,move_pending_by:null}).eq("id",partId));
    await fetchAll();
  }
  async function unlinkSupplier(partId,supplierId){
    await _sb.from("part_suppliers").delete().eq("part_id",partId).eq("supplier_id",supplierId);
    await logAudit("supplier_unlink","part",partId,{supplier_id:supplierId});
  }
  async function createLP(form,items){
    const today=new Date().toISOString().slice(0,10).replace(/-/g,"");
    const suffix=Math.random().toString(36).slice(2,6).toUpperCase();
    const id=`LP-${today}-${suffix}`;
    await dbRun(_sb.from("license_plates").insert({id,type:form.type,destination:form.destination,status:form.status,created_at:new Date().toISOString().slice(0,10),items,packing_slip_type:form.packing_slip_type||null,quote_number:form.quote_number||null,po_number:form.po_number||null,customer_id:form.customer_id||null,order_id:form.order_id||null}));   // errors surface instead of a silent no-op
    await logAudit("lp_create","license_plate",id,{type:form.type,destination:form.destination,packing_slip_type:form.packing_slip_type,quote_number:form.quote_number,po_number:form.po_number,items});
    return id;
  }
  // ── Packing lists loaded from QuickBooks slips (the source for an order's LP) ──
  async function savePackingList(orderId, listType, lines, meta={}){
    await dbRun(_sb.from("order_packing_lines").delete().eq("order_id",orderId).eq("list_type",listType));
    const rows=lines.map((l,i)=>({order_id:orderId,list_type:listType,line_no:i+1,part_id:l.partId,qty:+l.qty,printed_no:l.no||null,printed_desc:l.desc||null,slip_date:meta.slipDate||null,source_file:meta.file||null}));
    if(rows.length) await dbRun(_sb.from("order_packing_lines").insert(rows));
    await logAudit("packing_list_load","order",orderId,{list_type:listType,lines:rows.length,file:meta.file,slip_date:meta.slipDate});
    await fetchAll();
  }
  async function deletePackingList(orderId, listType){
    await dbRun(_sb.from("order_packing_lines").delete().eq("order_id",orderId).eq("list_type",listType));
    // Its PDF goes too, unless another list on the order came from the same file.
    const src=packingLines.find(l=>l.order_id===orderId&&l.list_type===listType)?.source_file||null;
    const shared=src&&packingLines.some(l=>l.order_id===orderId&&l.list_type!==listType&&l.source_file===src);
    await logAudit("packing_list_delete","order",orderId,{list_type:listType,file:src});
    try{ if(src&&!shared) await deleteOrderPdfs(orderId,[orderPdfPath(orderId,src)]); } finally { await fetchAll(); }
  }
  // ── Build a shipment LP from an order: its packing slips, or a maintenance order's part/kit lines ──
  // Vessels on a manufacturing order never add parts: with no packing slip loaded there is nothing to build.
  function buildOrderLpItems(order, plOverride=null){
    const map=new Map(); const skipped=[];
    const add=(partId,qty,list)=>{
      const p=parts.find(x=>x.id===partId);
      if(!p){ skipped.push(partId); return; }
      const q=Math.ceil((+qty)||0); if(q<=0) return;
      const key=`${list}|${partId}`;
      if(map.has(key)){ map.get(key).qty+=q; return; }
      map.set(key,{...newLpLine(p,partId,q,{list}),seq:map.size+1});
    };
    const pl=plOverride||packingLines.filter(l=>l.order_id===order.id);
    if(pl.length>0){
      pl.forEach(l=>add(l.part_id,l.qty,l.list_type));
    } else if((order.order_type||"manufacturing")==="maintenance"){
      maintLines.filter(l=>l.order_id===order.id&&l.status!=="Cancelled").forEach(l=>{
        if(l.line_type==="part") add(l.part_id,l.qty,"Maintenance Parts");
        else kitLines.filter(k=>k.kit_id===l.kit_id).forEach(k=>add(k.part_id,k.qty*(+l.qty||1),maintKits.find(m=>m.id===l.kit_id)?.name||"Kit"));
      });
    }
    const order_of=t=>{const i=packingSlipTypes.findIndex(x=>x.name===t);return i<0?99:i;};
    // Packing-list types in the app's order; within a list, lines stay in packing-slip order.
    const items=[...map.values()].sort((a,b)=>order_of(a.list)-order_of(b.list)||a.seq-b.seq).map(({seq,...it})=>it);
    return {items,skipped,fromPacking:pl.length>0};
  }
  // Compare an LP with its order's current lines (the LP copies them only when it's created).
  // Lines match on packing list + part. Picked lines are never dropped, and a qty never goes below what's picked.
  function lpOrderDiff(lp,items){
    const order=orders.find(o=>o.id===lp?.order_id);
    if(!order) return null;
    const built=buildOrderLpItems(order), want=built.items;
    // No packing slip loaded right now (e.g. one was removed to be reloaded): don't offer to empty the LP.
    if(!built.fromPacking&&(order.order_type||"manufacturing")==="manufacturing") return null;
    const key=it=>`${it.list||""}|${it.partId}`;
    const cur=items||[];
    const added=[],changed=[],removed=[],keptPicked=[];
    const next=[];
    cur.forEach(it=>{
      const w=want.find(x=>key(x)===key(it));
      const picked=+it.picked||0;
      if(w){
        const q=Math.max(w.qty,picked);
        if(q!==it.qty) changed.push({partId:it.partId,from:it.qty,to:q});
        next.push({...it,qty:q});
      } else if(picked>0){ keptPicked.push({partId:it.partId,picked}); next.push(it); }
      else removed.push({partId:it.partId,qty:it.qty});
    });
    want.forEach(w=>{ if(!cur.some(it=>key(it)===key(w))){ added.push({partId:w.partId,qty:w.qty,direct:w.source==="direct",fromFab:w.source==="fabricator"}); next.push(w); } });
    return {next,added,changed,removed,keptPicked,changes:added.length+changed.length+removed.length};
  }

  async function createLpFromOrder(orderId){
    const order=orders.find(o=>o.id===orderId);
    if(!order) throw new Error("Order not found.");
    const {items,skipped,fromPacking}=buildOrderLpItems(order);
    if(items.length===0) throw new Error((order.order_type||"manufacturing")==="manufacturing"?"Nothing to load yet. Upload this order's packing slips first; the license plate is built from them.":"Nothing to load: this order has no packing slip and no part lines yet.");
    const id=await createLP({type:"Outbound",destination:lpDestination(order,customers),status:"Open",quote_number:order.quote_number,po_number:order.po_number,customer_id:order.customer_id,order_id:order.id},items);
    await fetchAll();
    return {id,lines:items.length,direct:items.filter(i=>i.source==="direct").length,fromFab:items.filter(i=>i.source==="fabricator").length,skipped,fromPacking};
  }
  // ── Import a QuickBooks sales order / packing slip PDF ─────────────────────
  // One pass: customer (existing or new) → order with ship-to → original PDFs saved →
  // one packing list per PDF (slip order) → optional order-demand lines → optional LP. Steps run in order; if one fails
  // the error names what was already saved so nothing is silently half-done.
  async function importSalesOrder(d){
    const done=[];
    try{
      const resolve=async(spec,label)=>{
        if(spec.id) return customers.find(c=>c.id===spec.id)||{id:spec.id,name:spec.name};
        const {customer,isNew}=await findOrCreateCustomer(spec.form);
        done.push(`${label} customer ${customer.name}${isNew?" (new)":" (existing)"}`);
        return customer;
      };
      const sold=await resolve(d.soldTo,"Sold To");
      const shipC=d.shipToSameAsSold?sold:await resolve(d.shipToCustomer,"Ship To");
      const customerId=sold.id, customerName=sold.name;
      const id=newId("ORD");
      const st=d.shipTo||{};
      const orderType=d.orderType==="manufacturing"?"manufacturing":"maintenance";
      await dbRun(_sb.from("orders").insert({id,order_type:orderType,customer_id:customerId,quote_number:d.quote||null,po_number:d.po||null,
        project_name:d.projectName||null,notes:d.notes||null,status:"Open",created_by:getCurrentUser()?.id||null,
        ship_to_name:st.name||null,ship_to_attn:st.attn||null,ship_to_address:st.address||null,ship_to_city:st.city||null,ship_to_state:st.state||null,ship_to_zip:st.zip||null,ship_to_phone:st.phone||null,
        ship_date:d.shipDate||null,part_numbering:d.scheme,ship_to_customer_id:shipC.id}));
      done.push(`order ${id}`);
      // Every PDF is kept in the order's folder; source_pdf_path points at the first one.
      let firstPath=null; const notSaved=[];
      for(const L of d.lists){
        const path=orderPdfPath(id,L.file.name);
        const {error}=await _sb.storage.from("sales-orders").upload(path,L.file,{contentType:"application/pdf",upsert:true});
        if(error) notSaved.push(L.file.name); else if(!firstPath) firstPath=path;
      }
      if(firstPath) await dbRun(_sb.from("orders").update({source_pdf_path:firstPath}).eq("id",id));
      const pdfSaved=notSaved.length===0;
      const rows=d.lists.flatMap(L=>L.lines.map((l,i)=>({order_id:id,list_type:L.listType,line_no:i+1,part_id:l.partId,qty:+l.qty,printed_no:l.no||null,printed_desc:l.desc||null,slip_date:L.slipDate||null,source_file:L.file.name})));
      await dbRun(_sb.from("order_packing_lines").insert(rows));
      done.push(`${rows.length} packing-list lines`);
      if(d.addDemand&&orderType==="maintenance"){
        await dbRun(_sb.from("maintenance_order_lines").insert(d.lists.flatMap(L=>L.lines).map(l=>({order_id:id,line_type:"part",part_id:l.partId,qty:+l.qty,needed_by:d.shipDate||null,notes:`From sales order ${d.quote||""} line ${l.no}`.trim()}))));
        done.push("order-demand lines");
      }
      let lpId=null;
      if(d.createLp){
        const {items}=buildOrderLpItems({id,order_type:orderType},rows);
        if(items.length){
          lpId=await createLP({type:"Outbound",destination:lpDestination({id,ship_to_name:st.name||shipC.name||customerName,project_name:d.projectName},customers),status:"Open",quote_number:d.quote,po_number:d.po,customer_id:customerId,order_id:id},items);
          done.push(`license plate ${lpId}`);
        }
      }
      await logAudit("sales_order_import","order",id,{order_type:orderType,file:d.lists.map(L=>L.file.name).join(", "),packing_lists:d.lists.map(L=>L.listType),quote:d.quote,po:d.po,part_numbering:d.scheme,lines:rows.length,customer_id:customerId,ship_to_customer_id:shipC.id,license_plate:lpId,pdf_saved:pdfSaved});
      await fetchAll();
      return {orderId:id,lpId,pdfSaved,notSaved};
    }catch(e){
      await fetchAll().catch(()=>{});
      throw new Error((e.message||String(e))+(done.length?`\n\nAlready saved: ${done.join(", ")}.`:""));
    }
  }
  // Returns the existing customer with the same name + ZIP, or creates it (database decides, so no duplicates).
  async function findOrCreateCustomer(form){
    const {data,error}=await _sb.rpc("find_or_create_customer",{c:form});
    if(error) throw new Error(error.message);
    const isNew=!customers.some(c=>c.id===data.id);
    setCustomers(prev=>[...prev.filter(c=>c.id!==data.id),data].sort((a,b)=>a.name.localeCompare(b.name)));
    await logAudit(isNew?"customer_add":"customer_reuse","customer",data.id,{name:data.name,source:"sales_order_import"});
    return {customer:data,isNew};
  }
  // Removes saved PDFs from storage, and clears the order's link if it pointed at one of them.
  async function deleteOrderPdfs(orderId,paths){
    if(!paths.length) return;
    const {error}=await _sb.storage.from("sales-orders").remove(paths);
    if(error) throw new Error("The PDF could not be deleted: "+error.message);
    if(paths.includes(orders.find(o=>o.id===orderId)?.source_pdf_path)) await dbRun(_sb.from("orders").update({source_pdf_path:null}).eq("id",orderId));
    await logAudit("order_pdf_delete","order",orderId,{files:paths.map(x=>x.split("/").pop())});
  }
  async function uploadOrderPdf(orderId,file){
    const {error}=await _sb.storage.from("sales-orders").upload(orderPdfPath(orderId,file.name),file,{contentType:"application/pdf",upsert:true});
    if(error) throw new Error(error.message);
    await logAudit("order_pdf_save","order",orderId,{file:file.name});
  }
  // All the PDFs saved with an order (an import can hold its Loose, Main and Spare lists).
  async function listSalesOrderPdfs(orderId){
    const {data,error}=await _sb.storage.from("sales-orders").list(orderId);
    if(error) throw new Error(error.message);
    return (data||[]).filter(f=>f.id).map(f=>({name:f.name,path:`${orderId}/${f.name}`}));
  }
  async function getSalesOrderPdfUrl(path){
    const {data,error}=await _sb.storage.from("sales-orders").createSignedUrl(path,600);
    if(error) throw new Error(error.message);
    return data.signedUrl;
  }
  async function getAppSetting(key){
    const {data}=await _sb.from("app_settings").select("value").eq("key",key).maybeSingle();
    return data?data.value:null;
  }
  async function setAppSetting(key,value){
    await dbRun(_sb.from("app_settings").upsert({key,value,updated_at:new Date().toISOString(),updated_by:getCurrentUser()?.email||null}));
    await logAudit("setting_change","app_settings",key,{value});
  }
  // ── Picking into a license plate (shipping container) ─────────────────────
  // A pick removes stock from the TGO warehouse immediately. Stock is drawn from the
  // supplier-attributed rows first (preferred supplier first), then from any unassigned
  // remainder of parts.stock. Each pick records its source chunks so an undo, or a
  // cancelled LP, returns the stock exactly where it came from.
  // A part can sit on several lines of one LP (one per packing list). lineIdx targets one line exactly;
  // otherwise a scan fills the first warehouse line of that part that is not yet full.
  const pickable=isWarehouseLine;
  async function pickLpItem(lpId, items, partId, qty=1, lineIdx=null){
    let idx=lineIdx!=null?lineIdx:items.findIndex(i=>i.partId===partId&&pickable(i)&&(i.picked||0)<i.qty);
    if(idx<0) idx=items.findIndex(i=>i.partId===partId&&pickable(i));
    if(idx<0) throw new Error("That part is not on this license plate.");
    const it=items[idx];
    const n=Math.min(Math.max(1,+qty||1), it.qty-(it.picked||0));
    if(n<=0) throw new Error("This line is already fully picked.");
    const {data:pr,error:pe}=await _sb.from("parts").select("stock,description").eq("id",partId).single();
    if(pe||!pr) throw new Error("Part not found.");
    const onHand=pr.stock||0;
    if(onHand<n) throw new Error(`Only ${onHand} of ${partId} in stock. Adjust the stock count, or leave the line short.`);
    const {data:rows}=await _sb.from("supplier_stock").select("supplier_id,qty").eq("part_id",partId);
    const pref=procurement.find(p=>p.part_id===partId)?.preferred_supplier_id;
    const src=(rows||[]).filter(r=>r.qty>0).sort((a,b)=>((b.supplier_id===pref)-(a.supplier_id===pref))||(b.qty-a.qty));
    let left=n; const taken=[];
    for(const r of src){
      if(left<=0) break;
      const t=Math.min(r.qty,left);
      await dbRun(_sb.from("supplier_stock").update({qty:r.qty-t,updated_at:new Date().toISOString()}).eq("part_id",partId).eq("supplier_id",r.supplier_id));
      taken.push({supplierId:r.supplier_id,qty:t}); left-=t;
    }
    if(left>0) taken.push({supplierId:null,qty:left});   // stock not attributed to a supplier
    await dbRun(_sb.from("parts").update({stock:onHand-n}).eq("id",partId));
    const next=items.map((x,i)=>i===idx?{...x,picked:(x.picked||0)+n,picks:[...(x.picks||[]),...taken]}:x);
    await dbRun(_sb.from("license_plates").update({items:next}).eq("id",lpId));
    await logAudit("stock_adjust","part",partId,{from:onHand,to:onHand-n,source:"lp_pick",license_plate:lpId,qty:n,taken});
    await fetchAll();
    return next;
  }
  // Put stock back where it came from. chunks = [{supplierId, qty}]
  async function restoreStock(partId, chunks, lpId, why){
    const total=chunks.reduce((s,c)=>s+c.qty,0);
    if(total<=0) return;
    const {data:pr}=await _sb.from("parts").select("stock").eq("id",partId).single();
    const onHand=pr?.stock||0;
    for(const c of chunks){
      if(!c.supplierId) continue;
      const {data:row}=await _sb.from("supplier_stock").select("qty").eq("part_id",partId).eq("supplier_id",c.supplierId).maybeSingle();
      await dbRun(_sb.from("supplier_stock").upsert({part_id:partId,supplier_id:c.supplierId,qty:(row?.qty||0)+c.qty,updated_at:new Date().toISOString()},{onConflict:"part_id,supplier_id"}));
    }
    await dbRun(_sb.from("parts").update({stock:onHand+total}).eq("id",partId));
    await logAudit("stock_adjust","part",partId,{from:onHand,to:onHand+total,source:why,license_plate:lpId,qty:total});
  }
  async function unpickLpItem(lpId, items, partId, qty=1, lineIdx=null){
    let idx=lineIdx!=null?lineIdx:-1;
    if(idx<0) for(let k=items.length-1;k>=0;k--) if(items[k].partId===partId&&pickable(items[k])&&(items[k].picked||0)>0){idx=k;break;}
    if(idx<0) idx=items.findIndex(i=>i.partId===partId&&pickable(i));
    if(idx<0) throw new Error("That part is not on this license plate.");
    const it=items[idx];
    const n=Math.min(Math.max(1,+qty||1), it.picked||0);
    if(n<=0) throw new Error("Nothing picked on this line to undo.");
    let left=n; const back=[]; const kept=[...(it.picks||[])];
    while(left>0&&kept.length){            // newest picks come back first
      const c=kept[kept.length-1]; const t=Math.min(c.qty,left);
      back.push({supplierId:c.supplierId,qty:t}); left-=t;
      if(t===c.qty) kept.pop(); else kept[kept.length-1]={...c,qty:c.qty-t};
    }
    await restoreStock(partId,back,lpId,"lp_unpick");
    const next=items.map((x,i)=>i===idx?{...x,picked:(x.picked||0)-n,picks:kept}:x);
    await dbRun(_sb.from("license_plates").update({items:next}).eq("id",lpId));
    await fetchAll();
    return next;
  }
  // Cancelled LP: every picked part goes back to stock. Returns the cleaned items.
  async function releasePicks(lpId, items){
    const out=[];
    for(const it of items||[]){
      if((it.picked||0)>0&&isWarehouseLine(it)) await restoreStock(it.partId,it.picks||[{supplierId:null,qty:it.picked}],lpId,"lp_cancel");
      out.push({...it,picked:0,picks:[]});
    }
    return out;
  }
  async function updateLPStatus(lpId,status,meta={}){
    const lp=lps.find(l=>l.id===lpId);
    const upd={status};
    if(status==="Cancelled"&&lp?.status!=="Cancelled") upd.items=await releasePicks(lpId,lp?.items);
    await dbRun(_sb.from("license_plates").update(upd).eq("id",lpId));
    await logAudit("lp_status","license_plate",lpId,{from:lp?.status,to:status,...meta});
    if(lp?.order_id) await syncOrderClosed(lp.order_id,lpId,status);
  }
  // An order closes on its own once every license plate on it has shipped (or is cancelled, with
  // at least one shipped). Moving a shipped LP back reopens an order that was closed this way.
  async function syncOrderClosed(orderId,lpId,newStatus){
    const order=orders.find(o=>o.id===orderId);
    if(!order) return;
    const out=s=>s==="Shipped"||s==="Delivered";
    const onOrder=lps.filter(l=>l.order_id===orderId).map(l=>l.id===lpId?{...l,status:newStatus}:l);
    const allOut=onOrder.length>0&&onOrder.every(l=>out(l.status)||l.status==="Cancelled")&&onOrder.some(l=>out(l.status));
    const cur=order.status||"Open";
    if(cur==="Open"&&allOut){
      await dbRun(_sb.from("orders").update({status:"Closed"}).eq("id",orderId));
      await logAudit("order_edit","order",orderId,{status:"Closed",auto:"all license plates shipped",license_plate:lpId});
    } else if(cur==="Closed"&&!allOut&&!out(newStatus)&&newStatus!=="Cancelled"){
      await dbRun(_sb.from("orders").update({status:"Open"}).eq("id",orderId));
      await logAudit("order_edit","order",orderId,{status:"Open",auto:"license plate moved back from shipped",license_plate:lpId});
    }
  }
  async function updateLP(lpId, changes, meta={}) {
    const lp=lps.find(l=>l.id===lpId);
    if(changes.status==="Cancelled"&&lp?.status!=="Cancelled") changes={...changes,items:await releasePicks(lpId,changes.items||lp?.items)};
    await dbRun(_sb.from("license_plates").update(changes).eq("id",lpId));
    await logAudit("lp_edit","license_plate",lpId,{before:{type:lp?.type,destination:lp?.destination,items:lp?.items},after:changes,...meta});
  }
  // ── Substitute one part for another (e.g. an obsolete part replaced by its successor) ──
  // With orderId: changes the order's packing-list lines and open part lines, then every license plate
  // on the order that is still Open/Picking. With only lpId: changes that one license plate.
  // Picked units of the old part go back to stock; the replacement can be picked straight away
  // (pickNow) for the same quantity. Shipped / at-fabricator LPs are never touched, only reported.
  async function substitutePart({orderId=null,lpId=null,fromPartId,toPartId,reason="",pickNow=false}){
    if(!fromPartId||!toPartId) throw new Error("Choose the part to replace and its replacement.");
    if(fromPartId===toPartId) throw new Error("The replacement is the same part.");
    const toPart=parts.find(p=>p.id===toPartId);
    if(!toPart) throw new Error(`Part ${toPartId} not found.`);
    const summary={from:fromPartId,to:toPartId,reason:reason||null,packing_lines:0,maint_lines:0,lps:[],skipped_lps:[],returned:0,picked:0,pick_errors:[]};
    if(orderId){
      // Packing-list lines (these drive the LP for imported sales orders). Merge into an existing
      // line of the replacement on the same list rather than making a duplicate.
      const {data:pl}=await _sb.from("order_packing_lines").select("*").eq("order_id",orderId);
      for(const l of (pl||[]).filter(x=>x.part_id===fromPartId)){
        const twin=(pl||[]).find(x=>x.part_id===toPartId&&x.list_type===l.list_type);
        if(twin){
          await dbRun(_sb.from("order_packing_lines").update({qty:(+twin.qty||0)+(+l.qty||0)}).eq("id",twin.id));
          await dbRun(_sb.from("order_packing_lines").delete().eq("id",l.id));
        } else await dbRun(_sb.from("order_packing_lines").update({part_id:toPartId}).eq("id",l.id));
        summary.packing_lines++;
      }
      const {data:ml}=await _sb.from("maintenance_order_lines").select("*").eq("order_id",orderId).eq("line_type","part").eq("part_id",fromPartId).neq("status","Cancelled");
      for(const l of ml||[]){
        await dbRun(_sb.from("maintenance_order_lines").update({part_id:toPartId,notes:[l.notes,`Replaces ${fromPartId}`].filter(Boolean).join(" · ")}).eq("id",l.id));
        summary.maint_lines++;
      }
    }
    const {data:plates}=orderId
      ? await _sb.from("license_plates").select("id,status,items").eq("order_id",orderId)
      : await _sb.from("license_plates").select("id,status,items").eq("id",lpId);
    for(const lp of plates||[]){
      const items=lp.items||[];
      if(!items.some(i=>i.partId===fromPartId)) continue;
      if(lp.status==="Cancelled") continue;
      if(!lpIsPrep(lp.status)){ summary.skipped_lps.push({id:lp.id,status:lp.status}); continue; }
      let next=[]; const toPick=[];
      for(const it of items){
        if(it.partId!==fromPartId){ next.push(it); continue; }
        const picked=+it.picked||0;
        if(picked>0&&isWarehouseLine(it)){
          await restoreStock(fromPartId,it.picks?.length?it.picks:[{supplierId:null,qty:picked}],lp.id,"lp_substitute");
          summary.returned+=picked;
        }
        const twinIdx=next.findIndex(x=>x.partId===toPartId&&(x.list||"")===(it.list||""));
        if(twinIdx>=0){ next[twinIdx]={...next[twinIdx],qty:(+next[twinIdx].qty||0)+(+it.qty||0)}; toPick.push({idx:twinIdx,qty:picked}); }
        else {
          const extra={list:it.list,box:it.box||"",substituted_from:fromPartId};
          next.push(newLpLine(toPart,toPartId,it.qty,extra,lp.fabricator_id));
          toPick.push({idx:next.length-1,qty:picked});
        }
      }
      await dbRun(_sb.from("license_plates").update({items:next}).eq("id",lp.id));
      await logAudit("lp_edit","license_plate",lp.id,{before:{items},after:{items:next},substitute:{from:fromPartId,to:toPartId,order_id:orderId,reason:reason||null}});
      summary.lps.push(lp.id);
      if(pickNow&&!toPart.directFrom&&!toPart.atFab) for(const t of toPick){
        if(!(t.qty>0)) continue;
        try{ next=await pickLpItem(lp.id,next,toPartId,t.qty,t.idx); summary.picked+=t.qty; }
        catch(e){ summary.pick_errors.push(`${lp.id}: ${e.message||e}`); }
      }
    }
    await logAudit("part_substitute",orderId?"order":"license_plate",orderId||lpId,summary);
    await fetchAll();
    return summary;
  }
  async function addMfgBarcode(partId,supplierId,barcode,description){
    await _sb.from("mfg_barcodes").insert({part_id:partId,supplier_id:supplierId||null,barcode:barcode.trim(),description:description||null});
    await logAudit("barcode_add","part",partId,{barcode,supplier_id:supplierId});
  }
  async function deleteMfgBarcode(id){
    const mb=mfgBarcodes.find(m=>m.id===id);
    await _sb.from("mfg_barcodes").delete().eq("id",id);
    await logAudit("barcode_remove","part",mb?.part_id||"unknown",{barcode:mb?.barcode});
  }

  // Adjust stock per supplier — updates supplier_stock rows then recalculates parts.stock total
  // Physical count: set on-hand to what was counted, with a reason. A shortfall comes off the
  // stock not tied to a supplier first, then the largest supplier rows; an overage stays unassigned.
  // Set a part's on-hand to a new total. A shortfall comes off the stock not tied to a
  // supplier first, then the largest supplier rows; an overage stays unassigned.
  async function setOnHand(partId, counted){
    const {data:pr,error}=await _sb.from("parts").select("stock").eq("id",partId).single();
    if(error) throw new Error(error.message);
    const before=pr?.stock||0; const delta=counted-before;
    if(delta<0){
      const {data:rows}=await _sb.from("supplier_stock").select("supplier_id,qty").eq("part_id",partId);
      const assigned=(rows||[]).reduce((s,r)=>s+(r.qty||0),0);
      let take=Math.max(0,-delta-Math.max(0,before-assigned));
      for(const r of (rows||[]).filter(r=>r.qty>0).sort((a,b)=>b.qty-a.qty)){
        if(take<=0) break;
        const t=Math.min(r.qty,take);
        await dbRun(_sb.from("supplier_stock").update({qty:r.qty-t,updated_at:new Date().toISOString()}).eq("part_id",partId).eq("supplier_id",r.supplier_id));
        take-=t;
      }
    }
    await dbRun(_sb.from("parts").update({stock:counted}).eq("id",partId));
    return {before,delta};
  }
  async function countStock(partId, counted, {reason="Cycle count", note=""}={}){
    counted=Math.max(0,Math.round(+counted));
    if(!Number.isFinite(counted)) throw new Error("Enter the counted quantity.");
    const {before,delta}=await setOnHand(partId,counted);
    await logAudit("stock_adjust","part",partId,{from:before,to:counted,variance:delta,source:"count",reason,note:note||null});
    await fetchAll();
    return {before,counted,delta};
  }

  // ─── Fabricator stock ─────────────────────────────────────────────────────
  // Parts kept and shipped by the vessel manufacturers, never on TGO racks. Each fabricator has
  // its own count; the database keeps parts.stock equal to the total, and takes a plate's lines
  // off the shipping fabricator's count when the plate is marked Shipped.
  async function setStockedAt(partId, where, {fabricatorId=null}={}){
    const part=parts.find(p=>p.id===partId); if(!part) throw new Error("Part not found.");
    if(where==="fabricator"){
      const carry=+part.stock||0;
      if(carry>0&&!fabricatorId) throw new Error("Choose which fabricator has the current stock.");
      await dbRun(_sb.from("parts").update({stocked_at:"fabricator",location:null,move_pending_at:null,move_from:null,move_pending_by:null}).eq("id",partId));
      if(fabricatorId) await dbRun(_sb.from("fabricator_stock").upsert({part_id:partId,fabricator_id:fabricatorId,qty:carry,updated_at:new Date().toISOString(),updated_by:getCurrentUser()?.email||null}));
      await logAudit("stocked_at","part",partId,{to:"fabricator",bin_was:part.location||null,stock:carry,fabricator:fabricatorId});
    } else {
      const total=(part.fabStock||[]).reduce((s,r)=>s+(+r.qty||0),0);
      await dbRun(_sb.from("parts").update({stocked_at:"warehouse",stock:0}).eq("id",partId));
      await dbRun(_sb.from("fabricator_stock").delete().eq("part_id",partId));
      await logAudit("stocked_at","part",partId,{to:"warehouse",fabricator_total_was:total,note:"Warehouse stock starts at 0; count it in."});
    }
    await fetchAll();
  }
  async function setFabStock(partId, fabricatorId, qty, {counted=true, note=""}={}){
    qty=Math.round(+qty); if(!Number.isFinite(qty)||qty<0) throw new Error("Enter a quantity of 0 or more.");
    const cur=parts.find(p=>p.id===partId)?.fabStock?.find(r=>r.fabricator_id===fabricatorId);
    const now=new Date().toISOString();
    await dbRun(_sb.from("fabricator_stock").upsert({part_id:partId,fabricator_id:fabricatorId,qty,updated_at:now,updated_by:getCurrentUser()?.email||null,...(counted?{counted_at:now}:{counted_at:cur?.counted_at||null})}));
    await logAudit("fab_stock_count","part",partId,{fabricator:fabricatorId,from:cur?.qty??0,to:qty,variance:qty-(cur?.qty??0),note:note||null});
    await fetchAll();
  }
  async function moveFabStock(partId, fromFab, toFab, qty, note=""){
    qty=Math.round(+qty);
    const part=parts.find(p=>p.id===partId);
    const from=part?.fabStock?.find(r=>r.fabricator_id===fromFab);
    if(!fromFab||!toFab||fromFab===toFab) throw new Error("Choose two different fabricators.");
    if(!(qty>0)) throw new Error("Enter how many moved.");
    if(qty>(from?.qty||0)) throw new Error(`${from?.name||fromFab} only has ${from?.qty||0}.`);
    const to=part?.fabStock?.find(r=>r.fabricator_id===toFab);
    const now=new Date().toISOString(), by=getCurrentUser()?.email||null;
    await dbRun(_sb.from("fabricator_stock").upsert([
      {part_id:partId,fabricator_id:fromFab,qty:from.qty-qty,counted_at:from.counted_at||null,updated_at:now,updated_by:by},
      {part_id:partId,fabricator_id:toFab,qty:(to?.qty||0)+qty,counted_at:to?.counted_at||null,updated_at:now,updated_by:by}]));
    await logAudit("fab_stock_move","part",partId,{from:fromFab,to:toFab,qty,note:note||null});
    await fetchAll();
  }

  // ─── Assemblies ───────────────────────────────────────────────────────────
  // An assembly is a normal part whose stock = complete built units. Its components are
  // normal parts with their own loose stock. Build takes components out of loose stock and
  // adds built units; break down puts the components back.
  async function saveAssemblyLine(l){
    if(l.assembly_part_id===l.component_part_id) throw new Error("An assembly can't contain itself.");
    const row={assembly_part_id:l.assembly_part_id,component_part_id:l.component_part_id,qty:+l.qty};
    if(!l.id){   // new line: next callout (position) number, kept stable for exploded-view drawings
      const {data:ex}=await _sb.from("assembly_components").select("component_part_id,callout_no").eq("assembly_part_id",l.assembly_part_id);
      if(!(ex||[]).some(r=>r.component_part_id===l.component_part_id)) row.callout_no=Math.max(0,...(ex||[]).map(r=>r.callout_no||0))+1;
    }
    await dbRun(_sb.from("assembly_components").upsert(row,{onConflict:"assembly_part_id,component_part_id"}));
    await logAudit("assembly_line_save","part",l.assembly_part_id,{component:l.component_part_id,qty:+l.qty}); await fetchAll();
  }
  async function deleteAssemblyLine(line){
    await dbRun(_sb.from("assembly_components").delete().eq("id",line.id));
    await logAudit("assembly_line_delete","part",line.assembly_part_id,{component:line.component_part_id}); await fetchAll();
  }
  async function buildAssembly(asmId, units, {note=""}={}){
    units=Math.round(+units);
    if(!(units>0)) throw new Error("Enter how many assemblies to build.");
    const {data:bom,error}=await _sb.from("assembly_components").select("component_part_id,qty").eq("assembly_part_id",asmId);
    if(error) throw new Error(error.message);
    if(!bom?.length) throw new Error("Add the assembly's components first.");
    const {data:rows}=await _sb.from("parts").select("id,stock").in("id",[asmId,...bom.map(b=>b.component_part_id)]);
    const stockOf=id=>(rows||[]).find(r=>r.id===id)?.stock||0;
    const short=bom.filter(b=>stockOf(b.component_part_id)<b.qty*units)
      .map(b=>`${b.component_part_id}: need ${b.qty*units}, have ${stockOf(b.component_part_id)}`);
    if(short.length) throw new Error("Not enough parts to build "+units+":\n"+short.join("\n"));
    const used=[];
    for(const b of bom){
      const from=stockOf(b.component_part_id), to=from-Math.ceil(b.qty*units);
      await setOnHand(b.component_part_id,to);
      await logAudit("stock_adjust","part",b.component_part_id,{from,to,variance:to-from,source:"assembly_build",reason:"Used in assembly",note:`${units} x ${asmId}`});
      used.push({part_id:b.component_part_id,qty:from-to});
    }
    const aFrom=stockOf(asmId);
    await dbRun(_sb.from("parts").update({stock:aFrom+units}).eq("id",asmId));
    await logAudit("assembly_build","part",asmId,{from:aFrom,to:aFrom+units,units,components:used,note:note||null});
    await fetchAll();
  }
  async function breakDownAssembly(asmId, units, {note=""}={}){
    units=Math.round(+units);
    if(!(units>0)) throw new Error("Enter how many assemblies to break down.");
    const {data:bom,error}=await _sb.from("assembly_components").select("component_part_id,qty").eq("assembly_part_id",asmId);
    if(error) throw new Error(error.message);
    if(!bom?.length) throw new Error("This assembly has no components listed.");
    const {data:rows}=await _sb.from("parts").select("id,stock").in("id",[asmId,...bom.map(b=>b.component_part_id)]);
    const stockOf=id=>(rows||[]).find(r=>r.id===id)?.stock||0;
    const aFrom=stockOf(asmId);
    if(aFrom<units) throw new Error(`Only ${aFrom} built ${asmId} on hand.`);
    await setOnHand(asmId,aFrom-units);
    const back=[];
    for(const b of bom){
      const from=stockOf(b.component_part_id), add=Math.floor(b.qty*units);
      await dbRun(_sb.from("parts").update({stock:from+add}).eq("id",b.component_part_id));
      await logAudit("stock_adjust","part",b.component_part_id,{from,to:from+add,variance:add,source:"assembly_breakdown",reason:"Returned from assembly",note:`${units} x ${asmId}`});
      back.push({part_id:b.component_part_id,qty:add});
    }
    await logAudit("assembly_breakdown","part",asmId,{from:aFrom,to:aFrom-units,units,components:back,note:note||null});
    await fetchAll();
  }
  async function adjustSupplierStock(partId, adjustments, {reason="Correction", note=""}={}) {
    const {data:pr}=await _sb.from("parts").select("stock").eq("id",partId).single();
    const {data:prev}=await _sb.from("supplier_stock").select("qty").eq("part_id",partId);
    const unassigned=Math.max(0,(pr?.stock||0)-(prev||[]).reduce((s,r)=>s+(r.qty||0),0));   // kept, not wiped
    for (const adj of adjustments) {
      await _sb.from("supplier_stock").upsert(
        {part_id:partId, supplier_id:adj.supplierId, qty:Math.max(0,adj.qty), updated_at:new Date().toISOString()},
        {onConflict:"part_id,supplier_id"}
      );
    }
    const {data:rows} = await _sb.from("supplier_stock").select("qty").eq("part_id",partId);
    const total = (rows||[]).reduce((sum,r)=>sum+(r.qty||0),0)+unassigned;
    await dbRun(_sb.from("parts").update({stock:total}).eq("id",partId));
    await logAudit("stock_adjust","part",partId,{from:pr?.stock,to:total,variance:total-(pr?.stock||0),adjustments,unassigned,source:"supplier_split",reason,note:note||null});
    await fetchAll();
  }

  async function addPackingSlipType(name){
    await _sb.from("packing_slip_types").insert({name,sort_order:packingSlipTypes.length+1});
    await logAudit("packing_slip_type_add","packing_slip_types",name,{name});
  }
  async function addCustomer(form){
    const dupe=findCustomerDupe(customers,form);
    if(dupe) throw new Error(`"${dupe.name}" (ZIP ${dupe.zip||"none"}) is already a customer. Use that record instead of adding a duplicate.`);
    const {data,error} = await _sb.from("customers").insert({
      name:form.name, contact:form.contact, phone:form.phone, email:form.email,
      address_line1:form.address_line1, address_line2:form.address_line2,
      city:form.city, state:form.state, zip:form.zip
    }).select().single();
    if(error) throw new Error(/customers_name_zip_uniq/.test(error.message)?"A customer with this name and ZIP already exists.":error.message);
    // customers isn't in the realtime publication, so update the list here
    setCustomers(prev=>[...prev.filter(c=>c.id!==data.id),data].sort((a,b)=>a.name.localeCompare(b.name)));
    await logAudit("customer_add","customer",data.id,{name:form.name});
    return data;
  }
  async function updateCustomer(id,form){
    const dupe=findCustomerDupe(customers,form,id);
    if(dupe) throw new Error(`"${dupe.name}" (ZIP ${dupe.zip||"none"}) is already a customer. Those would be duplicates.`);
    const {data,error} = await _sb.from("customers").update({
      name:form.name, contact:form.contact, phone:form.phone, email:form.email,
      address_line1:form.address_line1, address_line2:form.address_line2,
      city:form.city, state:form.state, zip:form.zip
    }).eq("id",id).select().single();
    if(error) throw new Error(error.message);
    setCustomers(prev=>prev.map(c=>c.id===id?data:c).sort((a,b)=>a.name.localeCompare(b.name)));
    await logAudit("customer_edit","customer",id,{name:form.name});
  }
  async function deleteCustomer(id){
    const {error} = await _sb.from("customers").delete().eq("id",id);
    if(error) throw new Error(error.message);
    setCustomers(prev=>prev.filter(c=>c.id!==id));
    await logAudit("customer_delete","customer",id,{});
  }

  // ── Replenishment / orders / purchase orders ────────────────────────────────
  // Every action writes, logs to the audit trail, then refreshes so the UI updates
  // immediately (these tables may not be in the realtime publication).
  const dbRun = async (q) => { const {error} = await q; if(error) throw new Error(error.message); };
  const newId = (prefix) => `${prefix}-${new Date().toISOString().slice(0,10).replace(/-/g,"")}-${Math.random().toString(36).slice(2,6).toUpperCase()}`;
  const slugId = (prefix,name) => `${prefix}-${name.trim().toUpperCase().replace(/[^A-Z0-9]+/g,"-").replace(/^-|-$/g,"")}`;
  const numOrNull = (v) => (v===""||v===null||v===undefined||isNaN(+v)) ? null : +v;

  async function saveVesselModel(form){
    const id = form.id || slugId("VM",form.name);
    await dbRun(_sb.from("vessel_models").upsert({id,name:form.name.trim(),description:form.description||null}));
    await logAudit(form.id?"vessel_model_edit":"vessel_model_add","vessel_model",id,{name:form.name});
    await fetchAll(); return id;
  }
  async function deleteVesselModel(id){
    await dbRun(_sb.from("vessel_models").delete().eq("id",id));
    await logAudit("vessel_model_delete","vessel_model",id,{}); await fetchAll();
  }
  async function saveControlLine(l){
    const same=controlLines.filter(c=>c.vessel_model_id===l.vessel_model_id&&c.list_type===l.list_type);
    const lineNo=l.line_no??same.find(c=>c.part_id===l.part_id)?.line_no??(Math.max(0,...same.map(c=>+c.line_no||0))+1);
    await dbRun(_sb.from("control_list_lines").upsert({vessel_model_id:l.vessel_model_id,list_type:l.list_type,part_id:l.part_id,qty_per_unit:+l.qty_per_unit,line_no:lineNo},{onConflict:"vessel_model_id,list_type,part_id"}));
    await logAudit("control_line_save","vessel_model",l.vessel_model_id,{list_type:l.list_type,part_id:l.part_id,qty_per_unit:+l.qty_per_unit}); await fetchAll();
  }
  // Import control lists. groups: [{mName, lName, modelId|null, lines:[{partId, qty, notes}]}], in file order.
  async function importControlLists(groups,{mode="replace",newTypes=[]}={}){
    let models=0, lines=0, removed=0;
    for(const name of newTypes){ if(!packingSlipTypes.some(t=>t.name.toLowerCase()===name.toLowerCase())) await addPackingSlipType(name); }
    const made=new Map();
    for(const g of groups){
      let modelId=g.modelId||made.get(g.mName.toLowerCase());
      if(!modelId){
        modelId=slugId("VM",g.mName);
        await dbRun(_sb.from("vessel_models").upsert({id:modelId,name:g.mName.trim()}));
        made.set(g.mName.toLowerCase(),modelId); models++;
      }
      if(mode==="replace"){
        const keep=g.lines.map(l=>l.partId);
        const {data:gone}=await _sb.from("control_list_lines").select("id,part_id").eq("vessel_model_id",modelId).eq("list_type",g.lName);
        const del=(gone||[]).filter(r=>!keep.includes(r.part_id));
        if(del.length){ await dbRun(_sb.from("control_list_lines").delete().in("id",del.map(r=>r.id))); removed+=del.length; }
      }
      const base=mode==="merge"?Math.max(0,...controlLines.filter(c=>c.vessel_model_id===modelId&&c.list_type===g.lName&&!g.lines.some(l=>l.partId===c.part_id)).map(c=>+c.line_no||0)):0;
      const rows=g.lines.map((l,i)=>({vessel_model_id:modelId,list_type:g.lName,part_id:l.partId,qty_per_unit:+l.qty,notes:l.notes||null,line_no:base+i+1}));
      await dbRun(_sb.from("control_list_lines").upsert(rows,{onConflict:"vessel_model_id,list_type,part_id"}));
      lines+=rows.length;
      await logAudit("control_list_import","vessel_model",modelId,{list_type:g.lName,mode,lines:rows.length});
    }
    await fetchAll();
    return {groups:groups.length,lines,models,removed};
  }
  async function deleteControlLine(line){
    await dbRun(_sb.from("control_list_lines").delete().eq("id",line.id));
    await logAudit("control_line_delete","vessel_model",line.vessel_model_id,{list_type:line.list_type,part_id:line.part_id}); await fetchAll();
  }
  async function saveKit(form){
    const id = form.id || slugId("KIT",form.name);
    await dbRun(_sb.from("maintenance_kits").upsert({id,name:form.name.trim(),description:form.description||null}));
    await logAudit(form.id?"kit_edit":"kit_add","kit",id,{name:form.name}); await fetchAll(); return id;
  }
  async function deleteKit(id){
    await dbRun(_sb.from("maintenance_kits").delete().eq("id",id));
    await logAudit("kit_delete","kit",id,{}); await fetchAll();
  }
  async function saveKitLine(l){
    await dbRun(_sb.from("maintenance_kit_lines").upsert({kit_id:l.kit_id,part_id:l.part_id,qty:+l.qty},{onConflict:"kit_id,part_id"}));
    await logAudit("kit_line_save","kit",l.kit_id,{part_id:l.part_id,qty:+l.qty}); await fetchAll();
  }
  async function deleteKitLine(line){
    await dbRun(_sb.from("maintenance_kit_lines").delete().eq("id",line.id));
    await logAudit("kit_line_delete","kit",line.kit_id,{part_id:line.part_id}); await fetchAll();
  }
  async function updateListType(id,changes){
    await dbRun(_sb.from("packing_slip_types").update(changes).eq("id",id));
    await logAudit("list_type_edit","packing_slip_types",id,changes); await fetchAll();
  }

  async function createOrder(form){
    const id = newId("ORD");
    await dbRun(_sb.from("orders").insert({id,order_type:form.order_type,customer_id:form.customer_id||null,quote_number:form.quote_number||null,po_number:form.po_number||null,project_name:form.project_name||null,notes:form.notes||null,status:"Open",created_by:getCurrentUser()?.id||null}));
    await logAudit("order_create","order",id,{order_type:form.order_type,quote_number:form.quote_number,po_number:form.po_number,project_name:form.project_name});
    await fetchAll(); return id;
  }
  // The ship date lives on the order, so every packing list and license plate on the order shares it.
  // Part lines that were due on the old ship date (sales order import sets them that way) move with it.
  // While a license plate is at TGO it follows its order: buyer, Ship To, and quote / P.O. numbers it still shares.
  async function syncLpsFromOrder(before,after){
    const keys=["customer_id","project_name","quote_number","po_number","ship_to_customer_id",...SHIP_TO_KEYS];
    if(!before||!keys.some(k=>(before[k]||"")!==(after[k]||""))) return;
    const {data,error}=await _sb.from("license_plates").select("id,status,customer_id,destination,quote_number,po_number").eq("order_id",after.id);
    if(error) throw new Error(error.message);
    for(const lp of (data||[]).filter(l=>lpIsPrep(l.status))){
      const ch={};
      if((lp.customer_id||null)!==(after.customer_id||null)) ch.customer_id=after.customer_id||null;
      const dest=lpDestination(after,customers); if(dest!==lp.destination) ch.destination=dest;
      ["quote_number","po_number"].forEach(k=>{ if((before[k]||"")!==(after[k]||"")&&(lp[k]||"")===(before[k]||"")) ch[k]=after[k]||null; });
      if(!Object.keys(ch).length) continue;
      await dbRun(_sb.from("license_plates").update(ch).eq("id",lp.id));
      await logAudit("lp_edit","license_plate",lp.id,{after:ch,sync_from_order:after.id});
    }
  }
  async function updateFabricator(id,changes){
    await dbRun(_sb.from("fabricators").update(changes).eq("id",id));
    await logAudit("fabricator_edit","fabricator",id,changes); await fetchAll();
  }
  async function updateOrder(id,changes){
    const cur=orders.find(o=>o.id===id);
    const oldShip=orders.find(o=>o.id===id)?.ship_date||null;
    await dbRun(_sb.from("orders").update(changes).eq("id",id));
    if(oldShip&&changes.ship_date&&changes.ship_date!==oldShip)
      await dbRun(_sb.from("maintenance_order_lines").update({needed_by:changes.ship_date}).eq("order_id",id).eq("status","Open").eq("needed_by",oldShip));
    await logAudit("order_edit","order",id,changes);
    try{ await syncLpsFromOrder(cur,{...cur,...changes}); } finally { await fetchAll(); }
  }
  // Reissued slips can carry a new quote or P.O. number. Updates the order and its license plates still at TGO;
  // plates that have left keep the number they shipped under. source = the slips the numbers were read from.
  async function applySlipNumbers(orderId,changes,source){
    const o=orders.find(x=>x.id===orderId);
    const before=Object.fromEntries(Object.keys(changes).map(k=>[k,o?.[k]||null]));
    await dbRun(_sb.from("orders").update(changes).eq("id",orderId));
    await logAudit("order_edit","order",orderId,{...changes,before,source});
    const {data,error}=await _sb.from("license_plates").select("id,status").eq("order_id",orderId);
    if(error) throw new Error(error.message);
    const done=[];
    for(const lp of (data||[]).filter(l=>lpIsPrep(l.status))){
      await dbRun(_sb.from("license_plates").update(changes).eq("id",lp.id));
      await logAudit("lp_edit","license_plate",lp.id,{after:changes,before,source}); done.push(lp.id);
    }
    await fetchAll(); return done;
  }
  // Deletes an order together with its license plates. Picked parts go back to stock first. A license
  // plate that has left TGO is a shipping record, so an order that has one can't be deleted.
  async function deleteOrder(id){
    try{
      const {data:onOrder,error}=await _sb.from("license_plates").select("*").eq("order_id",id);
      if(error) throw new Error(error.message);
      const sent=(onOrder||[]).filter(lpBlocksOrderDelete);
      if(sent.length) throw new Error(orderDeleteBlockedMsg(id,sent));
      for(const lp of onOrder||[]){
        // Save the returned picks before deleting, so a retry after an error can't return them twice.
        if((lp.items||[]).some(it=>(it.picked||0)>0)){
          const items=await releasePicks(lp.id,lp.items);
          await dbRun(_sb.from("license_plates").update({status:"Cancelled",items}).eq("id",lp.id));
        }
        await dbRun(_sb.from("license_plates").delete().eq("id",lp.id));
        await logAudit("lp_delete","license_plate",lp.id,{order_id:id,why:"order deleted",before:lp});
      }
      const pdfs=await listSalesOrderPdfs(id).catch(()=>[]);
      await dbRun(_sb.from("orders").delete().eq("id",id));
      if(pdfs.length) await _sb.storage.from("sales-orders").remove(pdfs.map(d=>d.path));   // a leftover file never blocks the delete
      await logAudit("order_delete","order",id,{before:orders.find(o=>o.id===id)||null,license_plates:(onOrder||[]).map(l=>l.id)});
    } finally { await fetchAll(); }
  }
  // Vessels are one line each, so every vessel can carry its own hand, serial number and dates.
  async function addVessels(orderId,n,f){
    const {data:have,error}=await _sb.from("order_lines").select("vessel_no").eq("order_id",orderId);
    if(error) throw new Error(error.message);
    const base=Math.max(0,(have||[]).length,...(have||[]).map(l=>+l.vessel_no||0));
    await dbRun(_sb.from("order_lines").insert(Array.from({length:n},(_,i)=>({order_id:orderId,units:1,vessel_no:base+i+1,vessel_type:f.vessel_type,paint_start_date:f.paint_start_date||null,status:"Lists Final"}))));
    await logAudit("order_line_add","order",orderId,{vessels:n,vessel_type:f.vessel_type,paint_start_date:f.paint_start_date||null}); await fetchAll();
  }
  // Saves a confirmed Job Control List: updates or adds the vessel lines, and keeps the list's parts for comparing.
  // It never changes packing lines, license plates or stock.
  async function saveJobControl(orderId,jcl,rows,removeIds=[]){
    try{
      for(const {id,vessel} of rows.filter(x=>x.id)){ await dbRun(_sb.from("order_lines").update(vessel).eq("id",id)); }
      const add=rows.filter(x=>!x.id).map(x=>({order_id:orderId,units:1,status:"Lists Final",...x.vessel}));
      if(add.length) await dbRun(_sb.from("order_lines").insert(add));
      if(removeIds.length) await dbRun(_sb.from("order_lines").delete().in("id",removeIds));
      await dbRun(_sb.from("orders").update({job_control:jcl}).eq("id",orderId));
      await logAudit("job_control_load","order",orderId,{file:jcl.file,vessels:rows.map(x=>x.vessel),added:add.length,updated:rows.length-add.length,removed:removeIds.length,previous_file:orders.find(o=>o.id===orderId)?.job_control?.file||null});
    } finally { await fetchAll(); }
  }
  async function updateOrderLine(line,changes){
    await dbRun(_sb.from("order_lines").update(changes).eq("id",line.id));
    await logAudit("order_line_edit","order",line.order_id,{line_id:line.id,vessel_model_id:line.vessel_model_id,before:Object.fromEntries(Object.keys(changes).map(k=>[k,line[k]])),after:changes}); await fetchAll();
  }
  async function deleteOrderLine(line){
    await dbRun(_sb.from("order_lines").delete().eq("id",line.id));
    await logAudit("order_line_delete","order",line.order_id,{line_id:line.id,vessel_model_id:line.vessel_model_id}); await fetchAll();
  }
  async function addMaintLine(f){
    await dbRun(_sb.from("maintenance_order_lines").insert({order_id:f.order_id,line_type:f.line_type,part_id:f.line_type==="part"?f.part_id:null,kit_id:f.line_type==="kit"?f.kit_id:null,qty:+f.qty,needed_by:f.needed_by||null,notes:f.notes||null}));
    await logAudit("maint_line_add","order",f.order_id,{line_type:f.line_type,part_id:f.part_id,kit_id:f.kit_id,qty:+f.qty,needed_by:f.needed_by}); await fetchAll();
  }
  async function updateMaintLine(line,changes){
    await dbRun(_sb.from("maintenance_order_lines").update(changes).eq("id",line.id));
    await logAudit("maint_line_edit","order",line.order_id,{line_id:line.id,before:Object.fromEntries(Object.keys(changes).map(k=>[k,line[k]])),after:changes}); await fetchAll();
  }
  // Used when an order becomes Manufacturing: its packing lists carry the demand, so these would count twice.
  async function removeOpenMaintLines(orderId,lines){
    if(!lines.length) return;
    await dbRun(_sb.from("maintenance_order_lines").delete().eq("order_id",orderId).eq("status","Open").in("id",lines.map(l=>l.id)));
    await logAudit("maint_line_delete","order",orderId,{why:"order changed to Manufacturing",count:lines.length,before:lines}); await fetchAll();
  }
  async function deleteMaintLine(line){
    await dbRun(_sb.from("maintenance_order_lines").delete().eq("id",line.id));
    await logAudit("maint_line_delete","order",line.order_id,{line_id:line.id}); await fetchAll();
  }

  async function saveProcurement(partId,f){
    const row = {
      part_id:partId, policy:f.policy||"order_driven",
      preferred_supplier_id:f.preferred_supplier_id||null, backup_supplier_id:f.backup_supplier_id||null,
      lead_time_days:numOrNull(f.lead_time_days), lead_buffer_days:numOrNull(f.lead_buffer_days)??0,
      service_level:numOrNull(f.service_level)??0.95, moq:numOrNull(f.moq)??1, order_multiple:numOrNull(f.order_multiple)??1,
      manual_monthly_usage:numOrNull(f.manual_monthly_usage)??0, min_qty:numOrNull(f.min_qty), max_qty:numOrNull(f.max_qty),
      review_interval_days:numOrNull(f.review_interval_days), notes:f.notes||null, updated_at:new Date().toISOString(),
    };
    await dbRun(_sb.from("part_procurement").upsert(row));
    await logAudit("procurement_save","part",partId,{policy:row.policy,preferred_supplier_id:row.preferred_supplier_id,moq:row.moq,order_multiple:row.order_multiple,service_level:row.service_level});
    await fetchAll();
  }

  async function createPurchaseOrder({supplier_id,notes,lines}){
    const id = newId("REQ");
    await dbRun(_sb.from("purchase_orders").insert({id,supplier_id,status:"Draft",notes:notes||null,created_by:getCurrentUser()?.id||null}));
    await dbRun(_sb.from("purchase_order_lines").insert(lines.map(l=>({po_id:id,part_id:l.part_id,qty:+l.qty,unit_cost:l.unit_cost??null,mfg_part_no:l.mfg_part_no||null,needed_by:l.needed_by||null,source_orders:l.source_orders||[]}))));
    await logAudit("po_create","purchase_order",id,{supplier_id,lines:lines.map(l=>({part_id:l.part_id,qty:l.qty}))});
    await fetchAll(); return id;
  }
  async function updatePurchaseOrder(id,changes){
    const po = purchaseOrders.find(p=>p.id===id);
    await dbRun(_sb.from("purchase_orders").update(changes).eq("id",id));
    await logAudit(changes.status&&changes.status!==po?.status?"po_status":"po_edit","purchase_order",id,{before:Object.fromEntries(Object.keys(changes).map(k=>[k,po?.[k]])),after:changes}); await fetchAll();
  }
  async function deletePurchaseOrder(id){
    await dbRun(_sb.from("purchase_orders").delete().eq("id",id));
    await logAudit("po_delete","purchase_order",id,{}); await fetchAll();
  }
  // Receive stock with no PO (found stock, returns, deliveries not entered as a PO).
  async function receiveWithoutPo(partId,qty,{supplierId=null,upc=null}={}){
    qty=+qty;
    if(!(qty>0)) throw new Error("Enter a quantity greater than zero.");
    const {data:p,error}=await _sb.from("parts").select("stock").eq("id",partId).single();
    if(error) throw new Error(error.message);
    const before=p?.stock||0;
    await dbRun(_sb.from("parts").update({stock:before+qty}).eq("id",partId));
    if(supplierId){
      const {data:row}=await _sb.from("supplier_stock").select("qty").eq("part_id",partId).eq("supplier_id",supplierId).maybeSingle();
      await dbRun(_sb.from("supplier_stock").upsert({part_id:partId,supplier_id:supplierId,qty:(row?.qty||0)+qty,updated_at:new Date().toISOString()},{onConflict:"part_id,supplier_id"}));
    }
    const sup=suppliers.find(s=>s.id===supplierId);
    await logAudit("stock_adjust","part",partId,{from:before,to:before+qty,source:"receive_no_po",qty_received:qty,supplier_id:supplierId,supplier_name:sup?.name||null,upc});
    await fetchAll();
  }
  // Receive qty against a PO line: bumps parts.stock and the supplier's own stock row, then rolls up PO status.
  async function receivePoLine(po,line,qty){
    qty = +qty;
    if(!(qty>0)) throw new Error("Enter a quantity greater than zero.");
    await dbRun(_sb.from("purchase_order_lines").update({qty_received:(+line.qty_received||0)+qty}).eq("id",line.id));
    const {data:p} = await _sb.from("parts").select("stock").eq("id",line.part_id).single();
    const before = p?.stock||0;
    await dbRun(_sb.from("parts").update({stock:before+qty}).eq("id",line.part_id));
    if(po.supplier_id){
      const {data:row} = await _sb.from("supplier_stock").select("qty").eq("part_id",line.part_id).eq("supplier_id",po.supplier_id).maybeSingle();
      await dbRun(_sb.from("supplier_stock").upsert({part_id:line.part_id,supplier_id:po.supplier_id,qty:(row?.qty||0)+qty,updated_at:new Date().toISOString()},{onConflict:"part_id,supplier_id"}));
    }
    const {data:all} = await _sb.from("purchase_order_lines").select("qty,qty_received").eq("po_id",po.id);
    const done = (all||[]).every(l=>(+l.qty_received||0)>=+l.qty);
    const any = (all||[]).some(l=>(+l.qty_received||0)>0);
    const status = done ? "Received" : any ? "Partially Received" : po.status;
    if(status!==po.status) await dbRun(_sb.from("purchase_orders").update({status}).eq("id",po.id));
    await logAudit("stock_adjust","part",line.part_id,{from:before,to:before+qty,source:"po_receive",po_id:po.id,qty_received:qty,supplier_id:po.supplier_id});
    await fetchAll();
  }

  // ── Item label print queue: received stock waits here until its labels are printed ──
  // Bin labels sent to the printer: recorded for every device (Staging "new bin labels", Bin Labels tab).
  async function recordBinLabelPrint(ids){
    const list=[...new Set(ids||[])]; if(!list.length) return;
    const at=new Date().toISOString();
    setLabelPrintedAt(m=>{ const n={...m}; list.forEach(id=>{ n[id]=at; }); return n; });
    await logAudit("bin_labels_printed","labels",list.length===1?list[0]:`${list.length} parts`,{parts:list});
  }
  async function reloadLabelQueue(){ const {data}=await _sb.from("label_queue").select("*").order("created_at"); setLabelQueue(data||[]); }
  async function queueItemLabels(partId,qty,source="manual",ref=null){
    qty=Math.round(+qty);
    if(!(qty>0)) return;
    await dbRun(_sb.from("label_queue").insert({part_id:partId,qty,source,ref,created_by:getCurrentUser()?.email||null}));
    await reloadLabelQueue();
  }
  async function updateLabelQueue(id,qty){
    qty=Math.round(+qty);
    if(qty>0) await dbRun(_sb.from("label_queue").update({qty}).eq("id",id));
    else await dbRun(_sb.from("label_queue").delete().eq("id",id));
    await reloadLabelQueue();
  }
  async function removeLabelQueue(ids){
    if(!ids?.length) return;
    await dbRun(_sb.from("label_queue").delete().in("id",ids));
    await reloadLabelQueue();
  }

  return {fabricators,parts,suppliers,lps,labelQueue,labelPrintedAt,mfgBarcodes,supplierStock,packingSlipTypes,customers,
    vesselModels,controlLines,orders,orderLines,packingLines,maintKits,kitLines,asmLines,maintLines,procurement,purchaseOrders,poLines,
    loading,error,actions:{savePackingList,deletePackingList,addPart,updateStock,adjustSupplierStock,countStock,setShipsDirect,setStockedAt,setFabStock,moveFabStock,allFabricators:fabricators,movePart,movePartsBulk,recordBinLabelPrint,addSupplier,updateSupplier,deleteSupplier,linkSupplier,unlinkSupplier,createLP,createLpFromOrder,updateLPStatus,updateLP,pickLpItem,unpickLpItem,addMfgBarcode,deleteMfgBarcode,uploadPartImage,removePartImage,setPartActive,updatePartDescription,addPackingSlipType,addCustomer,updateCustomer,deleteCustomer,
      saveVesselModel,deleteVesselModel,saveControlLine,deleteControlLine,importControlLists,saveKit,deleteKit,saveKitLine,deleteKitLine,saveAssemblyLine,deleteAssemblyLine,buildAssembly,breakDownAssembly,assemblyLinesFor:(id)=>asmLines.filter(l=>l.assembly_part_id===id),updateListType,
      createOrder,updateOrder,updateFabricator,applySlipNumbers,deleteOrder,importSalesOrder,getSalesOrderPdfUrl,listSalesOrderPdfs,uploadOrderPdf,deleteOrderPdfs,removeOpenMaintLines,getAppSetting,setAppSetting,addVessels,saveJobControl,updateOrderLine,deleteOrderLine,addMaintLine,updateMaintLine,deleteMaintLine,
      saveProcurement,createPurchaseOrder,updatePurchaseOrder,deletePurchaseOrder,receivePoLine,receiveWithoutPo,lpOrderDiff,substitutePart,queueItemLabels,updateLabelQueue,removeLabelQueue}};
}

// ─── Camera Scanner ───────────────────────────────────────────────────────────
// ─── Barcode decoder (shared by every camera view) ───────────────────────────
// Returns async (canvas) => string|null. Built once per page load.
const NATIVE_FORMATS=["code_128","code_39","ean_13","ean_8","qr_code","upc_a","upc_e","itf","codabar"];
let _decoderPromise=null;
function getBarcodeDecoder(){
  if(_decoderPromise) return _decoderPromise;
  _decoderPromise=(async()=>{
    if("BarcodeDetector" in window){
      try{
        const supported=await window.BarcodeDetector.getSupportedFormats?.()||NATIVE_FORMATS;
        const formats=NATIVE_FORMATS.filter(f=>supported.includes(f));
        if(formats.includes("code_128")){
          const bd=new window.BarcodeDetector({formats});
          return async(canvas)=>{ const rs=await bd.detect(canvas); return rs.length?rs[0].rawValue.trim():null; };
        }
      }catch(_){}
    }
    try{
      const Z=await import("@zxing/library");
      const hints=new Map();
      hints.set(Z.DecodeHintType.POSSIBLE_FORMATS,[Z.BarcodeFormat.CODE_128,Z.BarcodeFormat.CODE_39,Z.BarcodeFormat.EAN_13,Z.BarcodeFormat.EAN_8,
        Z.BarcodeFormat.UPC_A,Z.BarcodeFormat.UPC_E,Z.BarcodeFormat.ITF,Z.BarcodeFormat.CODABAR,Z.BarcodeFormat.QR_CODE]);
      hints.set(Z.DecodeHintType.TRY_HARDER,true);
      const reader=new Z.MultiFormatReader(); reader.setHints(hints);
      return async(canvas)=>{
        try{
          const bmp=new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)));
          return reader.decodeWithState(bmp).getText().trim();
        }catch(_){ return null; }        // NotFoundException = nothing in this frame
        finally{ reader.reset(); }
      };
    }catch(_){ return null; }
  })();
  return _decoderPromise;
}

function CameraScanner({ onScan, onClose, hint="" }) {
  const videoRef  = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const loopRef   = useRef(null);
  const lastRef   = useRef("");
  const missRef   = useRef(0);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;          // the decode loop always calls the latest handler
  const [status,   setStatus]   = useState("starting");
  const [errMsg,   setErrMsg]   = useState("");
  const [lastScan, setLastScan] = useState("");

  useEffect(()=>{
    let cancelled = false;

    async function start(){
      // 1. Get camera stream
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video:{ facingMode:{ ideal:"environment" } }, audio:false
        });
      } catch(e){
        if(!cancelled){
          setStatus("error");
          setErrMsg(e.name==="NotAllowedError"
            ? (/iPhone|iPad|iPod/.test(navigator.userAgent)
                ? "Camera blocked. Tap aA in the address bar → Website Settings → Camera → Allow, then reload."
                : "Camera blocked. Tap the lock icon in the address bar → Permissions → Camera → Allow, then reload.")
            : "Camera error: "+e.message);
        }
        return;
      }
      if(cancelled){ stream.getTracks().forEach(t=>t.stop()); return; }
      streamRef.current = stream;

      // 2. Show video
      const video = videoRef.current;
      if(!video) return;
      video.srcObject = stream;
      await new Promise(res=>{ video.onloadedmetadata=()=>video.play().then(res).catch(res); });
      if(cancelled) return;
      setStatus("scanning");

      // 3. Settle
      await new Promise(res=>setTimeout(res,600));
      if(cancelled) return;

      const canvas = canvasRef.current;
      const ctx = canvas.getContext("2d",{willReadFrequently:true});

      // 4. Decoder — native BarcodeDetector where it exists (Android Chrome),
      //    otherwise ZXing (iPhone/iPad Safari, Firefox, desktop Safari).
      const decoder = await getBarcodeDecoder();
      if(cancelled) return;
      if(!decoder){ setStatus("error"); setErrMsg("This browser cannot read barcodes. Type the code in the box below."); return; }

      async function decode(){
        if(cancelled) return;
        try {
          // Draw frame (scaled so ZXing stays fast on phones)
          let ok = false;
          const vw=video.videoWidth||1280, vh=video.videoHeight||720;
          const scale=Math.min(1, 1280/Math.max(vw,vh));
          canvas.width=Math.round(vw*scale); canvas.height=Math.round(vh*scale);
          try { ctx.drawImage(video,0,0,canvas.width,canvas.height); ok=true; } catch(_){}

          if(ok){
            let decoded = null;
            try { decoded = await decoder(canvas); } catch(_){}

            // Same code won't fire twice while it stays in view. Once it has been
            // out of view ~1.5 s it can be scanned again (e.g. picking qty 2 one at a time).
            if(!decoded){ missRef.current++; if(missRef.current>=6) lastRef.current=""; }
            else missRef.current=0;
            if(decoded && decoded!==lastRef.current){
              lastRef.current = decoded;
              setLastScan(decoded);
              if(navigator.vibrate) navigator.vibrate(80);
              onScanRef.current(decoded);
            }
          }
        } catch(_){}
        if(!cancelled) loopRef.current = setTimeout(decode,250);
      }

      decode();
    }

    start();
    return ()=>{
      cancelled=true;
      clearTimeout(loopRef.current);
      streamRef.current?.getTracks().forEach(t=>t.stop());
    };
  },[]);


  return (
    <div style={{display:"flex",flexDirection:"column",gap:10}}>
      <canvas ref={canvasRef} style={{display:"none"}}/>
      <div style={{position:"relative",background:"#000",borderRadius:10,overflow:"hidden",aspectRatio:"4/3"}}>
        <video ref={videoRef} playsInline muted autoPlay style={{width:"100%",height:"100%",objectFit:"cover",display:"block"}}/>
        {status==="scanning"&&<>
          {[{t:16,l:16,bt:"top",bl:"left"},{t:16,r:16,bt:"top",bl:"right"},{b:16,l:16,bt:"bottom",bl:"left"},{b:16,r:16,bt:"bottom",bl:"right"}].map((pos,i)=>(
            <div key={i} style={{position:"absolute",...pos,width:28,height:28,
              borderTop:pos.bt==="top"?`3px solid ${C.amber}`:"none",
              borderBottom:pos.bt==="bottom"?`3px solid ${C.amber}`:"none",
              borderLeft:pos.bl==="left"?`3px solid ${C.amber}`:"none",
              borderRight:pos.bl==="right"?`3px solid ${C.amber}`:"none"}}/>
          ))}
          <div style={{position:"absolute",left:28,right:28,height:2,background:C.amber,opacity:.9,animation:"scanline 2s ease-in-out infinite"}}/>
          <style>{`@keyframes scanline{0%,100%{top:20%}50%{top:80%}}`}</style>
          <div style={{position:"absolute",top:8,left:0,right:0,textAlign:"center"}}>
            <span style={{background:"rgba(28,43,58,.75)",color:C.amber,fontSize:11,fontWeight:700,padding:"3px 12px",borderRadius:10}}>SCANNING</span>
          </div>
        </>}
        {status==="starting"&&<div style={{position:"absolute",inset:0,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:12,background:"rgba(0,0,0,.65)"}}>
          <div style={{width:36,height:36,border:`3px solid ${C.amber}`,borderTopColor:"transparent",borderRadius:"50%",animation:"spin 1s linear infinite"}}/>
          <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
          <span style={{color:"#fff",fontSize:13}}>Starting camera…</span>
        </div>}
        {status==="error"&&<div style={{position:"absolute",inset:0,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:10,padding:20,background:"rgba(0,0,0,.85)"}}>
          <span style={{fontSize:32}}>📵</span>
          <span style={{color:"#fff",fontSize:12,textAlign:"center",lineHeight:1.5}}>{errMsg}</span>
        </div>}
        {lastScan&&<div style={{position:"absolute",bottom:0,left:0,right:0,background:"rgba(28,43,58,.9)",padding:"10px 14px",display:"flex",alignItems:"center",gap:8}}>
          <span style={{fontSize:18}}>✅</span>
          <span style={{color:"#fff",fontFamily:"monospace",fontSize:13,fontWeight:700}}>{lastScan}</span>
        </div>}
      </div>
      {hint&&<div style={{background:C.amberLight,border:`1px solid ${C.amberBdr}`,borderRadius:6,padding:"10px 14px",fontSize:12,color:C.warnText,display:"flex",gap:8,alignItems:"center"}}><span>💡</span><span>{hint}</span></div>}
      <Btn variant="outline" onClick={onClose} style={{justifyContent:"center"}}>Close Camera</Btn>
    </div>
  );
}

// ─── Part numbers ─────────────────────────────────────────────────────────────
// Primary id = "CT-" + new part number (e.g. CT-5100). The old number is kept as legacy_part_no.
// Parts still waiting for a new number keep CT-<old number> and show a Pending flag (old CT-BC-#### labels still scan).
const PART_PREFIX = "CT-";
// A bin label QR holds a link to the part (…/#part=CT-5109); scanning it in the app reads the part #.
function partFromLink(raw){
  const m=/[#?&]part=([^&#\s]+)/i.exec(raw||"");
  if(!m) return raw;
  try{ return decodeURIComponent(m[1]); }catch(_){ return m[1]; }
}
// A link opened from outside the app (#part=…) is remembered across the sign-in, so a magic-link
// login still lands on the part. It expires after 30 minutes.
const OPEN_PART_KEY="ct_open_part";
function rememberPartLink(){
  try{
    const h=window.location.hash||"";
    if(!/^#part=/i.test(h)) return;
    localStorage.setItem(OPEN_PART_KEY,JSON.stringify({id:partFromLink(h),at:Date.now()}));
    window.history.replaceState(null,"",window.location.pathname+window.location.search+"#parts");
  }catch(_){ }
}
function takePartLink(){
  try{
    const v=JSON.parse(localStorage.getItem(OPEN_PART_KEY)||"null");
    localStorage.removeItem(OPEN_PART_KEY);
    return v&&v.id&&Date.now()-(+v.at||0)<30*60*1000?v.id:null;
  }catch(_){ return null; }
}
if(typeof window!=="undefined") rememberPartLink();
function findPartsByCode(parts, raw){
  const t=(partFromLink(raw)||"").trim().toUpperCase();
  if(!t) return [];
  const exact=parts.find(x=>x.id.toUpperCase()===t);
  if(exact) return [exact];
  const out=[];
  const add=p=>{ if(!out.includes(p)) out.push(p); };
  parts.filter(x=>x.new_part_no&&String(x.new_part_no).toUpperCase()===t).forEach(add);
  parts.filter(x=>x.legacy_part_no&&(String(x.legacy_part_no).toUpperCase()===t||`CT-${x.legacy_part_no}`.toUpperCase()===t||`CT-BC-${x.legacy_part_no}`.toUpperCase()===t)).forEach(add);
  return out;
}
function findPartByCode(parts, raw){
  const r=findPartsByCode(parts,raw);
  return r.length===1?r[0]:null;
}
function matchKind(p, raw){
  const t=(raw||"").trim().toUpperCase().replace(/^CT-(BC-)?/,"");
  if(p.new_part_no&&String(p.new_part_no).toUpperCase()===t) return "matches NEW #";
  if(p.legacy_part_no&&String(p.legacy_part_no).toUpperCase()===t) return "matches OLD #";
  return "";
}
function PartChooser({ code, choices, onPick, onCancel }){
  return <div style={{background:"#fffbeb",border:"1px solid #f59e0b",borderRadius:8,padding:"12px 14px"}}>
    <div style={{fontSize:13,fontWeight:700,marginBottom:6}}>⚠ "{code}" matches more than one part. Which one?</div>
    {choices.map(p=><button key={p.id} onClick={()=>onPick(p)} style={{display:"block",width:"100%",textAlign:"left",marginBottom:6,padding:"8px 10px",border:`1px solid ${C.border}`,borderRadius:6,background:"#fff",cursor:"pointer"}}>
      <div style={{fontFamily:"monospace",fontWeight:700}}>{p.id} <span style={{fontWeight:400,fontSize:11,color:C.textLight}}>{matchKind(p,code)}</span></div>
      <div style={{fontSize:12}}>{p.description}</div>
      <LegacyNote p={p}/>
    </button>)}
    <button onClick={onCancel} style={{fontSize:12,background:"none",border:"none",color:C.textLight,cursor:"pointer"}}>Cancel</button>
  </div>;
}
function partMatchesSearch(p, q){
  const s=(q||"").toLowerCase();
  if(!s) return true;
  return [p.id,p.new_part_no,p.legacy_part_no,p.description].some(v=>(v||"").toString().toLowerCase().includes(s));
}
const isActive=p=>p&&p.active!==false;
// Customer identity = name key + 5-digit ZIP. Mirrors customer_key_compact() / zip5() in the database.
const custKey=n=>(n||"").toLowerCase().replace(/[^a-z0-9]+/g," ").replace(/\b(inc|llc|co|corp|corporation|company|ltd|the)\b/g,"").replace(/\s+/g,"");
const zipKey=z=>(z||"").replace(/[^0-9]/g,"").slice(0,5);
const sameCustomer=(a,b)=>!!custKey(a.name)&&custKey(a.name)===custKey(b.name)&&zipKey(a.zip)===zipKey(b.zip);
function findCustomerDupe(customers,form,exceptId=null){ return customers.find(c=>c.id!==exceptId&&sameCustomer(c,form)); }
function InactiveTag({ p }){
  if(!p||p.active!==false) return null;
  return <span title={p.inactive_reason||"Inactive part"} style={{fontSize:10,fontWeight:700,letterSpacing:.5,color:"#fff",background:C.red,borderRadius:4,padding:"2px 6px"}}>INACTIVE</span>;
}
function LegacyNote({ p }){
  if(!p) return null;
  return <span style={{fontSize:11,color:C.textLight,fontFamily:"monospace"}}>
    {p.legacy_part_no?`Old #${p.legacy_part_no}`:""}{p.new_no_pending?`${p.legacy_part_no?" · ":""}New # pending`:""}
  </span>;
}

// ─── Manual Entry ─────────────────────────────────────────────────────────────
function ManualEntry({ onSubmit }) {
  const [val,setVal]=useState("");
  function submit(){const t=val.trim().toUpperCase();if(t){onSubmit(t);setVal("");}}
  return (
    <div style={{display:"flex",gap:8}}>
      <input value={val} onChange={e=>setVal(e.target.value)} onKeyDown={e=>e.key==="Enter"&&submit()}
        placeholder="Type part no. e.g. CT-5100" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
        style={{...inputStyle,flex:1,fontFamily:"monospace",textTransform:"uppercase"}}/>
      <Btn variant="outline" onClick={submit}>Go</Btn>
    </div>
  );
}

// ─── Lookup Result ────────────────────────────────────────────────────────────
function LookupResult({ result, parts, suppliers, onClear, replenByPart, lps, actions, onOpenLabels }) {
  const live=parts.find(x=>x.id===result.data.id)||result.data;
  const [moving,setMoving]=useState(false);
  const st=stockStatus(live,replenByPart?.get(live.id));
  return (
    <div style={{display:"grid",gap:14}}>
      <div style={{display:"flex",justifyContent:"center",background:C.offWhite,borderRadius:8,padding:16}}>
        <BarcodeDisplay code={live.id} size="lg"/>
        <div style={{marginTop:6,textAlign:"center"}}><InactiveTag p={live}/> <LegacyNote p={live}/></div>
      </div>
      <div style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:8,padding:16}}>
        <div style={{fontWeight:800,fontSize:16,color:C.navy,marginBottom:8}}>{live.description}</div>
        <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:10}}>
          {[["Category",<Badge color="navy">{live.category}</Badge>],
            ["Location",<code style={{fontSize:13,color:isMovePending(live)?C.warnText:undefined}}>{locText(live)}</code>],
            ["On Hand",<span style={{fontFamily:"monospace",fontSize:22,fontWeight:700,color:C.navy}}>{live.stock} {live.uom}</span>],
            ["Status",<Badge color={st.color}>{st.label}</Badge>]
          ].map(([l,v])=>(
            <div key={l}><div style={{fontSize:10,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:3}}>{l}</div>{v}</div>
          ))}
        </div>
      </div>
      {live.suppliers?.map((s,i)=>{
        const sup=suppliers.find(x=>x.id===s.supplierId);
        return <div key={i} style={{border:`1px solid ${C.border}`,borderRadius:8,padding:12}}>
          <div style={{fontWeight:700,color:C.navy}}>{sup?.name}</div>
          <div style={{fontFamily:"monospace",fontSize:12,color:C.textMid,marginTop:2}}>{s.mfgPartNo} · ${s.unitCost?.toFixed(2)}/{live.uom} · {s.leadDays}d lead</div>
        </div>;
      })}
      <MovePendingNote p={live}/>
      {isActive(live)&&actions&&<Btn variant={isMovePending(live)?"navy":"outline"} onClick={()=>setMoving(true)} style={{justifyContent:"center",minHeight:48}}>📍 {isMovePending(live)?"Place in a new bin":"Move to another bin"}</Btn>}
      {moving&&<MovePartModal part={live} parts={parts} lps={lps} actions={actions} onClose={()=>setMoving(false)} onOpenLabels={onOpenLabels}/>}
      <Btn variant="outline" onClick={onClear} style={{justifyContent:"center"}}>Scan Another</Btn>
    </div>
  );
}

// "Add to item label print queue" on receiving: on by default, remembered per device.
const QUEUE_PREF="ct_queue_item_labels";
const getQueuePref=()=>{ try{ return localStorage.getItem(QUEUE_PREF)!=="0"; }catch(_){ return true; } };
const setQueuePref=v=>{ try{ localStorage.setItem(QUEUE_PREF,v?"1":"0"); }catch(_){ } };
function QueueLabelsCheck({ checked, onChange, qty }){
  return <label style={{display:"flex",alignItems:"center",gap:10,padding:"10px 14px",borderRadius:6,border:`1px solid ${C.border}`,background:C.white,cursor:"pointer",fontSize:13,color:C.textDark,minHeight:44}}>
    <input type="checkbox" checked={checked} onChange={e=>{ setQueuePref(e.target.checked); onChange(e.target.checked); }} style={{width:18,height:18}}/>
    <span>🏷️ Add {qty!=null?<b>{qty}</b>:"the received quantity"} to the <b>item label print queue</b><span style={{display:"block",fontSize:11,color:C.textLight}}>Print them later from Bin Labels → Item labels → Print queue.</span></span>
  </label>;
}

// ─── Receive Result ───────────────────────────────────────────────────────────
// Statuses whose quantities count as "on order" (forecast, pick screen supply).
function isOnOrderStatus(s){ return ["Ordered","Sent","Partially Received"].includes(s); }
// Statuses that can be received against. Submitted is included because parts can arrive before anyone marks the requisition ordered.
function isReceivableStatus(s){ return ["Submitted","Ordered","Sent","Partially Received"].includes(s); }
// How a requisition is named on screen: its QuickBooks PO # when known, with the app's REQ number.
function reqLabel(po){ return po?.qbo_po_number?`PO ${po.qbo_po_number} (${po.id})`:(po?.id||""); }

function ReceiveResult({ result, parts, suppliers, mfgBarcodes, lastScanned, receiveQty, setReceiveQty, saving, onBack, onConfirm, purchaseOrders=[], poLines=[] }) {
  const live=parts.find(x=>x.id===result.data.id)||result.data;
  const mfgMatch=lastScanned?mfgBarcodes.find(m=>m.barcode.toUpperCase()===lastScanned.toUpperCase()):null;
  const sup=mfgMatch?suppliers.find(s=>s.id===mfgMatch.supplier_id):null;
  const supName=id=>suppliers.find(s=>s.id===id)?.name||id||"No supplier";
  // Open requisition lines for this part. The scanned product barcode's supplier comes first, then the earliest expected.
  const openLines=useMemo(()=>{
    const open=new Map(purchaseOrders.filter(p=>isReceivableStatus(p.status)).map(p=>[p.id,p]));
    return poLines.filter(l=>l.part_id===live.id&&open.has(l.po_id)&&(+l.qty-(+l.qty_received||0))>0)
      .map(l=>({line:l,po:open.get(l.po_id),out:+l.qty-(+l.qty_received||0)}))
      .sort((a,b)=>((b.po.supplier_id===sup?.id)-(a.po.supplier_id===sup?.id))||String(a.po.expected_date||"9999").localeCompare(String(b.po.expected_date||"9999")));
  },[purchaseOrders,poLines,live.id,sup?.id]);
  const [choice,setChoice]=useState(null);           // line id, or "none"
  const [noPoSupplier,setNoPoSupplier]=useState(sup?.id||"");
  const [queueLbl,setQueueLbl]=useState(getQueuePref);
  useEffect(()=>{                                     // default: the first open requisition line, received in full
    if(openLines.length){ setChoice(openLines[0].line.id); setReceiveQty(openLines[0].out); }
    else setChoice("none");
  },[openLines.length]);
  const sel=openLines.find(o=>o.line.id===choice);
  const partSup=live.suppliers?.find(s=>s.supplierId===(sel?sel.po.supplier_id:noPoSupplier));
  const unitCost=sel?.line.unit_cost??partSup?.unitCost;
  const over=sel?Math.max(0,+receiveQty-sel.out):0;
  function pick(id){ setChoice(id); const o=openLines.find(x=>x.line.id===id); if(o) setReceiveQty(o.out); }
  const opt=(active)=>({display:"flex",gap:10,alignItems:"flex-start",textAlign:"left",width:"100%",padding:"10px 12px",borderRadius:8,cursor:"pointer",
    border:`2px solid ${active?C.navy:C.border}`,background:active?"#EEF3F8":C.white,font:"inherit",color:C.navy,minHeight:48});
  return (
    <div style={{display:"grid",gap:14}}>
      <div style={{background:C.white,border:`2px solid ${C.amber}`,borderRadius:8,padding:16}}>
        <div style={{fontSize:11,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:4}}>Receiving into</div>
        <div style={{fontFamily:"monospace",fontSize:13,color:C.amber,fontWeight:700}}>{live.id}</div>
        <div style={{fontWeight:700,fontSize:15,color:C.navy,marginTop:2}}>{live.description}</div>
        <div style={{display:"flex",gap:16,marginTop:8,flexWrap:"wrap"}}>
          <div><div style={{fontSize:10,color:C.textLight,textTransform:"uppercase"}}>Current Stock</div><div style={{fontFamily:"monospace",fontSize:18,fontWeight:700,color:C.navy}}>{live.stock} {live.uom}</div></div>
          <div><div style={{fontSize:10,color:C.textLight,textTransform:"uppercase"}}>Location</div><div style={{fontFamily:"monospace",fontSize:14,color:C.navy}}>{live.location||"—"}</div></div>
          {mfgMatch&&<div><div style={{fontSize:10,color:C.textLight,textTransform:"uppercase"}}>Scanned product barcode</div><div style={{fontSize:13,color:C.navy}}><span style={{fontFamily:"monospace"}}>{mfgMatch.barcode}</span>{sup?` · ${sup.name}`:""}</div></div>}
        </div>
      </div>

      <div style={{display:"grid",gap:8}}>
        <div style={{fontSize:12,fontWeight:800,color:C.navy,textTransform:"uppercase",letterSpacing:.6}}>Receive against</div>
        {openLines.map(o=><button key={o.line.id} onClick={()=>pick(o.line.id)} style={opt(choice===o.line.id)}>
          <span style={{fontSize:18,lineHeight:"20px"}}>{choice===o.line.id?"◉":"○"}</span>
          <span style={{flex:1,minWidth:0}}>
            <span style={{display:"block",fontWeight:800,fontSize:14}}><span style={{fontFamily:"monospace"}}>{reqLabel(o.po)}</span> · {supName(o.po.supplier_id)}{o.po.supplier_id&&o.po.supplier_id===sup?.id?" ✓":""}</span>
            <span style={{display:"block",fontSize:12,color:C.textMid}}>{o.out} outstanding of {o.line.qty}{+o.line.qty_received?` (${o.line.qty_received} already received)`:""}{o.po.expected_date?` · expected ${fmtDate(o.po.expected_date)}`:""}{o.po.status==="Submitted"?" · not yet marked ordered":""}</span>
          </span>
        </button>)}
        <button onClick={()=>setChoice("none")} style={opt(choice==="none")}>
          <span style={{fontSize:18,lineHeight:"20px"}}>{choice==="none"?"◉":"○"}</span>
          <span style={{flex:1,minWidth:0}}>
            <span style={{display:"block",fontWeight:800,fontSize:14}}>No requisition</span>
            <span style={{display:"block",fontSize:12,color:C.textMid}}>{openLines.length?"Found stock, a return, or a delivery that is not on a requisition in the app.":"There are no open requisitions for this part. Stock is added without one."}</span>
          </span>
        </button>
        {choice==="none"&&(live.suppliers||[]).length>0&&<Sel label="Supplier (optional)" value={noPoSupplier} onChange={e=>setNoPoSupplier(e.target.value)}>
          <option value="">Unknown / not from a supplier</option>
          {live.suppliers.map(s=><option key={s.supplierId} value={s.supplierId}>{supName(s.supplierId)}</option>)}
        </Sel>}
      </div>

      <Field label="Quantity Received">
        <div style={{display:"flex",alignItems:"center",gap:10}}>
          <button onClick={()=>setReceiveQty(q=>Math.max(1,+q-1))} style={{width:48,height:48,borderRadius:6,border:`1.5px solid ${C.border}`,background:C.white,fontSize:20,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}>−</button>
          <input type="number" inputMode="numeric" min="1" value={receiveQty} onChange={e=>setReceiveQty(e.target.value)} style={{...inputStyle,flex:1,textAlign:"center",fontSize:22,fontFamily:"monospace",fontWeight:700,minHeight:48}}/>
          <button onClick={()=>setReceiveQty(q=>+q+1)} style={{width:48,height:48,borderRadius:6,border:`1.5px solid ${C.border}`,background:C.white,fontSize:20,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}>+</button>
        </div>
      </Field>
      {over>0&&<div style={{background:C.warnBg,border:`1px solid ${C.warnBdr}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.warnText}}>
        ⚠ That is <b>{over} more</b> than the {sel.out} outstanding on {reqLabel(sel.po)}. The extra still goes into stock and is recorded on the requisition as over-received.</div>}
      <div style={{background:C.greenBg,border:`1px solid ${C.greenBdr}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.greenText}}>
        New stock total: <strong>{live.stock+(+receiveQty||0)} {live.uom}</strong>
        {unitCost!=null&&<span style={{marginLeft:12}}>· Receipt value: <strong>${((+receiveQty||0)*unitCost).toFixed(2)}</strong></span>}
        {sel&&<div style={{marginTop:2}}>{reqLabel(sel.po)} will show {(+sel.line.qty_received||0)+(+receiveQty||0)} of {sel.line.qty} received.</div>}
      </div>
      <QueueLabelsCheck checked={queueLbl} onChange={setQueueLbl} qty={+receiveQty>0?+receiveQty:null}/>
      <div style={{display:"flex",gap:10}}>
        <Btn variant="outline" style={{flex:1,justifyContent:"center",minHeight:48}} onClick={onBack}>← Back</Btn>
        <Btn style={{flex:1,justifyContent:"center",minHeight:48}} disabled={saving||!choice||!(+receiveQty>0)}
          onClick={()=>{ if(over>0&&!window.confirm(`Receive ${receiveQty} on ${reqLabel(sel.po)}? Only ${sel.out} are outstanding.`)) return;
            onConfirm(sel?{po:sel.po,line:sel.line}:{supplierId:noPoSupplier||null,upc:mfgMatch?.barcode||null},queueLbl); }}>
          {saving?"Saving…":"✅ Confirm Receipt"}</Btn>
      </div>
    </div>
  );
}

// ─── Scan Tab ─────────────────────────────────────────────────────────────────
// ─── Stock count / adjustment with a reason ──────────────────────────────────
const STOCK_REASONS=["Cycle count","Damaged","Lost / missing","Found","Used for repair","Correction","Other"];
// Fabricator-stock parts are counted per fabricator, not on a TGO shelf.
function StockCountForm(props){
  return props.part?.atFab?<FabStockPanel {...props}/>:<WarehouseCountForm {...props}/>;
}
// Counts at each vessel manufacturer, last-counted dates, and moves between them.
// Where a part ships from: TGO's warehouse, or fabricator stock (kept by the vessel manufacturers).
// Drop-ship comes from the supplier link's "Ships direct" box, as before.
function ShipsFromControl({ part, actions }){
  const fabs=(actions.allFabricators||[]).filter(f=>f.active);
  const [want,setWant]=useState(null); const [fab,setFab]=useState(""); const [busy,setBusy]=useState(false); const [err,setErr]=useState("");
  const cur=part.atFab?"fabricator":part.directFrom?"direct":"warehouse";
  const hasSup=(part.suppliers||[]).length>0;
  async function apply(to){
    setBusy(true); setErr("");
    try{
      if(cur==="direct"&&to!=="direct") await actions.setShipsDirect(part.id,false);
      if(to==="direct"&&cur==="fabricator") await actions.setStockedAt(part.id,"warehouse");
      if(to==="direct") await actions.setShipsDirect(part.id,true);
      else if(to!==cur&&!(cur==="direct"&&to==="warehouse")) await actions.setStockedAt(part.id,to,{fabricatorId:fab||null});
      setWant(null); setFab("");
    }catch(e){ setErr(e.message||String(e)); }
    setBusy(false);
  }
  return <div style={{border:`1px solid ${C.border}`,borderRadius:7,padding:"8px 12px",fontSize:13,display:"grid",gap:8}}>
    <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      <b style={{color:C.navy}}>Ships from:</b>
      <select value={want??cur} disabled={busy} onChange={e=>setWant(e.target.value===cur?null:e.target.value)} style={{...inputStyle,width:"auto",padding:"4px 8px"}}>
        <option value="warehouse">TGO warehouse</option>
        <option value="direct">{part.directFrom?`Direct from ${part.directFrom}`:"Direct from supplier (drop-ship)"}</option>
        <option value="fabricator">Fabricator stock (vessel manufacturers)</option>
      </select>
    </div>
    {want==="fabricator"&&<div style={{display:"grid",gap:6,background:"#E8F0FA",borderRadius:6,padding:8}}>
      <div>It will lose its bin{part.location?` (${part.location})`:""}, drop off the no-bin list, and get a count at each fabricator instead. Orders will ship it from a fabricator, never picked here.</div>
      {(+part.stock||0)>0&&<label style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>The {part.stock} {part.uom||"EA"} the app shows now are at:
        <select value={fab} onChange={e=>setFab(e.target.value)} style={{...inputStyle,width:"auto",padding:"4px 8px"}}><option value="">choose…</option>{fabs.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select></label>}
      <div style={{display:"flex",gap:8}}><Btn disabled={busy} style={{padding:"5px 12px",fontSize:12}} onClick={()=>apply("fabricator")}>Make it fabricator stock</Btn><Btn variant="outline" style={{padding:"5px 12px",fontSize:12}} onClick={()=>setWant(null)}>Cancel</Btn></div>
    </div>}
    {want==="direct"&&<div style={{display:"grid",gap:6,background:"#FEF3DC",borderRadius:6,padding:8,color:"#8A5A00"}}>
      {hasSup?<>
        <div>Every supplier on this part will be set to ship direct. It leaves staging and its bin, and orders will never pick it.</div>
        <div style={{display:"flex",gap:8}}><Btn disabled={busy} style={{padding:"5px 12px",fontSize:12}} onClick={()=>apply("direct")}>Make it drop-ship</Btn><Btn variant="outline" style={{padding:"5px 12px",fontSize:12}} onClick={()=>setWant(null)}>Cancel</Btn></div>
      </>:<div>Link its supplier first (Suppliers, + Link Supplier below) and tick "Ships direct". <button onClick={()=>setWant(null)} style={{border:"none",background:"none",textDecoration:"underline",cursor:"pointer",color:"inherit"}}>OK</button></div>}
    </div>}
    {want==="warehouse"&&cur==="direct"&&<div style={{display:"grid",gap:6,background:C.warnBg,borderRadius:6,padding:8,color:C.warnText}}>
      <div>Its suppliers will stop shipping direct, so it will need a bin and a count.</div>
      <div style={{display:"flex",gap:8}}><Btn disabled={busy} style={{padding:"5px 12px",fontSize:12}} onClick={()=>apply("warehouse")}>Keep it in the warehouse</Btn><Btn variant="outline" style={{padding:"5px 12px",fontSize:12}} onClick={()=>setWant(null)}>Cancel</Btn></div>
    </div>}
    {want==="warehouse"&&cur==="fabricator"&&<div style={{display:"grid",gap:6,background:C.warnBg,borderRadius:6,padding:8,color:C.warnText}}>
      <div>The fabricator counts will be cleared and warehouse stock starts at 0, so count it in and give it a bin.</div>
      <div style={{display:"flex",gap:8}}><Btn disabled={busy} style={{padding:"5px 12px",fontSize:12}} onClick={()=>apply("warehouse")}>Move it back to the warehouse</Btn><Btn variant="outline" style={{padding:"5px 12px",fontSize:12}} onClick={()=>setWant(null)}>Cancel</Btn></div>
    </div>}
    {err&&<div style={{color:C.red}}>⚠ {err}</div>}
  </div>;
}
function FabStockPanel({ part, actions, onDone, onCancel }){
  const fabs=(actions.allFabricators||[]).filter(f=>f.active||(part.fabStock||[]).some(r=>r.fabricator_id===f.id));
  const rowOf=id=>(part.fabStock||[]).find(r=>r.fabricator_id===id);
  const [vals,setVals]=useState(()=>Object.fromEntries(fabs.map(f=>[f.id,String(rowOf(f.id)?.qty??0)])));
  const [mv,setMv]=useState({from:"",to:"",qty:""});
  const [busy,setBusy]=useState(false); const [msg,setMsg]=useState(null);
  async function run(fn,ok){ setBusy(true); setMsg(null); try{ await fn(); setMsg({ok:true,text:ok}); }catch(e){ setMsg({ok:false,text:e.message||String(e)}); } setBusy(false); }
  const total=(part.fabStock||[]).reduce((s,r)=>s+(+r.qty||0),0);
  return <div style={{display:"grid",gap:12}}>
    <div style={{fontSize:13,color:C.textMid}}>🏭 Kept at the vessel manufacturers, not on TGO racks. Total <b style={{color:C.navy}}>{total} {part.uom||"EA"}</b>. Counts there are periodic, so each shows when it was last counted.</div>
    <div style={{display:"grid",gap:6}}>
      {fabs.map(f=>{ const r=rowOf(f.id); const v=vals[f.id]??"0"; const changed=String(r?.qty??0)!==String(v);
        return <div key={f.id} style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",border:`1px solid ${C.border}`,borderRadius:6,padding:"6px 10px"}}>
          <div style={{flex:"1 1 140px"}}><div style={{fontWeight:700,color:C.navy,fontSize:13}}>{f.name}</div>
            <div style={{fontSize:11,color:C.textLight}}>{r?.counted_at?`Counted ${new Date(r.counted_at).toLocaleDateString()}`:"Never counted"}{r?.updated_by&&String(r.updated_by).startsWith("LP ")?` · last change: ${r.updated_by} shipped`:""}</div></div>
          <input type="number" min="0" inputMode="numeric" value={v} onChange={e=>setVals(x=>({...x,[f.id]:e.target.value}))} onFocus={e=>e.target.select()} style={{...inputStyle,width:80,textAlign:"center",fontFamily:"monospace",fontWeight:700}}/>
          <Btn variant={changed?"navy":"outline"} disabled={busy} style={{padding:"6px 12px",fontSize:12}} onClick={()=>run(()=>actions.setFabStock(part.id,f.id,v),`${f.name}: ${v} saved as counted today.`)}>{changed?"Save count":"✓ Confirm count"}</Btn>
        </div>; })}
    </div>
    <div style={{border:`1px dashed ${C.border}`,borderRadius:6,padding:10,display:"grid",gap:8}}>
      <div style={{fontWeight:700,fontSize:13,color:C.navy}}>⇄ Moved between fabricators</div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
        <select value={mv.from} onChange={e=>setMv(m=>({...m,from:e.target.value}))} style={{...inputStyle,width:"auto"}}><option value="">From…</option>{fabs.map(f=><option key={f.id} value={f.id}>{f.name} ({rowOf(f.id)?.qty||0})</option>)}</select>
        <select value={mv.to} onChange={e=>setMv(m=>({...m,to:e.target.value}))} style={{...inputStyle,width:"auto"}}><option value="">To…</option>{fabs.filter(f=>f.id!==mv.from).map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select>
        <input type="number" min="1" placeholder="Qty" value={mv.qty} onChange={e=>setMv(m=>({...m,qty:e.target.value}))} style={{...inputStyle,width:80}}/>
        <Btn variant="outline" disabled={busy} style={{padding:"6px 12px",fontSize:12}} onClick={()=>run(async()=>{ await actions.moveFabStock(part.id,mv.from,mv.to,mv.qty); setMv({from:"",to:"",qty:""}); },"Move saved.")}>Move</Btn>
      </div>
    </div>
    {msg&&<div style={{fontSize:13,color:msg.ok?C.greenText:C.red}}>{msg.ok?"✅":"⚠"} {msg.text}</div>}
    {(onCancel||onDone)&&<Btn variant="outline" style={{justifyContent:"center"}} onClick={()=>(onDone||onCancel)()}>Done</Btn>}
  </div>;
}
function WarehouseCountForm({ part, actions, onDone, onCancel }){
  const [counted,setCounted]=useState(String(part.stock??0));
  const [reason,setReason]=useState("Cycle count");
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  const [err,setErr]=useState("");
  const system=part.stock??0; const n=Math.max(0,Math.round(+counted||0)); const delta=n-system;
  const needNote=reason==="Other"||(delta!==0&&reason==="Correction");
  // Assemblies: more complete units than the app shows usually means they were built here,
  // so the components come out of loose stock (Build). Untick only if they arrived already built.
  const comps=actions.assemblyLinesFor?.(part.id)||[];
  const [builtHere,setBuiltHere]=useState(true);
  const asBuild=comps.length>0&&delta>0&&builtHere;
  async function save(){
    if(counted===""||!Number.isFinite(+counted)){ setErr("Enter the counted quantity."); return; }
    if(needNote&&!note.trim()){ setErr("Add a note saying why."); return; }
    if(Math.abs(delta)>=Math.max(10,system)&&!window.confirm(`That changes ${part.id} by ${delta>0?"+":""}${delta} ${part.uom||"EA"}. Save it?`)) return;
    setBusy(true); setErr("");
    try{
      if(asBuild){ await actions.buildAssembly(part.id,delta,{note:note.trim()||`Found ${n} on count, app had ${system}`}); onDone?.({before:system,counted:n,delta}); }
      else { const r=await actions.countStock(part.id,n,{reason,note:note.trim()}); onDone?.(r); }
    }
    catch(e){ setErr(e.message||String(e)); }
    setBusy(false);
  }
  const btn={width:48,height:48,borderRadius:6,border:`1.5px solid ${C.border}`,background:C.white,fontSize:20,cursor:"pointer"};
  return <div style={{display:"grid",gap:12}}>
    <div style={{display:"flex",gap:16,flexWrap:"wrap"}}>
      <div><div style={{fontSize:10,color:C.textLight,textTransform:"uppercase"}}>In the app</div><div style={{fontFamily:"monospace",fontSize:20,fontWeight:700,color:C.navy}}>{system} {part.uom||"EA"}</div></div>
      <div><div style={{fontSize:10,color:C.textLight,textTransform:"uppercase"}}>Difference</div><div style={{fontFamily:"monospace",fontSize:20,fontWeight:700,color:delta===0?C.greenText:delta>0?C.navy:C.red}}>{delta>0?"+":""}{delta}</div></div>
      {part.location&&<div><div style={{fontSize:10,color:C.textLight,textTransform:"uppercase"}}>Bin</div><div style={{fontFamily:"monospace",fontSize:16,color:C.navy}}>{part.location}</div></div>}
    </div>
    <Field label="Counted on the shelf">
      <div style={{display:"flex",alignItems:"center",gap:10}}>
        <button onClick={()=>setCounted(c=>String(Math.max(0,(+c||0)-1)))} style={btn}>−</button>
        <input type="number" inputMode="numeric" min="0" value={counted} onChange={e=>setCounted(e.target.value)} onFocus={e=>e.target.select()}
          style={{...inputStyle,flex:1,textAlign:"center",fontSize:22,fontFamily:"monospace",fontWeight:700,minHeight:48}}/>
        <button onClick={()=>setCounted(c=>String((+c||0)+1))} style={btn}>+</button>
      </div>
    </Field>
    <Sel label="Reason" value={reason} onChange={e=>setReason(e.target.value)}>{STOCK_REASONS.map(r=><option key={r}>{r}</option>)}</Sel>
    <Input label={needNote?"Note (required)":"Note (optional)"} value={note} onChange={e=>setNote(e.target.value)} placeholder="e.g. 2 found in Rack 2"/>
    {comps.length>0&&delta>0&&<label style={{display:"flex",gap:8,alignItems:"flex-start",fontSize:13,background:C.warnBg,border:`1px solid ${C.warnBdr}`,borderRadius:6,padding:"8px 10px",color:C.warnText}}>
      <input type="checkbox" checked={builtHere} onChange={e=>setBuiltHere(e.target.checked)} style={{marginTop:2}}/>
      <span>This is an assembly. The extra {delta} were built here, so take {comps.map(c=>`${+c.qty*delta} ${c.component_part_id}`).join(", ")} out of loose stock. Untick only if they arrived already built.</span>
    </label>}
    {err&&<div style={{color:C.red,fontSize:13}}>⚠ {err}</div>}
    <div style={{display:"flex",gap:10}}>
      {onCancel&&<Btn variant="outline" style={{flex:1,justifyContent:"center",minHeight:48}} onClick={onCancel}>Cancel</Btn>}
      <Btn style={{flex:1,justifyContent:"center",minHeight:48}} disabled={busy} onClick={save}>{busy?"Saving…":delta===0?"✅ Confirm count":"✅ Save count"}</Btn>
    </div>
  </div>;
}

// ─── Picking screen (full screen) ─────────────────────────────────────────────
// Picks parts from the warehouse into a pending outbound license plate.
// Lines are sorted by bin location so the list follows the walk through the racks.
function resolvePartOnLp(parts, mfgBarcodes, items, code){
  const c=(code||"").trim();
  if(!c) return null;
  const cands=findPartsByCode(parts,c);
  if(cands.length===1) return cands[0].id;
  if(cands.length>1){
    const onLp=cands.filter(p=>items.find(i=>i.partId===p.id));
    if(onLp.length===1) return onLp[0].id;
    return {ambiguous:cands};
  }
  const mb=(mfgBarcodes||[]).find(b=>(b.barcode||"").trim().toUpperCase()===c.toUpperCase());
  return mb?mb.part_id:null;
}
const isOffsiteLine=it=>it.source==="direct"||it.source==="fabricator";
const isWarehouseLine=it=>!isOffsiteLine(it)&&!it.no_stock;
// Where a fabricator-stock part should ship from: the plate's fabricator if it holds some, else whoever holds the most.
function defaultFab(part,lpFabId){
  const rows=(part?.fabStock||[]);
  const own=rows.find(r=>r.fabricator_id===lpFabId&&r.qty>0);
  if(own) return own;
  const best=[...rows].sort((a,b)=>b.qty-a.qty)[0];
  return best&&best.qty>0?best:(lpFabId?{fabricator_id:lpFabId}:best||null);
}
// A new LP line for a part. Direct-ship parts come from the supplier and fabricator-stock parts from a
// vessel manufacturer, so neither is picked from the warehouse.
function newLpLine(part,partId,qty,extra={},lpFabId=null){
  const base={partId,qty:+qty||1,picked:0,box:"",...extra};
  if(part?.atFab){ const f=defaultFab(part,lpFabId); return {...base,source:"fabricator",from_fab:f?.fabricator_id||null}; }
  return part?.directFrom?{...base,source:"direct",supplier:part.directFrom,direct_status:"To order"}:{...base,source:"warehouse"};
}
// Badge for a direct-ship part wherever parts are listed on orders and LPs.
function DirectShipNote({ part, style }){
  if(part?.atFab){
    const held=(part.fabStock||[]).filter(r=>r.qty>0).map(r=>`${r.name} ${r.qty}`).join(", ");
    return <span style={{display:"inline-block",fontSize:11,fontWeight:700,color:"#1D4E89",background:"#E8F0FA",border:"1px solid #9DB8DC",borderRadius:4,padding:"1px 6px",...style}}>🏭 Fabricator stock{held?` (${held})`:" (none on hand)"} · not picked from the warehouse</span>;
  }
  if(!part?.directFrom) return null;
  return <span style={{display:"inline-block",fontSize:11,fontWeight:700,color:"#8A5A00",background:"#FEF3DC",border:"1px solid #F5C66B",borderRadius:4,padding:"1px 6px",...style}}>🚚 Ships direct from {part.directFrom} · not picked from the warehouse</span>;
}
function lpPickProgress(items){
  const w=(items||[]).filter(isWarehouseLine);
  return {picked:w.reduce((s,i)=>s+Math.min(i.picked||0,i.qty),0), qty:w.reduce((s,i)=>s+i.qty,0), direct:(items||[]).filter(i=>isOffsiteLine(i)&&!i.checked).length};
}
// Can each warehouse line be filled in time?
// parts.stock already drops as parts are picked, so only the UNPICKED remainder of a line needs stock.
// Open/Picking outbound LPs claim supply in ship-date order (the order's ship_date; an LP with no order or
// no ship date counts as "ship now" = its created date), ties by created date then LP id. A packing list
// loaded later with an earlier ship date therefore moves ahead and takes unpicked stock first; parts already
// picked into another LP are never taken.
// Supply per part = on hand now, then open requisitions (Ordered / Partially Received) by expected date.
// A line is "covered" when POs due on/before its ship date make up what the shelf can't.
// ctx = { orders, purchaseOrders, poLines }  (all optional)
// Returns { byIdx: Map(lineIdx → line status), summary, shipDate }.
//   status: "picked" | "ready" | "covered" | "partial" | "out"
const todayISO=()=>new Date().toISOString().slice(0,10);
function lpShipDate(lp, orders){
  const o=lp?.order_id?(orders||[]).find(x=>x.id===lp.order_id):null;
  return {date:o?.ship_date||null, key:String(o?.ship_date||lp?.created_at||lp?.createdAt||todayISO()).slice(0,10)};
}
function lpAvailability(lp, lps, parts, ctx={}){
  const {orders=[],purchaseOrders=[],poLines=[]}=ctx||{};
  const byIdx=new Map(); const summary={lines:0,ready:0,covered:0,partial:0,out:0,picked:0,shortLines:[],coveredLines:[]};
  if(!lp) return {byIdx,summary,shipDate:null};
  const ship=l=>lpShipDate(l,orders);
  const queue=(lps||[]).filter(l=>lpIsPrep(l.status)&&(l.type||"Outbound")==="Outbound");
  if(!queue.some(l=>l.id===lp.id)) queue.push(lp);   // e.g. a Pending LP: still show what it would get
  queue.sort((a,b)=>ship(a).key.localeCompare(ship(b).key)
    ||String(a.created_at||a.createdAt||"").localeCompare(String(b.created_at||b.createdAt||""))
    ||String(a.id).localeCompare(String(b.id)));

  // Supply pools per part
  const shelf=new Map();   // partId → qty left on the shelf
  const shelfOf=id=>{ if(!shelf.has(id)) shelf.set(id,Math.max(0,+(parts.find(p=>p.id===id)?.stock)||0)); return shelf.get(id); };
  const openPo=new Map((purchaseOrders||[]).filter(po=>isOnOrderStatus(po.status)).map(po=>[po.id,po]));
  const incoming=new Map();   // partId → [{poId, date|null, qty}] sorted by date (undated last)
  for(const l of poLines||[]){
    const po=openPo.get(l.po_id); if(!po) continue;
    const q=Math.max(0,(+l.qty||0)-(+l.qty_received||0)); if(!q) continue;
    const arr=incoming.get(l.part_id)||[]; arr.push({poId:po.id,date:po.expected_date||null,qty:q}); incoming.set(l.part_id,arr);
  }
  for(const arr of incoming.values()) arr.sort((x,y)=>(x.date||"9999").localeCompare(y.date||"9999"));

  const heldBy=new Map();   // partId → [lpId] of LPs ahead in line that took shelf stock
  const myShip=ship(lp);
  for(const l of queue){
    const mine=l.id===lp.id; const by=ship(l).key;
    (l.items||[]).forEach((it,idx)=>{
      if(!isWarehouseLine(it)) return;
      const left=Math.max(0,(+it.qty||0)-(+it.picked||0));
      const onHand=Math.max(0,+(parts.find(p=>p.id===it.partId)?.stock)||0);
      // 1) shelf
      const before=shelfOf(it.partId); const fromShelf=Math.min(left,before); shelf.set(it.partId,before-fromShelf);
      // 2) POs due by this LP's ship date
      let need=left-fromShelf, fromPo=0; const poUsed=[];
      for(const r of incoming.get(it.partId)||[]){
        if(need<=0) break;
        if(!r.date||r.date>by||r.qty<=0) continue;
        const t=Math.min(need,r.qty); r.qty-=t; need-=t; fromPo+=t; poUsed.push({poId:r.poId,date:r.date,qty:t});
      }
      if(mine){
        const short=left-fromShelf-fromPo;
        const later=(incoming.get(it.partId)||[]).filter(r=>r.qty>0&&(!r.date||r.date>by)).map(r=>({poId:r.poId,date:r.date,qty:r.qty}));
        const status=left===0?"picked":fromShelf>=left?"ready":short<=0?"covered":(fromShelf+fromPo)>0?"partial":"out";
        byIdx.set(idx,{left,onHand,avail:fromShelf,reserved:Math.max(0,onHand-before),reservedBy:[...new Set(heldBy.get(it.partId)||[])],
          fromPo,poUsed,short:Math.max(0,short),later,status});
        summary.lines++; summary[status]++;
        if(status==="covered") summary.coveredLines.push({partId:it.partId,idx,poUsed});
        if(status==="partial"||status==="out") summary.shortLines.push({partId:it.partId,idx,left,avail:fromShelf+fromPo,short});
      }
      if(fromShelf>0&&!mine){ const a=heldBy.get(it.partId)||[]; a.push(l.id); heldBy.set(it.partId,a); }
    });
    if(mine) break;   // LPs shipping later never take supply from this one
  }
  return {byIdx,summary,shipDate:myShip.date};
}
// Date boxes report half-typed years (0002-01-05), so check before saving.
// Parts are selected on Thursdays and ship the same day or Friday, whenever possible. This only advises; any date can be saved.
function thursdayPlan(d){
  if(!d||!shipDateOk(d)) return null;
  const at=n=>{ const x=new Date(d+"T00:00:00Z"); x.setUTCDate(x.getUTCDate()+n); return x.toISOString().slice(0,10); };
  const day=new Date(d+"T00:00:00Z").getUTCDay();          // 0 = Sunday … 4 = Thursday, 5 = Friday
  if(day===4) return {ok:true,select:d};
  if(day===5) return {ok:true,select:at(-1)};
  const back=(day-5+7)%7;                                  // the Friday before
  return {ok:false,day:["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][day],ship:at(-back),select:at(-back-1)};
}
function ShipDayNote({ date }){
  const p=thursdayPlan(date); if(!p) return null;
  const f=x=>new Date(x+"T00:00:00").toLocaleDateString(undefined,{weekday:"long",month:"short",day:"numeric"});
  return p.ok?<div style={{fontSize:12,color:C.textMid,marginTop:4}}>Select parts {f(p.select)}{p.select===date?", ship the same day":""}</div>
    :<div style={{fontSize:12,color:C.warnText,fontWeight:700,marginTop:4}}>⚠ This is a {p.day}. Parts are selected on Thursday and ship that day or Friday. To ship before then, use {f(p.ship)}.</div>;
}
const shipDateOk=d=>!d||(d>="2020-01-01"&&d<="2099-12-31");
const fmtShort=d=>d?new Date(d+"T12:00:00").toLocaleDateString(undefined,{month:"short",day:"numeric"}):"";
// Small one-line stock status for a pick/LP line.
function StockStatusLine({ a, uom="" }){
  if(!a||a.status==="picked") return null;
  const resv=a.reserved>0?` · ${a.reserved} held for ${a.reservedBy.join(", ")||"earlier-shipping orders"}`:"";
  const pos=a.poUsed.map(x=>`${x.qty} on ${x.poId} due ${fmtShort(x.date)}`).join(", ");
  const late=a.later.length?` · ${a.later.map(x=>`${x.qty} on ${x.poId}${x.date?` due ${fmtShort(x.date)} (after ship date)`:" (no due date)"}`).join(", ")}`:"";
  const st={fontSize:11,fontWeight:700,fontFamily:"sans-serif"};
  if(a.status==="ready") return <div style={{...st,color:C.greenText}}>✓ In stock: {a.avail} free{resv}</div>;
  if(a.status==="covered") return <div style={{...st,color:"#1F5F99"}}>⏳ {a.avail} on shelf + {pos} — arrives in time{resv}</div>;
  if(a.status==="partial") return <div style={{...st,color:C.warnText}}>⚠ Short {a.short} {uom}: {a.avail} free of {a.onHand} on hand{pos?` + ${pos}`:""}{resv}{late}</div>;
  return <div style={{...st,color:C.red}}>✕ Out: need {a.left}, {a.onHand} on hand{resv}{late}</div>;
}
// One-line ship date: "Ship Dec 12" / "Ship Dec 3 · past due".
function ShipDateTag({ date }){
  if(!date) return <span style={{color:C.textLight}}>No ship date · ship now</span>;
  const past=date<todayISO();
  return <span style={{color:past?C.red:C.textMid,fontWeight:past?700:400}}>Ship <strong>{fmtShort(date)}</strong>{past?" · past due":""}</span>;
}
// The two dates the warehouse works to, shown on order and license plate cards.
// Pick is the Thursday from thursdayPlan(). Red = late, amber = within 7 days.
function PickShipDates({ date, picked=false }){
  const box=(label,value,sub,tone)=>{ const t={red:["#FFF0F2",C.redBorder,C.red],amber:[C.warnBg,C.warnBdr,C.warnText],green:[C.greenBg,C.greenText,C.greenText],plain:[C.offWhite,C.border,C.navy]}[tone];
    return <div style={{background:t[0],border:`1.5px solid ${t[1]}`,borderRadius:7,padding:"5px 12px",minWidth:112}}>
      <div style={{fontSize:10,fontWeight:800,letterSpacing:.6,textTransform:"uppercase",color:t[2],opacity:.8}}>{label}</div>
      <div style={{fontSize:15,fontWeight:800,color:t[2],lineHeight:1.25}}>{value}</div>
      {sub&&<div style={{fontSize:11,fontWeight:600,color:t[2]}}>{sub}</div>}</div>; };
  const plan=thursdayPlan(date);
  if(!plan) return <div data-dates style={{display:"flex"}}>{box("Ship","No date set","Set it on the order","amber")}</div>;
  const days=d=>Math.round((new Date(d+"T00:00:00Z")-new Date(todayISO()+"T00:00:00Z"))/86400000);
  const when=n=>n<0?`${-n} day${n===-1?"":"s"} late`:n===0?"Today":n===1?"Tomorrow":`In ${n} days`;
  const tone=n=>n<0?"red":n<=7?"amber":"plain";
  const f=d=>new Date(d+"T00:00:00").toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric",...(d.slice(0,4)!==todayISO().slice(0,4)&&Math.abs(days(d))>300?{year:"numeric"}:{})});
  const np=days(plan.select), ns=days(date);
  return <div data-dates style={{display:"flex",gap:8,flexWrap:"wrap"}}>
    {picked?box("Pick","✓ Picked","","green"):box("Pick",f(plan.select),when(np),tone(np))}
    {box("Ship",f(date),when(ns),tone(ns))}
  </div>;
}
// Soonest ship date first; no date goes last.
const byShipDate=(a,b)=>String(a||"9999").localeCompare(String(b||"9999"));
// Card / header summary.
function StockSummary({ summary, compact=false }){
  const s=summary; const open=s.lines-s.picked;
  if(!s.lines||open===0) return null;
  const n=s.partial+s.out;
  const cov=s.covered?` · ⏳ ${s.covered} waiting on an order`:"";
  if(n===0) return <span style={{color:s.covered?"#1F5F99":C.greenText,fontWeight:700}}>✓ {open===s.lines?`All ${open}`:`${open} remaining`} line{open!==1?"s":""} {s.covered?"covered by ship date":"in stock"}{cov}</span>;
  return <span style={{color:s.out?C.red:C.warnText,fontWeight:700}}>⚠ {n} of {open} line{open!==1?"s":""} short{compact?"":`: ${s.shortLines.map(x=>`${x.partId} (need ${x.left}, ${x.avail} available)`).join(", ")}`}{cov}</span>;
}
const binSortKey=l=>{ const s=(l||"").trim().toUpperCase(); return s||"￿"; };   // no location → end of list
const isTouch=()=>typeof window!=="undefined"&&("ontouchstart" in window);

// ─── Scan sounds ─────────────────────────────────────────────────────────────
// Made with the browser's Web Audio (no sound files):
//   good  = two quick high chirps        (part picked)
//   done  = rising three-note chime      (that line is now fully picked / whole LP done)
//   bad   = low double buzz              (wrong part, unknown barcode, already picked, error)
//   info  = one soft tick                (LP label scanned, undo)
// Phones only allow sound after a tap on the page, so the first tap on the picking screen unlocks it.
// iPhones in silent mode (ring/silent switch) mute these tones.
const SOUND_PREF="ct_scan_sounds";
let _actx=null;
function scanAudio(){
  try{
    if(!_actx){ const A=window.AudioContext||window.webkitAudioContext; if(!A) return null; _actx=new A(); }
    if(_actx.state==="suspended") _actx.resume();
    return _actx;
  }catch(_){ return null; }
}
const soundsOn=()=>{ try{ return localStorage.getItem(SOUND_PREF)!=="0"; }catch(_){ return true; } };
function scanTone(kind){
  if(!soundsOn()) return;
  const ctx=scanAudio(); if(!ctx) return;
  const notes={
    good:[[1320,0,.07],[1760,.09,.08]],
    done:[[1047,0,.09],[1319,.1,.09],[1568,.2,.18]],
    bad:[[196,0,.18],[196,.24,.24]],
    info:[[880,0,.05]],
  }[kind]||[];
  const t0=ctx.currentTime+.01;
  notes.forEach(([f,at,dur])=>{
    const o=ctx.createOscillator(), g=ctx.createGain();
    o.type=kind==="bad"?"square":"sine";
    o.frequency.value=f;
    const vol=kind==="bad"?.18:.35;
    g.gain.setValueAtTime(0,t0+at);
    g.gain.linearRampToValueAtTime(vol,t0+at+.01);
    g.gain.setValueAtTime(vol,t0+at+dur-.02);
    g.gain.linearRampToValueAtTime(0,t0+at+dur);
    o.connect(g); g.connect(ctx.destination);
    o.start(t0+at); o.stop(t0+at+dur+.02);
  });
}

function PickScreen({ lpId, lps, supply, parts, mfgBarcodes, actions, onClose }) {
  const lp=lps.find(l=>l.id===lpId);
  const [sound,setSound]=useState(soundsOn);
  useEffect(()=>{   // phones need a tap before audio can play: unlock on the first touch / key
    const unlock=()=>scanAudio();
    window.addEventListener("pointerdown",unlock); window.addEventListener("keydown",unlock);
    return ()=>{ window.removeEventListener("pointerdown",unlock); window.removeEventListener("keydown",unlock); };
  },[]);
  const [items,setItems]=useState(lp?.items||[]);
  useEffect(()=>{ if(lp) setItems(lp.items||[]); },[lp]);
  const [code,setCode]=useState("");
  const [qty,setQty]=useState(1);
  const [cam,setCam]=useState(false);
  const [show,setShow]=useState("remaining");
  const [msg,setMsg]=useState(null);       // {ok, text}
  const [busy,setBusy]=useState(false);
  const inputRef=useRef(null);
  const itemsRef=useRef(items); itemsRef.current=items;
  const busyRef=useRef(false);
  useEffect(()=>{ const prev=document.body.style.overflow; document.body.style.overflow="hidden"; return ()=>{ document.body.style.overflow=prev; }; },[]);

  const bigBtn=(x={})=>({minWidth:52,minHeight:48,padding:"0 12px",borderRadius:8,border:`1.5px solid ${C.border}`,background:C.white,fontSize:15,fontWeight:800,cursor:"pointer",color:C.navy,...x});
  const shell=(body)=><div style={{position:"fixed",inset:0,zIndex:1500,background:C.offWhite,display:"flex",flexDirection:"column"}}>{body}</div>;

  if(!lp) return shell(<div style={{padding:24,textAlign:"center"}}>
    <div style={{fontWeight:700,marginBottom:12}}>License plate {lpId} was not found.</div>
    <Btn onClick={onClose}>Close</Btn></div>);

  const pickedOf=it=>it.picked||0;
  const rows=items.map((it,idx)=>({it,idx,p:parts.find(x=>x.id===it.partId)}));
  const pickRows=rows.filter(r=>isWarehouseLine(r.it))
    .sort((a,b)=>binSortKey(a.p?.location).localeCompare(binSortKey(b.p?.location))||a.idx-b.idx);   // no bin yet → packing-list order
  const otherRows=rows.filter(r=>!isWarehouseLine(r.it));
  const {picked:totalPicked,qty:totalQty}=lpPickProgress(items);
  const remaining=pickRows.filter(r=>pickedOf(r.it)<r.it.qty);
  const shown=show==="remaining"?remaining:pickRows;
  const canPick=lpIsPrep(lp.status)&&(lp.type||"Outbound")==="Outbound";
  const avail=lpAvailability({...lp,items},lps,parts,supply);

  function feedback(ok,text,tone){
    setMsg({ok,text});
    scanTone(tone||(ok?"good":"bad"));
    if(!ok&&navigator.vibrate) navigator.vibrate([200,80,200]);
  }
  function refocus(){ if(!isTouch()) inputRef.current?.focus(); }   // keeps a USB/Bluetooth scanner typing into the box

  async function doPick(partId,n,lineIdx=null){
    if(busyRef.current) return; busyRef.current=true; setBusy(true);
    const before=itemsRef.current;
    try{
      const next=await actions.pickLpItem(lp.id,before,partId,n,lineIdx);
      setItems(next);
      const p=parts.find(x=>x.id===partId);
      const ch=next.find((x,k)=>(x.picked||0)!==(before[k]?.picked||0));
      const allDone=lpPickProgress(next); const lineDone=ch&&(ch.picked||0)>=ch.qty;
      feedback(true,`${p?.description||partId}: ${ch?.picked??"?"} of ${ch?.qty??"?"} picked${allDone.qty&&allDone.picked>=allDone.qty?" · ✅ License plate fully picked":""}`,lineDone?"done":"good");
    }catch(e){ feedback(false,e.message||String(e)); }
    busyRef.current=false; setBusy(false); refocus();
  }
  async function doUndo(partId,lineIdx){
    if(busyRef.current) return; busyRef.current=true; setBusy(true);
    try{
      const next=await actions.unpickLpItem(lp.id,itemsRef.current,partId,1,lineIdx);
      setItems(next);
      feedback(true,`Returned 1 × ${partId} to inventory.`,"info");
    }catch(e){ feedback(false,e.message||String(e)); }
    busyRef.current=false; setBusy(false); refocus();
  }
  function onCode(raw){
    const c=(raw||"").trim(); if(!c) return;
    if(c.toUpperCase()===lp.id.toUpperCase()){ feedback(true,"That is this license plate. Now scan a part.","info"); return; }
    const r=resolvePartOnLp(parts,mfgBarcodes,itemsRef.current,c);
    if(r&&r.ambiguous){ feedback(false,`"${c}" matches ${r.ambiguous.map(p=>p.id).join(" and ")}. Scan the CT- label instead.`); return; }
    if(!r){ feedback(false,`Unknown barcode "${c}".`); return; }
    const lines=itemsRef.current.filter(i=>i.partId===r);
    if(!lines.length){ feedback(false,`${r} is not on this license plate. Nothing changed.`); return; }
    if(!lines.some(isWarehouseLine)){ feedback(false,`${r} ships direct from the supplier. It is not picked here.`); return; }
    if(!lines.some(i=>isWarehouseLine(i)&&pickedOf(i)<i.qty)){ feedback(false,`${r} is already fully picked.`); return; }
    doPick(r,Math.max(1,+qty||1));
  }

  return shell(<>
    {/* Header */}
    <div style={{background:C.navy,borderBottom:`4px solid ${C.amber}`,color:"#fff",padding:"10px 14px"}}>
      <div style={{maxWidth:720,margin:"0 auto"}}>
        <div style={{display:"flex",alignItems:"center",gap:10}}>
          <button onClick={onClose} aria-label="Close picking" style={bigBtn({background:"transparent",color:"#fff",border:"1.5px solid rgba(255,255,255,.35)",fontSize:22})}>‹</button>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontSize:10,fontWeight:700,color:C.amber,letterSpacing:2,textTransform:"uppercase"}}>Picking</div>
            <div style={{fontFamily:"monospace",fontSize:18,fontWeight:800}}>{lp.id}</div>
            <div style={{fontSize:12,color:"#C9D3DE",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{lp.destination}{lp.po_number?` · PO ${lp.po_number}`:""}</div>
            {avail.shipDate&&<div style={{fontSize:12,color:avail.shipDate<todayISO()?"#FF9AA8":"#C9D3DE",fontWeight:700}}>Ship {fmtShort(avail.shipDate)}{avail.shipDate<todayISO()?" · past due":""}</div>}
          </div>
          <button onClick={()=>{ const v=!sound; setSound(v); try{ localStorage.setItem(SOUND_PREF,v?"1":"0"); }catch(_){} if(v){ scanAudio(); setTimeout(()=>scanTone("good"),30); } }}
            aria-label={sound?"Scan sounds on":"Scan sounds off"} title={sound?"Scan sounds on (tap to mute)":"Scan sounds off (tap to turn on)"}
            style={bigBtn({background:"transparent",color:"#fff",border:"1.5px solid rgba(255,255,255,.35)",fontSize:20,minWidth:48})}>{sound?"🔊":"🔇"}</button>
          <div style={{textAlign:"right"}}>
            <div style={{fontFamily:"monospace",fontSize:22,fontWeight:800,color:C.amber}}>{totalPicked}/{totalQty}</div>
            <div style={{fontSize:10,color:"#C9D3DE"}}>picked</div>
          </div>
        </div>
        <div style={{background:"rgba(255,255,255,.15)",height:8,borderRadius:4,marginTop:8,overflow:"hidden"}}>
          <div style={{height:"100%",width:`${totalQty?totalPicked/totalQty*100:0}%`,background:totalQty>0&&totalPicked>=totalQty?"#2e9d5b":C.amber,transition:"width .3s"}}/>
        </div>
      </div>
    </div>

    {/* Body */}
    <div style={{flex:1,overflowY:"auto",WebkitOverflowScrolling:"touch"}}>
      <div style={{maxWidth:720,margin:"0 auto",padding:14,display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:12,boxSizing:"border-box"}}>
        {!canPick
          ? <div style={{background:C.warnBg,border:`1.5px solid ${C.warnBdr}`,borderRadius:8,padding:14,fontSize:14,color:C.warnText}}>
              This license plate is <b>{lp.status}</b>{(lp.type||"Outbound")!=="Outbound"?` (${lp.type})`:""}. Only Open or Picking outbound license plates can be picked.
            </div>
          : <>
            {/* Scan bar */}
            <div style={{background:C.white,border:`1.5px solid ${C.amber}`,borderRadius:10,padding:12,display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:10,...(cam?{}:{position:"sticky",top:0,zIndex:2,boxShadow:"0 4px 12px rgba(28,43,58,.08)"})}}>
              <div style={{display:"flex",gap:8,alignItems:"stretch"}}>
                <input ref={inputRef} autoFocus={!isTouch()} value={code} onChange={e=>setCode(e.target.value)}
                  onKeyDown={e=>{ if(e.key==="Enter"&&code.trim()){ onCode(code); setCode(""); } }}
                  placeholder="Scan or type part #" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                  style={{...inputStyle,flex:1,fontFamily:"monospace",fontSize:16,minHeight:48}}/>
                <input type="number" inputMode="numeric" min="1" value={qty} onChange={e=>setQty(e.target.value)} aria-label="Quantity per scan"
                  style={{...inputStyle,width:64,minHeight:48,fontSize:16,textAlign:"center",fontFamily:"monospace"}}/>
                <button onClick={()=>setCam(v=>!v)} aria-label="Camera" style={bigBtn({background:cam?C.navy:C.white,color:cam?"#fff":C.navy})}>📷</button>
              </div>
              <div style={{fontSize:11,color:C.textLight}}>Each scan picks <b>{Math.max(1,+qty||1)}</b>. Works with the phone camera or a USB/Bluetooth scanner.</div>
              {cam&&<CameraScanner onScan={onCode} onClose={()=>setCam(false)} hint="Hold on the part label. Move away and back to scan the same part again."/>}
              {msg&&<div role="status" style={{borderRadius:8,padding:"12px 14px",fontSize:15,fontWeight:700,background:msg.ok?C.greenBg:C.redLight,color:msg.ok?C.greenText:C.red,border:`1.5px solid ${msg.ok?C.greenBdr:C.redBorder}`}}>{msg.ok?"✓ ":"⚠ "}{msg.text}</div>}
            </div>

            {avail.summary.partial+avail.summary.out+avail.summary.covered>0&&<div style={{background:avail.summary.out?C.redLight:C.warnBg,border:`1.5px solid ${avail.summary.out?C.redBorder:C.warnBdr}`,borderRadius:10,padding:"10px 12px",fontSize:13}}>
              <StockSummary summary={avail.summary}/>
              <div style={{fontSize:11,color:C.textMid,marginTop:4}}>Pick what's on the shelf. {avail.summary.covered?"⏳ lines arrive on order before the ship date. ":""}{avail.summary.partial+avail.summary.out?"Short lines can ship short or wait for an order (Purchasing tab).":""}</div>
            </div>}

            {/* Filter */}
            <div style={{display:"flex",gap:8}}>
              {[["remaining",`Remaining (${remaining.length})`],["all",`All lines (${pickRows.length})`]].map(([k,l])=>
                <button key={k} onClick={()=>setShow(k)} style={bigBtn({flex:1,minHeight:44,fontSize:13,background:show===k?C.navy:C.white,color:show===k?"#fff":C.navy,border:`1.5px solid ${C.navy}`})}>{l}</button>)}
            </div>

            {pickRows.length>0&&remaining.length===0&&<div style={{background:C.greenBg,border:`1.5px solid ${C.greenBdr}`,borderRadius:10,padding:14,display:"grid",gap:10}}>
              <div style={{fontWeight:800,fontSize:15,color:C.greenText}}>✅ Every warehouse line is picked.</div>
              <div style={{fontSize:13,color:C.textMid}}>Close this screen and mark the license plate Shipped from the License Plates tab.</div>
              <Btn variant="navy" onClick={onClose} style={{justifyContent:"center",minHeight:48}}>Done</Btn>
            </div>}
            {pickRows.length===0&&<div style={{textAlign:"center",padding:24,color:C.textLight}}>This license plate has no warehouse lines to pick.</div>}

            {/* Lines, in bin order */}
            {shown.map(({it,idx,p})=>{
              const done=pickedOf(it)>=it.qty, left=it.qty-pickedOf(it);
              return <div key={idx} style={{background:done?"#F1FAF4":C.white,border:`2px solid ${done?"#6FBF8E":C.border}`,borderRadius:10,padding:12,display:"grid",gap:10}}>
                <div style={{display:"flex",gap:12,alignItems:"flex-start"}}>
                  <div style={{flexShrink:0,minWidth:64,textAlign:"center",background:C.navy,color:C.amber,borderRadius:8,padding:"6px 8px",fontFamily:"monospace",fontWeight:800,fontSize:14}}>
                    <div style={{fontSize:9,color:"#C9D3DE",letterSpacing:1}}>BIN</div>{isMovePending(p)?"📦 STAGING":(p?.location||"—")}
                  </div>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontWeight:800,fontSize:15,color:C.navy}}>{p?.description||it.description||"—"}</div>
                    <div style={{fontFamily:"monospace",fontSize:12,color:C.amber,fontWeight:700}}>{it.partId} <LegacyNote p={p}/></div>
                    {(it.list||it.box)&&<div style={{fontSize:12,color:C.textMid}}>📋 {it.list}{it.box&&it.box!==it.list?` · ${it.box}`:""}</div>}
                  </div>
                  {p?.image_url&&<img src={p.image_url} alt="" style={{width:56,height:56,objectFit:"cover",borderRadius:6,border:`1px solid ${C.border}`,flexShrink:0}}/>}
                </div>
                <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                  <div style={{flex:"1 1 90px",fontFamily:"monospace",fontSize:22,fontWeight:800,color:done?C.greenText:C.navy}}>
                    {pickedOf(it)}<span style={{fontSize:14,color:C.textLight}}> / {it.qty} {p?.uom||""}</span>
                    {!done&&<StockStatusLine a={avail.byIdx.get(idx)} uom={p?.uom||""}/>}
                  </div>
                  <button disabled={busy||pickedOf(it)<=0} onClick={()=>doUndo(it.partId,idx)} style={bigBtn({opacity:pickedOf(it)<=0?.4:1})}>↩ Undo</button>
                  <button disabled={busy||done} onClick={()=>doPick(it.partId,1,idx)} style={bigBtn({opacity:done?.4:1})}>+1</button>
                  {left>1&&<button disabled={busy} onClick={()=>doPick(it.partId,left,idx)} style={bigBtn({background:C.navy,color:"#fff",border:"none"})}>All {left}</button>}
                </div>
              </div>;
            })}

            {otherRows.length>0&&<div style={{fontSize:12,color:C.textMid,background:C.white,border:`1px dashed ${C.border}`,borderRadius:8,padding:"10px 12px"}}>
              <b>Not picked from the warehouse ({otherRows.length}):</b> {otherRows.map(r=>`${r.it.partId}${r.it.source==="direct"?" (ships direct)":r.it.source==="fabricator"?" (fabricator stock)":" (no stock line)"}`).join(", ")}
            </div>}
          </>}
      </div>
    </div>
  </>);
}

function ScanTab({ orders, parts, suppliers, lps, mfgBarcodes, actions, replenByPart, purchaseOrders, poLines, onOpenLabels }) {
  const [mode,setMode]=useState(null);
  const [result,setResult]=useState(null);
  const [notFound,setNotFound]=useState("");
  const [receiveQty,setReceiveQty]=useState(1);
  const [lastScanned,setLastScanned]=useState("");
  const [pickLpId,setPickLpId]=useState(null);
  const [lpMsg,setLpMsg]=useState("");
  const [toast,setToast]=useState("");
  const [saving,setSaving]=useState(false);

  function showToast(msg){setToast(msg);setTimeout(()=>setToast(""),3000);}

  const [choices,setChoices]=useState(null); // {code, list}
  function handleLpScan(code){
    const t=(code||"").trim().toUpperCase();
    setLpMsg("");
    if(!t) return;
    const lp=lps.find(l=>l.id.toUpperCase()===t);
    if(lp){
      if(!lpIsPrep(lp.status)||(lp.type||"Outbound")!=="Outbound"){ setLpMsg(`${lp.id} is ${lp.status}${(lp.type||"Outbound")!=="Outbound"?` (${lp.type})`:""}. Only Open or Picking outbound license plates can be picked.`); return; }
      setPickLpId(lp.id); return;
    }
    if(findPartsByCode(parts,t).length||mfgBarcodes.some(m=>m.barcode.toUpperCase()===t)){ setLpMsg("That is a part barcode. Scan the license plate label first, or choose the license plate below."); return; }
    setLpMsg(`No license plate found for ${t}.`);
  }
  function handleScan(code){
    if(mode==="pick"){ handleLpScan(code); return; }
    setNotFound(""); setChoices(null);
    const t=code.trim().toUpperCase();
    setLastScanned(code.trim());
    const cands=findPartsByCode(parts,t);
    if(cands.length>1){ setChoices({code:code.trim(),list:cands}); return; }
    let part=cands[0]||null;
    if(!part){
      const mfgMatch=mfgBarcodes.find(m=>m.barcode.toUpperCase()===t);
      if(mfgMatch) part=parts.find(p=>p.id===mfgMatch.part_id);
    }
    applyScan(t,part);
  }
  function applyScan(t,part){
    setChoices(null);
    if(mode==="lookup"||mode==="receive"||mode==="count"){
      if(part) setResult({type:"part",data:part});
      else setNotFound(t);
    }
  }

  async function applyReceive(choice,queueLbl){
    if(!result||result.type!=="part")return;
    const live=parts.find(p=>p.id===result.data.id);
    setSaving(true);
    try{
      if(choice?.po) await actions.receivePoLine(choice.po,choice.line,+receiveQty);
      else await actions.receiveWithoutPo(live.id,+receiveQty,choice||{});
      let q="";
      if(queueLbl){
        try{ await actions.queueItemLabels(live.id,+receiveQty,choice?.po?"po_receive":"receive_no_po",choice?.po?.id||null); q=" · 🏷️ labels queued"; }
        catch(e){ q=` · ⚠ labels not queued: ${e.message||e}`; }
      }
      showToast(`✅ Received ${receiveQty} ${live.uom} of ${live.id}${choice?.po?` on ${reqLabel(choice.po)}`:" (no requisition)"}${q}`);
      setResult(null);setReceiveQty(1);setLastScanned("");
    }catch(e){ showToast(`⚠ Not saved: ${e.message||e}`); }
    setSaving(false);
  }


  function reset(){setMode(null);setResult(null);setNotFound("");setLpMsg("");setPickLpId(null);}

  const modes=[
    {id:"lookup",icon:"🔍",label:"Look Up Part",desc:"Scan a SKU to view part details & stock level"},
    {id:"receive",icon:"📥",label:"Receive Stock",desc:"Scan a part, pick its open requisition, confirm the quantity"},
    {id:"count",icon:"🔢",label:"Count Stock",desc:"Scan a part and enter how many are on the shelf"},
    {id:"pick",icon:"📤",label:"Pick a License Plate",desc:"Scan the LP label, then pick its parts into the container"},
  ];

  return (
    <div style={{maxWidth:560,margin:"0 auto"}}>
      {toast&&<div style={{position:"fixed",top:16,left:"50%",transform:"translateX(-50%)",background:C.navy,color:"#fff",borderRadius:8,padding:"10px 20px",fontSize:13,fontWeight:700,zIndex:2000,boxShadow:"0 8px 24px rgba(0,0,0,.3)",border:`2px solid ${C.amber}`}}>{toast}</div>}

      {!mode&&<div>
        <div style={{textAlign:"center",marginBottom:24}}>
          <div style={{display:"flex",justifyContent:"center",marginBottom:16}}>
            <svg width="90" height="160" viewBox="0 0 90 160" fill="none">
              <rect x="4" y="2" width="82" height="156" rx="14" fill={C.navy}/>
              <rect x="8" y="16" width="74" height="128" rx="6" fill="#0D1520"/>
              <rect x="10" y="18" width="70" height="124" rx="5" fill="#111D2B"/>
              <rect x="30" y="6" width="30" height="8" rx="4" fill="#0D1520"/>
              <rect x="86" y="48" width="4" height="20" rx="2" fill={C.navyLight}/>
              <rect x="0" y="44" width="4" height="14" rx="2" fill={C.navyLight}/>
              <rect x="0" y="62" width="4" height="14" rx="2" fill={C.navyLight}/>
              <rect x="33" y="134" width="24" height="3" rx="1.5" fill="#2C3E50"/>
              <rect x="22" y="42" width="46" height="76" rx="4" fill="#0A1628"/>
              <path d="M28 52 L28 48 L32 48" stroke={C.amber} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
              <path d="M58 48 L62 48 L62 52" stroke={C.amber} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
              <path d="M28 108 L28 112 L32 112" stroke={C.amber} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
              <path d="M58 112 L62 112 L62 108" stroke={C.amber} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
              <rect x="28" y="66" width="2" height="28" rx="1" fill="#4A90D9" opacity="0.6"/>
              <rect x="32" y="66" width="4" height="28" rx="1" fill="#4A90D9" opacity="0.6"/>
              <rect x="38" y="66" width="2" height="28" rx="1" fill="#4A90D9" opacity="0.6"/>
              <rect x="42" y="66" width="3" height="28" rx="1" fill="#4A90D9" opacity="0.6"/>
              <rect x="47" y="66" width="2" height="28" rx="1" fill="#4A90D9" opacity="0.6"/>
              <rect x="51" y="66" width="4" height="28" rx="1" fill="#4A90D9" opacity="0.6"/>
              <rect x="57" y="66" width="2" height="28" rx="1" fill="#4A90D9" opacity="0.6"/>
              <rect x="61" y="66" width="3" height="28" rx="1" fill="#4A90D9" opacity="0.6"/>
              <circle cx="68" cy="10" r="3" fill="#0D1520" stroke="#2C3E50" strokeWidth="1"/>
            </svg>
          </div>
          <div style={{fontSize:18,fontWeight:800,color:C.navy,marginBottom:4}}>Barcode Scanner</div>
          <div style={{fontSize:13,color:C.textMid}}>Select a scanning mode to begin</div>
          <div style={{display:"inline-flex",alignItems:"center",gap:6,marginTop:8,background:C.greenBg,border:`1px solid ${C.greenBdr}`,borderRadius:20,padding:"4px 12px",fontSize:11,color:C.greenText,fontWeight:700}}>🟢 Live — connected to Supabase</div>
        </div>
        <div style={{display:"grid",gap:12}}>
          {modes.map(m=>(
            <button key={m.id} onClick={()=>setMode(m.id)} style={{background:C.white,border:`2px solid ${C.border}`,borderRadius:10,padding:"18px 20px",display:"flex",alignItems:"center",gap:16,cursor:"pointer",textAlign:"left",transition:"border-color .15s"}}
              onMouseEnter={e=>{e.currentTarget.style.borderColor=C.amber;}}
              onMouseLeave={e=>{e.currentTarget.style.borderColor=C.border;}}>
              <div style={{fontSize:32,flexShrink:0}}>{m.icon}</div>
              <div><div style={{fontSize:15,fontWeight:800,color:C.navy}}>{m.label}</div><div style={{fontSize:12,color:C.textMid,marginTop:2}}>{m.desc}</div></div>
              <div style={{marginLeft:"auto",fontSize:18,color:C.textLight}}>›</div>
            </button>
          ))}
        </div>
        <div style={{marginTop:20,background:C.warnBg,border:`1px solid ${C.warnBdr}`,borderRadius:8,padding:"12px 16px",fontSize:12,color:C.warnText}}>
          <strong>iPhone tip:</strong> When prompted tap <em>Allow</em> for camera access.
        </div>
      </div>}

      {mode&&<div style={{display:"flex",alignItems:"center",gap:12,marginBottom:20}}>
        <button onClick={reset} style={{background:"none",border:"none",cursor:"pointer",fontSize:20,color:C.textMid,padding:0}}>‹</button>
        <div><div style={{fontSize:16,fontWeight:800,color:C.navy}}>{modes.find(m2=>m2.id===mode)?.label}</div>
          <div style={{fontSize:12,color:C.textMid}}>{modes.find(m2=>m2.id===mode)?.desc}</div></div>
      </div>}

      {mode==="lookup"&&!result&&<div style={{display:"flex",flexDirection:"column",gap:12}}>
        <CameraScanner onScan={handleScan} onClose={reset} hint="Point at any CT-#### barcode"/>
        <div style={{textAlign:"center",color:C.textLight,fontSize:12}}>— or enter manually —</div>
        <ManualEntry onSubmit={handleScan}/>
        {choices&&<PartChooser code={choices.code} choices={choices.list} onPick={p=>applyScan(choices.code.toUpperCase(),p)} onCancel={()=>setChoices(null)}/>}
        {notFound&&<div style={{background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.red}}>❌ No part found for <strong>{notFound}</strong></div>}
      </div>}
      {mode==="lookup"&&result?.type==="part"&&<LookupResult lps={lps} actions={actions} onOpenLabels={onOpenLabels} replenByPart={replenByPart} result={result} parts={parts} suppliers={suppliers} onClear={()=>setResult(null)}/>}

      {mode==="receive"&&!result&&<div style={{display:"flex",flexDirection:"column",gap:12}}>
        <CameraScanner onScan={handleScan} onClose={reset} hint="Point at the part barcode to receive stock"/>
        <div style={{textAlign:"center",color:C.textLight,fontSize:12}}>— or enter manually —</div>
        <ManualEntry onSubmit={handleScan}/>
        {choices&&<PartChooser code={choices.code} choices={choices.list} onPick={p=>applyScan(choices.code.toUpperCase(),p)} onCancel={()=>setChoices(null)}/>}
        {notFound&&<div style={{background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.red}}>❌ No part found for <strong>{notFound}</strong></div>}
      </div>}
      {mode==="count"&&!result&&<div style={{display:"flex",flexDirection:"column",gap:12}}>
        <CameraScanner onScan={handleScan} onClose={reset} hint="Point at the part or bin label to count"/>
        <div style={{textAlign:"center",color:C.textLight,fontSize:12}}>— or enter manually —</div>
        <ManualEntry onSubmit={handleScan}/>
        {choices&&<PartChooser code={choices.code} choices={choices.list} onPick={p=>applyScan(choices.code.toUpperCase(),p)} onCancel={()=>setChoices(null)}/>}
        {notFound&&<div style={{background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.red}}>❌ No part found for <strong>{notFound}</strong></div>}
      </div>}
      {mode==="count"&&result?.type==="part"&&(()=>{ const live=parts.find(x=>x.id===result.data.id)||result.data; return <div style={{display:"grid",gap:12}}>
        <div style={{background:C.white,border:`2px solid ${C.amber}`,borderRadius:8,padding:14}}>
          <div style={{fontFamily:"monospace",fontSize:13,color:C.amber,fontWeight:700}}>{live.id} <LegacyNote p={live}/></div>
          <div style={{fontWeight:700,fontSize:15,color:C.navy,marginTop:2}}>{live.description}</div>
        </div>
        <StockCountForm key={live.id} part={live} actions={actions} onCancel={()=>setResult(null)}
          onDone={r=>{ showToast(r.delta===0?`✅ ${live.id} count confirmed: ${r.counted}`:`✅ ${live.id}: ${r.before} → ${r.counted} (${r.delta>0?"+":""}${r.delta})`); setResult(null); }}/>
      </div>; })()}
      {mode==="receive"&&result?.type==="part"&&<ReceiveResult purchaseOrders={purchaseOrders} poLines={poLines} result={result} parts={parts} suppliers={suppliers} mfgBarcodes={mfgBarcodes} lastScanned={lastScanned} receiveQty={receiveQty} setReceiveQty={setReceiveQty} saving={saving} onBack={()=>setResult(null)} onConfirm={applyReceive}/>}

      {mode==="pick"&&<div style={{display:"grid",gap:12}}>
        {!pickLpId&&<CameraScanner onScan={handleScan} onClose={reset} hint="Point at the license plate barcode (LP-…)"/>}
        <div style={{textAlign:"center",color:C.textLight,fontSize:12}}>— or enter manually —</div>
        <ManualEntry onSubmit={handleScan}/>
        {lpMsg&&<div style={{background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.red}}>⚠ {lpMsg}</div>}
        {(()=>{
          const open=lps.filter(l=>lpIsPrep(l.status)&&(l.type||"Outbound")==="Outbound");
          return <div style={{display:"grid",gap:8}}>
            <SectionTitle>Ready to pick ({open.length})</SectionTitle>
            {open.length===0&&<div style={{textAlign:"center",padding:16,color:C.textLight,fontSize:13}}>No pending outbound license plates. Create one from an order first.</div>}
            {open.map(l=>{ const pr=lpPickProgress(l.items); const pct=pr.qty?pr.picked/pr.qty:0;
              return <button key={l.id} onClick={()=>setPickLpId(l.id)} style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:10,padding:"12px 14px",textAlign:"left",cursor:"pointer",display:"grid",gap:6,minHeight:56}}>
                <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"baseline"}}>
                  <span style={{fontFamily:"monospace",fontWeight:800,fontSize:14,color:C.navy}}>{l.id}</span>
                  <span style={{fontFamily:"monospace",fontWeight:800,fontSize:14,color:pr.qty&&pr.picked>=pr.qty?C.greenText:C.amber}}>{pr.picked}/{pr.qty}</span>
                </div>
                <div style={{fontSize:12,color:C.textMid}}>{l.destination}{l.po_number?` · PO ${l.po_number}`:""}{pr.direct?` · ${pr.direct} direct-ship open`:""}</div>
                <div style={{background:C.border,height:6,borderRadius:3,overflow:"hidden"}}><div style={{height:"100%",width:`${pct*100}%`,background:pct>=1?C.greenText:C.amber}}/></div>
              </button>; })}
          </div>;
        })()}
        {pickLpId&&<PickScreen lpId={pickLpId} lps={lps} supply={{orders,purchaseOrders,poLines}} parts={parts} mfgBarcodes={mfgBarcodes} actions={actions} onClose={()=>setPickLpId(null)}/>}
      </div>}
    </div>
  );
}

// ─── Parts Tab ────────────────────────────────────────────────────────────────
// ─── Bin location moves ───────────────────────────────────────────────────────
// A part has one home location (R#-S#-B## or FL-##). Moving it is two steps:
// pull it from the bin → "Move pending" (set aside, location cleared) → place it in
// a new bin, put it back, or make it inactive. "Place now" does both steps at once.
const LOC_RE=/^(R\d+-S[1-6]-B\d{2}|FL-\d{2})$/;
const BASE_RACKS=["R1","R2","R3"];   // add "R4" here when the 4th rack arrives
const RACK_NAMES={R1:"Rack 1 · Common",R2:"Rack 2 · Ton / Double Ton",R3:"Rack 3 · 150",FL:"Floor"};
const isMovePending=p=>!!p?.move_pending_at;
const locText=p=>p?.location||(isMovePending(p)?"📦 Staging":"—");
function openPicksFor(partId,lps){
  return (lps||[]).filter(l=>lpIsPrep(l.status)&&(l.items||[]).some(i=>i.partId===partId&&!isOffsiteLine(i)&&(i.picked||0)<i.qty));
}
function MovePendingNote({ p }){
  if(!isMovePending(p)) return null;
  const d=new Date(p.move_pending_at);
  return <div style={{display:"flex",gap:8,alignItems:"flex-start",padding:"10px 14px",borderRadius:7,background:C.warnBg,border:`1.5px solid ${C.warnBdr}`,color:C.warnText,fontSize:13}}>
    <span style={{fontSize:16}}>⏳</span>
    <span><b>In staging</b>: pulled{p.move_from?<> from <code>{p.move_from}</code></>:""} and set aside {d.toLocaleDateString()}{p.move_pending_by?` by ${p.move_pending_by}`:""}. Place it in a new bin or make it inactive.</span>
  </div>;
}

function LocationPicker({ value, onChange, parts, selfId }){
  const racks=useMemo(()=>{
    const s=new Set(BASE_RACKS);
    parts.forEach(p=>{ const m=/^(R\d+)-/.exec(p.location||""); if(m) s.add(m[1]); });
    return [...s].sort((a,b)=>+a.slice(1)-+b.slice(1));
  },[parts]);
  const m=/^(R\d+)-(S\d)-(B\d{2})$/.exec(value||"")||[];
  const fl=/^FL-(\d{2})$/.exec(value||"");
  const [rack,setRack]=useState(fl?"FL":(m[1]||""));
  const [shelf,setShelf]=useState(m[2]||"");
  const [bin,setBin]=useState(m[3]||"");
  const [spot,setSpot]=useState(fl?`FL-${fl[1]}`:"");
  const emit=(r,s,b,f)=>onChange(r==="FL"?(f||""):(r&&s&&b?`${r}-${s}-${b}`:""));
  const occupants=value?parts.filter(p=>p.id!==selfId&&p.location===value):[];
  const pick={...inputStyle,width:"100%",padding:"9px 8px",fontSize:15,minHeight:44};
  return <div style={{display:"grid",gap:10}}>
    <div style={{display:"grid",gridTemplateColumns:rack==="FL"?"1fr 1fr":"1.4fr 1fr 1fr",gap:8}}>
      <Field label="Rack"><select value={rack} style={pick} onChange={e=>{ const r=e.target.value; setRack(r); emit(r,shelf,bin,spot); }}>
        <option value="">Choose…</option>
        {racks.map(r=><option key={r} value={r}>{RACK_NAMES[r]||`Rack ${r.slice(1)}`}</option>)}
        <option value="FL">Floor</option>
      </select></Field>
      {rack==="FL"
        ? <Field label="Floor spot"><select value={spot} style={pick} onChange={e=>{ setSpot(e.target.value); emit("FL","","",e.target.value); }}>
            <option value="">Choose…</option>
            {Array.from({length:20},(_,i)=>`FL-${String(i+1).padStart(2,"0")}`).map(f=><option key={f} value={f}>{f}</option>)}
          </select></Field>
        : <>
          <Field label="Shelf"><select value={shelf} style={pick} onChange={e=>{ setShelf(e.target.value); emit(rack,e.target.value,bin,spot); }}>
            <option value="">—</option>
            {["S1","S2","S3","S4","S5","S6"].map(s=><option key={s} value={s}>{s}{s==="S1"?" (top)":s==="S6"?" (bottom)":""}</option>)}
          </select></Field>
          <Field label="Bin"><select value={bin} style={pick} onChange={e=>{ setBin(e.target.value); emit(rack,shelf,e.target.value,spot); }}>
            <option value="">—</option>
            {["B01","B02","B03","B04","B05","B06"].map(b=><option key={b} value={b}>{b}</option>)}
          </select></Field>
        </>}
    </div>
    {value&&<div style={{fontSize:13,color:C.textMid}}>New location: <code style={{fontSize:15,fontWeight:800,color:C.navy}}>{value}</code></div>}
    {occupants.length>0&&<div style={{padding:"10px 14px",borderRadius:7,background:C.warnBg,border:`1px solid ${C.warnBdr}`,color:C.warnText,fontSize:13}}>
      Already in <code>{value}</code>: {occupants.map(p=><div key={p.id} style={{marginTop:3}}><code>{p.id}</code> {p.description}</div>)}
      <div style={{fontSize:11,marginTop:4}}>Sharing a bin is OK. Make sure it's on purpose.</div>
    </div>}
  </div>;
}

function MovePartModal({ part, parts, lps, actions, onClose, onOpenLabels }){
  const live=parts.find(p=>p.id===part.id)||part;
  const pending=isMovePending(live);
  const [to,setTo]=useState("");
  const [count,setCount]=useState("");
  const [busy,setBusy]=useState(false);
  const [err,setErr]=useState("");
  const [done,setDone]=useState(null);   // {text, placed}
  const picks=openPicksFor(live.id,lps);
  const from=live.location||live.move_from||"";
  const validTo=LOC_RE.test(to)&&to!==live.location;

  async function run(fn,doneState){
    setBusy(true); setErr("");
    try{ await fn(); setDone(doneState); }catch(e){ setErr(e.message||String(e)); }
    setBusy(false);
  }
  async function countIfNeeded(){
    if(count==="") return;
    const n=Math.round(+count);
    if(!Number.isFinite(n)||n<0) throw new Error("Enter a valid count, or leave it blank.");
    if(n!==(+live.stock||0)) await actions.countStock(live.id,n,{reason:"Move count",note:`Counted while moving from ${from||"—"}`});
  }
  const place=()=>run(async()=>{ await countIfNeeded(); await actions.movePart(live.id,{to}); },{placed:true,text:`${live.id} is now in ${to}.`});
  const setAside=()=>run(async()=>{ await countIfNeeded(); await actions.movePart(live.id,{pending:true}); },{placed:false,text:`${live.id} is in staging. Its bin label${from?` (${from})`:""} is no longer valid — take it off the bin.`});
  const putBack=()=>run(()=>actions.movePart(live.id,{to:live.move_from}),{placed:true,text:`${live.id} is back in ${live.move_from}.`});
  async function makeInactive(){
    const r=window.prompt("Reason for marking this part inactive:","Obsolete per TGO"); if(r===null) return;
    await run(()=>actions.movePart(live.id,{inactiveReason:r.trim()||"Inactive"}),{placed:false,text:`${live.id} is now inactive and off the staging list.`});
  }

  const box={background:C.offWhite,border:`1px solid ${C.border}`,borderRadius:7,padding:14};
  return <Modal title={`📍 Move ${live.id}`} width={540} onClose={()=>!busy&&onClose()}>
    {done?<div style={{display:"grid",gap:14}}>
      <div style={{padding:"12px 14px",borderRadius:7,background:C.greenBg,border:`1px solid ${C.greenBdr}`,color:C.greenText,fontSize:14,fontWeight:600}}>✅ {done.text}</div>
      {done.placed&&<div style={{fontSize:13,color:C.textMid}}>Its bin label is flagged for reprint. Print it, put it on the new bin and throw away the old label.</div>}
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",flexWrap:"wrap"}}>
        {done.placed&&onOpenLabels&&<Btn variant="outline" onClick={()=>{ onClose(); onOpenLabels(); }}>🖨️ Go to Labels</Btn>}
        <Btn variant="navy" onClick={onClose}>Done</Btn>
      </div>
    </div>
    :<div style={{display:"grid",gap:14}}>
      <div>
        <div style={{fontWeight:800,fontSize:15,color:C.navy}}>{live.description}</div>
        <div style={{fontSize:13,color:C.textMid,marginTop:4}}>On hand: <b>{live.stock??0} {live.uom||"EA"}</b>{!pending&&<> · Now in <code style={{fontWeight:700,color:C.navy}}>{live.location||"no location"}</code></>}</div>
      </div>
      <MovePendingNote p={live}/>
      {picks.length>0&&<div style={{padding:"10px 14px",borderRadius:7,background:C.redLight,border:`1px solid ${C.redBorder}`,color:C.red,fontSize:13}}>
        ⚠ This part is still to be picked on {picks.map(l=>l.id).join(", ")}. Printed pick lists show the old bin — reprint them after the move.
      </div>}
      {!pending&&<div style={box}>
        <Field label={`Count while you're there (optional) — app shows ${live.stock??0}`}>
          <input type="number" inputMode="numeric" min="0" value={count} onChange={e=>setCount(e.target.value)} placeholder="Leave blank to skip" style={{...inputStyle,width:"100%",fontSize:16}}/>
        </Field>
        {count!==""&&+count!==(+live.stock||0)&&<div style={{fontSize:12,color:C.warnText,marginTop:6}}>Stock will be adjusted {live.stock??0} → {Math.round(+count)} (reason: Move count).</div>}
      </div>}
      <div style={box}>
        <div style={{fontSize:12,fontWeight:800,color:C.navy,textTransform:"uppercase",letterSpacing:.6,marginBottom:10}}>{pending?"Place in":"New location"}</div>
        <LocationPicker value={to} onChange={setTo} parts={parts} selfId={live.id}/>
        {to&&to===live.location&&<div style={{fontSize:12,color:C.textLight,marginTop:6}}>That's where it is now.</div>}
      </div>
      {err&&<div style={{padding:"10px 14px",borderRadius:7,background:C.redLight,border:`1px solid ${C.redBorder}`,color:C.red,fontSize:13}}>⚠ {err}</div>}
      <div style={{display:"flex",gap:8,flexWrap:"wrap",justifyContent:"flex-end"}}>
        {pending
          ? <>
            <Btn variant="danger" onClick={makeInactive} disabled={busy}>Make inactive</Btn>
            {live.move_from&&<Btn variant="outline" onClick={putBack} disabled={busy}>↩ Put back in {live.move_from}</Btn>}
            <Btn variant="navy" onClick={place} disabled={busy||!validTo}>{busy?"Saving…":"📍 Place here"}</Btn>
          </>
          : <>
            <Btn variant="outline" onClick={setAside} disabled={busy}>📦 Send to staging</Btn>
            <Btn variant="navy" onClick={place} disabled={busy||!validTo}>{busy?"Saving…":"📍 Place now"}</Btn>
          </>}
      </div>
      {!pending&&<div style={{fontSize:12,color:C.textLight}}>
        <b>Place now</b> when the new spot is ready. <b>Send to staging</b> when it isn't yet — the part stays on the staging list until it's placed or made inactive.
      </div>}
    </div>}
  </Modal>;
}

// Staging: parts pulled from their bin and set aside until they get a new home.
// Shown at the top of Parts Catalog, with the active parts that have no bin at all.
const needsHome=p=>isActive(p)&&!p.atFab&&!p.directFrom&&!isMovePending(p)&&!String(p.location||"").trim();   // fabricator-stock and drop-ship parts never get a bin
const ago=t=>{ const d=Math.floor((Date.now()-new Date(t))/86400000); return d<=0?"today":d===1?"1 day":`${d} days`; };

function BulkResult({ res }){
  if(!res) return null;
  return <div style={{display:"grid",gap:8}}>
    {res.ok.length>0&&<div style={{padding:"12px 14px",borderRadius:7,background:C.greenBg,border:`1px solid ${C.greenBdr}`,color:C.greenText,fontSize:14,fontWeight:600}}>✅ {res.text}</div>}
    {res.failed.length>0&&<div style={{padding:"10px 14px",borderRadius:7,background:C.redLight,border:`1px solid ${C.redBorder}`,color:C.red,fontSize:13}}>
      ⚠ {res.failed.length} not moved:{res.failed.map(f=><div key={f.id}><code>{f.id}</code> {f.error}</div>)}
    </div>}
  </div>;
}

// Pull a whole bin, shelf or rack into staging in one step (e.g. before re-laying out a rack).
function BulkStageModal({ parts, lps, actions, onClose }){
  const racks=useMemo(()=>{
    const s=new Set(BASE_RACKS);
    parts.forEach(p=>{ const m=/^(R\d+)-/.exec(p.location||""); if(m) s.add(m[1]); });
    return [...s].sort((a,b)=>+a.slice(1)-+b.slice(1));
  },[parts]);
  const [rack,setRack]=useState("");
  const [shelf,setShelf]=useState("");
  const [bin,setBin]=useState("");
  const prefix=rack==="FL"?"FL-":rack?[rack,shelf,shelf&&bin].filter(Boolean).join("-"):"";
  const inArea=useMemo(()=>!prefix?[]:parts.filter(p=>isActive(p)&&!isMovePending(p)&&String(p.location||"").startsWith(rack==="FL"?"FL-":prefix+(bin?"":"-")))
    .sort((a,b)=>String(a.location).localeCompare(String(b.location))||a.id.localeCompare(b.id)),[parts,prefix,rack,bin]);
  const [off,setOff]=useState({});   // ids unticked
  const chosen=inArea.filter(p=>!off[p.id]);
  const onPicks=chosen.filter(p=>openPicksFor(p.id,lps).length>0);
  const [busy,setBusy]=useState(false);
  const [res,setRes]=useState(null);
  const pick={...inputStyle,width:"100%",padding:"9px 8px",fontSize:15,minHeight:44};
  async function go(){
    setBusy(true);
    const r=await actions.movePartsBulk(chosen.map(p=>p.id),{pending:true});
    setRes({...r,text:`${r.ok.length} part${r.ok.length===1?"":"s"} sent to staging. Take the old labels off ${prefix==="FL-"?"those floor spots":prefix}.`});
    setBusy(false);
  }
  return <Modal title="📦 Send to staging" width={580} onClose={()=>!busy&&onClose()}>
    {res?<div style={{display:"grid",gap:14}}><BulkResult res={res}/><div style={{display:"flex",justifyContent:"flex-end"}}><Btn variant="navy" onClick={onClose}>Done</Btn></div></div>
    :<div style={{display:"grid",gap:14}}>
      <div style={{fontSize:13,color:C.textMid}}>Pick a rack, shelf or single bin. Everything in it goes to staging and stays on the staging list until it's placed in a new bin.</div>
      <div style={{display:"grid",gridTemplateColumns:rack==="FL"?"1fr":"1.4fr 1fr 1fr",gap:8}}>
        <Field label="Rack"><select value={rack} style={pick} onChange={e=>{ setRack(e.target.value); setShelf(""); setBin(""); setOff({}); }}>
          <option value="">Choose…</option>
          {racks.map(r=><option key={r} value={r}>{RACK_NAMES[r]||`Rack ${r.slice(1)}`}</option>)}
          <option value="FL">Floor (all spots)</option>
        </select></Field>
        {rack&&rack!=="FL"&&<>
          <Field label="Shelf"><select value={shelf} style={pick} onChange={e=>{ setShelf(e.target.value); setBin(""); setOff({}); }}>
            <option value="">All shelves</option>
            {["S1","S2","S3","S4","S5","S6"].map(x=><option key={x} value={x}>{x}</option>)}
          </select></Field>
          <Field label="Bin"><select value={bin} style={pick} disabled={!shelf} onChange={e=>{ setBin(e.target.value); setOff({}); }}>
            <option value="">All bins</option>
            {["B01","B02","B03","B04","B05","B06"].map(x=><option key={x} value={x}>{x}</option>)}
          </select></Field>
        </>}
      </div>
      {prefix&&(inArea.length===0
        ? <div style={{fontSize:13,color:C.textLight}}>No active parts are in {prefix==="FL-"?"floor spots":prefix} right now.</div>
        : <div style={{border:`1px solid ${C.border}`,borderRadius:7,maxHeight:320,overflowY:"auto"}}>
            {inArea.map(p=><label key={p.id} style={{display:"flex",gap:10,alignItems:"center",padding:"8px 12px",borderBottom:`1px solid ${C.border}`,cursor:"pointer",fontSize:13}}>
              <input type="checkbox" checked={!off[p.id]} onChange={e=>setOff(o=>({...o,[p.id]:!e.target.checked}))} style={{width:18,height:18}}/>
              <code style={{color:C.navy,fontWeight:700,minWidth:84}}>{p.location}</code>
              <span style={{flex:1,minWidth:0}}><code>{p.id}</code> {p.description}</span>
              <span style={{color:C.textLight,flexShrink:0}}>{p.stock??0} {p.uom||"EA"}</span>
            </label>)}
          </div>)}
      {onPicks.length>0&&<div style={{padding:"10px 14px",borderRadius:7,background:C.redLight,border:`1px solid ${C.redBorder}`,color:C.red,fontSize:13}}>
        ⚠ {onPicks.map(p=>p.id).join(", ")} {onPicks.length===1?"is":"are"} still to be picked on an open LP. Pick lists will show STAGING until {onPicks.length===1?"it's":"they're"} placed.
      </div>}
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
        <Btn variant="outline" onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn variant="navy" onClick={go} disabled={busy||!chosen.length}>{busy?"Moving…":`📦 Send ${chosen.length} to staging`}</Btn>
      </div>
    </div>}
  </Modal>;
}

// Place several staged (or never-binned) parts in one bin.
function BulkPlaceModal({ list, parts, actions, onClose }){
  const [to,setTo]=useState("");
  const [busy,setBusy]=useState(false);
  const [res,setRes]=useState(null);
  async function go(){
    setBusy(true);
    const r=await actions.movePartsBulk(list.map(p=>p.id),{to});
    setRes({...r,text:`${r.ok.length} part${r.ok.length===1?"":"s"} placed in ${to}. Their bin labels are flagged for reprint.`});
    setBusy(false);
  }
  return <Modal title={`📍 Place ${list.length} part${list.length===1?"":"s"}`} width={560} onClose={()=>!busy&&onClose()}>
    {res?<div style={{display:"grid",gap:14}}><BulkResult res={res}/>
      {res.ok.length>0&&<div style={{fontSize:12,color:C.textLight}}>Prints on {binLabelStockName()} (change it on the Bin Labels tab).</div>}
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",flexWrap:"wrap"}}>
        {res.ok.length>0&&<Btn variant="outline" onClick={()=>printBinLabelsBatch(parts.filter(p=>res.ok.includes(p.id)),actions)}>🖨️ Print {res.ok.length} bin label{res.ok.length===1?"":"s"}</Btn>}
        <Btn variant="navy" onClick={onClose}>Done</Btn>
      </div></div>
    :<div style={{display:"grid",gap:14}}>
      <div style={{fontSize:13,color:C.textMid,display:"grid",gap:3}}>{list.map(p=><div key={p.id}><code style={{color:C.navy,fontWeight:700}}>{p.id}</code> {p.description}</div>)}</div>
      <div style={{background:C.offWhite,border:`1px solid ${C.border}`,borderRadius:7,padding:14}}>
        <div style={{fontSize:12,fontWeight:800,color:C.navy,textTransform:"uppercase",letterSpacing:.6,marginBottom:10}}>Place all in</div>
        <LocationPicker value={to} onChange={setTo} parts={parts} selfId={null}/>
      </div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
        <Btn variant="outline" onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn variant="navy" onClick={go} disabled={busy||!LOC_RE.test(to)}>{busy?"Saving…":`📍 Place ${list.length} here`}</Btn>
      </div>
    </div>}
  </Modal>;
}

function StagingPanel({ parts, lps, actions, labelPrintedAt, onOpen }){
  const staged=parts.filter(p=>isMovePending(p)&&isActive(p)).sort((a,b)=>String(a.move_pending_at).localeCompare(String(b.move_pending_at)));
  const homeless=parts.filter(needsHome).sort((a,b)=>a.id.localeCompare(b.id));
  const [sel,setSel]=useState({});
  const [showHomeless,setShowHomeless]=useState(false);
  const [staging,setStaging]=useState(false);
  const [placing,setPlacing]=useState(null);
  const chosen=[...staged,...homeless].filter(p=>sel[p.id]);
  const row=(p,sub)=><div key={p.id} style={{display:"flex",alignItems:"center",gap:10,background:C.white,border:`1px solid ${C.border}`,borderRadius:6,padding:"8px 10px"}}>
    <input type="checkbox" checked={!!sel[p.id]} onChange={e=>setSel(s=>({...s,[p.id]:e.target.checked}))} style={{width:18,height:18,flexShrink:0}}/>
    <div style={{flex:1,minWidth:0}}>
      <div style={{fontSize:13,fontWeight:700,color:C.navy}}><code>{p.id}</code> {p.description}</div>
      <div style={{fontSize:11,color:C.textLight}}>{sub}</div>
    </div>
    <Btn variant="navy" onClick={()=>onOpen(p)} style={{padding:"6px 12px",fontSize:12,flexShrink:0}}>📍 Place</Btn>
  </div>;
  const old=p=>Date.now()-new Date(p.move_pending_at)>7*86400000;
  const newLabels=partsNeedingNewLabels(parts,labelPrintedAt);
  const printNew=()=>{ if(window.confirm(`Print ${newLabels.length} bin label${newLabels.length===1?"":"s"} in rack order on ${binLabelStockName()}?\n\n${newLabels.map(p=>`${p.location}  ${p.id}`).join("\n")}`)) printBinLabelsBatch(newLabels,actions); };
  return <div style={{background:staged.length?C.warnBg:C.offWhite,border:`1.5px solid ${staged.length?C.warnBdr:C.border}`,borderRadius:8,padding:14,marginBottom:16}}>
    <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:staged.length||showHomeless?10:0}}>
      <div style={{flex:1,minWidth:200,fontSize:13,fontWeight:800,color:staged.length?C.warnText:C.navy}}>
        📦 Staging ({staged.length}){staged.length?" — set aside, waiting for a new bin":" — nothing set aside"}
        {homeless.length>0&&<button onClick={()=>setShowHomeless(v=>!v)} style={{marginLeft:10,border:"none",background:"none",color:C.warnText,textDecoration:"underline",cursor:"pointer",fontSize:12,fontWeight:700}}>
          {showHomeless?"Hide":"Show"} {homeless.length} with no bin
        </button>}
      </div>
      {chosen.length>0&&<Btn variant="navy" onClick={()=>setPlacing(chosen)} style={{padding:"6px 12px",fontSize:12}}>📍 Place {chosen.length} selected…</Btn>}
      {newLabels.length>0&&<Btn variant="outline" onClick={printNew} style={{padding:"6px 12px",fontSize:12}} title="Parts in a bin whose label changed since it was last printed (on any computer)">🖨️ Print {newLabels.length} new bin label{newLabels.length===1?"":"s"}</Btn>}
      <Btn variant="outline" onClick={()=>setStaging(true)} style={{padding:"6px 12px",fontSize:12}}>📦 Send a bin / shelf / rack to staging</Btn>
    </div>
    {staged.length>0&&<div style={{display:"grid",gap:6}}>
      {staged.map(p=>row(p,<>{p.move_from?`was ${p.move_from} · `:""}{p.stock??0} {p.uom||"EA"} · in staging {ago(p.move_pending_at)}{old(p)&&<b style={{color:C.red}}> · over a week, still needs a home</b>}</>))}
    </div>}
    {showHomeless&&homeless.length>0&&<div style={{marginTop:staged.length?12:0}}>
      <div style={{fontSize:12,fontWeight:800,color:C.textMid,marginBottom:6}}>No bin assigned ({homeless.length}) — active parts that were never given a location</div>
      <div style={{display:"grid",gap:6}}>{homeless.map(p=>row(p,<>{p.category||"—"} · {p.stock??0} {p.uom||"EA"}</>))}</div>
    </div>}
    {staging&&<BulkStageModal parts={parts} lps={lps} actions={actions} onClose={()=>setStaging(false)}/>}
    {placing&&<BulkPlaceModal list={placing} parts={parts} actions={actions} onClose={()=>{ setPlacing(null); setSel({}); }}/>}
  </div>;
}

function PartsTab({ labelPrintedAt, parts, suppliers, mfgBarcodes, supplierStock, actions, replenByPart, lps, onOpenLabels, partFocus, onPartFocusDone }) {
  const [movePartOf,setMovePartOf]=useState(null);
  const [search,setSearch]=useState("");
  const [filter,setFilter]=useState("All");
  const [showAdd,setShowAdd]=useState(false);
  const [showImport,setShowImport]=useState(false);
  const [viewPart,setViewPart]=useState(null);
  const [focusMsg,setFocusMsg]=useState("");
  // Opened from a bin label QR code (#part=…): show that part's detail popup once the parts have loaded.
  useEffect(()=>{
    if(!partFocus||!parts.length) return;
    const p=findPartByCode(parts,partFocus.id);
    if(p){ setViewPart(p); setFocusMsg(""); }
    else setFocusMsg(`No part matches "${partFocus.id}" from the scanned label.`);
    onPartFocusDone&&onPartFocusDone();
  },[partFocus,parts.length]);
  const [form,setForm]=useState({newPartNo:"",legacyPartNo:"",description:"",category:"Containment",uom:"EA",location:"",minStock:"",stock:""});
  const [saving,setSaving]=useState(false);
  const [showInactive,setShowInactive]=useState(false);
  const inactiveCount=parts.filter(p=>!isActive(p)).length;
  const cats=["All",...Array.from(new Set(parts.map(p=>p.category)))];
  const [shipsFrom,setShipsFrom]=useState("all");   // all | warehouse | fabricator | fab:<id> | direct
  const fromOk=p=>shipsFrom==="all"?true:shipsFrom==="warehouse"?!p.atFab&&!p.directFrom:shipsFrom==="fabricator"?p.atFab:shipsFrom==="direct"?!!p.directFrom
    :shipsFrom.startsWith("fab:")?(p.fabStock||[]).some(r=>r.fabricator_id===shipsFrom.slice(4)&&r.qty>0):true;
  const filtered=parts.filter(p=>(showInactive||isActive(p))&&(filter==="All"||p.category===filter)&&fromOk(p)&&partMatchesSearch(p,search));
  const fabList=(actions.allFabricators||[]).filter(f=>f.active);
  async function addPart(){if(!form.description||!form.newPartNo.trim())return;setSaving(true);try{await actions.addPart(form);setForm({newPartNo:"",legacyPartNo:"",description:"",category:"Containment",uom:"EA",location:"",minStock:"",stock:""});setShowAdd(false);}catch(e){alert(e.message);}setSaving(false);}
  const sc=p=>stockStatus(p,replenByPart?.get(p.id)).color;
  const sl=p=>stockStatus(p,replenByPart?.get(p.id)).label;
  return <div>
    {focusMsg&&<div style={{background:C.warnBg||"#FFF4E5",border:`1px solid ${C.border}`,borderRadius:7,padding:"10px 14px",marginBottom:12,fontSize:13,display:"flex",justifyContent:"space-between",gap:12}}><span>⚠ {focusMsg}</span><button onClick={()=>setFocusMsg("")} style={{border:"none",background:"none",cursor:"pointer",fontSize:16}}>×</button></div>}
    <div style={{display:"flex",gap:10,marginBottom:18,flexWrap:"wrap",alignItems:"center"}}>
      <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search part no., old no. or description…" style={{...inputStyle,flex:1,minWidth:180}}/>
      <select value={filter} onChange={e=>setFilter(e.target.value)} style={inputStyle}>{cats.map(c=><option key={c}>{c}</option>)}</select>
      <select value={shipsFrom} onChange={e=>setShipsFrom(e.target.value)} style={inputStyle} title="Where parts ship from">
        <option value="all">Ships from: anywhere</option><option value="warehouse">TGO warehouse</option><option value="fabricator">🏭 Fabricator stock (all)</option>
        {fabList.map(f=><option key={f.id} value={`fab:${f.id}`}>🏭 Held at {f.name}</option>)}
        <option value="direct">🚚 Drop-ship from supplier</option>
      </select>
      {inactiveCount>0&&<label style={{fontSize:12,color:C.textMid,display:"flex",alignItems:"center",gap:5,cursor:"pointer"}}><input type="checkbox" checked={showInactive} onChange={e=>setShowInactive(e.target.checked)}/>Show inactive ({inactiveCount})</label>}
      <Btn variant="outline" onClick={()=>setShowImport(true)}>📂 Import CSV</Btn>
      <Btn onClick={()=>setShowAdd(true)}>+ Add Part</Btn>
    </div>
    <StagingPanel parts={parts} lps={lps} actions={actions} labelPrintedAt={labelPrintedAt} onOpen={p=>setMovePartOf(p)}/>
    {movePartOf&&<MovePartModal part={movePartOf} parts={parts} lps={lps} actions={actions} onClose={()=>setMovePartOf(null)} onOpenLabels={onOpenLabels}/>}
    <div style={{display:"grid",gap:10}}>
      {filtered.map(p=>(
        <div key={p.id} onClick={()=>setViewPart(p)} style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:7,padding:"14px 18px",display:"flex",alignItems:"center",gap:16,cursor:"pointer",transition:"border-color .15s"}}
          onMouseEnter={e=>{e.currentTarget.style.borderColor=C.amber;}} onMouseLeave={e=>{e.currentTarget.style.borderColor=C.border;}}>
          <div style={{flexShrink:0,display:"flex",flexDirection:"column",alignItems:"center",gap:4}}>
            {p.image_url
              ? <img src={p.image_url} alt={p.id} style={{width:56,height:56,objectFit:"cover",borderRadius:6,border:`1px solid ${C.border}`}}/>
              : <div style={{width:56,height:56,borderRadius:6,border:`1.5px dashed ${C.border}`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:20,color:C.textLight}}>📷</div>
            }
            <BarcodeDisplay code={p.id}/>
          </div>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontWeight:700,fontSize:14,color:C.textDark,marginBottom:2}}>{p.description}</div>
            <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center",marginBottom:4}}><span style={{fontFamily:"monospace",fontSize:12,fontWeight:700,color:C.amber}}>{p.id}</span><InactiveTag p={p}/><LegacyNote p={p}/></div>
            <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
              <Badge color="navy">{p.category}</Badge>
              {p.atFab?<span style={{fontSize:12,color:"#1D4E89",fontWeight:700}}>🏭 {(p.fabStock||[]).filter(r=>r.qty>0).map(r=>`${r.name} ${r.qty}`).join(" · ")||"Fabricator stock, none on hand"}</span>
                :p.directFrom?<span style={{fontSize:12,color:C.amber,fontWeight:700}}>🚚 Direct from {p.directFrom}</span>
                :<span style={{fontSize:12,color:isMovePending(p)?C.warnText:C.textLight,fontWeight:isMovePending(p)?700:400}}>📍 {locText(p)}</span>}
              <span style={{fontSize:12,color:C.textLight}}>{p.suppliers?.length||0} supplier{p.suppliers?.length!==1?"s":""}</span>
            </div>
          </div>
          <div style={{textAlign:"right",flexShrink:0}}>
            <div style={{fontFamily:"monospace",fontSize:22,fontWeight:700,color:C.navy}}>{p.stock}</div>
            <div style={{fontSize:11,color:C.textLight,marginBottom:4}}>{p.uom} on hand</div>
            <Badge color={sc(p)}>{sl(p)}</Badge>
          </div>
        </div>
      ))}
      {filtered.length===0&&<div style={{textAlign:"center",padding:48,color:C.textLight}}>No parts found.</div>}
    </div>
    {showAdd&&<Modal title="Add New Part" onClose={()=>setShowAdd(false)} confirmClose={form.newPartNo||form.description?"Discard this new part?":null}>
      <div style={{display:"grid",gap:14}}>
        <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
          <Input label="New part number (required)" value={form.newPartNo} onChange={e=>setForm(f=>({...f,newPartNo:e.target.value}))} placeholder="e.g. 5100 → CT-5100"/>
          <Input label="Old part number (optional)" value={form.legacyPartNo} onChange={e=>setForm(f=>({...f,legacyPartNo:e.target.value}))} placeholder="e.g. 2100"/>
        </div>
        <Input label="Description" value={form.description} onChange={e=>setForm(f=>({...f,description:e.target.value}))} placeholder="e.g. HDPE Containment Body"/>
        <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
          <Sel label="Category" value={form.category} onChange={e=>setForm(f=>({...f,category:e.target.value}))}>{["Containment","Seals & Gaskets","Valves","Instrumentation","Filtration","Hardware","Special Order","Other"].map(c=><option key={c}>{c}</option>)}</Sel>
          <Sel label="UOM" value={form.uom} onChange={e=>setForm(f=>({...f,uom:e.target.value}))}>{["EA","LB","FT","M","L","KG","PKG"].map(u=><option key={u}>{u}</option>)}</Sel>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
          <Input label="Stock Qty" type="number" value={form.stock} onChange={e=>setForm(f=>({...f,stock:e.target.value}))}/>
          <Input label="Min Stock" type="number" value={form.minStock} onChange={e=>setForm(f=>({...f,minStock:e.target.value}))}/>
        </div>
        <Input label="Location" value={form.location} onChange={e=>setForm(f=>({...f,location:e.target.value}))} placeholder="e.g. A-01-03"/>
        <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:6}}>
          <Btn variant="outline" onClick={()=>setShowAdd(false)}>Cancel</Btn>
          <Btn onClick={addPart} disabled={saving}>{saving?"Saving…":"Create Part"}</Btn>
        </div>
      </div>
    </Modal>}
    {viewPart&&<PartDetailModal lps={lps} onOpenLabels={onOpenLabels} replenByPart={replenByPart} part={viewPart} suppliers={suppliers} parts={parts} mfgBarcodes={mfgBarcodes} supplierStock={supplierStock} actions={actions} onClose={()=>setViewPart(null)}/>}
    {showImport&&<CsvImportModal type="parts" actions={actions} existingRecords={parts} onClose={()=>setShowImport(false)}/>}
  </div>;
}

function PartDetailModal({ part, suppliers, parts, mfgBarcodes, supplierStock, actions, onClose, replenByPart, lps, onOpenLabels }) {
  const [moving,setMoving]=useState(false);
  const live=parts.find(x=>x.id===part.id)||part;
  const [descDraft,setDescDraft]=useState(null);   // null = not editing
  const [descErr,setDescErr]=useState("");
  const descChanged=descDraft!=null&&descDraft.trim()!==(live.description||"");
  async function saveDesc(){
    if(saving||!descDraft.trim()) return;
    setSaving(true); setDescErr("");
    try{ await actions.updatePartDescription(live.id,descDraft); setDescDraft(null); }
    catch(e){ setDescErr("Could not save: "+(e.message||e)); }
    setSaving(false);
  }
  const partMfgBarcodes=mfgBarcodes.filter(m=>m.part_id===live.id);
  const partSupplierStock=supplierStock.filter(s=>s.part_id===live.id);
  const [addSupForm,setAddSupForm]=useState({supplierId:"",mfgPartNo:"",leadDays:"",unitCost:""});
  const [addBcForm,setAddBcForm]=useState({barcode:"",supplierId:"",description:""});
  const [editStock,setEditStock]=useState(false);
  const [counting,setCounting]=useState(false);
  const [adjReason,setAdjReason]=useState("Correction");
  const [adjNote,setAdjNote]=useState("");
  const [supQtys,setSupQtys]=useState({});
  const [saving,setSaving]=useState(false);
  const [scanningBc,setScanningBc]=useState(false);
  const [uploading,setUploading]=useState(false);
  const imgInputRef=useRef(null);

  // Initialize qty inputs from existing supplier_stock when opening adjust panel
  function openAdjust(){
    const init={};
    (live.suppliers||[]).forEach(s=>{
      const existing=partSupplierStock.find(r=>r.supplier_id===s.supplierId);
      init[s.supplierId]=existing?existing.qty:0;
    });
    setSupQtys(init);
    setEditStock(true);
  }

  async function applySupplierAdj(){
    if(!Object.keys(supQtys).length) return;
    setSaving(true);
    const adjustments=Object.entries(supQtys).map(([supplierId,qty])=>({supplierId,qty:+qty||0}));
    if((adjReason==="Other"||adjReason==="Correction")&&!adjNote.trim()){ alert("Add a note saying why."); setSaving(false); return; }
    await actions.adjustSupplierStock(live.id, adjustments, {reason:adjReason, note:adjNote.trim()});
    setAdjNote("");
    setSaving(false);
    setEditStock(false);
  }

  const [supErr,setSupErr]=useState("");
  async function addSup(){
    if(!addSupForm.supplierId){ setSupErr("Choose a supplier first."); return; }
    setSaving(true); setSupErr("");
    try{ await actions.linkSupplier(live.id,addSupForm); setAddSupForm({supplierId:"",mfgPartNo:"",leadDays:"",unitCost:"",shipsDirect:false}); }
    catch(e){ setSupErr("Could not save: "+(e.message||e)); }
    setSaving(false);
  }
  async function removeSup(sid){setSaving(true);await actions.unlinkSupplier(live.id,sid);setSaving(false);}
  async function addBc(){if(!addBcForm.barcode)return;setSaving(true);try{await actions.addMfgBarcode(live.id,addBcForm.supplierId||null,addBcForm.barcode,addBcForm.description);}catch(e){alert("Barcode already exists: "+addBcForm.barcode);}setSaving(false);setAddBcForm({barcode:"",supplierId:"",description:""});setScanningBc(false);}
  async function deleteBc(id){setSaving(true);await actions.deleteMfgBarcode(id);setSaving(false);}
  const avail=suppliers.filter(s=>!live.suppliers?.find(x=>x.supplierId===s.id));
  const st=stockStatus(live,replenByPart?.get(live.id));

  async function handleImageUpload(e){
    const file=e.target.files?.[0];
    if(!file)return;
    setUploading(true);
    try{ await actions.uploadPartImage(live.id,file); }
    catch(err){ alert("Upload failed: "+err.message); }
    setUploading(false);
    e.target.value="";
  }

  return <Modal title={live.id} onClose={onClose} confirmClose={descChanged?"Discard the description change?":null}>
    <div style={{display:"grid",gap:20}}>
      <div style={{display:"flex",flexDirection:"column",alignItems:"center",padding:"14px 0",background:C.offWhite,borderRadius:6,gap:10}}>
        {/* Part image */}
        {live.image_url
          ? <div style={{position:"relative"}}>
              <img src={live.image_url} alt={live.id} style={{width:180,height:140,objectFit:"cover",borderRadius:8,border:`1.5px solid ${C.border}`}}/>
              <button onClick={async()=>{if(window.confirm("Remove image?")){ setUploading(true); await actions.removePartImage(live.id); setUploading(false);}}}
                style={{position:"absolute",top:-8,right:-8,background:C.red,color:"#fff",border:"none",borderRadius:"50%",width:22,height:22,cursor:"pointer",fontSize:12,display:"flex",alignItems:"center",justifyContent:"center"}}>✕</button>
            </div>
          : <div onClick={()=>imgInputRef.current?.click()}
              style={{width:180,height:140,borderRadius:8,border:`2px dashed ${C.border}`,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:6,cursor:"pointer",background:C.white}}>
              <span style={{fontSize:32}}>📷</span>
              <span style={{fontSize:11,color:C.textLight}}>Tap to add photo</span>
            </div>
        }
        <input ref={imgInputRef} type="file" accept="image/*" capture="environment" style={{display:"none"}} onChange={handleImageUpload}/>
        <div style={{display:"flex",gap:8}}>
          <Btn variant="outline" style={{padding:"5px 12px",fontSize:11}} onClick={()=>imgInputRef.current?.click()} disabled={uploading}>
            {uploading?"Uploading…":(live.image_url?"🔄 Replace Photo":"📷 Add Photo")}
          </Btn>
          <Btn variant="outline" style={{padding:"5px 12px",fontSize:11}} onClick={()=>{
            const imgTag=live.image_url?`<img src="${live.image_url}" style="width:100%;max-height:160px;object-fit:contain;border-radius:6px;margin-bottom:8px;"/>` : "";
            const w=window.open("","_blank");
            w.document.write(`<!DOCTYPE html><html><head><title>${live.id}</title>
              <script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.5/dist/JsBarcode.all.min.js"><\/script>
              <style>body{font-family:Arial,sans-serif;padding:20px;display:flex;justify-content:center;}
              .label{border:1.5px solid #E0E3E7;border-radius:8px;padding:16px;width:300px;text-align:center;}
              .bar{width:4px;height:20px;background:#F5A623;border-radius:2px;display:inline-block;margin-right:6px;vertical-align:middle;}
              p{margin:4px 0;font-size:12px;color:#1C2B3A;}
              .meta{font-size:10px;color:#8A9BB0;margin-top:8px;}</style></head>
              <body onload="window.print()"><div class="label">
              <div><span class="bar"></span><strong style="font-size:10px;text-transform:uppercase;letter-spacing:1px;color:#1C2B3A;">ChlorTainer</strong></div>
              ${imgTag}
              <svg id="bc"></svg>
              <p><strong>${live.description}</strong></p>
              <div class="meta">${live.category} · ${live.uom} · ${live.location||"—"}</div>
              </div>
              <script>JsBarcode("#bc","${live.id}",{format:"CODE128",width:2,height:50,displayValue:true,fontSize:11,margin:4,lineColor:"#1C2B3A"});<\/script>
              </body></html>`);
            w.document.close();
          }}>🖨️ Print Label</Btn>
        </div>
        <BarcodeDisplay code={live.id} size="lg"/>
        <div style={{marginTop:6,textAlign:"center"}}><LegacyNote p={live}/></div>
      </div>
      <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",padding:"10px 14px",borderRadius:7,border:`1px solid ${isActive(live)?C.border:C.red}`,background:isActive(live)?C.white:C.redLight}}>
        {isActive(live)
          ? <span style={{fontSize:13,color:C.textMid,flex:1}}>Active part: shows on labels, pick lists and reorder.</span>
          : <span style={{fontSize:13,color:C.textDark,flex:1}}><InactiveTag p={live}/> <span style={{marginLeft:6}}>{live.inactive_reason||"Inactive"}</span><br/><span style={{fontSize:11,color:C.textLight}}>Hidden from labels, part pickers and reorder; kept for stock on hand and job history.</span></span>}
        <Btn variant="outline" style={{padding:"5px 12px",fontSize:11}} disabled={saving} onClick={async()=>{
          if(isActive(live)){ const r=window.prompt("Reason for marking this part inactive:","Obsolete per TGO"); if(r===null) return; setSaving(true); await actions.setPartActive(live.id,false,r.trim()); setSaving(false); }
          else { if(!window.confirm("Make this part active again?")) return; setSaving(true); await actions.setPartActive(live.id,true); setSaving(false); }
        }}>{isActive(live)?"Mark inactive":"Make active"}</Btn>
      </div>
      <MovePendingNote p={live}/>
      <ShipsFromControl part={live} actions={actions}/>
      {moving&&<MovePartModal part={live} parts={parts} lps={lps} actions={actions} onClose={()=>setMoving(false)} onOpenLabels={()=>{ onClose(); onOpenLabels&&onOpenLabels(); }}/>}
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
        <div style={{gridColumn:"1 / -1"}}>
          <div style={{fontSize:11,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:4}}>Description</div>
          {descDraft==null
            ? <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                <span style={{fontSize:14,fontWeight:600,color:C.textDark}}>{live.description}</span>
                <Btn variant="outline" onClick={()=>{setDescErr("");setDescDraft(live.description||"");}} style={{padding:"4px 10px",fontSize:11}}>✏️ Edit</Btn>
              </div>
            : <div style={{display:"grid",gap:8}}>
                <Input autoFocus aria-label="Description" value={descDraft} onChange={e=>setDescDraft(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")saveDesc();}} style={{width:"100%"}}/>
                <div style={{fontSize:11,color:C.textLight}}>Packing slips, labels and pick lists print this. Match the QuickBooks description.</div>
                {descErr&&<div style={{color:C.red,fontSize:12}}>⚠ {descErr}</div>}
                <div style={{display:"flex",gap:8}}>
                  <Btn variant="outline" disabled={saving} onClick={()=>setDescDraft(null)} style={{padding:"5px 12px",fontSize:12}}>Cancel</Btn>
                  <Btn disabled={saving||!descChanged||!descDraft.trim()} onClick={saveDesc} style={{padding:"5px 12px",fontSize:12}}>{saving?"Saving…":"Save"}</Btn>
                </div>
              </div>}
        </div>
        {[["Category",<Badge color="navy">{live.category}</Badge>],
          ["Location",live.atFab?<span style={{color:"#1D4E89"}}>🏭 At the fabricators</span>:live.directFrom?<span style={{color:C.amber}}>🚚 Direct from {live.directFrom}</span>:<span style={{display:"inline-flex",alignItems:"center",gap:8,flexWrap:"wrap"}}><span style={{fontFamily:"monospace",fontSize:14,color:isMovePending(live)?C.warnText:C.navy}}>{locText(live)}</span>
            {isActive(live)&&<Btn variant="outline" onClick={()=>setMoving(true)} style={{padding:"4px 10px",fontSize:11}}>📍 {isMovePending(live)?"Place":"Move"}</Btn>}</span>],["UOM",live.uom]]
          .map(([l,v])=><div key={l}><div style={{fontSize:11,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:4}}>{l}</div><div style={{fontSize:14,fontWeight:600,color:C.textDark}}>{v}</div></div>)}
      </div>
      <div style={{background:C.offWhite,borderRadius:7,padding:16,border:`1px solid ${C.border}`}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:10}}>
          <SectionTitle>Inventory</SectionTitle>
          <div style={{display:"flex",gap:6}}>
            <Btn style={{padding:"5px 12px",fontSize:12}} onClick={()=>{setEditStock(false);setCounting(true);}}>{live.atFab?"🏭 Fabricator counts":"🔢 Count"}</Btn>
            {live.suppliers?.length>0&&!live.atFab&&<Btn variant="outline" style={{padding:"5px 12px",fontSize:12}} onClick={()=>{setCounting(false);openAdjust();}}>By supplier</Btn>}
          </div>
        </div>
        {counting&&<div style={{background:C.white,border:`1.5px solid ${C.amber}`,borderRadius:7,padding:12,marginBottom:12}}>
          <StockCountForm key={live.id} part={live} actions={actions} onCancel={()=>setCounting(false)} onDone={()=>setCounting(false)}/>
        </div>}
        <div style={{display:"flex",gap:24,alignItems:"center",marginBottom:12}}>
          <div><div style={{fontFamily:"monospace",fontSize:30,fontWeight:700,color:C.navy}}>{live.stock}</div><div style={{fontSize:11,color:C.textLight}}>total on hand</div></div>
          <div><div style={{fontFamily:"monospace",fontSize:18,color:C.textMid}}>{live.minStock}</div><div style={{fontSize:11,color:C.textLight}}>minimum</div></div>
          <Badge color={st.color}>{st.label}</Badge>
        </div>
        {/* Per-supplier stock breakdown */}
        {partSupplierStock.length>0&&!editStock&&(
          <div style={{borderTop:`1px solid ${C.border}`,paddingTop:10}}>
            <div style={{fontSize:10,fontWeight:700,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:6}}>Stock by Supplier</div>
            {partSupplierStock.map((row,i)=>{
              const sup=suppliers.find(s=>s.id===row.supplier_id);
              return <div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"5px 0",borderBottom:i<partSupplierStock.length-1?`1px solid ${C.border}`:"none"}}>
                <span style={{fontSize:13,color:C.navy,fontWeight:600}}>{sup?.name||row.supplier_id}</span>
                <span style={{fontFamily:"monospace",fontSize:14,fontWeight:700,color:C.navy}}>{row.qty} <span style={{fontSize:11,color:C.textLight}}>{live.uom}</span></span>
              </div>;
            })}
          </div>
        )}
        {/* Adjust panel — per-supplier qty inputs */}
        {editStock&&(
          <div style={{borderTop:`1px solid ${C.border}`,paddingTop:12,marginTop:4}}>
            <div style={{fontSize:12,fontWeight:700,color:C.navy,marginBottom:10}}>Set quantity on hand by supplier:</div>
            {(live.suppliers||[]).map((s,i)=>{
              const sup=suppliers.find(x=>x.id===s.supplierId);
              const existing=partSupplierStock.find(r=>r.supplier_id===s.supplierId);
              return <div key={i} style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}>
                <div style={{flex:1}}>
                  <div style={{fontSize:12,fontWeight:700,color:C.navy}}>{sup?.name}</div>
                  <div style={{fontSize:10,color:C.textLight}}>{s.mfgPartNo} · ${(+s.unitCost).toFixed(2)}/{live.uom}</div>
                  {existing&&<div style={{fontSize:10,color:C.textMid}}>Current: {existing.qty} {live.uom}</div>}
                </div>
                <div style={{display:"flex",alignItems:"center",gap:6}}>
                  <button onClick={()=>setSupQtys(q=>({...q,[s.supplierId]:Math.max(0,(+q[s.supplierId]||0)-1)}))}
                    style={{width:32,height:32,borderRadius:5,border:`1px solid ${C.border}`,background:C.white,cursor:"pointer",fontSize:16}}>−</button>
                  <input type="number" min="0" value={supQtys[s.supplierId]??existing?.qty??0}
                    onChange={e=>setSupQtys(q=>({...q,[s.supplierId]:+e.target.value||0}))}
                    style={{...inputStyle,width:70,textAlign:"center",fontFamily:"monospace",fontWeight:700,fontSize:15}}/>
                  <button onClick={()=>setSupQtys(q=>({...q,[s.supplierId]:(+q[s.supplierId]||0)+1}))}
                    style={{width:32,height:32,borderRadius:5,border:`1px solid ${C.border}`,background:C.white,cursor:"pointer",fontSize:16}}>+</button>
                </div>
              </div>;
            })}
            <div style={{background:C.greenBg,border:`1px solid ${C.greenBdr}`,borderRadius:6,padding:"8px 12px",fontSize:13,color:C.greenText,marginBottom:10}}>
              New total: <strong>{Object.values(supQtys).reduce((a,b)=>a+(+b||0),0)+Math.max(0,(live.stock||0)-partSupplierStock.reduce((a,r)=>a+(r.qty||0),0))} {live.uom}</strong>
              {Math.max(0,(live.stock||0)-partSupplierStock.reduce((a,r)=>a+(r.qty||0),0))>0&&<span style={{color:C.textMid}}> (includes {Math.max(0,(live.stock||0)-partSupplierStock.reduce((a,r)=>a+(r.qty||0),0))} not tied to a supplier)</span>}
            </div>
            <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1.4fr)",gap:10,marginBottom:10}}>
              <Sel label="Reason" value={adjReason} onChange={e=>setAdjReason(e.target.value)}>{STOCK_REASONS.map(r=><option key={r}>{r}</option>)}</Sel>
              <Input label={adjReason==="Other"||adjReason==="Correction"?"Note (required)":"Note"} value={adjNote} onChange={e=>setAdjNote(e.target.value)}/>
            </div>
            <div style={{display:"flex",gap:8}}>
              <Btn variant="outline" style={{flex:1,justifyContent:"center"}} onClick={()=>setEditStock(false)}>Cancel</Btn>
              <Btn style={{flex:1,justifyContent:"center"}} disabled={saving} onClick={applySupplierAdj}>{saving?"Saving…":"✅ Apply Adjustment"}</Btn>
            </div>
          </div>
        )}
      </div>
      <div>
        <SectionTitle>Suppliers ({live.suppliers?.length||0})</SectionTitle>
        {live.suppliers?.map((s,i)=>{const sup=suppliers.find(x=>x.id===s.supplierId);return(
          <div key={i} style={{border:`1.5px solid ${C.border}`,borderRadius:7,padding:12,marginBottom:8,display:"flex",justifyContent:"space-between",alignItems:"flex-start"}}>
            <div>
              <div style={{fontWeight:700,fontSize:13,color:C.navy}}>{sup?.name||s.supplierId}</div>
              <div style={{fontFamily:"monospace",fontSize:12,color:C.textMid,marginTop:3}}>{s.mfgPartNo}</div>
              <div style={{display:"flex",gap:14,marginTop:6}}><span style={{fontSize:11,color:C.textLight}}>⏱ {s.leadDays}d lead</span><label style={{display:"inline-flex",alignItems:"center",gap:4,fontSize:11,color:s.shipsDirect?C.amber:C.textMid,fontWeight:s.shipsDirect?700:400,cursor:"pointer"}}><input type="checkbox" checked={!!s.shipsDirect} disabled={saving} onChange={async e=>{ setSaving(true); try{ await actions.setShipsDirect(live.id,e.target.checked,s.supplierId); }catch(x){ setSupErr("Could not save: "+(x.message||x)); } setSaving(false); }}/>Ships direct</label><span style={{fontSize:11,color:C.greenText,fontWeight:700}}>${(+s.unitCost).toFixed(2)} / {live.uom}</span></div>
            </div>
            <Btn variant="danger" style={{padding:"4px 10px",fontSize:11}} disabled={saving} onClick={()=>removeSup(s.supplierId)}>Remove</Btn>
          </div>
        );})}
        {avail.length>0&&<div style={{background:"#EBF2FA",border:"1px solid #9DC3E6",borderRadius:7,padding:14,marginTop:6}}>
          <div style={{fontSize:12,fontWeight:700,color:C.navy,marginBottom:10}}>+ Link Supplier</div>
          <div style={{display:"grid",gap:8}}>
            <Sel value={addSupForm.supplierId} onChange={e=>setAddSupForm(f=>({...f,supplierId:e.target.value}))}><option value="">Select supplier…</option>{avail.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</Sel>
            <Input placeholder="Mfg Part No. (optional)" value={addSupForm.mfgPartNo} onChange={e=>setAddSupForm(f=>({...f,mfgPartNo:e.target.value}))}/>
            <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:8}}>
              <Input placeholder="Lead days" type="number" value={addSupForm.leadDays} onChange={e=>setAddSupForm(f=>({...f,leadDays:e.target.value}))}/>
              <label style={{display:"flex",alignItems:"center",gap:6,fontSize:12,color:C.textMid,gridColumn:"1 / -1"}}><input type="checkbox" checked={!!addSupForm.shipsDirect} onChange={e=>setAddSupForm(f=>({...f,shipsDirect:e.target.checked}))}/> Ships direct from supplier to the fabricator (never held in TGO stock)</label>
              <Input placeholder="Unit cost $" type="number" value={addSupForm.unitCost} onChange={e=>setAddSupForm(f=>({...f,unitCost:e.target.value}))}/>
            </div>
            {supErr&&<div style={{color:C.red,fontSize:12}}>⚠ {supErr}</div>}
            <Btn disabled={saving} onClick={addSup}>{saving?"Saving…":"Add Supplier Link"}</Btn>
          </div>
        </div>}
      </div>
      <div>
        <SectionTitle>Product Barcodes ({partMfgBarcodes.length})</SectionTitle>
        {partMfgBarcodes.map((mb,i)=>{
          const sup=suppliers.find(s=>s.id===mb.supplier_id);
          return <div key={i} style={{border:`1.5px solid ${C.border}`,borderRadius:7,padding:12,marginBottom:8,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
            <div>
              <div style={{fontFamily:"monospace",fontSize:13,fontWeight:700,color:C.navy}}>{mb.barcode}</div>
              {sup&&<div style={{fontSize:12,color:C.textMid,marginTop:2}}>📦 {sup.name}</div>}
              {mb.description&&<div style={{fontSize:11,color:C.textLight,marginTop:2}}>{mb.description}</div>}
            </div>
            <Btn variant="danger" style={{padding:"4px 10px",fontSize:11}} disabled={saving} onClick={()=>deleteBc(mb.id)}>Remove</Btn>
          </div>;
        })}
        {/* Add barcode form */}
        <div style={{background:"#EBF2FA",border:"1px solid #9DC3E6",borderRadius:7,padding:14,marginTop:6}}>
          <div style={{fontSize:12,fontWeight:700,color:C.navy,marginBottom:10}}>+ Add Product Barcode</div>
          {scanningBc
            ? <div style={{marginBottom:10}}>
                <CameraScanner onScan={bc=>{setAddBcForm(f=>({...f,barcode:bc}));setScanningBc(false);}} onClose={()=>setScanningBc(false)} hint="Scan the product barcode"/>
              </div>
            : <Btn variant="outline" style={{width:"100%",justifyContent:"center",marginBottom:10}} onClick={()=>setScanningBc(true)}>📷 Scan Barcode</Btn>
          }
          <div style={{display:"grid",gap:8}}>
            <div style={{display:"flex",gap:8}}>
              <input value={addBcForm.barcode} onChange={e=>setAddBcForm(f=>({...f,barcode:e.target.value}))}
                placeholder="Barcode value" style={{...inputStyle,flex:1,fontFamily:"monospace"}}/>
            </div>
            <Sel value={addBcForm.supplierId} onChange={e=>setAddBcForm(f=>({...f,supplierId:e.target.value}))}>
              <option value="">Select supplier (optional)…</option>
              {suppliers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
            </Sel>
            <input value={addBcForm.description} onChange={e=>setAddBcForm(f=>({...f,description:e.target.value}))}
              placeholder="Description (optional)" style={inputStyle}/>
            <Btn disabled={!addBcForm.barcode||saving} onClick={addBc}>{saving?"Saving…":"Add Barcode"}</Btn>
          </div>
        </div>
      </div>
    </div>
  </Modal>;
}

// ─── CSV Import ───────────────────────────────────────────────────────────────
const CSV_TEMPLATES = {
  customers: {
    columns: ["name","contact","phone","email","address_line1","address_line2","city","state","zip"],
    required: ["name"],
    example: "Murphy Builders,John Smith,(505) 863-6274,orders@murphy.com,808 Boardman Dr,,Gallup,NM,87301",
    matchOn: "name",
  },
  parts: {
    columns: ["id","description","category","uom","stock","min_stock","location","legacy_part_no"],
    required: ["id","description"],
    example: "CT-5300,Pressure Relief Valve,Valves,EA,10,5,C-03-01,2310",
    matchOn: "id",
  },
  suppliers: {
    columns: ["id","name","contact","phone"],
    required: ["name"],
    example: "SUP-005,Grainger,orders@grainger.com,800-472-4643",
    matchOn: "name",
  },
};

function CsvImportModal({ type, actions, existingRecords, onClose }) {
  const tmpl = CSV_TEMPLATES[type];
  const [step, setStep] = useState("upload"); // upload | preview | done
  const [rows, setRows] = useState([]);
  const [errors, setErrors] = useState([]);
  const [importing, setImporting] = useState(false);
  const [results, setResults] = useState({added:0,updated:0,failed:0});
  const fileRef = useRef(null);

  function parseCSV(text) {
    const lines = text.trim().split("\n").filter(l=>l.trim());
    // Detect if first line is a header
    const firstLine = lines[0].split(",").map(s=>s.trim().toLowerCase());
    const hasHeader = tmpl.columns.some(c=>firstLine.includes(c));
    const dataLines = hasHeader ? lines.slice(1) : lines;

    const parsed = [];
    const errs = [];
    dataLines.forEach((line, i) => {
      const vals = line.split(",").map(s=>s.trim().replace(/^"|"$/g,""));
      const row = {};
      tmpl.columns.forEach((col, j) => { row[col] = vals[j] || ""; });
      // Check required
      const missing = tmpl.required.filter(r=>!row[r]);
      if (missing.length) {
        errs.push(`Row ${i+1}: missing required field(s): ${missing.join(", ")}`);
      } else {
        // Check if record exists
        const match = type==="customers"
          ? existingRecords.find(r=>sameCustomer(r,row))
          : existingRecords.find(r =>
              (r[tmpl.matchOn]||"").toLowerCase() === (row[tmpl.matchOn]||"").toLowerCase());
        row._action = match ? "update" : "add";
        row._matchId = match?.id || null;
        parsed.push(row);
      }
    });
    return { parsed, errs };
  }

  function handleFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      const { parsed, errs } = parseCSV(ev.target.result);
      setRows(parsed);
      setErrors(errs);
      setStep("preview");
    };
    reader.readAsText(file);
    e.target.value = "";
  }

  async function runImport() {
    setImporting(true);
    let added=0, updated=0, failed=0;
    for (const row of rows) {
      try {
        if (type === "customers") {
          if (row._action === "update") await actions.updateCustomer(row._matchId, row);
          else await actions.addCustomer(row);
        } else if (type === "parts") {
          const form = {...row, minStock: row.min_stock};
          if (row._action === "update") {
            await _sb.from("parts").update({description:row.description,category:row.category,uom:row.uom,stock:+row.stock||0,min_stock:+row.min_stock||0,location:row.location,...(String(row.location||"").trim()?{move_from:null,move_pending_at:null,move_pending_by:null}:{})}).eq("id",row.id);
            await logAudit("part_edit","part",row.id,{source:"csv_import"});
          } else {
            const nm=/^CT-(\w+)$/i.exec(row.id||""); const isNew=!!nm&&String(row.legacy_part_no||"")!==nm[1]; // CT-<same as old no.> = new number still pending
            await _sb.from("parts").insert({id:row.id,new_part_no:isNew?nm[1]:null,legacy_part_no:row.legacy_part_no||null,new_no_pending:!isNew,description:row.description,category:row.category,uom:row.uom||"EA",stock:+row.stock||0,min_stock:+row.min_stock||0,location:row.location});
            await logAudit("part_add","part",row.id,{source:"csv_import"});
          }
        } else if (type === "suppliers") {
          if (row._action === "update") {
            await _sb.from("suppliers").update({name:row.name,contact:row.contact,phone:row.phone}).eq("id",row._matchId);
            await logAudit("supplier_edit","supplier",row._matchId,{source:"csv_import"});
          } else {
            const id = row.id || `SUP-${String(Math.floor(Math.random()*9000)+1000)}`;
            await _sb.from("suppliers").insert({id,name:row.name,contact:row.contact,phone:row.phone});
            await logAudit("supplier_add","supplier",id,{source:"csv_import"});
          }
        }
        row._action === "update" ? updated++ : added++;
      } catch(e) { failed++; }
    }
    setResults({added,updated,failed});
    setImporting(false);
    setStep("done");
  }

  function downloadTemplate() {
    const header = tmpl.columns.join(",");
    const content = `${header}\n${tmpl.example}`;
    const blob = new Blob([content], {type:"text/csv"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `chlortainer-${type}-template.csv`;
    a.click(); URL.revokeObjectURL(url);
  }

  const typeLabel = type.charAt(0).toUpperCase()+type.slice(1);

  return <Modal title={`Import ${typeLabel} from CSV`} width={900} onClose={onClose}>
    <div style={{display:"grid",gap:16}}>

      {step==="upload"&&<>
        <div style={{background:C.offWhite,borderRadius:8,padding:16}}>
          <div style={{fontSize:13,fontWeight:700,color:C.navy,marginBottom:8}}>Required columns:</div>
          <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:12}}>
            {tmpl.columns.map(c=><span key={c} style={{background:tmpl.required.includes(c)?C.amber:"#E8EDF2",color:tmpl.required.includes(c)?C.navy:C.textMid,borderRadius:4,padding:"2px 8px",fontSize:11,fontFamily:"monospace",fontWeight:tmpl.required.includes(c)?700:400}}>{c}{tmpl.required.includes(c)?" *":""}</span>)}
          </div>
          <Btn variant="outline" style={{fontSize:12,padding:"5px 12px"}} onClick={downloadTemplate}>⬇️ Download Template CSV</Btn>
        </div>
        <input ref={fileRef} type="file" accept=".csv,text/csv" style={{display:"none"}} onChange={handleFile}/>
        <Btn style={{width:"100%",justifyContent:"center",padding:"14px"}} onClick={()=>fileRef.current?.click()}>
          📂 Choose CSV File
        </Btn>
        <p style={{fontSize:11,color:C.textLight,textAlign:"center"}}>First row can be a header or data. Existing records matched on <strong>{tmpl.matchOn}</strong> will be updated.</p>
      </>}

      {step==="preview"&&<>
        {errors.length>0&&<div style={{background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:12}}>
          <div style={{fontSize:12,fontWeight:700,color:C.red,marginBottom:6}}>⚠️ {errors.length} row(s) with errors — will be skipped:</div>
          {errors.map((e,i)=><div key={i} style={{fontSize:11,color:C.red}}>{e}</div>)}
        </div>}
        <div style={{fontSize:13,color:C.textMid}}>
          <strong>{rows.filter(r=>r._action==="add").length}</strong> to add &nbsp;·&nbsp;
          <strong>{rows.filter(r=>r._action==="update").length}</strong> to update &nbsp;·&nbsp;
          <strong>{errors.length}</strong> skipped
        </div>
        <div style={{maxHeight:280,overflowY:"auto",border:`1px solid ${C.border}`,borderRadius:6}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:11}}>
            <thead style={{background:C.navy,position:"sticky",top:0}}>
              <tr>
                <th style={{padding:"6px 10px",color:C.amber,textAlign:"left",fontWeight:700}}>Action</th>
                {tmpl.columns.slice(0,4).map(c=><th key={c} style={{padding:"6px 10px",color:"#8A9BB0",textAlign:"left"}}>{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row,i)=><tr key={i} style={{background:i%2===0?C.white:C.offWhite,borderBottom:`1px solid ${C.border}`}}>
                <td style={{padding:"5px 10px"}}><Badge color={row._action==="add"?"green":"amber"}>{row._action==="add"?"+ Add":"↻ Update"}</Badge></td>
                {tmpl.columns.slice(0,4).map(c=><td key={c} style={{padding:"5px 10px",color:C.textDark,fontFamily:c==="id"?"monospace":"sans-serif"}}>{row[c]||<span style={{color:C.textLight}}>—</span>}</td>)}
              </tr>)}
            </tbody>
          </table>
        </div>
        <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
          <Btn variant="outline" onClick={()=>setStep("upload")}>← Back</Btn>
          <Btn onClick={runImport} disabled={importing||rows.length===0}>
            {importing?`Importing…`:`✅ Import ${rows.length} Records`}
          </Btn>
        </div>
      </>}

      {step==="done"&&<>
        <div style={{textAlign:"center",padding:"20px 0"}}>
          <div style={{fontSize:48,marginBottom:12}}>✅</div>
          <div style={{fontSize:18,fontWeight:700,color:C.navy,marginBottom:8}}>Import Complete</div>
          <div style={{display:"flex",justifyContent:"center",gap:24,marginTop:12}}>
            <div style={{textAlign:"center"}}><div style={{fontFamily:"monospace",fontSize:28,fontWeight:700,color:C.greenText}}>{results.added}</div><div style={{fontSize:12,color:C.textLight}}>Added</div></div>
            <div style={{textAlign:"center"}}><div style={{fontFamily:"monospace",fontSize:28,fontWeight:700,color:C.amber}}>{results.updated}</div><div style={{fontSize:12,color:C.textLight}}>Updated</div></div>
            {results.failed>0&&<div style={{textAlign:"center"}}><div style={{fontFamily:"monospace",fontSize:28,fontWeight:700,color:C.red}}>{results.failed}</div><div style={{fontSize:12,color:C.textLight}}>Failed</div></div>}
          </div>
        </div>
        <Btn style={{width:"100%",justifyContent:"center"}} onClick={onClose}>Done</Btn>
      </>}

    </div>
  </Modal>;
}

// ─── Customers Tab ────────────────────────────────────────────────────────────
function CustomersTab({ customers, lps, actions }) {
  const [showAdd,setShowAdd]=useState(false);
  const [showImport,setShowImport]=useState(false);
  const [editCust,setEditCust]=useState(null);
  const [search,setSearch]=useState("");
  const emptyForm={name:"",contact:"",phone:"",email:"",address_line1:"",address_line2:"",city:"",state:"",zip:""};

  const filtered=customers.filter(c=>c.name.toLowerCase().includes(search.toLowerCase())||c.city?.toLowerCase().includes(search.toLowerCase()));

  return <div>
    <div style={{display:"flex",gap:10,marginBottom:18,alignItems:"center"}}>
      <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search customers…" style={{...inputStyle,flex:1}}/>
      <Btn variant="outline" onClick={()=>setShowImport(true)}>📂 Import CSV</Btn>
      <Btn onClick={()=>setShowAdd(true)}>+ Add Customer</Btn>
    </div>
    <div style={{display:"grid",gap:10}}>
      {filtered.map(c=>{
        const custLps=lps.filter(l=>l.customer_id===c.id);
        return <div key={c.id} style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:7,padding:"16px 20px"}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",flexWrap:"wrap",gap:8}}>
            <div style={{flex:1}}>
              <div style={{fontWeight:800,fontSize:15,color:C.navy,marginBottom:4}}>{c.name}</div>
              {(c.address_line1||c.city)&&<div style={{fontSize:12,color:C.textMid,marginBottom:4}}>
                {[c.address_line1,c.address_line2,c.city,c.state,c.zip].filter(Boolean).join(", ")}
              </div>}
              <div style={{display:"flex",gap:16,flexWrap:"wrap"}}>
                {c.contact&&<span style={{fontSize:12,color:C.textMid}}>👤 {c.contact}</span>}
                {c.email&&<span style={{fontSize:12,color:C.textMid}}>✉ {c.email}</span>}
                {c.phone&&<span style={{fontSize:12,color:C.textMid}}>📞 {c.phone}</span>}
              </div>
            </div>
            <div style={{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:8}}>
              <div style={{textAlign:"right"}}>
                <div style={{fontFamily:"monospace",fontSize:22,fontWeight:700,color:C.amber}}>{custLps.length}</div>
                <div style={{fontSize:11,color:C.textLight}}>shipments</div>
              </div>
              <Btn variant="outline" style={{padding:"5px 12px",fontSize:12}} onClick={()=>setEditCust(c)}>Edit</Btn>
            </div>
          </div>
          {custLps.length>0&&<div style={{marginTop:10,paddingTop:10,borderTop:`1px solid ${C.border}`,display:"flex",flexWrap:"wrap",gap:6}}>
            {custLps.slice(0,5).map(lp=><span key={lp.id} style={{background:"#EBF2FA",color:C.navy,border:"1px solid #9DC3E6",borderRadius:3,padding:"2px 8px",fontSize:11,fontFamily:"monospace"}}>{lp.id}</span>)}
            {custLps.length>5&&<span style={{fontSize:11,color:C.textLight}}>+{custLps.length-5} more</span>}
          </div>}
        </div>;
      })}
      {filtered.length===0&&<div style={{textAlign:"center",padding:48,color:C.textLight}}>No customers found.</div>}
    </div>
    {showAdd&&<CustomerModal title="Add Customer" initialForm={emptyForm} actions={actions} onClose={()=>setShowAdd(false)}/>}
    {editCust&&<CustomerModal title="Edit Customer" initialForm={editCust} customerId={editCust.id} actions={actions} onClose={()=>setEditCust(null)}/>}
    {showImport&&<CsvImportModal type="customers" actions={actions} existingRecords={customers} onClose={()=>setShowImport(false)}/>}
  </div>;
}


function CustomerModal({ title, initialForm, customerId, actions, onClose }) {
  const [form,setForm]=useState({
    name:initialForm.name||"", contact:initialForm.contact||"", phone:initialForm.phone||"",
    email:initialForm.email||"", address_line1:initialForm.address_line1||"",
    address_line2:initialForm.address_line2||"", city:initialForm.city||"",
    state:initialForm.state||"", zip:initialForm.zip||""
  });
  const [saving,setSaving]=useState(false);
  const f=k=>e=>setForm(p=>({...p,[k]:e.target.value}));

  async function save(){
    if(!form.name)return;
    setSaving(true);
    try {
      if(customerId) await actions.updateCustomer(customerId,form);
      else await actions.addCustomer(form);
      onClose();
    } catch(e){ alert(e.message); setSaving(false); }
  }

  return <Modal title={title} onClose={onClose}>
    <div style={{display:"grid",gap:14}}>
      <Input label="Company Name *" value={form.name} onChange={f("name")} placeholder="e.g. Murphy Builders"/>
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
        <Input label="Contact Name" value={form.contact} onChange={f("contact")} placeholder="Full name"/>
        <Input label="Phone" value={form.phone} onChange={f("phone")} placeholder="(555) 000-0000"/>
      </div>
      <Input label="Email" value={form.email} onChange={f("email")} placeholder="orders@company.com"/>
      <div style={{borderTop:`1px solid ${C.border}`,paddingTop:14}}>
        <SectionTitle>Ship To Address</SectionTitle>
        <div style={{display:"grid",gap:10}}>
          <Input label="Address Line 1" value={form.address_line1} onChange={f("address_line1")} placeholder="808 Boardman Dr"/>
          <Input label="Address Line 2" value={form.address_line2} onChange={f("address_line2")} placeholder="Suite 100 (optional)"/>
          <div style={{display:"grid",gridTemplateColumns:"2fr 1fr 1fr",gap:10}}>
            <Input label="City" value={form.city} onChange={f("city")} placeholder="Gallup"/>
            <Input label="State" value={form.state} onChange={f("state")} placeholder="NM"/>
            <Input label="ZIP" value={form.zip} onChange={f("zip")} placeholder="87301"/>
          </div>
        </div>
      </div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:4}}>
        <Btn variant="outline" onClick={onClose}>Cancel</Btn>
        <Btn onClick={save} disabled={!form.name||saving}>{saving?"Saving…":customerId?"Save Changes":"Add Customer"}</Btn>
      </div>
    </div>
  </Modal>;
}

// ─── Suppliers Tab ────────────────────────────────────────────────────────────
function SuppliersTab({ suppliers, parts, actions, isAdmin=false }) {
  const [showAdd,setShowAdd]=useState(false);
  const [showImport,setShowImport]=useState(false);
  const blank={name:"",contact:"",phone:"",qbo_vendor_id:""};
  const [form,setForm]=useState(blank);
  const [saving,setSaving]=useState(false);
  const [editSup,setEditSup]=useState(null);     // supplier being edited (admin)
  const [editForm,setEditForm]=useState(blank);
  const [err,setErr]=useState("");
  async function add(){if(!form.name.trim())return;setSaving(true);setErr("");
    try{await actions.addSupplier(form);setForm(blank);setShowAdd(false);}catch(e){setErr(e.message);}setSaving(false);}
  function openEdit(s){setErr("");setEditSup(s);setEditForm({name:s.name||"",contact:s.contact||"",phone:s.phone||"",qbo_vendor_id:s.qbo_vendor_id||""});}
  async function saveEdit(){setSaving(true);setErr("");
    try{await actions.updateSupplier(editSup.id,editForm);setEditSup(null);}catch(e){setErr(e.message);}setSaving(false);}
  async function remove(s,linkedCount){
    if(linkedCount>0){alert(`${s.name} is linked to ${linkedCount} part(s). Unlink those parts (or link them to the correct supplier) before deleting.`);return;}
    if(!window.confirm(`Delete supplier ${s.name} (${s.id})?\n\nThis permanently removes the supplier record and can't be undone. It will be recorded in the audit log.`)) return;
    try{await actions.deleteSupplier(s.id);}catch(e){alert(e.message);}
  }
  return <div>
    <div style={{display:"flex",justifyContent:"flex-end",gap:10,marginBottom:18}}>
      <Btn variant="outline" onClick={()=>setShowImport(true)}>📂 Import CSV</Btn>
      <Btn onClick={()=>setShowAdd(true)}>+ Add Supplier</Btn>
    </div>
    <div style={{display:"grid",gap:10}}>
      {suppliers.map(s=>{
        const linked=parts.filter(p=>p.suppliers?.find(x=>x.supplierId===s.id));
        return <div key={s.id} style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:7,padding:"16px 20px"}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",flexWrap:"wrap",gap:8}}>
            <div>
              <div style={{fontWeight:800,fontSize:15,color:C.navy}}>{s.name}</div>
              <div style={{fontFamily:"monospace",fontSize:11,color:C.textLight,marginTop:2}}>{s.id}</div>
              <div style={{display:"flex",gap:18,marginTop:8,flexWrap:"wrap"}}><span style={{fontSize:12,color:C.textMid}}>✉ {s.contact||"—"}</span><span style={{fontSize:12,color:C.textMid}}>📞 {s.phone||"—"}</span><span style={{fontSize:12,color:C.textMid}}>QBO: {s.qbo_vendor_id||<i>not linked</i>}</span></div>
            </div>
            <div style={{display:"flex",gap:12,alignItems:"flex-start"}}>
              {isAdmin&&<div style={{display:"flex",gap:6}}>
                <Btn variant="outline" style={{padding:"5px 10px",fontSize:12}} onClick={()=>openEdit(s)}>✏️ Edit</Btn>
                <Btn variant="outline" style={{padding:"5px 10px",fontSize:12,color:C.red,borderColor:C.redBorder}} onClick={()=>remove(s,linked.length)}>🗑 Delete</Btn>
              </div>}
              <div style={{textAlign:"right"}}><div style={{fontFamily:"monospace",fontSize:24,fontWeight:700,color:C.amber}}>{linked.length}</div><div style={{fontSize:11,color:C.textLight}}>linked SKUs</div></div>
            </div>
          </div>
          {linked.length>0&&<div style={{marginTop:12,paddingTop:12,borderTop:`1px solid ${C.border}`,display:"flex",flexWrap:"wrap",gap:6}}>
            {linked.map(p=><span key={p.id} style={{background:"#EBF2FA",color:C.navy,border:"1px solid #9DC3E6",borderRadius:3,padding:"2px 8px",fontSize:11,fontFamily:"monospace"}}>{p.id}</span>)}
          </div>}
        </div>;
      })}
    </div>
    {showAdd&&<Modal title="Add Supplier" onClose={()=>setShowAdd(false)}>
      <div style={{display:"grid",gap:14}}>
        <Input label="Supplier Name" value={form.name} onChange={e=>setForm(f=>({...f,name:e.target.value}))}/>
        <Input label="Contact Email" value={form.contact} onChange={e=>setForm(f=>({...f,contact:e.target.value}))}/>
        <Input label="Phone" value={form.phone} onChange={e=>setForm(f=>({...f,phone:e.target.value}))}/>
        <Input label="QBO Vendor" value={form.qbo_vendor_id} onChange={e=>setForm(f=>({...f,qbo_vendor_id:e.target.value}))} placeholder="Vendor name as it appears in QuickBooks"/>
        {err&&<div style={{color:C.red,fontSize:12}}>{err}</div>}
        <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:6}}>
          <Btn variant="outline" onClick={()=>{setShowAdd(false);setErr("");}}>Cancel</Btn>
          <Btn onClick={add} disabled={saving||!form.name.trim()}>{saving?"Saving…":"Add Supplier"}</Btn>
        </div>
      </div>
    </Modal>}
    {editSup&&<Modal title={`Edit Supplier · ${editSup.id}`} onClose={()=>setEditSup(null)}>
      <div style={{display:"grid",gap:14}}>
        <Input label="Supplier Name *" value={editForm.name} onChange={e=>setEditForm(f=>({...f,name:e.target.value}))}/>
        <Input label="Contact Email" value={editForm.contact} onChange={e=>setEditForm(f=>({...f,contact:e.target.value}))}/>
        <Input label="Phone" value={editForm.phone} onChange={e=>setEditForm(f=>({...f,phone:e.target.value}))}/>
        <Input label="QBO Vendor" value={editForm.qbo_vendor_id} onChange={e=>setEditForm(f=>({...f,qbo_vendor_id:e.target.value}))} placeholder="Vendor name as it appears in QuickBooks"/>
        {err&&<div style={{color:C.red,fontSize:12}}>{err}</div>}
        <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:6}}>
          <Btn variant="outline" onClick={()=>setEditSup(null)}>Cancel</Btn>
          <Btn onClick={saveEdit} disabled={saving||!editForm.name.trim()}>{saving?"Saving…":"Save Changes"}</Btn>
        </div>
      </div>
    </Modal>}
    {showImport&&<CsvImportModal type="suppliers" actions={actions} existingRecords={suppliers} onClose={()=>setShowImport(false)}/>}
  </div>;
}
function InventoryTab({ parts:allParts, suppliers, replen, onOpenReplenishment, mfgBarcodes, supplierStock, actions, lps, onOpenLabels, isAdmin=false, orders=[], packingLines=[], userEmail }) {
  const [exporting,setExporting]=useState(false);
  const [viewPart,setViewPart]=useState(null);
  const {byPart,result}=replen;
  // Inactive parts with stock still count as on hand; inactive at zero drop off.
  const parts=allParts.filter(p=>isActive(p)||+p.stock>0);
  const [search,setSearch]=useState("");
  const statusOf=p=>stockStatus(p,byPart.get(p.id));
  const needs=p=>{ const r=byPart.get(p.id); return !!r&&((r.order_qty||0)>0||r.flags.some(f=>f==="expedite_open_po"||f==="shortage_but_do_not_reorder")); };
  const counts={needs:parts.filter(needs).length, out:parts.filter(p=>!(p.stock>0)).length, all:parts.length};
  const [filter,setFilter]=useState(counts.needs>0?"needs":"all");
  const rank={red:0,amber:1,blue:2,gray:3,green:4};
  const view=parts.filter(p=>(filter==="all"||(filter==="needs"?needs(p):!(p.stock>0)))&&partMatchesSearch(p,search))
    .sort((a,b)=>(rank[statusOf(a).color]-rank[statusOf(b).color])||(String(a.location||"~").localeCompare(String(b.location||"~")))||a.id.localeCompare(b.id));
  const supName=id=>suppliers.find(s=>s.id===id)?.name;
  const FILTER_LABELS={needs:"Needs ordering",out:"Out of stock",all:"All parts"};
  // Admin only: download the parts shown under the selected filter (and search) as an Excel workbook.
  async function exportWorkbook(){
    if(!isAdmin||exporting) return;
    setExporting(true);
    try{
      const res=await exportInventoryWorkbook({sb:_sb,parts:view,filterKey:filter,filterLabel:FILTER_LABELS[filter],search:search.trim(),
        suppliers,replenByPart:byPart,statusOf,orders,packingLines,lps,userEmail});
      logAudit("inventory_export","part",filter,{filter:FILTER_LABELS[filter],rows:res.rows,search:search.trim()||null,file:res.fileName});
    }catch(e){ alert("Export failed: "+(e.message||e)); }
    setExporting(false);
  }
  const chip=(k,label)=><button key={k} onClick={()=>setFilter(k)} style={{border:`1.5px solid ${filter===k?C.navy:C.border}`,background:filter===k?C.navy:C.white,color:filter===k?"#fff":C.navy,
    borderRadius:16,padding:"6px 12px",fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>{label} <span style={{opacity:.7}}>{counts[k]}</span></button>;
  const num=(v,l,color)=><div style={{textAlign:"right",minWidth:54}}><div style={{fontFamily:"monospace",fontSize:18,fontWeight:700,color:color||C.navy}}>{v}</div><div style={{fontSize:10,color:C.textLight}}>{l}</div></div>;
  return <div>
    <div style={{background:C.offWhite,border:`1px solid ${C.border}`,borderRadius:7,padding:"10px 14px",marginBottom:12,fontSize:12,color:C.textMid,display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}>
      <span style={{flex:1,minWidth:200}}>Order suggestions come from <b>Replenishment</b>. It weighs open orders, open POs, lead times and each part's minimum stock, so every screen gives the same answer.</span>
      <Btn variant="outline" style={{padding:"6px 12px",fontSize:12}} onClick={onOpenReplenishment}>📈 Open Replenishment</Btn>
    </div>
    <div style={{display:"flex",gap:10,marginBottom:10,flexWrap:"wrap"}}>
      <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search part no., old no. or description…" style={{...inputStyle,flex:"1 1 220px"}}/>
    </div>
    <div style={{display:"flex",gap:6,marginBottom:14,alignItems:"center",flexWrap:"wrap"}}>
      <div style={{display:"flex",gap:6,overflowX:"auto",paddingBottom:2,flex:"1 1 auto"}}>
        {chip("needs","Needs ordering")}{chip("out","Out of stock")}{chip("all","All parts")}
      </div>
      {isAdmin&&<Btn variant="outline" style={{padding:"6px 12px",fontSize:12}} disabled={exporting||view.length===0} onClick={exportWorkbook}>
        {exporting?"Building workbook…":`⬇ Export workbook (${view.length})`}
      </Btn>}
    </div>
    <div style={{display:"grid",gap:10}}>
      {view.map(p=>{
        const r=byPart.get(p.id); const st=statusOf(p);
        const qty=r?(r.firm_order_qty||r.order_qty):0;
        const bdr=st.color==="red"?C.redBorder:C.border;
        return <div key={p.id} onClick={()=>setViewPart(p)} title="Open part record" style={{background:C.white,border:`1.5px solid ${bdr}`,borderRadius:7,padding:"12px 16px",display:"grid",gap:8,cursor:"pointer",transition:"border-color .15s"}}
          onMouseEnter={e=>{e.currentTarget.style.borderColor=C.amber;}} onMouseLeave={e=>{e.currentTarget.style.borderColor=bdr;}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10}}>
            <div style={{minWidth:0,flex:1}}>
              <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}><span style={{fontFamily:"monospace",fontSize:12,fontWeight:700,color:C.amber}}>{p.id}</span><Badge color={st.color}>{st.label}</Badge></div>
              <div style={{fontWeight:700,fontSize:14,color:C.navy,marginTop:2}}>{p.description}</div>
              <div style={{fontSize:11,color:C.textLight,marginTop:2}}>📍 {locText(p)} · {p.category}{+p.minStock>0?` · min ${p.minStock}`:""}</div>
            </div>
            <div style={{display:"flex",gap:10}}>
              {num(p.stock??0,`${p.uom||"EA"} on hand`,!(p.stock>0)?C.red:C.navy)}
              {r?.allocated_qty>0&&num(r.allocated_qty,"reserved",C.textMid)}
              {r?.on_order>0&&num(r.on_order,"on order",C.greenText)}
            </div>
          </div>
          {r&&(qty>0||r.flags.length>0)&&<div onClick={e=>{e.stopPropagation();onOpenReplenishment();}} style={{cursor:"pointer",background:st.color==="red"?C.redLight:st.color==="amber"?C.warnBg:"#EBF2FA",border:`1px solid ${st.color==="red"?C.redBorder:st.color==="amber"?C.warnBdr:"#9DC3E6"}`,borderRadius:6,padding:"8px 12px",fontSize:12,color:C.navy,display:"flex",gap:10,flexWrap:"wrap",alignItems:"center"}}>
            <span style={{flex:1,minWidth:180}}>
              {qty>0?<><b>Order {qty} {p.uom||"EA"}</b>{r.order_by?` by ${fmtDate(r.order_by)}`:""}{r.need_by?` · needed ${fmtDate(r.need_by)}`:""}{r.supplier_id?` · ${supName(r.supplier_id)||r.supplier_id}`:" · no supplier set"}</>
                :<b>{r.flags.includes("expedite_open_po")?`The open order arrives ${r.po_late_days} day(s) late. Expedite it.`:"Short, but set to do not reorder."}</b>}
              <div style={{color:C.textMid,marginTop:2}}>{r.reason}</div>
            </span>
            <span style={{fontWeight:700,color:C.navy,whiteSpace:"nowrap"}}>Replenishment ›</span>
          </div>}
        </div>;
      })}
      {view.length===0&&<div style={{textAlign:"center",padding:48,color:C.textLight}}>{filter==="needs"?"Nothing needs ordering right now.":"No parts match."}</div>}
    </div>
    {viewPart&&<PartDetailModal lps={lps} onOpenLabels={onOpenLabels} replenByPart={byPart} part={viewPart} suppliers={suppliers} parts={allParts} mfgBarcodes={mfgBarcodes} supplierStock={supplierStock} actions={actions} onClose={()=>setViewPart(null)}/>}
  </div>;
}


// ─── License Plates Tab ───────────────────────────────────────────────────────
function LicensePlatesTab({ fabricators, lps, supply, parts, customers, packingSlipTypes, mfgBarcodes, actions, focus, onFocusDone, onOpenOrder }) {
  const isPhone=useIsPhone();
  const [showCreate,setShowCreate]=useState(false);
  const [viewLp,setViewLp]=useState(null);
  const [pickId,setPickId]=useState(null);
  const [search,setSearch]=useState("");
  const [statusFilter,setStatusFilter]=useState("Active");
  // Opened from another tab (e.g. an order): show that LP, or go straight to picking.
  useEffect(()=>{
    if(!focus) return;
    if(focus.pick) setPickId(focus.id); else setViewLp({id:focus.id});
    setStatusFilter("All");
    onFocusDone?.();
  },[focus]);
  const sc=lpStatusColor;
  const custName=id=>customers?.find(c=>c.id===id)?.name||"";
  const openIssues=lp=>(lp.items||[]).filter(i=>i.issue&&!i.issue.resolved_at).length;
  const FILTERS={Active:l=>!["Delivered","Cancelled"].includes(l.status), "To pick":l=>lpIsPrep(l.status), "At fabricator":l=>lpAtFabricator(l.status),
    Shipped:l=>l.status==="Shipped", Delivered:l=>l.status==="Delivered", Cancelled:l=>l.status==="Cancelled", All:()=>true, Problems:l=>openIssues(l)>0};
  const counts=Object.fromEntries(Object.entries(FILTERS).map(([k,f])=>[k,lps.filter(f).length]));
  const q=search.trim().toLowerCase();
  const shown=lps.filter(lp=>{
    if(!(FILTERS[statusFilter]||FILTERS.All)(lp)) return false;
    if(!q) return true;
    const hay=[lp.id,lp.destination,custName(lp.customer_id),lp.quote_number,lp.po_number,lp.order_id,lp.packing_slip_type,
      fabricators?.find(f=>f.id===lp.fabricator_id)?.name,...(lp.items||[]).map(i=>i.partId)].filter(Boolean).join(" ").toLowerCase();
    return hay.includes(q);
  });
  // Plates still to pick come first, soonest ship date on top. The rest keep their order.
  const shipOf=lp=>(supply?.orders||[]).find(o=>o.id===lp.order_id)?.ship_date;
  shown.sort((a,b)=>(lpIsPrep(b.status)-lpIsPrep(a.status))||(lpIsPrep(a.status)?byShipDate(shipOf(a),shipOf(b)):0));
  const chip=(k,label)=><button key={k} onClick={()=>setStatusFilter(k)} style={{border:`1.5px solid ${statusFilter===k?C.navy:C.border}`,background:statusFilter===k?C.navy:C.white,color:statusFilter===k?"#fff":C.navy,
    borderRadius:16,padding:"6px 12px",fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>{label} <span style={{opacity:.7}}>{counts[k]}</span></button>;
  return <div>
    <div style={{display:"flex",gap:10,marginBottom:10,flexWrap:"wrap",alignItems:"center"}}>
      <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search LP, customer, quote, PO, order, part…" style={{...inputStyle,flex:"1 1 220px"}}/>
      <Btn onClick={()=>setShowCreate(true)}>+ Create License Plate</Btn>
    </div>
    <div style={{display:"flex",gap:6,marginBottom:14,overflowX:"auto",paddingBottom:2}}>
      {["Active","To pick","At fabricator","Shipped","Delivered","Cancelled","All"].map(k=>chip(k,k))}
      {counts.Problems>0&&chip("Problems","⚠ Problems")}
    </div>
    <div style={{display:"grid",gap:10}}>
      {shown.map(lp=>{
        const pr=lpPickProgress(lp.items); const issues=openIssues(lp);
        const outbound=(lp.type||"Outbound")==="Outbound";
        const checked=(lp.items||[]).filter(i=>i.checked).length; const hasChecklist=(lp.items||[]).some(i=>i.list||i.source);
        const done=pr.qty>0&&pr.picked>=pr.qty;
        const avl=outbound&&lpIsPrep(lp.status)?lpAvailability(lp,lps,parts,supply):null; const stockChk=avl&&!done?avl.summary:null;
        const created=String(lp.createdAt||lp.created_at||"").slice(0,10);
        return <div key={lp.id} onClick={()=>setViewLp(lp)} style={{background:C.white,border:`1.5px solid ${issues?C.redBorder:C.border}`,borderRadius:7,padding:"12px 16px",cursor:"pointer",transition:"border-color .15s",display:"grid",gap:8}}
          onMouseEnter={e=>{e.currentTarget.style.borderColor=C.amber;}} onMouseLeave={e=>{e.currentTarget.style.borderColor=issues?C.redBorder:C.border;}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10}}>
            <div style={{minWidth:0,flex:1}}>
              <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:4,flexWrap:"wrap"}}>
                <span style={{fontFamily:"monospace",fontSize:14,fontWeight:700,color:C.navy}}>{lp.id}</span>
                <Badge color={sc(lp.status)}>{lp.status}</Badge>
                {!outbound&&<Badge color="navy">{lp.type}</Badge>}
                {lp.order_id&&<button onClick={e=>{e.stopPropagation();onOpenOrder?.(lp.order_id);}} title="Open the order"
                  style={{border:"1px solid #9DC3E6",background:"#EBF2FA",color:C.navy,borderRadius:4,padding:"1px 8px",fontSize:11,fontWeight:700,cursor:"pointer",fontFamily:"monospace"}}>📑 {lp.order_id}</button>}
                {lp.fabricator_id&&<Badge color="blue">🏭 {fabricators?.find(f=>f.id===lp.fabricator_id)?.name||lp.fabricator_id}</Badge>}
                {issues>0&&<Badge color="red">⚠ {issues} problem{issues>1?"s":""}</Badge>}
              </div>
              <div style={{fontSize:13,fontWeight:600,color:C.navy,overflowWrap:"anywhere"}}>{custName(lp.customer_id)||lp.destination}</div>
              {custName(lp.customer_id)&&lp.destination&&lp.destination!==custName(lp.customer_id)&&<div style={{fontSize:12,color:C.textMid}}>→ {lp.destination}</div>}
              <div style={{fontSize:11,color:C.textLight,marginTop:2,display:"flex",gap:10,flexWrap:"wrap"}}>
                {created&&<span>Created {fmtDate(created)}</span>}
                {lp.quote_number&&<span>Quote <strong>{lp.quote_number}</strong></span>}
                {lp.po_number&&<span>PO <strong>{lp.po_number}</strong></span>}
                <span>{(lp.items||[]).length} line{(lp.items||[]).length!==1?"s":""}</span>
              </div>
            </div>
            {avl&&lp.order_id&&!isPhone&&<PickShipDates date={avl.shipDate} picked={done}/>}
            {outbound&&lpIsPrep(lp.status)&&pr.qty>0&&<button onClick={e=>{e.stopPropagation();setPickId(lp.id);}}
              style={{flexShrink:0,minHeight:44,minWidth:72,borderRadius:8,border:"none",background:done?C.greenText:C.navy,color:"#fff",fontWeight:800,fontSize:13,cursor:"pointer"}}>{done?"✓ Picked":"▶ Pick"}</button>}
          </div>
          {avl&&lp.order_id&&isPhone&&<PickShipDates date={avl.shipDate} picked={done}/>}
          {outbound&&pr.qty>0&&<div>
            <div style={{display:"flex",justifyContent:"space-between",fontSize:11,color:C.textMid,marginBottom:3,gap:8,flexWrap:"wrap"}}>
              <span><b style={{color:done?C.greenText:C.navy}}>{pr.picked} of {pr.qty}</b> picked</span>
              <span>{pr.direct>0&&<span style={{color:C.amber,fontWeight:700}}>🚚 {pr.direct} direct-ship open</span>}{hasChecklist&&<span style={{marginLeft:pr.direct?10:0}}>☑ {checked}/{(lp.items||[]).length} checked</span>}</span>
            </div>
            <div style={{background:C.border,height:6,borderRadius:3,overflow:"hidden"}}><div style={{height:"100%",width:`${pr.picked/pr.qty*100}%`,background:done?C.greenText:C.amber}}/></div>
            {stockChk&&<div style={{fontSize:12,marginTop:6,overflowWrap:"anywhere"}}><StockSummary summary={stockChk}/></div>}
          </div>}
        </div>;
      })}
      {shown.length===0&&<div style={{textAlign:"center",padding:48,color:C.textLight}}>{lps.length===0?"No license plates yet. Create one from an order.":"No license plates match."}</div>}
    </div>
    {showCreate&&<CreateLpModal parts={parts} customers={customers} packingSlipTypes={packingSlipTypes} actions={actions} onClose={()=>setShowCreate(false)}/>}
    {viewLp&&lps.find(l=>l.id===viewLp.id)&&<LpDetailModal fabricators={fabricators} lp={lps.find(l=>l.id===viewLp.id)} lps={lps} supply={supply} parts={parts} customers={customers} packingSlipTypes={packingSlipTypes} mfgBarcodes={mfgBarcodes||[]} actions={actions}
      onClose={()=>setViewLp(null)} onStartPick={id=>{setViewLp(null);setPickId(id);}} onOpenOrder={onOpenOrder}/>}
    {pickId&&<PickScreen lpId={pickId} lps={lps} supply={supply} parts={parts} mfgBarcodes={mfgBarcodes||[]} actions={actions} onClose={()=>setPickId(null)}/>}
  </div>;
}

function CreateLpModal({ parts, customers, packingSlipTypes, actions, onClose }) {
  const [form,setForm]=useState({type:"Outbound",destination:"",status:"Open",packing_slip_type:"",quote_number:"",po_number:"",customer_id:""});
  const [items,setItems]=useState([]);
  const [pickPart,setPickPart]=useState(""); const [pickQty,setPickQty]=useState(1);
  const [saving,setSaving]=useState(false);
  const [newTypeInput,setNewTypeInput]=useState("");
  const [addingType,setAddingType]=useState(false);

  function addItem(){if(!pickPart||pickQty<1||items.find(i=>i.partId===pickPart))return;setItems(p=>[...p,newLpLine(parts.find(x=>x.id===pickPart),pickPart,pickQty)]);setPickPart("");setPickQty(1);}
  async function create(){if(!form.destination||items.length===0)return;setSaving(true);await actions.createLP(form,items);setSaving(false);onClose();}
  async function addCustomType(){if(!newTypeInput.trim())return;await actions.addPackingSlipType(newTypeInput.trim());setForm(f=>({...f,packing_slip_type:newTypeInput.trim()}));setNewTypeInput("");setAddingType(false);}
  const available=parts.filter(p=>isActive(p)&&!items.find(i=>i.partId===p.id));

  const unsaved=items.length>0||!!form.destination||!!form.quote_number||!!form.po_number;
  return <Modal title="Create License Plate" onClose={onClose} confirmClose={unsaved?"Discard this new license plate?":null}>
    <div style={{display:"grid",gap:14}}>
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
        <Sel label="Type" value={form.type} onChange={e=>setForm(f=>({...f,type:e.target.value}))}><option>Outbound</option><option>Inbound</option><option>Transfer</option></Sel>
        <div style={{fontSize:12,color:C.textMid,alignSelf:"end",paddingBottom:10}}>Starts as <b>Open</b>; picking moves it to Picking.</div>
      </div>
      <Field label="Customer">
        <select value={form.customer_id} onChange={e=>{
          const c=customers.find(x=>x.id===e.target.value);
          setForm(f=>({...f,customer_id:e.target.value,destination:c?c.name:f.destination}));
        }} style={{...inputStyle,width:"100%"}}>
          <option value="">Select customer…</option>
          {customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
      <Input label="Destination / Ship To" value={form.destination} onChange={e=>setForm(f=>({...f,destination:e.target.value}))} placeholder="Customer or location name"/>
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
        <Input label="Quote Number" value={form.quote_number} onChange={e=>setForm(f=>({...f,quote_number:e.target.value}))} placeholder="e.g. 4113"/>
        <Input label="P.O. Number" value={form.po_number} onChange={e=>setForm(f=>({...f,po_number:e.target.value}))} placeholder="e.g. 26-200-02"/>
      </div>
      <div>
        <Field label="Packing Slip Type">
          <div style={{display:"flex",gap:8}}>
            <select value={form.packing_slip_type} onChange={e=>setForm(f=>({...f,packing_slip_type:e.target.value}))} style={{...inputStyle,flex:1}}>
              <option value="">Select type…</option>
              {packingSlipTypes.map(t=><option key={t.id} value={t.name}>{t.name}</option>)}
            </select>
            <Btn variant="outline" style={{padding:"6px 12px",fontSize:12,whiteSpace:"nowrap"}} onClick={()=>setAddingType(v=>!v)}>+ New</Btn>
          </div>
        </Field>
        {addingType&&<div style={{display:"flex",gap:8,marginTop:8}}>
          <input value={newTypeInput} onChange={e=>setNewTypeInput(e.target.value)} onKeyDown={e=>e.key==="Enter"&&addCustomType()}
            placeholder="e.g. Bulk Parts" style={{...inputStyle,flex:1}}/>
          <Btn onClick={addCustomType} disabled={!newTypeInput.trim()}>Add</Btn>
        </div>}
      </div>
      <div style={{borderTop:`1px solid ${C.border}`,paddingTop:14}}>
        <SectionTitle>Line Items</SectionTitle>
        {items.map((it,i)=>{const p=parts.find(x=>x.id===it.partId);return(
          <div key={i} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,padding:"8px 12px",background:C.offWhite,borderRadius:6,marginBottom:6}}>
            <div style={{minWidth:0,overflowWrap:"anywhere"}}><span style={{fontFamily:"monospace",fontSize:12,color:C.amber}}>{it.partId}</span><span style={{fontSize:12,color:C.textMid,marginLeft:8}}>{p?.description}</span></div>
            <div style={{display:"flex",alignItems:"center",gap:8,flexShrink:0}}><span style={{fontFamily:"monospace",fontSize:13,fontWeight:700,color:C.navy}}>×{it.qty}</span><Btn variant="ghost" style={{padding:"2px 6px",fontSize:12}} onClick={()=>setItems(p=>p.filter((_,j)=>j!==i))}>✕</Btn></div>
          </div>
        );})}
        {available.length>0&&<div style={{display:"flex",flexWrap:"wrap",gap:8,marginTop:8,alignItems:"flex-end"}}>
          <div style={{flex:"1 1 100%",minWidth:0}}><PartPicker parts={available} value={pickPart} onChange={setPickPart}/></div>
          <input type="number" inputMode="numeric" min={1} value={pickQty} onChange={e=>setPickQty(e.target.value)} style={{...inputStyle,width:72,minHeight:44,fontFamily:"monospace"}}/>
          <Btn variant="outline" onClick={addItem} disabled={!pickPart} style={{minHeight:44}}>Add</Btn>
        </div>}
      </div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:4}}>
        <Btn variant="outline" onClick={onClose}>Cancel</Btn>
        <Btn onClick={create} disabled={!form.destination||items.length===0||saving}>{saving?"Creating…":"Create LP"}</Btn>
      </div>
    </div>
  </Modal>;
}

// ─── License plate statuses ──────────────────────────────────────────────────
// Open → Picking (automatic on first pick) → Sent to Fabricator (TGO) → Received / Received with
// issues (automatic from the fabricator's check-off) → Shipped (fabricator, to the customer) →
// Delivered (TGO). Maintenance LPs can go Open/Picking → Shipped directly. The database trigger
// lp_auto_status keeps the automatic steps right whoever edits the LP.
const LP_STATUSES=["Open","Picking","Sent to Fabricator","Received","Received with issues","Shipped","Delivered","Cancelled"];
const lpStatusColor=s=>({Open:"gray",Picking:"amber","Sent to Fabricator":"blue",Received:"green","Received with issues":"red",Shipped:"navy",Delivered:"green",Cancelled:"red"}[s]||"gray");
const lpIsPrep=s=>s==="Open"||s==="Picking";          // still being picked at TGO: editable, pickable
// Deleting an order deletes its license plates too, but only ones that never left TGO.
const lpBlocksOrderDelete=lp=>!lpIsPrep(lp.status)&&lp.status!=="Cancelled";
const orderDeleteBlockedMsg=(orderId,sent)=>`${orderId} can't be deleted because ${sent.map(l=>`${l.id} is ${l.status}`).join(", ")}. That is a shipping record. Set the order status to Closed or Cancelled instead.`;
const lpAtFabricator=s=>s==="Sent to Fabricator"||s==="Received"||s==="Received with issues";

// ─── License plate print (packing list) ──────────────────────────────────────
// Letter-size, table layout: grouped by packing list type (Main / Loose / Spare…), then by box,
// lines in bin order. Direct-ship items listed separately. Photos and line barcodes can be
// switched off in the print window before printing.
async function printLicensePlate({ lp, shipDate, items, parts, addrs={}, projectName, packingSlipTypes=[], fabricator, fabricators=[] }){
  const w=window.open("","_blank");           // open first, inside the click, so pop-up blockers allow it
  if(!w){ alert("Allow pop-ups to print the license plate."); return; }
  w.document.write("<p style='font:14px Arial;padding:24px'>Preparing license plate…</p>");
  // Barcodes are drawn here with the bundled library, then written into the page as SVG,
  // so printing works offline and never waits on a CDN.
  let JsBarcode=null;
  try{ JsBarcode=(await import("jsbarcode")).default; }catch(_){ }
  const partOf=id=>parts.find(p=>p.id===id);
  const isDirect=isOffsiteLine;   // drop-ship and fabricator-stock lines aren't in this container
  const fabNm=id=>(fabricators||[]).find(f=>f.id===id)?.name||id||"fabricator (not chosen)";
  const listOf=it=>it.list||lp.packing_slip_type||"Items";
  const typeOrder=packingSlipTypes.map(t=>t.name);
  const rank=n=>{ const i=typeOrder.indexOf(n); return i<0?999:i; };
  const warehouse=items.map((it,i)=>({it,i})).filter(x=>!isDirect(x.it));
  const direct=items.filter(isDirect);
  const lists=[...new Set(warehouse.map(x=>listOf(x.it)))].sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b));
  const sumQty=arr=>arr.reduce((s,x)=>s+(+x.qty||0),0);
  const shipped=!lpIsPrep(lp.status)&&lp.status!=="Cancelled";
  const hasBins=items.some(it=>!isDirect(it)&&String(partOf(it.partId)?.location||"").trim());
  const pcs=n=>`${n} pc${n===1?"":"s"}`;
  const bcSvg=(code,cls)=>{
    if(!JsBarcode) return `<div class="nobc">${esc(code)}</div>`;
    try{
      const el=document.createElementNS("http://www.w3.org/2000/svg","svg");
      JsBarcode(el,String(code),cls==="lp"?{format:"CODE128",width:2.2,height:56,displayValue:false,margin:0,lineColor:"#1C2B3A"}
                                         :{format:"CODE128",width:1.25,height:30,displayValue:false,margin:0,lineColor:"#1C2B3A"});
      el.setAttribute("class",cls);
      return el.outerHTML;
    }catch(_){ return `<div class="nobc">${esc(code)}</div>`; }
  };

  const row=(it)=>{
    const p=partOf(it.partId);
    const picked=+it.picked||0;
    const short=shipped&&!it.no_stock&&picked<it.qty?`<div class="short">short ${it.qty-picked}</div>`:"";
    return `<tr>
      <td class="ck"><span class="box"></span></td>
      <td class="qty">${esc(it.qty)}<div class="uom">${esc(p?.uom||"EA")}</div>${short}</td>
      <td class="pn"><b>${esc(it.partId)}</b>${p?.legacy_part_no?`<div class="old">Old #${esc(p.legacy_part_no)}</div>`:""}</td>
      <td class="desc">${esc(p?.description||it.description||"—")}</td>
      <td class="bin">${esc(p?.location||(isMovePending(p)?"STAGING":""))}</td>
      <td class="bcc lbc">${bcSvg(it.partId,"line")}</td>
      <td class="ph">${p?.image_url?`<img src="${esc(p.image_url)}" alt="">`:""}</td>
    </tr>`;
  };
  const colHead=`<tr class="cols"><th class="ck">✓</th><th class="qty">Qty</th><th class="pn">Part #</th><th class="desc">Description</th><th class="bin">Bin</th><th class="bcc lbc">Barcode</th><th class="ph">Photo</th></tr>`;

  const sections=lists.map(name=>{
    const rows=warehouse.filter(x=>listOf(x.it)===name).map(x=>x.it);
    const boxes=[...new Set(rows.map(it=>it.box&&it.box!==name?it.box:""))];   // in the order they first appear
    const body=boxes.map(bx=>{
      const r=rows.filter(it=>(it.box&&it.box!==name?it.box:"")===bx);   // same order as the packing list
      const label=bx?bx.replace(new RegExp("^"+name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"\\s*","i"),"")||bx:"";
      return `<tbody class="${r.length<=16?"keep":""}">${bx?`<tr class="boxrow"><td colspan="7">📦 ${esc(label)} <span>· ${r.length} line${r.length!==1?"s":""} · ${pcs(sumQty(r))}</span></td></tr>`:""}${r.map(row).join("")}</tbody>`;
    }).join("");
    return `<table class="lines">
      <thead><tr class="grp"><th colspan="7"><span class="type">${esc(name)}</span><span class="gmeta">${rows.length} line${rows.length!==1?"s":""} · ${pcs(sumQty(rows))}${boxes.filter(Boolean).length?` · ${boxes.filter(Boolean).length} box${boxes.filter(Boolean).length!==1?"es":""}`:""}</span><span class="gid">${esc(lp.id)}</span></th></tr>${colHead}</thead>
      ${body}</table>`;
  }).join("");

  const directSec=direct.length?`<table class="lines direct">
      <thead><tr class="grp"><th colspan="5"><span class="type">Ships from supplier or fabricator stock</span><span class="gmeta">Not in this container · ${direct.length} line${direct.length!==1?"s":""}</span><span class="gid">${esc(lp.id)}</span></th></tr>
      <tr class="cols"><th class="ck">✓</th><th class="qty">Qty</th><th class="pn">Part #</th><th class="desc">Description</th><th>Supplier / PO</th></tr></thead>
      <tbody>${direct.map(it=>{const p=partOf(it.partId);return `<tr><td class="ck"><span class="box"></span></td><td class="qty">${esc(it.qty)}<div class="uom">${esc(p?.uom||"EA")}</div></td><td class="pn"><b>${esc(it.partId)}</b></td><td class="desc">${esc(p?.description||it.description||"—")}</td><td>${it.source==="fabricator"?`${esc(fabNm(it.from_fab))} stock`:esc(it.supplier||"—")}${it.supplier_po?`<div class="old">PO ${esc(it.supplier_po)}</div>`:""}</td></tr>`;}).join("")}</tbody></table>`:"";

  const summary=lists.map(name=>{const r=warehouse.filter(x=>listOf(x.it)===name).map(x=>x.it); const nb=new Set(r.map(it=>it.box).filter(b=>b&&b!==name)).size;
    return `<tr><td><b>${esc(name)}</b></td><td>${r.length}</td><td>${sumQty(r)}</td><td>${nb||"—"}</td></tr>`;}).join("")
    +(direct.length?`<tr class="dim"><td>Ships direct / fabricator stock (not in container)</td><td>${direct.length}</td><td>${sumQty(direct)}</td><td>—</td></tr>`:"");
  const party=(title,a)=>a&&(a.name||a.address)?`<div class="party"><span>${title}</span><b>${esc(a.name||"")}</b>${addrLines(a).map(l=>`<div>${esc(l)}</div>`).join("")}</div>`:"";
  const created=String(lp.createdAt||lp.created_at||"").slice(0,10);
  const kv=(k,v)=>v?`<div class="kv"><span>${k}</span><b>${esc(v)}</b></div>`:"";

  let prefs={photos:true,barcodes:true};
  try{ prefs={...prefs,...JSON.parse(localStorage.getItem("ct_lp_print")||"{}")}; }catch(_){}

  // Packed by / Shipped / Received come from the audit log: who picked the parts and when,
  // and who changed the status. (Fabricator logins can't read the audit log; those lines stay blank to sign.)
  let packed=null, shippedEv=null, receivedEv=null;
  try{
    const [{data:picks},{data:stat}]=await Promise.all([
      _sb.from("audit_log").select("created_at,user_email,details").eq("action","stock_adjust").eq("details->>license_plate",lp.id).order("created_at"),
      _sb.from("audit_log").select("created_at,user_email,details").eq("action","lp_status").eq("entity_id",lp.id).order("created_at"),
    ]);
    const net=new Map();   // user → picked qty net of undos
    (picks||[]).forEach(r=>{ const src=r.details?.source; const q=+r.details?.qty||0; const u=r.user_email||"unknown";
      if(src==="lp_pick") net.set(u,(net.get(u)||0)+q); else if(src==="lp_unpick") net.set(u,(net.get(u)||0)-q); });
    const lastPick=[...(picks||[])].reverse().find(r=>r.details?.source==="lp_pick");
    const who=[...net.entries()].filter(([,q])=>q>0).map(([u])=>u);
    if(lastPick) packed={who:who.length?who:[lastPick.user_email||"unknown"],at:lastPick.created_at};
    const last=(to)=>[...(stat||[])].reverse().find(r=>to.includes(r.details?.to));
    shippedEv=last(["Shipped"]);
    receivedEv=last(["Received","Received with issues","Delivered"]);
  }catch(_){ }
  const when=t=>{ const d=new Date(t); return isNaN(d)?"":d.toLocaleString(undefined,{month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"}); };
  const sigBox=(label,val,sub)=>`<div><div class="sv">${val?esc(val):"&nbsp;"}${sub?`<span>${esc(sub)}</span>`:""}</div><div class="sl">${label}</div></div>`;
  const packedVal=packed?packed.who.join(", "):"";
  const packedSub=packed?when(packed.at):"";
  const shipLine=shippedEv?`Shipped ${when(shippedEv.created_at)} · marked by ${shippedEv.user_email||"unknown"}`:"";
  const recvVal=receivedEv?(receivedEv.details?.to==="Delivered"?"Delivered":(fabricator?.name||"Fabricator")):"";
  const recvSub=receivedEv?`${receivedEv.details?.to==="Received with issues"?"Received with issues · ":""}${when(receivedEv.created_at)}`:"";

  w.document.open();
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(lp.id)} — License Plate</title>
<style>
@page{size:letter;margin:0.45in 0.4in 0.5in;
  @bottom-left{content:"${esc(lp.id)}";font:9px Arial,sans-serif;color:#556}
  @bottom-right{content:"Page " counter(page) " of " counter(pages);font:9px Arial,sans-serif;color:#556}}
*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#1C2B3A;margin:0;font-size:11px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.wrap{max-width:7.7in;margin:0 auto}
.bar{position:sticky;top:0;background:#1C2B3A;color:#fff;padding:10px 14px;display:flex;gap:16px;align-items:center;flex-wrap:wrap;font-size:13px;z-index:5}
.bar label{display:flex;gap:6px;align-items:center;cursor:pointer}.bar button{margin-left:auto;background:#F5A623;color:#1C2B3A;border:0;border-radius:6px;padding:8px 18px;font-weight:800;font-size:14px;cursor:pointer}
.head{display:grid;grid-template-columns:1fr 2.9in;gap:14px;border:2px solid #1C2B3A;border-top:5px solid #F5A623;border-radius:6px;padding:10px 12px;margin:12px 0 10px}
.co{font-size:18px;font-weight:900}.co small{display:block;font-size:9px;letter-spacing:2px;color:#8A5A00;text-transform:uppercase}
.kvs{display:grid;grid-template-columns:1fr 1fr;gap:4px 14px;margin-top:8px}.kv span{display:block;font-size:8.5px;text-transform:uppercase;letter-spacing:.6px;color:#667}.kv b{font-size:11.5px}
.parties{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;border:1.5px solid #1C2B3A;border-radius:4px;margin:0 0 10px;page-break-inside:avoid}
.party{padding:6px 10px;border-left:1px solid #1C2B3A;font-size:11px;line-height:1.35;overflow-wrap:anywhere}.party:first-child{border-left:0}.party span{display:block;font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:.6px;color:#4A5568}.party b{font-size:12.5px}
.lpbc{text-align:center}.lpbc svg{width:100%;height:.9in}.nobc{font:700 11px monospace}.lpid{font:800 15px monospace;margin-top:2px}
.badges{margin-top:4px}.badge{display:inline-block;font-size:9px;font-weight:800;text-transform:uppercase;border:1px solid #9AA;border-radius:3px;padding:1px 6px;margin:0 2px}
.sum{width:100%;border-collapse:collapse;margin:0 0 12px;font-size:11px}.sum th{background:#E8EDF2;text-align:left;padding:4px 8px;font-size:9px;text-transform:uppercase;letter-spacing:.5px}.sum td{padding:4px 8px;border-bottom:1px solid #E0E3E7}.sum .dim td{color:#667}
table.lines{width:100%;border-collapse:collapse;margin:0 0 12px;page-break-inside:auto}
.lines thead{display:table-header-group}
.grp th{background:#FEF3DC;color:#1C2B3A;text-align:left;padding:6px 8px;border-left:7px solid #F5A623;border-top:2px solid #1C2B3A}
.grp .type{font-size:15px;font-weight:900;text-transform:uppercase;letter-spacing:.8px}.grp .gmeta{font-size:10px;font-weight:400;margin-left:10px;color:#4A5568}.grp .gid{float:right;font:700 10px monospace;color:#4A5568}
.cols th{font-size:8.5px;text-transform:uppercase;letter-spacing:.5px;color:#556;text-align:left;padding:3px 6px;border-bottom:1.5px solid #1C2B3A}
.boxrow td{background:#F5F6F7;font-weight:800;font-size:11px;padding:4px 8px;border-bottom:1px solid #C9D3DE}.boxrow span{font-weight:400;color:#556}
.lines td{padding:2px 6px;border-bottom:1px solid #E0E3E7;vertical-align:middle}
.lines tr{page-break-inside:avoid;break-inside:avoid}
.lines tbody.keep{break-inside:avoid;page-break-inside:avoid}   /* a box of up to 16 lines stays on one page */
.boxrow{break-after:avoid;page-break-after:avoid}
td.ck,th.ck{width:.3in;text-align:center}.box{display:inline-block;width:13px;height:13px;border:1.5px solid #1C2B3A;border-radius:2px}
td.qty,th.qty{width:.55in;text-align:center}td.qty{font:800 14px Arial;line-height:1.05}.uom{font-size:8px;font-weight:400;color:#667}.short{font-size:8.5px;color:#C8102E;font-weight:800}
td.pn,th.pn{width:1in}td.pn b{font:700 11px monospace}.old{font-size:8.5px;color:#667}
td.bin,th.bin{width:.6in;font-family:monospace}
td.bcc,th.bcc{width:1.55in}svg.line{width:1.45in;height:.28in;display:block}
td.ph,th.ph{width:.45in}td.ph img{width:.36in;height:.36in;object-fit:cover;border-radius:3px;border:1px solid #E0E3E7;display:block}
.direct .grp th{border-left-color:#8A9BB0;background:#EEF1F4}
.sign{display:grid;grid-template-columns:1fr 1fr;gap:28px;margin-top:22px;page-break-inside:avoid}
.sign .sv{min-height:30px;display:flex;flex-direction:column;justify-content:flex-end;font-size:12px;font-weight:700;color:#1C2B3A;padding-bottom:3px}
.sign .sv span{font-size:10px;font-weight:400;color:#556}
.sign .sl{border-top:1.5px solid #1C2B3A;padding-top:4px;font-size:9.5px;color:#556}
.shipline{font-size:10px;color:#556;margin-top:6px}
body.no-photos .ph{display:none}body.no-bc .lbc{display:none}body.no-bins .bin{display:none}
@media print{.bar{display:none}.head{margin-top:0}}
</style></head>
<body class="${prefs.photos?"":"no-photos"} ${prefs.barcodes?"":"no-bc"} ${hasBins?"":"no-bins"}">
<div class="bar"><b>${esc(lp.id)}</b>
  <label><input type="checkbox" id="opPh" ${prefs.photos?"checked":""}> Photos</label>
  <label><input type="checkbox" id="opBc" ${prefs.barcodes?"checked":""}> Line barcodes</label>
  <button onclick="window.print()">🖨 Print</button></div>
<div class="wrap">
<div class="head">
  <div>
    <div class="co">ChlorTainer<small>TGO Technologies · License Plate / Packing List</small></div>
    <div class="kvs">
      ${kv("Project",projectName)}${kv("Order",lp.order_id)}${kv("Quote",lp.quote_number)}${kv("Customer PO",lp.po_number)}${kv("Ship date",shipDate?fmtDate(shipDate):"")}${kv("Created",created)}
    </div>
  </div>
  <div class="lpbc">${bcSvg(lp.id,"lp")}<div class="lpid">${esc(lp.id)}</div>
    <div class="badges"><span class="badge">${esc(lp.type||"Outbound")}</span><span class="badge">${esc(lp.status||"")}</span></div></div>
</div>
<div class="parties">${party("Sold To",addrs.soldTo)}${party("Ship To",addrs.shipTo)}${party("Deliver parts to",addrs.deliverTo)}</div>
<table class="sum"><thead><tr><th>Packing list</th><th>Lines</th><th>Pieces</th><th>Boxes</th></tr></thead><tbody>${summary}
  <tr><td><b>Total</b></td><td><b>${items.length}</b></td><td><b>${sumQty(items)}</b></td><td></td></tr></tbody></table>
${sections}${directSec}
<div class="sign">${sigBox("Packed by / date",packedVal,packedSub)}${sigBox("Received by / date",recvVal,recvSub)}</div>
${shipLine?`<div class="shipline">${esc(shipLine)}</div>`:""}
</div>
<script>
function save(){ try{ localStorage.setItem("ct_lp_print",JSON.stringify({photos:document.getElementById("opPh").checked,barcodes:document.getElementById("opBc").checked})); }catch(e){} }
document.getElementById("opPh").onchange=function(e){ document.body.classList.toggle("no-photos",!e.target.checked); save(); };
document.getElementById("opBc").onchange=function(e){ document.body.classList.toggle("no-bc",!e.target.checked); save(); };
<\/script>
</body></html>`);
  w.document.close();
}

// Sold To, Ship To and the painting fabricator on a license plate. They come from the order while the plate
// is at TGO; once it leaves they are a fixed copy.
function LpAddressPanel({ addrs, order, onOpenOrder, outbound, locked, cancelled, fabricators, fabricatorId, onAssign, actions, isMfg }) {
  const [edit,setEdit]=useState(null);
  const [busy,run]=useRun();
  const fab=(fabricators||[]).find(f=>f.id===fabricatorId);
  const cap={fontSize:11,fontWeight:800,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:3};
  const Block=({title,a,none})=><div><div style={cap}>{title}</div>{a?.name||addrLines(a).length
    ? <><div style={{fontWeight:700,fontSize:14,color:C.navy,overflowWrap:"anywhere"}}>{a.name}</div>{addrLines(a).map((l,i)=><div key={i} style={{fontSize:12,color:C.textMid,overflowWrap:"anywhere"}}>{l}</div>)}</>
    : <div style={{fontSize:13,color:C.textMid}}>{none}</div>}</div>;
  const setE=k=>e=>setEdit(p=>({...p,[k]:e.target.value}));
  return <div style={{border:`1.5px solid ${C.border}`,borderRadius:8,padding:12,display:"grid",gap:12}}>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:14}}>
      <Block title="Sold To" a={addrs.soldTo} none="Not set"/>
      <Block title="Ship To" a={addrs.shipTo} none="Not set"/>
      {outbound&&<div style={{display:"grid",gap:6,alignContent:"start"}}>
        <Block title="Deliver parts to" a={addrs.deliverTo} none={isMfg?"Choose the painting fabricator":"Straight to Ship To"}/>
        {!locked&&<select aria-label="Painting fabricator" value={fabricatorId} onChange={e=>{ setEdit(null); onAssign(e.target.value); }} style={{...inputStyle,padding:"5px 8px",fontSize:12}}>
          <option value="">{isMfg?"Painting fabricator…":"— no fabricator —"}</option>
          {(fabricators||[]).filter(f=>f.active||f.id===fabricatorId).map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
        </select>}
        {!locked&&fab&&!edit&&<button onClick={()=>setEdit({address:fab.address||"",city:fab.city||"",state:fab.state||"",zip:fab.zip||"",contact:fab.contact||"",phone:fab.phone||""})} style={{justifySelf:"start",border:"none",background:"none",padding:0,color:fab.address?C.navy:C.red,fontSize:12,fontWeight:700,textDecoration:"underline",cursor:"pointer"}}>{fab.address?"Edit address":"⚠ Add address"}</button>}
      </div>}
    </div>
    {edit&&fab&&<div style={{background:C.offWhite,borderRadius:8,padding:12,display:"grid",gap:10}}>
      <div style={{fontWeight:700,fontSize:13,color:C.navy}}>{fab.name} address <span style={{fontWeight:400,color:C.textMid}}>used on every license plate still at TGO</span></div>
      <Input label="Street" value={edit.address} onChange={setE("address")}/>
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,2fr) minmax(0,.7fr) minmax(0,1fr)",gap:10}}><Input label="City" value={edit.city} onChange={setE("city")}/><Input label="State" value={edit.state} onChange={setE("state")}/><Input label="ZIP" value={edit.zip} onChange={setE("zip")}/></div>
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:10}}><Input label="Attn" value={edit.contact} onChange={setE("contact")}/><Input label="Phone" value={edit.phone} onChange={setE("phone")}/></div>
      <div style={{display:"flex",gap:8}}><Btn disabled={busy} onClick={()=>run(async()=>{ await actions.updateFabricator(fab.id,Object.fromEntries(Object.entries(edit).map(([k,v])=>[k,v.trim()||null]))); setEdit(null); })}>Save address</Btn><Btn variant="outline" onClick={()=>setEdit(null)}>Cancel</Btn></div>
    </div>}
    <div style={{fontSize:12,color:C.textMid,display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
      {cancelled?null:locked?(addrs.frozen?"🔒 Saved when this license plate left TGO.":"This license plate has left TGO."):order?<>Sold To and Ship To come from the order. {onOpenOrder&&<button onClick={()=>onOpenOrder(order.id)} style={{border:"none",background:"none",padding:0,color:C.navy,fontSize:12,fontWeight:700,textDecoration:"underline",cursor:"pointer"}}>Change them on the order</button>}</>:null}
    </div>
  </div>;
}

function LpDetailModal({ fabricators, lp, lps=[], supply, parts, customers, packingSlipTypes, mfgBarcodes, actions, onClose, onStartPick, onOpenOrder }) {
  // Every change saves as soon as it is made (text fields when you leave the box,
  // quantities ~0.7 s after the last change). Status changes use the buttons at the top.
  const [status,setStatus]=useState(lp.status);
  useEffect(()=>{ setStatus(lp.status); },[lp.status]);
  const isPending = lpIsPrep(status);   // Open or Picking: fields and lines editable
  const [destination,setDestination]=useState(lp.destination||"");
  const [type,setType]=useState(lp.type||"Outbound");
  const [customerId,setCustomerId]=useState(lp.customer_id||"");
  const [packingSlipType,setPackingSlipType]=useState(lp.packing_slip_type||"");
  const [quoteNumber,setQuoteNumber]=useState(lp.quote_number||"");
  const [poNumber,setPoNumber]=useState(lp.po_number||"");
  // The order drives these while the plate is at TGO.
  useEffect(()=>{ setCustomerId(lp.customer_id||""); },[lp.customer_id]);
  useEffect(()=>{ setDestination(lp.destination||""); },[lp.destination]);
  useEffect(()=>{ setQuoteNumber(lp.quote_number||""); },[lp.quote_number]);
  useEffect(()=>{ setPoNumber(lp.po_number||""); },[lp.po_number]);
  const [lblOpen,setLblOpen]=useState(false);
  const [lblKey,setLblKey]=useState(()=>{ try{ const k=localStorage.getItem("ct_lp_label_stock"); return LP_LABEL_SIZES[k]?k:"avery5164"; }catch(_){ return "avery5164"; } });
  const [lblCopies,setLblCopies]=useState(1);
  const [lblSkip,setLblSkip]=useState(0);
  const [items,setItems]=useState(lp.items||[]);
  const itemsRef=useRef(items); itemsRef.current=items;
  const itemsTimer=useRef(null);
  // Follow picks / check-offs made elsewhere (picking screen, fabricator) unless a local edit is waiting to save.
  useEffect(()=>{ if(!itemsTimer.current) setItems(lp.items||[]); },[lp.items]);
  const [addPartId,setAddPartId]=useState("");
  const [addQty,setAddQty]=useState(1);
  const [subFrom,setSubFrom]=useState(null);   // part id being substituted (opens SubstitutePartModal)
  const [busy,setBusy]=useState(false);
  const [saveState,setSaveState]=useState({s:"idle",err:""});   // idle | pending | saving | saved | error
  async function persist(changes,meta={}){
    setSaveState({s:"saving",err:""});
    try{ await actions.updateLP(lp.id,changes,meta); setSaveState({s:"saved",err:""}); return true; }
    catch(e){ setSaveState({s:"error",err:e.message||String(e)}); return false; }
  }
  // Ship date is kept on the order: one date for all of its packing lists and license plates.
  const order=lp.order_id?(supply?.orders||[]).find(o=>o.id===lp.order_id):null;
  const otherLps=order?lps.filter(l=>l.order_id===order.id&&l.id!==lp.id&&l.status!=="Cancelled").length:0;
  const [shipDate,setShipDate]=useState(order?.ship_date||"");
  useEffect(()=>{ setShipDate(order?.ship_date||""); },[order?.ship_date]);
  async function saveShipDate(){
    if(!order||shipDate===(order.ship_date||"")) return;
    if(!shipDateOk(shipDate)){ setSaveState({s:"error",err:"check the year on the ship date."}); return; }
    setSaveState({s:"saving",err:""});
    try{ await actions.updateOrder(order.id,{ship_date:shipDate||null}); setSaveState({s:"saved",err:""}); }
    catch(e){ setShipDate(order.ship_date||""); setSaveState({s:"error",err:e.message||String(e)}); }
  }
  const saveFields=(changes)=>persist(changes,{field_edit:Object.keys(changes)});
  function queueItemsSave(next){
    itemsRef.current=next; setItems(next);
    clearTimeout(itemsTimer.current);
    setSaveState({s:"pending",err:""});
    itemsTimer.current=setTimeout(flushItems,700);
  }
  async function flushItems(){
    if(!itemsTimer.current) return true;
    clearTimeout(itemsTimer.current); itemsTimer.current=null;
    return persist({items:itemsRef.current},{items_edit:true});
  }
  async function close(){ await flushItems(); onClose(); }
  // The LP copies the order's lines when it's created; this pulls in later order changes.
  const orderDiff=lp.order_id&&actions.lpOrderDiff?actions.lpOrderDiff(lp,items):null;
  async function syncFromOrder(){
    if(!(await flushItems())) return;
    const d=actions.lpOrderDiff(lp,itemsRef.current);
    if(!d||!d.changes){ alert("This license plate already matches the order."); return; }
    const L=[...d.added.map(a=>`+ Add ${a.partId} × ${a.qty}${a.direct?" (ships direct)":""}`),
      ...d.changed.map(c=>`~ ${c.partId}: qty ${c.from} → ${c.to}`),
      ...d.removed.map(r=>`− Remove ${r.partId} × ${r.qty} (no longer on the order)`),
      ...d.keptPicked.map(k=>`! Keep ${k.partId}: ${k.picked} already picked (undo the pick to remove it)`)];
    if(!window.confirm(`Update ${lp.id} from order ${lp.order_id}?\n\n${L.join("\n")}`)) return;
    itemsRef.current=d.next; setItems(d.next);
    await persist({items:d.next},{items_edit:true,sync_from_order:lp.order_id});
  }
  const [newTypeInput,setNewTypeInput]=useState("");
  const [addingType,setAddingType]=useState(false);

  // ── Picking (Outbound, Pending): scanning a part moves stock into this container ──
  const canPick = isPending && type==="Outbound";
  const [scanQty,setScanQty]=useState(1);
  const [pickMsg,setPickMsg]=useState(null);   // {ok:boolean, text:string}
  const pickedOf=it=>it.picked||0;
  const isDirect=isOffsiteLine;   // drop-ship or fabricator stock: never picked here
  const shortLines=items.filter(it=>!isDirect(it)&&pickedOf(it)<it.qty);
  const stockAvail=canPick?lpAvailability({...lp,items},lps,parts,supply):null;
  const directOpen=items.filter(it=>isDirect(it)&&!it.checked);
  const checkedCount=items.filter(it=>it.checked).length;
  const hasChecklist=items.some(it=>it.list||it.source);
  const [fabricatorId,setFabricatorId]=useState(lp.fabricator_id||"");
  const addrs=lpAddresses({...lp,destination,customer_id:customerId||lp.customer_id,fabricator_id:fabricatorId||null},order,customers,fabricators);
  const isMfg=order&&(order.order_type||"manufacturing")==="manufacturing";
  // Never print a manufacturing plate as if the parts went straight to the customer.
  const printAddrs=isMfg&&type==="Outbound"&&lpIsPrep(status)&&!addrs.deliverTo?{...addrs,deliverTo:{name:"Painting fabricator not chosen"}}:addrs;
  async function assignFabricator(v){
    const was=fabricatorId; setFabricatorId(v);
    // Fabricator-stock lines with no source yet ship from the newly assigned fabricator.
    if(v&&itemsRef.current.some(it=>it.source==="fabricator"&&!it.from_fab)) queueItemsSave(itemsRef.current.map(it=>it.source==="fabricator"&&!it.from_fab?{...it,from_fab:v}:it));
    try{ await actions.updateLP(lp.id,{fabricator_id:v||null},{fabricator:v||null}); }catch(x){ setFabricatorId(was); setPickMsg({ok:false,text:"Could not assign: "+(x.message||x)}); }
  }
  async function toggleResolved(i){
    if(!(await flushItems())) return;
    const who=(getCurrentUser()?.email||"TGO staff");
    const next=items.map((x,k)=>{ if(k!==i||!x.issue) return x; const {resolved_by,resolved_at,...rest}=x.issue; return {...x,issue:x.issue.resolved_at?rest:{...rest,resolved_by:who,resolved_at:new Date().toISOString()}}; });
    setItems(next);
    try{ await actions.updateLP(lp.id,{items:next},{issue_resolve:true}); }catch(e){ setItems(items); setPickMsg({ok:false,text:"Could not save: "+(e.message||e)}); }
  }
  async function toggleCheck(i){
    if(!(await flushItems())) return;
    const who=(getCurrentUser()?.email||"TGO staff");
    const next=items.map((x,k)=>{ if(k!==i) return x; const {checked,checked_by,checked_at,...rest}=x; return x.checked?rest:{...rest,checked:true,checked_by:who,checked_at:new Date().toISOString()}; });
    setItems(next);
    try{ await actions.updateLP(lp.id,{items:next},{checklist:true}); }catch(e){ setItems(items); setPickMsg({ok:false,text:"Could not save check-off: "+(e.message||e)}); }
  }

  function resolvePart(code){
    const c=(code||"").trim();
    if(!c) return null;
    const cands=findPartsByCode(parts,c);
    if(cands.length===1) return cands[0].id;
    if(cands.length>1){
      const onLp=cands.filter(p=>items.find(i=>i.partId===p.id));
      if(onLp.length===1) return onLp[0].id;
      return {ambiguous:cands};
    }
    const mb=(mfgBarcodes||[]).find(b=>(b.barcode||"").trim()===c);
    return mb?mb.part_id:null;
  }
  async function pick(code, qty=scanQty, lineIdx=null){
    if(!(await flushItems())) return;
    const partId=resolvePart(code);
    if(partId&&partId.ambiguous){ setPickMsg({ok:false,text:`"${code}" matches ${partId.ambiguous.map(p=>p.id).join(" and ")}. Scan the full ID instead.`}); return; }
    if(!partId){ setPickMsg({ok:false,text:`Unknown barcode "${code}".`}); return; }
    if(!items.find(i=>i.partId===partId)){ setPickMsg({ok:false,text:`${partId} is not on this license plate. Nothing changed.`}); return; }
    try{
      const next=await actions.pickLpItem(lp.id,items,partId,qty,lineIdx);
      setItems(next);
      const it=next.find((x,k)=>(x.picked||0)!==(items[k]?.picked||0))||next.find(i=>i.partId===partId); const p=parts.find(x=>x.id===partId);
      setPickMsg({ok:true,text:`Picked ${p?.description||partId} — ${it.picked} of ${it.qty}`});
    }catch(e){ setPickMsg({ok:false,text:e.message}); }
  }
  async function unpick(partId, lineIdx=null){
    if(!(await flushItems())) return;
    try{
      const next=await actions.unpickLpItem(lp.id,items,partId,1,lineIdx);
      setItems(next);
      setPickMsg({ok:true,text:`Returned 1 × ${partId} to inventory.`});
    }catch(e){ setPickMsg({ok:false,text:e.message}); }
  }

  async function changeStatus(next){
    // Shipping alert: an outbound LP can ship short, but never silently.
    let meta={};
    const leavingTGO=lpIsPrep(status)&&(next==="Sent to Fabricator"||next==="Shipped");
    if(leavingTGO&&type==="Outbound"&&shortLines.length>0){
      const lines=shortLines.map(it=>`• ${it.partId}: picked ${pickedOf(it)} of ${it.qty} (${it.qty-pickedOf(it)} short)`).join("\n");
      if(!window.confirm(`⚠ This license plate is SHORT.\n\n${lines}\n\nShip anyway?`)) return;
      meta={shipped_short:shortLines.map(it=>({partId:it.partId,ordered:it.qty,picked:pickedOf(it),short:it.qty-pickedOf(it)}))};
    }
    if(next==="Shipped"&&directOpen.length>0&&!lpAtFabricator(status)){
      const lines=directOpen.map(it=>`• ${it.partId} x${it.qty}${it.supplier?` (${it.supplier})`:""}`).join("\n");
      if(!window.confirm(`⚠ These direct-ship items are not checked off as received/packed:\n\n${lines}\n\nShip anyway?`)) return;
      meta={...meta,shipped_with_direct_open:directOpen.map(it=>it.partId)};
    }
    if(next==="Cancelled"){
      const hasPicks=items.some(it=>pickedOf(it)>0&&!it.no_stock&&!isDirect(it));
      if(!window.confirm(hasPicks?"Cancel this license plate? Everything picked into it will be returned to inventory.":"Cancel this license plate?")) return;
    }
    if(next==="Open"&&status==="Cancelled"&&!window.confirm("Reopen this license plate? Its parts went back to stock and will need to be picked again.")) return;
    if(next==="Sent to Fabricator"&&lpIsPrep(status)){
      if(!fabricatorId){ window.alert("Choose the painting fabricator first. The office needs it to tell PackMail where the parts go."); return; }
      if(!addrs.deliverTo?.address&&!window.confirm(`No address is saved for ${addrs.deliverTo?.name||"this fabricator"}. The office will need it for PackMail. Send anyway?`)) return;
    }
    if(next==="Shipped"&&lpIsPrep(status)&&isMfg&&!window.confirm(`This is a manufacturing order, so its parts normally go to the painting fabricator first. Ship straight to ${addrs.shipTo?.name||"the customer"}?`)) return;
    if((next==="Open"&&!lpIsPrep(status)&&status!=="Cancelled")||(next==="Sent to Fabricator"&&status==="Shipped")||(next==="Shipped"&&status==="Delivered"))
      if(!window.confirm(`Move this license plate back to ${next}? Only do this if the last step was a mistake.`)) return;
    if(next==="Shipped"&&lpAtFabricator(status)&&status!=="Received"&&!window.confirm(status==="Received with issues"?"The fabricator reported a problem that is still open. Mark Shipped to the customer anyway?":"The fabricator hasn't checked off every item. Mark Shipped to the customer anyway?")) return;
    setBusy(true);
    if(!(await flushItems())){ setBusy(false); return; }
    setSaveState({s:"saving",err:""});
    try{ await actions.updateLPStatus(lp.id,next,meta); setStatus(next); setSaveState({s:"saved",err:""}); }
    catch(e){ setSaveState({s:"error",err:e.message||String(e)}); }
    setBusy(false);
  }
  async function addCustomType(){if(!newTypeInput.trim())return;const n=newTypeInput.trim();await actions.addPackingSlipType(n);setPackingSlipType(n);setNewTypeInput("");setAddingType(false);saveFields({packing_slip_type:n});}

  function addItem(){
    const cur=itemsRef.current;
    if(!addPartId||cur.find(i=>i.partId===addPartId))return;
    queueItemsSave([...cur,newLpLine(parts.find(x=>x.id===addPartId),addPartId,addQty,{},fabricatorId||lp.fabricator_id)]);
    setAddPartId(""); setAddQty(1);
  }
  function removeItem(idx){
    const it=itemsRef.current[idx];
    if(!it) return;
    if(pickedOf(it)>0){ setPickMsg({ok:false,text:`Undo the picks on ${it.partId} before removing the line.`}); return; }   // picked lines: undo first
    queueItemsSave(itemsRef.current.filter((_,i)=>i!==idx));
  }
  function updateQty(idx,qty){ queueItemsSave(itemsRef.current.map((it,i)=>i===idx?{...it,qty:Math.max(pickedOf(it),1,+qty||1)}:it)); }

  const availParts=parts.filter(p=>isActive(p)&&!items.find(i=>i.partId===p.id));

  const saveNote={idle:null,pending:["Saving…",C.textLight],saving:["Saving…",C.textLight],saved:["✓ All changes saved",C.greenText],error:[`⚠ Not saved: ${saveState.err}`,C.red]}[saveState.s];
  const wide={flex:"1 1 150px",justifyContent:"center",minHeight:44};
  return <Modal title={lp.id} onClose={close}>
    <div style={{display:"grid",gap:18}}>
      <div style={{display:"flex",flexDirection:"column",alignItems:"center",padding:"16px 0",background:C.offWhite,borderRadius:6,gap:8}}>
        <BarcodeDisplay code={lp.id} size="lg"/>
        <div style={{display:"flex",gap:8}}>
          <Badge color={type==="Outbound"?"red":"navy"}>{type}</Badge>
          <Badge color={lpStatusColor(status)}>{status}</Badge>
          {isPending&&<Badge color="green">✏️ Editable</Badge>}
        </div>
        {lp.order_id&&onOpenOrder&&<button onClick={async()=>{ if(!(await flushItems())) return; onClose(); onOpenOrder(lp.order_id); }}
          style={{border:"1px solid #9DC3E6",background:"#EBF2FA",color:C.navy,borderRadius:6,padding:"6px 12px",fontSize:12,fontWeight:700,cursor:"pointer"}}>📑 Order {lp.order_id} ›</button>}
        {orderDiff&&isPending&&(orderDiff.changes>0
          ? <div style={{width:"100%",maxWidth:460,background:C.warnBg,border:`1.5px solid ${C.warnBdr}`,borderRadius:8,padding:"10px 12px",display:"grid",gap:8}}>
              <div style={{fontSize:13,color:C.warnText}}>⚠ Order {lp.order_id} has changed since this license plate was built:
                {orderDiff.added.length?` ${orderDiff.added.length} line${orderDiff.added.length!==1?"s":""} to add`:""}{orderDiff.changed.length?` · ${orderDiff.changed.length} qty change${orderDiff.changed.length!==1?"s":""}`:""}{orderDiff.removed.length?` · ${orderDiff.removed.length} to remove`:""}.</div>
              <Btn variant="navy" style={{justifyContent:"center",minHeight:44}} onClick={syncFromOrder}>🔄 Update from order</Btn>
            </div>
          : <div style={{fontSize:11,color:C.greenText}}>✓ Lines match order {lp.order_id}</div>)}
        <Btn variant="outline" style={{padding:"6px 14px",fontSize:12}} onClick={()=>printLicensePlate({shipDate:shipDateOk(shipDate)?shipDate:order?.ship_date,lp:{...lp,type,status,destination,quote_number:quoteNumber,po_number:poNumber,packing_slip_type:packingSlipType},items,parts,addrs:printAddrs,projectName:order?.project_name,packingSlipTypes,fabricators,fabricator:(fabricators||[]).find(f=>f.id===(fabricatorId||lp.fabricator_id))})}>🖨️ Print License Plate</Btn>
        <Btn variant="outline" style={{padding:"6px 14px",fontSize:12}} onClick={()=>setLblOpen(o=>!o)}>🏷️ Box Labels {lblOpen?"▲":"▼"}</Btn>
        {lblOpen&&(()=>{
          const lpNow={...lp,type,status,destination,quote_number:quoteNumber,po_number:poNumber,packing_slip_type:packingSlipType};
          const boxes=lpBoxes(lpNow,items,packingSlipTypes);
          const sz=LP_LABEL_SIZES[lblKey];
          const total=boxes.length*Math.max(1,Math.min(20,+lblCopies||1));
          const go=auto=>{ try{ localStorage.setItem("ct_lp_label_stock",lblKey); }catch(_){}
            printLpLabels({lp:lpNow,items,addrs:printAddrs,projectName:order?.project_name,packingSlipTypes,sizeKey:lblKey,copies:lblCopies,skip:lblSkip},auto); };
          return <div style={{width:"100%",maxWidth:460,background:C.white,border:`1px solid ${C.border}`,borderRadius:8,padding:12,display:"grid",gap:10}}>
            <div style={{fontSize:12,color:C.textMid}}>One label per box on this license plate ({boxes.length} box{boxes.length!==1?"es":""}), for the outside of each box or container.</div>
            <Sel label="Label stock" value={lblKey} onChange={e=>setLblKey(e.target.value)}>
              {Object.entries(LP_LABEL_SIZES).map(([k,v])=><option key={k} value={k}>{v.name}</option>)}
            </Sel>
            <div style={{display:"flex",gap:10,flexWrap:"wrap",alignItems:"flex-end"}}>
              <div style={{width:110}}><Input label="Copies each" type="number" min="1" max="20" value={lblCopies} onChange={e=>setLblCopies(e.target.value)}/></div>
              {sz.mode==="sheet"&&<div style={{width:150}}><Input label="Skip used labels" type="number" min="0" max={sz.perPage-1} value={lblSkip} onChange={e=>setLblSkip(e.target.value)}/></div>}
            </div>
            <div style={{fontSize:11,color:C.textLight}}>{sz.mode==="sheet"?<>Print on <b>Letter</b>, scale <b>100%</b>, margins <b>None</b>, headers &amp; footers <b>off</b>.</>:<>Paper size <b>4" × 6"</b>, scale <b>100%</b>, margins <b>None</b>.</>}</div>
            <div style={{display:"flex",gap:8}}>
              <Btn variant="navy" onClick={()=>go(true)}>🖨️ Print {total} Label{total!==1?"s":""}</Btn>
              <Btn variant="outline" onClick={()=>go(false)}>👁 Preview</Btn>
            </div>
          </div>;
        })()}
      </div>

      {/* Status actions */}
      <div style={{display:"grid",gap:6}}>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
          {lpIsPrep(status)&&<>
            <Btn variant={fabricatorId?"navy":"outline"} disabled={busy} onClick={()=>changeStatus("Sent to Fabricator")} style={{...wide,flex:"2 1 180px"}}>🏭 Send to Fabricator</Btn>
            <Btn variant={fabricatorId?"outline":"navy"} disabled={busy} onClick={()=>changeStatus("Shipped")} style={wide}>🚚 Ship to Customer</Btn>
            <Btn variant="danger" disabled={busy} onClick={()=>changeStatus("Cancelled")} style={wide}>Cancel LP</Btn>
          </>}
          {lpAtFabricator(status)&&<>
            <Btn variant="navy" disabled={busy} onClick={()=>changeStatus("Shipped")} style={{...wide,flex:"2 1 180px"}}>🚚 Mark Shipped to Customer</Btn>
            <Btn variant="outline" disabled={busy} onClick={()=>changeStatus("Open")} style={wide}>Back to Open</Btn>
          </>}
          {status==="Shipped"&&<>
            <Btn variant="navy" disabled={busy} onClick={()=>changeStatus("Delivered")} style={{...wide,flex:"2 1 180px"}}>✓ Mark Delivered</Btn>
            <Btn variant="outline" disabled={busy} onClick={()=>changeStatus(lp.fabricator_id||fabricatorId?"Sent to Fabricator":"Open")} style={wide}>Undo Shipped</Btn>
          </>}
          {status==="Delivered"&&<Btn variant="outline" disabled={busy} onClick={()=>changeStatus("Shipped")} style={wide}>Undo Delivered</Btn>}
          {status==="Cancelled"&&<Btn variant="outline" disabled={busy} onClick={()=>changeStatus("Open")} style={wide}>Reopen as Open</Btn>}
        </div>
        {lpAtFabricator(status)&&<div style={{fontSize:12,color:C.textMid}}>Received updates on its own as the fabricator checks items off. The fabricator can also mark Shipped from their screen.</div>}
        {isPending&&type==="Outbound"&&shortLines.length>0&&<div style={{fontSize:12,color:C.warnText}}>{shortLines.length} line{shortLines.length>1?"s":""} not fully picked. You will be asked to confirm before shipping short.</div>}
        {saveNote&&<div style={{fontSize:12,fontWeight:600,color:saveNote[1]}}>{saveNote[0]}</div>}
      </div>

      {order&&status!=="Cancelled"&&<div>
        <Input label="Ship date" type="date" value={shipDate} onChange={e=>setShipDate(e.target.value)} onBlur={saveShipDate}/>
        {isPending&&<ShipDayNote date={shipDate}/>}
        <div style={{fontSize:12,color:C.textMid,marginTop:4}}>Applies to every packing slip on this license plate{otherLps>0?`, and to the ${otherLps} other license plate${otherLps>1?"s":""} on order ${order.id}`:""}.</div>
      </div>}

      <LpAddressPanel addrs={addrs} order={order} onOpenOrder={onOpenOrder} outbound={type==="Outbound"} locked={!isPending} cancelled={status==="Cancelled"}
        fabricators={fabricators} fabricatorId={fabricatorId} onAssign={assignFabricator} actions={actions} isMfg={isMfg}/>

      {/* Editable fields — only when Pending (each saves on its own) */}
      {isPending
        ? <div style={{display:"grid",gap:12}}>
            <Sel label="Type" value={type} onChange={e=>{setType(e.target.value);saveFields({type:e.target.value});}}>
              <option>Outbound</option><option>Inbound</option><option>Transfer</option>
            </Sel>
            {!order&&<><Field label="Sold To">
              <select value={customerId} onChange={e=>{
                const c=customers?.find(x=>x.id===e.target.value);
                setCustomerId(e.target.value);
                if(c) setDestination(c.name);
                saveFields(c?{customer_id:c.id,destination:c.name}:{customer_id:null});
              }} style={{...inputStyle,width:"100%"}}>
                <option value="">Select customer…</option>
                {(customers||[]).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Ship To">
              <input value={destination} onChange={e=>setDestination(e.target.value)}
                onBlur={()=>{ if(destination!==(lp.destination||"")) saveFields({destination}); }}
                placeholder="Customer or location name" style={{...inputStyle,width:"100%"}}/>
            </Field></>}
            <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
              <Field label="Quote Number">
                <input value={quoteNumber} onChange={e=>setQuoteNumber(e.target.value)}
                  onBlur={()=>{ if(quoteNumber!==(lp.quote_number||"")) saveFields({quote_number:quoteNumber||null}); }}
                  placeholder="e.g. 4113" style={inputStyle}/>
              </Field>
              <Field label="P.O. Number">
                <input value={poNumber} onChange={e=>setPoNumber(e.target.value)}
                  onBlur={()=>{ if(poNumber!==(lp.po_number||"")) saveFields({po_number:poNumber||null}); }}
                  placeholder="e.g. 26-200-02" style={inputStyle}/>
              </Field>
            </div>
            <div>
              <Field label="Packing Slip Type">
                <div style={{display:"flex",gap:8}}>
                  <select value={packingSlipType} onChange={e=>{setPackingSlipType(e.target.value);saveFields({packing_slip_type:e.target.value||null});}} style={{...inputStyle,flex:1}}>
                    <option value="">Select type…</option>
                    {(packingSlipTypes||[]).map(t=><option key={t.id} value={t.name}>{t.name}</option>)}
                  </select>
                  <Btn variant="outline" style={{padding:"6px 12px",fontSize:12}} onClick={()=>setAddingType(v=>!v)}>+ New</Btn>
                </div>
              </Field>
              {addingType&&<div style={{display:"flex",gap:8,marginTop:8}}>
                <input value={newTypeInput} onChange={e=>setNewTypeInput(e.target.value)} onKeyDown={e=>e.key==="Enter"&&addCustomType()}
                  placeholder="e.g. Bulk Parts" style={{...inputStyle,flex:1}}/>
                <Btn onClick={addCustomType} disabled={!newTypeInput.trim()}>Add</Btn>
              </div>}
            </div>
          </div>
        : <div style={{display:"grid",gap:12}}>
            <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
              {[["Created",lp.createdAt||lp.created_at],["Line Items",items.length],["Total Qty",items.reduce((a,b)=>a+b.qty,0)]].map(([l,v])=>(
                <div key={l}><div style={{fontSize:11,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:3}}>{l}</div>
                  <div style={{fontFamily:["Line Items","Total Qty"].includes(l)?"monospace":"sans-serif",fontSize:["Line Items","Total Qty"].includes(l)?22:14,fontWeight:700,color:C.navy}}>{v}</div></div>
              ))}
            </div>
            {lp.packing_slip_type&&<div><div style={{fontSize:11,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:3}}>Packing Slip Type</div><Badge color="gray">📋 {lp.packing_slip_type}</Badge></div>}
            {(lp.quote_number||lp.po_number)&&<div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
              {lp.quote_number&&<div><div style={{fontSize:11,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:3}}>Quote Number</div><div style={{fontFamily:"monospace",fontSize:14,fontWeight:700,color:C.navy}}>{lp.quote_number}</div></div>}
              {lp.po_number&&<div><div style={{fontSize:11,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:3}}>P.O. Number</div><div style={{fontFamily:"monospace",fontSize:14,fontWeight:700,color:C.navy}}>{lp.po_number}</div></div>}
            </div>}
          </div>
      }

      {/* Picking happens on its own full-screen view */}
      {canPick&&(()=>{ const pr=lpPickProgress(items); return (
        <div style={{background:"#FFF8E8",border:`1.5px solid ${C.amber}`,borderRadius:7,padding:12,display:"grid",gap:8}}>
          <div style={{fontWeight:800,fontSize:12,color:C.navy,letterSpacing:1,textTransform:"uppercase"}}>Picking · {pr.picked} of {pr.qty} picked</div>
          <Btn variant="navy" style={{justifyContent:"center",minHeight:48,fontSize:15}} onClick={async()=>{
            if(!(await flushItems())) return;
            onStartPick?.(lp.id);
          }}>▶ Open picking screen</Btn>
        </div>);})()}
      {pickMsg&&<div style={{fontSize:12,fontWeight:600,color:pickMsg.ok?"#1A6B42":C.red}}>{pickMsg.ok?"✓ ":"⚠ "}{pickMsg.text}</div>}

      {/* Line items — editable when Pending */}
      <div>
        <SectionTitle>Shipment Contents ({items.length} items · {items.reduce((a,b)=>a+b.qty,0)} total qty)</SectionTitle>
        {hasChecklist&&<div style={{background:"#EBF2FA",border:"1px solid #9DC3E6",borderRadius:7,padding:"8px 12px",marginBottom:8,fontSize:12}}>
          <div style={{fontWeight:700,color:C.navy}}>Checklist · {checkedCount} of {items.length} checked{directOpen.length>0?` · ${directOpen.length} direct-ship / fabricator-stock item${directOpen.length>1?"s":""} outstanding`:""}</div>
        </div>}
        {!lpIsPrep(lp.status)&&lp.status!=="Cancelled"&&shortLines.length>0&&type==="Outbound"&&(
          <div style={{background:"#FFF0F2",border:`1px solid ${C.redBorder}`,borderRadius:6,padding:"8px 12px",marginBottom:8,fontSize:12,color:C.red,fontWeight:700}}>
            ⚠ Shipped short — {shortLines.map(it=>`${it.partId} (${it.qty-pickedOf(it)} short)`).join(", ")}
          </div>
        )}
        {stockAvail&&stockAvail.summary.lines-stockAvail.summary.picked>0&&<div style={{background:stockAvail.summary.out?C.redLight:stockAvail.summary.partial?C.warnBg:C.greenBg,border:`1px solid ${stockAvail.summary.out?C.redBorder:stockAvail.summary.partial?C.warnBdr:C.greenBdr}`,borderRadius:6,padding:"8px 12px",marginBottom:8,fontSize:12}}>
          <div style={{marginBottom:4}}><ShipDateTag date={stockAvail.shipDate}/></div>
          <StockSummary summary={stockAvail.summary}/>
        </div>}
        {items.map((it,i)=>{
          const p=parts.find(x=>x.id===it.partId);
          return (
            <div key={i} style={{border:`1.5px solid ${pickedOf(it)>=it.qty&&canPick?"#6FBF8E":C.border}`,background:pickedOf(it)>=it.qty&&canPick?"#F1FAF4":C.white,borderRadius:7,padding:12,marginBottom:8,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
              <div style={{flex:1}}>
                {p?.image_url&&<img src={p.image_url} alt={it.partId} style={{width:40,height:40,objectFit:"cover",borderRadius:4,float:"right",marginLeft:8}}/>}
                <BarcodeDisplay code={it.partId}/>
                <div style={{fontWeight:700,fontSize:13,color:C.navy,marginTop:4}}>{p?.description||"—"}</div>
                <div style={{fontSize:11,color:C.textLight,marginTop:2}}>{p?.category} · {p?.uom}{p?.location&&!isDirect(it)?` · 📍 ${p.location}`:""}</div>
                {it.substituted_from&&<div style={{fontSize:11,color:C.amber,fontWeight:700,marginTop:2}}>⇄ Replaces {it.substituted_from}</div>}
                {p&&!isActive(p)&&isPending&&<div style={{fontSize:11,color:C.red,fontWeight:700,marginTop:2}}>⚠ Inactive part. Use ⇄ to substitute its replacement.</div>}
                {(it.list||it.box)&&<div style={{fontSize:11,color:C.textMid,marginTop:2}}>📋 {it.list}{it.box&&it.box!==it.list?` · ${it.box}`:""}</div>}
                {it.source==="fabricator"&&<div style={{marginTop:4,fontSize:12,color:"#1D4E89",fontWeight:700,display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>🏭 Ships from fabricator stock at
                  {isPending||lpAtFabricator(status)
                    ? <select value={it.from_fab||""} onChange={e=>{ const v=e.target.value||null; queueItemsSave(itemsRef.current.map((x,k)=>k===i?{...x,from_fab:v}:x)); }} style={{...inputStyle,padding:"2px 6px",fontSize:12,width:"auto"}}>
                        <option value="">— choose —</option>
                        {(fabricators||[]).filter(f=>f.active||f.id===it.from_fab).map(f=>{ const h=(p?.fabStock||[]).find(r=>r.fabricator_id===f.id)?.qty||0; return <option key={f.id} value={f.id}>{f.name} ({h} on hand)</option>; })}
                      </select>
                    : <span>{(fabricators||[]).find(f=>f.id===it.from_fab)?.name||"—"}</span>}
                  <span style={{fontWeight:400,color:C.textLight}}>(comes off their count when this plate ships)</span></div>}
                {it.source==="direct"&&<div style={{marginTop:4,fontSize:12,color:C.amber,fontWeight:700}}>🚚 Ships direct from {it.supplier||"supplier"}{it.supplier_po?` · PO ${it.supplier_po}`:""}{it.direct_status?` · ${it.direct_status}`:""} <span style={{fontWeight:400,color:C.textLight}}>(not from TGO stock)</span></div>}
                {hasChecklist&&<div style={{marginTop:6}}><button onClick={()=>toggleCheck(i)} style={{border:`1.5px solid ${it.checked?"#6FBF8E":C.border}`,background:it.checked?"#F1FAF4":C.white,color:it.checked?C.greenText:C.textMid,borderRadius:5,padding:"3px 10px",fontSize:12,fontWeight:700,cursor:"pointer"}}>{it.checked?"✓ Checked":"☐ Check off"}</button>{it.checked&&it.checked_by&&<span style={{fontSize:11,color:C.textLight,marginLeft:8}}>{it.checked_by}{it.checked_at?` · ${new Date(it.checked_at).toLocaleDateString()}`:""}</span>}</div>}
                {it.issue&&<div style={{marginTop:6,border:`1px solid ${it.issue.resolved_at?"#6FBF8E":C.redBorder}`,background:it.issue.resolved_at?"#F1FAF4":C.redLight,borderRadius:5,padding:"6px 10px",fontSize:12,color:it.issue.resolved_at?C.greenText:C.red}}>
                  <b>⚠ {issueLabel(it.issue.type)}</b>{it.issue.note?` — ${it.issue.note}`:""} <span style={{color:C.textLight}}>({it.issue.by}{it.issue.at?`, ${new Date(it.issue.at).toLocaleString()}`:""})</span>
                  <PhotoThumbs paths={it.issue.photos}/>
                  <button onClick={()=>toggleResolved(i)} style={{marginTop:6,border:`1px solid ${C.border}`,background:C.white,borderRadius:4,padding:"2px 10px",fontSize:12,cursor:"pointer",color:C.textMid}}>{it.issue.resolved_at?"Reopen":"Mark resolved"}</button>
                </div>}
                {!isDirect(it)&&(canPick||pickedOf(it)>0)&&!it.no_stock&&<div style={{display:"flex",alignItems:"center",gap:8,marginTop:6}}>
                  <Badge color={pickedOf(it)>=it.qty?"green":pickedOf(it)>0?"amber":"gray"}>Picked {pickedOf(it)} / {it.qty}</Badge>
                  {canPick&&<>
                    <button onClick={()=>pick(it.partId,1,i)} disabled={pickedOf(it)>=it.qty} style={{border:`1px solid ${C.border}`,background:C.white,borderRadius:4,padding:"2px 8px",fontSize:12,cursor:"pointer"}}>+1</button>
                    <button onClick={()=>unpick(it.partId,i)} disabled={pickedOf(it)<=0} style={{border:`1px solid ${C.border}`,background:C.white,borderRadius:4,padding:"2px 8px",fontSize:12,cursor:"pointer"}}>↩ Undo</button>
                  </>}
                </div>}
                {stockAvail&&<div style={{marginTop:4}}><StockStatusLine a={stockAvail.byIdx.get(i)} uom={p?.uom||""}/></div>}
              </div>
              <div style={{display:"flex",alignItems:"center",gap:6,flexShrink:0,marginLeft:10}}>
                {isPending&&<>
                  <button onClick={()=>updateQty(i,it.qty-1)} style={{width:28,height:28,borderRadius:4,border:`1px solid ${C.border}`,background:C.white,cursor:"pointer"}}>−</button>
                </>}
                <div style={{textAlign:"center"}}>
                  {isPending
                    ? <input type="number" min="1" value={it.qty} onChange={e=>updateQty(i,e.target.value)}
                        style={{...inputStyle,width:56,textAlign:"center",fontFamily:"monospace",fontWeight:700,fontSize:16,padding:"4px"}}/>
                    : <div style={{fontFamily:"monospace",fontSize:24,fontWeight:700,color:C.amber}}>{it.qty}</div>
                  }
                  <div style={{fontSize:11,color:C.textLight}}>{p?.uom}</div>
                </div>
                {isPending&&<>
                  <button onClick={()=>updateQty(i,it.qty+1)} style={{width:28,height:28,borderRadius:4,border:`1px solid ${C.border}`,background:C.white,cursor:"pointer"}}>+</button>
                  <button title="Substitute another part for this one" onClick={async()=>{ if(await flushItems()) setSubFrom(it.partId); }} style={{width:28,height:28,borderRadius:4,border:`1px solid ${C.border}`,background:C.white,cursor:"pointer",color:C.navy,fontSize:13}}>⇄</button>
                  <button onClick={()=>removeItem(i)} style={{width:28,height:28,borderRadius:4,border:`1px solid ${C.redBorder}`,background:C.white,cursor:"pointer",color:C.red,fontSize:13}}>✕</button>
                </>}
              </div>
            </div>
          );
        })}

        {subFrom&&<SubstitutePartModal order={lp.order_id?{id:lp.order_id}:null} lp={lp} fromChoices={[...new Set(items.map(i=>i.partId))]} defaultFrom={subFrom}
          parts={parts} lps={lps.length?lps:[lp]} actions={actions} onClose={()=>setSubFrom(null)} onDone={t=>setPickMsg({ok:true,text:t.replace(/^✓ /,"")})}/>}
        {/* Add item — only when Pending */}
        {isPending&&availParts.length>0&&(
          <div style={{background:"#EBF2FA",border:"1px solid #9DC3E6",borderRadius:7,padding:12,marginTop:8,display:"flex",flexWrap:"wrap",gap:8,alignItems:"flex-end"}}>
            <div style={{flex:"1 1 100%",minWidth:0}}>
              <PartPicker parts={availParts} value={addPartId} onChange={setAddPartId} placeholder="Add a part: search no. or description…"/>
            </div>
            <input type="number" min="1" value={addQty} onChange={e=>setAddQty(e.target.value)}
              style={{...inputStyle,width:64,fontFamily:"monospace"}} placeholder="Qty"/>
            <Btn variant="outline" onClick={addItem} disabled={!addPartId}>Add</Btn>
          </div>
        )}
      </div>
    </div>
  </Modal>;
}

// ═══ REPLENISHMENT UI START ═══════════════════════════════════════════════════
// ─── Shared helpers for the replenishment tabs ───────────────────────────────
const localToday = () => { const d=new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; };
const fmtDate = (s) => s ? new Date(s+"T00:00:00").toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"}) : "—";
const money = (n) => n==null ? "—" : `$${(+n).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const LINE_STATUSES = ["PO Signed","Lists Draft","Lists Final","Released","Staged","Shipped","Cancelled"];
const lineStatusColor = (s) => ({"PO Signed":"gray","Lists Draft":"amber","Lists Final":"blue","Released":"navy","Staged":"navy","Shipped":"green","Cancelled":"red"}[s]||"gray");
// Requisitions: the app's request for parts. TGO places the actual purchase order in QuickBooks
// (the system of record), and its QuickBooks PO # is added to the requisition when TGO has it.
// Draft → Submitted (sent to TGO) → Ordered (TGO placed it in QuickBooks) → Partially Received → Received, or Cancelled.
// "Sent" is the old name for Ordered, kept so any older rows still read correctly.
const PO_STATUSES = ["Draft","Submitted","Ordered","Partially Received","Received","Cancelled"];
const poStatusColor = (s) => ({"Draft":"gray","Submitted":"navy","Ordered":"blue","Sent":"blue","Partially Received":"amber","Received":"green","Cancelled":"red"}[s]||"gray");
const reqStatusLabel = (s) => s==="Sent"?"Ordered":s;
const FLAG_LABELS = {
  expedite:"Expedite", expedite_open_po:"Chase open order", po_arrives_late:"Order arrives late", no_supplier:"No supplier",
  lead_time_unknown:"Lead time unknown", shortage_but_do_not_reorder:"Short · no-reorder item",
  undated_demand:"Undated demand", paint_start_missing:"Paint date missing",
};
const flagColor = (f) => (["expedite","expedite_open_po","po_arrives_late","no_supplier","shortage_but_do_not_reorder"].includes(f) ? "red" : "amber");

function useRun(){
  const [busy,setBusy]=useState(false);
  const run=async(fn)=>{ setBusy(true); try{ await fn(); return true; }catch(e){ alert(e.message||String(e)); return false; }finally{ setBusy(false); } };
  return [busy,run];
}

function SubTabs({ value, onChange, items }) {
  return <div style={{display:"flex",gap:8,marginBottom:18,flexWrap:"wrap"}}>
    {items.map(([id,label])=><button key={id} onClick={()=>onChange(id)} style={{background:value===id?C.navy:C.white,color:value===id?C.amber:C.navy,border:`1.5px solid ${value===id?C.navy:C.border}`,borderRadius:6,padding:"8px 16px",fontSize:13,fontWeight:700,cursor:"pointer"}}>{label}</button>)}
  </div>;
}

// Type or pick a SKU from the catalog (works with 100+ parts).
// Type-ahead part search: matches new #, old #, CT- id or description. value = selected part id.
function PartPicker({ parts, value, onChange, placeholder="Search part no. or description…" }) {
  const match=parts.find(p=>p.id===value);
  const [q,setQ]=useState(value||"");
  const [open,setOpen]=useState(false);
  const [hi,setHi]=useState(0);
  const selfChange=useRef(false);
  useEffect(()=>{ if(selfChange.current){ selfChange.current=false; return; } setQ(value||""); },[value]);   // parent reset/set
  const results=useMemo(()=>{
    const s=q.trim().toLowerCase();
    const pool=parts.filter(isActive);
    const list=s?pool.filter(p=>partMatchesSearch(p,s)):pool;
    const score=p=>{ const id=p.id.toLowerCase();
      if(id===s||String(p.new_part_no??"").toLowerCase()===s||String(p.legacy_part_no??"").toLowerCase()===s) return 0;
      if(id.startsWith(s)||id.replace(/^ct-/,"").startsWith(s)) return 1;
      if((p.description||"").toLowerCase().startsWith(s)) return 2; return 3; };
    return [...list].sort((a,b)=>score(a)-score(b)||a.id.localeCompare(b.id)).slice(0,8);
  },[q,parts]);
  function choose(p){ selfChange.current=true; setQ(p.id); setOpen(false); onChange(p.id); }
  function onKey(e){
    if(e.key==="ArrowDown"){ e.preventDefault(); setOpen(true); setHi(h=>Math.min(h+1,results.length-1)); }
    else if(e.key==="ArrowUp"){ e.preventDefault(); setHi(h=>Math.max(h-1,0)); }
    else if(e.key==="Enter"&&open&&results[hi]){ e.preventDefault(); choose(results[hi]); }
    else if(e.key==="Escape"&&open){ e.preventDefault(); setOpen(false); }   // close the list, not the popup
  }
  return <div style={{position:"relative"}}>
    <input value={q} onChange={e=>{ setQ(e.target.value); setOpen(true); setHi(0); if(value){ selfChange.current=true; onChange(""); } }}
      onFocus={()=>setOpen(true)} onBlur={()=>setTimeout(()=>setOpen(false),120)} onKeyDown={onKey}
      placeholder={placeholder} autoCapitalize="off" autoCorrect="off" spellCheck={false} role="combobox" aria-expanded={open} aria-autocomplete="list"
      style={{...inputStyle,width:"100%",fontSize:15,minHeight:44}}/>
    {open&&<div role="listbox" style={{position:"absolute",left:0,right:0,top:"calc(100% + 4px)",zIndex:20,background:C.white,border:`1.5px solid ${C.border}`,borderRadius:8,boxShadow:"0 10px 28px rgba(28,43,58,.18)",maxHeight:300,overflowY:"auto"}}>
      {results.length===0&&<div style={{padding:"12px 14px",fontSize:13,color:C.textLight}}>No matching parts.</div>}
      {results.map((p,i)=><div key={p.id} role="option" aria-selected={i===hi} onMouseDown={e=>{e.preventDefault();choose(p);}} onMouseEnter={()=>setHi(i)}
        style={{padding:"8px 12px",minHeight:44,boxSizing:"border-box",cursor:"pointer",background:i===hi?"#EEF3F8":C.white,borderBottom:`1px solid ${C.border}`,display:"flex",gap:10,alignItems:"center"}}>
        <div style={{flex:1,minWidth:0}}>
          <div style={{fontFamily:"monospace",fontSize:13,fontWeight:700,color:C.amber}}>{p.id} <LegacyNote p={p}/></div>
          <div style={{fontSize:13,color:C.navy,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p.description}</div>
        </div>
        <div style={{textAlign:"right",fontSize:11,color:C.textLight,flexShrink:0}}>{p.location?`📍 ${p.location}`:""}<div>{p.stock??0} {p.uom||"EA"}</div></div>
      </div>)}
    </div>}
    {value&&match&&!open&&<div style={{fontSize:11,marginTop:3,color:C.textMid}}>{match.description}</div>}
    {!value&&q.trim()&&!open&&<div style={{fontSize:11,marginTop:3,color:C.red}}>Pick a part from the list</div>}
  </div>;
}

function downloadCsv(filename, rows){
  const cell=(v)=>{ const t=String(v ?? ""); return /[",\n]/.test(t) ? `"${t.replace(/"/g,'""')}"` : t; };
  const blob=new Blob([rows.map(r=>r.map(cell).join(",")).join("\n")],{type:"text/csv"});
  const url=URL.createObjectURL(blob); const a=document.createElement("a");
  a.href=url; a.download=filename; a.click(); URL.revokeObjectURL(url);
}

function printPurchaseOrder({ po, supplier, lines, parts }) {
  const rows=lines.map(l=>{
    const p=parts.find(x=>x.id===l.part_id);
    const ext=l.unit_cost!=null?l.qty*l.unit_cost:null;
    return `<tr><td class="m">${esc(l.part_id)}</td><td class="m">${esc(l.mfg_part_no||"—")}</td><td>${esc(p?.description||"")}</td><td class="r">${esc(l.qty)}</td><td class="r">${l.unit_cost!=null?esc(money(l.unit_cost)):"—"}</td><td class="r">${ext!=null?esc(money(ext)):"—"}</td><td>${esc(fmtDate(l.needed_by))}</td></tr>`;
  }).join("");
  const total=lines.reduce((s,l)=>s+(l.unit_cost!=null?l.qty*l.unit_cost:0),0);
  const w=window.open("","_blank");
  if(!w){ alert("Allow pop-ups to print."); return; }
  w.document.write(`<!DOCTYPE html><html><head><title>${esc(po.id||"Draft requisition")}</title><style>
    *{box-sizing:border-box}body{font-family:Arial,sans-serif;padding:28px;color:#1C2B3A;max-width:820px;margin:0 auto}
    .top{display:flex;justify-content:space-between;border-bottom:4px solid #F5A623;padding-bottom:10px;margin-bottom:16px}
    h1{margin:0;font-size:22px}.sub{font-size:11px;color:#8A9BB0;letter-spacing:2px;text-transform:uppercase}
    .po{text-align:right}.po b{font-size:18px;font-family:monospace}
    .meta{display:flex;gap:40px;margin-bottom:16px;font-size:12px}.meta div b{display:block;font-size:10px;color:#8A9BB0;text-transform:uppercase;letter-spacing:.6px;margin-bottom:2px}
    table{width:100%;border-collapse:collapse;font-size:12px}th{background:#1C2B3A;color:#fff;text-align:left;padding:7px 8px;font-size:10px;text-transform:uppercase;letter-spacing:.5px}
    td{padding:7px 8px;border-bottom:1px solid #E0E3E7}.m{font-family:monospace}.r{text-align:right}
    .total{text-align:right;margin-top:12px;font-size:15px;font-weight:700}.notes{margin-top:18px;font-size:12px;color:#4A5568}
    @media print{body{padding:8px}}</style></head><body onload="window.print()">
    <div class="top"><div><h1>ChlorTainer</h1><div class="sub">TGO Technologies, Inc. · Purchase Requisition</div></div>
    <div class="po"><b>${esc(po.id||"DRAFT")}</b><div>${esc(reqStatusLabel(po.status||"Draft"))}</div></div></div>
    <div class="meta">
      <div><b>Supplier</b>${esc(supplier?.name||"—")}<br>${esc(supplier?.contact||"")}<br>${esc(supplier?.phone||"")}</div>
      <div><b>QuickBooks PO #</b>${esc(po.qbo_po_number||"—")}</div>
      <div><b>Submitted</b>${esc(fmtDate(po.submitted_date))}</div>
      <div><b>Order date</b>${esc(fmtDate(po.order_date))}</div>
      <div><b>Expected</b>${esc(fmtDate(po.expected_date))}</div>
    </div>
    <table><thead><tr><th>SKU</th><th>Supplier Part No.</th><th>Description</th><th class="r">Qty</th><th class="r">Unit</th><th class="r">Extended</th><th>Needed by</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="total">Total: ${esc(money(total))}</div>
    ${po.notes?`<div class="notes"><b>Notes:</b> ${esc(po.notes)}</div>`:""}
  </body></html>`);
  w.document.close();
}

// ─── Control Lists Tab ───────────────────────────────────────────────────────
function NewNameForm({ label, onCreate, onCancel }) {
  const [name,setName]=useState(""); const [desc,setDesc]=useState(""); const [busy,run]=useRun();
  return <div style={{background:"#EBF2FA",border:"1px solid #9DC3E6",borderRadius:8,padding:12,display:"grid",gap:8,marginBottom:12}}>
    <Input label={label} value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Dual 150"/>
    <Input label="Description (optional)" value={desc} onChange={e=>setDesc(e.target.value)}/>
    <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
      <Btn variant="outline" onClick={onCancel}>Cancel</Btn>
      <Btn disabled={!name.trim()||busy} onClick={()=>run(async()=>{await onCreate({name,description:desc});})}>{busy?"Saving…":"Create"}</Btn>
    </div>
  </div>;
}

function NameHeader({ record, onSave, onDelete, deleteLabel }) {
  const [name,setName]=useState(record.name); const [desc,setDesc]=useState(record.description||""); const [busy,run]=useRun();
  const dirty = name!==record.name || desc!==(record.description||"");
  return <div style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:8,padding:14,marginBottom:12,display:"grid",gap:10}}>
    <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:10}}>
      <Input label="Name" value={name} onChange={e=>setName(e.target.value)}/>
      <Input label="Description" value={desc} onChange={e=>setDesc(e.target.value)}/>
    </div>
    <div style={{display:"flex",gap:8,justifyContent:"space-between",alignItems:"center"}}>
      <span style={{fontFamily:"monospace",fontSize:11,color:C.textLight}}>{record.id}</span>
      <div style={{display:"flex",gap:8}}>
        <Btn variant="danger" disabled={busy} onClick={()=>{ if(window.confirm(`${deleteLabel} "${record.name}"? This cannot be undone.`)) run(()=>onDelete(record.id)); }}>Delete</Btn>
        <Btn disabled={!dirty||!name.trim()||busy} onClick={()=>run(()=>onSave({id:record.id,name,description:desc}))}>{busy?"Saving…":"Save"}</Btn>
      </div>
    </div>
  </div>;
}

function LineEditor({ title, subtitle, lines, parts, qtyLabel, onAdd, onQty, onRemove }) {
  const [partId,setPartId]=useState(""); const [qty,setQty]=useState(1); const [busy,run]=useRun();
  const valid = parts.some(p=>p.id===partId) && +qty>0;
  const q = (l) => l.qty_per_unit ?? l.qty;
  return <div style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:8,padding:14,marginBottom:12}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",marginBottom:8,gap:8,flexWrap:"wrap"}}>
      <span style={{fontWeight:800,fontSize:14,color:C.navy}}>{title} <span style={{fontWeight:600,color:C.textLight,fontSize:12}}>({lines.length})</span></span>
      <span style={{fontSize:11,color:C.textLight}}>{subtitle}</span>
    </div>
    {lines.length===0&&<div style={{fontSize:12,color:C.textLight,padding:"6px 0"}}>No parts yet.</div>}
    {lines.map(l=>{
      const p=parts.find(x=>x.id===l.part_id);
      return <div key={l.id} style={{display:"flex",alignItems:"center",gap:10,padding:"6px 0",borderBottom:`1px solid ${C.border}`,flexWrap:"wrap"}}>
        <span style={{fontFamily:"monospace",fontSize:12,color:C.amber,fontWeight:700,minWidth:96}}>{l.part_id}</span>
        <span style={{flex:"1 1 160px",fontSize:12,color:C.textMid}}>{p?.description||"—"}</span>
        <input key={l.id+":"+q(l)} type="number" min="0.01" step="any" defaultValue={q(l)}
          onBlur={e=>{const v=+e.target.value; if(v>0&&v!==+q(l)) run(()=>onQty(l,v));}}
          style={{...inputStyle,width:70,padding:"4px 8px",textAlign:"center",fontFamily:"monospace",fontWeight:700}}/>
        <span style={{fontSize:11,color:C.textLight,minWidth:54}}>{qtyLabel}</span>
        <button disabled={busy} onClick={()=>{ if(window.confirm(`Remove ${l.part_id}?`)) run(()=>onRemove(l)); }}
          style={{width:26,height:26,borderRadius:4,border:`1px solid ${C.redBorder}`,background:C.white,cursor:"pointer",color:C.red,fontSize:12}}>✕</button>
      </div>;
    })}
    <div style={{display:"flex",gap:8,marginTop:10,alignItems:"flex-start",flexWrap:"wrap"}}>
      <div style={{flex:"2 1 200px"}}><PartPicker parts={parts} value={partId} onChange={setPartId}/></div>
      <input type="number" min="0.01" step="any" value={qty} onChange={e=>setQty(e.target.value)} style={{...inputStyle,width:70,textAlign:"center",fontFamily:"monospace"}}/>
      <Btn variant="outline" disabled={!valid||busy} onClick={()=>run(async()=>{await onAdd(partId,+qty);setPartId("");setQty(1);})}>+ Add</Btn>
    </div>
  </div>;
}

// ─── Control List import (CSV) ───────────────────────────────────────────────
// One row per part line: vessel_model, list_type, part, qty_per_unit, notes.
// Row order in the file = line order on the checklist. Each vessel model + list in the
// file is replaced as a whole (lines not in the file are removed), or merged if chosen.
function parseCsvText(text){
  const rows=[]; let row=[], cell="", q=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(q){ if(ch==='"'){ if(text[i+1]==='"'){cell+='"';i++;} else q=false; } else cell+=ch; }
    else if(ch==='"') q=true;
    else if(ch===","){ row.push(cell); cell=""; }
    else if(ch==="\n"||ch==="\r"){ if(ch==="\r"&&text[i+1]==="\n") i++; row.push(cell); rows.push(row); row=[]; cell=""; }
    else cell+=ch;
  }
  if(cell!==""||row.length){ row.push(cell); rows.push(row); }
  return rows.map(r=>r.map(c=>c.trim())).filter(r=>r.some(c=>c!==""));
}
const CL_COLUMNS=["vessel_model","list_type","part","qty_per_unit","notes"];
function ControlListImportModal({ vesselModels, controlLines, parts, packingSlipTypes, actions, onClose }){
  const [plan,setPlan]=useState(null);       // {rows:[...], groups:[...], newModels:[], newTypes:[]}
  const [mode,setMode]=useState("replace");
  const [busy,setBusy]=useState(false);
  const [done,setDone]=useState(null);
  const [err,setErr]=useState("");
  const fileRef=useRef(null);
  const norm=s=>String(s||"").trim().toLowerCase();

  function analyse(text){
    const all=parseCsvText(text);
    if(!all.length){ setErr("The file is empty."); return; }
    const head=all[0].map(norm);
    const hasHeader=head.includes("vessel_model")||head.includes("part");
    const idx=c=>{ if(!hasHeader) return CL_COLUMNS.indexOf(c); const alias={vessel_model:["vessel_model","vessel model","model"],list_type:["list_type","list type","list","packing list"],part:["part","part_id","part #","part no","sku"],qty_per_unit:["qty_per_unit","qty","quantity","qty per vessel"],notes:["notes","note"]}[c]; return head.findIndex(h=>alias.includes(h)); };
    const col=Object.fromEntries(CL_COLUMNS.map(c=>[c,idx(c)]));
    if(col.vessel_model<0||col.list_type<0||col.part<0||col.qty_per_unit<0){ setErr("The file needs columns vessel_model, list_type, part and qty_per_unit."); return; }
    const data=hasHeader?all.slice(1):all;
    const newModels=new Set(), newTypes=new Set();
    const rows=data.map((r,i)=>{
      const get=c=>col[c]>=0?(r[col[c]]||""):"";
      const mName=get("vessel_model"), lName=get("list_type"), pRaw=get("part"), qRaw=get("qty_per_unit");
      const model=vesselModels.find(m=>norm(m.name)===norm(mName)||norm(m.id)===norm(mName));
      const type=packingSlipTypes.find(t=>norm(t.name)===norm(lName));
      const cands=findPartsByCode(parts,pRaw);
      const out={n:i+(hasHeader?2:1),mName,lName:type?.name||lName,pRaw,qty:+qRaw,notes:get("notes"),modelId:model?.id||null,partId:cands.length===1?cands[0].id:null,problem:""};
      if(!mName) out.problem="No vessel model";
      else if(!lName) out.problem="No list type";
      else if(!pRaw) out.problem="No part";
      else if(cands.length>1) out.problem=`"${pRaw}" matches ${cands.map(c=>c.id).join(" and ")}`;
      else if(!cands.length) out.problem=`Part "${pRaw}" not found`;
      else if(!(out.qty>0)) out.problem=`Quantity "${qRaw}" is not above 0`;
      if(!out.problem){ if(!model) newModels.add(mName); if(!type) newTypes.add(lName); }
      return out;
    });
    const good=rows.filter(r=>!r.problem);
    const keyOf=r=>`${norm(r.mName)}|${norm(r.lName)}`;
    const seen=new Set(); const dupes=[];
    good.forEach(r=>{ const k=keyOf(r)+"|"+r.partId; if(seen.has(k)) dupes.push(r); else seen.add(k); });
    dupes.forEach(r=>{ r.problem=`${r.partId} is listed twice in ${r.mName} · ${r.lName}`; });
    const ok=rows.filter(r=>!r.problem);
    const groups=[...new Map(ok.map(r=>[keyOf(r),{mName:r.mName,lName:r.lName,modelId:r.modelId}])).values()].map(g=>{
      const lines=ok.filter(r=>keyOf(r)===`${norm(g.mName)}|${norm(g.lName)}`);
      const existing=g.modelId?controlLines.filter(c=>c.vessel_model_id===g.modelId&&c.list_type===g.lName):[];
      const removed=existing.filter(c=>!lines.some(l=>l.partId===c.part_id));
      return {...g,lines,existing:existing.length,removed};
    });
    setPlan({rows,groups,newModels:[...newModels],newTypes:[...newTypes]}); setErr("");
  }
  function onFile(e){ const f=e.target.files?.[0]; e.target.value=""; if(!f) return; const rd=new FileReader(); rd.onload=ev=>analyse(String(ev.target.result||"")); rd.readAsText(f); }
  async function run(){
    setBusy(true); setErr("");
    try{ const r=await actions.importControlLists(plan.groups,{mode,newTypes:plan.newTypes}); setDone(r); }
    catch(e){ setErr(e.message||String(e)); }
    setBusy(false);
  }
  function template(){
    const ex=[CL_COLUMNS.join(","),`Dual 150,Main Parts,CT-5109,1,`,`Dual 150,Main Parts,CT-6200,2,`,`Dual 150,Loose Parts,3017,4,old number works too`];
    const blob=new Blob([ex.join("\n")],{type:"text/csv"}); const u=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=u; a.download="chlortainer-control-lists-template.csv"; a.click(); URL.revokeObjectURL(u);
  }
  const bad=plan?plan.rows.filter(r=>r.problem):[];
  const okCount=plan?plan.groups.reduce((s,g)=>s+g.lines.length,0):0;
  const removedCount=plan&&mode==="replace"?plan.groups.reduce((s,g)=>s+g.removed.length,0):0;
  return <Modal title="Import control lists from CSV" width={900} onClose={onClose} confirmClose={plan&&!done?"Discard this import? Nothing has been saved yet.":null}>
    <div style={{display:"grid",gap:14}}>
      {!plan&&!done&&<>
        <div style={{background:C.offWhite,borderRadius:8,padding:14,fontSize:13,color:C.textMid,display:"grid",gap:8}}>
          <div>One row per part line, in checklist order. Columns:</div>
          <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{CL_COLUMNS.map(c=><span key={c} style={{background:c==="notes"?"#E8EDF2":C.amber,color:C.navy,borderRadius:4,padding:"2px 8px",fontSize:11,fontFamily:"monospace",fontWeight:700}}>{c}</span>)}</div>
          <div style={{fontSize:12}}>Vessel models are matched by name, and new ones are created. Parts match on the CT- number, new number or old number. List types: {packingSlipTypes.map(t=>t.name).join(", ")}.</div>
          <div><Btn variant="outline" style={{fontSize:12,padding:"5px 12px"}} onClick={template}>⬇️ Download template</Btn></div>
        </div>
        <input ref={fileRef} type="file" accept=".csv,text/csv" style={{display:"none"}} onChange={onFile}/>
        <Btn style={{justifyContent:"center",minHeight:48}} onClick={()=>fileRef.current?.click()}>📂 Choose CSV file</Btn>
        {err&&<div style={{color:C.red,fontSize:13}}>⚠ {err}</div>}
      </>}
      {plan&&!done&&<>
        <div style={{display:"flex",gap:10,flexWrap:"wrap",fontSize:13}}>
          <Badge color="green">{okCount} lines ready</Badge>
          {bad.length>0&&<Badge color="red">{bad.length} rows skipped</Badge>}
          {plan.newModels.length>0&&<Badge color="blue">New models: {plan.newModels.join(", ")}</Badge>}
          {plan.newTypes.length>0&&<Badge color="amber">New list types: {plan.newTypes.join(", ")}</Badge>}
        </div>
        <div style={{display:"flex",gap:16,flexWrap:"wrap",fontSize:13}}>
          <label style={{display:"flex",gap:6,alignItems:"center"}}><input type="radio" checked={mode==="replace"} onChange={()=>setMode("replace")}/> <b>Replace</b> each list in the file (lines not in the file are removed)</label>
          <label style={{display:"flex",gap:6,alignItems:"center"}}><input type="radio" checked={mode==="merge"} onChange={()=>setMode("merge")}/> <b>Merge</b> (add or update; keep other lines)</label>
        </div>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:12}}>
          <thead><tr style={{background:C.navy,color:"#fff",textAlign:"left"}}><th style={{padding:"6px 8px"}}>Vessel model</th><th style={{padding:"6px 8px"}}>List</th><th style={{padding:"6px 8px"}}>Lines in file</th><th style={{padding:"6px 8px"}}>Lines now</th><th style={{padding:"6px 8px"}}>Removed</th></tr></thead>
          <tbody>{plan.groups.map((g,i)=><tr key={i} style={{borderBottom:`1px solid ${C.border}`}}>
            <td style={{padding:"6px 8px",fontWeight:700}}>{g.mName}{!g.modelId&&<span style={{color:C.textLight,fontWeight:400}}> (new)</span>}</td>
            <td style={{padding:"6px 8px"}}>{g.lName}</td><td style={{padding:"6px 8px"}}>{g.lines.length}</td><td style={{padding:"6px 8px"}}>{g.existing}</td>
            <td style={{padding:"6px 8px",color:mode==="replace"&&g.removed.length?C.red:C.textLight}}>{mode==="replace"?(g.removed.length?g.removed.map(r=>r.part_id).join(", "):"—"):"kept"}</td></tr>)}</tbody>
        </table>
        {bad.length>0&&<div style={{background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:10,fontSize:12,color:C.red,maxHeight:160,overflowY:"auto"}}>
          {bad.map(r=><div key={r.n}>Row {r.n}: {r.problem}</div>)}</div>}
        {err&&<div style={{color:C.red,fontSize:13}}>⚠ {err}</div>}
        <div style={{display:"flex",justifyContent:"flex-end",gap:8}}>
          <Btn variant="outline" onClick={()=>setPlan(null)}>← Choose another file</Btn>
          <Btn disabled={busy||okCount===0} onClick={()=>{ if(removedCount&&!window.confirm(`Replace mode removes ${removedCount} line(s) that are not in the file. Continue?`)) return; run(); }}>{busy?"Importing…":`Import ${okCount} lines`}</Btn>
        </div>
      </>}
      {done&&<div style={{textAlign:"center",padding:16,display:"grid",gap:10}}>
        <div style={{fontSize:40}}>✅</div>
        <div style={{fontWeight:800,color:C.navy}}>Control lists imported</div>
        <div style={{fontSize:13,color:C.textMid}}>{done.lines} lines saved in {done.groups} list(s){done.models?` · ${done.models} new vessel model(s)`:""}{done.removed?` · ${done.removed} line(s) removed`:""}</div>
        <Btn style={{justifyContent:"center"}} onClick={onClose}>Done</Btn>
      </div>}
    </div>
  </Modal>;
}

// Assemblies: a part built from other parts (e.g. Nitrogen Operating Line). The assembly's own
// stock is complete built units; each component keeps its own loose stock.
function assemblyBuildable(asmId, asmLines, parts){
  const bom=asmLines.filter(l=>l.assembly_part_id===asmId);
  if(!bom.length) return 0;
  return Math.min(...bom.map(l=>Math.floor((+parts.find(p=>p.id===l.component_part_id)?.stock||0)/(+l.qty||1))));
}
function AssembliesView({ asmLines, parts, actions }){
  const asmIds=[...new Set(asmLines.map(l=>l.assembly_part_id))];
  const [asmId,setAsmId]=useState(null);
  const [adding,setAdding]=useState(false);
  const [newId,setNewId]=useState("");
  const [units,setUnits]=useState(1);
  const [busy,run]=useRun();
  const list=[...new Set([...asmIds,...(asmId?[asmId]:[])])].map(id=>parts.find(p=>p.id===id)||{id,description:"(missing part)"});
  const asm=asmId?parts.find(p=>p.id===asmId):null;
  const lines=asmLines.filter(l=>l.assembly_part_id===asmId).map(l=>({...l,part_id:l.component_part_id}))
    .sort((a,b)=>(a.callout_no??1e9)-(b.callout_no??1e9));
  const buildable=asm?assemblyBuildable(asm.id,asmLines,parts):0;
  const usedIn=id=>asmLines.filter(l=>l.component_part_id===id).map(l=>l.assembly_part_id);
  return <div style={{display:"flex",gap:18,flexWrap:"wrap",alignItems:"flex-start"}}>
    <div style={{flex:"1 1 220px",maxWidth:300}}>
      <Btn style={{width:"100%",justifyContent:"center",marginBottom:10}} onClick={()=>setAdding(true)}>+ New Assembly</Btn>
      {adding&&<div style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:8,padding:10,marginBottom:10}}>
        <div style={{fontSize:11,color:C.textLight,marginBottom:6}}>Pick the part that stands for the complete assembly.</div>
        <PartPicker parts={parts} value={newId} onChange={setNewId}/>
        <div style={{display:"flex",gap:6,marginTop:8}}>
          <Btn disabled={!parts.some(p=>p.id===newId)} onClick={()=>{setAsmId(newId);setNewId("");setAdding(false);}}>Use part</Btn>
          <Btn variant="outline" onClick={()=>{setAdding(false);setNewId("");}}>Cancel</Btn>
        </div>
      </div>}
      {list.map(p=><button key={p.id} onClick={()=>setAsmId(p.id)} style={{display:"block",width:"100%",textAlign:"left",background:asmId===p.id?C.navy:C.white,color:asmId===p.id?C.white:C.navy,border:`1.5px solid ${asmId===p.id?C.navy:C.border}`,borderRadius:7,padding:"10px 12px",marginBottom:8,cursor:"pointer"}}>
        <div style={{fontWeight:800,fontSize:13}}>{p.id} — {p.description}</div>
        <div style={{fontSize:11,opacity:.75,marginTop:2}}>{+p.stock||0} built · {asmLines.filter(l=>l.assembly_part_id===p.id).length} component(s) · can build {assemblyBuildable(p.id,asmLines,parts)}</div>
      </button>)}
      {list.length===0&&!adding&&<div style={{fontSize:12,color:C.textLight,textAlign:"center",padding:20}}>None yet.</div>}
    </div>
    <div style={{flex:"3 1 360px",minWidth:0}}>
      {!asm&&<div style={{textAlign:"center",padding:48,color:C.textLight}}>Select an assembly to edit its components and build or break down units, or create one.</div>}
      {asm&&<>
        <div style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:8,padding:14,marginBottom:12}}>
          <div style={{fontWeight:800,fontSize:15,color:C.navy}}>{asm.id} — {asm.description} {asm.active===false&&<InactiveTag p={asm}/>}</div>
          <div style={{display:"flex",gap:18,flexWrap:"wrap",fontSize:13,marginTop:8}}>
            <span><strong>{+asm.stock||0}</strong> complete on hand</span>
            <span><strong>{buildable}</strong> more can be built from loose parts</span>
            {asm.location&&<span style={{color:C.textLight}}>Bin {asm.location}</span>}
          </div>
          <div style={{display:"flex",gap:8,marginTop:12,alignItems:"center",flexWrap:"wrap"}}>
            <input type="number" min="1" step="1" value={units} onChange={e=>setUnits(e.target.value)} style={{...inputStyle,width:70,textAlign:"center",fontFamily:"monospace",fontWeight:700}}/>
            <Btn disabled={busy||!lines.length||!(+units>0)} onClick={()=>{ if(window.confirm(`Build ${units} x ${asm.id}? This takes the components out of loose stock.`)) run(()=>actions.buildAssembly(asm.id,units)); }}>🔧 Build</Btn>
            <Btn variant="outline" disabled={busy||!lines.length||!(+units>0)||(+asm.stock||0)<+units} onClick={()=>{ if(window.confirm(`Break down ${units} x ${asm.id}? The components go back into loose stock.`)) run(()=>actions.breakDownAssembly(asm.id,units)); }}>↩ Break down</Btn>
          </div>
        </div>
        <LineEditor title="Components" subtitle="Loose parts used to build one complete assembly" lines={lines} parts={parts.filter(p=>p.id!==asm.id)} qtyLabel="per assembly"
          onAdd={(partId,qty)=>actions.saveAssemblyLine({assembly_part_id:asm.id,component_part_id:partId,qty})}
          onQty={(l,v)=>actions.saveAssemblyLine({assembly_part_id:l.assembly_part_id,component_part_id:l.component_part_id,qty:v})}
          onRemove={actions.deleteAssemblyLine}/>
        {lines.length>0&&<div style={{fontSize:12,color:C.textMid}}>
          {lines.map(l=>{ const p=parts.find(x=>x.id===l.component_part_id); const other=usedIn(l.component_part_id).filter(x=>x!==asm.id);
            return <div key={l.id} style={{padding:"2px 0"}}>{l.callout_no!=null&&<span style={{display:"inline-block",minWidth:28,fontWeight:800,color:C.navy}}>#{l.callout_no}</span>}<span style={{fontFamily:"monospace",color:C.amber,fontWeight:700}}>{l.component_part_id}</span> loose on hand: <strong>{+p?.stock||0}</strong>{p?.active===false&&" (inactive)"}{other.length>0&&<span style={{color:C.textLight}}> · also used in {other.join(", ")}</span>}</div>; })}
        </div>}
      </>}
    </div>
  </div>;
}

function ControlListsTab({ vesselModels, controlLines, maintKits, kitLines, asmLines=[], parts, packingSlipTypes, actions }) {
  const [view,setView]=useState("models");
  const [modelId,setModelId]=useState(null);
  const [kitId,setKitId]=useState(null);
  const [showNew,setShowNew]=useState(false);
  const [showImport,setShowImport]=useState(false);
  const model = vesselModels.find(m=>m.id===modelId) || null;
  const kit = maintKits.find(k=>k.id===kitId) || null;

  const pickList = (items, countOf, selectedId, onSelect, newLabel) => (
    <div style={{flex:"1 1 220px",maxWidth:300}}>
      <Btn style={{width:"100%",justifyContent:"center",marginBottom:10}} onClick={()=>setShowNew(true)}>+ {newLabel}</Btn>
      {items.map(it=><button key={it.id} onClick={()=>onSelect(it.id)} style={{display:"block",width:"100%",textAlign:"left",background:selectedId===it.id?C.navy:C.white,color:selectedId===it.id?C.white:C.navy,border:`1.5px solid ${selectedId===it.id?C.navy:C.border}`,borderRadius:7,padding:"10px 12px",marginBottom:8,cursor:"pointer"}}>
        <div style={{fontWeight:800,fontSize:13}}>{it.name}</div>
        <div style={{fontSize:11,opacity:.75,marginTop:2}}>{countOf(it)} part line(s)</div>
      </button>)}
      {items.length===0&&<div style={{fontSize:12,color:C.textLight,textAlign:"center",padding:20}}>None yet.</div>}
    </div>
  );

  return <div>
    <div style={{display:"flex",gap:10,alignItems:"flex-start",flexWrap:"wrap",justifyContent:"space-between"}}>
      <SubTabs value={view} onChange={v=>{setView(v);setShowNew(false);}} items={[["models","🚢 Vessel Models"],["kits","🧰 Maintenance Kits"],["assemblies","🔩 Assemblies"],["picktime","⏱ Pick Time"]]}/>
      {view==="models"&&<Btn variant="outline" onClick={()=>setShowImport(true)}>📂 Import CSV</Btn>}
    </div>
    {showImport&&<ControlListImportModal vesselModels={vesselModels} controlLines={controlLines} parts={parts} packingSlipTypes={packingSlipTypes} actions={actions} onClose={()=>setShowImport(false)}/>}

    {view==="models"&&<div style={{fontSize:12,color:C.textMid,marginBottom:12}}>For reference. Orders, license plates and Replenishment take their parts only from each order's packing slips, not from these lists.</div>}
    {view==="models"&&<div style={{display:"flex",gap:18,flexWrap:"wrap",alignItems:"flex-start"}}>
      {pickList(vesselModels, m=>controlLines.filter(c=>c.vessel_model_id===m.id).length, modelId, setModelId, "New Vessel Model")}
      <div style={{flex:"3 1 360px",minWidth:0}}>
        {showNew&&<NewNameForm label="Vessel model name" onCancel={()=>setShowNew(false)} onCreate={async f=>{const id=await actions.saveVesselModel(f);setModelId(id);setShowNew(false);}}/>}
        {!model&&!showNew&&<div style={{textAlign:"center",padding:48,color:C.textLight}}>Select a vessel model to edit its control lists, or create one.</div>}
        {model&&<>
          <NameHeader key={model.id} record={model} onSave={actions.saveVesselModel} onDelete={async id=>{await actions.deleteVesselModel(id);setModelId(null);}} deleteLabel="Delete vessel model"/>
          {packingSlipTypes.map(t=><LineEditor key={t.id} title={t.name} subtitle={`Staged ${t.lead_buffer_days??0} day(s) before paint start`}
            lines={controlLines.filter(c=>c.vessel_model_id===model.id&&c.list_type===t.name)} parts={parts} qtyLabel="per vessel"
            onAdd={(partId,qty)=>actions.saveControlLine({vessel_model_id:model.id,list_type:t.name,part_id:partId,qty_per_unit:qty})}
            onQty={(l,v)=>actions.saveControlLine({...l,qty_per_unit:v})} onRemove={actions.deleteControlLine}/>)}
        </>}
      </div>
    </div>}

    {view==="kits"&&<div style={{display:"flex",gap:18,flexWrap:"wrap",alignItems:"flex-start"}}>
      {pickList(maintKits, k=>kitLines.filter(l=>l.kit_id===k.id).length, kitId, setKitId, "New Kit")}
      <div style={{flex:"3 1 360px",minWidth:0}}>
        {showNew&&<NewNameForm label="Kit name" onCancel={()=>setShowNew(false)} onCreate={async f=>{const id=await actions.saveKit(f);setKitId(id);setShowNew(false);}}/>}
        {!kit&&!showNew&&<div style={{textAlign:"center",padding:48,color:C.textLight}}>Select a kit to edit its contents, or create one (e.g. an annual service kit).</div>}
        {kit&&<>
          <NameHeader key={kit.id} record={kit} onSave={actions.saveKit} onDelete={async id=>{await actions.deleteKit(id);setKitId(null);}} deleteLabel="Delete kit"/>
          <LineEditor title="Kit contents" subtitle="Parts used each time this kit is ordered" lines={kitLines.filter(l=>l.kit_id===kit.id)} parts={parts} qtyLabel="per kit"
            onAdd={(partId,qty)=>actions.saveKitLine({kit_id:kit.id,part_id:partId,qty})}
            onQty={(l,v)=>actions.saveKitLine({kit_id:l.kit_id,part_id:l.part_id,qty:v})} onRemove={actions.deleteKitLine}/>
        </>}
      </div>
    </div>}

    {view==="assemblies"&&<AssembliesView asmLines={asmLines} parts={parts} actions={actions}/>}

    {view==="picktime"&&<div style={{maxWidth:560}}>
      <div style={{background:C.warnBg,border:`1px solid ${C.warnBdr}`,borderRadius:8,padding:"10px 14px",fontSize:12,color:C.warnText,marginBottom:14}}>
        Parts ship when vessels pass hydro and move to paint. Each list must be picked, boxed and staged this many days <strong>before</strong> the planned paint-start date, so parts must be on hand by then. If parts are still on order, picking waits for receipt.
      </div>
      {packingSlipTypes.map(t=><div key={t.id} style={{display:"flex",alignItems:"center",gap:12,background:C.white,border:`1.5px solid ${C.border}`,borderRadius:7,padding:"12px 16px",marginBottom:8}}>
        <span style={{flex:1,fontWeight:700,color:C.navy}}>{t.name}</span>
        <input key={t.id+":"+t.lead_buffer_days} type="number" min="0" step="1" defaultValue={t.lead_buffer_days??0}
          onBlur={e=>{const v=Math.max(0,Math.round(+e.target.value||0)); if(v!==(t.lead_buffer_days??0)) actions.updateListType(t.id,{lead_buffer_days:v}).catch(err=>alert(err.message));}}
          style={{...inputStyle,width:72,textAlign:"center",fontFamily:"monospace",fontWeight:700}}/>
        <span style={{fontSize:12,color:C.textLight,minWidth:120}}>days before paint start</span>
      </div>)}
    </div>}
  </div>;
}

// ─── Orders Tab (manufacturing vessel orders + customer maintenance POs) ──────
function NewOrderModal({ customers, actions, onClose, onCreated }) {
  const [f,setF]=useState({order_type:"manufacturing",customer_id:"",quote_number:"",po_number:"",project_name:"",notes:""});
  const [busy,run]=useRun();
  const set=(k)=>(e)=>setF(p=>({...p,[k]:e.target.value}));
  return <Modal title="New Order" onClose={onClose}>
    <div style={{display:"grid",gap:12}}>
      <Sel label="Order type" value={f.order_type} onChange={set("order_type")}>
        <option value="manufacturing">Manufacturing — vessel build (packing slips)</option>
        <option value="maintenance">Maintenance — customer purchase order (parts / kits)</option>
      </Sel>
      <Sel label="Customer" value={f.customer_id} onChange={set("customer_id")}>
        <option value="">Select customer…</option>
        {customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
      </Sel>
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
        <Input label="Quote number" value={f.quote_number} onChange={set("quote_number")} placeholder="e.g. 4113"/>
        <Input label="Customer P.O. number" value={f.po_number} onChange={set("po_number")} placeholder="e.g. 26-200-02"/>
      </div>
      <Input label="Project name" value={f.project_name} onChange={set("project_name")} placeholder="e.g. Gallup G-80 POD 8 and 13"/>
      <Input label="Notes" value={f.notes} onChange={set("notes")}/>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
        <Btn variant="outline" onClick={onClose}>Cancel</Btn>
        <Btn disabled={busy} onClick={()=>run(async()=>{const id=await actions.createOrder(f);onCreated(id);})}>{busy?"Creating…":"Create Order"}</Btn>
      </div>
    </div>
  </Modal>;
}

// Vessels set when an order's parts are needed and whether that demand is firm. They never set parts or
// quantities; those come only from the packing slips, so vessels can be added once a slip is loaded.
const vesselTitle=(ol,vesselModels)=>[ol.vessel_type||vesselModels.find(m=>m.id===ol.vessel_model_id)?.name||ol.vessel_model_id,ol.hand,ol.condition==="Refurbished"?"Refurbished":""].filter(Boolean).join(" · ");
const byVesselNo=(a,b)=>(a.vessel_no??1e6)-(b.vessel_no??1e6)||String(a.created_at||"").localeCompare(String(b.created_at||""));
const JCL_FIELDS=[["vessel_type","Type"],["hand","Hand"],["condition","Condition"],["fabricator","Fabricator"],["tgo_po","TGO PO"],["delivery","Delivery"]];

// What the Job Control List and the packing slips disagree on. Reports only.
function JclCompare({ jcl, packingLines, parts }){
  const cmp=useMemo(()=>compareJcl(jcl.parts||[],packingLines,parts),[jcl,packingLines,parts]);
  if(jcl.perVessel) return <div style={{fontSize:12,color:C.textMid}}>This list gives some quantities per vessel, so the app can't compare it with the packing slips. Check it by hand.</div>;
  // A slip that covers only a few of the listed parts is an add-on order, not a list with everything missing.
  const partial=cmp.lists.filter(l=>l.rows.filter(r=>r.kind==="missing").length>l.checked/2);
  const full=cmp.lists.filter(l=>!partial.includes(l)), rows=full.flatMap(l=>l.rows.map(r=>({...r,list:l.list})));
  const num=n=>+Number(n).toFixed(2);
  return <div style={{display:"grid",gap:6,fontSize:13}}>
    {rows.length===0&&full.length>0&&<div style={{color:C.greenText,fontWeight:700}}>✓ Parts match the packing slips ({full.map(l=>l.list).join(", ")}).</div>}
    {rows.length>0&&<div style={{background:C.warnBg,border:`1px solid ${C.warnBdr}`,borderRadius:6,padding:"8px 12px"}}>
      <div style={{fontWeight:800,color:C.warnText,marginBottom:4}}>⚠ {rows.length} difference{rows.length>1?"s":""} from the packing slips</div>
      <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12}}>
        <thead><tr>{["List","Part","Job Control List","Packing slip"].map(h=><th key={h} style={{textAlign:"left",padding:"3px 8px 3px 0",color:C.textMid}}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r,i)=><tr key={i} style={{borderTop:`1px solid ${C.warnBdr}`}}>
          <td style={{padding:"4px 8px 4px 0",whiteSpace:"nowrap"}}>{r.list}</td>
          <td style={{padding:"4px 8px 4px 0"}}><b style={{fontFamily:"monospace"}}>{r.part_id||r.no}</b> {r.desc}</td>
          <td style={{padding:"4px 8px 4px 0",fontWeight:700}}>{r.kind==="extra"?"Not listed":num(r.jcl)}</td>
          <td style={{padding:"4px 0",fontWeight:700}}>{r.kind==="missing"?"Not on slip":num(r.slip)}</td></tr>)}</tbody>
      </table></div>
      <div style={{fontSize:12,color:C.textMid,marginTop:6}}>Nothing was changed. Packing slips decide what is picked. If a slip is wrong, get a corrected one and upload it.</div>
    </div>}
    {partial.map(l=><div key={l.list} style={{fontSize:12,color:C.textMid}}>{l.list}: the slip covers only some of the listed parts, as on an add-on order, so it wasn't compared.</div>)}
    {cmp.notLoaded.length>0&&<div style={{fontSize:12,color:C.textMid}}>No packing slip loaded yet for {cmp.notLoaded.join(" and ")}.</div>}
  </div>;
}

// Review of a Job Control List before anything is saved.
function JclReviewModal({ order, file, sheets, lines, packingLines, parts, vesselModels, actions, onClose }){
  const live=[...lines].sort(byVesselNo);
  const [tab,setTab]=useState(0); const sheet=sheets[tab];
  const start=s=>s.vessels.map(v=>({...v}));
  const [vs,setVs]=useState(()=>start(sheets[0]));
  const [paint,setPaint]=useState("");
  const [dropExtra,setDropExtra]=useState(false);
  const [poOk,setPoOk]=useState(false);
  const [busy,run]=useRun();
  const set=(i,k)=>e=>setVs(p=>p.map((v,n)=>n===i?{...v,[k]:e.target.value}:v));
  const extra=live.slice(vs.length);
  const key=x=>String(x||"").toUpperCase().replace(/[^A-Z0-9]/g,"");
  const poDiff=sheet.customerPo&&!/pending/i.test(sheet.customerPo)&&order.po_number&&key(sheet.customerPo)!==key(order.po_number);
  const problems=[]; if(vs.some(v=>!v.vessel_type)) problems.push("Choose the type for every vessel."); if(poDiff&&!poOk) problems.push("Confirm that this list belongs to this order.");
  const jcl={file:file.name,tab:sheet.tab,job:sheet.job,date:sheet.date,customer_po:sheet.customerPo,perVessel:sheet.perVessel,parts:sheet.parts,uploaded_at:new Date().toISOString()};
  async function save(){
    const rows=vs.map((v,i)=>{ const cur=live[i];
      const vessel={vessel_no:i+1,vessel_type:v.vessel_type,hand:v.hand||null,condition:v.condition||"New",fabricator:(v.fabricator||"").trim()||null,tgo_po:(v.tgo_po||"").trim()||null,delivery:(v.delivery||"").trim()||null,jcl_source:v.source||null};
      if(paint){ vessel.paint_start_date=paint; vessel.paint_source=null; }
      if(v.serial_no&&!cur?.serial_no) vessel.serial_no=v.serial_no;   // a serial already entered is never overwritten
      return {id:cur?.id,vessel}; });
    if(await run(()=>actions.saveJobControl(order.id,jcl,rows,dropExtra?extra.map(l=>l.id):[]))) onClose(true);
  }
  const f={...inputStyle,padding:"5px 8px",fontSize:12};
  return <Modal title="Review the Job Control List" width={1000} onClose={()=>onClose(false)} confirmClose="Close without saving? Nothing has been loaded yet.">
    <div style={{display:"grid",gap:14}}>
      <div style={{fontSize:13,color:C.textMid}}><b style={{color:C.navy}}>{sheet.job||file.name}</b>{sheet.date?` · dated ${sheet.date}`:""}{sheet.customerPo?` · customer PO ${sheet.customerPo}`:""}<div style={{fontSize:12,marginTop:2}}>{file.name}. Check each vessel. Nothing is saved until you press Save.</div></div>
      {sheets.length>1&&<Sel label="This file has more than one vessel tab. Which one is this job?" value={tab} onChange={e=>{ const n=+e.target.value; setTab(n); setVs(start(sheets[n])); }}>{sheets.map((s,i)=><option key={i} value={i}>{s.tab}</option>)}</Sel>}
      {poDiff&&<div style={{background:"#FFF0F2",border:`1px solid ${C.redBorder}`,borderRadius:6,padding:"8px 12px",fontSize:13,color:C.red}}><b>⚠ The customer PO doesn't match.</b> The list says {sheet.customerPo}. This order has {order.po_number}.
        <label style={{display:"block",marginTop:6,color:C.textDark}}><input type="checkbox" checked={poOk} onChange={e=>setPoOk(e.target.checked)}/> This is the right list for this order</label></div>}
      {sheet.notes.map((n,i)=><div key={i} style={{fontSize:12,fontWeight:700,color:C.warnText}}>⚠ {n}</div>)}
      {vs.map((v,i)=>{ const cur=live[i];
        const diffs=cur?JCL_FIELDS.filter(([k])=>(cur[k]||"")!==(v[k]||"")&&(cur[k]||(k==="vessel_type"&&cur.vessel_model_id))):[];
        return <div key={i} style={{border:`1.5px solid ${C.border}`,borderRadius:8,padding:12,display:"grid",gap:8}}>
          <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}><b style={{color:C.navy}}>Vessel {i+1}</b><Badge color={cur?"blue":"green"}>{cur?"Updates the line on this order":"New line"}</Badge></div>
          <div style={{fontSize:12,color:C.textMid}}>List says: “{v.source}”</div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:10}}>
            <Field label="Type"><select aria-label={`Vessel ${i+1} type`} value={v.vessel_type} onChange={set(i,"vessel_type")} style={f}><option value="">Choose…</option>{VESSEL_TYPES.map(t=><option key={t}>{t}</option>)}</select></Field>
            <Field label="Hand"><select aria-label={`Vessel ${i+1} hand`} value={v.hand} onChange={set(i,"hand")} style={f}><option value="">Not given</option><option value="LH">LH (left)</option><option value="RH">RH (right)</option></select></Field>
            <Field label="Condition"><select aria-label={`Vessel ${i+1} condition`} value={v.condition} onChange={set(i,"condition")} style={f}><option>New</option><option>Refurbished</option></select></Field>
            <Field label="Fabricator"><input aria-label={`Vessel ${i+1} fabricator`} value={v.fabricator} onChange={set(i,"fabricator")} style={f}/></Field>
            <Field label="TGO PO"><input aria-label={`Vessel ${i+1} TGO PO`} value={v.tgo_po} onChange={set(i,"tgo_po")} style={f}/></Field>
            <Field label="Delivery on the list"><input aria-label={`Vessel ${i+1} delivery`} value={v.delivery} onChange={set(i,"delivery")} style={f}/></Field>
          </div>
          {diffs.length>0&&<div style={{fontSize:12,color:C.warnText,fontWeight:700}}>Changes: {diffs.map(([k,l])=>`${l} ${cur[k]||vesselModels.find(m=>m.id===cur.vessel_model_id)?.name||"blank"} → ${v[k]||"blank"}`).join("; ")}</div>}
        </div>; })}
      {extra.length>0&&<div style={{background:C.warnBg,border:`1px solid ${C.warnBdr}`,borderRadius:6,padding:"8px 12px",fontSize:13,color:C.warnText}}>This order has {extra.length} more vessel line{extra.length>1?"s":""} than the list: {extra.map(l=>vesselTitle(l,vesselModels)+(l.serial_no?` (${l.serial_no})`:"")).join("; ")}.
        <label style={{display:"block",marginTop:6}}><input type="checkbox" checked={dropExtra} onChange={e=>setDropExtra(e.target.checked)}/> Remove {extra.length>1?"them":"it"} when I save</label></div>}
      <div style={{maxWidth:280}}><Input label="Paint start for every vessel (optional)" type="date" value={paint} onChange={e=>setPaint(e.target.value)}/></div>
      <div style={{fontSize:12,color:C.textMid,marginTop:-8}}>The paint date comes from the WBS, so you can leave this blank. {paint?"":"Dates already on the vessels stay."}</div>
      <div><div style={{fontWeight:800,fontSize:13,color:C.navy,marginBottom:6}}>Parts check</div><JclCompare jcl={jcl} packingLines={packingLines} parts={parts}/></div>
      {problems.map(x=><div key={x} style={{fontSize:12,color:C.red,fontWeight:700}}>• {x}</div>)}
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}><Btn variant="outline" onClick={()=>onClose(false)}>Cancel</Btn><Btn disabled={busy||problems.length>0} onClick={save}>{busy?"Saving…":`Save ${vs.length} vessel${vs.length===1?"":"s"}`}</Btn></div>
    </div>
  </Modal>;
}

function VesselLines({ order, lines, vesselModels, loadedLists=[], packingLines=[], parts=[], actions }) {
  const [busy,run]=useRun();
  const [add,setAdd]=useState({vessel_type:"",units:1,paint_start_date:""});
  const [review,setReview]=useState(null); const [err,setErr]=useState(""); const [reading,setReading]=useState(false);
  const locked=loadedLists.length===0;
  const jcl=order.job_control;
  const nextOf=(s)=>{const i=LINE_STATUSES.indexOf(s); return (i>=0&&i<LINE_STATUSES.indexOf("Shipped"))?LINE_STATUSES[i+1]:null;};
  async function onFile(e){
    const file=e.target.files?.[0]; e.target.value=""; if(!file) return;
    setErr(""); setReading(true);
    try{ const r=parseJcl(await readJclFile(file)); if(r.error) setErr(r.error); else setReview({file,sheets:r.sheets}); }
    catch(x){ setErr("Could not read this file: "+(x.message||x)); }
    setReading(false);
  }
  const upload=<label style={{display:"inline-block",padding:"7px 14px",borderRadius:6,background:locked?C.textLight:C.navy,color:"#fff",fontSize:13,fontWeight:700,cursor:locked||reading?"not-allowed":"pointer"}}>
    {reading?"Reading…":jcl?"Upload updated list":"Upload Job Control List"}<input type="file" accept=".xlsx" disabled={locked||reading} onChange={onFile} style={{display:"none"}}/></label>;
  return <div>
    <div style={{border:`1.5px solid ${C.border}`,borderRadius:8,padding:12,marginBottom:12,background:C.white,display:"grid",gap:8}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
        <div style={{flex:"1 1 240px"}}><div style={{fontWeight:800,fontSize:13,color:C.navy}}>Job Control List</div>
          <div style={{fontSize:12,color:locked?C.warnText:C.textMid,fontWeight:locked?700:400}}>{locked?"🔒 Load this order's packing slips first. Parts and quantities come only from them.":jcl?`${jcl.file} · loaded ${fmtDate(String(jcl.uploaded_at).slice(0,10))}`:"Fills in the vessels, and checks the list's parts against the packing slips."}</div></div>
        {upload}
      </div>
      {err&&<div style={{fontSize:12,color:C.red,fontWeight:700}}>{err}</div>}
      {jcl&&!locked&&<JclCompare jcl={jcl} packingLines={packingLines} parts={parts}/>}
    </div>
    {review&&<JclReviewModal order={order} file={review.file} sheets={review.sheets} lines={lines} packingLines={packingLines} parts={parts} vesselModels={vesselModels} actions={actions} onClose={()=>setReview(null)}/>}
    {lines.length===0&&<div style={{fontSize:12,color:C.textLight,padding:"8px 0"}}>No vessels on this order yet.</div>}
    {(()=>{ const first=lines.filter(l=>l.paint_start_date&&!["Shipped","Cancelled"].includes(l.status)).map(l=>l.paint_start_date).sort()[0];
      return first&&order.ship_date&&order.ship_date>=first&&(order.status||"Open")==="Open"?<div style={{background:C.warnBg,border:`1px solid ${C.warnBdr}`,borderRadius:6,padding:"8px 12px",marginBottom:10,fontSize:13,color:C.warnText}}><b>⚠ The parts ship too late for paint.</b> Ship date is {fmtDate(order.ship_date)}, and paint starts {fmtDate(first)}. Replenishment uses the paint date. Change the ship date if the parts should leave sooner.</div>:null; })()}
    {[...lines].sort(byVesselNo).map((ol,n)=>{
      const firm=FIRM_STATUSES.includes(ol.status);
      const next=nextOf(ol.status);
      const facts=[ol.fabricator&&`Built by ${ol.fabricator}`,ol.tgo_po&&`TGO PO ${ol.tgo_po}`,ol.delivery&&`Delivery ${ol.delivery}`].filter(Boolean);
      return <div key={ol.id} style={{border:`1.5px solid ${C.border}`,borderRadius:8,padding:12,marginBottom:10,background:C.white}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:8}}>
          <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
            <span style={{fontWeight:800,color:C.navy,fontSize:14}}>Vessel {n+1}: {vesselTitle(ol,vesselModels)}{ol.units>1?` × ${ol.units}`:""}</span>
            <Badge color={lineStatusColor(ol.status)}>{ol.status}</Badge>
            {!["Shipped","Cancelled"].includes(ol.status)&&<Badge color={firm?"green":"amber"}>{firm?"Firm demand":"Tentative"}</Badge>}
          </div>
          <button aria-label={`Remove vessel ${n+1}`} disabled={busy} onClick={()=>{if(window.confirm("Remove this vessel line?"))run(()=>actions.deleteOrderLine(ol));}} style={{width:26,height:26,borderRadius:4,border:`1px solid ${C.redBorder}`,background:C.white,cursor:"pointer",color:C.red,fontSize:12}}>✕</button>
        </div>
        {facts.length>0&&<div style={{fontSize:12,color:C.textMid,marginBottom:8}}>{facts.join(" · ")}</div>}
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:10,alignItems:"end"}}>
          <Field label="Serial number (after hydro)">
            <input aria-label={`Vessel ${n+1} serial number`} key={ol.id+":n"+ol.serial_no} defaultValue={ol.serial_no||""} style={{...inputStyle,fontFamily:"monospace"}}
              onBlur={e=>{const v=e.target.value.trim()||null; if(v!==(ol.serial_no||null))run(()=>actions.updateOrderLine(ol,{serial_no:v}));}}/>
          </Field>
          <Field label="Paint start (planned)">
            <input aria-label={`Vessel ${n+1} paint start`} key={ol.id+":p"+ol.paint_start_date} type="date" defaultValue={ol.paint_start_date||""} style={inputStyle}
              onBlur={e=>{const v=e.target.value||null; if(v!==(ol.paint_start_date||null))run(()=>actions.updateOrderLine(ol,{paint_start_date:v,paint_source:null}));}}/>
            {ol.paint_start_date&&<div style={{fontSize:11,color:C.textMid,marginTop:3}}>{ol.paint_source?`From ${ol.paint_source}`:"Entered by hand"}</div>}
          </Field>
          <Field label="Hand">
            <select value={ol.hand||""} disabled={busy} style={inputStyle} onChange={e=>run(()=>actions.updateOrderLine(ol,{hand:e.target.value||null}))}><option value="">Not given</option><option>LH</option><option>RH</option></select>
          </Field>
          <Field label="Status">
            <select value={ol.status} disabled={busy} style={inputStyle} onChange={e=>run(()=>actions.updateOrderLine(ol,{status:e.target.value}))}>
              {LINE_STATUSES.map(s=><option key={s}>{s}</option>)}
            </select>
          </Field>
        </div>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",marginTop:10}}>
          <div style={{fontSize:11,color:C.textMid}}>
            {ol.hydro_date&&<div>Hydro certs due {fmtDate(ol.hydro_date)} on the WBS</div>}
            {ol.hydro_date&&ol.paint_start_date&&ol.paint_start_date<=ol.hydro_date&&<div style={{color:C.red,fontWeight:700,marginTop:2}}>⚠ Paint starts before the hydro certs are due. Check the WBS.</div>}
            {!ol.paint_start_date&&!["Shipped","Cancelled"].includes(ol.status)&&<div style={{color:C.warnText,fontWeight:700,marginTop:2}}>⚠ No paint start yet. It comes from the WBS after the next approved sync, or you can enter it. Until then, parts are dated from the order's ship date.</div>}
          </div>
          {next&&<Btn variant="outline" style={{padding:"5px 12px",fontSize:12}} disabled={busy}
            onClick={()=>{if(next==="Shipped"&&!window.confirm("Mark this vessel as shipped? This changes the vessel only. Parts leave the forecast as they are picked, or when the order closes."))return; run(()=>actions.updateOrderLine(ol,{status:next}));}}>→ {next}</Btn>}
        </div>
      </div>;
    })}
    <div style={{background:"#EBF2FA",border:"1px solid #9DC3E6",borderRadius:8,padding:12}}>
      <div style={{fontSize:12,fontWeight:700,color:C.navy,marginBottom:4}}>+ Add vessels by hand</div>
      <div style={{fontSize:12,color:locked?C.warnText:C.textMid,fontWeight:locked?700:400,marginBottom:8}}>{locked
        ? "🔒 Load this order's packing slips first. Parts and quantities come only from them."
        : `Packing slips loaded: ${loadedLists.join(", ")}. Load every slip this order needs first. Vessels help set the need-by date, not the parts. An add-on order for missed parts doesn't need a vessel.`}</div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:8,alignItems:"end"}}>
        <Sel value={add.vessel_type} disabled={locked} onChange={e=>setAdd(a=>({...a,vessel_type:e.target.value}))}>
          <option value="">Vessel type…</option>{VESSEL_TYPES.map(t=><option key={t}>{t}</option>)}
        </Sel>
        <input type="number" min="1" max="50" value={add.units} disabled={locked} onChange={e=>setAdd(a=>({...a,units:e.target.value}))} style={{...inputStyle,fontFamily:"monospace"}} title="Number of vessels"/>
        <input type="date" value={add.paint_start_date} disabled={locked} onChange={e=>setAdd(a=>({...a,paint_start_date:e.target.value}))} style={inputStyle} title="Planned paint start"/>
        <Btn variant="outline" disabled={locked||!add.vessel_type||busy} onClick={()=>run(async()=>{await actions.addVessels(order.id,Math.max(1,Math.min(50,Math.round(+add.units||1))),add);setAdd({vessel_type:"",units:1,paint_start_date:""});})}>Add</Btn>
      </div>
    </div>
  </div>;
}

function MaintenanceLines({ order, lines, parts, maintKits, kitLines, actions }) {
  const [busy,run]=useRun();
  const [saved,setSaved]=useState("");   // "✓ Added … — saved" note after each Add
  const [add,setAdd]=useState({line_type:"part",part_id:"",kit_id:"",qty:1,needed_by:""});
  const valid = +add.qty>0 && (add.line_type==="part" ? parts.some(p=>p.id===add.part_id) : !!add.kit_id);
  return <div>
    {lines.length===0?<div style={{fontSize:12,color:C.textLight,padding:"8px 0"}}>No lines on this purchase order yet.</div>
      :<div style={{fontSize:12,color:C.greenText,padding:"0 0 8px"}}>✓ {lines.length} line{lines.length!==1?"s":""} saved. Changes to quantity, date or status save on their own.</div>}
    {lines.map(ml=>{
      const p=parts.find(x=>x.id===ml.part_id); const k=maintKits.find(x=>x.id===ml.kit_id);
      const kitSize=ml.line_type==="kit"?kitLines.filter(l=>l.kit_id===ml.kit_id).length:0;
      return <div key={ml.id} style={{border:`1.5px solid ${C.border}`,borderRadius:8,padding:12,marginBottom:10,background:C.white}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:8}}>
          <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
            <Badge color={ml.line_type==="kit"?"navy":"blue"}>{ml.line_type==="kit"?"Kit":"Part"}</Badge>
            {ml.line_type==="kit"
              ? <span style={{fontWeight:800,color:C.navy,fontSize:13}}>{k?.name||ml.kit_id} <span style={{fontWeight:500,color:C.textLight,fontSize:11}}>({kitSize} part line(s))</span></span>
              : <span><span style={{fontFamily:"monospace",fontSize:12,color:C.amber,fontWeight:700}}>{ml.part_id}</span> <span style={{fontSize:12,color:C.textMid}}>{p?.description}</span></span>}
            {ml.line_type==="part"&&<DirectShipNote part={p}/>}
            {ml.line_type==="kit"&&(()=>{ const d=kitLines.filter(l=>l.kit_id===ml.kit_id).map(l=>parts.find(x=>x.id===l.part_id)).filter(x=>x?.directFrom||x?.atFab);
              return d.length?<span style={{fontSize:11,fontWeight:700,color:"#8A5A00"}}>🚚 {d.map(x=>x.id).join(", ")} ship{d.length===1?"s":""} from a supplier or fabricator · not picked</span>:null; })()}
          </div>
          <button disabled={busy} onClick={()=>{if(window.confirm("Remove this line?"))run(()=>actions.deleteMaintLine(ml));}} style={{width:26,height:26,borderRadius:4,border:`1px solid ${C.redBorder}`,background:C.white,cursor:"pointer",color:C.red,fontSize:12}}>✕</button>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:10,alignItems:"end"}}>
          <Field label={ml.line_type==="kit"?"Kits":"Quantity"}>
            <input key={ml.id+":q"+ml.qty} type="number" min="1" step="any" defaultValue={ml.qty} style={{...inputStyle,fontFamily:"monospace",fontWeight:700}}
              onBlur={e=>{const v=+e.target.value; if(v>0&&v!==+ml.qty)run(()=>actions.updateMaintLine(ml,{qty:v}));}}/>
          </Field>
          <Field label="Needed by">
            <input key={ml.id+":n"+ml.needed_by} type="date" defaultValue={ml.needed_by||""} style={inputStyle}
              onBlur={e=>{const v=e.target.value||null; if(v!==(ml.needed_by||null))run(()=>actions.updateMaintLine(ml,{needed_by:v}));}}/>
          </Field>
          <Field label="Status">
            <select value={ml.status} disabled={busy} style={inputStyle} onChange={e=>run(()=>actions.updateMaintLine(ml,{status:e.target.value}))}>
              {["Open","Shipped","Cancelled"].map(s=><option key={s}>{s}</option>)}
            </select>
          </Field>
        </div>
        {!ml.needed_by&&ml.status==="Open"&&<div style={{color:C.warnText,fontSize:11,fontWeight:700,marginTop:6}}>⚠ No needed-by date — treated as needed today.</div>}
      </div>;
    })}
    <div style={{background:"#EBF2FA",border:"1px solid #9DC3E6",borderRadius:8,padding:12}}>
      <div style={{fontSize:12,fontWeight:700,color:C.navy,marginBottom:8}}>+ Add line</div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:8,alignItems:"start"}}>
        <Sel value={add.line_type} onChange={e=>setAdd(a=>({...a,line_type:e.target.value,part_id:"",kit_id:""}))}>
          <option value="part">Part (SKU)</option><option value="kit">Maintenance kit</option>
        </Sel>
        {add.line_type==="part"
          ? <PartPicker parts={parts} value={add.part_id} onChange={v=>setAdd(a=>({...a,part_id:v}))}/>
          : <Sel value={add.kit_id} onChange={e=>setAdd(a=>({...a,kit_id:e.target.value}))}><option value="">Select kit…</option>{maintKits.map(k=><option key={k.id} value={k.id}>{k.name}</option>)}</Sel>}
        <input type="number" min="1" step="any" value={add.qty} onChange={e=>setAdd(a=>({...a,qty:e.target.value}))} style={{...inputStyle,fontFamily:"monospace"}} title="Quantity"/>
        <input type="date" value={add.needed_by} onChange={e=>setAdd(a=>({...a,needed_by:e.target.value}))} style={inputStyle} title="Needed by"/>
        <Btn variant="outline" disabled={!valid||busy} onClick={()=>run(async()=>{await actions.addMaintLine({order_id:order.id,...add});
          const what=add.line_type==="part"?add.part_id:(maintKits.find(k=>k.id===add.kit_id)?.name||"kit");
          setSaved(`✓ Added ${what} × ${add.qty}. Saved.`);
          setAdd({line_type:add.line_type,part_id:"",kit_id:"",qty:1,needed_by:""});})}>{busy?"Saving…":"Add line"}</Btn>
      </div>
      {add.line_type==="part"&&add.part_id&&<div style={{marginTop:8}}><DirectShipNote part={parts.find(x=>x.id===add.part_id)}/></div>}
      <div style={{fontSize:11,marginTop:8,color:saved?C.greenText:C.textMid,fontWeight:saved?700:400}}>{saved||"Pick a part or kit, enter the quantity, then tap Add line. Each line saves when it's added; there's nothing else to save."}</div>
    </div>
  </div>;
}

// ── Sold To / Ship To / Deliver parts to ──
// Sold To = who signed the PO. Ship To = where the vessel ends up. Deliver parts to = the painting fabricator,
// who installs the Main and Loose Parts and sends the Spares on with the vessel.
const SHIP_TO_KEYS=["ship_to_name","ship_to_attn","ship_to_address","ship_to_city","ship_to_state","ship_to_zip","ship_to_phone"];
const custAddr=c=>c?{name:c.name,attn:c.contact,address:[c.address_line1,c.address_line2].filter(Boolean).join(", "),city:c.city,state:c.state,zip:c.zip,phone:c.phone}:null;
const fabAddr=f=>f?{name:f.name,attn:f.contact,address:f.address,city:f.city,state:f.state,zip:f.zip,phone:f.phone}:null;
const orderShipTo=(o,customers)=>!o?null:(o.ship_to_name||o.ship_to_address)
  ?{name:o.ship_to_name,attn:o.ship_to_attn,address:o.ship_to_address,city:o.ship_to_city,state:o.ship_to_state,zip:o.ship_to_zip,phone:o.ship_to_phone}
  :custAddr((customers||[]).find(c=>c.id===o.ship_to_customer_id));
// The copy taken when the plate left TGO wins; before that, read them live. Same rules as lp_freeze_addresses() in the database.
function lpAddresses(lp,order,customers,fabricators){
  if(lp.addresses) return {soldTo:lp.addresses.sold_to,shipTo:lp.addresses.ship_to,deliverTo:lp.addresses.deliver_to,frozen:true};
  const cust=(customers||[]).find(c=>c.id===(order?.customer_id||lp.customer_id));
  const soldTo=custAddr(cust);
  const shipTo=orderShipTo(order,customers)||(lp.destination&&lp.destination!==cust?.name?{name:lp.destination}:soldTo);
  return {soldTo,shipTo,deliverTo:fabAddr((fabricators||[]).find(f=>f.id===lp.fabricator_id)),frozen:false};
}
// Lines of an address block, for the screen and the printout
// QuickBooks slips often carry a billing email inside the address; it stays on file but isn't part of a shipping address.
const noEmail=t=>String(t||"").split(",").filter(x=>!x.includes("@")).join(",").trim();
const addrLines=a=>!a?[]:[a.attn&&`Attn: ${a.attn}`,noEmail(a.address),[a.city,[a.state,a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", "),a.phone].filter(x=>x&&String(x).trim());
// Short name for a plate in lists and on the fabricator's screen: Ship To, plus the project when it says something more
function lpDestination(order,customers){
  const ship=(order.ship_to_name||(customers||[]).find(c=>c.id===(order.ship_to_customer_id||order.customer_id))?.name||"").trim();
  const proj=(order.project_name||"").trim();
  if(!ship||!proj) return ship||proj||order.id;
  const a=ship.toLowerCase(), b=proj.toLowerCase();
  return a.includes(b)?ship:b.includes(a)?proj:`${ship} - ${proj}`;
}
// Where an order's PDF is stored. A packing list finds its PDF by its source file name.
const orderPdfPath=(orderId,name)=>`${orderId}/${(name||"").replace(/[^\w.\- ]+/g,"_")}`;
// Loose and Main lists only come with vessel jobs. Spare Parts can be a vessel job or a customer's own order.
const isVesselList=t=>/^(loose|main) parts$/i.test((t||"").trim());
async function readSlipPdf(file){
  const pdfjs=await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc=(await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  const doc=await pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer())}).promise;
  const items=[];
  for(let p=1;p<=doc.numPages;p++){
    const tc=await (await doc.getPage(p)).getTextContent();
    tc.items.forEach(i=>{ if(i.transform&&typeof i.str==="string") items.push({str:i.str,x:i.transform[4],y:i.transform[5],w:i.width,page:p}); });
  }
  return parseSlip(items);
}

function OrderPackingPanel({ order, packingLines, parts, packingSlipTypes, actions, lps=[], pdfs=null, onPdfsChanged }) {
  const isPhone=useIsPhone();
  const [busy,run]=useRun();
  const [slips,setSlips]=useState(null);     // review state: [{file,title,quote,slipDate,po,listType,error,lines:[...]}]
  const [reading,setReading]=useState(false);
  const [msg,setMsg]=useState(null);
  const mine=packingLines.filter(l=>l.order_id===order.id);
  const listNames=packingSlipTypes.map(t=>t.name);
  const groups=listNames.map(n=>({n,rows:mine.filter(l=>l.list_type===n)})).filter(g=>g.rows.length>0)
    .concat([...new Set(mine.map(l=>l.list_type))].filter(n=>!listNames.includes(n)).map(n=>({n,rows:mine.filter(l=>l.list_type===n)})));

  async function onFiles(e){
    const files=[...(e.target.files||[])]; e.target.value="";
    if(!files.length) return;
    setReading(true); setMsg(null);
    const out=[];
    for(const f of files){
      try{
        const r=await readSlipPdf(f);
        if(r.error){ out.push({file:f.name,error:r.error,lines:[]}); continue; }
        out.push({file:f.name,pdf:f,title:r.title,quote:r.quote,slipDate:r.slipDate,po:r.po,listType:guessListType(r.title,listNames),
          lines:r.lines.map((l,k)=>{
            const m=matchSlipLine(parts,l,()=>matchPart(parts,l.no,l.desc));
            const q=slipQty(l,m.pick);
            const flags=[...m.flags,...q.flags]; if(l.qty==null) flags.push("No quantity found. Type it in, or skip the line.");
            return {id:k,no:l.no,unread:!!l.unread,desc:l.desc,qty:q.qty,partId:m.pick?.id||"",candidates:m.candidates.map(c=>c.part.id),flags,include:true};
          })});
      }catch(err){ out.push({file:f.name,error:"Could not read this file: "+(err.message||err),lines:[]}); }
    }
    setReading(false); setNumPick({}); setSlips(out);
  }
  const upd=(si,fn)=>setSlips(prev=>prev.map((s,i)=>i===si?fn(s):s));
  const updLine=(si,li,ch)=>upd(si,s=>({...s,lines:s.lines.map((l,k)=>k===li?{...l,...ch}:l)}));

  const problems=(slips||[]).flatMap((s,si)=>{
    if(s.error) return [];
    const p=[];
    if(!s.listType) p.push(`${s.file}: choose the packing list type.`);
    if((slips||[]).findIndex(x=>!x.error&&x.listType===s.listType)!==si&&s.listType) p.push(`${s.file}: another file in this upload is also "${s.listType}". Load one at a time.`);
    s.lines.filter(l=>l.include).forEach(l=>{ if(!l.partId) p.push(`${s.file}: ${slipNo(l)} needs a part.`); if(!(+l.qty>0)) p.push(`${s.file}: ${slipNo(l)} needs a quantity above 0.`); });
    if(s.lines.filter(l=>l.include).length===0) p.push(`${s.file}: no lines selected.`);
    return p;
  });
  const goodSlips=(slips||[]).filter(s=>!s.error);
  // Quote / P.O. numbers on the slips that differ from the order, with the slips they were read from.
  const [numPick,setNumPick]=useState({});   // field → "change" | "keep"
  const numDiffs=[["quote","quote_number","Quote number"],["po","po_number","P.O. number"]].map(([k,field,label])=>{
    const cur=(order[field]||"").trim(); const by={};
    goodSlips.forEach(s=>{ const v=(s[k]||"").trim(); if(v) (by[v]=by[v]||[]).push(s); });
    const vals=Object.keys(by);
    if(!vals.length||(vals.length===1&&vals[0]===cur)) return null;
    return {k,field,label,cur,by,next:vals.length===1?vals[0]:null};
  }).filter(Boolean);
  numDiffs.filter(d=>d.next&&!numPick[d.field]).forEach(d=>problems.push(`Choose whether to change the ${d.label==="Quote number"?"quote number":"P.O. number"} to ${d.next}.`));

  async function saveAll(){
    const notKept=[], loaded=[];
    for(const s of goodSlips){
      const had=mine.some(l=>l.list_type===s.listType);
      if(had&&!window.confirm(`"${s.listType}" is already loaded for this order. Replace it with ${s.file}?`)) continue;
      await actions.savePackingList(order.id,s.listType,s.lines.filter(l=>l.include),{slipDate:(()=>{const m=(s.slipDate||"").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);return m?`${m[3]}-${m[1].padStart(2,"0")}-${m[2].padStart(2,"0")}`:null;})(),file:s.file});
      try{ await actions.uploadOrderPdf(order.id,s.pdf); }catch{ notKept.push(s.file); }
      loaded.push(s);
    }
    const changes={}, source=[];
    numDiffs.filter(d=>d.next&&numPick[d.field]==="change").forEach(d=>{
      const from=loaded.filter(s=>(s[d.k]||"").trim()===d.next);
      if(from.length){ changes[d.field]=d.next; source.push(...from.map(s=>s.file)); }
    });
    let numMsg="";
    if(Object.keys(changes).length){
      const on=await actions.applySlipNumbers(order.id,changes,[...new Set(source)]);
      numMsg=` ${numDiffs.filter(d=>changes[d.field]).map(d=>`${d.label} changed from ${d.cur||"blank"} to ${d.next}`).join("; ")} on the order${on.length?` and ${on.join(", ")}`:""}.`;
    }
    onPdfsChanged?.();
    const vesselOnMaint=order.order_type==="maintenance"&&goodSlips.some(s=>isVesselList(s.listType));
    setMsg({ok:true,text:`Loaded ${loaded.length} packing list${loaded.length===1?"":"s"}.${numMsg} If this order already has a license plate, open it and tap Update from order.${vesselOnMaint?" This order is set to Maintenance; if it's a vessel job, change Order type to Manufacturing.":""}${notKept.length?` ⚠ The lines loaded, but this PDF could not be saved: ${notKept.join(", ")}. Use Attach missing PDF(s) to try again.`:""}`}); setSlips(null);
  }
  // Each list's saved PDF, found by file name. pdfs is null until the order's folder has been read.
  const pdfOf=g=>{ const src=g.rows[0].source_file; return src&&pdfs?pdfs.find(d=>d.path===orderPdfPath(order.id,src))||null:null; };
  const missing=pdfs?groups.filter(g=>g.rows[0].source_file&&!pdfOf(g)):[];
  // Saves PDFs for lists that are already loaded. The lines are not read again or changed.
  async function onAttach(e){
    const files=[...(e.target.files||[])]; e.target.value=""; if(!files.length) return;
    const ok=[],bad=[];
    await run(async()=>{
      for(const f of files){
        const g=missing.find(x=>orderPdfPath(order.id,x.rows[0].source_file)===orderPdfPath(order.id,f.name));
        if(!g){ bad.push(f.name); continue; }
        await actions.uploadOrderPdf(order.id,f); ok.push(g.n);
      }
    });
    onPdfsChanged?.();
    setMsg({ok:bad.length===0,text:`${ok.length?`Attached: ${ok.join(", ")}. The loaded lines did not change. `:""}${bad.length?`Not attached: ${bad.join(", ")}. The file name must match a list that is missing its PDF.`:""}`});
  }
  const sel={fontSize:12,padding:"4px 6px",border:`1px solid ${C.border}`,borderRadius:4,maxWidth:"100%"};
  return <div style={{border:`1.5px solid ${C.border}`,borderRadius:8,padding:12,background:C.white}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      <div>
        <div style={{fontWeight:800,fontSize:13,color:C.navy}}>Packing lists</div>
        <div style={{fontSize:12,color:C.textLight}}>{mine.length===0?"None loaded. Upload the QuickBooks packing slip PDFs (Main, Loose, Spare). The LP is built from them.":`${groups.length} loaded · ${mine.length} lines`}</div>
      </div>
      <label style={{display:"inline-block",padding:"7px 14px",borderRadius:6,background:C.navy,color:"#fff",fontSize:13,fontWeight:700,cursor:reading?"wait":"pointer"}}>
        {reading?"Reading…":"Upload slip PDF(s)"}<input type="file" accept="application/pdf,.pdf" multiple disabled={reading} onChange={onFiles} style={{display:"none"}}/>
      </label>
    </div>
    {missing.length>0&&<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",marginTop:8,background:C.warnBg,border:`1px solid ${C.warnBdr}`,borderRadius:6,padding:"8px 10px",fontSize:12,color:C.warnText}}>
      <span style={{flex:"1 1 220px"}}>No PDF saved for {missing.map(g=>g.n).join(" and ")}. Attach the original file{missing.length>1?"s":""} to view {missing.length>1?"them":"it"} here. The lines won't change.</span>
      <label style={{display:"inline-block",padding:"5px 12px",borderRadius:6,border:`1.5px solid ${C.navy}`,background:C.white,color:C.navy,fontWeight:700,cursor:busy?"wait":"pointer"}}>
        📎 Attach missing PDF(s)<input type="file" accept="application/pdf,.pdf" multiple disabled={busy} onChange={onAttach} style={{display:"none"}}/>
      </label>
    </div>}
    {groups.map(g=><div key={g.n} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,marginTop:8,fontSize:12,borderTop:`1px solid ${C.border}`,paddingTop:6}}>
      <span><b>{g.n}</b> · {g.rows.length} lines{order.ship_date?` · ships ${fmtDate(order.ship_date)}`:""}{g.rows[0].slip_date?` · QuickBooks slip dated ${fmtDate(g.rows[0].slip_date)}`:""}{g.rows[0].source_file?` · ${g.rows[0].source_file}`:""}</span>
      <span style={{flex:1}}/>
      {pdfOf(g)&&<button disabled={busy} onClick={()=>run(async()=>{const u=await actions.getSalesOrderPdfUrl(pdfOf(g).path);window.open(u,"_blank","noopener");})} style={{border:`1px solid ${C.navy}`,background:C.white,color:C.navy,borderRadius:4,padding:"2px 8px",fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>📄 View PDF</button>}
      <button disabled={busy} onClick={()=>{if(window.confirm(`Remove the ${g.n} packing list${pdfOf(g)?" and its PDF":""} from this order?`))run(async()=>{ try{ await actions.deletePackingList(order.id,g.n); } finally { onPdfsChanged?.(); } });}} style={{border:`1px solid ${C.redBorder}`,background:C.white,color:C.red,borderRadius:4,padding:"2px 8px",fontSize:12,cursor:"pointer"}}>Remove</button>
    </div>)}
    {msg&&<div style={{marginTop:8,fontSize:12,fontWeight:600,color:msg.ok?C.greenText:C.red}}>{msg.text}</div>}
    {slips&&<Modal title="Review packing lists before loading" width={1000} onClose={()=>setSlips(null)} confirmClose="Discard these packing lists? Nothing has been loaded yet.">
      <div style={{display:"grid",gap:14}}>
        <div style={{fontSize:12,color:C.textMid}}>Check each line. Amber lines need a look. Nothing is saved until you press Load. Slips may print the old or the new part number; the match uses both plus the description.</div>
        {numDiffs.map(d=><div key={d.field} style={{background:C.warnBg,border:`1.5px solid ${C.warnBdr}`,borderRadius:8,padding:12,fontSize:13,color:C.warnText,display:"grid",gap:8}}>
          <div style={{fontWeight:800}}>{d.next?`${d.cur?`Change the ${d.label.replace("Quote","quote")} from ${d.cur} to ${d.next}?`:`Set the ${d.label.replace("Quote","quote")} to ${d.next}?`}`:`⚠ These slips print different ${d.label.replace("Quote","quote")}s. Check that they belong to the same order.`}</div>
          <div style={{fontSize:12}}>This order has <b>{d.cur||"no number"}</b>. Read from the packing slip{Object.values(d.by).flat().length>1?"s":""} you are loading:
            {Object.entries(d.by).map(([v,ss])=>ss.map((s,i)=><div key={v+i} style={{marginTop:3,overflowWrap:"anywhere"}}>• <b>{v}</b> on {s.listType||s.title||"packing slip"}{s.slipDate?`, dated ${s.slipDate}`:""} ({s.file})</div>))}
          </div>
          {d.next&&<>
            <label><input type="radio" name={d.field} checked={numPick[d.field]==="change"} onChange={()=>setNumPick(p=>({...p,[d.field]:"change"}))}/> Yes, use {d.next} on this order{lps.some(l=>lpIsPrep(l.status))?` and ${lps.filter(l=>lpIsPrep(l.status)).map(l=>l.id).join(", ")}`:""}</label>
            <label><input type="radio" name={d.field} checked={numPick[d.field]==="keep"} onChange={()=>setNumPick(p=>({...p,[d.field]:"keep"}))}/> No, keep {d.cur||"it blank"}</label>
            {lps.some(l=>!lpIsPrep(l.status)&&l.status!=="Cancelled")&&<div style={{fontSize:12}}>{lps.filter(l=>!lpIsPrep(l.status)&&l.status!=="Cancelled").map(l=>`${l.id} is ${l.status}`).join(", ")} and keeps its number.</div>}
          </>}
        </div>)}
        {slips.map((s,si)=>s.error
          ?<div key={si} style={{background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:10,fontSize:12,color:C.red}}><b>{s.file}</b><br/>{s.error}</div>
          :<div key={si} style={{border:`1.5px solid ${C.border}`,borderRadius:8,padding:10}}>
            <div style={{display:"flex",gap:10,flexWrap:"wrap",alignItems:"center",marginBottom:8}}>
              <b style={{fontSize:13}}>{s.title||s.file}</b>
              <span style={{fontSize:11,color:C.textLight}}>{s.file}</span>
              <span style={{fontSize:11,color:C.textMid}}>Quote {s.quote||"?"}{s.slipDate?` · ${s.slipDate}`:""}{s.po?` · PO ${s.po}`:""}</span>
              <select value={s.listType} onChange={e=>upd(si,x=>({...x,listType:e.target.value}))} style={sel}><option value="">Packing list type…</option>{listNames.map(n=><option key={n}>{n}</option>)}</select>
            </div>
            <UnreadNote lines={s.lines}/>
            {s.lines.map((l,li)=>{
              const cands=l.candidates.map(id=>parts.find(p=>p.id===id)).filter(Boolean);
              const rest=parts.filter(p=>isActive(p)&&!l.candidates.includes(p.id));
              const warn=l.flags.length>0;
              return <div key={l.id} style={{display:"grid",gridTemplateColumns:isPhone?"24px minmax(0,1fr) 64px":"24px minmax(0,1.2fr) 64px minmax(0,1.4fr)",gap:8,alignItems:"start",padding:"6px 4px",borderTop:`1px solid ${C.border}`,background:!l.include?"#f4f4f4":warn?"#FFF8E6":"transparent",opacity:l.include?1:.6}}>
                <input type="checkbox" checked={l.include} onChange={e=>updLine(si,li,{include:e.target.checked})} style={{marginTop:4}}/>
                <div style={{fontSize:12}}><b style={{fontFamily:"monospace",color:l.unread?C.red:undefined}}>{slipNo(l)}</b> {l.desc}{l.flags.map((f,k)=><div key={k} style={{color:C.amber,fontWeight:700,fontSize:11}}>⚠ {f}</div>)}</div>
                <input type="number" min="0" value={l.qty} onChange={e=>updLine(si,li,{qty:e.target.value})} style={{...sel,width:60,fontFamily:"monospace"}}/>
                <select value={l.partId} onChange={e=>updLine(si,li,{partId:e.target.value})} style={{...sel,...(isPhone?{gridColumn:"2 / -1",minHeight:40}:{})}}>
                  <option value="">Choose part…</option>
                  {cands.length>0&&<optgroup label="Suggested">{cands.map(p=><option key={p.id} value={p.id}>{p.id} · {p.description}</option>)}</optgroup>}
                  <optgroup label="All parts">{rest.map(p=><option key={p.id} value={p.id}>{p.id} · {p.description}</option>)}</optgroup>
                </select>
              </div>;
            })}
          </div>)}
        {problems.length>0&&<div style={{fontSize:12,color:C.red}}>{problems.slice(0,6).map((p,i)=><div key={i}>• {p}</div>)}{problems.length>6&&<div>…and {problems.length-6} more</div>}</div>}
        <div style={{display:"flex",justifyContent:"flex-end",gap:8}}>
          <Btn variant="outline" onClick={()=>setSlips(null)}>Cancel</Btn>
          <Btn disabled={busy||goodSlips.length===0||problems.length>0} onClick={()=>run(saveAll)}>Load {goodSlips.length} packing list{goodSlips.length===1?"":"s"}</Btn>
        </div>
      </div>
    </Modal>}
  </div>;
}

// Replace one part with another on an order (its packing lists, part lines and open LPs) or on one LP.
// Typical use: the sales order called for an obsolete part and its successor ships instead.
function SubstitutePartModal({ order=null, lp=null, fromChoices, defaultFrom="", parts, lps, actions, onClose, onDone }){
  const [busy,run]=useRun();
  const [from,setFrom]=useState(defaultFrom||(fromChoices.length===1?fromChoices[0]:""));
  const [to,setTo]=useState("");
  const fromPart=parts.find(p=>p.id===from), toPart=parts.find(p=>p.id===to);
  const [reason,setReason]=useState("");
  useEffect(()=>{ if(fromPart&&!isActive(fromPart)) setReason(r=>r||"Obsolete part replaced"); },[from]);
  const scope=order?(lps||[]).filter(l=>l.order_id===order.id):(lp?[lp]:[]);
  const hits=scope.filter(l=>l.status!=="Cancelled").map(l=>({l,lines:(l.items||[]).filter(i=>i.partId===from)})).filter(x=>x.lines.length>0);
  const changeLps=hits.filter(x=>lpIsPrep(x.l.status));
  const skipLps=hits.filter(x=>!lpIsPrep(x.l.status));
  const pickedOld=changeLps.reduce((s,x)=>s+x.lines.reduce((t,i)=>t+(isWarehouseLine(i)?(+i.picked||0):0),0),0);
  const [pickNow,setPickNow]=useState(true);
  const stockShort=toPart&&pickedOld>0&&(toPart.stock||0)<pickedOld;
  const toChoices=parts.filter(p=>isActive(p)&&p.id!==from);
  const label=id=>{const p=parts.find(x=>x.id===id); return `${id}${p?` · ${p.description}`:""}${p&&!isActive(p)?" (inactive)":""}`;};
  async function go(){
    const r=await actions.substitutePart({orderId:order?.id||null,lpId:order?null:lp?.id,fromPartId:from,toPartId:to,reason,pickNow:pickNow&&pickedOld>0});
    const bits=[];
    if(order) bits.push(`${r.packing_lines+r.maint_lines} order line${r.packing_lines+r.maint_lines===1?"":"s"} changed`);
    if(r.lps.length) bits.push(`updated ${r.lps.join(", ")}`);
    if(r.returned) bits.push(`${r.returned} × ${from} returned to stock`);
    if(r.picked) bits.push(`${r.picked} × ${to} picked`);
    let text=`✓ ${from} replaced by ${to}: ${bits.join("; ")||"nothing else to change"}.`;
    if(r.skipped_lps.length) text+=` Not changed (already ${r.skipped_lps.map(s=>`${s.id} ${s.status}`).join(", ")}).`;
    if(r.pick_errors.length) text+=` Could not pick the replacement: ${r.pick_errors.join("; ")}`;
    onDone?.(text); onClose();
  }
  return <Modal title={order?`Substitute a part on ${order.id}`:`Substitute a part on ${lp?.id}`} onClose={onClose} width={560}>
    <div style={{display:"grid",gap:12}}>
      <Sel label="Part to replace" value={from} onChange={e=>setFrom(e.target.value)}>
        <option value="">Choose…</option>
        {fromChoices.map(id=><option key={id} value={id}>{label(id)}</option>)}
      </Sel>
      <Field label="Replace with">
        <PartPicker parts={toChoices} value={to} onChange={setTo} placeholder="Search the replacement part…"/>
      </Field>
      {toPart&&<div style={{fontSize:12,color:C.textMid}}>{toPart.description} · {toPart.stock||0} {toPart.uom||""} in stock{toPart.location?` · 📍 ${toPart.location}`:""} <DirectShipNote part={toPart}/></div>}
      <Input label="Reason (saved in the activity log)" value={reason} onChange={e=>setReason(e.target.value)} placeholder="e.g. 1/2&quot; obsolete, ship 1/4&quot;"/>
      {from&&<div style={{background:C.offWhite,borderRadius:8,padding:10,fontSize:12,color:C.textMid,display:"grid",gap:4}}>
        <b style={{color:C.navy}}>What changes</b>
        {order&&<div>• This order's packing-list and part lines for {from} switch to {to||"the replacement"} (same quantity).</div>}
        {changeLps.map(x=>{const pk=x.lines.reduce((t,i)=>t+(+i.picked||0),0); const q=x.lines.reduce((t,i)=>t+(+i.qty||0),0);
          return <div key={x.l.id}>• {x.l.id} ({x.l.status}): {q} × {from} becomes {q} × {to||"the replacement"}{pk>0?`. ${pk} already picked go back to stock.`:"."}</div>;})}
        {order&&changeLps.length===0&&<div>• No open license plate on this order has {from}.</div>}
        {skipLps.map(x=><div key={x.l.id} style={{color:C.amber,fontWeight:700}}>⚠ {x.l.id} is {x.l.status} and will not be changed. If it went out with {from}, fix it there by hand.</div>)}
      </div>}
      {pickedOld>0&&<label style={{display:"flex",gap:8,alignItems:"center",fontSize:13}}>
        <input type="checkbox" checked={pickNow} onChange={e=>setPickNow(e.target.checked)}/>
        Pick {pickedOld} × {to||"the replacement"} into the license plate now (takes it out of stock)
      </label>}
      {pickNow&&stockShort&&<div style={{fontSize:12,color:C.red,fontWeight:700}}>⚠ Only {toPart.stock||0} of {to} in stock, so the pick will fail. The line will be left to pick later.</div>}
      <div style={{display:"flex",justifyContent:"flex-end",gap:8}}>
        <Btn variant="outline" onClick={onClose}>Cancel</Btn>
        <Btn disabled={busy||!from||!toPart||from===to} onClick={()=>run(go)}>{busy?"Substituting…":"Substitute"}</Btn>
      </div>
    </div>
  </Modal>;
}

function OrderLpPanel({ order, lps, actions, disabled, packingCount=0, onOpenLp }) {
  const [busy,run]=useRun();
  const [msg,setMsg]=useState(null);
  const mine=lps.filter(l=>l.order_id===order.id);
  async function create(){
    if(mine.length>0&&!window.confirm(`This order already has ${mine.length} license plate${mine.length>1?"s":""} (${mine.map(l=>l.id).join(", ")}).\n\nCreate another one?`)) return;
    try{
      const r=await actions.createLpFromOrder(order.id);
      setMsg({ok:true,text:`Created ${r.id}: ${r.lines} lines${r.direct?` (${r.direct} ship direct from supplier)`:""}.${r.skipped.length?` Skipped unknown parts: ${[...new Set(r.skipped)].join(", ")}.`:""}`});
    }catch(e){ setMsg({ok:false,text:e.message||String(e)}); }
  }
  const sc=lpStatusColor;
  const small={minHeight:36,padding:"0 12px",borderRadius:6,fontSize:12,fontWeight:700,cursor:"pointer"};
  return <div style={{border:`1.5px solid ${C.border}`,borderRadius:8,padding:12,background:C.white,display:"grid",gap:8}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      <div>
        <div style={{fontWeight:800,fontSize:13,color:C.navy}}>Shipment license plate</div>
        {mine.length===0&&<div style={{fontSize:12,color:C.textLight}}>{packingCount>0?"None yet. Will load every line from this order's packing lists.":(order.order_type==="maintenance"?"None yet. Will load this order's part lines.":"None yet. Upload the packing slips first; the license plate is built from them.")}</div>}
      </div>
      <Btn variant={mine.length>0?"outline":"primary"} disabled={busy||disabled||(packingCount===0&&order.order_type!=="maintenance")} onClick={()=>run(create)}>{busy?"Creating…":mine.length>0?"Create another LP":"Create LP from order"}</Btn>
    </div>
    {mine.map(l=>{ const pr=lpPickProgress(l.items); const canPick=lpIsPrep(l.status)&&(l.type||"Outbound")==="Outbound"&&pr.qty>0;
      return <div key={l.id} style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",borderTop:`1px solid ${C.border}`,paddingTop:8}}>
        <span style={{fontFamily:"monospace",fontWeight:800,fontSize:13,color:C.navy}}>{l.id}</span>
        <Badge color={sc(l.status)}>{l.status}</Badge>
        {pr.qty>0&&<span style={{fontSize:12,color:C.textMid}}>{pr.picked}/{pr.qty} picked</span>}
        <span style={{flex:1}}/>
        {onOpenLp&&<button onClick={()=>onOpenLp(l.id)} style={{...small,border:`1.5px solid ${C.navy}`,background:C.white,color:C.navy}}>Open</button>}
        {onOpenLp&&canPick&&<button onClick={()=>onOpenLp(l.id,true)} style={{...small,border:"none",background:C.navy,color:"#fff"}}>▶ Pick</button>}
      </div>; })}
    {msg&&<div style={{fontSize:12,fontWeight:600,color:msg.ok?C.greenText:C.red}}>{msg.text}</div>}
  </div>;
}

function OrderDetailModal({ packingLines, packingSlipTypes, lps, order, customers, orderLines, maintLines, vesselModels, controlLines, maintKits, kitLines, parts, actions, onClose, onOpenLp }) {
  const [f,setF]=useState({order_type:order.order_type||"manufacturing",customer_id:order.customer_id||"",quote_number:order.quote_number||"",po_number:order.po_number||"",project_name:order.project_name||"",notes:order.notes||"",status:order.status||"Open",ship_date:order.ship_date||"",ship_to_customer_id:order.ship_to_customer_id||"",...Object.fromEntries(SHIP_TO_KEYS.map(k=>[k,order[k]||""]))});
  const [busy,run]=useRun();
  // Loading slips can change these on the order while this window is open; show the new value, don't save the old one back.
  useEffect(()=>{ setF(p=>({...p,quote_number:order.quote_number||""})); },[order.quote_number]);
  useEffect(()=>{ setF(p=>({...p,po_number:order.po_number||""})); },[order.po_number]);
  const set=(k)=>(e)=>setF(p=>({...p,[k]:e.target.value}));
  const isMaint=(order.order_type||"manufacturing")==="maintenance";
  const dirty=["order_type","customer_id","quote_number","po_number","project_name","notes","status","ship_date","ship_to_customer_id",...SHIP_TO_KEYS].some(k=>(f[k]||"")!==(order[k]||(k==="status"?"Open":k==="order_type"?"manufacturing":"")));
  // Lines of the current type are hidden (not deleted) after a type change, so say so before saving.
  const typeChanged=f.order_type!==(order.order_type||"manufacturing");
  const oldTypeLines=isMaint?maintLines.filter(l=>l.order_id===order.id).length:orderLines.filter(l=>l.order_id===order.id).length;
  const typeLabel=t=>t==="maintenance"?"Maintenance":"Manufacturing";
  // Maintenance → Manufacturing: the old part lines would keep counting as demand on top of the packing lists.
  const openMaint=maintLines.filter(l=>l.order_id===order.id&&l.status==="Open");
  const toMfg=typeChanged&&isMaint&&openMaint.length>0;
  const hasPacking=(packingLines||[]).some(l=>l.order_id===order.id);
  const [removeOldPick,setRemoveOld]=useState(null);
  const removeOld=removeOldPick??hasPacking;
  // Saved PDFs. Falls back to the one stored on the order if the folder can't be listed.
  const [pdfs,setPdfs]=useState(null);
  const [pdfTick,setPdfTick]=useState(0);
  useEffect(()=>{ let on=true; actions.listSalesOrderPdfs(order.id).then(v=>{ if(on) setPdfs(v); }).catch(()=>{}); return()=>{on=false;}; },[order.id,pdfTick]);
  const pdfList=pdfs||(order.source_pdf_path?[{name:"",path:order.source_pdf_path}]:[]);
  // A PDF that no loaded packing list came from is an earlier version that has since been replaced.
  const pdfLabel=d=>{
    const l=(packingLines||[]).find(x=>x.order_id===order.id&&x.source_file&&orderPdfPath(order.id,x.source_file)===d.path);
    if(l) return l.list_type;
    if(!pdfs||!(packingLines||[]).some(x=>x.order_id===order.id)) return "Sales order PDF";
    const t=(packingSlipTypes||[]).map(x=>x.name).find(x=>d.name.toLowerCase().includes(x.toLowerCase()));
    return `Old PDF, replaced${t?` (${t})`:""}`;
  };
  const [subOpen,setSubOpen]=useState(false);
  const [subMsg,setSubMsg]=useState("");
  const subChoices=[...new Set([
    ...(packingLines||[]).filter(l=>l.order_id===order.id).map(l=>l.part_id),
    ...maintLines.filter(l=>l.order_id===order.id&&l.line_type==="part"&&l.status!=="Cancelled").map(l=>l.part_id),
    ...(lps||[]).filter(l=>l.order_id===order.id&&lpIsPrep(l.status)).flatMap(l=>(l.items||[]).map(i=>i.partId)),
  ].filter(Boolean))].sort();
  const soldLines=addrLines(custAddr(customers.find(c=>c.id===f.customer_id)));
  const fillShipTo=c=>setF(p=>({...p,ship_to_customer_id:c.id,ship_to_name:c.name||"",ship_to_attn:c.contact||"",ship_to_address:[c.address_line1,c.address_line2].filter(Boolean).join(", "),ship_to_city:c.city||"",ship_to_state:c.state||"",ship_to_zip:c.zip||"",ship_to_phone:c.phone||""}));
  function saveDetails(){
    if(!shipDateOk(f.ship_date)){ window.alert("Check the year on the ship date."); return; }
    if(typeChanged&&!isMaint&&oldTypeLines>0&&!window.confirm(`This order has ${oldTypeLines} vessel line(s). After changing it to ${typeLabel(f.order_type)} they are hidden on this order. Change the type anyway?`)) return;
    const drop=toMfg&&removeOld?openMaint:[];
    run(async()=>{ await actions.updateOrder(order.id,{order_type:f.order_type,customer_id:f.customer_id||null,quote_number:f.quote_number||null,po_number:f.po_number||null,project_name:f.project_name||null,notes:f.notes||null,status:f.status,ship_date:f.ship_date||null,ship_to_customer_id:f.ship_to_customer_id||null,...Object.fromEntries(SHIP_TO_KEYS.map(k=>[k,f[k].trim()||null]))});
      if(drop.length) await actions.removeOpenMaintLines(order.id,drop); });
  }
  function deleteThisOrder(){
    const mine=(lps||[]).filter(l=>l.order_id===order.id);
    const sent=mine.filter(lpBlocksOrderDelete);
    if(sent.length){ window.alert(orderDeleteBlockedMsg(order.id,sent)); return; }
    const picked=mine.some(l=>(l.items||[]).some(i=>(i.picked||0)>0&&isWarehouseLine(i)));
    const lpText=mine.length?`\n\nThis also deletes ${mine.map(l=>l.id).join(", ")}.${picked?" Everything picked goes back to inventory.":""}`:"";
    if(!window.confirm(`Delete order ${order.id} and all its lines?${lpText}\n\nThis can't be undone.`)) return;
    run(async()=>{ await actions.deleteOrder(order.id); onClose(); });
  }
  return <Modal title={order.id} onClose={onClose}>
    <div style={{display:"grid",gap:14}}>
      <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
        <Badge color={isMaint?"navy":"blue"}>{isMaint?"Maintenance PO":"Manufacturing"}</Badge>
        <span style={{fontSize:11,color:C.textLight}}>Created {fmtDate((order.created_at||"").slice(0,10))}</span>
        {order.part_numbering==="old"&&<Badge color="amber">PDF used old part numbers</Badge>}
        {pdfList.map(d=><span key={d.path} style={{display:"inline-flex",gap:4,alignItems:"center"}}><button title={d.name} onClick={()=>run(async()=>{const u=await actions.getSalesOrderPdfUrl(d.path);window.open(u,"_blank","noopener");})} style={{border:`1px solid ${C.navy}`,background:C.white,color:C.navy,borderRadius:5,padding:"3px 10px",fontSize:12,fontWeight:700,cursor:"pointer"}}>📄 {pdfLabel(d)}</button>
          {pdfLabel(d).startsWith("Old PDF")&&<button title="Delete this old PDF" disabled={busy} onClick={()=>{ if(window.confirm(`Delete ${d.name}? No packing list on this order uses it. This can't be undone.`)) run(async()=>{ await actions.deleteOrderPdfs(order.id,[d.path]); setPdfTick(t=>t+1); }); }} style={{border:`1px solid ${C.redBorder}`,background:C.white,color:C.red,borderRadius:4,padding:"3px 8px",fontSize:12,cursor:"pointer"}}>✕</button>}</span>)}
      </div>
      <div style={{display:"grid",gap:10,background:C.offWhite,borderRadius:8,padding:12}}>
        <Sel label="Order type" value={f.order_type} onChange={set("order_type")}>
          <option value="manufacturing">Manufacturing — vessel build (packing slips)</option>
          <option value="maintenance">Maintenance — customer purchase order (parts / kits)</option>
        </Sel>
        {toMfg&&<label style={{display:"flex",gap:8,alignItems:"flex-start",background:C.warnBg,border:`1.5px solid ${C.warnBdr}`,borderRadius:8,padding:"10px 12px",fontSize:13,color:C.warnText}}>
          <input type="checkbox" checked={removeOld} onChange={e=>setRemoveOld(e.target.checked)} style={{marginTop:3}}/>
          <span><b>Remove the {openMaint.length} maintenance line{openMaint.length!==1?"s":""} when I save.</b> {hasPacking
            ? "Replenishment takes a manufacturing order's parts from its packing lists, so leaving these would count them twice."
            : "No packing list is loaded yet, so load one before removing these. If you keep them they are hidden, but still count as demand."}</span>
        </label>}
        <Sel label="Sold To (who signed the PO)" value={f.customer_id} onChange={set("customer_id")}><option value="">Select customer…</option>{customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</Sel>
        {soldLines.length>0&&<div style={{fontSize:12,color:C.textMid,marginTop:-4}}>{soldLines.join(" · ")}</div>}
        <div style={{border:`1px solid ${C.border}`,borderRadius:8,padding:12,display:"grid",gap:10,background:C.white}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
            <span style={{fontWeight:800,fontSize:13,color:C.navy}}>Ship To <span style={{fontWeight:400,fontSize:12,color:C.textMid}}>where the {isMaint?"parts go":"vessel ends up"}</span></span>
            <select aria-label="Fill Ship To from a customer" value="" onChange={e=>{ const c=customers.find(x=>x.id===e.target.value); if(c) fillShipTo(c); }} style={{...inputStyle,width:"auto",maxWidth:240,padding:"4px 8px",fontSize:12}}>
              <option value="">Fill from a customer…</option>{customers.map(c=><option key={c.id} value={c.id}>{c.name}{c.city?` (${c.city})`:""}</option>)}
            </select>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:10}}>
            <Input label="Ship To name" value={f.ship_to_name} onChange={set("ship_to_name")}/><Input label="Attn" value={f.ship_to_attn} onChange={set("ship_to_attn")}/>
            <Input label="Ship To address" value={f.ship_to_address} onChange={set("ship_to_address")}/><Input label="Phone" value={f.ship_to_phone} onChange={set("ship_to_phone")}/>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"minmax(0,2fr) minmax(0,.7fr) minmax(0,1fr)",gap:10}}>
            <Input label="City" value={f.ship_to_city} onChange={set("ship_to_city")}/><Input label="State" value={f.ship_to_state} onChange={set("ship_to_state")}/><Input label="ZIP" value={f.ship_to_zip} onChange={set("ship_to_zip")}/>
          </div>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:10}}>
          <Input label="Quote number" value={f.quote_number} onChange={set("quote_number")}/>
          <Input label="Customer P.O. number" value={f.po_number} onChange={set("po_number")}/>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:10}}>
          <Input label="Project name" value={f.project_name} onChange={set("project_name")}/>
          <div><Input label="Ship date (all packing slips)" type="date" value={f.ship_date} onChange={set("ship_date")}/>{f.status==="Open"&&<ShipDayNote date={f.ship_date}/>}</div>
        </div>
        <Input label="Notes" value={f.notes} onChange={set("notes")}/>
        <Sel label="Order status" value={f.status} onChange={set("status")}><option>Open</option><option>Closed</option><option>Cancelled</option></Sel>
        <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
          <Btn variant="danger" disabled={busy} onClick={deleteThisOrder}>Delete order</Btn>
          <Btn disabled={!dirty||busy} onClick={saveDetails}>{busy?"Saving…":dirty?"Save order details":"✓ Details saved"}</Btn>
        </div>
        <div style={{fontSize:11,color:C.textLight,textAlign:"right"}}>This button saves the fields above. {isMaint?"Purchase order lines":"Vessel lines"} below save as soon as you add or change them.</div>
      </div>
      <OrderPackingPanel order={order} packingLines={packingLines||[]} parts={parts} packingSlipTypes={packingSlipTypes||[]} actions={actions} lps={(lps||[]).filter(l=>l.order_id===order.id)} pdfs={pdfs} onPdfsChanged={()=>setPdfTick(t=>t+1)}/>
      <OrderLpPanel order={order} lps={lps||[]} actions={actions} onOpenLp={onOpenLp} packingCount={(packingLines||[]).filter(l=>l.order_id===order.id).length} disabled={(order.status||"Open")!=="Open"}/>
      {subChoices.length>0&&<div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
        <Btn variant="outline" disabled={busy} onClick={()=>setSubOpen(true)}>⇄ Substitute a part</Btn>
        <span style={{fontSize:12,color:subMsg?C.greenText:C.textLight,fontWeight:subMsg?700:400,flex:"1 1 240px"}}>{subMsg||"Swap a part (e.g. an obsolete one) on this order and its open license plates. Picked stock is returned."}</span>
      </div>}
      {subOpen&&<SubstitutePartModal order={order} fromChoices={subChoices} parts={parts} lps={lps||[]} actions={actions} onClose={()=>setSubOpen(false)} onDone={setSubMsg}/>}
      <SectionTitle>{isMaint?"Purchase order lines":"Vessels on this order"}</SectionTitle>
      {isMaint
        ? <MaintenanceLines order={order} lines={maintLines.filter(l=>l.order_id===order.id)} parts={parts} maintKits={maintKits} kitLines={kitLines} actions={actions}/>
        : <VesselLines order={order} lines={orderLines.filter(l=>l.order_id===order.id)} vesselModels={vesselModels} parts={parts} packingLines={(packingLines||[]).filter(l=>l.order_id===order.id)} loadedLists={[...new Set((packingLines||[]).filter(l=>l.order_id===order.id).map(l=>l.list_type))]} actions={actions}/>}
    </div>
  </Modal>;
}

// ─── Import a QuickBooks sales order PDF → customer + order + packing list + LP ───
const SO_OLD_KEY="so_import_use_old_part_numbers";
const toIsoDate=s=>{const m=(s||"").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);return m?`${m[3]}-${m[1].padStart(2,"0")}-${m[2].padStart(2,"0")}`:"";};
// "SalesOrd_4295_Prysmian_Spare_Parts_from_TGO_Technologies_Inc..pdf" -> "Prysmian Spare Parts"
function projectFromFileName(name,quote){
  let s=(name||"").replace(/\.pdf$/i,"").replace(/_from_.*$/i,"").replace(/_/g," ");
  s=s.replace(/^.*?\b(SalesOrd|Sales Order|PackingSlip|Packing Slip)\b\s*/i,"").replace(/^\s*SO\s+/i,"");
  if(quote) s=s.replace(new RegExp("^\\s*"+quote.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"\\b"),"");
  return s.replace(/\s+/g," ").trim();
}
// Slips list tubing by the section ("Kynar Tubing - 10' Section", qty 1) but stock is kept in feet.
const UNREAD_FLAG="The app couldn't read this line's part number. Look at the PDF and choose the part, or untick the line.";
const slipNo=l=>l.no||"Unreadable line";
// A line whose number couldn't be read is never matched automatically; its description only suggests parts.
function matchSlipLine(parts,l,match){
  if(!l.unread) return match();
  return {...matchPart(parts,"(unread)",(l.desc||"").replace(/^[\d\s-]+/,"")),pick:null,flags:[UNREAD_FLAG],notes:[],hit:null};
}
function UnreadNote({ lines }){
  const n=lines.filter(l=>l.unread&&!l.partId&&l.include).length;
  return n?<div style={{background:"#FFF0F2",border:`1px solid ${C.redBorder}`,borderRadius:6,padding:"8px 12px",margin:"0 0 8px",fontSize:13,fontWeight:700,color:C.red}}>⚠ {n} line{n>1?"s":""} on this slip couldn't be read. Choose the part{n>1?"s":""} before you load it.</div>:null;
}
function slipQty(l,part){
  if(l.qty==null) return {qty:"",flags:[]};
  const ft=part?.uom==="FT"&&+((l.desc||"").match(/(\d+(?:\.\d+)?)\s*(?:'|ft\b)\s*section/i)?.[1]||0);
  return ft?{qty:String(l.qty*ft),flags:[`Counted in feet: ${l.qty} × ${ft}' section = ${l.qty*ft} ft.`]}:{qty:String(l.qty),flags:[]};
}
function matchSoLines(parsedLines,parts,scheme,prev){
  return parsedLines.map((l,k)=>{
    const m=matchSlipLine(parts,l,()=>matchPartScheme(parts,l.no,l.desc,scheme));
    const old=prev?.[k];
    const q=slipQty(l,m.pick);
    const flags=[...m.flags,...q.flags]; if(l.qty==null) flags.push("No quantity found. Type it in, or skip the line.");
    return {id:k,no:l.no,unread:!!l.unread,desc:l.desc,qty:old&&old.qty!==old.autoQty?old.qty:q.qty,autoQty:q.qty,include:old?old.include:true,
      partId:old?.manual?old.partId:(m.pick?.id||""),manual:!!old?.manual,
      candidates:m.candidates.map(c=>c.part.id),flags,notes:m.notes,hit:m.hit};
  });
}

const addrToForm=a=>({name:a?.name||"",contact:a?.attn||"",phone:a?.phone||"",email:"",address_line1:a?.address||"",address_line2:"",city:a?.city||"",state:a?.state||"",zip:a?.zip||""});
const streetKey=s=>(s||"").toLowerCase().replace(/\bstreet\b/g,"st").replace(/\bwest\b/g,"w").replace(/\beast\b/g,"e").replace(/\bnorth\b/g,"n").replace(/\bsouth\b/g,"s").replace(/\broad\b/g,"rd").replace(/\bavenue\b/g,"ave").replace(/[^a-z0-9]/g,"");
// Customers that are, or might be, the same as this PDF address block.
function customerMatches(customers,form){
  const exact=customers.find(c=>sameCustomer(c,form))||null;
  const similar=customers.filter(c=>c.id!==exact?.id&&(
    (custKey(c.name)&&custKey(c.name)===custKey(form.name)) ||                       // same name, other ZIP
    similarity(c.name,form.name)>=0.6 ||                                              // close spelling
    (streetKey(c.address_line1)&&streetKey(c.address_line1)===streetKey(form.address_line1)&&zipKey(c.zip)===zipKey(form.zip)&&similarity(c.name,form.name)>=0.34)));
  return {exact,similar};
}
const custLine=c=>[c.name,[c.address_line1,c.city,[c.state,zipKey(c.zip)].filter(Boolean).join(" ")].filter(Boolean).join(", ")].filter(Boolean).join(" · ");

function CustomerPick({ title, hint, customers, value, onChange, allowSame=false }){
  const isPhone=useIsPhone();
  const {exact,similar}=customerMatches(customers,value.form);
  const set=k=>e=>onChange({...value,form:{...value.form,[k]:e.target.value}});
  const g2={display:"grid",gridTemplateColumns:isPhone?"minmax(0,1fr)":"minmax(0,1fr) minmax(0,1fr)",gap:10};
  const g3={display:"grid",gridTemplateColumns:isPhone?"minmax(0,1fr) minmax(0,1fr)":"minmax(0,2fr) minmax(0,.6fr) minmax(0,1fr)",gap:10};
  const suggested=[exact,...similar].filter(Boolean);
  return <div style={{border:`1.5px solid ${C.border}`,borderRadius:8,padding:12,display:"grid",gap:10}}>
    <div style={{fontWeight:800,fontSize:13,color:C.navy}}>{title} {hint&&<span style={{fontWeight:400,fontSize:11,color:C.textLight}}>{hint}</span>}</div>
    <div style={{fontSize:12,color:C.textMid}}>On the PDF: {custLine(value.form)||"—"}</div>
    <div style={{display:"flex",gap:16,fontSize:13,flexWrap:"wrap"}}>
      {allowSame&&<label><input type="radio" checked={value.mode==="same"} onChange={()=>onChange({...value,mode:"same"})}/> Same as Sold To</label>}
      <label><input type="radio" checked={value.mode==="existing"} onChange={()=>onChange({...value,mode:"existing",id:value.id||exact?.id||""})}/> Existing customer</label>
      <label><input type="radio" checked={value.mode==="new"} onChange={()=>onChange({...value,mode:"new"})}/> New customer</label>
    </div>
    {value.mode==="existing"&&<>
      <Sel value={value.id} onChange={e=>onChange({...value,id:e.target.value})}>
        <option value="">Select customer…</option>
        {suggested.length>0&&<optgroup label="Matches for this PDF">{suggested.map(c=><option key={c.id} value={c.id}>{custLine(c)}</option>)}</optgroup>}
        <optgroup label="All customers">{customers.filter(c=>!suggested.includes(c)).map(c=><option key={c.id} value={c.id}>{custLine(c)}</option>)}</optgroup>
      </Sel>
      {exact&&value.id===exact.id&&<div style={{fontSize:12,color:C.greenText,fontWeight:700}}>✓ Same name and ZIP as the PDF. This existing record will be used.</div>}
    </>}
    {value.mode==="new"&&<>
      {exact&&<div style={{fontSize:12,color:C.greenText,fontWeight:700}}>✓ "{exact.name}" already exists with this ZIP. It will be used; no duplicate is created.</div>}
      {!exact&&similar.length>0&&<div style={{background:"#FFF3CD",border:`1.5px solid ${C.amber}`,borderRadius:6,padding:"8px 10px",fontSize:12,color:"#7A5A00"}}>
        <b>⚠ Possible duplicate.</b> Is it one of these?
        {similar.slice(0,4).map(c=><div key={c.id} style={{display:"flex",gap:8,alignItems:"center",marginTop:4,flexWrap:"wrap"}}>
          <span>{custLine(c)}</span>
          <button onClick={()=>onChange({...value,mode:"existing",id:c.id})} style={{border:`1px solid ${C.navy}`,background:C.white,color:C.navy,borderRadius:4,padding:"2px 8px",fontSize:11,fontWeight:700,cursor:"pointer"}}>Use this one</button>
        </div>)}
      </div>}
      <div style={g2}><Input label="Name" value={value.form.name} onChange={set("name")}/><Input label="Contact (Attn)" value={value.form.contact} onChange={set("contact")}/></div>
      <div style={g2}><Input label="Address" value={value.form.address_line1} onChange={set("address_line1")}/><Input label="Phone" value={value.form.phone} onChange={set("phone")}/></div>
      <div style={g3}><Input label="City" value={value.form.city} onChange={set("city")}/><Input label="State" value={value.form.state} onChange={set("state")}/><Input label="ZIP" value={value.form.zip} onChange={set("zip")}/></div>
      <div style={{fontSize:11,color:C.textLight}}>Customers are matched on name + ZIP ("Inc", "Co", punctuation and capitals are ignored). If one already exists when you press Create, it is used instead of adding a duplicate.</div>
    </>}
  </div>;
}

function SalesOrderImportModal({ customers, orders, parts, packingSlipTypes, actions, onClose, onCreated }){
  const isPhone=useIsPhone();
  const [busy,run]=useRun();
  const [useOld,setUseOld]=useState(true);
  const [savedDefault,setSavedDefault]=useState(true);
  const [reading,setReading]=useState(false);
  const [err,setErr]=useState("");
  // One entry per PDF: {key, file, r (parsed), listType, lines}. The first one fills the customer and order boxes.
  const [docs,setDocs]=useState([]);
  const doc=docs[0]?.r||null;
  const blankPick={mode:"new",id:"",form:addrToForm(null)};
  const [sold,setSold]=useState(blankPick);
  const [ship,setShip]=useState(blankPick);
  const [hdr,setHdr]=useState({orderType:"",quote:"",po:"",projectName:"",shipDate:"",notes:""});
  const [opts,setOpts]=useState({createLp:true,addDemand:true});
  useEffect(()=>{ let on=true; actions.getAppSetting(SO_OLD_KEY).then(v=>{ if(on&&v!=null){ setUseOld(!!v); setSavedDefault(!!v); } }).catch(()=>{}); return()=>{on=false;}; },[]);
  const listNames=packingSlipTypes.map(t=>t.name);
  const scheme=useOld?"old":"new";
  useEffect(()=>{ setDocs(ds=>ds.map(d=>({...d,lines:matchSoLines(d.r.lines,parts,scheme,d.lines)}))); },[scheme]);   // re-match when the box changes; manual picks are kept

  async function onFiles(e){
    const files=[...(e.target.files||[])]; e.target.value=""; if(!files.length) return;
    setReading(true); setErr("");
    const errs=[]; const add=[];
    for(const f of files){
      if([...docs,...add].some(d=>d.file.name===f.name)){ errs.push(`${f.name} is already in this import.`); continue; }
      try{
        const r=await readSlipPdf(f);
        if(r.error){ errs.push(`${f.name}: ${r.error}`); continue; }
        add.push({key:`${f.name}|${Date.now()}`,file:f,r,listType:guessListType(`${r.title} ${f.name.replace(/_/g," ")}`,listNames),lines:matchSoLines(r.lines,parts,scheme,null)});
      }catch(ex){ errs.push(`${f.name}: could not read this file. ${ex.message||ex}`); }
    }
    if(add.length&&docs.length===0){
      const {r}=add[0];
      // A vessel job's PDFs are often named only "Loose Parts"; that's the list, not the project.
      const project=add.map(d=>{ const n=projectFromFileName(d.file.name,d.r.quote); return add.length>1||isVesselList(d.listType)?n.replace(/[\s,-]*\b(loose|main|spare) parts\s*$/i,"").trim():n; }).find(Boolean)||"";
      setHdr(h=>({orderType:h.orderType,quote:r.quote||"",po:r.po||"",projectName:project,shipDate:toIsoDate(r.shipDate||r.slipDate),notes:""}));
      const sf=addrToForm(r.soldTo), tf=addrToForm(r.shipTo||r.soldTo);
      const pick=f=>{ const {exact}=customerMatches(customers,f); return exact?{mode:"existing",id:exact.id,form:f}:{mode:"new",id:"",form:f}; };
      setSold(pick(sf));
      setShip(!r.shipTo||sameCustomer(sf,tf)?{mode:"same",id:"",form:tf}:pick(tf));
    }
    setDocs(ds=>[...ds,...add]); setErr(errs.join("\n")); setReading(false);
  }
  const updDoc=(k,ch)=>setDocs(ds=>ds.map(d=>d.key===k?{...d,...ch}:d));
  const updLine=(k,i,ch)=>setDocs(ds=>ds.map(d=>d.key===k?{...d,lines:d.lines.map((l,n)=>n===i?{...l,...ch}:l)}:d));
  const lines=docs.flatMap(d=>d.lines);
  const incOf=d=>d.lines.filter(l=>l.include);
  // Loose or Main Parts means a vessel job. Spare Parts alone could be either, so the person chooses.
  const hasVesselList=docs.some(d=>isVesselList(d.listType));
  const orderType=hdr.orderType||(hasVesselList?"manufacturing":"");
  const otherHits=lines.filter(l=>l.hit==="other").length, primaryHits=lines.filter(l=>l.hit==="primary").length;
  const schemeLooksWrong=doc&&otherHits>0&&otherHits>=primaryHits;
  const dupOrder=hdr.quote&&orders.find(o=>o.quote_number===hdr.quote);
  const problems=[];
  if(doc){
    [["Sold To",sold],["Ship To",ship]].forEach(([lbl,v])=>{
      if(v.mode==="existing"&&!v.id) problems.push(`${lbl}: choose the customer, or switch to New customer.`);
      if(v.mode==="new"&&!v.form.name.trim()) problems.push(`${lbl}: new customer needs a name.`);
    });
    if(!orderType) problems.push("Choose the order type: Manufacturing or Maintenance.");
    docs.forEach((d,n)=>{
      const nm=docs.length>1?`${d.listType||d.file.name}: `:"";
      if(!d.listType) problems.push(`${nm}choose the packing list type.`);
      else if(docs.findIndex(x=>x.listType===d.listType)!==n) problems.push(`${d.file.name}: another PDF here is also "${d.listType}". Change its type or remove it.`);
      if(incOf(d).length===0) problems.push(`${nm}no lines selected.`);
      incOf(d).forEach(l=>{ if(!l.partId) problems.push(`${nm}${slipNo(l)} needs a part.`); if(!(+l.qty>0)) problems.push(`${nm}${slipNo(l)} needs a quantity above 0.`); });
    });
  }
  // PDFs that may belong to a different order than the first one
  const mixed=docs.slice(1).flatMap(d=>{
    const w=[];
    if((d.r.quote||"")!==(doc.quote||"")) w.push(`quote ${d.r.quote||"(none)"}, not ${doc.quote||"(none)"}`);
    if((d.r.po||"")!==(doc.po||"")) w.push(`P.O. ${d.r.po||"(none)"}, not ${doc.po||"(none)"}`);
    if(d.r.soldTo&&doc.soldTo&&!sameCustomer(addrToForm(d.r.soldTo),addrToForm(doc.soldTo))) w.push(`customer ${d.r.soldTo.name}`);
    return w.length?[`${d.file.name} shows ${w.join("; ")}.`]:[];
  });
  // Address printed on this order's paperwork (kept on the order even if the customer record changes later)
  function shipSnapshot(){
    const f=ship.mode==="same"?sold.form:ship.form;
    const c=ship.mode==="existing"?(customers.find(x=>x.id===ship.id)||{}):ship.mode==="same"&&sold.mode==="existing"?(customers.find(x=>x.id===sold.id)||{}):{};
    return {name:f.name||c.name,attn:f.contact||c.contact,address:f.address_line1||c.address_line1,city:f.city||c.city,state:f.state||c.state,zip:f.zip||c.zip,phone:f.phone||c.phone};
  }
  async function save(){
    const r=await actions.importSalesOrder({scheme,quote:hdr.quote.trim(),po:hdr.po.trim(),projectName:hdr.projectName.trim(),notes:hdr.notes.trim(),
      shipDate:hdr.shipDate||null,
      lists:[...docs].sort((a,b)=>listNames.indexOf(a.listType)-listNames.indexOf(b.listType)).map(d=>({file:d.file,listType:d.listType,slipDate:toIsoDate(d.r.slipDate)||null,lines:incOf(d)})),
      soldTo:sold.mode==="existing"?{id:sold.id}:{form:{...sold.form,name:sold.form.name.trim()}},
      shipToSameAsSold:ship.mode==="same",
      shipToCustomer:ship.mode==="existing"?{id:ship.id}:{form:{...ship.form,name:ship.form.name.trim()}},
      shipTo:shipSnapshot(),
      createLp:opts.createLp,addDemand:orderType==="maintenance"&&opts.addDemand,orderType});
    if(!r.pdfSaved) alert(`The order was created, but this PDF could not be saved with it: ${r.notSaved.join(", ")}. You can still use the order.`);
    onCreated(r.orderId);
  }
  const sel={fontSize:12,padding:"4px 6px",border:`1px solid ${C.border}`,borderRadius:4,maxWidth:"100%"};
  const box={border:`1.5px solid ${C.border}`,borderRadius:8,padding:12,display:"grid",gap:10};
  const g2={display:"grid",gridTemplateColumns:isPhone?"minmax(0,1fr)":"minmax(0,1fr) minmax(0,1fr)",gap:10};
  const g3={display:"grid",gridTemplateColumns:isPhone?"minmax(0,1fr) minmax(0,1fr)":"minmax(0,2fr) minmax(0,.6fr) minmax(0,1fr)",gap:10};
  const setH=k=>e=>setHdr(p=>({...p,[k]:e.target.value}));
  const oldBox=<div style={{background:useOld?"#FFF8E6":C.offWhite,border:`1.5px solid ${useOld?C.amber:C.border}`,borderRadius:8,padding:"10px 12px"}}>
    <label style={{display:"flex",gap:10,alignItems:"center",fontSize:14,fontWeight:700,color:C.navy,cursor:"pointer"}}>
      <input type="checkbox" checked={useOld} onChange={e=>setUseOld(e.target.checked)} style={{width:18,height:18}}/>
      Use old part numbers
    </label>
    <div style={{fontSize:11,color:C.textMid,marginTop:4,marginLeft:28}}>
      {useOld?"Item numbers on the PDF are read as the OLD (pre-9/16/2026) numbers, e.g. 2201 = CT-4201.":"Item numbers on the PDF are read as the NEW numbers, e.g. 2201 = CT-2201."}
      {" "}Temporary, until TGO's sales orders print the new numbers.
      {useOld!==savedDefault&&<> <button onClick={()=>run(async()=>{await actions.setAppSetting(SO_OLD_KEY,useOld);setSavedDefault(useOld);})} style={{border:"none",background:"none",color:C.navy,textDecoration:"underline",cursor:"pointer",fontSize:11,padding:0}}>Make this the default for everyone</button></>}
    </div>
  </div>;

  return <Modal title="Import Sales Order PDF" width={1000} onClose={onClose} confirmClose={doc?"Discard this import? Nothing has been saved yet.":null}>
    <div style={{display:"grid",gap:14}}>
      {oldBox}
      <div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}>
        <label style={{display:"inline-block",padding:"8px 16px",borderRadius:6,background:C.navy,color:"#fff",fontSize:13,fontWeight:700,cursor:reading?"wait":"pointer"}}>
          {reading?"Reading…":doc?"+ Add another PDF":"Choose sales order PDF(s)"}<input type="file" accept="application/pdf,.pdf" multiple disabled={reading} onChange={onFiles} style={{display:"none"}}/>
        </label>
        <span style={{fontSize:12,color:C.textLight}}>{doc?"Add the order's other packing lists here so the license plate is complete.":"For a vessel job, choose its Loose, Main and Spare Parts PDFs together. Nothing is saved until you press Create."}</span>
      </div>
      {err&&<div style={{background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:10,fontSize:12,color:C.red,whiteSpace:"pre-line"}}>{err}</div>}
      {doc&&<>
        {schemeLooksWrong&&<div style={{background:"#FFF3CD",border:`1.5px solid ${C.amber}`,borderRadius:6,padding:10,fontSize:13,fontWeight:700,color:"#7A5A00"}}>
          ⚠ Most items look like {useOld?"NEW":"OLD"} part numbers. Did you mean to {useOld?"uncheck":"check"} "Use old part numbers"?</div>}
        {dupOrder&&<div style={{fontSize:12,color:C.amber,fontWeight:700}}>⚠ Order {dupOrder.id} already has quote number {hdr.quote}. Creating this makes a second order. To add a packing list to it instead, open that order and use Upload slip PDF(s).</div>}
        {mixed.length>0&&<div style={{background:"#FFF3CD",border:`1.5px solid ${C.amber}`,borderRadius:6,padding:10,fontSize:12,color:"#7A5A00"}}><b>⚠ Check that these PDFs are for the same order.</b> The first PDF is {docs[0].file.name}.{mixed.map((t,i)=><div key={i}>• {t}</div>)}</div>}

        <CustomerPick title="Sold To" hint="the customer on the order" customers={customers} value={sold} onChange={setSold}/>
        <CustomerPick title="Ship To" hint="saved as its own customer record and linked to the order" customers={customers} value={ship} onChange={setShip} allowSame/>

        <div style={box}>
          <div style={{fontWeight:800,fontSize:13,color:C.navy}}>Order</div>
          <Sel label="Order type" value={orderType} onChange={setH("orderType")}>
            {!orderType&&<option value="">Choose…</option>}
            <option value="maintenance">Maintenance — customer purchase order (parts / kits)</option>
            <option value="manufacturing">Manufacturing — vessel build (packing slips)</option>
          </Sel>
          <div style={{fontSize:12,color:!orderType||(orderType==="maintenance"&&hasVesselList)?C.amber:C.textLight,fontWeight:!orderType||(orderType==="maintenance"&&hasVesselList)?700:400}}>
            {!orderType?"Spare Parts can be either. Choose Manufacturing if it goes with a vessel job, or Maintenance if the customer ordered the parts on their own."
              :orderType==="maintenance"&&hasVesselList?"⚠ Loose Parts and Main Parts normally belong to a Manufacturing order."
              :!hdr.orderType?"Set to Manufacturing because this import has Loose or Main Parts.":""}</div>
          <div style={g2}><Input label="Quote number" value={hdr.quote} onChange={setH("quote")}/><Input label="Customer P.O. number" value={hdr.po} onChange={setH("po")}/></div>
          <div style={g2}><Input label="Project name" value={hdr.projectName} onChange={setH("projectName")}/><div><Input label="Ship date" type="date" value={hdr.shipDate} onChange={setH("shipDate")}/><ShipDayNote date={hdr.shipDate}/></div></div>
          {(!hdr.shipDate||hdr.shipDate<localToday())&&<div style={{fontSize:12,color:C.amber,fontWeight:700}}>⚠ {hdr.shipDate?"This ship date has passed. Slips often print the date they were made.":"No ship date."} Enter the real ship date; it sets when the parts are needed.</div>}
          <Input label="Notes" value={hdr.notes} onChange={setH("notes")}/>
        </div>

        {docs.map(d=><div key={d.key} style={box}>
          <div style={{display:"flex",gap:10,alignItems:"end",flexWrap:"wrap"}}>
            <div style={{flex:"1 1 200px"}}><Sel label="Packing list type" value={d.listType} onChange={e=>updDoc(d.key,{listType:e.target.value})}><option value="">Choose…</option>{packingSlipTypes.map(t=><option key={t.name}>{t.name}</option>)}</Sel></div>
            <span style={{flex:"2 1 220px",fontSize:12,color:C.textMid,overflowWrap:"anywhere"}}>📄 {d.file.name} · {incOf(d).length} of {d.lines.length} lines</span>
            {docs.length>1&&<Btn variant="outline" style={{padding:"6px 12px",fontSize:12}} onClick={()=>setDocs(ds=>ds.filter(x=>x.key!==d.key))}>Remove PDF</Btn>}
          </div>
          <div style={{fontWeight:800,fontSize:13,color:C.navy}}>Items <span style={{fontWeight:400,fontSize:11,color:C.textLight}}>· in PDF order · read as {useOld?"OLD":"NEW"} part numbers · amber lines need a look</span></div>
          <UnreadNote lines={d.lines}/>
          {d.lines.map((l,i)=>{
            const p=parts.find(x=>x.id===l.partId);
            const cands=l.candidates.map(id=>parts.find(x=>x.id===id)).filter(Boolean);
            const rest=parts.filter(x=>isActive(x)&&!l.candidates.includes(x.id));
            const warn=[...l.flags];
            if(p&&!isActive(p)) warn.push(`${p.id} is marked ${p.part_status||"Inactive"}. It can still be picked if it's on the shelf.`);
            if(p&&p.directFrom) warn.push(`Ships direct from ${p.directFrom}; it won't be picked here.`);
            if(p&&p.atFab) warn.push(`Fabricator stock; it ships from the fabricator, not picked here.`);
            else if(p&&+l.qty>0&&(p.stock||0)<+l.qty) warn.push(`Short: ${p.stock||0} in stock, need ${l.qty}.`);
            return <div key={l.id} style={{display:"grid",gridTemplateColumns:isPhone?"24px minmax(0,1fr) 60px":"24px minmax(0,1.2fr) 60px minmax(0,1.5fr) 110px",gap:8,alignItems:"start",padding:"6px 4px",borderTop:`1px solid ${C.border}`,background:!l.include?"#f4f4f4":warn.length?"#FFF8E6":"transparent",opacity:l.include?1:.6}}>
              <input type="checkbox" checked={l.include} onChange={e=>updLine(d.key,i,{include:e.target.checked})} style={{marginTop:4}}/>
              <div style={{fontSize:12}}>
                <b style={{fontFamily:"monospace",color:l.unread?C.red:undefined}}>{slipNo(l)}</b> {l.desc}
                {p&&<div style={{fontFamily:"monospace",fontSize:11,color:C.navy,fontWeight:700}}>{l.no?`${l.no} → `:""}{p.id}</div>}
                {warn.map((f,k)=><div key={k} style={{color:C.amber,fontWeight:700,fontSize:11}}>⚠ {f}</div>)}
                {l.notes.map((n,k)=><div key={"n"+k} style={{color:C.textMid,fontSize:11}}>ⓘ {n}</div>)}
              </div>
              <input type="number" min="0" value={l.qty} onChange={e=>updLine(d.key,i,{qty:e.target.value})} style={{...sel,width:56,fontFamily:"monospace"}}/>
              <select value={l.partId} onChange={e=>updLine(d.key,i,{partId:e.target.value,manual:true})} style={{...sel,...(isPhone?{gridColumn:"2 / -1",minHeight:40}:{})}}>
                <option value="">Choose part…</option>
                {cands.length>0&&<optgroup label="Suggested">{cands.map(x=><option key={x.id} value={x.id}>{x.id} · {x.description}</option>)}</optgroup>}
                <optgroup label="All parts">{rest.map(x=><option key={x.id} value={x.id}>{x.id} · {x.description}</option>)}</optgroup>
              </select>
              {!isPhone&&<div style={{fontSize:11,color:C.textMid}}>{p?<>Stock <b>{p.stock||0}</b><br/>Bin <b>{p.location||"—"}</b></>:""}</div>}
            </div>;
          })}
        </div>)}

        <div style={{display:"grid",gap:6,fontSize:13}}>
          <label><input type="checkbox" checked={opts.createLp} onChange={e=>setOpts(o=>({...o,createLp:e.target.checked}))}/> Create the license plate now (lines in PDF order; pick list sorts by bin)</label>
          {orderType!=="manufacturing"
            ? <label><input type="checkbox" checked={opts.addDemand} onChange={e=>setOpts(o=>({...o,addDemand:e.target.checked}))}/> Add the lines to order demand (Replenishment)</label>
            : <span style={{fontSize:12,color:C.textLight}}>These lines go on the order's packing lists, and Replenishment counts them as demand from there. Add the order's vessels to set the need-by dates; until then the ship date is used.</span>}
        </div>
        {problems.length>0&&<div style={{fontSize:12,color:C.red}}>{problems.slice(0,6).map((p,i)=><div key={i}>• {p}</div>)}{problems.length>6&&<div>…and {problems.length-6} more</div>}</div>}
        <div style={{display:"flex",justifyContent:"flex-end",gap:8}}>
          <Btn variant="outline" onClick={onClose}>Cancel</Btn>
          <Btn disabled={busy||problems.length>0} onClick={()=>run(save)}>{busy?"Creating…":`Create order${opts.createLp?" + LP":""}`}</Btn>
        </div>
      </>}
    </div>
  </Modal>;
}

function OrdersTab({ packingLines, packingSlipTypes, lps, orders, orderLines, maintLines, customers, vesselModels, controlLines, maintKits, kitLines, parts, actions, focus, onFocusDone, onOpenLp }) {
  const [typeFilter,setTypeFilter]=useState("all");
  const [search,setSearch]=useState("");
  const [showNew,setShowNew]=useState(false);
  const [showImport,setShowImport]=useState(false);
  const [openId,setOpenId]=useState(null);
  useEffect(()=>{ if(focus){ setOpenId(focus.id); onFocusDone?.(); } },[focus]);   // opened from an LP
  const custName=(id)=>customers.find(c=>c.id===id)?.name||"";
  const shown=orders.filter(o=>(typeFilter==="all"||(o.order_type||"manufacturing")===typeFilter)
    && `${o.id} ${o.quote_number||""} ${o.po_number||""} ${o.project_name||""} ${custName(o.customer_id)}`.toLowerCase().includes(search.toLowerCase()));
  // Open orders first, soonest ship date on top. Closed and cancelled ones keep their order below.
  const isOpen=o=>(o.status||"Open")==="Open";
  shown.sort((a,b)=>(isOpen(b)-isOpen(a))||(isOpen(a)?byShipDate(a.ship_date,b.ship_date):0));
  const open=orders.find(o=>o.id===openId);
  return <div>
    <div style={{display:"flex",gap:10,marginBottom:14,flexWrap:"wrap",alignItems:"center"}}>
      <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search order, quote, PO, project, customer…" style={{...inputStyle,flex:"1 1 220px"}}/>
      <select value={typeFilter} onChange={e=>setTypeFilter(e.target.value)} style={inputStyle}>
        <option value="all">All orders</option><option value="manufacturing">Manufacturing</option><option value="maintenance">Maintenance</option>
      </select>
      <Btn variant="outline" onClick={()=>setShowImport(true)}>📄 Import Sales Order PDF</Btn>
      <Btn onClick={()=>setShowNew(true)}>+ New Order</Btn>
    </div>
    <div style={{display:"grid",gap:10}}>
      {shown.map(o=>{
        const isMaint=(o.order_type||"manufacturing")==="maintenance";
        const vl=orderLines.filter(l=>l.order_id===o.id); const ml=maintLines.filter(l=>l.order_id===o.id);
        const byStatus={}; vl.forEach(l=>{byStatus[l.status]=(byStatus[l.status]||0)+1;});
        const plates=lps.filter(l=>l.order_id===o.id&&l.status!=="Cancelled"&&(l.type||"Outbound")==="Outbound"), prep=plates.filter(l=>lpIsPrep(l.status));
        const left=plates.length>0&&prep.length===0;      // every plate has gone out, so there is nothing left to pick or ship from here
        const picked=prep.length>0&&prep.every(l=>{const pr=lpPickProgress(l.items);return pr.qty>0&&pr.picked>=pr.qty;});
        return <div key={o.id} onClick={()=>setOpenId(o.id)} style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:7,padding:"14px 18px",cursor:"pointer"}}
          onMouseEnter={e=>{e.currentTarget.style.borderColor=C.amber;}} onMouseLeave={e=>{e.currentTarget.style.borderColor=C.border;}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
            <div>
              <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:4}}>
                <span style={{fontFamily:"monospace",fontSize:13,fontWeight:700,color:C.navy}}>{o.id}</span>
                <Badge color={isMaint?"navy":"blue"}>{isMaint?"Maintenance":"Manufacturing"}</Badge>
                {o.status&&o.status!=="Open"&&<Badge color={o.status==="Closed"?"green":"red"}>{o.status}</Badge>}
              </div>
              <div style={{fontSize:13,fontWeight:600,color:C.navy}}>{custName(o.customer_id)||"No customer"}{o.project_name?` · ${o.project_name}`:""}</div>
              <div style={{fontSize:11,color:C.textLight,marginTop:2,display:"flex",gap:12,flexWrap:"wrap"}}>
                {o.quote_number&&<span>Quote: <strong>{o.quote_number}</strong></span>}{o.po_number&&<span>PO: <strong>{o.po_number}</strong></span>}
              </div>
              {isOpen(o)&&!left&&<div style={{marginTop:8}}><PickShipDates date={o.ship_date} picked={picked}/></div>}
            </div>
            <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"flex-start",justifyContent:"flex-end"}}>
              {isMaint
                ? <Badge color="gray">{ml.length} line(s) · {ml.filter(l=>l.status==="Open").length} open</Badge>
                : Object.entries(byStatus).map(([s,n])=><Badge key={s} color={lineStatusColor(s)}>{n} × {s}</Badge>)}
              {!isMaint&&o.status==="Open"&&!packingLines.some(l=>l.order_id===o.id)&&<Badge color="amber">No packing slips yet</Badge>}
              {lps.filter(l=>l.order_id===o.id).map(l=>{const pr=lpPickProgress(l.items);return <Badge key={l.id} color={lpStatusColor(l.status)}>🏷️ {l.id}{lpIsPrep(l.status)&&pr.qty?` · ${pr.picked}/${pr.qty}`:` · ${l.status}`}</Badge>;})}
            </div>
          </div>
        </div>;
      })}
      {shown.length===0&&<div style={{textAlign:"center",padding:48,color:C.textLight}}>No orders yet. Create one to start planning demand.</div>}
    </div>
    {showImport&&<SalesOrderImportModal customers={customers} orders={orders} parts={parts} packingSlipTypes={packingSlipTypes} actions={actions} onClose={()=>setShowImport(false)} onCreated={id=>{setShowImport(false);setOpenId(id);}}/>}
    {showNew&&<NewOrderModal customers={customers} actions={actions} onClose={()=>setShowNew(false)} onCreated={id=>{setShowNew(false);setOpenId(id);}}/>}
    {open&&<OrderDetailModal packingLines={packingLines} packingSlipTypes={packingSlipTypes} lps={lps} order={open} customers={customers} orderLines={orderLines} maintLines={maintLines} vesselModels={vesselModels} controlLines={controlLines} maintKits={maintKits} kitLines={kitLines} parts={parts} actions={actions} onClose={()=>setOpenId(null)} onOpenLp={onOpenLp}/>}
  </div>;
}

// ─── Replenishment Tab ───────────────────────────────────────────────────────
const POLICY_INFO = {
  order_driven:   ["Order-driven","Order only what confirmed and tentative orders require. Default for vessel parts."],
  reorder_point:  ["Reorder point","Reorder when stock falls to lead-time demand plus safety stock."],
  min_max:        ["Min / Max","Order up to Max whenever the position drops below Min."],
  fixed_interval: ["Fixed interval","Review on a schedule; order up to cover the lead time plus the review period."],
  do_not_reorder: ["Do not reorder","Never recommend an order (still flags a shortage). For items bought ad hoc."],
};
const SERVICE_LEVELS = [["0.9","90%"],["0.95","95% (default)"],["0.975","97.5%"],["0.99","99%"]];

function ItemSettingsModal({ part, procurement, suppliers, actions, onClose }) {
  const cur = procurement.find(p=>p.part_id===part.id) || {};
  const [f,setF]=useState({
    policy:cur.policy||"order_driven", preferred_supplier_id:cur.preferred_supplier_id||"", backup_supplier_id:cur.backup_supplier_id||"",
    lead_time_days:cur.lead_time_days??"", lead_buffer_days:cur.lead_buffer_days??0, service_level:String(cur.service_level??0.95),
    moq:cur.moq??1, order_multiple:cur.order_multiple??1, manual_monthly_usage:cur.manual_monthly_usage??0,
    min_qty:cur.min_qty??"", max_qty:cur.max_qty??"", review_interval_days:cur.review_interval_days??"", notes:cur.notes||"",
  });
  const [busy,run]=useRun();
  const set=(k)=>(e)=>setF(p=>({...p,[k]:e.target.value}));
  const linked=part.suppliers||[];
  const supName=(id)=>suppliers.find(s=>s.id===id)?.name||id;
  return <Modal title={`Procurement · ${part.id}`} onClose={onClose}>
    <div style={{display:"grid",gap:14}}>
      <div style={{fontSize:13,fontWeight:700,color:C.navy}}>{part.description}</div>
      <div style={{background:C.offWhite,borderRadius:8,padding:10}}>
        <div style={{fontSize:10,fontWeight:700,color:C.textLight,textTransform:"uppercase",letterSpacing:.6,marginBottom:6}}>Linked suppliers</div>
        {linked.length===0&&<div style={{fontSize:12,color:C.red,fontWeight:700}}>⚠ No supplier linked. Link one in Parts Catalog → this part, or nothing can be ordered.</div>}
        {linked.map(s=><div key={s.supplierId} style={{display:"flex",justifyContent:"space-between",fontSize:12,padding:"3px 0",gap:8,flexWrap:"wrap"}}>
          <span style={{fontWeight:700,color:C.navy}}>{supName(s.supplierId)}</span>
          <span style={{fontFamily:"monospace",color:C.textMid}}>{s.mfgPartNo||"—"} · {s.leadDays||0}d lead · {money(s.unitCost)}</span>
        </div>)}
      </div>
      <Sel label="Reorder policy" value={f.policy} onChange={set("policy")}>
        {Object.entries(POLICY_INFO).map(([k,[n]])=><option key={k} value={k}>{n}</option>)}
      </Sel>
      <div style={{fontSize:11,color:C.textMid,marginTop:-6}}>{POLICY_INFO[f.policy][1]}</div>
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
        <Sel label="Preferred supplier" value={f.preferred_supplier_id} onChange={set("preferred_supplier_id")}>
          <option value="">Cheapest linked supplier</option>{linked.map(s=><option key={s.supplierId} value={s.supplierId}>{supName(s.supplierId)}</option>)}
        </Sel>
        <Sel label="Backup supplier" value={f.backup_supplier_id} onChange={set("backup_supplier_id")}>
          <option value="">Next cheapest</option>{linked.map(s=><option key={s.supplierId} value={s.supplierId}>{supName(s.supplierId)}</option>)}
        </Sel>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
        <Input label="Lead time override (days)" type="number" min="0" value={f.lead_time_days} onChange={set("lead_time_days")} placeholder="Use supplier lead time"/>
        <Input label="Extra lead-time buffer (days)" type="number" min="0" value={f.lead_buffer_days} onChange={set("lead_buffer_days")}/>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:12}}>
        <Input label="Min order qty (MOQ)" type="number" min="1" value={f.moq} onChange={set("moq")}/>
        <Input label="Order multiple (pack)" type="number" min="1" value={f.order_multiple} onChange={set("order_multiple")}/>
        <Sel label="Service level" value={f.service_level} onChange={set("service_level")}>{SERVICE_LEVELS.map(([v,l])=><option key={v} value={v}>{l}</option>)}</Sel>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:12}}>
        <Input label={f.policy==="min_max"?"Min qty":"Minimum on hand (safety floor)"} type="number" min="0" value={f.min_qty} onChange={set("min_qty")} placeholder="optional"/>
        {f.policy==="min_max"&&<Input label="Max qty" type="number" min="0" value={f.max_qty} onChange={set("max_qty")}/>}
        {["reorder_point","fixed_interval"].includes(f.policy)&&<Input label="Review / cover period (days)" type="number" min="1" value={f.review_interval_days} onChange={set("review_interval_days")} placeholder="30"/>}
      </div>
      <Input label="Extra expected usage per month (optional)" type="number" min="0" value={f.manual_monthly_usage} onChange={set("manual_monthly_usage")}/>
      <div style={{fontSize:11,color:C.textLight,marginTop:-6}}>Leave at 0 to forecast only from confirmed and tentative orders.</div>
      <Input label="Notes" value={f.notes} onChange={set("notes")}/>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
        <Btn variant="outline" onClick={onClose}>Cancel</Btn>
        <Btn disabled={busy} onClick={()=>run(async()=>{await actions.saveProcurement(part.id,f);onClose();})}>{busy?"Saving…":"Save settings"}</Btn>
      </div>
    </div>
  </Modal>;
}

const dueText=(d)=>d<0?`${Math.abs(d)}d overdue`:d===0?"today":`in ${d}d`;
const urgencyBadge=(u)=><Badge color={u==="late"?"red":u==="order_soon"?"amber":"gray"}>{u==="late"?"LATE":u==="order_soon"?"ORDER SOON":"PLANNED"}</Badge>;
const thS={padding:"8px 10px",textAlign:"left",fontSize:10,textTransform:"uppercase",letterSpacing:.5,color:"#8A9BB0",background:C.navy,position:"sticky",top:0,whiteSpace:"nowrap"};
const tdS={padding:"8px 10px",borderBottom:`1px solid ${C.border}`,fontSize:12,verticalAlign:"top"};

function PoGroupCard({ g, supplier, parts, draftKeys, canCreate, onCreate, busy, tentative }) {
  const unassigned=g.supplier_id==="UNASSIGNED";
  const inDraft=g.lines.filter(l=>draftKeys.has(`${g.supplier_id}|${l.part_id}`)).length;
  const csv=()=>downloadCsv(`${tentative?"tentative-":""}req-${(supplier?.name||g.supplier_id).replace(/\W+/g,"-")}-${localToday()}.csv`,
    [["Supplier","SKU","Supplier part no","Description","Qty","Unit cost","Extended","Needed by"],
     ...g.lines.map(l=>[supplier?.name||g.supplier_id,l.part_id,l.mfg_part_no||"",parts.find(p=>p.id===l.part_id)?.description||"",l.qty,l.unit_cost??"",l.unit_cost!=null?(l.qty*l.unit_cost).toFixed(2):"",l.needed_by||""])]);
  const print=()=>printPurchaseOrder({po:{id:null,status:tentative?"Tentative preview":"Draft (forecast)",notes:`Generated from replenishment forecast ${localToday()}`},supplier,lines:g.lines,parts});
  return <div style={{background:C.white,border:`1.5px ${tentative?"dashed":"solid"} ${unassigned?C.redBorder:C.border}`,borderRadius:8,padding:14,marginBottom:12}}>
    <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:8}}>
      <div>
        <div style={{fontWeight:800,fontSize:15,color:unassigned?C.red:C.navy}}>{unassigned?"No supplier linked":(supplier?.name||g.supplier_id)}</div>
        <div style={{fontSize:11,color:C.textLight}}>Order by <strong style={{color:C.navy}}>{fmtDate(g.order_by)}</strong> · {g.lines.length} line(s)</div>
      </div>
      <div style={{textAlign:"right"}}><div style={{fontFamily:"monospace",fontSize:20,fontWeight:700,color:C.navy}}>{money(g.total)}</div><div style={{fontSize:10,color:C.textLight}}>est. total</div></div>
    </div>
    {unassigned&&<div style={{background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:6,padding:"8px 12px",fontSize:12,color:C.red,marginBottom:8}}>These items have no linked supplier. Link one on the part (Parts Catalog) before ordering.</div>}
    {inDraft>0&&<div style={{background:C.warnBg,border:`1px solid ${C.warnBdr}`,borderRadius:6,padding:"6px 12px",fontSize:11,color:C.warnText,marginBottom:8}}>⚠ {inDraft} of {g.lines.length} line(s) are already on a draft or submitted requisition for this supplier. Creating another would duplicate them.</div>}
    <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}>
      <thead><tr>{["SKU","Description","Supplier part no.","Qty","Unit","Extended","Need by"].map(h=><th key={h} style={thS}>{h}</th>)}</tr></thead>
      <tbody>{g.lines.map(l=><tr key={l.part_id}>
        <td style={{...tdS,fontFamily:"monospace",fontWeight:700,color:C.amber}}>{l.part_id}</td>
        <td style={tdS}>{parts.find(p=>p.id===l.part_id)?.description}</td>
        <td style={{...tdS,fontFamily:"monospace"}}>{l.mfg_part_no||"—"}</td>
        <td style={{...tdS,fontFamily:"monospace",fontWeight:700}}>{l.qty}</td>
        <td style={{...tdS,fontFamily:"monospace"}}>{money(l.unit_cost)}</td>
        <td style={{...tdS,fontFamily:"monospace"}}>{l.unit_cost!=null?money(l.qty*l.unit_cost):"—"}</td>
        <td style={tdS}>{fmtDate(l.needed_by)}</td>
      </tr>)}</tbody>
    </table></div>
    <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:10,flexWrap:"wrap"}}>
      <Btn variant="outline" style={{padding:"6px 12px",fontSize:12}} onClick={csv}>⬇ CSV</Btn>
      <Btn variant="outline" style={{padding:"6px 12px",fontSize:12}} onClick={print}>🖨 Print</Btn>
      {canCreate&&!unassigned&&!tentative&&<Btn disabled={busy} onClick={onCreate}>{busy?"Creating…":"Create draft requisition"}</Btn>}
    </div>
  </div>;
}

// ─── Shared replenishment forecast ───────────────────────────────────────────
// One forecast drives the header badge, the Inventory and Parts tabs, and the Replenishment tab,
// so every screen gives the same answer. A part's Min Stock acts as its minimum unless the
// item's procurement settings give one.
function useReplenishmentForecast({ parts:allParts, procurement:allProc, lps=[], packingSlipTypes, purchaseOrders, poLines, kitLines, orderLines, maintLines, orders, packingLines=[] }, { horizon="180", tieBreak="maintenance" }={}) {
  const parts=useMemo(()=>allParts.filter(isActive),[allParts]);
  const procurement=useMemo(()=>{ const ok=new Set(parts.map(p=>p.id)); return allProc.filter(p=>ok.has(p.part_id)); },[allProc,parts]);
  const inactiveIds=useMemo(()=>new Set(allParts.filter(p=>!isActive(p)).map(p=>p.id)),[allParts]);
  const supplierLinks=useMemo(()=>parts.flatMap(p=>(p.suppliers||[]).map(s=>({part_id:p.id,supplier_id:s.supplierId,mfg_part_no:s.mfgPartNo,lead_days:s.leadDays,unit_cost:s.unitCost}))),[parts]);
  const liveOrders=useMemo(()=>new Set(orders.filter(o=>!["Cancelled","Closed"].includes(o.status)).map(o=>o.id)),[orders]);
  const openPoLines=useMemo(()=>{
    const open=new Map(purchaseOrders.filter(p=>isOnOrderStatus(p.status)).map(p=>[p.id,p]));
    return poLines.filter(l=>open.has(l.po_id)).map(l=>({part_id:l.part_id,qty:l.qty,qty_received:l.qty_received,expected_date:open.get(l.po_id).expected_date||l.needed_by}));
  },[purchaseOrders,poLines]);
  const directIds=useMemo(()=>new Set(parts.filter(p=>(p.suppliers||[]).length>0&&p.suppliers.every(x=>x.shipsDirect)).map(p=>p.id)),[parts]);
  const procWithMins=useMemo(()=>{
    const byPart=new Map(procurement.map(p=>[p.part_id,p]));
    const out=procurement.map(p=>{ const part=parts.find(x=>x.id===p.part_id); return p.min_qty==null&&+part?.minStock>0?{...p,min_qty:+part.minStock}:p; });
    parts.forEach(p=>{ if(!byPart.has(p.id)&&+p.minStock>0&&!directIds.has(p.id)) out.push({part_id:p.id,min_qty:+p.minStock}); });
    return out;
  },[procurement,parts,directIds]);
  const result=useMemo(()=>forecast({
    parts,procurement:procWithMins,supplierLinks,lps,listTypes:packingSlipTypes,openPoLines,kitLines,
    orderLines:orderLines.filter(l=>liveOrders.has(l.order_id)),
    maintenanceLines:maintLines.filter(l=>liveOrders.has(l.order_id)&&!directIds.has(l.part_id)&&!inactiveIds.has(l.part_id)),
    packingLines:packingLines.filter(l=>liveOrders.has(l.order_id)&&!directIds.has(l.part_id)&&!inactiveIds.has(l.part_id)),
    orders:orders.filter(o=>liveOrders.has(o.id)),
  },{today:localToday(),horizonDays:+horizon,tieBreak}),[inactiveIds,directIds,parts,procWithMins,supplierLinks,lps,packingSlipTypes,openPoLines,kitLines,orderLines,maintLines,packingLines,orders,liveOrders,horizon,tieBreak]);
  const byPart=useMemo(()=>new Map(result.recommendations.map(r=>[r.part_id,r])),[result]);
  // Same rule as the Replenishment tab's "Late" + "Order soon" cards.
  const toOrderNow=useMemo(()=>result.recommendations.filter(r=>["late","order_soon"].includes(r.urgency)&&(r.firm_order_qty>0||r.flags.includes("expedite_open_po"))).length,[result]);
  return {result,byPart,toOrderNow};
}
// Stock status for a part, from the shared forecast.
function stockStatus(part, rec){
  if(rec){
    if(rec.flags.includes("expedite_open_po")) return {label:"Expedite order",color:"red"};
    if(rec.flags.includes("shortage_but_do_not_reorder")) return {label:"Short · no reorder",color:"red"};
    const qty=rec.firm_order_qty||rec.order_qty;
    if(qty>0&&rec.urgency==="late") return {label:"Order now (late)",color:"red"};
    if(qty>0&&rec.urgency==="order_soon") return {label:"Order soon",color:"amber"};
    if(qty>0) return {label:rec.firm_order_qty?"Order planned":"Tentative need",color:"blue"};
  }
  if(!(part?.stock>0)) return {label:"Out of stock",color:"gray"};
  return {label:"OK",color:"green"};
}

function ReplenishmentTab({ packingLines=[], lps=[], parts, suppliers, orders, orderLines, packingSlipTypes, maintLines, kitLines, procurement, purchaseOrders, poLines, actions }) {
  const [view,setView]=useState("recs");
  const [horizon,setHorizon]=useState("180");
  const [tieBreak,setTieBreak]=useState("maintenance");
  const [showTentative,setShowTentative]=useState(true);
  const [filter,setFilter]=useState("all");
  const [settingsPart,setSettingsPart]=useState(null);
  const [search,setSearch]=useState("");
  const [busy,run]=useRun();
  const [msg,setMsg]=useState("");

  const {result}=useReplenishmentForecast({parts,procurement,lps,packingSlipTypes,purchaseOrders,poLines,kitLines,orderLines,maintLines,orders,packingLines},{horizon,tieBreak});

  // Supplier|part keys already on a Draft or Submitted requisition (not yet ordered, so the forecast still shows them).
  const draftKeys=useMemo(()=>{
    const d=new Map(purchaseOrders.filter(p=>["Draft","Submitted"].includes(p.status)).map(p=>[p.id,p]));
    const m=new Map();
    for(const l of poLines){ const p=d.get(l.po_id); if(!p) continue; const k=`${p.supplier_id}|${l.part_id}`; if(m.get(k)!=="Submitted") m.set(k,p.status); }
    return m;
  },[purchaseOrders,poLines]);

  const recs=result.recommendations;
  const firmTotal=result.purchaseOrders.reduce((s,g)=>s+g.total,0);
  const tentTotal=result.tentativePurchaseOrders.reduce((s,g)=>s+g.total,0);
  const count=(u)=>recs.filter(r=>r.urgency===u&&(r.firm_order_qty>0||r.flags.includes("expedite_open_po"))).length;
  const attention=recs.filter(r=>r.flags.some(f=>flagColor(f)==="red")).length;
  const supplierOf=(id)=>suppliers.find(s=>s.id===id);
  const hasDemandData=packingLines.length>0||maintLines.length>0||procurement.length>0||recs.length>0;   // min-stock items count too

  const shownRecs=recs.filter(r=>(showTentative||r.firm_order_qty>0||r.flags.includes("expedite_open_po")||r.flags.includes("shortage_but_do_not_reorder"))
    && (filter==="all"||r.urgency===filter));

  const createPo=(g)=>run(async()=>{
    const id=await actions.createPurchaseOrder({supplier_id:g.supplier_id,notes:`Generated from replenishment forecast ${localToday()}`,lines:g.lines});
    setMsg(`Created ${id} as a Draft. Review it and submit it to TGO on the Requisitions tab.`);
  });

  const statCard=(label,value,color)=><div style={{flex:"1 1 130px",background:C.white,border:`1.5px solid ${C.border}`,borderRadius:8,padding:"12px 14px"}}>
    <div style={{fontFamily:"monospace",fontSize:24,fontWeight:700,color:color||C.navy}}>{value}</div>
    <div style={{fontSize:11,color:C.textLight,textTransform:"uppercase",letterSpacing:.5}}>{label}</div></div>;

  const itemRows=useMemo(()=>{
    const procSet=new Set(procurement.map(p=>p.part_id)); const recSet=new Set(recs.map(r=>r.part_id));
    const q=search.toLowerCase();
    return parts.filter(p=>isActive(p)&&(!q||partMatchesSearch(p,q)))
      .sort((a,b)=>((procSet.has(b.id)||recSet.has(b.id))-(procSet.has(a.id)||recSet.has(a.id)))||a.id.localeCompare(b.id));
  },[parts,procurement,recs,search]);

  return <div>
    <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:14}}>
      {statCard("Late",count("late"),count("late")?C.red:C.navy)}
      {statCard("Order soon",count("order_soon"),count("order_soon")?C.amber:C.navy)}
      {statCard("Planned",count("planned"))}
      {statCard("Firm to order",money(firmTotal),C.greenText)}
      {statCard("Tentative",money(tentTotal),C.textMid)}
      {statCard("Need attention",attention,attention?C.red:C.navy)}
    </div>
    <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"center",marginBottom:14,background:C.offWhite,borderRadius:8,padding:"10px 14px"}}>
      <label style={{fontSize:12,color:C.textMid}}>Look ahead&nbsp;
        <select value={horizon} onChange={e=>setHorizon(e.target.value)} style={{...inputStyle,padding:"4px 8px",fontSize:12}}>{["60","90","180","365"].map(d=><option key={d} value={d}>{d} days</option>)}</select></label>
      <label style={{fontSize:12,color:C.textMid}}>Same-day tie goes to&nbsp;
        <select value={tieBreak} onChange={e=>setTieBreak(e.target.value)} style={{...inputStyle,padding:"4px 8px",fontSize:12}}><option value="maintenance">Maintenance POs</option><option value="manufacturing">Vessel builds</option></select></label>
      <label style={{fontSize:12,color:C.textMid,display:"flex",alignItems:"center",gap:6}}><input type="checkbox" checked={showTentative} onChange={e=>setShowTentative(e.target.checked)}/>Include tentative (lists not final)</label>
      <span style={{fontSize:11,color:C.textLight,marginLeft:"auto"}}>As of {fmtDate(localToday())}</span>
    </div>
    {msg&&<div style={{background:C.greenBg,border:`1px solid ${C.greenBdr}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.greenText,marginBottom:12,display:"flex",justifyContent:"space-between",gap:8}}>
      <span>✅ {msg}</span><button onClick={()=>setMsg("")} style={{background:"none",border:"none",cursor:"pointer",color:C.greenText}}>✕</button></div>}

    <SubTabs value={view} onChange={setView} items={[["recs",`📈 Recommendations (${shownRecs.length})`],["pos","🧾 Draft Requisitions"],["items","⚙ Item Settings"]]}/>

    {view==="recs"&&<div>
      {!hasDemandData&&<div style={{background:C.warnBg,border:`1px solid ${C.warnBdr}`,borderRadius:8,padding:16,marginBottom:14,fontSize:13,color:C.warnText}}>
        <strong>Nothing to forecast yet.</strong> 1) Import sales orders and their packing slips on <em>Orders</em>. 2) Set each order's ship date, or add its vessels with a planned paint-start date. 3) Link suppliers (with lead time and cost) on each part.</div>}
      <div style={{display:"flex",gap:8,marginBottom:10,flexWrap:"wrap"}}>
        {[["all","All"],["late","Late"],["order_soon","Order soon"],["planned","Planned"]].map(([k,l])=><button key={k} onClick={()=>setFilter(k)} style={{background:filter===k?C.amber:C.white,color:C.navy,border:`1.5px solid ${filter===k?C.amber:C.border}`,borderRadius:16,padding:"4px 14px",fontSize:12,fontWeight:700,cursor:"pointer"}}>{l}</button>)}
      </div>
      <div style={{overflowX:"auto",border:`1.5px solid ${C.border}`,borderRadius:8,background:C.white}}>
        <table style={{width:"100%",borderCollapse:"collapse",minWidth:900}}>
          <thead><tr>{["Status","Part","Stock","Demand","Order qty","Order by","Need by","Supplier","Cost",""].map(h=><th key={h} style={thS}>{h}</th>)}</tr></thead>
          <tbody>
            {shownRecs.map(r=>{
              const sup=supplierOf(r.supplier_id); const bk=supplierOf(r.backup_supplier_id);
              const tentOnly=r.firm_order_qty===0&&r.tentative_order_qty>0;
              const date=r.firm_order_by||r.tentative_order_by||r.order_by;
              return <tr key={r.part_id} style={{background:r.urgency==="late"?"#FFF5F6":C.white}}>
                <td style={tdS}>{urgencyBadge(r.urgency)}{tentOnly&&<div style={{marginTop:4}}><Badge color="amber">Tentative</Badge></div>}</td>
                <td style={tdS}>
                  <div style={{fontFamily:"monospace",fontWeight:700,color:C.amber}}>{r.part_id}</div>
                  <div style={{color:C.textMid,maxWidth:240}}>{r.description}</div>
                  <div style={{display:"flex",gap:4,flexWrap:"wrap",marginTop:4}}>
                    {r.flags.map(f=><Badge key={f} color={flagColor(f)}>{f==="po_arrives_late"?`Order ${r.po_late_days}d late`:(FLAG_LABELS[f]||f)}</Badge>)}
                    {draftKeys.has(`${r.supplier_id}|${r.part_id}`)&&<Badge color="blue">{draftKeys.get(`${r.supplier_id}|${r.part_id}`)==="Submitted"?"Requested from TGO":"In draft requisition"}</Badge>}
                  </div>
                </td>
                <td style={{...tdS,fontFamily:"monospace",whiteSpace:"nowrap"}}>{r.on_hand} on hand{r.allocated_qty>0&&<div style={{color:C.textLight}}>{r.allocated_qty} reserved</div>}{r.on_order>0&&<div style={{color:C.textLight}}>{r.on_order} on order</div>}</td>
                <td style={{...tdS,whiteSpace:"nowrap"}}>{r.demand_by_source.manufacturing>0&&<div>🏭 {r.demand_by_source.manufacturing} build</div>}{r.demand_by_source.maintenance>0&&<div>🔧 {r.demand_by_source.maintenance} maint.</div>}
                  <div style={{fontSize:10,color:C.textLight}}>{r.demand_by_firmness.firm} firm · {r.demand_by_firmness.tentative} tent.</div></td>
                <td style={{...tdS,fontFamily:"monospace",whiteSpace:"nowrap"}}>
                  <div style={{fontWeight:700,fontSize:15,color:C.navy}}>{r.firm_order_qty}</div>
                  {r.tentative_order_qty>0&&<div style={{color:C.textLight}}>+{r.tentative_order_qty} tentative</div>}
                  {r.order_qty===0&&<div style={{color:C.red,fontSize:10}}>no new order</div>}
                </td>
                <td style={{...tdS,whiteSpace:"nowrap"}}><div style={{fontWeight:700,color:r.urgency==="late"?C.red:C.navy}}>{fmtDate(date)}</div><div style={{fontSize:10,color:C.textLight}}>{dueText(diffDaysLocal(date))}</div></td>
                <td style={{...tdS,whiteSpace:"nowrap"}}>{fmtDate(r.need_by)}</td>
                <td style={tdS}>{sup?<div style={{fontWeight:600,color:C.navy}}>{sup.name}</div>:<span style={{color:C.red}}>—</span>}{bk&&<div style={{fontSize:10,color:C.textLight}}>backup: {bk.name}</div>}<div style={{fontSize:10,color:C.textLight}}>{r.lead_days}d lead</div></td>
                <td style={{...tdS,fontFamily:"monospace",whiteSpace:"nowrap"}}>{money(r.firm_ext_cost)}{r.tentative_ext_cost>0&&<div style={{color:C.textLight}}>+{money(r.tentative_ext_cost)}</div>}</td>
                <td style={tdS}><button title="Procurement settings" onClick={()=>setSettingsPart(parts.find(p=>p.id===r.part_id))} style={{border:`1px solid ${C.border}`,background:C.white,borderRadius:5,cursor:"pointer",padding:"4px 8px"}}>⚙</button></td>
              </tr>;
            })}
            {shownRecs.length===0&&<tr><td colSpan={10} style={{...tdS,textAlign:"center",padding:36,color:C.textLight}}>{hasDemandData?"Nothing needs ordering within the look-ahead window. 🎉":"No demand to forecast yet."}</td></tr>}
          </tbody>
        </table>
      </div>
      <div style={{fontSize:11,color:C.textLight,marginTop:8}}>Order qty = firm demand (lists final or later, and maintenance POs). Manufacturing parts and quantities come only from each order's loaded packing slips, less what's already picked. Vessels set the dates. Tentative is demand on orders whose vessels are at PO Signed or Lists Draft. Stock reserved for released/staged vessels is held back.</div>
    </div>}

    {view==="pos"&&<div>
      <SectionTitle>Ready to order — firm demand</SectionTitle>
      {result.purchaseOrders.length===0&&<div style={{textAlign:"center",padding:30,color:C.textLight}}>No firm orders are needed right now.</div>}
      {result.purchaseOrders.map(g=><PoGroupCard key={g.supplier_id} g={g} supplier={supplierOf(g.supplier_id)} parts={parts} draftKeys={draftKeys} canCreate busy={busy} onCreate={()=>createPo(g)}/>)}
      {showTentative&&<>
        <div style={{marginTop:22}}><SectionTitle>Preview — tentative demand (lists not final)</SectionTitle></div>
        {result.tentativePurchaseOrders.length===0&&<div style={{textAlign:"center",padding:30,color:C.textLight}}>No tentative orders.</div>}
        {result.tentativePurchaseOrders.map(g=><PoGroupCard key={"t"+g.supplier_id} g={g} supplier={supplierOf(g.supplier_id)} parts={parts} draftKeys={draftKeys} tentative/>)}
      </>}
    </div>}

    {view==="items"&&<div>
      <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search part no., old no. or description…" style={{...inputStyle,width:"100%",marginBottom:10}}/>
      <div style={{overflowX:"auto",border:`1.5px solid ${C.border}`,borderRadius:8,background:C.white}}>
        <table style={{width:"100%",borderCollapse:"collapse",minWidth:760}}>
          <thead><tr>{["Part","Policy","Preferred supplier","Lead","MOQ / pack","Service","Usage / mo",""].map(h=><th key={h} style={thS}>{h}</th>)}</tr></thead>
          <tbody>{itemRows.slice(0,60).map(p=>{
            const pr=procurement.find(x=>x.part_id===p.id);
            return <tr key={p.id}>
              <td style={tdS}><div style={{fontFamily:"monospace",fontWeight:700,color:C.amber}}>{p.id}</div><div style={{color:C.textMid,maxWidth:260}}>{p.description}</div>{(p.suppliers||[]).length===0&&<Badge color="red">No supplier</Badge>}</td>
              <td style={tdS}>{POLICY_INFO[pr?.policy||"order_driven"][0]}{!pr&&<div style={{fontSize:10,color:C.textLight}}>default</div>}</td>
              <td style={tdS}>{pr?.preferred_supplier_id?suppliers.find(s=>s.id===pr.preferred_supplier_id)?.name:<span style={{color:C.textLight}}>cheapest</span>}</td>
              <td style={{...tdS,fontFamily:"monospace"}}>{pr?.lead_time_days??p.suppliers?.[0]?.leadDays??"—"}d</td>
              <td style={{...tdS,fontFamily:"monospace"}}>{pr?.moq??1} / {pr?.order_multiple??1}</td>
              <td style={{...tdS,fontFamily:"monospace"}}>{Math.round((pr?.service_level??0.95)*1000)/10}%</td>
              <td style={{...tdS,fontFamily:"monospace"}}>{pr?.manual_monthly_usage??0}</td>
              <td style={tdS}><Btn variant="outline" style={{padding:"4px 10px",fontSize:11}} onClick={()=>setSettingsPart(p)}>Edit</Btn></td>
            </tr>;})}
          </tbody>
        </table>
      </div>
      {itemRows.length>60&&<div style={{fontSize:11,color:C.textLight,marginTop:8}}>Showing the first 60 of {itemRows.length}. Items with settings or demand are listed first; search to find others.</div>}
    </div>}

    {settingsPart&&<ItemSettingsModal part={settingsPart} procurement={procurement} suppliers={suppliers} actions={actions} onClose={()=>setSettingsPart(null)}/>}
  </div>;
}
const diffDaysLocal=(d)=>Math.round((new Date(d+"T00:00:00")-new Date(localToday()+"T00:00:00"))/86400000);

// ─── Requisitions Tab ────────────────────────────────────────────────────────
function PoDetailModal({ po, lines, supplier, parts, actions, onClose }) {
  const [f,setF]=useState({qbo_po_number:po.qbo_po_number||"",order_date:po.order_date||"",expected_date:po.expected_date||"",notes:po.notes||""});
  const [recv,setRecv]=useState({});
  const [queueLbl,setQueueLbl]=useState(getQueuePref);
  const [busy,run]=useRun();
  // Receive a line, then (optionally) put the same quantity in the item label print queue.
  const receive=async(l,qty)=>{ await actions.receivePoLine(po,l,qty); if(queueLbl) await actions.queueItemLabels(l.part_id,qty,"po_receive",po.id); };
  const total=lines.reduce((s,l)=>s+(l.unit_cost!=null?l.qty*l.unit_cost:0),0);
  const canReceive=isReceivableStatus(po.status);
  const out=(l)=>Math.max((+l.qty)-(+l.qty_received||0),0);
  const dirty=f.qbo_po_number!==(po.qbo_po_number||"")||f.order_date!==(po.order_date||"")||f.expected_date!==(po.expected_date||"")||f.notes!==(po.notes||"");
  const fields=()=>({qbo_po_number:f.qbo_po_number.trim()||null,order_date:f.order_date||null,expected_date:f.expected_date||null,notes:f.notes||null});
  const csv=()=>downloadCsv(`${po.id}.csv`,[["Requisition","QuickBooks PO #","Supplier","SKU","Supplier part no","Description","Ordered","Received","Unit cost","Needed by"],
    ...lines.map(l=>[po.id,po.qbo_po_number||"",supplier?.name||"",l.part_id,l.mfg_part_no||"",parts.find(p=>p.id===l.part_id)?.description||"",l.qty,l.qty_received,l.unit_cost??"",l.needed_by||""])]);
  return <Modal title={reqLabel(po)} onClose={onClose}>
    <div style={{display:"grid",gap:14}}>
      <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",alignItems:"center"}}>
        <div><div style={{fontWeight:800,fontSize:15,color:C.navy}}>{supplier?.name||po.supplier_id||"No supplier"}</div>
          <div style={{fontSize:11,color:C.textLight}}>{supplier?.contact} {supplier?.phone&&`· ${supplier.phone}`}</div></div>
        <div style={{textAlign:"right"}}><Badge color={poStatusColor(po.status)}>{reqStatusLabel(po.status)}</Badge>{po.submitted_date&&<div style={{fontSize:11,color:C.textLight,marginTop:2}}>Submitted {fmtDate(po.submitted_date)}</div>}<div style={{fontFamily:"monospace",fontSize:18,fontWeight:700,color:C.navy,marginTop:4}}>{money(total)}</div></div>
      </div>
      <div style={{background:C.offWhite,borderRadius:8,padding:12,display:"grid",gap:10}}>
        {po.status!=="Draft"&&<Input label="QuickBooks PO # (optional, add when TGO has it)" value={f.qbo_po_number} onChange={e=>setF(p=>({...p,qbo_po_number:e.target.value}))} placeholder="e.g. 4521"/>}
        <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:10}}>
          <Field label="Order date"><input type="date" value={f.order_date} onChange={e=>setF(p=>({...p,order_date:e.target.value}))} style={inputStyle}/></Field>
          <Field label="Expected delivery"><input type="date" value={f.expected_date} onChange={e=>setF(p=>({...p,expected_date:e.target.value}))} style={inputStyle}/></Field>
        </div>
        <Input label="Notes" value={f.notes} onChange={e=>setF(p=>({...p,notes:e.target.value}))}/>
        <div style={{display:"flex",gap:8,justifyContent:"flex-end",flexWrap:"wrap"}}>
          {po.status==="Draft"&&<Btn variant="danger" disabled={busy} onClick={()=>{if(window.confirm(`Delete draft ${po.id}?`))run(async()=>{await actions.deletePurchaseOrder(po.id);onClose();});}}>Delete draft</Btn>}
          {isReceivableStatus(po.status)&&<Btn variant="danger" disabled={busy} onClick={()=>{if(window.confirm(`Cancel ${reqLabel(po)}? Quantities already received stay in stock.`))run(()=>actions.updatePurchaseOrder(po.id,{status:"Cancelled"}));}}>Cancel requisition</Btn>}
          <Btn variant="outline" disabled={!dirty||busy} onClick={()=>run(()=>actions.updatePurchaseOrder(po.id,fields()))}>Save details</Btn>
          {po.status==="Draft"&&<Btn disabled={busy} onClick={()=>run(()=>actions.updatePurchaseOrder(po.id,{...fields(),submitted_date:localToday(),status:"Submitted"}))}>Submit to TGO</Btn>}
          {po.status==="Submitted"&&<Btn disabled={!f.expected_date||busy} onClick={()=>run(()=>actions.updatePurchaseOrder(po.id,{...fields(),order_date:f.order_date||localToday(),status:"Ordered"}))}>Mark as ordered</Btn>}
        </div>
        {po.status==="Draft"&&<div style={{fontSize:11,color:C.textLight}}>Submit sends this request to TGO to create the purchase order in QuickBooks. No QuickBooks PO # is needed yet.</div>}
        {po.status==="Submitted"&&<div style={{fontSize:11,color:f.expected_date?C.textLight:C.warnText}}>When TGO has placed the order, set the expected delivery date and mark it ordered. The forecast counts it as on order from then on. The QuickBooks PO # can be added now or later.</div>}
        {["Ordered","Sent","Partially Received","Received"].includes(po.status)&&!po.qbo_po_number&&<div style={{fontSize:11,color:C.warnText}}>No QuickBooks PO # yet. Add it when TGO sends it so receiving matches the vendor's paperwork.</div>}
      </div>
      <SectionTitle>Lines</SectionTitle>
      <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:520}}>
        <thead><tr>{["SKU","Ordered","Received","Unit","Receive"].map(h=><th key={h} style={thS}>{h}</th>)}</tr></thead>
        <tbody>{lines.map(l=>{
          const o=out(l);
          return <tr key={l.id}>
            <td style={tdS}><div style={{fontFamily:"monospace",fontWeight:700,color:C.amber}}>{l.part_id}</div><div style={{color:C.textMid}}>{parts.find(p=>p.id===l.part_id)?.description}</div>{l.mfg_part_no&&<div style={{fontSize:10,color:C.textLight,fontFamily:"monospace"}}>{l.mfg_part_no}</div>}</td>
            <td style={{...tdS,fontFamily:"monospace",fontWeight:700}}>{l.qty}</td>
            <td style={{...tdS,fontFamily:"monospace",color:o===0?C.greenText:C.navy}}>{l.qty_received}{o>0&&<span style={{color:C.textLight}}> ({o} due)</span>}</td>
            <td style={{...tdS,fontFamily:"monospace"}}>{money(l.unit_cost)}</td>
            <td style={tdS}>{canReceive&&o>0
              ? <div style={{display:"flex",gap:6}}>
                  <input type="number" min="1" max={o} value={recv[l.id]??o} onChange={e=>setRecv(r=>({...r,[l.id]:e.target.value}))} style={{...inputStyle,width:64,padding:"4px 6px",fontFamily:"monospace"}}/>
                  <Btn variant="outline" style={{padding:"4px 10px",fontSize:11}} disabled={busy} onClick={()=>run(()=>receive(l,recv[l.id]??o))}>Receive</Btn>
                </div>
              : <span style={{fontSize:11,color:C.textLight}}>{o===0?"✓ complete":"—"}</span>}</td>
          </tr>;
        })}</tbody>
      </table></div>
      <div style={{display:"flex",gap:8,justifyContent:"space-between",flexWrap:"wrap"}}>
        <div style={{display:"flex",gap:8}}>
          <Btn variant="outline" style={{padding:"6px 12px",fontSize:12}} onClick={csv}>⬇ CSV</Btn>
          <Btn variant="outline" style={{padding:"6px 12px",fontSize:12}} onClick={()=>printPurchaseOrder({po,supplier,lines,parts})}>🖨 Print</Btn>
        </div>
        {canReceive&&lines.some(l=>out(l)>0)&&<Btn disabled={busy} onClick={()=>{if(window.confirm("Receive every outstanding line in full into stock?"))run(async()=>{for(const l of lines){const o=out(l);if(o>0)await receive(l,o);}});}}>📥 Receive all outstanding</Btn>}
      </div>
      {canReceive&&lines.some(l=>out(l)>0)&&<QueueLabelsCheck checked={queueLbl} onChange={setQueueLbl}/>}
      {canReceive&&<div style={{fontSize:11,color:C.textLight}}>Receiving adds to on-hand stock and to this supplier's stock, and is recorded in the Audit Log.</div>}
    </div>
  </Modal>;
}

function PurchaseOrdersTab({ purchaseOrders, poLines, suppliers, parts, actions }) {
  const [status,setStatus]=useState("open");
  const [search,setSearch]=useState("");
  const [openId,setOpenId]=useState(null);
  const supplierOf=(id)=>suppliers.find(s=>s.id===id);
  const totalOf=(id)=>poLines.filter(l=>l.po_id===id).reduce((s,l)=>s+(l.unit_cost!=null?l.qty*l.unit_cost:0),0);
  const shown=purchaseOrders.filter(p=>(status==="all"||(status==="open"?["Draft","Submitted","Ordered","Sent","Partially Received"].includes(p.status):reqStatusLabel(p.status)===status))
    && `${p.id} ${p.qbo_po_number||""} ${supplierOf(p.supplier_id)?.name||""}`.toLowerCase().includes(search.toLowerCase()));
  const open=purchaseOrders.find(p=>p.id===openId);
  return <div>
    <div style={{display:"flex",gap:10,marginBottom:14,flexWrap:"wrap",alignItems:"center"}}>
      <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search requisition, QuickBooks PO # or supplier…" style={{...inputStyle,flex:"1 1 220px"}}/>
      <select value={status} onChange={e=>setStatus(e.target.value)} style={inputStyle}>
        <option value="open">Open (draft / submitted / ordered / partial)</option><option value="all">All</option>{PO_STATUSES.map(s=><option key={s} value={s}>{s}</option>)}
      </select>
    </div>
    <div style={{display:"grid",gap:10}}>
      {shown.map(p=>{
        const ls=poLines.filter(l=>l.po_id===p.id); const recd=ls.reduce((s,l)=>s+(+l.qty_received||0),0); const ord=ls.reduce((s,l)=>s+(+l.qty),0);
        return <div key={p.id} onClick={()=>setOpenId(p.id)} style={{background:C.white,border:`1.5px solid ${C.border}`,borderRadius:7,padding:"14px 18px",cursor:"pointer"}}
          onMouseEnter={e=>{e.currentTarget.style.borderColor=C.amber;}} onMouseLeave={e=>{e.currentTarget.style.borderColor=C.border;}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
            <div>
              <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:4}}><span style={{fontFamily:"monospace",fontSize:13,fontWeight:700,color:C.navy}}>{p.id}</span><Badge color={poStatusColor(p.status)}>{reqStatusLabel(p.status)}</Badge>{p.qbo_po_number?<span style={{fontSize:12,color:C.textMid}}>QuickBooks PO <strong style={{fontFamily:"monospace"}}>{p.qbo_po_number}</strong></span>:p.status!=="Draft"&&p.status!=="Cancelled"&&<span style={{fontSize:11,color:C.textLight}}>no QuickBooks PO # yet</span>}</div>
              <div style={{fontSize:13,fontWeight:600,color:C.navy}}>{supplierOf(p.supplier_id)?.name||p.supplier_id||"No supplier"}</div>
              <div style={{fontSize:11,color:C.textLight,marginTop:2}}>{ls.length} line(s){p.submitted_date?` · submitted ${fmtDate(p.submitted_date)}`:""} · ordered {fmtDate(p.order_date)} · expected {fmtDate(p.expected_date)}</div>
            </div>
            <div style={{textAlign:"right"}}><div style={{fontFamily:"monospace",fontSize:18,fontWeight:700,color:C.navy}}>{money(totalOf(p.id))}</div><div style={{fontSize:11,color:C.textLight}}>{recd}/{ord} received</div></div>
          </div>
        </div>;
      })}
      {shown.length===0&&<div style={{textAlign:"center",padding:48,color:C.textLight}}>No requisitions. Create a draft from the Replenishment tab.</div>}
    </div>
    {open&&<PoDetailModal po={open} lines={poLines.filter(l=>l.po_id===open.id)} supplier={supplierOf(open.supplier_id)} parts={parts} actions={actions} onClose={()=>setOpenId(null)}/>}
  </div>;
}

// ═══ REPLENISHMENT UI END ═════════════════════════════════════════════════════

// ─── App Shell ────────────────────────────────────────────────────────────────
const TAB_META={
  scan:{label:"Scan",icon:"📷"}, inventory:{label:"Inventory",icon:"📦"}, parts:{label:"Parts Catalog",icon:"🔩"}, binlabels:{label:"Labels",icon:"🖨️"},
  orders:{label:"Orders",icon:"📑"}, lp:{label:"License Plates",icon:"🏷️"}, controllists:{label:"Control Lists",icon:"🧾"}, customers:{label:"Customers",icon:"🏢"},
  replenish:{label:"Replenishment",icon:"📈"}, pos:{label:"Requisitions",icon:"📝"}, suppliers:{label:"Suppliers",icon:"🏭"},
  audit:{label:"Audit Log",icon:"📋"}, users:{label:"Users",icon:"👥"},
};
function useIsPhone(){
  const q="(max-width: 719px)";
  const [m,setM]=useState(()=>typeof window!=="undefined"&&!!window.matchMedia?.(q).matches);
  useEffect(()=>{ const mq=window.matchMedia?.(q); if(!mq) return; const f=e=>setM(e.matches); mq.addEventListener?.("change",f); return ()=>mq.removeEventListener?.("change",f); },[]);
  return m;
}
function MainApp({ user, onSignOut }) {
  // The open tab lives in the URL (#lp, #orders…) so refresh keeps your place and Back works.
  const [tab,setTabRaw]=useState(()=>{ const h=(window.location.hash||"").slice(1); return TAB_META[h]?h:"scan"; });
  const setTab=(t)=>{ if(!TAB_META[t]) return; setTabRaw(t); try{ if(window.location.hash!=="#"+t) window.history.pushState(null,"","#"+t); }catch(_){ } window.scrollTo(0,0); };
  useEffect(()=>{ const f=()=>{ const h=(window.location.hash||"").slice(1); if(TAB_META[h]) setTabRaw(h); }; window.addEventListener("popstate",f); return ()=>window.removeEventListener("popstate",f); },[]);
  const isPhone=useIsPhone();
  const [menuOpen,setMenuOpen]=useState(false);
  const lastTabRef=useRef({});
  const [lpFocus,setLpFocus]=useState(null);       // {id, pick} — open an LP from another tab
  const [orderFocus,setOrderFocus]=useState(null); // {id} — open an order from another tab
  const [partFocus,setPartFocus]=useState(()=>{ const id=takePartLink(); return id?{id}:null; }); // {id} — bin label QR link
  useEffect(()=>{ if(partFocus) setTab("parts"); },[]);
  useEffect(()=>{ // a QR link opened while the app is already open in this tab
    const f=()=>{ if(!/^#part=/i.test(window.location.hash||"")) return; rememberPartLink(); const id=takePartLink(); if(id){ setPartFocus({id}); setTabRaw("parts"); } };
    window.addEventListener("hashchange",f); return ()=>window.removeEventListener("hashchange",f);
  },[]);
  const openLp=(id,pick=false)=>{ setLpFocus({id,pick}); setTab("lp"); };
  const openOrder=(id)=>{ setOrderFocus({id}); setTab("orders"); };
  const {fabricators,parts,suppliers,lps,labelQueue,labelPrintedAt,mfgBarcodes,supplierStock,packingSlipTypes,customers,
    vesselModels,controlLines,orders,orderLines,packingLines,maintKits,kitLines,asmLines,maintLines,procurement,purchaseOrders,poLines,
    loading,error,actions}=useData();
  const replen=useReplenishmentForecast({parts,procurement,lps,packingSlipTypes,purchaseOrders,poLines,kitLines,orderLines,maintLines,orders,packingLines});
  const alerts=replen.toOrderNow;   // parts to order now: same count as Replenishment's Late + Order soon
  const [isAdmin,setIsAdmin]=useState(user?.app_metadata?.role==="admin");
  useActivityHeartbeat(tab,()=>signOutDeactivated(onSignOut));   // Users tab "Online now" + sign out if deactivated
  useEffect(()=>{ if(tab==="users"&&!isAdmin) setTabRaw("scan"); },[tab,isAdmin]);   // #users link opened by a non-admin
  useEffect(()=>{ // re-read from server so admin changes apply without signing out
    _sb.auth.getUser().then(({data})=>{ if(data?.user) setIsAdmin(data.user.app_metadata?.role==="admin"); });
  },[]);
  // ── Navigation: 4 sections, each with its own tabs. Phones get a bottom bar. ──
  const SECTIONS=[
    {id:"warehouse",label:"Warehouse",icon:"📦",tabs:["scan","inventory","parts","binlabels"]},
    {id:"shipping",label:"Orders",full:"Orders & Shipping",icon:"🚚",tabs:["orders","lp","controllists","customers"]},
    {id:"purchasing",label:"Purchasing",icon:"🛒",tabs:["replenish","pos","suppliers"]},
    {id:"admin",label:isAdmin?"Admin":"Activity",icon:isAdmin?"⚙️":"📋",tabs:["audit",...(isAdmin?["users"]:[])]},
  ];
  const sectionOf=t=>SECTIONS.find(s=>s.tabs.includes(t))||SECTIONS[0];
  const section=sectionOf(tab);
  lastTabRef.current[section.id]=tab;
  const lpProblems=lps.filter(l=>l.status!=="Cancelled"&&(l.items||[]).some(i=>i.issue&&!i.issue.resolved_at)).length;
  const queuedLabels=(labelQueue||[]).reduce((n,r)=>n+(+r.qty||0),0);   // item labels waiting in the print queue
  const movesPending=parts.filter(p=>isMovePending(p)&&isActive(p)).length;   // set aside, waiting for a new bin
  const tabBadge={parts:movesPending?{n:movesPending,bg:C.amber,fg:C.navy}:null,replenish:alerts?{n:alerts,bg:C.amber,fg:C.navy}:null, lp:lpProblems?{n:lpProblems,bg:C.red,fg:"#fff"}:null,
    binlabels:queuedLabels?{n:queuedLabels,bg:C.navy,fg:"#fff"}:null};
  const sectionBadge=s=>{ const b=s.tabs.map(t=>tabBadge[t]).filter(Boolean); return b.length?{n:b.reduce((a,x)=>a+x.n,0),bg:b.some(x=>x.bg===C.red)?C.red:C.amber,fg:b.some(x=>x.bg===C.red)?"#fff":C.navy}:null; };
  const pill=b=>b?<span style={{background:b.bg,color:b.fg,borderRadius:10,padding:"1px 6px",fontSize:10,fontWeight:800,lineHeight:"14px"}}>{b.n}</span>:null;
  const goSection=s=>setTab(lastTabRef.current[s.id]&&s.tabs.includes(lastTabRef.current[s.id])?lastTabRef.current[s.id]:s.tabs[0]);
  const subTabs=section.tabs.length>1&&<div style={{display:"flex",gap:isPhone?6:0,overflowX:"auto",WebkitOverflowScrolling:"touch",...(isPhone?{padding:"8px 12px",background:C.white,borderBottom:`1px solid ${C.border}`}:{})}}>
    {section.tabs.map(id=>{ const t=TAB_META[id]; const on=tab===id;
      return isPhone
        ? <button key={id} onClick={()=>setTab(id)} style={{flexShrink:0,minHeight:36,padding:"0 12px",borderRadius:18,border:`1.5px solid ${on?C.navy:C.border}`,background:on?C.navy:C.white,color:on?"#fff":C.navy,fontSize:13,fontWeight:700,display:"flex",alignItems:"center",gap:5,cursor:"pointer",whiteSpace:"nowrap"}}>{t.icon} {t.label}{pill(tabBadge[id])}</button>
        : <button key={id} onClick={()=>setTab(id)} style={{background:"none",border:"none",cursor:"pointer",padding:"11px 16px",fontSize:12,fontWeight:700,
            color:on?C.amber:"#8A9BB0",borderBottom:on?`3px solid ${C.amber}`:"3px solid transparent",display:"flex",alignItems:"center",gap:5,whiteSpace:"nowrap",letterSpacing:.2}}>{t.icon} {t.label}{pill(tabBadge[id])}</button>; })}
  </div>;
  const accountMenu=<div style={{position:"relative"}}>
    <button onClick={()=>setMenuOpen(v=>!v)} aria-label="Account" style={{background:"rgba(255,255,255,.08)",border:"1px solid rgba(255,255,255,.2)",color:"#fff",borderRadius:18,minHeight:36,padding:"0 12px",fontSize:12,fontWeight:700,cursor:"pointer",display:"flex",alignItems:"center",gap:6,maxWidth:isPhone?44:220}}>
      <span>👤</span>{!isPhone&&<span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",color:C.amber}}>{user?.email}</span>}
    </button>
    {menuOpen&&<>
      <div onClick={()=>setMenuOpen(false)} style={{position:"fixed",inset:0,zIndex:950}}/>
      <div style={{position:"absolute",right:0,top:"calc(100% + 6px)",zIndex:951,background:C.white,borderRadius:8,boxShadow:"0 12px 32px rgba(0,0,0,.25)",minWidth:230,overflow:"hidden",border:`1px solid ${C.border}`}}>
        <div style={{padding:"12px 14px",borderBottom:`1px solid ${C.border}`}}>
          <div style={{fontSize:11,color:C.textLight}}>Signed in as</div>
          {user?.user_metadata?.full_name&&<div style={{fontSize:13,fontWeight:700,color:C.navy}}>{user.user_metadata.full_name}</div>}
          <div style={{fontSize:user?.user_metadata?.full_name?12:13,fontWeight:user?.user_metadata?.full_name?400:700,color:user?.user_metadata?.full_name?C.textMid:C.navy,overflowWrap:"anywhere"}}>{user?.email}</div>
          <div style={{fontSize:11,color:C.textLight,marginTop:2}}>{isAdmin?"Administrator":"Staff"} · {loading?"Syncing…":"🟢 Live"}</div>
        </div>
        <button onClick={()=>{setMenuOpen(false);onSignOut();}} style={{display:"block",width:"100%",textAlign:"left",padding:"12px 14px",minHeight:44,background:"none",border:"none",fontSize:14,fontWeight:600,color:C.navy,cursor:"pointer"}}>Sign out</button>
        {isAdmin&&<button onClick={()=>{ setMenuOpen(false);
            if(window.confirm("Disconnect this device from the database?\n\nThe app will ask for the Supabase URL and key again. Only do this to switch databases."))
              { clearConfig(); window.location.reload(); } }}
          style={{display:"block",width:"100%",textAlign:"left",padding:"12px 14px",minHeight:44,background:"none",border:"none",borderTop:`1px solid ${C.border}`,fontSize:13,color:C.red,cursor:"pointer"}}>⚙ Disconnect database…</button>}
      </div>
    </>}
  </div>;
  return (
    <div style={{minHeight:"100vh",background:C.offWhite}}>
      <div style={{background:C.navy,borderBottom:`4px solid ${C.amber}`,position:isPhone?"sticky":"static",top:0,zIndex:900}}>
        <div style={{maxWidth:960,margin:"0 auto",padding:isPhone?"0 12px":"0 20px"}}>
          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,padding:isPhone?"8px 0":"14px 0",borderBottom:isPhone?"none":`1px solid rgba(255,255,255,.1)`}}>
            <div style={{display:"flex",alignItems:"center",minWidth:0}}>
              <div style={{background:C.amber,width:5,height:isPhone?28:36,borderRadius:2,marginRight:10,flexShrink:0}}/>
              <div style={{minWidth:0}}><div style={{fontSize:isPhone?17:20,fontWeight:900,color:C.white,letterSpacing:-.3,lineHeight:1.1}}>ChlorTainer</div>
                <div style={{fontSize:isPhone?9:10,fontWeight:700,color:C.amber,letterSpacing:2.5,textTransform:"uppercase",whiteSpace:"nowrap"}}>{isPhone?(TAB_META[tab]?.label||"Inventory"):"Inventory System"}</div></div>
            </div>
            <div style={{display:"flex",alignItems:"center",gap:8}}>
              {!isPhone&&(loading?<span style={{fontSize:11,color:C.textLight}}>Syncing…</span>
                :<div style={{display:"flex",alignItems:"center",gap:6,fontSize:11,color:C.greenText,background:C.greenBg,border:`1px solid ${C.greenBdr}`,borderRadius:12,padding:"3px 10px",fontWeight:700}}>🟢 Live</div>)}
              {alerts>0&&<button onClick={()=>setTab("replenish")} title="Parts to order now (Replenishment: Late + Order soon)" style={{background:C.amber,color:C.navy,border:"none",cursor:"pointer",borderRadius:20,minHeight:32,padding:"0 12px",fontSize:12,fontWeight:800,whiteSpace:"nowrap"}}>⚠ {alerts}{isPhone?"":" to order"}</button>}
              {accountMenu}
            </div>
          </div>
          {!isPhone&&<>
            <div style={{display:"flex",gap:6,padding:"10px 0 0"}}>
              {SECTIONS.map(s=>{ const on=s.id===section.id;
                return <button key={s.id} onClick={()=>goSection(s)} style={{border:"none",cursor:"pointer",borderRadius:"6px 6px 0 0",padding:"8px 16px",fontSize:13,fontWeight:800,letterSpacing:.2,
                  background:on?"rgba(255,255,255,.1)":"transparent",color:on?"#fff":"#8A9BB0",display:"flex",alignItems:"center",gap:6}}>{s.icon} {s.full||s.label}{!on&&pill(sectionBadge(s))}</button>; })}
            </div>
            <div style={{background:"rgba(255,255,255,.06)",borderRadius:"0 6px 0 0",marginBottom:0}}>{subTabs||<div style={{height:8}}/>}</div>
          </>}
        </div>
        {isPhone&&subTabs}
      </div>
      <div style={{maxWidth:960,margin:"0 auto",padding:isPhone?"14px 12px calc(96px + env(safe-area-inset-bottom))":"24px 20px"}}>
        {!isPhone&&<div style={{fontSize:12,color:C.textLight,marginBottom:18,display:"flex",alignItems:"center",gap:6}}>
          <span style={{color:C.amber,fontWeight:700}}>{section.full||section.label}</span><span>›</span>
          <span>{TAB_META[tab]?.label}</span>
        </div>}
        {error&&<div style={{background:C.redLight,border:`1px solid ${C.redBorder}`,borderRadius:8,padding:"14px 18px",marginBottom:16,color:C.red,fontSize:13}}>❌ {error}</div>}
        {loading?<Spinner text="Loading from Supabase…"/>
          :tab==="scan"?<ScanTab orders={orders} onOpenLabels={()=>setTab("binlabels")} purchaseOrders={purchaseOrders} poLines={poLines} replenByPart={replen.byPart} parts={parts} suppliers={suppliers} lps={lps} mfgBarcodes={mfgBarcodes} actions={actions}/>
          :tab==="parts"?<PartsTab labelPrintedAt={labelPrintedAt} partFocus={partFocus} onPartFocusDone={()=>setPartFocus(null)} lps={lps} onOpenLabels={()=>setTab("binlabels")} replenByPart={replen.byPart} parts={parts} suppliers={suppliers} mfgBarcodes={mfgBarcodes} supplierStock={supplierStock} actions={actions}/>
          :tab==="suppliers"?<SuppliersTab suppliers={suppliers} parts={parts} actions={actions} isAdmin={isAdmin}/>
          :tab==="customers"?<CustomersTab customers={customers} lps={lps} actions={actions}/>
          :tab==="inventory"?<InventoryTab parts={parts} suppliers={suppliers} replen={replen} onOpenReplenishment={()=>setTab("replenish")} mfgBarcodes={mfgBarcodes} supplierStock={supplierStock} actions={actions} lps={lps} onOpenLabels={()=>setTab("binlabels")} isAdmin={isAdmin} orders={orders} packingLines={packingLines} userEmail={user?.email}/>
          :tab==="lp"?<LicensePlatesTab fabricators={fabricators} lps={lps} supply={{orders,purchaseOrders,poLines}} parts={parts} customers={customers} packingSlipTypes={packingSlipTypes} mfgBarcodes={mfgBarcodes} actions={actions} focus={lpFocus} onFocusDone={()=>setLpFocus(null)} onOpenOrder={openOrder}/>
          :tab==="binlabels"?<BinLabelsTab parts={parts.filter(isActive)} allParts={parts} labelQueue={labelQueue} labelPrintedAt={labelPrintedAt} actions={actions} ui={{C,Btn,Input,Sel,SectionTitle}}/>
          :tab==="orders"?<OrdersTab packingLines={packingLines} packingSlipTypes={packingSlipTypes} lps={lps} orders={orders} orderLines={orderLines} maintLines={maintLines} customers={customers} vesselModels={vesselModels} controlLines={controlLines} maintKits={maintKits} kitLines={kitLines} parts={parts} actions={actions} focus={orderFocus} onFocusDone={()=>setOrderFocus(null)} onOpenLp={openLp}/>
          :tab==="controllists"?<ControlListsTab vesselModels={vesselModels} controlLines={controlLines} maintKits={maintKits} kitLines={kitLines} asmLines={asmLines} parts={parts} packingSlipTypes={packingSlipTypes} actions={actions}/>
          :tab==="replenish"?<ReplenishmentTab packingLines={packingLines} lps={lps} parts={parts} suppliers={suppliers} orders={orders} orderLines={orderLines} packingSlipTypes={packingSlipTypes} maintLines={maintLines} kitLines={kitLines} procurement={procurement} purchaseOrders={purchaseOrders} poLines={poLines} actions={actions}/>
          :tab==="pos"?<PurchaseOrdersTab purchaseOrders={purchaseOrders} poLines={poLines} suppliers={suppliers} parts={parts} actions={actions}/>
          :tab==="audit"?<AuditLogTab/>
          :tab==="users"&&isAdmin?<UsersTab currentUserId={user?.id}/>
          :null}
      </div>
      {!isPhone&&<div style={{borderTop:`1px solid ${C.border}`,padding:"14px 20px",textAlign:"center",background:C.white}}>
        <span style={{fontSize:11,color:C.textLight}}>© 2026 TGO Technologies, Inc. — ChlorTainer Inventory System · Keeping Operators Safe. Protecting Our Communities.</span>
      </div>}
      {isPhone&&<nav style={{position:"fixed",left:0,right:0,bottom:0,zIndex:900,background:C.white,borderTop:`1px solid ${C.border}`,boxShadow:"0 -4px 16px rgba(28,43,58,.08)",
          display:"grid",gridTemplateColumns:`repeat(${SECTIONS.length},minmax(0,1fr))`,paddingBottom:"env(safe-area-inset-bottom)"}}>
        {SECTIONS.map(s=>{ const on=s.id===section.id; const b=sectionBadge(s);
          return <button key={s.id} onClick={()=>goSection(s)} aria-current={on?"page":undefined} style={{position:"relative",minHeight:60,border:"none",background:"none",cursor:"pointer",
            display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:2,color:on?C.navy:C.textLight,fontWeight:on?800:600,fontSize:11,
            borderTop:`3px solid ${on?C.amber:"transparent"}`}}>
            <span style={{fontSize:22,lineHeight:"24px",filter:on?"none":"grayscale(.6)",opacity:on?1:.75}}>{s.icon}</span>{s.label}
            {b&&<span style={{position:"absolute",top:6,left:"calc(50% + 8px)",background:b.bg,color:b.fg,borderRadius:10,padding:"0 6px",fontSize:10,fontWeight:800,lineHeight:"16px"}}>{b.n}</span>}
          </button>; })}
      </nav>}
    </div>
  );
}

// ─── Activity check-in ────────────────────────────────────────────────────────
// Tells the server "this user is in the app, on this tab" so admins can see who's
// online on the Users tab (supabase-migration-user-activity.sql). Kept cheap:
// on load, every 2 min while the tab is visible, on returning to the tab, and on
// tab changes (at most every 30 s). If the server says the account was
// deactivated, the person is signed out. Other failures are ignored.
const ACTIVITY_EVERY_MS=2*60*1000, ACTIVITY_NAV_MS=30*1000;
function useActivityHeartbeat(path,onDeactivated){
  const last=useRef(0);
  const pathRef=useRef(path); pathRef.current=path;
  const offRef=useRef(onDeactivated); offRef.current=onDeactivated;
  function send(force){
    if(typeof document!=="undefined"&&document.visibilityState!=="visible") return;
    const now=Date.now();
    if(!force&&now-last.current<ACTIVITY_NAV_MS) return;
    last.current=now;
    _sb.rpc("touch_user_activity",{p_path:pathRef.current}).then(({data,error})=>{
      if(!error&&data===false&&offRef.current) offRef.current();
    },()=>{});
  }
  useEffect(()=>{
    send(true);
    const t=setInterval(()=>send(true),ACTIVITY_EVERY_MS);
    const onVis=()=>{ if(document.visibilityState==="visible") send(true); };
    document.addEventListener("visibilitychange",onVis);
    return ()=>{ clearInterval(t); document.removeEventListener("visibilitychange",onVis); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  useEffect(()=>{ send(false); },[path]); // eslint-disable-line react-hooks/exhaustive-deps
}
function signOutDeactivated(onSignOut){
  window.alert("Your account has been deactivated. Contact your administrator for access.");
  onSignOut();
}

// ─── Users Tab (admin only) ───────────────────────────────────────────────────
async function callManageUsers(body){
  const {data,error}=await _sb.functions.invoke("manage-users",{body});
  if(error){
    let msg=error.message;
    try{ const j=await error.context.json(); if(j?.error) msg=j.error; }catch(_){}
    throw new Error(msg);
  }
  if(data?.error) throw new Error(data.error);
  return data;
}

const ONLINE_WINDOW_MS=5*60*1000;
const USER_ROLES={admin:{label:"Administrator",color:"red"},staff:{label:"TGO Staff",color:"amber"},fabricator:{label:"Fabricator",color:"green"}};
const USER_ROLE_HELP={
  admin:"👑 Administrator — full app, plus adding and managing users",
  staff:"🔧 TGO Staff — full app: warehouse, orders & shipping, purchasing",
  fabricator:"🏭 Fabricator — sees only their company's shipment checklists",
};
function activityPageLabel(path){
  if(!path) return null;
  if(path==="fabricator") return "Fabricator checklist";
  return TAB_META[path]?.label||path;
}
function userTimeAgo(d){
  const s=Math.max(0,Math.round((Date.now()-d.getTime())/1000));
  if(s<60) return "just now";
  const units=[[31536000,"year"],[2592000,"month"],[604800,"week"],[86400,"day"],[3600,"hour"],[60,"minute"]];
  for(const [n,u] of units){ if(s>=n){ const v=Math.floor(s/n); return `${v} ${u}${v>1?"s":""} ago`; } }
  return "just now";
}
const userFmtDateTime=d=>d.toLocaleString(undefined,{month:"2-digit",day:"2-digit",year:"numeric",hour:"numeric",minute:"2-digit"});
const userFmtDate=d=>d?new Date(d).toLocaleDateString(undefined,{month:"2-digit",day:"2-digit",year:"numeric"}):"—";

// Combines the app check-in (precise) with Supabase session refreshes (about hourly;
// also covers time before check-ins existed).
function activityFor(a){
  if(!a) return {kind:"unknown"};
  const times=[a.last_seen_at,a.last_session_at,a.last_sign_in_at].filter(Boolean).map(t=>new Date(t));
  if(!times.length) return {kind:"never"};
  const latest=new Date(Math.max(...times));
  const seen=a.last_seen_at?new Date(a.last_seen_at):null;
  if(seen&&Date.now()-seen.getTime()<ONLINE_WINDOW_MS) return {kind:"online",at:seen,page:activityPageLabel(a.last_path)};
  return {kind:"seen",at:latest,page:seen&&seen.getTime()===latest.getTime()?activityPageLabel(a.last_path):null};
}
function ActivityCell({a,signIn}){
  const title=signIn?`Last sign-in: ${userFmtDateTime(new Date(signIn))}`:"Never signed in";
  const sub=t=>t&&<span style={{fontSize:11,color:C.textLight}}>{t}</span>;
  if(a.kind==="online") return <span title={title} style={{display:"inline-flex",flexDirection:"column"}}>
    <span style={{display:"inline-flex",alignItems:"center",gap:6,color:C.greenText,fontWeight:700,fontSize:13,whiteSpace:"nowrap"}}>
      <span style={{width:8,height:8,borderRadius:"50%",background:"#2EA043",boxShadow:"0 0 0 3px rgba(46,160,67,.2)"}}/>Online now
    </span>{sub(a.page)}</span>;
  if(a.kind==="seen") return <span title={`${userFmtDateTime(a.at)} — ${title}`} style={{display:"inline-flex",flexDirection:"column",fontSize:13,color:C.textDark}}>
    {userTimeAgo(a.at)}{sub(a.page)}</span>;
  if(a.kind==="never") return <span title={title} style={{fontSize:13,color:C.textLight}}>Never signed in</span>;
  return <span style={{color:C.textLight}}>—</span>;
}

function UsersTab({ currentUserId }) {
  const isPhone=useIsPhone();
  const [users,setUsers]=useState([]);
  const [activity,setActivity]=useState({});        // user_id -> activity row
  const [, setTick]=useState(0);                      // keeps "x minutes ago" current
  const [loading,setLoading]=useState(true);
  const [fabs,setFabs]=useState([]);
  const [busy,setBusy]=useState(false);
  const [msg,setMsg]=useState(null);                  // {type:"ok"|"err", text}
  const [showInvite,setShowInvite]=useState(false);
  const blankInvite={fullName:"",email:"",role:"staff",fabricatorId:""};
  const [inv,setInv]=useState(blankInvite);
  const [invErr,setInvErr]=useState(null);
  const [editing,setEditing]=useState(null);          // draft copy of the user being edited
  const [editErr,setEditErr]=useState(null);
  const [showInactive,setShowInactive]=useState(true);

  async function loadActivity(){
    const {data,error}=await _sb.rpc("admin_user_activity");
    if(error) return;   // e.g. migration not run yet — Activity just shows "—"
    setActivity(Object.fromEntries((data||[]).map(a=>[a.user_id,a])));
  }
  async function load(){
    try{ const d=await callManageUsers({action:"list"}); setUsers(d.users||[]); }
    catch(e){ setMsg({type:"err",text:e.message}); }
    setLoading(false);
    loadActivity();
  }
  useEffect(()=>{ load(); _sb.from("fabricators").select("*").eq("active",true).order("name").then(({data})=>setFabs(data||[])); },[]);
  useEffect(()=>{ const t=setInterval(()=>{ loadActivity(); setTick(n=>n+1); },60*1000); return ()=>clearInterval(t); },[]);
  const fabName=id=>fabs.find(f=>f.id===id)?.name||id;

  async function invite(){
    setInvErr(null); setMsg(null);
    const addr=inv.email.trim().toLowerCase();
    if(!inv.fullName.trim()||!addr){ setInvErr("Name and email are required."); return; }
    if(inv.role==="fabricator"&&!inv.fabricatorId){ setInvErr("Choose the fabricator company."); return; }
    setBusy(true);
    try{
      await callManageUsers({action:"invite",email:addr,fullName:inv.fullName.trim(),role:inv.role,
        fabricatorId:inv.role==="fabricator"?inv.fabricatorId:undefined,redirectTo:window.location.origin});
      setMsg({type:"ok",text:`Invitation sent to ${addr} — they'll get an email with a sign-in link.`});
      setInv(blankInvite); setShowInvite(false);
      await load();
    }catch(e){ setInvErr(e.message); }
    setBusy(false);
  }

  async function toggleActive(u){
    const verb=u.active?"Deactivate":"Reactivate";
    const note=u.active?"\n\nThey won't be able to sign in. Their history stays in the app, and you can reactivate them any time.":"";
    if(!window.confirm(`${verb} ${u.name||u.email}?${note}`)) return;
    setBusy(true); setMsg(null);
    try{ await callManageUsers({action:"set_active",userId:u.id,active:!u.active}); await load(); }
    catch(e){ setMsg({type:"err",text:e.message}); }
    setBusy(false);
  }

  function openEdit(u){
    setEditErr(null);
    setEditing({id:u.id,email:u.email,fullName:u.name||"",role:u.role,fabricatorId:u.fabricatorId||"",active:u.active,created:u.createdAt});
  }
  async function saveEdit(){
    setEditErr(null);
    if(!editing.fullName.trim()){ setEditErr("Name is required."); return; }
    if(editing.role==="fabricator"&&!editing.fabricatorId){ setEditErr("Choose the fabricator company."); return; }
    setBusy(true);
    try{
      await callManageUsers({action:"update",userId:editing.id,fullName:editing.fullName.trim(),role:editing.role,
        fabricatorId:editing.role==="fabricator"?editing.fabricatorId:undefined,active:editing.active});
      setEditing(null); await load();
    }catch(e){ setEditErr(e.message); }
    setBusy(false);
  }
  async function removeUser(){
    if(!window.confirm(`Permanently remove ${editing.email}?\n\nThis deletes their login. Their name stays on past audit-log entries. To just block access, set them Inactive instead.`)) return;
    setBusy(true); setEditErr(null);
    try{ await callManageUsers({action:"remove",userId:editing.id}); setMsg({type:"ok",text:`${editing.email} removed.`}); setEditing(null); await load(); }
    catch(e){ setEditErr(e.message); }
    setBusy(false);
  }

  const card={background:C.white,border:`1.5px solid ${C.border}`,borderRadius:8,padding:20,marginBottom:20};
  const th={textAlign:"left",fontSize:11,fontWeight:800,color:C.textMid,textTransform:"uppercase",letterSpacing:.8,padding:"10px 10px",borderBottom:`2px solid ${C.border}`,whiteSpace:"nowrap"};
  const td={padding:"12px 10px",borderBottom:`1px solid ${C.border}`,verticalAlign:"middle",fontSize:13};
  const smallBtn={padding:"6px 12px",fontSize:12};
  const onlineCount=users.filter(u=>activityFor(activity[u.id]).kind==="online").length;
  const inactiveCount=users.filter(u=>!u.active).length;
  const shown=users.filter(u=>showInactive||u.active);
  const roleBadge=u=><Badge color={USER_ROLES[u.role]?.color||"gray"}>{USER_ROLES[u.role]?.label||u.role}</Badge>;
  const statusBadge=u=><Badge color={u.active?"green":"gray"}>{u.active?"Active":"Inactive"}</Badge>;
  const company=u=>u.role==="fabricator"?fabName(u.fabricatorId):"TGO Technologies";
  const actions=u=>{ const self=u.id===currentUserId;
    return <div style={{display:"flex",gap:8,flexWrap:"nowrap"}}>
      <Btn variant="outline" onClick={()=>openEdit(u)} disabled={busy} style={smallBtn}>Edit</Btn>
      {!self&&<Btn variant={u.active?"danger":"outline"} onClick={()=>toggleActive(u)} disabled={busy} style={smallBtn}>{u.active?"Deactivate":"Reactivate"}</Btn>}
    </div>; };
  const nameCell=u=><div style={{minWidth:0}}>
    <div style={{fontWeight:700,color:C.navy}}>{u.name||<span style={{color:C.textLight,fontWeight:400,fontStyle:"italic"}}>No name</span>}{u.id===currentUserId&&<span style={{fontSize:11,color:C.textLight,fontWeight:400}}> (you)</span>}</div>
    <div style={{fontSize:12,color:C.textMid,overflowWrap:"anywhere"}}>{u.email}</div>
  </div>;

  return (
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:12,flexWrap:"wrap",marginBottom:16}}>
        <div>
          <div style={{fontSize:20,fontWeight:900,color:C.navy}}>Users</div>
          <div style={{fontSize:13,color:C.textMid}}>Manage access for administrators, TGO staff, and fabricator contacts</div>
        </div>
        <Btn variant="navy" onClick={()=>{ setShowInvite(v=>!v); setInvErr(null); setMsg(null); }}>{showInvite?"Cancel":"+ Invite User"}</Btn>
      </div>

      {showInvite&&<div style={card}>
        <SectionTitle>Invite New User</SectionTitle>
        <div style={{fontSize:13,color:C.textMid,marginBottom:14}}>A sign-in link will be emailed to them. They click it to get in — no password needed.</div>
        <div style={{display:"grid",gridTemplateColumns:isPhone?"1fr":"1fr 1fr",gap:12}}>
          <Field label="Full name *"><input value={inv.fullName} onChange={e=>setInv({...inv,fullName:e.target.value})} placeholder="e.g. John Smith" style={{...inputStyle,width:"100%"}}/></Field>
          <Field label="Email *"><input type="email" value={inv.email} onChange={e=>setInv({...inv,email:e.target.value})} onKeyDown={e=>e.key==="Enter"&&invite()} placeholder="name@company.com" autoCapitalize="off" style={{...inputStyle,width:"100%"}}/></Field>
          <Sel label="Role *" value={inv.role} onChange={e=>setInv({...inv,role:e.target.value,fabricatorId:""})}>
            <option value="staff">TGO Staff</option><option value="admin">Administrator</option><option value="fabricator">Fabricator</option>
          </Sel>
          {inv.role==="fabricator"&&<Sel label="Fabricator company *" value={inv.fabricatorId} onChange={e=>setInv({...inv,fabricatorId:e.target.value})}>
            <option value="">Select company…</option>{fabs.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
          </Sel>}
        </div>
        <div style={{marginTop:12,background:C.offWhite,border:`1px solid ${C.border}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.textMid}}>{USER_ROLE_HELP[inv.role]}</div>
        {invErr&&<div style={{marginTop:12,borderRadius:6,padding:"10px 14px",fontSize:13,background:C.redLight,border:`1px solid ${C.redBorder}`,color:C.red}}>⚠ {invErr}</div>}
        <div style={{marginTop:14}}><Btn variant="navy" onClick={invite} disabled={busy}>{busy?"Sending…":"✉ Send Invitation"}</Btn></div>
      </div>}

      {msg&&<div style={{marginBottom:16,borderRadius:6,padding:"10px 14px",fontSize:13,
        background:msg.type==="ok"?C.greenBg:C.redLight,border:`1px solid ${msg.type==="ok"?C.greenBdr:C.redBorder}`,
        color:msg.type==="ok"?C.greenText:C.red}}>{msg.type==="ok"?"✅":"❌"} {msg.text}</div>}

      <div style={{...card,padding:isPhone?14:20}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:6}}>
          <SectionTitle>All Users</SectionTitle>
          <div style={{display:"flex",alignItems:"center",gap:14,fontSize:12,color:C.textMid,marginBottom:14}}>
            <span>{users.length} user{users.length!==1?"s":""}{onlineCount>0&&<> · <span style={{color:C.greenText,fontWeight:700}}>● {onlineCount} online now</span></>}</span>
            {inactiveCount>0&&<label style={{display:"flex",alignItems:"center",gap:5,cursor:"pointer"}}>
              <input type="checkbox" checked={showInactive} onChange={e=>setShowInactive(e.target.checked)}/>Show inactive ({inactiveCount})
            </label>}
          </div>
        </div>
        {loading?<Spinner text="Loading users…"/>
        :isPhone?<div style={{display:"grid",gap:10}}>
          {shown.map(u=><div key={u.id} style={{border:`1px solid ${C.border}`,borderRadius:6,padding:12,opacity:u.active?1:.75}}>
            {nameCell(u)}
            <div style={{display:"flex",gap:6,flexWrap:"wrap",margin:"8px 0"}}>{roleBadge(u)}{statusBadge(u)}{u.role==="fabricator"&&<Badge color="blue">🏭 {fabName(u.fabricatorId)}</Badge>}</div>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:8,marginBottom:10}}>
              <ActivityCell a={activityFor(activity[u.id])} signIn={activity[u.id]?.last_sign_in_at||u.lastSignInAt}/>
              <span style={{fontSize:11,color:C.textLight}}>Joined {userFmtDate(u.createdAt)}</span>
            </div>
            {actions(u)}
          </div>)}
        </div>
        :<div style={{overflowX:"auto",margin:"0 -4px"}}>
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr>{["Name","Role","Company","Status","Activity","Joined","Actions"].map(h=><th key={h} style={th}>{h}</th>)}</tr></thead>
            <tbody>{shown.map(u=><tr key={u.id} style={{opacity:u.active?1:.7}}>
              <td style={td}>{nameCell(u)}</td>
              <td style={td}>{roleBadge(u)}</td>
              <td style={{...td,fontSize:12,color:C.textMid}}>{company(u)}</td>
              <td style={td}>{statusBadge(u)}</td>
              <td style={td}><ActivityCell a={activityFor(activity[u.id])} signIn={activity[u.id]?.last_sign_in_at||u.lastSignInAt}/></td>
              <td style={{...td,fontSize:12,color:C.textMid,whiteSpace:"nowrap"}}>{userFmtDate(u.createdAt)}</td>
              <td style={td}>{actions(u)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </div>

      {editing&&(()=>{ const self=editing.id===currentUserId;
        return <Modal title="Edit User" width={520} onClose={()=>!busy&&setEditing(null)}>
          <div style={{fontSize:13,color:C.textMid,marginBottom:14,overflowWrap:"anywhere"}}>{editing.email} · joined {userFmtDate(editing.created)}</div>
          <div style={{display:"grid",gridTemplateColumns:isPhone?"1fr":"1fr 1fr",gap:12}}>
            <div style={{gridColumn:"1 / -1"}}><Field label="Full name *"><input value={editing.fullName} onChange={e=>setEditing({...editing,fullName:e.target.value})} style={{...inputStyle,width:"100%"}}/></Field></div>
            <Sel label="Role *" value={editing.role} disabled={self} onChange={e=>setEditing({...editing,role:e.target.value,fabricatorId:e.target.value==="fabricator"?editing.fabricatorId:""})}>
              <option value="staff">TGO Staff</option><option value="admin">Administrator</option><option value="fabricator">Fabricator</option>
            </Sel>
            <Sel label="Status" value={editing.active?"active":"inactive"} disabled={self} onChange={e=>setEditing({...editing,active:e.target.value==="active"})}>
              <option value="active">Active</option><option value="inactive">Inactive — cannot sign in</option>
            </Sel>
            {editing.role==="fabricator"&&<div style={{gridColumn:"1 / -1"}}><Sel label="Fabricator company *" value={editing.fabricatorId} onChange={e=>setEditing({...editing,fabricatorId:e.target.value})}>
              <option value="">Select company…</option>{fabs.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
            </Sel></div>}
          </div>
          <div style={{marginTop:12,background:C.offWhite,border:`1px solid ${C.border}`,borderRadius:6,padding:"10px 14px",fontSize:13,color:C.textMid}}>{USER_ROLE_HELP[editing.role]}</div>
          {self&&<div style={{fontSize:12,color:C.textLight,marginTop:10}}>You can't change your own role or deactivate yourself — ask another admin.</div>}
          {editErr&&<div style={{marginTop:12,borderRadius:6,padding:"10px 14px",fontSize:13,background:C.redLight,border:`1px solid ${C.redBorder}`,color:C.red}}>⚠ {editErr}</div>}
          <div style={{display:"flex",gap:8,marginTop:18,justifyContent:"space-between",flexWrap:"wrap"}}>
            {!self&&!editing.active?<Btn variant="ghost" onClick={removeUser} disabled={busy} style={{color:C.red,paddingLeft:0}}>🗑 Remove permanently</Btn>:<span/>}
            <div style={{display:"flex",gap:8}}>
              <Btn variant="outline" onClick={()=>setEditing(null)} disabled={busy}>Cancel</Btn>
              <Btn variant="navy" onClick={saveEdit} disabled={busy}>{busy?"Saving…":"Save Changes"}</Btn>
            </div>
          </div>
        </Modal>; })()}
    </div>
  );
}

// ─── Audit Log Tab ────────────────────────────────────────────────────────────
function AuditLogTab() {
  const [logs,setLogs]=useState([]);
  const [loading,setLoading]=useState(true);
  const [filterAction,setFilterAction]=useState("All");
  const [filterUser,setFilterUser]=useState("All");

  useEffect(()=>{
    (async()=>{
      const {data}=await _sb.from("audit_log").select("*").order("created_at",{ascending:false}).limit(200);
      setLogs(data||[]);
      setLoading(false);
    })();
  },[]);

  const actionLabels={
    stock_adjust:"Stock Adjust",part_add:"Part Added",part_description:"Description Changed",supplier_add:"Supplier Added",
    supplier_link:"Supplier Linked",supplier_unlink:"Supplier Unlinked",
    lp_create:"LP Created",lp_status:"LP Status",barcode_add:"Barcode Added",barcode_remove:"Barcode Removed",
    order_create:"Order Created",order_edit:"Order Edited",order_delete:"Order Deleted",
    order_line_add:"Vessel Added",order_line_edit:"Vessel Line Edited",order_line_delete:"Vessel Line Removed",
    part_substitute:"Part Substituted",fabricator_edit:"Fabricator Edited",job_control_load:"Job Control List Loaded",paint_from_wbs:"Paint Start From WBS",order_pdf_save:"Order PDF Saved",order_pdf_delete:"Order PDF Deleted",maint_line_add:"Maint. Line Added",maint_line_edit:"Maint. Line Edited",maint_line_delete:"Maint. Line Removed",
    vessel_model_add:"Vessel Model Added",vessel_model_edit:"Vessel Model Edited",vessel_model_delete:"Vessel Model Deleted",
    control_line_save:"Control List Line",control_line_delete:"Control List Line Removed",
    kit_add:"Kit Added",kit_edit:"Kit Edited",kit_delete:"Kit Deleted",kit_line_save:"Kit Line",kit_line_delete:"Kit Line Removed",
    list_type_edit:"Pick Time Changed",packing_list_load:"Packing List Loaded",packing_list_delete:"Packing List Removed",procurement_save:"Procurement Settings",
    po_create:"Requisition Created",po_status:"Requisition Status",po_edit:"Requisition Edited",po_delete:"Requisition Deleted",
    part_move:"Part Moved",part_move_out:"Move Pending",part_move_in:"Part Placed",user_invite:"User Invited",user_update:"User Edited",user_deactivate:"User Deactivated",user_reactivate:"User Reactivated",user_remove:"User Removed",
  };
  const actionColors={
    stock_adjust:"green",part_add:"blue",part_description:"navy",supplier_add:"blue",supplier_link:"navy",
    supplier_unlink:"red",lp_create:"amber",lp_status:"amber",barcode_add:"navy",barcode_remove:"red",
    order_create:"blue",order_edit:"blue",order_delete:"red",order_line_add:"blue",order_line_edit:"blue",order_line_delete:"red",
    part_substitute:"amber",maint_line_add:"navy",maint_line_edit:"navy",maint_line_delete:"red",
    vessel_model_add:"blue",vessel_model_edit:"blue",vessel_model_delete:"red",control_line_save:"navy",control_line_delete:"red",
    kit_add:"blue",kit_edit:"blue",kit_delete:"red",kit_line_save:"navy",kit_line_delete:"red",
    list_type_edit:"amber",procurement_save:"amber",po_create:"green",po_status:"amber",po_edit:"navy",po_delete:"red",
    part_move:"navy",part_move_out:"amber",part_move_in:"green",user_invite:"blue",user_update:"navy",user_deactivate:"red",user_reactivate:"green",user_remove:"red",
  };

  const users=[...new Set(logs.map(l=>l.user_email))].filter(Boolean);
  const actions=[...new Set(logs.map(l=>l.action))].filter(Boolean);
  const filtered=logs.filter(l=>
    (filterAction==="All"||l.action===filterAction)&&
    (filterUser==="All"||l.user_email===filterUser)
  );

  if(loading) return <Spinner text="Loading audit log…"/>;

  return (
    <div>
      <div style={{display:"flex",gap:10,marginBottom:18,flexWrap:"wrap",alignItems:"center"}}>
        <select value={filterAction} onChange={e=>setFilterAction(e.target.value)} style={inputStyle}>
          <option>All</option>
          {actions.map(a=><option key={a} value={a}>{actionLabels[a]||a}</option>)}
        </select>
        <select value={filterUser} onChange={e=>setFilterUser(e.target.value)} style={inputStyle}>
          <option>All</option>
          {users.map(u=><option key={u} value={u}>{u}</option>)}
        </select>
        <span style={{fontSize:12,color:C.textLight,marginLeft:"auto"}}>{filtered.length} records</span>
      </div>
      <div style={{display:"grid",gap:8}}>
        {filtered.map((log,i)=>{
          const color=actionColors[log.action]||"gray";
          const ts=new Date(log.created_at);
          return (
            <div key={i} style={{background:C.white,border:`1.5px solid ${C.border}`,borderLeft:`4px solid ${color==="green"?C.greenText:color==="red"?C.red:color==="amber"?C.amber:C.navy}`,borderRadius:7,padding:"12px 16px"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8,flexWrap:"wrap"}}>
                <div style={{display:"flex",alignItems:"center",gap:8}}>
                  <Badge color={color}>{actionLabels[log.action]||log.action}</Badge>
                  <span style={{fontFamily:"monospace",fontSize:12,fontWeight:700,color:C.navy}}>{log.entity_id}</span>
                </div>
                <div style={{textAlign:"right"}}>
                  <div style={{fontSize:11,color:C.textMid,fontWeight:600}}>{log.user_email}</div>
                  <div style={{fontSize:10,color:C.textLight}}>{ts.toLocaleDateString()} {ts.toLocaleTimeString()}</div>
                </div>
              </div>
              {log.details&&Object.keys(log.details).length>0&&(
                <div style={{marginTop:8,display:"flex",flexWrap:"wrap",gap:6}}>
                  {Object.entries(log.details).filter(([,v])=>v!==null&&v!==undefined).map(([k,v])=>(
                    <span key={k} style={{background:C.offWhite,border:`1px solid ${C.border}`,borderRadius:4,padding:"2px 8px",fontSize:11,color:C.textMid}}>
                      <strong>{k}:</strong> {typeof v==="object"?JSON.stringify(v):String(v)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {filtered.length===0&&<div style={{textAlign:"center",padding:48,color:C.textLight}}>No audit records found.</div>}
      </div>
    </div>
  );
}

// ─── Issue flags + photos (shared by fabricator screen and staff LP view) ─────
const ISSUE_TYPES=[["missing","Missing"],["damaged","Damaged"],["wrong","Wrong item"],["other","Other"]];
const issueLabel=t=>(ISSUE_TYPES.find(x=>x[0]===t)||[0,"Problem"])[1];

function PhotoThumbs({ paths }) {
  const [urls,setUrls]=useState([]);
  const key=(paths||[]).join("|");
  useEffect(()=>{
    let dead=false;
    (async()=>{
      const out=[];
      for(const p of (paths||[])){
        const {data}=await _sb.storage.from("lp-photos").createSignedUrl(p,3600);
        if(data?.signedUrl) out.push({p,u:data.signedUrl});
      }
      if(!dead) setUrls(out);
    })();
    return ()=>{dead=true;};
  },[key]);
  if(!urls.length) return null;
  return <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:6}}>
    {urls.map(x=><a key={x.p} href={x.u} target="_blank" rel="noreferrer"><img src={x.u} alt="issue photo" style={{width:64,height:64,objectFit:"cover",borderRadius:6,border:"1px solid #9DC3E6"}}/></a>)}
  </div>;
}

// Shrink a phone photo to ~1280px JPEG before upload
async function shrinkImage(file){
  const bmp=await createImageBitmap(file);
  const s=Math.min(1,1280/Math.max(bmp.width,bmp.height));
  const cv=document.createElement("canvas"); cv.width=Math.round(bmp.width*s); cv.height=Math.round(bmp.height*s);
  cv.getContext("2d").drawImage(bmp,0,0,cv.width,cv.height);
  return await new Promise(res=>cv.toBlob(res,"image/jpeg",0.72));
}

// ─── Fabricator screen: only LPs assigned to their company ───────────────────
// Catches a screen crash: shows the error with a way back instead of a blank page,
// and records it in the audit log (log_client_error) so it can be diagnosed.
class ScreenErrorBoundary extends Component {
  constructor(p){ super(p); this.state={err:null}; }
  static getDerivedStateFromError(err){ return {err}; }
  componentDidCatch(err,info){
    try{ _sb?.rpc("log_client_error",{p_where:this.props.where||"app",p_msg:String(err?.message||err),
      p_stack:`${err?.stack||""}\n--- component ---${info?.componentStack||""}\n--- ua --- ${navigator.userAgent}`}).then(()=>{},()=>{}); }catch(_){ }   // .then() sends the request
  }
  render(){
    if(!this.state.err) return this.props.children;
    return <div style={{maxWidth:640,margin:"0 auto",padding:20,fontFamily:"system-ui,-apple-system,sans-serif",color:"#1c2b3a"}}>
      <div style={{fontWeight:900,fontSize:18,marginBottom:10}}>Something went wrong on this screen</div>
      <div style={{fontSize:14,marginBottom:12}}>It has been reported to TGO. Tap below to go back to your shipments.</div>
      <pre style={{whiteSpace:"pre-wrap",fontSize:12,background:"#fff0f2",color:"#b00020",padding:10,borderRadius:8,border:"1px solid #f5a0ae"}}>{String(this.state.err?.message||this.state.err)}</pre>
      <button onClick={()=>{ this.setState({err:null}); this.props.onReset?.(); }} style={{width:"100%",minHeight:48,borderRadius:10,border:"none",background:"#1c2b3a",color:"#fff",fontSize:16,fontWeight:800,marginTop:8}}>← Back to shipments</button>
    </div>;
  }
}
function FabricatorAppSafe(props){
  const [k,setK]=useState(0);
  return <ScreenErrorBoundary where="fabricator" onReset={()=>setK(x=>x+1)}><FabricatorApp key={k} {...props}/></ScreenErrorBoundary>;
}

function FabricatorApp({ user, onSignOut }) {
  useActivityHeartbeat("fabricator",()=>signOutDeactivated(onSignOut));
  const [list,setList]=useState(null);
  const [openId,setOpenId]=useState(null);
  const [lp,setLp]=useState(null);
  const [err,setErr]=useState("");
  const [busy,setBusy]=useState("");
  const [flagFor,setFlagFor]=useState(null); // line being flagged
  const wrap={maxWidth:640,margin:"0 auto",padding:16,boxSizing:"border-box",width:"100%",overflowX:"hidden",fontFamily:"system-ui,-apple-system,Segoe UI,sans-serif",color:"#1c2b3a"};

  async function loadList(keepMsg=false){
    const {data,error}=await _sb.rpc("fab_list_lps");
    if(error){ setErr(error.message); return; }
    setList(data||[]); if(!keepMsg) setErr("");
  }
  const [opening,setOpening]=useState("");
  async function loadLp(id){
    const {data,error}=await _sb.rpc("fab_get_lp",{p_lp:id});
    if(error||!data){
      // Not available (e.g. TGO moved it back to Open for changes) or a network error:
      // drop back to the list, say why, and refresh the list so it matches the server.
      setErr(error?.message?`Couldn't open ${id}: ${error.message}`:`${id} isn't available right now. TGO may have moved it back for changes. The list below is up to date.`);
      setOpenId(null); setLp(null); loadList(true); return false;
    }
    setLp(data); setErr(""); return true;
  }
  async function openShipment(id){
    setErr(""); setOpening(id);
    const ok=await loadLp(id);
    setOpening("");
    if(ok){ setOpenId(id); window.scrollTo(0,0); }
    return ok;
  }
  useEffect(()=>{ loadList(); },[]);
  // Coming back to the app (phone unlocked, tab switched): refresh what is showing.
  useEffect(()=>{
    const f=()=>{ if(document.visibilityState==="visible"){ if(openIdRef.current) loadLp(openIdRef.current); else loadList(); } };
    document.addEventListener("visibilitychange",f);
    return ()=>document.removeEventListener("visibilitychange",f);
  },[]);
  const openIdRef=useRef(null); openIdRef.current=openId;

  async function setLpStatus(next){
    const items=lp.items||[]; const done=items.filter(i=>i.checked).length; const open=items.filter(i=>i.issue&&!i.issue.resolved_at).length;
    if(next==="Shipped"){
      const warn=open?`${open} problem(s) are still open. `:"";
      const left=items.length-done; const w2=left?`${left} item(s) are not checked off. `:"";
      if(!window.confirm(`${warn}${w2}Mark ${lp.id} as shipped to the customer?`)) return;
    } else if(!window.confirm("Undo Shipped for this shipment?")) return;
    setBusy("status");
    const {data,error}=await _sb.rpc("fab_set_status",{p_lp:lp.id,p_status:next});
    setBusy("");
    if(error||!data){ window.alert(error?.message||"Could not change the status. Check your connection and try again."); return; }
    await loadLp(lp.id);
  }
  async function toggle(it){
    setBusy(it.key);
    const {data,error}=await _sb.rpc("fab_set_checked",{p_lp:lp.id,p_key:it.key,p_checked:!it.checked});
    setBusy("");
    if(error||!data){ window.alert("Could not save. Check your connection and try again."); return; }
    await loadLp(lp.id);
  }

  // ── Scanning: LP / box label opens the shipment; a part's label checks off its line ──
  const [scanMsg,setScanMsg]=useState(null);   // {ok, text}
  const [cam,setCam]=useState(false);
  const [code,setCode]=useState("");
  const [sound,setSound]=useState(soundsOn);
  const scanBusy=useRef(false);
  const lpRef=useRef(null); lpRef.current=lp;
  useEffect(()=>{   // phones need a tap before audio can play
    const unlock=()=>scanAudio();
    window.addEventListener("pointerdown",unlock); window.addEventListener("keydown",unlock);
    return ()=>{ window.removeEventListener("pointerdown",unlock); window.removeEventListener("keydown",unlock); };
  },[]);
  const say=(ok,text,tone)=>{ setScanMsg({ok,text}); scanTone(tone||(ok?"good":"bad")); if(!ok&&navigator.vibrate) navigator.vibrate([200,80,200]); };
  async function onScan(raw){
    const c=String(raw||"").trim(); if(!c||scanBusy.current) return;
    scanBusy.current=true;
    try{
      const cur=openIdRef.current?lpRef.current:null;
      const items=cur?.items||[];
      // 1) A part on the open shipment, by its CT- number (item label)
      let ids=items.some(i=>String(i.partId).toUpperCase()===c.toUpperCase())?[items.find(i=>String(i.partId).toUpperCase()===c.toUpperCase()).partId]:null;
      // 2) A license plate / box label
      if(!ids){
        const {data:r,error}=await _sb.rpc("fab_scan_lp",{p_code:c});
        if(error) throw error;
        if(r?.result==="mine"){
          if(cur&&cur.id===r.id) say(true,`That's this shipment (${r.id}). Now scan the parts.`,"info");
          else { setCam(false); const ok=await openShipment(r.id); if(ok!==false) say(true,`Opened ${r.id}. Scan each part to check it off.`,"info"); }
          return;
        }
        if(r?.result==="other_fabricator"){ say(false,`${r.id} is assigned to another fabricator. Check with TGO before using it.`); return; }
        if(r?.result==="not_sent"){ say(false,`${r.id} isn't assigned to a fabricator. Check with TGO.`); return; }
        // 3) Manufacturer barcode or old / new part number
        const {data:pid,error:e2}=await _sb.rpc("fab_resolve_code",{p_code:c});
        if(e2) throw e2;
        ids=(pid||[]);
        if(!ids.length){ say(false,`Unknown barcode "${c}".`); return; }
      }
      if(!cur){ say(false,"Open a shipment first: scan its license plate or box label, or tap it in the list."); return; }
      const lines=items.filter(i=>ids.includes(i.partId));
      if(!lines.length){ say(false,`${ids.join(" / ")} is not on ${cur.id}. Nothing changed.`); return; }
      const line=lines.find(i=>!i.checked);
      if(!line){ say(false,`${line?.partId||lines[0].partId} is already checked off on ${cur.id}.`); return; }
      const {data:ok,error:e3}=await _sb.rpc("fab_set_checked",{p_lp:cur.id,p_key:line.key,p_checked:true});
      if(e3||!ok){ say(false,"Couldn't save the check-off. Check your connection and scan again."); return; }
      const left=items.filter(i=>!i.checked&&i.key!==line.key).length;
      say(true,`✓ ${line.qty} × ${line.description||line.partId} checked off. Count ${line.qty} in the box.${left?` ${left} left.`:" All items checked."}`,left?"good":"done");
      await loadLp(cur.id);
    }catch(e){ say(false,`Scan failed: ${e.message||e}`); }
    finally{ scanBusy.current=false; }
  }
  const scanBar=<div style={{background:"#fff",border:"2px solid #F5A623",borderRadius:12,padding:10,marginBottom:14,display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:8,boxSizing:"border-box",width:"100%",maxWidth:"100%"}}>
    <input value={code} onChange={e=>setCode(e.target.value)} onKeyDown={e=>{ if(e.key==="Enter"){ onScan(code); setCode(""); } }}
      placeholder={openId?"Scan or type a part…":"Scan or type an LP…"} autoComplete="off" autoCapitalize="characters" enterKeyHint="go"
      style={{width:"100%",boxSizing:"border-box",minHeight:48,padding:"0 12px",fontSize:16,borderRadius:8,border:"1.5px solid #c9d6e2",fontFamily:"monospace"}}/>
    <div style={{display:"flex",gap:8,minWidth:0}}>
      <button onClick={()=>setCam(v=>!v)} style={{flex:1,minWidth:0,minHeight:48,borderRadius:8,border:"1.5px solid #1c2b3a",background:cam?"#1c2b3a":"#fff",color:cam?"#fff":"#1c2b3a",fontSize:16,fontWeight:700}}>{cam?"✕ Close camera":"📷 Scan with camera"}</button>
      <button onClick={()=>{ const v=!sound; setSound(v); try{ localStorage.setItem(SOUND_PREF,v?"1":"0"); }catch(_){} if(v){ scanAudio(); setTimeout(()=>scanTone("good"),30); } }}
        aria-label={sound?"Sounds on":"Sounds off"} title={sound?"Sounds on (tap to mute)":"Sounds off"} style={{flex:"0 0 52px",minHeight:48,borderRadius:8,border:"1.5px solid #c9d6e2",background:"#fff",fontSize:20}}>{sound?"🔊":"🔇"}</button>
    </div>
    {cam&&<CameraScanner onScan={onScan} onClose={()=>setCam(false)} hint={openId?"Hold on a part label. Move away and back to scan again.":"Point at the license plate or box label."}/>}
    {scanMsg&&<div style={{padding:"10px 12px",borderRadius:8,fontSize:15,fontWeight:700,boxSizing:"border-box",overflowWrap:"anywhere",background:scanMsg.ok?"#f1faf4":"#fff0f2",color:scanMsg.ok?"#1a6b42":"#b00020",border:`1.5px solid ${scanMsg.ok?"#7ecfa4":"#f5a0ae"}`}}>{scanMsg.text}</div>}
  </div>;

  const top=<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
    <div style={{fontWeight:900,fontSize:18}}>ChlorTainer <span style={{fontSize:11,color:"#a35d00",letterSpacing:1.5}}>FABRICATOR</span></div>
    <button onClick={onSignOut} style={{padding:"6px 12px",borderRadius:8,border:"1px solid #9DC3E6",background:"#fff",fontSize:13}}>Sign out</button>
  </div>;

  if(openId&&lp&&lp.id===openId){
    const items=lp.items||[]; const done=items.filter(i=>i.checked).length;
    const groups=[]; items.forEach(it=>{ const g=(it.list||"Items"); let x=groups.find(a=>a.g===g); if(!x){x={g,rows:[]};groups.push(x);} x.rows.push(it); });
    return <div key={"lp:"+lp.id} style={wrap} translate="no">
      {top}
      <button onClick={()=>{setOpenId(null);setLp(null);loadList();}} style={{padding:"6px 12px",borderRadius:8,border:"1px solid #9DC3E6",background:"#fff",fontSize:14,marginBottom:10}}>← All shipments</button>
      <h2 style={{margin:"0 0 4px"}}>{lp.id}</h2>
      <div style={{fontSize:14,color:"#445"}}>{`${lp.destination||""}${lp.po_number?` · Customer PO ${lp.po_number}`:""}`}</div>
      <div style={{background:"#eef2f6",borderRadius:8,height:14,overflow:"hidden",marginTop:12}}><div style={{width:`${items.length?Math.round(done/items.length*100):0}%`,background:"#2e9d5b",height:"100%"}}/></div>
      <div style={{fontSize:14,margin:"6px 0 10px",fontWeight:700}}>{`${done} of ${items.length} checked · ${lp.status}`}</div>
      {scanBar}
      {lpAtFabricator(lp.status)&&<button onClick={()=>setLpStatus("Shipped")} disabled={busy==="status"} style={{width:"100%",minHeight:48,marginBottom:14,borderRadius:10,border:"none",background:"#1c2b3a",color:"#fff",fontSize:16,fontWeight:800}}>🚚 Mark Shipped to Customer</button>}
      {lp.status==="Shipped"&&<div style={{display:"flex",gap:10,alignItems:"center",marginBottom:14,padding:"10px 12px",borderRadius:10,background:"#eef2f6",fontSize:14}}>🚚 Shipped to the customer<button onClick={()=>setLpStatus("Sent to Fabricator")} disabled={busy==="status"} style={{marginLeft:"auto",padding:"6px 12px",borderRadius:8,border:"1px solid #9DC3E6",background:"#fff",fontSize:13}}>Undo</button></div>}
      {lp.status==="Delivered"&&<div style={{marginBottom:14,padding:"10px 12px",borderRadius:10,background:"#f1faf4",fontSize:14,color:"#2e7d4f"}}>✓ Delivered to the customer</div>}
      {err&&<p style={{color:"#b00020"}}>{err}</p>}
      {groups.map(g=><div key={g.g} style={{marginBottom:18}}>
        <div style={{fontWeight:800,fontSize:15,margin:"6px 0",textTransform:"uppercase",letterSpacing:.5}}>{g.g}</div>
        {g.rows.map(it=>{
          const open=it.issue&&!it.issue.resolved_at;
          return <div key={it.key} style={{marginBottom:10,padding:12,border:`2px solid ${open?"#d9534f":it.checked?"#2e9d5b":"#c9d6e2"}`,borderRadius:10,background:open?"#fff5f5":it.checked?"#f1faf4":"#fff"}}>
            <button onClick={()=>toggle(it)} disabled={busy===it.key} style={{display:"flex",gap:12,alignItems:"flex-start",width:"100%",textAlign:"left",background:"none",border:"none",padding:0,cursor:"pointer",font:"inherit",color:"inherit"}}>
              <span style={{fontSize:28,lineHeight:"28px"}}>{it.checked?"✅":"⬜"}</span>
              <span style={{flex:1}}>
                <span style={{display:"block",fontWeight:700,fontSize:16}}>{it.qty} × {it.description||it.partId}</span>
                <span style={{display:"block",fontSize:12,color:"#667",fontFamily:"monospace"}}>{it.partId}{it.box&&it.box!==it.list?` · ${it.box}`:""}</span>
                {it.source==="direct"&&<span style={{display:"block",fontSize:13,color:"#a35d00",marginTop:2}}>🚚 Comes direct from {it.supplier||"the supplier"}{it.supplier_po?` (PO ${it.supplier_po})`:""}. Check it when it arrives.</span>}
                {it.source==="fabricator"&&<span style={{display:"block",fontSize:13,color:"#1D4E89",marginTop:2}}>🏭 From fabricator stock{it.from_fab&&it.from_fab===user?.app_metadata?.fabricator_id?" (your stock)":" (another fabricator's stock)"}. Check it when it's with the vessel.</span>}
                {it.checked&&it.checked_by&&<span style={{display:"block",fontSize:12,color:"#2e7d4f",marginTop:2}}>Checked by {it.checked_by}</span>}
              </span>
            </button>
            {it.issue&&<div style={{marginTop:8,fontSize:13,color:it.issue.resolved_at?"#2e7d4f":"#b00020"}}>
              ⚠ {issueLabel(it.issue.type)}{it.issue.note?`: ${it.issue.note}`:""}{it.issue.resolved_at?" — resolved by TGO":""}
              <PhotoThumbs paths={it.issue.photos}/>
            </div>}
            <button onClick={()=>setFlagFor(it)} style={{marginTop:8,padding:"6px 12px",borderRadius:8,border:"1px solid #d9a0a0",background:"#fff",fontSize:13,color:"#b00020"}}>{it.issue?"Edit problem":"⚠ Report a problem"}</button>
          </div>;
        })}
      </div>)}
      <button onClick={()=>loadLp(lp.id)} style={{padding:"10px 16px",fontSize:15,borderRadius:8,border:"1px solid #9DC3E6",background:"#fff"}}>↻ Refresh</button>
      {flagFor&&<FlagSheet lpId={lp.id} line={flagFor} onClose={()=>setFlagFor(null)} onSaved={async()=>{setFlagFor(null);await loadLp(lp.id);}}/>}
    </div>;
  }

  return <div key="list" style={wrap} translate="no">
    {top}
    <h2 style={{margin:"0 0 10px"}}>Your shipments</h2>
    {scanBar}
    {err&&<p style={{color:"#b00020"}}>{err}</p>}
    {!list?<div>Loading…</div>:list.length===0?<div style={{color:"#667"}}>No shipments are assigned to your company right now.</div>:
      list.map(l=><button key={l.id} onClick={()=>openShipment(l.id)} disabled={!!opening} style={{display:"block",width:"100%",textAlign:"left",marginBottom:10,padding:14,border:`2px solid ${opening===l.id?"#1c2b3a":"#c9d6e2"}`,borderRadius:10,background:"#fff",cursor:"pointer",font:"inherit",color:"inherit",opacity:opening&&opening!==l.id?.6:1}}>
        <div style={{fontWeight:800,fontSize:16}}>{l.id}{opening===l.id&&<span style={{fontWeight:400,fontSize:13,color:"#667"}}> · Opening…</span>}</div>
        <div style={{fontSize:13,color:"#445"}}>{`${l.destination||""}${l.po_number?` · PO ${l.po_number}`:""}`}</div>
        <div style={{fontSize:13,marginTop:4,fontWeight:700}}>{`${l.status} · ${l.checked} of ${l.total} checked`}{l.issues>0?<span style={{color:"#b00020"}}>{` · ⚠ ${l.issues} problem${l.issues>1?"s":""}`}</span>:null}</div>
      </button>)}
    <div style={{fontSize:12,color:"#889",marginTop:16}}>Signed in as {user?.email}</div>
  </div>;
}

function FlagSheet({ lpId, line, onClose, onSaved }) {
  const cur=line.issue||{};
  const [type,setType]=useState(cur.type||"missing");
  const [note,setNote]=useState(cur.note||"");
  const [photos,setPhotos]=useState(cur.photos||[]);
  const [busy,setBusy]=useState(false);
  const [err,setErr]=useState("");
  async function addPhoto(e){
    const f=e.target.files?.[0]; e.target.value="";
    if(!f) return;
    if(photos.length>=6){ setErr("Up to 6 photos."); return; }
    setBusy(true); setErr("");
    try{
      const blob=await shrinkImage(f);
      const path=`${lpId}/${Date.now()}-${Math.random().toString(36).slice(2,8)}.jpg`;
      const {error}=await _sb.storage.from("lp-photos").upload(path,blob,{contentType:"image/jpeg"});
      if(error) throw error;
      setPhotos(p=>[...p,path]);
    }catch(x){ setErr("Photo upload failed: "+(x.message||x)); }
    setBusy(false);
  }
  async function save(clear){
    setBusy(true); setErr("");
    const {data,error}=await _sb.rpc("fab_set_issue",{p_lp:lpId,p_key:line.key,p_type:clear?"":type,p_note:clear?"":note,p_photos:clear?[]:photos});
    setBusy(false);
    if(error||!data){ setErr(error?.message||"Could not save."); return; }
    onSaved();
  }
  const btn=a=>({padding:"10px 14px",borderRadius:8,border:`2px solid ${a?"#b00020":"#c9d6e2"}`,background:a?"#fff5f5":"#fff",fontSize:15,fontWeight:700});
  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,.45)",display:"flex",alignItems:"flex-end",justifyContent:"center",zIndex:50}}>
    <div style={{background:"#fff",width:"100%",maxWidth:640,borderRadius:"14px 14px 0 0",padding:16,maxHeight:"90vh",overflow:"auto"}}>
      <div style={{fontWeight:800,fontSize:17}}>Report a problem</div>
      <div style={{fontSize:13,color:"#445",marginBottom:10}}>{line.qty} × {line.description||line.partId}</div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:10}}>{ISSUE_TYPES.map(([k,l])=><button key={k} onClick={()=>setType(k)} style={btn(type===k)}>{l}</button>)}</div>
      <textarea value={note} onChange={e=>setNote(e.target.value)} maxLength={500} rows={3} placeholder="What is wrong? (optional)" style={{width:"100%",boxSizing:"border-box",fontSize:16,padding:10,border:"1.5px solid #9DC3E6",borderRadius:8}}/>
      <PhotoThumbs paths={photos}/>
      <label style={{display:"inline-block",marginTop:10,padding:"10px 14px",borderRadius:8,border:"1.5px solid #9DC3E6",background:"#eef6ff",fontSize:15,fontWeight:700}}>
        📷 {busy?"Working…":"Add photo"}
        <input type="file" accept="image/*" capture="environment" onChange={addPhoto} disabled={busy} style={{display:"none"}}/>
      </label>
      {err&&<div style={{color:"#b00020",marginTop:8,fontSize:13}}>{err}</div>}
      <div style={{display:"flex",gap:8,marginTop:14,flexWrap:"wrap"}}>
        <button onClick={()=>save(false)} disabled={busy} style={{...btn(true),flex:1}}>Save problem</button>
        {line.issue&&<button onClick={()=>save(true)} disabled={busy} style={btn(false)}>Clear</button>}
        <button onClick={onClose} disabled={busy} style={btn(false)}>Cancel</button>
      </div>
    </div>
  </div>;
}

export default function App() {
  return <AppMain/>;
}
function AppMain() {
  const [config,setConfig]=useState(()=>loadConfig());
  const [user,setUser]=useState(null);

  if (!config) {
    return <SetupScreen onConnected={async()=>{
      const cfg=loadConfig();
      await initSB(cfg.url,cfg.key);
      setConfig(cfg);
    }}/>;
  }

  return <SupabaseLoader config={config} user={user} setUser={setUser} onDisconnect={()=>{clearConfig();setConfig(null);}}/>;
}

function SupabaseLoader({ config, user, setUser, onDisconnect }) {
  const [ready,setReady]=useState(false);
  const [err,setErr]=useState(null);

  useEffect(()=>{
    initSB(config.url,config.key).then(sb=>{
      // Check for existing session
      sb.auth.getSession().then(({data:{session}})=>{
        if(session?.user){ setCurrentUser(session.user); setUser(session.user); }
        setReady(true);
      });
    }).catch(e=>setErr(e.message));
  },[]);

  async function handleSignOut(){
    await _sb.auth.signOut();
    setCurrentUser(null);
    setUser(null);
  }

  if (err) return <div style={{padding:40,textAlign:"center",color:C.red}}>❌ Failed to connect: {err}<br/><button onClick={onDisconnect} style={{marginTop:16,padding:"8px 16px",cursor:"pointer"}}>Reconnect</button></div>;
  if (!ready) return <Spinner text="Connecting to Supabase…"/>;
  if (!user) return <LoginScreen onLogin={u=>{ setCurrentUser(u); setUser(u); }}/>;
  if (user?.app_metadata?.role==="fabricator") return <FabricatorAppSafe user={user} onSignOut={handleSignOut}/>;
  return <MainApp user={user} onSignOut={handleSignOut}/>;
}
