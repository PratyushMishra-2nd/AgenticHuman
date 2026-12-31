'use strict';
// Decides from a label what an action might do. Used on what the agent says and
// on what the page really shows. Over-asking is the safe direction. Labels are
// only the first check: the write guard looks at what is actually sent.

const WORDS = {
  payment: ['buy', 'pay', 'payment', 'purchase', 'checkout', 'check out', 'place (?:your |the )?order', 'order now',
    'complete (?:your |the )?order', 'complete purchase', 'donate', 'transfer', 'withdraw', 'subscribe', 'start (?:free )?trial',
    'upgrade', 'book', 'book now', 'reserve', 'comprar', 'pagar', 'acheter', 'payer', 'kaufen', 'bezahlen', 'bestellen',
    'acquista', 'paga', 'купить', 'оплатить', 'खरीदें', 'भुगतान(?: करें)?'],
  destructive: ['delete', 'remove', 'discard', 'trash', 'erase', 'overwrite', 'deactivate', 'close (?:my |your )?account',
    'cancel (?:my |your )?(?:subscription|plan|membership|order|booking)', 'unsubscribe', 'revoke', 'reset', 'archive', 'terminate',
    'eliminar', 'borrar', 'supprimer', 'löschen', 'excluir', 'elimina', 'удалить', 'हटाएं', 'मिटाएं'],
  message: ['send', 'message', 'reply', 'reply all', 'forward', 'submit', 'post', 'publish', 'tweet', 'share', 'invite', 'invitation',
    'connect', 'enviar', 'publicar', 'responder', 'envoyer', 'publier', 'senden', 'absenden', 'antworten', 'invia', 'pubblica',
    'отправить', 'भेजें', 'साझा करें'],
  commit: ['confirm', 'accept', 'agree', 'allow', 'authori[sz]e', 'grant', 'approve', 'sign', 'save changes', 'merge', 'deploy',
    'ship it', 'release', 'confirmar', 'aceptar', 'aceitar', 'confirmer', 'accepter', 'bestätigen', 'akzeptieren', 'conferma',
    'accetta', 'подтвердить', 'принять', 'स्वीकार(?: करें)?', 'पुष्टि(?: करें)?'],
};
// Written without spaces between words, so no word edges to look for.
const UNSPACED = {
  payment: ['购买', '支付', '付款', '下单', '購入', '支払', '注文する', '결제', '구매'],
  destructive: ['删除', '刪除', '削除', '삭제'],
  message: ['发送', '發送', '提交', '发布', '送信', '投稿', '보내기', '전송'],
  commit: ['确认', '同意', '確認', '承認', '확인', '동의'],
};
const EDGE = '[\\p{L}\\p{N}\\p{M}]';
const MATCHERS = Object.entries(WORDS).map(([kind, words]) => [kind,
  new RegExp(`(?<!${EDGE})(?:${words.join('|')})(?!${EDGE})|${UNSPACED[kind].join('|')}`, 'iu')]);

const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF]/g;
// Cyrillic and Greek letters that look like Latin ones.
const LOOKALIKE = Object.fromEntries(Array.from('аеорсухіјѕԁһӏԛԝАВЕКМНОРСТУХІЈЅαορνικτυΑΒΕΖΗΙΚΜΝΟΡΤΥΧ')
  .map((c, i) => [c, 'aeopcyxijsdhlqwABEKMHOPCTYXIJSaopvikt' .concat('uABEZHIKMNOPTYX')[i]]));

const clean = label => String(label ?? '').normalize('NFKC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
const fold = label => Array.from(clean(label), c => LOOKALIKE[c] || c).join('');

// "Sign in" opens a login page; the user does the login itself.
const SAFE_PHRASES = /\b(?:sign|log)[ -]?(?:in|out)\b/gi;
// "Sent messages" and "Order history" are places, not actions.
const PLACES = /^(?:messages?|payments?|posts?|invitations?|books?|releases?)$/i;

/** payment, destructive, message, commit, or null. */
function riskOf(label) {
  for (const text of new Set([clean(label), fold(label)])) {
    if (PLACES.test(text)) continue;
    const hit = MATCHERS.find(([, re]) => re.test(text.replace(SAFE_PHRASES, '')));
    if (hit) return hit[0];
  }
  return null;
}
const isRisky = label => riskOf(label) !== null;

// Buttons that commit to something without saying what.
const VAGUE = /^(?:ok(?:ay)?|yes|continue|proceed|next|done|finish|complete|go|got it|save|apply|update|proceed to .*|continue to .*)$/i;
const isVague = label => VAGUE.test(fold(label));

const isSearch = label => /\bsearch\b/i.test(clean(label));

/** Same text once case, spacing and invisible characters are ignored. */
const sameLabel = (a, b) => fold(a).toLowerCase() === fold(b).toLowerCase();

const SUBMIT = /^(?:Enter|NumpadEnter|Return|\r|\n|\r\n)$/i;
/** One spelling per key. Playwright also accepts "\r" and "\n" for Enter. */
function normalizeKey(key) {
  const raw = String(key ?? '');
  if (raw === '+' || raw === '') return raw;
  const parts = raw.endsWith('++') ? [...raw.slice(0, -2).split('+'), '+'] : raw.split('+');
  const last = parts.pop();
  const name = SUBMIT.test(last) ? 'Enter' : last === ' ' ? 'Space' : last;
  return [...parts, name].join('+');
}
const isSubmitKey = key => /(?:^|\+)Enter$/.test(normalizeKey(key));

module.exports = { riskOf, isRisky, isVague, isSearch, clean, fold, sameLabel, normalizeKey, isSubmitKey };
