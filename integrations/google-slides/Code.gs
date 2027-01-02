/**
 * Makes each room's slides from this master deck, for the AI Bootcamp platform.
 *
 * It asks the platform which rooms need slides or have changed, copies this deck for a new room, and fills in
 * the marked pictures and texts: the WhatsApp, submission and feedback QR codes, the room's name and the winners.
 * This deck itself is never changed, apart from the hidden labels (alt text) that mark those places.
 * Setup: see README.md, or run "Classroom slides > Set up" from the menu.
 */

var LABEL = 'bootcamp:';                       // a marked place has the alt-text title "bootcamp:winner"
var FOLDER = 'AI Bootcamp classroom slides';
var RUN_MINUTES = 4;                           // Google stops a script after 6

/** The places that differ per room. `id` is where the current deck has them, so Set up can mark them by itself. */
var PLACES = [
  { key: 'whatsapp-qr', name: 'WhatsApp QR code', picture: true, id: 'h2e492797af48176b_1_0' },
  { key: 'room-name', name: 'Room name on the WhatsApp slide', id: 'g409f49c97af_3_1' },
  { key: 'submission-qr', name: 'Submission QR code', picture: true, id: 'h65a2c3d81f4e67ae_1_0' },
  { key: 'submission-label', name: 'Text beside the submission QR code', id: 'g3fb2f611add_0_298' },
  { key: 'active-champ', name: 'Active Champ name', id: 'g3fb36cd9752_69_3734', fit: true },
  { key: 'runner-up', name: 'Runner-up team', id: 'h751ead9486d38bcb_2_15', fit: true },
  { key: 'runner-up-link', name: 'Runner-up project link', id: 'h751ead9486d38bcb_2_18' },
  { key: 'winner', name: 'Winning team', id: 'g3fb36cd9752_69_2165', fit: true },
  { key: 'winner-link', name: 'Winning project link', id: 'g3fb36cd9752_69_2168' },
  { key: 'feedback-qr', name: 'Feedback QR code', picture: true, id: 'h7e4211c8aa4f1bb0_1_1' }
];

function onOpen() {
  // The script is copied along with the deck. A room's own slides don't need the menu.
  if (/ · \d{4}-\d\d-\d\d · /.test(SlidesApp.getActivePresentation().getName())) return;
  SlidesApp.getUi().createMenu('Classroom slides')
    .addItem('Set up', 'setUp')
    .addItem('Update now', 'updateNow')
    .addItem('Mark the selected item…', 'markSelected')
    .addItem('Status', 'showStatus')
    .addSeparator()
    .addItem('Stop', 'stop')
    .addToUi();
}

// Kept per Google account, not in the deck, so copies of the deck and its other editors never get the key.
function props_() { return PropertiesService.getUserProperties(); }

function setUp() {
  var ui = SlidesApp.getUi();
  var address = ui.prompt('Platform address', 'Usually https://niataicampcheckin.vercel.app', ui.ButtonSet.OK_CANCEL);
  if (address.getSelectedButton() !== ui.Button.OK) return;
  var key = ui.prompt('Slides key', 'Paste the key from the Classroom slides page.', ui.ButtonSet.OK_CANCEL);
  if (key.getSelectedButton() !== ui.Button.OK) return;
  var site = address.getResponseText().trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^\/\s]+$/.test(site)) { ui.alert('The address must look like https://niataicampcheckin.vercel.app'); return; }

  var deck = SlidesApp.getActivePresentation();
  props_().setProperties({ site: site, key: key.getResponseText().trim(), master: deck.getId(), masterName: deck.getName(), nextCheck: '0' });
  post_({ connect: true });   // stops here with the reason if the address or key is wrong
  var missing = markKnownPlaces_(deck);
  removeTriggers_();
  ScriptApp.newTrigger('checkForWork').timeBased().everyMinutes(1).create();
  ui.alert('Connected. Slides are now made and updated by themselves, in the Drive folder "' + FOLDER + '".' +
    (missing.length ? '\n\nNot found in this deck: ' + missing.join(', ') +
      '.\nClick each one in the deck, then choose Classroom slides > Mark the selected item.' : ''));
}

/** Runs every minute, and usually returns at once: the platform says when to ask again. */
function checkForWork() {
  if (Date.now() < Number(props_().getProperty('nextCheck') || 0)) return;
  withLock_(function () { run_(false); });
}

function updateNow() {
  var ui = SlidesApp.getUi();
  var total = null;
  withLock_(function () { total = run_(true); });
  if (!total) { ui.alert('An update is already running. Look again in a few minutes.'); return; }
  ui.alert((total.done ? total.done + ' room(s) updated.' : total.problems.length ? 'Nothing was updated.' : 'Everything is up to date.') +
    (total.left ? '\nMore rooms follow in the next minutes.' : '') +
    (total.problems.length ? '\n\n' + total.problems.join('\n') : ''));
}

