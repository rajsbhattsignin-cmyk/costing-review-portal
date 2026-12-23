function reviseRound4(n) {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

function reviseRound2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function formatReviseOrderQtyDisplay(product) {
  const unit = String(product?.unit || "EA").trim() || "EA";
  const orderQty = Number(product?.orderQty) || 0;
  const moq = Number(product?.moqBoxMultiple) || 0;
  const orderText = `${orderQty} ${unit}`;

  if (moq > 0) {
    const boxes = Math.max(1, Math.ceil((orderQty - 1e-9) / moq));
    return `${orderText} (${boxes} ${boxes === 1 ? "box" : "boxes"})`;
  }
  return orderText;
}

function recalcReviseProductMetrics(product) {
  const netArea = Math.max(0, Number(product.netArea) || 0);
  const wasteRatio = Math.min(0.99, Math.max(0, Number(product.wasteRatio) || 0));
  const moq = Math.max(0, Number(product.moqBoxMultiple) || 0);
  const rate = Math.max(0, Number(product.supplyUnitCostRate) || 0);

  // Additive waste convention: Net Area -> Takeoff Qty -> Order Qty (frozen MOQ) -> Parent Cost
  const takeoffQty = product.isNew
    ? Math.max(0, Number(product.takeoffQty) || 0)
    : reviseRound4(netArea * (1 + wasteRatio));

  const orderQty = computeOrderQty(takeoffQty, moq);
  const parentCost = reviseRound2(orderQty * rate);

  product.wasteRatio = wasteRatio;
  product.takeoffQty = takeoffQty;
  product.orderQty = orderQty;
  product.parentCost = parentCost;

  (product.addOns || []).forEach(a => {
    a.cost = computeAddOnCost(a, parentCost);
  });
}

function cloneReviseSession(session) {
  const products = (session.products || []).map((p, pIdx) => {
    const id = String(p.id || `prod-${pIdx + 1}`);
    const netArea = Number(p.netArea ?? p.takeoffQty) || 0;
    const wasteRatio = Number(p.wasteRatio) || 0;
    const moqBoxMultiple = Number(p.moqBoxMultiple) || 0;
    const supplyUnitCostRate = Number(p.supplyUnitCostRate) || 0;
    const isNew = Boolean(p.isNew);
    const takeoffQty = isNew
      ? (Number(p.takeoffQty) || 0)
      : reviseRound4(netArea * (1 + wasteRatio));
    const orderQty = computeOrderQty(takeoffQty, moqBoxMultiple);
    const parentCost = reviseRound2(orderQty * supplyUnitCostRate);

    const addOns = (p.addOns || []).map((a, aIdx) => {
      const clone = {
        id: String(a.id || `${id}-addon-${aIdx + 1}`),
        lineId: String(a.lineId || a.id || `${id}-addon-${aIdx + 1}`),
        description: String(a.description || `Line Item ${aIdx + 1}`),
        unit: String(a.unit || "EA"),
        qtyRule: String(a.qtyRule || "Takeoff Qty"),
        baseValueDisplay: String(a.baseValueDisplay || ""),
        qty: Number(a.qty) || 0,
        unitCostRate: Number(a.unitCostRate) || 0,
        calcMode: String(a.calcMode || ""),
        ruleValue: Number(a.ruleValue) || 0,
        isTariff: Boolean(a.isTariff),
        isNew: Boolean(a.isNew),
        cost: 0
      };
      clone.cost = computeAddOnCost(clone, parentCost);
      return clone;
    });

    return {
      id,
      tag: String(p.tag || `ITEM-${pIdx + 1}`),
      description: String(p.description || ""),
      unit: String(p.unit || "EA"),
      netArea,
      moqBoxMultiple,
      wasteRatio,
      takeoffQty,
      orderQty,
      supplyUnitCostRate,
      parentCost,
      assemblyName: String(p.appliedAssemblyName || p.AppliedAssemblyName || p.assemblyName || ""),
      finishName: String(p.appliedFinishName || p.AppliedFinishName || p.finishName || ""),
      comment: String(p.comment || ""),
      isNew,
      addOns
    };
  });

  return {
    ...session,
    inclusionsExclusions: Array.isArray(session.inclusionsExclusions)
      ? session.inclusionsExclusions.map(item => ({ ...item }))
      : [],
    products
  };
}

function buildRevisionDiffSummary(baseline, revisedProducts, notes) {
  const baseProducts = Array.isArray(baseline?.products) ? baseline.products : [];
  const baseById = new Map(baseProducts.map(p => [p.id, p]));

  let editedProducts = 0;
  let addedProducts = 0;
  let addedAddOns = 0;

  const baseCalc = computeTotals(baseline || { products: [] }, baseline?.marginPercent ?? 18);
  const revCalc = computeTotals(
    { ...(baseline || {}), products: revisedProducts },
    baseline?.marginPercent ?? 18
  );

  for (const rp of (revisedProducts || [])) {
    const bp = baseById.get(rp.id);
    if (!bp) {
      addedProducts += 1;
      addedAddOns += (rp.addOns || []).length;
      continue;
    }

    const changed =
      Number(rp.takeoffQty || 0) !== Number(bp.takeoffQty || 0) ||
      Number(rp.orderQty || 0) !== Number(bp.orderQty || 0) ||
      Number(rp.wasteRatio || 0) !== Number(bp.wasteRatio || 0) ||
      Number(rp.supplyUnitCostRate || 0) !== Number(bp.supplyUnitCostRate || 0);

    if (changed) editedProducts += 1;

    const baseAddOnIds = new Set((bp.addOns || []).map(a => a.id));
    for (const ra of (rp.addOns || [])) {
      if (!baseAddOnIds.has(ra.id)) addedAddOns += 1;
    }
  }

  const costDelta = reviseRound2(revCalc.totalCost - baseCalc.totalCost);
  const salesPreviewDelta = reviseRound2(revCalc.totalSales - baseCalc.totalSales);
  const sign = costDelta >= 0 ? "+" : "-";
  const headline = `${editedProducts} edited · +${addedProducts} items · +${addedAddOns} add-ons · Δ Cost ${sign}${fmtMoney(Math.abs(costDelta))}`;

  return {
    headline,
    editedProducts,
    addedProducts,
    addedAddOns,
    baseCost: baseCalc.totalCost,
    revisedCost: revCalc.totalCost,
    costDelta,
    salesPreviewDelta,
    notes: String(notes || "").trim()
  };
}

function getReviseScopePrefix() {
  const user = typeof getAuthUser === "function" ? getAuthUser() : null;
  const scopeId = String(user?.reviewerId || user?.userId || user?.username || "anon").trim();
  return `${scopeId}:`;
}

function getRevisePackageToken(sessionOrId) {
  if (sessionOrId && typeof sessionOrId === "object") {
    const explicit = String(sessionOrId.packageId || sessionOrId.PackageId || "").trim();
    if (explicit) return explicit;
    const stamp = String(sessionOrId.baselineSentAt || sessionOrId.sentAt || sessionOrId.updatedAt || "").trim();
    if (stamp) return `${sessionOrId.reviewId || ""}:${stamp}`;
  }
  return "";
}

function getReviseDraftStorageKey(reviewId, packageId = "") {
  const base = `revise_last_draft:${getReviseScopePrefix()}${String(reviewId || "")}`;
  return packageId ? `${base}:${packageId}` : base;
}

function getReviseHistoryStorageKey(reviewId, packageId = "") {
  const base = `revise_history:${getReviseScopePrefix()}${String(reviewId || "")}`;
  return packageId ? `${base}:${packageId}` : base;
}

function pruneReviseLocalKeysForReview(reviewId, keepPackageId = "") {
  try {
    const prefixDraft = getReviseDraftStorageKey(reviewId, "");
    const prefixHist = getReviseHistoryStorageKey(reviewId, "");
    const keepDraft = keepPackageId ? getReviseDraftStorageKey(reviewId, keepPackageId) : "";
    const keepHist = keepPackageId ? getReviseHistoryStorageKey(reviewId, keepPackageId) : "";

    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith(prefixDraft) && k !== keepDraft) keysToRemove.push(k);
      if (k.startsWith(prefixHist) && k !== keepHist) keysToRemove.push(k);
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  } catch {}
}

function readLocalJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeLocalJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function loadLastSavedRevisionDraft(reviewId, packageId = "") {
  if (packageId) {
    return readLocalJson(getReviseDraftStorageKey(reviewId, packageId), null);
  }
  return readLocalJson(getReviseDraftStorageKey(reviewId, ""), null);
}

function clearLastSavedRevisionDraftLocal(reviewId, packageId = "") {
  try {
    if (packageId) {
      localStorage.removeItem(getReviseDraftStorageKey(reviewId, packageId));
    } else {
      pruneReviseLocalKeysForReview(reviewId, "");
      localStorage.removeItem(getReviseDraftStorageKey(reviewId, ""));
    }
  } catch {}
}

function loadRevisionHistoryLocal(reviewId, packageId = "") {
  const key = getReviseHistoryStorageKey(reviewId, packageId);
  const list = readLocalJson(key, []);
  return Array.isArray(list) ? list : [];
}

function appendRevisionHistoryLocal(reviewId, entry, packageId = "") {
  const pkg = packageId || entry?.packageId || "";
  const key = getReviseHistoryStorageKey(reviewId, pkg);
  const existing = loadRevisionHistoryLocal(reviewId, pkg);
  const next = [entry, ...existing.filter(x => x.revisionId !== entry.revisionId)].slice(0, 50);
  writeLocalJson(key, next);
  return next;
}

