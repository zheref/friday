import type { Metadata, Viewport } from "next";

import { ServiceWorker } from "@/components/ServiceWorker";

import "./globals.css";

export const metadata: Metadata = {
  title: "Friday",
  description: "Local-first projects, tasks, notes and decisions for you and your AI agents.",
  applicationName: "Friday",
  appleWebApp: { capable: true, title: "Friday", statusBarStyle: "black-translucent" },
  // Tab icons come from the file convention: app/favicon.ico (16/32/48, the optical small variant)
  // and app/icon.png (192). The manifest lists the PWA icons; all are rendered from
  // public/icons/friday.svg by scripts/gen-icons.mjs.
  icons: { apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }] },
};

export const viewport: Viewport = {
  themeColor: "#0b0d12",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh font-sans antialiased">
        {children}
        <ServiceWorker />
      </body>
    </html>
  );
}
