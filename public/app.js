const $ = (selector) => document.querySelector(selector);

const loginPanel = $("#loginPanel");
const dashboardPanel = $("#dashboardPanel");
const loginForm = $("#loginForm");
const loginMessage = $("#loginMessage");
const passwordInput = $("#passwordInput");
const logoutButton = $("#logoutButton");
const statusPill = $("#statusPill");
const statusText = $("#statusText");
const setupNotice = $("#setupNotice");
const missingVariables = $("#missingVariables");
const qrImage = $("#qrImage");
const qrPlaceholder = $("#qrPlaceholder");
const toast = $("#toast");

let pollTimer = null;
let toastTimer = null;

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3200);
}

function setAuthenticated(value) {
  loginPanel.classList.toggle("hidden", value);
  dashboardPanel.classList.toggle("hidden", !value);
  logoutButton.classList.toggle("hidden", !value);
  if (value) {
    refresh();
    clearInterval(pollTimer);
    pollTimer = setInterval(refresh, 5000);
  } else {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function formatUptime(seconds) {
  if (!seconds) return "—";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  return [hours ? `${hours}h` : "", minutes ? `${minutes}m` : "", `${secs}s`].filter(Boolean).join(" ");
}

function paintStatus(status) {
  const label = status.status.replaceAll("_", " ");
  statusText.textContent = label.toUpperCase();
  $("#connectionValue").textContent = label;
  $("#numberValue").textContent = status.number ? `+${status.number}` : "—";
  $("#uptimeValue").textContent = formatUptime(status.uptime);
  $("#retryValue").textContent = `${status.retryCount} / 4`;
  $("#lastError").textContent = status.lastError || "";

  statusPill.classList.toggle("is-online", status.connected);
  statusPill.classList.toggle("is-warning", ["error", "logged_out", "retry_exhausted"].includes(status.status));
  $("#connectButton").disabled = !status.configured || ["connecting", "qr_ready", "connected", "reconnecting"].includes(status.status);
  $("#disconnectButton").disabled = ["disconnected", "logged_out"].includes(status.status);

  const activity = $("#activityList");
  activity.replaceChildren();
  if (!status.activity?.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No events recorded yet.";
    activity.append(empty);
  } else {
    for (const item of status.activity) {
      const row = document.createElement("div");
      row.className = "activity-item";
      const action = document.createElement("strong");
      action.textContent = String(item.action || "").replaceAll("_", " ");
      const detail = document.createElement("span");
      detail.textContent = item.detail || "";
      const time = document.createElement("time");
      time.textContent = new Date(item.at).toLocaleTimeString();
      row.append(action, detail, time);
      activity.append(row);
    }
  }
}

async function refreshSetup() {
  const setup = await api("/api/setup-status");
  setupNotice.classList.toggle("hidden", setup.ready);
  missingVariables.replaceChildren();
  if (!setup.ready) {
    for (const name of setup.missing) {
      const item = document.createElement("li");
      item.textContent = name;
      missingVariables.append(item);
    }
  }
  return setup.ready;
}

async function refreshQr() {
  try {
    const payload = await api("/api/qr");
    if (payload.qr) {
      qrImage.src = payload.qr;
      qrImage.classList.remove("hidden");
      qrPlaceholder.classList.add("hidden");
    } else {
      qrImage.removeAttribute("src");
      qrImage.classList.add("hidden");
      qrPlaceholder.classList.remove("hidden");
    }
  } catch (error) {
    if (error.status === 401) setAuthenticated(false);
  }
}

async function refresh() {
  try {
    await refreshSetup();
    const status = await api("/api/status");
    paintStatus(status);
    await refreshQr();
  } catch (error) {
    if (error.status === 401) {
      setAuthenticated(false);
      return;
    }
    showToast(error.message);
  }
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginMessage.textContent = "Checking...";
  try {
    await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ password: passwordInput.value }),
    });
    passwordInput.value = "";
    loginMessage.textContent = "";
    setAuthenticated(true);
  } catch (error) {
    loginMessage.textContent = error.message;
  }
});

$("#connectButton").addEventListener("click", async () => {
  $("#connectButton").disabled = true;
  try {
    await api("/api/connect", { method: "POST", body: "{}" });
    showToast("Connection started. Waiting for a QR code…");
    await refresh();
  } catch (error) {
    showToast(error.message);
  } finally {
    $("#connectButton").disabled = false;
  }
});

$("#disconnectButton").addEventListener("click", async () => {
  try {
    await api("/api/disconnect", { method: "POST", body: "{}" });
    showToast("WhatsApp disconnected.");
    await refresh();
  } catch (error) {
    showToast(error.message);
  }
});

$("#resetButton").addEventListener("click", async () => {
  const confirmed = window.confirm("Reset the WhatsApp session? You will need to scan a new QR code.");
  if (!confirmed) return;
  try {
    await api("/api/session/reset", { method: "POST", body: "{}" });
    showToast("Encrypted session state deleted.");
    await refresh();
  } catch (error) {
    showToast(error.message);
  }
});

logoutButton.addEventListener("click", async () => {
  try { await api("/api/logout", { method: "POST", body: "{}" }); } catch {}
  setAuthenticated(false);
});

(async () => {
  try {
    await api("/api/session");
    setAuthenticated(true);
  } catch {
    setAuthenticated(false);
  }
})();