async function saveLastRevisionDraft(session, baselineSession, draftSession, notes, draftMeta = {}) {
  const savedAt = new Date().toISOString();
  const packageId = getRevisePackageToken(session) || getRevisePackageToken(baselineSession) || draftMeta.packageId || "";
  const summary = buildRevisionDiffSummary(baselineSession, draftSession.products, notes);
  const inclusionsExclusions = Array.isArray(draftSession.inclusionsExclusions)
    ? draftSession.inclusionsExclusions.map(item => ({ ...item }))
    : [];
  const record = {
    draftId: draftMeta.draftId || `draft-${session.reviewId}`,
    status: "draft",
    baseSourceKind: draftMeta.baseSourceKind || "received",
    baseRevisionId: draftMeta.baseRevisionId || "",
    incExcNote: String(draftMeta.incExcNote || "").trim(),
    reviewId: session.reviewId,
    packageId,
    ownerEstimatorId: session.ownerEstimatorId || "",
    assignedReviewerId: session.assignedReviewerId || "",
    projectId: session.projectId,
    projectName: session.projectName,
    marginPercent: draftSession.marginPercent,
    savedAt,
    notes: String(notes || "").trim(),
    inclusionsExclusions,
    summary,
    products: cloneReviseSession(draftSession).products
  };

  writeLocalJson(getReviseDraftStorageKey(session.reviewId, packageId), record);

  try {
    const res = await fetch(`${RELAY_BASE_URL}/api/review/draft`, {
      method: "POST",
      headers: typeof authHeaders === "function"
        ? authHeaders({ "Content-Type": "application/json" })
        : { "Content-Type": "application/json" },
      body: JSON.stringify(record)
    });
    if (res.status === 401 && typeof handleAuthFailure === "function") handleAuthFailure(401);
  } catch {}

  return record;
}

async function clearLastRevisionDraft(session) {
  const reviewId = session?.reviewId || "";
  if (!reviewId) return;
  const packageId = getRevisePackageToken(session);
  clearLastSavedRevisionDraftLocal(reviewId, packageId);
  try {
    const qs = new URLSearchParams({ reviewId });
    if (packageId) qs.set("packageId", packageId);
    if (session.assignedReviewerId) qs.set("reviewerId", session.assignedReviewerId);
    const res = await fetch(`${RELAY_BASE_URL}/api/review/draft?${qs.toString()}`, {
      method: "DELETE",
      headers: typeof authHeaders === "function" ? authHeaders() : {}
    });
    if (res.status === 401 && typeof handleAuthFailure === "function") handleAuthFailure(401);
  } catch {}
}

async function fetchRevisionHistory(reviewId, packageId = "") {
  const localHistory = packageId ? loadRevisionHistoryLocal(reviewId, packageId) : [];
  const localLastDraft = packageId ? loadLastSavedRevisionDraft(reviewId, packageId) : null;

  try {
    const qs = new URLSearchParams({ reviewId });
    if (packageId) qs.set("packageId", packageId);
    const res = await fetch(`${RELAY_BASE_URL}/api/review/revisions?${qs.toString()}`, {
      headers: typeof authHeaders === "function" ? authHeaders() : {}
    });
    if (res.status === 401 && typeof handleAuthFailure === "function") {
      handleAuthFailure(401);
      return { entries: localHistory, lastDraft: localLastDraft };
    }
    if (res.ok) {
      const data = await res.json();
      const serverPkgId = String(data?.packageId || packageId || "").trim();
      if (serverPkgId) {
        pruneReviseLocalKeysForReview(reviewId, serverPkgId);
      }
      const serverEntries = (Array.isArray(data?.entries) ? data.entries : []).filter(e =>
        e && (!serverPkgId || !e.packageId || e.packageId === serverPkgId)
      );
      const filteredLocalHistory = (
        packageId
          ? localHistory
          : (serverPkgId ? loadRevisionHistoryLocal(reviewId, serverPkgId) : [])
      ).filter(e => e && (!serverPkgId || !e.packageId || e.packageId === serverPkgId));
      const mergedMap = new Map();
      [...serverEntries, ...filteredLocalHistory].forEach(entry => {
        if (entry && entry.revisionId) mergedMap.set(entry.revisionId, entry);
      });
      const merged = Array.from(mergedMap.values()).sort(
        (a, b) => new Date(b.submittedAt || 0) - new Date(a.submittedAt || 0)
      );
      if (serverPkgId) {
        writeLocalJson(getReviseHistoryStorageKey(reviewId, serverPkgId), merged);
      }
      const fallbackLocalDraft = localLastDraft || (serverPkgId ? loadLastSavedRevisionDraft(reviewId, serverPkgId) : null);
      const serverDraft = data?.lastDraft && (!serverPkgId || !data.lastDraft.packageId || data.lastDraft.packageId === serverPkgId)
        ? data.lastDraft
        : null;
      const lastDraft = serverDraft || fallbackLocalDraft;
      if (serverDraft && serverPkgId) {
        writeLocalJson(getReviseDraftStorageKey(reviewId, serverPkgId), serverDraft);
      }
      return { entries: merged, lastDraft };
    }
  } catch {}

  return { entries: localHistory, lastDraft: localLastDraft };
}

