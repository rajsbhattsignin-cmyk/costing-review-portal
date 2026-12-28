const RELAY_BASE_URL = "https://dry-boat-07dc.rajsbhattsignin.workers.dev".replace(/\/+$/, "");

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

function parseGcList(rawGc) {
  if (Array.isArray(rawGc)) {
    return rawGc.map(g => String(g || "").trim()).filter(g => g && g.toUpperCase() !== "UNASSIGNED");
  }
  return String(rawGc || "")
    .split(/[,;/|]+/)
    .map(g => g.trim())
    .filter(g => g && g.toUpperCase() !== "UNASSIGNED");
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

function dedupeInclusionsExclusions(rawList) {
  if (!Array.isArray(rawList)) return [];
  const map = new Map();
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const key = String(item.key ?? item.Key ?? "").trim();
    const text = String(item.text ?? item.Text ?? key).trim();
    const category = String(item.category ?? item.Category ?? "").trim();
    const state = String(item.state ?? item.State ?? "Included").trim();
    if (!text && !key) continue;
    const dedupeKey = `${category.toLowerCase()}|${(key || text).toLowerCase()}`;
    map.set(dedupeKey, { ...item, key: key || text, text: text || key, category, state });
  }
  return Array.from(map.values());
}

function normalizeSession(raw) {
  if (!raw) return null;
  const reviewId = String(raw.reviewId || raw.ProjectId || "").trim();
  const packageId = String(raw.packageId || raw.PackageId || "").trim();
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

  const ownerEstimatorId = String(raw.ownerEstimatorId || raw.OwnerEstimatorId || raw.estimatorId || "").trim();
  const assignedReviewerId = String(raw.assignedReviewerId || raw.AssignedReviewerId || raw.reviewerId || "").trim();
  const ownerEstimatorName = String(
    raw.ownerEstimatorName ||
    raw.OwnerEstimatorName ||
    raw.estimatorName ||
    raw.EstimatorName ||
    raw.packageMeta?.ownerEstimatorName ||
    raw.packageMeta?.estimatorName ||
    ""
  ).trim();
  const assignedReviewerName = String(
    raw.assignedReviewerName ||
    raw.AssignedReviewerName ||
    raw.reviewerName ||
    raw.ReviewerName ||
    raw.packageMeta?.assignedReviewerName ||
    raw.packageMeta?.reviewerName ||
    ""
  ).trim();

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
    const rawSupplyRate = p.supplyUnitCostRate ?? p.SupplyUnitCostRate;
    const supplyRate = (rawSupplyRate !== null && rawSupplyRate !== undefined && rawSupplyRate !== "")
      ? (Number(rawSupplyRate) || 0)
      : 0;
    const parentCost = Math.round(orderQty * supplyRate * 100) / 100;

    const rawAddOns = Array.isArray(p.addOns) ? p.addOns : (Array.isArray(p.AppliedAddOns) ? p.AppliedAddOns : []);
    const addOns = rawAddOns.map((a, aIdx) => {
      const calcMode = String(a.calcMode || a.CalcMode || "");
      const qtyRule = String(a.qtyRule || a.QtyRule || "");
      const baseValueDisplay = String(a.baseValueDisplay || a.BaseValueDisplay || "").trim();
      const ruleVal = Number(a.ruleValue ?? a.RuleValue ?? 0) || 0;
      const isTariff = Boolean(a.isTariff) ||
        calcMode === "TariffPercent" ||
        qtyRule.trim().toLowerCase() === "tariffs";
      const qty = Number(a.qty ?? a.Qty ?? 0) || 0;
      const rawRate = a.unitCostRate ?? a.UnitCostRate;
      const rate = (rawRate !== null && rawRate !== undefined && rawRate !== "")
        ? (Number(rawRate) || 0)
        : 0;
      const addOnUnit = String(a.unit || a.Unit || "EA");
      const cost = computeAddOnCost({ ...a, isTariff, qty, unitCostRate: rate, calcMode, qtyRule, ruleValue: ruleVal }, parentCost);

      return {
        id: String(a.id || a.LineId || `${id}-addon-${aIdx + 1}`),
        lineId: String(a.lineId || a.LineId || `${id}-addon-${aIdx + 1}`),
        description: String(a.description || a.Description || `Line Item ${aIdx + 1}`),
        unit: addOnUnit,
        qtyRule: qtyRule || "Takeoff Qty",
        baseValueDisplay,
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
      finishName: String(p.appliedFinishName || p.AppliedFinishName || p.finishName || ""),
      comment: String(p.comment ?? legacyNotes ?? ""),
      addOns
    };
  });

  const rawIncExc = raw.inclusionsExclusions ?? raw.InclusionsExclusions ?? raw.baselineInclusionsExclusions ?? [];

  return {
    reviewId,
    packageId,
    projectId: reviewId,
    ownerEstimatorId,
    assignedReviewerId,
    ownerEstimatorName,
    assignedReviewerName,
    projectName,
    projectAddress,
    gcName: parseGcList(gcRaw).join(" | "),
    dueDate,
    designerName,
    scopeNotes,
    addendumRevisionNotes: addendumNotes,
    inclusionsExclusions: dedupeInclusionsExclusions(rawIncExc),
    marginPercent,
    status,
    sentAt: raw.sentAt || raw.SavedAtUtc || "",
    reviewedAt: raw.reviewedAt || "",
    approvedAt: raw.approvedAt || (status.toLowerCase() === "approved" ? (raw.reviewedAt || "") : ""),
    wasApproved: Boolean(raw.wasApproved || status.toLowerCase() === "approved"),
    overallComment: String(raw.overallComment || ""),
    approvalNotes: String(raw.approvalNotes || ""),
    revisionNotes: String(raw.revisionNotes || ""),
    reviewerNotes: String(raw.reviewerNotes || ""),
    products
  };
}

