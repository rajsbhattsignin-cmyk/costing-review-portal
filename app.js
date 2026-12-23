let currentTab = "pending";
let activeSession = null;
let expandedProductIds = new Set();
let activeRecognizer = null;
let activeMicBtn = null;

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
  if (typeof revisePreviewSnapshot !== "undefined" && revisePreviewSnapshot) return false;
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

function formatEstimateHeaderSubtitle(session, prefix) {
  const parts = [];
  if (session?.projectAddress) parts.push(String(session.projectAddress).trim());
  if (session?.gcName) {
    const gcText = typeof parseGcList === "function"
      ? parseGcList(session.gcName).join(", ")
      : String(session.gcName).trim();
    if (gcText) parts.push(`GC: ${gcText}`);
  }
  const meta = parts.join(" • ");
  return meta ? `${prefix} • ${meta}` : prefix;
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

  if (mode === "revise" && session) {
    if (titleEl) titleEl.textContent = `Project Review Portal / Estimates / Revise: ${session.projectName || session.reviewId}`;
    if (subtitleEl) subtitleEl.textContent = formatEstimateHeaderSubtitle(session, "Drafting changes");
    if (btnEl) btnEl.title = blocked ? "Finish or discard open modal/draft before returning to Estimates" : "Back to Estimates";
    document.title = `Revise: ${session.projectName || session.reviewId} — Project Review Portal`;
    return;
  }

  if (mode === "review" && session) {
    if (titleEl) titleEl.textContent = `Project Review Portal / Estimates / ${session.projectName || session.reviewId}`;
    if (subtitleEl) subtitleEl.textContent = formatEstimateHeaderSubtitle(session, "Estimate Review");
    if (btnEl) btnEl.title = blocked ? "Close open modal before returning to Estimates" : "Back to Estimates";
    document.title = `${session.projectName || session.reviewId} — Project Review Portal`;
    return;
  }

  if (titleEl) titleEl.textContent = "Project Review Portal / Estimates";
  if (subtitleEl) subtitleEl.textContent = mode === "auth" ? "Sign in required" : "Estimates Queue • Tap to open";
  if (btnEl) btnEl.title = "Project Review Portal — Estimates";
  document.title = "Project Review Portal";
}

function handleHeaderBreadcrumbClick() {
  if (hasOpenModal()) {
    showToast("Close the open modal first.", true);
    return;
  }
  if (hasUnsavedReviseDraft()) {
    if (typeof openCancelReviseModal === "function") {
      openCancelReviseModal();
    } else {
      showToast("Save or discard unsaved revise changes first.", true);
    }
    return;
  }
  if ((location.hash || "#/queue") !== "#/queue") {
    location.hash = "#/queue";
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

  let slot = document.getElementById("reviseTopbarActions");
  const hash = location.hash || "#/queue";
  const inRevise = hash.startsWith("#/revise/");

  if (!inRevise) {
    if (slot) slot.remove();
    return;
  }

  if (!slot) {
    slot = document.createElement("div");
    slot.id = "reviseTopbarActions";
    slot.style.display = "flex";
    slot.style.alignItems = "center";
    slot.style.gap = "6px";
    slot.style.flexShrink = "0";
    topbar.insertBefore(slot, topbar.firstChild);
  }

  slot.innerHTML = `<button type="button" class="btn btn-ghost" onclick="handleHeaderBreadcrumbClick()">← Back</button>`;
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

async function renderQueue() {
  activeSession = null;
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

async function renderReview(reviewId, reloadFromServer = true) {
  const root = document.getElementById("viewRoot");
  const footer = document.getElementById("reviewFooter");
  if (!root) return;

  if (footer) {
    footer.style.display = "flex";
    const revBtn = footer.querySelector(".btn-revise");
    if (revBtn) revBtn.style.display = "none";
  }
  syncHeaderBreadcrumb("review", activeSession);
  syncReviseTopbarActions();

  if (reloadFromServer || !activeSession || activeSession.reviewId !== reviewId) {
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

  syncHeaderBreadcrumb("review", activeSession);
  const calc = computeTotals(activeSession, activeSession.marginPercent);
  root.innerHTML = buildReviewHtml(activeSession, calc, expandedProductIds);
  requestAnimationFrame(() => {
    syncStickyMarginState();
    syncMobileTopbarVisibility();
  });
}

function openApproveModal() {
  if (!activeSession) return;
  const modal = document.getElementById("approveModal");
  const input = document.getElementById("approveNotesInput");
  const statusEl = document.getElementById("stt-approve");
  const marginNoteEl = document.getElementById("approveMarginNote");
  const marginInput = document.getElementById("marginInput");
  const previewMargin = marginInput ? marginInput.value : activeSession.marginPercent;
  const calc = computeTotals(activeSession, previewMargin);

  if (marginNoteEl) {
    marginNoteEl.textContent = `Note: Any changes made to Margin % here (${calc.marginPct}%, preview sales ${fmtMoney(calc.totalSales)}) are strictly for reviewing and value-engineering the totals—they are NOT applied to the underlying costing.`;
  }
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
    await renderRevise(activeSession.reviewId);
  } catch (err) {
    await renderRevise(activeSession.reviewId);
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
  const parts = hash.split("/").filter(Boolean);
  if (parts[0] === "revise" && parts[1]) {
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