const AUTH_TOKEN_KEY = "costing_review_auth_token";
const AUTH_USER_KEY = "costing_review_auth_user";

function getAuthToken() {
  try {
    return sessionStorage.getItem(AUTH_TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

function getAuthUser() {
  try {
    const raw = sessionStorage.getItem(AUTH_USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function setAuthSession(token, user) {
  try {
    if (token) sessionStorage.setItem(AUTH_TOKEN_KEY, String(token));
    if (user) sessionStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
  } catch {}
  syncAuthUi();
}

function clearAuthSession() {
  try {
    sessionStorage.removeItem(AUTH_TOKEN_KEY);
    sessionStorage.removeItem(AUTH_USER_KEY);
  } catch {}
  syncAuthUi();
}

function authHeaders(extraHeaders = {}) {
  const headers = { ...extraHeaders };
  const token = getAuthToken();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

function isAuthenticated() {
  return Boolean(getAuthToken() && getAuthUser());
}

function isAdminUser() {
  const u = getAuthUser();
  return String(u?.role || "").toLowerCase() === "admin";
}

function openLoginModal(message = "") {
  const modal = document.getElementById("loginModal");
  const errEl = document.getElementById("loginError");
  if (errEl) {
    errEl.textContent = message || "";
    errEl.style.display = message ? "block" : "none";
  }
  if (modal) modal.classList.add("open");
}

function closeLoginModal() {
  const modal = document.getElementById("loginModal");
  if (modal) modal.classList.remove("open");
}

async function submitLoginForm(event) {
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
      errEl.style.display = "block";
    }
    return;
  }

  if (btn) btn.disabled = true;
  if (errEl) errEl.style.display = "none";

  try {
    const res = await fetch(`${RELAY_BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, pin })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.token) {
      throw new Error(data?.error || `Login failed (${res.status})`);
    }
    setAuthSession(data.token, data.user);
    if (pinInput) pinInput.value = "";
    closeLoginModal();
    if (typeof showToast === "function") {
      showToast(`Signed in as ${data.user?.displayName || data.user?.username}`);
    }
    if (typeof render === "function") {
      await render();
    }
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || "Invalid credentials.";
      errEl.style.display = "block";
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function logoutAuthSession() {
  try {
    await fetch(`${RELAY_BASE_URL}/api/auth/logout`, {
      method: "POST",
      headers: authHeaders()
    });
  } catch {}
  clearAuthSession();
  const root = document.getElementById("viewRoot");
  const footer = document.getElementById("reviewFooter");
  if (footer) footer.style.display = "none";
  if (root) {
    root.innerHTML = `<div class="empty-state">Signed out. Please sign in to view your assigned reviews.</div>`;
  }
  openLoginModal();
}

function handleAuthFailure(status) {
  if (status === 401) {
    clearAuthSession();
    openLoginModal("Session expired or unauthorized. Please sign in again.");
  }
}

function syncAuthUi() {
  const user = getAuthUser();
  const badge = document.getElementById("authUserBadge");
  const adminBtn = document.getElementById("adminUsersBtn");
  const authBtn = document.getElementById("authActionBtn");

  if (badge) {
    if (user) {
      const roleLabel = String(user.role || "reviewer").toUpperCase();
      badge.textContent = `${user.displayName || user.username} (${roleLabel})`;
      badge.style.display = "inline-flex";
    } else {
      badge.textContent = "";
      badge.style.display = "none";
    }
  }

  if (adminBtn) {
    adminBtn.style.display = isAdminUser() ? "inline-flex" : "none";
  }

  if (authBtn) {
    authBtn.textContent = user ? "Sign Out" : "Sign In";
  }
}

async function openAdminUsersModal() {
  if (!isAdminUser()) return;
  const modal = document.getElementById("adminUsersModal");
  if (modal) modal.classList.add("open");
  await refreshAdminUsersList();
}

function closeAdminUsersModal() {
  const modal = document.getElementById("adminUsersModal");
  if (modal) modal.classList.remove("open");
}

async function refreshAdminUsersList() {
  const listEl = document.getElementById("adminUsersList");
  if (!listEl) return;
  listEl.innerHTML = `<div class="sub">Loading users...</div>`;

  try {
    const res = await fetch(`${RELAY_BASE_URL}/api/admin/users`, {
      headers: authHeaders()
    });
    if (res.status === 401) {
      handleAuthFailure(401);
      return;
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `Failed (${res.status})`);
    const users = Array.isArray(data?.users) ? data.users : [];

    if (!users.length) {
      listEl.innerHTML = `<div class="sub">No users found.</div>`;
      return;
    }

    listEl.innerHTML = users.map(u => `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:6px 0; border-top:1px solid var(--border-subtle); flex-wrap:wrap;">
        <div>
          <div class="item-title">${escapeHtml(u.displayName || u.username)} <span class="sub">(@${escapeHtml(u.username)})</span></div>
          <div class="item-sub">${escapeHtml(String(u.role || "").toUpperCase())} · ${u.active !== false ? "ACTIVE" : "DISABLED"} · ID: ${escapeHtml(u.reviewerId || u.estimatorId || u.userId)}</div>
        </div>
        <div style="display:flex; gap:6px;">
          <button type="button" class="btn btn-ghost" onclick="toggleAdminUserActive('${escapeHtml(u.username)}', ${u.active === false})">${u.active === false ? "Enable" : "Disable"}</button>
          <button type="button" class="btn btn-revise" onclick="resetAdminUserPin('${escapeHtml(u.username)}')">Reset PIN</button>
        </div>
      </div>
    `).join("");
  } catch (err) {
    listEl.innerHTML = `<div class="sub" style="color:var(--red);">${escapeHtml(err.message)}</div>`;
  }
}

async function createAdminUser(event) {
  if (event) event.preventDefault();
  if (!isAdminUser()) return;

  const username = String(document.getElementById("newUserUsername")?.value || "").trim().toLowerCase();
  const displayName = String(document.getElementById("newUserDisplayName")?.value || "").trim();
  const role = String(document.getElementById("newUserRole")?.value || "reviewer").trim();
  const pin = String(document.getElementById("newUserPin")?.value || "").trim();

  if (!username || !/^\d{4}$/.test(pin)) {
    if (typeof showToast === "function") showToast("Username and 4-digit PIN required.", true);
    return;
  }

  try {
    const res = await fetch(`${RELAY_BASE_URL}/api/admin/users`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ username, displayName: displayName || username, role, pin })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Create failed (${res.status})`);
    document.getElementById("newUserUsername").value = "";
    document.getElementById("newUserDisplayName").value = "";
    document.getElementById("newUserPin").value = "";
    if (typeof showToast === "function") showToast(`Created ${username}`);
    await refreshAdminUsersList();
  } catch (err) {
    if (typeof showToast === "function") showToast(err.message, true);
  }
}

async function toggleAdminUserActive(username, nextActive) {
  if (!isAdminUser()) return;
  try {
    const res = await fetch(`${RELAY_BASE_URL}/api/admin/users`, {
      method: "PUT",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ username, active: Boolean(nextActive) })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Update failed (${res.status})`);
    if (typeof showToast === "function") showToast(`${username} ${nextActive ? "enabled" : "disabled"}`);
    await refreshAdminUsersList();
  } catch (err) {
    if (typeof showToast === "function") showToast(err.message, true);
  }
}

async function resetAdminUserPin(username) {
  if (!isAdminUser()) return;
  const nextPin = window.prompt(`Enter new 4-digit PIN for ${username}:`);
  if (nextPin === null) return;
  if (!/^\d{4}$/.test(nextPin.trim())) {
    if (typeof showToast === "function") showToast("PIN must be exactly 4 digits.", true);
    return;
  }

  try {
    const res = await fetch(`${RELAY_BASE_URL}/api/admin/users`, {
      method: "PUT",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ username, pin: nextPin.trim() })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Reset failed (${res.status})`);
    if (typeof showToast === "function") showToast(`PIN reset for ${username}`);
  } catch (err) {
    if (typeof showToast === "function") showToast(err.message, true);
  }
}