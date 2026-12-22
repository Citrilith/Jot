//! One set of logical coordinates and booth links for SVG and native PNG.
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
pub const BOOTHS: &str = include_str!("../views/expo.json");
pub const SVG: &str = include_str!("../views/atlas.svg");
pub const PNG: &[u8] = include_bytes!("../views/atlas.png");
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
pub fn slug() -> &'static str {
    static SIG: OnceLock<String> = OnceLock::new();
    SIG.get_or_init(|| format!("{:x}", Sha256::digest(PNG)))
}
pub fn booths() -> &'static [Booth] {
    static ITEMS: OnceLock<Vec<Booth>> = OnceLock::new();
    ITEMS.get_or_init(|| {
        let rows: Vec<Booth> = serde_json::from_str(BOOTHS).expect("Expo catalog");
        assert!((1..=128).contains(&rows.len()));
        for (i, s) in rows.iter().enumerate() {
            assert!(!s.id.is_empty() && s.id.bytes().all(|c| c.is_ascii_alphanumeric()));
            assert!(s.w > 0 && s.h > 0 && s.x + s.w <= WIDTH && s.y + s.h <= HEIGHT);
            assert!(
                rows[..i].iter().all(|b| s.id != b.id
                    && (s.x + s.w <= b.x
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
pub fn data(id: &str) -> Value {
    let all = booths();
    let directory: Vec<_> = all
        .iter()
        .map(|p| json!({"id":p.id,"label":p.label(),"url":p.url(),"active":p.id==id}))
        .collect();
    let intro = match find(id) {
        Some(p) => {
            json!({"name":p.name,"label":format!("{}  ·  {}  ·  {}",p.id,p.district,p.category),
            "copy":p.description,"directions":p.directions})
        }
        None => {
            json!({"name":"Find your next stop","label":"SUMMIT   /   LEVEL EX","copy":"Choose a numbered booth or an exhibitor to see what’s there and how to find it.",
            "directions":"Artist Alley is in Hall 1. Cross the central aisle for the exhibits in Hall 2."})
        }
    };
    json!({"list":directory,"selected":intro,"count":format!("{} exhibitors",all.len())})
}
pub fn atlas(id: &str) -> Value {
    let points:Vec<_>=booths().iter().map(|p|json!({"id":p.id,"url":p.url(),"label":p.label(),"x":p.x,"y":p.y,"w":p.w,"h":p.h,"selected":p.id==id})).collect();
    json!({"asset":slug(),"label":"The Guild Faire · Level EX","width":WIDTH,"height":HEIGHT,"points":points})
}
pub fn markup(out: &mut String, id: &str, escape: fn(&str) -> String) {
    out.push_str(r#"<div class="chart"><img src="/atlas.svg" width="1200" height="1440" alt="AetherVale Guild Faire, Artist Alley and Expo Hall. Booths are listed below." draggable="false">"#);
    for p in booths() {
        let current = if p.id == id {
            " aria-current=\"page\""
        } else {
            ""
        };
        let pc = |n: u32, d: u32| 100. * n as f64 / d as f64;
        out.push_str(&format!(r#"<a class="pin" aria-label="{}" href="{}" data-category="{}" data-zone="{}" style="left:{:.5}%;top:{:.5}%;width:{:.5}%;height:{:.5}%"{}></a>"#,escape(&p.label()),escape(&p.url()),escape(&p.category),escape(&p.zone),pc(p.x,WIDTH),pc(p.y,HEIGHT),pc(p.w,WIDTH),pc(p.h,HEIGHT),current))
    }
    out.push_str("</div>");
}
pub fn meta(url: &str, esc: fn(&str) -> String) -> String {
    find(url.split_once("&booth=").map(|(_, s)| s).unwrap_or(""))
        .map(|p| {
            format!(
                r#" data-category="{}" data-zone="{}""#,
                esc(&p.category),
                esc(&p.zone)
            )
        })
        .unwrap_or_default()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_footprint_per_vendor() {
        let entries = booths();
        let mut seen = std::collections::HashSet::new();
        for p in entries {
            assert!(seen.insert(&p.name));
            assert!(!p.directions.is_empty());
            assert!(
                SVG.contains(&format!(">{}<", p.id)),
                "missing map label {}",
                p.id
            );
            let route = crate::ui::Route::parse(&p.url()).unwrap();
            route.check(&[]).unwrap();
            assert_eq!(route.booth, p.id);
        }
        assert!(PNG.len() < 4_194_304);
        assert_eq!(slug().len(), 64);
    }
}
