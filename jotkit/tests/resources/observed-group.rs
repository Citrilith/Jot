// The ordinary export_group! macro keeps its existing contract. Only this
// trusted test host opts in to the preview operations.
#[path = "home/screen.rs"]
mod home;
#[path = "edit/screen.rs"]
mod profile;
#[path = "settings/screen.rs"]
mod settings;

pub struct Account(jotkit::SessionGroup);

impl jotkit::Endpoint for Account {
    fn open() -> Result<Self, jotkit::Fault> {
        let mut group = jotkit::SessionGroup::new();
        group.mount::<home::Screen>("home")?;
        group.mount::<profile::Screen>("profile")?;
        group.mount::<settings::Screen>("settings")?;
        Ok(Self(group))
    }

    fn request(&mut self, message: jotkit::Value) -> jotkit::Value {
        self.0.request_observed(message)
    }
}
jotkit::export_endpoint!(Account);
