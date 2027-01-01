/**
 * Single authoritative application state store.
 * Replaces package-context.js, revision-cycle-store.js, and scattered globals
 * in app.js, revise-view.js, preview-view.js, and revision-history.js.
 */

import {
  canonicalKind,
  isOriginalEntry,
  isApprovedEntry,
  isSessionApproved
} from "./utils.js";
import { readContextStorage, writeContextStorage, getUserScope } from "./storage.js";

const memoryContexts = new Map();

export const store = {
  route: {
    view: "queue", // "queue" | "review" | "revise" | "preview"
    reviewId: "",
    previewKind: "baseline",
    previewRevisionId: ""
  },
  queue: {
    tab: "pending"
  },
  workspace: {
    reviewId: "",
    packageId: "",
    session: null,
    baseline: null,
    entries: [],
    lastDraft: null,
    latestRevisionId: "",
    historyLoadedForKey: "",
    historyOpen: false,
    expandedIds: new Set()
  },
  revise: {
    draft: null,
    activeEditKey: null,
    loadedSourceKind: "baseline",
    loadedRevisionId: "",
    draftWarning: "",
    draftNoticeDismissed: false,
    sectionNotesOpen: false,
    sectionNotesText: "",
    baseNotes: "",
    pendingPayload: null,
    submitInFlight: false,
    // Cached per-state computation (eliminates 6x clone / 10x computeTotals per paint)
    lastCalc: null,
    lastDiff: null,
    dirty: false
  },
  preview: {
    session: null,
    meta: {
      reviewId: "",
      kind: "baseline",
      revisionId: "",
      sourceLabel: "",
      timestamp: "",
      notes: ""
    },
    expandedIds: new Set()
  },
  // Used when navigating from Preview or Review History directly into Revise
  reviseEntryHandoff: null, // { reviewId, kind: "baseline"|"draft"|"revised"|"approved", revisionId }
  activeRequestController: null,
  routeSeq: 0
};

function makeCtxKey(reviewId, packageId = "") {
  return `${getUserScope()}:${String(reviewId || "").trim()}::${String(packageId || "").trim()}`;
}

function defaultContext(reviewId, packageId = "") {
  return {
    reviewId: String(reviewId || "").trim(),
    packageId: String(packageId || "").trim(),
    activeSnapshot: { kind: "baseline", id: "" },
    workingSnapshot: { kind: "baseline", id: "" },
    updatedAt: new Date().toISOString()
  };
}

export function getPackageContext(reviewId, packageId = "") {
  const key = makeCtxKey(reviewId, packageId);
  if (memoryContexts.has(key)) return memoryContexts.get(key);
  const persisted = readContextStorage(reviewId, packageId);
  const ctx = persisted
    ? {
        ...defaultContext(reviewId, packageId),
        ...persisted,
        activeSnapshot: {
          kind: canonicalKind(persisted.activeSnapshot?.kind),
          id: String(persisted.activeSnapshot?.id || "").trim()
        },
        workingSnapshot: {
          kind: canonicalKind(persisted.workingSnapshot?.kind),
          id: String(persisted.workingSnapshot?.id || "").trim()
        }
      }
    : defaultContext(reviewId, packageId);
  memoryContexts.set(key, ctx);
  return ctx;
}

function saveContext(ctx) {
  const next = {
    ...ctx,
    reviewId: String(ctx.reviewId || "").trim(),
    packageId: String(ctx.packageId || "").trim(),
    activeSnapshot: {
      kind: canonicalKind(ctx.activeSnapshot?.kind),
      id: String(ctx.activeSnapshot?.id || "").trim()
    },
    workingSnapshot: {
      kind: canonicalKind(ctx.workingSnapshot?.kind),
      id: String(ctx.workingSnapshot?.id || "").trim()
    },
    updatedAt: new Date().toISOString()
  };
  memoryContexts.set(makeCtxKey(next.reviewId, next.packageId), next);
  writeContextStorage(next);
  return next;
}

export function deriveActiveSnapshot(entries, session = null, preferredRevisionId = "") {
  const submitted = (Array.isArray(entries) ? entries : []).filter(e => e && !isOriginalEntry(e));
  const sessionApproved = isSessionApproved(session);

  if (submitted.length > 0) {
    const pref = String(preferredRevisionId || "").trim().toLowerCase();
    const chosen = pref
      ? (submitted.find(e => String(e.revisionId || "").trim().toLowerCase() === pref) || submitted[0])
      : submitted[0];
    return {
      kind: (sessionApproved || isApprovedEntry(chosen)) ? "approved" : "revised",
      id: String(chosen.revisionId || "").trim()
    };
  }

  return {
    kind: sessionApproved ? "approved" : "baseline",
    id: ""
  };
}

