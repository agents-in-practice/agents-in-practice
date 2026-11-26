---
name: github-attachments
description: Use when a screenshot, image or video has to appear in a GitHub issue, pull request or comment, especially when creating or editing one from the terminal or a script with gh.
---

# Attaching media to GitHub

The GitHub CLI uploads images and videos itself, so media does not need an asset branch, a release, a gist, an external host or a manual browser step.

- `gh issue create|edit|comment` and `gh pr create|edit|comment` accept `--attach <file>`, repeated once per file. Alt text for an image follows `#`: `--attach './login.png#Login error state'`. An older gh may lack the flag; `gh <command> --help` shows whether it is there.
- A reference in the body to an attached file, such as `![before](./before.png)` or a standalone `![](./after.mp4)`, is rewritten to the uploaded URL; attached files the body does not reference are appended. Video renders as a player and takes no alt text. Pass the body with `--body-file`.
- CLI attachments need push access to the target repository. Without it, upload through the web editor (dragging a file in uploads it immediately; in an automated browser, unhide the comment box's `<input type="file">` to upload, copy the resulting `user-attachments/assets` URLs from the textarea, and clear the draft without submitting) or hand over the files and the prepared text.
- When some attachments fail, `create` and `edit` still create or update the item with the files that succeeded, print its URL and exit non-zero. Before retrying, read the item (the printed URL, `gh pr view`, `gh issue view`) and attach only the missing files with the matching `edit` command, so no duplicate item is created.
