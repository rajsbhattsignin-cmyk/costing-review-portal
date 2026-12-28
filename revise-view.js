let reviseBaseline = null;
let reviseDraftSession = null;
let reviseActiveEditKey = null;
let reviseHistoryEntries = [];
let reviseHistoryOpen = false;
let reviseLastSavedDraft = null;
let revisePreviewSnapshot = null;
let reviseSectionNotesOpen = false;
let reviseSectionNotesText = "";
let revisePendingPayload = null;
let reviseCancelModalOpen = false;
let reviseLoadedSourceKind = "received";
let reviseLoadedRevisionId = "";
let reviseDraftNoticeDismissed = false;
let reviseSubmitInFlight = false;

let reviseInitialMode = "edit";
let reviseInitialKind = "";
let reviseInitialRevisionId = "";

// Explicit selection state: rows are never clickable toggles and selection can never be cleared.
// mode: "view" (read-only snapshot) | "edit" (draft/revision editing)
// targetKind: "received" | "draft" | "revised" | "approved"
// targetId: revisionId or draftId or ""
let reviseSelectionState = {
  mode: "edit",
  targetKind: "received",
  targetId: ""
};

const REVISE_DEDUPE_WINDOW_MS = 10000;

function openReviewHistoryPreview(kind = "received", revisionId = "") {
  reviseInitialMode = "view";
  reviseInitialKind = normalizeReviseTargetKind(kind);
  reviseInitialRevisionId = String(revisionId || "").trim();
  reviseLoadDraftOnEntry = false;
  loadApprovedInReviseMode = false;
  const id = activeSession?.reviewId || reviseDraftSession?.reviewId || "";
  if (id) {
    location.hash = `#/revise/${encodeURIComponent(id)}`;
  }
}

function freezeImmutableSnapshot(obj) {
  if (!obj || typeof obj !== "object") return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    freezeImmutableSnapshot(obj[key]);
  }
  return obj;
}

function hasMeaningfulReviseProducts(products) {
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

function buildReviseEntryContentKey(entry) {
  if (!entry || typeof entry !== "object") return "";
  const s = entry.summary || {};
  return [
    String(entry.packageId || "").trim().toLowerCase(),
    String(entry.status || "").trim().toLowerCase(),
    String(s.headline || "").trim().toLowerCase(),
    Number(s.editedProducts ?? 0) || 0,
    Number(s.addedProducts ?? 0) || 0,
    Number(s.addedAddOns ?? 0) || 0,
    Number(s.costDelta ?? 0) || 0,
    String(entry.notes || "").trim()
  ].join("|");
}

function dedupeReviseHistoryEntries(entries) {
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

    const contentKey = buildReviseEntryContentKey(entry);
    const ts = Date.parse(entry.submittedAt || "");
    if (contentKey && Number.isFinite(ts)) {
      const prevTs = recentByContent.get(contentKey);
      if (prevTs !== undefined && Math.abs(prevTs - ts) <= REVISE_DEDUPE_WINDOW_MS) {
        continue;
      }
      recentByContent.set(contentKey, ts);
    }

    if (revId) seenIds.add(revId);
    out.push(entry);
  }
  return out;
}

function resolveImmutableBaselineSession(session, historyData = null) {
  const pkgId = typeof getRevisePackageToken === "function" ? getRevisePackageToken(session) : "";
  const localBase = typeof loadOriginalBaselineLocal === "function"
    ? loadOriginalBaselineLocal(session?.reviewId || "", pkgId)
    : null;
  const entries = Array.isArray(historyData?.entries) ? historyData.entries : [];
  const historyOriginal = entries.find(
    e => e && (e.isOriginalSubmission || Number(e.revisionNumber) === 0) && hasMeaningfulReviseProducts(e.products)
  );

  const serverBaseline =
    historyData?.baseline &&
    typeof historyData.baseline === "object" &&
    hasMeaningfulReviseProducts(historyData.baseline.products)
      ? {
          ...session,
          projectName: historyData.baseline.projectName || session?.projectName || "",
          packageId: historyData.baseline.packageId || session?.packageId || "",
          products: historyData.baseline.products,
          marginPercent: historyData.baseline.marginPercent ?? session?.baselineMarginPercent ?? session?.marginPercent ?? 18,
          inclusionsExclusions: Array.isArray(historyData.baseline.inclusionsExclusions)
            ? historyData.baseline.inclusionsExclusions
            : (session?.baselineInclusionsExclusions ?? session?.inclusionsExclusions ?? []),
          sentAt: historyData.baseline.sentAt || session?.baselineSentAt || session?.sentAt || ""
        }
      : null;

  const explicitBaseline =
    Array.isArray(session?.baselineProducts) && hasMeaningfulReviseProducts(session.baselineProducts)
      ? {
          ...session,
          products: session.baselineProducts,
          marginPercent: session.baselineMarginPercent ?? session.marginPercent ?? 18,
          inclusionsExclusions: session.baselineInclusionsExclusions ?? session.inclusionsExclusions ?? [],
          sentAt: session.baselineSentAt || session.sentAt || ""
        }
      : null;

  const localMeaningful = localBase && hasMeaningfulReviseProducts(localBase.products) ? localBase : null;
  const origMeaningful =
    historyData?.originalSubmission && hasMeaningfulReviseProducts(historyData.originalSubmission.products)
      ? historyData.originalSubmission
      : null;

  const candidate =
    serverBaseline ||
    historyOriginal ||
    origMeaningful ||
    localMeaningful ||
    explicitBaseline ||
    session;

  return freezeImmutableSnapshot(cloneReviseSession(candidate || { products: [] }));
}

