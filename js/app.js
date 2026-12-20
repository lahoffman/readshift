/*
 * ReadShift: page controller. Reads the chosen file locally, converts it and
 * offers the EPUB for download. No network requests are made.
 */
(function () {
  'use strict';

  var RS = window.ReadShift;
  var MAX_BYTES = 100 * 1024 * 1024;

  var $ = function (id) { return document.getElementById(id); };
  var input = $('file-input');
  var dropzone = $('dropzone');
  var fileName = $('file-name');
  var convertBtn = $('convert-btn');
  var statusEl = $('status');
  var result = $('result');
  var downloadLink = $('download-link');
  var shareBtn = $('share-btn');
  var resetBtn = $('reset-btn');

  var currentFile = null;
  var currentUrl = null;
  var currentEpub = null;

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' bytes';
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  // Status messages are built with textContent only.
  function setStatus(kind, title, lines) {
    statusEl.className = 'status' + (kind ? ' is-' + kind : '');
    statusEl.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    statusEl.textContent = '';
    if (!title) return;
    var strong = document.createElement('strong');
    strong.textContent = title;
    statusEl.appendChild(strong);
    if (lines && lines.length) {
      var ul = document.createElement('ul');
      lines.forEach(function (l) {
        var li = document.createElement('li');
        li.textContent = l;
        ul.appendChild(li);
      });
      statusEl.appendChild(ul);
    }
  }

  function clearResult() {
    result.hidden = true;
    shareBtn.hidden = true;
    if (currentUrl) { URL.revokeObjectURL(currentUrl); currentUrl = null; }
    currentEpub = null;
  }

  function looksLikeHtml(file) {
    return /\.html?$/i.test(file.name) || file.type === 'text/html';
  }

  function chooseFile(file) {
    clearResult();
    setStatus(null);
    if (!file) return;
    if (!looksLikeHtml(file)) {
      currentFile = null;
      convertBtn.disabled = true;
      fileName.hidden = true;
      setStatus('error', 'That isn’t an HTML file.', [
        'Choose the .html file from AO3’s Download → HTML option. EPUB, PDF and MOBI files can’t be converted here.'
      ]);
      return;
    }
    if (file.size > MAX_BYTES) {
      currentFile = null;
      convertBtn.disabled = true;
      setStatus('error', 'That file is too large (' + formatSize(file.size) + ').', ['Files up to 100 MB are supported.']);
      return;
    }
    currentFile = file;
    fileName.textContent = file.name + ' (' + formatSize(file.size) + ')';
    fileName.hidden = false;
    convertBtn.disabled = false;
  }

  function convert() {
    if (!currentFile) return;
    convertBtn.disabled = true;
    clearResult();
    setStatus(null, 'Converting…');
    var started = Date.now();

    readText(currentFile)
      .then(function (text) { return RS.convert(text); })
      .then(function (res) {
        var work = res.work;
        currentEpub = new File([res.data], res.filename, { type: 'application/epub+zip' });
        currentUrl = URL.createObjectURL(res.data);
        downloadLink.href = currentUrl;
        downloadLink.setAttribute('download', res.filename);

        var lines = [];
        var by = work.authors.map(function (a) { return a.name; }).join(', ');
        lines.push(work.title + (by ? ' by ' + by : ''));
        lines.push(res.chapterCount + (res.chapterCount === 1 ? ' chapter' : ' chapters') +
          (work.isComplete === false ? ' (work in progress)' : ''));
        if (res.warnings.externalImages) {
          lines.push(res.warnings.externalImages + ' web-hosted ' + (res.warnings.externalImages === 1 ? 'image was' : 'images were') +
            ' not downloaded and appear as links.');
        }
        if (res.warnings.removedMedia) {
          lines.push(res.warnings.removedMedia + ' embedded audio or video ' + (res.warnings.removedMedia === 1 ? 'item was' : 'items were') + ' left out.');
        }
        var secs = ((Date.now() - started) / 1000).toFixed(1);
        setStatus('success', 'Done in ' + secs + ' s. Your EPUB is downloading.', lines);

        result.hidden = false;
        if (navigator.canShare && navigator.share) {
          try { shareBtn.hidden = !navigator.canShare({ files: [currentEpub] }); } catch (e) { shareBtn.hidden = true; }
        }
        downloadLink.click();
      })
      .catch(function (err) {
        console.error(err);
        var msg = err && err.name === 'ParseError' ? err.message
          : 'Something went wrong while converting this file. If it keeps happening, please report it on GitHub (without attaching the story).';
        setStatus('error', 'Couldn’t convert this file.', [msg]);
      })
      .then(function () { convertBtn.disabled = !currentFile; });
  }

  function readText(file) {
    if (file.text) return file.text();
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
      r.readAsText(file, 'utf-8');
    });
  }

  input.addEventListener('change', function () { chooseFile(input.files && input.files[0]); });
  convertBtn.addEventListener('click', convert);

  shareBtn.addEventListener('click', function () {
    if (!currentEpub) return;
    navigator.share({ files: [currentEpub], title: currentEpub.name }).catch(function () { /* cancelled */ });
  });

  resetBtn.addEventListener('click', function () {
    clearResult();
    setStatus(null);
    currentFile = null;
    input.value = '';
    fileName.hidden = true;
    convertBtn.disabled = true;
    input.focus();
  });

  // Drag and drop. Also stop the browser from opening files dropped elsewhere.
  ['dragenter', 'dragover'].forEach(function (ev) {
    dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.add('dragover'); });
  });
  ['dragleave', 'dragend'].forEach(function (ev) {
    dropzone.addEventListener(ev, function () { dropzone.classList.remove('dragover'); });
  });
  dropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) chooseFile(f);
  });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) { e.preventDefault(); });
})();
