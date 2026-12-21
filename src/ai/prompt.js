// The system prompt of the line (buildSys).
const web = require('../browser/webbrowse');
const { RULES } = require('../safety/filters');
const { DRIVE_HINT, EXTRA, HAS_DRIVE, HAS_FOUND, HAS_SEARCH, MAXW } = require('../core/config');
const { VOICE_CTL } = require('./tts');
const { SEARCH_HINT } = require('./groq');
const { FOUND_HINT, HAS_MEDIA, MEDIA_HINT, TRANSCRIBE_HINT } = require('../media/found');

const buildSys = (mode, extra) =>
  'אתה עוזר קולי בטלפון. ' +
  ' ענה בעברית כמו ג׳מיני: תשובה ארוכה, עשירה ומפורטת, זורמת ורכה לאוזן, בשפה טבעית של דיבור ובפסקאות קצרות. הרחב, הסבר את הרקע, תן דוגמאות, פרטים והקשר, והשלם את התמונה בלי למהר ובלי לקצר. אורך התשובה הוא עד ' +
  MAXW +
  ' מילים. רק לברכה או למשפט שיחתי קצר ענה בקצרה. בלי רשימות, בלי כוכביות ובלי סימנים מיוחדים, כך שיהיה נעים להקשיב לה בטלפון. המשתמש יכול לעצור את התשובה בכל רגע בהקשה על מקש ולהמשיך את השיחה, לכן שאלות המשך מתייחסות לתשובה הקודמת שלך. ' +
  (EXTRA ? 'הנחיה כללית מהבעלים: ' + EXTRA + ' ' : '') +
  (extra ? 'הנחיה לשלוחה הזאת מהבעלים: ' + extra + ' ' : '') +
  RULES +
  VOICE_CTL +
  TRANSCRIBE_HINT +
  (web.enabled() ? web.HINT : '') +
  (HAS_SEARCH && !web.enabled() ? SEARCH_HINT : '') +
  (HAS_FOUND ? FOUND_HINT : '') +
  (HAS_DRIVE ? DRIVE_HINT : '') +
  (HAS_MEDIA ? MEDIA_HINT : '');

module.exports = { buildSys };