async function fetchQueue() {
  const res = await fetch(`${RELAY_BASE_URL}/api/queue`, {
    headers: typeof authHeaders === "function" ? authHeaders() : {}
  });
  if (res.status === 401 && typeof handleAuthFailure === "function") handleAuthFailure(401);
  if (!res.ok) throw new Error(`Queue request failed (${res.status})`);
  const data = await res.json();
  if (!Array.isArray(data)) return [];
  return data.map(item => ({
    ...item,
    reviewId: String(item.reviewId || item.ProjectId || "").trim(),
    packageId: String(item.packageId || item.PackageId || "").trim(),
    projectName: String(item.projectName || item.ProjectName || "Untitled Project").trim(),
    marginPercent: item.marginPercent ?? item.MarginPercent ?? 18,
    status: String(item.status || "pending")
  }));
}

async function fetchReview(id, packageId = "") {
  const params = new URLSearchParams({ id });
  if (packageId) params.set("packageId", packageId);
  const res = await fetch(`${RELAY_BASE_URL}/api/review?${params.toString()}`, {
    headers: typeof authHeaders === "function" ? authHeaders() : {}
  });
  if (res.status === 401 && typeof handleAuthFailure === "function") handleAuthFailure(401);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Review request failed (${res.status})`);
  const raw = await res.json();
  return normalizeSession(raw);
}

async function fetchReviewPayload(id, { estimatorId = "", reviewerId = "", packageId = "" } = {}) {
  const params = new URLSearchParams({ id });
  if (estimatorId) params.set("estimatorId", estimatorId);
  if (reviewerId) params.set("reviewerId", reviewerId);
  if (packageId) params.set("packageId", packageId);
  const res = await fetch(`${RELAY_BASE_URL}/api/review/payload?${params.toString()}`, {
    headers: typeof authHeaders === "function" ? authHeaders() : {}
  });
  if (res.status === 401 && typeof handleAuthFailure === "function") handleAuthFailure(401);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Review payload request failed (${res.status})`);
  return await res.json();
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

  const commentText = String(session.overallComment || "").trim();
  const approvalNotes = String(
    session.approvalNotes || (session.status === "approved" ? commentText : "")
  ).trim();
  const revisionNotes = String(
    session.revisionNotes || (session.status === "revised" ? commentText : "")
  ).trim();
  const reviewerNotes = String(
    session.reviewerNotes ||
    (session.status === "approved" ? approvalNotes : revisionNotes) ||
    commentText
  ).trim();

  const signalPayload = {
    ...session,
    packageId: session.packageId || "",
    approvalNotes,
    revisionNotes,
    reviewerNotes,
    reviewSignal: {
      reviewId: session.reviewId,
      packageId: session.packageId || "",
      projectId: session.projectId,
      projectName: session.projectName,
      decision: session.status,
      decisionLabel: session.status === "approved" ? "APPROVED" : "REJECTED",
      decidedAt: session.reviewedAt,
      marginPercent: session.marginPercent,
      overallComment: commentText,
      approvalNotes,
      revisionNotes,
      reviewerNotes,
      productComments,
      hasReasons: Boolean(commentText || productComments.length > 0),
      notifyTarget: "notification_panel"
    }
  };

  const res = await fetch(`${RELAY_BASE_URL}/api/review/submit`, {
    method: "POST",
    headers: typeof authHeaders === "function"
      ? authHeaders({ "Content-Type": "application/json" })
      : { "Content-Type": "application/json" },
    body: JSON.stringify(signalPayload)
  });
  if (res.status === 401 && typeof handleAuthFailure === "function") handleAuthFailure(401);
  if (!res.ok) throw new Error(`Submit failed (${res.status})`);
  return await res.json();
}

function lineProfit(cost, markupFraction, isTariff) {
  if (isTariff) return 0;
  return Math.round(cost * markupFraction * 100) / 100;
}

function lineSales(cost, markupFraction, isTariff) {
  const c = Math.round(cost * 100) / 100;
  if (isTariff) return c;
  return Math.round((c + lineProfit(c, markupFraction, false)) * 100) / 100;
}