function isReviewRouteMode() {
  const hash = (location.hash || "#/queue").replace(/^#/, "");
  return hash.split("/").filter(Boolean)[0] === "review";
}

function isMarginLocked(isPreview) {
  return Boolean(isPreview || isReviewRouteMode());
}

function normalizeReviseTargetKind(kind) {
  const k = String(kind || "").trim().toLowerCase();
  if (k === "draft") return "draft";
  if (k === "approved") return "approved";
  if (k === "revised") return "revised";
  return "received";
}

function buildReviseSnapshotFromTarget(kind, revisionId = "") {
  const normalizedKind = normalizeReviseTargetKind(kind);
  const revId = String(revisionId || "").trim();

  if (normalizedKind === "received") {
    if (!reviseBaseline) return null;
    return {
      source: "ORIGINAL (IMMUTABLE)",
      kind: "received",
      revisionId: "",
      timestamp: reviseBaseline.sentAt || "",
      marginPercent: reviseBaseline.marginPercent ?? 18,
      notes: "Original estimator package as received (immutable).",
      incExcNote: "",
      inclusionsExclusions: normalizeIncExcItems(reviseBaseline.inclusionsExclusions),
      products: cloneReviseSession(reviseBaseline).products
    };
  }

  if (normalizedKind === "draft") {
    if (!reviseLastSavedDraft) return null;
    return {
      source: "DRAFT (UNSENT)",
      kind: "draft",
      revisionId: reviseLastSavedDraft.draftId || "",
      timestamp: reviseLastSavedDraft.savedAt,
      marginPercent: reviseLastSavedDraft.marginPercent ?? reviseDraftSession?.marginPercent ?? 18,
      notes: reviseLastSavedDraft.notes || "",
      incExcNote: reviseLastSavedDraft.incExcNote || "",
      inclusionsExclusions: normalizeIncExcItems(reviseLastSavedDraft.inclusionsExclusions),
      products: cloneReviseSession({
        ...(reviseDraftSession || reviseBaseline || {}),
        products: reviseLastSavedDraft.products || []
      }).products
    };
  }

  const entry =
    reviseHistoryEntries.find(x => String(x?.revisionId || "") === revId) ||
    reviseHistoryEntries.find(x =>
      typeof isOriginalSubmissionEntry === "function" ? !isOriginalSubmissionEntry(x) : true
    ) ||
    null;
  if (!entry) return null;

  return {
    source: `REVISED & SUBMITTED (${entry.revisionId})`,
    kind: typeof isApprovedRevisionEntry === "function"
      ? (isApprovedRevisionEntry(entry) ? "approved" : "revised")
      : (isApprovedHistoryEntry(entry) ? "approved" : "revised"),
    revisionId: entry.revisionId,
    timestamp: entry.submittedAt,
    marginPercent: entry.marginPercent ?? reviseDraftSession?.marginPercent ?? 18,
    notes: entry.notes || "",
    incExcNote: "",
    inclusionsExclusions: normalizeIncExcItems(entry.inclusionsExclusions),
    products: cloneReviseSession({
      ...(reviseDraftSession || reviseBaseline || {}),
      products: entry.products || []
    }).products
  };
}

function selectReviseTargetView(kind, revisionId = "") {
  const normalizedKind = normalizeReviseTargetKind(kind);
  const revId = normalizedKind === "received" ? "" : String(revisionId || "").trim();

  if (
    reviseSelectionState.mode === "view" &&
    normalizeReviseTargetKind(reviseSelectionState.targetKind) === normalizedKind &&
    String(reviseSelectionState.targetId || "") === revId &&
    revisePreviewSnapshot
  ) {
    return;
  }

  const snapshot = buildReviseSnapshotFromTarget(normalizedKind, revId);
  if (!snapshot) {
    showToast("Snapshot not available.", true);
    return;
  }

  reviseSelectionState = {
    mode: "view",
    targetKind: snapshot.kind,
    targetId: snapshot.revisionId || ""
  };
  revisePreviewSnapshot = snapshot;
  reviseActiveEditKey = null;
  reviseSectionNotesOpen = false;
  paintReviseView(false);
}

function selectReviseTargetEdit(kind, revisionId = "") {
  const normalizedKind = normalizeReviseTargetKind(kind);
  const revId = normalizedKind === "received" ? "" : String(revisionId || "").trim();

  if (
    !revisePreviewSnapshot &&
    reviseSelectionState.mode === "edit" &&
    normalizeReviseTargetKind(reviseSelectionState.targetKind) === normalizedKind &&
    String(reviseSelectionState.targetId || "") === revId
  ) {
    return;
  }

  if (normalizedKind === "received") {
    if (!reviseBaseline) return;
    reviseDraftSession = cloneReviseSession(reviseBaseline);
    reviseLoadedSourceKind = "received";
    reviseLoadedRevisionId = "";
  } else if (normalizedKind === "draft") {
    if (!reviseLastSavedDraft || !reviseDraftSession) return;
    reviseDraftSession.marginPercent = reviseLastSavedDraft.marginPercent ?? reviseDraftSession.marginPercent;
    reviseDraftSession.inclusionsExclusions = normalizeIncExcItems(reviseLastSavedDraft.inclusionsExclusions);
    reviseDraftSession.products = cloneReviseSession({
      ...reviseDraftSession,
      products: reviseLastSavedDraft.products || []
    }).products;
    const splitNotes = splitIncExcNotesFromText(reviseLastSavedDraft.notes || "");
    const notesEl = document.getElementById("reviseNotesInput");
    if (notesEl) notesEl.value = splitNotes.baseNotes;
    if (reviseLastSavedDraft.incExcNote || splitNotes.incExcNote) {
      reviseSectionNotesText = reviseLastSavedDraft.incExcNote || splitNotes.incExcNote;
      reviseSectionNotesOpen = true;
    }
    reviseLoadedSourceKind = "draft";
    reviseLoadedRevisionId = reviseLastSavedDraft.draftId || "";
  } else {
    const entry = reviseHistoryEntries.find(x => String(x?.revisionId || "") === revId);
    if (!entry || !reviseDraftSession) return;
    reviseDraftSession.marginPercent = entry.marginPercent ?? reviseDraftSession.marginPercent;
    reviseDraftSession.inclusionsExclusions = normalizeIncExcItems(entry.inclusionsExclusions);
    reviseDraftSession.products = cloneReviseSession({
      ...reviseDraftSession,
      products: entry.products || []
    }).products;
    const splitNotes = splitIncExcNotesFromText(entry.notes || "");
    const notesEl = document.getElementById("reviseNotesInput");
    if (notesEl) notesEl.value = splitNotes.baseNotes;
    reviseLoadedSourceKind = isApprovedHistoryEntry(entry) ? "approved" : "revised";
    reviseLoadedRevisionId = entry.revisionId || "";
  }

  reviseSelectionState = {
    mode: "edit",
    targetKind: normalizedKind,
    targetId: revId
  };
  revisePreviewSnapshot = null;
  reviseActiveEditKey = null;
  paintReviseView(false);
}

function getReviseButtonStates() {
  const activeKind = normalizeReviseTargetKind(reviseSelectionState.targetKind);
  const activeId = String(reviseSelectionState.targetId || "");
  const isViewing = Boolean(revisePreviewSnapshot) || reviseSelectionState.mode === "view";
  const isEditing = !isViewing && reviseSelectionState.mode === "edit";

  return {
    activeKind,
    activeId,
    isViewing,
    isEditing,
    viewLabel: isViewing ? "Viewing" : "View",
    editLabel: isEditing ? "Editing" : "Edit",
    footerLabel: isEditing ? "Editing" : "Edit"
  };
}

function openReviseView() {
  if (!activeSession) return;
  loadApprovedInReviseMode = typeof isSessionApproved === "function" ? isSessionApproved(activeSession) : false;
  reviseSeedSource = null;
  reviseLoadDraftOnEntry = false;
  reviseInitialMode = "edit";
  reviseInitialKind = "";
  reviseInitialRevisionId = "";
  location.hash = `#/revise/${encodeURIComponent(activeSession.reviewId)}`;
}

function toggleReviseHistory() {
  reviseHistoryOpen = !reviseHistoryOpen;
  paintReviseView(false);
}

function toggleReviseAccordion(productId) {
  if (!reviseDraftSession) return;
  if (expandedProductIds.has(productId)) expandedProductIds.delete(productId);
  else expandedProductIds.add(productId);
  paintReviseView(false);
}

function toggleAllReviseAccordions() {
  if (!reviseDraftSession) return;
  const products = reviseDraftSession.products || [];
  const allExpanded = products.length > 0 && products.every(p => expandedProductIds.has(p.id));
  expandedProductIds.clear();
  if (!allExpanded) {
    products.forEach(p => expandedProductIds.add(p.id));
  }
  paintReviseView(false);
}

function stepReviseMarginInput(delta) {
  if (isMarginLocked(revisePreviewSnapshot)) return;
  const input = document.getElementById("marginInput");
  if (!input || !reviseDraftSession) return;
  const current = Number(input.value) || 0;
  const next = Math.min(99, Math.max(0, Math.round((current + delta) * 100) / 100));
  input.value = String(next);
  reviseDraftSession.marginPercent = next;
  paintReviseView(false);
}

function updateReviseMarginFromInput() {
  if (isMarginLocked(revisePreviewSnapshot)) return;
  const input = document.getElementById("marginInput");
  if (!input || !reviseDraftSession) return;
  reviseDraftSession.marginPercent = Math.min(99, Math.max(0, Number(input.value) || 0));
  paintReviseView(false);
}

function renderReviseSlot(key, displayHtml, value, inputType = "number", step = "0.01", extraClass = "") {
  if (revisePreviewSnapshot) {
    return `<span class="${extraClass}">${displayHtml}</span>`;
  }

  if (reviseActiveEditKey === key) {
    return `
      <input
        class="revise-input ${extraClass}"
        style="display:inline-block; width:auto; min-width:74px; max-width:170px; padding:2px 6px;"
        data-revise-editor="1"
        type="${inputType}"
        ${inputType === "number" ? `step="${step}" min="0"` : ""}
        value="${escapeHtml(value)}"
        onclick="event.stopPropagation()"
        onkeydown="handleReviseEditorKey(event, '${key}')"
        onblur="commitReviseEditor('${key}', this.value)"
      />
    `;
  }

  return `
    <span
      class="revise-click-edit ${extraClass}"
      style="cursor:pointer; border-bottom:1px dashed var(--teal); padding:0 2px;"
      title="Click to edit"
      onclick="event.stopPropagation(); startReviseEditor('${key}');"
    >${displayHtml}</span>
  `;
}

function startReviseEditor(key) {
  if (revisePreviewSnapshot) return;
  reviseActiveEditKey = key;
  paintReviseView(true);
}

function handleReviseEditorKey(event, key) {
  if (event.key === "Enter") {
    event.preventDefault();
    event.currentTarget.blur();
  } else if (event.key === "Escape") {
    event.preventDefault();
    reviseActiveEditKey = null;
    paintReviseView(false);
  }
}

function commitReviseEditor(key, rawValue) {
  if (reviseActiveEditKey !== key) return;
  reviseActiveEditKey = null;
  if (!reviseDraftSession || revisePreviewSnapshot) return;

  const parts = key.split(":");

  if (parts[0] === "prod") {
    const pIdx = Number(parts[1]);
    const field = parts[2];
    const prod = reviseDraftSession.products?.[pIdx];
    if (!prod) return;

    if (field === "description") {
      prod.description = String(rawValue || "");
    } else if (field === "wastePct") {
      const pct = Math.min(99, Math.max(0, Number(rawValue) || 0));
      prod.wasteRatio = pct / 100;
      recalcReviseProductMetrics(prod);
    } else if (field === "supplyUnitCostRate") {
      prod.supplyUnitCostRate = Math.max(0, Number(rawValue) || 0);
      recalcReviseProductMetrics(prod);
    }
  } else if (parts[0] === "addon") {
    const pIdx = Number(parts[1]);
    const aIdx = Number(parts[2]);
    const field = parts[3];
    const addon = reviseDraftSession.products?.[pIdx]?.addOns?.[aIdx];
    if (!addon || addon.isTariff) return;

    if (field === "description") {
      addon.description = String(rawValue || "");
    } else if (field === "qty") {
      addon.qty = Math.max(0, Number(rawValue) || 0);
    } else if (field === "unitCostRate") {
      addon.unitCostRate = Math.max(0, Number(rawValue) || 0);
    }
    recalcReviseProductMetrics(reviseDraftSession.products[pIdx]);
  }

  paintReviseView(false);
}

function formatRevisionTimestamp(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

function normalizeIncExcItems(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item, idx) => {
    const rawState = String(
      item?.state ?? item?.State ?? item?.status ?? item?.Status ?? item?.type ?? "neutral"
    ).trim().toLowerCase();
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
    return {
      id,
      text,
      state,
      comment: String(item?.comment ?? item?.Comment ?? item?.note ?? item?.Note ?? "").trim()
    };
  }).filter(x => x.text);
}