export function syncActiveSnapshot(reviewId, packageId, entries, session = null, preferredRevisionId = "") {
  const ctx = getPackageContext(reviewId, packageId);
  const derived = deriveActiveSnapshot(entries, session, preferredRevisionId);
  ctx.activeSnapshot = derived;
  if (!ctx.workingSnapshot?.kind) {
    ctx.workingSnapshot = { ...derived };
  }
  return saveContext(ctx);
}

export function setWorkingSnapshot(reviewId, packageId, kind, id = "") {
  const ctx = getPackageContext(reviewId, packageId);
  const k = canonicalKind(kind);
  ctx.workingSnapshot = {
    kind: k,
    id: k === "baseline" ? "" : String(id || "").trim()
  };
  return saveContext(ctx);
}

export function clearWorkingSnapshotToActive(reviewId, packageId = "") {
  const ctx = getPackageContext(reviewId, packageId);
  ctx.workingSnapshot = { ...ctx.activeSnapshot };
  return saveContext(ctx);
}

export function invalidateHistoryCache() {
  store.workspace.historyLoadedForKey = "";
}

export function resetWorkspaceState() {
  store.workspace.reviewId = "";
  store.workspace.packageId = "";
  store.workspace.session = null;
  store.workspace.baseline = null;
  store.workspace.entries = [];
  store.workspace.lastDraft = null;
  store.workspace.latestRevisionId = "";
  store.workspace.historyLoadedForKey = "";
  store.workspace.historyOpen = false;
  store.workspace.expandedIds.clear();
  resetReviseState();
}

export function resetReviseState() {
  store.revise.draft = null;
  store.revise.activeEditKey = null;
  store.revise.loadedSourceKind = "baseline";
  store.revise.loadedRevisionId = "";
  store.revise.draftWarning = "";
  store.revise.draftNoticeDismissed = false;
  store.revise.sectionNotesOpen = false;
  store.revise.sectionNotesText = "";
  store.revise.baseNotes = "";
  store.revise.pendingPayload = null;
  store.revise.submitInFlight = false;
  store.revise.lastCalc = null;
  store.revise.lastDiff = null;
  store.revise.dirty = false;
}

export function clearAllUserState() {
  memoryContexts.clear();
  resetWorkspaceState();
  store.preview.session = null;
  store.preview.expandedIds.clear();
  store.reviseEntryHandoff = null;
  store.queue.tab = "pending";
}

export function setReviseEntryHandoff(reviewId, kind = "baseline", revisionId = "") {
  const k = canonicalKind(kind);
  store.reviseEntryHandoff = {
    reviewId: String(reviewId || "").trim(),
    kind: k,
    revisionId: k === "baseline" ? "" : String(revisionId || "").trim()
  };
}

export function consumeReviseEntryHandoff(reviewId = "") {
  const h = store.reviseEntryHandoff;
  if (!h) return null;
  if (reviewId && h.reviewId && h.reviewId !== String(reviewId).trim()) {
    return null;
  }
  store.reviseEntryHandoff = null;
  return h;
}

export function beginRouteRequest() {
  if (store.activeRequestController) {
    try {
      store.activeRequestController.abort();
    } catch {}
  }
  const controller = new AbortController();
  store.activeRequestController = controller;
  store.routeSeq += 1;
  return { seq: store.routeSeq, signal: controller.signal };
}

export function isCurrentRouteSeq(seq) {
  return seq === store.routeSeq;
}

/**
 * Pure badge derivation for Revision History rows.
 */
export function deriveHistoryBadges({ latestSubmittedId, hasSubmitted, previewKind, previewRevisionId }, row) {
  const badges = [];
  if (!row || typeof row !== "object") return badges;
  const pKind = previewKind ? canonicalKind(previewKind) : "";

  if (row.role === "baseline") {
    badges.push({ text: hasSubmitted ? "Locked" : "Active", tone: hasSubmitted ? "muted" : "teal" });
    if (pKind === "baseline") badges.push({ text: "Viewing", tone: "info" });
    return badges;
  }

  if (row.role === "draft") {
    badges.push({ text: "Draft", tone: "gold" });
    if (pKind === "draft") badges.push({ text: "Viewing", tone: "info" });
    return badges;
  }

  const rowId = String(row.revisionId || "").trim().toLowerCase();
  if (hasSubmitted && rowId && rowId === String(latestSubmittedId || "").trim().toLowerCase()) {
    badges.push({ text: "Active", tone: "teal" });
  }
  if (pKind && previewRevisionId && rowId && rowId === String(previewRevisionId).trim().toLowerCase()) {
    badges.push({ text: "Viewing", tone: "info" });
  }
  return badges;
}
