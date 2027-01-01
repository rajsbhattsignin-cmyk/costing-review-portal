/**
 * Read-Only Review view, Approval modal, and Voice STT controller.
 */

import {
  escapeHtml,
  fmtMoney,
  getPackageToken,
  isOriginalEntry,
  isSessionApproved,
  normalizeIncExcItems,
  filterEntriesForPackage,
  resolveLatestSubmittedEntry
} from "./utils.js";
import { computeTotals, cloneSession } from "./domain-math.js";
import {
  fetchReview,
  fetchRevisionHistory,
  postReviewSubmission,
  clearLastRevisionDraft
} from "./api.js";
import {
  store,
  syncActiveSnapshot,
  clearWorkingSnapshotToActive,
  invalidateHistoryCache,
  beginRouteRequest,
  isCurrentRouteSeq
} from "./store.js";
import {
  renderProjectOverviewCard,
  renderMarginTotalsCard,
  renderRevisionHistoryCard,
  renderHistoryIconSvg
} from "./components.js";

let activeRecognizer = null;
let activeMicBtn = null;

export function stopVoice() {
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

export function toggleVoice(textareaId, statusId, btnEl) {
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

  rec.onresult = e => {
    const text = e.results?.[0]?.[0]?.transcript?.trim();
    if (text && ta) {
      ta.value = ta.value ? `${ta.value} ${text}` : text;
      if (statusEl) statusEl.textContent = "Inserted — edit text if needed.";
    }
  };

  rec.onerror = e => {
    if (statusEl) statusEl.textContent = `Mic error: ${e.error || "unavailable"}`;
  };

  rec.onend = () => stopVoice();

  try {
    rec.start();
  } catch {
    stopVoice();
  }
}

function buildDisplaySessionFromLatestRevision(baseSession, latestEntry) {
  if (!baseSession || !latestEntry || !Array.isArray(latestEntry.products) || !latestEntry.products.length) {
    return baseSession;
  }
  const cloned = cloneSession({ ...baseSession, products: latestEntry.products });
  const baseStatus = String(baseSession.status || "").trim().toLowerCase();
  // Preserve "rejected" status if a quote was rejected after an earlier revision
  const displayStatus = isSessionApproved(baseSession)
    ? "approved"
    : (baseStatus === "rejected" ? "rejected" : "revised");

  return {
    ...baseSession,
    products: cloned.products,
    marginPercent: latestEntry.marginPercent ?? baseSession.marginPercent,
    inclusionsExclusions: Array.isArray(latestEntry.inclusionsExclusions) && latestEntry.inclusionsExclusions.length
      ? normalizeIncExcItems(latestEntry.inclusionsExclusions)
      : baseSession.inclusionsExclusions,
    status: displayStatus,
    revisionNotes: String(latestEntry.notes || baseSession.revisionNotes || "").trim(),
    activeRevisionId: String(latestEntry.revisionId || "").trim()
  };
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

async function ensureReviewHistoryLoaded(session, signal = null) {
  const pkgId = getPackageToken(session);
  const cacheKey = `${session.reviewId}::${pkgId}`;
  if (store.workspace.historyLoadedForKey === cacheKey) return;

  const historyData = await fetchRevisionHistory(session.reviewId, pkgId, signal);
  const filteredEntries = filterEntriesForPackage(historyData?.entries || [], pkgId);
  const originalEntry = filteredEntries.find(e => e && isOriginalEntry(e));
  const serverBaseline = historyData?.baseline && typeof historyData.baseline === "object"
    ? historyData.baseline
    : null;
  const candidateBaseline = serverBaseline || originalEntry || historyData?.originalSubmission || null;

  store.workspace.entries = filteredEntries;
  store.workspace.lastDraft = historyData?.lastDraft || null;
  store.workspace.latestRevisionId = String(historyData?.latestRevisionId || "").trim();
  store.workspace.baseline = (candidateBaseline && serverBaseline && originalEntry && serverBaseline.marginPercent == null)
    ? { ...serverBaseline, marginPercent: originalEntry.marginPercent }
    : candidateBaseline;
  store.workspace.historyLoadedForKey = cacheKey;
}

export function buildReviewHtml(session, calc, expandedIds, historyCardHtml) {
  const summaryMap = new Map(calc.productSummaries.map(s => [s.productId, s]));
  const products = session.products || [];
  const allExpanded = products.length > 0 && products.every(p => expandedIds.has(p.id));
  const isHistoryOpen = store.workspace.historyOpen;

  const productCardsHtml = products.map(p => {
    const isOpen = expandedIds.has(p.id);
    const ps = summaryMap.get(p.id) || { parentCost: 0, parentProfit: 0, parentSales: 0, pCost: 0, pProfit: 0, pSales: 0, addOnLines: [] };
    const addOnMap = new Map(ps.addOnLines.map(x => [x.id, x]));
    const wastePct = Math.round((Number(p.wasteRatio) || 0) * 10000) / 100;
    const unit = escapeHtml(p.unit || "EA");
    const safeProdId = escapeHtml(p.id);

    const qtyDetail = p.moqBoxMultiple > 0
      ? `Order <span class="order-qty-num">${escapeHtml(p.orderQty)}</span> ${unit} (Takeoff ${escapeHtml(p.takeoffQty)}, Box ${escapeHtml(p.moqBoxMultiple)})`
      : `<span class="order-qty-num">${escapeHtml(p.orderQty)}</span> ${unit} (Takeoff ${escapeHtml(p.takeoffQty)})`;

    const addOnRowsHtml = (p.addOns || []).map(a => {
      const lineCalc = addOnMap.get(a.id) || { cost: a.cost, profit: 0, sales: a.cost };
      const qtyLine = a.isTariff ? `${a.ruleValue}% tariff` : `${a.qty} ${a.unit}`;
      const rateLine = a.isTariff ? "Pass-through" : `${fmtMoney(a.unitCostRate)}/${a.unit}`;
      return `
        <tr>
          <td><div class="item-title">${escapeHtml(a.description)}</div></td>
          <td class="num"><div class="item-title">${escapeHtml(qtyLine)}</div></td>
          <td class="num text-muted-strong">${escapeHtml(rateLine)}</td>
          <td class="num text-white-bold">${fmtMoney(lineCalc.cost)}</td>
          <td class="num text-profit-bold">${fmtMoney(lineCalc.profit)}</td>
          <td class="num text-gold-bold">${fmtMoney(lineCalc.sales)}</td>
        </tr>
      `;
    }).join("");

    return `
      <div class="product-card ${isOpen ? "expanded" : ""}">
        <div class="product-top-row" data-action="toggle-review-accordion" data-product-id="${safeProdId}" title="Click to ${isOpen ? "collapse" : "expand"} product breakdown">
          <div class="flex-row min-w-0">
            <span class="toggle-arrow" aria-hidden="true">${isOpen ? "▾" : "▸"}</span>
            <span class="legend-tag">${escapeHtml(p.tag)}</span>
          </div>
          <div class="card-actions">
            <span class="rate-chip">${fmtMoney(p.supplyUnitCostRate)}/${unit}</span>
          </div>
        </div>
        <div class="addon-hint">${isOpen ? "Click header above to hide add-on details." : "Expand section to view add-on details."}</div>
        <div class="product-desc">${escapeHtml(p.description)}</div>
        <div class="product-metrics-row">
          <div class="qty-stack">
            <div><span class="qty-lbl">Order Qty: </span><span class="qty-order-val">${escapeHtml(p.orderQty)} ${unit}</span></div>
            <div>
              <span class="qty-net-val">${escapeHtml(p.netArea)} ${unit}</span>
              <span class="qty-takeoff-val"> (Net) + </span>
              <span class="waste-val">${escapeHtml(wastePct)}%</span>
              <span class="qty-takeoff-val"> (Waste) = </span>
              <span class="qty-takeoff-val">${escapeHtml(p.takeoffQty)} ${unit} (Takeoff)</span>
            </div>
          </div>
        </div>
        ${isOpen ? `
          <div class="addon-ledger">
            <table class="quote-table">
              <thead>
                <tr>
                  <th>ITEM</th>
                  <th class="num">QTY</th>
                  <th class="num">RATE</th>
                  <th class="num">COST</th>
                  <th class="num">PROFIT</th>
                  <th class="num">SALES</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <div class="item-title">Supply — ${escapeHtml(p.tag)}</div>
                    <div class="item-sub">${qtyDetail}</div>
                  </td>
                  <td class="num">
                    <div class="item-title"><span class="order-qty-num">${escapeHtml(p.orderQty)}</span> ${unit}</div>
                    <div class="item-sub">Takeoff ${escapeHtml(p.takeoffQty)}</div>
                  </td>
                  <td class="num text-muted-strong">${fmtMoney(p.supplyUnitCostRate)}/${unit}</td>
                  <td class="num text-white-bold">${fmtMoney(ps.parentCost)}</td>
                  <td class="num text-profit-bold">${fmtMoney(ps.parentProfit)}</td>
                  <td class="num text-gold-bold">${fmtMoney(ps.parentSales)}</td>
                </tr>
                ${addOnRowsHtml}
              </tbody>
            </table>
          </div>
        ` : ""}
        <div class="card-totals-strip">
          <span class="card-totals-label">${escapeHtml(p.tag)} SUBTOTAL</span>
          <div class="card-totals-values">
            <div class="fin-col"><span class="fin-lbl cost">COST</span><span class="fin-val cost">${fmtMoney(ps.pCost)}</span></div>
            <div class="fin-col"><span class="fin-lbl profit">PROFIT</span><span class="fin-val profit">${fmtMoney(ps.pProfit)}</span></div>
            <div class="fin-col"><span class="fin-lbl sales">SALES</span><span class="fin-val sales">${fmtMoney(ps.pSales)}</span></div>
          </div>
        </div>
      </div>
    `;
  }).join("");

  return `
    <div data-ui-mode="view">
      <div class="overview-card overview-card--mode-view">
        <div class="overview-header-row">
          <span class="overview-eyebrow overview-eyebrow--banner">Read-Only Review Mode</span>
          <button type="button" class="icon-btn ${isHistoryOpen ? "is-active" : ""}" data-action="toggle-review-history" title="${isHistoryOpen ? "Hide Submit History" : "Submit History"}" aria-label="${isHistoryOpen ? "Hide Submit History" : "Submit History"}">
            ${renderHistoryIconSvg()}
          </button>
        </div>
      </div>
      ${historyCardHtml}
      ${renderProjectOverviewCard(session)}
      ${renderMarginTotalsCard(calc, products.length, {
        editable: false,
        title: "Margin % Preview",
        subtitle: "Read-only in Review mode — click Revise Costing to adjust"
      })}
      <div class="section-strip">
        <span class="section-title">Scanned Products in Memory (${products.length})</span>
        <button type="button" class="btn btn-toggle-all ${allExpanded ? "is-expanded" : ""}" data-action="toggle-all-review-accordions">
          ${allExpanded ? "▾ Collapse All" : "▸ Expand All"}
        </button>
      </div>
      ${productCardsHtml || `<div class="empty-state">No line items in this estimate.</div>`}
    </div>
  `;
}

export async function renderReview(reviewId, { reloadFromServer = true, syncHeader }) {
  const root = document.getElementById("viewRoot");
  const footer = document.getElementById("reviewFooter");
  if (!root) return;
  if (footer) footer.classList.remove("is-hidden");

  const { seq, signal } = beginRouteRequest();
  let session = store.workspace.session;

  if (reloadFromServer || !session || session.reviewId !== reviewId) {
    invalidateHistoryCache();
    store.workspace.latestRevisionId = "";
    store.workspace.baseline = null;
    syncHeader("review", null);
    root.innerHTML = `<div class="empty-state">Loading estimate review...</div>`;
    try {
      session = await fetchReview(reviewId, "", signal);
      if (!isCurrentRouteSeq(seq)) return;
      store.workspace.session = session;
      store.workspace.reviewId = reviewId;
      store.workspace.packageId = session ? getPackageToken(session) : "";
    } catch (err) {
      if (err?.name === "AbortError" || !isCurrentRouteSeq(seq)) return;
      root.innerHTML = `<div class="empty-state">Could not load estimate: ${escapeHtml(err.message)}</div>`;
      return;
    }
  }

  if (!session) {
    root.innerHTML = `<div class="empty-state">Estimate <strong>${escapeHtml(reviewId)}</strong> not found.</div>`;
    return;
  }

  try {
    await ensureReviewHistoryLoaded(session, signal);
    if (!isCurrentRouteSeq(seq)) return;
  } catch (err) {
    if (err?.name === "AbortError" || !isCurrentRouteSeq(seq)) return;
  }

  const pkgId = getPackageToken(session);
  const ctx = syncActiveSnapshot(
    session.reviewId,
    pkgId,
    store.workspace.entries,
    session,
    store.workspace.latestRevisionId
  );

  const latestSubmitted = ctx?.activeSnapshot?.kind !== "baseline"
    ? resolveLatestSubmittedEntry(store.workspace.entries, ctx?.activeSnapshot?.id || store.workspace.latestRevisionId)
    : null;
  const displaySession = buildDisplaySessionFromLatestRevision(session, latestSubmitted);

  syncHeader("review", displaySession);
  syncReviewFooterState(displaySession);

  const calc = computeTotals(displaySession, displaySession.marginPercent);
  const historyCardHtml = renderRevisionHistoryCard({
    mode: "review",
    open: store.workspace.historyOpen,
    entries: store.workspace.entries,
    lastDraft: store.workspace.lastDraft,
    baseline: store.workspace.baseline,
    latestRevisionId: store.workspace.latestRevisionId,
    workingKind: ctx?.activeSnapshot?.kind || "baseline",
    workingId: ctx?.activeSnapshot?.id || "",
    isEditing: false
  });

  root.innerHTML = buildReviewHtml(displaySession, calc, store.workspace.expandedIds, historyCardHtml);
}

export function openApproveModal(syncHeader) {
  const session = store.workspace.session;
  if (!session || isSessionApproved(session)) return;
  const modal = document.getElementById("approveModal");
  const input = document.getElementById("approveNotesInput");
  const statusEl = document.getElementById("stt-approve");
  const noteEl = document.getElementById("approveMarginNote");
  if (input) input.value = session.approvalNotes || session.overallComment || "";
  if (statusEl) statusEl.textContent = "Approval notes (optional)";
  if (noteEl) {
    noteEl.textContent = `Current preview margin: ${session.marginPercent ?? 18}%. Notes will be attached to the approval signal.`;
    noteEl.classList.remove("is-hidden");
  }
  if (modal) modal.classList.add("open");
  syncHeader("review", session);
}

export function closeApproveModal(syncHeader) {
  stopVoice();
  const modal = document.getElementById("approveModal");
  if (modal) modal.classList.remove("open");
  if (syncHeader) {
    syncHeader(store.workspace.session ? store.route.view : "queue", store.workspace.session);
  }
}

export async function submitReviewDecision(newStatus, { showToast, syncHeader, approvalNotes = undefined } = {}) {
  const session = store.workspace.session;
  if (!session || isSessionApproved(session)) return;
  stopVoice();

  const prevStatus = session.status;
  const prevReviewedAt = session.reviewedAt;
  const prevApprovalNotes = session.approvalNotes;
  const prevOverallComment = session.overallComment;

  if (approvalNotes !== undefined) {
    session.approvalNotes = approvalNotes;
    session.overallComment = approvalNotes;
  }
  session.status = newStatus;
  session.reviewedAt = new Date().toISOString();

  try {
    await postReviewSubmission(session);
    invalidateHistoryCache();
    showToast(newStatus === "approved"
      ? "Approved & signal sent to app!"
      : "Rejected & reasons/signal sent to app!");
    await renderReview(session.reviewId, { reloadFromServer: true, syncHeader });
  } catch (err) {
    // Roll back in-memory mutations so Approve/Reject remain usable after a failed request
    session.status = prevStatus;
    session.reviewedAt = prevReviewedAt;
    session.approvalNotes = prevApprovalNotes;
    session.overallComment = prevOverallComment;
    showToast(`Save failed: ${err.message}`, true);
    await renderReview(session.reviewId, { reloadFromServer: false, syncHeader });
  }
}

export async function discardSavedDraftFromReview({ showToast, syncHeader }) {
  const session = store.workspace.session;
  if (!session) return;
  const pkgId = getPackageToken(session);
  const res = await clearLastRevisionDraft(session);
  store.workspace.lastDraft = null;
  invalidateHistoryCache();
  clearWorkingSnapshotToActive(session.reviewId, pkgId);
  showToast(res.synced ? "Draft discarded." : `Draft cleared locally (server error: ${res.error}).`, !res.synced);
  await renderReview(session.reviewId, { reloadFromServer: false, syncHeader });
}
