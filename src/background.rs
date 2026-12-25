//! Lifetime of background jobs.

use tokio::task::JoinHandle;

/// Aborts the wrapped task when dropped, tying a background job to the scope that owns it.
pub struct AbortOnDrop<T = ()>(pub JoinHandle<T>);

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}
