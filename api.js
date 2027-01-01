/**
 * Unified HTTP client — merges review-api.js and revise-api.js with zero duplication.
 * Every authenticated call goes through apiFetch() for consistent 401 handling and abort signals.
 */

import {
  parseGcList,
  normalizeIncExcItems,
  getPackageToken,
  hasMeaningfulProducts,
  generateId
} from "./utils.js";
import {
  computeOrderQty,
  computeAddOnCost,
  clampMarginPct,
  cloneSession,
  createImmutableBaselineSnapshot,
  reconcileBaselineWithOriginalEntry,
  buildRevisionDiffSummary,
  buildOriginalSubmissionHistoryEntry,
  enrichProductsWithTotals
} from "./domain-math.js";
import {
  getAuthToken,
  pruneLocalKeysForReview,
  loadOriginalBaselineLocal,
  saveOriginalBaselineLocal,
  ensureOriginalBaselineLocal,
  loadLastSavedRevisionDraft,
  saveLastSavedRevisionDraftLocal,
  clearLastSavedRevisionDraftLocal,
  loadRevisionHistoryLocal,
  writeRevisionHistoryLocal,
  appendRevisionHistoryLocal
} from "./storage.js";

export const RELAY_BASE_URL = "https://dry-boat-07dc.rajsbhattsignin.workers.dev".replace(/\/+$/, "");

let onAuthFailureHandler = null;

export function setAuthFailureHandler(fn) {
  onAuthFailureHandler = typeof fn === "function" ? fn : null;
}

export function authHeaders(extraHeaders = {}) {
  const headers = { ...extraHeaders };
  const token = getAuthToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

async function apiFetch(path, { method = "GET", body = null, headers = {}, signal = null, skipAuth = false } = {}) {
  const reqHeaders = skipAuth ? { ...headers } : authHeaders(headers);
  if (body !== null && !reqHeaders["Content-Type"]) {
    reqHeaders["Content-Type"] = "application/json";
  }

  const res = await fetch(`${RELAY_BASE_URL}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== null ? JSON.stringify(body) : undefined,
    signal: signal || undefined
  });

  if (res.status === 401 && !skipAuth && onAuthFailureHandler) {
    onAuthFailureHandler(401);
  }
  return res;
}

/* ---------- Auth & Admin Endpoints ---------- */

export async function loginRequest(username, pin) {
  const res = await apiFetch("/api/auth/login", {
    method: "POST",
    body: { username, pin },
    skipAuth: true
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.token) {
    throw new Error(data?.error || `Login failed (${res.status})`);
  }
  return data;
}

export async function logoutRequest() {
  try {
    await apiFetch("/api/auth/logout", { method: "POST" });
  } catch {
    // Always clear local session even if network fails
  }
}

export async function fetchAdminUsers() {
  const res = await apiFetch("/api/admin/users");
  if (res.status === 401) return { unauthorized: true, users: [] };
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Failed (${res.status})`);
  return { unauthorized: false, users: Array.isArray(data?.users) ? data.users : [] };
}

export async function createAdminUserRequest(payload) {
  const res = await apiFetch("/api/admin/users", { method: "POST", body: payload });
  if (res.status === 401) return { unauthorized: true };
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Create failed (${res.status})`);
  return { unauthorized: false, data };
}

export async function updateAdminUserRequest(payload) {
  const res = await apiFetch("/api/admin/users", { method: "PUT", body: payload });
  if (res.status === 401) return { unauthorized: true };
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Update failed (${res.status})`);
  return { unauthorized: false, data };
}

/* ---------- Session Normalization ---------- */

