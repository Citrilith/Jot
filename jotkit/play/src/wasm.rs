//! Use the JotKit host wire interface. Each WebAssembly instance has one owner.
#![cfg(target_arch = "wasm32")]
use super::{json, Playground};
use std::cell::RefCell;

#[derive(Default)]
struct Bridge {
    model: Playground,
    input: Vec<u8>,
    output: Vec<u8>,
}

thread_local! {
    static APP: RefCell<Option<Bridge>> = const { RefCell::new(None) };
}

#[no_mangle]
pub extern "C" fn jot_abi() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn jot_open() -> u32 {
    APP.with_borrow_mut(|slot| {
        if slot.is_some() {
            return 0;
        }
        *slot = Some(Bridge::default());
        1
    })
}

#[no_mangle]
pub extern "C" fn jot_close(id: u32) {
    if id == 1 {
        APP.with_borrow_mut(|slot| *slot = None)
    }
}

#[no_mangle]
pub extern "C" fn jot_prepare(id: u32, size: u32) -> *mut u8 {
    APP.with_borrow_mut(|slot| {
        let Some(app) = slot.as_mut() else {
            return std::ptr::null_mut();
        };
        app.input.clear();
        app.output.clear();
        if id != 1 || !(1..=super::MAX_INPUT as u32).contains(&size) {
            return std::ptr::null_mut();
        }
        app.input.resize(size as usize, 0);
        app.input.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn jot_send(id: u32) -> *const u8 {
    APP.with_borrow_mut(|slot| {
        let Some(app) = slot.as_mut() else { return std::ptr::null() };
        if id != 1 || app.input.is_empty() { return std::ptr::null() }
        let response = match serde_json::from_slice(&app.input) {
            Ok(message) => app.model.request(message),
            Err(_) => json!({"ok":false,"error":{"code":"preview-program","detail":"Simplify this example and run it again."}}),
        };
        app.input.clear();
        app.output = response.to_string().into_bytes();
        app.output.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn jot_size(id: u32) -> u32 {
    if id != 1 {
        return 0;
    }
    APP.with_borrow(|slot| slot.as_ref().map_or(0, |app| app.output.len() as u32))
}
