/**
 * Revise / Edit Costing view.
 * Key improvements:
 *  - Single recomputeReviseDerived() pass per state mutation (no 6x clone / 10x computeTotals).
 *  - Surgical DOM updates for margin input & notes (never steals focus).
 *  - Full support for editing netArea on new items + deleting newly added items.
 *  - Sends idempotencyKey + revisionId and honestly reports server sync errors on drafts.
 *  - Honors exact handoff snapshot (baseline / draft / revised / approved + revisionId).
 */

import {
  escapeHtml,
  fmtMoney,
  formatTimestamp,
  formatOrderQtyDisplay,
  getPackageToken,
  canonicalKind,
  isOriginalEntry,
  isApprovedEntry,
  isSessionApproved,
  normalizeIncExcItems,
  splitIncExcNotesFromText,
  formatCombinedRevisionNotes,
  filterEntriesForPackage,
  generateId
} from "./utils.js";
import {
  computeTotals,
  recalcProductMetrics,
  cloneSession,
  clampMarginPct,
  resolveImmutableBaselineSession,
  buildRevisionDiffSummary,
  hasSaveableRevisionChanges
} from "./domain-math.js";
import {
  fetchReview,
  fetchRevisionHistory,
  saveLastRevisionDraft,
  clearLastRevisionDraft,
  postRevisionSubmission
} from "./api.js";
import {
  store,
  syncActiveSnapshot,
  setWorkingSnapshot,
  clearWorkingSnapshotToActive,
  invalidateHistoryCache,
  consumeReviseEntryHandoff,
  beginRouteRequest,
  isCurrentRouteSeq
} from "./store.js";
import {
  renderProjectOverviewCard,
  renderMarginTotalsCard,
  renderRevisionHistoryCard,
  renderHistoryIconSvg,
  renderSaveIconSvg,
  renderCloseIconSvg
} from "./components.js";
import { stopVoice } from "./review-view.js";

function getDraftStalenessWarning(lastDraft, entries = []) {
  if (!lastDraft || typeof lastDraft !== "object") return "";
  const draftBaseRev = String(lastDraft.baseRevisionId || "").trim();
  const submitted = (Array.isArray(entries) ? entries : []).filter(e => e && !isOriginalEntry(e));
  const latestRevId = String(submitted[0]?.revisionId || "").trim();

  if (latestRevId && draftBaseRev && draftBaseRev !== latestRevId) {
    return `Heads up: this draft was started from ${draftBaseRev}, while ${latestRevId} is now the latest submitted revision.`;
  }
  if (latestRevId && !draftBaseRev && canonicalKind(lastDraft.baseSourceKind) === "baseline") {
    return `Heads up: this draft was started from the original baseline, while ${latestRevId} has already been submitted.`;
  }
  return "";
}

function findApprovedSnapshotEntry(session, entries, lastDraft) {
  const list = Array.isArray(entries) ? entries : [];
  const explicitApproved = list.find(e => isApprovedEntry(e) && Array.isArray(e.products) && e.products.length > 0);
  if (explicitApproved) return explicitApproved;

  const approvedTime = Date.parse(session?.approvedAt || session?.reviewedAt || "");
  if (Number.isFinite(approvedTime)) {
    const candidates = list
      .filter(e => Array.isArray(e.products) && e.products.length > 0 && Number.isFinite(Date.parse(e.submittedAt || "")))
      .sort((a, b) => Math.abs(Date.parse(a.submittedAt) - approvedTime) - Math.abs(Date.parse(b.submittedAt) - approvedTime));
    if (candidates.length) return candidates[0];
  }

  if (lastDraft && isApprovedEntry(lastDraft) && Array.isArray(lastDraft.products) && lastDraft.products.length > 0) {
    return lastDraft;
  }
  return null;
}

/**
 * Recomputes totals, diff, and saveable state ONCE and stores them on store.revise.
 */
export function recomputeReviseDerived() {
  const baseline = store.workspace.baseline;
  const draft = store.revise.draft;
  if (!baseline || !draft) {
    store.revise.lastCalc = null;
    store.revise.lastDiff = null;
    store.revise.dirty = false;
    return;
  }

  const combinedNotes = formatCombinedRevisionNotes(store.revise.baseNotes, store.revise.sectionNotesText);
  const calc = computeTotals(draft, draft.marginPercent);
  const diff = buildRevisionDiffSummary(baseline, draft.products, combinedNotes, {
    revisedMarginPercent: draft.marginPercent
  });
  const dirty = hasSaveableRevisionChanges({
    baseline,
    draft,
    diff,
    notes: store.revise.baseNotes,
    incExcNote: store.revise.sectionNotesText,
    lastDraft: store.workspace.lastDraft
  });

  store.revise.lastCalc = calc;
  store.revise.lastDiff = diff;
  store.revise.dirty = dirty;
}

/**
 * Fast surgical DOM update for Margin % and Notes inputs (zero focus loss).
 */
