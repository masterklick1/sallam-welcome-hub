const identity = document.getElementById("identity");
const notice = document.getElementById("notice");
const platformSummary = document.getElementById("platform-summary");
const platformState = document.getElementById("platform-state");
const refreshButton = document.getElementById("refresh-platform");
const controlHealth = document.getElementById("control-health");
const apiHealth = document.getElementById("api-health");
const databaseHealth = document.getElementById("database-health");
const checkedAt = document.getElementById("checked-at");
const platformDiagnostic = document.getElementById("platform-diagnostic");

const diagnosticMessages = {
  DATABASE_URL_MISSING: "База данных не настроена: в Worker SALLAM API отсутствует DATABASE_URL.",
  DATABASE_UNAVAILABLE: "SALLAM API не смог выполнить безопасную проверку подключения к базе данных (SELECT 1).",
  READINESS_CHECK_FAILED: "Проверка готовности SALLAM API завершилась ошибкой без подробного диагностического кода.",
};

async function refreshPlatformStatus() {
  platformSummary.textContent = "Проверяем SALLAM API и базу данных…";
  platformDiagnostic.textContent = "";
  platformState.textContent = "Проверка…";
  try {
    const response = await fetch("/api/platform-status", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error("STATUS_UNAVAILABLE");
    const result = await response.json();
    const status = result.data;
    if (status.status === "healthy") {
      platformSummary.textContent = "SALLAM API отвечает; подключение к базе данных подтверждено.";
      platformState.textContent = "Работает";
      platformState.dataset.state = "healthy";
      apiHealth.textContent = "Доступен";
      databaseHealth.textContent = "Подключена";
      platformDiagnostic.textContent = "HTTP " + status.httpStatus + " · Ошибок готовности нет";
    } else if (status.status === "degraded") {
      platformSummary.textContent = diagnosticMessages[status.diagnosticCode] || "API доступен, но проверка готовности не пройдена.";
      platformState.textContent = "Есть проблема";
      platformState.dataset.state = "degraded";
      apiHealth.textContent = status.httpStatus ? "Ответ получен · HTTP " + status.httpStatus : "Проблема";
      databaseHealth.textContent = status.database === "connected" ? "Подключена" : "Не подтверждена";
      platformDiagnostic.textContent = "Код: " + (status.diagnosticCode || status.reason || "UNKNOWN");
    } else {
      platformSummary.textContent = "Не удалось получить ответ от SALLAM API.";
      platformState.textContent = "Нет связи";
      platformState.dataset.state = "unavailable";
      apiHealth.textContent = "Нет связи";
      databaseHealth.textContent = "Неизвестно";
      platformDiagnostic.textContent = status.reason || "UPSTREAM_UNAVAILABLE";
    }
  } catch {
    platformSummary.textContent = "Не удалось выполнить проверку. Попробуйте ещё раз.";
    platformState.textContent = "Недоступно";
    apiHealth.textContent = "Проверка не выполнена";
    databaseHealth.textContent = "Неизвестно";
    platformDiagnostic.textContent = "Не удалось получить безопасный статус.";
    platformState.dataset.state = "unavailable";
  } finally {
    updateCheckedAt();
  }
}

refreshButton?.addEventListener("click", refreshPlatformStatus);

function updateCheckedAt() {
  if (checkedAt) checkedAt.textContent = new Date().toLocaleString("ru-RU");
}

(async () => {
  try {
    const response = await fetch("/api/me", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error("OWNER_ACCESS_REQUIRED");
    const result = await response.json();
    identity.textContent = "Владелец: " + (result.data?.email || "подтверждён");

    const health = await fetch("/api/health", { credentials: "same-origin", cache: "no-store" });
    if (!health.ok) throw new Error("CONTROL_CENTER_UNAVAILABLE");
    notice.textContent = "Защищённый вход подтверждён. Production-операции останутся под подтверждением владельца.";
    controlHealth.textContent = "Работает · HTTP " + health.status;
    await refreshPlatformStatus();
    await refreshMetrics();
  } catch {
    identity.textContent = "Нет подтверждённого доступа";
    identity.classList.add("error");
    notice.textContent = "Не удалось подтвердить владельца. Обновите страницу после входа через Cloudflare Access.";
    notice.classList.add("error");
    platformSummary.textContent = "Для просмотра состояния требуется вход владельца.";
    platformState.textContent = "Доступ закрыт";
    if (controlHealth) controlHealth.textContent = "Доступ не подтверждён";
    if (apiHealth) apiHealth.textContent = "Проверка недоступна";
    if (databaseHealth) databaseHealth.textContent = "Неизвестно";
  }
})();

// Keep the visible dashboard fresh while the owner panel remains open.
window.setInterval(() => {
  if (document.visibilityState === "visible") { refreshPlatformStatus(); refreshMetrics(); }
}, 60_000);


const metricIds = [
  "metric-users", "metric-active-users", "metric-bot-accounts", "metric-devices",
  "metric-active-devices", "metric-conversations", "metric-direct", "metric-groups",
  "metric-messages", "metric-bots", "metric-active-bots", "metric-calls",
  "metric-completed-calls", "metric-failed-calls",
];

function setMetric(id, value) {
  const node = document.getElementById(id);
  if (node) node.textContent = Number.isFinite(value) ? value.toLocaleString("ru-RU") : "—";
}

function setMetricState(id, message, isError = false) {
  const node = document.getElementById(id);
  if (!node) return;
  node.textContent = message;
  node.dataset.state = isError ? "unavailable" : "healthy";
}

async function refreshMetrics() {
  try {
    const response = await fetch("/api/metrics", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error("METRICS_UNAVAILABLE");
    const result = await response.json();
    const data = result.data;
    if (!data || !data.users || !data.devices || !data.conversations || !data.messages || !data.bots || !data.calls) {
      throw new Error("METRICS_INVALID");
    }
    setMetric("metric-users", data.users.total);
    setMetric("metric-active-users", data.users.active);
    setMetric("metric-bot-accounts", data.users.botAccounts);
    setMetric("metric-devices", data.devices.total);
    setMetric("metric-active-devices", data.devices.activeLast24Hours);
    setMetric("metric-conversations", data.conversations.total);
    setMetric("metric-direct", data.conversations.direct);
    setMetric("metric-groups", data.conversations.groups);
    setMetric("metric-messages", data.messages.total);
    setMetric("metric-bots", data.bots.total);
    setMetric("metric-active-bots", data.bots.active);
    setMetric("metric-calls", data.calls.total);
    setMetric("metric-completed-calls", data.calls.completed);
    setMetric("metric-failed-calls", data.calls.failed);
    for (const id of ["accounts-state", "chats-state", "bots-state", "calls-state"]) setMetricState(id, "Данные получены · " + new Date(data.checkedAt).toLocaleTimeString("ru-RU"));
  } catch {
    for (const id of metricIds) setMetric(id, NaN);
    for (const id of ["accounts-state", "chats-state", "bots-state", "calls-state"]) setMetricState(id, "Метрики временно недоступны", true);
  }
}
