/**
 * Estimates Queue view.
 */

import { escapeHtml, formatReceivedTimestamp } from "./utils.js";
import { getAuthUser } from "./storage.js";
import { fetchQueue, deleteReview } from "./api.js";
import {
  store,
  resetWorkspaceState,
  beginRouteRequest,
  isCurrentRouteSeq
} from "./store.js";
import { statusBadge } from "./components.js";

export function buildQueueHtml(pending, done, visible, tab) {
  const user = getAuthUser();
  const role = String(user?.role || "").toLowerCase();
  const canDelete = role === "admin" || role === "estimator";

  const cardsHtml = visible.length === 0
    ? `<div class="empty-state">No quotes in <strong>${tab === "pending" ? "Left to Review" : "Done"}</strong>.</div>`
    : visible.map(item => {
        const safeId = escapeHtml(item.reviewId);
        const safeOwner = escapeHtml(item.ownerEstimatorId || "");
        const safeReviewer = escapeHtml(item.assignedReviewerId || "");
        return `
          <div class="product-card queue-card" data-action="open-review" data-review-id="${safeId}">
            <div class="queue-card-layout">
              <div class="min-w-0">
                <div class="queue-card-title">${escapeHtml(item.projectName)}</div>
                <div class="sub mt-xs">Margin: <span class="text-blue">${escapeHtml(item.marginPercent ?? 18)}%</span></div>
                <div class="sub mt-xs">
                  Estimator: <strong>${escapeHtml(item.ownerEstimatorName || item.ownerEstimatorId || "Unknown")}</strong>
                  · Reviewer: <strong>${escapeHtml(item.assignedReviewerName || item.assignedReviewerId || "Unassigned")}</strong>
                </div>
                <div class="sub mt-xs">${escapeHtml(formatReceivedTimestamp(item))}</div>
              </div>
              <div class="queue-card-actions">
                ${statusBadge(item.status)}
                ${canDelete ? `<button type="button" class="btn btn-reject" data-action="delete-queue-review" data-review-id="${safeId}" data-owner-id="${safeOwner}" data-reviewer-id="${safeReviewer}">Delete</button>` : ""}
              </div>
            </div>
          </div>
        `;
      }).join("");

  return `
    <div data-ui-mode="view">
      <div class="overview-card">
        <div class="overview-eyebrow">Project Overview</div>
        <div class="kpi-grid">
          <div class="kpi-box">
            <div class="kpi-label">Left to Review</div>
            <div class="kpi-val text-amber">${pending.length}</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">Done</div>
            <div class="kpi-val text-teal">${done.length}</div>
          </div>
        </div>
      </div>

      <div class="tabs">
        <button type="button" class="tab ${tab === "pending" ? "active" : ""}" data-action="switch-queue-tab" data-tab="pending">
          Left to Review (${pending.length})
        </button>
        <button type="button" class="tab ${tab === "done" ? "active" : ""}" data-action="switch-queue-tab" data-tab="done">
          Done (${done.length})
        </button>
      </div>

      ${cardsHtml}
    </div>
  `;
}

export async function renderQueue({ syncHeader, closeApproveModal }) {
  resetWorkspaceState();
  closeApproveModal();
  const footer = document.getElementById("reviewFooter");
  if (footer) footer.classList.add("is-hidden");
  syncHeader("queue", null);

  const root = document.getElementById("viewRoot");
  if (!root) return;
  root.innerHTML = `<div class="empty-state">Loading estimates queue...</div>`;

  const { seq, signal } = beginRouteRequest();
  try {
    const items = await fetchQueue(signal);
    if (!isCurrentRouteSeq(seq)) return;
    const pending = items.filter(x => x.status === "pending");
    const done = items.filter(x => x.status !== "pending");
    const visible = store.queue.tab === "pending" ? pending : done;
    root.innerHTML = buildQueueHtml(pending, done, visible, store.queue.tab);
  } catch (err) {
    if (err?.name === "AbortError" || !isCurrentRouteSeq(seq)) return;
    root.innerHTML = `<div class="empty-state">Could not load queue: ${escapeHtml(err.message)}</div>`;
  }
}

export async function handleDeleteQueueReview(reviewId, ownerId, reviewerId, { showToast, reloadQueue }) {
  if (!reviewId) return;
  if (!window.confirm(`Delete estimate "${reviewId}" and its revision history/draft?`)) return;

  try {
    const res = await deleteReview(reviewId, ownerId, reviewerId);
    if (res.unauthorized) return;
    showToast("Estimate deleted.");
    await reloadQueue();
  } catch (err) {
    showToast(`Delete failed: ${err.message}`, true);
  }
}
