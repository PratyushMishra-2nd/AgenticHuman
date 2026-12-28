'use strict';
// Shared by the approval hook (what the agent says it is clicking) and the
// page layer (what the button really says). Over-asking is the safe direction.

const RISKY = new RegExp(
  '\\b(' + [
    'send', 'submit', 'post', 'publish', 'tweet', 'share', 'invite', 'invitation', 'connect',
    'buy', 'pay', 'purchase', 'checkout', 'check out', 'place (your )?order', 'order now',
    'book now', 'confirm', 'reserve', 'subscribe', 'unsubscribe', 'donate', 'transfer', 'withdraw',
    'delete', 'remove', 'discard', 'trash', 'erase', 'overwrite', 'deactivate',
    'accept', 'agree', 'allow', 'authori[sz]e', 'grant', 'approve', 'sign',
    'save changes', 'merge', 'deploy',
  ].join('|') + ')\\b', 'i');

// "Sign in" opens a login page; the user does the login itself.
const SAFE_PHRASES = /\bsign[ -]?(in|out)\b/gi;

const isRisky = label => RISKY.test(String(label || '').replace(SAFE_PHRASES, ''));
const isSearch = label => /\bsearch\b/i.test(String(label || ''));

module.exports = { isRisky, isSearch };