function computeTotals(session, marginPct) {
  const m = Math.min(99, Math.max(0, Number(marginPct) || 0));
  const markupFraction = m / 100;

  let totalCost = 0;
  let totalProfit = 0;
  let totalSales = 0;

  const productSummaries = (session.products || []).map(p => {
    const parentCost = Number(p.parentCost) || 0;
    const parentProfit = lineProfit(parentCost, markupFraction, false);
    const parentSales = lineSales(parentCost, markupFraction, false);

    let addOnCost = 0;
    let addOnProfit = 0;
    let addOnSales = 0;

    const addOnLines = (p.addOns || []).map(a => {
      const c = computeAddOnCost(a, parentCost);
      const profit = lineProfit(c, markupFraction, a.isTariff);
      const s = lineSales(c, markupFraction, a.isTariff);
      a.cost = c;
      addOnCost += c;
      addOnProfit += profit;
      addOnSales += s;
      return { id: a.id, cost: c, profit, sales: s };
    });

    const pCost = Math.round((parentCost + addOnCost) * 100) / 100;
    const pProfit = Math.round((parentProfit + addOnProfit) * 100) / 100;
    const pSales = Math.round((parentSales + addOnSales) * 100) / 100;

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

function pruneReviseDraftKeysForReview(reviewId, keepPackageId = "") {
  try {
    const prefixDraft = getReviseDraftStorageKey(reviewId, "");
    const keepDraft = keepPackageId ? getReviseDraftStorageKey(reviewId, keepPackageId) : "";
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith(prefixDraft) && k !== keepDraft) keysToRemove.push(k);
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  } catch {}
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

function clearLastSavedRevisionDraftLocal(reviewId, packageId = "") {
  try {
    if (packageId) {
      localStorage.removeItem(getReviseDraftStorageKey(reviewId, packageId));
    } else {
      pruneReviseDraftKeysForReview(reviewId, "");
      localStorage.removeItem(getReviseDraftStorageKey(reviewId, ""));
    }
  } catch {}
}

function reconcileBaselineWithOriginalEntry(baseline, originalEntry) {
  if (!baseline && !originalEntry) return null;
  if (!baseline) return originalEntry;
  if (!originalEntry || originalEntry.marginPercent == null) return baseline;
  return {
    ...baseline,
    marginPercent: originalEntry.marginPercent
  };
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
      const localOriginalEntry = localHistory.find(e => e && (e.isOriginalSubmission || Number(e.revisionNumber) === 0)) || null;
      const resolvedBaseline = reconcileBaselineWithOriginalEntry(localBaseline, localOriginalEntry);
      const latestLocal = localHistory.find(e => !e?.isOriginalSubmission) || null;
      return {
        entries: localHistory,
        lastDraft: localLastDraft,
        originalSubmission: resolvedBaseline,
        baseline: resolvedBaseline,
        latestRevisionId: latestLocal?.revisionId || ""
      };
    }
    if (res.ok) {
      const data = await res.json();
      const serverPkgId = String(data?.packageId || packageId || "").trim();
      if (serverPkgId) {
        pruneReviseDraftKeysForReview(reviewId, serverPkgId);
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
        if (serverPkgId && (!localBaseline || !hasMeaningfulProducts(localBaseline.products))) {
          writeLocalJson(getReviseBaselineStorageKey(reviewId, serverPkgId), serverBaseline);
        }
        if (!localBaseline || !hasMeaningfulProducts(localBaseline.products)) {
          localBaseline = serverBaseline;
        }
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
      const serverOriginalEntry = serverEntries.find(e => e && (e.isOriginalSubmission || Number(e.revisionNumber) === 0)) || null;
      const resolvedBaseline = reconcileBaselineWithOriginalEntry(localBaseline, serverOriginalEntry);
      const latestSubmitted = entriesWithOriginal.find(e => !e?.isOriginalSubmission) || null;
      const latestRevisionId = String(data?.latestRevisionId || latestSubmitted?.revisionId || "").trim();
      return {
        entries: entriesWithOriginal,
        lastDraft,
        originalSubmission: resolvedBaseline,
        baseline: resolvedBaseline,
        latestRevisionId
      };
    }
  } catch {}

  const originalEntry = buildOriginalSubmissionHistoryEntry(localBaseline, { reviewId, packageId });
  const entriesWithOriginal = originalEntry && !localHistory.some(e => e.isOriginalSubmission)
    ? [...localHistory, originalEntry]
    : localHistory;
  const localOriginalEntry = entriesWithOriginal.find(e => e && (e.isOriginalSubmission || Number(e.revisionNumber) === 0)) || null;
  const resolvedBaseline = reconcileBaselineWithOriginalEntry(localBaseline, localOriginalEntry);
  const latestSubmitted = entriesWithOriginal.find(e => !e?.isOriginalSubmission) || null;
  return {
    entries: entriesWithOriginal,
    lastDraft: localLastDraft,
    originalSubmission: resolvedBaseline,
    baseline: resolvedBaseline,
    latestRevisionId: latestSubmitted?.revisionId || ""
  };
}