function splitIncExcNotesFromText(rawNotes) {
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

function isApprovedHistoryEntry(entry) {
  const status = String(entry?.status || "").trim().toLowerCase();
  return status === "approved" || status === "pre-approved" || status === "preapproved" || Boolean(entry?.wasApproved || entry?.approvedAt);
}

function findApprovedSnapshotEntry(session, entries, lastDraft) {
  const list = Array.isArray(entries) ? entries : [];
  const explicitApproved = list.find(e => isApprovedHistoryEntry(e) && Array.isArray(e.products) && e.products.length > 0);
  if (explicitApproved) return explicitApproved;

  const approvedTime = Date.parse(session?.approvedAt || session?.reviewedAt || "");
  if (Number.isFinite(approvedTime)) {
    const candidates = list
      .filter(e => Array.isArray(e.products) && e.products.length > 0 && Number.isFinite(Date.parse(e.submittedAt || "")))
      .sort((a, b) => Math.abs(Date.parse(a.submittedAt) - approvedTime) - Math.abs(Date.parse(b.submittedAt) - approvedTime));
    if (candidates.length) return candidates[0];
  }

  if (lastDraft && isApprovedHistoryEntry(lastDraft) && Array.isArray(lastDraft.products) && lastDraft.products.length > 0) {
    return lastDraft;
  }

  return null;
}

function hasActiveReviseEdits(currentNotes = "") {
  if (revisePreviewSnapshot || !reviseBaseline || !reviseDraftSession) return false;
  const diff = buildRevisionDiffSummary(reviseBaseline, reviseDraftSession.products, currentNotes, {
    revisedMarginPercent: reviseDraftSession.marginPercent
  });
  return hasSaveableRevisionChanges(diff, currentNotes);
}

function syncReviseEditingState() {
  if (!reviseDraftSession || !reviseBaseline || revisePreviewSnapshot) return;
  const isReviewMode = isReviewRouteMode();
  const notesEl = document.getElementById("reviseNotesInput");
  const currentNotes = notesEl ? String(notesEl.value || "") : "";
  const diff = buildRevisionDiffSummary(reviseBaseline, reviseDraftSession.products, currentNotes, {
    revisedMarginPercent: reviseDraftSession.marginPercent
  });
  const canSaveRevision = !isReviewMode && hasSaveableRevisionChanges(diff, currentNotes);

  const saveBtn = document.querySelector('button[aria-label="Save Draft"]');
  if (saveBtn) {
    saveBtn.disabled = !canSaveRevision;
    saveBtn.style.background = canSaveRevision ? "rgba(66,184,158,0.14)" : "rgba(255,255,255,0.02)";
    saveBtn.style.borderColor = canSaveRevision ? "rgba(66,184,158,0.38)" : "var(--border-subtle)";
    saveBtn.style.color = canSaveRevision ? "#75d4be" : "#646e80";
  }
}

function cycleIncExcState(idx) {
  if (revisePreviewSnapshot || !reviseDraftSession) return;
  const list = normalizeIncExcItems(reviseDraftSession.inclusionsExclusions);
  const current = list[idx];
  if (!current) return;
  const nextState =
    current.state === "neutral" ? "included" :
    current.state === "included" ? "excluded" : "neutral";
  current.state = nextState;
  reviseDraftSession.inclusionsExclusions = list;
  paintReviseView(false);
}

function toggleIncExcSectionNotes() {
  if (revisePreviewSnapshot) return;
  const ta = document.getElementById("incExcSectionNotesInput");
  if (ta) reviseSectionNotesText = String(ta.value || "");
  reviseSectionNotesOpen = !reviseSectionNotesOpen;
  paintReviseView(false);
}

function updateIncExcSectionNotes(value) {
  reviseSectionNotesText = String(value || "");
  syncReviseEditingState();
}

function updateReviseNotesInput() {
  syncReviseEditingState();
}

function appendIncExcNotesToTarget(targetTextareaId, headingLabel) {
  const note = String(
    document.getElementById("incExcSectionNotesInput")?.value ?? reviseSectionNotesText ?? ""
  ).trim();
  if (!note) return;

  const ta = document.getElementById(targetTextareaId);
  if (!ta) return;

  const line = `[Inclusions & Exclusions - ${headingLabel}] ${note}`;
  const existing = String(ta.value || "");
  if (existing.includes(line) || existing.includes(note)) return;
  ta.value = existing ? `${existing}\n${line}` : line;
}

function collectRevisionNotesBreakdown() {
  const incExcNote = String(
    document.getElementById("incExcSectionNotesInput")?.value ?? reviseSectionNotesText ?? ""
  ).trim();
  const rawBaseRevisionNotes = String(
    document.getElementById("reviseNotesInput")?.value ?? ""
  ).trim();
  const splitBase = splitIncExcNotesFromText(rawBaseRevisionNotes);
  const baseRevisionNotes = splitBase.baseNotes;
  const effectiveIncExcNote = incExcNote || splitBase.incExcNote;

  const heading = "Revision Notes";
  const formattedIncExc = effectiveIncExcNote ? `[Inclusions & Exclusions - ${heading}] ${effectiveIncExcNote}` : "";
  const combinedNotes = [baseRevisionNotes, formattedIncExc]
    .filter(part => part && !baseRevisionNotes.includes(part))
    .join("\n");

  return {
    incExcNote: effectiveIncExcNote,
    baseRevisionNotes,
    combinedNotes
  };
}

function closeConfirmRevisionModal() {
  if (typeof stopVoice === "function") stopVoice();
  revisePendingPayload = null;
  const backdrop = document.getElementById("confirmRevisionModal");
  if (backdrop) {
    backdrop.classList.remove("open");
    backdrop.remove();
  }
  if (typeof syncHeaderBreadcrumb === "function" && reviseDraftSession) {
    syncHeaderBreadcrumb("revise", reviseDraftSession);
  }
}

function openConfirmRevisionModal(payload) {
  closeConfirmRevisionModal();
  const idempotencyKey = `rev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  revisePendingPayload = { ...payload, idempotencyKey };

  const diff = payload.diff || { editedProducts: 0, addedProducts: 0, addedAddOns: 0, costDelta: 0, salesDelta: 0 };
  const salesDelta = Number(diff.salesDelta ?? diff.salesPreviewDelta ?? 0);
  const incExcDisplay = payload.incExcNote
    ? escapeHtml(payload.incExcNote)
    : `<span class="sub">None</span>`;

  const backdrop = document.createElement("div");
  backdrop.id = "confirmRevisionModal";
  backdrop.className = "modal-backdrop open";
  backdrop.innerHTML = `
    <div class="modal-card" style="border-color:var(--blue-soft);" onclick="event.stopPropagation()">
      <div class="overview-header-row">
        <h3 class="modal-title" style="color:var(--blue-soft); margin:0;">Confirm Revision</h3>
        <button type="button" class="btn btn-ghost" onclick="closeConfirmRevisionModal()">✕</button>
      </div>
      <div class="sub" style="margin-top:4px;">Review changes and notes before sending revision for <strong>${escapeHtml(payload.session.projectName || payload.session.reviewId)}</strong>.</div>

      <div class="revise-summary-strip" style="margin-top:10px; grid-template-columns:repeat(auto-fit, minmax(110px, 1fr));">
        <div class="kpi-box"><div class="kpi-label">Edited Items</div><div class="kpi-val">${diff.editedProducts}</div></div>
        <div class="kpi-box"><div class="kpi-label">New Items</div><div class="kpi-val" style="color:var(--teal);">+${diff.addedProducts}</div></div>
        <div class="kpi-box"><div class="kpi-label">New Add-Ons</div><div class="kpi-val" style="color:var(--blue-soft);">+${diff.addedAddOns}</div></div>
        <div class="kpi-box"><div class="kpi-label">Δ Cost</div><div class="kpi-val">${diff.costDelta >= 0 ? "+" : "-"}${fmtMoney(Math.abs(diff.costDelta))}</div></div>
        <div class="kpi-box"><div class="kpi-label">Δ Sales</div><div class="kpi-val" style="color:var(--gold);">${salesDelta >= 0 ? "+" : "-"}${fmtMoney(Math.abs(salesDelta))}</div></div>
      </div>

      <div style="margin-top:10px; border-top:1px solid var(--border-subtle); padding-top:8px;">
        <div class="overview-line-label" style="margin-bottom:4px;">Inclusions &amp; Exclusions Notes</div>
        <div class="overview-line-val" style="white-space:pre-wrap;">${incExcDisplay}</div>
      </div>

      <div style="margin-top:10px; border-top:1px solid var(--border-subtle); padding-top:8px;">
        <div class="overview-header-row" style="margin-bottom:4px;">
          <label class="overview-line-label" for="confirmRevisionNotesInput" style="margin:0;">Revision Notes</label>
          <button type="button" class="btn btn-ghost" onclick="toggleVoice('confirmRevisionNotesInput', 'stt-confirm-revise', this)">🎙️ Voice</button>
        </div>
        <textarea id="confirmRevisionNotesInput" class="revise-input" rows="3" placeholder="Summarize why waste %, rates, or new items changed...">${escapeHtml(payload.baseRevisionNotes || "")}</textarea>
        <div id="stt-confirm-revise" class="sub" style="margin-top:4px;">Voice STT ready</div>
      </div>

      <div class="modal-actions" style="margin-top:14px;">
        <button type="button" class="btn btn-ghost" onclick="closeConfirmRevisionModal()">Cancel</button>
        <button type="button" id="confirmSendRevisionBtn" class="btn btn-revise" onclick="confirmAndSubmitRevision()">Confirm &amp; Send Revision</button>
      </div>
    </div>
  `;
  backdrop.addEventListener("click", closeConfirmRevisionModal);
  document.body.appendChild(backdrop);
  if (typeof syncHeaderBreadcrumb === "function" && reviseDraftSession) {
    syncHeaderBreadcrumb("revise", reviseDraftSession);
  }
}

async function confirmAndSubmitRevision() {
  if (reviseSubmitInFlight) return;
  const payload = revisePendingPayload;
  if (!payload) return;
  reviseSubmitInFlight = true;

  const confirmBtn = document.getElementById("confirmSendRevisionBtn");
  if (confirmBtn) confirmBtn.disabled = true;

  const modalNotesInput = document.getElementById("confirmRevisionNotesInput");
  const editedBaseNotes = modalNotesInput
    ? String(modalNotesInput.value || "").trim()
    : String(payload.baseRevisionNotes || "").trim();

  const revNotesInput = document.getElementById("reviseNotesInput");
  if (revNotesInput) revNotesInput.value = editedBaseNotes;

  const incExcNote = String(payload.incExcNote || "").trim();
  const heading = "Revision Notes";
  const formattedIncExc = incExcNote ? `[Inclusions & Exclusions - ${heading}] ${incExcNote}` : "";
  const combinedNotes = [editedBaseNotes, formattedIncExc]
    .filter(part => part && !editedBaseNotes.includes(part))
    .join("\n");

  closeConfirmRevisionModal();

  const { session, baseline, products, incExc, idempotencyKey } = payload;

  try {
    await postRevisionSubmission(session, baseline, products, combinedNotes, incExc, { idempotencyKey });
    session.status = "revised";
    session.inclusionsExclusions = incExc;
    session.revisionNotes = combinedNotes;
    session.reviewerNotes = combinedNotes;
    reviseLastSavedDraft = null;
    reviseSectionNotesText = "";
    reviseSectionNotesOpen = false;
    revisePreviewSnapshot = null;
    const pkgId = typeof getRevisePackageToken === "function" ? getRevisePackageToken(session) : "";
    const historyData = await fetchRevisionHistory(session.reviewId, pkgId);
    reviseHistoryEntries = dedupeReviseHistoryEntries(historyData.entries || []);
    reviseLastSavedDraft = historyData.lastDraft || null;

    const latestSubmitted = reviseHistoryEntries.find(e =>
      typeof isOriginalSubmissionEntry === "function" ? !isOriginalSubmissionEntry(e) : true
    );
    reviseLoadedSourceKind = latestSubmitted && isApprovedHistoryEntry(latestSubmitted) ? "approved" : "revised";
    reviseLoadedRevisionId = latestSubmitted?.revisionId || "";
    reviseSelectionState = {
      mode: "edit",
      targetKind: reviseLoadedSourceKind,
      targetId: reviseLoadedRevisionId
    };

    showToast("Revision sent to app notification panel!");
    location.hash = `#/review/${encodeURIComponent(session.reviewId)}`;
  } catch (err) {
    showToast(`Revision failed: ${err.message}`, true);
  } finally {
    reviseSubmitInFlight = false;
  }
}

