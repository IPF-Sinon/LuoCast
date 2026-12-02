//! Custom protocols for deck assets.
//!
//! OWNER: subagent-rust-data
//!
//! deck:// serves a converted PDF and must answer Range requests, because pdf.js
//! streams instead of downloading. pptx:// serves individual OOXML parts to the
//! native renderer. Both are cross-origin from the page, so both must carry CORS
//! headers; the spike proved this the hard way with a bare "Failed to fetch".

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{AppHandle, Manager};

use crate::commands::AppState;

/// Serve a converted deck PDF, honouring Range.
pub fn handle_deck(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    if *request.method() == Method::OPTIONS {
        return preflight();
    }

    // The URL shape is /<deckId>/deck.pdf, as commands::deck_url builds it.
    let Some((deck_id, rest)) = split_path(request.uri().path()) else {
        return not_found("missing deck id");
    };
    if !is_safe_id(&deck_id) {
        return not_found("no such deck");
    }

    // /raw serves a deck the WASM parser reads whole, straight from its original file.
    if rest == "raw" {
        return serve_raw_deck(app, &deck_id, request);
    }
    if rest != "deck.pdf" {
        return not_found("no such deck");
    }

    let path = crate::paths::cache_dir(app).join(&deck_id).join("deck.pdf");
    serve_file_with_range(&path, "application/pdf", request)
}

/// Stream a deck's original bytes.
///
/// The WASM parser reads a whole presentation rather than individual archive parts, so a
/// deck it opens is fetched through this route instead of pptx://. Served from the
/// registered path rather than from the archive, so a format with no archive — a legacy
/// CFB .ppt, or an .odp read whole — behaves the same as a .pptx.
///
/// Range is honoured through the same helper the PDF route uses: a 10 MB deck read by a
/// streaming parser benefits from partial reads exactly as a PDF does.
fn serve_raw_deck(app: &AppHandle, deck_id: &str, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = {
        let state = app.state::<AppState>();
        let decks = match state.native_decks.lock() {
            Ok(decks) => decks,
            Err(_) => return internal_error("deck registry is poisoned"),
        };
        let Some(deck) = decks.get(deck_id) else {
            return not_found("no such deck");
        };
        // The path was resolved when the user opened the deck and is read back here rather
        // than re-derived from the id, which is a hash and cannot be reversed.
        std::path::PathBuf::from(&deck.path)
    };

    // application/octet-stream, not a format-specific type: the caller reads the bytes and
    // hands them to the parser. A browser that decided to render this as a document instead
    // of passing the buffer along would be the wrong behaviour.
    serve_file_with_range(&path, "application/octet-stream", request)
}

/// Serve one part of a natively opened PPTX.
pub fn handle_pptx(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    if *request.method() == Method::OPTIONS {
        return preflight();
    }

    // The URL shape is /<deckId>/<part...>, as commands::pptx_url builds it.
    let Some((deck_id, part_path)) = split_path(request.uri().path()) else {
        return not_found("missing deck id");
    };
    if part_path.is_empty() {
        return not_found("missing part path");
    }
    // A part path is archive-internal, so any traversal segment means the caller is
    // asking for something outside the deck. Refusing is the whole point of the check.
    if has_traversal(&part_path) {
        return bad_request("part path escapes the archive");
    }
    if !is_safe_id(&deck_id) {
        return not_found("no such deck");
    }

    let bytes = {
        let state = app.state::<AppState>();
        let decks = match state.native_decks.lock() {
            Ok(decks) => decks,
            Err(_) => return internal_error("deck registry is poisoned"),
        };
        let Some(deck) = decks.get(&deck_id) else {
            return not_found("no such deck");
        };
        // A deck registered without an archive has no parts: it is read whole over
        // deck://<id>/raw instead, so a part request for it is a request for something
        // that does not exist.
        let Some(vfs) = deck.vfs.as_ref() else {
            return not_found("this deck has no parts");
        };
        match vfs.read(&part_path) {
            Ok(bytes) => bytes,
            Err(_) => return not_found("no such part"),
        }
    };

    // A TIFF cannot be drawn by any webview: Chromium has no decoder for it, so an
    // <img> pointed at one shows the broken-image icon. Deck masters still use it for
    // the odd legacy logo, so transcode on the way out rather than asking the renderer
    // to care. Everything else is served untouched.
    if is_tiff(&part_path) {
        if let Some(png) = transcode_tiff_to_png(&deck_id, &part_path, &bytes) {
            return serve_bytes(png.as_slice(), "image/png")
        }
        // A TIFF we cannot decode falls through to the original bytes. That still shows
        // a broken image, but it is the same broken image as before, and it keeps the
        // failure somewhere the renderer's own onError can hide it.
        return serve_bytes(&bytes, content_type_for(&part_path))
    }

    serve_bytes(&bytes, content_type_for(&part_path))
}

