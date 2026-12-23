// Only this trusted, locally built host can supply observation messages.
#[path = "screen/screen.rs"]
mod screen;

mod policy;

jotkit::export_wire_group!(Fieldday, policy::WirePolicy, {
    "fieldday" => screen::Screen,
});
