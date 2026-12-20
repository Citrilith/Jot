//! Optional optimistic presentation. The underlying cache remains authoritative.
//! Edits are values, applied in order by a pure, repeatable projection. Only the
//! head may send a request. A failure never rolls back a whole earlier record.

use super::{AccessError, Cache, Identity, Outcome, Read, Reservation, State, Subscription, Write};
use crate::SessionScope;
use std::collections::{BTreeMap, VecDeque};
use std::num::NonZeroUsize;

/// A local identity for one user edit, separate from any service idempotency key.
#[derive(Clone)]
pub struct EditId(Identity);

impl EditId {
    pub fn same_edit(&self, other: &Self) -> bool {
        self.0.matches(&other.0)
    }
}

/// The exact confirmed base at the time this edit becomes eligible to send.
/// Keep the write token with the callback, even across retries of other work.
#[must_use = "send only this edit, using the supplied confirmed base"]
pub struct Dispatch<K, T, P> {
    pub id: EditId,
    pub edit: P,
    pub confirmed: T,
    pub write: Write<K>,
    pub cancel: Option<Read<K>>,
}

/// Queueing always changes the projection. Only the first edit can start I/O.
#[must_use = "dispatch the write when send is Some"]
pub struct Enqueued<K, T, P> {
    pub id: EditId,
    pub send: Option<Dispatch<K, T, P>>,
}

/// Follow-up work from an accepted completion. Obsolete completions return None.
/// A failed reconciliation returns Idle until the owner explicitly requests a retry.
#[must_use = "perform the returned read or write after publishing the new view"]
pub enum Next<K, T, P> {
    Idle,
    Read(Read<K>),
    Send(Dispatch<K, T, P>),
}

struct Queue<K, P> {
    // A queued action needs the key even if its originating editor unmounts.
    // Drop this pin before settling the final action. Never create a recovery
    // read solely on behalf of an empty queue.
    pin: Subscription<K>,
    pending: VecDeque<(EditId, P)>,
}

/// An optional write policy for a resource owned by one store. Keep separate
/// stores for different authenticated owners. The edit budget is per key.
/// The projection must be deterministic and safe to repeat on a newer base.
/// A confirmed response replaces the base, never the projected view.
pub struct Optimistic<K, T, E, P> {
    base: Cache<K, T, E>,
    queues: BTreeMap<K, Queue<K, P>>,
    limit: NonZeroUsize,
    apply: fn(&mut T, &P),
}

impl<K: Clone + Ord, T: Clone, E, P: Clone> Optimistic<K, T, E, P> {
    pub fn new(keys: NonZeroUsize, edits: NonZeroUsize, apply: fn(&mut T, &P)) -> Self {
        Self {
            base: Cache::new(keys),
            queues: BTreeMap::new(),
            limit: edits,
            apply,
        }
    }

    pub fn scoped(
        keys: NonZeroUsize,
        edits: NonZeroUsize,
        owner: SessionScope,
        apply: fn(&mut T, &P),
    ) -> Self {
        Self {
            base: Cache::scoped(keys, owner),
            ..Self::new(keys, edits, apply)
        }
    }

    pub fn subscribe(&mut self, key: K) -> Result<(Subscription<K>, Option<Read<K>>), AccessError> {
        self.base.subscribe(key)
    }

    pub fn unsubscribe(&mut self, sub: Subscription<K>) -> Result<Option<Read<K>>, AccessError> {
        self.base.unsubscribe(sub)
    }

    pub fn refresh(&mut self, sub: &Subscription<K>) -> Result<Option<Read<K>>, AccessError> {
        self.base.refresh(sub)
    }

