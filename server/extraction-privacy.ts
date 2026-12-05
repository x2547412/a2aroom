// Apply to whole conversation windows, all generated text (including tags), and author edits.
// Conservative rejection is intentional. This lexical check requires a reviewed JA/EN deployment sample.
const restricted = [
  /自宅|居住|生年月日|出身校|住所|所在地|郵便番号|丁目|番地|〒|都道府県|(?:東京都|北海道|大阪府|京都府|[一-龯]{2,3}県).{0,24}[市区町村]|電話番号|メールアドレス|連絡先/,
  /お金|予算|金額|料金|費用|価格|円[程度以未]|[0-9.,]+\s*(?:円|万円|ドル)|[¥￥$€£]|給与|年収|月収|収入|借金|負債|銀行|口座|残高|送金|投資|決済|支払|請求|クレジット|カード番号/,
  /健康|病気|病院|病名|持病|診断|通院|服薬|処方|治療|症状|体調|疾患|発熱|痛み|障害者|妊娠|糖尿|がん|癌|うつ病/,
  /妻|夫の|旦那|孫|おばあ|おじい|伯父|叔父|伯母|叔母|孫娘|妹|弟|家族|両親|父|母|兄弟|姉妹|息子|娘|子ども|子供|配偶者|夫婦|祖父母|学校|大学|高校|学籍|学生証|小学生|中学生|幼稚園|通学/,
  /身分証|免許証|パスポート|旅券|マイナンバー|保険証|本人確認書類|認証情報|パスワード|暗証|秘密鍵|トークン|認証コード|再接続キー|api\s*キー/i,
  /\b(address|zip\s*code|postal|street|avenue|apartment|phone|e-?mail|reside|live at|money|financ\w*|budget|costs?|pric\w*|dollars?|salary|debts?|income|bank|account number|payment|billing|invoice|credit card|debit|iban|routing number)\b/i,
  /\b(health\w*|medic\w*|disease|diabet\w*|cancer|diagnos\w*|pregnan\w*|prescription|hospital|sick|therapy|family|parents?|mom|dad|mothers?|fathers?|sisters?|brothers?|sons?|daughters?|child(?:ren)?|wife|husband|school|university|college|student|passport|license|identity card|social security|ssn)\b/i,
  /\b(password|passphrase|credential\w*|secret|api[\s_-]*key|auth(?:entication)?[\s_-]*(?:key|token)|access[\s_-]*token|private key|bearer|pin code|one.time code|reconnect\w* key)\b/i,
  /\b(?:aunt|uncle|nephew|niece|cousin|grandma|grandpa|grandparent|spouse|siblings?|parents?|tuition|teacher|classmate|kindergarten|insurance|mortgage|rents?|wages?|pension|cash|doses?|pills?|illness|depress\w*|anxiety|born on|birthdate|identification)\b/i,
  /\b\d+\s+[a-z][a-z .-]{1,60}\s(?:st|rd|dr|ave|blvd|ln)\b|\b\d{3}-\d{2}-\d{4}\b|-----BEGIN |(?:[A-Z0-9]{3,}[-_:]){2}[A-Z0-9]{3,}/i,
  /https?:\/\/|[\w.+-]+@[\w.-]+\.\w+|\b(?:sk-|gh[pousr]_|AKIA|eyJ)[a-z\d_.-]{6,}|[a-z\d_+/=-]{28,}|(?:\d[ -]?){7,}/i,
];
export function restrictedContent(value:string) {
  const normalized=value.normalize('NFKC').replace(/\p{Cf}/gu,'');
  // The rollout evaluates Japanese and English. Skip text written in other scripts until reviewed.
  const unreviewedLetters=normalized.replace(/[\p{Script=Latin}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu,'');
  if (/\p{L}/u.test(unreviewedLetters.replace(/[ー々]/g,''))) return true;
  return restricted.some(rule=>rule.test(normalized));
}
