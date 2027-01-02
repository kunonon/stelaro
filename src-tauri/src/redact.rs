//! Masks secret-looking values in text and resources passed to other tools.
//! Only values recognisable by name or shape can be found. The screen shown before passing them
//! always states that others may remain.
//! The rules for text are the same as src/domain/redact.ts in the UI and are verified with the same
//! examples (src/domain/tests/redact-cases.json).
//! Because the recipient is a local tool, lowercase "clientSecret: value", private keys that start
//! midway and Secret bodies written in text are masked too.

use std::borrow::Cow;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::Value;

use crate::examples::{is_environment_key, is_secret_name};
use crate::helm::{HIDDEN, hide_all, hide_secrets};
use crate::mcp_tools::Shared;

fn compiled(pattern: &str) -> Regex {
    Regex::new(pattern).expect("the pattern is a constant, so it always parses")
}

const KEY_BEGIN: &str = r"-----BEGIN [A-Z ]*PRIVATE KEY-----";
const KEY_END: &str = r"-----END [A-Z ]*PRIVATE KEY-----";

static KEY_BEGINS: LazyLock<Regex> = LazyLock::new(|| compiled(KEY_BEGIN));
static KEY_ENDS: LazyLock<Regex> = LazyLock::new(|| compiled(KEY_END));

/// Things recognisable by shape. The first group is the text kept before, the second the text kept
/// after. The order and rules are the same as SHAPES in redact.ts.
static SHAPES: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        &format!(r"({KEY_BEGIN})(?s:.*?)({KEY_END}|\z)"),
        r"(?i)((?-u:\b)Bearer\s+)[0-9A-Za-z_.~+/=-]{8,}()",
        r#"(?i)((?-u:\b)Authorization\\*["']?\s*[:=]\s*\\*["']?Basic\s+)[0-9A-Za-z_+/=-]+()"#,
        // JWT. Some have no signature.
        r"((?-u:\b))eyJ[0-9A-Za-z_-]{5,}\.[0-9A-Za-z_-]{5,}(?:\.[0-9A-Za-z_-]*)?()",
        r#"(?i)((?-u:\b)Authorization\\*["']?\s*[:=]\s*\\*["']?(?:Token|ApiKey|Negotiate)\s+)[^\s"'\\,]+()"#,
        r#"(?i)((?-u:\b)Authorization\\*["']?\s*[:=]\s*\\*["']?(?:Digest|AWS4-HMAC-SHA256)\s+)[^\r\n]+()"#,
        r#"(?i)((?-u:\b)(?:set-)?cookie\\*["']?\s*:\s*\\*["']?)[^\s"'\\=;,]+=[^\r\n"'\\]*()"#,
        r#"(?i)((?-u:\b)X-[a-z0-9-]{0,60}(?:token|key|secret|auth|signature)\s*:\s*)[^\s"'\\,;]+()"#,
        r"((?-u:\b))(?:gh[opsur]_[A-Za-z0-9]{16,}|github_pat_[0-9A-Za-z_]{20,}|glpat-[0-9A-Za-z_-]{16,}|xox[abeoprs]-[A-Za-z0-9-]{10,}|sk-(?:ant|proj|svcacct|admin)-[0-9A-Za-z_-]{16,}|[rs]k_live_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{32,}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|dckr_pat_[0-9A-Za-z_-]{20,})()",
        r"(?i)((?-u:\b)(?:hooks\.slack\.com/(?:services|workflows|triggers)|discord(?:app)?\.com/api/webhooks)/)[0-9A-Za-z_/+-]+()",
        // user:password@ inside a URL. Also covers passwords containing @.
        r#"(?i)([a-z][a-z0-9+.-]*://[^\s/:@]*:)[^\s/@]+(?:@[^\s/@"',]+)*(@)"#,
    ]
    .map(compiled)
    .into()
});

