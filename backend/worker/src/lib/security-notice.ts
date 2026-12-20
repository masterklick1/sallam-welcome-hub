// "New sign-in" email, written in the language the person chose in the app.

type Locale = "ru" | "en" | "uz" | "kk" | "tg";
type Copy = { subject: string; title: string; body: string; device: string; time: string; advice: string };

const COPY: Record<Locale, Copy> = {
  ru: {
    subject: "Новый вход в SALLAM GO",
    title: "Новый вход в ваш аккаунт",
    body: "В ваш аккаунт SALLAM GO вошли с нового устройства.",
    device: "Устройство", time: "Время",
    advice: "Если это были вы, ничего делать не нужно. Если нет — откройте Настройки → Устройства, нажмите «Завершить все другие сеансы» и смените пароль.",
  },
  en: {
    subject: "New sign-in to SALLAM GO",
    title: "New sign-in to your account",
    body: "Your SALLAM GO account was signed in to from a new device.",
    device: "Device", time: "Time",
    advice: "If this was you, no action is needed. If not, open Settings → Devices, tap “End all other sessions” and change your password.",
  },
  uz: {
    subject: "SALLAM GO hisobiga yangi kirish",
    title: "Hisobingizga yangi qurilmadan kirildi",
    body: "SALLAM GO hisobingizga yangi qurilmadan kirildi.",
    device: "Qurilma", time: "Vaqt",
    advice: "Agar bu siz boʻlsangiz, hech narsa qilish shart emas. Aks holda Sozlamalar → Qurilmalar boʻlimida «Boshqa barcha seanslarni tugatish» tugmasini bosing va parolni almashtiring.",
  },
  kk: {
    subject: "SALLAM GO аккаунтына жаңа кіру",
    title: "Аккаунтыңызға жаңа құрылғыдан кірді",
    body: "SALLAM GO аккаунтыңызға жаңа құрылғыдан кірді.",
    device: "Құрылғы", time: "Уақыт",
    advice: "Бұл сіз болсаңыз, ештеңе істеудің қажеті жоқ. Олай болмаса, Баптаулар → Құрылғылар бөлімінде «Басқа сеанстардың бәрін аяқтау» түймесін басып, құпиясөзді өзгертіңіз.",
  },
  tg: {
    subject: "Вуруди нав ба SALLAM GO",
    title: "Ба ҳисоби шумо аз дастгоҳи нав ворид шуданд",
    body: "Ба ҳисоби SALLAM GO-и шумо аз дастгоҳи нав ворид шуданд.",
    device: "Дастгоҳ", time: "Вақт",
    advice: "Агар ин шумо бошед, ҳеҷ коре лозим нест. Агар не — Танзимот → Дастгоҳҳо-ро кушоед, «Анҷоми ҳамаи ҷаласаҳои дигар»-ро пахш кунед ва рамзро иваз намоед.",
  },
};

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character] ?? character);

export function newDeviceNotice(input: { locale: unknown; deviceName: string; at: Date }) {
  const locale: Locale = typeof input.locale === "string" && input.locale in COPY ? input.locale as Locale : "ru";
  const copy = COPY[locale];
  const device = input.deviceName.trim().slice(0, 120) || "SALLAM GO";
  const time = input.at.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  return {
    subject: copy.subject,
    text: `${copy.body}\n\n${copy.device}: ${device}\n${copy.time}: ${time}\n\n${copy.advice}`,
    html: `<!doctype html><html lang="${locale}"><body style="font-family:Arial,sans-serif;color:#171717"><h2>SALLAM GO</h2><p><b>${escapeHtml(copy.title)}</b></p><p>${escapeHtml(copy.body)}</p><p>${escapeHtml(copy.device)}: ${escapeHtml(device)}<br>${escapeHtml(copy.time)}: ${time}</p><p>${escapeHtml(copy.advice)}</p></body></html>`,
  };
}
