import { ClientOnly, createFileRoute } from "@tanstack/react-router";

import { SallamClientLoader } from "../components/SallamClientLoader";

// The home route ships no og:image, so serve-time hosting can inject the
// project's social preview (explicit og:image or latest screenshot).
export const Route = createFileRoute("/")({
  head: () => ({ meta: [
    { title: "SALLAM GO — мессенджер со сквозным шифрованием" },
    { name: "description", content: "SALLAM GO — быстрый мессенджер со сквозным шифрованием чатов, группами, ботами и защищёнными вложениями." },
    { property: "og:title", content: "SALLAM GO — мессенджер со сквозным шифрованием" },
    { property: "og:description", content: "SALLAM GO — быстрый мессенджер со сквозным шифрованием чатов, группами, ботами и защищёнными вложениями." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: Index,
});

// IMPORTANT: Replace this placeholder. See ./README.md for routing conventions.
function Index() {
  return (
    <ClientOnly fallback={<div role="status">Загрузка SALLAM GO…</div>}>
      <SallamClientLoader />
    </ClientOnly>
  );
}
