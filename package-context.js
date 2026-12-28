(function (global) {
  const STORAGE_PREFIX = "pkg_ctx:";
  const memoryContexts = new Map();

  function normId(val) {
    return String(val || "").trim();
  }

  function normKind(kind) {
    const k = String(kind || "").trim().toLowerCase();
    if (k === "draft") return "draft";
    if (k === "approved") return "approved";
    if (k === "revised") return "revised";
    return "baseline";
  }

  function isOriginalEntry(entry) {
    if (!entry || typeof entry !== "object") return false;
    if (typeof global.isOriginalSubmissionEntry === "function") {
      return Boolean(global.isOriginalSubmissionEntry(entry));
    }
    return Boolean(entry.isOriginalSubmission || Number(entry.revisionNumber) === 0);
  }

  function isApprovedEntry(entry) {
    if (!entry || typeof entry !== "object") return false;
    if (typeof global.isApprovedHistoryEntry === "function") {
      return Boolean(global.isApprovedHistoryEntry(entry));
    }
    const s = String(entry.status || "").trim().toLowerCase();
    return s === "approved" || s === "pre-approved" || s === "preapproved" || Boolean(entry.wasApproved || entry.approvedAt);
  }

  function makeContextKey(reviewId, packageId = "") {
    return `${normId(reviewId)}::${normId(packageId)}`;
  }

  function readSessionContext(key) {
    try {
      const raw = global.sessionStorage?.getItem(`${STORAGE_PREFIX}${key}`);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function writeSessionContext(key, ctx) {
    try {
      global.sessionStorage?.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(ctx));
    } catch {}
  }

  function defaultContext(reviewId, packageId = "") {
    return {
      reviewId: normId(reviewId),
      packageId: normId(packageId),
      activeSnapshot: { kind: "baseline", id: "" },
      workingSnapshot: { kind: "baseline", id: "" },
      updatedAt: new Date().toISOString()
    };
  }

  function getPackageContext(reviewId, packageId = "") {
    const key = makeContextKey(reviewId, packageId);
    if (memoryContexts.has(key)) return memoryContexts.get(key);
    const persisted = readSessionContext(key);
    const ctx = persisted
      ? {
          ...defaultContext(reviewId, packageId),
          ...persisted,
          activeSnapshot: {
            kind: normKind(persisted.activeSnapshot?.kind),
            id: normId(persisted.activeSnapshot?.id)
          },
          workingSnapshot: {
            kind: normKind(persisted.workingSnapshot?.kind),
            id: normId(persisted.workingSnapshot?.id)
          }
        }
      : defaultContext(reviewId, packageId);
    memoryContexts.set(key, ctx);
    return ctx;
  }

  function savePackageContext(ctx) {
    const key = makeContextKey(ctx.reviewId, ctx.packageId);
    const next = {
      ...ctx,
      reviewId: normId(ctx.reviewId),
      packageId: normId(ctx.packageId),
      activeSnapshot: {
        kind: normKind(ctx.activeSnapshot?.kind),
        id: normId(ctx.activeSnapshot?.id)
      },
      workingSnapshot: {
        kind: normKind(ctx.workingSnapshot?.kind),
        id: normId(ctx.workingSnapshot?.id)
      },
      updatedAt: new Date().toISOString()
    };
    memoryContexts.set(key, next);
    writeSessionContext(key, next);
    return next;
  }

  function deriveActiveSnapshotFromHistory(entries, session = null, preferredRevisionId = "") {
    const list = Array.isArray(entries) ? entries : [];
    const submitted = list.filter(e => e && !isOriginalEntry(e));
    const sessionApproved =
      String(session?.status || "").trim().toLowerCase() === "approved" ||
      Boolean(session?.wasApproved || session?.approvedAt);

    if (submitted.length > 0) {
      const pref = normId(preferredRevisionId).toLowerCase();
      const chosen = pref
        ? (submitted.find(e => normId(e.revisionId).toLowerCase() === pref) || submitted[0])
        : submitted[0];
      return {
        kind: (sessionApproved || isApprovedEntry(chosen)) ? "approved" : "revised",
        id: normId(chosen.revisionId)
      };
    }

    return {
      kind: sessionApproved ? "approved" : "baseline",
      id: ""
    };
  }

  function syncActiveSnapshot(reviewId, packageId, entries, session = null, preferredRevisionId = "") {
    const ctx = getPackageContext(reviewId, packageId);
    const derived = deriveActiveSnapshotFromHistory(entries, session, preferredRevisionId);
    ctx.activeSnapshot = derived;
    if (!ctx.workingSnapshot?.kind) {
      ctx.workingSnapshot = { ...derived };
    }
    return savePackageContext(ctx);
  }

  function setWorkingSnapshot(reviewId, packageId, kind, id = "") {
    const ctx = getPackageContext(reviewId, packageId);
    const normalizedKind = normKind(kind);
    ctx.workingSnapshot = {
      kind: normalizedKind,
      id: normalizedKind === "baseline" ? "" : normId(id)
    };
    return savePackageContext(ctx);
  }

  function clearWorkingSnapshotToActive(reviewId, packageId = "") {
    const ctx = getPackageContext(reviewId, packageId);
    ctx.workingSnapshot = { ...ctx.activeSnapshot };
    return savePackageContext(ctx);
  }

  function buildRevisionHistoryStorePayload(ctx, opts = {}) {
    const active = ctx?.activeSnapshot || { kind: "baseline", id: "" };
    const working = ctx?.workingSnapshot || active;
    return {
      open: Boolean(opts.open),
      entries: Array.isArray(opts.entries) ? opts.entries : [],
      lastDraft: opts.lastDraft || null,
      baseline: opts.baseline || null,
      packageId: normId(opts.packageId || ctx?.packageId || ""),
      activeKind: active.kind,
      activeRevisionId: active.id,
      workingKind: working.kind,
      workingId: working.id,
      selectedKey: active.kind === "baseline" ? "baseline" : `rev:${active.id}`,
      previewKind: normId(opts.previewKind || ""),
      previewRevisionId: normId(opts.previewRevisionId || ""),
      isEditing: Boolean(opts.isEditing)
    };
  }

  global.PackageContext = {
    makeContextKey,
    getPackageContext,
    deriveActiveSnapshotFromHistory,
    syncActiveSnapshot,
    setWorkingSnapshot,
    clearWorkingSnapshotToActive,
    buildRevisionHistoryStorePayload
  };
})(window);