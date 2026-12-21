let currentTab = "pending";
let activeSession = null;
let expandedProductIds = new Set();
let activeRecognizer = null;
let activeMicBtn = null;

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

  const parts = hash.replace(/^#/, "").split("/").filter(Boolean);
  const reviewId = decodeURIComponent(parts[1] || activeSession?.reviewId || "");

  if (!slot) {
    slot = document.createElement("div");
    slot.id = "reviseTopbarActions";
    slot.style.display = "flex";
    slot.style.alignItems = "center";
    slot.style.gap = "6px";
    slot.style.flexShrink = "0";
    topbar.appendChild(slot);
  }

  slot.innerHTML = `<button type="button" class="btn btn-ghost" onclick="location.hash='#/review/${encodeURIComponent(reviewId)}'">← Back to Review</button>`;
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
  const ok = window.confirm(`Delete review "${reviewId}" and its revision history/draft?`);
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
    showToast("Review deleted.");
    await renderQueue();
  } catch (err) {
    showToast(`Delete failed: ${err.message}`, true);
  }
}

async function renderQueue() {
  activeSession = null;
  closeApproveModal();
  const footer = document.getElementById("reviewFooter");
  const subtitle = document.getElementById("modeSubtitle");
  if (footer) footer.style.display = "none";
  if (subtitle) subtitle.textContent = "Queue • Tap to open quote";
  syncReviseTopbarActions();

  const root = document.getElementById("viewRoot");
  if (!root) return;
  root.innerHTML = `<div class="empty-state">Loading quote queue...</div>`;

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
  if (!root) return;
  const footer = document.getElementById("reviewFooter");
  const subtitle = document.getElementById("modeSubtitle");

  if (reloadFromServer || !activeSession) {
    if (footer) footer.style.display = "none";
    if (subtitle) subtitle.textContent = "Loading quote...";
    root.innerHTML = `<div class="empty-state">Loading quote breakdown...</div>`;

    try {
      activeSession = await fetchReview(reviewId);
      expandedProductIds.clear();
      if (activeSession && Array.isArray(activeSession.products)) {
        activeSession.products.forEach(p => expandedProductIds.add(p.id));
      }
    } catch (err) {
      root.innerHTML = `<div class="empty-state">Failed to load quote: ${escapeHtml(err.message)}</div>`;
      return;
    }
  }

  if (!activeSession) {
    if (footer) footer.style.display = "none";
    root.innerHTML = `<div class="empty-state">Quote <strong>${escapeHtml(reviewId)}</strong> not found.</div>`;
    return;
  }

  if (footer) footer.style.display = "block";
  if (subtitle) subtitle.textContent = `← Queue  •  ${activeSession.projectName}`;
  syncReviseTopbarActions();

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
    marginNoteEl.textContent = `Note: Any changes made to Margin % here (${calc.marginPct}%, preview sales ${fmtMoney(calc.totalSales)}) are strictly for reviewing and value-engineering the quoted totals—they are NOT applied to the underlying costing.`;
  }
  if (input) input.value = activeSession.overallComment || "";
  if (statusEl) statusEl.textContent = "Approval notes (optional)";
  if (modal) modal.classList.add("open");
}

function closeApproveModal() {
  stopVoice();
  const modal = document.getElementById("approveModal");
  if (modal) modal.classList.remove("open");
}

async function confirmApproveSubmission() {
  const input = document.getElementById("approveNotesInput");
  if (activeSession && input) {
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
    await renderReview(activeSession.reviewId, false);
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
    const subtitle = document.getElementById("modeSubtitle");
    if (footer) footer.style.display = "none";
    if (subtitle) subtitle.textContent = "Sign in required";
    if (root) {
      root.innerHTML = `<div class="empty-state">Please sign in with your username and 4-digit PIN to view your assigned reviews.</div>`;
    }
    if (typeof openLoginModal === "function") openLoginModal();
    return;
  }

  const hash = (location.hash || "#/queue").replace(/^#/, "");
  const parts = hash.split("/").filter(Boolean);
  if (parts[0] === "review" && parts[1]) {
    await renderReview(decodeURIComponent(parts[1]), true);
  } else if (parts[0] === "revise" && parts[1]) {
    await renderRevise(decodeURIComponent(parts[1]));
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