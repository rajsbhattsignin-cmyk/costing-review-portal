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
    const hasExplicitTakeoff = p.takeoffQty !== undefined && p.takeoffQty !== null && p.takeoffQty !== "";
    const takeoffQty = isNew || hasExplicitTakeoff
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
    inclusionsExclusions: dedupeInclusionsExclusions(session.inclusionsExclusions || []),
    products
  };
}

function hasMeaningfulProducts(products) {
  if (!Array.isArray(products) || products.length === 0) return false;
  return products.some(p =>
    (Number(p?.netArea) || 0) > 0 ||
    (Number(p?.takeoffQty) || 0) > 0 ||
    (Number(p?.orderQty) || 0) > 0 ||
    (Number(p?.supplyUnitCostRate) || 0) > 0 ||
    (Number(p?.parentCost) || 0) > 0 ||
    (Array.isArray(p?.addOns) && p.addOns.some(a =>
      (Number(a?.qty) || 0) > 0 ||
      (Number(a?.unitCostRate) || 0) > 0 ||
      (Number(a?.ruleValue) || 0) > 0 ||
      (Number(a?.cost) || 0) > 0
    ))
  );
}

function createImmutableBaselineSnapshot(session, fallbackSession = null) {
  const hasExplicitBaseline = Array.isArray(session?.baselineProducts) && session.baselineProducts.length > 0;
  const fallbackHasProducts = Array.isArray(fallbackSession?.products) && fallbackSession.products.length > 0;

  const source =
    (hasExplicitBaseline && (hasMeaningfulProducts(session.baselineProducts) || !hasMeaningfulProducts(session?.products)))
      ? {
          ...session,
          products: session.baselineProducts,
          marginPercent: session.baselineMarginPercent ?? session.marginPercent ?? 18,
          inclusionsExclusions: session.baselineInclusionsExclusions ?? session.inclusionsExclusions ?? []
        }
      : (fallbackHasProducts
          ? fallbackSession
          : session);

  const cloned = cloneReviseSession(source || { products: [] });
  return {
    reviewId: String(session?.reviewId || fallbackSession?.reviewId || ""),
    packageId: getRevisePackageToken(session) || getRevisePackageToken(fallbackSession) || "",
    projectId: String(session?.projectId || fallbackSession?.projectId || ""),
    projectName: String(session?.projectName || fallbackSession?.projectName || ""),
    marginPercent: Number(
      session?.baselineMarginPercent ??
      fallbackSession?.marginPercent ??
      session?.marginPercent ??
      18
    ),
    sentAt: String(
      session?.baselineSentAt ||
      fallbackSession?.baselineSentAt ||
      fallbackSession?.sentAt ||
      session?.sentAt ||
      ""
    ),
    inclusionsExclusions: dedupeInclusionsExclusions(
      session?.baselineInclusionsExclusions ??
      fallbackSession?.inclusionsExclusions ??
      session?.inclusionsExclusions ??
      []
    ),
    products: cloned.products
  };
}

function getDiffProductKey(product, fallbackIdx = 0) {
  const id = String(product?.id || "").trim();
  if (id) return `id:${id.toLowerCase()}`;
  const tag = String(product?.tag || "").trim().toLowerCase();
  const unit = String(product?.unit || "").trim().toLowerCase();
  return tag ? `tag:${tag}|${unit}` : `idx:${fallbackIdx}`;
}

function getDiffAddOnKey(addOn, fallbackIdx = 0) {
  const key = String(addOn?.lineId || addOn?.id || "").trim();
  if (key) return `id:${key.toLowerCase()}`;
  const desc = String(addOn?.description || "").trim().toLowerCase();
  const rule = String(addOn?.qtyRule || "").trim().toLowerCase();
  return desc ? `desc:${desc}|${rule}` : `idx:${fallbackIdx}`;
}

function diffApproxEqual(a, b, eps = 1e-4) {
  return Math.abs((Number(a) || 0) - (Number(b) || 0)) <= eps;
}

