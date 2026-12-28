let revisionHistoryState = {
  open: false,
  entries: [],
  lastDraft: null,
  baseline: null,
  reviewId: "",
  packageId: "",
  activeKind: "received",
  activeRevisionId: "",
  workingKind: "received",
  workingId: "",
  previewKind: "",
  previewRevisionId: "",
  isEditing: false,
  onToggle: null,
  onDiscardDraft: null,
  onReviewView: null,
  onReviewResumeDraft: null,
  onReviewOpenRevise: null,
  onRevisePreviewReceived: null,
  onRevisePreviewDraft: null,
  onRevisePreviewEntry: null,
  onReviseClosePreview: null
};

const HISTORY_DEDUPE_WINDOW_MS = 10000;

function isApprovedRevisionEntry(entry) {
  const status = String(entry?.status || "").trim().toLowerCase();
  return (
    status === "approved" ||
    status === "pre-approved" ||
    status === "preapproved" ||
    Boolean(entry?.wasApproved || entry?.approvedAt)
  );
}

function isOriginalSubmissionEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.isOriginalSubmission) return true;
  const id = String(entry.revisionId || "").trim().toLowerCase();
  const status = String(entry.status || "").trim().toUpperCase();
  return id.startsWith("orig-") || status === "ORIGINAL SUBMISSION" || Number(entry.revisionNumber) === 0;
}

function buildRevisionNumberMap(submittedEntries) {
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
    const key = revId || `idx:${item.idx}`;
    map.set(key, num);
  });

  return map;
}

function formatRevisionDisplayLabel(entry, revNumber = null) {
  if (Number.isFinite(Number(revNumber)) && Number(revNumber) > 0) {
    return `Revision #${Number(revNumber)}`;
  }
  if (Number.isFinite(Number(entry?.revisionNumber)) && Number(entry.revisionNumber) > 0) {
    return `Revision #${entry.revisionNumber}`;
  }
  return entry?.revisionId || "Revision";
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
    Number(s.addedAddOns ?? 0) || 0,
    Number(s.costDelta ?? 0) || 0,
    String(entry.notes || "").trim()
  ].join("|");
}

