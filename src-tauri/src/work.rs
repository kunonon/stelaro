//! The list of work tied to connections. On disconnect, on switching to Read-only and on app exit,
//! each is stopped from here exactly once.
//! New kinds of work (watch, waiting operations, relay Jobs, temporary Pods and so on) register
//! with Connections::register instead of adding handling to disconnect and the like.

use std::collections::HashMap;
use std::pin::Pin;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use kube::Client;
use tauri::async_runtime::JoinHandle;

use crate::Connections;
use crate::change::Destination;

/// What the work needs in order to continue.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Needs {
    /// Only the connection. It does not change the cluster, so it continues even on Read-only.
    Connection,
    /// Permission to change this destination. Stopped on Read-only.
    Writable(Destination),
}

/// The reason for stopping.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum StopReason {
    ReadOnly,
    Disconnected,
    /// The user stopped just that work.
    Asked,
    /// The app is exiting. The returned future is awaited for only 1 second (EXIT_GRACE), so what
    /// cannot be removed is left to cluster-side deadlines (activeDeadlineSeconds and so on).
    Exit,
}

pub(crate) type Stopping = Pin<Box<dyn Future<Output = ()> + Send>>;

/// The function that stops a work. It is called only once. Stopping happens on the spot, and
/// cleanup (deleting objects created in the cluster and so on) is returned as a future.
/// When called, the connection table no longer has the Client (disconnect) or a Client for changes
/// cannot be obtained (Read-only), so it holds, from the start, the Client needed for cleanup and
/// the uid of what may be deleted.
/// To delete objects created in the cluster, use Connections::register_cleanup so that it can be
/// sent after a reconnect too.
/// It does not touch the list (Connections::register).
pub(crate) type StopWork = Box<dyn FnOnce(StopReason) -> Stopping + Send>;

struct Work {
    connection_id: String,
    needs: Needs,
    stop: StopWork,
    /// The connection's current Client, held only by cleanup registrations (register_cleanup).
    cleanup: Option<CleanupClient>,
}

/// A Client swapped on each reconnect. The previous Client may be stuck with stopped authentication
/// and unable to send requests.
type CleanupClient = Arc<Mutex<Client>>;

#[derive(Default)]
pub(crate) struct Works {
    running: Mutex<HashMap<u64, Work>>,
    /// Cleanup of stopped work that has not finished yet, so that exiting the app right after
    /// Read-only or disconnect can wait for it.
    finishing: Mutex<Vec<JoinHandle<()>>>,
}

impl Works {
    /// Stops the work of that connection that the reason applies to. Does not wait for cleanup.
    /// Call after changing the connection table and releasing the lock (the Connections rule).
    pub(crate) fn stop(&self, connection_id: &str, reason: StopReason) {
        for stopping in self.take(reason, |work| {
            work.connection_id == connection_id
                && (reason != StopReason::ReadOnly || matches!(work.needs, Needs::Writable(_)))
        }) {
            let mut finishing = self.finishing.lock().unwrap();
            finishing.retain(|task| !task.inner().is_finished());
            finishing.push(tauri::async_runtime::spawn(stopping));
        }
    }

    /// Stops all work in order to exit the app. Returns the cleanup futures, including unfinished
    /// ones of previously stopped work.
    pub(crate) fn stop_all(&self) -> Vec<Stopping> {
        let mut stopping = self.take(StopReason::Exit, |_| true);
        let finishing = std::mem::take(&mut *self.finishing.lock().unwrap());
        for task in finishing {
            if !task.inner().is_finished() {
                stopping.push(Box::pin(async {
                    let _ = task.await;
                }));
            }
        }
        stopping
    }

    /// Remove from the list, release the lock, then stop.
    fn take(&self, reason: StopReason, stops: impl Fn(&Work) -> bool) -> Vec<Stopping> {
        let taken: Vec<Work> = self
            .running
            .lock()
            .unwrap()
            .extract_if(|_, work| stops(work))
            .map(|(_, work)| work)
            .collect();
        taken.into_iter().map(|work| (work.stop)(reason)).collect()
    }

    /// Stops just one work. Returns the cleanup future so that the caller can wait for it. None if
    /// already removed.
    /// IDs are shared with other work, so cleanup registrations (register_cleanup) are not stopped.
    pub(crate) fn end(&self, id: u64) -> Option<Stopping> {
        let (_, work) = self
            .running
            .lock()
            .unwrap()
            .extract_if(|key, work| *key == id && work.cleanup.is_none())
            .next()?;
        Some((work.stop)(StopReason::Asked))
    }

    /// Removes work that finished by itself. The stop function is not called. Does nothing if
    /// already removed.
    pub(crate) fn finish(&self, id: u64) {
        // The Drop of what the stop function holds runs after the lock is released.
        let finished = self.running.lock().unwrap().remove(&id);
        drop(finished);
    }

