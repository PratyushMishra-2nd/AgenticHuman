'use strict';
// Playwright MCP with a browser from src/stealth. The proxy starts this file instead of
// Playwright MCP's own cli.js when automationMode is on. It takes the same options, and
// loads the same page layer, so the gate is in front of every action here too.
const { createRequire } = require('module');
const { Policy, automation } = require('./policy.cjs');
const { loadStealth, MISSING } = require('./captcha.cjs');

/** { browser, context, page } from the stealth launcher, with the user's settings. */
function launchBrowser({ policy = new Policy(), launch = loadStealth().launchStealthBrowser } = {}) {
  const { headless, proxy } = automation(policy.rules, policy.env);
  return launch({ stealth: true, headless, proxy });
}

async function main(argv) {
  const fromMcp = createRequire(require.resolve('@playwright/mcp/package.json'));
  const { tools } = fromMcp('playwright-core/lib/coreBundle');
  const { program, StdioServerTransport } = fromMcp('playwright-core/lib/utilsBundle');
  loadStealth(); // a missing package should show now, not at the first click

  tools.decorateMCPCommand(program, require('../package.json').version);
  program.action(async options => {
    const config = await tools.resolveCLIConfigForMCP(options, process.env);
    // A proxy that is quietly ignored would show the user's own address.
    if (config.browser.launchOptions?.proxy) throw new Error('In automation mode, set "proxy" in config.json instead of --proxy-server.');
    let browser = null;
    const server = await tools.createConnection({ ...config, browser: { initPage: config.browser.initPage } }, async () => {
      const launched = await launchBrowser();
      browser = launched.browser;
      return launched.context;
    });
    const end = async () => {
      await browser?.close().catch(() => {});
      process.exit(0);
    };
    process.stdin.on('end', end);
    process.on('SIGTERM', end);
    await server.connect(new StdioServerTransport());
  });
  await program.parseAsync(argv);
}

if (require.main === module) main(process.argv).catch(e => {
  process.stderr.write(`AgenticHuman: automation mode could not start: ${e.code === 'MODULE_NOT_FOUND' ? MISSING : e.message.split('\n')[0]}\n`);
  process.exit(1);
});
module.exports = { launchBrowser };
