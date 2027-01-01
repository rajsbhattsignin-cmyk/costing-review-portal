/**
 * Shared UI components — single implementation for badges, GC chips,
 * Project Overview card, Inclusions & Exclusions, Margin KPI card,
 * and Revision History timeline card. Uses data-action (zero inline JS strings).
 */

import {
  escapeHtml,
  fmtMoney,
  parseGcList,
  formatTimestamp,
  isOriginalEntry,
  isApprovedEntry,
  buildRevisionNumberMap,
  formatRevisionDisplayLabel,
  normalizeIncExcItems,
  canonicalKind
} from "./utils.js";
import { deriveHistoryBadges } from "./store.js";

export function statusBadge(status) {
  const s = String(status || "pending").trim().toLowerCase();
  if (s === "approved" || s === "pre-approved" || s === "preapproved") {
    return `<span class="badge badge-approved">${s === "approved" ? "APPROVED" : "PRE-APPROVED"}</span>`;
  }
  if (s === "rejected") return `<span class="badge badge-rejected">REJECTED</span>`;
  if (s === "revised") return `<span class="badge badge-revised">REVISED &amp; SUBMITTED</span>`;
  return `<span class="badge badge-pending">TO REVIEW</span>`;
}

export function renderGcChipsHtml(rawGc) {
  const gcs = parseGcList(rawGc);
  if (!gcs.length) return `<span class="gc-chip unassigned">UNASSIGNED</span>`;
  return gcs.map(gc => `<span class="gc-chip">${escapeHtml(gc)}</span>`).join("");
}

export function renderIncExcSection(rawItems, { editable = false, notesOpen = false, notesText = "" } = {}) {
  const items = normalizeIncExcItems(rawItems);
  if (!items.length) return "";

  const rowsHtml = items.map((item, idx) => {
    const stateSymbol = item.state === "included" ? "✓" : (item.state === "excluded" ? "✕" : "—");
    const stateLabel = item.state === "included" ? "Included" : (item.state === "excluded" ? "Excluded" : "N/A");
    const stateClass = item.state === "included" ? "is-checked" : (item.state === "excluded" ? "is-unchecked" : "is-indeterminate");
    const ariaChecked = item.state === "included" ? "true" : (item.state === "neutral" ? "mixed" : "false");

    if (editable) {
      return `
        <div class="inc-exc-row">
          <label class="inc-exc-label inc-exc-label--interactive" role="checkbox" tabindex="0" aria-checked="${ariaChecked}" data-action="cycle-inc-exc" data-index="${idx}">
            <input type="checkbox" class="tristate-checkbox ${stateClass}" tabindex="-1" aria-hidden="true" ${item.state === "included" ? "checked" : ""} />
            <span class="item-title">${escapeHtml(item.text)}</span>
          </label>
          <span class="sub inc-exc-state">${stateSymbol} ${stateLabel}</span>
        </div>
      `;
    }

    return `
      <div class="inc-exc-row">
        <div class="inc-exc-label">
          <input type="checkbox" class="tristate-checkbox ${stateClass}" aria-checked="${ariaChecked}" ${item.state === "included" ? "checked" : ""} disabled />
          <span class="item-title">${escapeHtml(item.text)}</span>
        </div>
        <span class="sub inc-exc-state">${stateSymbol} ${stateLabel}</span>
      </div>
    `;
  }).join("");

  const notesToggleHtml = editable
    ? `<button type="button" class="btn btn-ghost" data-action="toggle-inc-exc-notes">${notesOpen ? "Hide Notes" : "Notes"}</button>`
    : "";

  const notesBoxHtml = (editable && notesOpen)
    ? `<div class="mt-xs"><textarea id="incExcSectionNotesInput" class="revise-input" rows="2" placeholder="Section note (appends to Revision notes on submit)...">${escapeHtml(notesText)}</textarea></div>`
    : "";

  return `
    <div class="inc-exc-section">
      <div class="overview-header-row mb-xs">
        <span class="overview-eyebrow">Inclusions &amp; Exclusions</span>
        ${notesToggleHtml}
      </div>
      ${rowsHtml}
      ${notesBoxHtml}
    </div>
  `;
}

/**
 * Single unified Project Overview card used across Review, Revise, and Preview.
 */
