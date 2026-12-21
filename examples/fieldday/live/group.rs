// Only this trusted, locally built host can supply observation messages.
#[path = "screen/screen.rs"]
mod screen;

use jotkit::outbox;
mod policy;

struct Fieldday(jotkit::SessionGroup);

impl jotkit::Endpoint for Fieldday {
    fn open() -> Result<Self, jotkit::Fault> {
        let mut group = jotkit::SessionGroup::new();
        group.mount::<screen::Screen>("fieldday")?;
        Ok(Self(group))
    }

    fn request(&mut self, message: jotkit::Value) -> jotkit::Value {
        // Local host operations only. The transport supplies data, never a message.
        if message["op"] == "outbox" {
            return outbox::request::<policy::Festival>(&message);
        }
        self.0.request_observed(message)
    }
}

jotkit::export_endpoint!(Fieldday);