function closeCancelReviseModal() {
  reviseCancelModalOpen = false;
  const backdrop = document.getElementById("cancelReviseModal");
  if (backdrop) {
    backdrop.classList.remove("open");
    backdrop.remove();
  }
  if (typeof syncHeaderBreadcrumb === "function" && reviseDraftSession) {
    syncHeaderBreadcrumb("revise", reviseDraftSession);
  }
}

function openCancelReviseModal() {
  if (!activeSession) return;
  const notes = document.getElementById("reviseNotesInput")?.value || "";
  const diff = reviseBaseline && reviseDraftSession
    ? buildRevisionDiffSummary(reviseBaseline, reviseDraftSession.products, notes, {
        revisedMarginPercent: reviseDraftSession.marginPercent
      })
    : { editedProducts: 0, addedProducts: 0, addedAddOns: 0 };

  if (!hasSaveableRevisionChanges(diff, notes)) {
    location.hash = `#/review/${encodeURIComponent(activeSession.reviewId)}`;
    return;
  }

  closeCancelReviseModal();
  reviseCancelModalOpen = true;

  const backdrop = document.createElement("div");
  backdrop.id = "cancelReviseModal";
  backdrop.className = "modal-backdrop open";
  backdrop.innerHTML = `
    <div class="modal-card" style="border-color:var(--blue-soft);" onclick="event.stopPropagation()">
      <div class="overview-header-row">
        <h3 class="modal-title" style="color:var(--blue-soft); margin:0;">Leave Revise Mode?</h3>
        <button type="button" class="btn btn-ghost" onclick="closeCancelReviseModal()">✕</button>
      </div>
      <div class="sub" style="margin-top:6px;">You have unsaved revision changes for <strong>${escapeHtml(activeSession.projectName || activeSession.reviewId)}</strong>. Discard or save your draft before returning to Review mode?</div>
      <div class="modal-actions" style="margin-top:14px;">
        <button type="button" class="btn btn-ghost" onclick="closeCancelReviseModal()">Keep Revising</button>
        <button type="button" class="btn btn-reject" onclick="discardReviseAndReturnToReview()">Discard Draft</button>
        <button type="button" class="btn btn-revise" onclick="saveReviseAndReturnToReview()">Save Draft</button>
      </div>
    </div>
  `;
  backdrop.addEventListener("click", closeCancelReviseModal);
  document.body.appendChild(backdrop);
  if (typeof syncHeaderBreadcrumb === "function" && reviseDraftSession) {
    syncHeaderBreadcrumb("revise", reviseDraftSession);
  }
}

async function discardReviseAndReturnToReview() {
  if (!activeSession) return;
  closeCancelReviseModal();
  if (typeof clearLastRevisionDraft === "function") {
    await clearLastRevisionDraft(activeSession);
  }
  reviseLastSavedDraft = null;
  reviseDraftSession = reviseBaseline ? cloneReviseSession(reviseBaseline) : null;
  reviseActiveEditKey = null;
  revisePreviewSnapshot = null;
  reviseSelectionState = { mode: "edit", targetKind: "received", targetId: "" };
  location.hash = `#/review/${encodeURIComponent(activeSession.reviewId)}`;
}

async function saveReviseAndReturnToReview() {
  if (!activeSession || !reviseBaseline || !reviseDraftSession) return;
  const breakdown = collectRevisionNotesBreakdown();
  const diff = buildRevisionDiffSummary(reviseBaseline, reviseDraftSession.products, breakdown.combinedNotes, {
    revisedMarginPercent: reviseDraftSession.marginPercent
  });
  if (hasSaveableRevisionChanges(diff, breakdown.combinedNotes)) {
    const pkgId = typeof getRevisePackageToken === "function"
      ? (getRevisePackageToken(activeSession) || getRevisePackageToken(reviseBaseline))
      : "";
    reviseLastSavedDraft = await saveLastRevisionDraft(
      activeSession,
      reviseBaseline,
      reviseDraftSession,
      breakdown.baseRevisionNotes,
      {
        packageId: pkgId,
        baseSourceKind: reviseLoadedSourceKind,
        baseRevisionId: reviseLoadedRevisionId,
        incExcNote: breakdown.incExcNote
      }
    );
    showToast("Saved draft (local + backup).");
  }
  closeCancelReviseModal();
  location.hash = `#/review/${encodeURIComponent(activeSession.reviewId)}`;
}

function normalizeProductsForDraftComparison(products) {
  return (Array.isArray(products) ? products : []).map((p, pIdx) => ({
    id: String(p?.id || `prod-${pIdx + 1}`),
    tag: String(p?.tag || ""),
    description: String(p?.description || ""),
    unit: String(p?.unit || "EA"),
    netArea: reviseRound4(p?.netArea ?? p?.takeoffQty ?? 0),
    moqBoxMultiple: reviseRound4(p?.moqBoxMultiple ?? 0),
    wasteRatio: reviseRound4(p?.wasteRatio ?? 0),
    takeoffQty: reviseRound4(p?.takeoffQty ?? 0),
    orderQty: reviseRound4(p?.orderQty ?? 0),
    supplyUnitCostRate: reviseRound2(p?.supplyUnitCostRate ?? 0),
    isNew: Boolean(p?.isNew),
    addOns: (Array.isArray(p?.addOns) ? p.addOns : []).map((a, aIdx) => ({
      id: String(a?.id || a?.lineId || `addon-${aIdx + 1}`),
      description: String(a?.description || ""),
      unit: String(a?.unit || "EA"),
      qtyRule: String(a?.qtyRule || ""),
      qty: reviseRound4(a?.qty ?? 0),
      unitCostRate: reviseRound2(a?.unitCostRate ?? 0),
      calcMode: String(a?.calcMode || ""),
      ruleValue: reviseRound4(a?.ruleValue ?? 0),
      isTariff: Boolean(a?.isTariff),
      isNew: Boolean(a?.isNew)
    }))
  }));
}

function hasSaveableRevisionChanges(diff, notes) {
  const hasLineChanges =
    (diff?.editedProducts || 0) > 0 ||
    (diff?.addedProducts || 0) > 0 ||
    (diff?.addedAddOns || 0) > 0;

  const baseMargin = Number(reviseBaseline?.marginPercent ?? 18);
  const draftMargin = Number(reviseDraftSession?.marginPercent ?? baseMargin);
  const marginChanged = Math.abs(draftMargin - baseMargin) > 1e-9;

  const notesChanged = String(notes || "").trim().length > 0;
  const incExcNoteChanged = String(
    document.getElementById("incExcSectionNotesInput")?.value ?? reviseSectionNotesText ?? ""
  ).trim().length > 0;
  const incExcChanged =
    JSON.stringify(normalizeIncExcItems(reviseDraftSession?.inclusionsExclusions)) !==
    JSON.stringify(normalizeIncExcItems(reviseBaseline?.inclusionsExclusions));

  const matchesLastDraft =
    reviseLastSavedDraft &&
    Math.abs(Number(reviseLastSavedDraft.marginPercent ?? draftMargin) - draftMargin) <= 1e-9 &&
    String(reviseLastSavedDraft.notes || "").trim() === String(notes || "").trim() &&
    String(reviseLastSavedDraft.incExcNote || "").trim() === String(
      document.getElementById("incExcSectionNotesInput")?.value ?? reviseSectionNotesText ?? ""
    ).trim() &&
    JSON.stringify(normalizeIncExcItems(reviseLastSavedDraft.inclusionsExclusions)) ===
      JSON.stringify(normalizeIncExcItems(reviseDraftSession?.inclusionsExclusions)) &&
    JSON.stringify(normalizeProductsForDraftComparison(reviseLastSavedDraft.products)) ===
      JSON.stringify(normalizeProductsForDraftComparison(reviseDraftSession?.products));

  return (hasLineChanges || marginChanged || notesChanged || incExcNoteChanged || incExcChanged) && !matchesLastDraft;
}

function revertReviseDraftToBaseline() {
  if (revisePreviewSnapshot || !reviseBaseline) return;
  reviseDraftSession = cloneReviseSession(reviseBaseline);
  reviseActiveEditKey = null;
  reviseLoadedSourceKind = "received";
  reviseLoadedRevisionId = "";
  reviseSelectionState = { mode: "edit", targetKind: "received", targetId: "" };
  showToast("Reverted draft back to original quote.");
  paintReviseView(false);
}

function openLastRevisionPreview() {
  selectReviseTargetView("draft", reviseLastSavedDraft?.draftId || "");
}

function openHistoryRevisionPreview(revisionId) {
  const entry = reviseHistoryEntries.find(x => x.revisionId === revisionId);
  const kind = entry && isApprovedHistoryEntry(entry) ? "approved" : "revised";
  selectReviseTargetView(kind, revisionId);
}

function openReceivedBaselinePreview() {
  selectReviseTargetView("received", "");
}

function closeRevisionPreview() {
  revisePreviewSnapshot = null;
  reviseSelectionState = {
    mode: "edit",
    targetKind: normalizeReviseTargetKind(reviseLoadedSourceKind),
    targetId: String(reviseLoadedRevisionId || "")
  };
  paintReviseView(false);
}

