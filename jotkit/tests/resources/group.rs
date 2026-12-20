// Each root has its own generated Rust types, fields and lifecycle.
#[path = "home/screen.rs"]
mod home;
#[path = "edit/screen.rs"]
mod profile;
#[path = "settings/screen.rs"]
mod settings;

jotkit::export_group!(pub Account {
    "home" => home::Screen,
    "profile" => profile::Screen,
    "settings" => settings::Screen,
});
