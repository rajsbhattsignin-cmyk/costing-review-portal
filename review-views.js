function statusBadge(status) {
  if (status === "approved") return `<span class="badge badge-approved">APPROVED</span>`;
  if (status === "rejected") return `<span class="badge badge-rejected">REJECTED</span>`;
  if (status === "revised") return `<span class="badge badge-revised">REVISED &amp; SUBMITTED</span>`;
  return `<span class="badge badge-pending">TO REVIEW</span>`;
}

function renderGcChipsHtml(rawGc) {
  const gcs = parseGcList(rawGc);
  if (gcs.length === 0) {
    return `<span class="gc-chip unassigned">UNASSIGNED</span>`;
  }
  return gcs.map(gc => `<span class="gc-chip">${escapeHtml(gc)}</span>`).join("");
}

function formatReceivedTimestamp(item) {
  const raw = item?.sentAt || item?.updatedAt || "";
  if (!raw) return "Received: Unknown";
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return `Received: ${raw}`;
  return `Received: ${dt.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  })}`;
}

function normalizeReviewIncExcItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map((item, idx) => {
      const rawState = String(item?.state ?? item?.State ?? item?.status ?? item?.Status ?? item?.type ?? "neutral")
        .trim()
        .toLowerCase();
      const state =
        rawState === "included" || rawState === "include" || rawState === "tick" || rawState === "checked" || rawState === "true"
          ? "included"
          : (rawState === "excluded" || rawState === "exclude" || rawState === "cross" || rawState === "unchecked" || rawState === "false"
            ? "excluded"
            : "neutral");
      const label = String(
        item?.label ?? item?.Label ?? item?.title ?? item?.Title ?? item?.name ?? item?.Name ??
        item?.text ?? item?.Text ?? item?.description ?? item?.Description ?? ""
      ).trim();
      const id = String(item?.id ?? item?.Id ?? item?.key ?? item?.Key ?? `inc-exc-${idx + 1}`).trim();
      const looksLikeGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(label);
      const text = label && !looksLikeGuid ? label : (label || id);
      return { id, text, state };
    })
    .filter(x => x.text);
}

function buildQueueHtml(pending, done, visible, tab) {
  const authUser = typeof getAuthUser === "function" ? getAuthUser() : null;
  const role = String(authUser?.role || "").toLowerCase();
  const canDelete = role === "admin" || role === "estimator";

  return `
    <div class="overview-card">
      <div class="overview-eyebrow">Project Overview</div>
      <div class="kpi-grid" style="margin-top:6px;">
        <div class="kpi-box">
          <div class="kpi-label">Left to Review</div>
          <div class="kpi-val" style="color:var(--waste-amber);">${pending.length}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">Done</div>
          <div class="kpi-val" style="color:var(--teal);">${done.length}</div>
        </div>
      </div>
    </div>

    <div class="tabs">
      <div class="tab ${tab === "pending" ? "active" : ""}" onclick="switchQueueTab('pending')">
        Left to Review (${pending.length})
      </div>
      <div class="tab ${tab === "done" ? "active" : ""}" onclick="switchQueueTab('done')">
        Done (${done.length})
      </div>
    </div>

    ${visible.length === 0 ? `
      <div class="empty-state">No quotes in <strong>${tab === "pending" ? "Left to Review" : "Done"}</strong>.</div>
    ` : visible.map(item => `
      <div class="product-card" style="cursor:pointer; margin-bottom:8px;" onclick="location.hash='#/review/${encodeURIComponent(item.reviewId)}'">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
          <div style="min-width:0;">
            <div style="font-weight:700; font-size:12.5px; color:var(--teal); overflow-wrap:anywhere;">${escapeHtml(item.projectName)}</div>
            <div class="sub" style="margin-top:2px;">Margin: <span style="color:var(--blue-soft); font-weight:600;">${escapeHtml(item.marginPercent ?? 18)}%</span></div>
            <div class="sub" style="margin-top:2px;">
  Estimator: <span style="color:var(--text); font-weight:600;">${escapeHtml(item.ownerEstimatorName || item.ownerEstimatorId || "Unknown")}</span>
  · Reviewer: <span style="color:var(--text); font-weight:600;">${escapeHtml(item.assignedReviewerName || item.assignedReviewerId || "Unassigned")}</span>
</div>
            <div class="sub" style="margin-top:2px;">${escapeHtml(formatReceivedTimestamp(item))}</div>
          </div>
          <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
            ${statusBadge(item.status)}
            ${canDelete ? `<button type="button" class="btn btn-reject" onclick="event.stopPropagation(); deleteQueueReview('${escapeHtml(item.reviewId)}', '${escapeHtml(item.ownerEstimatorId || "")}', '${escapeHtml(item.assignedReviewerId || "")}')">Delete</button>` : ""}
          </div>
        </div>
      </div>
    `).join("")}
  `;
}