function loadPreviewIntoDraft() {
  if (!revisePreviewSnapshot) return;
  selectReviseTargetEdit(revisePreviewSnapshot.kind || "revised", revisePreviewSnapshot.revisionId || "");
  showToast("Loaded snapshot into editable draft.");
}

async function saveReviseDraftAction() {
  if (!activeSession || !reviseBaseline || !reviseDraftSession) return;
  const breakdown = collectRevisionNotesBreakdown();
  const diff = buildRevisionDiffSummary(reviseBaseline, reviseDraftSession.products, breakdown.combinedNotes, {
    revisedMarginPercent: reviseDraftSession.marginPercent
  });
  if (!hasSaveableRevisionChanges(diff, breakdown.combinedNotes)) {
    showToast("No changes to save.");
    return;
  }
  const pkgId = typeof getRevisePackageToken === "function"
    ? (getRevisePackageToken(activeSession) || getRevisePackageToken(reviseBaseline))
    : "";
  reviseLastSavedDraft = await saveLastRevisionDraft(
    activeSession,
    reviseBaseline,
    reviseDraftSession,
    breakdown.baseRevisionNotes,
    {
      packageId: pkgId,
      baseSourceKind: reviseLoadedSourceKind,
      baseRevisionId: reviseLoadedRevisionId,
      incExcNote: breakdown.incExcNote
    }
  );
  reviseDraftNoticeDismissed = false;
  showToast("Saved draft (local + backup).");
  paintReviseView(false);
}

async function discardSavedDraftInRevise() {
  if (!activeSession) return;
  if (typeof clearLastRevisionDraft === "function") {
    await clearLastRevisionDraft(activeSession);
  }
  reviseLastSavedDraft = null;
  reviseDraftNoticeDismissed = false;
  reviseDraftSession = reviseBaseline ? cloneReviseSession(reviseBaseline) : null;
  const latestSubmitted = reviseHistoryEntries.find(e =>
    typeof isOriginalSubmissionEntry === "function" ? !isOriginalSubmissionEntry(e) : true
  );
  reviseLoadedSourceKind = latestSubmitted && isApprovedHistoryEntry(latestSubmitted)
    ? "approved"
    : (latestSubmitted ? "revised" : "received");
  reviseLoadedRevisionId = latestSubmitted?.revisionId || "";
  revisePreviewSnapshot = null;
  reviseSelectionState = {
    mode: "edit",
    targetKind: reviseLoadedSourceKind,
    targetId: reviseLoadedRevisionId
  };
  showToast("Draft discarded.");
  paintReviseView(false);
}