function run_(now) {
  var stopAt = Date.now() + RUN_MINUTES * 60000;
  var total = { done: 0, left: 0, problems: [] };
  var results = [];
  while (true) {
    var answer = post_({ now: now, results: results });
    now = false;   // only the first time, or a room that keeps failing would be tried forever
    results = [];
    var late = Date.now() > stopAt;
    total.left = late ? answer.jobs.length + answer.left : 0;
    props_().setProperty('nextCheck', String(total.left ? 0 : Date.now() + answer.nextCheckSeconds * 1000 - 5000));
    if (late || !answer.jobs.length) return total;
    for (var i = 0; i < answer.jobs.length && Date.now() <= stopAt; i++) {
      var result = makeRoom_(answer.jobs[i]);
      results.push(result);
      if (result.done) total.done++;
      if (result.problem) total.problems.push(answer.jobs[i].name + ': ' + result.problem);
    }
  }
}

function makeRoom_(job) {
  var props = props_();
  var slot = 'deck:' + job.roomId + ':' + job.copyNo;
  var result = { roomId: job.roomId, copyNo: job.copyNo, version: job.version, done: false };
  try {
    var id = job.deckId || props.getProperty(slot);
    if (!id) {
      id = DriveApp.getFileById(props.getProperty('master')).makeCopy(job.name, folder_(job.folder)).getId();
      // Saved at once: if the script is stopped now, the next run fills this copy instead of making another.
      props.setProperty(slot, id);
      props.setProperty('marks:' + id, props.getProperty('marks:' + props.getProperty('master')) || '{}');
    } else if (DriveApp.getFileById(id).isTrashed()) {
      result.deckId = id;
      throw new Error('These slides are in the Drive bin. Restore them, or choose "Make a new copy" on the platform.');
    }
    result.deckId = id;
    var missing = fill_(SlidesApp.openById(id), job);
    if (missing.length) result.problem = 'Not found in the slides: ' + missing.join(', ') + '.';
    result.done = true;
  } catch (e) {
    result.problem = String(e.message || e).slice(0, 500);
  }
  return result;
}

/** Changes only what is different from last time, so slides being shown don't flicker. */
function fill_(deck, job) {
  var props = props_();
  var shownKey = 'shown:' + deck.getId();
  var shown = JSON.parse(props.getProperty(shownKey) || '{}');
  var marks = marks_(deck);
  var missing = [];
  try {
    PLACES.forEach(function (place) {
      var value = place.picture ? job.images[place.key] : job.texts[place.key];
      if (!value) return;
      var print = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, value, Utilities.Charset.UTF_8));
      var ids = marks[place.key] || [];
      if (!ids.length) { missing.push(place.name); return; }
      if (shown[place.key] === print) return;
      ids.forEach(function (id) {
        var item = deck.getPageElementById(id);
        if (!place.picture) { write_(item.asShape(), value, place); return; }
        item.asImage().replace(Utilities.newBlob(Utilities.base64Decode(value), 'image/png', place.key + '.png'));
        item.setTitle(LABEL + place.key);   // Google clears the label of a replaced picture
      });
      shown[place.key] = print;
    });
    deck.saveAndClose();
  } finally {
    props.setProperty(shownKey, JSON.stringify(shown));
  }
  return missing;
}

