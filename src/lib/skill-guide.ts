// The Agent skill screen's setup steps, per variant. Pure text, so the screen and its tests agree.
import type { SkillVariant } from "./skill-variants";

export const SKILL_TAB_LABEL: Record<SkillVariant, string> = { corporate: "Corporate AI", alfred: "Alfred (Intranet AI)" };

/** Alfred's addresses on the home network: Friday as it reaches it, and its own console. */
export const ALFRED_FRIDAY_URL = "https://192.168.1.81:3131";
export const ALFRED_CONSOLE_URL = "https://192.168.1.84:8443/";

export interface GuideStep {
  title: string;
  text: string[];
  /** A shell snippet to paste. */
  code?: string;
  bullets?: string[];
  link?: { url: string; label: string };
}

const WORKFLOWS = [
  "Update a task: status, category, effort, estimate, agent",
  "Log progress or a blocker in the task’s history",
  "Link the ticket, the pull request and the AI session",
  "Check what recurring items are due, and mark them done or skipped",
];

const env = (url: string) => `export FRIDAY_URL="${url}"\nexport FRIDAY_TOKEN="<the access token>"`;
const FIRST_CALL = `curl -sS "$FRIDAY_URL/api/v1/health"\ncurl -sS "$FRIDAY_URL/api/v1/projects" -H "Authorization: Bearer $FRIDAY_TOKEN"`;

export const SKILL_GUIDE: Record<SkillVariant, GuideStep[]> = {
  corporate: [
    {
      title: "Point it at your Friday",
      text: ["Set these where the AI runs its commands. The URL is your Friday’s address as that machine reaches it; the token is the server’s access token."],
      code: env("<your Friday URL>"),
    },
    { title: "Copy or download the skill", text: ["Use Copy or Download, always at the bottom of this window. The preview shows exactly what you get."] },
    {
      title: "Install it",
      text: ["Save it where your AI reads skills (for example friday-corporate/SKILL.md in its skills folder), or paste it into its custom instructions."],
    },
    { title: "Make the first call", text: ["Ask the AI to run these. The first answers without a token; the second lists your projects."], code: FIRST_CALL },
    { title: "Put it to work", text: ["Things to ask for:"], bullets: WORKFLOWS },
  ],
  alfred: [
    {
      title: "Point Alfred at Friday",
      text: [
        "Set these on Alfred’s host. The token is FRIDAY_ACCESS_TOKEN in ~/.config/friday/lan.env on the Friday machine.",
        "Friday’s LAN certificate comes from a local CA: install that CA’s root certificate on Alfred’s host (or pass it to curl with --cacert). Don’t turn certificate checks off with -k.",
      ],
      code: env(ALFRED_FRIDAY_URL),
    },
    { title: "Copy or download the skill", text: ["Use Copy or Download, always at the bottom of this window. The preview shows exactly what you get."] },
    {
      title: "Give it to Alfred",
      text: ["Open Alfred on Nozarashi and paste the Markdown into its instructions (system prompt) or its skill configuration, then save."],
      link: { url: ALFRED_CONSOLE_URL, label: "Open Alfred" },
    },
    { title: "Make the first call", text: ["Ask Alfred to run these. The first answers without a token; the second lists your projects."], code: FIRST_CALL },
    { title: "Put it to work", text: ["Things to ask for:"], bullets: WORKFLOWS },
  ],
};