export function updateReviseSummaryDom() {
  recomputeReviseDerived();
  const calc = store.revise.lastCalc;
  const diff = store.revise.lastDiff;
  if (!calc || !diff) return;

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setTxt("dashCost", fmtMoney(calc.totalCost));
  setTxt("dashProfit", fmtMoney(calc.totalProfit));
  setTxt("dashSales", fmtMoney(calc.totalSales));

  calc.productSummaries.forEach(ps => {
    setTxt(`sub-cost-${ps.productId}`, fmtMoney(ps.pCost));
    setTxt(`sub-profit-${ps.productId}`, fmtMoney(ps.pProfit));
    setTxt(`sub-sales-${ps.productId}`, fmtMoney(ps.pSales));
    setTxt(`line-profit-parent-${ps.productId}`, fmtMoney(ps.parentProfit));
    setTxt(`line-sales-parent-${ps.productId}`, fmtMoney(ps.parentSales));
    ps.addOnLines.forEach(al => {
      setTxt(`line-profit-${al.id}`, fmtMoney(al.profit));
      setTxt(`line-sales-${al.id}`, fmtMoney(al.sales));
    });
  });

  const costDelta = Number(diff.costDelta ?? 0);
  const salesDelta = Number(diff.salesDelta ?? 0);
  setTxt("diffEdited", String(diff.editedProducts));
  setTxt("diffAddedItems", `+${diff.addedProducts}`);
  setTxt("diffRemovedItems", diff.removedProducts > 0 ? `-${diff.removedProducts}` : "0");
  setTxt("diffAddedAddOns", `+${diff.addedAddOns}`);
  setTxt("diffRemovedAddOns", diff.removedAddOns > 0 ? `-${diff.removedAddOns}` : "0");
  setTxt("diffCostDelta", `${costDelta >= 0 ? "+" : "-"}${fmtMoney(Math.abs(costDelta))}`);
  setTxt("diffSalesDelta", `${salesDelta >= 0 ? "+" : "-"}${fmtMoney(Math.abs(salesDelta))}`);

  const saveBtn = document.getElementById("reviseSaveDraftBtn");
  if (saveBtn) saveBtn.disabled = !store.revise.dirty;
}

function renderEditSlot(key, displayHtml, value, inputType = "number", step = "0.01") {
  if (store.revise.activeEditKey === key) {
    return `
      <input
        class="revise-input revise-inline-editor"
        data-revise-editor="1"
        data-edit-key="${escapeHtml(key)}"
        type="${escapeHtml(inputType)}"
        ${inputType === "number" ? `step="${escapeHtml(step)}" min="0"` : ""}
        value="${escapeHtml(value)}"
      />
    `;
  }
  return `
    <span
      class="revise-click-edit"
      title="Click to edit"
      data-action="start-revise-editor"
      data-edit-key="${escapeHtml(key)}"
    >${displayHtml}</span>
  `;
}

function renderDiffStripHtml(diff, includeRemovals = true) {
  const costDelta = Number(diff?.costDelta ?? 0);
  const salesDelta = Number(diff?.salesDelta ?? 0);
  return `
    <div class="revise-summary-strip">
      <div class="kpi-box"><div class="kpi-label">Edited Items</div><div id="diffEdited" class="kpi-val">${diff.editedProducts}</div></div>
      <div class="kpi-box"><div class="kpi-label">New Items</div><div id="diffAddedItems" class="kpi-val text-teal">+${diff.addedProducts}</div></div>
      ${includeRemovals && diff.removedProducts > 0
        ? `<div class="kpi-box"><div class="kpi-label">Removed Items</div><div id="diffRemovedItems" class="kpi-val text-red">-${diff.removedProducts}</div></div>`
        : `<div class="kpi-box"><div class="kpi-label">Removed Items</div><div id="diffRemovedItems" class="kpi-val">0</div></div>`}
      <div class="kpi-box"><div class="kpi-label">New Add-Ons</div><div id="diffAddedAddOns" class="kpi-val text-blue">+${diff.addedAddOns}</div></div>
      <div class="kpi-box"><div class="kpi-label">Removed Add-Ons</div><div id="diffRemovedAddOns" class="kpi-val">${diff.removedAddOns > 0 ? `-${diff.removedAddOns}` : "0"}</div></div>
      <div class="kpi-box"><div class="kpi-label">Δ Cost</div><div id="diffCostDelta" class="kpi-val">${costDelta >= 0 ? "+" : "-"}${fmtMoney(Math.abs(costDelta))}</div></div>
      <div class="kpi-box"><div class="kpi-label">Δ Sales</div><div id="diffSalesDelta" class="kpi-val text-gold">${salesDelta >= 0 ? "+" : "-"}${fmtMoney(Math.abs(salesDelta))}</div></div>
    </div>
  `;
}

