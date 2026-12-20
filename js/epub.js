/*
 * ReadShift: EPUB 3 builder.
 *
 * Takes the object returned by ReadShift.parseAO3 and packages it as an
 * EPUB 3 file with JSZip. Also writes an EPUB 2 NCX table of contents for
 * older reading systems.
 */
(function (root) {
  'use strict';

  var RS = root.ReadShift = root.ReadShift || {};
  var esc = RS.escText;
  var escA = RS.escAttr;

  var CSS = [
    '/* Minimal styles: fonts, sizes and colours are left to the reader. */',
    'body { margin: 0; padding: 0 0.5em; }',
    'p { margin: 0 0 0.9em 0; text-indent: 0; }',
    'h1, h2, h3 { text-align: center; line-height: 1.3; hyphens: none; -webkit-hyphens: none; }',
    'h1 { font-size: 1.6em; margin: 1.5em 0 0.5em 0; }',
    'h2.chapter-title { font-size: 1.4em; margin: 1.5em 0 1em 0; }',
    'blockquote { margin: 1em 1.5em; }',
    'hr { border: 0; border-top: 1px solid; width: 40%; margin: 1.5em auto; opacity: 0.6; }',
    'img { max-width: 100%; height: auto; }',
    'table { border-collapse: collapse; max-width: 100%; }',
    'td, th { border: 1px solid; padding: 0.2em 0.4em; vertical-align: top; }',
    'pre { white-space: pre-wrap; }',
    '.align-center { text-align: center; }',
    '.align-right { text-align: right; }',
    '.align-left { text-align: left; }',
    '.align-justify { text-align: justify; }',
    '.titlepage .author { text-align: center; font-size: 1.15em; margin-bottom: 1.5em; }',
    '.titlepage .status { text-align: center; font-style: italic; }',
    '.work-meta { margin: 1.5em 0; }',
    '.work-meta dt { font-weight: bold; margin-top: 0.5em; }',
    '.work-meta dd { margin: 0 0 0 1.5em; }',
    '.section-label { font-weight: bold; margin: 1.5em 0 0.5em 0; }',
    '.notes { margin: 0 0 1.5em 0; }',
    '.chapter-byline { text-align: center; font-style: italic; }',
    '.end-notes { margin-top: 2em; }',
    '.source { margin-top: 2em; font-size: 0.9em; }',
    '.missing-image { font-style: italic; }',
    'nav ol { list-style: none; padding-left: 0; }',
    'nav li { margin: 0.4em 0; }',
    ''
  ].join('\n');

  function xhtml(title, lang, rtl, body) {
    var langAttr = lang ? ' lang="' + escA(lang) + '" xml:lang="' + escA(lang) + '"' : '';
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE html>\n' +
      '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"' +
      langAttr + (rtl ? ' dir="rtl"' : '') + '>\n' +
      '<head>\n<meta charset="UTF-8"/>\n<title>' + esc(title) + '</title>\n' +
      '<link rel="stylesheet" type="text/css" href="style.css"/>\n</head>\n' +
      '<body>\n' + body + '\n</body>\n</html>\n';
  }

  function joinNames(names) {
    if (names.length <= 1) return names.join('');
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }

  function richBlock(node, ctx, cls) {
    var inner = RS.sanitizeChildren(node, ctx, false).trim();
    if (!inner) return '';
    return '<blockquote class="' + cls + '">' + inner + '</blockquote>\n';
  }

  function metaRow(label, values) {
    if (!values || !values.length) return '';
    return '<dt>' + esc(label) + '</dt><dd>' + values.map(esc).join(', ') + '</dd>\n';
  }

  function isoDate(s) {
    return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  }

  function plainText(node) {
    if (!node) return '';
    // Keep paragraph breaks as newlines for dc:description.
    var parts = [];
    var blocks = node.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6');
    if (blocks.length) {
      Array.prototype.forEach.call(blocks, function (b) { var t = RS.collapse(b.textContent); if (t) parts.push(t); });
    } else {
      parts.push(RS.collapse(node.textContent));
    }
    return parts.join('\n\n');
  }

  function uuid() {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    var b = new Uint8Array(16);
    root.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  /* Filename: "Title - Author.epub", safe on every common OS. */
  function makeFilename(work) {
    var authors = work.authors.map(function (a) { return a.name; });
    var base = work.title + (authors.length ? ' - ' + (authors.length > 2 ? authors[0] + ' et al' : authors.join(' & ')) : '');
    base = RS.cleanText(base)
      .replace(/[\\\/:*?"<>|\u0000-\u001F\u007F]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s]+|[.\s]+$/g, '');
    if (base.length > 120) base = base.slice(0, 120).trim();
    return (base || 'AO3 work') + '.epub';
  }

  function buildTitlePage(work, ctx) {
    var b = '<section epub:type="titlepage" class="titlepage">\n';
    b += '<h1 class="title">' + esc(work.title) + '</h1>\n';
    if (work.authors.length) {
      b += '<p class="author">by ' + esc(joinNames(work.authors.map(function (a) { return a.name; }))) + '</p>\n';
    }
    if (work.stats.chapters) {
      var status = work.isComplete === true ? 'Complete' : work.isComplete === false ? 'Work in progress' : '';
      if (status) b += '<p class="status">' + esc(status + ' (' + work.stats.chapters + ' chapters)') + '</p>\n';
    }

    var rows = '';
    rows += metaRow(work.ratings.length > 1 ? 'Ratings' : 'Rating', work.ratings);
    rows += metaRow(work.warnings.length > 1 ? 'Archive Warnings' : 'Archive Warning', work.warnings);
    rows += metaRow(work.categories.length > 1 ? 'Categories' : 'Category', work.categories);
    rows += metaRow(work.fandoms.length > 1 ? 'Fandoms' : 'Fandom', work.fandoms);
    rows += metaRow(work.relationships.length > 1 ? 'Relationships' : 'Relationship', work.relationships);
    rows += metaRow(work.characters.length > 1 ? 'Characters' : 'Character', work.characters);
    rows += metaRow('Additional Tags', work.additionalTags);
    rows += metaRow('Language', work.language ? [work.language] : []);
    rows += metaRow('Series', work.series.map(function (s) {
      return (s.position ? 'Part ' + s.position + ' of ' : '') + s.name;
    }));
    rows += metaRow('Collections', work.collections);
    work.otherMeta.forEach(function (m) { rows += metaRow(m.label, [m.value]); });
    var st = work.stats;
    rows += metaRow('Published', st.published ? [st.published] : []);
    rows += metaRow('Updated', st.updated ? [st.updated] : []);
    rows += metaRow('Completed', st.completed ? [st.completed] : []);
    rows += metaRow('Words', st.words ? [st.words] : []);
    rows += metaRow('Chapters', st.chapters ? [st.chapters] : []);
    if (rows) b += '<dl class="work-meta">\n' + rows + '</dl>\n';

    if (work.summary) {
      var s = richBlock(work.summary, ctx, 'summary');
      if (s) b += '<p class="section-label">Summary</p>\n' + s;
    }
    if (work.notes) {
      var n = richBlock(work.notes, ctx, 'notes');
      if (n) b += '<p class="section-label">Notes</p>\n' + n;
    }
    if (work.endNotes) {
      b += '<p class="see-end-notes"><a href="afterword.xhtml">See the end of the work for more notes.</a></p>\n';
    }
    if (work.relatedWorks.length) {
      b += '<ul class="related">' + work.relatedWorks.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>\n';
    }
    if (work.workUrl) {
      b += '<p class="source">Originally posted on the Archive of Our Own at <a href="' + escA(work.workUrl) + '">' +
        esc(work.workUrl) + '</a>.</p>\n';
    }
    b += '</section>';
    return b;
  }

  function buildChapter(ch, work, ctx) {
    var b = '<section epub:type="chapter" class="chapter">\n';
    b += '<h2 class="chapter-title">' + esc(ch.heading) + '</h2>\n';
    if (ch.byline) b += '<p class="chapter-byline">' + esc(ch.byline) + '</p>\n';
    if (ch.summary) {
      var s = richBlock(ch.summary, ctx, 'notes');
      if (s) b += '<p class="section-label">Chapter Summary</p>\n' + s;
    }
    if (ch.notes) {
      var n = richBlock(ch.notes, ctx, 'notes');
      if (n) b += '<p class="section-label">Chapter Notes</p>\n' + n;
    }
    ch.content.forEach(function (node) {
      // Single-chapter fallback passes #chapters itself; skip its hidden heading.
      var clone = node;
      if (node.id === 'chapters') {
        clone = node.cloneNode(true);
        Array.prototype.forEach.call(clone.querySelectorAll('.toc-heading'), function (h) { h.remove(); });
      }
      b += '<div class="chapter-text">\n' + RS.sanitizeChildren(clone, ctx, false) + '\n</div>\n';
    });
    if (ch.endNotes) {
      var e = richBlock(ch.endNotes, ctx, 'notes');
      if (e) b += '<div class="end-notes">\n<p class="section-label">Chapter End Notes</p>\n' + e + '</div>\n';
    }
    b += '</section>';
    return b;
  }

  function buildAfterword(work, ctx) {
    var b = '<section epub:type="afterword" class="afterword">\n<h2 class="chapter-title">Afterword</h2>\n';
    if (work.endNotes) {
      var e = richBlock(work.endNotes, ctx, 'notes');
      if (e) b += '<p class="section-label">End Notes</p>\n' + e;
    }
    if (work.inspiredBy.length) {
      b += '<p class="section-label">Works inspired by this one</p>\n<ul>' +
        work.inspiredBy.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>\n';
    }
    b += '</section>';
    return b;
  }

  /*
   * Build the EPUB. Returns a promise for
   *   { data, filename, docs, warnings, chapterCount }
   * where data is a Blob (default) or Uint8Array (options.type = 'uint8array').
   */
  function buildEpub(work, options) {
    options = options || {};
    if (typeof root.JSZip === 'undefined') return Promise.reject(new Error('JSZip failed to load.'));

    var ctx = new RS.BookContext();
    var lang = work.languageCode;
    var rtl = work.rtl;
    var docs = []; // {id, href, title, body, nav}

    ctx.startDocument('title.xhtml');
    docs.push({ id: 'titlepage', href: 'title.xhtml', title: work.title, nav: 'Title Page', body: buildTitlePage(work, ctx) });

    var pad = String(work.chapters.length).length < 3 ? 3 : String(work.chapters.length).length;
    work.chapters.forEach(function (ch, i) {
      var num = ('000000' + (i + 1)).slice(-pad);
      var href = 'chapter' + num + '.xhtml';
      ctx.startDocument(href);
      docs.push({ id: 'chapter' + num, href: href, title: ch.heading, nav: ch.heading, body: buildChapter(ch, work, ctx) });
    });

    if (work.endNotes || work.inspiredBy.length) {
      ctx.startDocument('afterword.xhtml');
      docs.push({ id: 'afterword', href: 'afterword.xhtml', title: 'Afterword', nav: 'Afterword', body: buildAfterword(work, ctx) });
    }

    docs.forEach(function (d) {
      d.xhtml = xhtml(d.title, lang, rtl, ctx.resolveLinks(d.body, d.href));
    });

    var identifier = work.workUrl || ('urn:uuid:' + uuid());
    var modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    var dcLang = lang || 'und';

    // ---- OPF ----
    var md = '';
    md += '<dc:identifier id="bookid">' + esc(identifier) + '</dc:identifier>\n';
    md += '<dc:title id="title">' + esc(work.title) + '</dc:title>\n';
    work.authors.forEach(function (a, i) {
      md += '<dc:creator id="creator' + (i + 1) + '">' + esc(a.name) + '</dc:creator>\n';
      md += '<meta refines="#creator' + (i + 1) + '" property="role" scheme="marc:relators">aut</meta>\n';
    });
    md += '<dc:language>' + esc(dcLang) + '</dc:language>\n';
    var pub = isoDate(work.stats.published);
    if (pub) md += '<dc:date>' + pub + '</dc:date>\n';
    if (work.workUrl) md += '<dc:source>' + esc(work.workUrl) + '</dc:source>\n';
    var desc = plainText(work.summary);
    if (desc) md += '<dc:description>' + esc(desc) + '</dc:description>\n';
    var subjects = [].concat(work.fandoms, work.relationships, work.characters, work.additionalTags);
    var seen = Object.create(null);
    subjects.forEach(function (s) {
      if (seen[s]) return;
      seen[s] = true;
      md += '<dc:subject>' + esc(s) + '</dc:subject>\n';
    });
    md += '<meta property="dcterms:modified">' + modified + '</meta>\n';
    if (work.series.length) {
      var sr = work.series[0];
      md += '<meta property="belongs-to-collection" id="series1">' + esc(sr.name) + '</meta>\n';
      md += '<meta refines="#series1" property="collection-type">series</meta>\n';
      if (sr.position) md += '<meta refines="#series1" property="group-position">' + sr.position + '</meta>\n';
      md += '<meta name="calibre:series" content="' + escA(sr.name) + '"/>\n';
      if (sr.position) md += '<meta name="calibre:series_index" content="' + sr.position + '"/>\n';
    }

    var manifest = '';
    manifest += '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>\n';
    manifest += '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>\n';
    manifest += '<item id="css" href="style.css" media-type="text/css"/>\n';
    docs.forEach(function (d) {
      manifest += '<item id="' + d.id + '" href="' + d.href + '" media-type="application/xhtml+xml"/>\n';
    });
    ctx.images.forEach(function (img, i) {
      manifest += '<item id="img' + (i + 1) + '" href="' + img.href + '" media-type="' + img.mediaType + '"/>\n';
    });

    var spine = docs.map(function (d) { return '<itemref idref="' + d.id + '"/>'; }).join('\n');

    var opf = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="' + escA(dcLang) + '"' +
      (rtl ? ' dir="rtl"' : '') + '>\n' +
      '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n' + md + '</metadata>\n' +
      '<manifest>\n' + manifest + '</manifest>\n' +
      '<spine toc="ncx"' + (rtl ? ' page-progression-direction="rtl"' : '') + '>\n' + spine + '\n</spine>\n' +
      '</package>\n';

    // ---- Navigation document ----
    var navList = docs.map(function (d) {
      return '<li><a href="' + d.href + '">' + esc(d.nav) + '</a></li>';
    }).join('\n');
    var firstChapter = docs[1] ? docs[1].href : docs[0].href;
    var navBody = '<nav epub:type="toc" id="toc">\n<h1>Contents</h1>\n<ol>\n' + navList + '\n</ol>\n</nav>\n' +
      '<nav epub:type="landmarks" id="landmarks" hidden="hidden">\n<h2>Landmarks</h2>\n<ol>\n' +
      '<li><a epub:type="titlepage" href="title.xhtml">Title Page</a></li>\n' +
      '<li><a epub:type="bodymatter" href="' + firstChapter + '">Start of Content</a></li>\n' +
      '</ol>\n</nav>';
    var nav = xhtml('Contents', lang, rtl, navBody);

    // ---- NCX (EPUB 2 compatibility) ----
    var ncx = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\n' +
      '<head>\n<meta name="dtb:uid" content="' + escA(identifier) + '"/>\n<meta name="dtb:depth" content="1"/>\n' +
      '<meta name="dtb:totalPageCount" content="0"/>\n<meta name="dtb:maxPageNumber" content="0"/>\n</head>\n' +
      '<docTitle><text>' + esc(work.title) + '</text></docTitle>\n<navMap>\n' +
      docs.map(function (d, i) {
        return '<navPoint id="np' + (i + 1) + '" playOrder="' + (i + 1) + '"><navLabel><text>' + esc(d.nav) +
          '</text></navLabel><content src="' + d.href + '"/></navPoint>';
      }).join('\n') + '\n</navMap>\n</ncx>\n';

    var container = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n' +
      '<rootfiles>\n<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>\n</rootfiles>\n' +
      '</container>\n';

    // ---- ZIP ----
    var zip = new root.JSZip();
    // The mimetype file must be first and stored without compression.
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    zip.file('META-INF/container.xml', container);
    zip.file('OEBPS/content.opf', opf);
    zip.file('OEBPS/nav.xhtml', nav);
    zip.file('OEBPS/toc.ncx', ncx);
    zip.file('OEBPS/style.css', CSS);
    docs.forEach(function (d) { zip.file('OEBPS/' + d.href, d.xhtml); });
    ctx.images.forEach(function (img) { zip.file('OEBPS/' + img.href, img.data, { binary: true, compression: 'STORE' }); });

    return zip.generateAsync({
      type: options.type || 'blob',
      mimeType: 'application/epub+zip',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    }).then(function (data) {
      return {
        data: data,
        filename: makeFilename(work),
        warnings: ctx.warnings,
        imageCount: ctx.images.length,
        chapterCount: work.chapters.length
      };
    });
  }

  RS.buildEpub = buildEpub;
  RS.makeFilename = makeFilename;

  /* Convenience: HTML string -> EPUB result. */
  RS.convert = function (html, options) {
    var work;
    try { work = RS.parseAO3(html); } catch (e) { return Promise.reject(e); }
    return buildEpub(work, options).then(function (res) { res.work = work; return res; });
  };
})(typeof window !== 'undefined' ? window : this);