function buildRevisionDiffSummary(baseline, revisedProducts, notes, options = {}) {
  const baseMargin = Math.min(99, Math.max(0, Number(baseline?.marginPercent ?? 18) || 0));
  const revMargin = Math.min(
    99,
    Math.max(0, Number(options?.revisedMarginPercent ?? baseMargin) || 0)
  );

  const baseClone = cloneReviseSession({
    ...(baseline || {}),
    marginPercent: baseMargin,
    products: Array.isArray(baseline?.products) ? baseline.products : []
  });
  const revClone = cloneReviseSession({
    ...(baseline || {}),
    marginPercent: revMargin,
    products: Array.isArray(revisedProducts) ? revisedProducts : []
  });

  const baseProducts = baseClone.products || [];
  const revProducts = revClone.products || [];

  const baseByKey = new Map();
  baseProducts.forEach((p, idx) => {
    baseByKey.set(getDiffProductKey(p, idx), p);
  });

  const revKeys = new Set();
  let editedProducts = 0;
  let addedProducts = 0;
  let removedProducts = 0;
  let addedAddOns = 0;
  let removedAddOns = 0;

  revProducts.forEach((rp, idx) => {
    const key = getDiffProductKey(rp, idx);
    revKeys.add(key);
    const bp = baseByKey.get(key);

    if (!bp) {
      addedProducts += 1;
      addedAddOns += (rp.addOns || []).length;
      return;
    }

    const baseAddOnMap = new Map(
      (bp.addOns || []).map((a, aIdx) => [getDiffAddOnKey(a, aIdx), a])
    );
    const revAddOnKeys = new Set();
    let addOnChanged = false;

    (rp.addOns || []).forEach((ra, aIdx) => {
      const aKey = getDiffAddOnKey(ra, aIdx);
      revAddOnKeys.add(aKey);
      const ba = baseAddOnMap.get(aKey);
      if (!ba) {
        addedAddOns += 1;
        addOnChanged = true;
      } else if (
        !diffApproxEqual(ra.qty, ba.qty, 1e-4) ||
        !diffApproxEqual(ra.unitCostRate, ba.unitCostRate, 1e-2) ||
        !diffApproxEqual(ra.ruleValue, ba.ruleValue, 1e-4) ||
        String(ra.description || "").trim() !== String(ba.description || "").trim()
      ) {
        addOnChanged = true;
      }
    });

    (bp.addOns || []).forEach((ba, aIdx) => {
      if (!revAddOnKeys.has(getDiffAddOnKey(ba, aIdx))) {
        removedAddOns += 1;
        addOnChanged = true;
      }
    });

    const changed =
      !diffApproxEqual(rp.takeoffQty, bp.takeoffQty, 1e-4) ||
      !diffApproxEqual(rp.orderQty, bp.orderQty, 1e-4) ||
      !diffApproxEqual(rp.wasteRatio, bp.wasteRatio, 1e-6) ||
      !diffApproxEqual(rp.supplyUnitCostRate, bp.supplyUnitCostRate, 1e-2) ||
      String(rp.description || "").trim() !== String(bp.description || "").trim() ||
      String(rp.unit || "").trim() !== String(bp.unit || "").trim() ||
      addOnChanged;

    if (changed) editedProducts += 1;
  });

  baseProducts.forEach((bp, idx) => {
    if (!revKeys.has(getDiffProductKey(bp, idx))) {
      removedProducts += 1;
      removedAddOns += (bp.addOns || []).length;
    }
  });

  const baseCalc = computeTotals(baseClone, baseMargin);
  const revCalc = computeTotals(revClone, revMargin);
  const revAtBaseMarginCalc = computeTotals(revClone, baseMargin);

  const costDelta = reviseRound2(revCalc.totalCost - baseCalc.totalCost);
  const salesDelta = reviseRound2(revCalc.totalSales - baseCalc.totalSales);
  const salesAtBaseMarginDelta = reviseRound2(revAtBaseMarginCalc.totalSales - baseCalc.totalSales);
  const costSign = costDelta >= 0 ? "+" : "-";
  const salesSign = salesDelta >= 0 ? "+" : "-";

  const headline =
    `${editedProducts} edited · +${addedProducts} items · +${addedAddOns} add-ons` +
    ` · Δ Cost ${costSign}${fmtMoney(Math.abs(costDelta))}` +
    ` · Δ Sales ${salesSign}${fmtMoney(Math.abs(salesDelta))}`;

  return {
    headline,
    editedProducts,
    addedProducts,
    removedProducts,
    addedAddOns,
    removedAddOns,
    baseCost: baseCalc.totalCost,
    revisedCost: revCalc.totalCost,
    baseSales: baseCalc.totalSales,
    revisedSales: revCalc.totalSales,
    costDelta,
    salesDelta,
    salesAtBaseMarginDelta,
    salesPreviewDelta: salesDelta,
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

function getReviseBaselineStorageKey(reviewId, packageId = "") {
  const base = `revise_baseline:${getReviseScopePrefix()}${String(reviewId || "")}`;
  return packageId ? `${base}:${packageId}` : base;
}

function pruneReviseLocalKeysForReview(reviewId, keepPackageId = "") {
  try {
    const prefixDraft = getReviseDraftStorageKey(reviewId, "");
    const prefixHist = getReviseHistoryStorageKey(reviewId, "");
    const prefixBase = getReviseBaselineStorageKey(reviewId, "");
    const keepDraft = keepPackageId ? getReviseDraftStorageKey(reviewId, keepPackageId) : "";
    const keepHist = keepPackageId ? getReviseHistoryStorageKey(reviewId, keepPackageId) : "";
    const keepBase = keepPackageId ? getReviseBaselineStorageKey(reviewId, keepPackageId) : "";

    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith(prefixDraft) && k !== keepDraft) keysToRemove.push(k);
      if (k.startsWith(prefixHist) && k !== keepHist) keysToRemove.push(k);
      if (k.startsWith(prefixBase) && k !== keepBase) keysToRemove.push(k);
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

function loadOriginalBaselineLocal(reviewId, packageId = "") {
  return readLocalJson(getReviseBaselineStorageKey(reviewId, packageId), null);
}

function ensureOriginalBaselineLocal(session, fallbackSession = null) {
  const reviewId = String(session?.reviewId || fallbackSession?.reviewId || "").trim();
  if (!reviewId) return null;
  const packageId = getRevisePackageToken(session) || getRevisePackageToken(fallbackSession) || "";
  const key = getReviseBaselineStorageKey(reviewId, packageId);
  const existing = readLocalJson(key, null);
  if (existing && hasMeaningfulProducts(existing.products)) {
    return existing;
  }
  const snapshot = createImmutableBaselineSnapshot(session, fallbackSession);
  if (hasMeaningfulProducts(snapshot.products)) {
    writeLocalJson(key, snapshot);
  }
  return snapshot;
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

function buildOriginalSubmissionHistoryEntry(baseline, session) {
  if (!baseline || !Array.isArray(baseline.products)) return null;
  const pkg = baseline.packageId || getRevisePackageToken(session) || "";
  const marginPct = baseline.marginPercent ?? session?.marginPercent ?? 18;
  const calc = computeTotals(cloneReviseSession({ ...(session || {}), products: baseline.products }), marginPct);
  const submittedAt = baseline.sentAt || session?.baselineSentAt || session?.sentAt || "";
  return {
    revisionId: `orig-${baseline.reviewId || session?.reviewId || ""}-${pkg || "v0"}`,
    revisionNumber: 0,
    isOriginalSubmission: true,
    readOnly: true,
    reviewId: baseline.reviewId || session?.reviewId || "",
    packageId: pkg,
    projectId: baseline.projectId || session?.projectId || "",
    projectName: baseline.projectName || session?.projectName || "",
    marginPercent: marginPct,
    totalCost: calc.totalCost,
    totalProfit: calc.totalProfit,
    totalSales: calc.totalSales,
    totals: {
      totalCost: calc.totalCost,
      totalProfit: calc.totalProfit,
      totalSales: calc.totalSales
    },
    submittedAt,
    status: "ORIGINAL SUBMISSION",
    notes: "Original estimator package (immutable)",
    inclusionsExclusions: dedupeInclusionsExclusions(baseline.inclusionsExclusions || []),
    summary: {
      headline: "Original estimator submission",
      editedProducts: 0,
      addedProducts: 0,
      removedProducts: 0,
      addedAddOns: 0,
      removedAddOns: 0,
      baseCost: calc.totalCost,
      revisedCost: calc.totalCost,
      costDelta: 0,
      salesDelta: 0,
      salesAtBaseMarginDelta: 0,
      salesPreviewDelta: 0,
      notes: ""
    },
    products: cloneReviseSession(baseline).products
  };
}

async function saveLastRevisionDraft(session, baselineSession, draftSession, notes, draftMeta = {}) {
  const savedAt = new Date().toISOString();
  const packageId = getRevisePackageToken(session) || getRevisePackageToken(baselineSession) || draftMeta.packageId || "";
  const lockedBaseline = ensureOriginalBaselineLocal(session, baselineSession) || baselineSession;
  const summary = buildRevisionDiffSummary(lockedBaseline, draftSession.products, notes, {
    revisedMarginPercent: draftSession.marginPercent
  });
  const inclusionsExclusions = dedupeInclusionsExclusions(draftSession.inclusionsExclusions || []);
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
  let localBaseline = packageId ? loadOriginalBaselineLocal(reviewId, packageId) : null;

  try {
    const qs = new URLSearchParams({ reviewId });
    if (packageId) qs.set("packageId", packageId);
    const res = await fetch(`${RELAY_BASE_URL}/api/review/revisions?${qs.toString()}`, {
      headers: typeof authHeaders === "function" ? authHeaders() : {}
    });
    if (res.status === 401 && typeof handleAuthFailure === "function") {
      handleAuthFailure(401);
      return { entries: localHistory, lastDraft: localLastDraft, originalSubmission: localBaseline };
    }
    if (res.ok) {
      const data = await res.json();
      const serverPkgId = String(data?.packageId || packageId || "").trim();
      if (serverPkgId) {
        pruneReviseLocalKeysForReview(reviewId, serverPkgId);
        if (!localBaseline) {
          localBaseline = loadOriginalBaselineLocal(reviewId, serverPkgId);
        }
      }
      if (data?.baselineProducts && Array.isArray(data.baselineProducts) && hasMeaningfulProducts(data.baselineProducts)) {
        const serverBaseline = createImmutableBaselineSnapshot({
          reviewId,
          packageId: serverPkgId,
          projectId: data.projectId || reviewId,
          projectName: data.projectName || "",
          baselineProducts: data.baselineProducts,
          baselineMarginPercent: data.baselineMarginPercent,
          baselineInclusionsExclusions: data.baselineInclusionsExclusions,
          baselineSentAt: data.baselineSentAt
        });
        if (serverPkgId) {
          writeLocalJson(getReviseBaselineStorageKey(reviewId, serverPkgId), serverBaseline);
        }
        localBaseline = serverBaseline;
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
      const originalEntry = buildOriginalSubmissionHistoryEntry(localBaseline, { reviewId, packageId: serverPkgId });
      const entriesWithOriginal = originalEntry && !merged.some(e => e.isOriginalSubmission)
        ? [...merged, originalEntry]
        : merged;
      return { entries: entriesWithOriginal, lastDraft, originalSubmission: localBaseline };
    }
  } catch {}

  const originalEntry = buildOriginalSubmissionHistoryEntry(localBaseline, { reviewId, packageId });
  const entriesWithOriginal = originalEntry && !localHistory.some(e => e.isOriginalSubmission)
    ? [...localHistory, originalEntry]
    : localHistory;
  return { entries: entriesWithOriginal, lastDraft: localLastDraft, originalSubmission: localBaseline };
}

async function postRevisionSubmission(session, baselineSession, revisedProducts, revisionNotes, inclusionsExclusions = null) {
  const reviewedAt = new Date().toISOString();
  const revisionId = `rev-${Date.now()}`;
  const packageId = getRevisePackageToken(session) || getRevisePackageToken(baselineSession) || "";
  // Lock the original estimator package once per packageId so revisions never overwrite it.
  const lockedBaseline = ensureOriginalBaselineLocal(session, baselineSession) || baselineSession;
  const marginPct = session.marginPercent ?? lockedBaseline?.marginPercent ?? 18;
  const revisionSummary = buildRevisionDiffSummary(lockedBaseline, revisedProducts, revisionNotes, {
    revisedMarginPercent: marginPct
  });
  const clonedProducts = cloneReviseSession({ ...session, products: revisedProducts }).products;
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
  const resolvedIncExc = dedupeInclusionsExclusions(
    Array.isArray(inclusionsExclusions)
      ? inclusionsExclusions
      : (Array.isArray(session.inclusionsExclusions) ? session.inclusionsExclusions : [])
  );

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
    baselineProducts: lockedBaseline?.products || [],
    baselineMarginPercent: lockedBaseline?.marginPercent ?? marginPct,
    baselineInclusionsExclusions: dedupeInclusionsExclusions(lockedBaseline?.inclusionsExclusions || []),
    baselineSentAt: lockedBaseline?.sentAt || session.baselineSentAt || session.sentAt || "",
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