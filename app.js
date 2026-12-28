let currentTab = "pending";
let activeSession = null;
let expandedProductIds = new Set();
let activeRecognizer = null;
let activeMicBtn = null;
let loadApprovedInReviseMode = false;
let reviseSeedSource = null;
let reviseLoadDraftOnEntry = false;
let reviewHistoryOpen = false;
let reviewHistoryEntries = [];
let reviewLastSavedDraft = null;
let reviewHistoryLoadedId = null;
let reviewLatestRevisionId = "";
let reviewOriginalBaseline = null;

function getAppPackageToken(session) {
  if (!session) return "";
  if (typeof getRevisionHistoryPackageToken === "function") {
    return getRevisionHistoryPackageToken(session);
  }
  if (typeof getRevisePackageToken === "function") {
    return getRevisePackageToken(session);
  }
  return String(session.packageId || session.PackageId || "").trim();
}

function hasOpenModal() {
  return Boolean(
    document.querySelector(".modal-backdrop.open") ||
    document.getElementById("confirmRevisionModal") ||
    document.getElementById("cancelReviseModal")
  );
}

function hasUnsavedReviseDraft() {
  const hash = (location.hash || "#/queue").replace(/^#/, "");
  if (!hash.startsWith("/revise/")) return false;
  if (
    typeof reviseBaseline === "undefined" ||
    typeof reviseDraftSession === "undefined" ||
    typeof buildRevisionDiffSummary !== "function" ||
    typeof hasSaveableRevisionChanges !== "function" ||
    !reviseBaseline ||
    !reviseDraftSession
  ) {
    return false;
  }
  const notes = document.getElementById("reviseNotesInput")?.value || "";
  const diff = buildRevisionDiffSummary(reviseBaseline, reviseDraftSession.products, notes);
  return hasSaveableRevisionChanges(diff, notes);
}

function formatEstimateHeaderSubtitle(session) {
  const parts = [];
  if (session?.projectAddress) parts.push(String(session.projectAddress).trim());
  if (session?.gcName) {
    const gcText = typeof parseGcList === "function"
      ? parseGcList(session.gcName).join(", ")
      : String(session.gcName).trim();
    if (gcText) parts.push(gcText);
  }
  return parts.join(" • ");
}

function syncHeaderBreadcrumb(mode = "queue", session = null) {
  const titleEl = document.getElementById("headerTitle");
  const subtitleEl = document.getElementById("modeSubtitle");
  const btnEl = document.getElementById("headerBreadcrumbBtn");
  const blocked = hasOpenModal() || hasUnsavedReviseDraft();

  if (btnEl) {
    btnEl.setAttribute("aria-disabled", blocked ? "true" : "false");
    btnEl.style.opacity = blocked ? "0.75" : "1";
    btnEl.style.cursor = blocked ? "not-allowed" : "pointer";
  }

  if ((mode === "revise" || mode === "review" || mode === "preview") && session) {
    const name = session.projectName || session.reviewId || "";
    const meta = formatEstimateHeaderSubtitle(session);
    if (titleEl) titleEl.textContent = name ? `← ${name}` : "←";
    if (subtitleEl) {
      subtitleEl.textContent = meta;
      subtitleEl.style.display = meta ? "block" : "none";
    }
    if (btnEl) {
      btnEl.title = blocked
        ? "Close open modal or draft before navigating back"
        : (mode === "revise" || mode === "preview" ? "Back to Review" : "Back to Estimates");
    }
    document.title = name ? `${name} — PROJECT ESTIMATE REVIEW` : "PROJECT ESTIMATE REVIEW";
    return;
  }

  if (titleEl) titleEl.textContent = "PROJECT ESTIMATE REVIEW";
  if (subtitleEl) {
    subtitleEl.textContent = "";
    subtitleEl.style.display = "none";
  }
  if (btnEl) btnEl.title = "PROJECT ESTIMATE REVIEW";
  document.title = "PROJECT ESTIMATE REVIEW";
}

function handleHeaderBreadcrumbClick() {
  if (hasOpenModal()) {
    showToast("Close the open modal first.", true);
    return;
  }

  const hash = (location.hash || "#/queue").replace(/^#/, "");
  const parts = hash.split("?")[0].split("/").filter(Boolean);

  if (parts[0] === "revise" && parts[1]) {
    const reviewId = decodeURIComponent(parts[1]);
    if (hasUnsavedReviseDraft()) {
      if (typeof openCancelReviseModal === "function") {
        openCancelReviseModal();
      } else {
        showToast("Save or discard unsaved revise changes first.", true);
      }
      return;
    }
    location.hash = `#/review/${encodeURIComponent(reviewId)}`;
    return;
  }

  if (parts[0] === "preview" && parts[1]) {
    const reviewId = decodeURIComponent(parts[1]);
    location.hash = `#/review/${encodeURIComponent(reviewId)}`;
    return;
  }

  if (parts[0] === "review") {
    if ((location.hash || "#/queue") !== "#/queue") {
      location.hash = "#/queue";
    }
  }
}

function syncStickyMarginState() {
  const card = document.getElementById("marginTotalsCard");
  if (!card) return;
  card.classList.add("is-stuck");
}

function syncMobileTopbarVisibility() {
  const topbar = document.querySelector(".topbar");
  const totals = document.getElementById("marginTotalsCard");
  if (topbar) topbar.classList.remove("topbar--hidden-mobile");
  if (totals) totals.style.top = "";
}

function syncReviseTopbarActions() {
  const topbar = document.querySelector(".topbar");
  if (!topbar) return;
  const slot = document.getElementById("reviseTopbarActions");
  if (slot) slot.remove();
}

function showToast(msg, isError = false) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.style.background = isError ? "#4a1d1f" : "#164e3a";
  el.style.borderColor = isError ? "#ff7b72" : "#7ce8d5";
  el.style.color = isError ? "#ffb4ae" : "#7ce8d5";
  el.style.display = "block";
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => { el.style.display = "none"; }, 3000);
}

