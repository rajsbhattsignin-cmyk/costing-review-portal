/**
 * Scoped browser storage helpers (single copy).
 * Keys are strictly scoped to the signed-in user to prevent cross-account leakage.
 */

import { getPackageToken, hasMeaningfulProducts } from "./utils.js";
import { createImmutableBaselineSnapshot } from "./domain-math.js";

export const AUTH_TOKEN_KEY = "costing_review_auth_token";
export const AUTH_USER_KEY = "costing_review_auth_user";
const CTX_PREFIX = "pkg_ctx:";

export function getAuthToken() {
  try {
    return sessionStorage.getItem(AUTH_TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function getAuthUser() {
  try {
    const raw = sessionStorage.getItem(AUTH_USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveAuthSession(token, user) {
  try {
    if (token) sessionStorage.setItem(AUTH_TOKEN_KEY, String(token));
    if (user) sessionStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
  } catch {}
}

export function clearAuthSessionStorage() {
  try {
    sessionStorage.removeItem(AUTH_TOKEN_KEY);
    sessionStorage.removeItem(AUTH_USER_KEY);
    // Wipe all pkg_ctx entries so the next user in the same tab starts clean.
    const toRemove = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(CTX_PREFIX)) toRemove.push(k);
    }
    toRemove.forEach(k => sessionStorage.removeItem(k));
  } catch {}
}

export function getUserScope() {
  const user = getAuthUser();
  return String(user?.reviewerId || user?.userId || user?.username || "anon").trim();
}

export function readLocalJson(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeLocalJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function draftKey(reviewId, packageId = "") {
  const base = `revise_last_draft:${getUserScope()}:${String(reviewId || "")}`;
  return packageId ? `${base}:${packageId}` : base;
}

function historyKey(reviewId, packageId = "") {
  const base = `revise_history:${getUserScope()}:${String(reviewId || "")}`;
  return packageId ? `${base}:${packageId}` : base;
}

function baselineKey(reviewId, packageId = "") {
  const base = `revise_baseline:${getUserScope()}:${String(reviewId || "")}`;
  return packageId ? `${base}:${packageId}` : base;
}

export function contextStorageKey(reviewId, packageId = "") {
  return `${CTX_PREFIX}${getUserScope()}:${String(reviewId || "").trim()}::${String(packageId || "").trim()}`;
}

export function readContextStorage(reviewId, packageId = "") {
  try {
    const raw = sessionStorage.getItem(contextStorageKey(reviewId, packageId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeContextStorage(ctx) {
  try {
    sessionStorage.setItem(contextStorageKey(ctx.reviewId, ctx.packageId), JSON.stringify(ctx));
  } catch {}
}

export function pruneLocalKeysForReview(reviewId, keepPackageId = "") {
  try {
    const pDraft = draftKey(reviewId, "");
    const pHist = historyKey(reviewId, "");
    const pBase = baselineKey(reviewId, "");
    const kDraft = keepPackageId ? draftKey(reviewId, keepPackageId) : "";
    const kHist = keepPackageId ? historyKey(reviewId, keepPackageId) : "";
    const kBase = keepPackageId ? baselineKey(reviewId, keepPackageId) : "";

    const remove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith(pDraft) && k !== kDraft) remove.push(k);
      if (k.startsWith(pHist) && k !== kHist) remove.push(k);
      if (k.startsWith(pBase) && k !== kBase) remove.push(k);
    }
    remove.forEach(k => localStorage.removeItem(k));
  } catch {}
}

export function loadOriginalBaselineLocal(reviewId, packageId = "") {
  return readLocalJson(baselineKey(reviewId, packageId), null);
}

export function saveOriginalBaselineLocal(reviewId, packageId, baseline) {
  if (!reviewId || !packageId || !baseline) return;
  writeLocalJson(baselineKey(reviewId, packageId), baseline);
}

export function ensureOriginalBaselineLocal(session, fallbackSession = null) {
  const reviewId = String(session?.reviewId || fallbackSession?.reviewId || "").trim();
  if (!reviewId) return null;
  const packageId = getPackageToken(session) || getPackageToken(fallbackSession) || "";
  const key = baselineKey(reviewId, packageId);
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

export function loadLastSavedRevisionDraft(reviewId, packageId = "") {
  return readLocalJson(draftKey(reviewId, packageId), null);
}

export function saveLastSavedRevisionDraftLocal(reviewId, packageId, record) {
  if (!reviewId || !packageId || !record) return;
  writeLocalJson(draftKey(reviewId, packageId), record);
}

export function clearLastSavedRevisionDraftLocal(reviewId, packageId = "") {
  try {
    if (packageId) {
      localStorage.removeItem(draftKey(reviewId, packageId));
    } else {
      pruneLocalKeysForReview(reviewId, "");
      localStorage.removeItem(draftKey(reviewId, ""));
    }
  } catch {}
}

export function loadRevisionHistoryLocal(reviewId, packageId = "") {
  const list = readLocalJson(historyKey(reviewId, packageId), []);
  return Array.isArray(list) ? list : [];
}

export function writeRevisionHistoryLocal(reviewId, packageId, entries) {
  if (!reviewId || !packageId) return;
  writeLocalJson(historyKey(reviewId, packageId), Array.isArray(entries) ? entries.slice(0, 50) : []);
}

export function appendRevisionHistoryLocal(reviewId, entry, packageId = "") {
  const pkg = packageId || entry?.packageId || "";
  if (!reviewId || !pkg || !entry) return [];
  const existing = loadRevisionHistoryLocal(reviewId, pkg);
  const next = [entry, ...existing.filter(x => x.revisionId !== entry.revisionId)].slice(0, 50);
  writeLocalJson(historyKey(reviewId, pkg), next);
  return next;
}