/// URLs with a password containing /. An @ in the path after the port number (http://web:80/a@b) is
/// not a password.
static SLASHED: LazyLock<Regex> =
    LazyLock::new(|| compiled(r#"(?i)([a-z][a-z0-9+.-]*://[^\s/:@]*:)([^\s@"']+)(@)"#));
static PORT: LazyLock<Regex> = LazyLock::new(|| compiled(r"^[0-9]{1,5}[/?#]"));
/// A URL with only a token written instead of a name. Short alphabetic user names (ssh://git@…) and
/// image digests are kept.
static USER_ONLY: LazyLock<Regex> =
    LazyLock::new(|| compiled(r#"(?i)([a-z][a-z0-9+.-]*://)([^\s/:@?#"']+)(@(?:sha[0-9]+:)?)"#));
static PLAIN_USER: LazyLock<Regex> = LazyLock::new(|| compiled(r"(?i)^[a-z][a-z._-]{0,15}$"));

/// A line that shows it is a Secret body. In YAML, the kind line ends with just that. A \ before
/// the quote is JSON embedded in a string.
static SECRET_YAML: LazyLock<Regex> = LazyLock::new(|| {
    compiled(
        r#"(?m)(?:^|\\n)(?:[0-9]{4}-\S+[ \t])?[ \t-]*["']?kind["']?:[ \t]+["']?Secret(?:List)?["']?[ \t]*(?:#[^\n]*)?(?:\\[rn]|\r?$)"#,
    )
});
static SECRET_JSON: LazyLock<Regex> = LazyLock::new(|| {
    compiled(
        r#"(?:\\*["']kind\\*["']\s*:\s*\\*["']Secret(?:List)?\\*["']|[{,]\s*kind:\s*Secret(?:List)?\s*[,}])"#,
    )
});

/// Fields that hold Secret values. Without them it only points to a Secret, so it is not masked.
static SECRET_DATA: LazyLock<Regex> =
    LazyLock::new(|| compiled(r#"(?m)(?:^|\\n|[\s{,"'-])(?:data|stringData)\\*["']?:"#));

/// Masks Secret bodies written in text. In YAML and in JSON split over many lines, values can come
/// before or after the kind line, so the whole text is masked. For single-line JSON, only that line
/// is masked.
fn without_secret_manifest(text: &str) -> Cow<'_, str> {
    if !SECRET_DATA.is_match(text) {
        return text.into();
    }
    if SECRET_YAML.is_match(text) {
        return HIDDEN.into();
    }
    if !SECRET_JSON.is_match(text) {
        return text.into();
    }
    // A line break between kind and Secret is not found line by line.
    if SECRET_JSON
        .find_iter(text)
        .any(|found| found.as_str().contains('\n'))
    {
        return HIDDEN.into();
    }
    let mut lines = Vec::new();
    for line in text.split('\n') {
        let names = SECRET_JSON.is_match(line);
        if names && !holds_whole_secret(line) {
            return HIDDEN.into();
        }
        let holds = names && SECRET_DATA.is_match(line);
        lines.push(if holds { HIDDEN } else { line });
    }
    lines.join("\n").into()
}

/// Whether every "kind: Secret" in the line is inside braces that open and close on that line. If
/// not, the values continue on other lines.
fn holds_whole_secret(line: &str) -> bool {
    let mut kinds = SECRET_JSON
        .find_iter(line)
        .map(|found| found.start() + found.as_str().find("kind").unwrap_or_default())
        .peekable();
    let mut depth = 0_usize;
    for (at, byte) in line.bytes().enumerate() {
        match byte {
            b'{' => depth += 1,
            b'}' if depth == 0 => return false,
            b'}' => depth -= 1,
            _ => {}
        }
        if kinds.next_if_eq(&at).is_some() && depth == 0 {
            return false;
        }
    }
    depth == 0
}

/// Things recognisable by name. Matches up to just before the value, and masks the following value
/// only when the name looks secret.
static NAMES: LazyLock<[Regex; 6]> = LazyLock::new(|| {
    [
        // --password VALUE
        r"--([A-Za-z][0-9A-Za-z_-]*)\s+",
        // PASSWORD=VALUE
        r"([0-9A-Za-z_][0-9A-Za-z_.-]*)=",
        // "password": "VALUE" in JSON
        r#"["']([A-Za-z_][0-9A-Za-z_.-]*)\\*["']\s*:\s*"#,
        // PASSWORD: VALUE
        r"(?-u:\b)([A-Za-z_][0-9A-Za-z_.-]*):[ \t]*",
        // The = with spaces around it. These come last, because their value can take in the name of
        // another secret and leave its value visible (credentials = Credentials(token="VALUE")).
        // "password" = "VALUE" in TOML and HCL
        r#"["']([A-Za-z_][0-9A-Za-z_.-]*)\\*["'][ \t]*=[ \t]+"#,
        // PASSWORD = VALUE. sets() decides whether the = sets the name.
        r"([0-9A-Za-z_][0-9A-Za-z_.-]*)([ \t]+=[ \t]*|=[ \t]+)",
    ]
    .map(compiled)
});

/// The next pair after an empty value (token= user=bob). It needs something after its =, because a
/// base64 value can end in one =.
static PAIR: LazyLock<Regex> =
    LazyLock::new(|| compiled(r#"^[0-9A-Za-z_.-]+=\\*["']?[^=\s"'&,;}\]\\]"#));

/// Whether an = with spaces around it sets the name before it. equals is the = with the spaces, and
/// rest is the text after them.
fn sets(equals: &str, rest: &str) -> bool {
    if equals.starts_with('=') {
        // The price is that a value that looks like a pair stays visible (password= abc=def).
        return !PAIR.is_match(rest);
    }
    // Comparisons and arrows (token == x, token => x).
    !(equals.ends_with('=') && rest.starts_with(['=', '>', '~']))
}

/// The length of the value read to decide whether to mask "name: value".
const JUDGED: usize = 200;

// The rules below cover what value_end leaves visible: the contents of [ ] and { }, and the lines
// indented below a name. They are the same as in redact.ts. They are found in the text as it was
// before masking by name and laid over what value_end covers, so nothing it hides becomes visible.

/// A range of the text before masking by name. added marks the ranges found by the rules below.
#[derive(Clone, Copy)]
struct Span {
    start: usize,
    end: usize,
    added: bool,
}

/// A secret-looking name. at is where its match starts, and colon is where the : after the name is.
/// A name that is not strong cannot be told apart from a word in a sentence.
struct Named {
    at: usize,
    name: usize,
    value: usize,
    colon: Option<usize>,
    strong: bool,
}

/// Whether the sorted ranges, which do not overlap, contain the position.
fn covers(spans: &[Span], at: usize) -> bool {
    let index = spans.partition_point(|span| span.end <= at);
    spans.get(index).is_some_and(|span| span.start <= at)
}

/// Sorts and joins overlapping ranges. Ranges that only touch are joined if either is added.
fn joined(mut spans: Vec<Span>) -> Vec<Span> {
    spans.sort_by_key(|span| span.start);
    let mut result: Vec<Span> = Vec::with_capacity(spans.len());
    for span in spans {
        match result.last_mut() {
            Some(last)
                if span.start < last.end
                    || (span.start == last.end && (span.added || last.added)) =>
            {
                last.end = last.end.max(span.end);
                last.added |= span.added;
            }
            _ => result.push(span),
        }
    }
    result
}

/// Turns ranges of the masked text, in order, into ranges of the text before masking. hidden is the
/// ranges already masked in it.
fn unmasked(hidden: &[Span], found: &[(usize, usize)]) -> Vec<Span> {
    let mut next = 0;
    // The lengths of the ranges passed so far, before and after masking.
    let (mut before, mut after) = (0, 0);
    let mut convert = |at: usize, end: bool| {
        while let Some(span) = hidden.get(next) {
            let start = span.start + after - before;
            if at < start + HIDDEN.len() {
                if at > start {
                    return if end { span.end } else { span.start };
                }
                break;
            }
            before += span.end - span.start;
            after += HIDDEN.len();
            next += 1;
        }
        at + before - after
    };
    found
        .iter()
        .map(|&(start, end)| Span {
            start: convert(start, false),
            end: convert(end, true),
            added: false,
        })
        .collect()
}

/// The position of the bracket that closes the one at from, or the end of the text. Brackets inside
/// quotes are not counted. A quote ends at a matching quote or at the end of the line.
fn closing(text: &str, from: usize) -> usize {
    let bytes = text.as_bytes();
    let open = bytes[from];
    let close = if open == b'[' { b']' } else { b'}' };
    let (mut depth, mut slashes) = (0_usize, 0_usize);
    // The quote that is open and the number of \ before it.
    let mut quote: Option<(u8, usize)> = None;
    for (at, &byte) in bytes.iter().enumerate().skip(from) {
        if byte == b'\\' {
            slashes += 1;
            continue;
        }
        if let Some((mark, level)) = quote {
            let closes = match level {
                0 => slashes % 2 == 0,
                level => slashes == level,
            };
            if byte == b'\n' || (byte == mark && closes) {
                quote = None;
            }
        } else if byte == b'"'
            // An apostrophe in a word (can't) does not open a quote.
            || (byte == b'\''
                && text[..at]
                    .chars()
                    .next_back()
                    .is_some_and(|before| before.is_whitespace() || "[{(,:=".contains(before)))
        {
            quote = Some((byte, slashes));
        } else if byte == open {
            depth += 1;
        } else if byte == close {
            depth -= 1;
            if depth == 0 {
                return at;
            }
        }
        slashes = 0;
    }
    text.len()
}

/// Each line of a log starts with the time, which is not part of the indentation.
static TIME: LazyLock<Regex> = LazyLock::new(|| {
    compiled(
        r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})(?: |\r?$)",
    )
});
/// After the :, nothing, a comment, or the mark of a YAML block. The comment itself is not read,
/// because reading it for every name would take time quadratic in the length.
static OPENS_BLOCK: LazyLock<Regex> =
    LazyLock::new(|| compiled(r"^[ \t]*(?:[|>][+\-0-9]*[ \t]*)?"));
static FRAME: LazyLock<Regex> = LazyLock::new(|| compiled(r"^at .*?(?:\(|:[0-9])"));
/// The same after value_end took its "at" as the value of a quoted name.
static MASKED_FRAME: LazyLock<Regex> =
    LazyLock::new(|| compiled(&format!(r"^{HIDDEN} .*?(?:\(|:[0-9])")));

struct Line {
    start: usize,
    end: usize,
    /// After the time, and after the indentation.
    content: usize,
    first: usize,
}

impl Line {
    fn at(text: &str, start: usize) -> Self {
        let end = text[start..]
            .find('\n')
            .map_or(text.len(), |newline| start + newline);
        let content = start + TIME.find(&text[start..end]).map_or(0, |time| time.end());
        let rest = &text[content..end];
        let first = content + rest.len() - rest.trim_start_matches([' ', '\t']).len();
        Self {
            start,
            end,
            content,
            first,
        }
    }

    /// The next line that is not blank.
    fn after(text: &str, mut end: usize) -> Option<Self> {
        while end < text.len() {
            let next = Self::at(text, end + 1);
            if next.first < next.end && text.as_bytes()[next.first] != b'\r' {
                return Some(next);
            }
            end = next.end;
        }
        None
    }
}

/// Where what can come before a name that starts its line ends.
fn lead_end(bytes: &[u8], mut at: usize) -> usize {
    while let Some(&byte) = bytes.get(at) {
        let lead = matches!(byte, b' ' | b'\t' | b'"' | b'\'' | b'\\')
            || (byte == b'-' && matches!(bytes.get(at + 1), Some(b' ' | b'\t')));
        if !lead {
            break;
        }
        at += 1;
    }
    at
}

/// The ranges to mask in addition to value_end. hidden is what value_end covers, and quoted is the
/// part of it covered as quoted values, inside which names are not looked at.
fn blocks(text: &str, mut names: Vec<Named>, hidden: &[Span], quoted: &[Span]) -> Vec<Span> {
    let bytes = text.as_bytes();
    let mut found = Vec::new();
    let added = |start, end| Span {
        start,
        end,
        added: true,
    };
    // Names inside a range already found are skipped, so that no part is read again and again.
    let (mut squared, mut braced, mut indented) = (0, 0, 0);
    // The line of the name, where its lead ends, whether its start is lost, and the line after it.
    let mut current: Option<(Line, usize, bool, Option<Option<Line>>)> = None;
    names.sort_by_key(|named| named.at);
    for Named {
        at,
        name,
        value,
        colon,
        strong,
    } in names
    {
        if covers(quoted, name) {
            continue;
        }
        if current.as_ref().is_none_or(|(line, ..)| at > line.end) {
            let line = Line::at(
                text,
                text[..at].rfind('\n').map_or(0, |newline| newline + 1),
            );
            let lead = lead_end(bytes, line.content);
            // The time or "- " was taken as the value of the line above. Once masked it no longer
            // reads as one, so it is not treated as one here either.
            let lost = (line.content > line.start && covers(hidden, line.start))
                || (bytes.get(line.first) == Some(&b'-') && covers(hidden, line.first));
            current = Some((line, lead, lost, None));
        }
        let Some((line, lead, lost, after)) = current.as_mut() else {
            continue;
        };
        let starts = !*lost && at <= *lead;
        // Where the bracket found for this name closes.
        let mut closes = None;
        let closed = match bytes.get(value) {
            Some(b'[') => Some(&mut squared),
            Some(b'{') => Some(&mut braced),
            _ => None,
        };
        if let Some(closed) = closed
            && value >= *closed
        {
            let before = text[..at]
                .trim_end_matches([' ', '\t', '"', '\'', '\\'])
                .bytes()
                .next_back();
            if strong
                || starts
                || bytes[value - 1] == b':'
                || matches!(before, Some(b'{' | b'[' | b','))
            {
                *closed = closing(text, value);
                closes = Some(*closed);
                found.push(added(value, *closed));
            }
        }
        let Some(colon) = colon else {
            continue;
        };
        if colon < indented || colon > line.end || !(strong || starts) {
            continue;
        }
        let Some(opens) = OPENS_BLOCK.find(&text[colon + 1..line.end]) else {
            continue;
        };
        let end = colon + 1 + opens.end();
        if !matches!(&text[end..line.end], "" | "\r") && bytes[end] != b'#' {
            continue;
        }
        let blank = opens.as_str().trim_start_matches([' ', '\t']);
        let start = end - blank.len();
        let written = !matches!(&text[start..line.end], "" | "\r");
        let marked = !blank.is_empty();
        let column = match (*lost, starts) {
            (true, _) => 0,
            (false, true) => at - line.content,
            (false, false) => line.first - line.content,
        };
        let after = after.get_or_insert_with(|| Line::after(text, line.end));
        let Some(first) = after else {
            continue;
        };
        // A list can be written at the same column as its name.
        let below = |next: &Line| {
            let width = next.first - next.content;
            let item = !marked
                && width == column
                && matches!(
                    &bytes[next.first..next.end],
                    [b'-'] | [b'-', b' ' | b'\t' | b'\r', ..]
                );
            width > column || item
        };
        if !below(first) {
            continue;
        }
        let value = &text[first.first..first.end];
        // A stack trace after "SomeTokenException:" is not a value.
        if !written && FRAME.is_match(value) {
            continue;
        }
        // "password": with the value on the next line is left to value_end if that value is all
        // there is: a comma or a closing bracket follows it, or nothing more is indented below the
        // name. Otherwise it is a nested name ("stripe": …) or the first line of the value.
        // value_end would take the time as the value if the line starts with it.
        let mut covered = 0;
        if !written
            && first.content == first.start
            && matches!(bytes[at], b'"' | b'\'')
            && (value.starts_with(['"', '\'', '\\', '[', '{']) || value.starts_with(HIDDEN))
        {
            if MASKED_FRAME.is_match(value) {
                continue;
            }
            let end = match (value.starts_with(['[', '{']), closes) {
                (true, Some(closes)) => text.len().min(closes + 1),
                // A bracket inside a range already found is masked with it.
                (true, None) => continue,
                (false, _) => value_end(text, first.first),
            };
            let rest = text[end..].trim_start_matches([' ', '\t']);
            if rest.is_empty() || rest.starts_with([',', '}', ']']) {
                continue;
            }
            covered = text.len() - rest.len();
        }
        let mut last = first.end;
        let mut next = Line::after(text, last);
        while let Some(line) = next.filter(|line| below(line)) {
            last = line.end;
            next = Line::after(text, last);
        }
        if bytes[last - 1] == b'\r' {
            last -= 1;
        }
        if last <= covered {
            continue;
        }
        found.push(added(if written { start } else { first.first }, last));
        indented = last;
    }
    found
}

/// PASSWORD: VALUE for blocks. Unlike the one in NAMES, the name can start with a digit, as in
/// redact.ts (2fa_token).
static WORDS: LazyLock<Regex> = LazyLock::new(|| compiled(r"([0-9A-Za-z_][0-9A-Za-z_.-]*):[ \t]*"));

/// Finds the secret-looking names for blocks.
fn secret_names(text: &str) -> Vec<Named> {
    let mut names = Vec::new();
    for (index, pattern) in NAMES.iter().enumerate() {
        let pattern = if index == 3 { &WORDS } else { pattern };
        let mut from = 0;
        while let Some(found) = pattern.captures_at(text, from) {
            let (Some(whole), Some(name)) = (found.get(0), found.get(1)) else {
                break;
            };
            from = whole.end();
            let rest = &text[from..];
            if !is_secret_name(name.as_str()) || skipped(index, &found, rest) {
                continue;
            }
            let colon = whole.as_str().rfind(':').map(|colon| whole.start() + colon);
            // As in redact.ts, the - and . before a bare name are part of the match, so that
            // "--token:" starts its line.
            let at = match index {
                1 | 3 | 5 => text[..whole.start()].trim_end_matches(['-', '.']).len(),
                _ => whole.start(),
            };
            names.push(Named {
                at,
                name: name.start(),
                value: from,
                colon,
                strong: index != 3 || judged(name.as_str(), rest),
            });
        }
    }
    names
}

/// Whether the name does not set the value after it.
fn skipped(index: usize, found: &Captures, rest: &str) -> bool {
    // --password = VALUE is left to the last pattern.
    (index == 0
        && ["-", "= ", "=\t"]
            .iter()
            .any(|start| rest.starts_with(start)))
        || (index == 5 && !sets(&found[2], rest))
}

/// Whether "name: value" is masked. Decided from just the start of the value. Reading a value that is
/// not masked to its end would make time quadratic in the length for token:token:….
fn judged(name: &str, rest: &str) -> bool {
    let head = &rest[..rest.floor_char_boundary(JUDGED)];
    assigns(name, &head[..value_end(head, 0)])
}

/// Masks secret-looking values in a string.
pub(crate) fn redact_text(text: &str) -> String {
    let mut shown = without_cut_key(&without_secret_manifest(text));
    for shape in SHAPES.iter() {
        shown = shape
            .replace_all(&shown, |found: &Captures| {
                format!("{}{HIDDEN}{}", &found[1], &found[2])
            })
            .into_owned();
    }
    shown = SLASHED
        .replace_all(&shown, |found: &Captures| match PORT.is_match(&found[2]) {
            true => found[0].to_owned(),
            false => format!("{}{HIDDEN}{}", &found[1], &found[3]),
        })
        .into_owned();
    shown = USER_ONLY
        .replace_all(&shown, |found: &Captures| {
            match PLAIN_USER.is_match(&found[2]) || found[3].len() > 1 {
                true => found[0].to_owned(),
                false => format!("{}{HIDDEN}{}", &found[1], &found[3]),
            }
        })
        .into_owned();
    let mut spans = Vec::new();
    let mut quoted = Vec::new();
    let base = shown.clone();
    for (index, names) in NAMES.iter().enumerate() {
        let mut done = String::with_capacity(shown.len());
        let (mut kept, mut from) = (0, 0);
        let (mut replaced, mut in_quotes) = (Vec::new(), Vec::new());
        while let Some(found) = names.captures_at(&shown, from) {
            let (Some(whole), Some(name)) = (found.get(0), found.get(1)) else {
                break;
            };
            from = whole.end();
            let named = is_secret_name(name.as_str());
            let rest = &shown[from..];
            // The end of the value is searched only for names that are masked. Searching always
            // would make time quadratic in the length for one long word such as a=a=a=….
            if !named || skipped(index, &found, rest) {
                continue;
            }
            if index == 3 && !judged(name.as_str(), rest) {
                continue;
            }
            let end = value_end(&shown, from);
            if end == from {
                continue;
            }
            done.push_str(&shown[kept..from]);
            done.push_str(HIDDEN);
            replaced.push((from, end));
            in_quotes.push(
                shown[from..end]
                    .trim_start_matches('\\')
                    .starts_with(['"', '\'']),
            );
            (kept, from) = (end, end);
        }
        done.push_str(&shown[kept..]);
        shown = done;
        let converted = unmasked(&spans, &replaced);
        quoted.extend(
            converted
                .iter()
                .zip(in_quotes)
                .filter_map(|(span, inside)| inside.then_some(*span)),
        );
        spans.extend(converted);
        spans = joined(spans);
    }
    let added = blocks(&base, secret_names(&base), &spans, &joined(quoted));
    spans.extend(added);
    let mut masked = String::with_capacity(base.len());
    let mut kept = 0;
    for span in joined(spans) {
        masked.push_str(&base[kept..span.start]);
        masked.push_str(HIDDEN);
        kept = span.end;
    }
    masked.push_str(&base[kept..]);
    masked
}

/// Whether "name: value" is a configuration line rather than a reason sentence (failed to get
/// token: unauthorized).
/// A plain single-word name cannot be told apart from a sentence, so it counts as configuration
/// only for passwords or when the value is a word mixing letters and digits.
fn assigns(name: &str, value: &str) -> bool {
    let word = name.len() > 1
        && name[1..]
            .chars()
            .all(|character| character.is_ascii_lowercase());
    let plain = name.to_ascii_lowercase();
    let has = |kind: fn(char) -> bool| value.contains(kind);
    !word
        || ["password", "passwd", "passphrase", "pwd"]
            .iter()
            .any(|secret| plain.contains(secret))
        || (value.len() >= 6
            && !value.contains('/')
            && has(|character| character.is_ascii_digit())
            && has(|character| character.is_ascii_alphabetic()))
        // A word containing / is treated as a resource name (shop/web-2). If it is long and also
        // mixes upper case, it is treated as a base64 key.
        || (value.len() >= 20
            && has(|character| character.is_ascii_digit())
            && has(|character| character.is_ascii_lowercase())
            && has(|character| character.is_ascii_uppercase()))
}

/// When reading started in the middle of a private key (for example when only the end of a log was
/// read), masks up to the end of the key.
fn without_cut_key(text: &str) -> String {
    match KEY_ENDS.find(text) {
        Some(end)
            if KEY_BEGINS
                .find(text)
                .is_none_or(|begin| begin.start() > end.start()) =>
        {
            format!("{HIDDEN}{}", &text[end.start()..])
        }
        _ => text.to_owned(),
    }
}

/// The end of the value starting at start. start if there is no value.
/// A quoted value goes until the quote closes (to the end of the line if unclosed). A value quoted
/// with \" goes to the quote with the same number of \.
fn value_end(text: &str, start: usize) -> usize {
    let bytes = text.as_bytes();
    let slashes = |at: usize| {
        bytes[at..]
            .iter()
            .take_while(|&&byte| byte == b'\\')
            .count()
    };
    let depth = slashes(start);
    let mut at = start + depth;
    match bytes.get(at) {
        Some(b'"') => {
            at += 1;
            while at < bytes.len() && bytes[at] != b'\n' {
                let escapes = slashes(at);
                let next = at + escapes;
                if bytes.get(next) == Some(&b'"') {
                    // If the quoting is a bare ", it closes when the number of \ is even.
                    let closes = match depth {
                        0 => escapes % 2 == 0,
                        depth => escapes == depth,
                    };
                    at = next + 1;
                    if closes {
                        return at;
                    }
                } else {
                    at = next.max(at + 1);
                }
            }
            at.min(bytes.len())
        }
        Some(b'\'') if depth == 0 => {
            at += 1;
            while at < bytes.len() && bytes[at] != b'\n' {
                at += 1;
                if bytes[at - 1] == b'\'' {
                    break;
                }
            }
            at
        }
        _ => {
            let mut end = start;
            for (offset, character) in text[start..].char_indices() {
                let next = bytes.get(start + offset + 1);
                let ends = character.is_whitespace()
                    || matches!(character, '&' | '"' | '\'' | ',' | ';' | '}' | ']')
                    || (character == '\\' && matches!(next, None | Some(b'"' | b'\'')));
                if ends {
                    break;
                }
                end = start + offset + character.len_utf8();
            }
            end
        }
    }
}

/// Masks secret-looking values in a resource. secret says whether the requested kind is Secret (all
/// values and annotations are masked regardless of the kind in the body).
pub(crate) fn redact_object(object: &mut Value, secret: bool, shared: Shared) {
    cover(object, secret.then_some("Secret"), shared);
    hide_secrets(object);
    redact_strings(object);
}

/// Masks values that are not allowed, whatever their names. Some kinds hold other resources inside
/// (ManifestWork, List and so on), so the same rules apply at every depth. assumed is the kind of
/// list elements that do not write a kind.
fn cover(value: &mut Value, assumed: Option<&str>, shared: Shared) {
    let fields = match value {
        Value::Object(fields) => fields,
        Value::Array(items) => {
            return items.iter_mut().for_each(|item| cover(item, None, shared));
        }
        _ => return,
    };
    let text = |key: &str| fields.get(key).and_then(Value::as_str);
    let kind = assumed.or(text("kind")).unwrap_or_default().to_owned();
    // Some templates hold only the contents without writing a kind.
    let secret = kind == "Secret"
        || fields.contains_key("stringData")
        || text("type").is_some_and(|kind| kind == "Opaque" || kind.starts_with("kubernetes.io/"));
    // What is under field names is type descriptions rather than values, so they are not mistaken
    // for environment variables and the like.
    let shared = match kind == "CustomResourceDefinition" {
        true => Shared {
            logs: true,
            values: true,
        },
        false => shared,
    };
    if let Some(metadata) = fields.get_mut("metadata").and_then(Value::as_object_mut) {
        metadata.remove("managedFields");
        let annotations = metadata
            .get_mut("annotations")
            .and_then(Value::as_object_mut);
        for (key, value) in annotations.into_iter().flatten() {
            // Some annotations copy the whole applied body in an unreadable form
            // (objectset.rio.cattle.io/applied and others).
            if secret || key.contains("applied") || key.ends_with("/original") {
                hide_all(value);
            }
        }
    }
    let mut hidden = Vec::new();
    if secret {
        hidden.extend(["data", "stringData"]);
    } else if kind == "ConfigMap" {
        // The contents of binaryData cannot be checked. Helm release records put values in
        // compressed form.
        hidden.push("binaryData");
        let owner = fields
            .get("metadata")
            .and_then(|metadata| metadata.pointer("/labels/owner"));
        if !shared.values || owner.and_then(Value::as_str) == Some("helm") {
            hidden.push("data");
        }
    }
    for (key, value) in fields.iter_mut() {
        if hidden.contains(&key.as_str()) {
            hide_all(value);
        } else if key == "items" && kind.ends_with("List") {
            let item = kind.strip_suffix("List").filter(|item| !item.is_empty());
            for value in value.as_array_mut().into_iter().flatten() {
                cover(value, item, shared);
            }
        } else if !shared.values && is_environment_key(key) && !value.is_string() {
            hide_variables(value);
        } else {
            match (key.as_str(), value.as_object_mut()) {
                // Templates of Secrets to be created (ExternalSecret and others). Pod templates
                // have no data.
                ("template", Some(template)) => {
                    if let Some(data) = template.get_mut("data") {
                        hide_all(data);
                    }
                }
                // When a container fails and exits, the end of the log can be included
                // (FallbackToLogsOnError).
                ("terminated", Some(terminated)) if !shared.logs => {
                    if let Some(message) = terminated.get_mut("message") {
                        hide_all(message);
                    }
                }
                _ => {}
            }
            cover(value, None, shared);
        }
    }
}

/// Masks the values of an environment variable list. Names and references (valueFrom) are kept.
/// "name=value" strings are masked entirely.
fn hide_variables(variables: &mut Value) {
    match variables {
        Value::Array(entries) => entries.iter_mut().for_each(hide_variable),
        // Those written as name and value pairs (Helm values and so on).
        Value::Object(entries) => entries.values_mut().for_each(hide_variable),
        value => hide_all(value),
    }
}

fn hide_variable(entry: &mut Value) {
    match entry {
        Value::Object(fields) => {
            for (key, value) in fields {
                if !matches!(key.as_str(), "name" | "key" | "valueFrom") {
                    hide_all(value);
                }
            }
        }
        value => hide_all(value),
    }
}

fn redact_strings(value: &mut Value) {
    match value {
        Value::Object(fields) => fields.values_mut().for_each(redact_strings),
        Value::Array(items) => items.iter_mut().for_each(redact_strings),
        Value::String(text) => *text = redact_text(text),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn text_masking_gives_the_same_results_as_the_ui_on_the_same_examples() {
        let cases: Vec<[String; 2]> =
            serde_json::from_str(include_str!("../../src/domain/tests/redact-cases.json")).unwrap();
        assert!(cases.len() > 20);
        for [text, shown] in cases {
            assert_eq!(redact_text(&text), shown, "{text}");
            assert_eq!(
                redact_text(&shown),
                shown,
                "running it again does not change it"
            );
        }
    }

    // Not in the shared examples, because running the first three again masks more.
    #[test]
    fn a_spaced_name_does_not_expose_the_secret_after_it() {
        for text in [
            r#"{"msg":"token = ","password":"hunter2"}"#,
            r#"{"msg":"token= ","password":"hunter2"}"#,
            r#"echo "token = " password="hunter2""#,
            "credentials = {password: hunter2}",
        ] {
            let shown = redact_text(text);
            assert!(!shown.contains("hunter2"), "{shown}");
        }
    }

    #[test]
    fn masks_lowercase_password_lines_and_private_keys_that_start_midway() {
        for (text, shown) in [
            ("db password: hunter2", "db password: <hidden>"),
            ("spring.api-key: abc", "spring.api-key: <hidden>"),
            (
                "MIIEabc\ndef\n-----END PRIVATE KEY-----\nok",
                "<hidden>-----END PRIVATE KEY-----\nok",
            ),
            (
                "-----BEGIN EC PRIVATE KEY-----\nMIIEabc",
                "-----BEGIN EC PRIVATE KEY-----<hidden>",
            ),
        ] {
            assert_eq!(redact_text(text), shown);
        }
    }

    // Not in the shared examples, because the UI keeps a lowercase name in the middle of a line.
    #[test]
    fn masks_the_contents_below_and_after_a_lowercase_password_in_the_middle_of_a_line() {
        for (text, shown) in [
            ("db password: [a, hunter2]", "db password: <hidden>]"),
            (
                "wrong password:\n  hunter2\nx: 1",
                "wrong password:\n  <hidden>\nx: 1",
            ),
        ] {
            assert_eq!(redact_text(text), shown);
            assert_eq!(redact_text(shown), shown);
        }
    }

    #[test]
    fn many_open_brackets_and_headings_do_not_take_long() {
        let start = std::time::Instant::now();
        for part in [
            "TOKEN: [",
            "token:[",
            "{token: [",
            "[]",
            "TOKEN: ['",
            "TOKEN:\n",
            "TOKEN: # ",
            "TOKEN: {",
            "TOKEN: |\n ",
            "token:\n\n",
            "\"token\":\n \"a\": ",
            "\"token\":\n [\"a\"], ",
            "Cookie:[",
        ] {
            redact_text(&part.repeat(200_000 / part.len()));
        }
        // The blank lines after a line with many names are read only once.
        redact_text(&("TOKEN: # ".repeat(10_000) + &"\n".repeat(100_000)));
        assert!(start.elapsed().as_secs() < 10, "{:?}", start.elapsed());
    }

    #[test]
    fn a_long_single_word_does_not_take_long() {
        let start = std::time::Instant::now();
        for part in [
            "a.",
            "a-",
            "--a",
            "a=",
            "eyJabcde-",
            "a://",
            "a:",
            "'a':",
            "\"a\"",
            "\\",
            "A:",
            "token:",
            "token=\\",
            "token = ",
            "token= ",
            "token= a",
            "\"token\":\"",
        ] {
            redact_text(&part.repeat(100_000 / part.len()));
        }
        assert!(start.elapsed().as_secs() < 10, "{:?}", start.elapsed());
    }

    #[test]
    fn without_values_masks_all_configmap_and_env_values_and_keeps_names_and_references() {
        let template = json!({ "spec": { "containers": [{ "name": "app", "env": [
            { "name": "MODE", "value": "mark-env" },
            { "name": "REF", "valueFrom": { "secretKeyRef": { "name": "s", "key": "k" } } }
        ] }] }, "values": { "env": { "HOST": "mark-env" } } });
        // Masked even when the template is copied elsewhere, as in ControllerRevision.
        let mut revision =
            json!({ "kind": "ControllerRevision", "data": { "spec": { "template": template } } });
        redact_object(&mut revision, false, Shared::default());
        let text = revision.to_string();
        assert!(!text.contains("mark-env"), "{text}");
        assert!(
            text.contains("MODE") && text.contains("secretKeyRef"),
            "{text}"
        );

        let map = json!({
            "kind": "ConfigMap", "apiVersion": "v1",
            "metadata": { "name": "web", "managedFields": [{ "manager": "x" }], "annotations": {
                "team": "a",
                "kubectl.kubernetes.io/last-applied-configuration": "mark-applied",
                "objectset.rio.cattle.io/applied": "mark-applied"
            } },
            "data": { "mode": "mark-plain", "app.yaml": "db:\n  password: mark-nested" },
            "binaryData": { "blob": "bWFyay1iaW5hcnk=" }
        });
        let shown = |values| {
            let mut map = map.clone();
            redact_object(
                &mut map,
                false,
                Shared {
                    logs: false,
                    values,
                },
            );
            map.to_string()
        };
        assert!(!shown(false).contains("mark-") && shown(false).contains("app.yaml"));
        let text = shown(true);
        assert!(
            text.contains("mark-plain") && text.contains("\"team\":\"a\""),
            "{text}"
        );
        for hidden in [
            "mark-applied",
            "mark-nested",
            "bWFyay1iaW5hcnk=",
            "managedFields",
        ] {
            assert!(!text.contains(hidden), "{hidden}: {text}");
        }
    }

    #[test]
    fn configmap_holding_a_helm_release_is_masked_even_when_values_are_shared() {
        let mut map = json!({
            "kind": "ConfigMap", "metadata": { "labels": { "owner": "helm" } },
            "data": { "release": "H4sIAAAA" }
        });
        redact_object(
            &mut map,
            false,
            Shared {
                logs: false,
                values: true,
            },
        );
        assert_eq!(map["data"]["release"], HIDDEN);
    }

    fn shown(mut object: Value, shared: Shared) -> String {
        redact_object(&mut object, false, shared);
        object.to_string()
    }

    #[test]
    fn secrets_embedded_at_any_depth_have_all_values_and_annotations_masked() {
        let secret = json!({
            "apiVersion": "v1", "kind": "Secret",
            "metadata": { "name": "s", "annotations": { "note": "MARK" } },
            "data": { "tls.key": "MARK", "password": "MARK" }, "stringData": { "license": "MARK" }
        });
        let bare = json!({ "metadata": { "name": "s" }, "data": { "tls.key": "MARK" } });
        let all = Shared {
            logs: true,
            values: true,
        };
        for object in [
            json!({ "kind": "ManifestWork", "spec": { "workload": { "manifests": [secret] } } }),
            json!({ "kind": "Object", "spec": { "forProvider": { "manifest": secret } },
                "status": { "atProvider": { "manifest": secret } } }),
            json!({ "type": "ADDED", "object": secret }),
            json!({ "kind": "List", "items": [secret] }),
            // Elements of a typed list have no kind.
            json!({ "kind": "SecretList", "items": [bare] }),
            json!({ "kind": "X", "spec": { "inner": { "type": "Opaque", "data": { "tls.key": "MARK" } } } }),
            json!({ "kind": "ExternalSecret", "spec": { "target": { "template": { "data": { "a": "MARK" } } } } }),
            // A body written in a string. Independent of order and writing style.
            json!({ "content": "sent {\"kind\": \"Secret\",\n \"data\": {\"k\": \"MARK\"}}" }),
            json!({ "content": "{\"apiVersion\": \"v1\",\n\"kind\": \"Secret\", \"metadata\": {\"name\": \"a\"},\n\"data\": {\"k\": \"MARK\"}}" }),
            json!({ "content": "{\"kind\":\n\"Secret\",\n\"data\": {\"k\": \"MARK\"}}" }),
            json!({ "content": "kind: Secret\ndata:\n  tls.key: MARK\n" }),
            json!({ "content": "data:\n  tls.key: MARK\nkind: \"Secret\" # x\nmetadata: {}" }),
            json!({ "content": "a: 1\n---\n- kind: Secret\n  data: {tls.key: MARK}" }),
            json!({ "content": "{\"kind\":\"Secret\",\"data\":{\"tls.key\":\"MARK\"}}" }),
            json!({ "content": "{\n  \"data\": {\"tls.key\": \"MARK\"},\n  \"kind\": \"Secret\"\n}" }),
            json!({ "content": "{\"raw\":\"{\\\"kind\\\":\\\"Secret\\\",\\\"data\\\":{\\\"tls.key\\\":\\\"MARK\\\"}}\"}" }),
        ] {
            let text = shown(object.clone(), all);
            assert!(!text.contains("MARK"), "{object}\n{text}");
        }
        // Objects that only point to a Secret and kinds with similar names are kept.
        for object in [
            json!({ "subjects": [{ "kind": "Secret", "name": "web-tls" }] }),
            json!({ "content": "metadata: {}\nsubjects:\n- kind: Secret\n  name: web-tls" }),
            json!({ "log": "ref {\"kind\":\"Secret\",\"name\":\"web\"}\nread metadata: ok\ndata: 3 rows" }),
            json!({ "message": "Object kind: SecretStore is ready" }),
            json!({ "message": "secret web-tls of kind: Secret is not found" }),
        ] {
            assert_eq!(shown(object.clone(), all), object.to_string());
        }
    }

    #[test]
    fn embedded_configmaps_and_other_env_notations_follow_the_same_rules() {
        let map = json!({ "kind": "ConfigMap", "data": { "a": "PLAIN" }, "binaryData": { "b": "BINARY" } });
        let bare = json!({ "data": { "a": "PLAIN" } });
        for object in [
            json!({ "kind": "ManifestWork", "spec": { "m": [map] } }),
            json!({ "kind": "List", "items": [map] }),
            json!({ "kind": "ConfigMapList", "items": [bare] }),
            json!({ "envVars": [{ "name": "MODE", "value": "PLAIN" }] }),
            json!({ "extraEnv": [{ "name": "MODE", "value": "PLAIN" }] }),
            json!({ "extra_env_vars": [{ "name": "MODE", "default": "PLAIN" }] }),
            json!({ "ENV": ["MODE=PLAIN"] }),
            json!({ "environment": { "MODE": "PLAIN", "PORT": 1 } }),
            json!({ "env": { "MODE": { "value": "PLAIN" } } }),
        ] {
            let text = shown(object.clone(), Shared::default());
            assert!(
                !text.contains("PLAIN") && !text.contains("BINARY"),
                "{object}\n{text}"
            );
            let text = shown(
                object.clone(),
                Shared {
                    logs: false,
                    values: true,
                },
            );
            assert!(
                text.contains("PLAIN") && !text.contains("BINARY"),
                "{object}\n{text}"
            );
        }
        // Names, references, environment names and CRD type descriptions are kept.
        for object in [
            json!({ "env": [{ "name": "A", "valueFrom": { "configMapKeyRef": { "key": "k", "name": "m" } } }] }),
            json!({ "spec": { "environment": "production" } }),
            json!({ "kind": "CustomResourceDefinition", "spec": { "properties": { "env": {
                "description": "List of variables", "type": "array" } } } }),
        ] {
            assert_eq!(shown(object.clone(), Shared::default()), object.to_string());
        }
    }

    #[test]
    fn without_log_permission_masks_container_termination_messages() {
        let state = |state: &str| json!([{ "name": "app", state: { "terminated": { "reason": "Error", "message": "LOGLINE" } } }]);
        let object = json!({ "kind": "Pod", "status": {
            "containerStatuses": state("lastState"),
            "initContainerStatuses": state("state"),
            "ephemeralContainerStatuses": state("state"),
        } });
        let text = shown(
            object.clone(),
            Shared {
                logs: false,
                values: true,
            },
        );
        assert!(
            !text.contains("LOGLINE") && text.contains("\"reason\":\"Error\""),
            "{text}"
        );
        assert!(
            shown(
                object,
                Shared {
                    logs: true,
                    values: false
                }
            )
            .contains("LOGLINE")
        );
    }

    #[test]
    fn also_masks_configuration_lines_and_secret_bodies_written_to_logs() {
        for (text, hidden) in [
            ("clientSecret: hunter2", "clientSecret: <hidden>"),
            ("token: hunter2hunter2", "token: <hidden>"),
            (
                "2026-12-01T00:00:00Z data:\n2026-12-01T00:00:00Z   k: MARK\n2026-12-01T00:00:00Z kind: Secret",
                "<hidden>",
            ),
            (
                "ok\nsent {\"kind\":\"Secret\",\"data\":{\"k\":\"MARK\"}}\nend",
                "ok\n<hidden>\nend",
            ),
        ] {
            assert_eq!(redact_text(text), hidden);
        }
        for text in [
            "failed to get token: x509: unknown",
            "Error: secret: shop/web-2 not found",
            "Token: invalid",
        ] {
            assert_eq!(redact_text(text), text);
        }
    }
}
