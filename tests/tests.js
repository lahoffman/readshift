/*
 * Browser test suite. Open tests/index.html through tests/serve.py
 * (see README). When served by serve.py, each generated EPUB is also saved
 * to tests/out/ so check_epub.py and EPUBCheck can inspect it.
 */
(function () {
  'use strict';

  var RS = window.ReadShift;
  var results = [];
  var saveOutputs = /[?&]save=1/.test(location.search);

  function assert(cond, msg) { if (!cond) throw new Error(msg); }
  function eq(a, b, msg) {
    var sa = JSON.stringify(a), sb = JSON.stringify(b);
    if (sa !== sb) throw new Error((msg || 'values differ') + ': expected ' + sb + ', got ' + sa);
  }
  function has(str, sub, msg) { assert(str.indexOf(sub) !== -1, (msg || 'missing') + ': ' + JSON.stringify(sub)); }
  function hasNot(str, sub, msg) { assert(str.indexOf(sub) === -1, (msg || 'unexpected') + ': ' + JSON.stringify(sub)); }

  function fixture(name) {
    return fetch('fixtures/' + name).then(function (r) {
      if (!r.ok) throw new Error('fixture ' + name + ' missing');
      return r.text();
    });
  }

  function save(name, data) {
    if (!saveOutputs) return Promise.resolve();
    return fetch('out/' + name, { method: 'PUT', body: data }).then(function (r) {
      if (!r.ok) throw new Error('could not save ' + name);
    });
  }

  function convert(html, saveAs) {
    return RS.convert(html, { type: 'uint8array' }).then(function (res) {
      return JSZip.loadAsync(res.data).then(function (zip) {
        res.zip = zip;
        res.read = function (path) {
          var f = zip.file(path);
          if (!f) throw new Error('missing file in EPUB: ' + path);
          return f.async('string');
        };
        return (saveAs ? save(saveAs, res.data) : Promise.resolve()).then(function () { return res; });
      });
    });
  }

  function expectParseError(html, pattern) {
    return RS.convert(html, { type: 'uint8array' }).then(function () {
      throw new Error('expected a ParseError');
    }, function (e) {
      assert(e.name === 'ParseError', 'expected ParseError, got ' + e.name + ': ' + e.message);
      if (pattern) assert(pattern.test(e.message), 'unexpected message: ' + e.message);
    });
  }

  function checkPackaging(res) {
    var names = Object.keys(res.zip.files);
    eq(names[0], 'mimetype', 'first entry');
    // Bytes 0-3 local header signature, 8-9 compression method (0 = stored),
    // 26-27 name length, 28-29 extra length, then "mimetype" at offset 30.
    var b = res.data;
    eq([b[0], b[1], b[2], b[3]], [0x50, 0x4b, 0x03, 0x04], 'zip signature');
    eq(b[8] | (b[9] << 8), 0, 'mimetype compression method');
    eq(b[28] | (b[29] << 8), 0, 'mimetype extra field length');
    eq(String.fromCharCode.apply(null, b.slice(30, 38)), 'mimetype', 'first file name');
    eq(String.fromCharCode.apply(null, b.slice(38, 58)), 'application/epub+zip', 'mimetype content');
    return Promise.all([
      res.read('META-INF/container.xml'), res.read('OEBPS/content.opf'),
      res.read('OEBPS/nav.xhtml'), res.read('OEBPS/toc.ncx')
    ]).then(function (f) {
      has(f[0], 'full-path="OEBPS/content.opf"');
      // Every XML document must be well-formed.
      var xmlFiles = names.filter(function (n) { return /\.(xhtml|opf|ncx|xml)$/.test(n); });
      return Promise.all(xmlFiles.map(function (n) {
        return res.read(n).then(function (s) {
          var d = new DOMParser().parseFromString(s, 'application/xml');
          assert(!d.querySelector('parsererror'), n + ' is not well-formed XML: ' +
            (d.querySelector('parsererror') || {}).textContent);
        });
      })).then(function () { return { container: f[0], opf: f[1], nav: f[2], ncx: f[3] }; });
    });
  }

  var tests = [];
  function test(name, fn) { tests.push({ name: name, fn: fn }); }

  // ---------------------------------------------------------------------

  test('single-chapter work: metadata, notes and packaging', function () {
    return fixture('single-chapter.html').then(function (html) {
      var w = RS.parseAO3(html);
      eq(w.title, "The Lighthouse Keeper's Tea", 'title');
      eq(w.authors.map(function (a) { return a.name; }), ['synthetic_writer'], 'authors');
      eq(w.workUrl, 'https://archiveofourown.org/works/90000001', 'url');
      eq(w.ratings, ['General Audiences'], 'rating');
      eq(w.warnings, ['No Archive Warnings Apply'], 'warnings');
      eq(w.categories, ['Gen'], 'category');
      eq(w.characters, ['The Keeper', 'A Seagull'], 'characters');
      eq(w.additionalTags, ['Fluff', 'Tea'], 'tags');
      eq(w.language, 'English'); eq(w.languageCode, 'en');
      eq(w.stats.published, '2023-04-01'); eq(w.stats.words, '312'); eq(w.stats.chapters, '1/1');
      eq(w.isComplete, true, 'complete');
      eq(w.chapters.length, 1, 'chapters');
      assert(w.summary && /persistent gull/.test(w.summary.textContent), 'summary');
      assert(w.notes && /synthetic test fixture/.test(w.notes.textContent), 'notes');
      assert(w.endNotes && /No gulls were harmed/.test(w.endNotes.textContent), 'end notes');
      return convert(html, 'single-chapter.epub');
    }).then(function (res) {
      eq(res.filename, "The Lighthouse Keeper's Tea - synthetic_writer.epub", 'filename');
      return checkPackaging(res).then(function (f) {
        has(f.opf, '<dc:title id="title">The Lighthouse Keeper\'s Tea</dc:title>');
        has(f.opf, '<dc:creator id="creator1">synthetic_writer</dc:creator>');
        has(f.opf, '<dc:language>en</dc:language>');
        has(f.opf, '<dc:date>2023-04-01</dc:date>');
        has(f.opf, '<dc:identifier id="bookid">https://archiveofourown.org/works/90000001</dc:identifier>');
        has(f.opf, 'property="dcterms:modified"');
        has(f.opf, '<dc:description>A keeper, a kettle, and an extremely persistent gull.</dc:description>');
        has(f.nav, 'href="chapter001.xhtml"');
        has(f.nav, 'href="afterword.xhtml"');
        hasNot(f.nav, 'bodymatter', 'books must open on the title page');
        return Promise.all([res.read('OEBPS/title.xhtml'), res.read('OEBPS/chapter001.xhtml'), res.read('OEBPS/afterword.xhtml')]);
      }).then(function (d) {
        has(d[0], '<h1 class="title">The Lighthouse Keeper\'s Tea</h1>');
        has(d[0], 'by synthetic_writer');
        has(d[0], '<dt>Rating</dt><dd>General Audiences</dd>');
        has(d[0], 'an <em>extremely</em> persistent gull');
        has(d[0], 'https://archiveofourown.org/works/90000001');
        has(d[1], '<strong>bold</strong>');
        has(d[1], '<p class="align-center">* * *</p>');
        has(d[1], '“Not today,” said the keeper.');
        hasNot(d[1], 'toc-heading');
        has(d[2], 'No gulls were harmed');
        hasNot(d[2], 'drop by the Archive');
      });
    });
  });

  test('multichapter work: chapters, notes, co-creators, series', function () {
    return fixture('multichapter-complete.html').then(function (html) {
      var w = RS.parseAO3(html);
      eq(w.title, 'Cartography & Other Small Mercies');
      eq(w.authors.map(function (a) { return a.name; }), ['inkwell (test_author_one)', 'test_author_two']);
      eq(w.warnings, ['Graphic Depictions Of Violence', 'Major Character Death']);
      eq(w.categories, ['F/M', 'Gen']);
      eq(w.fandoms, ['Original Work', 'Imaginary Atlas Series']);
      eq(w.relationships, ['Mapmaker/Sailor']);
      eq(w.series, [{ name: 'Imaginary Atlas', position: 2 }, { name: 'Test Collection Series', position: 5 }]);
      eq(w.collections, ['Synthetic Fest 2024']);
      eq(w.stats.completed, '2024-03-02'); eq(w.stats.words, '1,204');
      eq(w.isComplete, true);
      eq(w.chapters.length, 3);
      eq(w.chapters.map(function (c) { return c.number; }), [1, 2, 3]);
      eq(w.chapters.map(function (c) { return c.heading; }), ['Chapter 1: The Coast', 'Chapter 2', 'Chapter 3: Home <Port>']);
      assert(/map is begun/.test(w.chapters[0].summary.textContent), 'ch1 summary');
      assert(/beginning notes/.test(w.chapters[0].notes.textContent), 'ch1 notes');
      assert(/one end notes/.test(w.chapters[0].endNotes.textContent), 'ch1 end notes');
      eq(w.chapters[2].notes, null, 'ch3 has only end notes');
      assert(/three end notes/.test(w.chapters[2].endNotes.textContent), 'ch3 end notes');
      eq(w.chapters[2].byline, 'Chapter by test_author_two');
      eq(w.inspiredBy, ['A Synthetic Remix by remixer']);
      return convert(html, 'multichapter-complete.epub');
    }).then(function (res) {
      eq(res.filename, 'Cartography & Other Small Mercies - inkwell (test_author_one) & test_author_two.epub');
      return checkPackaging(res).then(function (f) {
        has(f.opf, '<dc:creator id="creator2">test_author_two</dc:creator>');
        has(f.opf, '<meta property="belongs-to-collection" id="series1">Imaginary Atlas</meta>');
        has(f.opf, '<meta refines="#series1" property="group-position">2</meta>');
        has(f.opf, '<dc:subject>Mapmaker/Sailor</dc:subject>');
        has(f.nav, '>Chapter 3: Home &lt;Port&gt;</a>');
        has(f.ncx, 'playOrder="5"'); // title + 3 chapters + afterword
        return Promise.all([1, 2, 3].map(function (i) { return res.read('OEBPS/chapter00' + i + '.xhtml'); }))
          .then(function (c) { return Promise.all([res.read('OEBPS/title.xhtml'), res.read('OEBPS/afterword.xhtml')]).then(function (x) { return c.concat(x); }); });
      }).then(function (d) {
        has(d[0], '<p class="section-label">Chapter Summary</p>');
        has(d[0], '<p class="section-label">Chapter End Notes</p>');
        has(d[0], '<blockquote><p>“Here be dragons,” the old maps said. Hers said <em>here be sandbars</em>.</p></blockquote>');
        has(d[0], '<hr/>');
        hasNot(d[0], 'endnote-link'); hasNot(d[0], 'See the end of the chapter');
        has(d[1], '<a id="fnref1" href="#fn1">1</a>', 'footnote ref');
        has(d[1], '<p id="fn1"><a href="#fnref1">1.</a>', 'footnote target');
        has(d[1], '<u>underline</u>'); has(d[1], '<s>strike</s>');
        has(d[1], '<ul><li>First list item</li>');
        has(d[2], '<a href="chapter002.xhtml#fn1">the footnote in chapter two</a>', 'cross-chapter link');
        has(d[2], 'Chapter by test_author_two');
        has(d[3], 'Second summary paragraph with <i>italics</i>');
        has(d[3], '<dt>Series</dt><dd>Part 2 of Imaginary Atlas, Part 5 of Test Collection Series</dd>');
        has(d[3], 'Complete (3/3 chapters)');
        has(d[4], 'A Synthetic Remix by remixer');
      });
    });
  });

  test('work in progress: incomplete status', function () {
    return fixture('multichapter-wip.html').then(function (html) {
      var w = RS.parseAO3(html);
      eq(w.isComplete, false); eq(w.chaptersPosted, 2); eq(w.chaptersTotal, null);
      eq(w.stats.updated, '2025-07-15');
      eq(w.summary, null, 'no summary'); eq(w.notes, null, 'no notes'); eq(w.endNotes, null);
      eq(w.relationships, [], 'no invented relationships');
      return convert(html, 'multichapter-wip.epub');
    }).then(function (res) {
      eq(res.chapterCount, 2);
      assert(!res.zip.file('OEBPS/afterword.xhtml'), 'no afterword when there are no end notes');
      return checkPackaging(res).then(function () { return res.read('OEBPS/title.xhtml'); }).then(function (t) {
        has(t, 'Work in progress (2/? chapters)');
        has(t, '<dt>Updated</dt><dd>2025-07-15</dd>');
        hasNot(t, 'Summary'); hasNot(t, 'Relationship'); hasNot(t, 'Completed');
      });
    });
  });

  test('unicode and unusual formatting are preserved; unsafe content removed', function () {
    return fixture('unicode-formatting.html').then(function (html) {
      return convert(html, 'unicode-formatting.epub');
    }).then(function (res) {
      eq(res.imageCount, 1, 'one embedded image (deduplicated)');
      eq(res.warnings.externalImages, 2, 'external images (absolute and AO3-relative)');
      assert(res.warnings.removedMedia >= 2, 'removed media counted');
      assert(res.zip.file('OEBPS/images/img1.png'), 'image file present');
      return checkPackaging(res).then(function (f) {
        has(f.opf, 'href="images/img1.png" media-type="image/png"');
        has(f.opf, '<dc:subject>Tag with &lt;angle brackets&gt; &amp; ampersands</dc:subject>');
        has(f.opf, '<dc:subject>李雷/韩梅梅</dc:subject>');
        return Promise.all([res.read('OEBPS/chapter001.xhtml'), res.read('OEBPS/title.xhtml')]);
      }).then(function (d) {
        var c = d[0], t = d[1];
        has(c, 'Chapter 1: Ελληνικά, 日本語, and العربية');
        has(c, 'Smart quotes “double” and ‘single’, an em dash — and an en dash –, an ellipsis…');
        has(c, 'non-breaking\u00A0space');
        has(c, 'é (e + U+0301), Zalgo-lite: z̷a̴l̶g̵o̸');
        has(c, '🌊🐙 family 👩‍👩‍👧 flag 🏳️‍⚧️ and skin tone 👋🏽');
        has(c, '春眠不覚暁。 한국어 문장');
        has(c, '<p lang="ar" xml:lang="ar" dir="rtl">هذه جملة باللغة العربية.</p>');
        has(c, 'Control char here:[] and a form feed:[]', 'control characters stripped');
        has(c, '<em>Italic <strong>bold-italic</strong></em>');
        has(c, 'H<sub>2</sub>O'); has(c, 'x<sup>2</sup>');
        has(c, '<span>big</span>'); has(c, '<code>teletype</code>'); has(c, '<abbr title="Archive">ARC</abbr>');
        has(c, '<div class="align-center">A centered line using the center tag.</div>');
        has(c, '<p class="align-right">Right aligned.</p>');
        has(c, '<span>Font tag text.</span>');
        has(c, '<blockquote><p>Outer quote.</p><blockquote><p>Nested quote.</p></blockquote></blockquote>');
        has(c, '<span>Span containing <span>a div</span> and <span>a paragraph</span>.</span>', 'blocks in phrasing become spans');
        has(c, '<ol start="3" type="i"><li>Third</li><li><p>Fourth with paragraph</p></li><li>Stray text in list</li></ol>');
        has(c, '<dl><dt>Term</dt><dd>Definition</dd><dd><p>stray</p></dd></dl>');
        has(c, '<div>Orphan list item</div>');
        has(c, '<caption>A table</caption>'); has(c, '<td colspan="2">Spanning cell</td>');
        has(c, '<pre>  preformatted   text\n    with spacing</pre>');
        has(c, '<img src="images/img1.png" alt="A single pixel" width="1" height="1"/>');
        has(c, '<img src="images/img1.png" alt="Same pixel"/>');
        has(c, '<a class="missing-image" href="https://example.com/drawing.png">[Image: A drawing of a whale]</a>');
        has(c, '<a href="https://archiveofourown.org/works/123">a relative AO3 link</a>');
        has(c, '<a>plain</a>'); has(c, '<a href="mailto:test@example.com">mail</a>');
        has(c, '<a href="https://example.com/outer">Outer link with </a>', 'nested links are split by the HTML parser');
        has(c, 'Spoiler<p>Hidden text</p>', 'unknown elements are unwrapped');
        has(c, '<p id="dup">First id</p><p>Duplicate id</p><p id="id_1numeric">Numeric id</p>');
        has(c, '&lt;script&gt;alert(3)&lt;/script&gt; &amp;amp; ]]&gt;');
        has(c, '<p>Last paragraph.</p>');
        ['<script', '<style', '<iframe', '<audio', '<object', '<form', '<input', '<svg', 'onclick', 'onerror', 'onload',
          'style=', 'javascript:', 'data:image/svg', 'track.png', 'EVIL'].forEach(function (bad) {
          hasNot(c, bad, 'unsafe content in chapter'); hasNot(t, bad, 'unsafe content in title page');
        });
        has(t, 'a removed script and <a>a javascript link</a>');
        has(t, '<dd>Zoë &amp; Łukasz, 李雷/韩梅梅</dd>');
        ['EVIL_HEAD', 'EVIL_BODY', 'EVIL_CLICK', 'EVIL_IMG', 'EVIL_SVG', 'EVIL_BODY_SCRIPT'].forEach(function (k) {
          assert(window[k] === undefined, 'script from uploaded file ran: ' + k);
        });
      });
    });
  });

  test('anonymous Japanese work: language code and byline', function () {
    return fixture('anonymous-japanese.html').then(function (html) {
      var w = RS.parseAO3(html);
      eq(w.title, '月と猫'); eq(w.authors, [{ name: 'Anonymous', url: null }]); eq(w.languageCode, 'ja');
      return convert(html, 'anonymous-japanese.epub');
    }).then(function (res) {
      eq(res.filename, '月と猫 - Anonymous.epub');
      return checkPackaging(res).then(function (f) {
        has(f.opf, '<dc:language>ja</dc:language>');
        return res.read('OEBPS/chapter001.xhtml');
      }).then(function (c) {
        has(c, 'lang="ja" xml:lang="ja"');
        has(c, '月が綺麗ですね、と猫は言わなかった。');
      });
    });
  });

  test('right-to-left work: page progression and dir', function () {
    return fixture('arabic-rtl.html').then(function (html) {
      return convert(html, 'arabic-rtl.epub');
    }).then(function (res) {
      eq(res.work.languageCode, 'ar');
      return checkPackaging(res).then(function (f) {
        has(f.opf, 'page-progression-direction="rtl"');
        return res.read('OEBPS/chapter001.xhtml');
      }).then(function (c) { has(c, 'dir="rtl"'); has(c, 'كان البحر هادئاً'); });
    });
  });

  test('large work: 400 chapters converts quickly', function () {
    return fixture('multichapter-wip.html').then(function (html) {
      var para = '<p>Lorem ipsum dolor sit amet, “consectetur” adipiscing elit — sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud <em>exercitation</em> ullamco.</p>\n';
      var body = '';
      for (var i = 1; i <= 400; i++) {
        body += '<div class="meta group"><h2 class="heading">Chapter ' + i + ': Part ' + i + '</h2></div>\n' +
          '<div class="userstuff">' + new Array(61).join(para) + '</div>\n';
      }
      var big = html.replace(/<div id="chapters" class="userstuff">[\s\S]*?<div id="afterword">/,
        '<div id="chapters" class="userstuff">\n' + body + '</div>\n<div id="afterword">')
        .replace('Chapters: 2/?', 'Chapters: 400/400');
      var start = performance.now();
      return convert(big, 'large.epub').then(function (res) {
        var ms = performance.now() - start;
        eq(res.chapterCount, 400);
        assert(res.zip.file('OEBPS/chapter400.xhtml'), 'last chapter present');
        assert(ms < 15000, 'took ' + Math.round(ms) + ' ms');
        results.push({ name: '  (large work: ' + (big.length / 1048576).toFixed(1) + ' MB HTML → ' +
          (res.data.length / 1048576).toFixed(1) + ' MB EPUB in ' + Math.round(ms) + ' ms)', ok: true, info: true });
        return checkPackaging(res);
      });
    });
  });

  test('rejects empty, binary, non-AO3 and saved web page files', function () {
    var bin = String.fromCharCode.apply(null, [0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 1, 2, 3]);
    return expectParseError('', /empty/)
      .then(function () { return expectParseError('   \n ', /empty/); })
      .then(function () { return expectParseError(bin, /does not look like an HTML file/); })
      .then(function () { return fixture('not-ao3.html'); })
      .then(function (h) { return expectParseError(h, /not look like an AO3 HTML download/); })
      .then(function () { return fixture('saved-work-page.html'); })
      .then(function (h) { return expectParseError(h, /saved AO3 web page/); })
      .then(function () { assert(window.EVIL_NOT_AO3 === undefined, 'script ran'); });
  });

  test('truncated downloads still convert what is there', function () {
    return fixture('multichapter-complete.html').then(function (html) {
      var cut = html.slice(0, html.indexOf('An untitled middle chapter') + 30);
      return convert(cut, 'truncated.epub');
    }).then(function (res) {
      eq(res.chapterCount, 2);
      return checkPackaging(res);
    });
  });

  test('filenames are safe', function () {
    var f = RS.makeFilename({ title: 'A/B: C? "D" <E> | F*', authors: [{ name: 'x\\y' }] });
    eq(f, 'AB C D E F - xy.epub');
    eq(RS.makeFilename({ title: '...', authors: [] }), 'AO3 work.epub');
    var long = RS.makeFilename({ title: new Array(300).join('a'), authors: [{ name: 'b' }] });
    assert(long.length <= 125, 'long filename trimmed');
    eq(RS.makeFilename({ title: 'T', authors: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] }), 'T - a et al.epub');
  });

  // ---------------------------------------------------------------------

  function render() {
    var ol = document.getElementById('results');
    ol.textContent = '';
    results.forEach(function (r) {
      var li = document.createElement('li');
      li.className = r.ok ? 'pass' : 'fail';
      li.textContent = (r.ok ? (r.info ? '' : 'PASS ') : 'FAIL ') + r.name + (r.error ? ': ' + r.error : '');
      ol.appendChild(li);
    });
    var failed = results.filter(function (r) { return !r.ok; }).length;
    var passed = results.filter(function (r) { return r.ok && !r.info; }).length;
    document.getElementById('summary').textContent = passed + ' passed, ' + failed + ' failed';
    document.title = (failed ? 'FAIL' : 'PASS') + ' ReadShift tests';
    return failed;
  }

  tests.reduce(function (p, t) {
    return p.then(function () {
      return Promise.resolve().then(t.fn).then(function () {
        results.push({ name: t.name, ok: true });
      }, function (e) {
        results.push({ name: t.name, ok: false, error: e && e.message || String(e) });
      });
    });
  }, Promise.resolve()).then(function () {
    var failed = render();
    return save('results.json', JSON.stringify({ failed: failed, results: results }, null, 2));
  });
})();
