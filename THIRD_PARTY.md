# Code and ideas from others

## turbo-browser-mcp

https://github.com/Tthanh2k6/turbo-browser-mcp

`scripts/requests.cjs` uses its idea of guarding writes at the network, and its site key.
`scripts/gate.cjs` follows its idea of checking results and refusing double sends.

    MIT License

    Copyright (c) 2026 Trung Thanh Tran

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.

## browser-use-permission-layer

https://github.com/49Agents/browser-use-permission-layer

`scripts/proxy.cjs` follows its pattern of a proxy that asks through the client and falls back to a
queue. Released into the public domain under the Unlicense.

## Playwright and Playwright MCP

https://github.com/microsoft/playwright-mcp

Used as a dependency, not copied. Apache License 2.0, Copyright (c) Microsoft Corporation.

## browser-stealth

`src/stealth/` is an unmodified copy of the standalone browser-stealth module, version 1.1.0, by the
author of this project. It starts the browser and solves CAPTCHAs in automation mode. Its packages are
optional and installed separately, not copies: `playwright-extra`, `puppeteer-extra-plugin-stealth` and `axios`, all MIT, and
`playwright`, Apache License 2.0. Change the standalone module and copy it again. Do not edit it here.
