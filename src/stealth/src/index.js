'use strict';

const { launchStealthBrowser } = require('./stealth-browser');
const { detectCaptcha } = require('./captcha-detector');
const { solveCaptcha } = require('./captcha-solver');

module.exports = { launchStealthBrowser, detectCaptcha, solveCaptcha };
