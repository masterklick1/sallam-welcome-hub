const identity = document.getElementById("identity");
const notice = document.getElementById("notice");
const platformSummary = document.getElementById("platform-summary");
const platformState = document.getElementById("platform-state");
const refreshButton = document.getElementById("refresh-platform");

const diagnosticMessages = {
  DATABASE_URL_MISSING: "База данных не настроена: в Worker SALLAM API отсутствует DATABASE_URL.",
  DATABASE_UNAVAILABLE: "SALLAM API не смог выполнить безопасную проверку подключения к базе данных (SELECT 1).",
  READINESS_CHECK_FAILED: "Проверка готовности SALLAM API завершилась ошибкой без подробного диагностического кода.",
};

async function refreshPlatformStatus() {
  platformSummary.textContent = "Проверяем SALLAM API и базу данных…";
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
    } else if (status.status === "degraded") {
      platformSummary.textContent = diagnosticMessages[status.diagnosticCode] || "API доступен, но проверка готовности не пройдена.";
      platformState.textContent = "Есть проблема";
      platformState.dataset.state = "degraded";
    } else {
      platformSummary.textContent = "Не удалось получить ответ от SALLAM API.";
      platformState.textContent = "Нет связи";
      platformState.dataset.state = "unavailable";
    }
  } catch {
    platformSummary.textContent = "Не удалось выполнить проверку. Попробуйте ещё раз.";
    platformState.textContent = "Недоступно";
    platformState.dataset.state = "unavailable";
  }
}

refreshButton?.addEventListener("click", refreshPlatformStatus);

(async () => {
  try {
    const response = await fetch("/api/me", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error("OWNER_ACCESS_REQUIRED");
    const result = await response.json();
    identity.textContent = "Владелец: " + (result.data?.email || "подтверждён");

    const health = await fetch("/api/health", { credentials: "same-origin", cache: "no-store" });
    if (!health.ok) throw new Error("CONTROL_CENTER_UNAVAILABLE");
    notice.textContent = "Защищённый вход подтверждён. Production-операции останутся под подтверждением владельца.";
    await refreshPlatformStatus();
  } catch {
    identity.textContent = "Нет подтверждённого доступа";
    identity.classList.add("error");
    notice.textContent = "Не удалось подтвердить владельца. Обновите страницу после входа через Cloudflare Access.";
    notice.classList.add("error");
    platformSummary.textContent = "Для просмотра состояния требуется вход владельца.";
    platformState.textContent = "Доступ закрыт";
  }
})();
