import { invoke } from "@tauri-apps/api/core";

export type ModelInfo = { name: string; size_gb: number; capabilities: string[]; vision: boolean };
export type Settings = { model: string; think: boolean; hotkey: string; capture_hotkey: string; timeout_s: number; num_ctx: number };
export type Health = {
  ollama: { state: "running" | "not_running" | "not_installed"; version?: string; detail?: string };
  hardware: {
    cpu: string;
    logical_cpus: number;
    ram_total_gb: number;
    ram_available_gb: number;
    gpus: { name: string; dedicated_gb: number | null }[];
    free_gb_data: number | null;
    free_gb_models: number | null;
  };
  models: ModelInfo[];
  model: string | null;
  model_reason: string;
  gpu_share: number | null;
  settings: Settings;
};
export type SolveResult = {
  answer: string;
  model: string;
  seconds: number;
  first_token_seconds: number | null;
  tokens: number;
  tokens_per_second: number | null;
  done_reason: string | null;
  gpu_share: number | null;
  cancelled?: boolean;
  sources?: Source[];
  cited?: string[];
  invalid_citations?: string[];
  retrieval?: "all" | "search" | "beginning";
};
export type Solution = { id: number; question: string; context: string; answer: string; model: string; source: string; created_at: string };
/** A screen capture held in memory only. image_png is base64, scaled for the model. */
export type Capture = { source: string; width: number; height: number; image_png: string; text: string; line_count: number; warnings: string[] };
export type BackendEvent = { event: "solve" | "council"; stream_id: string; kind: string; text: string };

export const call = <T>(method: string, params: object = {}) => invoke<T>("backend_call", { method, params });

export type Doc = {
  id: number;
  title: string;
  kind: "pdf" | "image";
  page_count: number;
  size: number;
  created_at: string;
  ocr_pages?: number;
  empty_pages?: number;
};
export type PageData = { page_no: number; text: string; method: "text" | "ocr" | "none"; mime: string; image: string; doc: Doc };
export type PageHit = { doc_id: number; title: string; page_no: number; snippet: string };
export type Note = {
  id?: number;
  title: string;
  body: string;
  subject: string;
  course: string;
  tags: string;
  doc_id: number | null;
  page_no: number | null;
  doc_title?: string | null;
  updated_at?: string;
};
export type Facets = { subjects: string[]; courses: string[]; tags: string[] };
export type Source = { label: string; doc_id: number; title: string; page: number };
export type DocQuestion = { doc_id: number; title: string; first: number | null; last: number | null; question: string };
export type ImportResult = {
  file: string;
  doc_id: number | null;
  title: string;
  duplicate: boolean;
  pages: number;
  ocr_pages: number;
  ocr_empty: number;
  error: string | null;
};

/** Hand a page to the workspace window. localStorage is shared by both windows of the app. */
export const OPEN_PAGE_KEY = "lsa-open-page";
export function requestOpenPage(doc_id: number, page: number) {
  try {
    localStorage.setItem(OPEN_PAGE_KEY, JSON.stringify({ doc_id, page, at: Date.now() }));
  } catch {
    /* the workspace still opens, on its first document */
  }
  return invoke("open_workspace");
}

export function scopeLabel(q: { first: number | null; last: number | null }): string {
  if (q.first == null) return "whole document";
  return q.first === q.last ? `page ${q.first}` : `pages ${q.first}–${q.last}`;
}

export type CouncilCheck = { name: string; status: "ran" | "unavailable" | "skipped" | "failed"; detail: string };
export type CouncilExpert = { role: string; answer: string; final: string | null; note: string };
export type CouncilResult = {
  experts: CouncilExpert[];
  checks: CouncilCheck[];
  verdict: string | null;
  agree: boolean | null;
  confidence: "High" | "Medium" | "Low";
  confidence_reason: string;
  comparison: { detail: string; method: string };
  seconds: number;
  cancelled?: boolean;
};
