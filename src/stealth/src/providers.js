'use strict';

const axios = require('axios');

const REQUEST_TIMEOUT_MS = 30000;
const MAX_POLL_FAILURES = 3;

// Task names follow each provider's docs. hCaptcha is no longer listed in any of them.
const PROVIDERS = {
  '2captcha': { baseUrl: 'https://2captcha.com' },
  capsolver: {
    baseUrl: 'https://api.capsolver.com',
    recaptcha: 'ReCaptchaV2TaskProxyLess',
    hcaptcha: 'HCaptchaTaskProxyLess',
    turnstile: 'AntiTurnstileTaskProxyLess',
  },
  anticaptcha: {
    baseUrl: 'https://api.anti-captcha.com',
    recaptcha: 'RecaptchaV2TaskProxyless',
    hcaptcha: 'HCaptchaTaskProxyless',
    turnstile: 'TurnstileTaskProxyless',
  },
};

class SolverError extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(config, deadline) {
  const remaining = Math.max(1, deadline - Date.now()); // axios treats 0 as "no timeout"
  const { data } = await axios({ ...config, timeout: Math.min(remaining, REQUEST_TIMEOUT_MS) });
  return data;
}

/** 2Captcha's in.php / res.php protocol. */
function twoCaptcha({ baseUrl, apiKey, type, siteKey, url, deadline }) {
  const params = { key: apiKey, json: '1' };
  const keyed = {
    recaptcha: { method: 'userrecaptcha', googlekey: siteKey },
    'recaptcha-invisible': { method: 'userrecaptcha', googlekey: siteKey, invisible: '1' },
    hcaptcha: { method: 'hcaptcha', sitekey: siteKey },
    turnstile: { method: 'turnstile', sitekey: siteKey },
  }[type];

  return {
    async submit() {
      const body = new URLSearchParams({ ...params, ...keyed, pageurl: url });
      const data = await request({ method: 'post', url: `${baseUrl}/in.php`, data: body }, deadline);
      if (data.status !== 1) throw new SolverError(data.request || 'provider-error');
      return data.request;
    },
    async poll(id) {
      const query = { ...params, action: 'get', id };
      const data = await request({ method: 'get', url: `${baseUrl}/res.php`, params: query }, deadline);
      if (data.status === 1) return data.request;
      if (data.request === 'CAPCHA_NOT_READY') return null; // the provider's spelling
      throw new SolverError(data.request || 'provider-error');
    },
  };
}

/** The createTask / getTaskResult protocol used by CapSolver and Anti-Captcha. */
function taskApi({ baseUrl, apiKey, type, siteKey, url, deadline, tasks }) {
  const invisible = type === 'recaptcha-invisible';
  const task = { type: tasks[invisible ? 'recaptcha' : type], websiteURL: url, websiteKey: siteKey };
  if (invisible) task.isInvisible = true;

  const call = async (path, body) => {
    const data = await request(
      { method: 'post', url: `${baseUrl}/${path}`, data: { clientKey: apiKey, ...body } },
      deadline,
    );
    if (data.errorId) throw new SolverError(data.errorCode || 'provider-error');
    return data;
  };

  return {
    submit: async () => (await call('createTask', { task })).taskId,
    async poll(taskId) {
      const data = await call('getTaskResult', { taskId });
      if (data.status !== 'ready') return null;
      const token = data.solution?.gRecaptchaResponse || data.solution?.token;
      if (!token) throw new SolverError('empty-solution');
      return token;
    },
  };
}

// Network errors and 5xx answers are worth another poll; provider verdicts are not.
const isTransient = (err) => err.isAxiosError && (!err.response || err.response.status >= 500);

/** Submits one task and polls until a token arrives or the deadline passes. */
async function requestToken({ provider, baseUrl, pollIntervalMs, deadline, ...job }) {
  const tasks = PROVIDERS[provider];
  const options = { ...job, deadline, tasks, baseUrl: baseUrl || tasks.baseUrl };
  const api = provider === '2captcha' ? twoCaptcha(options) : taskApi(options);

  // Submitting is never retried: a lost reply could mean a second paid task.
  const id = await api.submit();
  let failures = 0;
  for (;;) {
    const wait = Math.min(Math.max(pollIntervalMs, 10), deadline - Date.now());
    if (wait > 0) await sleep(wait);
    if (Date.now() >= deadline) throw new SolverError('timeout');
    try {
      const token = await api.poll(id);
      if (token) return token;
      failures = 0;
    } catch (err) {
      failures += 1;
      if (!isTransient(err) || failures >= MAX_POLL_FAILURES) throw err;
    }
  }
}

module.exports = { PROVIDERS, SolverError, requestToken };
