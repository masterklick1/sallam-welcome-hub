import { ClientOnly, createFileRoute } from "@tanstack/react-router";

import { SallamClientLoader } from "../components/SallamClientLoader";

// The home route ships no og:image, so serve-time hosting can inject the
// project's social preview (explicit og:image or latest screenshot).
export const Route = createFileRoute("/")({
  head: () => ({ meta: [
    { title: "SALLAM" },
    { name: "description", content: "SALLAM — веб-клиент мессенджера." },
    { property: "og:title", content: "SALLAM" },
    { property: "og:description", content: "SALLAM — веб-клиент мессенджера." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: Index,
});

// IMPORTANT: Replace this placeholder. See ./README.md for routing conventions.
function Index() {
  return (
    <ClientOnly fallback={<div role="status">Загрузка SALLAM…</div>}>
      <SallamClientLoader />
    </ClientOnly>
  );
}
