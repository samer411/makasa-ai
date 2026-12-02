/* =============================================================
   MUQASA AI AUTO-FILL  -  Laserfiche Forms 12 (Cloud)
   Form 13373 / "مقـاصـة علميـة"

   Paste this whole file into the form's
   Designer -> Settings -> Form JavaScript  (replacing the old script).

   What it does:
   - watches BOTH upload fields: 160 (transcript files) and 131 (bylaws)
   - de-duplicates and sends all selected PDFs/images to /api/extract
   - fills every AI-fillable field on every page BEFORE the user submits
   - never touches label/formula fields, committee fields, or user-edited values
   ============================================================= */
(function () {
  'use strict';

  var API = 'https://makasa-ai-production.up.railway.app/api/extract';

  // Both upload fields are watched. 160 = transcript, 131 = "School Bylaws".
  var UPLOAD_IDS = [160, 131];
  var MAX_FILES = 3;          // transcript + two bylaws
  var REASSERT_MS = 1500;     // re-apply values after Laserfiche lookup rules finish
                              // set to 0 to disable

  var busy = false;
  var lastSig = '';
  var debounce = null;
  var writes = [];

  // ---------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------
  function el(key) { return document.getElementById('Field' + key); }

  function setField(key, value) {
    var node = el(key);
    if (!node) return;
    var v = value == null ? '' : String(value);
    if (node.value === v) return;
    node.value = v;
    jQuery(node).trigger('change').trigger('blur');
    writes.push({ key: key, value: v });
  }

  // Handles <select>, radio groups and plain inputs.
  function setChoice(key, value) {
    var v = value == null ? '' : String(value);
    var node = el(key);
    if (!node) return;

    if (node.tagName === 'SELECT') {
      var opt = Array.prototype.find.call(node.options, function (o) {
        return o.value === v || o.textContent.trim() === v ||
               o.textContent.trim().toLowerCase() === v.toLowerCase();
      });
      if (opt) v = opt.value;
    }

    var radios = document.querySelectorAll('input[name="Field' + key + '"]');
    if (radios.length) {
      Array.prototype.forEach.call(radios, function (r) {
        r.checked = r.value === v || (r.nextSibling &&
          String(r.nextSibling.textContent).trim().toLowerCase() === v.toLowerCase());
      });
      jQuery(radios).trigger('change').trigger('blur');
      writes.push({ key: key, value: v });
      return;
    }

    setField(key, v);
  }

  // Arabic-Indic / Persian digits -> Western. Used for codes, numbers, IDs.
  function western(v) {
    return String(v == null ? '' : v)
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
      .replace(/\u066B/g, '.').replace(/\u066C/g, ',').trim();
  }

  // Western / Persian digits -> Arabic-Indic, strip anything that would break
  // the form's ^[\u0621-\u064A\u0660-\u0669 ]+$ validation pattern.
  function arabic(v) {
    return String(v == null ? '' : v)
      .replace(/[0-9]/g, function (d) { return String.fromCharCode(0x0660 + Number(d)); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String.fromCharCode(0x0660 + (d.charCodeAt(0) - 0x06F0)); })
      .replace(/[^\u0621-\u064A\u0660-\u0669 ]/g, '')
      .replace(/\s+/g, ' ').trim();
  }

  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') return [v];
    return [];
  }

  function tbody(containerId) {
    return jQuery('#q' + containerId).find('table.cf-table tbody.kx-repeatable').first();
  }

  function addRow(containerId) {
    var $add = jQuery('#q' + containerId).find('a.cf-table-add-row').first();
    if (!$add.length) return false;
    $add.trigger('click');
    return true;
  }

  function normalizeProgram(v) {
    var s = String(v == null ? '' : v).toLowerCase();
    if (/undergrad|bachelor|بكالوريوس|ليسانس/.test(s)) return 'Undergraduate';
    if (/graduat|master|ph\.?d|ماجستير|دكتوراه|عليا/.test(s)) return 'Graduate';
    return '';
  }

  // containerId, array, [ [fieldId, jsonKey, isArabic], ... ]
  function fillTable(containerId, items, defs) {
    items = asArray(items).filter(function (it) {
      return it && defs.some(function (d) {
        return it[d[1]] !== undefined && it[d[1]] !== null && String(it[d[1]]).trim() !== '';
      });
    });
    if (!items.length) return;

    var $body = tbody(containerId);
    if (!$body.length) return;

    var guard = 200;
    while ($body.children('tr').length < items.length && guard-- > 0) {
      if (!addRow(containerId)) break;
    }

    var count = Math.min(items.length, $body.children('tr').length);
    for (var i = 0; i < count; i++) {
      defs.forEach(function (d) {
        var raw = items[i][d[1]];
        setField(d[0] + '(' + (i + 1) + ')', d[2] ? arabic(raw) : western(raw));
      });
    }
  }

  function courseValue(row, index) {
    var keys = ['code', 'name', 'grade', 'hours', 'desc'];
    var v = western(row[keys[index]]);
    if (index === 3) v = v.replace(/[^\d.\-]/g, '');      // hours
    if (index === 0) v = v.toUpperCase();                  // course code
    return v;
  }

  function fillCourses(passed, exempted) {
    passed = asArray(passed);
    exempted = asArray(exempted);
    var needed = Math.max(passed.length, exempted.length);
    if (!needed) return;

    var $body = tbody(26);
    if (!$body.length) return;

    var guard = 200;
    while ($body.children('tr').length < needed && guard-- > 0) {
      if (!addRow(26)) break;
    }

    var total = $body.children('tr').length;
    var P = [13, 14, 23, 15, 16];   // courses passed at origin university
    var E = [17, 18, 24, 19, 20];   // exempted / equivalent at destination
    for (var ri = 0; ri < total; ri++) {
      var r = ri + 1;
      P.forEach(function (id, ci) {
        setField(id + '(' + r + ')', ri < passed.length ? courseValue(passed[ri], ci) : '');
      });
      E.forEach(function (id, ci) {
        setField(id + '(' + r + ')', ri < exempted.length ? courseValue(exempted[ri], ci) : '');
      });
    }
  }

  // ---------------------------------------------------------------
  // apply the API response to the form
  // ---------------------------------------------------------------
  function apply(data) {
    writes = [];

    // simple fields
    setField(145, western(data.student_id));
    var program = normalizeProgram(data.student_program || data.qualification);
    if (program) setChoice(153, program);

    // repeating tables (only the *_value columns - label columns are formulas)
    fillTable(4,   data.student,       [[2,  'student_name',      true], [6,  'nationality', true]]);
    fillTable(33,  data.qualifications, [[29, 'qualification',     true], [31, 'year',        true]]);
    fillTable(39,  data.high_school,    [[35, 'score',            true], [37, 'percentage',  true]]);

    var t = data.transfer || {};
    fillTable(45,  [t], [[41, 'university_from', true], [43, 'university_to', true]]);
    fillTable(51,  [t], [[47, 'school_from',     true], [49, 'school_to',     true]]);
    fillTable(151, [t], [[147, 'program_from',   true], [149, 'program_to',   true]]);
    fillTable(57,  [t], [[53, 'academic_year_from', true], [55, 'academic_year_to', true]]);

    // course equivalence table
    fillCourses(data.passed, data.exempted);

    // Field 121 already has a formula =SUM(NU_Credit_Hours). Only fill as a fallback.
    setTimeout(function () {
      var node = el('121(1)');
      var sum = 0;
      asArray(data.exempted).forEach(function (r) {
        var n = parseFloat(western(r && r.hours));
        if (!isNaN(n)) sum += n;
      });
      if (node && sum > 0 && (!node.value || parseFloat(node.value) === 0)) {
        setField('121(1)', String(sum));
      }
    }, 1200);

    if (REASSERT_MS) setTimeout(reassert, REASSERT_MS);

    var full = data.student || data.qualifications || data.high_school || data.transfer ||
               data.student_id || data.student_program;
    status(full
      ? 'Done. Review the filled fields before submitting.'
      : 'Courses filled, but the API returned no student/bylaw data. Deploy the full extract schema on the backend.');
  }

  function reassert() {
    var n = 0;
    var snapshot = writes.slice();
    snapshot.forEach(function (w) {
      var node = el(w.key);
      var radios = document.querySelectorAll('input[name="Field' + w.key + '"]');
      if (radios.length) {
        var changed = false;
        Array.prototype.forEach.call(radios, function (r) {
          var should = r.value === w.value;
          if (r.checked !== should) { r.checked = should; changed = true; }
        });
        if (changed) { jQuery(radios).trigger('change').trigger('blur'); n++; }
      } else if (node && node.value !== w.value) {
        node.value = w.value;
        jQuery(node).trigger('change').trigger('blur');
        n++;
      }
    });
    writes = snapshot;
    if (n) status('Done. Re-applied ' + n + ' value(s) after lookup rules. Review before submitting.');
  }

  // ---------------------------------------------------------------
  // status UI
  // ---------------------------------------------------------------
  function ensureUI() {
    if (document.getElementById('aiStatus')) return;
    var $box = jQuery(
      '<div id="aiBox" style="border:1px solid #0069ba;padding:12px;margin:8px 0;background:#f5fbff">' +
        '<b style="font-size:14px">AI transcript &amp; bylaws analysis</b>' +
        '<div id="aiStatus" aria-live="polite" style="margin-top:6px;font-size:13px"></div>' +
        '<div id="aiPreviews" style="margin-top:6px"></div>' +
        '<button type="button" id="aiRetry" style="display:none;margin-top:8px;font-size:12px">Retry analysis</button>' +
      '</div>'
    );
    var $field = jQuery('#q160').find('.cf-field').first();
    if ($field.length) $field.append($box);
    else jQuery('form').first().prepend($box);

    status('AI ready. Upload the transcript, high-school certificate and bylaws (up to 3 files) in either upload field.');
  }

  function status(msg) {
    var node = document.getElementById('aiStatus');
    if (node) node.textContent = msg;
  }

  function setBusy(v) {
    busy = v;
    jQuery('input[type="submit"], button[type="submit"], .Submit, .cf-submit').prop('disabled', v);
  }

  function showPreviews(files) {
    var $previews = jQuery('#aiPreviews');
    $previews.empty();
    files.forEach(function (file) {
      var url = URL.createObjectURL(file);
      var $box = jQuery('<div></div>').css({
        display: 'inline-block', margin: '6px', 'text-align': 'center',
        'font-size': '11px', 'max-width': '150px'
      });
      var isImage = (file.type && file.type.indexOf('image/') === 0) || /\.(png|jpe?g|gif|bmp|webp|tiff?)$/i.test(file.name);
      var $media = isImage
        ? jQuery('<img/>').attr('src', url)
        : jQuery('<embed/>').attr({ src: url, type: 'application/pdf' });
      $media.css({ 'max-width': '140px', 'max-height': '100px', display: 'block' });
      $box.append($media);
      $box.append(jQuery('<div></div>').text(file.name));
      $previews.append($box);
    });
  }

  // ---------------------------------------------------------------
  // file collection + upload
  // ---------------------------------------------------------------
  function collectFiles() {
    var out = [], seen = {};
    UPLOAD_IDS.forEach(function (id) {
      var node = document.getElementById('Field' + id);
      if (!node || !node.files) return;
      Array.prototype.forEach.call(node.files, function (f) {
        var key = f.name + '|' + f.size + '|' + f.lastModified;
        if (seen[key]) return;
        seen[key] = 1;
        out.push(f);
      });
    });
    return out.slice(0, MAX_FILES);
  }

  function maybeRun() {
    if (busy) return;
    var files = collectFiles();
    var sig = files.map(function (f) {
      return f.name + ':' + f.size + ':' + f.lastModified;
    }).join('|');
    if (!sig) { lastSig = ''; return; }
    if (sig === lastSig) return;
    lastSig = sig;
    clearTimeout(debounce);
    debounce = setTimeout(function () { run(files); }, 400);
  }

  async function run(files) {
    setBusy(true);
    jQuery('#aiRetry').hide();
    status('Reading ' + files.length + ' file(s) - transcript, certificate and bylaws. This can take a minute.');
    showPreviews(files);

    var fd = new FormData();
    files.forEach(function (f) { fd.append('files', f, f.name); });
    fd.append('mode', 'full');

    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 10 * 60 * 1000);

    try {
      var res = await fetch(API, { method: 'POST', body: fd, signal: ctrl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status + ' - ' + (await res.text()).slice(0, 200));
      var data = await res.json();
      apply(data);
    } catch (e) {
      status('Failed: ' + e.message + ' - check the API / CORS, then retry.');
      jQuery('#aiRetry').show();
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------
  // wire up
  // ---------------------------------------------------------------
  ensureUI();

  UPLOAD_IDS.forEach(function (id) {
    var node = document.getElementById('Field' + id);
    if (node) node.addEventListener('change', function () { maybeRun(); }, true);
  });

  jQuery(document).on('click', '#aiRetry', function () { lastSig = ''; maybeRun(); });

  jQuery(document).on('submit', 'form', function (e) {
    if (busy) {
      e.preventDefault();
      status('Please wait - AI analysis is still running.');
      return false;
    }
  });

  // Laserfiche may replace/clear the file input; the interval is a safety net.
  setInterval(maybeRun, 700);

  // Manual test from the browser console:
  //   window.__lfAiRun()
  window.__lfAiRun = function () { lastSig = ''; maybeRun(); };
})();
