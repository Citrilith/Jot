//! One set of logical coordinates and booth links for SVG and native PNG.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
pub const BOOTHS: &str = include_str!("../views/expo.json");
pub const MODELS: &str = include_str!("../views/scenes.json");
pub const WIDTH: u32 = 1200;
pub const HEIGHT: u32 = 1440;

#[derive(Deserialize)]
pub struct Booth {
    pub id: String,
    pub name: String,
    pub category: String,
    district: String,
    zone: String,
    description: String,
    directions: String,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
}
// A booth number identifies exactly one exhibitor across all floors. Keep
// existing deep links valid without requiring callers to know its floor.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Hall {
    #[default]
    Expo,
    Alley,
}
impl Hall {
    pub const ALL: [Self; 2] = [Self::Expo, Self::Alley];
    pub fn url(self) -> &'static str {
        match self {
            Self::Expo => "/desk?page=expo",
            Self::Alley => "/desk?page=expo&hall=alley",
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Expo => "Expo Hall",
            Self::Alley => "Artist Alley",
        }
    }
    fn level(self) -> u8 {
        match self {
            Self::Expo => 3,
            Self::Alley => 4,
        }
    }
    fn rows(self) -> impl Iterator<Item = &'static Booth> {
        booths().iter().filter(move |b| b.hall() == self)
    }
    pub fn svg(self) -> &'static str {
        match self {
            Self::Expo => include_str!("../views/atlas.svg"),
            Self::Alley => include_str!("../views/alley.svg"),
        }
    }
    pub fn png(self) -> &'static [u8] {
        match self {
            Self::Expo => include_bytes!("../views/atlas.png"),
            Self::Alley => include_bytes!("../views/alley.png"),
        }
    }
    pub fn slug(self) -> &'static str {
        static EXPO: OnceLock<String> = OnceLock::new();
        static ALLEY: OnceLock<String> = OnceLock::new();
        let digest = match self {
            Self::Expo => &EXPO,
            Self::Alley => &ALLEY,
        };
        digest.get_or_init(|| format!("{:x}", Sha256::digest(self.png())))
    }
}
pub fn booths() -> &'static [Booth] {
    static ITEMS: OnceLock<Vec<Booth>> = OnceLock::new();
    ITEMS.get_or_init(|| {
        let rows: Vec<Booth> = serde_json::from_str(BOOTHS).expect("Expo catalog");
        // JotAtlas limits each drawing to 256 points. The directory spans both.
        for hall in Hall::ALL {
            let count = rows.iter().filter(|p| p.hall() == hall).count();
            assert!(
                (1..=256).contains(&count),
                "invalid booth count for {}",
                hall.name()
            );
        }
        for (i, s) in rows.iter().enumerate() {
            assert!(!s.id.is_empty() && s.id.bytes().all(|c| c.is_ascii_alphanumeric()));
            assert_eq!(s.zone, s.hall().name());
            assert!(s.w > 0 && s.h > 0 && s.x + s.w <= WIDTH && s.y + s.h <= HEIGHT);
            assert!(
                rows[..i].iter().all(|b| s.id != b.id
                    && (s.hall() != b.hall()
                        || s.x + s.w <= b.x
                        || b.x + b.w <= s.x
                        || s.y + s.h <= b.y
                        || b.y + b.h <= s.y)),
                "duplicate or overlapping booth {}",
                s.id
            );
        }
        rows
    })
}
impl Booth {
    pub fn hall(&self) -> Hall {
        if self.id.bytes().all(|b| b.is_ascii_digit()) {
            Hall::Expo
        } else {
            Hall::Alley
        }
    }
    fn label(&self) -> String {
        format!("{} · {}", self.id, self.name)
    }
    fn url(&self) -> String {
        format!("/desk?page=expo&booth={}", self.id)
    }
}
pub fn find(id: &str) -> Option<&'static Booth> {
    booths().iter().find(|p| p.id == id)
}
pub fn data(hall: Hall, id: &str) -> Value {
    let halls =
        Hall::ALL.map(|h| json!({"id":h.name(),"label":h.name(),"url":h.url(),"active":h==hall}));
    let directory: Vec<_> = hall
        .rows()
        .map(|p| json!({"id":p.id,"label":p.label(),"url":p.url(),"active":p.id==id}))
        .collect();
    let intro = match find(id) {
        Some(p) => {
            json!({"name":p.name,"label":format!("{}  ·  {}  ·  {}",p.id,p.district,p.category),
            "copy":p.description,"directions":p.directions})
        }
        None => {
            let directions = match hall {
                Hall::Expo => "Find the stage and indie hub at the north end. Take the lifts by the south lobby to Level 4 for Artist Alley.",
                Hall::Alley => "Find the gallery at the north end. Take the lifts down to Level 3 for the Expo Hall.",
            };
            json!({"name":"Find your next stop","label":format!("{}   /   LEVEL {}",hall.name().to_uppercase(),hall.level()),
            "copy":"Choose an exhibitor to see what’s there and how to find it.","directions":directions})
        }
    };
    json!({"halls":halls,"kicker":format!("AETHERVALE   /   SUMMIT   /   LEVEL {}",hall.level()),
           "list":directory,"selected":intro,"count":format!("{} exhibitors",directory.len())})
}
// The building preview and the interactive maps share a coordinate space.
// Only geometry belongs in the overview. Names and details live in the directory.
pub fn footprints() -> Value {
    let mut levels = json!({});
    for hall in Hall::ALL {
        let rects: Vec<_> = hall.rows().map(|b| [b.x, b.y, b.w, b.h]).collect();
        levels[hall.level().to_string()] = json!(rects);
    }
    levels
}
pub fn atlas(hall: Hall, id: &str) -> Value {
    let points: Vec<_> = hall
        .rows()
        .map(|p| {
            json!({
                "id":p.id, "url":p.url(), "label":p.label(), "selected":p.id==id,
                "x":p.x, "y":p.y, "w":p.w, "h":p.h
            })
        })
        .collect();
    json!({
        "asset":hall.slug(), "label":format!("{} · Level {}",hall.name(),hall.level()),
        "width":WIDTH, "height":HEIGHT, "points":points
    })
}
pub fn markup(out: &mut String, hall: Hall, id: &str, escape: fn(&str) -> String) {
    let src = match hall {
        Hall::Expo => "/atlas.svg",
        Hall::Alley => "/alley.svg",
    };
    // Keyboard users can bypass hundreds of pins even before scripts load.
    out.push_str(r##"<a class="expoSkip" href="#exhibitors">Skip to exhibitors</a>"##);
    out.push_str(&format!(r#"<div class="chart"><img src="{src}" width="1200" height="1440" alt="AetherVale Guild Faire, {} on Level {}. Booths are listed below." draggable="false">"#,hall.name(),hall.level()));
    for p in hall.rows() {
        let current = if p.id == id {
            " aria-current=\"page\""
        } else {
            ""
        };
        let pc = |n: u32, d: u32| 100. * n as f64 / d as f64;
        out.push_str(&format!(r#"<a class="pin" aria-label="{}" href="{}" data-category="{}" data-zone="{}" style="left:{:.5}%;top:{:.5}%;width:{:.5}%;height:{:.5}%"{}></a>"#,escape(&p.label()),escape(&p.url()),escape(&p.category),escape(&p.district),pc(p.x,WIDTH),pc(p.y,HEIGHT),pc(p.w,WIDTH),pc(p.h,HEIGHT),current))
    }
    out.push_str("</div>");
}
pub fn meta(url: &str, esc: fn(&str) -> String) -> String {
    find(url.split_once("&booth=").map(|(_, s)| s).unwrap_or(""))
        .map(|p| {
            format!(
                r#" data-category="{}" data-zone="{}""#,
                esc(&p.category),
                esc(&p.district)
            )
        })
        .unwrap_or_default()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_expo_aisle_has_twelve_numbered_booths() {
        for aisle in 1..=18 {
            for number in 1..=12 {
                let id = format!("{aisle}{number:02}");
                assert_eq!(
                    find(&id)
                        .unwrap_or_else(|| panic!("missing booth {id}"))
                        .hall(),
                    Hall::Expo
                );
            }
        }
    }

    #[test]
    fn every_artist_row_has_twenty_tables() {
        for row in 'A'..='L' {
            for number in 1..=20 {
                let id = format!("{row}{number:02}");
                assert_eq!(
                    find(&id)
                        .unwrap_or_else(|| panic!("missing table {id}"))
                        .hall(),
                    Hall::Alley
                );
            }
        }
    }

    #[test]
    fn one_footprint_per_vendor() {
        let entries = booths();
        let mut seen = std::collections::HashSet::new();
        for p in entries {
            assert!(seen.insert(&p.name));
            assert!(!p.directions.is_empty());
            assert!(
                p.hall().svg().contains(&format!(">{}<", p.id)),
                "missing map label {}",
                p.id
            );
            let route = crate::ui::Route::parse(&p.url()).unwrap();
            route.check(&[]).unwrap();
            assert_eq!(route.booth, p.id);
            assert_eq!(route.expo_hall(), p.hall());
        }
        assert_ne!(Hall::Expo.slug(), Hall::Alley.slug());
        for hall in Hall::ALL {
            assert!(hall.png().len() < 4_194_304);
            assert_eq!(hall.slug().len(), 64);
            assert_eq!(
                hall.rows().count(),
                if hall == Hall::Expo { 216 } else { 240 }
            );
            assert_eq!(
                crate::ui::Route::parse(hall.url()).unwrap().expo_hall(),
                hall
            );
        }
    }
}
