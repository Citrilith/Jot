use crate::{json, Fault, Model, Session, Value};
use std::io::{self, BufRead, Write};

/// A mounted model or session group. The bridge, limits and lifetime stay
/// identical for the native runner, FFI and WebAssembly.
pub trait Endpoint: Sized {
    fn open() -> Result<Self, Fault>;
    fn request(&mut self, message: Value) -> Value;
}

impl<M: Model> Endpoint for Session<M> {
    fn open() -> Result<Self, Fault> {
        Self::new()
    }
    fn request(&mut self, message: Value) -> Value {
        Session::request(self, message)
    }
}

fn respond<M: Endpoint>(session: &mut Result<M, Fault>, bytes: &[u8]) -> Value {
    match session {
        Ok(s) => match serde_json::from_slice(bytes) {
            Ok(value) => s.request(value),
            Err(e) => json!({"ok":false,"error":{"code":"bad-json","detail":e.to_string()}}),
        },
        Err(e) => json!({"ok":false,"error":e}),
    }
}

/// A native trace runner. Each line is one JSON request and produces one JSON response.
pub fn run_stdio<M: Model>() -> io::Result<()> {
    run_endpoint::<Session<M>>()
}

pub fn run_endpoint<M: Endpoint>() -> io::Result<()> {
    let mut session = M::open();
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        writeln!(out, "{}", respond(&mut session, line?.as_bytes()))?;
        out.flush()?;
    }
    Ok(())
}

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

/// Both buffers belong to this session. The host serializes each prepare-copy-send-copy sequence.
struct Bridge<M> {
    session: Result<M, Fault>,
    input: Vec<u8>,
    output: Vec<u8>,
}

impl<M: Endpoint> Default for Bridge<M> {
    fn default() -> Self {
        Self {
            session: M::open(),
            input: vec![],
            output: vec![],
        }
    }
}

impl<M: Endpoint> Bridge<M> {
    fn prepare(&mut self, size: u32) -> *mut u8 {
        self.input.clear();
        self.output.clear();
        if size == 0 || size > 8 * 1024 * 1024 {
            return std::ptr::null_mut();
        }
        self.input.resize(size as usize, 0);
        self.input.as_mut_ptr()
    }

    fn send(&mut self) -> *const u8 {
        if self.input.is_empty() {
            self.output.clear();
            return std::ptr::null();
        }
        let response = respond(&mut self.session, &self.input);
        self.input.clear();
        self.output = response.to_string().into_bytes();
        self.output.as_ptr()
    }
}

struct Table<M> {
    last: u32,
    live: BTreeMap<u32, Arc<Mutex<Bridge<M>>>>,
}

/// Handles identify screen instances even when a managed runtime moves work between threads.
/// A closed handle is never reused. Independent models can render without holding the table lock.
#[doc(hidden)]
pub struct HostRegistry<M>(Mutex<Table<M>>);

#[doc(hidden)]
pub type Registry<M> = HostRegistry<Session<M>>;

impl<M> Default for HostRegistry<M> {
    fn default() -> Self {
        Self(Mutex::new(Table {
            last: 0,
            live: BTreeMap::new(),
        }))
    }
}

impl<M: Endpoint> HostRegistry<M> {
    pub fn open(&self) -> u32 {
        let bridge = Arc::new(Mutex::new(Bridge::default()));
        let Ok(mut table) = self.0.lock() else {
            return 0;
        };
        let Some(handle) = table.last.checked_add(1) else {
            return 0;
        };
        table.last = handle;
        table.live.insert(handle, bridge);
        handle
    }

    pub fn close(&self, handle: u32) {
        let removed = self
            .0
            .lock()
            .ok()
            .and_then(|mut table| table.live.remove(&handle));
        drop(removed);
    }

    fn with<T>(&self, handle: u32, f: impl FnOnce(&mut Bridge<M>) -> T) -> Option<T> {
        let bridge = self.0.lock().ok()?.live.get(&handle)?.clone();
        let mut state = bridge.lock().ok()?;
        Some(f(&mut state))
    }

    pub fn prepare(&self, handle: u32, size: u32) -> *mut u8 {
        self.with(handle, |b| b.prepare(size))
            .unwrap_or(std::ptr::null_mut())
    }

    pub fn send(&self, handle: u32) -> *const u8 {
        self.with(handle, Bridge::send).unwrap_or(std::ptr::null())
    }

    pub fn size(&self, handle: u32) -> u32 {
        self.with(handle, |b| u32::try_from(b.output.len()).unwrap_or(0))
            .unwrap_or(0)
    }
}

/// Export the same versioned interface to native hosts and WebAssembly. See host/jotkit.h.
#[macro_export]
macro_rules! export_model {
    ($model:ty) => {
        $crate::export_endpoint!($crate::Session<$model>);
    };
}

/// One ABI endpoint for any number of independent session screens.
/// The method names and request arguments come from the compiled models.
#[macro_export]
macro_rules! export_group {
    ($vis:vis $name:ident { $($id:literal => $model:ty),+ $(,)? }) => {
        $vis struct $name($crate::SessionGroup);
        impl $crate::Endpoint for $name {
            fn open() -> Result<Self,$crate::Fault> {
                let mut group=$crate::SessionGroup::new();
                $(group.mount::<$model>($id)?;)+
                Ok(Self(group))
            }
            fn request(&mut self,message:$crate::Value) -> $crate::Value {
                self.0.request(message)
            }
        }
        $crate::export_endpoint!($name);
    };
}

#[doc(hidden)]
#[macro_export]
macro_rules! export_endpoint {
    ($model:ty) => {
        static JOT_MODELS: std::sync::LazyLock<$crate::HostRegistry<$model>> =
            std::sync::LazyLock::new($crate::HostRegistry::default);
        #[no_mangle]
        pub extern "C" fn jot_abi() -> u32 {
            1
        }
        #[no_mangle]
        pub extern "C" fn jot_open() -> u32 {
            JOT_MODELS.open()
        }
        #[no_mangle]
        pub extern "C" fn jot_close(handle: u32) {
            JOT_MODELS.close(handle)
        }
        #[no_mangle]
        pub extern "C" fn jot_prepare(handle: u32, size: u32) -> *mut u8 {
            JOT_MODELS.prepare(handle, size)
        }
        #[no_mangle]
        pub extern "C" fn jot_send(handle: u32) -> *const u8 {
            JOT_MODELS.send(handle)
        }
        #[no_mangle]
        pub extern "C" fn jot_size(handle: u32) -> u32 {
            JOT_MODELS.size(handle)
        }
    };
}
