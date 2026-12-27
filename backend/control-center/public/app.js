(async () => {
  const identity = document.getElementById("identity");
  const notice = document.getElementById("notice");

  try {
    const response = await fetch("/api/me", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error("OWNER_ACCESS_REQUIRED");

    const result = await response.json();
    identity.textContent = "Владелец: " + (result.data?.email || "подтверждён");

    const health = await fetch("/api/health", { credentials: "same-origin", cache: "no-store" });
    if (!health.ok) throw new Error("CONTROL_CENTER_UNAVAILABLE");

    notice.textContent = "Защищённый вход подтверждён. Контур Control Center работает. Модули подключаются поэтапно; production-операции останутся под подтверждением владельца.";
  } catch {
    identity.textContent = "Нет подтверждённого доступа";
    identity.classList.add("error");
    notice.textContent = "Не удалось подтвердить владельца. Обновите страницу после входа через Cloudflare Access.";
    notice.classList.add("error");
  }
})();
