/*
 * ReadShift: parser for AO3 "Download > HTML" files.
 *
 * The structure follows the Archive's open-source download templates
 * (otwcode/otwarchive, app/views/downloads/*.html.erb):
 *
 *   #preface   p.message (title + original URL), .meta > dl.tags, h1, .byline,
 *              "Summary" + blockquote, "Notes" + blockquote
 *   #chapters  multichapter: repeated [div.meta (h2.heading, chapter summary/notes),
 *              div.userstuff (content), div.meta#endnotesN]
 *              single chapter: h2.toc-heading + div.userstuff
 *   #afterword #endnotes blockquote, "Works inspired by this one" list
 *
 * Parsing uses DOMParser, which builds an inert document: scripts do not run
 * and no images or other resources are loaded.
 */
(function (root) {
  'use strict';

  var RS = root.ReadShift = root.ReadShift || {};
  var collapse = RS.collapse;

  function ParseError(message) {
    this.name = 'ParseError';
    this.message = message;
  }
  ParseError.prototype = Object.create(Error.prototype);

  // AO3 language names (as shown on the Archive) -> BCP 47 tags.
  var LANGUAGES = {
    'english': 'en', 'español': 'es', 'français': 'fr', 'deutsch': 'de', 'italiano': 'it',
    'português brasileiro': 'pt-BR', 'português europeu': 'pt-PT', 'português': 'pt',
    'русский': 'ru', 'polski': 'pl', 'nederlands': 'nl', 'svenska': 'sv', 'suomi': 'fi',
    'dansk': 'da', 'norsk': 'no', 'íslenska': 'is', 'türkçe': 'tr', 'tiếng việt': 'vi',
    'bahasa indonesia': 'id', 'bahasa malaysia': 'ms', 'filipino': 'fil', 'tagalog': 'tl',
    'čeština': 'cs', 'slovenčina': 'sk', 'magyar': 'hu', 'română': 'ro', 'hrvatski': 'hr',
    'srpski': 'sr', 'српски': 'sr', 'slovenščina': 'sl', 'български': 'bg', 'українська': 'uk',
    'беларуская': 'be', 'ελληνικά': 'el', 'עברית': 'he', 'العربية': 'ar', 'فارسی': 'fa',
    'اردو': 'ur', 'हिन्दी': 'hi', 'বাংলা': 'bn', 'தமிழ்': 'ta', 'ภาษาไทย': 'th', 'ไทย': 'th',
    '日本語': 'ja', '한국어': 'ko', '中文-普通话 國語': 'zh', '中文-广东话 粵語': 'yue', '中文': 'zh',
    '中文-客家话': 'hak', '中文-闽南话 臺語': 'nan', 'català': 'ca', 'euskara': 'eu', 'galego': 'gl',
    'cymraeg': 'cy', 'gaeilge': 'ga', 'gàidhlig': 'gd', 'latina': 'la', 'esperanto': 'eo',
    'lietuvių kalba': 'lt', 'lietuvių': 'lt', 'latviešu valoda': 'lv', 'eesti keel': 'et',
    'eesti': 'et', 'shqip': 'sq', 'bosanski': 'bs', 'македонски': 'mk', 'қазақша': 'kk',
    'монгол': 'mn', 'af soomaali': 'so', 'kiswahili': 'sw', 'afrikaans': 'af', 'lingua latina': 'la',
    'toki pona': 'tok', 'tlhingan-hol': 'tlh', 'ᐃᓄᒃᑎᑐᑦ': 'iu', 'ქართული': 'ka', 'հայերեն': 'hy',
    'azərbaycan dili': 'az', 'o‘zbek': 'uz', "o'zbek": 'uz', 'ייִדיש': 'yi', 'ᏣᎳᎩ ᎦᏬᏂᎯᏍᏗ': 'chr'
  };
  var RTL = { ar: true, he: true, fa: true, ur: true, yi: true };

  // dl.tags labels -> field names. AO3 uses singular or plural depending on count.
  var TAG_FIELDS = {
    'rating': 'ratings', 'ratings': 'ratings',
    'archive warning': 'warnings', 'archive warnings': 'warnings',
    'category': 'categories', 'categories': 'categories',
    'fandom': 'fandoms', 'fandoms': 'fandoms',
    'relationship': 'relationships', 'relationships': 'relationships',
    'character': 'characters', 'characters': 'characters',
    'additional tags': 'additionalTags', 'additional tag': 'additionalTags', 'freeform': 'additionalTags'
  };

  function labelOf(el) {
    return collapse(el.textContent).replace(/:$/, '').trim().toLowerCase();
  }

  function directChildren(el, selector) {
    var out = [];
    if (!el) return out;
    for (var i = 0; i < el.children.length; i++) {
      if (!selector || el.children[i].matches(selector)) out.push(el.children[i]);
    }
    return out;
  }

  // Values of a dd: the text of each link, or the whole text when there are none.
  function ddValues(dd) {
    var links = dd.querySelectorAll('a');
    if (links.length) {
      return Array.prototype.map.call(links, function (a) { return collapse(a.textContent); })
        .filter(Boolean);
    }
    var t = collapse(dd.textContent);
    return t ? [t] : [];
  }

  function parseStats(text) {
    var stats = {};
    var re = /(Published|Updated|Completed|Words|Chapters|Comments|Kudos|Bookmarks|Hits):\s*([^\s]+)/g;
    var m;
    while ((m = re.exec(text))) stats[m[1].toLowerCase()] = m[2];
    return stats;
  }

  /*
   * Walk the children of a .meta block and collect the blockquotes that follow
   * label paragraphs such as <p>Summary</p> or <p>Chapter Notes</p>.
   */
  function labeledBlocks(meta) {
    var blocks = {};
    var label = null;
    directChildren(meta).forEach(function (el) {
      var tag = el.localName;
      if (tag === 'p' && !el.className) {
        var t = labelOf(el);
        if (t.length < 40) { label = t; return; }
      }
      if (tag === 'blockquote' && label) {
        (blocks[label] = blocks[label] || []).push(el);
        return;
      }
      if (tag === 'div' && el.id === 'endnotes') {
        // work-level end notes inside #afterword
        directChildren(el, 'blockquote').forEach(function (bq) {
          (blocks['end notes'] = blocks['end notes'] || []).push(bq);
        });
      }
    });
    return blocks;
  }

  function firstBlock(blocks, names) {
    for (var i = 0; i < names.length; i++) {
      if (blocks[names[i]] && blocks[names[i]].length) return blocks[names[i]][0];
    }
    return null;
  }

  function parseChapterHeading(text) {
    var m = /^Chapter\s+(\d+)\s*(?::\s*([\s\S]*))?$/i.exec(text);
    if (m) return { number: parseInt(m[1], 10), title: collapse(m[2] || '') };
    return { number: null, title: text };
  }

  /*
   * Parse an AO3 HTML download. Returns a plain object with metadata and DOM
   * nodes (from the inert parsed document) for rich-text fields.
   */
  function parseAO3(html) {
    if (typeof html !== 'string' || !html.trim()) {
      throw new ParseError('The file is empty.');
    }
    if (/\u0000/.test(html.slice(0, 2048))) {
      throw new ParseError('This does not look like an HTML file. Please choose the .html file you downloaded from AO3.');
    }

    var doc = new DOMParser().parseFromString(html, 'text/html');
    var preface = doc.getElementById('preface');
    var chaptersEl = doc.getElementById('chapters');
    var afterword = doc.getElementById('afterword');

    if (doc.querySelector('#workskin, #main.works-show, #main.chapters-show')) {
      throw new ParseError('This looks like a saved AO3 web page, not an HTML download. On the work page, use Download → HTML instead.');
    }
    if (!chaptersEl) {
      throw new ParseError('This does not look like an AO3 HTML download. Please choose the .html file you got from a work’s Download → HTML menu.');
    }

    var work = {
      title: '', authors: [], workUrl: null, language: null, languageCode: null, rtl: false,
      ratings: [], warnings: [], categories: [], fandoms: [], relationships: [], characters: [],
      additionalTags: [], series: [], collections: [], otherMeta: [], stats: {},
      summary: null, notes: null, endNotes: null, inspiredBy: [], relatedWorks: [],
      chapters: [], isComplete: null, chaptersPosted: null, chaptersTotal: null,
      problems: []
    };

    var meta = preface ? preface.querySelector('.meta') : null;

    // ---- Title ----
    var h1 = meta && meta.querySelector('h1');
    var msgB = preface && preface.querySelector('p.message b');
    work.title = collapse((h1 && h1.textContent) || (msgB && msgB.textContent) ||
      (doc.querySelector('title') && doc.querySelector('title').textContent) || '') || 'Untitled';

    // ---- Original URL ----
    var msg = preface && preface.querySelector('p.message');
    if (msg) {
      var links = msg.querySelectorAll('a[href]');
      for (var i = 0; i < links.length; i++) {
        var href = links[i].getAttribute('href') || '';
        if (/\/works\/\d+/.test(href)) { work.workUrl = RS.safeUrl(href); break; }
      }
    }

    // ---- Authors ----
    var byline = meta && directChildren(meta, '.byline')[0];
    if (byline) {
      var authorLinks = byline.querySelectorAll('a[rel~="author"]');
      if (!authorLinks.length) authorLinks = byline.querySelectorAll('a');
      if (authorLinks.length) {
        work.authors = Array.prototype.map.call(authorLinks, function (a) {
          return { name: collapse(a.textContent), url: RS.safeUrl(a.getAttribute('href')) };
        }).filter(function (a) { return a.name; });
      } else {
        var bt = collapse(byline.textContent).replace(/^by\s+/i, '');
        if (bt) work.authors = bt.split(/\s*,\s*|\s+and\s+/).filter(Boolean).map(function (n) { return { name: n, url: null }; });
      }
    }

    // ---- Tags and stats ----
    var dl = meta && meta.querySelector('dl.tags');
    if (dl) {
      var currentLabel = null;
      directChildren(dl).forEach(function (el) {
        if (el.localName === 'dt') { currentLabel = labelOf(el); return; }
        if (el.localName !== 'dd' || !currentLabel) return;
        var field = TAG_FIELDS[currentLabel];
        if (field) {
          work[field] = work[field].concat(ddValues(el));
        } else if (currentLabel === 'language') {
          work.language = collapse(el.textContent) || null;
        } else if (currentLabel === 'series') {
          work.series = parseSeries(el);
        } else if (currentLabel === 'collections' || currentLabel === 'collection') {
          work.collections = ddValues(el);
        } else if (currentLabel === 'stats') {
          work.stats = parseStats(collapse(el.textContent));
        } else {
          var v = collapse(el.textContent);
          if (v) work.otherMeta.push({ label: collapse(directPrevDt(el)), value: v });
        }
      });
    }

    if (work.language) {
      var code = LANGUAGES[work.language.toLowerCase()];
      if (!code) {
        // Try the part before a dash, e.g. "中文-普通话 國語" variants.
        var key = work.language.toLowerCase().split(/\s*[-–]\s*/)[0];
        code = LANGUAGES[key] || null;
      }
      work.languageCode = code;
      work.rtl = !!(code && RTL[code.split('-')[0]]);
    }

    if (work.stats.chapters) {
      var cm = /^(\d+)\/(\d+|\?)$/.exec(work.stats.chapters);
      if (cm) {
        work.chaptersPosted = parseInt(cm[1], 10);
        work.chaptersTotal = cm[2] === '?' ? null : parseInt(cm[2], 10);
        work.isComplete = work.chaptersTotal !== null && work.chaptersTotal === work.chaptersPosted;
      }
    }

    // ---- Summary and notes ----
    if (meta) {
      var blocks = labeledBlocks(meta);
      work.summary = firstBlock(blocks, ['summary']);
      work.notes = firstBlock(blocks, ['notes']);
      var rel = directChildren(meta, 'ul')[0];
      if (rel) {
        work.relatedWorks = directChildren(rel, 'li').map(function (li) { return collapse(li.textContent); }).filter(Boolean);
      }
    }

    // ---- Afterword ----
    if (afterword) {
      var aMeta = afterword.querySelector('.meta') || afterword;
      var aBlocks = labeledBlocks(aMeta);
      var en = afterword.querySelector('#endnotes blockquote');
      work.endNotes = en || firstBlock(aBlocks, ['end notes']);
      var dts = afterword.querySelectorAll('dl dt');
      Array.prototype.forEach.call(dts, function (dt) {
        if (/inspired/i.test(dt.textContent)) {
          var sib = dt.nextElementSibling;
          while (sib && sib.localName === 'dd') {
            var t = collapse(sib.textContent);
            if (t) work.inspiredBy.push(t);
            sib = sib.nextElementSibling;
          }
        }
      });
    }

    // ---- Chapters ----
    work.chapters = parseChapters(chaptersEl, work);
    if (!work.chapters.length) {
      throw new ParseError('No chapter text was found in this file. It may be incomplete or not an AO3 HTML download.');
    }

    return work;
  }

  function directPrevDt(dd) {
    var p = dd.previousElementSibling;
    while (p && p.localName !== 'dt') p = p.previousElementSibling;
    return p ? p.textContent.replace(/:\s*$/, '') : '';
  }

  function parseSeries(dd) {
    // "Part 2 of <a>Series A</a>, Part 1 of <a>Series B</a>"
    var out = [];
    var links = dd.querySelectorAll('a');
    Array.prototype.forEach.call(links, function (a) {
      var before = '';
      var n = a.previousSibling;
      if (n && n.nodeType === 3) before = n.nodeValue;
      var m = /Part\s+(\d+)\s+of\s*$/i.exec(before);
      out.push({ name: collapse(a.textContent), position: m ? parseInt(m[1], 10) : null });
    });
    if (!out.length) {
      var t = collapse(dd.textContent);
      var m2 = /^Part\s+(\d+)\s+of\s+(.+)$/i.exec(t);
      if (m2) out.push({ name: m2[2], position: parseInt(m2[1], 10) });
      else if (t) out.push({ name: t, position: null });
    }
    return out;
  }

  function parseChapters(chaptersEl, work) {
    var chapters = [];
    var kids = directChildren(chaptersEl);
    var hasHeadings = kids.some(function (k) {
      return k.localName === 'div' && k.classList.contains('meta') && k.querySelector('h2');
    });

    if (hasHeadings) {
      var cur = null;
      kids.forEach(function (el) {
        if (el.localName !== 'div') return;
        var isMeta = el.classList.contains('meta');
        var h2 = isMeta ? el.querySelector('h2') : null;
        if (isMeta && h2) {
          var heading = collapse(h2.textContent);
          var parsed = parseChapterHeading(heading);
          var blocks = labeledBlocks(el);
          var by = el.querySelector('.byline');
          cur = {
            heading: heading,
            number: parsed.number,
            title: parsed.title,
            byline: by ? collapse(by.textContent) : null,
            summary: firstBlock(blocks, ['chapter summary']),
            notes: firstBlock(blocks, ['chapter notes']),
            endNotes: null,
            content: []
          };
          chapters.push(cur);
        } else if (isMeta && /^endnotes/.test(el.id || '')) {
          if (cur) cur.endNotes = el.querySelector('blockquote');
        } else if (el.classList.contains('userstuff')) {
          if (!cur) {
            cur = { heading: work.title, number: null, title: work.title, byline: null, summary: null, notes: null, endNotes: null, content: [] };
            chapters.push(cur);
          }
          cur.content.push(el);
        }
      });
    } else {
      var content = directChildren(chaptersEl, 'div.userstuff');
      if (!content.length) {
        // Unknown layout: take everything in #chapters except toc headings.
        content = [chaptersEl];
      }
      chapters.push({
        heading: work.title, number: null, title: work.title, byline: null,
        summary: null, notes: null, endNotes: null, content: content, single: true
      });
    }

    // Drop chapters with no content at all (e.g. truncated files) but keep
    // chapters that only have notes.
    return chapters.filter(function (c) {
      var text = c.content.map(function (n) { return n.textContent; }).join('').trim();
      var hasImg = c.content.some(function (n) { return n.querySelector && n.querySelector('img'); });
      return text || hasImg || c.notes || c.endNotes || c.summary;
    });
  }

  RS.ParseError = ParseError;
  RS.parseAO3 = parseAO3;
  RS.LANGUAGES = LANGUAGES;
})(typeof window !== 'undefined' ? window : this);
