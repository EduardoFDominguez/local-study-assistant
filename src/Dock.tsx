import { useEffect } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";

type Action = "page" | "crop" | "toggle";
const send = (action: Action) => emitTo("sidebar", "dock-action", { action });

/** The edge buttons: a transparent strip on the right edge of the screen. */
export function Dock() {
  useEffect(() => {
    // This window has no background of its own; only the buttons are drawn.
    document.documentElement.classList.add("dock-window");
    invoke("dock_ready").catch(() => {});
  }, []);

  return (
    <div className="dock">
      <button className="dock-btn s" onClick={() => send("page")} title="Solve this page" aria-label="Solve this page">
        S
      </button>
      <button className="dock-btn" onClick={() => send("crop")} title="Crop a question" aria-label="Crop a question">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="6" cy="6" r="3" />
          <circle cx="6" cy="18" r="3" />
          <path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12" />
        </svg>
      </button>
      <button className="dock-tab" onClick={() => send("toggle")} title="Open or hide the study sidebar" aria-label="Open or hide the study sidebar">
        <span className="dock-chevron">‹</span>
        <span className="dock-logo">S</span>
      </button>
    </div>
  );
}
