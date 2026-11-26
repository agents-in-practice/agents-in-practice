# Why keep an agent browser running?

A temporary headless profile starts in a known clean state. For a repeating review behind sign-in, it also sends the operator back through account selection and authentication each session. Connecting directly to the personal browser reuses authentication, but gives automation access to unrelated tabs and accounts.

The dedicated profile keeps only the state the operator deliberately establishes for agent tasks. Start Chrome with a non-default data directory and attach the MCP server to its loopback endpoint. The example manifests point both harnesses at port 9222. Closing the last task tab and retaining the directory makes the next session reusable. Use a fresh profile instead when the test is specifically about first-run behavior. [Chrome's debugging-profile guidance](https://developer.chrome.com/blog/remote-debugging-port)

Multiple workers connected to this browser can see the same pages. Each opens its own tab, stores its page identifier, operates on that page and closes it when done. This convention prevents accidental interference. It is not an access boundary between mutually untrusted clients. Give those clients separate browsers and profiles. Verify the selected page before a consequential action. [Launch commands and MCP configuration](../layers/2-machine/chrome-devtools/)