/// Whether a part is a TIFF, by extension.
///
/// By extension rather than by magic bytes: the part path is what the renderer asked
/// for, and a deck that names its TIFF something else is already malformed.
fn is_tiff(part_path: &str) -> bool {
    let lower = part_path.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or_default();
    ext == "tif" || ext == "tiff"
}

/// Decoded PNGs, keyed by deck id and part path.
///
/// A deck's master image is referenced from every slide, so without this the same
/// handful of TIFFs is decoded once per page turn: 62 decodes of a scan to show one
/// logo that never changed.
///
/// `Mutex<HashMap>` rather than anything lock-free: the map is read once per image
/// request and written once per distinct image, so contention is nil and the simpler
/// structure is the right one. The guard is dropped before the response is built, so a
/// slow encode never holds the lock across the response path.
///
/// Bounded by distinct image count rather than by bytes. A deck holds a fixed, small
/// number of parts, and the key includes the deck id, so opening decks in sequence
/// would otherwise accumulate every one of their images for the life of the process.
/// Entries from other decks are dropped when a new deck is first transcoded.
fn tiff_cache() -> &'static Mutex<HashMap<String, Arc<Vec<u8>>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Arc<Vec<u8>>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The deck whose images the cache currently holds.
fn tiff_cache_deck() -> &'static Mutex<Option<String>> {
    static DECK: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    DECK.get_or_init(|| Mutex::new(None))
}

/// Transcode a TIFF part to PNG, through the cache.
///
/// `None` means the bytes are not a TIFF the decoder accepts. The caller then serves the
/// original, which is what the renderer's onError exists to hide.
fn transcode_tiff_to_png(deck_id: &str, part_path: &str, bytes: &[u8]) -> Option<Arc<Vec<u8>>> {
    let key = format!("{deck_id}/{part_path}");

    // A deck switch drops the previous deck's images. Done under the deck lock first so
    // the two locks are never held in the opposite order anywhere.
    {
        let mut current = match tiff_cache_deck().lock() {
            Ok(guard) => guard,
            Err(_) => return None,
        };
        if current.as_deref() != Some(deck_id) {
            if let Ok(mut cache) = tiff_cache().lock() {
                cache.clear();
            }
            *current = Some(deck_id.to_string());
        }
    }

    // A poisoned cache is not worth failing the request over: decoding again is correct,
    // just slower, so both the read and the write treat a poisoned lock as a miss.
    if let Ok(cache) = tiff_cache().lock() {
        if let Some(hit) = cache.get(&key) {
            // Cloning the Arc, not the bytes: a hit must not copy the PNG, or the cache
            // has bought nothing but a longer-lived copy.
            return Some(Arc::clone(hit));
        }
    }

    let decoded = image::load_from_memory_with_format(bytes, image::ImageFormat::Tiff).ok()?;
    let mut png: Vec<u8> = Vec::new();
    decoded
        .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .ok()?;

    let png = Arc::new(png);
    if let Ok(mut cache) = tiff_cache().lock() {
        cache.insert(key, Arc::clone(&png));
    }
    Some(png)
}

