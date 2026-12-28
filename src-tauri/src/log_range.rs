//! Reading logs from a time. Reads the lines from the given time onward, oldest first, just once up
//! to the limit (does not follow). The continuation is read from the position last shown in the UI
//! (the run, its time and the number of lines around it). It does not change the cluster, so it can
//! be used while readonly.

use std::time::Duration;

use futures::StreamExt;
use k8s_openapi::jiff::{SignedDuration, Timestamp};
use serde::Deserialize;

use crate::cluster::{LogChunks, LogFrom};
use crate::connect_failure::plain;
use crate::logs::{
    Container, Failure, IDLE, LogEvent, LogLine, Source, boundary, ended_run, split_time, stamp,
};
use crate::operations::error_chain;

/// Upper limit on lines read at once (same as the number of lines kept in the UI).
const MAX_LIMIT: usize = 5000;

/// Upper limit on the number of times to re-check which run an opened stream belongs to.
const OPEN_TRIES: usize = 3;

/// Position to start reading.
#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct RangeFrom {
    /// For a first read, the time to read from (truncated to seconds). For a continuation, the
    /// newest time among the lines shown.
    pub time: Timestamp,
    /// Upper limit on the number of lines sent.
    pub limit: usize,
    /// When reading a continuation.
    pub resume: Option<Resume>,
}

/// Continuation position. The time alone does not determine how far lines with the same time were
/// shown, or whether the restart divider was shown.
#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct Resume {
    /// The run (containerID) of the last thing shown. If the restart divider has been shown, the
    /// run after the divider. If this run is the current one, the divider is not sent again.
    pub run: Option<String>,
    /// Time to start re-reading. Standard output and standard error timestamps can be out of order
    /// across a second boundary, so use 1 second before the second of time (never before the start
    /// time of the requested range).
    pub since: Timestamp,
    /// How many lines of this run written after since have been shown. The API can position only in
    /// seconds, so this number of re-delivered lines is skipped. Counting only lines with the same
    /// time would drop or duplicate lines when times are slightly out of order.
    pub skip: usize,
}

impl RangeFrom {
    /// Time to ask the API for.
    fn since(&self) -> Timestamp {
        whole_second(
            self.resume
                .as_ref()
                .map_or(self.time, |resume| resume.since),
        )
    }
}

/// Why reading stops.
enum Stop {
    /// The UI is closed and nothing can be sent.
    Closed,
    Failed(String),
}

/// Runs to read. previous is whether to read from the previous run, missed whether the run at the
/// continuation position can no longer be read.
#[derive(Debug, PartialEq)]
struct Plan {
    previous: bool,
    missed: bool,
}

/// The opened stream and the status when opened (None without permission to read the status).
struct Opened {
    now: Option<Container>,
    missed: bool,
    previous: Option<Result<LogChunks, Failure>>,
    current: LogChunks,
}

pub async fn read_range(
    source: impl Source,
    from: RangeFrom,
    send: impl FnMut(LogEvent) -> bool + Send,
) {
    read_range_at(IDLE, source, from, send).await;
}

async fn read_range_at(
    idle: Duration,
    mut source: impl Source,
    from: RangeFrom,
    mut send: impl FnMut(LogEvent) -> bool + Send,
) {
    let error = match read(idle, &mut source, &from, &mut send).await {
        Ok(()) => None,
        Err(Stop::Failed(error)) => Some(error),
        Err(Stop::Closed) => return,
    };
    send(LogEvent::End { error });
}

fn whole_second(time: Timestamp) -> Timestamp {
    Timestamp::from_second(time.as_second()).unwrap_or(time)
}

/// Decides which run to read from. The previous run can be read separately only when the one-before
/// run differs from the current run (while waiting to restart, they point to the same run).
fn plan(now: &Container, from: &RangeFrom) -> Plan {
    let readable = now.previous.is_some() && now.previous != now.run;
    match &from.resume {
        // startedAt is truncated to seconds, so during the second the current run started there can
        // also be lines of the previous run.
        None => Plan {
            previous: readable
                && now.started.is_none_or(|started| {
                    from.time.duration_since(started) < SignedDuration::from_secs(1)
                }),
            missed: false,
        },
        Some(resume) if resume.run.is_none() || resume.run == now.run => Plan {
            previous: false,
            missed: false,
        },
        // If it restarted 2 or more times since the last read, the rest of the run being read can
        // no longer be read.
        Some(resume) => Plan {
            previous: readable,
            missed: !(readable && resume.run == now.previous),
        },
    }
}