    /// Removes a cleanup registration (register_cleanup) without doing anything, when the created
    /// object has been deleted or it was decided to keep it.
    /// IDs are shared with other work, so those of another connection and non-cleanup work are not
    /// removed.
    pub(crate) fn release(&self, connection_id: &str, id: u64) {
        let released = self
            .running
            .lock()
            .unwrap()
            .extract_if(|key, work| {
                *key == id && work.connection_id == connection_id && work.cleanup.is_some()
            })
            .next();
        drop(released);
    }

    /// Replaces the Client of that connection's cleanups with the current Client in the connection
    /// table (after reconnecting).
    /// current is called while holding the list lock for the same reason as refresh_client in
    /// portforward.
    pub(crate) fn refresh_client(
        &self,
        connection_id: &str,
        current: impl FnOnce() -> Option<Client>,
    ) {
        let works = self.running.lock().unwrap();
        let Some(client) = current() else {
            return;
        };
        for work in works.values() {
            if work.connection_id == connection_id
                && let Some(held) = &work.cleanup
            {
                *held.lock().unwrap() = client.clone();
            }
        }
    }
}

impl Connections {
    /// Starts a work, adds it to the list and returns the ID used to remove it (Works::finish).
    /// So that it cannot disagree with disconnect or Read-only, it checks the connection, starts
    /// and adds while holding the list lock.
    /// When rejected, start is not called. The caller sees the Err and cleans up what it made
    /// before calling.
    /// start and the stop function it returns must not touch the list (they would deadlock on the
    /// same lock).
    pub(crate) fn register(
        &self,
        connection_id: &str,
        needs: Needs,
        start: impl FnOnce(u64) -> StopWork,
    ) -> Result<u64, String> {
        self.add(connection_id, needs, |id| Ok((start(id), None)))
    }

    /// Registers cleanup of something created in the cluster. cleanup receives the reason for
    /// stopping and the connection's current Client.
    /// It is also called on Read-only, and then removed from the list (not called if disconnected
    /// afterwards).
    pub(crate) fn register_cleanup(
        &self,
        connection_id: &str,
        to: Destination,
        cleanup: impl FnOnce(StopReason, Client) -> Stopping + Send + 'static,
    ) -> Result<u64, String> {
        self.add(connection_id, Needs::Writable(to), |_| {
            let held = Arc::new(Mutex::new(self.client(connection_id)?));
            let client = held.clone();
            let stop: StopWork = Box::new(move |reason| {
                let client = client.lock().unwrap().clone();
                cleanup(reason, client)
            });
            Ok((stop, Some(held)))
        })
    }