async function postRevisionSubmission(session, baselineSession, revisedProducts, revisionNotes, inclusionsExclusions = null) {
  const reviewedAt = new Date().toISOString();
  const revisionId = `rev-${Date.now()}`;
  const packageId = getRevisePackageToken(session) || getRevisePackageToken(baselineSession) || "";
  const revisionSummary = buildRevisionDiffSummary(baselineSession, revisedProducts, revisionNotes);
  const clonedProducts = cloneReviseSession({ ...session, products: revisedProducts }).products;
  const marginPct = session.marginPercent ?? baselineSession?.marginPercent ?? 18;
  const calc = computeTotals({ ...session, products: clonedProducts }, marginPct);
  const summaryById = new Map((calc.productSummaries || []).map(ps => [ps.productId, ps]));
  const enrichedProducts = clonedProducts.map(p => {
    const ps = summaryById.get(p.id);
    const addOnMap = new Map((ps?.addOnLines || []).map(al => [al.id, al]));
    return {
      ...p,
      parentProfit: ps?.parentProfit ?? 0,
      parentSales: ps?.parentSales ?? 0,
      productTotalCost: ps?.pCost ?? p.parentCost ?? 0,
      productTotalProfit: ps?.pProfit ?? 0,
      productTotalSales: ps?.pSales ?? 0,
      addOns: (p.addOns || []).map(a => {
        const al = addOnMap.get(a.id);
        return {
          ...a,
          cost: al?.cost ?? a.cost ?? 0,
          profit: al?.profit ?? 0,
          sales: al?.sales ?? 0
        };
      })
    };
  });
  const totals = {
    totalCost: calc.totalCost,
    totalProfit: calc.totalProfit,
    totalSales: calc.totalSales
  };
  const resolvedIncExc = Array.isArray(inclusionsExclusions)
    ? inclusionsExclusions
    : (Array.isArray(session.inclusionsExclusions) ? session.inclusionsExclusions : []);

  const payload = {
    reviewId: session.reviewId,
    packageId,
    ownerEstimatorId: session.ownerEstimatorId || "",
    assignedReviewerId: session.assignedReviewerId || "",
    projectId: session.projectId,
    projectName: session.projectName,
    marginPercent: session.marginPercent,
    totalCost: totals.totalCost,
    totalProfit: totals.totalProfit,
    totalSales: totals.totalSales,
    totals,
    status: "revised",
    reviewedAt,
    overallComment: String(revisionNotes || "").trim(),
    revisionNotes: String(revisionNotes || "").trim(),
    reviewerNotes: String(revisionNotes || "").trim(),
    inclusionsExclusions: resolvedIncExc,
    revisionSummary,
    revisedProducts: enrichedProducts,
    reviewSignal: {
      reviewId: session.reviewId,
      packageId,
      projectId: session.projectId,
      projectName: session.projectName,
      decision: "revised",
      decisionLabel: "REVISED & SUBMITTED",
      decidedAt: reviewedAt,
      headline: revisionSummary.headline,
      notifyTarget: "notification_panel"
    }
  };

  const historyEntry = {
    revisionId,
    reviewId: session.reviewId,
    packageId,
    projectId: session.projectId,
    projectName: session.projectName,
    marginPercent: session.marginPercent,
    totalCost: totals.totalCost,
    totalProfit: totals.totalProfit,
    totalSales: totals.totalSales,
    totals,
    submittedAt: reviewedAt,
    status: "REVISED & SUBMITTED",
    notes: String(revisionNotes || "").trim(),
    inclusionsExclusions: resolvedIncExc,
    summary: revisionSummary,
    products: enrichedProducts
  };

  appendRevisionHistoryLocal(session.reviewId, historyEntry, packageId);

  const res = await fetch(`${RELAY_BASE_URL}/api/review/submit`, {
    method: "POST",
    headers: typeof authHeaders === "function"
      ? authHeaders({ "Content-Type": "application/json" })
      : { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (res.status === 401 && typeof handleAuthFailure === "function") handleAuthFailure(401);
  if (!res.ok) throw new Error(`Revision submit failed (${res.status})`);
  clearLastSavedRevisionDraftLocal(session.reviewId, packageId);
  return await res.json();
}