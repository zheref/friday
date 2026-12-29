"use client";

/** Back to where the user was going (or the workspace) once the server answers again. */
export function RetryButton() {
  return (
    <button className="btn-accent mt-6" onClick={() => window.location.replace(document.referrer && new URL(document.referrer).origin === location.origin ? document.referrer : "/")}>
      Try again
    </button>
  );
}