export function paintReviseView({ focusEditor = false, syncHeader = null } = {}) {
  const root = document.getElementById("viewRoot");
  const draft = store.revise.draft;
  const baseline = store.workspace.baseline;
  if (!root || !draft || !baseline) return;

  if (document?.body) document.body.dataset.uiMode = "edit";
  recomputeReviseDerived();

  const calc = store.revise.lastCalc;
  const diff = store.revise.lastDiff;
  const expandedIds = store.workspace.expandedIds;
  const lastDraft = store.workspace.lastDraft;
  const historyOpen = store.workspace.historyOpen;
  const canSave = store.revise.dirty;

  const draftNoticeHtml = (lastDraft && !store.revise.draftNoticeDismissed) ? `
    <div class="overview-card overview-card--draft">
      <div class="overview-header-row">
        <span class="overview-eyebrow text-gold">Draft (Unsent) · Saved ${escapeHtml(formatTimestamp(lastDraft.savedAt))}</span>
        <button type="button" class="btn btn-reject" data-action="revise-discard-draft">Discard Draft</button>
      </div>
      ${store.revise.draftWarning ? `<div class="sub text-amber mt-xs">${escapeHtml(store.revise.draftWarning)}</div>` : ""}
    </div>
  ` : "";

  const historyCardHtml = renderRevisionHistoryCard({
    mode: "revise",
    open: historyOpen,
    entries: store.workspace.entries,
    lastDraft,
    baseline,
    latestRevisionId: store.workspace.latestRevisionId,
    workingKind: store.revise.loadedSourceKind,
    workingId: store.revise.loadedRevisionId,
    isEditing: true
  });

  const summaryById = new Map(calc.productSummaries.map(ps => [ps.productId, ps]));
  const products = draft.products || [];
  const allExpanded = products.length > 0 && products.every(p => expandedIds.has(p.id));

  const cardsHtml = products.map((p, pIdx) => {
    const isExpanded = expandedIds.has(p.id);
    const ps = summaryById.get(p.id) || { parentCost: 0, parentProfit: 0, parentSales: 0, pCost: 0, pProfit: 0, pSales: 0, addOnLines: [] };
    const addOnMap = new Map(ps.addOnLines.map(al => [al.id, al]));
    const wastePct = Math.round((Number(p.wasteRatio) || 0) * 10000) / 100;
    const unit = escapeHtml(p.unit || "EA");
    const takeoffRounded = Math.round((Number(p.takeoffQty) || 0) * 100) / 100;
    const orderDisplay = formatOrderQtyDisplay(p);
    const safeProdId = escapeHtml(p.id);

    const descHtml = p.isNew
      ? renderEditSlot(`prod:${pIdx}:description`, escapeHtml(p.description), p.description, "text")
      : escapeHtml(p.description);
    const unitHtml = p.isNew
      ? renderEditSlot(`prod:${pIdx}:unit`, `<span class="text-blue">${unit}</span>`, p.unit || "EA", "text")
      : unit;
    const moqVal = Number(p.moqBoxMultiple) || 0;
    const moqHtml = p.isNew
      ? ` · Box/MOQ: ${renderEditSlot(`prod:${pIdx}:moqBoxMultiple`, `<span>${moqVal > 0 ? escapeHtml(moqVal) : "None"}</span>`, moqVal, "number", "0.01")}`
      : "";
    const netHtml = p.isNew
      ? renderEditSlot(`prod:${pIdx}:netArea`, `<span class="qty-net-val">${escapeHtml(p.netArea)} ${unit} (NET)</span>`, p.netArea, "number", "0.01")
      : `<span class="qty-net-val">${escapeHtml(p.netArea)} ${unit} (NET)</span>`;
    const wasteHtml = renderEditSlot(`prod:${pIdx}:wastePct`, `<span class="waste-val">${wastePct}%</span>`, wastePct, "number", "0.5");
    const rateHtml = renderEditSlot(`prod:${pIdx}:supplyUnitCostRate`, `${fmtMoney(p.supplyUnitCostRate)} / ${unit}`, p.supplyUnitCostRate, "number", "0.01");

    const addOnRows = (p.addOns || []).map((a, aIdx) => {
      const al = addOnMap.get(a.id) || { cost: a.cost || 0, profit: 0, sales: 0 };
      const safeAddId = escapeHtml(a.id);
      const titleCell = !a.isTariff
        ? renderEditSlot(`addon:${pIdx}:${aIdx}:description`, escapeHtml(a.description), a.description, "text")
        : escapeHtml(a.description);
      const qtyCell = !a.isTariff
        ? renderEditSlot(`addon:${pIdx}:${aIdx}:qty`, escapeHtml(a.qty), a.qty, "number", "0.01")
        : escapeHtml(a.qty);
      const rateCell = !a.isTariff
        ? renderEditSlot(`addon:${pIdx}:${aIdx}:unitCostRate`, fmtMoney(a.unitCostRate), a.unitCostRate, "number", "0.01")
        : fmtMoney(a.unitCostRate);

      return `
        <tr>
          <td>
            <div class="item-title">${titleCell} ${a.isNew ? `<span class="revise-new-badge">NEW</span>` : ""}</div>
            <div class="item-sub">${escapeHtml(a.qtyRule || "")}</div>
          </td>
          <td class="num">${qtyCell}</td>
          <td class="num">${rateCell}</td>
          <td class="num">${fmtMoney(al.cost)}</td>
          <td id="line-profit-${safeAddId}" class="num text-profit">${fmtMoney(al.profit)}</td>
          <td id="line-sales-${safeAddId}" class="num text-gold">${fmtMoney(al.sales)}</td>
          <td class="num"><button type="button" class="btn btn-reject" data-action="remove-revise-addon" data-p-idx="${pIdx}" data-a-idx="${aIdx}" aria-label="Remove add-on">✕</button></td>
        </tr>
      `;
    }).join("");

    return `
      <div class="product-card ${isExpanded ? "expanded" : ""}">
        <div class="product-top-row" data-action="toggle-revise-accordion" data-product-id="${safeProdId}">
          <div class="flex-row min-w-0">
            <span class="toggle-arrow">${isExpanded ? "▾" : "▸"}</span>
            <span class="legend-tag">${escapeHtml(p.tag)}</span>
            ${p.isNew ? `<span class="revise-new-badge">NEW ITEM</span>` : ""}
            <span class="rate-chip">${rateHtml}</span>
          </div>
          <div class="card-actions">
            ${p.isNew ? `<button type="button" class="btn btn-reject" data-action="remove-revise-product" data-p-idx="${pIdx}">Remove</button>` : ""}
          </div>
        </div>
        <div class="product-desc">${descHtml}</div>
        <div class="product-metrics-row">
          <div class="qty-stack">
            <div><span class="qty-lbl">Order Qty:</span> <span class="qty-order-val">${escapeHtml(orderDisplay)}</span>${p.isNew ? ` · Unit: ${unitHtml}${moqHtml}` : ""}</div>
            <div>
              ${netHtml}
              <span class="qty-lbl"> + </span>
              ${wasteHtml}<span class="qty-lbl"> Waste</span>
              <span class="qty-lbl"> = </span>
              <span class="qty-takeoff-val">${escapeHtml(takeoffRounded)} ${unit} (Takeoff)</span>
            </div>
          </div>
          <div class="parent-fin-row">
            <div class="fin-col"><span class="fin-lbl cost">Cost</span><span class="fin-val cost">${fmtMoney(ps.parentCost)}</span></div>
            <div class="fin-col"><span class="fin-lbl profit">Profit</span><span id="line-profit-parent-${safeProdId}" class="fin-val profit">${fmtMoney(ps.parentProfit)}</span></div>
            <div class="fin-col"><span class="fin-lbl sales">Sales</span><span id="line-sales-parent-${safeProdId}" class="fin-val sales">${fmtMoney(ps.parentSales)}</span></div>
          </div>
        </div>
        ${isExpanded ? `
          <div class="addon-hint">Add-on ledger &amp; line totals</div>
          <div class="flex-end mb-xs">
            <button type="button" class="btn btn-ghost" data-action="add-revise-addon" data-p-idx="${pIdx}">+ Add Add-On</button>
          </div>
          <div class="addon-ledger">
            <table class="quote-table">
              <thead>
                <tr>
                  <th>Item</th><th class="num">Qty</th><th class="num">Rate</th>
                  <th class="num">Cost</th><th class="num">Profit</th><th class="num">Sales</th><th class="num"></th>
                </tr>
              </thead>
              <tbody>${addOnRows || `<tr><td colspan="7" class="sub">No add-ons</td></tr>`}</tbody>
            </table>
          </div>
        ` : ""}
        <div class="card-totals-strip">
          <span class="card-totals-label">Item Subtotal</span>
          <div class="card-totals-values">
            <div class="fin-col"><span class="fin-lbl cost">Cost</span><span id="sub-cost-${safeProdId}" class="fin-val cost">${fmtMoney(ps.pCost)}</span></div>
            <div class="fin-col"><span class="fin-lbl profit">Profit</span><span id="sub-profit-${safeProdId}" class="fin-val profit">${fmtMoney(ps.pProfit)}</span></div>
            <div class="fin-col"><span class="fin-lbl sales">Sales</span><span id="sub-sales-${safeProdId}" class="fin-val sales">${fmtMoney(ps.pSales)}</span></div>
          </div>
        </div>
      </div>
    `;
  }).join("");

  const hasLineChanges =
    diff.editedProducts > 0 || diff.addedProducts > 0 || diff.removedProducts > 0 ||
    diff.addedAddOns > 0 || diff.removedAddOns > 0;

  root.innerHTML = `
    <div data-ui-mode="edit">
      ${draftNoticeHtml}
      <div class="overview-card overview-card--mode-edit">
        <div class="overview-header-row">
          <span class="overview-eyebrow">Editing Mode — Click Waste %, Rate, or New Qty to Edit</span>
          <div class="flex-row">
            <button type="button" class="icon-btn ${historyOpen ? "is-active" : ""}" data-action="toggle-revise-history" title="${historyOpen ? "Hide Submit History" : "Submit History"}" aria-label="${historyOpen ? "Hide Submit History" : "Submit History"}">${renderHistoryIconSvg()}</button>
            <button id="reviseSaveDraftBtn" type="button" class="icon-btn icon-btn--save" data-action="revise-save-draft" ${canSave ? "" : "disabled"} title="Save Draft" aria-label="Save Draft">${renderSaveIconSvg()}</button>
            <button type="button" class="icon-btn icon-btn--cancel" data-action="open-cancel-revise" title="Cancel Revise" aria-label="Cancel Revise">${renderCloseIconSvg()}</button>
          </div>
        </div>
        ${renderDiffStripHtml(diff)}
      </div>
      ${historyCardHtml}
      ${renderProjectOverviewCard(draft, {
        editableIncExc: true,
        notesOpen: store.revise.sectionNotesOpen,
        notesText: store.revise.sectionNotesText
      })}
      ${renderMarginTotalsCard(calc, products.length, {
        editable: true,
        title: "Project Margin %",
        subtitle: "Adjust to preview profit & quoted sales"
      })}
      <div class="section-strip">
        <span class="section-title">Line Items (${products.length})</span>
        <div class="flex-row">
          <button type="button" class="btn btn-revise" data-action="add-revise-product">+ Add New Line Item</button>
          <button type="button" class="btn btn-toggle-all ${allExpanded ? "is-expanded" : ""}" data-action="toggle-all-revise-accordions">
            ${allExpanded ? "▾ Collapse All" : "▸ Expand All"}
          </button>
        </div>
      </div>
      ${cardsHtml || `<div class="empty-state">No line items in this quote.</div>`}
      <div class="overview-card mt-sm">
        <label class="overview-line-label" for="reviseNotesInput">Revision Notes</label>
        <textarea id="reviseNotesInput" class="mt-xs" placeholder="Summarize why waste %, rates, or new items changed...">${escapeHtml(store.revise.baseNotes)}</textarea>
        ${hasLineChanges ? `<div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="revise-revert-baseline">Revert Draft</button></div>` : ""}
      </div>
      <div class="footer-bar">
        <div class="footer-inner">
          <button type="button" class="btn btn-ghost" data-action="open-cancel-revise">← Review</button>
          <button type="button" class="btn btn-revise btn-revise-submit" data-action="submit-revise-costing">Editing · Request Revision</button>
        </div>
      </div>
    </div>
  `;

  if (syncHeader) syncHeader("revise", draft);

  if (focusEditor) {
    const editor = root.querySelector('[data-revise-editor="1"]');
    if (editor) {
      editor.focus();
      if (typeof editor.select === "function") editor.select();
    }
  }
}

