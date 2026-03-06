import { useState, useEffect, useCallback } from "react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  PieChart, Pie, Cell, ResponsiveContainer, LabelList,
} from "recharts";

const API = "";   // empty = relative URLs via nginx proxy

const C = {
  navy:"#1B2A4A", blue:"#1A6B8A", teal:"#048A81",
  orange:"#E07B39", red:"#C0392B", green:"#27AE60",
  white:"#FFFFFF", dark:"#0F1923", panel:"#161F2E",
  border:"#1E293B", muted:"#64748B", text:"#94A3B8",
};
const PIE_COLORS = [C.teal, C.blue, C.orange, "#6C63FF", "#F9C846", "#EC4899"];

// ── Shared UI atoms ──────────────────────────────────────────
const Badge = ({ label, color, bg }) => (
  <span style={{ background: bg, color, padding: "2px 9px", borderRadius: 3,
    fontWeight: 700, fontSize: 10, border: `1px solid ${color}44` }}>{label}</span>
);

const statusBadge = (s) => {
  const map = {
    OK:          { color: C.green,  bg: "#0A1A0A", label: "✓ OK" },
    WARNING:     { color: C.orange, bg: "#1A1200", label: "⚠ Warning" },
    CRITICAL:    { color: C.red,    bg: "#1A0505", label: "✗ Critical" },
    ok:          { color: C.green,  bg: "#0A1A0A", label: "✓ OK" },
    no_files:    { color: C.orange, bg: "#1A1200", label: "⚠ No Files" },
    not_mounted: { color: C.red,    bg: "#1A0505", label: "✗ Not Mounted" },
    error:       { color: C.red,    bg: "#1A0505", label: "✗ Error" },
  };
  const s2 = map[s] || { color: C.muted, bg: C.panel, label: s };
  return <Badge {...s2} />;
};

const trendColor = (t) =>
  t?.startsWith("Growing") ? C.orange : t?.startsWith("Shrinking") ? C.blue : C.muted;

const KPI = ({ label, value, color, icon, sub }) => (
  <div style={{ background: C.panel, border: `1px solid ${C.border}`,
    borderTop: `3px solid ${color}`, borderRadius: 6, padding: "14px 16px" }}>
    <div style={{ fontSize: 20, marginBottom: 4 }}>{icon}</div>
    <div style={{ fontSize: 26, fontWeight: 800, color, lineHeight: 1 }}>{value}</div>
    {sub && <div style={{ fontSize: 10, color: C.muted, marginTop: 3 }}>{sub}</div>}
    <div style={{ fontSize: 10, color: C.muted, marginTop: 6,
      letterSpacing: "0.1em", textTransform: "uppercase" }}>{label}</div>
  </div>
);

const SectionHeader = ({ title, color = C.teal, action }) => (
  <div style={{ background: "#0A1018", borderLeft: `3px solid ${color}`,
    padding: "10px 16px", fontSize: 11, fontWeight: 700, color,
    letterSpacing: "0.12em", textTransform: "uppercase",
    display: "flex", alignItems: "center", justifyContent: "space-between" }}>
    <span>{title}</span>
    {action}
  </div>
);

const Panel = ({ children, style = {} }) => (
  <div style={{ background: C.panel, border: `1px solid ${C.border}`,
    borderRadius: 6, overflow: "hidden", ...style }}>{children}</div>
);

const TH = ({ children }) => (
  <th style={{ padding: "9px 14px", textAlign: "left", color: C.muted,
    fontWeight: 700, letterSpacing: "0.07em", textTransform: "uppercase",
    fontSize: 10, borderBottom: `1px solid ${C.border}`,
    whiteSpace: "nowrap", background: "#0A1018" }}>{children}</th>
);

const TD = ({ children, style = {} }) => (
  <td style={{ padding: "8px 14px", color: C.text, whiteSpace: "nowrap", ...style }}>
    {children}
  </td>
);

const Btn = ({ children, onClick, color = C.teal, disabled = false, small = false, style = {} }) => (
  <button onClick={onClick} disabled={disabled} style={{
    background: disabled ? "#1E293B" : color, color: C.white,
    border: "none", borderRadius: 4,
    padding: small ? "4px 12px" : "8px 18px",
    cursor: disabled ? "not-allowed" : "pointer",
    fontFamily: "inherit", fontWeight: 700,
    fontSize: small ? 11 : 12, opacity: disabled ? 0.5 : 1,
    transition: "all 0.15s", ...style,
  }}>{children}</button>
);

const Input = ({ label, value, onChange, type = "text", placeholder = "", required = false, hint }) => (
  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
    <label style={{ fontSize: 10, color: C.muted, fontWeight: 700,
      letterSpacing: "0.1em", textTransform: "uppercase" }}>
      {label}{required && <span style={{ color: C.red }}> *</span>}
    </label>
    <input type={type} value={value} onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      style={{ background: "#0A1018", border: `1px solid ${C.border}`, borderRadius: 4,
        padding: "8px 12px", color: C.white, fontFamily: "inherit", fontSize: 12,
        outline: "none", width: "100%" }} />
    {hint && <span style={{ fontSize: 10, color: C.muted }}>{hint}</span>}
  </div>
);