export function normalizeSession(raw) {
  if (!raw) return null;
  const reviewId = String(raw.reviewId || raw.ProjectId || "").trim();
  const packageId = String(raw.packageId || raw.PackageId || "").trim();
  const projectName = String(raw.projectName || raw.ProjectName || "Untitled Project").trim();
  const projectAddress = String(raw.projectAddress || raw.ProjectAddress || "").trim();
  const gcRaw = raw.gcName ?? raw.GCName ?? raw.gcs ?? raw.GCs ?? "";
  const dueDate = String(raw.dueDate || raw.DueDate || "").trim();
  const designerName = String(raw.designerName || raw.DesignerName || "").trim();
  const scopeNotes = String(raw.scopeNotes || raw.ScopeNotes || "").trim();
  const addendumNotes = String(
    raw.addendumRevisionNotes || raw.AddendumRevisionNotes || raw.addendumNotes || raw.AddendumNotes || ""
  ).trim();
  const marginPercent = clampMarginPct(raw.marginPercent ?? raw.MarginPercent ?? 18);
  const status = String(raw.status || "pending");
  const rawProducts = Array.isArray(raw.products)
    ? raw.products
    : (Array.isArray(raw.Products) ? raw.Products : []);

  const ownerEstimatorId = String(raw.ownerEstimatorId || raw.OwnerEstimatorId || raw.estimatorId || "").trim();
  const assignedReviewerId = String(raw.assignedReviewerId || raw.AssignedReviewerId || raw.reviewerId || "").trim();
  const ownerEstimatorName = String(
    raw.ownerEstimatorName || raw.OwnerEstimatorName || raw.estimatorName || raw.EstimatorName ||
    raw.packageMeta?.ownerEstimatorName || raw.packageMeta?.estimatorName || ""
  ).trim();
  const assignedReviewerName = String(
    raw.assignedReviewerName || raw.AssignedReviewerName || raw.reviewerName || raw.ReviewerName ||
    raw.packageMeta?.assignedReviewerName || raw.packageMeta?.reviewerName || ""
  ).trim();

  const products = rawProducts.map((p, pIdx) => {
    const id = String(p.id || p.Id || p.LegendTag || `prod-${pIdx + 1}`);
    const tag = String(p.tag || p.LegendTag || `ITEM-${pIdx + 1}`);
    const description = String(p.description || p.Description || "");
    const unit = String(p.unit || p.Unit || "EA");
    const takeoffQty = Number(p.takeoffQty ?? p.TakeoffQty ?? 0) || 0;
    const rawWaste = Number(p.wasteRatio ?? p.WasteRatio ?? 0) || 0;
    // Normalize fraction consistently if a server payload ever sends > 1 (e.g. 10 instead of 0.10)
    const wasteRatio = rawWaste > 1 ? rawWaste / 100 : Math.max(0, rawWaste);
    const netArea = Number(p.netArea ?? p.NetArea ?? takeoffQty) || 0;
    const moqBoxMultiple = Number(p.moqBoxMultiple ?? p.MoqBoxMultiple ?? 0) || 0;
    const orderQty = computeOrderQty(takeoffQty, moqBoxMultiple);
    const rawSupplyRate = p.supplyUnitCostRate ?? p.SupplyUnitCostRate;
    const supplyUnitCostRate = (rawSupplyRate !== null && rawSupplyRate !== undefined && rawSupplyRate !== "")
      ? (Number(rawSupplyRate) || 0)
      : 0;
    const parentCost = Math.round(orderQty * supplyUnitCostRate * 100) / 100;

    const rawAddOns = Array.isArray(p.addOns)
      ? p.addOns
      : (Array.isArray(p.AppliedAddOns) ? p.AppliedAddOns : []);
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
      const cost = computeAddOnCost(
        { ...a, isTariff, qty, unitCostRate: rate, calcMode, qtyRule, ruleValue: ruleVal },
        parentCost
      );

      return {
        id: String(a.id || a.LineId || `${id}-addon-${aIdx + 1}`),
        lineId: String(a.lineId || a.LineId || `${id}-addon-${aIdx + 1}`),
        description: String(a.description || a.Description || `Line Item ${aIdx + 1}`),
        unit: String(a.unit || a.Unit || "EA"),
        qtyRule: qtyRule || "Takeoff Qty",
        baseValueDisplay,
        qty,
        unitCostRate: rate,
        calcMode,
        ruleValue: ruleVal,
        isTariff,
        isNew: Boolean(a.isNew),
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
      supplyUnitCostRate,
      parentCost,
      assemblyName: String(p.appliedAssemblyName || p.AppliedAssemblyName || p.assemblyName || ""),
      finishName: String(p.appliedFinishName || p.AppliedFinishName || p.finishName || ""),
      comment: String(p.comment ?? legacyNotes ?? ""),
      isNew: Boolean(p.isNew),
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
    inclusionsExclusions: normalizeIncExcItems(rawIncExc),
    marginPercent,
    status,
    sentAt: raw.sentAt || raw.SavedAtUtc || "",
    baselineSentAt: raw.baselineSentAt || raw.sentAt || raw.SavedAtUtc || "",
    baselineMarginPercent: raw.baselineMarginPercent,
    baselineProducts: raw.baselineProducts,
    baselineInclusionsExclusions: raw.baselineInclusionsExclusions,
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

/* ---------- Queue & Review Endpoints ---------- */

export async function fetchQueue(signal = null) {
  const res = await apiFetch("/api/queue", { signal });
  if (res.status === 401) throw new Error("Unauthorized");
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

export async function fetchReview(id, packageId = "", signal = null) {
  const params = new URLSearchParams({ id });
  if (packageId) params.set("packageId", packageId);
  const res = await apiFetch(`/api/review?${params.toString()}`, { signal });
  if (res.status === 401) throw new Error("Unauthorized");
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Review request failed (${res.status})`);
  return normalizeSession(await res.json());
}

export async function deleteReview(reviewId, ownerEstimatorId = "", assignedReviewerId = "") {
  const qs = new URLSearchParams({ id: reviewId });
  if (ownerEstimatorId) qs.set("estimatorId", ownerEstimatorId);
  if (assignedReviewerId) qs.set("reviewerId", assignedReviewerId);
  const res = await apiFetch(`/api/review?${qs.toString()}`, { method: "DELETE" });
  if (res.status === 401) return { unauthorized: true };
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Delete failed (${res.status})`);
  clearLastSavedRevisionDraftLocal(reviewId);
  return { unauthorized: false, data };
}

export async function postReviewSubmission(session) {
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

  const res = await apiFetch("/api/review/submit", { method: "POST", body: signalPayload });
  if (res.status === 401) throw new Error("Unauthorized");
  if (!res.ok) throw new Error(`Submit failed (${res.status})`);
  return await res.json();
}

/* ---------- Revision History, Drafts & Submissions ---------- */

function buildLocalFallbackHistory(localHistory, localBaseline, localLastDraft, reviewId, packageId) {
  const originalEntry = buildOriginalSubmissionHistoryEntry(localBaseline, { reviewId, packageId });
  const entriesWithOriginal = originalEntry && !localHistory.some(e => e.isOriginalSubmission)
    ? [...localHistory, originalEntry]
    : localHistory;
  const localOriginalEntry = entriesWithOriginal.find(
    e => e && (e.isOriginalSubmission || Number(e.revisionNumber) === 0)
  ) || null;
  const resolvedBaseline = reconcileBaselineWithOriginalEntry(localBaseline, localOriginalEntry);
  const latestSubmitted = entriesWithOriginal.find(e => !e?.isOriginalSubmission) || null;
  return {
    entries: entriesWithOriginal,
    lastDraft: localLastDraft,
    originalSubmission: resolvedBaseline,
    baseline: resolvedBaseline,
    latestRevisionId: String(latestSubmitted?.revisionId || "").trim()
  };
}

/**
 * Single authoritative fetchRevisionHistory() — replaces the two colliding globals.
 * Reconciles server baseline + marginPercent, enforces strict packageId filtering
 * when serverPkgId is present, and always returns latestRevisionId.
 */
export async function fetchRevisionHistory(reviewId, packageId = "", signal = null) {
  const localHistory = packageId ? loadRevisionHistoryLocal(reviewId, packageId) : [];
  const localLastDraft = packageId ? loadLastSavedRevisionDraft(reviewId, packageId) : null;
  let localBaseline = packageId ? loadOriginalBaselineLocal(reviewId, packageId) : null;

  try {
    const qs = new URLSearchParams({ reviewId });
    if (packageId) qs.set("packageId", packageId);
    const res = await apiFetch(`/api/review/revisions?${qs.toString()}`, { signal });

    if (res.status === 401) {
      return buildLocalFallbackHistory(localHistory, localBaseline, localLastDraft, reviewId, packageId);
    }

    if (res.ok) {
      const data = await res.json();
      const serverPkgId = String(data?.packageId || packageId || "").trim();
      if (serverPkgId) {
        pruneLocalKeysForReview(reviewId, serverPkgId);
        if (!localBaseline) localBaseline = loadOriginalBaselineLocal(reviewId, serverPkgId);
      }

      const rawBaseline = data?.baseline && typeof data.baseline === "object" ? data.baseline : null;
      const baselineProducts = Array.isArray(data?.baselineProducts) && data.baselineProducts.length
        ? data.baselineProducts
        : (Array.isArray(rawBaseline?.products) ? rawBaseline.products : []);

      if (hasMeaningfulProducts(baselineProducts)) {
        const serverBaseline = createImmutableBaselineSnapshot({
          reviewId,
          packageId: serverPkgId,
          projectId: data.projectId || rawBaseline?.projectId || reviewId,
          projectName: data.projectName || rawBaseline?.projectName || "",
          baselineProducts,
          baselineMarginPercent: data.baselineMarginPercent ?? rawBaseline?.marginPercent,
          baselineInclusionsExclusions: data.baselineInclusionsExclusions ?? rawBaseline?.inclusionsExclusions,
          baselineSentAt: data.baselineSentAt ?? rawBaseline?.sentAt
        });
        if (serverPkgId && (!localBaseline || !hasMeaningfulProducts(localBaseline.products))) {
          saveOriginalBaselineLocal(reviewId, serverPkgId, serverBaseline);
        }
        // Server baseline wins whenever it has meaningful products
        localBaseline = serverBaseline;
      }

      const matchesPkg = e => e && (!serverPkgId || String(e.packageId || "").trim() === serverPkgId);
      const serverEntries = (Array.isArray(data?.entries) ? data.entries : []).filter(matchesPkg);
      const cachedLocal = (packageId ? localHistory : (serverPkgId ? loadRevisionHistoryLocal(reviewId, serverPkgId) : []))
        .filter(matchesPkg);

      // Prefer server entries; merge local entries only if not already represented on server
      const mergedMap = new Map();
      cachedLocal.forEach(entry => {
        if (entry?.revisionId) mergedMap.set(entry.revisionId, entry);
      });
      serverEntries.forEach(entry => {
        if (entry?.revisionId) mergedMap.set(entry.revisionId, entry);
      });
      const merged = Array.from(mergedMap.values()).sort(
        (a, b) => (Date.parse(b.submittedAt || 0) || 0) - (Date.parse(a.submittedAt || 0) || 0)
      );

      if (serverPkgId) {
        writeRevisionHistoryLocal(reviewId, serverPkgId, merged);
      }

      const fallbackLocalDraft = localLastDraft || (serverPkgId ? loadLastSavedRevisionDraft(reviewId, serverPkgId) : null);
      const serverDraft = data?.lastDraft && (!serverPkgId || String(data.lastDraft.packageId || "").trim() === serverPkgId)
        ? data.lastDraft
        : null;
      const lastDraft = serverDraft || fallbackLocalDraft;
      if (serverDraft && serverPkgId) {
        saveLastSavedRevisionDraftLocal(reviewId, serverPkgId, serverDraft);
      }

      const originalEntry = buildOriginalSubmissionHistoryEntry(localBaseline, { reviewId, packageId: serverPkgId });
      const entriesWithOriginal = originalEntry && !merged.some(e => e.isOriginalSubmission)
        ? [...merged, originalEntry]
        : merged;

      const serverOriginalEntry = serverEntries.find(
        e => e && (e.isOriginalSubmission || Number(e.revisionNumber) === 0)
      ) || null;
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
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }

  return buildLocalFallbackHistory(localHistory, localBaseline, localLastDraft, reviewId, packageId);
}

export async function saveLastRevisionDraft(session, baselineSession, draftSession, notes, draftMeta = {}) {
  const savedAt = new Date().toISOString();
  const packageId = getPackageToken(session) || getPackageToken(baselineSession) || draftMeta.packageId || "";
  const lockedBaseline = ensureOriginalBaselineLocal(session, baselineSession) || baselineSession;
  const summary = buildRevisionDiffSummary(lockedBaseline, draftSession.products, notes, {
    revisedMarginPercent: draftSession.marginPercent
  });
  const inclusionsExclusions = normalizeIncExcItems(draftSession.inclusionsExclusions || []);
  const record = {
    draftId: draftMeta.draftId || `draft-${session.reviewId}`,
    status: "draft",
    baseSourceKind: draftMeta.baseSourceKind || "baseline",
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
    products: cloneSession(draftSession).products
  };

  saveLastSavedRevisionDraftLocal(session.reviewId, packageId, record);

  try {
    const res = await apiFetch("/api/review/draft", { method: "POST", body: record });
    if (!res.ok) {
      return { record, synced: false, error: `Server backup failed (${res.status})` };
    }
    return { record, synced: true, error: "" };
  } catch (err) {
    return { record, synced: false, error: err?.message || "Network unavailable" };
  }
}

export async function clearLastRevisionDraft(session) {
  const reviewId = session?.reviewId || "";
  if (!reviewId) return { synced: true, error: "" };
  const packageId = getPackageToken(session);

  try {
    const qs = new URLSearchParams({ reviewId });
    if (packageId) qs.set("packageId", packageId);
    if (session.assignedReviewerId) qs.set("reviewerId", session.assignedReviewerId);
    const res = await apiFetch(`/api/review/draft?${qs.toString()}`, { method: "DELETE" });
    if (!res.ok) {
      return { synced: false, error: `Server draft delete failed (${res.status})` };
    }
    clearLastSavedRevisionDraftLocal(reviewId, packageId);
    return { synced: true, error: "" };
  } catch (err) {
    clearLastSavedRevisionDraftLocal(reviewId, packageId);
    return { synced: false, error: err?.message || "Network unavailable" };
  }
}

/**
 * Submits a revision with idempotencyKey + revisionId sent to server.
 * Only writes to localStorage AFTER the server confirms res.ok (prevents phantom revisions).
 */
export async function postRevisionSubmission(
  session,
  baselineSession,
  revisedProducts,
  revisionNotes,
  inclusionsExclusions = null,
  options = {}
) {
  const reviewedAt = new Date().toISOString();
  const clientRevisionId = String(options.revisionId || generateId("rev")).trim();
  const idempotencyKey = String(options.idempotencyKey || clientRevisionId).trim();
  const packageId = getPackageToken(session) || getPackageToken(baselineSession) || "";
  const lockedBaseline = ensureOriginalBaselineLocal(session, baselineSession) || baselineSession;
  const marginPct = clampMarginPct(session.marginPercent ?? lockedBaseline?.marginPercent ?? 18);

  const clonedProducts = cloneSession({ products: revisedProducts }).products;
  const revisionSummary = buildRevisionDiffSummary(lockedBaseline, clonedProducts, revisionNotes, {
    revisedMarginPercent: marginPct
  });
  const { enrichedProducts, totals } = enrichProductsWithTotals(session, clonedProducts, marginPct);
  const resolvedIncExc = normalizeIncExcItems(
    Array.isArray(inclusionsExclusions) ? inclusionsExclusions : (session.inclusionsExclusions || [])
  );

  const payload = {
    revisionId: clientRevisionId,
    idempotencyKey,
    reviewId: session.reviewId,
    packageId,
    ownerEstimatorId: session.ownerEstimatorId || "",
    assignedReviewerId: session.assignedReviewerId || "",
    projectId: session.projectId,
    projectName: session.projectName,
    marginPercent: marginPct,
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
    baselineInclusionsExclusions: normalizeIncExcItems(lockedBaseline?.inclusionsExclusions || []),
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

  const res = await apiFetch("/api/review/submit", { method: "POST", body: payload });
  if (res.status === 401) throw new Error("Unauthorized");
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error || `Revision submit failed (${res.status})`);
  }
  const serverData = await res.json().catch(() => ({}));
  const canonicalRevisionId = String(serverData?.revisionId || clientRevisionId).trim();

  // Only persist local history AFTER server accepts submission
  const historyEntry = {
    revisionId: canonicalRevisionId,
    reviewId: session.reviewId,
    packageId,
    projectId: session.projectId,
    projectName: session.projectName,
    marginPercent: marginPct,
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
  clearLastSavedRevisionDraftLocal(session.reviewId, packageId);
  return { ...serverData, revisionId: canonicalRevisionId };
}