/// Answer a CORS preflight.
///
/// Without this the browser reports a bare "Failed to fetch" and the real request is
/// never sent, which is exactly how the spike lost an afternoon.

/// Serve the user's custom home page assets.
///
/// URL shapes:
///   /asset/idle, /asset/drag, /asset/drag-badge — the user's replacement images
///   /custom/<relative path>       — files under the folder of the user's chosen HTML
///
/// The second form is why this exists: a local .html opened as file:// cannot fetch its own
/// css or images under the webview's security model, so the host serves the folder over
/// http instead. That makes path containment a security boundary rather than a tidiness
/// rule, and it is enforced before anything is read from disk.
pub fn handle_home(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    if *request.method() == Method::OPTIONS {
        return preflight();
    }

    let Some((head, rest)) = split_path(request.uri().path()) else {
        return not_found("missing home path");
    };

    match head.as_str() {
        "asset" => {
            let settings = crate::settings::load(app);
            let chosen = match rest.as_str() {
                "idle" => &settings.home.idle_image_path,
                "drag" => &settings.home.drag_image_path,
                "drag-badge" => &settings.home.drag_badge_image_path,
                _ => return not_found("no such home asset"),
            };
            if chosen.is_empty() {
                return not_found("no custom image is set");
            }
            let path = std::path::Path::new(chosen);
            if !path.is_file() {
                return not_found("the custom image is missing");
            }
            let mime = content_type_for(chosen);
            serve_file_with_range(path, mime, request)
        }
        "custom" => {
            let settings = crate::settings::load(app);
            let entry = settings.home.custom_html_path;
            if entry.is_empty() {
                return not_found("no custom home page is set");
            }
            let entry_path = std::path::Path::new(&entry);
            let Some(root) = entry_path.parent() else {
                return not_found("the custom home page has no folder");
            };
            if rest.is_empty() || has_traversal(&rest) {
                return bad_request("home path escapes the chosen folder");
            }
            let candidate = root.join(&rest);
            // A symlink inside the folder can still point outside it, so the resolved path
            // is checked rather than trusting the lexical one.
            let Ok(resolved) = candidate.canonicalize() else {
                return not_found("no such home file");
            };
            let Ok(root_real) = root.canonicalize() else {
                return not_found("the custom home folder is missing");
            };
            if !resolved.starts_with(&root_real) {
                return bad_request("home path escapes the chosen folder");
            }
            if !resolved.is_file() {
                return not_found("no such home file");
            }
            let mime = content_type_for(&resolved.to_string_lossy());
            serve_file_with_range(&resolved, mime, request)
        }
        _ => not_found("no such home route"),
    }
}

fn preflight() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
        .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range, Accept-Ranges")
        .body(Vec::new())
        .unwrap_or_default()
}

/// Serve a file, honouring a byte Range when one is asked for.
///
/// This is the logic the spike verified end to end: 206 plus Content-Range for a
/// range, a plain 200 otherwise, and CORS on both so the page can read the response.
fn serve_file_with_range(
    path: &Path,
    content_type: &str,
    request: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let mut file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(_) => return not_found("no such file"),
    };

    let total = file.metadata().map(|m| m.len()).unwrap_or(0);

    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| parse_range(value, total));

    match range {
        Some((start, end)) => {
            let len = end - start + 1;
            if file.seek(SeekFrom::Start(start)).is_err() {
                return internal_error("seek failed");
            }
            // Read exactly the requested window. A single read() may return short, and a
            // body shorter than the Content-Range claims is what makes pdf.js give up.
            let mut buf = Vec::with_capacity(len as usize);
            let mut window = file.take(len);
            let _ = window.read_to_end(&mut buf);
            let read = buf.len();

            Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, content_type)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"))
                .header(header::CONTENT_LENGTH, read.to_string())
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range, Accept-Ranges")
                .body(buf)
                .unwrap_or_default()
        }
        None => {
            let mut buf = Vec::new();
            let _ = file.read_to_end(&mut buf);
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, content_type)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, total.to_string())
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range, Accept-Ranges")
                .body(buf)
                .unwrap_or_default()
        }
    }
}