export async function renderRevise(reviewId, { syncHeader }) {
  const root = document.getElementById("viewRoot");
  const footer = document.getElementById("reviewFooter");
  if (!root) return;
  if (footer) footer.classList.add("is-hidden");

  const handoff = consumeReviseEntryHandoff(reviewId);
  closeDynamicModals(syncHeader);
  syncHeader("revise", store.workspace.session);
  root.innerHTML = `<div class="empty-state">Loading revision workspace...</div>`;

  const { seq, signal } = beginRouteRequest();
  try {
    let session = store.workspace.session;
    if (!session || session.reviewId !== reviewId) {
      session = await fetchReview(reviewId, "", signal);
      if (!isCurrentRouteSeq(seq)) return;
      store.workspace.session = session;
      store.workspace.reviewId = reviewId;
    }
    if (!session) {
      root.innerHTML = `<div class="empty-state">Estimate <strong>${escapeHtml(reviewId)}</strong> not found.</div>`;
      return;
    }

    const pkgId = getPackageToken(session);
    store.workspace.packageId = pkgId;
    const historyData = await fetchRevisionHistory(reviewId, pkgId, signal);
    if (!isCurrentRouteSeq(seq)) return;

    const entries = filterEntriesForPackage(historyData.entries || [], pkgId);
    const lastDraft = historyData.lastDraft || null;
    const baseline = resolveImmutableBaselineSession(session, historyData);

    store.workspace.entries = entries;
    store.workspace.lastDraft = lastDraft;
    store.workspace.baseline = baseline;
    store.workspace.latestRevisionId = String(historyData.latestRevisionId || "").trim();
    store.workspace.historyLoadedForKey = `${reviewId}::${pkgId}`;
    store.workspace.historyOpen = false;

    const ctx = syncActiveSnapshot(reviewId, pkgId, entries, session, store.workspace.latestRevisionId);
    const latestSubmittedEntry = entries.find(e => !isOriginalEntry(e)) || null;
    const workingKind = handoff ? handoff.kind : canonicalKind(ctx?.workingSnapshot?.kind);
    const targetRevId = handoff?.revisionId || "";

    let draft = cloneSession(session);
    let sourceKind = "baseline";
    let sourceRevId = "";
    let rawNotes = "";
    let incExcNote = "";

    const applyEntry = entry => {
      draft = cloneSession({
        ...draft,
        marginPercent: entry.marginPercent ?? draft.marginPercent,
        inclusionsExclusions: Array.isArray(entry.inclusionsExclusions) && entry.inclusionsExclusions.length
          ? entry.inclusionsExclusions
          : draft.inclusionsExclusions,
        products: entry.products || draft.products
      });
    };

    // Honor explicit handoff strictly (fixes Baseline / older-Revision Preview -> Edit bug!)
    if (handoff?.kind === "baseline") {
      draft = cloneSession(baseline);
      sourceKind = "baseline";
      sourceRevId = "";
    } else if (handoff?.kind === "draft" && lastDraft) {
      applyEntry(lastDraft);
      sourceKind = "draft";
      sourceRevId = String(lastDraft.draftId || "");
      rawNotes = String(lastDraft.notes || "").trim();
      incExcNote = String(lastDraft.incExcNote || "").trim();
    } else if ((handoff?.kind === "revised" || handoff?.kind === "approved") && targetRevId) {
      const exact = entries.find(e => String(e.revisionId || "").trim() === targetRevId);
      if (exact && Array.isArray(exact.products) && exact.products.length) {
        applyEntry(exact);
        sourceKind = isApprovedEntry(exact) ? "approved" : "revised";
        sourceRevId = String(exact.revisionId || "");
        rawNotes = String(exact.notes || "").trim();
      }
    } else if (lastDraft && workingKind === "draft") {
      applyEntry(lastDraft);
      sourceKind = "draft";
      sourceRevId = String(lastDraft.draftId || "");
      rawNotes = String(lastDraft.notes || "").trim();
      incExcNote = String(lastDraft.incExcNote || "").trim();
    } else if (isSessionApproved(session)) {
      const approved = findApprovedSnapshotEntry(session, entries, lastDraft);
      if (approved) {
        applyEntry(approved);
        sourceKind = "approved";
        sourceRevId = String(approved.revisionId || "");
        rawNotes = String(session.approvalNotes || approved.notes || "").trim();
      }
    } else if (latestSubmittedEntry && Array.isArray(latestSubmittedEntry.products) && latestSubmittedEntry.products.length) {
      applyEntry(latestSubmittedEntry);
      sourceKind = isApprovedEntry(latestSubmittedEntry) ? "approved" : "revised";
      sourceRevId = String(latestSubmittedEntry.revisionId || "");
      rawNotes = String(latestSubmittedEntry.notes || session.revisionNotes || "").trim();
    } else {
      draft = cloneSession(baseline);
      sourceKind = "baseline";
      sourceRevId = "";
    }

    const split = splitIncExcNotesFromText(rawNotes);
    const incExcComments = normalizeIncExcItems(draft.inclusionsExclusions).map(x => x.comment).filter(Boolean);
    const mergedIncExcNote = incExcNote || [
      split.incExcNote,
      ...incExcComments.filter(c => !split.incExcNote.includes(c))
    ].filter(Boolean).join("\n");

    store.revise.draft = draft;
    store.revise.activeEditKey = null;
    store.revise.loadedSourceKind = sourceKind;
    store.revise.loadedRevisionId = sourceRevId;
    store.revise.baseNotes = split.baseNotes;
    store.revise.sectionNotesText = mergedIncExcNote;
    store.revise.sectionNotesOpen = Boolean(mergedIncExcNote);
    store.revise.draftWarning = getDraftStalenessWarning(lastDraft, entries);
    store.revise.draftNoticeDismissed = false;

    setWorkingSnapshot(reviewId, pkgId, sourceKind, sourceRevId);

    store.workspace.expandedIds.clear();
    (draft.products || []).forEach(p => store.workspace.expandedIds.add(p.id));

    paintReviseView({ syncHeader });
  } catch (err) {
    if (err?.name === "AbortError" || !isCurrentRouteSeq(seq)) return;
    root.innerHTML = `<div class="empty-state">Could not load revision view: ${escapeHtml(err.message)}</div>`;
  }
}

