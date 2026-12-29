// The two agent skills Friday ships. Client-safe: skill-file.ts reads the files.
export const SKILL_VARIANTS = ["corporate", "alfred"] as const;
export type SkillVariant = (typeof SKILL_VARIANTS)[number];
export const isSkillVariant = (v: unknown): v is SkillVariant => (SKILL_VARIANTS as readonly unknown[]).includes(v);