function buildReviseHtml(session, calc, expandedIds, diff, isPreview, currentNotes = "") {
  const gcChips = parseGcList(session.gcName);
  const gcChipsHtml = gcChips.length
    ? gcChips.map(g => `<span class="gc-chip">${escapeHtml(g)}</span>`).join("")
    : `<span class="gc-chip unassigned">Unassigned</span>`;

  const statusLower = String(session.status || "pending").toLowerCase();
  const badgeClass =
    statusLower === "approved" ? "badge-approved" :
    statusLower === "rejected" ? "badge-rejected" :
    statusLower === "revised" ? "badge-revised" : "badge-pending";

  const isReviewMode = isReviewRouteMode();
  const marginLocked = isMarginLocked(isPreview);
  const canSaveRevision = !isPreview && !isReviewMode && hasSaveableRevisionChanges(diff, currentNotes);
  const isEditingCurrent = !isPreview && !isReviewMode && hasActiveReviseEdits(currentNotes);
  const btnState = getReviseButtonStates();
  const uiMode = isPreview ? "view" : "edit";

  const selectedKind = isPreview ? (revisePreviewSnapshot.kind || "revised") : reviseLoadedSourceKind;
  const selectedRevisionId = isPreview ? (revisePreviewSnapshot.revisionId || "") : reviseLoadedRevisionId;

  const costDelta = Number(diff?.costDelta ?? 0);
  const salesDelta = Number(diff?.salesDelta ?? diff?.salesPreviewDelta ?? 0);

  const draftNoticeHtml = (!isPreview && reviseLastSavedDraft && !reviseDraftNoticeDismissed) ? `
    <div class="overview-card" style="border-color:rgba(229,192,123,0.45); background:#25221b;">
      <div class="overview-header-row">
        <span class="overview-eyebrow" style="color:var(--gold);">Draft (Unsent) · Saved ${escapeHtml(formatRevisionTimestamp(reviseLastSavedDraft.savedAt))}</span>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button type="button" class="btn btn-reject" onclick="discardSavedDraftInRevise()">Discard Draft</button>
        </div>
      </div>
    </div>
  ` : "";

  const previewBannerHtml = isPreview ? `
    <div class="overview-card" style="border-color:rgba(130,154,196,0.45); background:#1d2432; text-align:center;">
      <div style="display:flex; flex-direction:column; align-items:center; gap:8px;">
        <span class="overview-eyebrow" style="color:#b8c7e0;">Viewing Snapshot — ${escapeHtml(revisePreviewSnapshot.source)} · ${escapeHtml(formatRevisionTimestamp(revisePreviewSnapshot.timestamp))}</span>
        <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:center;">
          <button type="button" class="btn btn-revise" onclick="loadPreviewIntoDraft()">Edit</button>
          <button type="button" class="btn btn-ghost" onclick="closeRevisionPreview()">Back to Editing</button>
        </div>
      </div>
      ${revisePreviewSnapshot.notes ? `<div class="sub" style="margin-top:6px;">Notes: ${escapeHtml(revisePreviewSnapshot.notes)}</div>` : ""}
    </div>
  ` : "";

  const reviewModeBannerHtml = (!isPreview && isReviewMode) ? `
    <div class="overview-card" style="border-color:rgba(130,154,196,0.42); background:#1d2432; text-align:center;">
      <span class="overview-eyebrow" style="color:#b8c7e0; display:block;">Read-Only Review Mode</span>
    </div>
  ` : "";

  const iconBtnStyle = "width:32px; height:32px; padding:0; display:inline-flex; align-items:center; justify-content:center; border-radius:7px;";
  const historyBtnStyle = reviseHistoryOpen
    ? `${iconBtnStyle} background:rgba(122,162,247,0.16); border:1px solid rgba(122,162,247,0.45); color:var(--blue-soft);`
    : `${iconBtnStyle} background:rgba(255,255,255,0.03); border:1px solid var(--border); color:#aeb7c6;`;
  const saveBtnStyle = canSaveRevision
    ? `${iconBtnStyle} background:rgba(66,184,158,0.14); border:1px solid rgba(66,184,158,0.38); color:#75d4be;`
    : `${iconBtnStyle} background:rgba(255,255,255,0.02); border:1px solid var(--border-subtle); color:#646e80;`;
  const cancelBtnStyle = `${iconBtnStyle} background:rgba(224,108,117,0.12); border:1px solid rgba(224,108,117,0.34); color:#e58b92;`;

  const reviseBannerHtml = `
    <div class="overview-card" style="border-color:${isPreview ? "var(--blue-soft)" : "var(--teal)"};">
      <div class="overview-header-row">
        <span class="overview-eyebrow">${isPreview ? "Viewing Mode (Read-Only)" : "Editing Mode — Click Waste % or Rate to Edit (Qty Locked)"}</span>
        <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
          <button type="button" style="${historyBtnStyle}" onclick="toggleReviseHistory()" title="${reviseHistoryOpen ? "Hide Submit History" : "Submit History"}" aria-label="${reviseHistoryOpen ? "Hide Submit History" : "Submit History"}">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
          </button>
          <button type="button" style="${saveBtnStyle}" onclick="saveReviseDraftAction()" ${canSaveRevision ? "" : "disabled"} title="Save Draft" aria-label="Save Draft">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
          </button>
          <button type="button" style="${cancelBtnStyle}" onclick="openCancelReviseModal()" title="Cancel Revise" aria-label="Cancel Revise">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      </div>
      <div class="revise-summary-strip" style="grid-template-columns:repeat(auto-fit, minmax(110px, 1fr));">
        <div class="kpi-box"><div class="kpi-label">Edited Items</div><div class="kpi-val">${diff.editedProducts}</div></div>
        <div class="kpi-box"><div class="kpi-label">New Items</div><div class="kpi-val" style="color:var(--teal);">+${diff.addedProducts}</div></div>
        <div class="kpi-box"><div class="kpi-label">New Add-Ons</div><div class="kpi-val" style="color:var(--blue-soft);">+${diff.addedAddOns}</div></div>
        <div class="kpi-box"><div class="kpi-label">Δ Cost</div><div class="kpi-val">${costDelta >= 0 ? "+" : "-"}${fmtMoney(Math.abs(costDelta))}</div></div>
        <div class="kpi-box"><div class="kpi-label">Δ Sales</div><div class="kpi-val" style="color:var(--gold);">${salesDelta >= 0 ? "+" : "-"}${fmtMoney(Math.abs(salesDelta))}</div></div>
      </div>
    </div>
  `;

  const pkgId = typeof getRevisionHistoryPackageToken === "function"
    ? getRevisionHistoryPackageToken(session)
    : (typeof getRevisePackageToken === "function" ? getRevisePackageToken(session) : "");

  if (typeof setRevisionHistoryState === "function") {
    setRevisionHistoryState({
      open: reviseHistoryOpen,
      entries: dedupeReviseHistoryEntries(reviseHistoryEntries),
      lastDraft: reviseLastSavedDraft,
      baseline: reviseBaseline,
      packageId: pkgId,
      activeKind: selectedKind,
      activeRevisionId: selectedRevisionId,
      previewKind: isPreview ? (revisePreviewSnapshot.kind || "revised") : "",
      previewRevisionId: isPreview ? (revisePreviewSnapshot.revisionId || "") : "",
      isEditing: isEditingCurrent
    });
  }

  const rawHistoryCardHtml = typeof renderSharedRevisionHistoryCard === "function"
    ? renderSharedRevisionHistoryCard("revise")
    : "";
  const historyCardHtml = rawHistoryCardHtml
    ? rawHistoryCardHtml.replace(/^<div\b/, '<div data-revise-history-card="1"')
    : "";

  const incExcItems = normalizeIncExcItems(session.inclusionsExclusions);
  const incExcHtml = incExcItems.length ? `
    <div style="margin-top:10px; border-top:1px solid var(--border-subtle); padding-top:8px;">
      <div class="overview-header-row" style="margin-bottom:6px;">
        <span class="overview-eyebrow">Inclusions &amp; Exclusions</span>
        ${isPreview ? "" : `<button type="button" class="btn btn-ghost" onclick="toggleIncExcSectionNotes()">${reviseSectionNotesOpen ? "Hide Notes" : "Notes"}</button>`}
      </div>
      ${incExcItems.map((item, idx) => {
        const stateSymbol = item.state === "included" ? "✓" : (item.state === "excluded" ? "✕" : "—");
        const stateLabel = item.state === "included" ? "Included" : (item.state === "excluded" ? "Excluded" : "N/A");
        const stateClass = item.state === "included" ? "is-checked" : (item.state === "excluded" ? "is-unchecked" : "is-indeterminate");
        return `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:5px 0; border-top:1px solid var(--border-subtle);">
            <label style="display:flex; align-items:center; gap:8px; cursor:${isPreview ? "default" : "pointer"}; min-width:0; flex:1;" onclick="${isPreview ? "" : `event.preventDefault(); cycleIncExcState(${idx});`}">
              <input type="checkbox" class="tristate-checkbox ${stateClass}" aria-checked="${item.state === "included" ? "true" : (item.state === "neutral" ? "mixed" : "false")}" ${item.state === "included" ? "checked" : ""} ${isPreview ? "disabled" : ""} />
              <span class="item-title" style="overflow-wrap:anywhere;">${escapeHtml(item.text)}</span>
            </label>
            <span class="sub" style="flex-shrink:0;">${stateSymbol} ${stateLabel}</span>
          </div>
        `;
      }).join("")}
      ${(!isPreview && reviseSectionNotesOpen) ? `
        <div style="margin-top:8px;">
          <textarea id="incExcSectionNotesInput" class="revise-input" rows="2" placeholder="Section note (appends to Approval or Revision notes on submit)..." oninput="updateIncExcSectionNotes(this.value)">${escapeHtml(reviseSectionNotesText)}</textarea>
        </div>
      ` : ""}
    </div>
  ` : "";

  const estimatorDisplay = session.ownerEstimatorName || session.ownerEstimatorId || "—";
  const reviewerDisplay = session.assignedReviewerName || session.assignedReviewerId || "—";

  const overviewHtml = `
    <div id="overviewCard" class="overview-card">
      <div class="overview-header-row">
        <span class="overview-eyebrow">Project Overview</span>
        <span class="badge ${badgeClass}">${escapeHtml(String(session.status || "revised").toUpperCase())}</span>
      </div>
      <h1 class="overview-title">${escapeHtml(session.projectName)}</h1>
      <div class="overview-lines">
        <span class="overview-line-label">Estimator</span>
        <span class="overview-line-val">${escapeHtml(estimatorDisplay)}</span>
        <span class="overview-line-label">Reviewer</span>
        <span class="overview-line-val">${escapeHtml(reviewerDisplay)}</span>
        <span class="overview-line-label">Address</span>
        <span class="overview-line-val">${escapeHtml(session.projectAddress || "—")}</span>
        <span class="overview-line-label">GC(s)</span>
        <span class="overview-line-val"><span class="gc-chips-wrap">${gcChipsHtml}</span></span>
        <span class="overview-line-label">Due Date</span>
        <span class="overview-line-val">${escapeHtml(session.dueDate || "—")}</span>
        <span class="overview-line-label">Designer</span>
        <span class="overview-line-val">${escapeHtml(session.designerName || "—")}</span>
        <span class="overview-line-label">Scope</span>
        <span class="overview-line-val">${escapeHtml(session.scopeNotes || "—")}</span>
        <span class="overview-line-label">Addendum Notes</span>
        <span class="overview-line-val">${escapeHtml(session.addendumRevisionNotes || "—")}</span>
      </div>
      ${incExcHtml}
    </div>
  `;

  const marginCardHtml = `
    <div id="marginTotalsCard" class="margin-totals-card">
      <div class="margin-bar">
        <div>
          <div class="section-title">Project Margin %</div>
          <div class="sub">Adjust to preview profit &amp; quoted sales</div>
        </div>
        <div class="margin-stepper">
          <button type="button" class="margin-step-btn" onclick="stepReviseMarginInput(-1)" aria-label="Decrease margin" ${marginLocked ? "disabled" : ""}>−</button>
          <input id="marginInput" class="margin-input" type="number" min="0" max="99" step="0.5"
                 value="${escapeHtml(calc.marginPct)}" oninput="updateReviseMarginFromInput()" ${marginLocked ? "disabled" : ""} />
          <button type="button" class="margin-step-btn" onclick="stepReviseMarginInput(1)" aria-label="Increase margin" ${marginLocked ? "disabled" : ""}>+</button>
        </div>
      </div>
      <div class="margin-disclaimer">
        Note: Margin % changes here are strictly for reviewing and value-engineering the quoted totals—they are NOT applied to the underlying costing.
      </div>
      <div class="kpi-grid">
        <div class="kpi-box"><div class="kpi-label">Total Cost</div><div id="dashCost" class="kpi-val">${fmtMoney(calc.totalCost)}</div></div>
        <div class="kpi-box"><div class="kpi-label">Est. Profit</div><div id="dashProfit" class="kpi-val" style="color:var(--teal);">${fmtMoney(calc.totalProfit)}</div></div>
        <div class="kpi-box"><div class="kpi-label">Quoted Sales</div><div id="dashSales" class="kpi-val" style="color:var(--gold);">${fmtMoney(calc.totalSales)}</div></div>
        <div class="kpi-box"><div class="kpi-label">Items</div><div class="kpi-val">${(session.products || []).length}</div></div>
      </div>
    </div>
  `;

  const summaryById = new Map((calc.productSummaries || []).map(ps => [ps.productId, ps]));
  const products = session.products || [];
  const allExpanded = products.length > 0 && products.every(p => expandedIds.has(p.id));

  const cardsHtml = products.map((p, pIdx) => {
    const isExpanded = expandedIds.has(p.id);
    const ps = summaryById.get(p.id) || {
      parentCost: p.parentCost || 0,
      parentProfit: 0,
      parentSales: 0,
      pCost: p.parentCost || 0,
      pProfit: 0,
      pSales: 0,
      addOnLines: []
    };
    const addOnMap = new Map((ps.addOnLines || []).map(al => [al.id, al]));
    const wastePct = Math.round((Number(p.wasteRatio) || 0) * 10000) / 100;
    const unit = escapeHtml(p.unit || "EA");
    const takeoffRounded = Math.round((Number(p.takeoffQty) || 0) * 100) / 100;
    const orderDisplay = formatReviseOrderQtyDisplay(p);

    const descHtml = p.isNew
      ? renderReviseSlot(`prod:${pIdx}:description`, escapeHtml(p.description), p.description, "text")
      : escapeHtml(p.description);

    const wasteHtml = renderReviseSlot(
      `prod:${pIdx}:wastePct`,
      `<span class="waste-val">${wastePct}%</span>`,
      wastePct,
      "number",
      "0.5"
    );

    const rateChipHtml = renderReviseSlot(
      `prod:${pIdx}:supplyUnitCostRate`,
      `${fmtMoney(p.supplyUnitCostRate)} / ${unit}`,
      p.supplyUnitCostRate,
      "number",
      "0.01"
    );

    const addOnRows = (p.addOns || []).map((a, aIdx) => {
      const al = addOnMap.get(a.id) || { cost: a.cost || 0, profit: 0, sales: 0 };
      const titleHtml = !a.isTariff
        ? renderReviseSlot(`addon:${pIdx}:${aIdx}:description`, escapeHtml(a.description), a.description, "text")
        : escapeHtml(a.description);
      const qtyHtml = !a.isTariff
        ? renderReviseSlot(`addon:${pIdx}:${aIdx}:qty`, escapeHtml(a.qty), a.qty, "number", "0.01")
        : escapeHtml(a.qty);
      const rateHtml = !a.isTariff
        ? renderReviseSlot(`addon:${pIdx}:${aIdx}:unitCostRate`, fmtMoney(a.unitCostRate), a.unitCostRate, "number", "0.01")
        : fmtMoney(a.unitCostRate);

      return `
        <tr>
          <td>
            <div class="item-title">${titleHtml} ${a.isNew ? `<span class="revise-new-badge">NEW</span>` : ""}</div>
            <div class="item-sub">${escapeHtml(a.qtyRule || "")}</div>
          </td>
          <td class="num">${qtyHtml}</td>
          <td class="num">${rateHtml}</td>
          <td class="num">${fmtMoney(al.cost)}</td>
          <td id="line-profit-${escapeHtml(a.id)}" class="num" style="color:#86f0dc;">${fmtMoney(al.profit)}</td>
          <td id="line-sales-${escapeHtml(a.id)}" class="num" style="color:var(--gold);">${fmtMoney(al.sales)}</td>
          ${isPreview ? "" : `<td class="num"><button type="button" class="btn btn-reject" onclick="event.stopPropagation(); removeReviseAddOn(${pIdx}, ${aIdx})">✕</button></td>`}
        </tr>
      `;
    }).join("");

    return `
      <div class="product-card ${isExpanded ? "expanded" : ""}">
        <div class="product-top-row" onclick="toggleReviseAccordion('${escapeHtml(p.id)}')">
          <div style="display:flex; align-items:center; gap:6px; min-width:0; flex-wrap:wrap;">
            <span class="toggle-arrow">${isExpanded ? "▾" : "▸"}</span>
            <span class="legend-tag">${escapeHtml(p.tag)}</span>
            ${p.isNew ? `<span class="revise-new-badge">NEW ITEM</span>` : ""}
            <span class="rate-chip">${rateChipHtml}</span>
          </div>
          <div class="card-actions"></div>
        </div>

        <div class="product-desc">${descHtml}</div>

        <div class="product-metrics-row">
          <div class="qty-stack">
            <div><span class="qty-lbl">Order Qty:</span> <span class="qty-order-val">${escapeHtml(orderDisplay)}</span></div>
            <div>
              <span class="qty-net-val">${escapeHtml(p.netArea)} ${unit} (NET)</span>
              <span class="qty-lbl"> + </span>
              ${wasteHtml}<span class="qty-lbl"> Waste</span>
              <span class="qty-lbl"> = </span>
              <span class="qty-takeoff-val">${escapeHtml(takeoffRounded)} ${unit} (Takeoff)</span>
            </div>
          </div>
          <div class="parent-fin-row">
            <div class="fin-col"><span class="fin-lbl cost">Cost</span><span class="fin-val cost">${fmtMoney(ps.parentCost)}</span></div>
            <div class="fin-col"><span class="fin-lbl profit">Profit</span><span id="line-profit-parent-${escapeHtml(p.id)}" class="fin-val profit">${fmtMoney(ps.parentProfit)}</span></div>
            <div class="fin-col"><span class="fin-lbl sales">Sales</span><span id="line-sales-parent-${escapeHtml(p.id)}" class="fin-val sales">${fmtMoney(ps.parentSales)}</span></div>
          </div>
        </div>

        ${isExpanded ? `
          <div class="addon-hint">Add-on ledger &amp; line totals</div>
          ${isPreview ? "" : `
            <div style="display:flex; justify-content:flex-end; margin-bottom:6px;">
              <button type="button" class="btn btn-ghost" onclick="event.stopPropagation(); addReviseAddOn(${pIdx})">+ Add Add-On</button>
            </div>
          `}
          <div class="addon-ledger">
            <table class="quote-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th class="num">Qty</th>
                  <th class="num">Rate</th>
                  <th class="num">Cost</th>
                  <th class="num">Profit</th>
                  <th class="num">Sales</th>
                  ${isPreview ? "" : `<th class="num"></th>`}
                </tr>
              </thead>
              <tbody>${addOnRows || `<tr><td colspan="${isPreview ? 6 : 7}" class="sub">No add-ons</td></tr>`}</tbody>
            </table>
          </div>
        ` : ""}

        <div class="card-totals-strip">
          <span class="card-totals-label">Item Subtotal</span>
          <div class="card-totals-values">
            <div class="fin-col"><span class="fin-lbl cost">Cost</span><span id="sub-cost-${escapeHtml(p.id)}" class="fin-val cost">${fmtMoney(ps.pCost)}</span></div>
            <div class="fin-col"><span class="fin-lbl profit">Profit</span><span id="sub-profit-${escapeHtml(p.id)}" class="fin-val profit">${fmtMoney(ps.pProfit)}</span></div>
            <div class="fin-col"><span class="fin-lbl sales">Sales</span><span id="sub-sales-${escapeHtml(p.id)}" class="fin-val sales">${fmtMoney(ps.pSales)}</span></div>
          </div>
        </div>
      </div>
    `;
  }).join("");

  const hasLineItemChanges = (diff.editedProducts > 0) || (diff.addedProducts > 0) || (diff.addedAddOns > 0);
  const submitBoxHtml = isPreview ? "" : `
    <div class="overview-card" style="margin-top:10px;">
      <label class="overview-line-label" for="reviseNotesInput" style="display:block; margin-bottom:6px;">Revision Notes</label>
      <textarea id="reviseNotesInput" placeholder="Summarize why waste %, rates, or new items changed..." oninput="updateReviseNotesInput()">${escapeHtml(currentNotes)}</textarea>
      ${hasLineItemChanges ? `
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" onclick="revertReviseDraftToBaseline()">Revert Draft</button>
        </div>
      ` : ""}
    </div>
  `;

  const footerPrimaryButtonHtml = isPreview
    ? `<button type="button" class="btn btn-revise" onclick="loadPreviewIntoDraft()">Edit</button>`
    : `<button type="button" class="btn btn-revise" style="background:rgba(66,184,158,0.22); border-color:var(--teal); color:var(--teal);" onclick="submitReviseCosting()">${btnState.footerLabel} · Request Revision</button>`;

  const reviseFooterHtml = `
    <div class="footer-bar">
      <div class="footer-inner">
        <button type="button" class="btn btn-ghost" onclick="openCancelReviseModal()">← Review</button>
        ${footerPrimaryButtonHtml}
      </div>
    </div>
  `;

  return `
    <div data-ui-mode="${uiMode}">
      ${draftNoticeHtml}
      ${previewBannerHtml}
      ${reviewModeBannerHtml}
      ${reviseBannerHtml}
      ${historyCardHtml}
      ${overviewHtml}
      ${marginCardHtml}
      <div class="section-strip">
        <span class="section-title">Line Items (${products.length})</span>
        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
          ${isPreview ? "" : `<button type="button" class="btn btn-revise" onclick="addReviseProductBlock()">+ Add New Line Item</button>`}
          <button type="button" class="btn btn-toggle-all ${allExpanded ? "is-expanded" : ""}" onclick="toggleAllReviseAccordions()">
            ${allExpanded ? "▾ Collapse All" : "▸ Expand All"}
          </button>
        </div>
      </div>
      ${cardsHtml || `<div class="empty-state">No line items in this quote.</div>`}
      ${submitBoxHtml}
      ${reviseFooterHtml}
    </div>
  `;
}

