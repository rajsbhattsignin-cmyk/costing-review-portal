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

function buildInspectButtonHtml({ isPreviewingHere, isActiveHere, onClickAttr }) {
  if (isPreviewingHere) {
    return `<button type="button" class="btn btn-revise" onclick="${onClickAttr}">Viewing</button>`;
  }
  if (isActiveHere) {
    return `<button type="button" class="btn btn-ghost" onclick="${onClickAttr}">Inspect</button>`;
  }
  return `<button type="button" class="btn btn-ghost" onclick="${onClickAttr}">Inspect</button>`;
}

function resolveSelectedHistoryKey(state, submittedEntries, originalEntries, hasDraft, hasBaseline) {
  const hasPreview = Boolean(state.previewKind);
  if (hasPreview) {
    if (state.previewKind === "draft") return "draft";
    if (state.previewKind === "received") return "baseline";
    if (state.previewRevisionId) {
      const match = submittedEntries.find(e => e.revisionId === state.previewRevisionId);
      if (match) return `rev:${match.revisionId}`;
    }
    if (state.previewKind === "approved") {
      const match = submittedEntries.find(e => isApprovedRevisionEntry(e));
      if (match) return `rev:${match.revisionId}`;
    }
    return "preview:other";
  }

  const activeKind = state.activeKind || "received";
  const activeRevisionId = String(state.activeRevisionId || "").trim();

  if (activeKind === "draft" && hasDraft) return "draft";
  if (activeRevisionId) {
    const match = submittedEntries.find(e => e.revisionId === activeRevisionId);
    if (match) return `rev:${match.revisionId}`;
  }
  if (activeKind === "approved") {
    const match = submittedEntries.find(e => isApprovedRevisionEntry(e));
    if (match) return `rev:${match.revisionId}`;
  }
  if (submittedEntries.length > 0) {
    return `rev:${submittedEntries[0].revisionId}`;
  }
  if (hasBaseline) return "baseline";
  if (originalEntries.length > 0) return `orig:${originalEntries[0].revisionId || "0"}`;
  return "";
}

