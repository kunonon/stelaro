//! Reads the Prometheus text format (version 0.0.4). The part of OpenMetrics whose sample lines are
//! written the same way can be read too.

use std::collections::HashMap;

use serde::Serialize;

/// One sample. value is the text as written (NaN and +Inf cannot be JSON numbers).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub(crate) struct Sample {
    pub name: String,
    pub labels: Vec<(String, String)>,
    pub value: String,
    /// The type written on the TYPE line. Empty if not written.
    pub kind: String,
    /// Whether it is an ever-increasing value (counters, and the counts and sums of histograms and
    /// summaries).
    pub cumulative: bool,
}

#[derive(Debug, Default, PartialEq)]
pub(crate) struct Exposition {
    pub samples: Vec<Sample>,
    /// Whether it was cut off at the item limit.
    pub truncated: bool,
}

/// Reads up to limit sample lines. Unreadable lines are skipped.
pub(crate) fn parse(text: &str, limit: usize) -> Exposition {
    let mut kinds: HashMap<&str, &str> = HashMap::new();
    let mut found = Exposition::default();
    for line in text.lines() {
        let line = line.trim();
        if let Some(comment) = line.strip_prefix('#') {
            let mut words = comment.split_whitespace();
            if words.next() == Some("TYPE")
                && let (Some(name), Some(kind)) = (words.next(), words.next())
            {
                kinds.insert(name.trim_matches('"'), kind);
            }
            continue;
        }
        let Some((name, labels, value)) = sample(line) else {
            continue;
        };
        if found.samples.len() == limit {
            found.truncated = true;
            break;
        }
        let (kind, cumulative) = kind_of(&name, &kinds);
        found.samples.push(Sample {
            kind: kind.to_owned(),
            cumulative,
            name,
            labels,
            value: value.to_owned(),
        });
    }
    found
}

/// Decides from the name the TYPE kind and whether it is an ever-increasing value.
fn kind_of<'a>(name: &str, kinds: &HashMap<&str, &'a str>) -> (&'a str, bool) {
    if let Some(kind) = kinds.get(name) {
        return (kind, *kind == "counter");
    }
    ["_bucket", "_count", "_sum", "_total", "_created"]
        .into_iter()
        .find_map(|suffix| {
            let kind = *kinds.get(name.strip_suffix(suffix)?)?;
            let part = match suffix {
                "_total" => kind == "counter",
                "_created" => return Some((kind, false)),
                _ => matches!(kind, "histogram" | "summary"),
            };
            part.then_some((kind, true))
        })
        .unwrap_or(("", false))
}

type Line<'a> = (String, Vec<(String, String)>, &'a str);

/// One line `name{label="value",…} value timestamp`. The form that writes the name quoted inside
/// the braces is read too.
fn sample(line: &str) -> Option<Line<'_>> {
    let end = line.find(|next: char| next == '{' || next.is_whitespace())?;
    let mut name = line[..end].to_owned();
    let mut labels = Vec::new();
    let mut rest = line[end..].trim_start();
    if let Some(inside) = rest.strip_prefix('{') {
        rest = inside.trim_start();
        loop {
            if let Some(after) = rest.strip_prefix('}') {
                rest = after;
                break;
            }
            let key;
            if rest.starts_with('"') {
                (key, rest) = quoted(rest)?;
                if !rest.trim_start().starts_with('=') {
                    name = key;
                    rest = next_entry(rest)?;
                    continue;
                }
            } else {
                let at = rest.find('=')?;
                key = rest[..at].trim().to_owned();
                rest = &rest[at..];
            }
            let value;
            (value, rest) = quoted(rest.trim_start().strip_prefix('=')?.trim_start())?;
            labels.push((key, value));
            rest = next_entry(rest)?;
        }
    }
    let value = rest.split_whitespace().next()?;
    (!name.is_empty() && value.parse::<f64>().is_ok()).then_some((name, labels, value))
}

/// Advances to the next label or the closing brace.
fn next_entry(rest: &str) -> Option<&str> {
    let rest = rest.trim_start();
    match rest.strip_prefix(',') {
        Some(after) => Some(after.trim_start()),
        None => rest.starts_with('}').then_some(rest),
    }
}

/// Unescapes a string starting with a quote and returns it with the rest.
fn quoted(text: &str) -> Option<(String, &str)> {
    let mut characters = text.strip_prefix('"')?.char_indices();
    let mut value = String::new();
    while let Some((at, next)) = characters.next() {
        match next {
            // Add 1 byte for the opening quote.
            '"' => return Some((value, &text[at + 2..])),
            '\\' => match characters.next()?.1 {
                'n' => value.push('\n'),
                other => value.push(other),
            },
            other => value.push(other),
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Vec<Sample> {
        parse(text, 100).samples
    }

    #[test]
    fn reads_type_labels_and_value_and_skips_timestamps_and_unreadable_lines() {
        let samples = read(concat!(
            "# HELP http_requests_total The \"total\"\n",
            "# TYPE http_requests_total counter\n",
            "http_requests_total{method=\"post\",path=\"/a,b}\\\"\\\\\\n\",} 1027 1395066363000\n",
            "\n",
            "temp 1.5e-3\n",
            "nan NaN\ninf +Inf\n",
            "broken{a=\"b\n",
            "<html> <body>\n",
        ));
        assert_eq!(samples.len(), 4);
        assert_eq!(
            samples[0],
            Sample {
                name: "http_requests_total".into(),
                labels: vec![
                    ("method".into(), "post".into()),
                    ("path".into(), "/a,b}\"\\\n".into()),
                ],
                value: "1027".into(),
                kind: "counter".into(),
                cumulative: true,
            }
        );
        assert_eq!(
            (samples[1].value.as_str(), samples[1].cumulative),
            ("1.5e-3", false)
        );
        assert_eq!(samples[2].value, "NaN");
        assert_eq!(samples[3].value, "+Inf");
    }

    #[test]
    fn histogram_and_summary_parts_and_openmetrics_counters_count_as_increasing_values() {
        let samples = read(concat!(
            "# TYPE h histogram\nh_bucket{le=\"+Inf\"} 3\nh_sum 9\nh_count 3\n",
            "# TYPE s summary\ns{quantile=\"0.5\"} 2\ns_count 4\n",
            "# TYPE c counter\nc_total 5 # {trace=\"x\"} 1\nc_created 1\n",
            "# TYPE g gauge\ng 1\ng_count 2\n",
        ));
        let cumulative: Vec<(&str, bool)> = samples
            .iter()
            .map(|sample| (sample.name.as_str(), sample.cumulative))
            .collect();
        assert_eq!(
            cumulative,
            [
                ("h_bucket", true),
                ("h_sum", true),
                ("h_count", true),
                ("s", false),
                ("s_count", true),
                ("c_total", true),
                ("c_created", false),
                ("g", false),
                ("g_count", false),
            ]
        );
    }

    #[test]
    fn reads_a_name_written_inside_the_braces_and_cuts_at_the_item_limit() {
        let samples = read("{\"my.metric\",\"a.b\"=\"日本\"} 1\n");
        assert_eq!(samples[0].name, "my.metric");
        assert_eq!(samples[0].labels, [("a.b".to_owned(), "日本".to_owned())]);
        let cut = parse("a 1\nb 2\nc 3\n", 2);
        assert_eq!((cut.samples.len(), cut.truncated), (2, true));
        assert!(!parse("a 1\nb 2\n", 2).truncated);
    }
}