export function selectReviseTarget(kind, revisionId = "", syncHeader = null) {
  const k = canonicalKind(kind);
  const revId = k === "baseline" ? "" : String(revisionId || "").trim();
  const baseline = store.workspace.baseline;
  const session = store.workspace.session;
  const pkgId = getPackageToken(session);

  if (store.revise.loadedSourceKind === k && store.revise.loadedRevisionId === revId) return;

  if (k === "baseline") {
    if (!baseline) return;
    store.revise.draft = cloneSession(baseline);
    store.revise.baseNotes = "";
    store.revise.sectionNotesText = "";
    store.revise.sectionNotesOpen = false;
    store.revise.loadedSourceKind = "baseline";
    store.revise.loadedRevisionId = "";
    store.revise.draftWarning = "";
  } else if (k === "draft") {
    const d = store.workspace.lastDraft;
    if (!d || !store.revise.draft) return;
    store.revise.draft = cloneSession({
      ...store.revise.draft,
      marginPercent: d.marginPercent ?? store.revise.draft.marginPercent,
      inclusionsExclusions: d.inclusionsExclusions,
      products: d.products || []
    });
    const split = splitIncExcNotesFromText(d.notes || "");
    const nextSectionNote = String(d.incExcNote || split.incExcNote || "").trim();
    store.revise.baseNotes = split.baseNotes;
    store.revise.sectionNotesText = nextSectionNote;
    store.revise.sectionNotesOpen = Boolean(nextSectionNote);
    store.revise.loadedSourceKind = "draft";
    store.revise.loadedRevisionId = String(d.draftId || "");
    store.revise.draftWarning = getDraftStalenessWarning(d, store.workspace.entries);
  } else {
    const entry = store.workspace.entries.find(e => String(e?.revisionId || "") === revId);
    if (!entry || !store.revise.draft) return;
    store.revise.draft = cloneSession({
      ...store.revise.draft,
      marginPercent: entry.marginPercent ?? store.revise.draft.marginPercent,
      inclusionsExclusions: entry.inclusionsExclusions,
      products: entry.products || []
    });
    const split = splitIncExcNotesFromText(entry.notes || "");
    store.revise.baseNotes = split.baseNotes;
    store.revise.sectionNotesText = split.incExcNote;
    store.revise.sectionNotesOpen = Boolean(split.incExcNote);
    store.revise.loadedSourceKind = isApprovedEntry(entry) ? "approved" : "revised";
    store.revise.loadedRevisionId = String(entry.revisionId || "");
    store.revise.draftWarning = "";
  }

  if (session?.reviewId) {
    setWorkingSnapshot(session.reviewId, pkgId, store.revise.loadedSourceKind, store.revise.loadedRevisionId);
  }
  store.revise.activeEditKey = null;
  paintReviseView({ syncHeader });
}

