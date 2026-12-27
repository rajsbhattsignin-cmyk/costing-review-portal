(function (global) {
  "use strict";

  const WORKSPACE_MODES = Object.freeze({
    REVIEW_READONLY: "REVIEW_READONLY",
    REVISE_EDITING: "REVISE_EDITING",
    REVISE_PREVIEW: "REVISE_PREVIEW"
  });

  const DEFAULT_CYCLE_STATE = Object.freeze({
    packageId: "",
    reviewId: "",
    mode: WORKSPACE_MODES.REVIEW_READONLY,
    open: false,
    baseline: null,
    entries: [],
    lastDraft: null,
    isEditing: false,
    // Separate pointers:
    // 1) latestSubmitted: { kind, revisionId } -> official latest submitted revision in this packageId
    // 2) inspectionTarget: { kind, revisionId } | null -> row currently being inspected
    // 3) workingBase: { kind, revisionId } -> what the current unsent draft was seeded from
    latestSubmitted: { kind: "received", revisionId: "" },
    inspectionTarget: null,
    workingBase: { kind: "received", revisionId: "" }
  });

  let currentCycleState = cloneState(DEFAULT_CYCLE_STATE);

  function cloneState(state) {
    return {
      packageId: String(state?.packageId || ""),
      reviewId: String(state?.reviewId || ""),
      mode: state?.mode || WORKSPACE_MODES.REVIEW_READONLY,
      open: Boolean(state?.open),
      baseline: state?.baseline || null,
      entries: Array.isArray(state?.entries) ? state.entries.slice() : [],
      lastDraft: state?.lastDraft || null,
      isEditing: Boolean(state?.isEditing),
      latestSubmitted: {
        kind: state?.latestSubmitted?.kind || "received",
        revisionId: String(state?.latestSubmitted?.revisionId || "")
      },
      inspectionTarget: state?.inspectionTarget
        ? {
            kind: String(state.inspectionTarget.kind || ""),
            revisionId: String(state.inspectionTarget.revisionId || "")
          }
        : null,
      workingBase: {
        kind: state?.workingBase?.kind || "received",
        revisionId: String(state?.workingBase?.revisionId || "")
      }
    };
  }

  function isApprovedEntry(entry) {
    const status = String(entry?.status || "").trim().toLowerCase();
    return (
      status === "approved" ||
      status === "pre-approved" ||
      status === "preapproved" ||
      Boolean(entry?.wasApproved || entry?.approvedAt)
    );
  }

  function resolveLatestSubmitted(entries, isOriginalFn) {
    const list = Array.isArray(entries) ? entries : [];
    const latest = list.find(e => (typeof isOriginalFn === "function" ? !isOriginalFn(e) : true));
    if (!latest) {
      return { kind: "received", revisionId: "" };
    }
    return {
      kind: isApprovedEntry(latest) ? "approved" : "revised",
      revisionId: String(latest.revisionId || "").trim()
    };
  }

  function setRevisionCycleState(patch) {
    const next = cloneState({
      ...currentCycleState,
      ...(patch || {}),
      latestSubmitted: patch?.latestSubmitted !== undefined
        ? patch.latestSubmitted
        : currentCycleState.latestSubmitted,
      inspectionTarget: patch?.inspectionTarget !== undefined
        ? patch.inspectionTarget
        : currentCycleState.inspectionTarget,
      workingBase: patch?.workingBase !== undefined
        ? patch.workingBase
        : currentCycleState.workingBase
    });
    currentCycleState = next;
    return getRevisionCycleState();
  }

  function getRevisionCycleState() {
    return cloneState(currentCycleState);
  }

  function resetRevisionCycleState() {
    currentCycleState = cloneState(DEFAULT_CYCLE_STATE);
    return getRevisionCycleState();
  }

  /**
   * Pure badge derivation aligned with the simplified timeline:
   * - Baseline: "Locked" (or "Active" only if no submitted revisions exist)
   * - Draft: "Draft"
   * - Latest submitted revision: "Active"
   * - Inspection target: "Viewing"
   */
  function deriveHistoryBadges(state, row) {
    const s = state || currentCycleState;
    const target = s.inspectionTarget;
    const latest = s.latestSubmitted || { kind: "received", revisionId: "" };
    const hasSubmitted = Boolean(latest.revisionId);
    const badges = [];

    if (!row || typeof row !== "object") return badges;

    if (row.role === "baseline") {
      badges.push({ text: hasSubmitted ? "Locked" : "Active", tone: hasSubmitted ? "muted" : "teal" });
      if (target && target.kind === "received") {
        badges.push({ text: "Viewing", tone: "info" });
      }
      return badges;
    }

    if (row.role === "draft") {
      badges.push({ text: "Draft", tone: "gold" });
      if (target && target.kind === "draft") {
        badges.push({ text: "Viewing", tone: "info" });
      }
      return badges;
    }

    const rowId = String(row.revisionId || "").trim();
    const isLatest =
      hasSubmitted &&
      rowId !== "" &&
      latest.revisionId.toLowerCase() === rowId.toLowerCase();

    if (isLatest) {
      badges.push({
        text: "Active",
        tone: latest.kind === "approved" ? "teal" : "teal"
      });
    }

    if (
      target &&
      target.revisionId &&
      rowId !== "" &&
      target.revisionId.toLowerCase() === rowId.toLowerCase()
    ) {
      badges.push({ text: "Viewing", tone: "info" });
    }

    return badges;
  }

  global.WORKSPACE_MODES = WORKSPACE_MODES;
  global.setRevisionCycleState = setRevisionCycleState;
  global.getRevisionCycleState = getRevisionCycleState;
  global.resetRevisionCycleState = resetRevisionCycleState;
  global.resolveLatestSubmitted = resolveLatestSubmitted;
  global.deriveHistoryBadges = deriveHistoryBadges;
})(window);