(function (global) {
  "use strict";

  const VALID_KINDS = new Set(["received", "draft", "revised", "approved"]);
  let pendingEditHandoff = null;
  let previewRouteHandler = null;

  function normalizePreviewKind(kind) {
    const k = String(kind || "").trim().toLowerCase();
    return VALID_KINDS.has(k) ? k : "received";
  }

  function buildPreviewHash(reviewId, kind = "received", revisionId = "") {
    const id = encodeURIComponent(String(reviewId || "").trim());
    const params = new URLSearchParams();
    params.set("kind", normalizePreviewKind(kind));
    const rev = String(revisionId || "").trim();
    if (rev && params.get("kind") !== "received") {
      params.set("rev", rev);
    }
    return `#/preview/${id}?${params.toString()}`;
  }

  function parsePreviewHash(hashStr) {
    const raw = String(hashStr ?? global.location?.hash ?? "").replace(/^#/, "");
    const [pathPart, queryPart = ""] = raw.split("?");
    const segments = pathPart.split("/").filter(Boolean);
    if (segments[0] !== "preview" || !segments[1]) return null;

    const params = new URLSearchParams(queryPart);
    const kind = normalizePreviewKind(params.get("kind"));
    const revisionId = kind === "received" ? "" : String(params.get("rev") || "").trim();

    return {
      route: "preview",
      reviewId: decodeURIComponent(segments[1]),
      kind,
      revisionId
    };
  }

  function registerPreviewRouteHandler(fn) {
    previewRouteHandler = typeof fn === "function" ? fn : null;
  }

  function navigateToPreview(reviewId, kind = "received", revisionId = "") {
    const id = String(reviewId || "").trim();
    if (!id) return;
    const target = buildPreviewHash(id, kind, revisionId);
    const current = String(global.location?.hash || "");

    if (current === target) {
      const parsed = parsePreviewHash(target);
      if (previewRouteHandler && parsed) {
        previewRouteHandler(parsed);
      } else if (typeof global.dispatchEvent === "function" && typeof HashChangeEvent === "function") {
        global.dispatchEvent(new HashChangeEvent("hashchange"));
      }
      return;
    }

    global.location.hash = target;
  }

  function setPreviewEditHandoff(reviewId, kind = "received", revisionId = "") {
    const normalizedKind = normalizePreviewKind(kind);
    pendingEditHandoff = {
      reviewId: String(reviewId || "").trim(),
      kind: normalizedKind,
      revisionId: normalizedKind === "received" ? "" : String(revisionId || "").trim()
    };
  }

  function consumePreviewEditHandoff(reviewId = "") {
    if (!pendingEditHandoff) return null;
    if (reviewId && pendingEditHandoff.reviewId && pendingEditHandoff.reviewId !== String(reviewId).trim()) {
      return null;
    }
    const out = { ...pendingEditHandoff };
    pendingEditHandoff = null;
    return out;
  }

  global.normalizePreviewKind = normalizePreviewKind;
  global.buildPreviewHash = buildPreviewHash;
  global.parsePreviewHash = parsePreviewHash;
  global.registerPreviewRouteHandler = registerPreviewRouteHandler;
  global.navigateToPreview = navigateToPreview;
  global.setPreviewEditHandoff = setPreviewEditHandoff;
  global.consumePreviewEditHandoff = consumePreviewEditHandoff;
})(window);