export function renderProjectOverviewCard(session, opts = {}) {
  const { editableIncExc = false, notesOpen = false, notesText = "" } = opts;
  const estimatorDisplay = session.ownerEstimatorName || session.ownerEstimatorId || "N/A";
  const reviewerDisplay = session.assignedReviewerName || session.assignedReviewerId || "N/A";
  const approvalNotesRaw = String(
    session.approvalNotes ||
    (String(session.status || "").toLowerCase() === "approved"
      ? (session.overallComment || session.reviewerNotes || "")
      : "")
  ).trim();

  return `
    <div id="overviewCard" class="overview-card">
      <div class="overview-header-row">
        <span class="overview-eyebrow">Project Overview</span>
        ${statusBadge(session.status)}
      </div>
      <h1 class="overview-title">${escapeHtml(session.projectName)}</h1>
      <div class="overview-lines">
        <span class="overview-line-label">Estimator</span>
        <p class="overview-line-val">${escapeHtml(estimatorDisplay)}</p>
        <span class="overview-line-label">Reviewer</span>
        <p class="overview-line-val">${escapeHtml(reviewerDisplay)}</p>
        <span class="overview-line-label">Address</span>
        <p class="overview-line-val">${escapeHtml(session.projectAddress || "N/A")}</p>
        <span class="overview-line-label">Due Date</span>
        <p class="overview-line-val">${escapeHtml(session.dueDate || "N/A")}</p>
        <span class="overview-line-label">Designer</span>
        <p class="overview-line-val">${escapeHtml(session.designerName || "N/A")}</p>
        <span class="overview-line-label">GCs</span>
        <div class="overview-line-val"><span class="gc-chips-wrap">${renderGcChipsHtml(session.gcName)}</span></div>
        <span class="overview-line-label">Scope Notes</span>
        <p class="overview-line-val">${escapeHtml(session.scopeNotes || "N/A")}</p>
        <span class="overview-line-label">Addendum Notes</span>
        <p class="overview-line-val">${escapeHtml(session.addendumRevisionNotes || "N/A")}</p>
        <span class="overview-line-label">Approval Notes</span>
        <p class="overview-line-val">${escapeHtml(approvalNotesRaw || "N/A")}</p>
      </div>
      ${renderIncExcSection(session.inclusionsExclusions, { editable: editableIncExc, notesOpen, notesText })}
    </div>
  `;
}

export function renderMarginTotalsCard(calc, productCount, { editable = false, subtitle = "", title = "Project Margin %" } = {}) {
  const stepperHtml = editable
    ? `
      <div class="margin-stepper">
        <button type="button" class="margin-step-btn" data-action="step-revise-margin" data-delta="-1" aria-label="Decrease margin">−</button>
        <input id="marginInput" class="margin-input" type="number" min="0" max="99" step="0.5" value="${escapeHtml(calc.marginPct)}" />
        <button type="button" class="margin-step-btn" data-action="step-revise-margin" data-delta="1" aria-label="Increase margin">+</button>
      </div>
    `
    : `
      <div class="margin-stepper">
        <input id="marginInput" class="margin-input" type="number" value="${escapeHtml(calc.marginPct)}" disabled />
      </div>
    `;

  return `
    <div id="marginTotalsCard" class="margin-totals-card">
      <div class="margin-bar">
        <div class="min-w-0">
          <div class="section-title">${escapeHtml(title)}</div>
          ${subtitle ? `<div class="sub">${escapeHtml(subtitle)}</div>` : ""}
        </div>
        ${stepperHtml}
      </div>
      <div class="margin-disclaimer">
        Note: Margin % changes here are strictly for reviewing and value-engineering the quoted totals—they are NOT applied to the underlying costing.
      </div>
      <div class="kpi-grid">
        <div class="kpi-box"><div class="kpi-label">Total Cost</div><div id="dashCost" class="kpi-val">${fmtMoney(calc.totalCost)}</div></div>
        <div class="kpi-box"><div class="kpi-label">Est. Profit</div><div id="dashProfit" class="kpi-val text-profit">${fmtMoney(calc.totalProfit)}</div></div>
        <div class="kpi-box"><div class="kpi-label">Quoted Sales</div><div id="dashSales" class="kpi-val text-gold">${fmtMoney(calc.totalSales)}</div></div>
        <div class="kpi-box"><div class="kpi-label">Items</div><div class="kpi-val text-blue">${productCount}</div></div>
      </div>
    </div>
  `;
}

export function renderHistoryIconSvg() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`;
}

export function renderSaveIconSvg() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>`;
}

export function renderCloseIconSvg() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
}

function renderBadgePills(badges) {
  return (badges || []).map(b => {
    const text = escapeHtml(b.text || "");
    if (text === "Active") return `<span class="badge badge-revised">${text}</span>`;
    if (text === "Draft") return `<span class="badge badge-draft">${text}</span>`;
    if (text === "Viewing") return `<span class="badge badge-pending">${text}</span>`;
    return `<span class="badge badge-baseline">${text}</span>`;
  }).join(" ");
}

function buildRowActions({ kind, targetId = "", isViewingHere, isEditingHere, mode, extraHtml = "" }) {
  const safeKind = escapeHtml(kind);
  const safeId = escapeHtml(targetId);
  const editAction = mode === "revise" ? "revise-select-target" : "history-edit";
  return `
    <div class="flex-row" data-target-kind="${safeKind}" data-target-id="${safeId}">
      <button type="button" class="btn btn-ghost ${isViewingHere ? "btn-row-active-view" : ""}" aria-pressed="${isViewingHere}" data-action="history-preview" data-kind="${safeKind}" data-revision-id="${safeId}">${isViewingHere ? "Viewing" : "View"}</button>
      <button type="button" class="btn btn-revise ${isEditingHere ? "btn-row-active-edit" : ""}" aria-pressed="${isEditingHere}" data-action="${editAction}" data-kind="${safeKind}" data-revision-id="${safeId}">${isEditingHere ? "Editing" : "Edit"}</button>
      ${extraHtml}
    </div>
  `;
}