/// Opens the stream of the run to read. If it restarts while opening, the stream belongs to a
/// different run, so check after opening that the status did not change.
async fn open(source: &mut impl Source, from: &RangeFrom) -> Result<Opened, String> {
    let since = LogFrom::After(from.since());
    for _ in 0..OPEN_TRIES {
        let now = match source.container().await {
            Ok(now) => Some(now),
            Err(failure) if failure.code == Some(404) => return Err(failure.message),
            // Even if the status cannot be read, for example without permission to read pods, the
            // current run's log may still be readable.
            Err(_) => None,
        };
        let plan = now.as_ref().map_or(
            Plan {
                previous: false,
                missed: false,
            },
            |now| plan(now, from),
        );
        let previous = if plan.previous {
            Some(source.open_previous(since).await)
        } else {
            None
        };
        let current = source
            .open_current(since)
            .await
            .map_err(|failure| failure.message);
        if let Some(before) = &now {
            match source.container().await {
                Ok(after) if (&after.run, &after.previous) != (&before.run, &before.previous) => {
                    continue;
                }
                Err(failure) if failure.code == Some(404) => return Err(failure.message),
                _ => {}
            }
        }
        return Ok(Opened {
            now,
            missed: plan.missed,
            previous,
            current: current?,
        });
    }
    Err("the container kept restarting while its logs were being read".to_owned())
}

/// Number of lines sent and lines to skip.
struct Cursor {
    limit: usize,
    sent: usize,
    /// Lines left to skip, and the newest time among them.
    skip: Option<(usize, Timestamp)>,
    /// Time of the first line sent.
    first: Option<Timestamp>,
}

/// State after reading one run.
enum Pumped {
    /// Read to the end. last is the time of the last line. replaced is whether a message saying it
    /// cannot be read arrived instead of the log. lost is whether neither the previously shown
    /// lines nor any later lines were there.
    Done {
        last: Option<Timestamp>,
        replaced: bool,
        lost: bool,
    },
    Capped,
}

fn tell(send: &mut (impl FnMut(LogEvent) -> bool + Send), event: LogEvent) -> Result<(), Stop> {
    if send(event) {
        Ok(())
    } else {
        Err(Stop::Closed)
    }
}

/// Sends the lines of one run up to the limit. With notes, also sends lines without a time
/// (messages saying it cannot be read).
async fn pump(
    idle: Duration,
    mut chunks: LogChunks,
    since: Timestamp,
    notes: bool,
    cursor: &mut Cursor,
    send: &mut (impl FnMut(LogEvent) -> bool + Send),
) -> Result<Pumped, Stop> {
    let mut last: Option<Timestamp> = None;
    let skipping = cursor.skip.is_some();
    // Whether the previously shown lines still remain.
    let mut found = false;
    let mut gap_sent = false;
    let mut replaced = false;
    let mut capped = false;
    while !capped {
        let chunk = match tokio::time::timeout(idle, chunks.next()).await {
            Err(_) => {
                return Err(Stop::Failed(format!(
                    "no log data came for {} seconds",
                    idle.as_secs()
                )));
            }
            Ok(None) => break,
            Ok(Some(chunk)) => chunk,
        };
        let mut lines = Vec::with_capacity(chunk.len());
        let mut error = None;
        for line in chunk {
            let line = match line {
                Ok(line) => line,
                Err(cause) => {
                    error = Some(cause);
                    break;
                }
            };
            let (time, text) = split_time(line);
            let Some(time) = time else {
                // We asked with timestamps, so a line without one is not a log line but a message
                // saying it could not be read. It gives no clue to the position.
                replaced = true;
                if notes {
                    lines.push(LogLine { time: None, text });
                }
                continue;
            };
            if time < since {
                continue;
            }
            last = last.max(Some(time));
            if let Some((left, until)) = &mut cursor.skip {
                if time <= *until {
                    found = true;
                    if *left > 0 {
                        *left -= 1;
                        continue;
                    }
                }
                cursor.skip = None;
            }
            if skipping && !found && !gap_sent {
                gap_sent = true;
                tell(send, LogEvent::Gap)?;
            }
            // Only when there is a line past the limit do we know there is a continuation.
            if cursor.sent == cursor.limit {
                capped = true;
                break;
            }
            cursor.sent += 1;
            cursor.first = cursor.first.or(Some(time));
            lines.push(LogLine {
                time: Some(stamp(time)),
                text,
            });
        }
        if !lines.is_empty() {
            tell(send, LogEvent::Lines { lines })?;
        }
        if let Some(cause) = error {
            return Err(Stop::Failed(plain(error_chain(&cause))));
        }
    }
    cursor.skip = None;
    if capped {
        tell(send, LogEvent::Capped)?;
        return Ok(Pumped::Capped);
    }
    Ok(Pumped::Done {
        last,
        replaced,
        lost: skipping && !found && !gap_sent,
    })
}

