// Personal tool registry (after the PIN): declarations, status words, personalCall, health checks.
const { isBudget } = require('../core/util');
const { DRIVE_API, HAS_GOOGLE, HAS_PERSONAL, PERSONAL_ON, PERSONAL_PHONES, PERSONAL_PIN } = require('../core/config');
const { problemLog, withHint } = require('../core/diagnostics');
const { NUM, OBJ, STR } = require('../ai/schema');
const { announce } = require('../core/status');
const { driveToken } = require('./drive');
const { GMAIL_API, MAIL_CONTACTS, confirmActionTool, gJson, googleCoreState, summarizeText } = require('./core');
const agentTasks = require('./agent-tasks');
const { GC, GX } = require('./services');
const {
  driveCreateTool,
  driveDeleteTool,
  driveMoveTool,
  drivePlayTool,
  driveReadTool,
  driveRenameTool,
  driveSaveAttachmentTool,
  driveSearchTool,
  driveShareTool,
  gmailAttachmentPlayTool
} = require('./drive-tools');
const {
  gmailAttachmentTool,
  gmailDeleteTool,
  gmailLabelsTool,
  gmailModifyTool,
  gmailReadTool,
  gmailSearchTool,
  gmailSummarizeTool,
  mailDraftTool,
  mailForwardTool,
  mailSaveDraftTool,
  mailSendTool
} = require('./gmail-tools');
const { SHEET_ID, sheetApi } = require('./sheets');

// ---- stage 2: "מחפש ב..." before every search ----
const SEARCH_SAY_ON =
  String(process.env.SEARCH_SAY || '')
    .trim()
    .toLowerCase() !== 'off';
