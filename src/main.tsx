import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { App } from "./App";
import { RegionSelect } from "./RegionSelect";
import { Workspace } from "./Workspace";
import { Dock } from "./Dock";
import { applyTheme, readTheme } from "./theme";
import "./styles.css";

applyTheme(readTheme()); // before the first paint, so there is no flash of the wrong theme

// The same page serves the sidebar, the region-selection overlay and the workspace.
const label = getCurrentWindow().label;
const view = label === "region" ? <RegionSelect /> : label === "workspace" ? <Workspace /> : label === "dock" ? <Dock /> : <App />;

createRoot(document.getElementById("root")!).render(<StrictMode>{view}</StrictMode>);