export function commitReviseEditor(key, rawValue, syncHeader) {
  if (store.revise.activeEditKey !== key) return;
  store.revise.activeEditKey = null;
  const draft = store.revise.draft;
  if (!draft) return;

  const parts = key.split(":");
  if (parts[0] === "prod") {
    const prod = draft.products?.[Number(parts[1])];
    const field = parts[2];
    if (!prod) return;
    if (field === "description") prod.description = String(rawValue || "");
    else if (field === "unit") {
      const nextUnit = String(rawValue || "").trim().toUpperCase();
      if (nextUnit) prod.unit = nextUnit;
    } else if (field === "moqBoxMultiple") {
      prod.moqBoxMultiple = Math.max(0, Number(rawValue) || 0);
      recalcProductMetrics(prod);
    } else if (field === "netArea") {
      prod.netArea = Math.max(0, Number(rawValue) || 0);
      recalcProductMetrics(prod);
    } else if (field === "wastePct") {
      prod.wasteRatio = Math.min(99, Math.max(0, Number(rawValue) || 0)) / 100;
      recalcProductMetrics(prod);
    } else if (field === "supplyUnitCostRate") {
      prod.supplyUnitCostRate = Math.max(0, Number(rawValue) || 0);
      recalcProductMetrics(prod);
    }
  } else if (parts[0] === "addon") {
    const pIdx = Number(parts[1]);
    const aIdx = Number(parts[2]);
    const field = parts[3];
    const addon = draft.products?.[pIdx]?.addOns?.[aIdx];
    if (!addon || addon.isTariff) return;
    if (field === "description") addon.description = String(rawValue || "");
    else if (field === "qty") addon.qty = Math.max(0, Number(rawValue) || 0);
    else if (field === "unitCostRate") addon.unitCostRate = Math.max(0, Number(rawValue) || 0);
    recalcProductMetrics(draft.products[pIdx]);
  }
  paintReviseView({ syncHeader });
}

export function stepReviseMargin(delta) {
  const draft = store.revise.draft;
  const input = document.getElementById("marginInput");
  if (!draft || !input) return;
  const next = Math.min(99, Math.max(0, Math.round(((Number(input.value) || 0) + delta) * 100) / 100));
  input.value = String(next);
  draft.marginPercent = next;
  updateReviseSummaryDom();
}

export function updateReviseMarginFromInput(value) {
  const draft = store.revise.draft;
  if (!draft) return;
  draft.marginPercent = clampMarginPct(value);
  updateReviseSummaryDom();
}

