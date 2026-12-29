"use client";

/**
 * Back to where the user was going (or the workspace) once the server answers again.
 * A real link first: it works before (or without) hydration. Once hydrated, a click returns to
 * the page that went offline (same origin only), replacing this page in history.
 */
export function RetryButton() {
  return (
    <a
      href="/"
      className="btn-accent mt-6"
      onClick={(e) => {
        const back = document.referrer && new URL(document.referrer).origin === location.origin ? document.referrer : null;
        if (!back || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // plain link behaviour
        e.preventDefault();
        window.location.replace(back);
      }}
    >
      Try again
    </a>
  );
}
