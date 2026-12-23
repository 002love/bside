//! Lifetime of background jobs.

use tokio::task::JoinHandle;

/// Aborts the wrapped task when dropped, tying a background job to the scope that owns it.
pub struct AbortOnDrop(pub JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}
