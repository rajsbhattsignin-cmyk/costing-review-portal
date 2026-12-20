let reviseBaseline = null;
let reviseDraftProducts = [];

function cloneReviseProducts(products) {
  return (products || []).map((p, idx) => ({
    id: p.id || `prod-${idx + 1}`,
    tag: p.tag || `ITEM-${idx + 1}`,
    description: p.description || "",
    unit: p.unit || "SF",
    takeoffQty: Number(p.takeoffQty) || 0,
    wasteRatio: Number(p.wasteRatio) || 0,
    netArea: Number(p.netArea ?? p.takeoffQty) || 0,
    moqBoxMultiple: Number(p.moqBoxMultiple) || 0,
    orderQty: computeOrderQty(p.takeoffQty, p.moqBoxMultiple),
    supplyUnitCostRate: Number(p.supplyUnitCostRate) || 0,
    isNew: Boolean(p.isNew),
    addOns: (p.addOns || []).map((a, aIdx) => ({
      id: a.id || `${p.id}-addon-${aIdx + 1}`,
      lineId: a.lineId || a.id || `${p.id}-addon-${aIdx + 1}`,
      description: a.description || `Add-On ${aIdx + 1}`,
      unit: a.unit || "EA",
      qtyRule: a.qtyRule || "Manual",
      qty: Number(a.qty) || 0,
      unitCostRate: Number(a.unitCostRate) || 0,
      calcMode: a.calcMode || "",
      ruleValue: Number(a.ruleValue) || 0,
      isTariff: Boolean(a.isTariff),
      isNew: Boolean(a.isNew)
    }))
  }));
}

function openReviseView() {
  if (!activeSession) return;
  location.hash = `#/revise/${encodeURIComponent(activeSession.reviewId)}`;
}

async function renderRevise(reviewId) {
  const root = document.getElementById("viewRoot");
  const footer = document.getElementById("reviewFooter");
  const subtitle = document.getElementById("modeSubtitle");
  if (!root) return;

  if (footer) footer.style.display = "none";
  if (subtitle) subtitle.textContent = "Revise Costing";
  root.innerHTML = `<div class="empty-state">Loading revision workspace...</div>`;

  try {
    if (!activeSession || activeSession.reviewId !== reviewId) {
      activeSession = await fetchReview(reviewId);
    }
    if (!activeSession) {
      root.innerHTML = `<div class="empty-state">Quote <strong>${escapeHtml(reviewId)}</strong> not found.</div>`;
      return;
    }

    reviseBaseline = {
      ...activeSession,
      products: cloneReviseProducts(activeSession.products)
    };
    reviseDraftProducts = cloneReviseProducts(activeSession.products);

    if (subtitle) subtitle.textContent = `← Revise  •  ${activeSession.projectName}`;
    paintReviseView();
    requestAnimationFrame(syncMobileTopbarVisibility);
  } catch (err) {
    root.innerHTML = `<div class="empty-state">Could not load revision view: ${escapeHtml(err.message)}</div>`;
  }
}

