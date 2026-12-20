# ReadShift

**Convert AO3 HTML downloads into EPUB ebooks, entirely in your browser.**

The Archive of Our Own's ebook downloads are sometimes unavailable, but its HTML
download keeps working. ReadShift turns that HTML file into a clean EPUB 3 ebook
with the work's metadata, a title page and a chapter-by-chapter table of
contents. It is a static website with no server, so your files never leave your
device.

> ReadShift is an unofficial community tool. It is not affiliated with, endorsed
> by, or connected to the Archive of Our Own (AO3) or the Organization for
> Transformative Works (OTW).

## Using the converter

1. On AO3, open a work and choose **Download → HTML**. The file always contains
   the entire work, whichever chapter you are on.
2. Open ReadShift (`https://<your-github-username>.github.io/readshift/`) and
   choose or drag in that `.html` file. On iPhone and iPad it is usually in the
   Files app under *Downloads*.
3. Tap **Convert to EPUB**. The EPUB downloads immediately. On phones that
   support it, **Share or open in…** sends it straight to a reading app.
4. Open the EPUB in your reader. For Kindle, upload it with Amazon's
   [Send to Kindle](https://www.amazon.com/sendtokindle).

## What ends up in the EPUB

* **Title page:** title, creators, rating, archive warnings, categories,
  fandoms, relationships, characters, additional tags, language, series,
  collections, publication/update/completion dates, word and chapter counts
  (including whether the work is complete), summary, notes and a link to the
  original work.
* **One XHTML document per chapter**, with chapter titles and numbers, chapter
  summaries, beginning notes and end notes, and the chapter text.
* **Afterword**, when the work has end notes or "works inspired by this one".
* **Navigation:** an EPUB 3 navigation document plus an EPUB 2 NCX, so the table
  of contents works in older readers too.
* **Package metadata** (`content.opf`): title, creators, language, publication
  date, source URL, summary as description, tags as subjects, and series
  information (EPUB 3 `belongs-to-collection` plus Calibre's series fields).

Only metadata that is in the file is used. Nothing is guessed or fetched.

Formatting kept: paragraphs, italics, bold, underline, strikethrough,
superscript and subscript, blockquotes, headings, lists, tables, preformatted
text, alignment (`align="center"` and `<center>` become CSS classes), horizontal
rules and other scene breaks, links, footnote anchors (including links between
chapters), language and text direction markers, and all Unicode text.

The stylesheet is deliberately minimal. It sets no fonts, font sizes or colours,
so the reader's own font, size, background and theme settings always apply.

## How it works

Everything is plain HTML, CSS and JavaScript with no build step:

| File | Purpose |
|---|---|
| `index.html`, `css/style.css` | The page |
| `js/app.js` | File picking, drag and drop, status messages, download and share |
| `js/parser.js` | Reads the AO3 download into a structured work object |
| `js/sanitize.js` | Converts untrusted HTML into safe, valid XHTML |
| `js/epub.js` | Builds the EPUB package |
| `vendor/jszip.min.js` | [JSZip](https://stuk.github.io/jszip/) 3.10.1, pinned and vendored |

1. The file is read locally with the File API.
2. It is parsed with `DOMParser`, which creates an inert document: scripts in
   the file never run and images in it are never loaded.
3. The parser follows the structure of AO3's own download templates
   ([otwcode/otwarchive `app/views/downloads`](https://github.com/otwcode/otwarchive/tree/master/app/views/downloads)):
   `#preface` (tags list, title, byline, summary and notes), `#chapters`
   (a `div.meta` heading block, the `div.userstuff` text and an optional end-notes
   block for each chapter, or a single `div.userstuff` for one-shots) and
   `#afterword`.
4. Rich text goes through an allow-list sanitizer that rebuilds it as XHTML.
   Scripts, styles, event handlers, forms, iframes, media and `javascript:`
   links are removed. Deprecated tags are mapped to valid equivalents, and
   invalid nesting is repaired so the output stays valid.
5. JSZip packages the result with an uncompressed `mimetype` file as the first
   entry, as the EPUB specification requires.

Nothing from the uploaded file is ever inserted into the website itself. The
page's Content Security Policy also sets `connect-src 'none'`, so the page
cannot send network requests even by mistake.

### Why not paste an AO3 link instead?

A static website can't fetch AO3 pages directly. The browser only lets a page
read responses from another site when that site sends CORS headers that allow
it, and AO3 doesn't. Making links work would need a proxy server that downloads
works on users' behalf. That would add hosting, put extra load on AO3, and
undo the privacy model, so ReadShift deliberately sticks to file upload.

## Privacy

* Conversion happens entirely on your device. The file is not uploaded, stored
  or logged.
* No analytics, ads, cookies, trackers, fonts or other third-party resources.
  JSZip is served from this repository, not from a CDN.
* GitHub Pages, like any web host, may keep standard server logs of page visits
  (for example IP addresses). Those logs never include your files.

## Known limitations

* **Images hosted elsewhere are not downloaded.** EPUBs can't load remote images,
  and ReadShift doesn't fetch external resources. Each one is replaced with a
  linked "[Image: alt text]" placeholder. Images embedded directly in the file
  as `data:` URIs (PNG, JPEG, GIF, WebP) are included.
* **Work skins and custom CSS are not carried over**, so stories that rely on a
  skin (chat-message formats, coloured text) will look plainer.
* **Audio, video and embedded iframes are removed.**
* **Saved AO3 web pages** ("Save Page As") are not supported. Use Download → HTML.
* **Language codes** come from a built-in table of AO3 language names. A
  language missing from the table is recorded as `und` (undetermined).
* **No cover image.** AO3 works have none, so the title page comes first.
* Only the first series is written to the package's series metadata. All series
  appear on the title page.

## Compatibility and validation

Automated checks and real reader testing are listed separately:

* **Automated:** the test suite checks parsing and packaging, and
  `tests/check_epub.py` checks ZIP layout, well-formed XML, manifest and spine
  consistency, unique ids, resolvable links, and the absence of scripts and
  remote images. `tests/run.sh` also runs
  [EPUBCheck](https://www.w3.org/publishing/epubcheck/) when it is installed.
  Every fixture's EPUB, and a real AO3 download tested locally, passes
  EPUBCheck 5.4.0 with no errors or warnings.
* **Reading apps:** the output targets Apple Books, Calibre, Kobo and Send to
  Kindle. See the testing notes in the latest release or pull request for which
  apps have actually been tried. Please open an issue if a reader shows
  something wrong.

## Running locally

You need any static web server. With Python 3:

```bash
python3 tests/serve.py
```

Then open <http://localhost:8000/>.

### Tests

The tests run in a real browser against synthetic fixtures in `tests/fixtures/`
(single-chapter, multichapter, work in progress, heavy metadata, notes, Unicode
and unusual formatting, right-to-left text, anonymous works, a generated
400-chapter work, and malformed or unsupported files).

```bash
tests/run.sh              # headless Chrome + structural checks (+ EPUBCheck if installed)
```

Or start `python3 tests/serve.py` and open
<http://localhost:8000/tests/?save=1>. Generated EPUBs are written to
`tests/out/` (gitignored).

To try real AO3 downloads, put them in `samples/` and open
<http://localhost:8000/tests/sample.html?file=NAME.html>. It shows the parsed
metadata and saves the EPUB to `tests/out/`. The `samples/` folder is gitignored.
**Never commit real fanfiction** to the repository. Fixtures must be synthetic
or explicitly licensed.

## Deploying to GitHub Pages

The site uses only relative paths, so it works at a repository subpath such as
`https://<user>.github.io/readshift/`.

1. Push the `main` branch to GitHub.
2. In the repository, go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**,
   choose branch **`main`** and folder **`/ (root)`**, then **Save**.
4. Wait a minute or two. The URL appears at the top of the Pages settings.

The empty `.nojekyll` file tells Pages to serve the files as they are, with no
Jekyll processing. The test files under `tests/` are also published. They are
harmless, but you can move them out of the site if you prefer.

## Contributing

Issues and pull requests are welcome. Please:

* keep it static, dependency-light and build-free;
* add or update a **synthetic** fixture and a test for parser changes;
* run `tests/run.sh` before opening a pull request;
* never attach or commit real fanfiction. Describe the HTML structure, or
  write a small synthetic example that reproduces the problem.

## License

[MIT](LICENSE). JSZip is dual-licensed MIT/GPLv3 and used under MIT.
