// Pull request links: a pasted URL → { provider, key }. Pure and client-safe; nothing is ever
// fetched. Hosts aren't checked (companies run their own): each provider's path shape is distinct.
import { isExternalUrl, urlHost } from "./external-url";

export const PR_PROVIDERS = ["github", "gitlab", "bitbucket", "azure_devops", "other"] as const;
export type PrProvider = (typeof PR_PROVIDERS)[number];
export const PR_PROVIDER_LABEL: Record<PrProvider, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  azure_devops: "Azure DevOps",
  other: "Link",
};

export const MAX_PR_KEY = 200;
export const MAX_PR_TITLE = 300;

const SEG = "([^/]+)";
const NUM = "([1-9]\\d{0,9})(?:/|$)";
const SHAPES: [PrProvider, RegExp][] = [
  ["github", new RegExp(`^/[^/]+/${SEG}/pull/${NUM}`)],
  ["gitlab", new RegExp(`^/(?:[^/]+/)+${SEG}/-/merge_requests/${NUM}`)],
  // Cloud: /workspace/repo; self-hosted: /projects/KEY/repos/repo.
  ["bitbucket", new RegExp(`^/(?:projects/[^/]+/repos|[^/]+)/${SEG}/pull-requests/${NUM}`)],
  ["azure_devops", new RegExp(`^/(?:[^/]+/)*_git/${SEG}/pullrequest/${NUM}`, "i")],
];

/**
 * A key is exempt from the privacy denylist, so it can't be prose: one word, and nothing that would
 * break out of a Markdown link.
 */
export const isPrKey = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_PR_KEY && /^[^\s<>"'`\\[\]()|\u0000-\u001f\u007f]+$/.test(v);

/** Null when it isn't an http(s) URL. An unknown shape is "other", keyed by its host and path. */
export function parsePrUrl(url: string): { provider: PrProvider; key: string } | null {
  if (!isExternalUrl(url)) return null;
  const { pathname } = new URL(url);
  for (const [provider, re] of SHAPES) {
    const m = re.exec(pathname);
    const key = m && `${m[1]}#${m[2]}`;
    if (key && isPrKey(key)) return { provider, key };
  }
  const full = `${urlHost(url)}${pathname.replace(/\/+$/, "")}`.replace(/[\s<>"'`\\[\]()|]/g, "");
  return { provider: "other", key: full.length > 60 ? `${full.slice(0, 59)}…` : full };
}
