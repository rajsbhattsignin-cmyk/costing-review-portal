const RELAY_BASE_URL = "https://dry-boat-07dc.rajsbhattsignin.workers.dev".replace(/\/+$/, "");

let currentTab = "pending";
let activeSession = null;
let expandedProductIds = new Set();
let openCommentIds = new Set();
let overallCommentOpen = false;
let overviewExpanded = true;
let activeRecognizer = null;
let activeMicBtn = null;

function fmtMoney(val) {
  return "$" + Number(val || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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

function parseGcList(rawGc) {
  if (Array.isArray(rawGc)) {
    return rawGc.map(g => String(g || "").trim()).filter(g => g && g.toUpperCase() !== "UNASSIGNED");
  }
  return String(rawGc || "")
    .split(/[,;/|]+/)
    .map(g => g.trim())
    .filter(g => g && g.toUpperCase() !== "UNASSIGNED");
}

function renderGcChipsHtml(rawGc) {
  const gcs = parseGcList(rawGc);
  if (gcs.length === 0) {
    return `<span class="gc-chip unassigned">UNASSIGNED</span>`;
  }
  return gcs.map(gc => `<span class="gc-chip">${escapeHtml(gc)}</span>`).join("");
}

function computeOrderQty(takeoffQty, moqBoxMultiple) {
  const takeoff = Math.max(0, Number(takeoffQty) || 0);
  const box = Math.max(0, Number(moqBoxMultiple) || 0);
  if (box <= 1e-9 || takeoff <= 1e-9) return Math.round(takeoff * 10000) / 10000;
  const boxesNeeded = Math.max(1, Math.ceil((takeoff / box) - 1e-9));
  return Math.round(boxesNeeded * box * 10000) / 10000;
}

function computeAddOnCost(addOn, parentCost) {
  const calcMode = String(addOn.calcMode || addOn.CalcMode || "");
  const qtyRule = String(addOn.qtyRule || addOn.QtyRule || "");
  const ruleVal = Number(addOn.ruleValue ?? addOn.RuleValue ?? 0) || 0;
  const isTariff = Boolean(addOn.isTariff) ||
    calcMode === "TariffPercent" ||
    qtyRule.trim().toLowerCase() === "tariffs";

  if (isTariff) {
    return Math.round(Math.max(0, parentCost) * (Math.max(0, ruleVal) / 100) * 100) / 100;
  }

  const qty = Math.max(0, Number(addOn.qty ?? addOn.Qty ?? 0) || 0);
  const rate = Math.max(0, Number(addOn.unitCostRate ?? addOn.UnitCostRate ?? 0) || 0);
  return Math.round(qty * rate * 100) / 100;
}

function normalizeSession(raw) {
  if (!raw) return null;
  const reviewId = String(raw.reviewId || raw.ProjectId || "").trim();
  const projectName = String(raw.projectName || raw.ProjectName || "Untitled Project").trim();
  const projectAddress = String(raw.projectAddress || raw.ProjectAddress || "").trim();
  const gcRaw = raw.gcName ?? raw.GCName ?? raw.gcs ?? raw.GCs ?? "";
  const dueDate = String(raw.dueDate || raw.DueDate || "").trim();
  const designerName = String(raw.designerName || raw.DesignerName || "").trim();
  const scopeNotes = String(raw.scopeNotes || raw.ScopeNotes || "").trim();
  const addendumNotes = String(raw.addendumRevisionNotes || raw.AddendumRevisionNotes || raw.addendumNotes || raw.AddendumNotes || "").trim();
  const marginPercent = Math.min(99, Math.max(0, Number(raw.marginPercent ?? raw.MarginPercent ?? 18) || 0));
  const status = String(raw.status || "pending");
  const rawProducts = Array.isArray(raw.products) ? raw.products : (Array.isArray(raw.Products) ? raw.Products : []);

  const products = rawProducts.map((p, pIdx) => {
    const id = String(p.id || p.Id || p.LegendTag || `prod-${pIdx + 1}`);
    const tag = String(p.tag || p.LegendTag || `ITEM-${pIdx + 1}`);
    const description = String(p.description || p.Description || "");
    const unit = String(p.unit || p.Unit || "EA");
    const takeoffQty = Number(p.takeoffQty ?? p.TakeoffQty ?? 0) || 0;
    const wasteRatio = Number(p.wasteRatio ?? p.WasteRatio ?? 0) || 0;
    const netArea = Number(p.netArea ?? p.NetArea ?? takeoffQty) || 0;
    const moqBoxMultiple = Number(p.moqBoxMultiple ?? p.MoqBoxMultiple ?? 0) || 0;
    const orderQty = computeOrderQty(takeoffQty, moqBoxMultiple);
    const supplyRate = Number(p.supplyUnitCostRate ?? p.SupplyUnitCostRate ?? 0) || 0;
    const parentCost = Math.round(orderQty * supplyRate * 100) / 100;

    const rawAddOns = Array.isArray(p.addOns) ? p.addOns : (Array.isArray(p.AppliedAddOns) ? p.AppliedAddOns : []);
    const addOns = rawAddOns.map((a, aIdx) => {
      const calcMode = String(a.calcMode || a.CalcMode || "");
      const qtyRule = String(a.qtyRule || a.QtyRule || "");
      const ruleVal = Number(a.ruleValue ?? a.RuleValue ?? 0) || 0;
      const isTariff = Boolean(a.isTariff) ||
        calcMode === "TariffPercent" ||
        qtyRule.trim().toLowerCase() === "tariffs";
      const qty = Number(a.qty ?? a.Qty ?? 0) || 0;
      const rate = Number(a.unitCostRate ?? a.UnitCostRate ?? 0) || 0;
      const addOnUnit = String(a.unit || a.Unit || "EA");
      const cost = computeAddOnCost({ ...a, isTariff, qty, unitCostRate: rate, calcMode, qtyRule, ruleValue: ruleVal }, parentCost);

      return {
        id: String(a.id || a.LineId || `${id}-addon-${aIdx + 1}`),
        lineId: String(a.lineId || a.LineId || `${id}-addon-${aIdx + 1}`),
        description: String(a.description || a.Description || `Line Item ${aIdx + 1}`),
        unit: addOnUnit,
        qtyRule: qtyRule || "Takeoff Qty",
        qty,
        unitCostRate: rate,
        calcMode,
        ruleValue: ruleVal,
        isTariff,
        cost
      };
    });

    const legacyNotes = [
      p.comment,
      ...(Array.isArray(p.bases) ? p.bases.map(b => b.comment) : []),
      ...rawAddOns.map(a => a.comment)
    ].filter(Boolean).join(" | ");

    return {
      id,
      tag,
      description,
      unit,
      takeoffQty,
      wasteRatio,
      netArea,
      moqBoxMultiple,
      orderQty,
      supplyUnitCostRate: supplyRate,
      parentCost,
      assemblyName: String(p.appliedAssemblyName || p.AppliedAssemblyName || p.assemblyName || ""),
      comment: String(p.comment ?? legacyNotes ?? ""),
      addOns
    };
  });

  return {
    reviewId,
    projectId: reviewId,
    projectName,
    projectAddress,
    gcName: parseGcList(gcRaw).join(" | "),
    dueDate,
    designerName,
    scopeNotes,
    addendumRevisionNotes: addendumNotes,
    marginPercent,
    status,
    sentAt: raw.sentAt || raw.SavedAtUtc || "",
    reviewedAt: raw.reviewedAt || "",
    overallComment: String(raw.overallComment || ""),
    products
  };
}

async function fetchQueue() {
  const res = await fetch(`${RELAY_BASE_URL}/api/queue`);
  if (!res.ok) throw new Error(`Queue request failed (${res.status})`);
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

async function fetchReview(id) {
  const res = await fetch(`${RELAY_BASE_URL}/api/review?id=${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Review request failed (${res.status})`);
  const raw = await res.json();
  return normalizeSession(raw);
}

async function postReviewSubmission(session) {
  const productComments = (session.products || [])
    .filter(p => p.comment && p.comment.trim())
    .map(p => ({
      productId: p.id,
      tag: p.tag,
      description: p.description,
      comment: p.comment.trim()
    }));

  const signalPayload = {
    ...session,
    reviewSignal: {
      reviewId: session.reviewId,
      projectId: session.projectId,
      projectName: session.projectName,
      decision: session.status,
      decisionLabel: session.status === "approved" ? "APPROVED" : "REJECTED",
      decidedAt: session.reviewedAt,
      marginPercent: session.marginPercent,
      overallComment: String(session.overallComment || "").trim(),
      productComments,
      hasReasons: Boolean((session.overallComment && session.overallComment.trim()) || productComments.length > 0),
      notifyTarget: "notification_panel"
    }
  };

  const res = await fetch(`${RELAY_BASE_URL}/api/review/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(signalPayload)
  });
  if (!res.ok) throw new Error(`Submit failed (${res.status})`);
  return await res.json();
}

function lineSales(cost, divisor, isTariff) {
  if (isTariff || divisor <= 0.0001) return Math.round(cost * 100) / 100;
  return Math.round((cost / divisor) * 100) / 100;
}

function computeTotals(session, marginPct) {
  const m = Math.min(99, Math.max(0, Number(marginPct) || 0));
  const divisor = 1 - (m / 100);

  let totalCost = 0;
  let totalProfit = 0;
  let totalSales = 0;

  const productSummaries = (session.products || []).map(p => {
    const parentCost = Number(p.parentCost) || 0;
    const parentSales = lineSales(parentCost, divisor, false);
    const parentProfit = Math.round((parentSales - parentCost) * 100) / 100;

    let addOnCost = 0;
    let addOnSales = 0;

    const addOnLines = (p.addOns || []).map(a => {
      const c = computeAddOnCost(a, parentCost);
      const s = lineSales(c, divisor, a.isTariff);
      const profit = Math.round((s - c) * 100) / 100;
      a.cost = c;
      addOnCost += c;
      addOnSales += s;
      return { id: a.id, cost: c, profit, sales: s };
    });

    const pCost = Math.round((parentCost + addOnCost) * 100) / 100;
    const pSales = Math.round((parentSales + addOnSales) * 100) / 100;
    const pProfit = Math.round((pSales - pCost) * 100) / 100;

    totalCost += pCost;
    totalProfit += pProfit;
    totalSales += pSales;

    return { productId: p.id, parentCost, parentProfit, parentSales, pCost, pProfit, pSales, addOnLines };
  });

  return {
    marginPct: m,
    totalCost: Math.round(totalCost * 100) / 100,
    totalProfit: Math.round(totalProfit * 100) / 100,
    totalSales: Math.round(totalSales * 100) / 100,
    productSummaries
  };
}

function updateDashboardMath() {
  if (!activeSession) return;
  const input = document.getElementById("marginInput");
  if (!input) return;

  syncDraftComments();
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
      const mSalesEl = document.getElementById(`m-sales-${al.id}`);
      const mProfitEl = document.getElementById(`m-profit-${al.id}`);
      if (profitEl) profitEl.textContent = fmtMoney(al.profit);
      if (salesEl) salesEl.textContent = fmtMoney(al.sales);
      if (mSalesEl) mSalesEl.textContent = fmtMoney(al.sales);
      if (mProfitEl) mProfitEl.textContent = fmtMoney(al.profit);
    });
  });
}

function syncDraftComments() {
  if (!activeSession) return;
  const overallEl = document.getElementById("c-overall");
  if (overallEl) activeSession.overallComment = overallEl.value;

  (activeSession.products || []).forEach(p => {
    const el = document.getElementById(`c-prod-${p.id}`);
    if (el) p.comment = el.value;
  });
}

function toggleOverviewSection() {
  syncDraftComments();
  overviewExpanded = !overviewExpanded;
  renderReview(activeSession.reviewId, false);
}

function toggleAccordion(productId) {
  syncDraftComments();
  if (expandedProductIds.has(productId)) expandedProductIds.delete(productId);
  else expandedProductIds.add(productId);
  renderReview(activeSession.reviewId, false);
}

function toggleCommentDrawer(event, productId) {
  event.stopPropagation();
  syncDraftComments();
  if (openCommentIds.has(productId)) {
    openCommentIds.delete(productId);
  } else {
    openCommentIds.add(productId);
    expandedProductIds.add(productId);
  }
  renderReview(activeSession.reviewId, false);
}

function toggleOverallComment(event) {
  if (event) event.stopPropagation();
  syncDraftComments();
  overallCommentOpen = !overallCommentOpen;
  renderReview(activeSession.reviewId, false);
}

function setAllAccordions(expand) {
  syncDraftComments();
  expandedProductIds.clear();
  if (expand && activeSession) {
    (activeSession.products || []).forEach(p => expandedProductIds.add(p.id));
  }
  renderReview(activeSession.reviewId, false);
}

function statusBadge(status) {
  if (status === "approved") return `<span class="badge badge-approved">APPROVED</span>`;
  if (status === "rejected") return `<span class="badge badge-rejected">REJECTED</span>`;
  return `<span class="badge badge-pending">TO REVIEW</span>`;
}

function switchQueueTab(tab) {
  currentTab = tab;
  renderQueue();
}

async function renderQueue() {
  activeSession = null;
  document.getElementById("reviewFooter").style.display = "none";
  document.getElementById("modeSubtitle").textContent = "Queue • Tap to open quote";

  const root = document.getElementById("viewRoot");
  root.innerHTML = `<div class="empty-state">Loading quote queue...</div>`;

  try {
    const items = await fetchQueue();
    const pending = items.filter(x => x.status === "pending");
    const done = items.filter(x => x.status !== "pending");
    const visible = currentTab === "pending" ? pending : done;

    root.innerHTML = `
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
        <div class="tab ${currentTab === "pending" ? "active" : ""}" onclick="switchQueueTab('pending')">
          Left to Review (${pending.length})
        </div>
        <div class="tab ${currentTab === "done" ? "active" : ""}" onclick="switchQueueTab('done')">
          Done (${done.length})
        </div>
      </div>

      ${visible.length === 0 ? `
        <div class="empty-state">No quotes in <strong>${currentTab === "pending" ? "Left to Review" : "Done"}</strong>.</div>
      ` : visible.map(item => `
        <div class="product-card" style="cursor:pointer; margin-bottom:8px;" onclick="location.hash='#/review/${encodeURIComponent(item.reviewId)}'">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
            <div style="min-width:0;">
              <div style="font-weight:700; font-size:13px; color:var(--teal); overflow-wrap:anywhere;">${escapeHtml(item.projectName)}</div>
              <div class="sub" style="margin-top:2px;">Margin: <span style="color:var(--blue-soft); font-weight:600;">${escapeHtml(item.marginPercent ?? 18)}%</span></div>
            </div>
            ${statusBadge(item.status)}
          </div>
        </div>
      `).join("")}
    `;
  } catch (err) {
    root.innerHTML = `<div class="empty-state">Could not load queue: ${escapeHtml(err.message)}</div>`;
  }
}

async function renderReview(reviewId, reloadFromServer = true) {
  const root = document.getElementById("viewRoot");

  if (reloadFromServer || !activeSession) {
    document.getElementById("reviewFooter").style.display = "none";
    document.getElementById("modeSubtitle").textContent = "Loading quote...";
    root.innerHTML = `<div class="empty-state">Loading quote breakdown...</div>`;

    try {
      activeSession = await fetchReview(reviewId);
      expandedProductIds.clear();
      openCommentIds.clear();
      if (activeSession && Array.isArray(activeSession.products)) {
        activeSession.products.forEach(p => {
          expandedProductIds.add(p.id);
          if (p.comment && p.comment.trim()) openCommentIds.add(p.id);
        });
        overallCommentOpen = Boolean(activeSession.overallComment && activeSession.overallComment.trim());
      }
    } catch (err) {
      root.innerHTML = `<div class="empty-state">Failed to load quote: ${escapeHtml(err.message)}</div>`;
      return;
    }
  }

  if (!activeSession) {
    document.getElementById("reviewFooter").style.display = "none";
    root.innerHTML = `<div class="empty-state">Quote <strong>${escapeHtml(reviewId)}</strong> not found.</div>`;
    return;
  }

  document.getElementById("reviewFooter").style.display = "block";
  document.getElementById("modeSubtitle").textContent = `← Queue  •  ${activeSession.projectName}`;

  const calc = computeTotals(activeSession, activeSession.marginPercent);
  const summaryMap = new Map(calc.productSummaries.map(s => [s.productId, s]));

  const productCardsHtml = (activeSession.products || []).map(p => {
    const isOpen = expandedProductIds.has(p.id);
    const isCommentOpen = openCommentIds.has(p.id);
    const hasComment = Boolean(p.comment && p.comment.trim());
    const ps = summaryMap.get(p.id) || { parentCost: 0, parentProfit: 0, parentSales: 0, pCost: 0, pProfit: 0, pSales: 0, addOnLines: [] };
    const addOnMap = new Map(ps.addOnLines.map(x => [x.id, x]));

    const qtyDetail = p.moqBoxMultiple > 0
      ? `Order ${p.orderQty} ${p.unit} (Takeoff ${p.takeoffQty}, Box ${p.moqBoxMultiple})`
      : `${p.orderQty} ${p.unit} (Takeoff ${p.takeoffQty})`;

    const mobileAddOnRowsHtml = (p.addOns || []).map(a => {
      const lineCalc = addOnMap.get(a.id) || { cost: a.cost, profit: 0, sales: a.cost };
      const qtyLine = a.isTariff ? `${a.ruleValue}% tariff` : `${a.qty} ${a.unit}`;
      const basisLine = a.qtyRule || "Takeoff Qty";
      const rateLine = a.isTariff ? "Pass-through" : `${fmtMoney(a.unitCostRate)}/${a.unit}`;

      return `
        <div class="addon-m-row">
          <div class="addon-m-top">
            <div class="addon-m-title">${escapeHtml(a.description)}</div>
            <div class="addon-m-amt">
              <div id="m-sales-${escapeHtml(a.id)}" class="addon-m-sales">${fmtMoney(lineCalc.sales)}</div>
              <div class="addon-m-cost">Cost ${fmtMoney(lineCalc.cost)}</div>
            </div>
          </div>
          <div class="addon-m-meta">
            <span>Qty: <strong style="color:var(--text-secondary);">${escapeHtml(qtyLine)}</strong> (${escapeHtml(basisLine)})</span>
            <span>Rate: <strong style="color:#b8c0cc;">${escapeHtml(rateLine)}</strong></span>
            <span>Profit: <strong id="m-profit-${escapeHtml(a.id)}" style="color:#86f0dc;">${fmtMoney(lineCalc.profit)}</strong></span>
          </div>
        </div>
      `;
    }).join("");

    const desktopAddOnRowsHtml = (p.addOns || []).map(a => {
      const lineCalc = addOnMap.get(a.id) || { cost: a.cost, profit: 0, sales: a.cost };
      const qtyLine = a.isTariff ? `${a.ruleValue}% tariff` : `${a.qty} ${a.unit}`;
      const basisLine = a.qtyRule || "Takeoff Qty";
      const rateLine = a.isTariff ? "Pass-through" : `${fmtMoney(a.unitCostRate)}/${a.unit}`;

      return `
        <tr>
          <td><div class="item-title">${escapeHtml(a.description)}</div></td>
          <td class="num">
            <div class="item-title">${escapeHtml(qtyLine)}</div>
            <div class="item-sub">${escapeHtml(basisLine)}</div>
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
      : `<span class="status-chip unassigned">${(p.addOns || []).length > 0 ? `${p.addOns.length} Add-On(s)` : "No Assembly"}</span>`;

    return `
      <div class="product-card ${isOpen ? "expanded" : ""}">
        <div class="product-top-row" onclick="toggleAccordion('${escapeHtml(p.id)}')">
          <div style="display:flex; align-items:center; flex-wrap:wrap; gap:5px; min-width:0;">
            <span class="legend-tag">${escapeHtml(p.tag)}</span>
            ${assemblyBadge}
          </div>

          <div class="card-actions">
            <button type="button"
                    class="btn btn-comment-toggle ${hasComment || isCommentOpen ? "has-note" : ""}"
                    title="Note / Reason for ${escapeHtml(p.tag)}"
                    onclick="toggleCommentDrawer(event, '${escapeHtml(p.id)}')">
              💬${hasComment ? " •" : ""}
            </button>
            <span class="rate-chip">${fmtMoney(p.supplyUnitCostRate)}/${escapeHtml(p.unit)}</span>
            <button type="button" class="btn btn-ghost" style="padding:3px 6px;">
              ${isOpen ? "▾" : "▸"}
            </button>
          </div>
        </div>

        <div class="product-desc">${escapeHtml(p.description)}</div>

        <div class="product-metrics-row">
          <div class="qty-stack">
            <div><span class="qty-lbl">Qty: </span><span class="qty-val">${escapeHtml(p.orderQty)} ${escapeHtml(p.unit)}</span></div>
            <div><span class="qty-lbl">Waste: </span><span class="waste-val">${Math.round(p.wasteRatio * 10000) / 100}%</span></div>
            <div><span class="qty-lbl">Net Area: </span><span class="qty-val">${escapeHtml(p.netArea)} ${escapeHtml(p.unit)}</span></div>
          </div>

          <div class="parent-fin-row">
            <div class="fin-col">
              <span class="fin-lbl cost">COST</span>
              <span class="fin-val cost">${fmtMoney(ps.parentCost)}</span>
            </div>
            <div class="fin-col">
              <span class="fin-lbl profit">PROFIT</span>
              <span id="line-profit-parent-${escapeHtml(p.id)}" class="fin-val profit">${fmtMoney(ps.parentProfit)}</span>
            </div>
            <div class="fin-col">
              <span class="fin-lbl sales">SALES</span>
              <span id="line-sales-parent-${escapeHtml(p.id)}" class="fin-val sales">${fmtMoney(ps.parentSales)}</span>
            </div>
          </div>
        </div>

        ${isOpen ? `
          <div class="addon-ledger">
            <div class="addon-mobile-list">
              <div class="addon-m-row">
                <div class="addon-m-top">
                  <div class="addon-m-title">Supply — ${escapeHtml(p.tag)}</div>
                  <div class="addon-m-amt">
                    <div class="addon-m-sales">${fmtMoney(ps.parentSales)}</div>
                    <div class="addon-m-cost">Cost ${fmtMoney(ps.parentCost)}</div>
                  </div>
                </div>
                <div class="addon-m-meta">
                  <span>Qty: <strong style="color:var(--text-secondary);">${escapeHtml(qtyDetail)}</strong></span>
                  <span>Rate: <strong style="color:#b8c0cc;">${fmtMoney(p.supplyUnitCostRate)}/${escapeHtml(p.unit)}</strong></span>
                  <span>Profit: <strong style="color:#86f0dc;">${fmtMoney(ps.parentProfit)}</strong></span>
                </div>
              </div>
              ${mobileAddOnRowsHtml}
            </div>

            <table class="quote-table addon-desktop-table">
              <thead>
                <tr>
                  <th>ITEM</th>
                  <th class="num col-basis">QTY / BASIS</th>
                  <th class="num col-rate">RATE</th>
                  <th class="num col-amt">COST</th>
                  <th class="num col-amt">PROFIT</th>
                  <th class="num col-amt">SALES</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <div class="item-title">Supply — ${escapeHtml(p.tag)}</div>
                    <div class="item-sub">${escapeHtml(qtyDetail)}</div>
                  </td>
                  <td class="num">
                    <div class="item-title">${escapeHtml(p.orderQty)} ${escapeHtml(p.unit)}</div>
                    <div class="item-sub">Takeoff ${escapeHtml(p.takeoffQty)}</div>
                  </td>
                  <td class="num" style="color:#b8c0cc;">${fmtMoney(p.supplyUnitCostRate)}/${escapeHtml(p.unit)}</td>
                  <td class="num" style="color:#ffffff; font-weight:700;">${fmtMoney(ps.parentCost)}</td>
                  <td class="num" style="color:#86f0dc; font-weight:700;">${fmtMoney(ps.parentProfit)}</td>
                  <td class="num" style="color:var(--gold); font-weight:700;">${fmtMoney(ps.parentSales)}</td>
                </tr>
                ${desktopAddOnRowsHtml}
              </tbody>
            </table>
          </div>
        ` : ""}

        <div class="card-totals-strip">
          <div class="fin-col">
            <span class="fin-lbl cost">COST</span>
            <span id="sub-cost-${escapeHtml(p.id)}" class="fin-val cost" style="font-size:11px;">${fmtMoney(ps.pCost)}</span>
          </div>
          <div class="fin-col">
            <span class="fin-lbl profit">PROFIT</span>
            <span id="sub-profit-${escapeHtml(p.id)}" class="fin-val profit" style="font-size:11px;">${fmtMoney(ps.pProfit)}</span>
          </div>
          <div class="fin-col">
            <span class="fin-lbl sales">SALES</span>
            <span id="sub-sales-${escapeHtml(p.id)}" class="fin-val sales" style="font-size:12px;">${fmtMoney(ps.pSales)}</span>
          </div>
        </div>

        ${isCommentOpen ? `
          <div class="comment-drawer">
            <div class="comment-toolbar">
              <span id="stt-${escapeHtml(p.id)}" class="stt-status">Note / reason for <strong style="color:var(--teal);">${escapeHtml(p.tag)}</strong></span>
              <button type="button" class="btn btn-mic" onclick="toggleVoice('c-prod-${escapeHtml(p.id)}', 'stt-${escapeHtml(p.id)}', this)">🎙️ Voice</button>
            </div>
            <textarea id="c-prod-${escapeHtml(p.id)}" placeholder="Notes or rejection reason for ${escapeHtml(p.tag)}...">${escapeHtml(p.comment || "")}</textarea>
          </div>
        ` : ""}
      </div>
    `;
  }).join("");

  const hasOverall = Boolean(activeSession.overallComment && activeSession.overallComment.trim());
  const addressDisplay = activeSession.projectAddress || "N/A";
  const dueDateDisplay = activeSession.dueDate || "N/A";
  const designerDisplay = activeSession.designerName || "N/A";
  const scopeDisplay = activeSession.scopeNotes || "N/A";
  const addendumDisplay = activeSession.addendumRevisionNotes || "N/A";
  const gcSummaryText = parseGcList(activeSession.gcName).join(", ") || "UNASSIGNED";

  root.innerHTML = `
    <div class="overview-card ${overviewExpanded ? "" : "collapsed-floating"}">
      <div class="overview-header-row" onclick="toggleOverviewSection()">
        <span class="overview-eyebrow">Project Overview</span>
        <div style="display:flex; align-items:center; gap:5px; flex-shrink:0;">
          <button type="button"
                  class="btn btn-comment-toggle ${hasOverall || overallCommentOpen ? "has-note" : ""}"
                  onclick="toggleOverallComment(event)">
            💬 Note${hasOverall ? " •" : ""}
          </button>
          ${statusBadge(activeSession.status)}
          <span class="btn btn-ghost" style="padding:2px 6px; font-size:10.5px;">
            ${overviewExpanded ? "▴" : "▾"}
          </span>
        </div>
      </div>

      ${overviewExpanded ? `
        <h1 class="overview-title">${escapeHtml(activeSession.projectName)}</h1>

        <div class="overview-details-grid">
          <div class="overview-field-box">
            <div class="overview-field-label">Project Address</div>
            <div class="overview-field-val">${escapeHtml(addressDisplay)}</div>
          </div>

          <div class="overview-field-box">
            <div class="overview-field-label">Due Date &amp; Designer</div>
            <div class="overview-field-val">Due: <strong>${escapeHtml(dueDateDisplay)}</strong> &nbsp;|&nbsp; Designer: <strong>${escapeHtml(designerDisplay)}</strong></div>
          </div>

          <div class="overview-field-box full-span">
            <div class="overview-field-label">General Contractors (GCs)</div>
            <div class="gc-chips-wrap">${renderGcChipsHtml(activeSession.gcName)}</div>
          </div>

          <div class="overview-field-box full-span">
            <div class="overview-field-label">Scope Notes</div>
            <div class="overview-field-val">${escapeHtml(scopeDisplay)}</div>
          </div>

          <div class="overview-field-box full-span">
            <div class="overview-field-label">Addendum Notes</div>
            <div class="overview-field-val">${escapeHtml(addendumDisplay)}</div>
          </div>
        </div>

        <div class="margin-bar">
          <div style="min-width:0;">
            <div style="font-weight:700; font-size:11.5px; color:var(--text);">Margin %</div>
            <div class="sub">Adjust to preview Profit &amp; Sales</div>
          </div>
          <div style="display:flex; align-items:center; gap:5px; flex-shrink:0;">
            <input id="marginInput" class="margin-input" type="number" min="0" max="99" step="0.5"
                   value="${escapeHtml(calc.marginPct)}" oninput="updateDashboardMath()" />
            <span class="sub" style="font-weight:700; color:var(--blue-soft);">%</span>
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
            <div class="kpi-val" style="color:var(--blue-soft);">${(activeSession.products || []).length}</div>
          </div>
        </div>
      ` : `
        <div class="collapsed-summary-bar" onclick="toggleOverviewSection()">
          <div class="collapsed-summary-fields">
            <span class="collapsed-field" style="font-weight:700; color:var(--teal);">${escapeHtml(activeSession.projectName)}</span>
            <span class="collapsed-field"><strong>Address:</strong> ${escapeHtml(addressDisplay)}</span>
            <span class="collapsed-field"><strong>GCs:</strong> ${escapeHtml(gcSummaryText)}</span>
            <span class="collapsed-field"><strong>Designer:</strong> ${escapeHtml(designerDisplay)}</span>
            <span class="collapsed-field"><strong>Due:</strong> ${escapeHtml(dueDateDisplay)}</span>
            <span class="collapsed-field"><strong>Sales:</strong> <span style="color:var(--gold); font-weight:700;">${fmtMoney(calc.totalSales)}</span></span>
          </div>
        </div>
      `}

      ${overallCommentOpen ? `
        <div class="comment-drawer">
          <div class="comment-toolbar">
            <span id="stt-overall" class="stt-status">Overall note / rejection reason</span>
            <button type="button" class="btn btn-mic" onclick="toggleVoice('c-overall', 'stt-overall', this)">🎙️ Voice</button>
          </div>
          <textarea id="c-overall" placeholder="Overall review notes or rejection reason...">${escapeHtml(activeSession.overallComment || "")}</textarea>
        </div>
      ` : ""}
    </div>

    <div class="section-strip">
      <span class="section-title">Scanned Products in Memory (${(activeSession.products || []).length})</span>
      <div style="display:flex; gap:5px; flex-shrink:0;">
        <button type="button" class="btn" onclick="setAllAccordions(true)">Expand All</button>
        <button type="button" class="btn" onclick="setAllAccordions(false)">Collapse All</button>
      </div>
    </div>

    ${productCardsHtml}
  `;
}

async function submitReview(newStatus) {
  if (!activeSession) return;
  stopVoice();
  syncDraftComments();

  const marginInput = document.getElementById("marginInput");
  if (marginInput) {
    activeSession.marginPercent = Math.min(99, Math.max(0, Number(marginInput.value) || 0));
  }

  activeSession.status = newStatus;
  activeSession.reviewedAt = new Date().toISOString();

  if (activeSession.overallComment && activeSession.overallComment.trim()) {
    overallCommentOpen = true;
  }
  (activeSession.products || []).forEach(p => {
    if (p.comment && p.comment.trim()) {
      openCommentIds.add(p.id);
      expandedProductIds.add(p.id);
    }
  });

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
      syncDraftComments();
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
  const hash = (location.hash || "#/queue").replace(/^#/, "");
  const parts = hash.split("/").filter(Boolean);
  if (parts[0] === "review" && parts[1]) {
    await renderReview(decodeURIComponent(parts[1]), true);
  } else {
    await renderQueue();
  }
}

window.addEventListener("hashchange", render);
window.addEventListener("load", render);