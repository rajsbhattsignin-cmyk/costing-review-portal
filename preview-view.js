/**
 * Read-Only Snapshot Preview view & hash helpers.
 * Uses unified canonical kinds ("baseline" | "draft" | "revised" | "approved")
 * while still accepting legacy "?kind=received" URLs.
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
  deepClone,
  filterEntriesForPackage
} from "./utils.js";
import { computeTotals, cloneSession } from "./domain-math.js";
import { fetchReview, fetchRevisionHistory } from "./api.js";
import {
  store,
  beginRouteRequest,
  isCurrentRouteSeq
} from "./store.js";
import { renderProjectOverviewCard, renderMarginTotalsCard } from "./components.js";

export function buildPreviewHash(reviewId, kind = "baseline", revisionId = "") {
  const k = canonicalKind(kind);
  const params = new URLSearchParams({ kind: k });
  const rev = String(revisionId || "").trim();
  if (rev && k !== "baseline") params.set("rev", rev);
  return `#/preview/${encodeURIComponent(String(reviewId || "").trim())}?${params.toString()}`;
}

export function parsePreviewHash(hashStr = location.hash) {
  const raw = String(hashStr || "").replace(/^#/, "");
  const [pathPart, queryPart = ""] = raw.split("?");
  const segments = pathPart.split("/").filter(Boolean);
  if (segments[0] !== "preview" || !segments[1]) return null;

  const params = new URLSearchParams(queryPart);
  const kind = canonicalKind(params.get("kind"));
  const revisionId = kind === "baseline" ? "" : String(params.get("rev") || "").trim();
  return {
    reviewId: decodeURIComponent(segments[1]),
    kind,
    revisionId
  };
}

function buildSnapshotFromHistory(session, historyData, kind, revisionId) {
  const k = canonicalKind(kind);
  const revId = String(revisionId || "").trim();
  const pkgId = getPackageToken(session);
  const entries = filterEntriesForPackage(historyData?.entries || [], pkgId);
  const lastDraft = historyData?.lastDraft || null;
  const originalSub = historyData?.baseline || historyData?.originalSubmission || null;

  if (k === "draft" && lastDraft) {
    const base = cloneSession({
      ...session,
      marginPercent: lastDraft.marginPercent ?? session.marginPercent,
      inclusionsExclusions: lastDraft.inclusionsExclusions ?? session.inclusionsExclusions,
      products: lastDraft.products || []
    });
    return {
      session: deepClone(base),
      meta: {
        reviewId: session.reviewId,
        kind: "draft",
        revisionId: String(lastDraft.draftId || ""),
        sourceLabel: "DRAFT (UNSENT · LOCAL/BACKUP)",
        timestamp: lastDraft.savedAt || "",
        notes: String(lastDraft.notes || "")
      }
    };
  }

  if (k === "baseline") {
    const origEntry = entries.find(e => isOriginalEntry(e));
    const sourceProducts =
      (Array.isArray(origEntry?.products) && origEntry.products.length > 0 && origEntry.products) ||
      (Array.isArray(originalSub?.products) && originalSub.products.length > 0 && originalSub.products) ||
      session.products || [];
    const base = cloneSession({
      ...session,
      marginPercent: origEntry?.marginPercent ?? originalSub?.marginPercent ?? session.marginPercent ?? 18,
      inclusionsExclusions: origEntry?.inclusionsExclusions ?? originalSub?.inclusionsExclusions ?? session.inclusionsExclusions ?? [],
      products: sourceProducts
    });
    return {
      session: deepClone(base),
      meta: {
        reviewId: session.reviewId,
        kind: "baseline",
        revisionId: "",
        sourceLabel: "ORIGINAL BASELINE (IMMUTABLE)",
        timestamp: origEntry?.submittedAt || originalSub?.sentAt || session.sentAt || "",
        notes: "Original estimator package as received."
      }
    };
  }

  const matched =
    (revId && entries.find(e => String(e?.revisionId || "").trim() === revId)) ||
    (k === "approved" && entries.find(e => isApprovedEntry(e))) ||
    entries.find(e => !isOriginalEntry(e)) ||
    null;

  if (matched) {
    const base = cloneSession({
      ...session,
      marginPercent: matched.marginPercent ?? session.marginPercent,
      inclusionsExclusions: matched.inclusionsExclusions ?? session.inclusionsExclusions,
      products: matched.products || session.products || []
    });
    return {
      session: deepClone(base),
      meta: {
        reviewId: session.reviewId,
        kind: isApprovedEntry(matched) ? "approved" : "revised",
        revisionId: String(matched.revisionId || ""),
        sourceLabel: `SUBMITTED SNAPSHOT (${matched.revisionId || "REVISION"})`,
        timestamp: matched.submittedAt || "",
        notes: String(matched.notes || "")
      }
    };
  }

  return {
    session: deepClone(cloneSession(session)),
    meta: {
      reviewId: session.reviewId,
      kind: "baseline",
      revisionId: "",
      sourceLabel: "CURRENT PACKAGE (READ-ONLY)",
      timestamp: session.sentAt || "",
      notes: ""
    }
  };
}

export function paintPreviewView() {
  const root = document.getElementById("viewRoot");
  const session = store.preview.session;
  const meta = store.preview.meta;
  const expanded = store.preview.expandedIds;
  if (!root || !session) return;

  if (document?.body) document.body.dataset.uiMode = "view";
  const calc = computeTotals(session, session.marginPercent ?? 18);
  const summaryById = new Map(calc.productSummaries.map(ps => [ps.productId, ps]));
  const products = session.products || [];
  const allExpanded = products.length > 0 && products.every(p => expanded.has(p.id));

  const cardsHtml = products.map(p => {
    const isOpen = expanded.has(p.id);
    const ps = summaryById.get(p.id) || { parentCost: 0, parentProfit: 0, parentSales: 0, pCost: 0, pProfit: 0, pSales: 0, addOnLines: [] };
    const addOnMap = new Map(ps.addOnLines.map(al => [al.id, al]));
    const wastePct = Math.round((Number(p.wasteRatio) || 0) * 10000) / 100;
    const unit = escapeHtml(p.unit || "EA");
    const takeoffRounded = Math.round((Number(p.takeoffQty) || 0) * 100) / 100;
    const orderDisplay = formatOrderQtyDisplay(p);
    const safeProdId = escapeHtml(p.id);

    const addOnRows = (p.addOns || []).map(a => {
      const al = addOnMap.get(a.id) || { cost: a.cost || 0, profit: 0, sales: 0 };
      return `
        <tr>
          <td>
            <div class="item-title">${escapeHtml(a.description)} ${a.isNew ? `<span class="revise-new-badge">NEW</span>` : ""}</div>
            <div class="item-sub">${escapeHtml(a.qtyRule || "")}</div>
          </td>
          <td class="num">${escapeHtml(a.qty)}</td>
          <td class="num">${fmtMoney(a.unitCostRate)}</td>
          <td class="num">${fmtMoney(al.cost)}</td>
          <td class="num text-profit">${fmtMoney(al.profit)}</td>
          <td class="num text-gold">${fmtMoney(al.sales)}</td>
        </tr>
      `;
    }).join("");

    return `
      <div class="product-card ${isOpen ? "expanded" : ""}">
        <div class="product-top-row" data-action="toggle-preview-accordion" data-product-id="${safeProdId}">
          <div class="flex-row min-w-0">
            <span class="toggle-arrow">${isOpen ? "▾" : "▸"}</span>
            <span class="legend-tag">${escapeHtml(p.tag)}</span>
            ${p.isNew ? `<span class="revise-new-badge">NEW ITEM</span>` : ""}
            <span class="rate-chip">${fmtMoney(p.supplyUnitCostRate)} / ${unit}</span>
          </div>
        </div>
        <div class="product-desc">${escapeHtml(p.description)}</div>
        <div class="product-metrics-row">
          <div class="qty-stack">
            <div><span class="qty-lbl">Order Qty:</span> <span class="qty-order-val">${escapeHtml(orderDisplay)}</span></div>
            <div>
              <span class="qty-net-val">${escapeHtml(p.netArea)} ${unit} (NET)</span>
              <span class="qty-lbl"> + </span>
              <span class="waste-val">${wastePct}%</span><span class="qty-lbl"> Waste</span>
              <span class="qty-lbl"> = </span>
              <span class="qty-takeoff-val">${escapeHtml(takeoffRounded)} ${unit} (Takeoff)</span>
            </div>
          </div>
          <div class="parent-fin-row">
            <div class="fin-col"><span class="fin-lbl cost">Cost</span><span class="fin-val cost">${fmtMoney(ps.parentCost)}</span></div>
            <div class="fin-col"><span class="fin-lbl profit">Profit</span><span class="fin-val profit">${fmtMoney(ps.parentProfit)}</span></div>
            <div class="fin-col"><span class="fin-lbl sales">Sales</span><span class="fin-val sales">${fmtMoney(ps.parentSales)}</span></div>
          </div>
        </div>
        ${isOpen ? `
          <div class="addon-hint">Add-on ledger &amp; line totals (read-only)</div>
          <div class="addon-ledger">
            <table class="quote-table">
              <thead>
                <tr>
                  <th>Item</th><th class="num">Qty</th><th class="num">Rate</th>
                  <th class="num">Cost</th><th class="num">Profit</th><th class="num">Sales</th>
                </tr>
              </thead>
              <tbody>${addOnRows || `<tr><td colspan="6" class="sub">No add-ons</td></tr>`}</tbody>
            </table>
          </div>
        ` : ""}
        <div class="card-totals-strip">
          <span class="card-totals-label">Item Subtotal</span>
          <div class="card-totals-values">
            <div class="fin-col"><span class="fin-lbl cost">Cost</span><span class="fin-val cost">${fmtMoney(ps.pCost)}</span></div>
            <div class="fin-col"><span class="fin-lbl profit">Profit</span><span class="fin-val profit">${fmtMoney(ps.pProfit)}</span></div>
            <div class="fin-col"><span class="fin-lbl sales">Sales</span><span class="fin-val sales">${fmtMoney(ps.pSales)}</span></div>
          </div>
        </div>
      </div>
    `;
  }).join("");

  root.innerHTML = `
    <div data-ui-mode="view">
      <div class="overview-card overview-card--mode-preview">
        <span class="overview-eyebrow overview-eyebrow--banner">Read-Only Preview · ${escapeHtml(meta.sourceLabel)}</span>
        <div class="sub mt-xs">${escapeHtml(formatTimestamp(meta.timestamp))}</div>
        ${meta.notes ? `<div class="sub mt-xs">Notes: ${escapeHtml(meta.notes)}</div>` : ""}
      </div>
      ${renderProjectOverviewCard(session)}
      ${renderMarginTotalsCard(calc, products.length, { editable: false, title: "Project Margin % (Locked)" })}
      <div class="section-strip">
        <span class="section-title">Line Items (${products.length})</span>
        <button type="button" class="btn btn-toggle-all ${allExpanded ? "is-expanded" : ""}" data-action="toggle-all-preview-accordions">
          ${allExpanded ? "▾ Collapse All" : "▸ Expand All"}
        </button>
      </div>
      ${cardsHtml || `<div class="empty-state">No line items in this snapshot.</div>`}
      <div class="footer-bar">
        <div class="footer-inner">
          <button type="button" class="btn btn-ghost" data-action="preview-back">← Review</button>
          <button type="button" class="btn btn-revise" data-action="preview-edit">Edit</button>
        </div>
      </div>
    </div>
  `;
}

export async function renderPreview(reviewId, options = {}, { syncHeader }) {
  const root = document.getElementById("viewRoot");
  const footer = document.getElementById("reviewFooter");
  if (!root) return;
  if (footer) footer.classList.add("is-hidden");

  const id = String(reviewId || "").trim();
  const kind = canonicalKind(options.kind);
  const revisionId = kind === "baseline" ? "" : String(options.revisionId || "").trim();

  root.innerHTML = `<div class="empty-state">Loading read-only preview...</div>`;
  const { seq, signal } = beginRouteRequest();

  try {
    const baseSession = (store.workspace.session?.reviewId === id)
      ? store.workspace.session
      : await fetchReview(id, "", signal);
    if (!isCurrentRouteSeq(seq)) return;

    if (!baseSession) {
      root.innerHTML = `<div class="empty-state">Estimate <strong>${escapeHtml(id)}</strong> not found.</div>`;
      return;
    }

    const pkgId = getPackageToken(baseSession);
    const historyData = await fetchRevisionHistory(id, pkgId, signal);
    if (!isCurrentRouteSeq(seq)) return;

    const resolved = buildSnapshotFromHistory(baseSession, historyData, kind, revisionId);
    store.preview.session = resolved.session;
    store.preview.meta = resolved.meta;
    store.preview.expandedIds.clear();
    (resolved.session.products || []).forEach(p => store.preview.expandedIds.add(p.id));

    syncHeader("preview", resolved.session);
    paintPreviewView();
  } catch (err) {
    if (err?.name === "AbortError" || !isCurrentRouteSeq(seq)) return;
    root.innerHTML = `<div class="empty-state">Could not load preview: ${escapeHtml(err.message)}</div>`;
  }
}
