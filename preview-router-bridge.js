(function (global) {
  "use strict";

  function applyPreviewEditHandoffIfPresent(reviewId) {
    if (typeof global.consumePreviewEditHandoff !== "function") return null;
    const handoff = global.consumePreviewEditHandoff(reviewId);
    if (!handoff) return null;

    if (handoff.kind === "draft") {
      global.reviseLoadDraftOnEntry = true;
      global.loadApprovedInReviseMode = false;
    } else if (handoff.kind === "approved") {
      global.loadApprovedInReviseMode = true;
      global.reviseLoadDraftOnEntry = false;
    } else {
      global.reviseLoadDraftOnEntry = false;
      global.loadApprovedInReviseMode = false;
    }
    return handoff;
  }

  function handlePreviewHashChange() {
    if (typeof global.parsePreviewHash !== "function") return false;
    const parsed = global.parsePreviewHash(global.location?.hash || "");
    if (!parsed) return false;

    if (typeof global.renderPreview === "function") {
      global.renderPreview(parsed.reviewId, parsed);
    }
    return true;
  }

  function handleReviseHashHandoff() {
    const raw = String(global.location?.hash || "").replace(/^#/, "");
    const parts = raw.split("?")[0].split("/").filter(Boolean);
    if (parts[0] === "revise" && parts[1]) {
      applyPreviewEditHandoffIfPresent(decodeURIComponent(parts[1]));
    }
  }

  function onHashChange() {
    handleReviseHashHandoff();
    handlePreviewHashChange();
  }

  if (typeof global.addEventListener === "function") {
    global.addEventListener("hashchange", onHashChange);
    global.addEventListener("DOMContentLoaded", onHashChange, { once: true });
  }

  if (global.document && global.document.readyState !== "loading") {
    onHashChange();
  }

  global.applyPreviewEditHandoffIfPresent = applyPreviewEditHandoffIfPresent;
  global.handlePreviewHashChange = handlePreviewHashChange;
})(window);