const SEARCH_SAY_MAX = Math.min(200, Math.max(15, parseInt(process.env.SEARCH_SAY_MAX, 10) || 60));
const GMAIL_OPS = [
  [/\bis:unread\b/g, ' שלא נקראו '],
  [/\bis:starred\b/g, ' עם כוכב '],
  [/\bnewer_than:(\d+)d\b/g, ' מ-$1 הימים האחרונים '],
  [/\bhas:attachment\b/g, ' עם קובץ מצורף '],
  [/\bin:inbox\b/g, ' בדואר הנכנס '],
  [/\bfrom:/g, ' מאת '],
  [/\bto:/g, ' אל '],
  [/\bsubject:/g, ' נושא '],
  [/\blabel:/g, ' תווית '],
  [/\bin:(\w+)\b/g, ' ב$1 ']
];
// the words that are said: no special characters, no addresses, shortened at a word boundary
function speakQuery(q, gmail) {
  let t = String(q || '');
  if (gmail) for (const [re, to] of GMAIL_OPS) t = t.replace(re, to);
  t = t
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(\p{L})['’‘`׳](?=\p{L})/gu, '$1׳')
    .replace(/[^\p{L}\p{N}\s׳]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > SEARCH_SAY_MAX) {
    t = t.slice(0, SEARCH_SAY_MAX);
    const i = t.lastIndexOf(' ');
    if (i > 15) t = t.slice(0, i);
  }
  return t;
}
const searchSay = (where, q, gmail) => (SEARCH_SAY_ON ? ('מחפש ' + where + ' ' + speakQuery(q, gmail)).trim() : '');
function statusFor(name, args) {
  if (name === 'gmail_search')
    return args.query ? searchSay('במייל', args.query, true) : SEARCH_SAY_ON ? 'מביא את המיילים האחרונים' : '';
  if (name === 'drive_search') return searchSay('בדרייב', args.query || '');
  if (name === 'gchat_spaces')
    return args.query ? searchSay('צאט', args.query) : SEARCH_SAY_ON ? 'מביא את הצאטים האחרונים' : '';
  if (name === 'gchat_search') return searchSay('בצאטים', args.query || '');
  if (name === 'gchat_react')
    return args.remove === true
      ? 'מסיר תגובה'
      : !args.emoji || /^(like|thumbsup|👍)$/i.test(String(args.emoji).trim())
        ? 'נותן לייק'
        : 'מוסיף תגובה';
  return PERSONAL_STATUS[name];
}
const PERSONAL_DECLS = [
  {
    name: 'drive_search',
    description:
      "Search the files of the user's Google Drive by name or content. Call ONLY when the user asked to find or open a file. Returns a numbered list.",
    parameters: OBJ({
      query: STR('Words to look for, empty for the most recently changed files'),
      kind: STR('Optional: audio, video, image, pdf, document or spreadsheet')
    })
  },
  {
    name: 'drive_read',
    description:
      'Read or summarize a text file, a Google document, an image or a PDF from the last drive_search. Call ONLY when the user asked.',
    parameters: OBJ(
      { number: NUM('The number of the file in the list'), question: STR('Optional: a question about the file') },
      ['number']
    )
  },
  {
    name: 'drive_play',
    description:
      'Play an audio or video file from the last drive_search to the caller. Call ONLY when the user asked to play it.',
    parameters: OBJ({ number: NUM('The number of the file in the list') }, ['number'])
  },
  {
    name: 'gmail_search',
    description:
      "Search the user's Gmail with Gmail search syntax (from:, subject:, is:unread, newer_than:2d). Empty query returns the latest mails of the inbox. Returns a numbered list.",
    parameters: OBJ({ query: STR('Gmail search query') })
  },
  {
    name: 'gmail_read',
    description: 'Read one mail from the last gmail_search. Returns its text and a list of attachments.',
    parameters: OBJ({ number: NUM('The number of the mail in the list') }, ['number'])
  },
  {
    name: 'gmail_attachment',
    description: 'Describe or summarize an image, a PDF or a text attachment of a mail that was read with gmail_read.',
    parameters: OBJ(
      {
        number: NUM('The number of the mail'),
        attachment: NUM('The number of the attachment'),
        question: STR('Optional: a question about it')
      },
      ['number', 'attachment']
    )
  },
  {
    name: 'mail_draft',
    description:
      'Prepare a draft of a new mail or of a reply. It does NOT send. For a reply pass reply_to (the number of the mail). For a new mail pass to (an email address or the name of a contact), subject and body.',
    parameters: OBJ(
      {
        reply_to: NUM('The number of the mail to answer, from the last gmail_search'),
        to: STR('Email address or the name of a contact (new mail only)'),
        subject: STR('Subject (new mail only)'),
        body: STR('The text of the mail, as the user dictated it')
      },
      ['body']
    )
  },
  {
    name: 'mail_send',
    description:
      'Send the draft that was prepared with mail_draft. Call ONLY after the draft was read to the user and the user said yes in a later turn.',
    parameters: OBJ(
      { confirmed_by_user: { type: 'BOOLEAN', description: 'true only if the user explicitly confirmed' } },
      ['confirmed_by_user']
    )
  }
];
const PERSONAL_NAMES = new Set(PERSONAL_DECLS.map(d => d.name));
const PERSONAL_STATUS = {
  drive_search: 'מחפש בדרייב',
  drive_read: 'קורא קובץ מהדרייב',
  drive_play: 'מביא קובץ מהדרייב',
  gmail_search: 'מחפש במייל',
  gmail_read: 'קורא מייל',
  gmail_attachment: 'בודק את הקובץ המצורף',
  mail_draft: 'מכין טיוטה',
  mail_send: 'שולח מייל'
};
const PERSONAL_DECLS_2 = [
  {
    name: 'gmail_modify',
    description:
      'Change a mail from the last gmail_search: mark_read, mark_unread, archive, unarchive, star, unstar, spam, not_spam, label_add, label_remove. Call ONLY when the user asked.',
    parameters: OBJ(
      {
        number: NUM('The number of the mail'),
        action: STR('One of the actions above'),
        label: STR('Label name (label_add / label_remove only)'),
        thread: { type: 'BOOLEAN', description: 'true to apply to the whole thread' }
      },
      ['number', 'action']
    )
  },
  { name: 'gmail_labels', description: 'List the labels that the user created in Gmail.', parameters: OBJ({}) },
  {
    name: 'gmail_summarize',
    description:
      'Summarize one mail (scope mail), its whole thread (scope thread) or the latest listed mails (scope recent) from the last gmail_search.',
    parameters: OBJ({
      scope: STR('mail, thread or recent'),
      number: NUM('The number of the mail (not needed for recent)')
    })
  },
  {
    name: 'gmail_delete',
    description:
      'Move a mail (or its thread) to the trash. SENSITIVE: returns confirmation_required, then call confirm_action only after the user said yes in a later turn.',
    parameters: OBJ(
      { number: NUM('The number of the mail'), thread: { type: 'BOOLEAN', description: 'true for the whole thread' } },
      ['number']
    )
  },
  {
    name: 'mail_forward',
    description:
      'Prepare a draft that forwards a mail to someone. It does NOT send; send with mail_send after the user confirmed.',
    parameters: OBJ(
      {
        number: NUM('The number of the mail'),
        to: STR('Email address or the name of a contact'),
        note: STR('Optional text before the forwarded mail')
      },
      ['number', 'to']
    )
  },
  {
    name: 'mail_save_draft',
    description: 'Save the last prepared draft in the Drafts of Gmail without sending it.',
    parameters: OBJ({})
  },
  {
    name: 'gmail_attachment_play',
    description: 'Play an audio or video attachment of a mail that was read with gmail_read to the caller.',
    parameters: OBJ({ number: NUM('The number of the mail'), attachment: NUM('The number of the attachment') }, [
      'number',
      'attachment'
    ])
  },
  {
    name: 'drive_create',
    description:
      'Create a folder, a Google document, a Google sheet or a text file in the Drive. For doc or text pass the content.',
    parameters: OBJ(
      {
        kind: STR('folder, doc, sheet or text'),
        name: STR('Name'),
        content: STR('Text content (doc or text)'),
        parent: NUM('Optional: number of a folder from the last drive_search with kind folder'),
        parent_name: STR('Optional: name of the target folder')
      },
      ['kind', 'name']
    )
  },
  {
    name: 'drive_rename',
    description: 'Rename a file from the last drive_search.',
    parameters: OBJ({ number: NUM('The number of the file'), new_name: STR('The new name') }, ['number', 'new_name'])
  },
  {
    name: 'drive_move',
    description: 'Move a file from the last drive_search to a folder.',
    parameters: OBJ(
      {
        number: NUM('The number of the file'),
        to_folder: NUM('Number of a folder in the same list'),
        to_folder_name: STR('Or the name of the target folder')
      },
      ['number']
    )
  },
  {
    name: 'drive_delete',
    description:
      'Move a file to the Drive trash. SENSITIVE: returns confirmation_required, then call confirm_action only after the user said yes in a later turn.',
    parameters: OBJ({ number: NUM('The number of the file') }, ['number'])
  },
  {
    name: 'drive_share',
    description:
      'Share a file with a person by email or contact name. SENSITIVE: returns confirmation_required, then call confirm_action only after the user said yes in a later turn.',
    parameters: OBJ(
      {
        number: NUM('The number of the file'),
        to: STR('Email address or the name of a contact'),
        role: STR('reader, commenter or writer (default reader)')
      },
      ['number', 'to']
    )
  },
  {
    name: 'drive_save_attachment',
    description: 'Save an attachment of a mail that was read with gmail_read into the Drive.',
    parameters: OBJ(
      {
        number: NUM('The number of the mail'),
        attachment: NUM('The number of the attachment'),
        parent: NUM('Optional folder number from the last drive_search with kind folder'),
        parent_name: STR('Optional folder name')
      },
      ['number', 'attachment']
    )
  },
  {
    name: 'confirm_action',
    description:
      'Run the sensitive action (delete or share) that waits for confirmation. Call ONLY in the turn after the user explicitly said yes.',
    parameters: OBJ(
      { confirmed_by_user: { type: 'BOOLEAN', description: 'true only if the user explicitly confirmed' } },
      ['confirmed_by_user']
    )
  }
];
PERSONAL_DECLS.push(...PERSONAL_DECLS_2);
PERSONAL_DECLS_2.forEach(d => PERSONAL_NAMES.add(d.name));
const AGENT_TASK_DECLS = [
  {
    name: 'agent_task_create',
    description: 'Schedule a durable background task that runs after the phone call ends. Use kind reminder for a one-time reminder email, daily_news for a recurring daily Hebrew news digest email, or phone_call for a scheduled outbound call through Yemot. run_at must be a future ISO-8601 date/time including timezone offset. For phone_call, collect the exact Israeli recipient phone number and exact message, read both back to the caller, ask for explicit confirmation, and create the task only in a later turn after the caller clearly says yes. Never set confirmed_by_user=true before that explicit confirmation.',
    parameters: OBJ({
      kind: STR('reminder, daily_news or phone_call'),
      title: STR('Short task title'),
      run_at: STR('Future ISO-8601 date/time with timezone offset'),
      notes: STR('Optional reminder details'),
      email: STR('Optional destination email; defaults to the signed-in Gmail address for email tasks'),
      phone: STR('Israeli local-format recipient number for phone_call, for example 0501234567'),
      message: STR('Exact text to be read aloud during the outbound phone call'),
      confirmed_by_user: { type: 'BOOLEAN', description: 'True only in a later turn after the user explicitly confirmed the exact phone number and exact message' }
    }, ['kind','run_at'])
  },
  { name: 'agent_task_list', description: 'List the user’s scheduled, running, completed and review-needed background agent tasks.', parameters: OBJ({}) },
  { name: 'agent_task_cancel', description: 'Cancel a scheduled background task by its exact id from agent_task_list. A phone call already submitted to Yemot cannot be reliably recalled here; check its campaign status first.', parameters: OBJ({ id: STR('Exact task id') }, ['id']) }
];
PERSONAL_DECLS.push(...AGENT_TASK_DECLS);
AGENT_TASK_DECLS.forEach(d => PERSONAL_NAMES.add(d.name));
Object.assign(PERSONAL_STATUS, { agent_task_create: 'שומר משימה לביצוע ברקע', agent_task_list: 'בודק משימות מתוזמנות', agent_task_cancel: 'מבטל משימה' });
// sensitive tools announce nothing before the confirmation (no status)
Object.assign(PERSONAL_STATUS, {
  gmail_modify: 'מעדכן מייל',
  gmail_labels: 'בודק תוויות',
  gmail_summarize: 'מסכם',
  mail_forward: 'מכין טיוטה להעברה',
  mail_save_draft: 'שומר טיוטה',
  gmail_attachment_play: 'מביא את הקובץ המצורף',
  drive_create: 'יוצר בדרייב',
  drive_rename: 'משנה שם',
  drive_move: 'מעביר בדרייב',
  drive_save_attachment: 'שומר בדרייב',
  confirm_action: 'מבצע'
});
const PERSONAL_HINT2 =
  ' כלים נוספים: gmail_modify לשינוי מייל מהרשימה (סימון כנקרא או כלא נקרא, ארכיון, כוכב, ספאם, תוויות, ובשדה thread=true לכל השרשור), gmail_labels להצגת התוויות, gmail_summarize לסיכום מייל, שרשור או המיילים האחרונים ברשימה, gmail_delete להעברת מייל לפח, mail_forward להעברת מייל לנמען (מכין טיוטה כמו mail_draft ונשלח רק באמצעות mail_send אחרי אישור), mail_save_draft לשמירת הטיוטה האחרונה בטיוטות של ג׳ימייל בלי לשלוח, gmail_attachment_play להשמעת קובץ שמע או וידאו שמצורף למייל, drive_create ליצירת תיקייה, מסמך, גיליון או קובץ טקסט, drive_rename לשינוי שם, drive_move להעברה לתיקייה, drive_delete להעברה לפח, drive_share לשיתוף עם כתובת מייל או איש קשר, drive_save_attachment לשמירת קובץ מצורף בדרייב. לחיפוש תיקיות הפעל drive_search עם kind=folder, ולחיפוש בתוך תיקייה העבר את מספרה בשדה parent. מחיקה ושיתוף הם פעולות רגישות: הכלי מחזיר confirmation_required. אמור למשתמש במשפט אחד מה יבוצע ושאל אם לאשר, והפעל את confirm_action רק בתשובה הבאה של המשתמש ורק אחרי שאמר במפורש כן או אישר. אם כלי מחזיר tell_user, אמור זאת למשתמש בקצרה. בנוסף, יש כלי משימות רקע: agent_task_create לשמירת תזכורת חד-פעמית במייל (kind=reminder), סיכום חדשות יומי חוזר במייל (kind=daily_news), או שיחת טלפון מתוזמנת דרך ימות המשיח (kind=phone_call); agent_task_list להצגת המשימות והמצב שלהן; agent_task_cancel לביטול משימה שעדיין לא נשלחה. כל המשימות נשמרות ב-Google Tasks ולכן נשארות גם אחרי ניתוק השיחה והפעלה מחדש. run_at חייב להיות תאריך ושעה עתידיים בפורמט ISO-8601 עם אזור זמן. לשיחת טלפון חובה לאסוף את המספר המדויק ואת נוסח ההודעה המדויק, להקריא אותם למתקשר ולקבל אישור מפורש; צור את המשימה רק בתור הבא לאחר שהמשתמש אמר כן. אין לנסות לשלוח שוב שיחה כשהתוצאה אינה ברורה, כדי למנוע שיחות כפולות. שיחה מתוזמנת משתמשת בתבנית ברירת המחדל של קמפיין ימות, וההודעה האישית מוקראת אחרי ההודעה הכללית של התבנית.';
PERSONAL_DECLS.push(...GX.decls);
GX.names.forEach(n => PERSONAL_NAMES.add(n));
Object.assign(PERSONAL_STATUS, GX.status);
PERSONAL_DECLS.push(...GC.decls);
GC.names.forEach(n => PERSONAL_NAMES.add(n));
Object.assign(PERSONAL_STATUS, GC.status);

async function personalCall(name, args, s, deadline) {
  if ((name !== 'mail_send' || args.confirmed_by_user === true) && statusFor(name, args))
    announce(s, statusFor(name, args));
  s.personalTurn = true; // the answer of this turn is not saved to the history of the Yemot extension
  console.log(
    '[personal]',
    name,
    name === 'mail_draft' || name === 'mail_send' ? '' : String(args.query || args.number || '').slice(0, 60)
  );
  try {
    switch (name) {
      case 'agent_task_create':
        return await agentTasks.createTask(args, { gJson, gJsonReq });
      case 'agent_task_list':
        return { tasks: await agentTasks.listTasks({ gJson, gJsonReq }) };
      case 'agent_task_cancel':
        return await agentTasks.cancelTask(args.id, { gJson, gJsonReq });
      case 'drive_search':
        return await driveSearchTool(s, args, deadline);
      case 'drive_read':
        return await driveReadTool(s, args, deadline);
      case 'drive_play':
        return drivePlayTool(s, args);
      case 'gmail_search':
        return await gmailSearchTool(s, args, deadline);
      case 'gmail_read':
        return await gmailReadTool(s, args, deadline);
      case 'gmail_attachment':
        return await gmailAttachmentTool(s, args, deadline);
      case 'mail_draft':
        return await mailDraftTool(s, args, deadline);
      case 'mail_send':
        return args.confirmed_by_user === true
          ? await mailSendTool(s, args, deadline)
          : { error: 'the user did not confirm' };
      case 'gmail_modify':
        return await gmailModifyTool(s, args, deadline);
      case 'gmail_labels':
        return await gmailLabelsTool(s, args, deadline);
      case 'gmail_summarize':
        return await gmailSummarizeTool(s, args, deadline);
      case 'gmail_delete':
        return gmailDeleteTool(s, args);
      case 'mail_forward':
        return await mailForwardTool(s, args, deadline);
      case 'mail_save_draft':
        return await mailSaveDraftTool(s, args, deadline);
      case 'gmail_attachment_play':
        return gmailAttachmentPlayTool(s, args);
      case 'drive_create':
        return await driveCreateTool(s, args, deadline);
      case 'drive_rename':
        return await driveRenameTool(s, args, deadline);
      case 'drive_move':
        return await driveMoveTool(s, args, deadline);
      case 'drive_delete':
        return driveDeleteTool(s, args);
      case 'drive_share':
        return await driveShareTool(s, args, deadline);
      case 'drive_save_attachment':
        return await driveSaveAttachmentTool(s, args, deadline);
      case 'confirm_action':
        return args.confirmed_by_user === true
          ? await confirmActionTool(s, args, deadline)
          : { error: 'the user did not confirm' };
      default:
        if (GX.names.has(name)) return await GX.call(name, s, args, deadline);
        if (GC.names.has(name)) return await GC.call(name, s, args, deadline);
    }
    return { error: 'unknown tool' };
  } catch (e) {
    if (isBudget(e)) throw e;
    console.error('[personal] ' + name + ' failed: ' + withHint(String(e.message)));
    return { error: 'the action failed', detail: String(e.message).slice(0, 200) };
  }
}
// printed at startup: the settings of the personal access, and the scopes that the Google token really has
async function personalStartupCheck() {
  const configured = !!(process.env.PERSONAL_PIN || process.env.PERSONAL_PHONES);
  if (!configured) {
    console.log('[diag] אישי: לא מוגדר (PERSONAL_PIN ו-PERSONAL_PHONES)');
    return;
  }
  const warn = [];
  if (!PERSONAL_ON) warn.push('PERSONAL=off: הגישה האישית כבויה');
  if (!PERSONAL_PIN) warn.push('חסר PERSONAL_PIN');
  else if (PERSONAL_PIN.length < 4) warn.push('PERSONAL_PIN קצר מדי: צריך 4 ספרות לפחות');
  if (!PERSONAL_PHONES.length) warn.push('חסר PERSONAL_PHONES: מספרי הטלפון שמקבלים בקשה לקוד');
  if (!HAS_GOOGLE) warn.push('חסרים משתני GOOGLE_*');
  console.log(
    '[diag] אישי: ' +
      (HAS_PERSONAL ? 'פעיל' : 'לא פעיל') +
      ', מספרים מורשים ' +
      PERSONAL_PHONES.length +
      ', אנשי קשר ' +
      Object.keys(MAIL_CONTACTS).length
  );
  for (const w of warn) console.error('[diag] אישי אזהרה: ' + w);
  if (!HAS_GOOGLE) return;
  try {
    const tok = await driveToken();
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(tok), {
      signal: AbortSignal.timeout(10000)
    });
    const j = await r.json().catch(() => ({}));
    const have = String(j.scope || '').split(/\s+/);
    googleCoreState.G_SCOPES = have;
    const A = 'https://www.googleapis.com/auth/';
    const full = have.includes('https://mail.google.com/');
    const miss = [];
    if (!full && !have.includes(A + 'gmail.modify')) miss.push('gmail.modify (מייל: קריאה, שליחה, תוויות, פח)');
    if (!have.includes(A + 'drive')) miss.push('drive (דרייב מלא, לא רק drive.file)');
    if (!have.includes(A + 'spreadsheets')) miss.push('spreadsheets');
    if (miss.length)
      console.error(
        '[diag] אישי: בטוקן חסרות הרשאות: ' +
          miss.join(', ') +
          '  ➜ להפיק Refresh Token חדש ב-OAuth Playground עם ההרשאות האלה, ולהפעיל Gmail API. הכלים שהרשאתם חסרה יכבו ויגידו זאת בקול'
      );
    else console.log('[diag] אישי: ההרשאות של הטוקן מספיקות (ג׳ימייל, דרייב ושיטס)');
    if (GX.enabled) {
      const opt = [
        ['calendar', ['calendar', 'calendar.events']],
        ['contacts.readonly', ['contacts.readonly', 'contacts']],
        ['tasks', ['tasks']],
        ['documents', ['documents', 'drive']],
        ['chat.messages + chat.spaces.readonly', ['chat.messages', 'chat.messages.readonly']]
      ];
      const off = opt.filter(([, any]) => !any.some(x => have.includes(A + x))).map(([n]) => n);
      console.log(
        '[diag] שירותי גוגל נוספים: ' +
          (off.length ? 'חסרות הרשאות (הכלים האלה כבויים עד שיתווספו): ' + off.join(', ') : 'כל ההרשאות קיימות')
      );
    }
    if (GC.enabled) {
      const needC = [
        ['chat.spaces.readonly', ['chat.spaces.readonly', 'chat.spaces']],
        ['chat.messages', ['chat.messages']],
        ['chat.messages.reactions', ['chat.messages.reactions', 'chat.messages']]
      ];
      const offC = needC.filter(([, any]) => !any.some(x => have.includes(A + x))).map(([n]) => n);
      console.log(
        '[diag] גוגל צאט: ' +
          (offC.length
            ? 'חסרות הרשאות (הכלים האלה כבויים עד שיתווספו): ' +
              offC.join(', ') +
              '  ➜ להפיק Refresh Token חדש עם ההרשאות, ולהפעיל Google Chat API'
            : 'כל ההרשאות קיימות (רשימת צאטים, קריאה ושליחה, לייקים)')
      );
      if (!have.includes(A + 'chat.memberships.readonly') && !have.includes(A + 'chat.memberships'))
        console.log(
          '[diag] גוגל צאט: חסרה ההרשאה chat.memberships.readonly: שמות של צאטים אישיים ייגזרו מהודעות אחרונות בלבד'
        );
    }
  } catch (e) {
    console.error('[diag] אישי: בדיקת ההרשאות נכשלה: ' + withHint(String(e.message)));
  }
}