function paintReviseView(focusEditor = false) {
  const root = document.getElementById("viewRoot");
  if (!root || !reviseDraftSession || !reviseBaseline) return;

  const notesEl = document.getElementById("reviseNotesInput");
  const preservedNotes = notesEl ? notesEl.value : "";
  const incExcNotesEl = document.getElementById("incExcSectionNotesInput");
  if (incExcNotesEl) reviseSectionNotesText = incExcNotesEl.value;

  const isPreview = Boolean(revisePreviewSnapshot);
  if (document?.body) {
    document.body.dataset.uiMode = isPreview ? "view" : "edit";
  }

  const displaySession = isPreview
    ? {
        ...reviseDraftSession,
        marginPercent: revisePreviewSnapshot.marginPercent,
        inclusionsExclusions: revisePreviewSnapshot.inclusionsExclusions,
        products: revisePreviewSnapshot.products
      }
    : reviseDraftSession;

  const calc = computeTotals(displaySession, displaySession.marginPercent);
  const diff = isPreview && revisePreviewSnapshot.kind === "received"
    ? {
        headline: "0 edited · +0 items · +0 add-ons · Δ Cost +$0.00 · Δ Sales +$0.00",
        editedProducts: 0,
        addedProducts: 0,
        removedProducts: 0,
        addedAddOns: 0,
        removedAddOns: 0,
        baseCost: calc.totalCost,
        revisedCost: calc.totalCost,
        baseSales: calc.totalSales,
        revisedSales: calc.totalSales,
        costDelta: 0,
        salesDelta: 0,
        salesAtBaseMarginDelta: 0,
        salesPreviewDelta: 0,
        notes: preservedNotes
      }
    : buildRevisionDiffSummary(reviseBaseline, displaySession.products, preservedNotes, {
        revisedMarginPercent: displaySession.marginPercent
      });

  root.innerHTML = buildReviseHtml(displaySession, calc, expandedProductIds, diff, isPreview, preservedNotes);

  if (typeof syncHeaderBreadcrumb === "function") {
    syncHeaderBreadcrumb("revise", reviseDraftSession);
  }

  const nextNotesEl = document.getElementById("reviseNotesInput");
  if (nextNotesEl && preservedNotes && !isPreview) nextNotesEl.value = preservedNotes;

  const nextIncExcNotesEl = document.getElementById("incExcSectionNotesInput");
  if (nextIncExcNotesEl && reviseSectionNotesOpen && !isPreview) {
    nextIncExcNotesEl.value = reviseSectionNotesText;
  }

  if (focusEditor && !isPreview) {
    const editor = root.querySelector('[data-revise-editor="1"]');
    if (editor) {
      editor.focus();
      if (typeof editor.select === "function") editor.select();
    }
  }
}

