/**
 * Authentication UI & Admin user management.
 * Delegates all network calls to api.js and clears all user-scoped state on sign-out.
 */

import { escapeHtml } from "./utils.js";
import {
  getAuthToken,
  getAuthUser,
  saveAuthSession,
  clearAuthSessionStorage
} from "./storage.js";
import {
  loginRequest,
  logoutRequest,
  fetchAdminUsers,
  createAdminUserRequest,
  updateAdminUserRequest
} from "./api.js";
import { clearAllUserState } from "./store.js";

let showToastFn = () => {};
let onAuthChangeRenderFn = () => {};

export function configureAuthCallbacks({ showToast, onRender }) {
  if (typeof showToast === "function") showToastFn = showToast;
  if (typeof onRender === "function") onAuthChangeRenderFn = onRender;
}

export function isAuthenticated() {
  return Boolean(getAuthToken() && getAuthUser());
}

export function isAdminUser() {
  return String(getAuthUser()?.role || "").toLowerCase() === "admin";
}

export function openLoginModal(message = "") {
  const modal = document.getElementById("loginModal");
  const errEl = document.getElementById("loginError");
  if (errEl) {
    errEl.textContent = message || "";
    errEl.classList.toggle("is-hidden", !message);
  }
  if (modal) modal.classList.add("open");
}

export function closeLoginModal() {
  const modal = document.getElementById("loginModal");
  if (modal) modal.classList.remove("open");
}

export function syncAuthUi() {
  const user = getAuthUser();
  const badge = document.getElementById("authUserBadge");
  const adminBtn = document.getElementById("adminUsersBtn");
  const authBtn = document.getElementById("authActionBtn");

  if (badge) {
    if (user) {
      const roleLabel = String(user.role || "reviewer").toUpperCase();
      badge.textContent = `${user.displayName || user.username} (${roleLabel})`;
      badge.classList.remove("is-hidden");
    } else {
      badge.textContent = "";
      badge.classList.add("is-hidden");
    }
  }

  if (adminBtn) {
    adminBtn.classList.toggle("is-hidden", !isAdminUser());
  }

  if (authBtn) {
    authBtn.textContent = user ? "Sign Out" : "Sign In";
  }
}