// ---------- health check of Gmail, Drive and Sheets: a real light request to each, at startup and every GOOGLE_CHECK_MIN minutes (default 60, 0 = never) ----------
// Only a change is written to the log: a new problem (with the cause and what to fix) or "back to work". The problems are also kept for the page /errors.
async function googleHealth() {
  const out = [];
  if (!HAS_GOOGLE) return out;
  const dl = Date.now() + 40000;
  const chk = async (name, fn) => {
    try {
      await fn();
      out.push({ ok: true, name });
    } catch (e) {
      out.push({ ok: false, name, err: e });
    }
  };
  await chk('ג׳ימייל', () => gJson('gmail profile', GMAIL_API + 'profile', dl));
  await chk('דרייב', () => gJson('drive about', DRIVE_API + 'about?fields=user', dl));
  if (SHEET_ID) await chk('שיטס', () => sheetApi('meta', 'GET', '?fields=spreadsheetId'));
  return out;
}
const gHealthState = {};
async function googleHealthWatch(first) {
  const r = await googleHealth();
  for (const x of r) {
    const prev = gHealthState[x.name];
    if (x.ok) {
      if (prev && !prev.ok) console.log('[גוגל] ' + x.name + ': חזר לעבוד');
      else if (first) console.log('[diag] גוגל ' + x.name + ': החיבור תקין');
      gHealthState[x.name] = { ok: true };
    } else {
      const raw = String((x.err && x.err.message) || x.err).slice(0, 160);
      if (!prev || prev.ok || prev.raw !== raw) problemLog('בדיקת גוגל, ' + x.name, x.err);
      gHealthState[x.name] = { ok: false, raw };
    }
  }
  return r;
}

module.exports = {
  PERSONAL_DECLS,
  PERSONAL_HINT2,
  PERSONAL_NAMES,
  googleHealthWatch,
  personalCall,
  personalStartupCheck,
  searchSay,
  speakQuery
};
