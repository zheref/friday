"use client";

import { useEffect } from "react";

/** Registers /sw.js in production builds (dev keeps HMR un-cached). */
export function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((err) => console.warn("[friday] SW registration failed", err));
  }, []);
  return null;
}
