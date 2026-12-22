const $ = (selector) => document.querySelector(selector);
const ACCESS_KEY = "phantom_mdbot_access";
const REFRESH_KEY = "phantom_mdbot_refresh";

let signupMode = false;
let pollTimer = null;
let toastTimer = null;
let setup = { ready: false, maxSessionsPerUser: 1, maxActiveSessions: 4 };

function getAccessToken() {
  return sessionStorage.getItem(ACCESS_KEY) || "";
}

function storeAuth(session) {
  if (!session?.access_token || !session?.refresh_token) return;
  sessionStorage.setItem(ACCESS_KEY, session.access_token);
  sessionStorage.setItem(REFRESH_KEY, session.refresh_token);
}

function clearAuth() {
  sessionStorage.removeItem(ACCESS_KEY);
  sessionStorage.removeItem(REFRESH_KEY);
}

async function rawApi(path, options = {}, includeToken = true) {
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {}),
  };
  if (includeToken && getAccessToken()) {
    headers.Authorization = `Bearer ${getAccessToken()}`;
  }

  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

async function refreshAuth() {
  const refreshToken = sessionStorage.getItem(REFRESH_KEY);
  if (!refreshToken) return false;
  try {
    const result = await rawApi("/api/auth/refresh", {
      method: "POST",
      body: JSON.stringify({ refresh_token: refreshToken }),
    }, false);
    storeAuth(result.session);
    return true;
  } catch {
    clearAuth();
    return false;
  }
}

async function api(path, options = {}, allowRefresh = true) {
  try {
    return await rawApi(path, options, true);
  } catch (error) {
    if (error.status === 401 && allowRefresh && await refreshAuth()) {
      return rawApi(path, options, true);
    }
    if (error.status === 401) {
      clearAuth();
      showAuth();
    }
    throw error;
  }
}

function showToast(message) {
  $("#toast").textContent = message;
  $("#toast").classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("#toast").classList.remove("visible"), 3500);
}

function showAuth() {
  $("#authPanel").classList.remove("hidden");
  $("#dashboardPanel").classList.add("hidden");
  $("#logoutButton").classList.add("hidden");
  clearInterval(pollTimer);
  pollTimer = null;
}

function showDashboard(email) {
  $("#authPanel").classList.add("hidden");
  $("#dashboardPanel").classList.remove("hidden");
  $("#logoutButton").classList.remove("hidden");
  $("#accountEmail").textContent = email || "Signed in";
  clearInterval(pollTimer);
  refreshDashboard();
  pollTimer = setInterval(refreshDashboard, 5000);
}

function setAuthMode(isSignup) {
  signupMode = isSignup;
  $("#authTitle").innerHTML = isSignup
    ? 'Create your <span class="accent">account.</span>'
    : 'Welcome back<span class="accent">.</span>';
  $("#authDescription").textContent = isSignup
    ? "Create your own workspace. Your WhatsApp session will be isolated from every other user."
    : "Sign in to manage your own WhatsApp connection. Each account can only access its own sessions.";
  $("#authSubmit").textContent = isSignup ? "Create account" : "Sign in";
  $("#switchText").textContent = isSignup ? "Already registered?" : "New here?";
  $("#modeToggle").textContent = isSignup ? "Sign in instead" : "Create an account";
  $("#passwordInput").autocomplete = isSignup ? "new-password" : "current-password";
  $("#authMessage").textContent = "";
}

async function refreshSetup() {
  setup = await api("/api/setup-status", {}, false).catch(() => setup);
  const missing = setup.missing || [];
  $("#setupNotice").classList.toggle("hidden", setup.ready);
  $("#missingVariables").replaceChildren();
  for (const name of missing) {
    const item = document.createElement("li");
    item.textContent = name;
    $("#missingVariables").append(item);
  }
  const maxSessions = Number(setup.maxSessionsPerUser || 1);
  $("#limitText").textContent = `Your account can manage up to ${maxSessions} WhatsApp session${maxSessions === 1 ? "" : "s"}. Server capacity: ${setup.maxActiveSessions || 4} active connections.`;
}

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function renderSession(session, qrPayload) {
  const card = createElement("article", "session-card");
  const head = createElement("div", "session-top");
  const identity = createElement("div", "session-identity");
  identity.append(
    createElement("span", "session-icon", "⌁"),
    createElement("div", "", "")
  );
  const identityText = identity.lastElementChild;
  identityText.append(
    createElement("strong", "", session.phone_number ? `+${session.phone_number}` : "WhatsApp account"),
    createElement("small", "", `Session · ${String(session.id).slice(0, 8)}`)
  );
  const status = createElement("span", `session-status ${session.status === "connected" ? "online" : ""}`, String(session.status || "disconnected").replaceAll("_", " "));
  head.append(identity, status);
  card.append(head);

  const body = createElement("div", "session-body");
  const qrWrap = createElement("div", "session-qr");
  if (qrPayload?.qr) {
    const image = createElement("img", "session-qr-image");
    image.src = qrPayload.qr;
    image.alt = "Private WhatsApp QR code for this session";
    qrWrap.append(image);
  } else {
    qrWrap.append(
      createElement("span", "qr-symbol", "⌁"),
      createElement("strong", "", session.status === "connected" ? "Device linked" : "QR not available"),
      createElement("small", "", session.status === "connected"
        ? "This account is connected."
        : "Start this session to generate a fresh QR code.")
    );
  }

  const copy = createElement("div", "session-copy");
  copy.append(
    createElement("div", "eyebrow", "DEVICE LINKING"),
    createElement("h3", "", "Connect your phone"),
    createElement("p", "muted", "On your phone, open WhatsApp → Linked devices → Link a device, then scan this QR code. Keep it private.")
  );
  const errorText = session.last_error || qrPayload?.lastError;
  if (errorText) copy.append(createElement("p", "error-text", errorText));

  const buttons = createElement("div", "button-row");
  const active = ["connecting", "qr_ready", "connected", "reconnecting"].includes(session.status);
  const connect = createElement("button", "button button-primary", session.status === "qr_ready" ? "Refresh status" : "Connect");
  connect.type = "button";
  connect.disabled = !setup.ready || active;
  connect.addEventListener("click", () => connectSession(session.id));
  const disconnect = createElement("button", "button button-secondary", "Disconnect");
  disconnect.type = "button";
  disconnect.disabled = !active;
  disconnect.addEventListener("click", () => disconnectSession(session.id));
  const remove = createElement("button", "button button-danger button-small", "Remove");
  remove.type = "button";
  remove.addEventListener("click", () => removeSession(session.id));
  buttons.append(connect, disconnect, remove);
  copy.append(buttons);
  body.append(qrWrap, copy);
  card.append(body);

  const time = session.last_connected_at
    ? new Date(session.last_connected_at).toLocaleString()
    : `Created ${new Date(session.created_at).toLocaleDateString()}`;
  card.append(createElement("div", "session-foot", time));
  return card;
}

