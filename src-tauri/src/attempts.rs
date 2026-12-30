//! Cancellation of connect and reconnect attempts. Attempts are told apart by an ID the UI assigns.
//! They start before the connection is in the connection table, so they are held separately from
//! the work tied to a connection (work.rs).

use std::collections::HashMap;
use std::sync::Mutex;

use tokio::sync::watch;

/// Running attempts, and attempts whose cancellation arrived before they started. The value is
/// whether it was canceled.
#[derive(Default)]
pub(crate) struct Attempts(Mutex<HashMap<String, watch::Sender<bool>>>);

/// Remove from the table when the attempt ends or is dropped.
struct Entered<'a>(&'a Attempts, &'a str);

impl Drop for Entered<'_> {
    fn drop(&mut self) {
        self.0.0.lock().unwrap().remove(self.1);
    }
}

impl Attempts {
    /// Runs work so that it can be canceled. On cancellation, drops work and returns None. Ending
    /// the auth command and recording it as a cancellation are done by the side that is dropped.
    pub(crate) async fn run<T>(&self, id: &str, work: impl Future<Output = T>) -> Option<T> {
        let mut cancelled = self
            .0
            .lock()
            .unwrap()
            .entry(id.to_owned())
            .or_default()
            .subscribe();
        let _entered = Entered(self, id);
        tokio::select! {
            biased;
            () = async { drop(cancelled.wait_for(|cancelled| *cancelled).await) } => None,
            result = work => Some(result),
        }
    }

    /// Cancels. The two calls from the UI do not necessarily arrive in order, so remember an ID
    /// that does not exist yet and stop the attempt when it starts.
    pub(crate) fn cancel(&self, id: &str) {
        self.0
            .lock()
            .unwrap()
            .entry(id.to_owned())
            .or_default()
            .send_replace(true);
    }

    /// Cancels everything. For when the UI is reloaded and when the app exits.
    pub(crate) fn cancel_all(&self) {
        self.0.lock().unwrap().retain(|_, cancelled| {
            cancelled.send_replace(true);
            cancelled.receiver_count() > 0
        });
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.0.lock().unwrap().is_empty()
    }
}

#[cfg(test)]
mod tests {
    use std::future::{pending, ready};

    use super::*;

    #[tokio::test]
    async fn cancels_running_and_not_yet_started_attempts_and_keeps_none_that_finished() {
        let attempts = Attempts::default();
        assert_eq!(attempts.run("a", ready(1)).await, Some(1));

        let running = attempts.run("b", pending::<()>());
        let (result, ()) = tokio::join!(running, async { attempts.cancel("b") });
        assert_eq!(result, None);

        // If the cancellation arrives first, refuse without starting.
        attempts.cancel("c");
        let work = async { panic!("should never start") };
        assert_eq!(attempts.run("c", work).await, None::<()>);
        assert!(attempts.is_empty());

        attempts.cancel("d");
        let running = attempts.run("e", pending::<()>());
        let (result, ()) = tokio::join!(running, async { attempts.cancel_all() });
        assert_eq!(result, None);
        assert!(attempts.is_empty());
    }
}
