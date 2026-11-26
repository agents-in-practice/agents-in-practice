// `bun run number`: the number for a new draft written by hand, given to no other: write it as the draft's `n`.

import { workspace } from "./workspace.ts";
import { openDecisions } from "./decisions.ts";
import { topNumber } from "./finding.ts";

const root = workspace();
console.log(openDecisions(root).reserve(() => topNumber(root)));
