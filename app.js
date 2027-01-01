/**
 * Single application entry point, authoritative router, auth guard,
 * and delegated event dispatcher (replaces preview-route.js & preview-router-bridge.js).
 */

import { escapeHtml, parseGcList, canonicalKind, getPackageToken } from "./utils.js";
import { setAuthFailureHandler } from "./api.js";
import {
  store,
  setReviseEntryHandoff,
  clearWorkingSnapshotToActive
} from "./store.js";
import {
  configureAuthCallbacks,
  isAuthenticated,
  syncAuthUi,
  openLoginModal,
  submitLoginForm,
  logoutAuthSession,
  handleAuthFailure,
  openAdminUsersModal,
  closeAdminUsersModal,
  createAdminUser,
  toggleAdminUserActive,
  resetAdminUserPin
} from "./auth.js";
import { renderQueue, handleDeleteQueueReview } from "./queue-view.js";
import {
  renderReview,
  openApproveModal,
  closeApproveModal,
  submitReviewDecision,
  discardSavedDraftFromReview,
  stopVoice,
  toggleVoice
} from "./review-view.js";
import {
  buildPreviewHash,
  parsePreviewHash,
  renderPreview,
  paintPreviewView
} from "./preview-view.js";
import {
  renderRevise,
  paintReviseView,
  selectReviseTarget,
  commitReviseEditor,
  stepReviseMargin,
  updateReviseMarginFromInput,
  updateReviseSummaryDom,
  addReviseProduct,
  removeReviseProduct,
  addReviseAddOn,
  removeReviseAddOn,
  cycleIncExcState,
  saveReviseDraftAction,
  discardSavedDraftInRevise,
  openConfirmRevisionModal,
  confirmAndSubmitRevision,
  openCancelReviseModal,
  discardReviseAndReturn,
  saveReviseAndReturn,
  closeDynamicModals
} from "./revise-view.js";

let toastTimer = null;

function showToast(msg, isError = false) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle("is-error", Boolean(isError));
  el.classList.add("is-open");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("is-open"), 3000);
}

function hasOpenModal() {
  return Boolean(document.querySelector(".modal-backdrop.open"));
}

function formatSubtitle(session) {
  const parts = [];
  if (session?.projectAddress) parts.push(String(session.projectAddress).trim());
  if (session?.gcName) {
    const gcText = parseGcList(session.gcName).join(", ");
    if (gcText) parts.push(gcText);
  }
  return parts.join(" • ");
}

function syncHeaderBreadcrumb(mode = "queue", session = null) {
  const titleEl = document.getElementById("headerTitle");
  const subtitleEl = document.getElementById("modeSubtitle");
  const btnEl = document.getElementById("headerBreadcrumbBtn");
  const blocked = hasOpenModal() || (mode === "revise" && store.revise.dirty);

  if (btnEl) {
    btnEl.setAttribute("aria-disabled", blocked ? "true" : "false");
  }

  if ((mode === "revise" || mode === "review" || mode === "preview") && session) {
    const name = session.projectName || session.reviewId || "";
    const meta = formatSubtitle(session);
    if (titleEl) titleEl.textContent = name ? `← ${name}` : "←";
    if (subtitleEl) {
      subtitleEl.textContent = meta;
      subtitleEl.classList.toggle("is-visible", Boolean(meta));
    }
    if (btnEl) {
      btnEl.title = blocked
        ? "Close open modal or save/discard draft before navigating back"
        : (mode === "revise" || mode === "preview" ? "Back to Review" : "Back to Estimates");
    }
    document.title = name ? `${name} — PROJECT ESTIMATE REVIEW` : "PROJECT ESTIMATE REVIEW";
    return;
  }

  if (titleEl) titleEl.textContent = "PROJECT ESTIMATE REVIEW";
  if (subtitleEl) {
    subtitleEl.textContent = "";
    subtitleEl.classList.remove("is-visible");
  }
  if (btnEl) btnEl.title = "PROJECT ESTIMATE REVIEW";
  document.title = "PROJECT ESTIMATE REVIEW";
}

function handleBreadcrumbClick() {
  if (hasOpenModal()) {
    showToast("Close the open modal first.", true);
    return;
  }
  const { view, reviewId } = store.route;
  if (view === "revise" && reviewId) {
    if (store.revise.dirty) {
      openCancelReviseModal(syncHeaderBreadcrumb);
    } else {
      location.hash = `#/review/${encodeURIComponent(reviewId)}`;
    }
    return;
  }
  if (view === "preview" && reviewId) {
    location.hash = `#/review/${encodeURIComponent(reviewId)}`;
    return;
  }
  if (view === "review") {
    location.hash = "#/queue";
  }
}

