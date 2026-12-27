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

function buildViewButtonHtml({ isPreviewingHere, isLoadedHere, onClickAttr, labelOverride = "" }) {
  if (isPreviewingHere) {
    return `<button type="button" class="btn btn-revise" style="background:rgba(122,162,247,0.22); border-color:var(--blue-soft); color:#dce8ff;" onclick="${onClickAttr}">${escapeHtml(labelOverride || "Viewing")}</button>`;
  }
  if (isLoadedHere) {
    return `<button type="button" class="btn btn-ghost" style="border-color:rgba(66,184,158,0.55); color:#75d4be; background:rgba(66,184,158,0.10);" onclick="${onClickAttr}">${escapeHtml(labelOverride || "Loaded")}</button>`;
  }
  return `<button type="button" class="btn btn-ghost" onclick="${onClickAttr}">${escapeHtml(labelOverride || "View")}</button>`;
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
  // If submitted revisions exist in this cycle, default active/loaded target to the latest submitted revision
  // rather than stamping the immutable original estimator package as LOADED.
  if (submittedEntries.length > 0) {
    return `rev:${submittedEntries[0].revisionId}`;
  }
  if (hasBaseline) return "baseline";
  if (originalEntries.length > 0) return `orig:${originalEntries[0].revisionId || "0"}`;
  return "";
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

  // Immutable original / received row (never gets LOADED when submitted revisions exist)
  let receivedRowHtml = "";
  if (baseline) {
    const rowKey = "baseline";
    const isPreviewing = hasPreview && selectedKey === rowKey;
    const isLoaded = !hasPreview && selectedKey === rowKey && submittedEntries.length === 0;
    const isEditing = isRevise && !hasPreview && selectedKey === rowKey && Boolean(st.isEditing);
    const rowStyle = isPreviewing
      ? "background:rgba(122,162,247,0.16); border-left:3px solid var(--blue-soft);"
      : (isLoaded ? "background:rgba(66,184,158,0.08); border-left:3px solid var(--teal);" : "");

    const viewClick = isRevise
      ? (isPreviewing ? "closeRevisionPreview()" : "openReceivedBaselinePreview()")
      : `openReviewHistoryPreview('received')`;

    const actionHtml = isRevise
      ? buildViewButtonHtml({ isPreviewingHere: isPreviewing, isLoadedHere: isLoaded, onClickAttr: viewClick })
      : `<button type="button" class="btn btn-ghost" onclick="openReviewHistoryPreview('received')">Open</button>`;

    receivedRowHtml = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:6px 8px; border-top:1px solid var(--border-subtle); flex-wrap:wrap; ${rowStyle}">
        <div>
          <div class="item-title">${escapeHtml(formatHistoryTimestampSafe(baseline.sentAt))} · <span class="badge badge-pending">ORIGINAL (IMMUTABLE)</span>${isLoaded ? ` <span class="badge badge-revised">LOADED</span>` : ""}${isPreviewing ? ` <span class="badge badge-revised">PREVIEW</span>` : ""}${isEditing ? ` <span class="badge badge-pending">EDITING</span>` : ""}</div>
          <div class="item-sub">Original estimator package (${(baseline.products || []).length} items · ${escapeHtml(baseline.marginPercent ?? 18)}% margin)</div>
        </div>
        ${actionHtml}
      </div>
    `;
  }

  // Draft row (distinct DRAFT chip; only LOADED if explicitly active draft and not in preview)
  let draftRowHtml = "";
  if (draft) {
    const rowKey = "draft";
    const isPreviewing = hasPreview && selectedKey === rowKey;
    const isLoaded = !hasPreview && selectedKey === rowKey;
    const isEditing = isRevise && isLoaded && Boolean(st.isEditing);
    const rowStyle = isPreviewing
      ? "background:rgba(122,162,247,0.16); border-left:3px solid var(--blue-soft);"
      : "background:rgba(229,192,123,0.08);";

    const viewClick = isRevise
      ? (isPreviewing ? "closeRevisionPreview()" : "openLastRevisionPreview()")
      : "resumeDraftInRevise()";

    const actionHtml = isRevise
      ? `
        <div style="display:flex; gap:6px;">
          ${buildViewButtonHtml({ isPreviewingHere: isPreviewing, isLoadedHere: isLoaded, onClickAttr: viewClick })}
          <button type="button" class="btn btn-reject" onclick="discardSavedDraftInRevise()">Discard</button>
        </div>
      `
      : `
        <div style="display:flex; gap:6px;">
          <button type="button" class="btn btn-revise" onclick="resumeDraftInRevise()">Resume Draft</button>
          <button type="button" class="btn btn-reject" onclick="discardSavedDraftFromReview()">Discard</button>
        </div>
      `;

    draftRowHtml = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:6px 8px; border-top:1px solid var(--border-subtle); flex-wrap:wrap; ${rowStyle}">
        <div>
          <div class="item-title">${escapeHtml(formatHistoryTimestampSafe(draft.savedAt))} · <span class="badge badge-pending">DRAFT (UNSENT)</span>${isLoaded ? ` <span class="badge badge-revised">LOADED</span>` : ""}${isPreviewing ? ` <span class="badge badge-revised">PREVIEW</span>` : ""}${isEditing ? ` <span class="badge badge-pending">EDITING</span>` : ""}</div>
          <div class="item-sub">${escapeHtml(draft.summary?.headline || "")}${draft.notes ? ` — ${escapeHtml(draft.notes)}` : ""}</div>
        </div>
        ${actionHtml}
      </div>
    `;
  }

  // Submitted revision rows (excluding synthetic original entries)
  const historyRowsHtml = submittedEntries.length
    ? submittedEntries.map(entry => {
        const isApprovedEntry = isApprovedRevisionEntry(entry);
        const badgeHtml = isApprovedEntry
          ? `<span class="badge badge-approved">APPROVED</span>`
          : `<span class="badge badge-revised">REVISED &amp; SUBMITTED</span>`;

        const rowKey = `rev:${entry.revisionId}`;
        const isPreviewing = hasPreview && selectedKey === rowKey;
        const isLatestSubmitted = Boolean(latestSubmittedId) && String(entry.revisionId || "").trim() === latestSubmittedId;
        const isLoaded = !hasPreview && (selectedKey === rowKey || (!draft && isLatestSubmitted));
        const isEditing = isRevise && !hasPreview && selectedKey === rowKey && Boolean(st.isEditing);
        const rowStyle = isPreviewing
          ? "background:rgba(122,162,247,0.16); border-left:3px solid var(--blue-soft);"
          : (isLoaded ? "background:rgba(66,184,158,0.08); border-left:3px solid var(--teal);" : "");

        const viewClick = isRevise
          ? (isPreviewing ? "closeRevisionPreview()" : `openHistoryRevisionPreview('${escapeHtml(entry.revisionId)}')`)
          : `openHistoryEntryInRevise('${escapeHtml(entry.revisionId)}')`;

        const actionHtml = isRevise
          ? buildViewButtonHtml({ isPreviewingHere: isPreviewing, isLoadedHere: isLoaded, onClickAttr: viewClick })
          : `<button type="button" class="btn btn-ghost" onclick="${viewClick}">Open in Revise</button>`;

        return `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:6px 8px; border-top:1px solid var(--border-subtle); flex-wrap:wrap; ${rowStyle}">
            <div>
              <div class="item-title">${escapeHtml(formatHistoryTimestampSafe(entry.submittedAt))} · ${badgeHtml}${isLoaded ? ` <span class="badge badge-revised">LOADED</span>` : ""}${isPreviewing ? ` <span class="badge badge-revised">PREVIEW</span>` : ""}${isEditing ? ` <span class="badge badge-pending">EDITING</span>` : ""}</div>
              <div class="item-sub">${escapeHtml(entry.summary?.headline || "")}${entry.notes ? ` — ${escapeHtml(entry.notes)}` : ""}</div>
            </div>
            ${actionHtml}
          </div>
        `;
      }).join("")
    : `<div class="sub" style="padding:6px 2px;">No submitted revisions logged yet.</div>`;

  const closePreviewBar = isRevise && hasPreview
    ? `<button type="button" class="btn btn-ghost" onclick="closeRevisionPreview()">Exit Preview</button>`
    : "";

  return `
    <div class="overview-card">
      <div class="overview-header-row">
        <span class="overview-eyebrow">Submitted Revision History (${submittedEntries.length})</span>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          ${closePreviewBar}
          <span class="sub">${draft ? `Draft saved: ${escapeHtml(formatHistoryTimestampSafe(draft.savedAt))}` : "No saved draft"}</span>
        </div>
      </div>
      <div style="margin-top:6px;">${draftRowHtml}${historyRowsHtml}${receivedRowHtml}</div>
    </div>
  `;
}