function write_(shape, value, place) {
  var text = shape.getText();
  text.setText(value);   // keeps the look of the text that was there
  var style = text.getTextStyle();
  if (/-link$/.test(place.key)) {
    if (/^https?:\/\//.test(value)) style.setLinkUrl(value); else if (style.hasLink()) style.removeLink();
  }
  if (place.fit) {
    // Slides doesn't shrink text by itself. The size the designer chose is remembered in the alt text.
    var size = Number((/text size (\d+(\.\d+)?)/.exec(shape.getDescription() || '') || [])[1]) || style.getFontSize();
    if (!size) return;
    shape.setDescription('text size ' + size);
    var longest = Math.max.apply(null, value.split('\n').map(function (line) { return line.length; }));
    style.setFontSize(Math.round(size * (longest > 45 ? 0.6 : longest > 30 ? 0.75 : 1)));
  }
}

// ---- Marked places ----

/** { winner: [element ids], … }, remembered per deck. Looked up again when one of them is gone. */
function marks_(deck) {
  var key = 'marks:' + deck.getId();
  var marks = JSON.parse(props_().getProperty(key) || '{}');
  var ids = Object.keys(marks).reduce(function (all, k) { return all.concat(marks[k]); }, []);
  if (ids.length && ids.every(function (id) { return deck.getPageElementById(id); })) return marks;
  return scan_(deck);
}

function scan_(deck) {
  var marks = {};
  var visit = function (item) {
    if (item.getPageElementType() === SlidesApp.PageElementType.GROUP) { item.asGroup().getChildren().forEach(visit); return; }
    var title = item.getTitle() || '';
    if (title.indexOf(LABEL) !== 0) return;
    var key = title.slice(LABEL.length);
    marks[key] = (marks[key] || []).concat(item.getObjectId());
  };
  deck.getSlides().forEach(function (slide) { slide.getPageElements().forEach(visit); });
  props_().setProperty('marks:' + deck.getId(), JSON.stringify(marks));
  return marks;
}

function fits_(item, place) {
  return item.getPageElementType() === (place.picture ? SlidesApp.PageElementType.IMAGE : SlidesApp.PageElementType.SHAPE);
}

function markKnownPlaces_(deck) {
  var marks = scan_(deck);
  PLACES.forEach(function (place) {
    if (marks[place.key]) return;
    var item = deck.getPageElementById(place.id);
    if (item && fits_(item, place)) item.setTitle(LABEL + place.key);
  });
  marks = scan_(deck);
  return PLACES.filter(function (p) { return !marks[p.key]; }).map(function (p) { return p.name; });
}

function markSelected() {
  var ui = SlidesApp.getUi();
  var deck = SlidesApp.getActivePresentation();
  var range = deck.getSelection().getPageElementRange();
  var items = range ? range.getPageElements() : [];
  if (items.length !== 1) { ui.alert('Click one picture or text box first. Inside a group, click it twice.'); return; }
  var answer = ui.prompt('What is this?', 'Type a number:\n' + PLACES.map(function (p, i) { return (i + 1) + '. ' + p.name; }).join('\n') +
    '\n0. Nothing, it is the same in every room', ui.ButtonSet.OK_CANCEL);
  if (answer.getSelectedButton() !== ui.Button.OK) return;
  var number = answer.getResponseText().trim();
  var place = PLACES[Number(number) - 1];
  if (!place && number !== '0') { ui.alert('Type a number from 0 to ' + PLACES.length + '.'); return; }
  if (place && !fits_(items[0], place)) { ui.alert(place.name + ' must be a ' + (place.picture ? 'picture.' : 'text box.')); return; }
  items[0].setTitle(place ? LABEL + place.key : '');
  scan_(deck);
  ui.alert(place ? 'Marked: ' + place.name + '. Slides made from now on use it.' : 'Mark removed.');
}

// ---- The platform ----

function post_(body) {
  var props = props_();
  var site = props.getProperty('site');
  if (!site) throw new Error('Not set up for your account: use the menu Classroom slides > Set up.');
  body.master = { id: props.getProperty('master'), name: props.getProperty('masterName') };
  var response = UrlFetchApp.fetch(site + '/api/slides/sync', {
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
    props.setProperties({ lastError: new Date().toLocaleString() + ': ' + reason, nextCheck: String(Date.now() + 5 * 60000) });
    throw new Error(reason);
  }
  props.setProperty('lastContact', String(Date.now()));
  props.deleteProperty('lastError');
  return data;
}

/** The event's folder inside one main folder, so sharing the main folder once shares every room's slides. */
function folder_(name) {
  var props = props_();
  var main = null;
  try { main = DriveApp.getFolderById(props.getProperty('folder')); } catch (e) { /* not made yet, or deleted */ }
  if (!main || main.isTrashed()) {
    main = DriveApp.createFolder(FOLDER);
    props.setProperty('folder', main.getId());
  }
  var found = main.getFoldersByName(name);
  return found.hasNext() ? found.next() : main.createFolder(name);
}

/** One run at a time, so a room never gets two copies. */
function withLock_(work) {
  var lock = LockService.getUserLock();
  if (!lock.tryLock(1000)) return;
  try { work(); } finally { lock.releaseLock(); }
}

function removeTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkForWork') ScriptApp.deleteTrigger(t);
  });
}

function stop() {
  removeTriggers_();
  SlidesApp.getUi().alert('Stopped. Slides already made stay as they are. Run Set up to start again.');
}

function showStatus() {
  var props = props_();
  var on = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'checkForWork'; });
  var contact = Number(props.getProperty('lastContact') || 0);
  var marks = scan_(SlidesApp.getActivePresentation());
  SlidesApp.getUi().alert(
    (on ? 'Running.' : 'Not running for your account. If someone else set it up, ask them to check.') +
    '\nLast contact with the platform: ' + (contact ? new Date(contact).toLocaleString() : 'never') +
    (props.getProperty('lastError') ? '\nLast problem: ' + props.getProperty('lastError') : '') +
    '\n\nMarked in this deck:\n' + PLACES.map(function (p) { return (marks[p.key] ? '✓ ' : '✗ ') + p.name; }).join('\n'));
}
