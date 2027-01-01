/**
 * Shared pure utilities — single source of truth for escaping, formatting,
 * IDs, snapshot kinds, approvals, inclusions/exclusions, and history dedupe.
 */

export const HISTORY_DEDUPE_WINDOW_MS = 10000;

export function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function round4(n) {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

export function fmtMoney(val) {
  return "$" + Number(val || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

export function generateId(prefix = "id") {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now()}-${rand}`;
}

export function deepClone(value) {
  if (typeof globalThis.structuredClone === "function") {
    try {
      return globalThis.structuredClone(value);
    } catch {
      // Fallback below
    }
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

export function deepFreeze(obj, seen = new WeakSet()) {
  if (!obj || typeof obj !== "object" || seen.has(obj)) return obj;
  seen.add(obj);
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key], seen);
  }
  return obj;
}

export function parseGcList(rawGc) {
  if (Array.isArray(rawGc)) {
    return rawGc
      .map(g => String(g || "").trim())
      .filter(g => g && g.toUpperCase() !== "UNASSIGNED");
  }
  return String(rawGc || "")
    .split(/[,;/|]+/)
    .map(g => g.trim())
    .filter(g => g && g.toUpperCase() !== "UNASSIGNED");
}

export function formatTimestamp(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

export function formatReceivedTimestamp(item) {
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

export function formatOrderQtyDisplay(product) {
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

/**
 * Canonical snapshot kind vocabulary across the entire app:
 * "baseline" | "draft" | "revised" | "approved"
 * Accepts legacy alias "received" at route boundaries.
 */
export function canonicalKind(kind) {
  const k = String(kind || "").trim().toLowerCase();
  if (k === "draft") return "draft";
  if (k === "approved") return "approved";
  if (k === "revised") return "revised";
  return "baseline";
}

export function getPackageToken(session) {
  if (!session || typeof session !== "object") return "";
  const explicit = String(session.packageId || session.PackageId || "").trim();
  if (explicit) return explicit;
  const stamp = String(session.baselineSentAt || session.sentAt || session.updatedAt || "").trim();
  return stamp ? `${session.reviewId || ""}:${stamp}` : "";
}

export function isOriginalEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.isOriginalSubmission) return true;
  const id = String(entry.revisionId || "").trim().toLowerCase();
  const status = String(entry.status || "").trim().toUpperCase();
  return id.startsWith("orig-") || status === "ORIGINAL SUBMISSION" || Number(entry.revisionNumber) === 0;
}

export function isApprovedEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  const status = String(entry.status || "").trim().toLowerCase();
  return (
    status === "approved" ||
    status === "pre-approved" ||
    status === "preapproved" ||
    Boolean(entry.wasApproved || entry.previouslyApproved || entry.approvedAt)
  );
}

/**
 * Consistent approval check — does NOT treat non-empty notes on an unapproved
 * revised session as approved.
 */
export function isSessionApproved(session) {
  if (!session || typeof session !== "object") return false;
  return isApprovedEntry(session);
}

export function hasMeaningfulProducts(products) {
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

export function normalizeIncExcState(rawState) {
  const s = String(rawState ?? "neutral").trim().toLowerCase();
  if (s === "included" || s === "include" || s === "tick" || s === "checked" || s === "true") {
    return "included";
  }
  if (s === "excluded" || s === "exclude" || s === "cross" || s === "unchecked" || s === "false") {
    return "excluded";
  }
  return "neutral";
}

export function normalizeIncExcItems(rawList) {
  if (!Array.isArray(rawList)) return [];
  const map = new Map();
  rawList.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    const rawKey = String(item.key ?? item.Key ?? "").trim();
    const rawLabel = String(
      item.label ?? item.Label ?? item.title ?? item.Title ?? item.name ?? item.Name ??
      item.text ?? item.Text ?? item.description ?? item.Description ?? rawKey
    ).trim();
    const id = String(item.id ?? item.Id ?? rawKey ?? `inc-exc-${idx + 1}`).trim();
    const looksLikeGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawLabel);
    const text = rawLabel && !looksLikeGuid ? rawLabel : (rawLabel || id);
    if (!text && !rawKey) return;
    const category = String(item.category ?? item.Category ?? "").trim();
    const state = normalizeIncExcState(item.state ?? item.State ?? item.status ?? item.Status ?? item.type);
    const comment = String(item.comment ?? item.Comment ?? item.note ?? item.Note ?? "").trim();
    const dedupeKey = `${category.toLowerCase()}|${(rawKey || text).toLowerCase()}`;
    map.set(dedupeKey, {
      ...item,
      id,
      key: rawKey || text,
      text,
      category,
      state,
      comment
    });
  });
  return Array.from(map.values());
}

export function splitIncExcNotesFromText(rawNotes) {
  const text = String(rawNotes || "");
  if (!text.trim()) return { baseNotes: "", incExcNote: "" };

  const pattern = /\[Inclusions & Exclusions - [^\]]+\]\s*([\s\S]*?)(?=\n\[Inclusions & Exclusions - |\s*$)/g;
  const extracted = [];
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const part = String(match[1] || "").trim();
    if (part && !extracted.includes(part)) extracted.push(part);
  }

  const baseNotes = text
    .replace(/\[Inclusions & Exclusions - [^\]]+\]\s*[^\n]*/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    baseNotes,
    incExcNote: extracted.join("\n")
  };
}

export function formatCombinedRevisionNotes(baseNotes, incExcNote) {
  const base = String(baseNotes || "").trim();
  const inc = String(incExcNote || "").trim();
  const formattedInc = inc ? `[Inclusions & Exclusions - Revision Notes] ${inc}` : "";
  return [base, formattedInc]
    .filter(part => part && (part === base || !base.includes(part)))
    .join("\n");
}

function buildHistoryContentKey(entry) {
  if (!entry || typeof entry !== "object") return "";
  const s = entry.summary || {};
  return [
    String(entry.packageId || "").trim().toLowerCase(),
    String(entry.status || "").trim().toLowerCase(),
    String(s.headline || "").trim().toLowerCase(),
    Number(s.editedProducts ?? 0) || 0,
    Number(s.addedProducts ?? 0) || 0,
    Number(s.removedProducts ?? 0) || 0,
    Number(s.addedAddOns ?? 0) || 0,
    Number(s.removedAddOns ?? 0) || 0,
    Number(s.costDelta ?? 0) || 0,
    String(entry.notes || "").trim()
  ].join("|");
}

export function dedupeHistoryEntries(entries) {
  if (!Array.isArray(entries)) return [];
  const seenIds = new Set();
  const recentByContent = new Map();
  const out = [];

  const sorted = [...entries].sort(
    (a, b) => (Date.parse(b?.submittedAt || 0) || 0) - (Date.parse(a?.submittedAt || 0) || 0)
  );

  for (const entry of sorted) {
    if (!entry || typeof entry !== "object") continue;
    const revId = String(entry.revisionId || "").trim();
    if (revId && seenIds.has(revId)) continue;

    const contentKey = buildHistoryContentKey(entry);
    const ts = Date.parse(entry.submittedAt || "");
    if (contentKey && Number.isFinite(ts)) {
      const prevTs = recentByContent.get(contentKey);
      if (prevTs !== undefined && Math.abs(prevTs - ts) <= HISTORY_DEDUPE_WINDOW_MS) {
        continue;
      }
      recentByContent.set(contentKey, ts);
    }

    if (revId) seenIds.add(revId);
    out.push(entry);
  }
  return out;
}

/**
 * Strict package scoping when packageId is known so legacy untagged entries
 * never bleed into newer packages of the same estimate.
 */
export function filterEntriesForPackage(entries, packageId = "") {
  const deduped = dedupeHistoryEntries(entries);
  const pkg = String(packageId || "").trim();
  if (!pkg) return deduped;
  return deduped.filter(e => e && String(e.packageId || "").trim() === pkg);
}

export function buildRevisionNumberMap(submittedEntries) {
  const map = new Map();
  if (!Array.isArray(submittedEntries) || submittedEntries.length === 0) return map;

  const chronological = submittedEntries
    .map((entry, idx) => ({ entry, idx, ts: Date.parse(entry?.submittedAt || 0) || 0 }))
    .sort((a, b) => (a.ts - b.ts) || (a.idx - b.idx));

  chronological.forEach((item, i) => {
    const revId = String(item.entry?.revisionId || "").trim();
    const num = Number.isFinite(Number(item.entry?.revisionNumber)) && Number(item.entry.revisionNumber) > 0
      ? Number(item.entry.revisionNumber)
      : (i + 1);
    map.set(revId || `idx:${item.idx}`, num);
  });

  return map;
}

export function formatRevisionDisplayLabel(entry, revNumber = null) {
  if (Number.isFinite(Number(revNumber)) && Number(revNumber) > 0) {
    return `Revision #${Number(revNumber)}`;
  }
  if (Number.isFinite(Number(entry?.revisionNumber)) && Number(entry.revisionNumber) > 0) {
    return `Revision #${entry.revisionNumber}`;
  }
  return entry?.revisionId || "Revision";
}

export function resolveLatestSubmittedEntry(entries, preferredRevisionId = "") {
  const submitted = (Array.isArray(entries) ? entries : []).filter(e => e && !isOriginalEntry(e));
  if (!submitted.length) return null;
  if (preferredRevisionId) {
    const needle = String(preferredRevisionId).trim().toLowerCase();
    const exact = submitted.find(e => String(e.revisionId || "").trim().toLowerCase() === needle);
    if (exact) return exact;
  }
  return submitted[0];
}
