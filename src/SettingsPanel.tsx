import { useEffect, useState } from "react";
import { call, type Health, type Settings } from "./backend";
import { readPref, writePref } from "./prefs";

export function SettingsPanel({ health, onSaved, dock, onDockChange }: { health: Health | null; onSaved: () => void; dock: boolean; onDockChange: (v: boolean) => void }) {
  const [autoSolve, setAutoSolve] = useState(() => readPref("autoSolve", true));
  const [form, setForm] = useState<Settings | null>(health?.settings ?? null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    setForm(health?.settings ?? null);
  }, [health]);

  if (!health || !form) return <p className="empty">Settings load once the backend responds.</p>;

  async function save() {
    try {
      await call("settings.set", form!);
      setMessage("Saved.");
      onSaved();
    } catch (e) {
      setMessage(String(e));
    }
  }

  const hw = health.hardware;
  return (
    <div className="settings">
      <label>
        Model
        <select value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })}>
          <option value="">Automatic (based on this computer's RAM)</option>
          {health.models.map((m) => (
            <option key={m.name} value={m.name}>
              {m.name} · {m.size_gb} GB{m.vision ? " · vision" : ""}
            </option>
          ))}
        </select>
      </label>
      <p className="hint">In use: {health.model ?? "none"} ({health.model_reason}). Only models already installed in Ollama are listed; the app never downloads one.</p>

      <label className="check">
        <input type="checkbox" checked={form.think} onChange={(e) => setForm({ ...form, think: e.target.checked })} />
        Let the model think before answering (often more accurate, much slower without a GPU)
      </label>

      <label className="check">
        <input type="checkbox" checked={autoSolve} onChange={(e) => (setAutoSolve(e.target.checked), writePref("autoSolve", e.target.checked))} />
        Solve immediately after a capture (turn off to check the extracted text first)
      </label>

      <label className="check">
        <input type="checkbox" checked={dock} onChange={(e) => onDockChange(e.target.checked)} />
        Show the edge buttons (Solve this page, Crop, open sidebar) on the sidebar's screen
      </label>

      <label>
        Show/hide hotkey
        <input value={form.hotkey} onChange={(e) => setForm({ ...form, hotkey: e.target.value })} placeholder="Ctrl+Shift+Space" />
      </label>

      <label>
        Crop hotkey (starts Crop a question from any app)
        <input value={form.capture_hotkey} onChange={(e) => setForm({ ...form, capture_hotkey: e.target.value })} placeholder="Ctrl+Alt+Q" />
      </label>

      <label>
        Timeout while waiting for the model (seconds)
        <input type="number" min={10} max={3600} value={form.timeout_s} onChange={(e) => setForm({ ...form, timeout_s: Number(e.target.value) })} />
      </label>

      <div className="actions">
        <button className="primary" onClick={save}>
          Save settings
        </button>
        {message && <span className="muted">{message}</span>}
      </div>

      <h3>This computer</h3>
      <dl className="facts">
        <dt>CPU</dt>
        <dd>
          {hw.cpu} ({hw.logical_cpus} threads)
        </dd>
        <dt>RAM</dt>
        <dd>
          {hw.ram_total_gb} GB total, {hw.ram_available_gb} GB free now
        </dd>
        <dt>GPU</dt>
        <dd>{hw.gpus.map((g) => g.name + (g.dedicated_gb ? ` (${g.dedicated_gb} GB)` : "")).join(", ") || "not detected"}</dd>
        <dt>GPU use</dt>
        <dd>{health.gpu_share == null ? "unknown until the model is loaded" : health.gpu_share === 0 ? "none: the model runs on the CPU" : `${Math.round(health.gpu_share * 100)}% of the model is in GPU memory`}</dd>
        <dt>Free disk</dt>
        <dd>
          {hw.free_gb_data ?? "?"} GB (app data), {hw.free_gb_models ?? "?"} GB (Ollama models)
        </dd>
        <dt>Ollama</dt>
        <dd>{health.ollama.version ? `version ${health.ollama.version}` : health.ollama.state}</dd>
      </dl>
    </div>
  );
}