async fn read(
    idle: Duration,
    source: &mut impl Source,
    from: &RangeFrom,
    send: &mut (impl FnMut(LogEvent) -> bool + Send),
) -> Result<(), Stop> {
    let Opened {
        now,
        missed: lost,
        previous,
        current,
    } = open(source, from).await.map_err(Stop::Failed)?;
    let since = from.since();
    let mut cursor = Cursor {
        limit: from.limit.clamp(1, MAX_LIMIT),
        sent: 0,
        skip: match &from.resume {
            Some(resume) if resume.skip > 0 && !lost => Some((resume.skip, from.time)),
            _ => None,
        },
        first: None,
    };
    let resumed = from.resume.is_some();
    let (run, before) = now
        .as_ref()
        .map_or((None, None), |now| (now.run.clone(), now.previous.clone()));
    let started = now.as_ref().and_then(|now| now.started);
    let ends = now.as_ref().map_or(&[][..], |now| &now.ends);
    // Whether to look for the oldest remaining line in the previous run.
    let mut in_previous = false;
    let mut capped = false;
    if lost {
        // Between the run at the continuation position and the runs after it. After the divider,
        // the oldest run currently readable.
        let at = if previous.is_some() {
            ended_run(ends, before.as_deref()).and_then(|end| end.started_at?.parse().ok())
        } else {
            started
        };
        tell(
            send,
            LogEvent::Restarted {
                at: at.map(stamp),
                missed: true,
                ended: None,
            },
        )?;
    }
    if let Some(opened) = previous {
        tell(
            send,
            LogEvent::Reading {
                run: before.clone(),
            },
        )?;
        // Even if it becomes unreadable midway, read the current run. The gap is reported with the
        // divider.
        let pumped = match opened {
            Ok(chunks) => pump(idle, chunks, since, false, &mut cursor, send).await,
            Err(failure) => Err(Stop::Failed(failure.message)),
        };
        let (last, missed) = match pumped {
            Ok(Pumped::Done {
                last,
                replaced,
                lost,
            }) => {
                // If a whole run became unreadable, whether there were missing lines is unknown.
                // Report with the divider only.
                if lost && !replaced {
                    tell(send, LogEvent::Gap)?;
                }
                (last, replaced)
            }
            Ok(Pumped::Capped) => {
                capped = true;
                (None, false)
            }
            Err(Stop::Failed(_)) => (None, true),
            Err(Stop::Closed) => return Err(Stop::Closed),
        };
        in_previous = !missed;
        cursor.skip = None;
        if !capped {
            tell(
                send,
                LogEvent::Restarted {
                    at: boundary(started, last).map(stamp),
                    missed,
                    ended: ended_run(ends, before.as_deref()),
                },
            )?;
        }
    }
    if !capped {
        tell(send, LogEvent::Reading { run })?;
        let pumped = pump(idle, current, since, !resumed, &mut cursor, send).await?;
        // Not a single line remained.
        if let Pumped::Done { lost: true, .. } = pumped {
            tell(send, LogEvent::Gap)?;
        }
    }
    // When there is no line at the requested time, the first remaining line tells whether lines no
    // longer remain or nothing was just written in between.
    if !resumed
        && let Some(first) = cursor.first
        && whole_second(first) > since
        && let Some(oldest) = head(idle, source, in_previous).await
        // If it restarts during the read, the head of a different run is returned.
        && oldest <= first
        && oldest > since
    {
        tell(
            send,
            LogEvent::Oldest {
                time: stamp(oldest),
            },
        )?;
    }
    Ok(())
}

