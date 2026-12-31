/**
 * Sends the registrations in this Google Sheet to the AI Bootcamp check-in platform.
 *
 * - Every minute: rows that are new or changed near the bottom of the sheet.
 * - Every night: the whole sheet, to pick up edits to older rows.
 *
 * It only reads the registrations tab. It never changes it. Problems are listed in a tab called "Sync errors".
 * Setup: see README.md, or run "Bootcamp sync > Set up" from the menu.
 *
 * @OnlyCurrentDoc  (asks Google for access to this one spreadsheet, not all of them)
 */

var BATCH_ROWS = 500;
var TAIL_ROWS = 25;            // re-checked every minute, so a quick correction is sent too
var HEARTBEAT_MINUTES = 10;    // with nothing new, still report "connected" this often
var ERROR_TAB = 'Sync errors';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Bootcamp sync')
    .addItem('Set up', 'setUp')
    .addItem('Send new rows now', 'sendNewRows')
    .addItem('Send the whole sheet now', 'sendEverything')
    .addItem('Status', 'showStatus')
    .addSeparator()
    .addItem('Stop syncing', 'stopSyncing')
    .addToUi();
}

/** Asks for the platform's address and key, sends the sheet once, then keeps it in sync. */
function setUp() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getDocumentProperties();
  var tab = SpreadsheetApp.getActiveSheet();
  if (ui.alert('Use this tab?', 'Registrations will be read from the tab "' + tab.getName() + '". Open the right tab first if this is not it.',
    ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;

  var address = ui.prompt('Platform address', 'Usually https://niataicampcheckin.vercel.app', ui.ButtonSet.OK_CANCEL);
  if (address.getSelectedButton() !== ui.Button.OK) return;
  var key = ui.prompt('Sync key', 'Paste the key you were given.', ui.ButtonSet.OK_CANCEL);
  if (key.getSelectedButton() !== ui.Button.OK) return;

  var site = address.getResponseText().trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^\/\s]+$/.test(site)) { ui.alert('The address must look like https://niataicampcheckin.vercel.app'); return; }
  props.setProperties({ site: site, key: key.getResponseText().trim(), tabId: String(tab.getSheetId()) });
  props.deleteProperty('tail');

  var total = sendEverything_();   // stops here with the reason if the address, key or columns are wrong
  removeTriggers_();
  ScriptApp.newTrigger('sendNewRows').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('sendEverything').timeBased().everyDays(1).atHour(3).create();
  ui.alert('Connected. ' + summary_(total) + '\n\nNew registrations are now sent every minute.');
}

/** Runs every minute. Does nothing when the end of the sheet looks the same as last time. */
function sendNewRows() {
  withLock_(function () {
    var props = PropertiesService.getDocumentProperties();
    var sheet = tab_();
    var last = sheet.getLastRow();
    var tail = tailOf_(sheet, last);
    if (tail === props.getProperty('tail')) {
      var quiet = Date.now() - Number(props.getProperty('lastContact') || 0);
      if (quiet > HEARTBEAT_MINUTES * 60000) post_({ headers: headers_(sheet), rows: [], firstRow: 2 });
      return;
    }
    // From a little before the last row sent, or the bottom rows when rows were deleted.
    var sent = Math.min(Number(props.getProperty('lastRow') || 1), last);
    sendRows_(sheet, Math.max(2, sent - TAIL_ROWS + 1), last, false);
    props.setProperties({ tail: tail, lastRow: String(last) });
  });
}

function sendEverything() { withLock_(sendEverything_); }

function sendEverything_() {
  var sheet = tab_();
  var last = sheet.getLastRow();
  var tail = tailOf_(sheet, last);
  var total = sendRows_(sheet, 2, last, true);
  PropertiesService.getDocumentProperties().setProperties({ tail: tail, lastRow: String(last) });
  return total;
}

function sendRows_(sheet, from, to, everything) {
  var headers = headers_(sheet);
  var total = { received: 0, added: 0, updated: 0, needsCity: 0, rejected: [] };
  for (var row = from; row <= to; row += BATCH_ROWS) {
    var count = Math.min(BATCH_ROWS, to - row + 1);
    // Display values: dates and phone numbers exactly as they appear in the sheet.
    var rows = sheet.getRange(row, 1, count, headers.length).getDisplayValues();
    var result = post_({ headers: headers, rows: rows, firstRow: row, reconcile: everything && row + count > to });
    ['received', 'added', 'updated', 'needsCity'].forEach(function (k) { total[k] += result[k]; });
    total.rejected = total.rejected.concat(result.rejected);
  }
  writeErrors_(total.rejected, everything);
  return total;
}