const Select = ({ label, value, onChange, options }) => (
  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
    <label style={{ fontSize: 10, color: C.muted, fontWeight: 700,
      letterSpacing: "0.1em", textTransform: "uppercase" }}>{label}</label>
    <select value={value} onChange={e => onChange(e.target.value)}
      style={{ background: "#0A1018", border: `1px solid ${C.border}`, borderRadius: 4,
        padding: "8px 12px", color: C.white, fontFamily: "inherit", fontSize: 12 }}>
      {options.map(o => <option key={o} value={o}>{o}</option>)}
    </select>
  </div>
);

// ── Share Form Modal ─────────────────────────────────────────
const EMPTY_FORM = { label:"", unc:"", username:"", password:"", domain:"", smb_vers:"3.0" };

function ShareModal({ share, onClose, onSave }) {
  const editing = !!share;
  const [form, setForm] = useState(
    share
      ? { label: share.label, unc: share.unc, username: share.username,
          password: "", domain: share.domain, smb_vers: share.smb_vers }
      : { ...EMPTY_FORM }
  );
  const [saving, setSaving]   = useState(false);
  const [error,  setError]    = useState(null);

  const set = (k) => (v) => setForm(f => ({ ...f, [k]: v }));

  const handleSave = async () => {
    if (!form.label || !form.unc || !form.username) {
      setError("Label, UNC path, and username are required."); return;
    }
    if (!editing && !form.password) {
      setError("Password is required when adding a new share."); return;
    }
    setSaving(true); setError(null);
    try {
      const url    = editing ? `${API}/api/shares/${share.id}` : `${API}/api/shares`;
      const method = editing ? "PUT" : "POST";
      const body   = { ...form };
      if (editing && !body.password) delete body.password;

      const res  = await fetch(url, {
        method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || "Server error"); setSaving(false); return; }
      onSave(data);
    } catch (e) {
      setError(e.message); setSaving(false);
    }
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "#00000088",
      display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
      <div style={{ background: C.panel, border: `1px solid ${C.border}`,
        borderRadius: 8, padding: 28, width: 480, maxWidth: "95vw" }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: C.white, marginBottom: 20,
          borderBottom: `1px solid ${C.border}`, paddingBottom: 12 }}>
          {editing ? "✏ Edit Share" : "➕ Add Windows Share"}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Input label="Label / Friendly Name" value={form.label}
            onChange={set("label")} placeholder="e.g. Production Backups" required />
          <Input label="UNC Path" value={form.unc}
            onChange={set("unc")}
            placeholder="\\\\SERVER\\ShareName  or  //SERVER/ShareName"
            required hint="The path to the shared folder on the Windows server" />
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <Input label="Username" value={form.username}
              onChange={set("username")} placeholder="DOMAIN\\user or user" required />
            <Input label="Password" value={form.password} type="password"
              onChange={set("password")} placeholder={editing ? "(unchanged)" : ""}
              required={!editing} />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <Input label="Domain (optional)" value={form.domain}
              onChange={set("domain")} placeholder="e.g. CORP" />
            <Select label="SMB Version" value={form.smb_vers}
              onChange={set("smb_vers")} options={["3.0","2.1","2.0","1.0"]} />
          </div>
        </div>

        {error && (
          <div style={{ background: "#1A0505", border: `1px solid ${C.red}44`,
            borderRadius: 4, padding: "10px 14px", color: C.red,
            fontSize: 11, marginTop: 16 }}>{error}</div>
        )}

        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 20 }}>
          <Btn onClick={onClose} color="#334155">Cancel</Btn>
          <Btn onClick={handleSave} disabled={saving}>
            {saving ? "Connecting…" : editing ? "Save & Remount" : "Add & Mount"}
          </Btn>
        </div>
      </div>
    </div>
  );
}

