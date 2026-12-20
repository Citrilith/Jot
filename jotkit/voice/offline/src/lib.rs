//! Local file and device demo. Share the Rust server's room and validation
//! code without linking a socket, microphone, TLS or a cloud provider.
#[path = "../../server/src/demo.rs"]
mod demo;
#[path = "../../server/src/screen.rs"]
mod screen;

use jotkit::{json, Endpoint, Fault, Value};
use screen::Room;

struct Offline(Room);

impl Endpoint for Offline {
    fn open() -> Result<Self, Fault> {
        Ok(Self(
            Room::new("offline".to_owned(), demo::initial()).expect("valid example"),
        ))
    }

    fn request(&mut self, msg: Value) -> Value {
        let result = match msg["type"].as_str() {
            Some("open") => Ok(()),
            Some("change") => serde_json::from_value(msg["request"].clone())
                .map_err(|_| "Invalid request.")
                .and_then(|input| self.0.request(input, false)),
            _ => Err("Offline mode supports local requests only."),
        };
        match result {
            Ok(()) => json!({"type":"screen","frame":self.0.frame(false,false)}),
            Err(message) => json!({"type":"error","message":message}),
        }
    }
}

#[cfg(not(target_os = "ios"))]
jotkit::export_endpoint!(Offline);

// On iOS link both the generated screen and the local room into one
// archive. They expose the ordinary JotKit ABI. Each open handle owns
// its own model, so switching modes only moves state via explicit frames.
#[cfg(target_os = "ios")]
#[rustfmt::skip]
#[path = "../../build/generated/screen.rs"]
mod generated;
#[cfg(target_os = "ios")]
mod device {
    use super::*;
    use jotkit::Session;

    struct Device {
        screen: Session<generated::Screen>,
        demo: Offline,
    }

    impl Endpoint for Device {
        fn open() -> Result<Self, Fault> {
            Ok(Self {
                screen: Session::new()?,
                demo: Offline::open()?,
            })
        }

        fn request(&mut self, message: Value) -> Value {
            if message["op"] == "voice.demo" {
                self.demo.request(message)
            } else {
                self.screen.request(message)
            }
        }
    }

    jotkit::export_endpoint!(Device);
}