    fn add(
        &self,
        connection_id: &str,
        needs: Needs,
        start: impl FnOnce(u64) -> Result<(StopWork, Option<CleanupClient>), String>,
    ) -> Result<u64, String> {
        #[cfg(test)]
        crate::before_list_lock();
        let mut works = self.works.running.lock().unwrap();
        match &needs {
            Needs::Connection => self.client(connection_id).map(|_| ())?,
            Needs::Writable(to) => self.writable(connection_id, to)?,
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (stop, cleanup) = start(id)?;
        works.insert(
            id,
            Work {
                connection_id: connection_id.to_owned(),
                needs,
                stop,
                cleanup,
            },
        );
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, mpsc};
    use std::time::Duration;

    use super::*;
    use crate::disconnect;

    type Stops = Arc<Mutex<Vec<(&'static str, StopReason, bool)>>>;

    /// A list with writable connections "1" and "2".
    fn connections() -> Connections {
        let connections = Connections::default();
        for id in ["1", "2"] {
            let config = kube::Config::new("http://127.0.0.1:1".parse().unwrap());
            connections.insert(id, kube::Client::try_from(config).unwrap(), false);
        }
        connections
    }

    fn writable() -> Needs {
        Needs::Writable(Destination::Namespace("shop".into()))
    }

    /// Registers work that keeps its name and reason when stopped. The third value is whether it
    /// ran through to the cleanup future.
    fn register(
        connections: &Connections,
        connection_id: &str,
        needs: Needs,
        name: &'static str,
        stops: &Stops,
    ) -> Result<u64, String> {
        let stops = stops.clone();
        connections.register(connection_id, needs, |_| {
            Box::new(move |reason| {
                stops.lock().unwrap().push((name, reason, false));
                Box::pin(async move {
                    stops.lock().unwrap().push((name, reason, true));
                })
            })
        })
    }

    fn registered(connections: &Connections) -> Stops {
        let stops = Stops::default();
        for (id, needs, name) in [
            ("1", Needs::Connection, "watch"),
            ("1", writable(), "job"),
            ("2", writable(), "other"),
        ] {
            register(connections, id, needs, name, &stops).unwrap();
        }
        stops
    }

    /// Waits until the records of stops and cleanups reach count entries.
    async fn wait(stops: &Stops, count: usize) -> Vec<(&'static str, StopReason, bool)> {
        for _ in 0..500 {
            if stops.lock().unwrap().len() >= count {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        stops.lock().unwrap().clone()
    }

    #[test]
    fn read_only_stops_only_the_writing_work_of_that_connection_once() {
        tauri::async_runtime::block_on(async {
            let connections = connections();
            let stops = registered(&connections);
            connections.set_read_only("1", false).unwrap();
            assert!(stops.lock().unwrap().is_empty());
            connections.set_read_only("1", true).unwrap();
            connections.set_read_only("1", true).unwrap();
            let stopped = [
                ("job", StopReason::ReadOnly, false),
                ("job", StopReason::ReadOnly, true),
            ];
            assert_eq!(wait(&stops, 2).await, stopped);
            // Running work stops when disconnected. Stopped work is not stopped again.
            disconnect(&connections, "1");
            let stopped = wait(&stops, 4).await;
            assert_eq!(
                stopped[2..],
                [
                    ("watch", StopReason::Disconnected, false),
                    ("watch", StopReason::Disconnected, true)
                ]
            );
        });
    }

    #[test]
    fn disconnect_stops_all_work_of_that_connection_and_keeps_other_connections_work() {
        tauri::async_runtime::block_on(async {
            let connections = connections();
            let stops = registered(&connections);
            disconnect(&connections, "1");
            disconnect(&connections, "1");
            let mut stopped: Vec<_> = wait(&stops, 4).await;
            assert!(
                stopped
                    .iter()
                    .all(|(_, reason, _)| *reason == StopReason::Disconnected)
            );
            stopped.sort_by_key(|(name, _, finished)| (*name, *finished));
            let names: Vec<_> = stopped.iter().map(|(name, _, _)| *name).collect();
            assert_eq!(names, ["job", "job", "watch", "watch"]);
        });
    }

    #[test]
    fn exiting_the_app_stops_all_work_and_waits_for_cleanup() {
        let connections = tauri::async_runtime::block_on(async { connections() });
        let stops = registered(&connections);
        connections.shutdown();
        let stopped = stops.lock().unwrap().clone();
        assert_eq!(stopped.len(), 6, "{stopped:?}");
        assert!(
            stopped
                .iter()
                .all(|(_, reason, _)| *reason == StopReason::Exit)
        );
        assert_eq!(stopped.iter().filter(|(_, _, done)| *done).count(), 3);
    }

    #[test]
    fn cleanup_that_never_ends_delays_app_exit_by_no_more_than_1_second() {
        let connections = tauri::async_runtime::block_on(async { connections() });
        connections
            .register("1", Needs::Connection, |_| {
                Box::new(|_| Box::pin(std::future::pending()))
            })
            .unwrap();
        let started = std::time::Instant::now();
        connections.shutdown();
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn rejects_without_starting_on_disconnected_and_read_only_connections() {
        tauri::async_runtime::block_on(async {
            let connections = connections();
            connections.set_read_only("1", true).unwrap();
            let refuse = |id: &str, needs: Needs| {
                connections
                    .register(id, needs, |_| panic!("should never start"))
                    .unwrap_err()
            };
            assert!(refuse("1", writable()).contains("read-only"));
            // Work that does not change the cluster can be started even on Read-only.
            let stops = Stops::default();
            assert!(register(&connections, "1", Needs::Connection, "watch", &stops).is_ok());
            disconnect(&connections, "1");
            assert!(refuse("1", Needs::Connection).contains("connection not found"));
        });
    }

    #[test]
    fn work_that_finished_by_itself_is_not_stopped_after_removal() {
        tauri::async_runtime::block_on(async {
            let connections = connections();
            let stops = Stops::default();
            let id = register(&connections, "1", writable(), "job", &stops).unwrap();
            // Only the list can be passed so that it can be removed from inside the work's task.
            let works = connections.works.clone();
            tauri::async_runtime::spawn(async move { works.finish(id) })
                .await
                .unwrap();
            connections.works.finish(id);
            disconnect(&connections, "1");
            assert!(connections.works.stop_all().is_empty());
            assert!(stops.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn does_not_start_if_disconnected_while_registration_waits_for_the_list_lock() {
        let connections = Arc::new(tauri::async_runtime::block_on(async { connections() }));
        let held = connections.works.running.lock().unwrap();
        let (signal, waiting) = mpsc::channel();
        let registering = {
            let connections = connections.clone();
            std::thread::spawn(move || {
                crate::BEFORE_LIST_LOCK.set(Some(signal));
                connections
                    .register("1", Needs::Connection, |_| panic!("should never start"))
                    .map(|_| ())
            })
        };
        waiting.recv_timeout(Duration::from_secs(5)).unwrap();
        // The disconnecting side removes from the connection table first, then waits for the list
        // lock.
        let cutting = {
            let connections = connections.clone();
            std::thread::spawn(move || disconnect(&connections, "1"))
        };
        while connections.client("1").is_ok() {
            std::thread::sleep(Duration::from_millis(1));
        }
        drop(held);
        assert!(registering.join().unwrap().is_err());
        cutting.join().unwrap();
        assert!(connections.works.stop_all().is_empty());
    }
}