export function addReviseProduct(syncHeader) {
  const draft = store.revise.draft;
  if (!draft) return;
  const n = (draft.products || []).length + 1;
  const id = generateId("rev-prod");
  store.workspace.expandedIds.add(id);
  draft.products.push({
    id,
    tag: `REV-${n}`,
    description: `Revised Line Item ${n}`,
    unit: "SF",
    netArea: 0,
    moqBoxMultiple: 0,
    wasteRatio: 0,
    takeoffQty: 0,
    orderQty: 0,
    supplyUnitCostRate: 0,
    parentCost: 0,
    assemblyName: "",
    finishName: "",
    comment: "",
    isNew: true,
    addOns: []
  });
  paintReviseView({ syncHeader });
}

export function removeReviseProduct(pIdx, syncHeader) {
  const draft = store.revise.draft;
  if (!draft?.products?.[pIdx]) return;
  draft.products.splice(pIdx, 1);
  paintReviseView({ syncHeader });
}

export function addReviseAddOn(pIdx, syncHeader) {
  const prod = store.revise.draft?.products?.[pIdx];
  if (!prod) return;
  store.workspace.expandedIds.add(prod.id);
  const addId = generateId("rev-addon");
  prod.addOns.push({
    id: addId,
    lineId: addId,
    description: "New Add-On",
    unit: prod.unit || "EA",
    qtyRule: "Manual",
    baseValueDisplay: "",
    qty: 1,
    unitCostRate: 0,
    calcMode: "",
    ruleValue: 0,
    isTariff: false,
    isNew: true,
    cost: 0
  });
  recalcProductMetrics(prod);
  paintReviseView({ syncHeader });
}

export function removeReviseAddOn(pIdx, aIdx, syncHeader) {
  const prod = store.revise.draft?.products?.[pIdx];
  if (!prod || !Array.isArray(prod.addOns)) return;
  prod.addOns.splice(aIdx, 1);
  recalcProductMetrics(prod);
  paintReviseView({ syncHeader });
}

export function cycleIncExcState(idx, syncHeader) {
  const draft = store.revise.draft;
  if (!draft) return;
  const list = normalizeIncExcItems(draft.inclusionsExclusions);
  const current = list[idx];
  if (!current) return;
  current.state = current.state === "neutral"
    ? "included"
    : (current.state === "included" ? "excluded" : "neutral");
  draft.inclusionsExclusions = list;
  paintReviseView({ syncHeader });
}

export async function saveReviseDraftAction({ showToast, syncHeader }) {
  const session = store.workspace.session;
  const baseline = store.workspace.baseline;
  const draft = store.revise.draft;
  if (!session || !baseline || !draft) return;

  recomputeReviseDerived();
  if (!store.revise.dirty) {
    showToast("No changes to save.");
    return;
  }

  const pkgId = getPackageToken(session) || getPackageToken(baseline);
  const { record, synced, error } = await saveLastRevisionDraft(
    session,
    baseline,
    draft,
    store.revise.baseNotes,
    {
      packageId: pkgId,
      baseSourceKind: store.revise.loadedSourceKind,
      baseRevisionId: store.revise.loadedRevisionId,
      incExcNote: store.revise.sectionNotesText
    }
  );
  store.workspace.lastDraft = record;
  invalidateHistoryCache();
  setWorkingSnapshot(session.reviewId, pkgId, "draft", record.draftId);
  store.revise.draftWarning = getDraftStalenessWarning(record, store.workspace.entries);
  store.revise.draftNoticeDismissed = false;

  showToast(synced ? "Draft saved (local + server)." : `Saved locally only — ${error}`, !synced);
  paintReviseView({ syncHeader });
}

export async function discardSavedDraftInRevise({ showToast, syncHeader }) {
  const session = store.workspace.session;
  if (!session) return;
  const pkgId = getPackageToken(session);
  const res = await clearLastRevisionDraft(session);
  store.workspace.lastDraft = null;
  invalidateHistoryCache();
  store.revise.draftWarning = "";
  store.revise.draftNoticeDismissed = false;
  store.revise.draft = store.workspace.baseline ? cloneSession(store.workspace.baseline) : null;
  const ctx = clearWorkingSnapshotToActive(session.reviewId, pkgId);
  store.revise.loadedSourceKind = ctx.activeSnapshot.kind;
  store.revise.loadedRevisionId = ctx.activeSnapshot.id;
  showToast(res.synced ? "Draft discarded." : `Cleared locally — ${res.error}`, !res.synced);
  paintReviseView({ syncHeader });
}

export function closeDynamicModals(syncHeader = null) {
  stopVoice();
  const mount = document.getElementById("dynamicModalRoot");
  if (mount) mount.innerHTML = "";
  store.revise.pendingPayload = null;
  if (syncHeader && store.revise.draft) {
    syncHeader(store.route.view, store.revise.draft);
  }
}

