let revisionHistoryState = {
  open: false,
  entries: [],
  lastDraft: null,
  baseline: null,
  packageId: "",
  activeKind: "received",
  activeRevisionId: "",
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

function setRevisionHistoryState(patch = {}) {
  revisionHistoryState = {
    ...revisionHistoryState,
    ...patch
  };
}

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
    return `Revision #${Number(entry.revisionNumber)}`;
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

function resolveSelectedHistoryKey(state, submittedEntries, originalEntries, hasDraft, hasBaseline) {
  const hasPreview = Boolean(state.previewKind);
  const kind = hasPreview ? state.previewKind : (state.activeKind || "received");
  const revId = hasPreview ? String(state.previewRevisionId || "").trim() : String(state.activeRevisionId || "").trim();

  if (kind === "draft" && hasDraft) return "draft";
  if (kind === "received" && hasBaseline) return "baseline";
  if (revId) {
    const match = submittedEntries.find(e => e.revisionId === revId);
    if (match) return `rev:${match.revisionId}`;
  }
  if (kind === "approved") {
    const match = submittedEntries.find(e => isApprovedRevisionEntry(e));
    if (match) return `rev:${match.revisionId}`;
  }
  if (hasBaseline) return "baseline";
  if (submittedEntries.length > 0) return `rev:${submittedEntries[0].revisionId}`;
  if (originalEntries.length > 0) return `orig:${originalEntries[0].revisionId || "0"}`;
  return "";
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

function renderSharedRevisionHistoryCard(mode = "review") {
  const st = revisionHistoryState;
  if (!st.open) return "";

  const isRevise = mode === "revise";
  const pkgId = st.packageId || "";
  const filtered = filterEntriesForPackage(st.entries, pkgId);
  const originalEntries = filtered.filter(e => isOriginalSubmissionEntry(e));
  const submittedEntries = filtered.filter(e => !isOriginalSubmissionEntry(e));
  const revNumberMap = buildRevisionNumberMap(submittedEntries);

  const draft =
    st.lastDraft && (!pkgId || !st.lastDraft.packageId || st.lastDraft.packageId === pkgId)
      ? st.lastDraft
      : null;
  const baseline = st.baseline || null;

  const hasPreview = Boolean(st.previewKind);
  const selectedKey = resolveSelectedHistoryKey(
    st,
    submittedEntries,
    originalEntries,
    Boolean(draft),
    Boolean(baseline)
  );
  const latestSubmittedId = submittedEntries.length > 0 ? String(submittedEntries[0].revisionId || "").trim() : "";

  const isViewingLockedSnapshot = isRevise && hasPreview && st.previewKind !== "draft";
  const inspectBarHtml = isViewingLockedSnapshot
    ? `
      <div class="history-inspect-bar">
        <span class="sub" style="color:var(--blue-soft); font-weight:600;">Viewing ${escapeHtml(describePreviewTarget(st, submittedEntries, baseline))}</span>
        <button type="button" class="btn btn-revise" onclick="loadPreviewIntoDraft()">Edit</button>
      </div>
    `
    : "";

  // Draft row (non-clickable container; buttons only; never unselects)
  let draftRowHtml = "";
  if (draft) {
    const rowKey = "draft";
    const isSelected = selectedKey === rowKey;
    const isViewingHere = hasPreview && isSelected;
    const isEditingHere = !hasPreview && Boolean(st.isEditing) && isSelected;
    const rowClass = isViewingHere
      ? "history-row history-row--preview"
      : (isEditingHere ? "history-row history-row--active" : "history-row history-row--draft");

    const onViewClick = isRevise
      ? "selectReviseTargetView('draft', '')"
      : "openReviewHistoryPreview('draft')";
    const onEditClick = isRevise
      ? "selectReviseTargetEdit('draft', '')"
      : "resumeDraftInRevise()";
    const extraButtonsHtml = isRevise
      ? ""
      : `<button type="button" class="btn btn-reject" onclick="discardSavedDraftFromReview()">Discard</button>`;

    draftRowHtml = `
      <div class="${rowClass}" style="cursor:default;">
        <div style="min-width:0;">
          <div class="item-title">Draft <span class="badge badge-draft">Unsent</span></div>
          <div class="item-sub">${escapeHtml(formatHistoryTimestampSafe(draft.savedAt))}${draft.notes ? ` · ${escapeHtml(draft.notes)}` : ""}</div>
        </div>
        <div>${buildFourStateRowActions({
          kind: "draft",
          targetId: String(draft.draftId || ""),
          isViewingHere,
          isEditingHere,
          onViewClick,
          onEditClick,
          extraButtonsHtml
        })}</div>
      </div>
    `;
  }

  // Submitted revision rows (non-clickable container; buttons only; never unselects)
  const historyRowsHtml = submittedEntries.length
    ? submittedEntries.map((entry, idx) => {
        const isApprovedEntry = isApprovedRevisionEntry(entry);
        const entryKind = isApprovedEntry ? "approved" : "revised";
        const rowKey = `rev:${entry.revisionId}`;
        const isSelected = selectedKey === rowKey;
        const isViewingHere = hasPreview && isSelected;
        const isEditingHere = !hasPreview && Boolean(st.isEditing) && isSelected;
        const isLatestSubmitted = Boolean(latestSubmittedId) && String(entry.revisionId || "").trim() === latestSubmittedId;
        const isActive = !hasPreview && (isSelected || isLatestSubmitted);

        const rowClass = isViewingHere
          ? "history-row history-row--preview"
          : (isActive ? "history-row history-row--active" : "history-row");

        const statusBadge = isActive
          ? `<span class="badge ${isApprovedEntry ? "badge-approved" : "badge-revised"}">Active</span>`
          : (isApprovedEntry ? `<span class="badge badge-approved">Approved</span>` : "");

        const revKey = String(entry.revisionId || "").trim() || `idx:${idx}`;
        const revNum = revNumberMap.get(revKey);
        const displayLabel = escapeHtml(formatRevisionDisplayLabel(entry, revNum));

        const escapedId = escapeHtml(entry.revisionId);
        const onViewClick = isRevise
          ? `selectReviseTargetView('${entryKind}', '${escapedId}')`
          : `openHistoryEntryInRevise('${escapedId}')`;
        const onEditClick = isRevise
          ? `selectReviseTargetEdit('${entryKind}', '${escapedId}')`
          : `openHistoryEntryInRevise('${escapedId}')`;

        return `
          <div class="${rowClass}" ${isActive ? 'aria-current="true"' : ""} style="cursor:default;">
            <div style="min-width:0;">
              <div class="item-title">${displayLabel} ${statusBadge}</div>
              <div class="item-sub">${escapeHtml(formatHistoryTimestampSafe(entry.submittedAt))}${entry.summary?.headline ? ` · ${escapeHtml(entry.summary.headline)}` : ""}${entry.notes ? ` · ${escapeHtml(entry.notes)}` : ""}</div>
            </div>
            <div>${buildFourStateRowActions({
              kind: entryKind,
              targetId: String(entry.revisionId || ""),
              isViewingHere,
              isEditingHere,
              onViewClick,
              onEditClick
            })}</div>
          </div>
        `;
      }).join("")
    : `<div class="sub" style="padding:6px 2px;">No submitted revisions yet.</div>`;

  // Immutable baseline row (non-clickable container; buttons only; strictly isolated to baseline)
  let receivedRowHtml = "";
  if (baseline) {
    const rowKey = "baseline";
    const isSelected = selectedKey === rowKey;
    const isViewingHere = hasPreview && isSelected;
    const isEditingHere = !hasPreview && Boolean(st.isEditing) && isSelected;
    const isActive = !hasPreview && (isSelected || submittedEntries.length === 0);
    const rowClass = isViewingHere
      ? "history-row history-row--preview"
      : (isActive ? "history-row history-row--active" : "history-row history-row--baseline");

    const onViewClick = isRevise
      ? "selectReviseTargetView('received', '')"
      : "openReviewHistoryPreview('received')";
    const onEditClick = isRevise
      ? "selectReviseTargetEdit('received', '')"
      : "openReviewOpenReviseFromBaseline()";

    receivedRowHtml = `
      <div class="${rowClass}" ${isActive ? 'aria-current="true"' : ""} style="cursor:default;">
        <div style="min-width:0;">
          <div class="item-title">🔒 Baseline ${isActive ? `<span class="badge badge-revised">Active</span>` : `<span class="badge badge-baseline">Locked</span>`}</div>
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