    /// Includes typed read failures. An action rejection belongs to its caller.
    pub fn confirmed(&self, sub: &Subscription<K>) -> Result<State<'_, T, E>, AccessError> {
        self.base.state(sub)
    }

    pub fn pending(&self, sub: &Subscription<K>) -> Result<usize, AccessError> {
        self.base.entry(sub)?;
        Ok(self.queues.get(&sub.key).map_or(0, |q| q.pending.len()))
    }

    /// Use for presentation only. Never persist or send this as the confirmed state.
    pub fn visible(&self, sub: &Subscription<K>) -> Result<Option<T>, AccessError> {
        let Some(mut value) = self.base.state(sub)?.value().cloned() else {
            return Ok(None);
        };
        if let Some(queue) = self.queues.get(&sub.key) {
            for (_, edit) in &queue.pending {
                (self.apply)(&mut value, edit);
            }
        }
        Ok(Some(value))
    }

    /// Append a patch without starting a concurrent service call for the same key.
    pub fn enqueue(
        &mut self,
        sub: &Subscription<K>,
        edit: P,
    ) -> Result<Enqueued<K, T, P>, AccessError> {
        let entry = self.base.entry(sub)?;
        if entry.uncertain {
            return Err(AccessError::Reconcile);
        }
        let confirmed = entry.value.as_ref().ok_or(AccessError::NoValue)?;
        let id = EditId(Identity::new());
        if let Some(queue) = self.queues.get_mut(&sub.key) {
            if queue.pending.len() >= self.limit.get() {
                return Err(AccessError::Capacity);
            }
            queue.pending.push_back((id.clone(), edit));
            return Ok(Enqueued { id, send: None });
        }
        let confirmed = confirmed.clone();
        let Reservation { write, cancel } = self.base.begin_write(sub)?;
        let pin = Subscription {
            key: sub.key.clone(),
            group: sub.group.clone(),
        };
        self.queues.insert(
            sub.key.clone(),
            Queue {
                pin,
                pending: VecDeque::from([(id.clone(), edit.clone())]),
            },
        );
        Ok(Enqueued {
            id: id.clone(),
            send: Some(Dispatch {
                id,
                confirmed,
                edit,
                write,
                cancel,
            }),
        })
    }

    /// A reconciliation replaces the base before the next queued edit can start.
    pub fn finish_read(&mut self, read: &Read<K>, result: Result<T, E>) -> Option<Next<K, T, P>> {
        let accepted = result.is_ok();
        if !self.base.finish_read(read, result) {
            return None;
        }
        if accepted && self.queues.contains_key(read.key()) {
            return self.advance(read.key());
        }
        Some(Next::Idle)
    }

    /// Rejecting a write removes only that edit. An uncertain operation may already
    /// have reached the service. Remove its speculative patch and reconcile before
    /// sending anything else. The uncertain operation is never replayed.
    pub fn finish_write(&mut self, write: &Write<K>, outcome: Outcome<T>) -> Option<Next<K, T, P>> {
        let key = write.key();
        let entry = self.base.entries.get(key)?;
        // Match the token *before* removing the projection, including on duplicates.
        if !entry.writing.as_ref()?.matches(&write.request) {
            return None;
        }
        self.base.live().ok()?;
        let uncertain = matches!(outcome, Outcome::Uncertain);
        let queue = self.queues.get_mut(key)?;
        queue.pending.pop_front()?;
        let more = !queue.pending.is_empty();
        if !more {
            self.queues.remove(key);
        }
        let settled = self.base.finish_write(write, outcome)?;
        if more && !uncertain {
            return self.advance(key);
        }
        Some(settled.read.map_or(Next::Idle, Next::Read))
    }

    fn advance(&mut self, key: &K) -> Option<Next<K, T, P>> {
        let queue = self.queues.get(key)?;
        let (id, edit) = queue.pending.front()?;
        let confirmed = self.base.state(&queue.pin).ok()?.value()?.clone();
        // A deferred refresh may have been released during the same synchronous
        // settlement. Fence it without exposing a cancellation for unsent work.
        let reservation = self.base.begin_write(&queue.pin).ok()?;
        Some(Next::Send(Dispatch {
            id: id.clone(),
            edit: edit.clone(),
            confirmed,
            write: reservation.write,
            cancel: None,
        }))
    }

    /// End the store lifetime, revoking all queued edits and operation tokens.
    pub fn clear(&mut self) -> Vec<Read<K>> {
        self.queues.clear();
        self.base.clear()
    }
}
