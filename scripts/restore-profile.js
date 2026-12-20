'use strict';

// Restore the encrypted Chrome profile before start.sh checks for Chrome Remote Desktop pairing.
const store = require('../profile-persistence');

store.restore()
  .catch(error => {
    console.error('[אחסון] שחזור מוקדם נכשל; השרת ממשיך בהפעלה רגילה: ' +
      String(error && error.message || error).replace(/[\r\n]+/g, ' ').slice(0, 180));
  })
  .then(() => process.exit(0));
