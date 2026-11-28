/**
 * ===========================================================================
 *  Google Apps Script webhook for the AI Response Study
 * ===========================================================================
 *  This file is a REFERENCE ONLY. The web app does not load it.
 *
 *  SETUP
 *   1. Create a Google Sheet (any name).
 *   2. In the Sheet: Extensions > Apps Script.
 *   3. Delete the sample code, paste EVERYTHING in this file, click Save.
 *   4. Deploy > New deployment > gear icon > "Web app"
 *        - Description:      AI Response Study webhook
 *        - Execute as:       Me
 *        - Who has access:   Anyone
 *      Click Deploy and authorize when prompted.
 *   5. Copy the Web app URL (ends in /exec) and paste it into
 *      GOOGLE_SHEETS_WEBHOOK_URL at the top of app.js.
 *   6. Open the /exec URL in a browser: you should see "Webhook is live".
 *
 *  If you edit this script later, use Deploy > Manage deployments > Edit >
 *  Version: "New version" so the same /exec URL serves the new code.
 *
 *  PAYLOAD (sent by app.js as a text/plain JSON body):
 *   {
 *     "timestamp":        "2026-11-29T08:15:30.000Z",
 *     "participantId":    "P-7K3Q",
 *     "singleRetries":    1,
 *     "doubleRetries":    2,
 *     "preferredCombo":   "L-C-T",
 *     "preferredLabel":   "List-based / Concise / Task-oriented",
 *     "sessionStartedAt": "2026-11-29T08:12:26.000Z",
 *     "durationSec":      184,
 *     "userAgent":        "Mozilla/5.0 ..."
 *   }
 * ===========================================================================
 */

const SHEET_NAME = 'Responses';

const HEADERS = [
  'Timestamp',
  'Participant ID',
  'Single-Mode Retries',
  'Double-Mode Retries',
  'Preferred Combination',
  'Preferred Label',
  'Session Started',
  'Duration (sec)',
  'User Agent',
  'Received At (server)',
];

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000); // serialize concurrent submissions

  try {
    if (!e || !e.postData || !e.postData.contents) {
      throw new Error('Empty request body');
    }
    const data = JSON.parse(e.postData.contents);

    const sheet = getSheet_();
    sheet.appendRow([
      safe_(data.timestamp),
      safe_(data.participantId),
      toInt_(data.singleRetries),
      toInt_(data.doubleRetries),
      safe_(data.preferredCombo),
      safe_(data.preferredLabel),
      safe_(data.sessionStartedAt),
      toInt_(data.durationSec),
      safe_(data.userAgent),
      new Date(),
    ]);

    return json_({ status: 'ok' });
  } catch (err) {
    return json_({ status: 'error', message: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return ContentService.createTextOutput('Webhook is live');
}

/* ---------- helpers ---------- */

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
  }
  return sheet;
}

// Prevent spreadsheet formula injection (values starting with = + - @).
function safe_(value) {
  const s = value === undefined || value === null ? '' : String(value).slice(0, 500);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function toInt_(value) {
  const n = parseInt(value, 10);
  return isNaN(n) ? '' : n;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