function dedupeHistoryEntries(entries) {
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

function getRevisionHistoryPackageToken(session) {
  if (!session || typeof session !== "object") return "";
  if (typeof getRevisePackageToken === "function") {
    const token = getRevisePackageToken(session);
    if (token) return token;
  }
  const explicit = String(session.packageId || session.PackageId || "").trim();
  if (explicit) return explicit;
  const stamp = String(session.baselineSentAt || session.sentAt || session.updatedAt || "").trim();
  return stamp ? `${session.reviewId || ""}:${stamp}` : "";
}

function filterEntriesForPackage(entries, packageId) {
  const list = dedupeHistoryEntries(entries);
  if (!packageId) return list;
  return list.filter(e => e && (!e.packageId || e.packageId === packageId));
}

function formatHistoryTimestampSafe(iso) {
  if (typeof formatRevisionTimestamp === "function") {
    return formatRevisionTimestamp(iso);
  }
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

function normalizeHistoryTargetKind(kind) {
  const k = String(kind || "").trim().toLowerCase();
  if (k === "draft") return "draft";
  if (k === "approved") return "approved";
  if (k === "revised") return "revised";
  return "received";
}

function syncCycleStoreFromHistoryState(state) {
  if (typeof setRevisionCycleState !== "function") return;
  const pkgId = String(state.packageId || "").trim();
  const filtered = filterEntriesForPackage(state.entries, pkgId);
  const submitted = filtered.filter(e => !isOriginalSubmissionEntry(e));

  let latestSubmitted = { kind: "received", revisionId: "" };
  const explicitActiveId = String(state.activeRevisionId || "").trim();
  const explicitActiveKind = normalizeHistoryTargetKind(state.activeKind);

  if (submitted.length > 0) {
    const match = explicitActiveId
      ? submitted.find(e => String(e.revisionId || "").trim().toLowerCase() === explicitActiveId.toLowerCase())
      : null;
    const chosen = match || submitted[0];
    latestSubmitted = {
      kind: isApprovedRevisionEntry(chosen) ? "approved" : "revised",
      revisionId: String(chosen.revisionId || "").trim()
    };
  } else if (explicitActiveKind === "approved") {
    latestSubmitted = { kind: "approved", revisionId: "" };
  }

  const inspectionTarget = state.previewKind
    ? {
        kind: normalizeHistoryTargetKind(state.previewKind),
        revisionId: String(state.previewRevisionId || "").trim()
      }
    : null;

  const workingKind = normalizeHistoryTargetKind(state.workingKind || state.activeKind);
  const workingId = String(state.workingId || (workingKind === "draft" ? (state.lastDraft?.draftId || "") : state.activeRevisionId) || "").trim();

  setRevisionCycleState({
    packageId: pkgId,
    reviewId: String(state.reviewId || "").trim(),
    open: Boolean(state.open),
    baseline: state.baseline || null,
    entries: filtered,
    lastDraft: state.lastDraft || null,
    isEditing: Boolean(state.isEditing),
    latestSubmitted,
    inspectionTarget,
    workingBase: { kind: workingKind, revisionId: workingId }
  });
}

function setRevisionHistoryState(patch = {}) {
  revisionHistoryState = {
    ...revisionHistoryState,
    ...patch
  };
  syncCycleStoreFromHistoryState(revisionHistoryState);
}

function resolveHistoryReviewId() {
  const fromState = String(revisionHistoryState?.reviewId || "").trim();
  if (fromState) return fromState;
  if (typeof activeSession !== "undefined" && activeSession?.reviewId) {
    return String(activeSession.reviewId).trim();
  }
  if (typeof reviseDraftSession !== "undefined" && reviseDraftSession?.reviewId) {
    return String(reviseDraftSession.reviewId).trim();
  }
  const hash = String(location?.hash || "").replace(/^#/, "");
  const parts = hash.split("?")[0].split("/").filter(Boolean);
  if ((parts[0] === "review" || parts[0] === "revise" || parts[0] === "preview") && parts[1]) {
    return decodeURIComponent(parts[1]);
  }
  return "";
}

function openHistoryPreviewRoute(kind = "received", revisionId = "") {
  const reviewId = resolveHistoryReviewId();
  if (!reviewId) return;
  const normalizedKind = normalizeHistoryTargetKind(kind);
  const revId = normalizedKind === "received" ? "" : String(revisionId || "").trim();

  if (typeof navigateToPreview === "function") {
    navigateToPreview(reviewId, normalizedKind, revId);
    return;
  }

  const params = new URLSearchParams({ kind: normalizedKind });
  if (revId) params.set("rev", revId);
  location.hash = `#/preview/${encodeURIComponent(reviewId)}?${params.toString()}`;
}

function openHistoryEditRoute(kind = "received", revisionId = "") {
  const reviewId = resolveHistoryReviewId();
  if (!reviewId) return;
  const normalizedKind = normalizeHistoryTargetKind(kind);
  const revId = normalizedKind === "received" ? "" : String(revisionId || "").trim();
  const pkgId = String(revisionHistoryState?.packageId || "").trim();

  if (typeof setPreviewEditHandoff === "function") {
    setPreviewEditHandoff(reviewId, normalizedKind, revId);
  }
  if (window.PackageContext?.setWorkingSnapshot) {
    const ctxKind = normalizedKind === "received" ? "baseline" : normalizedKind;
    const ctxId = normalizedKind === "draft"
      ? (revId || String(revisionHistoryState?.lastDraft?.draftId || `draft-${reviewId}`).trim())
      : revId;
    window.PackageContext.setWorkingSnapshot(reviewId, pkgId, ctxKind, ctxId);
  }
  if (normalizedKind === "draft") {
    window.reviseLoadDraftOnEntry = true;
    window.loadApprovedInReviseMode = false;
  } else if (normalizedKind === "approved") {
    window.loadApprovedInReviseMode = true;
    window.reviseLoadDraftOnEntry = false;
  } else {
    window.reviseLoadDraftOnEntry = false;
    window.loadApprovedInReviseMode = false;
  }
  location.hash = `#/revise/${encodeURIComponent(reviewId)}`;
}

function buildFourStateRowActions({
  kind,
  targetId = "",
  isViewingHere,
  isEditingHere,
  onViewClick,
  onEditClick,
  extraButtonsHtml = ""
}) {
  const viewLabel = isViewingHere ? "Viewing" : "View";
  const editLabel = isEditingHere ? "Editing" : "Edit";

  const viewStyle = isViewingHere
    ? "background:rgba(122,162,247,0.22); border-color:var(--blue-soft); color:var(--blue-soft); font-weight:700;"
    : "";
  const editStyle = isEditingHere
    ? "background:rgba(66,184,158,0.22); border-color:var(--teal); color:var(--teal); font-weight:700;"
    : "";

  return `
    <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;" data-target-kind="${escapeHtml(kind)}" data-target-id="${escapeHtml(targetId)}">
      <button type="button" class="btn btn-ghost" style="${viewStyle}" aria-pressed="${isViewingHere}" onclick="${onViewClick}">${viewLabel}</button>
      <button type="button" class="btn btn-revise" style="${editStyle}" aria-pressed="${isEditingHere}" onclick="${onEditClick}">${editLabel}</button>
      ${extraButtonsHtml}
    </div>
  `;
}

function describePreviewTarget(state, submittedEntries, baseline) {
  if (!state.previewKind || state.previewKind === "draft") return "";
  if (state.previewKind === "received") {
    return `Baseline · ${formatHistoryTimestampSafe(baseline?.sentAt)}`;
  }
  const revNumberMap = buildRevisionNumberMap(submittedEntries);
  const match = state.previewRevisionId
    ? submittedEntries.find(e => e.revisionId === state.previewRevisionId)
    : submittedEntries.find(e => isApprovedRevisionEntry(e));
  if (match) {
    const num = revNumberMap.get(String(match.revisionId || "").trim());
    const label = formatRevisionDisplayLabel(match, num);
    return `${label} · ${formatHistoryTimestampSafe(match.submittedAt)}`;
  }
  return "Snapshot";
}

function renderBadgePills(badges = []) {
  if (!Array.isArray(badges) || !badges.length) return "";
  return badges.map(b => {
    const text = escapeHtml(b.text || "");
    if (text === "Active") return `<span class="badge badge-revised">${text}</span>`;
    if (text === "Draft") return `<span class="badge badge-draft">${text}</span>`;
    if (text === "Viewing") return `<span class="badge badge-pending">${text}</span>`;
    return `<span class="badge badge-baseline">${text}</span>`;
  }).join(" ");
}

function renderSharedRevisionHistoryCard(mode = "review") {
  const st = revisionHistoryState;
  if (!st.open) return "";

  syncCycleStoreFromHistoryState(st);
  const cycleState = typeof getRevisionCycleState === "function" ? getRevisionCycleState() : null;

  const isRevise = mode === "revise";
  const pkgId = st.packageId || "";
  const filtered = filterEntriesForPackage(st.entries, pkgId);
  const submittedEntries = filtered.filter(e => !isOriginalSubmissionEntry(e));
  const revNumberMap = buildRevisionNumberMap(submittedEntries);

  const draft =
    st.lastDraft && (!pkgId || !st.lastDraft.packageId || st.lastDraft.packageId === pkgId)
      ? st.lastDraft
      : null;
  const baseline = st.baseline || null;

  const hasPreview = Boolean(st.previewKind);
  const latestSubmittedId = String(cycleState?.latestSubmitted?.revisionId || "").trim();
  const hasSubmitted = Boolean(latestSubmittedId);

  const isViewingLockedSnapshot = isRevise && hasPreview && st.previewKind !== "draft";
  const inspectBarHtml = isViewingLockedSnapshot
    ? `
      <div class="history-inspect-bar">
        <span class="sub" style="color:var(--blue-soft); font-weight:600;">Viewing ${escapeHtml(describePreviewTarget(st, submittedEntries, baseline))}</span>
        <button type="button" class="btn btn-revise" onclick="openHistoryEditRoute('${escapeHtml(st.previewKind)}', '${escapeHtml(st.previewRevisionId || "")}')">Edit</button>
      </div>
    `
    : "";

  const rowStaticStyle = "cursor:default; pointer-events:auto;";
  const workingKind = normalizeHistoryTargetKind(st.workingKind || st.activeKind);
  const workingId = String(st.workingId || (workingKind === "draft" ? (draft?.draftId || "") : st.activeRevisionId) || "").trim();

  let draftRowHtml = "";
  if (draft) {
    const draftId = String(draft.draftId || "").trim();
    const isViewingHere = hasPreview && normalizeHistoryTargetKind(st.previewKind) === "draft";
    const isEditingHere = !hasPreview && Boolean(st.isEditing) && workingKind === "draft" && (!workingId || !draftId || workingId === draftId);
    const badges = typeof deriveHistoryBadges === "function"
      ? deriveHistoryBadges(cycleState, { role: "draft", revisionId: draftId })
      : [{ text: "Draft", tone: "gold" }];

    const onViewClick = "openHistoryPreviewRoute('draft', '')";
    const onEditClick = isRevise && typeof selectReviseTargetEdit === "function"
      ? "selectReviseTargetEdit('draft', '')"
      : "openHistoryEditRoute('draft', '')";
    const extraButtonsHtml = isRevise
      ? ""
      : `<button type="button" class="btn btn-reject" onclick="discardSavedDraftFromReview()">Discard</button>`;

    draftRowHtml = `
      <div class="history-row history-row--draft" data-history-static="1" style="${rowStaticStyle}">
        <div style="min-width:0;">
          <div class="item-title">Draft ${renderBadgePills(badges)}</div>
          <div class="item-sub">${escapeHtml(formatHistoryTimestampSafe(draft.savedAt))}${draft.notes ? ` · ${escapeHtml(draft.notes)}` : ""}</div>
        </div>
        <div>${buildFourStateRowActions({
          kind: "draft",
          targetId: draftId,
          isViewingHere,
          isEditingHere,
          onViewClick,
          onEditClick,
          extraButtonsHtml
        })}</div>
      </div>
    `;
  }

  const historyRowsHtml = submittedEntries.length
    ? submittedEntries.map((entry, idx) => {
        const entryId = String(entry.revisionId || "").trim();
        const isApprovedEntry = isApprovedRevisionEntry(entry);
        const entryKind = isApprovedEntry ? "approved" : "revised";
        const isLatest = hasSubmitted && entryId !== "" && entryId.toLowerCase() === latestSubmittedId.toLowerCase();
        const isViewingHere = hasPreview && String(st.previewRevisionId || "").trim().toLowerCase() === entryId.toLowerCase();
        const isEditingHere = !hasPreview && Boolean(st.isEditing) && workingKind !== "draft" && workingId.toLowerCase() === entryId.toLowerCase();

        const badges = typeof deriveHistoryBadges === "function"
          ? deriveHistoryBadges(cycleState, { role: "submitted", revisionId: entryId })
          : (isLatest ? [{ text: "Active", tone: "teal" }] : []);

        const extraPill = isApprovedEntry && !isLatest
          ? `<span class="badge badge-approved">Approved</span>`
          : "";

        const revKey = entryId || `idx:${idx}`;
        const revNum = revNumberMap.get(revKey);
        const displayLabel = escapeHtml(formatRevisionDisplayLabel(entry, revNum));

        const escapedId = escapeHtml(entryId);
        const onViewClick = `openHistoryPreviewRoute('${entryKind}', '${escapedId}')`;
        const onEditClick = isRevise && typeof selectReviseTargetEdit === "function"
          ? `selectReviseTargetEdit('${entryKind}', '${escapedId}')`
          : `openHistoryEditRoute('${entryKind}', '${escapedId}')`;

        return `
          <div class="history-row" data-history-static="1" ${isLatest ? 'aria-current="true"' : ""} style="${rowStaticStyle}">
            <div style="min-width:0;">
              <div class="item-title">${displayLabel} ${renderBadgePills(badges)} ${extraPill}</div>
              <div class="item-sub">${escapeHtml(formatHistoryTimestampSafe(entry.submittedAt))}${entry.summary?.headline ? ` · ${escapeHtml(entry.summary.headline)}` : ""}${entry.notes ? ` · ${escapeHtml(entry.notes)}` : ""}</div>
            </div>
            <div>${buildFourStateRowActions({
              kind: entryKind,
              targetId: entryId,
              isViewingHere,
              isEditingHere,
              onViewClick,
              onEditClick
            })}</div>
          </div>
        `;
      }).join("")
    : `<div class="sub" style="padding:6px 2px;">No submitted revisions yet.</div>`;

  let receivedRowHtml = "";
  if (baseline) {
    const isViewingHere = hasPreview && normalizeHistoryTargetKind(st.previewKind) === "received";
    const isEditingHere = !hasPreview && Boolean(st.isEditing) && workingKind === "received";
    const badges = typeof deriveHistoryBadges === "function"
      ? deriveHistoryBadges(cycleState, { role: "baseline", revisionId: "" })
      : [{ text: hasSubmitted ? "Locked" : "Active", tone: hasSubmitted ? "muted" : "teal" }];

    const onViewClick = "openHistoryPreviewRoute('received', '')";
    const onEditClick = isRevise && typeof selectReviseTargetEdit === "function"
      ? "selectReviseTargetEdit('received', '')"
      : "openHistoryEditRoute('received', '')";

    receivedRowHtml = `
      <div class="history-row history-row--baseline" data-history-static="1" ${!hasSubmitted ? 'aria-current="true"' : ""} style="${rowStaticStyle}">
        <div style="min-width:0;">
          <div class="item-title">🔒 Baseline ${renderBadgePills(badges)}</div>
          <div class="item-sub">${escapeHtml(formatHistoryTimestampSafe(baseline.sentAt))} · ${(baseline.products || []).length} items · ${escapeHtml(baseline.marginPercent ?? 18)}% margin</div>
        </div>
        <div>${buildFourStateRowActions({
          kind: "received",
          targetId: "",
          isViewingHere,
          isEditingHere,
          onViewClick,
          onEditClick
        })}</div>
      </div>
    `;
  }

  return `
    <div class="overview-card" data-history-rows-locked="1">
      <div class="overview-header-row">
        <span class="overview-eyebrow">Revision History</span>
        <span class="sub">${submittedEntries.length} ${submittedEntries.length === 1 ? "revision" : "revisions"}</span>
      </div>
      ${inspectBarHtml}
      <div style="margin-top:4px;">${draftRowHtml}${historyRowsHtml}${receivedRowHtml}</div>
    </div>
  `;
}