/// Serve an in-memory part. Parts are small, so no range handling is needed.
fn serve_bytes(bytes: &[u8], content_type: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, bytes.len().to_string())
        .header(header::CACHE_CONTROL, "no-cache")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range, Accept-Ranges")
        .body(bytes.to_vec())
        .unwrap_or_default()
}

fn not_found(message: &str) -> Response<Vec<u8>> {
    plain(StatusCode::NOT_FOUND, message)
}

fn bad_request(message: &str) -> Response<Vec<u8>> {
    plain(StatusCode::BAD_REQUEST, message)
}

fn internal_error(message: &str) -> Response<Vec<u8>> {
    plain(StatusCode::INTERNAL_SERVER_ERROR, message)
}

/// A short plain-text response. The body is deliberately tiny: it is read by a
/// developer or a log, never by the UI.
fn plain(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(message.as_bytes().to_vec())
        .unwrap_or_default()
}

/// Parse a Range header into an inclusive byte interval.
///
/// Only the single-interval form is supported, because pdf.js only ever asks for
/// one. A suffix range (bytes=-500) and a multi-range request are both reported as
/// unsupported, which makes the caller fall back to the whole file rather than
/// answering something the client did not ask for.
fn parse_range(value: &str, total: u64) -> Option<(u64, u64)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    if total == 0 {
        return None;
    }

    let mut parts = spec.split('-');
    let start_raw = parts.next()?.trim();
    let end_raw = parts.next()?.trim();
    // A third part means a multi-range request such as "bytes=0-1,4-5".
    if parts.next().is_some() {
        return None;
    }
    // A suffix range has no start, and is not supported.
    if start_raw.is_empty() {
        return None;
    }

    let start: u64 = start_raw.parse().ok()?;
    let last = total - 1;
    let end = if end_raw.is_empty() {
        last
    } else {
        end_raw.parse::<u64>().ok()?.min(last)
    };
    if start > end {
        return None;
    }
    Some((start, end))
}

/// Split a request path into its deck id and the rest, percent-decoded.
fn split_path(path: &str) -> Option<(String, String)> {
    let trimmed = path.trim_start_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let mut parts = trimmed.splitn(2, '/');
    let deck_id = decode_percent(parts.next()?);
    let rest = parts.next().map(decode_percent).unwrap_or_default();
    Some((deck_id, rest))
}

/// A deck id is a hex uuid; anything with a separator or a dot is not one.
fn is_safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Whether a decoded part path tries to leave the archive.
fn has_traversal(path: &str) -> bool {
    path.contains("..")
}