function buildReviewHtml(session, calc, expandedIds) {
  const summaryMap = new Map(calc.productSummaries.map(s => [s.productId, s]));
  const products = session.products || [];
  const allExpanded = products.length > 0 && products.every(p => expandedIds.has(p.id));

  const productCardsHtml = products.map(p => {
    const isOpen = expandedIds.has(p.id);
    const ps = summaryMap.get(p.id) || { parentCost: 0, parentProfit: 0, parentSales: 0, pCost: 0, pProfit: 0, pSales: 0, addOnLines: [] };
    const addOnMap = new Map(ps.addOnLines.map(x => [x.id, x]));

    const qtyDetail = p.moqBoxMultiple > 0
      ? `Order <span class="order-qty-num">${escapeHtml(p.orderQty)}</span> ${escapeHtml(p.unit)} (Takeoff ${escapeHtml(p.takeoffQty)}, Box ${escapeHtml(p.moqBoxMultiple)})`
      : `<span class="order-qty-num">${escapeHtml(p.orderQty)}</span> ${escapeHtml(p.unit)} (Takeoff ${escapeHtml(p.takeoffQty)})`;

    const wastePct = Math.round(p.wasteRatio * 10000) / 100;

    const addOnRowsHtml = (p.addOns || []).map(a => {
      const lineCalc = addOnMap.get(a.id) || { cost: a.cost, profit: 0, sales: a.cost };
      const qtyLine = a.isTariff ? `${a.ruleValue}% tariff` : `${a.qty} ${a.unit}`;
      const rateLine = a.isTariff ? "Pass-through" : `${fmtMoney(a.unitCostRate)}/${a.unit}`;

      return `
        <tr>
          <td><div class="item-title">${escapeHtml(a.description)}</div></td>
          <td class="num">
            <div class="item-title">${escapeHtml(qtyLine)}</div>
          </td>
          <td class="num" style="color:#b8c0cc;">${escapeHtml(rateLine)}</td>
          <td class="num" style="color:#ffffff; font-weight:700;">${fmtMoney(lineCalc.cost)}</td>
          <td class="num" id="line-profit-${escapeHtml(a.id)}" style="color:#86f0dc; font-weight:700;">${fmtMoney(lineCalc.profit)}</td>
          <td class="num" id="line-sales-${escapeHtml(a.id)}" style="color:var(--gold); font-weight:700;">${fmtMoney(lineCalc.sales)}</td>
        </tr>
      `;
    }).join("");

    return `
      <div class="product-card ${isOpen ? "expanded" : ""}">
        <div class="product-top-row" onclick="toggleAccordion('${escapeHtml(p.id)}')" title="Click to ${isOpen ? "collapse" : "expand"} product breakdown">
          <div style="display:flex; align-items:center; flex-wrap:wrap; gap:6px; min-width:0;">
            <span class="toggle-arrow" aria-hidden="true">${isOpen ? "▾" : "▸"}</span>
            <span class="legend-tag">${escapeHtml(p.tag)}</span>
          </div>

          <div class="card-actions">
            <span class="rate-chip">${fmtMoney(p.supplyUnitCostRate)}/${escapeHtml(p.unit)}</span>
          </div>
        </div>

        <div class="addon-hint">${isOpen ? "Click header above to hide add-on details.." : "Expand section to view add-on details.."}</div>

        <div class="product-desc">${escapeHtml(p.description)}</div>

        <div class="product-metrics-row">
          <div class="qty-stack">
            <div><span class="qty-lbl">Order Qty: </span><span class="qty-order-val">${escapeHtml(p.orderQty)} ${escapeHtml(p.unit)}</span></div>
            <div>
              <span class="qty-net-val">${escapeHtml(p.netArea)} ${escapeHtml(p.unit)}</span>
              <span class="qty-takeoff-val"> (Net) + </span>
              <span class="waste-val">${escapeHtml(wastePct)}%</span>
              <span class="qty-takeoff-val"> (Waste) = </span>
              <span class="qty-takeoff-val">${escapeHtml(p.takeoffQty)} ${escapeHtml(p.unit)} (Takeoff)</span>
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
                    <div class="item-title"><span class="order-qty-num">${escapeHtml(p.orderQty)}</span> ${escapeHtml(p.unit)}</div>
                    <div class="item-sub">Takeoff ${escapeHtml(p.takeoffQty)}</div>
                  </td>
                  <td class="num" style="color:#b8c0cc;">${fmtMoney(p.supplyUnitCostRate)}/${escapeHtml(p.unit)}</td>
                  <td class="num" style="color:#ffffff; font-weight:700;">${fmtMoney(ps.parentCost)}</td>
                  <td class="num" id="line-profit-parent-${escapeHtml(p.id)}" style="color:#86f0dc; font-weight:700;">${fmtMoney(ps.parentProfit)}</td>
                  <td class="num" id="line-sales-parent-${escapeHtml(p.id)}" style="color:var(--gold); font-weight:700;">${fmtMoney(ps.parentSales)}</td>
                </tr>
                ${addOnRowsHtml}
              </tbody>
            </table>
          </div>
        ` : ""}

        <div class="card-totals-strip">
          <span class="card-totals-label">${escapeHtml(p.tag)} SUBTOTAL</span>
          <div class="card-totals-values">
            <div class="fin-col">
              <span class="fin-lbl cost">COST</span>
              <span id="sub-cost-${escapeHtml(p.id)}" class="fin-val cost">${fmtMoney(ps.pCost)}</span>
            </div>
            <div class="fin-col">
              <span class="fin-lbl profit">PROFIT</span>
              <span id="sub-profit-${escapeHtml(p.id)}" class="fin-val profit">${fmtMoney(ps.pProfit)}</span>
            </div>
            <div class="fin-col">
              <span class="fin-lbl sales">SALES</span>
              <span id="sub-sales-${escapeHtml(p.id)}" class="fin-val sales">${fmtMoney(ps.pSales)}</span>
            </div>
          </div>
        </div>
      </div>
    `;
  }).join("");

  const addressDisplay = session.projectAddress || "N/A";
  const dueDateDisplay = session.dueDate || "N/A";
  const designerDisplay = session.designerName || "N/A";
  const scopeDisplay = session.scopeNotes || "N/A";
  const addendumDisplay = session.addendumRevisionNotes || "N/A";
  const estimatorDisplay = session.ownerEstimatorName || session.ownerEstimatorId || "N/A";
  const reviewerDisplay = session.assignedReviewerName || session.assignedReviewerId || "N/A";
  const approvalNotesRaw = String(
    session.approvalNotes ||
    (String(session.status || "").toLowerCase() === "approved" ? (session.overallComment || session.reviewerNotes || "") : "")
  ).trim();
  const approvalNotesDisplay = approvalNotesRaw || "N/A";

  const isHistoryOpen = typeof reviewHistoryOpen !== "undefined" && reviewHistoryOpen;
  const historyEntries = typeof reviewHistoryEntries !== "undefined" && Array.isArray(reviewHistoryEntries) ? reviewHistoryEntries : [];
  const lastDraft = typeof reviewLastSavedDraft !== "undefined" ? reviewLastSavedDraft : null;

  const iconBtnStyle = "width:32px; height:32px; padding:0; display:inline-flex; align-items:center; justify-content:center; border-radius:7px;";
  const historyBtnStyle = isHistoryOpen
    ? `${iconBtnStyle} background:rgba(122,162,247,0.16); border:1px solid rgba(122,162,247,0.45); color:var(--blue-soft);`
    : `${iconBtnStyle} background:rgba(255,255,255,0.03); border:1px solid var(--border); color:#aeb7c6;`;

  const draftRowHtml = lastDraft ? `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:6px 8px; border-bottom:1px solid var(--border-subtle); flex-wrap:wrap; background:rgba(229,192,123,0.08);">
      <div>
        <div class="item-title">${escapeHtml(lastDraft.savedAt ? new Date(lastDraft.savedAt).toLocaleString() : "Saved Draft")} · <span class="badge badge-pending">DRAFT (UNSENT)</span></div>
        <div class="item-sub">${escapeHtml(lastDraft.summary?.headline || "")}${lastDraft.notes ? ` — ${escapeHtml(lastDraft.notes)}` : ""}</div>
      </div>
      <button type="button" class="btn btn-revise" onclick="openDraftInRevise()">Resume Draft</button>
    </div>
  ` : "";

  const historyRowsHtml = historyEntries.length
    ? historyEntries.map(entry => {
        const ts = entry.submittedAt ? new Date(entry.submittedAt).toLocaleString() : "—";
        const statusUpper = String(entry.status || "").trim().toUpperCase();
        const isApprovedEntry = statusUpper === "APPROVED" || statusUpper === "PRE-APPROVED" || statusUpper === "PREAPPROVED" || Boolean(entry.wasApproved || entry.approvedAt);
        const badgeHtml = isApprovedEntry
          ? `<span class="badge badge-approved">APPROVED</span>`
          : `<span class="badge badge-revised">REVISED &amp; SUBMITTED</span>`;
        return `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:6px 8px; border-top:1px solid var(--border-subtle); flex-wrap:wrap;">
            <div>
              <div class="item-title">${escapeHtml(ts)} · ${badgeHtml}</div>
              <div class="item-sub">${escapeHtml(entry.summary?.headline || "")}${entry.notes ? ` — ${escapeHtml(entry.notes)}` : ""}</div>
            </div>
            <button type="button" class="btn btn-ghost" onclick="openReviewHistoryInRevise('${escapeHtml(entry.revisionId)}')">Open in Revise</button>
          </div>
        `;
      }).join("")
    : `<div class="sub" style="padding:6px 2px;">No submitted revisions logged yet.</div>`;

  const historyCardHtml = isHistoryOpen ? `
    <div class="overview-card">
      <div class="overview-header-row">
        <span class="overview-eyebrow">Submitted Revision History (${historyEntries.length})</span>
        <span class="sub">${lastDraft?.savedAt ? `Draft saved: ${escapeHtml(new Date(lastDraft.savedAt).toLocaleString())}` : "No saved draft"}</span>
      </div>
      <div style="margin-top:6px;">${draftRowHtml}${historyRowsHtml}</div>
    </div>
  ` : "";

  const incExcItems = normalizeReviewIncExcItems(
    session.inclusionsExclusions ?? session.InclusionsExclusions ?? session.baselineInclusionsExclusions ?? []
  );
  const incExcHtml = incExcItems.length ? `
    <div style="margin-top:10px; border-top:1px solid var(--border-subtle); padding-top:8px;">
      <div class="overview-header-row" style="margin-bottom:6px;">
        <span class="overview-eyebrow">Inclusions &amp; Exclusions</span>
      </div>
      ${incExcItems.map(item => {
        const stateSymbol = item.state === "included" ? "✓" : (item.state === "excluded" ? "✕" : "—");
        const stateLabel = item.state === "included" ? "Included" : (item.state === "excluded" ? "Excluded" : "N/A");
        const stateClass = item.state === "included" ? "is-checked" : (item.state === "excluded" ? "is-unchecked" : "is-indeterminate");
        return `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:5px 0; border-top:1px solid var(--border-subtle);">
            <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
              <input type="checkbox" class="tristate-checkbox ${stateClass}" aria-checked="${item.state === "included" ? "true" : (item.state === "neutral" ? "mixed" : "false")}" ${item.state === "included" ? "checked" : ""} disabled />
              <span class="item-title" style="overflow-wrap:anywhere;">${escapeHtml(item.text)}</span>
            </div>
            <span class="sub" style="flex-shrink:0;">${stateSymbol} ${stateLabel}</span>
          </div>
        `;
      }).join("")}
    </div>
  ` : "";

  return `
    <div class="overview-card" style="border-color:rgba(130,154,196,0.42); background:#1d2432; text-align:center;">
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
        <span class="overview-eyebrow" style="color:#b8c7e0; flex:1; text-align:center;">Read-Only Review Mode</span>
        <button type="button" style="${historyBtnStyle}" onclick="toggleReviewHistory()" title="${isHistoryOpen ? "Hide Submit History" : "Submit History"}" aria-label="${isHistoryOpen ? "Hide Submit History" : "Submit History"}">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
        </button>
      </div>
    </div>

    ${historyCardHtml}

    <div class="overview-card">
      <div class="overview-header-row">
        <span class="overview-eyebrow">Project Overview</span>
        ${statusBadge(session.status)}
      </div>

      <h1 class="overview-title">${escapeHtml(session.projectName)}</h1>

      <div class="overview-lines">
        <span class="overview-line-label">Estimator</span>
        <p class="overview-line-val">${escapeHtml(estimatorDisplay)}</p>
        <span class="overview-line-label">Reviewer</span>
        <p class="overview-line-val">${escapeHtml(reviewerDisplay)}</p>
        <span class="overview-line-label">Address</span>
        <p class="overview-line-val">${escapeHtml(addressDisplay)}</p>
        <span class="overview-line-label">Due Date</span>
        <p class="overview-line-val">${escapeHtml(dueDateDisplay)}</p>
        <span class="overview-line-label">Designer</span>
        <p class="overview-line-val">${escapeHtml(designerDisplay)}</p>
        <span class="overview-line-label">GCs</span>
        <div class="overview-line-val"><span class="gc-chips-wrap">${renderGcChipsHtml(session.gcName)}</span></div>
        <span class="overview-line-label">Scope Notes</span>
        <p class="overview-line-val">${escapeHtml(scopeDisplay)}</p>
        <span class="overview-line-label">Addendum Notes</span>
        <p class="overview-line-val">${escapeHtml(addendumDisplay)}</p>
        <span class="overview-line-label">Approval Notes</span>
        <p class="overview-line-val">${escapeHtml(approvalNotesDisplay)}</p>
      </div>
      ${incExcHtml}
    </div>

    <div id="marginTotalsCard" class="margin-totals-card">
      <div class="margin-bar">
        <div style="min-width:0;">
          <div style="font-weight:700; font-size:13px; color:var(--text);">Margin % Preview</div>
          <div class="sub">Read-only in Review mode — click Revise Costing to adjust</div>
        </div>
        <div class="margin-stepper">
          <input id="marginInput" class="margin-input" type="number" min="0" max="99" step="0.5"
                 value="${escapeHtml(calc.marginPct)}" disabled />
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-box">
          <div class="kpi-label">Total Cost</div>
          <div id="dashCost" class="kpi-val">${fmtMoney(calc.totalCost)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">Profit ($)</div>
          <div id="dashProfit" class="kpi-val" style="color:#86f0dc;">${fmtMoney(calc.totalProfit)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">Sales Total</div>
          <div id="dashSales" class="kpi-val" style="color:var(--gold);">${fmtMoney(calc.totalSales)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">Products</div>
          <div class="kpi-val" style="color:var(--blue-soft);">${products.length}</div>
        </div>
      </div>
    </div>

    <div class="section-strip">
      <span class="section-title">Scanned Products in Memory (${products.length})</span>
      <div style="display:flex; gap:5px; flex-shrink:0;">
        <button id="toggleAllBtn" type="button" class="btn btn-toggle-all ${allExpanded ? "is-expanded" : ""}" onclick="toggleAllAccordions()">
          ${allExpanded ? "▾ Collapse All" : "▸ Expand All"}
        </button>
      </div>
    </div>

    ${productCardsHtml}
  `;
}