function updateDashboardMath() {
  if (!activeSession) return;
  const input = document.getElementById("marginInput");
  if (!input) return;

  const calc = computeTotals(activeSession, input.value);
  activeSession.marginPercent = calc.marginPct;

  const costEl = document.getElementById("dashCost");
  const profitEl = document.getElementById("dashProfit");
  const salesEl = document.getElementById("dashSales");
  if (costEl) costEl.textContent = fmtMoney(calc.totalCost);
  if (profitEl) profitEl.textContent = fmtMoney(calc.totalProfit);
  if (salesEl) salesEl.textContent = fmtMoney(calc.totalSales);

  calc.productSummaries.forEach(ps => {
    const subCost = document.getElementById(`sub-cost-${ps.productId}`);
    const subProfit = document.getElementById(`sub-profit-${ps.productId}`);
    const subSales = document.getElementById(`sub-sales-${ps.productId}`);
    const parentProfitEl = document.getElementById(`line-profit-parent-${ps.productId}`);
    const parentSalesEl = document.getElementById(`line-sales-parent-${ps.productId}`);

    if (subCost) subCost.textContent = fmtMoney(ps.pCost);
    if (subProfit) subProfit.textContent = fmtMoney(ps.pProfit);
    if (subSales) subSales.textContent = fmtMoney(ps.pSales);
    if (parentProfitEl) parentProfitEl.textContent = fmtMoney(ps.parentProfit);
    if (parentSalesEl) parentSalesEl.textContent = fmtMoney(ps.parentSales);

    ps.addOnLines.forEach(al => {
      const profitEl = document.getElementById(`line-profit-${al.id}`);
      const salesEl = document.getElementById(`line-sales-${al.id}`);
      if (profitEl) profitEl.textContent = fmtMoney(al.profit);
      if (salesEl) salesEl.textContent = fmtMoney(al.sales);
    });
  });
}