/// Time of the first remaining line.
async fn head(idle: Duration, source: &mut impl Source, previous: bool) -> Option<Timestamp> {
    let mut chunks = if previous {
        source.open_previous(LogFrom::Head).await
    } else {
        source.open_current(LogFrom::Head).await
    }
    .ok()?;
    let line = tokio::time::timeout(idle, chunks.next())
        .await
        .ok()??
        .into_iter()
        .next()?
        .ok()?;
    split_time(line).0
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;
    use crate::logs::{EndedRun, State};

    /// One run. A line is (time, body).
    #[derive(Clone)]
    struct Run {
        id: &'static str,
        started: &'static str,
        lines: Vec<(&'static str, &'static str)>,
    }

    /// Stands in for the kubelet. Returns only the current run and the one before, and applies
    /// sinceTime in seconds.
    #[derive(Clone, Default)]
    struct Node {
        runs: Vec<Run>,
        /// The previous run has been cleaned up and a substitute message arrives.
        previous_gone: bool,
        /// Number of times reading the status advances to the next run.
        restarting: VecDeque<Vec<Run>>,
        /// Why the status cannot be read.
        blind: Option<u16>,
    }

    fn time(text: &str) -> Timestamp {
        text.parse().unwrap()
    }

    fn at(second: &str) -> String {
        format!("2026-12-23T10:00:{second}Z")
    }

    fn run(id: &'static str, started: &'static str, lines: &[(&'static str, &'static str)]) -> Run {
        Run {
            id,
            started,
            lines: lines.to_vec(),
        }
    }

    impl Node {
        fn chunks(lines: Vec<String>) -> LogChunks {
            Box::pin(futures::stream::iter(
                lines.into_iter().map(|line| vec![Ok(line)]),
            ))
        }

        fn serve(run: &Run, from: LogFrom) -> LogChunks {
            let line = |(second, text): &(&str, &str)| format!("{} {text}", at(second));
            Self::chunks(match from {
                LogFrom::Head => run.lines.iter().take(1).map(line).collect(),
                LogFrom::After(since) => run
                    .lines
                    .iter()
                    .filter(|(second, _)| time(&at(second)) >= since)
                    .map(line)
                    .collect(),
                _ => unreachable!(),
            })
        }
    }

    impl Source for Node {
        async fn open(&mut self, _: LogFrom) -> Result<LogChunks, Failure> {
            unreachable!("does not follow")
        }

        async fn open_previous(&mut self, from: LogFrom) -> Result<LogChunks, Failure> {
            if self.previous_gone {
                return Ok(Self::chunks(vec![
                    "unable to retrieve container logs for containerd://x".to_owned(),
                ]));
            }
            Ok(Self::serve(&self.runs[self.runs.len() - 2], from))
        }

        async fn open_current(&mut self, from: LogFrom) -> Result<LogChunks, Failure> {
            Ok(Self::serve(self.runs.last().unwrap(), from))
        }

        async fn container(&mut self) -> Result<Container, Failure> {
            if let Some(code) = self.blind {
                return Err(Failure {
                    code: Some(code),
                    message: "no access".to_owned(),
                });
            }
            let now = self.runs.last().unwrap();
            let before = self.runs.iter().rev().nth(1);
            let container = Container {
                run: Some(now.id.to_owned()),
                started: Some(time(&at(now.started))),
                previous: before.map(|run| run.id.to_owned()),
                state: State::Running,
                restarts: self.runs.len() as i32 - 1,
                ends: before
                    .map(|run| ended(run.id, run.started))
                    .into_iter()
                    .collect(),
            };
            if let Some(runs) = self.restarting.pop_front() {
                self.runs = runs;
            }
            Ok(container)
        }
    }

    fn ended(id: &str, started: &str) -> EndedRun {
        EndedRun {
            run: id.to_owned(),
            reason: Some("Error".to_owned()),
            exit_code: 1,
            started_at: Some(at(started)),
            finished_at: None,
        }
    }

    fn read(node: &Node, from: &RangeFrom) -> Vec<LogEvent> {
        let mut events = vec![];
        tauri::async_runtime::block_on(read_range_at(
            Duration::from_millis(50),
            node.clone(),
            from.clone(),
            |event| {
                events.push(event);
                true
            },
        ));
        events
    }

    fn first(second: &str, limit: usize) -> RangeFrom {
        RangeFrom {
            time: time(&at(second)),
            limit,
            resume: None,
        }
    }

    /// What appears in the UI. A line is "time body", and a divider starts with "--".
    fn shown(events: &[LogEvent]) -> Vec<String> {
        events
            .iter()
            .flat_map(|event| match event {
                LogEvent::Lines { lines } => lines
                    .iter()
                    .map(|line| {
                        format!(
                            "{} {}",
                            line.time.as_deref().map_or("-", |time| &time[17..21]),
                            line.text
                        )
                    })
                    .collect(),
                LogEvent::Restarted { at, missed, ended } => vec![format!(
                    "-- {}{}{}",
                    at.as_deref().map_or("-", |at| &at[17..21]),
                    if *missed { " missed" } else { "" },
                    ended
                        .as_ref()
                        .map_or(String::new(), |end| format!(" {}", end.run))
                )],
                LogEvent::Gap => vec!["gap".to_owned()],
                LogEvent::Oldest { time } => vec![format!("oldest {}", &time[17..21])],
                LogEvent::End { error: Some(error) } => vec![format!("error {error}")],
                _ => vec![],
            })
            .collect()
    }

    /// Builds the next position from the notices read, counting the same way as the UI (cutRange in
    /// src/domain/log-range.ts). recent is the times of the last run's lines shown after since.
    fn after(from: &RangeFrom, recent: &mut Vec<Timestamp>, events: &[LogEvent]) -> RangeFrom {
        let mut run = from.resume.as_ref().and_then(|resume| resume.run.clone());
        let mut times = recent.clone();
        for event in events {
            match event {
                LogEvent::Reading { run: next } => {
                    if *next != run {
                        times.clear();
                    }
                    run = next.clone();
                }
                LogEvent::Lines { lines } => times.extend(
                    lines
                        .iter()
                        .filter_map(|line| line.time.as_deref().map(time)),
                ),
                _ => {}
            }
        }
        let time = times.iter().copied().max().unwrap_or(from.time);
        let since = from
            .since()
            .max(whole_second(time) - SignedDuration::from_secs(1));
        times.retain(|at| *at >= since);
        recent.clone_from(&times);
        RangeFrom {
            time,
            limit: from.limit,
            resume: Some(Resume {
                run,
                since,
                skip: times.len(),
            }),
        }
    }

    fn capped(events: &[LogEvent]) -> bool {
        events.contains(&LogEvent::Capped)
    }

    fn restarted_node() -> Node {
        Node {
            runs: vec![
                run(
                    "a",
                    "01",
                    &[
                        ("01.1", "a1"),
                        ("02.5", "a2"),
                        ("02.5", "a3"),
                        ("02.5", "a4"),
                        ("05.2", "a5"),
                    ],
                ),
                // It restarted within the second it crashed. The start is truncated to seconds and
                // comes before the previous run's last line.
                run(
                    "b",
                    "05",
                    &[
                        ("05.4", "b1"),
                        // Standard output and standard error times were out of order.
                        ("05.9", "b2"),
                        ("05.8", "b3"),
                        ("05.9", "b4"),
                        ("07.0", "b5"),
                    ],
                ),
            ],
            ..Default::default()
        }
    }

    /// Reads with the limit set to limit until there is no continuation.
    fn read_all(node: &Node, start: &str, limit: usize) -> Vec<String> {
        let mut from = first(start, limit);
        let mut recent = vec![];
        let mut all = vec![];
        for turn in 0.. {
            assert!(turn < 12, "does not advance: {limit}");
            let events = read(node, &from);
            all.extend(shown(&events));
            from = after(&from, &mut recent, &events);
            if !capped(&events) {
                break;
            }
        }
        // After reading to the end, nothing arrives. The divider is not sent again either.
        assert_eq!(shown(&read(node, &from)), Vec::<String>::new(), "{limit}");
        all
    }

    #[test]
    fn reads_from_the_given_time_previous_and_current_runs_oldest_first_with_a_divider() {
        assert_eq!(
            shown(&read(&restarted_node(), &first("02", 100))),
            [
                "02.5 a2",
                "02.5 a3",
                "02.5 a4",
                "05.2 a5",
                "-- 05.2 a",
                "05.4 b1",
                "05.9 b2",
                "05.8 b3",
                "05.9 b4",
                "07.0 b5"
            ]
        );
        // If later than the second the current run started, the previous run is not read.
        assert_eq!(
            shown(&read(&restarted_node(), &first("06", 100))),
            ["07.0 b5"]
        );
    }

    #[test]
    fn a_start_time_at_the_upper_limit_still_reads_the_previous_run() {
        let now = Container {
            run: Some("b".to_owned()),
            started: Some(time("9999-12-30T22:00:00Z")),
            previous: Some("a".to_owned()),
            state: State::Running,
            restarts: 1,
            ends: vec![],
        };
        assert_eq!(
            plan(&now, &first("02", 100)),
            Plan {
                previous: true,
                missed: false
            }
        );
    }

    #[test]
    fn wherever_cut_reading_in_pieces_equals_reading_once_with_no_duplicate_divider() {
        let node = restarted_node();
        let whole = shown(&read(&node, &first("01", 100)));
        assert_eq!(whole.len(), 11);
        for limit in 1..=10 {
            assert_eq!(read_all(&node, "01", limit), whole, "{limit}");
        }
    }

    #[test]
    fn times_out_of_order_across_a_second_boundary_cause_no_duplicates_or_gaps_at_any_cut() {
        let node = Node {
            runs: vec![run(
                "a",
                "01",
                &[
                    ("01.1", "o"),
                    // Lines before the start time of the requested range are not shown even in a
                    // continuation, nor counted in the number to skip.
                    ("04.9", "early"),
                    ("05.1", "p"),
                    ("06.0", "x"),
                    ("05.9", "y"),
                    ("06.2", "z"),
                    ("07.1", "u"),
                    ("06.9", "v"),
                    ("08.0", "w"),
                ],
            )],
            ..Default::default()
        };
        for (start, count) in [("01", 9), ("05", 7)] {
            let whole = read_all(&node, start, 100);
            assert_eq!(whole.len(), count);
            for limit in 1..=count {
                assert_eq!(read_all(&node, start, limit), whole, "{start} {limit}");
            }
        }
    }

    #[test]
    fn reading_to_the_end_exactly_at_the_limit_does_not_say_there_is_more() {
        assert!(!capped(&read(&restarted_node(), &first("01", 10))));
        assert!(capped(&read(&restarted_node(), &first("01", 9))));
    }

    #[test]
    fn after_the_divider_is_shown_it_is_not_resent_even_if_no_current_run_lines_were_read() {
        let from = RangeFrom {
            time: time(&at("01")),
            limit: 100,
            resume: Some(Resume {
                run: Some("b".to_owned()),
                since: time(&at("01")),
                skip: 0,
            }),
        };
        assert_eq!(
            shown(&read(&restarted_node(), &from))[..2],
            ["05.4 b1", "05.9 b2"]
        );
    }

    #[test]
    fn reports_the_oldest_remaining_line_time_only_when_it_is_later_than_requested() {
        let node = restarted_node();
        assert_eq!(
            shown(&read(
                &Node {
                    runs: node.runs.clone(),
                    ..Default::default()
                },
                &RangeFrom {
                    time: time("2026-12-23T09:00:00Z"),
                    limit: 1,
                    resume: None
                }
            )),
            ["01.1 a1", "oldest 01.1"]
        );
        // If there are merely no lines in between, do not call it the oldest line.
        assert_eq!(
            shown(&read(&node, &first("03", 1))),
            ["05.2 a5", "-- 05.2 a"],
            "the line at 02.5 remains"
        );
        // If there is not a single line, say nothing.
        assert_eq!(shown(&read(&node, &first("30", 1))), Vec::<String>::new());
    }

    #[test]
    fn if_the_previous_run_cannot_be_read_reports_with_a_divider_and_reads_the_current_run() {
        let node = Node {
            previous_gone: true,
            ..restarted_node()
        };
        assert_eq!(
            shown(&read(&node, &first("01", 2))),
            ["-- 05.0 missed a", "05.4 b1", "05.9 b2", "oldest 05.4"]
        );
    }

    #[test]
    fn after_one_restart_continues_from_the_previous_run_and_after_2_or_more_reports_a_gap() {
        let mut node = restarted_node();
        let events = read(&node, &first("06", 100));
        let from = after(&first("06", 100), &mut vec![], &events);
        node.runs[1].lines.push(("08.1", "b6"));
        node.runs.push(run("c", "09", &[("09.5", "c1")]));
        assert_eq!(
            shown(&read(&node, &from)),
            ["08.1 b6", "-- 09.0 b", "09.5 c1"]
        );
        node.runs.push(run("d", "11", &[("11.5", "d1")]));
        assert_eq!(
            shown(&read(&node, &from)),
            ["-- 09.0 missed", "09.5 c1", "-- 11.0 c", "11.5 d1"]
        );
    }

    #[test]
    fn if_the_whole_previous_run_became_unreadable_reports_only_a_divider_not_a_gap() {
        let mut node = restarted_node();
        let from = after(
            &first("06", 100),
            &mut vec![],
            &read(&node, &first("06", 100)),
        );
        node.runs.push(run("c", "09", &[("09.5", "c1")]));
        node.previous_gone = true;
        assert_eq!(shown(&read(&node, &from)), ["-- 09.0 missed b", "09.5 c1"]);
    }

    #[test]
    fn if_previously_shown_lines_no_longer_remain_reports_a_possible_gap() {
        let mut node = restarted_node();
        let from = after(
            &first("06", 100),
            &mut vec![],
            &read(&node, &first("06", 100)),
        );
        node.runs[1].lines = vec![("20.0", "b9")];
        assert_eq!(shown(&read(&node, &from)), ["gap", "20.0 b9"]);
        node.runs[1].lines = vec![];
        assert_eq!(shown(&read(&node, &from)), ["gap"]);
    }

    #[test]
    fn reopens_on_a_restart_while_opening_and_fails_if_it_does_not_settle() {
        let mut node = restarted_node();
        let mut later = node.runs.clone();
        later.push(run("c", "09", &[("09.5", "c1")]));
        node.restarting = VecDeque::from([later.clone()]);
        assert_eq!(
            shown(&read(&node, &first("07", 100))),
            ["07.0 b5", "-- 09.0 b", "09.5 c1"]
        );
        let first_runs = node.runs.clone();
        node.restarting = (0..8)
            .map(|turn| {
                if turn % 2 == 0 {
                    later.clone()
                } else {
                    first_runs.clone()
                }
            })
            .collect();
        assert_eq!(
            shown(&read(&node, &first("07", 100))),
            ["error the container kept restarting while its logs were being read"]
        );
    }

    #[test]
    fn reads_the_current_run_without_status_permission_and_fails_if_the_pod_is_gone() {
        let blind = |code| Node {
            blind: Some(code),
            ..restarted_node()
        };
        assert_eq!(shown(&read(&blind(403), &first("06", 100))), ["07.0 b5"]);
        assert_eq!(
            shown(&read(&blind(404), &first("06", 100))),
            ["error no access"]
        );
    }

    /// With a Pod that writes a fixed number of lines, crashes and starts again, compare the result
    /// of reading in small pieces with reading at once, and check the export too.
    #[test]
    #[ignore = "requires the development cluster started with make up"]
    fn development_cluster_paged_reads_across_a_restart_match_one_read_and_all_go_to_a_file() {
        use futures::FutureExt;
        use k8s_openapi::api::core::v1::Pod;
        use kube::api::{Api, DeleteParams, PostParams};
        use tokio::sync::watch;

        tauri::async_runtime::block_on(async {
            let (client, _) = crate::cluster::connect(
                &crate::cluster::KubeconfigSource::Default,
                crate::cluster::DEV_CONTEXT,
                &std::sync::Arc::default(),
            )
            .await
            .unwrap();
            let pods: Api<Pod> = Api::namespaced(client.clone(), "default");
            let name = format!("stelaro-logs-range-{}", std::process::id());
            // Writes 60 lines at once, mixed between standard output and standard error. The first
            // run crashes, and the second keeps running.
            let script = "for i in $(seq 1 30); do echo out-$i; echo err-$i >&2; done; \
                if [ -e /data/again ]; then sleep 600; fi; touch /data/again; sleep 2; exit 3";
            let pod: Pod = serde_json::from_value(serde_json::json!({
                "metadata": { "name": name },
                "spec": {
                    "terminationGracePeriodSeconds": 0,
                    "volumes": [{ "name": "data", "emptyDir": {} }],
                    "containers": [{
                        "name": "app", "image": "busybox", "imagePullPolicy": "IfNotPresent",
                        "command": ["sh", "-c", script],
                        "volumeMounts": [{ "name": "data", "mountPath": "/data" }]
                    }]
                }
            }))
            .unwrap();
            pods.create(&PostParams::default(), &pod).await.unwrap();
            let checked = std::panic::AssertUnwindSafe(async {
                let source = || {
                    let client = client.clone();
                    crate::logs::Cluster::new(
                        move || Ok((client.clone(), watch::channel(()).1)),
                        "default".to_owned(),
                        name.clone(),
                        None,
                    )
                    .unwrap()
                };
                for _ in 0..90 {
                    let now = source().container().await.unwrap();
                    if now.restarts == 1 && now.state == State::Running {
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
                let read = |from: RangeFrom| async {
                    let mut events = vec![];
                    read_range(source(), from, |event| {
                        events.push(event);
                        true
                    })
                    .await;
                    events
                };
                let start = |limit| RangeFrom {
                    time: Timestamp::now() - SignedDuration::from_mins(10),
                    limit,
                    resume: None,
                };
                let plain = |events: &[LogEvent]| {
                    shown(events)
                        .into_iter()
                        .filter(|line| !line.starts_with("oldest"))
                        .collect::<Vec<_>>()
                };
                let whole = read(start(5000)).await;
                let lines = plain(&whole);
                assert_eq!(lines.len(), 121, "{lines:?}");
                assert_eq!(
                    lines.iter().filter(|line| line.starts_with("--")).count(),
                    1
                );
                assert!(!capped(&whole));
                assert!(
                    whole
                        .iter()
                        .any(|event| matches!(event, LogEvent::Oldest { .. })),
                    "lines from 10 minutes ago do not remain"
                );
                for limit in [7, 30, 60, 61] {
                    let mut from = start(limit);
                    let mut recent = vec![];
                    let mut all = vec![];
                    for _ in 0..40 {
                        let events = read(from.clone()).await;
                        all.extend(plain(&events));
                        from = after(&from, &mut recent, &events);
                        if !capped(&events) {
                            break;
                        }
                    }
                    assert_eq!(all, lines, "{limit}");
                }

                for previous in [false, true] {
                    let path = std::env::temp_dir().join(format!("{name}-{previous}.log"));
                    let mut file = tokio::fs::File::create(&path).await.unwrap();
                    let log = crate::save::LogFile {
                        namespace: "default".to_owned(),
                        pod: name.clone(),
                        uid: pods.get(&name).await.unwrap().metadata.uid,
                        container: "app".to_owned(),
                        file: "x".to_owned(),
                        label: String::new(),
                    };
                    crate::save::write_log(&client, &log, previous, &mut file, &|_| {})
                        .await
                        .unwrap();
                    let written = std::fs::read_to_string(&path).unwrap();
                    std::fs::remove_file(&path).unwrap();
                    assert_eq!(written.lines().count(), 60, "{previous}");
                }
            })
            .catch_unwind()
            .await;
            let _ = pods
                .delete(
                    &name,
                    &DeleteParams {
                        grace_period_seconds: Some(0),
                        ..DeleteParams::default()
                    },
                )
                .await;
            if let Err(panic) = checked {
                std::panic::resume_unwind(panic);
            }
        });
    }
}
