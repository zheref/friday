import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Friday — local workspace",
    short_name: "Friday",
    description: "Local-first projects, tasks, notes and decisions for you and your AI agents.",
    start_url: "/",
    scope: "/",
    lang: "en",
    dir: "ltr",
    display: "standalone",
    orientation: "any",
    prefer_related_applications: false,
    background_color: "#0b0d12",
    theme_color: "#0b0d12",
    categories: ["productivity", "developer"],
    // All rendered from public/icons/friday.svg by scripts/gen-icons.mjs (npm run icons).
    icons: [
      { src: "/icons/friday.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png", purpose: "any" },
    ],
  };
}
