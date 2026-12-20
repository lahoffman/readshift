/*
 * ReadShift: HTML -> safe XHTML serializer.
 *
 * Input is a DOM node from a DOMParser document (inert: no scripts run,
 * no resources load). Output is a string of well-formed XHTML built from
 * an allow-list of elements and attributes. Nothing from the uploaded
 * file is ever inserted into the website's own DOM.
 */
(function (root) {
  'use strict';

  var RS = root.ReadShift = root.ReadShift || {};

  // Elements dropped together with everything inside them.
  var DROP = toSet('script style iframe frame frameset object embed applet form input button select ' +
    'textarea option optgroup label fieldset legend link meta base head title noscript template ' +
    'svg math audio video source track canvas map area picture dialog portal slot param');

  // Elements kept (possibly renamed). Anything else is unwrapped (children kept).
  var RENAME = {
    center: 'div', font: 'span', strike: 's', big: 'span', tt: 'code', acronym: 'abbr',
    section: 'div', article: 'div', aside: 'div', header: 'div', footer: 'div', nav: 'div',
    main: 'div', blink: 'span', marquee: 'div', nobr: 'span'
  };
  var KEEP = toSet('p br hr em i strong b u s del ins sub sup small span div blockquote ' +
    'h1 h2 h3 h4 h5 h6 ul ol li dl dt dd a img table thead tbody tfoot tr th td caption ' +
    'colgroup col pre code cite q abbr dfn kbd samp var mark bdi bdo time figure figcaption ' +
    'address ruby rt rp wbr');
  var VOID = toSet('br hr img col wbr');
  // Elements whose content model is phrasing content only.
  var PHRASING_PARENTS = toSet('p h1 h2 h3 h4 h5 h6 pre span em i strong b u s del ins sub sup ' +
    'small code cite q abbr dfn kbd samp var mark bdi bdo time ruby rt rp');
  // Elements that are not allowed inside phrasing content.
  var BLOCK = toSet('div p blockquote h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot ' +
    'tr th td caption colgroup col hr pre figure figcaption address');

  var IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
  var AO3_ORIGIN = 'https://archiveofourown.org/';

  function toSet(s) {
    var o = Object.create(null);
    s.split(/\s+/).forEach(function (k) { if (k) o[k] = true; });
    return o;
  }

  // Remove characters that are not allowed in XML 1.0, including lone surrogates.
  function cleanText(str) {
    if (!str) return '';
    str = String(str).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
    if (typeof str.toWellFormed === 'function') return str.toWellFormed();
    var out = '';
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF) {
        var d = str.charCodeAt(i + 1);
        if (d >= 0xDC00 && d <= 0xDFFF) { out += str[i] + str[i + 1]; i++; } else { out += '\uFFFD'; }
      } else if (c >= 0xDC00 && c <= 0xDFFF) {
        out += '\uFFFD';
      } else {
        out += str[i];
      }
    }
    return out;
  }

  function escText(s) {
    return cleanText(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function escAttr(s) {
    return escText(s).replace(/"/g, '&quot;').replace(/[\t\n\r]/g, ' ');
  }

  function collapse(s) {
    return cleanText(s || '').replace(/\s+/g, ' ').trim();
  }

  // Return a safe absolute URL (http, https, mailto) or null.
  function safeUrl(href) {
    if (!href) return null;
    href = String(href).trim();
    var u;
    try { u = new URL(href, AO3_ORIGIN); } catch (e) { return null; }
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') return u.href;
    return null;
  }

  function toNCName(id) {
    id = cleanText(id).trim().replace(/[^A-Za-z0-9_.\-\u00C0-\uFFFF]/g, '_');
    if (!id) return null;
    if (!/^[A-Za-z_\u00C0-\uFFFF]/.test(id)) id = 'id_' + id;
    return id;
  }

  function base64ToBytes(b64) {
    var bin = atob(b64.replace(/\s+/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function sniffImage(b) {
    if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'png';
    if (b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'jpg';
    if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
    if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
        b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
    return null;
  }

  var MEDIA = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

  /*
   * A Book context collects things shared across all documents of one EPUB:
   * embedded images, used ids (kept unique across the whole book so that
   * cross-chapter footnote links can be resolved) and warnings.
   */
  function BookContext() {
    this.images = [];          // {href, mediaType, data}
    this.imageByUri = Object.create(null);
    this.ids = Object.create(null);     // new id -> true
    this.idFile = Object.create(null);  // original id -> {file, id} (first occurrence)
    this.warnings = { externalImages: 0, removedMedia: 0, brokenImages: 0 };
    this.currentFile = null;
    this.docIdMap = null;      // original id -> new id, for the current document
  }

  BookContext.prototype.startDocument = function (file) {
    this.currentFile = file;
    this.docIdMap = Object.create(null);
  };

  BookContext.prototype.claimId = function (orig) {
    var base = toNCName(orig);
    if (!base) return null;
    if (this.docIdMap[orig]) return null; // duplicate within the same document: drop
    var id = base, n = 2;
    while (this.ids[id]) id = base + '-' + (n++);
    this.ids[id] = true;
    this.docIdMap[orig] = id;
    if (!this.idFile[orig]) this.idFile[orig] = { file: this.currentFile, id: id };
    return id;
  };

  BookContext.prototype.addDataImage = function (src) {
    if (this.imageByUri[src]) return this.imageByUri[src];
    var m = /^data:([a-z0-9.+\/-]+)?(;[^,]*)?,(.*)$/is.exec(src);
    if (!m || !/;base64/i.test(m[2] || '')) return null;
    var declared = (m[1] || '').toLowerCase();
    if (!IMAGE_TYPES[declared]) return null;
    var bytes;
    try { bytes = base64ToBytes(m[3]); } catch (e) { return null; }
    var ext = sniffImage(bytes);
    if (!ext) return null;
    var href = 'images/img' + (this.images.length + 1) + '.' + ext;
    this.images.push({ href: href, mediaType: MEDIA[ext], data: bytes });
    this.imageByUri[src] = href;
    return href;
  };

  // Internal links are written as placeholders and resolved once every
  // document has been built (see resolveLinks).
  var LINK_MARK = '\u0001';

  BookContext.prototype.resolveLinks = function (xhtml, file) {
    var self = this;
    return xhtml.replace(/\u0001([^\u0001]*)\u0001/g, function (_, frag) {
      var target = self.idFile[frag];
      if (!target) return '';
      var href = (target.file === file ? '' : target.file) + '#' + target.id;
      return ' href="' + escAttr(href) + '"';
    });
  };

  /*
   * Serialize the children of `node` as safe XHTML.
   */
  function serializeChildren(node, ctx, state) {
    var out = '';
    var kids = node.childNodes;
    for (var i = 0; i < kids.length; i++) out += serializeNode(kids[i], ctx, state, node);
    return out;
  }

  function serializeNode(n, ctx, state, parent) {
    if (n.nodeType === 3) return escText(n.nodeValue);
    if (n.nodeType !== 1) return '';

    var tag = n.localName ? n.localName.toLowerCase() : '';
    if (DROP[tag]) {
      if (tag === 'audio' || tag === 'video' || tag === 'iframe' || tag === 'embed' || tag === 'object') {
        ctx.warnings.removedMedia++;
      }
      return '';
    }

    var name = RENAME[tag] || (KEEP[tag] ? tag : null);
    if (!name) return serializeChildren(n, ctx, state); // unknown: unwrap

    // Keep the output valid: no block elements inside phrasing content.
    if (state.phrasing && BLOCK[name]) {
      if (name === 'hr') return '<br/>';
      if (/^(colgroup|col)$/.test(name)) return '';
      name = 'span';
    }
    // List items and definition parts must sit inside their lists.
    var ptag = parent && parent.localName ? parent.localName.toLowerCase() : '';
    if (name === 'li' && ptag !== 'ul' && ptag !== 'ol' && ptag !== 'menu') name = 'div';
    if ((name === 'dt' || name === 'dd') && ptag !== 'dl') name = 'div';

    if (name === 'a' && state.inLink) return serializeChildren(n, ctx, state);

    var attrs = '';
    var cls = [];

    var align = (n.getAttribute('align') || '').toLowerCase().trim();
    if (tag === 'center') align = 'center';
    if (/^(left|right|center|justify)$/.test(align) && name !== 'img') cls.push('align-' + align);

    var origId = n.getAttribute('id') || (tag === 'a' ? n.getAttribute('name') : null);
    if (origId) {
      var newId = ctx.claimId(origId);
      if (newId) attrs += ' id="' + escAttr(newId) + '"';
    }

    var lang = n.getAttribute('lang');
    if (lang && /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(lang.trim())) {
      attrs += ' lang="' + escAttr(lang.trim()) + '" xml:lang="' + escAttr(lang.trim()) + '"';
    }
    var dir = (n.getAttribute('dir') || '').toLowerCase();
    if (dir === 'rtl' || dir === 'ltr' || dir === 'auto') attrs += ' dir="' + dir + '"';
    var title = n.getAttribute('title');
    if (title && name !== 'img') attrs += ' title="' + escAttr(title) + '"';

    if (name === 'a') {
      var href = n.getAttribute('href');
      if (href && href.trim().charAt(0) === '#') {
        var frag = href.trim().slice(1);
        try { frag = decodeURIComponent(frag); } catch (e) { /* keep as is */ }
        attrs += LINK_MARK + cleanText(frag) + LINK_MARK;
      } else {
        var url = safeUrl(href);
        if (url) attrs += ' href="' + escAttr(url) + '"';
      }
    } else if (name === 'img') {
      return serializeImage(n, ctx, state, attrs);
    } else if (name === 'td' || name === 'th') {
      ['colspan', 'rowspan'].forEach(function (a) {
        var v = n.getAttribute(a);
        if (v && /^\d{1,3}$/.test(v) && +v > 0) attrs += ' ' + a + '="' + v + '"';
      });
    } else if (name === 'ol') {
      var start = n.getAttribute('start');
      if (start && /^-?\d{1,6}$/.test(start)) attrs += ' start="' + start + '"';
      var type = n.getAttribute('type');
      if (type && /^[1aAiI]$/.test(type)) attrs += ' type="' + type + '"';
      if (n.hasAttribute('reversed')) attrs += ' reversed="reversed"';
    } else if (name === 'li') {
      var value = n.getAttribute('value');
      if (value && /^-?\d{1,6}$/.test(value) && ptag === 'ol') attrs += ' value="' + value + '"';
    } else if (name === 'time') {
      var dt = n.getAttribute('datetime');
      if (dt && /^[0-9T:.+\-Z ]{4,40}$/.test(dt)) attrs += ' datetime="' + escAttr(dt) + '"';
    } else if (name === 'bdo') {
      if (!/ dir="(rtl|ltr)"/.test(attrs)) attrs += ' dir="ltr"';
    }

    if (cls.length) attrs += ' class="' + cls.join(' ') + '"';

    if (VOID[name]) return '<' + name + attrs + '/>';

    var childState = {
      phrasing: state.phrasing || !!PHRASING_PARENTS[name],
      inLink: state.inLink || name === 'a'
    };

    var inner;
    if (name === 'ul' || name === 'ol') {
      inner = wrapChildren(n, ctx, childState, 'li', /^(li)$/);
    } else if (name === 'dl') {
      inner = wrapChildren(n, ctx, childState, 'dd', /^(dt|dd)$/);
    } else {
      inner = serializeChildren(n, ctx, childState);
    }
    return '<' + name + attrs + '>' + inner + '</' + name + '>';
  }

  // Wrap stray children of a list in the given item element.
  function wrapChildren(n, ctx, state, wrapper, allowed) {
    var out = '';
    var kids = n.childNodes;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (k.nodeType === 3) {
        if (k.nodeValue.trim()) out += '<' + wrapper + '>' + escText(k.nodeValue) + '</' + wrapper + '>';
        continue;
      }
      if (k.nodeType !== 1) continue;
      var t = k.localName.toLowerCase();
      if (allowed.test(t)) {
        out += serializeNode(k, ctx, state, n);
      } else {
        var s = serializeNode(k, ctx, state, n);
        if (s) out += '<' + wrapper + '>' + s + '</' + wrapper + '>';
      }
    }
    return out;
  }

  function serializeImage(n, ctx, state, attrs) {
    var src = (n.getAttribute('src') || '').trim();
    var alt = n.getAttribute('alt') || '';
    if (/^data:/i.test(src)) {
      var href = ctx.addDataImage(src);
      if (href) {
        var dims = '';
        ['width', 'height'].forEach(function (a) {
          var v = n.getAttribute(a);
          if (v && /^\d{1,5}$/.test(v)) dims += ' ' + a + '="' + v + '"';
        });
        return '<img src="' + escAttr(href) + '" alt="' + escAttr(alt) + '"' + dims + attrs + '/>';
      }
      ctx.warnings.brokenImages++;
      return alt ? '<span class="missing-image">[Image: ' + escText(alt) + ']</span>' : '';
    }
    // External images are never fetched; leave a visible, linked placeholder.
    var url = safeUrl(src);
    if (!url) { ctx.warnings.brokenImages++; return ''; }
    ctx.warnings.externalImages++;
    var label = '[Image' + (alt.trim() ? ': ' + escText(alt.trim()) : '') + ']';
    if (state.inLink) return '<span class="missing-image">' + label + '</span>';
    return '<a class="missing-image" href="' + escAttr(url) + '">' + label + '</a>';
  }

  /*
   * Public: serialize a node's children. `phrasing` should be true when the
   * output will be placed inside an element that only accepts phrasing content.
   */
  function sanitizeChildren(node, ctx, phrasing) {
    if (!node) return '';
    return serializeChildren(node, ctx, { phrasing: !!phrasing, inLink: false }, node);
  }

  RS.BookContext = BookContext;
  RS.sanitizeChildren = sanitizeChildren;
  RS.escText = escText;
  RS.escAttr = escAttr;
  RS.collapse = collapse;
  RS.cleanText = cleanText;
  RS.safeUrl = safeUrl;
})(typeof window !== 'undefined' ? window : this);
