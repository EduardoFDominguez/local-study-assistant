import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import { call, type Health } from "./backend";
import { CAPTURE_EVENT, Solve, type CaptureRequest } from "./Solve";
import { THEME_ICON, useTheme } from "./theme";
import { History } from "./History";
import { SettingsPanel } from "./SettingsPanel";
import { readPref, writePref } from "./prefs";

const HEADER_HEIGHT = 44;
const DEFAULT_HEIGHT = 760;

// Serialises hotkey (re)registration so React StrictMode's double effect can't race itself.
let hotkeyQueue: Promise<void> = Promise.resolve();

async function showSidebar() {
  const w = getCurrentWindow();
  await w.show();
  await w.setFocus();
}

async function toggleVisible() {
  if (await getCurrentWindow().isVisible()) await getCurrentWindow().hide();
  else await showSidebar();
}

export function requestCapture(req: CaptureRequest) {
  window.dispatchEvent(new CustomEvent<CaptureRequest>(CAPTURE_EVENT, { detail: req }));
}

const icons = {
  history: "M12 7v5l3 2M3.5 12a8.5 8.5 0 1 0 2.5-6M3 4v4h4",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  workspace: "M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z",
  back: "M15 18l-6-6 6-6",
  pin: "M9 3h6l-1 6 3 3H7l3-3zM12 12v9",
  collapse: "M6 15l6-6 6 6",
  expand: "M6 9l6 6 6-6",
  hide: "M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
};