/// Decode %XX escapes. An escape that is not valid hex is kept literally, because
/// the only paths that arrive here are internal part names.
fn decode_percent(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0usize;
    while at < bytes.len() {
        if bytes[at] == b'%' && at + 2 < bytes.len() {
            let high = (bytes[at + 1] as char).to_digit(16);
            let low = (bytes[at + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                out.push((high * 16 + low) as u8);
                at += 3;
                continue;
            }
        }
        out.push(bytes[at]);
        at += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The type a part is served as.
///
/// A slide references images, audio and video, and the webview decides whether it can
/// decode a part from this header alone. Serving everything as text/plain meant every
/// embedded picture and every sound failed to load.
fn content_type_for(part_path: &str) -> &'static str {
    let lower = part_path.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or_default();
    match ext {
        "xml" | "rels" => "application/xml",
        "png" => "image/png",
        "jpg" | "jpeg" | "jpe" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "ico" => "image/x-icon",
        "emf" => "image/emf",
        "wmf" => "image/wmf",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "avi" => "video/x-msvideo",
        "mov" => "video/quicktime",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_closed_range() {
        assert_eq!(parse_range("bytes=0-1023", 4096), Some((0, 1023)));
    }

    #[test]
    fn an_open_range_runs_to_the_end() {
        assert_eq!(parse_range("bytes=100-", 4096), Some((100, 4095)));
    }

    #[test]
    fn a_suffix_range_is_unsupported() {
        // pdf.js never asks for one, and guessing at the semantics would answer a
        // question the client did not ask.
        assert_eq!(parse_range("bytes=-500", 4096), None);
    }

    #[test]
    fn malformed_ranges_are_unsupported() {
        assert_eq!(parse_range("", 4096), None);
        assert_eq!(parse_range("bytes=", 4096), None);
        assert_eq!(parse_range("bytes=abc-def", 4096), None);
        assert_eq!(parse_range("items=0-10", 4096), None);
        assert_eq!(parse_range("bytes=0-1,4-5", 4096), None);
        assert_eq!(parse_range("bytes=10", 4096), None);
    }

    #[test]
    fn an_inverted_range_is_unsupported() {
        assert_eq!(parse_range("bytes=200-100", 4096), None);
    }

    #[test]
    fn an_end_past_the_file_is_clamped() {
        assert_eq!(parse_range("bytes=4000-9999", 4096), Some((4000, 4095)));
    }

    #[test]
    fn an_empty_file_has_no_range() {
        assert_eq!(parse_range("bytes=0-10", 0), None);
    }

    #[test]
    fn splits_a_deck_path() {
        let (id, rest) = split_path("/abc123/deck.pdf").unwrap();
        assert_eq!(id, "abc123");
        assert_eq!(rest, "deck.pdf");
    }

    #[test]
    fn splits_a_nested_part_path() {
        let (id, rest) = split_path("/abc123/ppt/slides/slide1.xml").unwrap();
        assert_eq!(id, "abc123");
        assert_eq!(rest, "ppt/slides/slide1.xml");
    }

    #[test]
    fn recognises_a_tiff_by_extension() {
        assert!(is_tiff("ppt/media/image3.tiff"));
        assert!(is_tiff("ppt/media/image3.TIF"));
        assert!(is_tiff("ppt/media/image3.tif"));
        // Anything else is served untouched, including names that merely start with the
        // same letters.
        assert!(!is_tiff("ppt/media/image3.png"));
        assert!(!is_tiff("ppt/media/tiff.png"));
        assert!(!is_tiff("ppt/slides/slide1.xml"));
    }

    /// A tiny TIFF, built in memory rather than checked in as a fixture.
    fn sample_tiff() -> Vec<u8> {
        let mut tiff: Vec<u8> = Vec::new();
        image::DynamicImage::new_rgb8(2, 2)
            .write_to(&mut std::io::Cursor::new(&mut tiff), image::ImageFormat::Tiff)
            .expect("encode the fixture");
        tiff
    }

    #[test]
    fn transcodes_a_tiff_to_png() {
        let _serial = CACHE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let png = transcode_tiff_to_png("deck1", "ppt/media/image3.tiff", &sample_tiff())
            .expect("transcode succeeds");
        // The PNG magic number: this asserts the bytes really are PNG, not merely that
        // something non-empty came back.
        assert_eq!(&png[..8], &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
    }

    /// Held by the cache tests so they cannot clear each other's deck entry.
    ///
    /// The cache is process-global and keyed by deck id, and switching deck drops every
    /// entry. Cargo runs tests in parallel threads, so the other two tests here — which use
    /// their own deck ids — were evicting this one between its two calls, and the Arc
    /// identity check failed for a reason that had nothing to do with the cache being wrong.
    static CACHE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn a_second_request_for_the_same_tiff_is_served_from_the_cache() {
        let _serial = CACHE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tiff = sample_tiff();
        let first = transcode_tiff_to_png("deck-cache", "ppt/media/a.tiff", &tiff)
            .expect("first transcode");
        let second = transcode_tiff_to_png("deck-cache", "ppt/media/a.tiff", &tiff)
            .expect("second transcode");
        // Arc identity is the proof that the second call did not decode again.
        assert!(Arc::ptr_eq(&first, &second));
    }

    #[test]
    fn undecodable_bytes_are_reported_as_such() {
        let _serial = CACHE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // The caller falls back to serving the original, which the renderer hides.
        assert!(transcode_tiff_to_png("deck2", "ppt/media/bad.tiff", b"not a tiff").is_none());
    }

    #[test]
    fn decodes_percent_escapes_in_a_part_path() {
        let (_, rest) = split_path("/abc123/ppt/media/image%201.png").unwrap();
        assert_eq!(rest, "ppt/media/image 1.png");
    }

    #[test]
    fn rejects_a_path_with_no_deck_id() {
        assert!(split_path("/").is_none());
        assert!(split_path("").is_none());
    }

    #[test]
    fn traversal_in_a_part_path_is_detected() {
        assert!(has_traversal("../../etc/passwd"));
        assert!(has_traversal("ppt/../../x.xml"));
        assert!(!has_traversal("ppt/slides/slide1.xml"));
    }

    #[test]
    fn a_deck_id_must_look_like_one() {
        assert!(is_safe_id("9f8a1c2d3e4f"));
        assert!(is_safe_id("9F8A-1C2D"));
        assert!(!is_safe_id(""));
        assert!(!is_safe_id("../escape"));
        assert!(!is_safe_id("a/b"));
        assert!(!is_safe_id("a.b"));
    }

    #[test]
    fn ooxml_markup_is_served_as_xml() {
        assert_eq!(content_type_for("ppt/slides/slide1.xml"), "application/xml");
        assert_eq!(content_type_for("ppt/_rels/presentation.xml.rels"), "application/xml");
    }

    #[test]
    fn media_parts_get_a_type_the_webview_can_decode() {
        // Serving these as text/plain is why embedded pictures and sounds never
        // loaded: the webview decides whether it can decode a part from this header.
        assert_eq!(content_type_for("ppt/media/image1.png"), "image/png");
        assert_eq!(content_type_for("ppt/media/image2.JPG"), "image/jpeg");
        assert_eq!(content_type_for("ppt/media/logo.svg"), "image/svg+xml");
        assert_eq!(content_type_for("ppt/media/clip.mp3"), "audio/mpeg");
        assert_eq!(content_type_for("ppt/media/movie.mp4"), "video/mp4");
    }

    #[test]
    fn unknown_parts_fall_back_to_octet_stream() {
        assert_eq!(content_type_for("ppt/media/blob.bin"), "application/octet-stream");
    }

    #[test]
    fn a_percent_encoded_traversal_is_still_a_traversal() {
        // split_path decodes before the check runs, so an encoded .. cannot slip past.
        let (_, rest) = split_path("/custom/%2e%2e/secret.txt").expect("splits");
        assert_eq!(rest, "../secret.txt");
        assert!(has_traversal(&rest));
    }

    #[test]
    fn a_plain_relative_path_is_not_a_traversal() {
        assert!(!has_traversal("assets/style.css"));
        assert!(!has_traversal("index.html"));
        assert!(!has_traversal("a/b/c.png"));
    }

    #[test]
    fn home_routes_split_into_a_head_and_the_rest() {
        let (head, rest) = split_path("/asset/idle").expect("splits");
        assert_eq!(head, "asset");
        assert_eq!(rest, "idle");

        let (head, rest) = split_path("/custom/sub/page.html").expect("splits");
        assert_eq!(head, "custom");
        assert_eq!(rest, "sub/page.html");
    }
}