function describePreviewTarget(state, submittedEntries, baseline, draft) {
  if (!state.previewKind) return "";
  if (state.previewKind === "draft") {
    return `Draft · ${formatHistoryTimestampSafe(draft?.savedAt)}`;
  }
  if (state.previewKind === "received") {
    return `Baseline · ${formatHistoryTimestampSafe(baseline?.sentAt)}`;
  }
  const match = state.previewRevisionId
    ? submittedEntries.find(e => e.revisionId === state.previewRevisionId)
    : submittedEntries.find(e => isApprovedRevisionEntry(e));
  if (match) {
    return `${match.revisionId || "Revision"} · ${formatHistoryTimestampSafe(match.submittedAt)}`;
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

  const inspectBarHtml = isRevise && hasPreview
    ? `
      <div class="history-inspect-bar">
        <span class="sub" style="color:var(--blue-soft); font-weight:600;">Inspecting ${escapeHtml(describePreviewTarget(st, submittedEntries, baseline, draft))}</span>
        <div style="display:flex; gap:6px;">
          <button type="button" class="btn btn-revise" onclick="loadPreviewIntoDraft()">Use as Draft</button>
          <button type="button" class="btn btn-ghost" onclick="closeRevisionPreview()">Done</button>
        </div>
      </div>
    `
    : "";

  // Draft row (amber rail, single Draft pill)
  let draftRowHtml = "";
  if (draft) {
    const rowKey = "draft";
    const isPreviewing = hasPreview && selectedKey === rowKey;
    const rowClass = isPreviewing ? "history-row history-row--preview" : "history-row history-row--draft";
    const inspectClick = isRevise
      ? (isPreviewing ? "closeRevisionPreview()" : "openLastRevisionPreview()")
      : "resumeDraftInRevise()";

    const actionHtml = isRevise
      ? `
        <div style="display:flex; gap:6px;">
          ${buildInspectButtonHtml({ isPreviewingHere: isPreviewing, isActiveHere: false, onClickAttr: inspectClick })}
          <button type="button" class="btn btn-reject" onclick="discardSavedDraftInRevise()">Discard</button>
        </div>
      `
      : `
        <div style="display:flex; gap:6px;">
          <button type="button" class="btn btn-revise" onclick="resumeDraftInRevise()">Resume</button>
          <button type="button" class="btn btn-reject" onclick="discardSavedDraftFromReview()">Discard</button>
        </div>
      `;

    draftRowHtml = `
      <div class="${rowClass}" onclick="${inspectClick}" style="cursor:pointer;">
        <div style="min-width:0;">
          <div class="item-title">Draft <span class="badge badge-draft">Unsent</span></div>
          <div class="item-sub">${escapeHtml(formatHistoryTimestampSafe(draft.savedAt))}${draft.notes ? ` · ${escapeHtml(draft.notes)}` : ""}</div>
        </div>
        <div onclick="event.stopPropagation();">${actionHtml}</div>
      </div>
    `;
  }

  // Submitted revision rows (latest gets Active; older ones stay quiet)
  const historyRowsHtml = submittedEntries.length
    ? submittedEntries.map(entry => {
        const isApprovedEntry = isApprovedRevisionEntry(entry);
        const rowKey = `rev:${entry.revisionId}`;
        const isPreviewing = hasPreview && selectedKey === rowKey;
        const isLatestSubmitted = Boolean(latestSubmittedId) && String(entry.revisionId || "").trim() === latestSubmittedId;
        const isActive = !hasPreview && isLatestSubmitted;

        const rowClass = isPreviewing
          ? "history-row history-row--preview"
          : (isActive ? "history-row history-row--active" : "history-row");

        const statusBadge = isActive
          ? `<span class="badge ${isApprovedEntry ? "badge-approved" : "badge-revised"}">Active</span>`
          : (isApprovedEntry ? `<span class="badge badge-approved">Approved</span>` : "");

        const inspectClick = isRevise
          ? (isPreviewing ? "closeRevisionPreview()" : `openHistoryRevisionPreview('${escapeHtml(entry.revisionId)}')`)
          : `openHistoryEntryInRevise('${escapeHtml(entry.revisionId)}')`;

        const actionHtml = buildInspectButtonHtml({
          isPreviewingHere: isPreviewing,
          isActiveHere: isActive,
          onClickAttr: inspectClick
        });

        return `
          <div class="${rowClass}" ${isActive ? 'aria-current="true"' : ""} onclick="${inspectClick}" style="cursor:pointer;">
            <div style="min-width:0;">
              <div class="item-title">${escapeHtml(entry.revisionId || "Revision")} ${statusBadge}</div>
              <div class="item-sub">${escapeHtml(formatHistoryTimestampSafe(entry.submittedAt))}${entry.summary?.headline ? ` · ${escapeHtml(entry.summary.headline)}` : ""}${entry.notes ? ` · ${escapeHtml(entry.notes)}` : ""}</div>
            </div>
            <div onclick="event.stopPropagation();">${actionHtml}</div>
          </div>
        `;
      }).join("")
    : `<div class="sub" style="padding:6px 2px;">No submitted revisions yet.</div>`;

  // Immutable baseline row (only Active when no submitted revisions exist)
  let receivedRowHtml = "";
  if (baseline) {
    const rowKey = "baseline";
    const isPreviewing = hasPreview && selectedKey === rowKey;
    const isActive = !hasPreview && submittedEntries.length === 0;
    const rowClass = isPreviewing
      ? "history-row history-row--preview"
      : (isActive ? "history-row history-row--active" : "history-row history-row--baseline");

    const inspectClick = isRevise
      ? (isPreviewing ? "closeRevisionPreview()" : "openReceivedBaselinePreview()")
      : "openReviewHistoryPreview('received')";

    const actionHtml = buildInspectButtonHtml({
      isPreviewingHere: isPreviewing,
      isActiveHere: isActive,
      onClickAttr: inspectClick
    });

    receivedRowHtml = `
      <div class="${rowClass}" ${isActive ? 'aria-current="true"' : ""} onclick="${inspectClick}" style="cursor:pointer;">
        <div style="min-width:0;">
          <div class="item-title">🔒 Baseline ${isActive ? `<span class="badge badge-revised">Active</span>` : `<span class="badge badge-baseline">Locked</span>`}</div>
          <div class="item-sub">${escapeHtml(formatHistoryTimestampSafe(baseline.sentAt))} · ${(baseline.products || []).length} items · ${escapeHtml(baseline.marginPercent ?? 18)}% margin</div>
        </div>
        <div onclick="event.stopPropagation();">${actionHtml}</div>
      </div>
    `;
  }

  return `
    <div class="overview-card">
      <div class="overview-header-row">
        <span class="overview-eyebrow">Revision History</span>
        <span class="sub">${submittedEntries.length} ${submittedEntries.length === 1 ? "revision" : "revisions"}</span>
      </div>
      ${inspectBarHtml}
      <div style="margin-top:4px;">${draftRowHtml}${historyRowsHtml}${receivedRowHtml}</div>
    </div>
  `;
}