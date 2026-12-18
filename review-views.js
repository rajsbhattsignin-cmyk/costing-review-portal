function statusBadge(status) {
  if (status === "approved") return `<span class="badge badge-approved">APPROVED</span>`;
  if (status === "rejected") return `<span class="badge badge-rejected">REJECTED</span>`;
  return `<span class="badge badge-pending">TO REVIEW</span>`;
}

function renderGcChipsHtml(rawGc) {
  const gcs = parseGcList(rawGc);
  if (gcs.length === 0) {
    return `<span class="gc-chip unassigned">UNASSIGNED</span>`;
  }
  return gcs.map(gc => `<span class="gc-chip">${escapeHtml(gc)}</span>`).join("");
}

function buildQueueHtml(pending, done, visible, tab) {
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
          </div>
          ${statusBadge(item.status)}
        </div>
      </div>
    `).join("")}
  `;
}

function buildReviewHtml(session, calc, expandedIds) {
  const summaryMap = new Map(calc.productSummaries.map(s => [s.productId, s]));

  const productCardsHtml = (session.products || []).map(p => {
    const isOpen = expandedIds.has(p.id);
    const ps = summaryMap.get(p.id) || { parentCost: 0, parentProfit: 0, parentSales: 0, pCost: 0, pProfit: 0, pSales: 0, addOnLines: [] };
    const addOnMap = new Map(ps.addOnLines.map(x => [x.id, x]));

    const qtyDetail = p.moqBoxMultiple > 0
      ? `Order <span class="order-qty-num">${escapeHtml(p.orderQty)}</span> ${escapeHtml(p.unit)} (Takeoff ${escapeHtml(p.takeoffQty)}, Box ${escapeHtml(p.moqBoxMultiple)})`
      : `<span class="order-qty-num">${escapeHtml(p.orderQty)}</span> ${escapeHtml(p.unit)} (Takeoff ${escapeHtml(p.takeoffQty)})`;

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

    const assemblyBadge = p.assemblyName
      ? `<span class="status-chip">${escapeHtml(p.assemblyName)}</span>`
      : (p.finishName
        ? `<span class="status-chip unassigned">${escapeHtml(p.finishName)}</span>`
        : `<span class="status-chip unassigned">${(p.addOns || []).length > 0 ? `${p.addOns.length} Add-On(s)` : "No Assembly"}</span>`);

    return `
      <div class="product-card ${isOpen ? "expanded" : ""}">
        <div class="product-top-row" onclick="toggleAccordion('${escapeHtml(p.id)}')">
          <div style="display:flex; align-items:center; flex-wrap:wrap; gap:4px; min-width:0;">
            <span class="legend-tag">${escapeHtml(p.tag)}</span>
            ${assemblyBadge}
          </div>

          <div class="card-actions">
            <span class="rate-chip">${fmtMoney(p.supplyUnitCostRate)}/${escapeHtml(p.unit)}</span>
            <button type="button" class="btn btn-ghost" style="padding:2px 5px;">
              ${isOpen ? "▾" : "▸"}
            </button>
          </div>
        </div>

        <div class="product-desc">${escapeHtml(p.description)}</div>

        <div class="product-metrics-row">
          <div class="qty-stack">
            <div>
              <span class="qty-lbl">Qty: </span>
              <span class="qty-order-val"><span class="order-qty-num">${escapeHtml(p.orderQty)}</span> ${escapeHtml(p.unit)}</span>
              <span class="qty-takeoff-val"> (${escapeHtml(p.takeoffQty)} ${escapeHtml(p.unit)})</span>
            </div>
            <div><span class="qty-lbl">Waste: </span><span class="waste-val">${Math.round(p.wasteRatio * 10000) / 100}%</span></div>
            <div><span class="qty-lbl">Net Area: </span><span class="qty-order-val">${escapeHtml(p.netArea)} ${escapeHtml(p.unit)}</span></div>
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
          <span class="card-totals-label">All-Inclusive Product Total</span>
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

  return `
    <div class="overview-card">
      <div class="overview-header-row">
        <span class="overview-eyebrow">Project Overview</span>
        ${statusBadge(session.status)}
      </div>

      <h1 class="overview-title">${escapeHtml(session.projectName)}</h1>

      <div class="overview-lines">
        <p class="overview-line"><span class="overview-line-label">Address:</span> ${escapeHtml(addressDisplay)}</p>
        <p class="overview-line"><span class="overview-line-label">Due Date:</span> ${escapeHtml(dueDateDisplay)}</p>
        <p class="overview-line"><span class="overview-line-label">Designer:</span> ${escapeHtml(designerDisplay)}</p>
        <p class="overview-line"><span class="overview-line-label">GCs:</span> <span class="gc-chips-wrap">${renderGcChipsHtml(session.gcName)}</span></p>
        <p class="overview-line"><span class="overview-line-label">Scope Notes:</span> ${escapeHtml(scopeDisplay)}</p>
        <p class="overview-line"><span class="overview-line-label">Addendum Notes:</span> ${escapeHtml(addendumDisplay)}</p>
      </div>
    </div>

    <div class="margin-totals-card">
      <div class="margin-bar">
        <div style="min-width:0;">
          <div style="font-weight:700; font-size:13px; color:var(--text);">Margin % Preview</div>
          <div class="sub">Use − / + or type a %</div>
        </div>
        <div class="margin-stepper">
          <button type="button" class="margin-step-btn" aria-label="Decrease Margin" onclick="stepMarginInput(-1)">−</button>
          <input id="marginInput" class="margin-input" type="number" min="0" max="99" step="0.5"
                 value="${escapeHtml(calc.marginPct)}" oninput="updateDashboardMath()" />
          <button type="button" class="margin-step-btn" aria-label="Increase Margin" onclick="stepMarginInput(1)">+</button>
        </div>
      </div>
      <div class="margin-disclaimer">
        Note: Any changes made to Margin % here are strictly for reviewing and value-engineering the quoted totals—they are NOT applied to the underlying costing.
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
          <div class="kpi-val" style="color:var(--blue-soft);">${(session.products || []).length}</div>
        </div>
      </div>
    </div>

    <div class="section-strip">
      <span class="section-title">Scanned Products in Memory (${(session.products || []).length})</span>
      <div style="display:flex; gap:5px; flex-shrink:0;">
        <button type="button" class="btn" onclick="setAllAccordions(true)">Expand All</button>
        <button type="button" class="btn" onclick="setAllAccordions(false)">Collapse All</button>
      </div>
    </div>

    ${productCardsHtml}
  `;
}