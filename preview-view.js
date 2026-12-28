(function (global) {
  "use strict";

  let previewSession = null;
  let previewMeta = {
    reviewId: "",
    kind: "received",
    revisionId: "",
    sourceLabel: "",
    timestamp: "",
    notes: ""
  };
  let previewExpandedIds = new Set();

  function cloneSnapshotSafe(value) {
    if (typeof global.structuredClone === "function") {
      try {
        return global.structuredClone(value);
      } catch {}
    }
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return value;
    }
  }

  function formatPreviewTimestamp(iso) {
    if (typeof global.formatRevisionTimestamp === "function") {
      return global.formatRevisionTimestamp(iso);
    }
    if (!iso) return "—";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString();
  }

  function isApprovedPreviewEntry(entry) {
    const status = String(entry?.status || "").trim().toLowerCase();
    return (
      status === "approved" ||
      status === "pre-approved" ||
      status === "preapproved" ||
      Boolean(entry?.wasApproved || entry?.approvedAt)
    );
  }

  function isOriginalPreviewEntry(entry) {
    if (!entry || typeof entry !== "object") return false;
    if (entry.isOriginalSubmission) return true;
    const id = String(entry.revisionId || "").trim().toLowerCase();
    const status = String(entry.status || "").trim().toUpperCase();
    return id.startsWith("orig-") || status === "ORIGINAL SUBMISSION" || Number(entry.revisionNumber) === 0;
  }

  function buildSnapshotFromHistory(session, historyData, kind, revisionId) {
    const normalizedKind = typeof global.normalizePreviewKind === "function"
      ? global.normalizePreviewKind(kind)
      : String(kind || "received").toLowerCase();
    const revId = String(revisionId || "").trim();
    const entries = Array.isArray(historyData?.entries) ? historyData.entries : [];
    const lastDraft = historyData?.lastDraft || null;
    const originalSub = historyData?.originalSubmission || null;

    if (normalizedKind === "draft" && lastDraft) {
      const base = typeof global.cloneReviseSession === "function"
        ? global.cloneReviseSession({
            ...session,
            marginPercent: lastDraft.marginPercent ?? session.marginPercent,
            inclusionsExclusions: lastDraft.inclusionsExclusions ?? session.inclusionsExclusions,
            products: lastDraft.products || []
          })
        : { ...session, products: lastDraft.products || [] };

      return {
        session: cloneSnapshotSafe(base),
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

    if (normalizedKind === "received") {
      const origEntry = entries.find(e => isOriginalPreviewEntry(e));
      const sourceProducts =
        (Array.isArray(origEntry?.products) && origEntry.products.length > 0 && origEntry.products) ||
        (Array.isArray(originalSub?.products) && originalSub.products.length > 0 && originalSub.products) ||
        session.products ||
        [];
      const marginPercent =
        origEntry?.marginPercent ??
        originalSub?.marginPercent ??
        session.marginPercent ??
        18;
      const incExc =
        origEntry?.inclusionsExclusions ??
        originalSub?.inclusionsExclusions ??
        session.inclusionsExclusions ??
        [];

      const base = typeof global.cloneReviseSession === "function"
        ? global.cloneReviseSession({
            ...session,
            marginPercent,
            inclusionsExclusions: incExc,
            products: sourceProducts
          })
        : { ...session, marginPercent, inclusionsExclusions: incExc, products: sourceProducts };

      return {
        session: cloneSnapshotSafe(base),
        meta: {
          reviewId: session.reviewId,
          kind: "received",
          revisionId: "",
          sourceLabel: "ORIGINAL BASELINE (IMMUTABLE)",
          timestamp: origEntry?.submittedAt || originalSub?.sentAt || session.sentAt || "",
          notes: "Original estimator package as received."
        }
      };
    }

    const matched =
      (revId && entries.find(e => String(e?.revisionId || "").trim() === revId)) ||
      (normalizedKind === "approved" && entries.find(e => isApprovedPreviewEntry(e))) ||
      entries.find(e => !isOriginalPreviewEntry(e)) ||
      null;

    if (matched) {
      const base = typeof global.cloneReviseSession === "function"
        ? global.cloneReviseSession({
            ...session,
            marginPercent: matched.marginPercent ?? session.marginPercent,
            inclusionsExclusions: matched.inclusionsExclusions ?? session.inclusionsExclusions,
            products: matched.products || session.products || []
          })
        : { ...session, products: matched.products || session.products || [] };

      return {
        session: cloneSnapshotSafe(base),
        meta: {
          reviewId: session.reviewId,
          kind: isApprovedPreviewEntry(matched) ? "approved" : "revised",
          revisionId: String(matched.revisionId || ""),
          sourceLabel: `SUBMITTED SNAPSHOT (${matched.revisionId || "REVISION"})`,
          timestamp: matched.submittedAt || "",
          notes: String(matched.notes || "")
        }
      };
    }

    return {
      session: cloneSnapshotSafe(
        typeof global.cloneReviseSession === "function" ? global.cloneReviseSession(session) : session
      ),
      meta: {
        reviewId: session.reviewId,
        kind: "received",
        revisionId: "",
        sourceLabel: "CURRENT PACKAGE (READ-ONLY)",
        timestamp: session.sentAt || "",
        notes: ""
      }
    };
  }

  function togglePreviewAccordion(productId) {
    if (previewExpandedIds.has(productId)) previewExpandedIds.delete(productId);
    else previewExpandedIds.add(productId);
    paintPreviewView();
  }

  function toggleAllPreviewAccordions() {
    const products = previewSession?.products || [];
    const allExpanded = products.length > 0 && products.every(p => previewExpandedIds.has(p.id));
    previewExpandedIds.clear();
    if (!allExpanded) {
      products.forEach(p => previewExpandedIds.add(p.id));
    }
    paintPreviewView();
  }

  function openPreviewInEditMode() {
    const reviewId = previewMeta.reviewId;
    if (!reviewId) return;
    if (typeof global.setPreviewEditHandoff === "function") {
      global.setPreviewEditHandoff(reviewId, previewMeta.kind, previewMeta.revisionId);
    }
    if (previewMeta.kind === "draft") {
      global.reviseLoadDraftOnEntry = true;
    } else if (previewMeta.kind === "approved") {
      global.loadApprovedInReviseMode = true;
    }
    global.location.hash = `#/revise/${encodeURIComponent(reviewId)}`;
  }

  function exitPreviewBack() {
    const reviewId = previewMeta.reviewId;
    if (reviewId) {
      global.location.hash = `#/review/${encodeURIComponent(reviewId)}`;
    } else {
      global.location.hash = "#/queue";
    }
  }

  function buildPreviewHtml(session, calc) {
    const gcChips = typeof global.parseGcList === "function" ? global.parseGcList(session.gcName) : [];
    const gcChipsHtml = gcChips.length
      ? gcChips.map(g => `<span class="gc-chip">${escapeHtml(g)}</span>`).join("")
      : `<span class="gc-chip unassigned">Unassigned</span>`;

    const statusLower = String(session.status || "pending").toLowerCase();
    const badgeClass =
      statusLower === "approved" ? "badge-approved" :
      statusLower === "rejected" ? "badge-rejected" :
      statusLower === "revised" ? "badge-revised" : "badge-pending";

    const incExcList = Array.isArray(session.inclusionsExclusions) ? session.inclusionsExclusions : [];
    const incExcHtml = incExcList.length ? `
      <div style="margin-top:10px; border-top:1px solid var(--border-subtle); padding-top:8px;">
        <div class="overview-header-row" style="margin-bottom:6px;">
          <span class="overview-eyebrow">Inclusions &amp; Exclusions</span>
        </div>
        ${incExcList.map(item => {
          const rawState = String(item?.state || "").trim().toLowerCase();
          const isIncluded = rawState === "included" || rawState === "include" || rawState === "tick" || rawState === "checked";
          const isExcluded = rawState === "excluded" || rawState === "exclude" || rawState === "cross";
          const sym = isIncluded ? "✓" : (isExcluded ? "✕" : "—");
          const lbl = isIncluded ? "Included" : (isExcluded ? "Excluded" : "N/A");
          const cls = isIncluded ? "is-checked" : (isExcluded ? "is-unchecked" : "is-indeterminate");
          const labelText = item?.text || item?.label || item?.key || "";
          return `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:5px 0; border-top:1px solid var(--border-subtle);">
              <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
                <input type="checkbox" class="tristate-checkbox ${cls}" ${isIncluded ? "checked" : ""} disabled />
                <span class="item-title" style="overflow-wrap:anywhere;">${escapeHtml(labelText)}</span>
              </div>
              <span class="sub" style="flex-shrink:0;">${sym} ${lbl}</span>
            </div>
          `;
        }).join("")}
      </div>
    ` : "";

    const summaryById = new Map((calc.productSummaries || []).map(ps => [ps.productId, ps]));
    const products = session.products || [];
    const allExpanded = products.length > 0 && products.every(p => previewExpandedIds.has(p.id));

    const cardsHtml = products.map(p => {
      const isExpanded = previewExpandedIds.has(p.id);
      const ps = summaryById.get(p.id) || {
        parentCost: p.parentCost || 0,
        parentProfit: 0,
        parentSales: 0,
        pCost: p.parentCost || 0,
        pProfit: 0,
        pSales: 0,
        addOnLines: []
      };
      const addOnMap = new Map((ps.addOnLines || []).map(al => [al.id, al]));
      const wastePct = Math.round((Number(p.wasteRatio) || 0) * 10000) / 100;
      const unit = escapeHtml(p.unit || "EA");
      const takeoffRounded = Math.round((Number(p.takeoffQty) || 0) * 100) / 100;
      const orderDisplay = typeof global.formatReviseOrderQtyDisplay === "function"
        ? global.formatReviseOrderQtyDisplay(p)
        : `${p.orderQty ?? p.takeoffQty ?? 0} ${unit}`;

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
            <td class="num" style="color:#86f0dc;">${fmtMoney(al.profit)}</td>
            <td class="num" style="color:var(--gold);">${fmtMoney(al.sales)}</td>
          </tr>
        `;
      }).join("");

      return `
        <div class="product-card ${isExpanded ? "expanded" : ""}">
          <div class="product-top-row" onclick="togglePreviewAccordion('${escapeHtml(p.id)}')">
            <div style="display:flex; align-items:center; gap:6px; min-width:0; flex-wrap:wrap;">
              <span class="toggle-arrow">${isExpanded ? "▾" : "▸"}</span>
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
          ${isExpanded ? `
            <div class="addon-hint">Add-on ledger &amp; line totals (read-only)</div>
            <div class="addon-ledger">
              <table class="quote-table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th class="num">Qty</th>
                    <th class="num">Rate</th>
                    <th class="num">Cost</th>
                    <th class="num">Profit</th>
                    <th class="num">Sales</th>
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

    return `
      <div data-ui-mode="view">
        <div class="overview-card" style="border-color:rgba(130,154,196,0.55); background:#1d2432; text-align:center;">
          <div style="display:flex; flex-direction:column; align-items:center; gap:6px;">
            <span class="overview-eyebrow" style="color:#b8c7e0;">Read-Only Preview · ${escapeHtml(previewMeta.sourceLabel)}</span>
            <div class="sub">${escapeHtml(formatPreviewTimestamp(previewMeta.timestamp))}</div>
            ${previewMeta.notes ? `<div class="sub">Notes: ${escapeHtml(previewMeta.notes)}</div>` : ""}
          </div>
        </div>

        <div id="overviewCard" class="overview-card">
          <div class="overview-header-row">
            <span class="overview-eyebrow">Project Overview</span>
            <span class="badge ${badgeClass}">${escapeHtml(String(session.status || "pending").toUpperCase())}</span>
          </div>
          <h1 class="overview-title">${escapeHtml(session.projectName)}</h1>
          <div class="overview-lines">
            <span class="overview-line-label">Estimator</span>
            <span class="overview-line-val">${escapeHtml(session.ownerEstimatorName || session.ownerEstimatorId || "—")}</span>
            <span class="overview-line-label">Reviewer</span>
            <span class="overview-line-val">${escapeHtml(session.assignedReviewerName || session.assignedReviewerId || "—")}</span>
            <span class="overview-line-label">Address</span>
            <span class="overview-line-val">${escapeHtml(session.projectAddress || "—")}</span>
            <span class="overview-line-label">GC(s)</span>
            <span class="overview-line-val"><span class="gc-chips-wrap">${gcChipsHtml}</span></span>
            <span class="overview-line-label">Due Date</span>
            <span class="overview-line-val">${escapeHtml(session.dueDate || "—")}</span>
            <span class="overview-line-label">Scope</span>
            <span class="overview-line-val">${escapeHtml(session.scopeNotes || "—")}</span>
          </div>
          ${incExcHtml}
        </div>

        <div id="marginTotalsCard" class="margin-totals-card">
          <div class="margin-bar">
            <div>
              <div class="section-title">Project Margin % (Locked)</div>
            </div>
            <div class="margin-stepper">
              <input class="margin-input" type="number" value="${escapeHtml(calc.marginPct)}" disabled />
            </div>
          </div>
          <div class="kpi-grid">
            <div class="kpi-box"><div class="kpi-label">Total Cost</div><div class="kpi-val">${fmtMoney(calc.totalCost)}</div></div>
            <div class="kpi-box"><div class="kpi-label">Est. Profit</div><div class="kpi-val" style="color:var(--teal);">${fmtMoney(calc.totalProfit)}</div></div>
            <div class="kpi-box"><div class="kpi-label">Quoted Sales</div><div class="kpi-val" style="color:var(--gold);">${fmtMoney(calc.totalSales)}</div></div>
            <div class="kpi-box"><div class="kpi-label">Items</div><div class="kpi-val">${products.length}</div></div>
          </div>
        </div>

        <div class="section-strip">
          <span class="section-title">Line Items (${products.length})</span>
          <button type="button" class="btn btn-toggle-all ${allExpanded ? "is-expanded" : ""}" onclick="toggleAllPreviewAccordions()">
            ${allExpanded ? "▾ Collapse All" : "▸ Expand All"}
          </button>
        </div>
        ${cardsHtml || `<div class="empty-state">No line items in this snapshot.</div>`}

        <div class="footer-bar">
          <div class="footer-inner">
            <button type="button" class="btn btn-ghost" onclick="exitPreviewBack()">← Review</button>
            <button type="button" class="btn btn-revise" onclick="openPreviewInEditMode()">Edit</button>
          </div>
        </div>
      </div>
    `;
  }

  function paintPreviewView() {
    const root = document.getElementById("viewRoot");
    if (!root || !previewSession) return;
    if (document?.body) {
      document.body.dataset.uiMode = "view";
    }
    const calc = typeof global.computeTotals === "function"
      ? global.computeTotals(previewSession, previewSession.marginPercent ?? 18)
      : { marginPct: previewSession.marginPercent ?? 18, totalCost: 0, totalProfit: 0, totalSales: 0, productSummaries: [] };
    root.innerHTML = buildPreviewHtml(previewSession, calc);
  }

  async function renderPreview(reviewId, options = {}) {
    const root = document.getElementById("viewRoot");
    const footer = document.getElementById("reviewFooter");
    if (!root) return;
    if (footer) footer.style.display = "none";

    const id = String(reviewId || "").trim();
    const parsed = typeof global.parsePreviewHash === "function" ? global.parsePreviewHash() : null;
    const kind = options.kind || parsed?.kind || "received";
    const revisionId = options.revisionId ?? parsed?.revisionId ?? "";

    root.innerHTML = `<div class="empty-state">Loading read-only preview...</div>`;

    try {
      const baseSession = (global.activeSession && global.activeSession.reviewId === id)
        ? global.activeSession
        : await global.fetchReview(id);

      if (!baseSession) {
        root.innerHTML = `<div class="empty-state">Estimate <strong>${escapeHtml(id)}</strong> not found.</div>`;
        return;
      }

      const pkgId = typeof global.getRevisePackageToken === "function" ? global.getRevisePackageToken(baseSession) : "";
      const historyData = typeof global.fetchRevisionHistory === "function"
        ? await global.fetchRevisionHistory(id, pkgId)
        : { entries: [], lastDraft: null, originalSubmission: null };

      const resolved = buildSnapshotFromHistory(baseSession, historyData, kind, revisionId);
      previewSession = resolved.session;
      previewMeta = resolved.meta;

      previewExpandedIds.clear();
      (previewSession.products || []).forEach(p => previewExpandedIds.add(p.id));

      if (typeof global.syncHeaderBreadcrumb === "function") {
        global.syncHeaderBreadcrumb("preview", previewSession);
      }
      paintPreviewView();
    } catch (err) {
      root.innerHTML = `<div class="empty-state">Could not load preview: ${escapeHtml(err.message)}</div>`;
    }
  }

  if (typeof global.registerPreviewRouteHandler === "function") {
    global.registerPreviewRouteHandler(route => renderPreview(route.reviewId, route));
  }

  global.renderPreview = renderPreview;
  global.togglePreviewAccordion = togglePreviewAccordion;
  global.toggleAllPreviewAccordions = toggleAllPreviewAccordions;
  global.openPreviewInEditMode = openPreviewInEditMode;
  global.exitPreviewBack = exitPreviewBack;
})(window);