async function renderRevise(reviewId) {
  const root = document.getElementById("viewRoot");
  const footer = document.getElementById("reviewFooter");
  const subtitle = document.getElementById("modeSubtitle");
  if (!root) return;

  if (footer) footer.style.display = "none";
  if (typeof syncHeaderBreadcrumb === "function") {
    syncHeaderBreadcrumb("revise", activeSession);
  } else if (subtitle) {
    subtitle.textContent = "";
    subtitle.style.display = "none";
  }
  syncReviseTopbarActions();
  root.innerHTML = `<div class="empty-state">Loading revision workspace...</div>`;

  try {
    if (!activeSession || activeSession.reviewId !== reviewId) {
      activeSession = await fetchReview(reviewId);
    }
    if (!activeSession) {
      root.innerHTML = `<div class="empty-state">Estimate <strong>${escapeHtml(reviewId)}</strong> not found.</div>`;
      return;
    }

    const pkgId = typeof getRevisePackageToken === "function" ? getRevisePackageToken(activeSession) : "";
    const historyData = await fetchRevisionHistory(reviewId, pkgId);
    reviseHistoryEntries = dedupeReviseHistoryEntries(historyData.entries || []);
    reviseLastSavedDraft = historyData.lastDraft || null;

    reviseBaseline = resolveImmutableBaselineSession(activeSession, historyData);
    reviseDraftSession = cloneReviseSession(activeSession);
    reviseActiveEditKey = null;
    reviseHistoryOpen = false;
    revisePreviewSnapshot = null;
    reviseSectionNotesOpen = false;
    reviseSectionNotesText = "";
    reviseDraftNoticeDismissed = false;

    const latestSubmittedEntry = reviseHistoryEntries.find(e =>
      typeof isOriginalSubmissionEntry === "function" ? !isOriginalSubmissionEntry(e) : true
    );
    reviseLoadedSourceKind = latestSubmittedEntry
      ? (isApprovedHistoryEntry(latestSubmittedEntry) ? "approved" : "revised")
      : "received";
    reviseLoadedRevisionId = latestSubmittedEntry?.revisionId || "";

    closeConfirmRevisionModal();
    closeCancelReviseModal();

    const explicitSeed = (typeof reviseSeedSource !== "undefined" && reviseSeedSource) ? reviseSeedSource : null;
    reviseSeedSource = null;

    const shouldLoadDraft = Boolean(typeof reviseLoadDraftOnEntry !== "undefined" && reviseLoadDraftOnEntry && reviseLastSavedDraft);
    reviseLoadDraftOnEntry = false;

    const isApprovedPackage = typeof isSessionApproved === "function" && isSessionApproved(activeSession);
    const shouldLoadApprovedSnapshot =
      (typeof loadApprovedInReviseMode !== "undefined" && loadApprovedInReviseMode) ||
      isApprovedPackage;
    loadApprovedInReviseMode = false;

    const approvedSource = explicitSeed || (
      shouldLoadApprovedSnapshot
        ? findApprovedSnapshotEntry(activeSession, reviseHistoryEntries, reviseLastSavedDraft)
        : null
    );

    if (shouldLoadDraft) {
      reviseDraftSession = cloneReviseSession({
        ...reviseDraftSession,
        marginPercent: reviseLastSavedDraft.marginPercent ?? reviseDraftSession.marginPercent,
        inclusionsExclusions: Array.isArray(reviseLastSavedDraft.inclusionsExclusions) && reviseLastSavedDraft.inclusionsExclusions.length > 0
          ? reviseLastSavedDraft.inclusionsExclusions
          : reviseDraftSession.inclusionsExclusions,
        products: reviseLastSavedDraft.products || reviseDraftSession.products
      });
      reviseLoadedSourceKind = "draft";
      reviseLoadedRevisionId = reviseLastSavedDraft.draftId || "";
    } else if (approvedSource && Array.isArray(approvedSource.products) && approvedSource.products.length > 0) {
      reviseDraftSession = cloneReviseSession({
        ...reviseDraftSession,
        marginPercent: approvedSource.marginPercent ?? reviseDraftSession.marginPercent,
        inclusionsExclusions: Array.isArray(approvedSource.inclusionsExclusions) && approvedSource.inclusionsExclusions.length > 0
          ? approvedSource.inclusionsExclusions
          : reviseDraftSession.inclusionsExclusions,
        products: approvedSource.products
      });
      reviseLoadedSourceKind = isApprovedHistoryEntry(approvedSource) ? "approved" : "revised";
      reviseLoadedRevisionId = approvedSource.revisionId || "";
    }

    const requestedMode = reviseInitialMode === "view" ? "view" : "edit";
    const requestedKind = reviseInitialKind
      ? normalizeReviseTargetKind(reviseInitialKind)
      : normalizeReviseTargetKind(reviseLoadedSourceKind);
    const requestedRevId = String(reviseInitialRevisionId || "").trim();
    reviseInitialMode = "edit";
    reviseInitialKind = "";
    reviseInitialRevisionId = "";

    if (requestedMode === "view") {
      const snap = buildReviseSnapshotFromTarget(requestedKind, requestedRevId);
      if (snap) {
        revisePreviewSnapshot = snap;
        reviseSelectionState = {
          mode: "view",
          targetKind: snap.kind,
          targetId: snap.revisionId || ""
        };
      } else {
        reviseSelectionState = {
          mode: "edit",
          targetKind: normalizeReviseTargetKind(reviseLoadedSourceKind),
          targetId: String(reviseLoadedRevisionId || "")
        };
      }
    } else {
      reviseSelectionState = {
        mode: "edit",
        targetKind: normalizeReviseTargetKind(reviseLoadedSourceKind),
        targetId: String(reviseLoadedRevisionId || "")
      };
    }

    const latestHistoryEntry = reviseHistoryEntries[0] || null;
    const rawCarriedNotes = shouldLoadDraft
      ? String(reviseLastSavedDraft.notes || "").trim()
      : (isApprovedPackage
        ? String(
            activeSession.approvalNotes ||
            approvedSource?.approvalNotes ||
            (String(activeSession.status || "").toLowerCase() === "approved"
              ? (activeSession.overallComment || activeSession.reviewerNotes || "")
              : "") ||
            ""
          ).trim()
        : String(
            explicitSeed?.notes ||
            latestHistoryEntry?.notes ||
            activeSession.revisionNotes ||
            activeSession.reviewerNotes ||
            ""
          ).trim());

    const splitCarried = splitIncExcNotesFromText(rawCarriedNotes);
    const carriedRevisionNotes = splitCarried.baseNotes;

    const incExcComments = normalizeIncExcItems(reviseDraftSession.inclusionsExclusions)
      .map(x => x.comment)
      .filter(Boolean);
    const carriedIncExcNotes = shouldLoadDraft
      ? String(reviseLastSavedDraft.incExcNote || splitCarried.incExcNote || "").trim()
      : [
          splitCarried.incExcNote,
          ...incExcComments.filter(c => !splitCarried.incExcNote.includes(c))
        ].filter(Boolean).join("\n");

    if (carriedIncExcNotes) {
      reviseSectionNotesText = carriedIncExcNotes;
      reviseSectionNotesOpen = true;
    }

    expandedProductIds.clear();
    (reviseDraftSession.products || []).forEach(p => expandedProductIds.add(p.id));

    if (typeof syncHeaderBreadcrumb === "function") {
      syncHeaderBreadcrumb("revise", reviseDraftSession);
    } else if (subtitle) {
      const meta = typeof formatEstimateHeaderSubtitle === "function"
        ? formatEstimateHeaderSubtitle(reviseDraftSession)
        : "";
      subtitle.textContent = meta;
      subtitle.style.display = meta ? "block" : "none";
    }
    syncReviseTopbarActions();
    paintReviseView(false);

    if (carriedRevisionNotes) {
      const notesEl = document.getElementById("reviseNotesInput");
      if (notesEl && !notesEl.value.trim()) {
        notesEl.value = carriedRevisionNotes;
      }
    }

    requestAnimationFrame(() => {
      syncStickyMarginState();
      syncMobileTopbarVisibility();
    });
  } catch (err) {
    root.innerHTML = `<div class="empty-state">Could not load revision view: ${escapeHtml(err.message)}</div>`;
  }
}

function addReviseAddOn(pIdx) {
  if (revisePreviewSnapshot) return;
  const prod = reviseDraftSession?.products?.[pIdx];
  if (!prod) return;
  expandedProductIds.add(prod.id);
  prod.addOns.push({
    id: `${prod.id}-rev-addon-${Date.now()}`,
    lineId: `rev-addon-${Date.now()}`,
    description: "New Add-On",
    unit: prod.unit || "EA",
    qtyRule: "Manual",
    baseValueDisplay: "",
    qty: 1,
    unitCostRate: 0,
    calcMode: "",
    ruleValue: 0,
    isTariff: false,
    isNew: true,
    cost: 0
  });
  recalcReviseProductMetrics(prod);
  paintReviseView(false);
}

function removeReviseAddOn(pIdx, aIdx) {
  if (revisePreviewSnapshot) return;
  const prod = reviseDraftSession?.products?.[pIdx];
  if (!prod || !Array.isArray(prod.addOns)) return;
  prod.addOns.splice(aIdx, 1);
  recalcReviseProductMetrics(prod);
  paintReviseView(false);
}

function addReviseProductBlock() {
  if (revisePreviewSnapshot) return;
  if (!reviseDraftSession) return;
  const n = (reviseDraftSession.products || []).length + 1;
  const id = `rev-prod-${Date.now()}`;
  expandedProductIds.add(id);
  reviseDraftSession.products.push({
    id,
    tag: `REV-${n}`,
    description: `Revised Line Item ${n}`,
    unit: "SF",
    netArea: 0,
    moqBoxMultiple: 0,
    wasteRatio: 0,
    takeoffQty: 0,
    orderQty: 0,
    supplyUnitCostRate: 0,
    parentCost: 0,
    assemblyName: "",
    finishName: "",
    comment: "",
    isNew: true,
    addOns: []
  });
  paintReviseView(false);
}

async function submitReviseDecisionFromView(status) {
  if (!activeSession || !reviseDraftSession) return;
  const heading = status === "approved" ? "Approval Notes" : "Revision Notes";
  appendIncExcNotesToTarget("reviseNotesInput", heading);
  const notes = document.getElementById("reviseNotesInput")?.value || "";
  activeSession.marginPercent = reviseDraftSession.marginPercent;
  activeSession.inclusionsExclusions = normalizeIncExcItems(reviseDraftSession.inclusionsExclusions);
  activeSession.overallComment = notes;
  if (status === "approved") activeSession.approvalNotes = notes;
  else activeSession.revisionNotes = notes;
  activeSession.reviewerNotes = notes;
  await submitReview(status);
}

async function submitReviseCosting() {
  if (revisePreviewSnapshot) return;
  if (!activeSession || !reviseBaseline || !reviseDraftSession) return;
  const marginInput = document.getElementById("marginInput");
  if (marginInput && marginInput.value !== "" && !isReviewRouteMode()) {
    const syncedMargin = Math.min(99, Math.max(0, Number(marginInput.value) || 0));
    reviseDraftSession.marginPercent = syncedMargin;
    activeSession.marginPercent = syncedMargin;
  }

  const notesBreakdown = collectRevisionNotesBreakdown();
  const incExc = normalizeIncExcItems(reviseDraftSession.inclusionsExclusions);
  const diff = buildRevisionDiffSummary(
    reviseBaseline,
    reviseDraftSession.products,
    notesBreakdown.combinedNotes,
    { revisedMarginPercent: reviseDraftSession.marginPercent }
  );

  openConfirmRevisionModal({
    session: activeSession,
    baseline: reviseBaseline,
    products: reviseDraftSession.products,
    diff,
    incExc,
    incExcNote: notesBreakdown.incExcNote,
    baseRevisionNotes: notesBreakdown.baseRevisionNotes,
    combinedNotes: notesBreakdown.combinedNotes
  });
}