export async function submitLoginForm(event) {
  if (event) event.preventDefault();
  const userInput = document.getElementById("loginUsername");
  const pinInput = document.getElementById("loginPin");
  const errEl = document.getElementById("loginError");
  const btn = document.getElementById("loginSubmitBtn");

  const username = String(userInput?.value || "").trim().toLowerCase();
  const pin = String(pinInput?.value || "").trim();

  if (!username || !/^\d{4}$/.test(pin)) {
    if (errEl) {
      errEl.textContent = "Enter your username and 4-digit PIN.";
      errEl.classList.remove("is-hidden");
    }
    return;
  }

  if (btn) btn.disabled = true;
  if (errEl) errEl.classList.add("is-hidden");

  try {
    const data = await loginRequest(username, pin);
    clearAllUserState();
    saveAuthSession(data.token, data.user);
    syncAuthUi();
    if (pinInput) pinInput.value = "";
    closeLoginModal();
    showToastFn(`Signed in as ${data.user?.displayName || data.user?.username}`);
    await onAuthChangeRenderFn();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || "Invalid credentials.";
      errEl.classList.remove("is-hidden");
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function logoutAuthSession() {
  await logoutRequest();
  clearAuthSessionStorage();
  clearAllUserState();
  syncAuthUi();
  const root = document.getElementById("viewRoot");
  const footer = document.getElementById("reviewFooter");
  if (footer) footer.classList.add("is-hidden");
  if (root) {
    root.innerHTML = `<div class="empty-state">Signed out. Please sign in to view your assigned reviews.</div>`;
  }
  openLoginModal();
}

export function handleAuthFailure(status) {
  if (status === 401) {
    clearAuthSessionStorage();
    clearAllUserState();
    syncAuthUi();
    openLoginModal("Session expired or unauthorized. Please sign in again.");
  }
}

export async function openAdminUsersModal() {
  if (!isAdminUser()) return;
  const modal = document.getElementById("adminUsersModal");
  if (modal) modal.classList.add("open");
  await refreshAdminUsersList();
}

export function closeAdminUsersModal() {
  const modal = document.getElementById("adminUsersModal");
  if (modal) modal.classList.remove("open");
}

export async function refreshAdminUsersList() {
  const listEl = document.getElementById("adminUsersList");
  if (!listEl) return;
  listEl.innerHTML = `<div class="sub">Loading users...</div>`;

  try {
    const { unauthorized, users } = await fetchAdminUsers();
    if (unauthorized) return;

    if (!users.length) {
      listEl.innerHTML = `<div class="sub">No users found.</div>`;
      return;
    }

    listEl.innerHTML = users.map(u => {
      const nextActive = u.active === false ? "true" : "false";
      const safeUsername = escapeHtml(u.username);
      return `
        <div class="admin-user-row">
          <div>
            <div class="item-title">${escapeHtml(u.displayName || u.username)} <span class="sub">(@${safeUsername})</span></div>
            <div class="item-sub">${escapeHtml(String(u.role || "").toUpperCase())} · ${u.active !== false ? "ACTIVE" : "DISABLED"} · ID: ${escapeHtml(u.reviewerId || u.estimatorId || u.userId)}</div>
          </div>
          <div class="flex-row">
            <button type="button" class="btn btn-ghost" data-action="admin-toggle-user" data-username="${safeUsername}" data-next-active="${nextActive}">${u.active === false ? "Enable" : "Disable"}</button>
            <button type="button" class="btn btn-revise" data-action="admin-reset-pin" data-username="${safeUsername}">Reset PIN</button>
          </div>
        </div>
      `;
    }).join("");
  } catch (err) {
    listEl.innerHTML = `<div class="sub text-red">${escapeHtml(err.message)}</div>`;
  }
}

export async function createAdminUser(event) {
  if (event) event.preventDefault();
  if (!isAdminUser()) return;

  const username = String(document.getElementById("newUserUsername")?.value || "").trim().toLowerCase();
  const displayName = String(document.getElementById("newUserDisplayName")?.value || "").trim();
  const role = String(document.getElementById("newUserRole")?.value || "reviewer").trim();
  const pin = String(document.getElementById("newUserPin")?.value || "").trim();

  if (!username || !/^\d{4}$/.test(pin)) {
    showToastFn("Username and 4-digit PIN required.", true);
    return;
  }

  try {
    const res = await createAdminUserRequest({ username, displayName: displayName || username, role, pin });
    if (res.unauthorized) return;
    document.getElementById("newUserUsername").value = "";
    document.getElementById("newUserDisplayName").value = "";
    document.getElementById("newUserPin").value = "";
    showToastFn(`Created ${username}`);
    await refreshAdminUsersList();
  } catch (err) {
    showToastFn(err.message, true);
  }
}

export async function toggleAdminUserActive(username, nextActive) {
  if (!isAdminUser()) return;
  try {
    const res = await updateAdminUserRequest({ username, active: Boolean(nextActive) });
    if (res.unauthorized) return;
    showToastFn(`${username} ${nextActive ? "enabled" : "disabled"}`);
    await refreshAdminUsersList();
  } catch (err) {
    showToastFn(err.message, true);
  }
}

export async function resetAdminUserPin(username) {
  if (!isAdminUser()) return;
  const nextPin = window.prompt(`Enter new 4-digit PIN for ${username}:`);
  if (nextPin === null) return;
  if (!/^\d{4}$/.test(nextPin.trim())) {
    showToastFn("PIN must be exactly 4 digits.", true);
    return;
  }

  try {
    const res = await updateAdminUserRequest({ username, pin: nextPin.trim() });
    if (res.unauthorized) return;
    showToastFn(`PIN reset for ${username}`);
  } catch (err) {
    showToastFn(err.message, true);
  }
}