async function refreshDashboard() {
  try {
    await refreshSetup();
    const result = await api("/api/sessions");
    const list = $("#sessionsList");
    list.replaceChildren();

    if (!result.sessions?.length) {
      const empty = createElement("div", "empty-state");
      empty.append(
        createElement("span", "empty-icon", "⌁"),
        createElement("strong", "", "No WhatsApp accounts linked"),
        createElement("p", "", "Create a session to get a private QR code.")
      );
      list.append(empty);
    } else {
      for (const session of result.sessions) {
        let qr = null;
        if (["qr_ready", "connecting", "reconnecting"].includes(session.status)) {
          try {
            qr = await api(`/api/sessions/${encodeURIComponent(session.id)}/qr`);
          } catch {}
        }
        list.append(renderSession(session, qr));
      }
    }

    const count = result.sessions?.length || 0;
    $("#createSessionButton").disabled = count >= Number(setup.maxSessionsPerUser || 1);
  } catch (error) {
    if (error.status !== 401) showToast(error.message);
  }
}

async function connectSession(id) {
  try {
    await api(`/api/sessions/${encodeURIComponent(id)}/connect`, {
      method: "POST",
      body: "{}",
    });
    showToast("Connection started. Your private QR will appear here.");
    await refreshDashboard();
  } catch (error) {
    showToast(error.message);
  }
}

async function disconnectSession(id) {
  try {
    await api(`/api/sessions/${encodeURIComponent(id)}/disconnect`, {
      method: "POST",
      body: "{}",
    });
    showToast("WhatsApp session disconnected.");
    await refreshDashboard();
  } catch (error) {
    showToast(error.message);
  }
}

async function removeSession(id) {
  if (!window.confirm("Remove this WhatsApp session and permanently delete its encrypted login state?")) return;
  try {
    await api(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    showToast("Session and encrypted login state removed.");
    await refreshDashboard();
  } catch (error) {
    showToast(error.message);
  }
}

$("#authForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = $("#emailInput").value.trim();
  const password = $("#passwordInput").value;
  const endpoint = signupMode ? "/api/auth/signup" : "/api/auth/login";
  $("#authSubmit").disabled = true;
  $("#authMessage").textContent = signupMode ? "Creating account..." : "Signing in...";

  try {
    const result = await rawApi(endpoint, {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }, false);

    if (result.session?.access_token) {
      storeAuth(result.session);
      $("#passwordInput").value = "";
      $("#authMessage").textContent = "";
      showDashboard(result.user?.email || email);
    } else {
      $("#authMessage").textContent = result.message || "Check your email to confirm your account, then sign in.";
      $("#authMessage").classList.add("success-message");
    }
  } catch (error) {
    $("#authMessage").classList.remove("success-message");
    $("#authMessage").textContent = error.message;
  } finally {
    $("#authSubmit").disabled = false;
  }
});

$("#modeToggle").addEventListener("click", () => setAuthMode(!signupMode));

$("#createSessionButton").addEventListener("click", async () => {
  $("#createSessionButton").disabled = true;
  try {
    const result = await api("/api/sessions", {
      method: "POST",
      body: "{}",
    });
    showToast("Your private WhatsApp session was created.");
    await connectSession(result.session.id);
  } catch (error) {
    showToast(error.message);
  } finally {
    await refreshDashboard();
  }
});

$("#logoutButton").addEventListener("click", async () => {
  try {
    await rawApi("/api/auth/logout", { method: "POST", body: "{}" }, true);
  } catch {}
  clearAuth();
  showAuth();
  showToast("Signed out.");
});

(async () => {
  if (!getAccessToken()) {
    showAuth();
    return;
  }
  try {
    const user = await api("/api/me");
    showDashboard(user.email);
  } catch {
    clearAuth();
    showAuth();
  }
})();