export function renderRevisionHistoryCard({
  mode = "review",
  open = false,
  entries = [],
  lastDraft = null,
  baseline = null,
  latestRevisionId = "",
  workingKind = "baseline",
  workingId = "",
  previewKind = "",
  previewRevisionId = "",
  isEditing = false
}) {
  if (!open) return "";

  const submittedEntries = entries.filter(e => e && !isOriginalEntry(e));
  const revNumberMap = buildRevisionNumberMap(submittedEntries);
  const latestSubmittedId = String(latestRevisionId || submittedEntries[0]?.revisionId || "").trim();
  const hasSubmitted = Boolean(latestSubmittedId);
  const badgeCtx = { latestSubmittedId, hasSubmitted, previewKind, previewRevisionId };
  const normWorkKind = canonicalKind(workingKind);
  const hasPreview = Boolean(previewKind);

  let draftRowHtml = "";
  if (lastDraft) {
    const draftId = String(lastDraft.draftId || "").trim();
    const isViewingHere = hasPreview && canonicalKind(previewKind) === "draft";
    const isEditingHere = !hasPreview && isEditing && normWorkKind === "draft" && (!workingId || !draftId || workingId === draftId);
    const badges = deriveHistoryBadges(badgeCtx, { role: "draft", revisionId: draftId });
    const extraHtml = mode === "revise"
      ? ""
      : `<button type="button" class="btn btn-reject" data-action="review-discard-draft">Discard</button>`;

    draftRowHtml = `
      <div class="history-row history-row--draft">
        <div class="min-w-0">
          <div class="item-title">Draft ${renderBadgePills(badges)}</div>
          <div class="item-sub">${escapeHtml(formatTimestamp(lastDraft.savedAt))}${lastDraft.notes ? ` · ${escapeHtml(lastDraft.notes)}` : ""}</div>
        </div>
        ${buildRowActions({ kind: "draft", targetId: draftId, isViewingHere, isEditingHere, mode, extraHtml })}
      </div>
    `;
  }

  const submittedHtml = submittedEntries.length
    ? submittedEntries.map((entry, idx) => {
        const entryId = String(entry.revisionId || "").trim();
        const isApproved = isApprovedEntry(entry);
        const entryKind = isApproved ? "approved" : "revised";
        const isLatest = hasSubmitted && entryId.toLowerCase() === latestSubmittedId.toLowerCase();
        const isViewingHere = hasPreview && String(previewRevisionId || "").toLowerCase() === entryId.toLowerCase();
        const isEditingHere = !hasPreview && isEditing && normWorkKind !== "draft" && String(workingId || "").toLowerCase() === entryId.toLowerCase();
        const badges = deriveHistoryBadges(badgeCtx, { role: "submitted", revisionId: entryId });
        const approvedPill = (isApproved && !isLatest) ? `<span class="badge badge-approved">Approved</span>` : "";
        const num = revNumberMap.get(entryId || `idx:${idx}`);
        const label = escapeHtml(formatRevisionDisplayLabel(entry, num));

        return `
          <div class="history-row" ${isLatest ? 'aria-current="true"' : ""}>
            <div class="min-w-0">
              <div class="item-title">${label} ${renderBadgePills(badges)} ${approvedPill}</div>
              <div class="item-sub">${escapeHtml(formatTimestamp(entry.submittedAt))}${entry.summary?.headline ? ` · ${escapeHtml(entry.summary.headline)}` : ""}${entry.notes ? ` · ${escapeHtml(entry.notes)}` : ""}</div>
            </div>
            ${buildRowActions({ kind: entryKind, targetId: entryId, isViewingHere, isEditingHere, mode })}
          </div>
        `;
      }).join("")
    : `<div class="sub">No submitted revisions yet.</div>`;

  let baselineRowHtml = "";
  if (baseline) {
    const isViewingHere = hasPreview && canonicalKind(previewKind) === "baseline";
    const isEditingHere = !hasPreview && isEditing && normWorkKind === "baseline";
    const badges = deriveHistoryBadges(badgeCtx, { role: "baseline", revisionId: "" });

    baselineRowHtml = `
      <div class="history-row history-row--baseline" ${!hasSubmitted ? 'aria-current="true"' : ""}>
        <div class="min-w-0">
          <div class="item-title">🔒 Baseline ${renderBadgePills(badges)}</div>
          <div class="item-sub">${escapeHtml(formatTimestamp(baseline.sentAt))} · ${(baseline.products || []).length} items · ${escapeHtml(baseline.marginPercent ?? 18)}% margin</div>
        </div>
        ${buildRowActions({ kind: "baseline", targetId: "", isViewingHere, isEditingHere, mode })}
      </div>
    `;
  }

  return `
    <div class="overview-card" data-revise-history-card="1">
      <div class="overview-header-row">
        <span class="overview-eyebrow">Revision History</span>
        <span class="sub">${submittedEntries.length} ${submittedEntries.length === 1 ? "revision" : "revisions"}</span>
      </div>
      <div class="mt-xs">${draftRowHtml}${submittedHtml}${baselineRowHtml}</div>
    </div>
  `;
}
