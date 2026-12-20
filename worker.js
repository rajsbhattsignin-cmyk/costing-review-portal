export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json", ...corsHeaders }
      });

    try {
      const INDEX_KEY = "queue:index";

      function normalizeStatus(rawStatus) {
        const s = String(rawStatus || "").trim().toLowerCase();
        if (s === "approved") return "approved";
        if (s === "revised") return "revised";
        if (s === "rejected" || s === "changes_requested") return "rejected";
        return "pending";
      }

      function buildFingerprint(doc) {
        const stamp = doc.reviewedAt || doc.updatedAt || "";
        return `${doc.reviewId}:${doc.status}:${stamp}`;
      }

      async function readIndex() {
        const raw = await env.REVIEW_STORE.get(INDEX_KEY, "json");
        return Array.isArray(raw) ? raw : [];
      }

      async function upsertIndex(review) {
        const list = await readIndex();
        const status = normalizeStatus(review.status);
        const updatedAt = review.updatedAt || new Date().toISOString();
        const reviewedAt = review.reviewedAt || "";
        const revisionCount = Number(review.revisionCount || 0) || 0;
        const revSummary = review.revisionSummary && typeof review.revisionSummary === "object"
          ? review.revisionSummary
          : null;
        const latestHistory = Array.isArray(review.revisionHistory) && review.revisionHistory.length
          ? review.revisionHistory[0]
          : null;
        const revisedProducts = Array.isArray(review.revisedProducts) ? review.revisedProducts : [];

        const summary = {
          reviewId: review.reviewId,
          projectName: review.projectName || "Untitled Project",
          marginPercent: Number(review.marginPercent ?? 18),
          status,
          signalType: status,
          revisionCount,
          revisionHeadline: revSummary?.headline || "",
          editedProducts: Number(revSummary?.editedProducts ?? 0) || 0,
          addedProducts: Number(revSummary?.addedProducts ?? 0) || 0,
          addedAddOns: Number(revSummary?.addedAddOns ?? 0) || 0,
          costDelta: Number(revSummary?.costDelta ?? 0) || 0,
          salesPreviewDelta: Number(revSummary?.salesPreviewDelta ?? 0) || 0,
          latestRevisionId: latestHistory?.revisionId || "",
          hasRevisedPayload: revisedProducts.length > 0 || Boolean(review.costingSession),
          sentAt: review.sentAt || "",
          reviewedAt,
          updatedAt,
          signalFingerprint: buildFingerprint({ ...review, status, reviewedAt, updatedAt }),
          hasUnreadForWpf: Boolean(review.hasUnreadForWpf)
        };

        const idx = list.findIndex(x => x.reviewId === summary.reviewId);
        if (idx >= 0) list[idx] = summary;
        else list.unshift(summary);
        await env.REVIEW_STORE.put(INDEX_KEY, JSON.stringify(list));
      }

      // 1. Manager Queue: GET /api/queue
      if (request.method === "GET" && url.pathname === "/api/queue") {
        const list = await readIndex();
        return json(list);
      }

      // 2. Fetch full review package: GET /api/review?id=<reviewId>
      if (request.method === "GET" && url.pathname === "/api/review") {
        const id = (url.searchParams.get("id") || "").trim();
        if (!id) return json({ error: "Missing id query parameter" }, 400);
        const doc = await env.REVIEW_STORE.get(`review:${id}`, "json");
        if (!doc) return json({ error: "Review not found" }, 404);
        return json(doc);
      }

      // 2b. Fetch revision/session payload for WPF Apply Revision: GET /api/review/payload?id=<reviewId>
      if (request.method === "GET" && url.pathname === "/api/review/payload") {
        const id = (url.searchParams.get("id") || url.searchParams.get("reviewId") || "").trim();
        if (!id) return json({ error: "Missing id query parameter" }, 400);
        const doc = await env.REVIEW_STORE.get(`review:${id}`, "json");
        if (!doc) return json({ error: "Review not found" }, 404);

        const history = Array.isArray(doc.revisionHistory) ? doc.revisionHistory : [];
        const latest = history[0] || null;
        const revisedProducts = Array.isArray(doc.revisedProducts) && doc.revisedProducts.length
          ? doc.revisedProducts
          : (Array.isArray(latest?.revisedProducts) ? latest.revisedProducts : []);
        const totals = doc.revisionTotals || doc.totals || latest?.totals || null;

        return json({
          ok: true,
          reviewId: doc.reviewId,
          status: doc.status,
          marginPercent: doc.marginPercent,
          totalCost: doc.totalCost ?? totals?.totalCost ?? null,
          totalProfit: doc.totalProfit ?? totals?.totalProfit ?? null,
          totalSales: doc.totalSales ?? totals?.totalSales ?? null,
          revisionCount: doc.revisionCount || 0,
          revisionSummary: doc.revisionSummary || null,
          latestRevisionId: latest?.revisionId || "",
          revisedProducts,
          costingSession: doc.costingSession || latest?.costingSession || null,
          updatedAt: doc.updatedAt || ""
        });
      }

      // 3. WPF pushes/refreshes a costing review package: PUT /api/review
      if (request.method === "PUT" && url.pathname === "/api/review") {
        const body = await request.json();
        const reviewId = String(body.reviewId || body.ProjectId || "").trim();
        if (!reviewId) return json({ error: "Missing reviewId / ProjectId" }, 400);

        const existing = await env.REVIEW_STORE.get(`review:${reviewId}`, "json");
        const rawProducts = Array.isArray(body.products)
          ? body.products
          : (Array.isArray(body.Products) ? body.Products : []);

        const now = new Date().toISOString();
        const doc = {
          reviewId,
          projectName: body.projectName || body.ProjectName || "Untitled Project",
          projectAddress: String(body.projectAddress ?? body.ProjectAddress ?? "").trim(),
          gcName: String(body.gcName ?? body.GCName ?? "").trim(),
          dueDate: String(body.dueDate ?? body.DueDate ?? "").trim(),
          designerName: String(body.designerName ?? body.DesignerName ?? "").trim(),
          scopeNotes: String(body.scopeNotes ?? body.ScopeNotes ?? "").trim(),
          addendumRevisionNotes: String(body.addendumRevisionNotes ?? body.AddendumRevisionNotes ?? "").trim(),
          marginPercent: Number(body.marginPercent ?? body.MarginPercent ?? 18),
          status: normalizeStatus(body.status || "pending"),
          overallComment: body.overallComment || "",
          sentAt: body.sentAt || now,
          reviewedAt: body.reviewedAt || "",
          updatedAt: now,
          revisionCount: Number(existing?.revisionCount || 0) || 0,
          revisionSummary: existing?.revisionSummary || null,
          revisionHistory: Array.isArray(existing?.revisionHistory) ? existing.revisionHistory : [],
          revisedProducts: Array.isArray(existing?.revisedProducts) ? existing.revisedProducts : [],
          costingSession: body.costingSession ?? existing?.costingSession ?? null,
          hasUnreadForWpf: false,
          products: rawProducts
        };

        doc.signalFingerprint = buildFingerprint(doc);
        await env.REVIEW_STORE.put(`review:${reviewId}`, JSON.stringify(doc));
        await upsertIndex(doc);
        return json({ ok: true, reviewId, productCount: doc.products.length, doc });
      }

      // 3b. Save last revision draft snapshot: POST /api/review/draft (and /draft alias)
      if (request.method === "POST" && (url.pathname === "/api/review/draft" || url.pathname === "/draft")) {
        const record = await request.json();
        const reviewId = String(record?.reviewId || url.searchParams.get("reviewId") || url.searchParams.get("id") || "").trim();
        if (!reviewId) return json({ ok: false, error: "reviewId required" }, 400);

        const normalizedRecord = {
          ...record,
          reviewId,
          savedAt: record.savedAt || new Date().toISOString()
        };

        await env.REVIEW_STORE.put(`revise:draft:${reviewId}`, JSON.stringify(normalizedRecord));
        return json({ ok: true, reviewId, savedAt: normalizedRecord.savedAt });
      }

      // 3c. Fetch revision history + last draft backup: GET /api/review/revisions (and /revisions alias)
      if (request.method === "GET" && (url.pathname === "/api/review/revisions" || url.pathname === "/revisions")) {
        const reviewId = String(url.searchParams.get("reviewId") || url.searchParams.get("id") || "").trim();
        if (!reviewId) return json({ ok: false, error: "reviewId required" }, 400);

        const lastDraft = await env.REVIEW_STORE.get(`revise:draft:${reviewId}`, "json");
        const kvEntries = await env.REVIEW_STORE.get(`revise:history:${reviewId}`, "json");
        const reviewDoc = await env.REVIEW_STORE.get(`review:${reviewId}`, "json");

        const entries = Array.isArray(kvEntries) && kvEntries.length
          ? kvEntries
          : (Array.isArray(reviewDoc?.revisionHistory) ? reviewDoc.revisionHistory : []);

        return json({ ok: true, reviewId, lastDraft: lastDraft || null, entries });
      }

      // 4. Manager submits approval, rejection, or revision payload: POST /api/review/submit (and /submit alias)
      if (request.method === "POST" && (url.pathname === "/api/review/submit" || url.pathname === "/submit")) {
        const body = await request.json();
        const reviewId = String(body.reviewId || url.searchParams.get("reviewId") || url.searchParams.get("id") || "").trim();
        if (!reviewId) return json({ error: "Missing reviewId" }, 400);

        const existing = await env.REVIEW_STORE.get(`review:${reviewId}`, "json");
        const now = new Date().toISOString();
        const reviewedAt = body.reviewedAt || now;
        const status = normalizeStatus(body.status);

        const prevHistory = Array.isArray(existing?.revisionHistory) ? existing.revisionHistory : [];
        let revisionCount = Number(existing?.revisionCount || 0) || 0;
        let revisionSummary = existing?.revisionSummary || null;
        let revisionHistory = prevHistory;

        if (status === "revised") {
          revisionCount += 1;
          revisionSummary = body.revisionSummary || {
            headline: "Revision submitted",
            editedProducts: 0,
            addedProducts: 0,
            addedAddOns: 0,
            costDelta: 0,
            salesPreviewDelta: 0,
            notes: String(body.revisionNotes || body.overallComment || "").trim()
          };

          const revisedProducts = Array.isArray(body.revisedProducts)
            ? body.revisedProducts
            : (Array.isArray(body.products) ? body.products : []);

          const entry = {
            revisionId: `rev-${Date.now()}`,
            revisionNumber: revisionCount,
            reviewId,
            projectId: body.projectId || existing?.projectId || "",
            projectName: body.projectName || existing?.projectName || "Untitled Project",
            marginPercent: Number(body.marginPercent ?? existing?.marginPercent ?? 18),
            submittedAt: reviewedAt,
            status: "SUBMITTED",
            notes: String(body.revisionNotes || body.overallComment || "").trim(),
            summary: revisionSummary,
            totals: body.totals || {
              totalCost: body.totalCost ?? null,
              totalProfit: body.totalProfit ?? null,
              totalSales: body.totalSales ?? null
            },
            revisedProducts,
            products: revisedProducts,
            costingSession: body.costingSession ?? null
          };
          revisionHistory = [entry, ...prevHistory].slice(0, 20);

          const historyKey = `revise:history:${reviewId}`;
          const existingReviseHistory = await env.REVIEW_STORE.get(historyKey, "json");
          const prevReviseHistory = Array.isArray(existingReviseHistory) ? existingReviseHistory : [];
          const nextReviseHistory = [entry, ...prevReviseHistory.filter(x => x?.revisionId !== entry.revisionId)].slice(0, 50);
          await env.REVIEW_STORE.put(historyKey, JSON.stringify(nextReviseHistory));
        }

        const resolvedRevisedProducts = status === "revised"
          ? (Array.isArray(body.revisedProducts)
            ? body.revisedProducts
            : (Array.isArray(body.products) ? body.products : (existing?.revisedProducts || [])))
          : (existing?.revisedProducts || []);

        const updated = {
          ...(existing || {}),
          ...body,
          reviewId,
          status,
          reviewedAt,
          updatedAt: now,
          revisionCount,
          revisionSummary,
          revisionHistory,
          revisedProducts: resolvedRevisedProducts,
          costingSession: body.costingSession ?? existing?.costingSession ?? null,
          // Preserve baseline products on revision so GET /api/review stays backward-compatible
          products: Array.isArray(existing?.products)
            ? existing.products
            : (Array.isArray(body.products) ? body.products : []),
          hasUnreadForWpf: true
        };

        updated.signalFingerprint = buildFingerprint(updated);
        await env.REVIEW_STORE.put(`review:${reviewId}`, JSON.stringify(updated));
        await upsertIndex(updated);
        return json({ ok: true, signalFingerprint: updated.signalFingerprint, doc: updated });
      }

      // 5. WPF marks manager update as read: POST /api/review/ack?id=<reviewId>
      if (request.method === "POST" && url.pathname === "/api/review/ack") {
        const id = (url.searchParams.get("id") || "").trim();
        const existing = await env.REVIEW_STORE.get(`review:${id}`, "json");
        if (!existing) return json({ error: "Review not found" }, 404);
        existing.hasUnreadForWpf = false;
        existing.updatedAt = new Date().toISOString();
        await env.REVIEW_STORE.put(`review:${id}`, JSON.stringify(existing));
        await upsertIndex(existing);
        return json({ ok: true });
      }

      return json({ error: "Not found" }, 404);
    } catch (err) {
      return json({ error: err.message || "Relay error" }, 500);
    }
  }
};