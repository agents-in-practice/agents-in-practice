// Bare owner/repo keys apply to GitHub. Use host/owner/repo for a specific forge.
import type { Kind } from "./types.ts";
export const HEADINGS: Record<string, Partial<Record<Kind, { headings: string[]; ordered: boolean }>>> = {
  // "example/tool": { pr: { headings: ["## Verification"], ordered: true } },
};
export const PICTURES: Record<string, Kind[]> = {
  // "example/viewer": ["pr", "issue"],
};
export const BASE_PROOF: Record<string, { section: string; lead: string }> = {
  // "example/tool": { section: "## Verification", lead: "**On main:**" },
};
