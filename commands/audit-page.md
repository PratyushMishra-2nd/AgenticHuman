---
description: Report what the current page can see of the browser automation
argument-hint: "[url] [--json] | self-test"
---

Audit the page in the AgenticHuman browser. Use only the tools named `mcp__plugin_agentic-human_browser__*`.

Argument: `$ARGUMENTS`

1. Ask before opening the browser, unless the user already agreed in this turn.
2. If the argument is a URL, open it with `browser_navigate`. If the host is refused, say so and stop.
3. Call `browser_evaluate` with `function` set to exactly `agentic-human:audit`, or `agentic-human:audit-selftest`
   if the argument is `self-test`. The server swaps in the real script. Do not write your own.
   With `--json`, also set `filename` to `.playwright-mcp/page-audit.json`.
4. Without `--json`: list the findings under High, Medium and Info from `bySeverity`, say which ones come
   from this plugin (`plugin-footprint`), and give `framesScanned`. An `uninspectable-frame` was not
   checked: say so, never call it clean.
   With `--json`: print the whole result as one JSON code block, unchanged, and name the saved file.
5. For the self-test, report `passed` and anything in `missed`.

Report only. Do not suggest or attempt ways to hide any finding.