function paintReviseView() {
  const root = document.getElementById("viewRoot");
  if (!root || !activeSession) return;

  const summary = buildRevisionDiffSummary(reviseBaseline, reviseDraftProducts, "");

  const cardsHtml = reviseDraftProducts.map((p, pIdx) => {
    const wastePct = Math.round((Number(p.wasteRatio) || 0) * 10000) / 100;
    const addOnRows = (p.addOns || []).map((a, aIdx) => `
      <div class="revise-addon-row">
        <input class="revise-input" type="text" placeholder="Add-on description"
               value="${escapeHtml(a.description)}"
               oninput="updateReviseAddOn(${pIdx}, ${aIdx}, 'description', this.value)" />
        <input class="revise-input" type="number" step="0.01" min="0" placeholder="Qty"
               value="${escapeHtml(a.qty)}"
               oninput="updateReviseAddOn(${pIdx}, ${aIdx}, 'qty', this.value)" />
        <input class="revise-input" type="number" step="0.01" min="0" placeholder="Rate"
               value="${escapeHtml(a.unitCostRate)}"
               oninput="updateReviseAddOn(${pIdx}, ${aIdx}, 'unitCostRate', this.value)" />
        <button type="button" class="btn btn-reject" title="Remove add-on"
                onclick="removeReviseAddOn(${pIdx}, ${aIdx})">✕</button>
      </div>
    `).join("");

    return `
      <div class="product-card">
        <div class="product-top-row" style="cursor:default;">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span class="legend-tag">${escapeHtml(p.tag)}</span>
            ${p.isNew ? `<span class="revise-new-badge">NEW ITEM</span>` : ""}
            ${p.isNew
              ? `<input class="revise-input" style="width:220px;" type="text" placeholder="Description"
                        value="${escapeHtml(p.description)}"
                        oninput="updateReviseProductField(${pIdx}, 'description', this.value)" />`
              : `<span class="sub">${escapeHtml(p.description)}</span>`}
          </div>
          <span class="rate-chip">${escapeHtml(p.unit)}</span>
        </div>

        <div class="revise-field-grid">
          <div class="revise-field">
            <label>Qty (${escapeHtml(p.unit)})</label>
            <input class="revise-input" type="number" step="0.01" min="0"
                   value="${escapeHtml(p.takeoffQty)}"
                   oninput="updateReviseProductField(${pIdx}, 'takeoffQty', this.value)" />
          </div>
          <div class="revise-field">
            <label>Waste %</label>
            <input class="revise-input" type="number" step="0.5" min="0" max="99"
                   value="${escapeHtml(wastePct)}"
                   oninput="updateReviseProductField(${pIdx}, 'wasteRatio', (Number(this.value) || 0) / 100)" />
          </div>
          <div class="revise-field">
            <label>Rate ($/${escapeHtml(p.unit)})</label>
            <input class="revise-input" type="number" step="0.01" min="0"
                   value="${escapeHtml(p.supplyUnitCostRate)}"
                   oninput="updateReviseProductField(${pIdx}, 'supplyUnitCostRate', this.value)" />
          </div>
        </div>

        <div class="addon-ledger">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
            <span class="section-title">Add-Ons</span>
            <button type="button" class="btn btn-ghost" onclick="addReviseAddOn(${pIdx})">+ Add Add-On</button>
          </div>
          ${addOnRows || `<div class="sub">No add-on lines.</div>`}
        </div>
      </div>
    `;
  }).join("");

  root.innerHTML = `
    <div class="overview-card">
      <div class="overview-header-row">
        <span class="overview-eyebrow">Revise Costing (Scoped)</span>
        <button type="button" class="btn btn-ghost" onclick="location.hash='#/review/${encodeURIComponent(activeSession.reviewId)}'">← Back to Review</button>
      </div>
      <h1 class="overview-title">${escapeHtml(activeSession.projectName)}</h1>
      <div class="revise-summary-strip">
        <div class="kpi-box"><div class="kpi-label">Edited Items</div><div class="kpi-val">${summary.editedProducts}</div></div>
        <div class="kpi-box"><div class="kpi-label">New Items</div><div class="kpi-val" style="color:var(--teal);">+${summary.addedProducts}</div></div>
        <div class="kpi-box"><div class="kpi-label">New Add-Ons</div><div class="kpi-val" style="color:var(--blue-soft);">+${summary.addedAddOns}</div></div>
        <div class="kpi-box"><div class="kpi-label">Cost Delta</div><div class="kpi-val" style="color:var(--gold);">${fmtMoney(summary.costDelta)}</div></div>
      </div>
    </div>

    <div class="section-strip">
      <span class="section-title">Line Items (${reviseDraftProducts.length})</span>
      <button type="button" class="btn btn-revise" onclick="addReviseProductBlock()">+ Add New Line Item</button>
    </div>

    ${cardsHtml}

    <div class="overview-card" style="margin-top:10px;">
      <label class="overview-line-label" for="reviseNotesInput" style="display:block; margin-bottom:6px;">Revision Notes</label>
      <textarea id="reviseNotesInput" placeholder="Summarize why rates, waste %, qty, or new items changed..."></textarea>
      <div class="modal-actions">
        <button type="button" class="btn btn-revise" onclick="submitReviseCosting()">✉ Request Revision</button>
      </div>
    </div>
  `;
}

function updateReviseProductField(pIdx, field, rawVal) {
  const p = reviseDraftProducts[pIdx];
  if (!p) return;
  if (field === "description") {
    p.description = String(rawVal || "");
  } else {
    const num = Math.max(0, Number(rawVal) || 0);
    p[field] = num;
    if (field === "takeoffQty") {
      p.orderQty = computeOrderQty(num, p.moqBoxMultiple);
    }
  }
}

function addReviseAddOn(pIdx) {
  const p = reviseDraftProducts[pIdx];
  if (!p) return;
  p.addOns.push({
    id: `${p.id}-rev-addon-${Date.now()}`,
    lineId: `rev-addon-${Date.now()}`,
    description: "New Add-On",
    unit: p.unit || "EA",
    qtyRule: "Manual",
    qty: 1,
    unitCostRate: 0,
    calcMode: "",
    ruleValue: 0,
    isTariff: false,
    isNew: true
  });
  paintReviseView();
}

function updateReviseAddOn(pIdx, aIdx, field, rawVal) {
  const a = reviseDraftProducts[pIdx]?.addOns?.[aIdx];
  if (!a) return;
  a[field] = field === "description" ? String(rawVal || "") : Math.max(0, Number(rawVal) || 0);
}

function removeReviseAddOn(pIdx, aIdx) {
  const list = reviseDraftProducts[pIdx]?.addOns;
  if (!list) return;
  list.splice(aIdx, 1);
  paintReviseView();
}

function addReviseProductBlock() {
  const n = reviseDraftProducts.length + 1;
  reviseDraftProducts.push({
    id: `rev-prod-${Date.now()}`,
    tag: `REV-${n}`,
    description: `Revised Line Item ${n}`,
    unit: "SF",
    takeoffQty: 0,
    wasteRatio: 0,
    netArea: 0,
    moqBoxMultiple: 0,
    orderQty: 0,
    supplyUnitCostRate: 0,
    isNew: true,
    addOns: []
  });
  paintReviseView();
}

async function submitReviseCosting() {
  if (!activeSession || !reviseBaseline) return;
  const notes = document.getElementById("reviseNotesInput")?.value || "";

  try {
    await postRevisionSubmission(activeSession, reviseBaseline, reviseDraftProducts, notes);
    activeSession.status = "revised";
    showToast("Revision sent to app notification panel!");
    location.hash = `#/review/${encodeURIComponent(activeSession.reviewId)}`;
  } catch (err) {
    showToast(`Revision failed: ${err.message}`, true);
  }
}