export function openConfirmRevisionModal(syncHeader) {
  const session = store.workspace.session;
  const baseline = store.workspace.baseline;
  const draft = store.revise.draft;
  if (!session || !baseline || !draft) return;

  recomputeReviseDerived();
  const diff = store.revise.lastDiff;
  const revisionId = generateId("rev");
  const idempotencyKey = revisionId;

  store.revise.pendingPayload = {
    session,
    baseline,
    products: draft.products,
    incExc: normalizeIncExcItems(draft.inclusionsExclusions),
    incExcNote: store.revise.sectionNotesText,
    baseRevisionNotes: store.revise.baseNotes,
    revisionId,
    idempotencyKey
  };

  const mount = document.getElementById("dynamicModalRoot");
  if (!mount) return;
  mount.innerHTML = `
    <div id="confirmRevisionModal" class="modal-backdrop open" data-action="close-dynamic-modal">
      <div class="modal-card modal-card--blue" data-stop-prop="1">
        <div class="overview-header-row">
          <h3 class="modal-title modal-title--blue">Confirm Revision</h3>
          <button type="button" class="btn btn-ghost" data-action="close-dynamic-modal" aria-label="Close">✕</button>
        </div>
        <div class="sub mt-xs">Review changes and notes before sending revision for <strong>${escapeHtml(session.projectName || session.reviewId)}</strong>.</div>
        ${renderDiffStripHtml(diff)}
        <div class="inc-exc-section">
          <div class="overview-line-label mb-xs">Inclusions &amp; Exclusions Notes</div>
          <div class="overview-line-val">${store.revise.sectionNotesText ? escapeHtml(store.revise.sectionNotesText) : `<span class="sub">None</span>`}</div>
        </div>
        <div class="inc-exc-section">
          <div class="overview-header-row mb-xs">
            <label class="overview-line-label" for="confirmRevisionNotesInput">Revision Notes</label>
            <button type="button" class="btn btn-ghost" data-action="toggle-voice" data-textarea-id="confirmRevisionNotesInput" data-status-id="stt-confirm-revise">🎙️ Voice</button>
          </div>
          <textarea id="confirmRevisionNotesInput" class="revise-input" rows="3" placeholder="Summarize why waste %, rates, or new items changed...">${escapeHtml(store.revise.baseNotes)}</textarea>
          <div id="stt-confirm-revise" class="sub mt-xs">Voice STT ready</div>
        </div>
        <div class="modal-actions mt-md">
          <button type="button" class="btn btn-ghost" data-action="close-dynamic-modal">Cancel</button>
          <button id="confirmSendRevisionBtn" type="button" class="btn btn-revise" data-action="confirm-send-revision">Confirm &amp; Send Revision</button>
        </div>
      </div>
    </div>
  `;
  syncHeader("revise", draft);
}

export async function confirmAndSubmitRevision({ showToast, syncHeader }) {
  if (store.revise.submitInFlight || !store.revise.pendingPayload) return;
  store.revise.submitInFlight = true;

  const confirmBtn = document.getElementById("confirmSendRevisionBtn");
  if (confirmBtn) confirmBtn.disabled = true;

  const modalNotes = document.getElementById("confirmRevisionNotesInput");
  const baseNotes = modalNotes ? String(modalNotes.value || "").trim() : store.revise.baseNotes;
  store.revise.baseNotes = baseNotes;

  const { session, baseline, products, incExc, incExcNote, revisionId, idempotencyKey } = store.revise.pendingPayload;
  const combinedNotes = formatCombinedRevisionNotes(baseNotes, incExcNote);
  closeDynamicModals(syncHeader);

  try {
    await postRevisionSubmission(session, baseline, products, combinedNotes, incExc, {
      revisionId,
      idempotencyKey
    });
    const pkgId = getPackageToken(session);
    clearWorkingSnapshotToActive(session.reviewId, pkgId);
    invalidateHistoryCache();
    store.queue.tab = "pending";
    showToast("Revision sent to app notification panel!");
    location.hash = "#/queue";
  } catch (err) {
    showToast(`Revision failed: ${err.message}`, true);
  } finally {
    store.revise.submitInFlight = false;
  }
}

export function openCancelReviseModal(syncHeader) {
  const session = store.workspace.session;
  if (!session) return;
  recomputeReviseDerived();
  if (!store.revise.dirty) {
    location.hash = `#/review/${encodeURIComponent(session.reviewId)}`;
    return;
  }

  const mount = document.getElementById("dynamicModalRoot");
  if (!mount) return;
  mount.innerHTML = `
    <div id="cancelReviseModal" class="modal-backdrop open" data-action="close-dynamic-modal">
      <div class="modal-card modal-card--blue" data-stop-prop="1">
        <div class="overview-header-row">
          <h3 class="modal-title modal-title--blue">Leave Revise Mode?</h3>
          <button type="button" class="btn btn-ghost" data-action="close-dynamic-modal" aria-label="Close">✕</button>
        </div>
        <div class="sub mt-xs">You have unsaved revision changes for <strong>${escapeHtml(session.projectName || session.reviewId)}</strong>. Discard or save your draft before returning to Review mode?</div>
        <div class="modal-actions mt-md">
          <button type="button" class="btn btn-ghost" data-action="close-dynamic-modal">Keep Revising</button>
          <button type="button" class="btn btn-reject" data-action="revise-discard-and-exit">Discard Draft</button>
          <button type="button" class="btn btn-revise" data-action="revise-save-and-exit">Save Draft</button>
        </div>
      </div>
    </div>
  `;
  syncHeader("revise", store.revise.draft);
}

export async function discardReviseAndReturn({ showToast, syncHeader }) {
  const session = store.workspace.session;
  if (!session) return;
  closeDynamicModals();
  const res = await clearLastRevisionDraft(session);
  store.workspace.lastDraft = null;
  invalidateHistoryCache();
  clearWorkingSnapshotToActive(session.reviewId, getPackageToken(session));
  if (!res.synced) showToast(`Draft cleared locally — ${res.error}`, true);
  location.hash = `#/review/${encodeURIComponent(session.reviewId)}`;
  syncHeader("review", session);
}

export async function saveReviseAndReturn({ showToast, syncHeader }) {
  const session = store.workspace.session;
  if (!session) return;
  await saveReviseDraftAction({ showToast, syncHeader });
  closeDynamicModals();
  location.hash = `#/review/${encodeURIComponent(session.reviewId)}`;
}
