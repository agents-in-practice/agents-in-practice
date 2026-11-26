---
name: field-notes
description: Record findings that transfer between projects, or check existing findings against the current project.
argument-hint: "[apply]"
disable-model-invocation: true
---

Resolve the installed skill symlink and set `store` to the absolute path of `field-notes/` at its repository root. Read and write notes in that directory, one file per subject — a tool, a technique, or a kind of problem, such as `sqlite-writes.md` or `android-emulator.md` — in English: other agents read them; answer me in my language. A file opens with `# <subject>` and one line `Applies when: <the conditions under which the file matters to a project>`. Each finding in it is a section headed by the finding itself in one sentence, then its conditions, its effect with the numbers, how to check it in another project, and `Source:` lines — project, date, the commits or pull requests behind it — one per thread that confirmed it.

Without arguments, write the notes for this thread's work. Read the work from its sources, not from memory alone: the thread history, its commits and branches, the issues and pull requests it opened or closed, its reports. Keep what holds beyond this project: a technique and the conditions it needs, its measured effect with the numbers, what was tried and failed and why, and the nuances of tools such as emulators, profilers, and databases. Put each finding into the file of its subject, creating the file when none fits. Leave out what the global instructions, the project's AGENTS.md, or a note already say; where a note says the same, add this thread's `Source:` line to that finding — a finding with sources from several projects is a candidate for a rule or a skill. Notes carry no secrets or personal data. Commit only the notes.

With `apply`, read the `Applies when` line of every file (`grep -H '^Applies when' "$store"/*.md`), check from the current project's code and configuration where those conditions hold, read only those files, and list what applies here, largest expected effect first, each with the note it comes from and how to verify it here. Change nothing until I pick.