// ── Shares Management Tab ────────────────────────────────────
function SharesTab({ shares, onRefresh }) {
  const [showModal, setShowModal]   = useState(false);
  const [editShare, setEditShare]   = useState(null);
  const [actionId,  setActionId]    = useState(null);
  const [feedback,  setFeedback]    = useState({});

  const setMsg = (id, msg, color = C.green) =>
    setFeedback(f => ({ ...f, [id]: { msg, color } }));

  const handleSave = () => { setShowModal(false); setEditShare(null); onRefresh(); };

  const handleDelete = async (s) => {
    if (!window.confirm(`Remove share "${s.label}"?\nThis will unmount it immediately.`)) return;
    setActionId(s.id);
    const res = await fetch(`${API}/api/shares/${s.id}`, { method: "DELETE" });
    setActionId(null);
    if (res.ok) onRefresh();
    else setMsg(s.id, "Delete failed", C.red);
  };

  const handleRemount = async (s) => {
    setActionId(s.id);
    const res  = await fetch(`${API}/api/shares/${s.id}/remount`, { method: "POST" });
    const data = await res.json();
    setActionId(null);
    if (data.mounted) setMsg(s.id, "Remounted successfully");
    else              setMsg(s.id, data.error || "Remount failed", C.red);
    onRefresh();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {(showModal || editShare) && (
        <ShareModal
          share={editShare}
          onClose={() => { setShowModal(false); setEditShare(null); }}
          onSave={handleSave}
        />
      )}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ color: C.muted, fontSize: 12 }}>
          {shares.length === 0
            ? "No shares configured yet. Add a Windows shared folder to get started."
            : `${shares.length} share${shares.length !== 1 ? "s" : ""} configured`}
        </div>
        <Btn onClick={() => { setEditShare(null); setShowModal(true); }}>
          ➕ Add Share
        </Btn>
      </div>

      {shares.length === 0 ? (
        <Panel>
          <div style={{ padding: 48, textAlign: "center", color: C.muted }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>📁</div>
            <div style={{ fontSize: 14, marginBottom: 8, color: C.text }}>No shares added yet</div>
            <div style={{ fontSize: 12, marginBottom: 20 }}>
              Click "Add Share" to connect a Windows shared folder.
            </div>
            <Btn onClick={() => setShowModal(true)}>➕ Add First Share</Btn>
          </div>
        </Panel>
      ) : (
        <Panel>
          <SectionHeader title="Configured Shares" />
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
            <thead><tr>
              {["Label","UNC Path","Username","Domain","SMB","Status","Error","Actions"].map(h =>
                <TH key={h}>{h}</TH>)}
            </tr></thead>
            <tbody>
              {shares.map((s, i) => (
                <tr key={s.id} style={{ borderBottom: `1px solid ${C.border}`,
                  background: i % 2 === 0 ? C.panel : "#12192A" }}>
                  <TD style={{ color: C.white, fontWeight: 700 }}>{s.label}</TD>
                  <TD style={{ color: C.teal, fontFamily: "monospace" }}>{s.unc}</TD>
                  <TD>{s.username}</TD>
                  <TD style={{ color: C.muted }}>{s.domain || "—"}</TD>
                  <TD style={{ color: C.muted }}>{s.smb_vers}</TD>
                  <td style={{ padding: "8px 14px" }}>
                    {s.mounted
                      ? <Badge label="✓ Mounted"   color={C.green}  bg="#0A1A0A" />
                      : <Badge label="✗ Unmounted" color={C.red}    bg="#1A0505" />}
                  </td>
                  <td style={{ padding: "8px 14px", maxWidth: 200, overflow: "hidden",
                    textOverflow: "ellipsis" }}>
                    {s.error
                      ? <span style={{ color: C.red, fontSize: 10 }} title={s.error}>
                          {s.error.length > 40 ? s.error.slice(0, 40) + "…" : s.error}
                        </span>
                      : <span style={{ color: "#334155" }}>—</span>}
                  </td>
                  <td style={{ padding: "8px 14px" }}>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <Btn small onClick={() => setEditShare(s)} color={C.blue}>Edit</Btn>
                      <Btn small onClick={() => handleRemount(s)} color={C.teal}
                        disabled={actionId === s.id}>
                        {actionId === s.id ? "…" : "Remount"}
                      </Btn>
                      <Btn small onClick={() => handleDelete(s)} color={C.red}
                        disabled={actionId === s.id}>Delete</Btn>
                    </div>
                    {feedback[s.id] && (
                      <div style={{ fontSize: 10, color: feedback[s.id].color, marginTop: 4 }}>
                        {feedback[s.id].msg}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}

      <Panel style={{ background: "#0D1A2D", border: `1px solid #1E4A6B` }}>
        <div style={{ padding: "14px 18px", fontSize: 11, color: "#7DD3FC", lineHeight: 1.8 }}>
          <strong style={{ color: C.teal }}>ℹ How mounting works</strong><br />
          When you add a share, the backend container mounts it via CIFS/SMB directly into
          the Linux filesystem. Credentials are stored <strong>encrypted</strong> on disk
          and shares are automatically re-mounted when the container restarts.
          The dashboard only ever reads from shares — it never writes.
        </div>
      </Panel>
    </div>
  );
}

// ── Main App ─────────────────────────────────────────────────
const TABS = ["Dashboard", "Backup Jobs", "Storage", "True Duplicates", "⚙ Shares"];

const INTERVALS = [
  { label: "Off",    value: 0    },
  { label: "5 min",  value: 300  },
  { label: "15 min", value: 900  },
  { label: "30 min", value: 1800 },
  { label: "1 hour", value: 3600 },
];

export default function App() {
  const [tab,        setTab]       = useState(0);
  const [data,       setData]      = useState(null);
  const [shares,     setShares]    = useState([]);
  const [loading,    setLoading]   = useState(false);
  const [error,      setError]     = useState(null);
  const [lastScan,   setLastScan]  = useState(null);
  const [autoSecs,   setAutoSecs]  = useState(0);    // selected interval in seconds (0 = off)
  const [countdown,  setCountdown] = useState(0);    // seconds until next auto-scan

  const fetchShares = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/shares`);
      setShares(await res.json());
    } catch { /* silent */ }
  }, []);

  const runScan = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch(`${API}/api/scan`);
      if (!res.ok) throw new Error(`Server returned ${res.status}`);
      setData(await res.json());
      setLastScan(new Date().toLocaleTimeString());
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, []);

  // Auto-refresh: reset countdown whenever interval changes or a scan completes
  useEffect(() => {
    if (autoSecs === 0) { setCountdown(0); return; }
    setCountdown(autoSecs);
  }, [autoSecs, lastScan]);

  // Countdown tick — triggers scan when it hits 0
  useEffect(() => {
    if (autoSecs === 0 || countdown <= 0) return;
    const t = setTimeout(() => {
      if (countdown === 1) { fetchShares(); runScan(); }
      else setCountdown(c => c - 1);
    }, 1000);
    return () => clearTimeout(t);
  }, [countdown, autoSecs, fetchShares, runScan]);

  const fmtCountdown = (s) => {
    if (s <= 0) return "";
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return m > 0 ? `${m}m ${sec.toString().padStart(2,"0")}s` : `${sec}s`;
  };

  useEffect(() => { fetchShares(); runScan(); }, []);

  // ── Derived ──────────────────────────────────────────────
  const folders    = data?.folders     || [];
  const totals     = data?.totals      || {};
  const crossDupes = data?.cross_dupes || [];
  const cfg        = data?.config      || { stale_warning_days:7, stale_critical_days:14 };

  const allJobs   = folders.flatMap(f => (f.jobs||[]).map(j => ({...j, folder:f.label||f.path})));
  const staleJobs = allJobs.filter(j => j.stale_status!=="OK")
                           .sort((a,b) => b.days_since_backup - a.days_since_backup);

  const barData = folders.filter(f => f.total_jobs > 0).map(f => ({
    name: f.label || f.unc || f.path,
    "Total Jobs":  f.total_jobs,
    "Stale Warn":  f.stale_warning,
    "Stale Crit":  f.stale_critical,
  }));

  const pieData = folders.filter(f => f.total_size_mb > 0).map(f => ({
    name:  f.label || f.unc,
    value: Math.round(f.total_size_mb / 1024 * 10) / 10,
  }));

  const storageData = [...allJobs]
    .sort((a,b) => (b.latest_size_mb+b.retention_size_mb)-(a.latest_size_mb+a.retention_size_mb))
    .slice(0,10).map(j => ({
      name: j.job_name,
      "Latest (MB)":    j.latest_size_mb,
      "Retention (MB)": j.retention_size_mb,
    }));

  const staleDaysData = staleJobs.map(j => ({
    name: j.job_name, days: j.days_since_backup, status: j.stale_status,
  }));

  const allDupes = [
    ...folders.flatMap(f => (f.true_dupes||[]).map(d => ({...d, scope:"within", folder:f.label||f.unc}))),
    ...crossDupes,
  ];

  const LoadingSpinner = () => (
    <div style={{ display:"flex", alignItems:"center", justifyContent:"center",
      height:"60vh", flexDirection:"column", gap:16 }}>
      <div style={{ width:40, height:40, border:`3px solid ${C.border}`,
        borderTop:`3px solid ${C.teal}`, borderRadius:"50%",
        animation:"spin 1s linear infinite" }} />
      <div style={{ color:C.muted, fontSize:13 }}>Scanning shares…</div>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
    </div>
  );

  const ErrorBox = () => (
    <div style={{ background:"#1A0505", border:`1px solid ${C.red}44`, borderRadius:6,
      padding:"20px 24px", margin:"40px auto", maxWidth:520, textAlign:"center" }}>
      <div style={{ fontSize:28, marginBottom:8 }}>⚠</div>
      <div style={{ color:C.red, fontWeight:700, marginBottom:8 }}>Could not reach the API</div>
      <div style={{ color:C.muted, fontSize:12, marginBottom:16 }}>{error}</div>
      <Btn onClick={runScan}>Retry</Btn>
    </div>
  );

  return (
    <div style={{ fontFamily:"'IBM Plex Mono',monospace", background:C.dark,
      minHeight:"100vh", color:"#CBD5E1" }}>

      {/* Header */}
      <div style={{ background:C.navy, borderBottom:`3px solid ${C.teal}`,
        padding:"0 28px", display:"flex", alignItems:"center", height:54, gap:16 }}>
        <div style={{ display:"flex", alignItems:"center", gap:10 }}>
          <div style={{ width:8, height:8, borderRadius:"50%", background:C.teal,
            boxShadow:`0 0 8px ${C.teal}` }} />
          <span style={{ color:C.white, fontWeight:700, fontSize:12,
            letterSpacing:"0.15em", textTransform:"uppercase" }}>
            VBK Backup Monitor
          </span>
        </div>
        <div style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:12 }}>
          {/* Last scan time */}
          {lastScan && (
            <span style={{ fontSize:10, color:C.muted }}>Last scan: {lastScan}</span>
          )}

          {/* Countdown pill — shows when auto-refresh is active */}
          {autoSecs > 0 && countdown > 0 && (
            <div style={{ display:"flex", alignItems:"center", gap:6,
              background:"#0A1018", border:`1px solid ${C.teal}44`,
              borderRadius:20, padding:"3px 10px" }}>
              <div style={{ width:6, height:6, borderRadius:"50%",
                background:C.teal, animation:"pulse 1.5s ease-in-out infinite" }} />
              <span style={{ fontSize:10, color:C.teal, fontWeight:700 }}>
                Next scan in {fmtCountdown(countdown)}
              </span>
            </div>
          )}

          {/* Auto-refresh interval selector */}
          <div style={{ display:"flex", alignItems:"center", gap:6 }}>
            <span style={{ fontSize:10, color:C.muted, whiteSpace:"nowrap" }}>Auto-refresh:</span>
            <div style={{ display:"flex", gap:2 }}>
              {INTERVALS.map(iv => (
                <button key={iv.value} onClick={() => setAutoSecs(iv.value)} style={{
                  background: autoSecs===iv.value ? C.teal : "#1E293B",
                  color: autoSecs===iv.value ? C.white : C.muted,
                  border:"none", borderRadius:3, padding:"3px 9px",
                  cursor:"pointer", fontSize:10, fontWeight:700,
                  fontFamily:"inherit", transition:"all 0.15s",
                }}>{iv.label}</button>
              ))}
            </div>
          </div>

          {/* Manual rescan button */}
          <Btn onClick={() => { fetchShares(); runScan(); }} disabled={loading} small>
            {loading ? "Scanning…" : "↻ Rescan"}
          </Btn>
        </div>
      </div>

      {/* Pulse animation */}
      <style>{`@keyframes pulse{0%,100%{opacity:1}50%{opacity:0.4}}`}</style>

      {/* Tabs */}
      <div style={{ background:"#121A27", borderBottom:`1px solid ${C.border}`,
        display:"flex", padding:"0 28px", gap:2 }}>
        {TABS.map((t,i) => (
          <button key={t} onClick={() => setTab(i)} style={{
            background:"transparent", color:tab===i?C.white:C.muted,
            border:"none", borderBottom:tab===i?`2px solid ${C.teal}`:"2px solid transparent",
            padding:"10px 20px", cursor:"pointer", fontSize:11, fontWeight:700,
            fontFamily:"inherit", letterSpacing:"0.08em", textTransform:"uppercase",
          }}>
            {t}
            {t==="True Duplicates" && allDupes.length>0 &&
              <span style={{ marginLeft:6, background:C.red, color:C.white,
                borderRadius:10, padding:"1px 6px", fontSize:9 }}>{allDupes.length}</span>}
            {t==="Backup Jobs" && staleJobs.length>0 &&
              <span style={{ marginLeft:6, background:C.orange, color:C.white,
                borderRadius:10, padding:"1px 6px", fontSize:9 }}>{staleJobs.length}</span>}
            {t==="⚙ Shares" && shares.filter(s=>!s.mounted).length>0 &&
              <span style={{ marginLeft:6, background:C.red, color:C.white,
                borderRadius:10, padding:"1px 6px", fontSize:9 }}>
                {shares.filter(s=>!s.mounted).length}
              </span>}
          </button>
        ))}
      </div>

      <div style={{ padding:"24px 28px" }}>

        {/* ── Shares Management ── */}
        {tab===4 && <SharesTab shares={shares} onRefresh={() => { fetchShares(); runScan(); }} />}

        {/* ── Loading / Error ── */}
        {tab!==4 && loading && !data && <LoadingSpinner />}
        {tab!==4 && error   && !data && <ErrorBox />}

        {tab!==4 && data && <>

          {/* No shares configured notice */}
          {shares.length===0 && (
            <div style={{ background:"#1A1200", border:`1px solid ${C.orange}44`,
              borderRadius:6, padding:"12px 18px", marginBottom:20, fontSize:12,
              color:C.orange, display:"flex", alignItems:"center", gap:12 }}>
              ⚠ No shares configured.
              <button onClick={()=>setTab(4)} style={{ background:"none", border:`1px solid ${C.orange}`,
                color:C.orange, borderRadius:4, padding:"3px 10px", cursor:"pointer",
                fontFamily:"inherit", fontSize:11, fontWeight:700 }}>
                Add a Share →
              </button>
            </div>
          )}

          {/* ════ DASHBOARD ════ */}
          {tab===0 && <>
            <div style={{ display:"grid", gridTemplateColumns:"repeat(6,1fr)", gap:12, marginBottom:24 }}>
              <KPI label="Shares"          value={totals.shares_mounted+"/"+totals.shares_configured} color={C.teal}   icon="📁" sub="mounted / configured"/>
              <KPI label="Backup Jobs"     value={totals.total_jobs}    color={C.blue}   icon="🖥"  sub={`${totals.total_files} files`}/>
              <KPI label="Total Storage"   value={`${totals.total_size_gb} GB`}          color={C.blue}   icon="💾"/>
              <KPI label="Reclaimable"     value={`${totals.total_retention_gb} GB`}     color={C.orange} icon="♻"   sub="retention copies"/>
              <KPI label="Stale (Warning)" value={totals.stale_warning} color={C.orange} icon="⚠"  sub={`≥${cfg.stale_warning_days}d`}/>
              <KPI label="Stale (Critical)"value={totals.stale_critical}color={C.red}    icon="🚨" sub={`≥${cfg.stale_critical_days}d`}/>
            </div>

            <div style={{ display:"grid", gridTemplateColumns:"3fr 2fr", gap:18, marginBottom:24 }}>
              <Panel>
                <SectionHeader title="Job Health per Share" />
                <div style={{ padding:16 }}>
                  <ResponsiveContainer width="100%" height={200}>
                    <BarChart data={barData} margin={{ left:-10, right:10 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={C.border}/>
                      <XAxis dataKey="name" tick={{ fill:C.muted, fontSize:9 }}/>
                      <YAxis tick={{ fill:C.muted, fontSize:9 }} allowDecimals={false}/>
                      <Tooltip contentStyle={{ background:C.dark, border:`1px solid ${C.border}`, fontSize:11, fontFamily:"inherit" }}/>
                      <Legend wrapperStyle={{ fontSize:10 }}/>
                      <Bar dataKey="Total Jobs"  fill={C.teal}   radius={[2,2,0,0]}/>
                      <Bar dataKey="Stale Warn"  fill={C.orange} radius={[2,2,0,0]}/>
                      <Bar dataKey="Stale Crit"  fill={C.red}    radius={[2,2,0,0]}/>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Panel>
              <Panel>
                <SectionHeader title="Storage Distribution (GB)" />
                <div style={{ padding:16 }}>
                  <ResponsiveContainer width="100%" height={200}>
                    <PieChart>
                      <Pie data={pieData} cx="50%" cy="50%" outerRadius={75} dataKey="value"
                        label={({name,percent})=>`${name} ${(percent*100).toFixed(0)}%`}
                        labelLine={false} fontSize={8}>
                        {pieData.map((_,i)=><Cell key={i} fill={PIE_COLORS[i%PIE_COLORS.length]}/>)}
                      </Pie>
                      <Tooltip contentStyle={{ background:C.dark, border:`1px solid ${C.border}`, fontSize:11, fontFamily:"inherit" }} formatter={v=>`${v} GB`}/>
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              </Panel>
            </div>

            <Panel>
              <SectionHeader title="Per-Share Summary" />
              <div style={{ overflowX:"auto" }}>
                <table style={{ width:"100%", borderCollapse:"collapse", fontSize:11 }}>
                  <thead><tr>
                    {["Share","UNC","Files","Size (GB)","Jobs","Warn","Crit","Reclaimable","Dupes","Status"].map(h=><TH key={h}>{h}</TH>)}
                  </tr></thead>
                  <tbody>
                    {folders.map((f,i)=>{
                      const retGB = ((f.total_retention_mb||0)/1024).toFixed(2);
                      return (
                        <tr key={i} style={{ borderBottom:`1px solid ${C.border}`, background:i%2===0?C.panel:"#12192A" }}>
                          <TD style={{ color:C.white, fontWeight:700 }}>{f.label}</TD>
                          <TD style={{ color:C.teal, fontFamily:"monospace", fontSize:10 }}>{f.unc}</TD>
                          <TD style={{ color:C.white }}>{f.total_files||"—"}</TD>
                          <TD>{f.total_size_mb?(f.total_size_mb/1024).toFixed(1):"—"}</TD>
                          <TD style={{ color:C.teal, fontWeight:700 }}>{f.total_jobs||"—"}</TD>
                          <td style={{ padding:"8px 14px" }}>{f.stale_warning>0?<Badge label={f.stale_warning} color={C.orange} bg="#1A1200"/>:<span style={{color:"#334155"}}>0</span>}</td>
                          <td style={{ padding:"8px 14px" }}>{f.stale_critical>0?<Badge label={f.stale_critical} color={C.red} bg="#1A0505"/>:<span style={{color:"#334155"}}>0</span>}</td>
                          <TD style={{ color:C.orange }}>{retGB>0?`${retGB} GB`:"—"}</TD>
                          <td style={{ padding:"8px 14px" }}>{f.true_dupe_count>0?<Badge label={f.true_dupe_count} color={C.red} bg="#1A0505"/>:<span style={{color:"#334155"}}>0</span>}</td>
                          <td style={{ padding:"8px 14px" }}>{statusBadge(f.status)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Panel>
          </>}

          {/* ════ BACKUP JOBS ════ */}
          {tab===1 && (
            <div style={{ display:"flex", flexDirection:"column", gap:18 }}>
              {staleJobs.length>0 && (
                <div style={{ background:"#1A0A00", border:`1px solid #4A2A00`, borderRadius:6, padding:"14px 18px" }}>
                  <div style={{ fontSize:11, fontWeight:700, color:C.orange, marginBottom:10, letterSpacing:"0.1em", textTransform:"uppercase" }}>
                    ⚠ {staleJobs.length} Stale Job{staleJobs.length!==1?"s":""} Require Attention
                  </div>
                  <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
                    {staleJobs.map((j,i)=>(
                      <span key={i} style={{ background:j.stale_status==="CRITICAL"?"#1A0505":"#1A1200",
                        color:j.stale_status==="CRITICAL"?C.red:C.orange,
                        padding:"4px 12px", borderRadius:4, fontSize:11,
                        border:`1px solid ${(j.stale_status==="CRITICAL"?C.red:C.orange)}44` }}>
                        {j.job_name} — {j.days_since_backup}d ago
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {staleDaysData.length>0 && (
                <Panel>
                  <SectionHeader title="Days Since Last Backup — Stale Jobs" color={C.orange}/>
                  <div style={{ padding:16 }}>
                    <ResponsiveContainer width="100%" height={Math.max(160, staleDaysData.length*32)}>
                      <BarChart data={staleDaysData} layout="vertical" margin={{ left:100, right:40 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke={C.border}/>
                        <XAxis type="number" tick={{ fill:C.muted, fontSize:10 }}/>
                        <YAxis type="category" dataKey="name" tick={{ fill:C.text, fontSize:10 }} width={100}/>
                        <Tooltip contentStyle={{ background:C.dark, border:`1px solid ${C.border}`, fontSize:11, fontFamily:"inherit" }}/>
                        <Bar dataKey="days" radius={[0,3,3,0]}>
                          {staleDaysData.map((d,i)=><Cell key={i} fill={d.status==="CRITICAL"?C.red:C.orange}/>)}
                          <LabelList dataKey="days" position="right" style={{ fill:C.text, fontSize:10 }} formatter={v=>`${v}d`}/>
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Panel>
              )}
              {folders.filter(f=>f.jobs?.length>0).map((f,fi)=>(
                <Panel key={fi}>
                  <SectionHeader title={`${f.label} — ${f.unc}`}/>
                  <div style={{ overflowX:"auto" }}>
                    <table style={{ width:"100%", borderCollapse:"collapse", fontSize:11 }}>
                      <thead><tr>
                        {["Machine / Job","Latest Backup","Date","Days","Status","Size (MB)","Trend","Versions","Prev Kept","Retention (MB)","Oldest Retained"].map(h=><TH key={h}>{h}</TH>)}
                      </tr></thead>
                      <tbody>
                        {[...(f.jobs||[])].sort((a,b)=>b.days_since_backup-a.days_since_backup).map((j,i)=>(
                          <tr key={i} style={{ borderBottom:`1px solid ${C.border}`, background:i%2===0?C.panel:"#12192A" }}>
                            <TD style={{ fontWeight:600 }}>{j.job_name}</TD>
                            <td style={{ padding:"8px 14px" }}><span style={{ color:C.green, fontWeight:700, fontSize:10 }}>✓ {j.latest_file}</span></td>
                            <TD style={{ color:C.muted }}>{j.latest_date}</TD>
                            <td style={{ padding:"8px 14px" }}>
                              <span style={{ color:j.days_since_backup>=cfg.stale_critical_days?C.red:j.days_since_backup>=cfg.stale_warning_days?C.orange:C.green, fontWeight:j.days_since_backup>=cfg.stale_warning_days?700:400 }}>{j.days_since_backup}d</span>
                            </td>
                            <td style={{ padding:"8px 14px" }}>{statusBadge(j.stale_status)}</td>
                            <TD style={{ color:C.white }}>{j.latest_size_mb?.toLocaleString()}</TD>
                            <TD style={{ color:trendColor(j.size_trend) }}>{j.size_trend}</TD>
                            <TD>{j.total_versions}</TD>
                            <TD style={{ color:C.orange }}>{j.prev_version_count}</TD>
                            <TD style={{ color:C.orange }}>{j.retention_size_mb?.toLocaleString()}</TD>
                            <TD style={{ color:C.muted }}>{j.oldest_retained_date||"—"}</TD>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>
              ))}
            </div>
          )}

          {/* ════ STORAGE ════ */}
          {tab===2 && (
            <div style={{ display:"flex", flexDirection:"column", gap:18 }}>
              <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:14 }}>
                <KPI label="Total Storage"    value={`${totals.total_size_gb} GB`}      color={C.blue}   icon="💾"/>
                <KPI label="Reclaimable"      value={`${totals.total_retention_gb} GB`} color={C.orange} icon="♻"  sub="if retention copies removed"/>
                <KPI label="True Duplicates"  value={allDupes.length}                   color={C.red}    icon="⚠"  sub="identical copies"/>
              </div>
              <Panel>
                <SectionHeader title="Latest vs Retention per Job (MB)" color={C.orange}/>
                <div style={{ padding:16 }}>
                  <ResponsiveContainer width="100%" height={Math.max(220,storageData.length*30)}>
                    <BarChart data={storageData} layout="vertical" margin={{ left:110, right:30 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={C.border}/>
                      <XAxis type="number" tick={{ fill:C.muted, fontSize:9 }}/>
                      <YAxis type="category" dataKey="name" tick={{ fill:C.text, fontSize:10 }} width={110}/>
                      <Tooltip contentStyle={{ background:C.dark, border:`1px solid ${C.border}`, fontSize:11, fontFamily:"inherit" }}/>
                      <Legend wrapperStyle={{ fontSize:10 }}/>
                      <Bar dataKey="Latest (MB)"    stackId="a" fill={C.teal}/>
                      <Bar dataKey="Retention (MB)" stackId="a" fill={C.orange} radius={[0,3,3,0]}/>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Panel>
              <Panel>
                <SectionHeader title="Storage Detail per Job" color={C.orange}/>
                <div style={{ overflowX:"auto" }}>
                  <table style={{ width:"100%", borderCollapse:"collapse", fontSize:11 }}>
                    <thead><tr>
                      {["Machine / Job","Share","Latest (MB)","Prev Versions","Retention (MB)","% Retention","Trend","Oldest Retained","Last Backup"].map(h=><TH key={h}>{h}</TH>)}
                    </tr></thead>
                    <tbody>
                      {[...allJobs].sort((a,b)=>b.retention_size_mb-a.retention_size_mb).map((j,i)=>{
                        const total=j.latest_size_mb+j.retention_size_mb;
                        const pct=total>0?Math.round(j.retention_size_mb/total*100):0;
                        return (
                          <tr key={i} style={{ borderBottom:`1px solid ${C.border}`, background:i%2===0?C.panel:"#12192A" }}>
                            <TD style={{ fontWeight:600 }}>{j.job_name}</TD>
                            <TD style={{ color:C.muted, fontSize:10 }}>{j.folder}</TD>
                            <TD style={{ color:C.white }}>{j.latest_size_mb?.toLocaleString()}</TD>
                            <TD style={{ color:C.orange }}>{j.prev_version_count}</TD>
                            <TD style={{ color:C.orange, fontWeight:700 }}>{j.retention_size_mb?.toLocaleString()}</TD>
                            <td style={{ padding:"8px 14px" }}><span style={{ color:pct>60?C.orange:C.muted, fontWeight:pct>60?700:400 }}>{pct}%</span></td>
                            <TD style={{ color:trendColor(j.size_trend) }}>{j.size_trend}</TD>
                            <TD style={{ color:C.muted }}>{j.oldest_retained_date||"—"}</TD>
                            <TD style={{ color:C.teal }}>{j.latest_date?.split(" ")[0]}</TD>
                          </tr>
                        );
                      })}
                      <tr style={{ borderTop:`2px solid #334155`, background:"#0A1018" }}>
                        <td style={{ padding:"8px 14px", color:C.white, fontWeight:700 }}>TOTAL</td>
                        <td/>
                        <TD style={{ color:C.white, fontWeight:700 }}>{allJobs.reduce((s,j)=>s+(j.latest_size_mb||0),0).toLocaleString()}</TD>
                        <TD style={{ fontWeight:700 }}>{allJobs.reduce((s,j)=>s+j.prev_version_count,0)}</TD>
                        <TD style={{ color:C.orange, fontWeight:700 }}>{allJobs.reduce((s,j)=>s+(j.retention_size_mb||0),0).toLocaleString()}</TD>
                        <td colSpan={4}/>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </Panel>
            </div>
          )}

          {/* ════ TRUE DUPLICATES ════ */}
          {tab===3 && (
            <div style={{ display:"flex", flexDirection:"column", gap:18 }}>
              <div style={{ background:"#1A0505", border:`1px solid #4A1515`, borderRadius:6, padding:"14px 18px", fontSize:12, color:"#FCA5A5", lineHeight:1.8 }}>
                <strong style={{ color:C.red }}>⚠ What is a True Duplicate?</strong><br/>
                Same filename + size + timestamp in more than one location.
                This is <em>not</em> a normal retention copy — it means a backup was physically copied twice.
                Extra copies should be reviewed and removed.
              </div>
              {allDupes.length===0?(
                <div style={{ background:"#0A1A0A", border:`1px solid #1A4A1A`, borderRadius:6,
                  padding:32, textAlign:"center", color:C.green, fontWeight:700, fontSize:14 }}>
                  ✓ No true duplicates detected
                </div>
              ):(
                <Panel>
                  <SectionHeader title={`${allDupes.length} True Duplicate Group${allDupes.length!==1?"s":""}`} color={C.red}/>
                  <div style={{ overflowX:"auto" }}>
                    <table style={{ width:"100%", borderCollapse:"collapse", fontSize:11 }}>
                      <thead><tr>
                        {["Scope","File Name","Size (MB)","Date","Copies","Wasted (MB)","Locations","Action"].map(h=><TH key={h}>{h}</TH>)}
                      </tr></thead>
                      <tbody>
                        {allDupes.map((d,i)=>(
                          <tr key={i} style={{ borderBottom:`1px solid ${C.border}`, background:i%2===0?C.panel:"#12192A" }}>
                            <td style={{ padding:"8px 14px" }}>
                              <Badge label={d.scope==="cross_folder"?"Cross-Share":"Within Share"}
                                color={d.scope==="cross_folder"?C.red:C.orange}
                                bg={d.scope==="cross_folder"?"#1A0505":"#1A1200"}/>
                            </td>
                            <TD style={{ color:C.red, fontWeight:700 }}>{d.file_name}</TD>
                            <TD>{d.size_mb?.toLocaleString()}</TD>
                            <TD style={{ color:C.muted }}>{d.file_date}</TD>
                            <TD style={{ color:C.white, fontWeight:700 }}>{d.total_copies}</TD>
                            <TD style={{ color:C.red, fontWeight:700 }}>{d.wasted_mb?.toLocaleString()}</TD>
                            <td style={{ padding:"8px 14px", maxWidth:300 }}>
                              {(d.copies||[]).map((p,ci)=>(
                                <div key={ci} style={{ color:ci===0?C.green:"#475569", fontSize:10,
                                  overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap", maxWidth:280 }} title={p}>
                                  {ci===0?"✓ ":"✗ "}{p}
                                </div>
                              ))}
                            </td>
                            <td style={{ padding:"8px 14px" }}>
                              <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
                                <Badge label="Keep #1"                color={C.green} bg="#0A1A0A"/>
                                <Badge label="Review / Remove others" color={C.red}   bg="#1A0505"/>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>
              )}
            </div>
          )}
        </>}
      </div>
    </div>
  );
}
