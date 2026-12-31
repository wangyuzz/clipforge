import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createPersistentStorage } from "./persistent-storage";
import type { TemplateResolution } from "@/lib/inspiration-templates";

export type StartDraftMode = "upload" | "topic" | "link";
export type StartDraftForm = "auto" | "presenter" | "drama" | "montage";
export type StartDraftDuration = "auto" | 15 | 20 | 30 | 45 | 60 | 90;

export interface StartDraft {
  mode: StartDraftMode;
  genMode: "free" | "ai";
  form: StartDraftForm;
  targetDuration: StartDraftDuration;
  presenterId: string;
  productName: string;
  sellingPoints: string;
  topic: string;
  link: string;
  /** Durable image URLs (/api/files/templates/... or /examples/...) that survive navigation */
  imageUrls: string[];
}

export interface RemixActiveJob {
  taskId: string;
  projectId: string;
  model: string;
  provider: string;
  startedAt: number;
}

export interface RemixDraft {
  /** string = user-selected/uploaded URL; null = explicitly cleared; absent = template default */
  slotImages: Record<string, string | null>;
  resolution?: TemplateResolution;
  durationSec?: number;
  productName: string;
  sellingPoints: string;
  customPrompt: string;
  customRefVideoUrl?: string;
  result?: { url: string; projectId: string } | null;
  activeJob?: RemixActiveJob | null;
  updatedAt: number;
}

export const DEFAULT_START_DRAFT: StartDraft = {
  mode: "topic",
  genMode: "ai",
  form: "auto",
  targetDuration: "auto",
  presenterId: "",
  productName: "",
  sellingPoints: "",
  topic: "",
  link: "",
  imageUrls: [],
};

const MAX_REMIX_DRAFTS = 40;
const MAX_DISMISSED_RECENT = 200;

interface DraftState {
  startDraft: StartDraft;
  remixDrafts: Record<string, RemixDraft>;
  activeRemixTemplateId: string | null;
  dismissedRecentTaskIds: string[];

  patchStartDraft: (patch: Partial<StartDraft>) => void;
  resetStartDraft: () => void;
  patchRemixDraft: (
    templateId: string,
    patch: Partial<Omit<RemixDraft, "slotImages" | "updatedAt">> & {
      slotImages?: Record<string, string | null>;
    },
  ) => void;
  resetRemixDraft: (templateId: string) => void;
  clearProjectRemixRefs: (projectId: string) => void;
  setActiveRemixTemplateId: (templateId: string | null) => void;
  dismissRecentTasks: (ids: string[]) => void;
}

function emptyRemixDraft(): RemixDraft {
  return {
    slotImages: {},
    productName: "",
    sellingPoints: "",
    customPrompt: "",
    updatedAt: Date.now(),
  };
}

function pruneRemixDrafts(drafts: Record<string, RemixDraft>): Record<string, RemixDraft> {
  const entries = Object.entries(drafts);
  if (entries.length <= MAX_REMIX_DRAFTS) return drafts;
  entries.sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0));
  return Object.fromEntries(entries.slice(0, MAX_REMIX_DRAFTS));
}

export const useDraftStore = create<DraftState>()(
  persist(
    (set) => ({
      startDraft: { ...DEFAULT_START_DRAFT },
      remixDrafts: {},
      activeRemixTemplateId: null,
      dismissedRecentTaskIds: [],

      patchStartDraft: (patch) =>
        set((state) => ({
          startDraft: { ...state.startDraft, ...patch },
        })),

      resetStartDraft: () =>
        set((state) => ({
          startDraft: {
            ...DEFAULT_START_DRAFT,
            mode: state.startDraft.mode,
            genMode: state.startDraft.genMode,
          },
        })),

      patchRemixDraft: (templateId, patch) =>
        set((state) => {
          const prev = state.remixDrafts[templateId] ?? emptyRemixDraft();
          const nextDraft: RemixDraft = {
            ...prev,
            ...patch,
            slotImages: patch.slotImages
              ? { ...prev.slotImages, ...patch.slotImages }
              : prev.slotImages,
            updatedAt: Date.now(),
          };
          return {
            remixDrafts: pruneRemixDrafts({
              ...state.remixDrafts,
              [templateId]: nextDraft,
            }),
          };
        }),

      resetRemixDraft: (templateId) =>
        set((state) => {
          if (!(templateId in state.remixDrafts)) return state;
          const next = { ...state.remixDrafts };
          delete next[templateId];
          return { remixDrafts: next };
        }),

      clearProjectRemixRefs: (projectId) =>
        set((state) => {
          if (!projectId) return state;
          let changed = false;
          const next: Record<string, RemixDraft> = {};
          for (const [key, draft] of Object.entries(state.remixDrafts)) {
            const staleResult = draft.result?.projectId === projectId;
            const staleJob = draft.activeJob?.projectId === projectId;
            if (staleResult || staleJob) {
              changed = true;
              next[key] = {
                ...draft,
                ...(staleResult ? { result: null } : {}),
                ...(staleJob ? { activeJob: null } : {}),
              };
            } else {
              next[key] = draft;
            }
          }
          return changed ? { remixDrafts: next } : state;
        }),

      setActiveRemixTemplateId: (templateId) =>
        set({ activeRemixTemplateId: templateId }),

      dismissRecentTasks: (ids) =>
        set((state) => {
          const merged = [...new Set([...ids, ...state.dismissedRecentTaskIds])];
          return {
            dismissedRecentTaskIds: merged.slice(0, MAX_DISMISSED_RECENT),
          };
        }),
    }),
    {
      name: "clipforge-drafts-v1",
      version: 2,
      migrate: (persistedState: unknown, version: number) => {
        if (persistedState && typeof persistedState === "object" && version < 2) {
          const state = persistedState as { startDraft?: Partial<StartDraft> };
          return {
            ...state,
            startDraft: {
              ...DEFAULT_START_DRAFT,
              ...(state.startDraft ?? {}),
              genMode: "ai",
            },
          };
        }
        return persistedState as DraftState;
      },
      storage: createPersistentStorage(),
    },
  ),
);