function stepMarginInput(delta) {
  const input = document.getElementById("marginInput");
  if (!input) return;
  const current = Number(input.value) || 0;
  const next = Math.min(99, Math.max(0, Math.round((current + delta) * 100) / 100));
  input.value = String(next);
  updateDashboardMath();
}

function toggleAccordion(productId) {
  if (!activeSession) return;
  if (expandedProductIds.has(productId)) expandedProductIds.delete(productId);
  else expandedProductIds.add(productId);
  renderReview(activeSession.reviewId, false);
}

function setAllAccordions(expand) {
  if (!activeSession) return;
  expandedProductIds.clear();
  if (expand) {
    (activeSession.products || []).forEach(p => expandedProductIds.add(p.id));
  }
  renderReview(activeSession.reviewId, false);
}

function toggleAllAccordions() {
  if (!activeSession) return;
  const products = activeSession.products || [];
  const allExpanded = products.length > 0 && products.every(p => expandedProductIds.has(p.id));
  setAllAccordions(!allExpanded);
}

function switchQueueTab(tab) {
  currentTab = tab;
  renderQueue();
}

async function deleteQueueReview(reviewId, ownerEstimatorId = "", assignedReviewerId = "") {
  if (!reviewId) return;
  const ok = window.confirm(`Delete estimate "${reviewId}" and its revision history/draft?`);
  if (!ok) return;

  try {
    const qs = new URLSearchParams({ id: reviewId });
    if (ownerEstimatorId) qs.set("estimatorId", ownerEstimatorId);
    if (assignedReviewerId) qs.set("reviewerId", assignedReviewerId);

    const res = await fetch(`${RELAY_BASE_URL}/api/review?${qs.toString()}`, {
      method: "DELETE",
      headers: typeof authHeaders === "function" ? authHeaders() : {}
    });
    if (res.status === 401 && typeof handleAuthFailure === "function") {
      handleAuthFailure(401);
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Delete failed (${res.status})`);
    showToast("Estimate deleted.");
    await renderQueue();
  } catch (err) {
    showToast(`Delete failed: ${err.message}`, true);
  }
}

function completeRevisionSubmissionToQueue() {
  const pkgId = getAppPackageToken(activeSession);
  if (activeSession?.reviewId && window.PackageContext?.clearWorkingSnapshotToActive) {
    window.PackageContext.clearWorkingSnapshotToActive(activeSession.reviewId, pkgId);
  }
  activeSession = null;
  reviseSeedSource = null;
  reviseLoadDraftOnEntry = false;
  loadApprovedInReviseMode = false;
  reviewHistoryLoadedId = null;
  reviewLatestRevisionId = "";
  reviewOriginalBaseline = null;
  currentTab = "pending";
  if ((location.hash || "") === "#/queue") {
    renderQueue();
  } else {
    location.hash = "#/queue";
  }
}

async function renderQueue() {
  activeSession = null;
  reviseSeedSource = null;
  reviseLoadDraftOnEntry = false;
  reviewHistoryOpen = false;
  reviewHistoryEntries = [];
  reviewLastSavedDraft = null;
  reviewHistoryLoadedId = null;
  reviewLatestRevisionId = "";
  reviewOriginalBaseline = null;
  closeApproveModal();
  const footer = document.getElementById("reviewFooter");
  if (footer) footer.style.display = "none";
  syncHeaderBreadcrumb("queue");
  syncReviseTopbarActions();

  const root = document.getElementById("viewRoot");
  if (!root) return;
  root.innerHTML = `<div class="empty-state">Loading estimates queue...</div>`;

  try {
    const items = await fetchQueue();
    const pending = items.filter(x => x.status === "pending");
    const done = items.filter(x => x.status !== "pending");
    const visible = currentTab === "pending" ? pending : done;
    root.innerHTML = buildQueueHtml(pending, done, visible, currentTab);
    requestAnimationFrame(syncMobileTopbarVisibility);
  } catch (err) {
    root.innerHTML = `<div class="empty-state">Could not load queue: ${escapeHtml(err.message)}</div>`;
  }
}

function isSessionApproved(session) {
  const status = String(session?.status || "").trim().toLowerCase();
  if (status === "approved") return true;
  if (status === "revised") {
    return Boolean(
      session?.wasApproved ||
      session?.previouslyApproved ||
      session?.approvedAt ||
      String(session?.approvalNotes || "").trim()
    );
  }
  return false;
}

function syncReviewFooterState(session) {
  const footer = document.getElementById("reviewFooter");
  if (!footer) return;
  const alreadyApproved = isSessionApproved(session);
  const approveBtn = footer.querySelector(".btn-approve");
  const rejectBtn = footer.querySelector(".btn-reject");

  [approveBtn, rejectBtn].forEach(btn => {
    if (!btn) return;
    btn.disabled = alreadyApproved;
    btn.setAttribute("aria-disabled", alreadyApproved ? "true" : "false");
    btn.classList.toggle("is-disabled", alreadyApproved);
  });
}

function resolveLatestSubmittedEntry(entries, preferredRevisionId = "") {
  const submitted = (Array.isArray(entries) ? entries : []).filter(e => e && !e.isOriginalSubmission);
  if (!submitted.length) return null;
  if (preferredRevisionId) {
    const exact = submitted.find(
      e => String(e.revisionId || "").trim().toLowerCase() === String(preferredRevisionId).trim().toLowerCase()
    );
    if (exact) return exact;
  }
  return submitted[0];
}

function buildDisplaySessionFromLatestRevision(baseSession, latestEntry) {
  if (!baseSession || !latestEntry || !Array.isArray(latestEntry.products) || !latestEntry.products.length) {
    return baseSession;
  }
  const cloned = typeof cloneReviseSession === "function"
    ? cloneReviseSession({ ...baseSession, products: latestEntry.products })
    : { ...baseSession, products: latestEntry.products };

  return {
    ...baseSession,
    products: cloned.products,
    marginPercent: latestEntry.marginPercent ?? baseSession.marginPercent,
    inclusionsExclusions: Array.isArray(latestEntry.inclusionsExclusions) && latestEntry.inclusionsExclusions.length
      ? dedupeInclusionsExclusions(latestEntry.inclusionsExclusions)
      : baseSession.inclusionsExclusions,
    status: isSessionApproved(baseSession) ? "approved" : "revised",
    revisionNotes: String(latestEntry.notes || baseSession.revisionNotes || "").trim(),
    activeRevisionId: String(latestEntry.revisionId || "").trim()
  };
}

function syncReviewHistoryState(session, pkgId, opts = {}) {
  const ctx = window.PackageContext?.syncActiveSnapshot
    ? window.PackageContext.syncActiveSnapshot(
        session.reviewId,
        pkgId,
        reviewHistoryEntries,
        session,
        reviewLatestRevisionId
      )
    : null;

  if (typeof setRevisionHistoryState === "function") {
    const payload = window.PackageContext?.buildRevisionHistoryStorePayload
      ? window.PackageContext.buildRevisionHistoryStorePayload(ctx, {
          open: reviewHistoryOpen,
          entries: reviewHistoryEntries,
          lastDraft: reviewLastSavedDraft,
          baseline: reviewOriginalBaseline,
          packageId: pkgId,
          isEditing: false,
          ...opts
        })
      : {
          open: reviewHistoryOpen,
          entries: reviewHistoryEntries,
          lastDraft: reviewLastSavedDraft,
          baseline: reviewOriginalBaseline,
          packageId: pkgId,
          activeKind: "baseline",
          activeRevisionId: "",
          isEditing: false
        };
    setRevisionHistoryState(payload);
  }
  return ctx;
}

async function ensureReviewHistoryLoaded(session) {
  if (!session || typeof fetchRevisionHistory !== "function") return;
  if (reviewHistoryLoadedId === session.reviewId) return;
  const pkgId = getAppPackageToken(session);
  const historyData = await fetchRevisionHistory(session.reviewId, pkgId);
  reviewHistoryEntries = historyData?.entries || [];
  reviewLastSavedDraft = historyData?.lastDraft || null;
  reviewLatestRevisionId = String(historyData?.latestRevisionId || "").trim();

  const entries = Array.isArray(reviewHistoryEntries) ? reviewHistoryEntries : [];
  const originalEntry = entries.find(e =>
    e && (typeof isOriginalSubmissionEntry === "function"
      ? isOriginalSubmissionEntry(e)
      : Boolean(e.isOriginalSubmission || Number(e.revisionNumber) === 0))
  );
  const localBase = typeof loadOriginalBaselineLocal === "function"
    ? loadOriginalBaselineLocal(session.reviewId, pkgId)
    : null;

  const candidateBaseline =
    originalEntry ||
    historyData?.baseline ||
    historyData?.originalSubmission ||
    localBase ||
    null;

  if (candidateBaseline && historyData?.baseline && originalEntry && historyData.baseline.marginPercent == null) {
    reviewOriginalBaseline = { ...historyData.baseline, marginPercent: originalEntry.marginPercent };
  } else {
    reviewOriginalBaseline = candidateBaseline;
  }

  reviewHistoryLoadedId = session.reviewId;
}

async function toggleReviewHistory() {
  if (!activeSession) return;
  reviewHistoryOpen = !reviewHistoryOpen;
  if (reviewHistoryOpen) {
    try {
      await ensureReviewHistoryLoaded(activeSession);
    } catch {}
  }
  await renderReview(activeSession.reviewId, false);
}

function openReviewHistoryPreview(kind = "received", revisionId = "") {
  if (!activeSession) return;
  if (typeof openHistoryPreviewRoute === "function") {
    openHistoryPreviewRoute(kind, revisionId);
    return;
  }
  if (typeof navigateToPreview === "function") {
    navigateToPreview(activeSession.reviewId, kind, revisionId);
    return;
  }
  const params = new URLSearchParams({ kind: String(kind || "received") });
  if (revisionId && kind !== "received") params.set("rev", String(revisionId));
  location.hash = `#/preview/${encodeURIComponent(activeSession.reviewId)}?${params.toString()}`;
}

function openReviewHistoryInRevise(revisionId = "") {
  if (!activeSession) return;
  const pkgId = getAppPackageToken(activeSession);
  loadApprovedInReviseMode = true;
  reviseLoadDraftOnEntry = false;
  reviseSeedSource = null;
  if (revisionId && Array.isArray(reviewHistoryEntries)) {
    const found = reviewHistoryEntries.find(x => x.revisionId === revisionId);
    if (found) {
      reviseSeedSource = found;
      if (window.PackageContext?.setWorkingSnapshot) {
        const kind = isSessionApproved(found) ? "approved" : "revised";
        window.PackageContext.setWorkingSnapshot(activeSession.reviewId, pkgId, kind, found.revisionId);
      }
    }
  }
  location.hash = `#/revise/${encodeURIComponent(activeSession.reviewId)}`;
}

function openDraftInRevise() {
  if (!activeSession) return;
  const pkgId = getAppPackageToken(activeSession);
  const draftId = String(reviewLastSavedDraft?.draftId || `draft-${activeSession.reviewId}`).trim();
  reviseLoadDraftOnEntry = true;
  reviseSeedSource = null;
  loadApprovedInReviseMode = false;
  if (window.PackageContext?.setWorkingSnapshot) {
    window.PackageContext.setWorkingSnapshot(activeSession.reviewId, pkgId, "draft", draftId);
  }
  location.hash = `#/revise/${encodeURIComponent(activeSession.reviewId)}`;
}

function resumeDraftInRevise() {
  openDraftInRevise();
}

function openHistoryEntryInRevise(revisionId = "") {
  openReviewHistoryInRevise(revisionId);
}

async function discardSavedDraftFromReview() {
  if (!activeSession) return;
  const pkgId = getAppPackageToken(activeSession);
  if (typeof clearLastRevisionDraft === "function") {
    await clearLastRevisionDraft(activeSession);
  }
  reviewLastSavedDraft = null;
  reviewHistoryLoadedId = null;
  if (window.PackageContext?.clearWorkingSnapshotToActive) {
    window.PackageContext.clearWorkingSnapshotToActive(activeSession.reviewId, pkgId);
  }
  showToast("Draft discarded.");
  await renderReview(activeSession.reviewId, false);
}

async function renderReview(reviewId, reloadFromServer = true) {
  const root = document.getElementById("viewRoot");
  const footer = document.getElementById("reviewFooter");
  if (!root) return;

  if (footer) {
    footer.style.display = "flex";
    const revBtn = footer.querySelector(".btn-revise");
    if (revBtn) revBtn.style.display = "inline-flex";
  }
  syncHeaderBreadcrumb("review", activeSession);
  syncReviseTopbarActions();

  if (reloadFromServer || !activeSession || activeSession.reviewId !== reviewId) {
    reviewHistoryLoadedId = null;
    reviewLatestRevisionId = "";
    reviewOriginalBaseline = null;
    root.innerHTML = `<div class="empty-state">Loading estimate review...</div>`;
    try {
      activeSession = await fetchReview(reviewId);
    } catch (err) {
      root.innerHTML = `<div class="empty-state">Could not load estimate: ${escapeHtml(err.message)}</div>`;
      return;
    }
  }

  if (!activeSession) {
    root.innerHTML = `<div class="empty-state">Estimate <strong>${escapeHtml(reviewId)}</strong> not found.</div>`;
    return;
  }

  try {
    await ensureReviewHistoryLoaded(activeSession);
  } catch {}

  const pkgId = getAppPackageToken(activeSession);
  const ctx = syncReviewHistoryState(activeSession, pkgId);
  const latestSubmitted = ctx?.activeSnapshot?.kind !== "baseline"
    ? resolveLatestSubmittedEntry(reviewHistoryEntries, ctx?.activeSnapshot?.id || reviewLatestRevisionId)
    : null;
  const displaySession = buildDisplaySessionFromLatestRevision(activeSession, latestSubmitted);

  syncHeaderBreadcrumb("review", displaySession);
  syncReviewFooterState(displaySession);
  const calc = computeTotals(displaySession, displaySession.marginPercent);
  root.innerHTML = buildReviewHtml(displaySession, calc, expandedProductIds);
  requestAnimationFrame(() => {
    syncStickyMarginState();
    syncMobileTopbarVisibility();
  });
}

function openApproveModal() {
  if (!activeSession || isSessionApproved(activeSession)) return;
  const modal = document.getElementById("approveModal");
  const input = document.getElementById("approveNotesInput");
  const statusEl = document.getElementById("stt-approve");
  if (input) input.value = activeSession.approvalNotes || activeSession.overallComment || "";
  if (statusEl) statusEl.textContent = "Approval notes (optional)";
  if (modal) modal.classList.add("open");
  syncHeaderBreadcrumb(activeSession ? "review" : "queue", activeSession);
}

function closeApproveModal() {
  stopVoice();
  const modal = document.getElementById("approveModal");
  if (modal) modal.classList.remove("open");
  syncHeaderBreadcrumb(activeSession ? "review" : "queue", activeSession);
}

async function confirmApproveSubmission() {
  const input = document.getElementById("approveNotesInput");
  if (activeSession && input) {
    activeSession.approvalNotes = input.value;
    activeSession.overallComment = input.value;
  }
  closeApproveModal();
  await submitReview("approved");
}

async function submitReview(newStatus) {
  if (!activeSession) return;
  if (isSessionApproved(activeSession)) return;
  stopVoice();

  const marginInput = document.getElementById("marginInput");
  if (marginInput) {
    activeSession.marginPercent = Math.min(99, Math.max(0, Number(marginInput.value) || 0));
  }

  activeSession.status = newStatus;
  activeSession.reviewedAt = new Date().toISOString();

  try {
    await postReviewSubmission(activeSession);
    showToast(newStatus === "approved"
      ? "Approved & signal sent to app!"
      : "Rejected & reasons/signal sent to app!");
    await renderReview(activeSession.reviewId, true);
  } catch (err) {
    await renderReview(activeSession.reviewId, false);
    showToast(`Save failed: ${err.message}`, true);
  }
}

function stopVoice() {
  if (activeRecognizer) {
    try { activeRecognizer.stop(); } catch {}
    activeRecognizer = null;
  }
  if (activeMicBtn) {
    activeMicBtn.classList.remove("listening");
    activeMicBtn.textContent = "🎙️ Voice";
    activeMicBtn = null;
  }
}

function toggleVoice(textareaId, statusId, btnEl) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const statusEl = document.getElementById(statusId);
  const ta = document.getElementById(textareaId);

  if (!SR) {
    if (statusEl) statusEl.textContent = "Voice STT not supported in this browser — type manually.";
    return;
  }

  if (activeMicBtn === btnEl) {
    stopVoice();
    if (statusEl) statusEl.textContent = "Stopped listening.";
    return;
  }

  stopVoice();
  const rec = new SR();
  rec.lang = navigator.language || "en-US";
  rec.interimResults = false;

  activeRecognizer = rec;
  activeMicBtn = btnEl;
  btnEl.classList.add("listening");
  btnEl.textContent = "⏹ Stop";
  if (statusEl) statusEl.textContent = "Listening...";

  rec.onresult = (e) => {
    const text = e.results?.[0]?.[0]?.transcript?.trim();
    if (text && ta) {
      ta.value = ta.value ? `${ta.value} ${text}` : text;
      if (statusEl) statusEl.textContent = "Inserted — edit text if needed.";
    }
  };

  rec.onerror = (e) => {
    if (statusEl) statusEl.textContent = `Mic error: ${e.error || "unavailable"}`;
  };

  rec.onend = () => stopVoice();

  try { rec.start(); } catch { stopVoice(); }
}

async function render() {
  stopVoice();
  closeApproveModal();
  if (typeof syncAuthUi === "function") syncAuthUi();
  syncReviseTopbarActions();

  if (typeof isAuthenticated === "function" && !isAuthenticated()) {
    const root = document.getElementById("viewRoot");
    const footer = document.getElementById("reviewFooter");
    if (footer) footer.style.display = "none";
    syncHeaderBreadcrumb("auth");
    if (root) {
      root.innerHTML = `<div class="empty-state">Please sign in with your username and 4-digit PIN to view your assigned estimates.</div>`;
    }
    if (typeof openLoginModal === "function") openLoginModal();
    return;
  }

  const hash = (location.hash || "#/queue").replace(/^#/, "");
  const parsedPreview = typeof parsePreviewHash === "function" ? parsePreviewHash(location.hash) : null;
  if (parsedPreview && typeof renderPreview === "function") {
    await renderPreview(parsedPreview.reviewId, parsedPreview);
    return;
  }

  const parts = hash.split("?")[0].split("/").filter(Boolean);
  if (parts[0] === "preview" && parts[1] && typeof renderPreview === "function") {
    await renderPreview(decodeURIComponent(parts[1]));
  } else if (parts[0] === "revise" && parts[1]) {
    await renderRevise(decodeURIComponent(parts[1]));
  } else if (parts[0] === "review" && parts[1]) {
    await renderReview(decodeURIComponent(parts[1]));
  } else {
    await renderQueue();
  }
}

function handleRouteChange() {
  render().catch(err => {
    const root = document.getElementById("viewRoot");
    if (root) {
      root.innerHTML = `<div class="empty-state">Render error: ${escapeHtml(err.message)}</div>`;
    }
  });
}

window.addEventListener("hashchange", handleRouteChange);
window.addEventListener("load", () => {
  if (typeof syncAuthUi === "function") syncAuthUi();
  handleRouteChange();
});
window.addEventListener("scroll", syncStickyMarginState, { passive: true });
window.addEventListener("scroll", syncMobileTopbarVisibility, { passive: true });
window.addEventListener("resize", syncStickyMarginState, { passive: true });
window.addEventListener("resize", syncMobileTopbarVisibility, { passive: true });