import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Box = { x: number; y: number; w: number; h: number };

/** Box from two corner points, in CSS pixels. */
export function boxFrom(a: { x: number; y: number }, b: { x: number; y: number }): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** Convert a CSS-pixel box on the full-window image to image pixels. */
export function toImagePixels(b: Box, scaleX: number, scaleY: number): Box {
  return { x: Math.round(b.x * scaleX), y: Math.round(b.y * scaleY), w: Math.round(b.w * scaleX), h: Math.round(b.h * scaleY) };
}

const done = (rect: Box | null) => invoke("region_done", { rect });

/** Full-screen overlay over a frozen screenshot of one display. */
export function RegionSelect() {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [start, setStart] = useState<{ x: number; y: number } | null>(null);
  const [box, setBox] = useState<Box | null>(null);

  useEffect(() => {
    invoke<string>("region_image").then(setSrc, (e) => setError(String(e)));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") done(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function finish(img: HTMLImageElement) {
    setStart(null);
    if (!box || box.w < 8 || box.h < 8) {
      setBox(null);
      return; // a click, not a drag
    }
    done(toImagePixels(box, img.naturalWidth / img.clientWidth, img.naturalHeight / img.clientHeight));
  }

  return (
    <div
      className="region"
      onContextMenu={(e) => {
        e.preventDefault();
        done(null);
      }}
    >
      {src && (
        <img
          src={src}
          alt="Frozen screenshot of this display"
          draggable={false}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            setStart({ x: e.clientX, y: e.clientY });
            setBox(null);
          }}
          onMouseMove={(e) => start && setBox(boxFrom(start, { x: e.clientX, y: e.clientY }))}
          onMouseUp={(e) => finish(e.currentTarget)}
        />
      )}
      {!src && !error && <p className="region-loading">Preparing the screenshot…</p>}
      {box && <div className="region-box" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
      <div className="region-banner" role="status">
        {error || "Screen capture in progress: drag a box around the question. Esc or right-click cancels."}
        <button onClick={() => done(null)}>Cancel</button>
      </div>
    </div>
  );
}
