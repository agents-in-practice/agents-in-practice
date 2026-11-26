import { mkdirSync } from "node:fs";
import { join } from "node:path";

export function workspace(): string {
  const root = join(import.meta.dir, "..");
  mkdirSync(join(root, "drafts"), { recursive: true });
  return root;
}