async function renderRoute() {
  stopVoice();
  closeApproveModal();
  closeDynamicModals();
  syncAuthUi();

  // Single auth guard covering ALL routes, including #/preview/*
  if (!isAuthenticated()) {
    const root = document.getElementById("viewRoot");
    const footer = document.getElementById("reviewFooter");
    if (footer) footer.classList.add("is-hidden");
    syncHeaderBreadcrumb("auth");
    if (root) {
      root.innerHTML = `<div class="empty-state">Please sign in with your username and 4-digit PIN to view your assigned estimates.</div>`;
    }
    openLoginModal();
    return;
  }

  const hash = (location.hash || "#/queue").replace(/^#/, "");
  const preview = parsePreviewHash(location.hash);
  if (preview) {
    store.route = { view: "preview", reviewId: preview.reviewId, previewKind: preview.kind, previewRevisionId: preview.revisionId };
    await renderPreview(preview.reviewId, preview, { syncHeader: syncHeaderBreadcrumb });
    return;
  }

  const parts = hash.split("?")[0].split("/").filter(Boolean);
  if (parts[0] === "revise" && parts[1]) {
    const reviewId = decodeURIComponent(parts[1]);
    store.route = { view: "revise", reviewId, previewKind: "", previewRevisionId: "" };
    await renderRevise(reviewId, { syncHeader: syncHeaderBreadcrumb });
  } else if (parts[0] === "review" && parts[1]) {
    const reviewId = decodeURIComponent(parts[1]);
    store.route = { view: "review", reviewId, previewKind: "", previewRevisionId: "" };
    await renderReview(reviewId, { reloadFromServer: true, syncHeader: syncHeaderBreadcrumb });
  } else {
    store.route = { view: "queue", reviewId: "", previewKind: "", previewRevisionId: "" };
    await renderQueue({ syncHeader: syncHeaderBreadcrumb, closeApproveModal });
  }
}

function toggleExpandedInSet(set, id) {
  if (set.has(id)) set.delete(id);
  else set.add(id);
}

function toggleAllInSet(set, products) {
  const list = Array.isArray(products) ? products : [];
  const allOpen = list.length > 0 && list.every(p => set.has(p.id));
  set.clear();
  if (!allOpen) list.forEach(p => set.add(p.id));
}

/* ---------- Delegated Event Listeners ---------- */

document.addEventListener("click", async event => {
  // Never toggle parent accordion when clicking inside an active inline editor
  if (event.target.closest('[data-revise-editor="1"]')) return;

  // Don't trigger backdrop close when clicking inside a modal card
  if (event.target.closest("[data-stop-prop='1']") && !event.target.closest("[data-action]")) {
    return;
  }

  const el = event.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action;

  // Backdrop clicks only fire when clicking the backdrop itself
  if (action === "close-dynamic-modal" && el.classList.contains("modal-backdrop") && event.target !== el) {
    return;
  }

  // Stop card click propagation for nested delete button or edit slots
  if (action === "delete-queue-review" || action === "start-revise-editor" || action === "remove-revise-product") {
    event.stopPropagation();
  }
  if (action === "cycle-inc-exc") {
    event.preventDefault();
  }

  const ctx = { showToast, syncHeader: syncHeaderBreadcrumb };

  switch (action) {
    case "header-breadcrumb":
      handleBreadcrumbClick();
      break;
    case "auth-action":
      if (isAuthenticated()) await logoutAuthSession();
      else openLoginModal();
      break;
    case "open-admin-users":
      await openAdminUsersModal();
      break;
    case "close-admin-users":
      closeAdminUsersModal();
      break;
    case "admin-toggle-user":
      await toggleAdminUserActive(el.dataset.username, el.dataset.nextActive === "true");
      break;
    case "admin-reset-pin":
      await resetAdminUserPin(el.dataset.username);
      break;
    case "switch-queue-tab":
      store.queue.tab = el.dataset.tab || "pending";
      await renderQueue({ syncHeader: syncHeaderBreadcrumb, closeApproveModal });
      break;
    case "open-review":
      location.hash = `#/review/${encodeURIComponent(el.dataset.reviewId || "")}`;
      break;
    case "delete-queue-review":
      await handleDeleteQueueReview(
        el.dataset.reviewId,
        el.dataset.ownerId,
        el.dataset.reviewerId,
        { showToast, reloadQueue: () => renderQueue({ syncHeader: syncHeaderBreadcrumb, closeApproveModal }) }
      );
      break;
    case "toggle-review-accordion":
      toggleExpandedInSet(store.workspace.expandedIds, el.dataset.productId);
      await renderReview(store.workspace.reviewId, { reloadFromServer: false, syncHeader: syncHeaderBreadcrumb });
      break;
    case "toggle-all-review-accordions":
      toggleAllInSet(store.workspace.expandedIds, store.workspace.session?.products);
      await renderReview(store.workspace.reviewId, { reloadFromServer: false, syncHeader: syncHeaderBreadcrumb });
      break;
    case "toggle-review-history":
      store.workspace.historyOpen = !store.workspace.historyOpen;
      await renderReview(store.workspace.reviewId, { reloadFromServer: false, syncHeader: syncHeaderBreadcrumb });
      break;
    case "open-revise": {
      const s = store.workspace.session;
      if (!s) break;
      clearWorkingSnapshotToActive(s.reviewId, getPackageToken(s));
      location.hash = `#/revise/${encodeURIComponent(s.reviewId)}`;
      break;
    }
    case "open-approve-modal":
      openApproveModal(syncHeaderBreadcrumb);
      break;
    case "close-approve-modal":
      closeApproveModal(syncHeaderBreadcrumb);
      break;
    case "confirm-approve": {
      const input = document.getElementById("approveNotesInput");
      const notes = input ? input.value : undefined;
      closeApproveModal(syncHeaderBreadcrumb);
      await submitReviewDecision("approved", { ...ctx, approvalNotes: notes });
      break;
    }
    case "reject-review":
      await submitReviewDecision("rejected", ctx);
      break;
    case "review-discard-draft":
      await discardSavedDraftFromReview(ctx);
      break;
    case "history-preview": {
      const revId = store.route.reviewId || store.workspace.reviewId;
      if (revId) location.hash = buildPreviewHash(revId, el.dataset.kind, el.dataset.revisionId);
      break;
    }
    case "history-edit": {
      const revId = store.route.reviewId || store.workspace.reviewId;
      if (!revId) break;
      setReviseEntryHandoff(revId, canonicalKind(el.dataset.kind), el.dataset.revisionId || "");
      location.hash = `#/revise/${encodeURIComponent(revId)}`;
      break;
    }
    case "revise-select-target":
      selectReviseTarget(el.dataset.kind, el.dataset.revisionId || "", syncHeaderBreadcrumb);
      break;
    case "toggle-preview-accordion":
      toggleExpandedInSet(store.preview.expandedIds, el.dataset.productId);
      paintPreviewView();
      break;
    case "toggle-all-preview-accordions":
      toggleAllInSet(store.preview.expandedIds, store.preview.session?.products);
      paintPreviewView();
      break;
    case "preview-back": {
      const id = store.preview.meta.reviewId;
      location.hash = id ? `#/review/${encodeURIComponent(id)}` : "#/queue";
      break;
    }
    case "preview-edit": {
      const { reviewId, kind, revisionId } = store.preview.meta;
      if (!reviewId) break;
      setReviseEntryHandoff(reviewId, kind, revisionId);
      location.hash = `#/revise/${encodeURIComponent(reviewId)}`;
      break;
    }
    case "toggle-revise-history":
      store.workspace.historyOpen = !store.workspace.historyOpen;
      paintReviseView({ syncHeader: syncHeaderBreadcrumb });
      break;
    case "toggle-revise-accordion":
      toggleExpandedInSet(store.workspace.expandedIds, el.dataset.productId);
      paintReviseView({ syncHeader: syncHeaderBreadcrumb });
      break;
    case "toggle-all-revise-accordions":
      toggleAllInSet(store.workspace.expandedIds, store.revise.draft?.products);
      paintReviseView({ syncHeader: syncHeaderBreadcrumb });
      break;
    case "step-revise-margin":
      stepReviseMargin(Number(el.dataset.delta) || 0);
      syncHeaderBreadcrumb("revise", store.revise.draft);
      break;
    case "start-revise-editor":
      store.revise.activeEditKey = el.dataset.editKey || null;
      paintReviseView({ focusEditor: true, syncHeader: syncHeaderBreadcrumb });
      break;
    case "add-revise-product":
      addReviseProduct(syncHeaderBreadcrumb);
      break;
    case "remove-revise-product":
      removeReviseProduct(Number(el.dataset.pIdx), syncHeaderBreadcrumb);
      break;
    case "add-revise-addon":
      addReviseAddOn(Number(el.dataset.pIdx), syncHeaderBreadcrumb);
      break;
    case "remove-revise-addon":
      removeReviseAddOn(Number(el.dataset.pIdx), Number(el.dataset.aIdx), syncHeaderBreadcrumb);
      break;
    case "cycle-inc-exc":
      cycleIncExcState(Number(el.dataset.index), syncHeaderBreadcrumb);
      break;
    case "toggle-inc-exc-notes":
      store.revise.sectionNotesOpen = !store.revise.sectionNotesOpen;
      paintReviseView({ syncHeader: syncHeaderBreadcrumb });
      break;
    case "revise-save-draft":
      await saveReviseDraftAction(ctx);
      break;
    case "revise-discard-draft":
      await discardSavedDraftInRevise(ctx);
      break;
    case "revise-revert-baseline":
      selectReviseTarget("baseline", "", syncHeaderBreadcrumb);
      showToast("Reverted draft back to original baseline.");
      break;
    case "submit-revise-costing":
      openConfirmRevisionModal(syncHeaderBreadcrumb);
      break;
    case "open-cancel-revise":
      openCancelReviseModal(syncHeaderBreadcrumb);
      break;
    case "close-dynamic-modal":
      closeDynamicModals(syncHeaderBreadcrumb);
      break;
    case "confirm-send-revision":
      await confirmAndSubmitRevision(ctx);
      break;
    case "revise-discard-and-exit":
      await discardReviseAndReturn(ctx);
      break;
    case "revise-save-and-exit":
      await saveReviseAndReturn(ctx);
      break;
    case "toggle-voice":
      toggleVoice(el.dataset.textareaId, el.dataset.statusId, el);
      break;
  }
});

// Surgical DOM input handlers (zero focus loss!)
document.addEventListener("input", event => {
  const id = event.target?.id;
  if (store.route.view !== "revise") return;

  if (id === "marginInput") {
    updateReviseMarginFromInput(event.target.value);
    syncHeaderBreadcrumb("revise", store.revise.draft);
  } else if (id === "reviseNotesInput") {
    store.revise.baseNotes = String(event.target.value || "");
    updateReviseSummaryDom();
    syncHeaderBreadcrumb("revise", store.revise.draft);
  } else if (id === "incExcSectionNotesInput") {
    store.revise.sectionNotesText = String(event.target.value || "");
    updateReviseSummaryDom();
    syncHeaderBreadcrumb("revise", store.revise.draft);
  }
});

document.addEventListener("keydown", event => {
  const incLabel = event.target?.closest?.('[data-action="cycle-inc-exc"]');
  if (incLabel && (event.key === " " || event.key === "Enter")) {
    event.preventDefault();
    cycleIncExcState(Number(incLabel.dataset.index), syncHeaderBreadcrumb);
    return;
  }

  const editor = event.target?.closest?.('[data-revise-editor="1"]');
  if (!editor) return;
  if (event.key === "Enter") {
    event.preventDefault();
    editor.blur();
  } else if (event.key === "Escape") {
    event.preventDefault();
    store.revise.activeEditKey = null;
    paintReviseView({ syncHeader: syncHeaderBreadcrumb });
  }
});

document.addEventListener("focusout", event => {
  const editor = event.target?.closest?.('[data-revise-editor="1"]');
  if (!editor) return;
  commitReviseEditor(editor.dataset.editKey, editor.value, syncHeaderBreadcrumb);
});

document.addEventListener("submit", async event => {
  if (event.target?.id === "loginForm") {
    await submitLoginForm(event);
  } else if (event.target?.id === "createUserForm") {
    await createAdminUser(event);
  }
});

/* ---------- Bootstrap ---------- */

setAuthFailureHandler(handleAuthFailure);
configureAuthCallbacks({ showToast, onRender: renderRoute });

function handleRouteChange() {
  renderRoute().catch(err => {
    const root = document.getElementById("viewRoot");
    if (root) {
      root.innerHTML = `<div class="empty-state">Render error: ${escapeHtml(err?.message || "Unknown error")}</div>`;
    }
  });
}

window.addEventListener("hashchange", handleRouteChange);
window.addEventListener("DOMContentLoaded", () => {
  syncAuthUi();
  handleRouteChange();
});