export function Icon({ d, size = 16 }: { d: string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

type View = "solve" | "history" | "settings";

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState("");
  const [view, setView] = useState<View>("solve");
  const [pinned, setPinned] = useState(() => readPref("pinned", true));
  const [dock, setDock] = useState(() => readPref("dock", true));
  const [collapsed, setCollapsed] = useState(false);
  const [hotkeyError, setHotkeyError] = useState("");
  const expandedHeight = useRef(DEFAULT_HEIGHT);
  const [theme, toggleTheme] = useTheme();

  const refresh = useCallback(async () => {
    setHealthError("");
    try {
      setHealth(await call<Health>("health"));
    } catch (e) {
      setHealthError(String(e));
    }
  }, []);

  useEffect(() => {
    refresh();
    const w = getCurrentWindow();
    w.setAlwaysOnTop(readPref("pinned", true));
    // The saved size may be the collapsed strip if the app was closed while collapsed.
    if (window.innerHeight < 120) w.setSize(new LogicalSize(window.innerWidth, DEFAULT_HEIGHT));
  }, [refresh]);

  // The edge buttons live in their own small window and talk to the sidebar through events.
  useEffect(() => {
    invoke("show_dock", { show: dock }).catch(() => {});
  }, [dock]);
  useEffect(() => {
    const un = listen<{ action: "page" | "crop" | "toggle" }>("dock-action", async ({ payload }) => {
      if (payload.action === "toggle") return toggleVisible();
      setView("solve");
      requestCapture({ kind: payload.action === "page" ? "window" : "region", fromDock: true });
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  const hotkey = health?.settings.hotkey;
  const captureHotkey = health?.settings.capture_hotkey;
  useEffect(() => {
    if (!hotkey) return;
    hotkeyQueue = hotkeyQueue.then(async () => {
      await unregisterAll().catch(() => {});
      const failed: string[] = [];
      const keys: [string | undefined, () => void][] = [
        [hotkey, toggleVisible],
        [captureHotkey, () => (setView("solve"), requestCapture({ kind: "region", fromDock: false }))],
      ];
      for (const [key, action] of keys) {
        if (!key) continue;
        try {
          await register(key, (e) => {
            if (e.state === "Pressed") action();
          });
        } catch (e) {
          failed.push(`${key} (${e})`);
        }
      }
      setHotkeyError(failed.length ? `Could not register the hotkey ${failed.join(", ")}. Choose another in Settings.` : "");
    });
  }, [hotkey, captureHotkey]);

  async function togglePin() {
    const next = !pinned;
    await getCurrentWindow().setAlwaysOnTop(next);
    setPinned(next);
    writePref("pinned", next);
  }

  function changeDock(next: boolean) {
    setDock(next);
    writePref("dock", next);
  }

  async function toggleCollapse() {
    const w = getCurrentWindow();
    if (collapsed) {
      await w.setSize(new LogicalSize(window.innerWidth, expandedHeight.current));
    } else {
      expandedHeight.current = Math.max(window.innerHeight, 200);
      await w.setSize(new LogicalSize(window.innerWidth, HEADER_HEIGHT));
    }
    setCollapsed(!collapsed);
  }

  const ready = health?.ollama.state === "running" && !!health.model;
  let status = { text: "Checking…", tone: "muted" };
  if (healthError) status = { text: "Backend error", tone: "bad" };
  else if (health && health.ollama.state !== "running") status = { text: "Ollama is off", tone: "bad" };
  else if (health && !health.model) status = { text: "No model", tone: "warn" };
  else if (health?.model) status = { text: health.model, tone: "good" };

  const navButton = (v: View, d: string, label: string) => (
    <button className={`icon-btn ${view === v ? "on" : ""}`} onClick={() => setView(view === v ? "solve" : v)} title={label} aria-label={label} aria-pressed={view === v}>
      <Icon d={d} />
    </button>
  );

  return (
    <div className={`app ${collapsed ? "collapsed" : ""}`}>
      <header className="titlebar" data-tauri-drag-region>
        {view !== "solve" ? (
          <button className="icon-btn" onClick={() => setView("solve")} title="Back to Solve" aria-label="Back to Solve">
            <Icon d={icons.back} />
          </button>
        ) : null}
        <span className="app-name" data-tauri-drag-region>
          {view === "history" ? "History" : view === "settings" ? "Settings" : "Study"}
        </span>
        <span className={`status ${status.tone}`} data-tauri-drag-region title={health?.model ? `${health.model} (${health.model_reason})` : healthError}>
          <span className="dot" data-tauri-drag-region />
          {view === "solve" && status.tone !== "good" ? status.text : ""}
        </span>
        <span className="spacer" data-tauri-drag-region />
        {navButton("history", icons.history, "History")}
        <button className="icon-btn" onClick={() => invoke("open_workspace")} title="Open the workspace (library, notes, backups)" aria-label="Open workspace">
          <Icon d={icons.workspace} />
        </button>
        {navButton("settings", icons.settings, "Settings")}
        <span className="divider" />
        <button className="icon-btn" onClick={toggleTheme} title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} aria-label="Toggle dark mode">
          <Icon d={THEME_ICON[theme]} />
        </button>
        <button className={`icon-btn ${pinned ? "on" : ""}`} onClick={togglePin} title={pinned ? "Unpin: stop staying on top" : "Pin: stay on top of other windows"} aria-pressed={pinned}>
          <Icon d={icons.pin} />
        </button>
        <button className="icon-btn" onClick={toggleCollapse} title={collapsed ? "Expand" : "Collapse to the title bar"}>
          <Icon d={collapsed ? icons.expand : icons.collapse} />
        </button>
        <button className="icon-btn" onClick={() => getCurrentWindow().hide()} title={`Hide (${hotkey ?? "hotkey"} shows it again)`}>
          <Icon d={icons.hide} />
        </button>
        <button className="icon-btn" onClick={() => getCurrentWindow().close()} title="Quit">
          <Icon d={icons.close} />
        </button>
      </header>

      {/* Hidden, not unmounted, while collapsed so the conversation survives. */}
      <div className="body" hidden={collapsed}>
        {hotkeyError && <div className="notice warn">{hotkeyError}</div>}

        {view === "solve" && !ready && (
          <div className="notice bad">
            {healthError && <p>{healthError}</p>}
            {health?.ollama.state === "not_installed" && <p>Ollama is not installed. {health.ollama.detail}</p>}
            {health?.ollama.state === "not_running" && <p>Ollama is installed but not running. {health.ollama.detail}</p>}
            {health?.ollama.state === "running" && !health.model && <p>{health.model_reason}</p>}
            {!health && !healthError && <p>Checking the local backend…</p>}
            <button onClick={refresh}>Retry</button>
          </div>
        )}

        <main className="content">
          {/* Solve stays mounted so switching views keeps the current conversation. */}
          <div hidden={view !== "solve"} className="fill">
            <Solve
              model={ready ? health!.model : null}
              vision={!!health?.models.find((m) => m.name === health.model)?.vision}
              captureHotkey={captureHotkey}
            />
          </div>
          {view === "history" && <History />}
          {view === "settings" && <SettingsPanel health={health} onSaved={refresh} dock={dock} onDockChange={changeDock} />}
        </main>
      </div>
    </div>
  );
}

export { showSidebar };
