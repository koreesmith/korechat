import { useEffect, useState } from "react";
import { fetchServedPage, runningAssets, watchForUpdate } from "../updateCheck.js";

// A small bar that appears when the server has a newer version than this page.
// It never reloads by itself, so nothing being typed is lost.
export function UpdateBanner({ T }) {
  const [stale, setStale] = useState(false);
  useEffect(() => watchForUpdate({ running: runningAssets(document), fetchPage: fetchServedPage, onStale: () => setStale(true) }), []);
  if (!stale) return null;
  return (
    <div role="status" data-testid="update-banner" style={{
      position: "fixed", left: "50%", transform: "translateX(-50%)", bottom: "calc(16px + env(safe-area-inset-bottom, 0px))", zIndex: 9000,
      display: "flex", alignItems: "center", gap: 12, maxWidth: "calc(100vw - 24px)", padding: "10px 14px", borderRadius: 8,
      background: T.bgPanel || T.bg, border: `1px solid ${T.accent}`, color: T.textBright, boxShadow: "0 4px 16px #0006", fontSize: 14,
    }}>
      <span>A new version of KoreChat is ready.</span>
      <button onClick={() => window.location.reload()} style={{ padding: "6px 12px", borderRadius: 5, fontSize: 13, fontWeight: 700, cursor: "pointer", minHeight: 36,
        background: T.accentBg2, border: `1px solid ${T.accent}`, color: T.accent }}>Reload</button>
      <button aria-label="Dismiss" onClick={() => setStale(false)} style={{ padding: "6px 8px", minHeight: 36, minWidth: 36, background: "none", border: "none", color: T.textFaint, cursor: "pointer", fontSize: 16 }}>×</button>
    </div>
  );
}