function post_(body) {
  var props = PropertiesService.getDocumentProperties();
  var site = props.getProperty('site');
  if (!site) throw new Error('Not set up yet: use the menu Bootcamp sync > Set up.');
  var response = UrlFetchApp.fetch(site + '/api/registrations/sync', {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + props.getProperty('key') }, muteHttpExceptions: true,
    followRedirects: false   // the key goes only to the address that was typed in
  });
  var moved = response.getHeaders().Location;
  if (moved) throw new Error('This address has moved. Run Set up again with ' + String(moved).split('/').slice(0, 3).join('/'));
  var data = {};
  try { data = JSON.parse(response.getContentText()); } catch (e) { /* not our server's answer */ }
  if (response.getResponseCode() !== 200) {
    var reason = data.message || 'The platform answered with error ' + response.getResponseCode() + '.';
    props.setProperty('lastError', new Date().toLocaleString() + ': ' + reason);
    // Thrown, so Google emails the script's owner when syncing keeps failing. Unsent rows go with the next run.
    throw new Error(reason);
  }
  props.setProperty('lastContact', String(Date.now()));
  props.deleteProperty('lastError');
  return data;
}

function tab_() {
  var id = PropertiesService.getDocumentProperties().getProperty('tabId');
  var sheet = SpreadsheetApp.getActive().getSheets().filter(function (s) { return String(s.getSheetId()) === id; })[0];
  if (!sheet) throw new Error('The registrations tab was not found. Open it and run Bootcamp sync > Set up again.');
  return sheet;
}

function headers_(sheet) { return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0]; }

/** A short fingerprint of the row count and the last rows. */
function tailOf_(sheet, last) {
  if (last < 2) return 'empty';
  var from = Math.max(2, last - TAIL_ROWS + 1);
  var text = JSON.stringify([last, sheet.getRange(from, 1, last - from + 1, sheet.getLastColumn()).getDisplayValues()]);
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
}

/** Rows that could not be used. A full send replaces the list; a quick one adds to it. */
function writeErrors_(rejected, everything) {
  var book = SpreadsheetApp.getActive();
  var sheet = book.getSheetByName(ERROR_TAB);
  if (!sheet && !rejected.length) return;
  if (!sheet) sheet = book.insertSheet(ERROR_TAB, book.getNumSheets());
  if (everything || sheet.getLastRow() === 0) {
    sheet.clearContents();
    sheet.appendRow(['Row in the sheet', 'Problem', 'Checked at']);
  }
  var known = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues().map(function (r) { return Number(r[0]); }) : [];
  var fresh = rejected.filter(function (r) { return known.indexOf(r.row) === -1; })
    .map(function (r) { return [r.row, r.reason, new Date()]; });
  if (fresh.length) sheet.getRange(sheet.getLastRow() + 1, 1, fresh.length, 3).setValues(fresh);
}

/** One run at a time: a nightly send and the every-minute check must not overlap. */
function withLock_(work) {
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(1000)) return;
  try { work(); } finally { lock.releaseLock(); }
}

function removeTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['sendNewRows', 'sendEverything'].indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t);
  });
}

function stopSyncing() {
  removeTriggers_();
  SpreadsheetApp.getUi().alert('Stopped. New registrations are no longer sent. Run Set up to start again.');
}

function showStatus() {
  var props = PropertiesService.getDocumentProperties();
  var on = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'sendNewRows'; });
  var contact = Number(props.getProperty('lastContact') || 0);
  SpreadsheetApp.getUi().alert(
    (on ? 'Syncing every minute.' : 'Not syncing for your account. If someone else set it up, ask them to check.') +
    '\nLast contact with the platform: ' + (contact ? new Date(contact).toLocaleString() : 'never') +
    '\nRows sent up to: ' + (props.getProperty('lastRow') || '-') +
    (props.getProperty('lastError') ? '\n\nLast problem: ' + props.getProperty('lastError') : ''));
}

function summary_(t) {
  return t.received + ' rows sent: ' + t.added + ' new, ' + t.updated + ' updated, ' + t.rejected.length + ' could not be used' +
    (t.needsCity ? ', ' + t.needsCity + ' need a city' : '') + '.';
}
