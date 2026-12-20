//! Scoped asynchronous resources for trusted Rust stores.
//!
//! Each cache belongs to one declaration and owner. The host runs the I/O.
//! Use a normalized key containing every input to a request. Never put a credential
//! in a key. Completions require the original token, not a user-supplied key.
#[path = "optimistic.rs"]
mod optimistic;
pub use optimistic::{Dispatch, EditId, Enqueued, Next, Optimistic};
#[path = "loads.rs"]
mod loads;
pub use loads::{Boundary, Lifetime, Loader, Mutation, Reads, WriteReply};
pub(crate) use loads::{Continuation, SessionResources};

use crate::SessionScope;
use std::collections::BTreeMap;
use std::num::NonZeroUsize;
use std::sync::{Arc, Weak};

#[derive(Clone)]
struct Identity(Arc<()>);

impl Identity {
    fn new() -> Self {
        Self(Arc::new(()))
    }

    fn matches(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

/// Dropping the last subscription ends demand. Explicitly call `Cache::unsubscribe`
/// to obtain a transport cancellation token immediately as well.
#[must_use = "keep this subscription for the lifetime of the mounted view"]
pub struct Subscription<K> {
    key: K,
    group: Arc<()>,
}

/// A shareable handle for one read. Only its first current completion may publish.
#[derive(Clone)]
pub struct Read<K> {
    key: K,
    request: Identity,
}

impl<K> Read<K> {
    pub fn key(&self) -> &K {
        &self.key
    }

    /// Match a cancellation to the exact transport operation, even after a retry.
    pub fn same_request(&self, other: &Self) -> bool {
        self.request.matches(&other.request)
    }
}

/// One exclusive reservation. The store must validate the reply's subject before committing it.
#[derive(Clone)]
pub struct Write<K> {
    key: K,
    request: Identity,
}

impl<K> Write<K> {
    pub fn key(&self) -> &K {
        &self.key
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum State<'a, T, E> {
    Idle,
    Loading,
    Ready(&'a T),
    Refreshing(&'a T),
    Failed(&'a E),
    RefreshFailed(&'a T, &'a E),
}

impl<'a, T, E> State<'a, T, E> {
    pub fn value(&self) -> Option<&'a T> {
        match self {
            Self::Ready(value) | Self::Refreshing(value) | Self::RefreshFailed(value, _) => {
                Some(value)
            }
            _ => None,
        }
    }

    pub fn error(&self) -> Option<&'a E> {
        match self {
            Self::Failed(error) | Self::RefreshFailed(_, error) => Some(error),
            _ => None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum AccessError {
    /// Every entry is subscribed or being written.
    Capacity,
    /// The consumer belongs to a different or disposed store.
    Disposed,
    /// Projecting an edit requires a confirmed base for this key.
    NoValue,
    /// The owning action must wait for the previous write to settle.
    Busy,
    /// A previous save may have succeeded. Resolve it with a fresh read first.
    Reconcile,
}

pub struct Reservation<K> {
    pub write: Write<K>,
    /// Ask the transport to stop this read if possible. Its result is already fenced.
    pub cancel: Option<Read<K>>,
}

/// A failed action belongs to its caller. It never becomes the resource's read error.
pub enum Outcome<T> {
    Confirmed(T),
    Rejected,
    /// The server may have applied the change. Reconcile before submitting again.
    Uncertain,
}

/// Only current completions return a settlement. Ignore obsolete action errors as well as values.
pub struct Settlement<K> {
    pub read: Option<Read<K>>,
}

#[derive(Clone)]
struct Entry<T, E> {
    group: Weak<()>,
    last_used: u64,
    value: Option<T>,
    error: Option<E>,
    reading: Option<Identity>,
    writing: Option<Identity>,
    stale: bool,
    uncertain: bool,
}

impl<T, E> Entry<T, E> {
    fn new() -> Self {
        Self {
            group: Weak::new(),
            last_used: 0,
            value: None,
            error: None,
            reading: None,
            writing: None,
            stale: true,
            uncertain: false,
        }
    }

    fn observed(&self) -> bool {
        self.group.strong_count() > 0
    }

    fn state(&self) -> State<'_, T, E> {
        match (&self.value, &self.error, &self.reading) {
            (Some(v), _, Some(_)) => State::Refreshing(v),
            (None, _, Some(_)) => State::Loading,
            (Some(v), Some(e), _) => State::RefreshFailed(v, e),
            (None, Some(e), _) => State::Failed(e),
            (Some(v), None, _) => State::Ready(v),
            _ => State::Idle,
        }
    }

    fn demand<K: Clone>(&mut self, key: &K) -> Option<Read<K>> {
        if !self.observed() {
            return None;
        }
        self.start_read().map(|request| Read {
            key: key.clone(),
            request,
        })
    }

    // Compiled declarations track their own demand in the candidate frame.
    // Shared Rust stores use the weak subscription group above.
    fn start_read(&mut self) -> Option<Identity> {
        if !self.stale || self.reading.is_some() || self.writing.is_some() {
            return None;
        }
        self.error = None;
        let request = Identity::new();
        self.reading = Some(request.clone());
        Some(request)
    }

    fn finish(&mut self, request: &Identity, result: Result<T, E>) -> bool {
        if !self.reading.as_ref().is_some_and(|id| id.matches(request)) {
            return false;
        }
        self.reading = None;
        self.stale = false;
        match result {
            Ok(value) => {
                self.value = Some(value);
                self.uncertain = false;
            }
            Err(error) => self.error = Some(error),
        }
        true
    }

    // Shared by Rust stores and compiled resource actions. A write takes
    // ownership of the key before the host receives the service operation.
    fn reserve(&mut self) -> Result<(Identity, Option<Identity>), AccessError> {
        if self.uncertain {
            return Err(AccessError::Reconcile);
        }
        if self.writing.is_some() {
            return Err(AccessError::Busy);
        }
        let request = Identity::new();
        self.writing = Some(request.clone());
        let cancel = self.reading.take();
        // A rejected write should not implicitly re-fetch a usable value.
        self.stale = self.value.is_none();
        Ok((request, cancel))
    }

    fn settle(&mut self, request: &Identity, outcome: Outcome<T>) -> bool {
        if !self.writing.as_ref().is_some_and(|id| id.matches(request)) {
            return false;
        }
        self.writing = None;
        match outcome {
            Outcome::Confirmed(value) => {
                self.value = Some(value);
                self.error = None;
                self.stale = false;
            }
            Outcome::Uncertain => {
                self.uncertain = true;
                self.stale = true;
            }
            Outcome::Rejected => {}
        }
        true
    }

    fn cancel<K: Clone>(&mut self, key: &K) -> Option<Read<K>> {
        self.reading.take().map(|request| Read {
            key: key.clone(),
            request,
        })
    }
}

/// One bounded, in-memory resource. Neither tokens nor cached data enter screen snapshots.
/// Dropping or clearing a cache ends this owner, including when the next owner has the same key.
pub struct Cache<K, T, E> {
    limit: NonZeroUsize,
    entries: BTreeMap<K, Entry<T, E>>,
    clock: u64,
    owner: Option<SessionScope>,
}

impl<K: Ord + Clone, T, E> Cache<K, T, E> {
    pub fn new(limit: NonZeroUsize) -> Self {
        Self {
            limit,
            entries: BTreeMap::new(),
            clock: 0,
            owner: None,
        }
    }

    /// Bind this cache to a single authenticated owner. Old callbacks become inert
    /// on logout even if the transport still holds the cache. Clear or drop it
    /// alongside the associated service capabilities to release its storage.
    pub fn scoped(limit: NonZeroUsize, owner: SessionScope) -> Self {
        Self {
            owner: Some(owner),
            ..Self::new(limit)
        }
    }

    fn live(&self) -> Result<(), AccessError> {
        if self.owner.as_ref().is_some_and(|owner| !owner.is_active()) {
            return Err(AccessError::Disposed);
        }
        Ok(())
    }

    /// Start at most one loader on first demand. Failed reads require an explicit retry.
    pub fn subscribe(&mut self, key: K) -> Result<(Subscription<K>, Option<Read<K>>), AccessError> {
        self.live()?;
        if !self.entries.contains_key(&key) && self.entries.len() == self.limit.get() {
            let old = self
                .entries
                .iter()
                .filter(|(_, slot)| !slot.observed() && slot.writing.is_none())
                .min_by_key(|(_, slot)| slot.last_used)
                .map(|(k, _)| k.clone())
                .ok_or(AccessError::Capacity)?;
            self.entries.remove(&old);
        }
        let slot = self.entries.entry(key.clone()).or_insert_with(Entry::new);
        self.clock = self.clock.saturating_add(1);
        slot.last_used = self.clock;
        let group = slot.group.upgrade().unwrap_or_else(|| {
            // If the old view was dropped without explicit cancellation, detach its
            // request before admitting a new view of the same key.
            slot.reading = None;
            let group = Arc::new(());
            slot.group = Arc::downgrade(&group);
            group
        });
        let read = slot.demand(&key);
        Ok((Subscription { key, group }, read))
    }

    fn entry(&self, sub: &Subscription<K>) -> Result<&Entry<T, E>, AccessError> {
        self.live()?;
        self.entries
            .get(&sub.key)
            .filter(|s| s.group.ptr_eq(&Arc::downgrade(&sub.group)))
            .ok_or(AccessError::Disposed)
    }

    fn entry_mut(&mut self, sub: &Subscription<K>) -> Result<&mut Entry<T, E>, AccessError> {
        self.live()?;
        self.entries
            .get_mut(&sub.key)
            .filter(|s| s.group.ptr_eq(&Arc::downgrade(&sub.group)))
            .ok_or(AccessError::Disposed)
    }

    pub fn state(&self, sub: &Subscription<K>) -> Result<State<'_, T, E>, AccessError> {
        Ok(self.entry(sub)?.state())
    }

    pub fn saving(&self, sub: &Subscription<K>) -> Result<bool, AccessError> {
        Ok(self.entry(sub)?.writing.is_some())
    }

    /// Retry or revalidate. Repeated requests are coalesced while a read is in flight.
    pub fn refresh(&mut self, sub: &Subscription<K>) -> Result<Option<Read<K>>, AccessError> {
        let slot = self.entry_mut(sub)?;
        slot.stale = true;
        Ok(slot.demand(&sub.key))
    }

    /// Return false for a late, duplicate, cancelled or cross-owner response.
    pub fn finish_read(&mut self, read: &Read<K>, result: Result<T, E>) -> bool {
        if self.live().is_err() {
            return false;
        }
        let Some(slot) = self.entries.get_mut(&read.key) else {
            return false;
        };
        let Some(_consumer) = slot.group.upgrade() else {
            return false;
        };
        slot.finish(&read.request, result)
    }

    /// Invalidate earlier reads before the first effect of an action.
    pub fn begin_write(&mut self, sub: &Subscription<K>) -> Result<Reservation<K>, AccessError> {
        let slot = self.entry_mut(sub)?;
        let (request, cancelled) = slot.reserve()?;
        let cancel = cancelled.map(|request| Read {
            key: sub.key.clone(),
            request,
        });
        Ok(Reservation {
            write: Write {
                key: sub.key.clone(),
                request,
            },
            cancel,
        })
    }

    pub fn finish_write(&mut self, write: &Write<K>, outcome: Outcome<T>) -> Option<Settlement<K>> {
        self.live().ok()?;
        let slot = self.entries.get_mut(&write.key)?;
        if !slot.settle(&write.request, outcome) {
            return None;
        }
        let read = slot.demand(&write.key);
        Some(Settlement { read })
    }

    /// The last consumer releases demand. Writes may outlive a screen, but never its owner.
    pub fn unsubscribe(&mut self, sub: Subscription<K>) -> Result<Option<Read<K>>, AccessError> {
        let slot = self.entry_mut(&sub)?;
        drop(sub.group);
        if slot.observed() || slot.writing.is_some() {
            return Ok(None);
        }
        Ok(slot.cancel(&sub.key))
    }

    /// Revoke all readers and writers synchronously before changing identity.
    pub fn clear(&mut self) -> Vec<Read<K>> {
        self.clock = 0;
        std::mem::take(&mut self.entries)
            .into_iter()
            .filter_map(|(key, mut slot)| slot.cancel(&key))
            .collect()
    }
}
